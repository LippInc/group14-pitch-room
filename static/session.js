// The Pitch Room - continuous studio session: check-in -> choose startup -> prepare -> pitch -> Q&A -> verdicts.
import { Panel, INVESTOR_IDS, INVESTOR_INFO } from './investors.js';
import { STARTUPS } from './content.js';
import { api, transcribe, say, fetchSpeech, makeLogger, sleep, renderTopbar, micLevel, params, speakerName } from './common.js';

// ------------------------------------------------------------- settings (tune these in team tests)
const SETTINGS = {
  prepSeconds: 180,
  pitchSeconds: 120,         // soft limit: the timer turns red
  pitchHardStop: 150,        // the pitch ends automatically here
  pauseMs: 1050,             // silence that counts as a pause (long enough not to chop mid-sentence)
  minSpeechMs: 1200,         // speech needed before a pause triggers a nod + LLM cue
  qaOrder: ['numbers', 'cautious', 'vision'],
};

const $ = id => document.getElementById(id);
const show = (id, on = true) => $(id).classList.toggle('hidden', !on);
const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const CUES = ['nod', 'tilt', 'frown', 'smile'];

// Clean 16 kHz mono WAV encoder from raw Float32 PCM (avoids WebM/Opus compression & MediaRecorder cut gaps)
function encodeWav(chunks, inRate, outRate = 16000) {
  let total = 0;
  for (const c of chunks) total += c.length;
  if (!total) return new Blob([], { type: 'audio/wav' });
  const merged = new Float32Array(total);
  let off = 0;
  for (const c of chunks) { merged.set(c, off); off += c.length; }
  const ratio = inRate / outRate;
  const outLen = Math.max(1, Math.floor(total / ratio));
  const buf = new ArrayBuffer(44 + outLen * 2);
  const v = new DataView(buf);
  const str = (p, s) => { for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + outLen * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, outRate, true); v.setUint32(28, outRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, outLen * 2, true);
  for (let i = 0; i < outLen; i++) {
    const idx = i * ratio;
    const i0 = Math.floor(idx), i1 = Math.min(total - 1, i0 + 1), frac = idx - i0;
    const s = Math.max(-1, Math.min(1, merged[i0] + (merged[i1] - merged[i0]) * frac));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

// Continuous PCM mic tap: zero drop gaps between chunks and a 350 ms pre-roll so opening consonants aren't clipped
function createPcmTap(ctx, mediaStream, onFrame) {
  const src = ctx.createMediaStreamSource(mediaStream);
  const proc = ctx.createScriptProcessor(2048, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  proc.onaudioprocess = e => {
    const data = e.inputBuffer.getChannelData(0);
    onFrame(new Float32Array(data));
  };
  src.connect(proc);
  proc.connect(mute);
  mute.connect(ctx.destination);
  return () => {
    proc.onaudioprocess = null;
    try { src.disconnect(); proc.disconnect(); mute.disconnect(); } catch { /* ignore */ }
  };
}

const VIEWS = ['v-checkin', 'v-choose', 'v-prepare', 'v-live', 'v-end'];
function showView(id) {
  for (const v of VIEWS) show(v, v === id);
}

const fromTest = params().get('from') === 'test';
let pid = 'P01', log, startup, stream;
let consentOk = false, headsetOk = false;
const pitchLines = [];                         // transcribed stretches of the pitch
let fullPitchText = '';                        // unbroken full-pitch transcript for Q&A and verdicts
const cueCounts = Object.fromEntries(INVESTOR_IDS.map(id => [id, { nod: 0, tilt: 0, frown: 0, smile: 0 }]));
const transcript = [];                         // [{who, text}]

const sttHint = () => {
  if (!startup) return '';
  return startup.id === 'studynest' ? `${startup.name} in Leiden` : startup.name;
};

renderTopbar('index.html');
if (params().get('p')) $('pid').value = params().get('p');

// One studio panel mounted permanently in the left stage
const panel = new Panel($('stage'));
panel.allLookAtUser();

// Browser check: only warn if not Chromium-based (Chrome/Edge)
if (!/Chrome|Edg/i.test(navigator.userAgent)) show('browser-warn', true);

function addTranscript(who, text) {
  transcript.push({ who, text });
  const li = document.createElement('li');
  const b = document.createElement('b');
  b.textContent = who;
  li.append(b, document.createTextNode(text));
  $('transcript').appendChild(li);
  $('live-feed').scrollTop = $('live-feed').scrollHeight;
}

// ------------------------------------------------------------- 1. check-in gate
function updateGate() {
  pid = $('pid').value.trim() || 'P00';
  $('gate-consent').setAttribute('aria-pressed', String(consentOk));
  $('gate-headset').setAttribute('aria-pressed', String(headsetOk));
  const ready = $('pid').value.trim().length > 0 && consentOk && headsetOk;
  $('btn-enter').disabled = !ready;
  $('btn-enter').textContent = ready ? 'Enter the Pitch Room' : 'Complete both checks to enter';
}

$('pid').oninput = updateGate;
$('gate-consent').onclick = () => { consentOk = !consentOk; updateGate(); };
$('gate-headset').onclick = () => { headsetOk = !headsetOk; updateGate(); };
updateGate();

$('btn-enter').onclick = async () => {
  pid = $('pid').value.trim() || 'P00';
  show('mic-error', false);
  // Request clean headset mic audio without aggressive browser noise suppression clipping consonants
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 },
    });
  } catch (e) {
    $('mic-error').textContent = 'The microphone is blocked or missing. Allow it in the address bar, check the headset, then try again.';
    show('mic-error', true);
    return;
  }
  panel.ensureAudio();
  $('studio-stage').classList.remove('dim');
  showView('v-choose');
};

// ------------------------------------------------------------- 2. choose startup
let chosen = null;
function cardHTML(s) {
  return `<h3>${s.name}</h3><div class="one">${s.pitch}</div><ul>${s.facts.map(f => `<li>${f}</li>`).join('')}</ul>`;
}
for (const s of STARTUPS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'startup-chip';
  b.setAttribute('aria-pressed', 'false');
  b.textContent = s.name;
  b.onclick = () => {
    chosen = s;
    document.querySelectorAll('#cards .startup-chip').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    $('chosen-card').innerHTML = cardHTML(s);
    show('chosen-wrap', true);
    $('btn-prepare').disabled = false;
    $('btn-prepare').textContent = `Start preparing ${s.name}`;
  };
  $('cards').appendChild(b);
}
const startupText = () => `${startup.name}: ${startup.pitch} Facts: ${startup.facts.join('; ')}`;
const welcomeText = () => `Welcome. We're ready for your pitch on ${startup.name}. Go ahead whenever you're ready.`;
let welcomeAudio = null; // pre-fetched during prepare time

$('btn-prepare').onclick = () => {
  startup = chosen;
  log = makeLogger(pid);
  welcomeAudio = fetchSpeech('numbers', welcomeText());
  log('session_start', {
    startup: startup.id, settings: SETTINGS,
    consent_checked: consentOk, headset_checked: headsetOk,
  });
  showView('v-prepare');
  $('prep-card').innerHTML = cardHTML(startup);
  const stopMeter = micLevel(stream, v => {
    $('prep-meter').style.width = `${Math.round(v * 100)}%`;
    if (v > 0.12) $('mic-hint').textContent = 'Microphone looks good.';
  });
  let left = SETTINGS.prepSeconds;
  $('prep-timer').textContent = fmt(left);
  const t = setInterval(() => {
    left--;
    $('prep-timer').textContent = fmt(Math.max(0, left));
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

// ------------------------------------------------------------- 3. the live room
async function runRoom() {
  showView('v-live');
  panel.ensureAudio();
  panel.allLookAtUser();
  setStep('pitch');
  log('prepare_end');
  await sleep(200);
  addTranscript(INVESTOR_INFO.numbers.name, welcomeText());
  await say(panel, 'numbers', welcomeText(), null, welcomeAudio);
  await runPitch();
  setStep('qa');
  await runQA();
  setStep('verdict');
  const v = await runVerdicts();
  log('session_end');
  stream.getTracks().forEach(t => t.stop());
  showEnd(v);
}

// ------------------------------------------------------------- pitch: open mic, nods at pauses, LLM cues
const pending = new Set();

function runPitch() {
  return new Promise(resolve => {
    setStatus('Microphone is open.', 'live');
    show('pitch-ctl', true); show('pitch-timer', true);
    log('pitch_start');

    const ctx = panel.ensureAudio();
    const meter = $('room-meter').firstElementChild;
    const frameMs = (2048 / ctx.sampleRate) * 1000;
    const preRollMax = Math.max(4, Math.ceil(350 / frameMs));

    // Noise floor ONLY adapts during quiet frames (!hasVoice) so continuous speech never raises the threshold above your voice.
    let floor = 0.006;
    let preRoll = [], utterance = [], fullPitchFrames = [], hasVoice = false, startedPitch = false;
    let speechMs = 0, silenceMs = 0, nodTurn = 0, ended = false, emptyWarned = false;
    const t0 = Date.now();

    const stopTap = createPcmTap(ctx, stream, frame => {
      if (ended) return;
      let sum = 0; for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
      const rms = Math.sqrt(sum / frame.length);
      meter.style.width = `${Math.min(100, rms * 900)}%`;

      // Hysteresis thresholds: higher to start speech, lower to stay in speech through soft syllables
      const startThresh = Math.max(0.015, floor * 3.0);
      const keepThresh = Math.max(0.009, floor * 1.9);
      const isSpeech = hasVoice ? rms > keepThresh : rms > startThresh;

      if (!hasVoice && rms < Math.max(0.02, floor * 2.2)) {
        floor = floor * 0.94 + rms * 0.06;
      }

      if (startedPitch) fullPitchFrames.push(frame);

      if (isSpeech) {
        if (!hasVoice) {
          utterance = preRoll.slice();
          if (!startedPitch) {
            startedPitch = true;
            fullPitchFrames = preRoll.slice();
          }
          hasVoice = true;
        }
        utterance.push(frame);
        speechMs += frameMs;
        silenceMs = 0;
      } else {
        if (hasVoice) {
          utterance.push(frame);
          silenceMs += frameMs;
        } else {
          preRoll.push(frame);
          if (preRoll.length > preRollMax) preRoll.shift();
        }
      }

      if (hasVoice && silenceMs >= SETTINGS.pauseMs && speechMs >= SETTINGS.minSpeechMs) {
        const tPause = Date.now();
        const nodder = INVESTOR_IDS[nodTurn++ % 3];
        panel.cue(nodder, 'nod');
        log('pause_nod', { investor: nodder, t_pause: tPause });
        const blob = encodeWav(utterance, ctx.sampleRate);
        utterance = [];
        preRoll = [];
        hasVoice = false;
        speechMs = 0;
        silenceMs = 0;
        track(handleChunk(blob, tPause));
      }
    });

    const timer = setInterval(() => {
      const s = (Date.now() - t0) / 1000;
      $('pitch-timer').textContent = `${fmt(s)} / ${fmt(SETTINGS.pitchSeconds)}`;
      $('pitch-timer').classList.toggle('over', s > SETTINGS.pitchSeconds);
      if (s > SETTINGS.pitchHardStop) finish('time');
    }, 250);

    const finish = async (why) => {
      if (ended) return; ended = true;
      clearInterval(timer); stopTap();
      show('pitch-ctl', false); show('pitch-timer', false);
      log('pitch_end', { reason: why });
      setStatus('The investors are thinking', 'wait');
      INVESTOR_IDS.forEach(id => panel.setThinking(id, true));
      let chunkCount = nodTurn;
      if (hasVoice && utterance.length && speechMs >= 300) {
        const blob = encodeWav(utterance, ctx.sampleRate);
        if (blob.size > 3000) { chunkCount++; track(handleChunk(blob, Date.now())); }
      }
      // Only re-transcribe the full unbroken pitch when multiple chunks occurred (avoids an extra STT call on 1-chunk pitches)
      const fullWav = chunkCount > 1 && fullPitchFrames.length ? encodeWav(fullPitchFrames, ctx.sampleRate) : null;
      fullPitchFrames = [];
      utterance = [];
      preRoll = [];
      const fullJob = fullWav
        ? transcribe(fullWav, sttHint()).then(r => { if (r.text) fullPitchText = r.text; }).catch(() => {})
        : Promise.resolve();
      await Promise.race([Promise.all([...pending, fullJob]), sleep(10000)]);
      await sleep(150);
      INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
      resolve();
    };
    $('btn-endpitch').onclick = () => {
      if (!pitchLines.length && speechMs < 400 && !pending.size && !emptyWarned) {
        emptyWarned = true;
        setStatus("We haven't heard your pitch yet. Speak, or click \"I'm done\" again to skip to Q&A.", 'wait');
        return;
      }
      finish('button');
    };
  });
}

function track(p) { pending.add(p); p.finally(() => pending.delete(p)); }

async function handleChunk(blob, tPause) {
  try {
    const stt = await transcribe(blob, sttHint());
    const text = stt.text;
    if (!text || text.split(/\s+/).length < 2) { log('pitch_chunk_empty', { t_pause: tPause, stt_ms: stt.ms }); return; }
    pitchLines.push(text);
    addTranscript('You (pitch)', text);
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

// ------------------------------------------------------------- Q&A with push-to-talk
function markAsker(id) {
  panel.svg.querySelectorAll('.plate').forEach(p => p.classList.toggle('target', p.dataset.id === id));
}

async function runQA() {
  const asked = [];
  const history = [];
  const pitchText = fullPitchText || pitchLines.join(' ');
  for (const inv of SETTINGS.qaOrder) {
    panel.setLean(inv, true); panel.lookAt(inv); panel.setThinking(inv, true);
    markAsker(inv);
    setStatus(`${INVESTOR_INFO[inv].name} has a question`, 'wait');
    let question;
    try { question = (await api('/api/question', { investor: inv, pitch: pitchText, startup: startupText(), asked, history })).question; }
    catch (e) { question = 'What is the biggest risk for your startup?'; log('error', { where: 'question', message: String(e) }); }
    asked.push(question);
    const audio = fetchSpeech(inv, question);
    await audio;
    panel.setThinking(inv, false);
    log('qa_question', { investor: inv, question });
    addTranscript(INVESTOR_INFO[inv].name, question);
    await say(panel, inv, question, null, audio);

    let answer = '', attempts = 0, typed = false, res = null;
    while (!res) {
      panel.allLookAtUser(); panel.setLean(inv, true);
      if (attempts < 2) {
        setStatus(attempts ? 'Hold Space while you speak.' : 'Your turn', 'listen');
        const { blob, ms: holdMs } = await pushToTalk();
        setStatus('Listening back', 'wait');
        panel.setThinking(inv, true);
        const stt = holdMs < 350 ? { text: '' } : await transcribe(blob, sttHint()).catch(() => ({ text: '' }));
        attempts++;
        if (!stt.text || stt.text.split(/\s+/).length < 2) {
          panel.setThinking(inv, false);
          log('qa_misheard', { investor: inv, attempt: attempts, text: stt.text || '', reason: holdMs < 350 ? 'short_tap' : 'empty_stt' });
          const msg = attempts === 1 ? "Sorry, I didn't catch that. Could you say it again?"
            : "I still didn't catch that. Could you type your answer instead?";
          addTranscript(INVESTOR_INFO[inv].name, msg);
          await say(panel, inv, msg, null);
          continue;
        }
        setStatus(`${INVESTOR_INFO[inv].name} is thinking`, 'wait');
        try {
          const candidate = await api('/api/answer', { investor: inv, question, answer: stt.text, pitch: pitchText, startup: startupText(), history, typed: false });
          if (candidate.understood === false) {
            panel.setThinking(inv, false);
            log('qa_misheard', { investor: inv, attempt: attempts, text: stt.text, reason: 'nonsense' });
            const msg = attempts === 1 ? "Sorry, I didn't catch that. Could you say it again?"
              : "I still didn't catch that. Could you type your answer instead?";
            addTranscript(INVESTOR_INFO[inv].name, msg);
            await say(panel, inv, msg, null);
            continue;
          }
          answer = stt.text;
          res = candidate;
        } catch (e) {
          answer = stt.text;
          res = { reply: 'Thank you.', cues: {}, fallbacks: INVESTOR_IDS, ms: 0 };
          log('error', { where: 'answer', message: String(e) });
        }
      } else {
        setStatus('Type your answer', 'listen');
        answer = await typedAnswer(); typed = true;
        setStatus(`${INVESTOR_INFO[inv].name} is thinking`, 'wait');
        panel.setThinking(inv, true);
        try { res = await api('/api/answer', { investor: inv, question, answer, pitch: pitchText, startup: startupText(), history, typed: true }); }
        catch (e) { res = { reply: 'Thank you.', cues: {}, fallbacks: INVESTOR_IDS, ms: 0 }; log('error', { where: 'answer', message: String(e) }); }
      }
    }
    addTranscript('You', answer);
    history.push({ investor: INVESTOR_INFO[inv].name, question, answer });

    const replyAudio = fetchSpeech(inv, res.reply);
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
    await say(panel, inv, res.reply, null, replyAudio);
    log('qa_reply', { investor: inv, reply: res.reply });
    panel.setLean(inv, false);
    markAsker(null);
    await sleep(250);
  }
  panel.allLookAtUser();
}

function pushToTalk() {
  return new Promise(resolve => {
    show('ptt', true);
    const btn = $('btn-ptt');
    const ctx = panel.ensureAudio();
    let chunks = [], stopTap = null, recording = false, t0;
    const start = () => {
      if (recording) return; recording = true; chunks = []; t0 = Date.now();
      stopTap = createPcmTap(ctx, stream, frame => chunks.push(frame));
      setStatus('Recording. Let go when you are done.', 'live');
      btn.classList.add('rec');
      $('ptt-text').innerHTML = '<b>Recording.</b><br>Let go when you are done.';
    };
    const stop = () => {
      if (!recording) return; recording = false;
      const ms = Date.now() - t0;
      if (stopTap) { stopTap(); stopTap = null; }
      cleanup();
      log('ptt', { ms });
      resolve({ blob: encodeWav(chunks, ctx.sampleRate), ms });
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
    show('typed', true); $('typed-input').value = ''; $('typed-input').focus();
    const done = () => {
      const v = $('typed-input').value.trim(); if (!v) return;
      show('typed', false); $('btn-typed').onclick = null; $('typed-input').onkeydown = null; resolve(v);
    };
    $('btn-typed').onclick = done;
    $('typed-input').onkeydown = e => { if (e.key === 'Enter') done(); };
  });
}

// ------------------------------------------------------------- verdicts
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
    await say(panel, id, v[id].line, null, lines[id]);
    panel.setLean(id, false);
    await sleep(700);
  }
  panel.allLookAtUser();
  setStatus('Done', '');
  await sleep(600);
  return v;
}

function showEnd(v) {
  showView('v-end');
  $('verdict-cards').innerHTML = INVESTOR_IDS.map(id => `
    <article>
      <h3>${speakerName(id)} <span class="verdict-badge ${v[id].decision}">${v[id].decision === 'in' ? "I'm in" : "I'm out"}</span></h3>
      <p class="faint" style="margin:2px 0 0">${INVESTOR_INFO[id].role}</p>
      <p class="line"></p>
    </article>`).join('');
  $('verdict-cards').querySelectorAll('.line').forEach((p, i) => { p.textContent = v[INVESTOR_IDS[i]].line; });
  const link = $('next-link');
  if (fromTest) { link.href = `test.html?p=${encodeURIComponent(pid)}&done=session`; link.textContent = 'Back to the test runner'; }
  else link.href = `replay.html?p=${encodeURIComponent(pid)}`;
}
