// The Pitch Room - continuous studio session: check-in -> choose startup -> prepare -> pitch -> Q&A -> verdicts -> inline replay -> quick wrap-up.
import { Panel, INVESTOR_IDS, INVESTOR_INFO } from './investors.js';
import { STARTUPS } from './content.js';
import {
  api, transcribe, say, fetchSpeech, makeLogger, sleep, renderTopbar, micLevel, params, speakerName,
  encodeWav, createPcmTap, pickReplayMoments, answerCard, showWatchingCard, autoCode, mountWrapupWizard,
} from './common.js';

// ------------------------------------------------------------- settings (tune these in team tests)
const SETTINGS = {
  pitchSeconds: 120,         // soft limit: the timer turns red
  pitchHardStop: 150,        // the pitch ends automatically here
  silenceNudgeSeconds: 20,   // initial silence before an investor gently checks in
  pauseMs: 1350,             // silence that counts as a pause (long enough not to chop mid-sentence)
  minSpeechMs: 1200,         // speech needed before a pause triggers a nod + LLM cue
  minCueWords: 4,            // carry shorter fragments forward instead of reacting to 2-3 word stubs
  pttTailMs: 250,            // keep recording briefly after releasing Space so final syllables aren't clipped
  qaOrder: ['numbers', 'cautious', 'vision'],
};

const $ = id => document.getElementById(id);
const show = (id, on = true) => $(id).classList.toggle('hidden', !on);
const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const CUES = ['nod', 'tilt', 'frown', 'smile'];

const VIEWS = ['v-checkin', 'v-prepare', 'v-live', 'v-end', 'v-replay', 'v-wrapup', 'v-done'];
function showView(id) {
  for (const v of VIEWS) show(v, v === id);
}

const fromTest = params().get('from') === 'test';
const readyFromHub = params().get('ready') === '1';
let pid = 'P01', log, startup, stream;
let consentOk = readyFromHub, headsetOk = readyFromHub;
const pitchLines = [];                         // transcribed stretches of the pitch
let fullPitchText = '';                        // unbroken full-pitch transcript for Q&A and verdicts
let carryFragment = '';                        // short (<4 word) fragment held until the next chunk arrives
const cueCounts = Object.fromEntries(INVESTOR_IDS.map(id => [id, { nod: 0, tilt: 0, frown: 0, smile: 0 }]));
const transcript = [];                         // [{who, text}]
const sessionCueEvents = [];                   // in-memory LLM cue events for instant inline replay

const sttHint = () => {
  if (!startup) return '';
  return startup.id === 'studynest' ? `${startup.name}, Leiden` : startup.name;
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
  return li;
}

// The question being asked sits in the pinned box above the transcript; its transcript row stays hidden
// until the next question replaces the pin, so the same text never shows twice on screen.
let pinnedQuestionRow = null;
function releasePinnedQuestion() {
  if (pinnedQuestionRow) pinnedQuestionRow.classList.remove('hidden');
  pinnedQuestionRow = null;
}

// ------------------------------------------------------------- 1. check-in / welcome
if (readyFromHub) {
  $('checkin-title').textContent = 'Welcome to The Pitch Room';
  $('checkin-sub').textContent = 'Put on your headset, then step in to pick a fictional startup.';
  show('checkin-admin', false);
  show('checkin-welcome', true);
}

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

async function acquireMicStream() {
  // Request clean headset mic audio without aggressive browser noise suppression clipping consonants
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 },
  });
}

function stopMicStream() {
  if (!stream) return;
  stream.getTracks().forEach(t => t.stop());
  stream = null;
}

function resetSessionState() {
  pitchLines.length = 0;
  fullPitchText = '';
  carryFragment = '';
  transcript.length = 0;
  sessionCueEvents.length = 0;
  $('transcript').replaceChildren();
  for (const id of INVESTOR_IDS) {
    for (const c of CUES) cueCounts[id][c] = 0;
  }
  panel.reset();
}

$('btn-enter').onclick = async () => {
  pid = $('pid').value.trim() || 'P00';
  show('mic-error', false);
  try {
    stream = await acquireMicStream();
  } catch (e) {
    $('mic-error').textContent = 'The microphone is blocked or missing. Allow it in the address bar, check the headset, then try again.';
    show('mic-error', true);
    return;
  }
  panel.ensureAudio();
  $('studio-stage').classList.remove('dim');
  openPrepareScreen();
};

// ------------------------------------------------------------- 2. pick startup & prepare (merged)
let chosen = STARTUPS[0];
const welcomeAudioCache = new Map();
function cardHTML(s) {
  return `<h3>${s.name}</h3><div class="one">${s.pitch}</div><ul>${s.facts.map(f => `<li>${f}</li>`).join('')}</ul>`;
}
const startupText = () => `${startup.name}: ${startup.pitch} Facts: ${startup.facts.join('; ')}`;
const welcomeTextFor = s => `Welcome. We're ready for your pitch on ${s.name}. Go ahead whenever you're ready.`;
const welcomeText = () => welcomeTextFor(startup);
let welcomeAudio = null;

function selectStartup(s) {
  chosen = s;
  document.querySelectorAll('#cards .startup-chip').forEach(x => {
    x.setAttribute('aria-pressed', String(x.dataset.id === s.id));
  });
  $('prep-card').innerHTML = cardHTML(s);
  $('btn-pitch').textContent = `Start pitch with ${s.name}`;
  if (!welcomeAudioCache.has(s.id)) {
    welcomeAudioCache.set(s.id, fetchSpeech('numbers', welcomeTextFor(s)));
  }
}

for (const s of STARTUPS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'startup-chip';
  b.dataset.id = s.id;
  b.setAttribute('aria-pressed', 'false');
  b.textContent = s.name;
  b.onclick = () => selectStartup(s);
  $('cards').appendChild(b);
}

function openPrepareScreen() {
  showView('v-prepare');
  selectStartup(chosen || STARTUPS[0]);
  const stopMeter = micLevel(stream, v => {
    $('prep-meter').style.width = `${Math.round(v * 100)}%`;
    if (v > 0.12) $('mic-hint').textContent = 'Microphone looks good.';
  });
  $('btn-pitch').onclick = () => {
    stopMeter();
    startup = chosen;
    log = makeLogger(pid);
    welcomeAudio = welcomeAudioCache.get(startup.id) || fetchSpeech('numbers', welcomeText());
    $('live-pitch-card').innerHTML = cardHTML(startup);
    $('live-qa-card').innerHTML = cardHTML(startup);
    $('qa-facts-summary').textContent = `Startup facts (${startup.name})`;
    log('session_start', {
      startup: startup.id, settings: SETTINGS,
      consent_checked: consentOk, headset_checked: headsetOk,
    });
    runRoom();
  };
}

function setStatus(text, dot = '') { $('status').textContent = text; $('dot').className = 'dot ' + dot; }
function setStep(step, { skippedQa = false } = {}) {
  const order = ['pitch', 'qa', 'verdict'];
  document.querySelectorAll('#stepper li').forEach(li => {
    if (skippedQa && li.dataset.step === 'qa') { li.className = 'skipped'; return; }
    const i = order.indexOf(li.dataset.step), now = order.indexOf(step);
    li.className = i < now ? 'done' : i === now ? 'now' : '';
  });
  show('live-pitch-facts', step === 'pitch');
  show('live-qa-facts', step === 'qa');
  if (step !== 'qa') { show('qa-pin', false); releasePinnedQuestion(); }
  if (step === 'qa') {
    $('live-qa-facts').open = false;
    $('transcript').replaceChildren();
  }
  show('transcript', step !== 'pitch');
}

// ------------------------------------------------------------- 3. the live room
async function runRoom({ isRetry = false } = {}) {
  if (isRetry) {
    resetSessionState();
    if (!stream) {
      try { stream = await acquireMicStream(); }
      catch (e) {
        setStatus('Microphone unavailable. Refresh and check permissions.', 'wait');
        return;
      }
    }
    log('session_start', {
      startup: startup.id, settings: SETTINGS,
      consent_checked: consentOk, headset_checked: headsetOk, retry: true,
    });
  }
  showView('v-live');
  panel.ensureAudio();
  panel.allLookAtUser();
  setStep('pitch');
  log('prepare_end');
  await sleep(200);
  const opener = isRetry
    ? `Welcome back. Whenever you're ready, let's hear your pitch on ${startup.name}.`
    : welcomeText();
  addTranscript(INVESTOR_INFO.numbers.name, opener);
  await say(panel, 'numbers', opener, null, isRetry ? null : welcomeAudio);

  const pitchOutcome = await runPitchLoop();

  if (pitchOutcome.presented) {
    setStep('qa');
    await runQA();
    setStep('verdict');
    const v = await runVerdicts({ noPitch: false });
    log('session_end', { pitch_presented: true });
    stopMicStream();
    showEnd(v, { noPitch: false });
  } else {
    setStep('verdict', { skippedQa: true });
    const v = await runVerdicts({ noPitch: true });
    log('session_end', { pitch_presented: false, reason: pitchOutcome.reason });
    stopMicStream();
    showEnd(v, { noPitch: true });
  }
}

// ------------------------------------------------------------- pitch: open mic, nods at pauses, LLM cues
const pending = new Set();
let chunkChain = Promise.resolve();

async function runPitchLoop() {
  const checkHistory = [];
  let attempt = 1;

  while (true) {
    const res = await runPitch({ attempt, checkHistory });

    if (res.reason === 'give_up') {
      INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
      log('pitch_check', { attempt, reason: 'give_up', status: 'declined', pitch: '' });
      return { presented: false, reason: 'give_up' };
    }

    if (res.serverError && !res.text) {
      INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
      $('live-error').textContent = 'Could not reach the Pitch Room server to transcribe your pitch. Make sure `python server.py` is running, then try pitching again.';
      show('live-error', true);
      setStatus('Server connection lost', 'wait');
      await sleep(250);
      pitchLines.length = 0;
      fullPitchText = '';
      continue;
    }

    setStatus('The investors are thinking', 'wait');
    INVESTOR_IDS.forEach(id => panel.setThinking(id, true));

    let check;
    try {
      check = await api('/api/pitch_check', {
        pitch: res.text,
        startup: startupText(),
        attempt,
        reason: res.reason,
        history: checkHistory,
      });
      show('live-error', false);
    } catch (e) {
      log('error', { where: 'pitch_check', message: String(e) });
      const words = res.text.trim().split(/\s+/).filter(Boolean).length;
      if (words >= 5) {
        check = { status: 'pitched', speaker: 'numbers', cues: {}, line: '' };
      } else {
        INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
        $('live-error').textContent = 'Could not reach the Pitch Room server. Make sure `python server.py` is running, then try pitching again.';
        show('live-error', true);
        setStatus('Server connection lost', 'wait');
        await sleep(250);
        pitchLines.length = 0;
        fullPitchText = '';
        continue;
      }
    }

    log('pitch_check', {
      attempt,
      reason: res.reason,
      pitch: res.text,
      status: check.status,
      speaker: check.speaker,
      cues: check.cues,
      line: check.line,
      llm_ms: check.ms,
    });

    if (check.status === 'pitched') {
      INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
      return { presented: true, reason: res.reason };
    }

    if (check.status === 'declined') {
      INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
      if (check.cues) {
        await Promise.all(INVESTOR_IDS.map(id => {
          const label = check.cues[id];
          return CUES.includes(label) ? panel.cue(id, label) : null;
        }));
      }
      return { presented: false, reason: 'no_pitch' };
    }

    // status === 'needs_pitch': panel responds dynamically in character and re-opens the floor
    const sp = INVESTOR_IDS.includes(check.speaker) ? check.speaker : 'vision';
    const line = check.line || "We haven't heard your pitch yet — go ahead whenever you're ready.";
    const audio = fetchSpeech(sp, line);
    await audio;
    INVESTOR_IDS.forEach(id => panel.setThinking(id, false));

    panel.setLean(sp, true);
    panel.lookAt(sp);
    markAsker(sp);
    setStatus(`${INVESTOR_INFO[sp].name} is speaking`, '');

    if (check.cues) {
      INVESTOR_IDS.forEach(id => {
        const label = check.cues[id];
        if (CUES.includes(label)) panel.cue(id, label);
      });
    }

    addTranscript(INVESTOR_INFO[sp].name, line);
    await say(panel, sp, line, null, audio);

    panel.setLean(sp, false);
    markAsker(null);
    panel.allLookAtUser();

    checkHistory.push({
      founder: res.text || '(silence)',
      speaker: INVESTOR_INFO[sp].name,
      speaker_id: sp,
      line,
    });

    // Clear non-pitch lines so the real pitch starts clean for Q&A
    pitchLines.length = 0;
    fullPitchText = '';
    carryFragment = '';
    attempt++;
    await sleep(200);
  }
}

function runPitch({ attempt = 1, checkHistory = [] } = {}) {
  carryFragment = '';
  chunkChain = Promise.resolve();
  return new Promise(resolve => {
    setStatus(attempt > 1 ? 'Microphone is open — go ahead with your pitch.' : 'Microphone is open.', 'live');
    show('pitch-ctl', true); show('pitch-timer', true);
    show('btn-skip-pitch', attempt > 1);
    $('btn-endpitch').disabled = false;
    $('btn-skip-pitch').disabled = false;
    $('pitch-timer').textContent = `0:00 / ${fmt(SETTINGS.pitchSeconds)}`;
    $('pitch-timer').classList.remove('over');
    log('pitch_start', { attempt });

    const ctx = panel.ensureAudio();
    const meter = $('room-meter').firstElementChild;
    const frameMs = (2048 / ctx.sampleRate) * 1000;
    const preRollMax = Math.max(4, Math.ceil(350 / frameMs));

    // Noise floor ONLY adapts during quiet frames (!hasVoice) so continuous speech never raises the threshold above your voice.
    let floor = 0.004;
    let preRoll = [], utterance = [], fullPitchFrames = [], allPitchFrames = [];
    let hasVoice = false, startedPitch = false, peakRms = 0, sttErrors = 0;
    let speechMs = 0, silenceMs = 0, nodTurn = 0, ended = false;
    let pausedForNudge = false, nudged = false, nudgeInFlight = false;
    let elapsedMs = 0, lastTick = Date.now();

    const stopTap = createPcmTap(ctx, stream, frame => {
      if (ended || pausedForNudge) return;
      allPitchFrames.push(frame);
      let sum = 0; for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
      const rms = Math.sqrt(sum / frame.length);
      if (rms > peakRms) peakRms = rms;
      meter.style.width = `${Math.min(100, rms * 900)}%`;

      // Hysteresis thresholds: sensitive enough for soft headset mics while still separating pauses
      const startThresh = Math.max(0.008, floor * 2.5);
      const keepThresh = Math.max(0.005, floor * 1.6);
      const isSpeech = hasVoice ? rms > keepThresh : rms > startThresh;

      if (!hasVoice && rms < Math.max(0.015, floor * 2.0)) {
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
        track(handleChunk(blob, tPause).then(ok => { if (!ok) sttErrors++; }));
      }
    });

    const triggerSilenceNudge = async () => {
      nudgeInFlight = true;
      let check;
      try {
        check = await api('/api/pitch_check', {
          pitch: '',
          startup: startupText(),
          attempt,
          reason: 'silence_nudge',
          history: checkHistory,
        });
      } catch (e) {
        nudgeInFlight = false;
        return;
      }
      if (ended || startedPitch || pitchLines.length || pending.size) {
        nudgeInFlight = false;
        return;
      }
      nudged = true;
      pausedForNudge = true;
      meter.style.width = '0%';
      $('btn-endpitch').disabled = true;
      $('btn-skip-pitch').disabled = true;

      const sp = INVESTOR_IDS.includes(check.speaker) ? check.speaker : 'vision';
      const line = check.line || "Take your time — jump in with your pitch whenever you're ready.";
      const audio = fetchSpeech(sp, line);
      await audio;

      if (ended) { nudgeInFlight = false; return; }

      panel.setLean(sp, true);
      panel.lookAt(sp);
      markAsker(sp);
      setStatus(`${INVESTOR_INFO[sp].name} is checking in`, '');
      if (check.cues) {
        INVESTOR_IDS.forEach(id => {
          const label = check.cues[id];
          if (CUES.includes(label)) panel.cue(id, label);
        });
      }
      addTranscript(INVESTOR_INFO[sp].name, line);
      log('pitch_silence_nudge', { attempt, speaker: sp, cues: check.cues, line, llm_ms: check.ms });
      await say(panel, sp, line, null, audio);

      panel.setLean(sp, false);
      markAsker(null);
      panel.allLookAtUser();

      checkHistory.push({
        founder: '(silence)',
        speaker: INVESTOR_INFO[sp].name,
        speaker_id: sp,
        line,
      });

      if (!ended) {
        preRoll = [];
        lastTick = Date.now();
        pausedForNudge = false;
        $('btn-endpitch').disabled = false;
        $('btn-skip-pitch').disabled = false;
        setStatus('Microphone is open.', 'live');
      }
      nudgeInFlight = false;
    };

    const timer = setInterval(() => {
      const now = Date.now();
      if (!pausedForNudge) elapsedMs += now - lastTick;
      lastTick = now;
      const s = elapsedMs / 1000;
      $('pitch-timer').textContent = `${fmt(s)} / ${fmt(SETTINGS.pitchSeconds)}`;
      $('pitch-timer').classList.toggle('over', s > SETTINGS.pitchSeconds);
      if (!nudged && !nudgeInFlight && !startedPitch && !pitchLines.length && !pending.size && s >= SETTINGS.silenceNudgeSeconds) {
        triggerSilenceNudge();
      }
      if (s > SETTINGS.pitchHardStop) finish('time');
    }, 250);

    const finish = async (why) => {
      if (ended) return; ended = true;
      clearInterval(timer); stopTap();
      $('btn-endpitch').onclick = null;
      $('btn-skip-pitch').onclick = null;
      show('pitch-ctl', false); show('pitch-timer', false); show('btn-skip-pitch', false);
      log('pitch_end', { reason: why, attempt });
      if (why === 'give_up') {
        fullPitchFrames = [];
        allPitchFrames = [];
        utterance = [];
        preRoll = [];
        pitchLines.length = 0;
        fullPitchText = '';
        resolve({ reason: 'give_up', text: '' });
        return;
      }
      setStatus('The investors are thinking', 'wait');
      INVESTOR_IDS.forEach(id => panel.setThinking(id, true));
      let chunkCount = nodTurn;
      if (hasVoice && utterance.length && speechMs >= 300) {
        const blob = encodeWav(utterance, ctx.sampleRate);
        if (blob.size > 3000) { chunkCount++; track(handleChunk(blob, Date.now(), { isFinal: true }).then(ok => { if (!ok) sttErrors++; })); }
      }
      // Fallback: if browser VAD never tripped (soft mic / room noise) OR multiple chunks occurred, transcribe full audio
      let fullWav = null;
      if (chunkCount === 0 && allPitchFrames.length && peakRms > 0.004) {
        const fallbackBlob = encodeWav(allPitchFrames, ctx.sampleRate);
        if (fallbackBlob.size > 3000) fullWav = fallbackBlob;
      } else if (chunkCount > 1 && (fullPitchFrames.length || allPitchFrames.length)) {
        fullWav = encodeWav(fullPitchFrames.length ? fullPitchFrames : allPitchFrames, ctx.sampleRate);
      }
      fullPitchFrames = [];
      allPitchFrames = [];
      utterance = [];
      preRoll = [];
      const fullJob = fullWav
        ? transcribe(fullWav, sttHint())
            .then(r => { if (r.text) fullPitchText = r.text; })
            .catch(e => { sttErrors++; console.error(e); log('error', { where: 'pitch_full', message: String(e) }); })
        : Promise.resolve();
      await Promise.race([Promise.all([...pending, fullJob]), sleep(12000)]);
      await sleep(150);
      if (carryFragment) {
        pitchLines.push(carryFragment);
        carryFragment = '';
      }
      const finalText = (fullPitchText || pitchLines.join(' ')).trim();
      resolve({ reason: why, text: finalText, serverError: sttErrors > 0 && !finalText });
    };
    $('btn-endpitch').onclick = () => finish('button');
    $('btn-skip-pitch').onclick = () => finish('give_up');
  });
}

function track(p) { pending.add(p); p.finally(() => pending.delete(p)); }

async function handleChunk(blob, tPause, { isFinal = false } = {}) {
  // Start STT immediately in parallel, then serialize fragment merging & cues in original speech order.
  const sttPromise = transcribe(blob, sttHint()).then(
    stt => ({ ok: true, stt }),
    err => ({ ok: false, err }),
  );
  const job = chunkChain.then(async () => {
    const out = await sttPromise;
    if (!out.ok) {
      console.error(out.err); log('error', { where: 'pitch_chunk', message: String(out.err) });
      return false;
    }
    try {
      const stt = out.stt;
      show('live-error', false);
      const raw = (stt.text || '').trim();
      const text = carryFragment && raw ? `${carryFragment} ${raw}` : (raw || (isFinal ? carryFragment : ''));
      const words = text ? text.split(/\s+/).filter(Boolean).length : 0;
      if (!text || words < 2) { log('pitch_chunk_empty', { t_pause: tPause, stt_ms: stt.ms }); return true; }
      if (!isFinal && words < SETTINGS.minCueWords) {
        carryFragment = text;
        log('pitch_chunk_short', { t_pause: tPause, stt_ms: stt.ms, line: text });
        return true;
      }
      carryFragment = '';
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
      sessionCueEvents.push({ type: 'pitch_cues', phase: 'pitch', line: text, cues: res.cues, t: tResult });
      log('pitch_cues', {
        phase: 'pitch', line: text, cues: res.cues, fallbacks: res.fallbacks, t_pause: tPause,
        stt_ms: stt.ms, llm_ms: res.ms, t_result: tResult,
        delay_ms: Object.fromEntries(Object.entries(shown).map(([id, t]) => [id, t - tPause])),
      });
      return true;
    } catch (e) {
      console.error(e); log('error', { where: 'pitch_chunk', message: String(e) });
      return false;
    }
  });
  chunkChain = job.then(() => {}, () => {});
  return job;
}

// ------------------------------------------------------------- Q&A with push-to-talk
function markAsker(id) {
  panel.svg.querySelectorAll('.plate').forEach(p => p.classList.toggle('target', p.dataset.id === id));
}

async function runQA() {
  const asked = [];
  const history = [];
  const pitchText = fullPitchText || pitchLines.join(' ');
  const prepareQuestion = (inv, askedSnap, historySnap) =>
    api('/api/question', { investor: inv, pitch: pitchText, startup: startupText(), asked: askedSnap, history: historySnap })
      .then(r => ({ question: r.question, audio: fetchSpeech(inv, r.question) }))
      .catch(e => {
        log('error', { where: 'question', message: String(e) });
        const fallback = 'What is the biggest risk for your startup?';
        return { question: fallback, audio: fetchSpeech(inv, fallback) };
      });
  let prefetched = null;

  for (let qi = 0; qi < SETTINGS.qaOrder.length; qi++) {
    const inv = SETTINGS.qaOrder[qi];
    panel.setLean(inv, true); panel.lookAt(inv); panel.setThinking(inv, true);
    markAsker(inv);
    setStatus(`${INVESTOR_INFO[inv].name} has a question`, 'wait');
    const qJob = prefetched || prepareQuestion(inv, asked.slice(), history.slice());
    prefetched = null;
    const { question, audio } = await qJob;
    asked.push(question);
    await audio;
    panel.setThinking(inv, false);
    log('qa_question', { investor: inv, question });
    $('qa-pin').style.setProperty('--c', INVESTOR_INFO[inv].color);
    $('qa-pin-who').textContent = `${INVESTOR_INFO[inv].name} asks`;
    $('qa-pin-q').textContent = question;
    show('qa-pin', true);
    releasePinnedQuestion();
    pinnedQuestionRow = addTranscript(INVESTOR_INFO[inv].name, question);
    pinnedQuestionRow.classList.add('hidden');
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
    // Prefetch the next investor's question + audio while this investor reacts and replies
    const nextInv = SETTINGS.qaOrder[qi + 1];
    if (nextInv) prefetched = prepareQuestion(nextInv, asked.slice(), history.slice());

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
    sessionCueEvents.push({ type: 'qa_cues', phase: 'qa', line: answer, cues: res.cues, t: tResult });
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
    const meter = $('ptt-meter');
    const meterLabel = $('ptt-meter-label');
    meter.style.width = '0%';
    meterLabel.textContent = 'Ready';
    const ctx = panel.ensureAudio();
    let chunks = [], stopTap = null, recording = false, stopping = false, t0;
    const start = () => {
      if (recording || stopping) return; recording = true; chunks = []; t0 = Date.now();
      stopTap = createPcmTap(ctx, stream, frame => {
        chunks.push(frame);
        let sum = 0; for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
        const rms = Math.sqrt(sum / frame.length);
        meter.style.width = `${Math.min(100, rms * 900)}%`;
        if (rms > 0.015) meterLabel.textContent = 'Hearing you';
      });
      setStatus('Recording. Let go when you are done.', 'live');
      btn.classList.add('rec');
      meterLabel.textContent = 'Listening…';
      $('ptt-text').innerHTML = '<b>Recording.</b><br>Let go when you are done.';
    };
    const stop = () => {
      if (!recording || stopping) return;
      recording = false;
      stopping = true;
      const ms = Date.now() - t0;
      btn.classList.remove('rec');
      // Keep recording briefly after release so the final syllable is not clipped
      setTimeout(() => {
        if (stopTap) { stopTap(); stopTap = null; }
        cleanup();
        log('ptt', { ms });
        resolve({ blob: encodeWav(chunks, ctx.sampleRate), ms });
      }, SETTINGS.pttTailMs);
    };
    const kd = e => { if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) start(); } };
    const ku = e => { if (e.code === 'Space') { e.preventDefault(); stop(); } };
    const pd = e => { e.preventDefault(); start(); };
    const pu = () => stop();
    const cleanup = () => {
      window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku);
      btn.removeEventListener('pointerdown', pd); window.removeEventListener('pointerup', pu);
      btn.classList.remove('rec');
      meter.style.width = '0%';
      meterLabel.textContent = 'Ready';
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
async function runVerdicts({ noPitch = false } = {}) {
  setStatus(noPitch ? 'No pitch presented — skipping questions' : 'The investors are deciding', 'wait');
  INVESTOR_IDS.forEach(id => panel.setThinking(id, true));
  let v;
  try {
    v = await api('/api/verdicts', {
      transcript: transcript.map(t => `${t.who}: ${t.text}`).join('\n'),
      cue_counts: cueCounts,
      startup: startupText(),
      no_pitch: noPitch,
    });
  } catch (e) {
    const fallbackLine = noPitch
      ? "Since nothing was pitched today, there's nothing for me to back — I'm out."
      : "I'm out for now, but thank you.";
    v = Object.fromEntries(INVESTOR_IDS.map(id => [id, { decision: 'out', line: fallbackLine }]));
    log('error', { where: 'verdicts', message: String(e) });
  }
  const lines = Object.fromEntries(INVESTOR_IDS.map(id => [id, fetchSpeech(id, v[id].line)]));
  await Promise.race([Promise.all(Object.values(lines)), sleep(12000)]);
  INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
  log('verdicts', { verdicts: v, cue_counts: cueCounts, no_pitch: noPitch });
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

function showEnd(v, { noPitch = false } = {}) {
  showView('v-end');
  $('end-title').textContent = noPitch ? 'No pitch presented' : 'Final verdicts';
  $('end-sub').textContent = noPitch
    ? 'Questions were skipped because no pitch was delivered.'
    : 'Here is what the three investors decided.';
  $('verdict-cards').innerHTML = INVESTOR_IDS.map(id => `
    <article>
      <h3>${speakerName(id)} <span class="verdict-badge ${v[id].decision}">${v[id].decision === 'in' ? "I'm in" : "I'm out"}</span></h3>
      <p class="faint" style="margin:2px 0 0">${INVESTOR_INFO[id].role}</p>
      <p class="line"></p>
    </article>`).join('');
  $('verdict-cards').querySelectorAll('.line').forEach((p, i) => { p.textContent = v[INVESTOR_IDS[i]].line; });

  const retryBtn = $('btn-retry-pitch');
  const feedbackBtn = $('btn-start-feedback');
  const link = $('next-link');
  show('btn-retry-pitch', noPitch);
  show('btn-start-feedback', !noPitch);
  show('next-link', noPitch);
  retryBtn.onclick = noPitch ? () => runRoom({ isRetry: true }) : null;

  if (noPitch) {
    link.href = fromTest ? `test.html?p=${encodeURIComponent(pid)}` : 'index.html';
    link.textContent = fromTest ? 'Back to study hub' : 'Choose another startup';
  } else {
    feedbackBtn.onclick = () => runInlineFeedback();
  }
}

// ------------------------------------------------------------- 4. inline replay + quick wrap-up
async function runInlineFeedback() {
  if (typeof panel.clearVerdicts === 'function') panel.clearVerdicts();
  panel.reset();
  const moments = pickReplayMoments(sessionCueEvents, 5);
  if (moments.length) {
    await runInlineReplay(moments);
  }
  runInlineWrapup();
}

async function runInlineReplay(moments) {
  showView('v-replay');
  log('replay_start', { moments, inline: true });
  const answers = new Array(moments.length).fill(null);
  let idx = 0;

  const playMoment = async m => {
    $('btn-replay-again').disabled = true;
    $('btn-replay-back').disabled = true;
    panel.reset();
    markAsker(m.investor);
    await sleep(900);
    await panel.cue(m.investor, m.cue);
    await sleep(220);
    $('btn-replay-again').disabled = false;
    $('btn-replay-back').disabled = false;
  };

  while (idx < moments.length) {
    const m = moments[idx];
    const pct = Math.round(((idx + 1) / moments.length) * 100);
    $('replay-count').textContent = `Moment ${idx + 1} of ${moments.length}`;
    $('replay-prog').style.width = `${pct}%`;
    $('replay-phase').textContent = m.phase === 'pitch' ? 'You said during your pitch' : 'You answered during Q&A';
    $('replay-line').textContent = `“${m.line}”`;
    $('replay-hint').textContent = 'One tap to answer, or add an optional note below.';
    show('btn-replay-back', idx > 0);
    showWatchingCard($('replay-answer'), INVESTOR_INFO[m.investor].name);

    $('btn-replay-again').onclick = () => playMoment(m);
    await playMoment(m);

    const stepResult = await new Promise(resolve => {
      $('btn-replay-back').onclick = () => resolve({ back: true });
      answerCard($('replay-answer'), {
        who: INVESTOR_INFO[m.investor].name,
        seed: pid,
        allowVoice: true,
        inline: true,
      }).then(a => resolve({ back: false, answer: a }));
    });

    if (stepResult.back) {
      idx = Math.max(0, idx - 1);
      continue;
    }
    const a = stepResult.answer;
    answers[idx] = {
      participant: pid,
      moment: idx + 1,
      phase: m.phase,
      investor: m.investor,
      cue_shown: m.cue,
      line: m.line,
      choice: a.choice,
      choice_text: a.choice_text,
      own_words: a.own_words,
      did: '',
      code_auto: autoCode(m.cue, a.choice),
      code_A: '',
      code_B: '',
      code_final: '',
      misread_cause: '',
    };
    idx++;
  }

  for (const row of answers) {
    if (row) await log('replay_answer', row);
  }
  await log('replay_end', { inline: true });
  markAsker(null);
}

function runInlineWrapup() {
  panel.reset();
  panel.allLookAtUser();
  showView('v-wrapup');
  mountWrapupWizard({
    bodyEl: $('wrapup-body'),
    footEl: $('wrapup-foot'),
    pid,
    log,
    onDone: () => {
      showView('v-done');
      $('done-note').textContent = `Everything is saved under ${pid}.`;
      const hubHref = `test.html?p=${encodeURIComponent(pid)}`;
      $('btn-done-hub').href = hubHref;
      $('btn-done-quiet').href = hubHref;
      show('btn-done-hub', !fromTest);
      show('btn-done-again', !fromTest);
      show('done-quiet', fromTest);
    },
  });
}
