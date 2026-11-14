// The Pitch Room - one full session: prepare -> pitch -> Q&A -> verdicts.
import { Panel, INVESTOR_IDS, INVESTOR_INFO } from './investors.js';
import { STARTUPS } from './content.js';
import { api, transcribe, say, showCaption, makeLogger, sleep } from './common.js';

// ------------------------------------------------------------- settings (tune these in team tests)
const SETTINGS = {
  prepSeconds: 180,
  pitchSeconds: 120,         // soft limit: a gentle "time's up" note
  pitchHardStop: 150,        // the pitch ends automatically here
  pauseMs: 700,              // silence that counts as a pause
  minSpeechMs: 1200,         // speech needed before a pause triggers a nod + LLM cue
  qaOrder: ['numbers', 'cautious', 'vision'],
};

const $ = id => document.getElementById(id);
const show = (id, on = true) => $(id).classList.toggle('hidden', !on);

let pid, log, startup, panel, stream;
const pitchLines = [];                         // transcribed stretches of the pitch
const cueCounts = Object.fromEntries(INVESTOR_IDS.map(id => [id, { nod: 0, tilt: 0, frown: 0, smile: 0 }]));
const transcript = [];                         // [{who, text}]

api('/api/status').then(s => { $('mode').textContent = s.fake ? '· FAKE MODE (no OpenAI calls)' : ''; }).catch(() => {});

// ------------------------------------------------------------- 1. setup
let chosen = null;
for (const s of STARTUPS) {
  const d = document.createElement('div');
  d.className = 'card startup';
  d.innerHTML = cardHTML(s);
  d.onclick = () => { chosen = s; document.querySelectorAll('.startup').forEach(x => x.classList.remove('selected'));
    d.classList.add('selected'); $('btn-prepare').disabled = false; };
  $('cards').appendChild(d);
}
function cardHTML(s) {
  return `<h3>${s.name}</h3><div>${s.pitch}</div><ul>${s.facts.map(f => `<li>${f}</li>`).join('')}</ul>`;
}
const startupText = () => `${startup.name}: ${startup.pitch} Facts: ${startup.facts.join('; ')}`;

$('btn-prepare').onclick = async () => {
  pid = $('pid').value.trim() || 'P00';
  startup = chosen;
  log = makeLogger(pid);
  log('session_start', { startup: startup.id, settings: SETTINGS });
  show('s-setup', false); show('s-prepare');
  $('my-card').innerHTML = `<div class="card">${cardHTML(startup)}</div>`;
  // ask for the microphone now, so the browser prompt doesn't interrupt the pitch
  stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  let left = SETTINGS.prepSeconds;
  const t = setInterval(() => {
    left--; $('prep-timer').textContent = fmt(Math.max(0, left));
    if (left <= 0) clearInterval(t);
  }, 1000);
  $('btn-pitch').onclick = () => { clearInterval(t); runRoom(); };
};
const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function setStatus(text, dot = '') { $('status').textContent = text; $('dot').className = 'dot ' + dot; }

// ------------------------------------------------------------- the room
async function runRoom() {
  show('s-prepare', false); show('s-room');
  panel = new Panel($('stage'));
  panel.ensureAudio();
  panel.allLookAtUser();
  log('prepare_end');
  await sleep(800);
  await say(panel, 'numbers', `Welcome. We're ready for your pitch on ${startup.name}. Go ahead whenever you're ready.`, $('caption'));
  await runPitch();
  await runQA();
  await runVerdicts();
  log('session_end');
  stream.getTracks().forEach(t => t.stop());
  show('s-room', false); show('s-end');
  $('replay-link').href = `replay.html?p=${encodeURIComponent(pid)}`;
}

// ------------------------------------------------------------- 2. pitch: open mic, nods at pauses, LLM cues
function runPitch() {
  return new Promise(resolve => {
    showCaption($('caption'), 'user', '');
    setStatus('Pitching — the microphone is on', 'live');
    show('btn-endpitch');
    log('pitch_start');

    const ctx = panel.ensureAudio();
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser(); an.fftSize = 2048; src.connect(an);
    const buf = new Float32Array(an.fftSize);

    let floor = 0.01, calib = [], threshold = 0.02;
    let speechMs = 0, silenceMs = 0, nodTurn = 0, ended = false, last = performance.now();
    const t0 = Date.now();

    let rec, chunks = [];
    const startRec = () => { chunks = []; rec = new MediaRecorder(stream, { mimeType: 'audio/webm' });
      rec.ondataavailable = e => chunks.push(e.data); rec.start(); };
    const cutRec = () => new Promise(res => { const r = rec; const c = chunks;
      r.onstop = () => res(new Blob(c, { type: 'audio/webm' })); r.stop(); });
    startRec();

    const timer = setInterval(() => {
      const s = (Date.now() - t0) / 1000;
      $('pitch-timer').textContent = `${fmt(s)} / ${fmt(SETTINGS.pitchSeconds)}`;
      if (s > SETTINGS.pitchSeconds) $('pitch-timer').style.color = 'var(--danger)';
      if (s > SETTINGS.pitchHardStop) finish('time');
    }, 250);

    const loop = async () => {
      if (ended) return;
      const now = performance.now(), dt = now - last; last = now;
      an.getFloatTimeDomainData(buf);
      let sum = 0; for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      // noise floor = 10th percentile of the last ~4 s, so it adapts to the room even if the user starts talking at once
      calib.push(rms); if (calib.length > 240) calib.shift();
      floor = calib.slice().sort((a, b) => a - b)[Math.floor(calib.length * 0.1)];
      threshold = Math.max(0.012, floor * 3);
      if (rms > threshold) { speechMs += dt; silenceMs = 0; } else { silenceMs += dt; }

      if (silenceMs >= SETTINGS.pauseMs && speechMs >= SETTINGS.minSpeechMs) {
        // ---- a pause: one investor nods right away (rule-based, turns rotate)
        const tPause = Date.now();
        const nodder = INVESTOR_IDS[nodTurn++ % 3];
        panel.cue(nodder, 'nod');
        log('pause_nod', { investor: nodder, t_pause: tPause });
        speechMs = 0;
        const blob = await cutRec(); startRec();
        handleChunk(blob, tPause);
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);

    const finish = async (why) => {
      if (ended) return; ended = true;
      clearInterval(timer); show('btn-endpitch', false); $('pitch-timer').textContent = '';
      const blob = await cutRec();
      log('pitch_end', { reason: why });
      if (blob.size > 3000) await handleChunk(blob, Date.now());
      // let pending cues finish before the Q&A starts
      setStatus('The investors are thinking…', 'wait');
      INVESTOR_IDS.forEach(id => panel.setThinking(id, true));
      await sleep(1500);
      INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
      resolve();
    };
    $('btn-endpitch').onclick = () => finish('button');
  });
}

async function handleChunk(blob, tPause) {
  try {
    const stt = await transcribe(blob);
    const text = stt.text;
    if (!text || text.split(/\s+/).length < 2) { log('pitch_chunk_empty', { t_pause: tPause, stt_ms: stt.ms }); return; }
    pitchLines.push(text);
    transcript.push({ who: 'founder (pitch)', text });
    const res = await api('/api/cues', { text, context: pitchLines.slice(0, -1), startup: startupText() });
    const tResult = Date.now();
    const shown = {};
    await Promise.all(INVESTOR_IDS.map(id => {
      const label = res.cues[id];
      if (!['nod', 'tilt', 'frown', 'smile'].includes(label)) return null;
      cueCounts[id][label]++;
      return panel.cue(id, label, t => { shown[id] = t; });
    }));
    log('pitch_cues', {
      phase: 'pitch', line: text, cues: res.cues, fallbacks: res.fallbacks, t_pause: tPause,
      stt_ms: stt.ms, llm_ms: res.ms, t_result: tResult,
      delay_ms: Object.fromEntries(Object.entries(shown).map(([id, t]) => [id, t - tPause])),
    });
  } catch (e) {
    console.error(e); log('error', { where: 'pitch_chunk', message: String(e) });
  }
}

// ------------------------------------------------------------- 3. Q&A with push-to-talk
async function runQA() {
  const asked = [];
  const pitchText = pitchLines.join(' ');
  for (const inv of SETTINGS.qaOrder) {
    // turn signals: lean in, others look at the questioner, thinking pose while the LLM works
    panel.setLean(inv, true); panel.lookAt(inv); panel.setThinking(inv, true);
    setStatus(`${INVESTOR_INFO[inv].name} has a question`, 'wait');
    let question;
    try { question = (await api('/api/question', { investor: inv, pitch: pitchText, startup: startupText(), asked })).question; }
    catch (e) { question = 'What is the biggest risk for your startup?'; log('error', { where: 'question', message: String(e) }); }
    asked.push(question);
    panel.setThinking(inv, false);
    log('qa_question', { investor: inv, question });
    transcript.push({ who: inv, text: question });
    await say(panel, inv, question, $('caption'));

    // the user's turn
    let answer = '', attempts = 0, typed = false;
    while (!answer) {
      panel.allLookAtUser(); panel.setLean(inv, true);
      if (attempts < 2) {
        setStatus('Your turn — hold Space to answer', '');
        const blob = await pushToTalk();
        setStatus('…', 'wait');
        panel.setThinking(inv, true);
        const stt = await transcribe(blob).catch(() => ({ text: '' }));
        panel.setThinking(inv, false);
        attempts++;
        if (stt.text && stt.text.split(/\s+/).length >= 2) { answer = stt.text; break; }
        log('qa_misheard', { investor: inv, attempt: attempts, text: stt.text || '' });
        const msg = attempts === 1 ? "Sorry, I didn't catch that. Could you say it again?"
          : "I still didn't catch that. Could you type your answer instead?";
        await say(panel, inv, msg, $('caption'));
      } else {
        setStatus('Type your answer', '');
        answer = await typedAnswer(); typed = true;
      }
    }
    showCaption($('caption'), 'user', answer);
    transcript.push({ who: 'founder', text: answer });

    // everyone reacts with a cue, then the questioner replies while the others look at them
    panel.setThinking(inv, true);
    let res;
    try { res = await api('/api/answer', { investor: inv, question, answer, pitch: pitchText, startup: startupText() }); }
    catch (e) { res = { reply: 'Thank you.', cues: {}, fallbacks: INVESTOR_IDS, ms: 0 }; log('error', { where: 'answer', message: String(e) }); }
    panel.setThinking(inv, false);
    const tResult = Date.now();
    const shown = {};
    await Promise.all(INVESTOR_IDS.map(id => {
      const label = res.cues[id];
      if (!['nod', 'tilt', 'frown', 'smile'].includes(label)) return null;
      cueCounts[id][label]++;
      return panel.cue(id, label, t => { shown[id] = t; });
    }));
    log('qa_cues', { phase: 'qa', asker: inv, question, line: answer, attempts, typed, cues: res.cues,
      fallbacks: res.fallbacks, llm_ms: res.ms, t_result: tResult, shown_at: shown });
    panel.lookAt(inv);
    transcript.push({ who: inv, text: res.reply });
    await say(panel, inv, res.reply, $('caption'));
    log('qa_reply', { investor: inv, reply: res.reply });
    panel.setLean(inv, false);
    await sleep(600);
  }
  panel.allLookAtUser();
}

function pushToTalk() {
  return new Promise(resolve => {
    show('ptt');
    let rec, chunks = [], recording = false, t0;
    const start = () => {
      if (recording) return; recording = true; chunks = []; t0 = Date.now();
      rec = new MediaRecorder(stream, { mimeType: 'audio/webm' });
      rec.ondataavailable = e => chunks.push(e.data); rec.start();
      setStatus('Recording — release when you are done', 'live');
      $('btn-ptt').textContent = 'Recording…';
    };
    const stop = () => {
      if (!recording) return; recording = false;
      rec.onstop = () => { cleanup(); resolve(new Blob(chunks, { type: 'audio/webm' })); };
      rec.stop(); log('ptt', { ms: Date.now() - t0 });
    };
    const kd = e => { if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) start(); } };
    const ku = e => { if (e.code === 'Space') { e.preventDefault(); stop(); } };
    const pd = e => { e.preventDefault(); start(); };
    const pu = () => stop();
    const cleanup = () => {
      window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku);
      $('btn-ptt').removeEventListener('pointerdown', pd); window.removeEventListener('pointerup', pu);
      $('btn-ptt').textContent = 'Hold to talk'; show('ptt', false);
    };
    window.addEventListener('keydown', kd); window.addEventListener('keyup', ku);
    $('btn-ptt').addEventListener('pointerdown', pd); window.addEventListener('pointerup', pu);
  });
}

function typedAnswer() {
  return new Promise(resolve => {
    show('typed'); $('typed-input').value = ''; $('typed-input').focus();
    const done = () => { const v = $('typed-input').value.trim(); if (!v) return;
      show('typed', false); $('btn-typed').onclick = null; $('typed-input').onkeydown = null; resolve(v); };
    $('btn-typed').onclick = done;
    $('typed-input').onkeydown = e => { if (e.key === 'Enter') done(); };
  });
}

// ------------------------------------------------------------- 4. verdicts (fit the cues the user saw)
async function runVerdicts() {
  setStatus('The investors are deciding…', 'wait');
  INVESTOR_IDS.forEach(id => panel.setThinking(id, true));
  let v;
  try {
    v = await api('/api/verdicts', { transcript: transcript.map(t => `${t.who}: ${t.text}`).join('\n'),
      cue_counts: cueCounts, startup: startupText() });
  } catch (e) {
    v = Object.fromEntries(INVESTOR_IDS.map(id => [id, { decision: 'out', line: "I'm out for now, but thank you." }]));
    log('error', { where: 'verdicts', message: String(e) });
  }
  INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
  log('verdicts', { verdicts: v, cue_counts: cueCounts });
  for (const id of INVESTOR_IDS) {
    panel.setLean(id, true); panel.lookAt(id);
    setStatus(`${INVESTOR_INFO[id].name}: ${v[id].decision === 'in' ? "I'm IN" : "I'm OUT"}`, '');
    await say(panel, id, v[id].line, $('caption'));
    const badge = document.createElement('span');
    badge.className = 'verdict ' + v[id].decision; badge.textContent = v[id].decision.toUpperCase();
    $('caption').prepend(badge, ' ');
    panel.setLean(id, false);
    await sleep(900);
  }
  panel.allLookAtUser();
  setStatus('Done', '');
  await sleep(1500);
}
