// The Pitch Room - one full session: prepare -> pitch -> Q&A -> verdicts.
import { Panel, INVESTOR_IDS, INVESTOR_INFO } from './investors.js';
import { STARTUPS } from './content.js';
import { api, transcribe, say, fetchSpeech, showCaption, makeLogger, sleep, renderTopbar, micLevel, params, speakerName } from './common.js';

// ------------------------------------------------------------- settings (tune these in team tests)
const SETTINGS = {
  prepSeconds: 180,
  pitchSeconds: 120,         // soft limit: the timer turns red
  pitchHardStop: 150,        // the pitch ends automatically here
  pauseMs: 700,              // silence that counts as a pause
  minSpeechMs: 1200,         // speech needed before a pause triggers a nod + LLM cue
  qaOrder: ['numbers', 'cautious', 'vision'],
};

const $ = id => document.getElementById(id);
const show = (id, on = true) => $(id).classList.toggle('hidden', !on);
const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const CUES = ['nod', 'tilt', 'frown', 'smile'];

const fromTest = params().get('from') === 'test';
let pid, log, startup, stream;
const pitchLines = [];                         // transcribed stretches of the pitch
const cueCounts = Object.fromEntries(INVESTOR_IDS.map(id => [id, { nod: 0, tilt: 0, frown: 0, smile: 0 }]));
const transcript = [];                         // [{who, text}]

renderTopbar('index.html');
if (params().get('p')) $('pid').value = params().get('p');

// one panel for the whole page: first as a strip on the start page, then the full room
const panel = new Panel($('hero'));
panel.svg.setAttribute('viewBox', '0 100 1200 366');

function addTranscript(who, text) {
  transcript.push({ who, text });
  const li = document.createElement('li');
  li.textContent = `${who}: ${text}`;
  $('transcript').appendChild(li);
}

// ------------------------------------------------------------- 1. setup
let chosen = null;
function cardHTML(s) {
  return `<div class="band"></div><div class="inner"><span class="picked">Chosen</span><h3>${s.name}</h3>
    <div class="one">${s.pitch}</div><ul>${s.facts.map(f => `<li>${f}</li>`).join('')}</ul></div>`;
}
for (const s of STARTUPS) {
  const b = document.createElement('button');
  b.className = 'startup'; b.style.setProperty('--hue', s.hue || '#e8b64e');
  b.setAttribute('aria-pressed', 'false');
  b.innerHTML = cardHTML(s);
  b.onclick = () => {
    chosen = s;
    document.querySelectorAll('.cards .startup').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    $('btn-prepare').disabled = false; $('start-hint').textContent = `${s.name} is chosen.`;
  };
  $('cards').appendChild(b);
}
const startupText = () => `${startup.name}: ${startup.pitch} Facts: ${startup.facts.join('; ')}`;
const welcomeText = () => `Welcome. We're ready for your pitch on ${startup.name}. Go ahead whenever you're ready.`;
let welcomeAudio = null; // made during the prepare time, so the room doesn't open in silence

$('btn-prepare').onclick = async () => {
  pid = $('pid').value.trim() || 'P00';
  startup = chosen;
  // ask for the microphone now, so the browser prompt doesn't interrupt the pitch
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    $('mic-error').textContent = 'The microphone is blocked or missing. Allow it in the address bar (the icon on the left), check the headset, then try again.';
    show('mic-error');
    return;
  }
  log = makeLogger(pid);
  welcomeAudio = fetchSpeech('numbers', welcomeText());
  log('session_start', { startup: startup.id, settings: SETTINGS, consent_checked: $('chk-consent').checked, headset_checked: $('chk-headset').checked });
  show('s-setup', false); show('s-prepare');
  $('my-card').innerHTML = `<div class="startup" style="--hue:${startup.hue}">${cardHTML(startup)}</div>`;
  const stopMeter = micLevel(stream, v => {
    $('prep-meter').style.width = `${Math.round(v * 100)}%`;
    if (v > 0.12) $('mic-hint').textContent = 'Your microphone works.';
  });
  let left = SETTINGS.prepSeconds;
  const t = setInterval(() => {
    left--; $('prep-timer').textContent = fmt(Math.max(0, left));
    if (left <= 0) clearInterval(t);
  }, 1000);
  $('btn-pitch').onclick = () => { clearInterval(t); stopMeter(); runRoom(); };
};

function setStatus(text, dot = '') { $('status').textContent = text; $('dot').className = 'dot ' + dot; }
function setStep(step) {
  const order = ['pitch', 'qa', 'verdict'];
  document.querySelectorAll('#stepper li').forEach(li => {
    const i = order.indexOf(li.dataset.step), now = order.indexOf(step);
    li.className = i < now ? 'done' : i === now ? 'now' : '';
  });
}

// ------------------------------------------------------------- the room
async function runRoom() {
  show('s-prepare', false); show('s-room');
  document.body.classList.add('in-room');
  panel.svg.setAttribute('viewBox', '0 0 1200 620');
  panel.mount($('stage'));
  panel.ensureAudio();
  panel.allLookAtUser();
  setStep('pitch');
  log('prepare_end');
  await sleep(800);
  await say(panel, 'numbers', welcomeText(), $('caption'), welcomeAudio);
  await runPitch();
  setStep('qa');
  await runQA();
  setStep('verdict');
  const v = await runVerdicts();
  log('session_end');
  stream.getTracks().forEach(t => t.stop());
  showEnd(v);
}

// ------------------------------------------------------------- 2. pitch: open mic, nods at pauses, LLM cues
const pending = new Set(); // pitch stretches still being transcribed / judged

function runPitch() {
  return new Promise(resolve => {
    showCaption($('caption'), 'user', '');
    setStatus('Pitching. The microphone is on.', 'live');
    show('pitch-ctl'); show('pitch-timer');
    log('pitch_start');

    const ctx = panel.ensureAudio();
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser(); an.fftSize = 2048; src.connect(an);
    const buf = new Float32Array(an.fftSize);
    const meter = $('room-meter').firstElementChild;

    let floor = 0.01, threshold = 0.02;
    const calib = [];
    let speechMs = 0, silenceMs = 0, nodTurn = 0, ended = false, cutting = false, last = performance.now();
    const t0 = Date.now();

    const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
    let rec, chunks = [];
    const startRec = () => { chunks = []; rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      rec.ondataavailable = e => chunks.push(e.data); rec.start(); };
    const cutRec = () => new Promise(res => { const r = rec; const c = chunks;
      r.onstop = () => res(new Blob(c, { type: mime || 'audio/webm' })); r.stop(); });
    startRec();

    const timer = setInterval(() => {
      const s = (Date.now() - t0) / 1000;
      $('pitch-timer').textContent = `${fmt(s)} / ${fmt(SETTINGS.pitchSeconds)}`;
      $('pitch-timer').classList.toggle('over', s > SETTINGS.pitchSeconds);
      if (s > SETTINGS.pitchHardStop) finish('time');
    }, 250);

    const loop = async () => {
      if (ended) return;
      const now = performance.now(), dt = now - last; last = now;
      an.getFloatTimeDomainData(buf);
      let sum = 0; for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      meter.style.width = `${Math.min(100, rms * 900)}%`;
      // noise floor = 10th percentile of the last ~4 s, so it adapts to the room even if the user starts talking at once
      calib.push(rms); if (calib.length > 240) calib.shift();
      floor = calib.slice().sort((a, b) => a - b)[Math.floor(calib.length * 0.1)];
      threshold = Math.max(0.012, floor * 3);
      if (rms > threshold) { speechMs += dt; silenceMs = 0; } else { silenceMs += dt; }

      if (!cutting && silenceMs >= SETTINGS.pauseMs && speechMs >= SETTINGS.minSpeechMs) {
        // ---- a pause: one investor nods right away (rule-based, turns rotate)
        const tPause = Date.now();
        const nodder = INVESTOR_IDS[nodTurn++ % 3];
        panel.cue(nodder, 'nod');
        log('pause_nod', { investor: nodder, t_pause: tPause });
        speechMs = 0;
        cutting = true;
        const blob = await cutRec();
        cutting = false;
        if (!ended) startRec();
        track(handleChunk(blob, tPause)); // also when "I'm done" came during the cut: finish() waits for it
        if (ended) return;
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);

    const finish = async (why) => {
      if (ended) return; ended = true;
      clearInterval(timer); show('pitch-ctl', false); show('pitch-timer', false);
      while (cutting) await sleep(30);
      const blob = rec.state === 'recording' ? await cutRec() : new Blob();
      log('pitch_end', { reason: why });
      setStatus('The investors are thinking', 'wait');
      INVESTOR_IDS.forEach(id => panel.setThinking(id, true));
      if (blob.size > 3000) track(handleChunk(blob, Date.now()));
      // wait for the last stretches, so the questions can use them (at most 10 s)
      await Promise.race([Promise.all([...pending]), sleep(10000)]);
      await sleep(900);
      INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
      resolve();
    };
    $('btn-endpitch').onclick = () => finish('button');
  });
}

function track(p) { pending.add(p); p.finally(() => pending.delete(p)); }

async function handleChunk(blob, tPause) {
  try {
    const stt = await transcribe(blob);
    const text = stt.text;
    if (!text || text.split(/\s+/).length < 2) { log('pitch_chunk_empty', { t_pause: tPause, stt_ms: stt.ms }); return; }
    pitchLines.push(text);
    addTranscript('Founder (pitch)', text);
    const res = await api('/api/cues', { text, context: pitchLines.slice(0, -1), startup: startupText() });
    const tResult = Date.now();
    const shown = {};
    await Promise.all(INVESTOR_IDS.map(id => {
      const label = res.cues[id];
      if (!CUES.includes(label)) return null;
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
// light the questioner's name plate (same brass outline the test pages use)
function markAsker(id) {
  panel.svg.querySelectorAll('.plate').forEach(p => p.classList.toggle('target', p.dataset.id === id));
}

async function runQA() {
  const asked = [];
  const pitchText = pitchLines.join(' ');
  for (const inv of SETTINGS.qaOrder) {
    // turn signals: lean in, others look at the questioner, thinking pose while the LLM works
    panel.setLean(inv, true); panel.lookAt(inv); panel.setThinking(inv, true);
    markAsker(inv);
    setStatus(`${INVESTOR_INFO[inv].name} has a question`, 'wait');
    let question;
    try { question = (await api('/api/question', { investor: inv, pitch: pitchText, startup: startupText(), asked })).question; }
    catch (e) { question = 'What is the biggest risk for your startup?'; log('error', { where: 'question', message: String(e) }); }
    asked.push(question);
    const audio = fetchSpeech(inv, question);
    await audio; // keep the thinking pose until the voice is ready
    panel.setThinking(inv, false);
    log('qa_question', { investor: inv, question });
    addTranscript(INVESTOR_INFO[inv].name, question);
    await say(panel, inv, question, $('caption'), audio);

    // the user's turn
    let answer = '', attempts = 0, typed = false;
    while (!answer) {
      panel.allLookAtUser(); panel.setLean(inv, true);
      if (attempts < 2) {
        setStatus('Your turn', 'listen');
        const blob = await pushToTalk();
        setStatus('Listening back', 'wait');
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
        setStatus('Type your answer', 'listen');
        answer = await typedAnswer(); typed = true;
      }
    }
    showCaption($('caption'), 'user', answer);
    addTranscript('Founder', answer);

    // everyone reacts with a cue, then the questioner replies while the others look at them
    setStatus(`${INVESTOR_INFO[inv].name} is thinking`, 'wait');
    panel.setThinking(inv, true);
    let res;
    try { res = await api('/api/answer', { investor: inv, question, answer, pitch: pitchText, startup: startupText() }); }
    catch (e) { res = { reply: 'Thank you.', cues: {}, fallbacks: INVESTOR_IDS, ms: 0 }; log('error', { where: 'answer', message: String(e) }); }
    const replyAudio = fetchSpeech(inv, res.reply); // loads while the faces react
    panel.setThinking(inv, false);
    const tResult = Date.now();
    const shown = {};
    await Promise.all(INVESTOR_IDS.map(id => {
      const label = res.cues[id];
      if (!CUES.includes(label)) return null;
      cueCounts[id][label]++;
      return panel.cue(id, label, t => { shown[id] = t; });
    }));
    log('qa_cues', { phase: 'qa', asker: inv, question, line: answer, attempts, typed, cues: res.cues,
      fallbacks: res.fallbacks, llm_ms: res.ms, t_result: tResult, shown_at: shown });
    panel.lookAt(inv);
    addTranscript(INVESTOR_INFO[inv].name, res.reply);
    setStatus(`${INVESTOR_INFO[inv].name} is replying`, '');
    await say(panel, inv, res.reply, $('caption'), replyAudio);
    log('qa_reply', { investor: inv, reply: res.reply });
    panel.setLean(inv, false);
    markAsker(null);
    await sleep(600);
  }
  panel.allLookAtUser();
}

function pushToTalk() {
  return new Promise(resolve => {
    show('ptt');
    const btn = $('btn-ptt');
    let rec, chunks = [], recording = false, t0;
    const start = () => {
      if (recording) return; recording = true; chunks = []; t0 = Date.now();
      rec = new MediaRecorder(stream);
      rec.ondataavailable = e => chunks.push(e.data); rec.start();
      setStatus('Recording. Let go when you are done.', 'live');
      btn.classList.add('rec');
      $('ptt-text').innerHTML = '<b>Recording.</b><br>Let go when you are done.';
    };
    const stop = () => {
      if (!recording) return; recording = false;
      rec.onstop = () => { cleanup(); resolve(new Blob(chunks, { type: rec.mimeType || 'audio/webm' })); };
      rec.stop(); log('ptt', { ms: Date.now() - t0 });
    };
    const kd = e => { if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) start(); } };
    const ku = e => { if (e.code === 'Space') { e.preventDefault(); stop(); } };
    const pd = e => { e.preventDefault(); start(); };
    const pu = () => stop();
    const cleanup = () => {
      window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku);
      btn.removeEventListener('pointerdown', pd); window.removeEventListener('pointerup', pu);
      btn.classList.remove('rec');
      $('ptt-text').innerHTML = '<b>Hold <kbd>Space</kbd> while you answer,</b><br>or press and hold the button.';
      show('ptt', false);
    };
    window.addEventListener('keydown', kd); window.addEventListener('keyup', ku);
    btn.addEventListener('pointerdown', pd); window.addEventListener('pointerup', pu);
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
  setStatus('The investors are deciding', 'wait');
  INVESTOR_IDS.forEach(id => panel.setThinking(id, true));
  let v;
  try {
    v = await api('/api/verdicts', { transcript: transcript.map(t => `${t.who}: ${t.text}`).join('\n'),
      cue_counts: cueCounts, startup: startupText() });
  } catch (e) {
    v = Object.fromEntries(INVESTOR_IDS.map(id => [id, { decision: 'out', line: "I'm out for now, but thank you." }]));
    log('error', { where: 'verdicts', message: String(e) });
  }
  const lines = Object.fromEntries(INVESTOR_IDS.map(id => [id, fetchSpeech(id, v[id].line)]));
  await Promise.race([Promise.all(Object.values(lines)), sleep(12000)]);
  INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
  log('verdicts', { verdicts: v, cue_counts: cueCounts });
  for (const id of INVESTOR_IDS) {
    panel.setLean(id, true); panel.lookAt(id);
    setStatus(`${INVESTOR_INFO[id].name} decides`, '');
    panel.showVerdict(id, v[id].decision);
    addTranscript(INVESTOR_INFO[id].name, `${v[id].decision.toUpperCase()}: ${v[id].line}`);
    await say(panel, id, v[id].line, $('caption'), lines[id]);
    panel.setLean(id, false);
    await sleep(700);
  }
  panel.allLookAtUser();
  setStatus('Done', '');
  await sleep(1800);
  return v;
}

function showEnd(v) {
  show('s-room', false); show('s-end');
  document.body.classList.remove('in-room');
  $('verdict-cards').innerHTML = INVESTOR_IDS.map(id => `
    <article style="--c:${INVESTOR_INFO[id].color}">
      <h3>${speakerName(id)} <span class="verdict-badge ${v[id].decision}">${v[id].decision === 'in' ? "I'm in" : "I'm out"}</span></h3>
      <p class="faint" style="margin:2px 0 10px">${INVESTOR_INFO[id].role}</p>
      <p class="line"></p>
    </article>`).join('');
  $('verdict-cards').querySelectorAll('.line').forEach((p, i) => { p.textContent = v[INVESTOR_IDS[i]].line; });
  const link = $('next-link');
  if (fromTest) { link.href = `test.html?p=${encodeURIComponent(pid)}&done=session`; link.textContent = 'Back to the test runner'; }
  else link.href = `replay.html?p=${encodeURIComponent(pid)}`;
}
