// The Pitch Room — visual-first continuous studio session:
// pick startup + mic waveform -> pitch -> 3 Qs (anchored Turn Bar) -> verdicts -> 5-moment review -> interview and ratings -> handoff.
import { Panel, INVESTOR_IDS, INVESTOR_INFO } from './investors.js';
import { takeChecks, validPid } from './records.js';
import { STARTUPS } from './content.js';
import dialogue from './dialogue.json' with { type: 'json' };
import {
  api, transcribe, say, fetchSpeech, makeLogger, sleep, renderTopbar, micLevel, params, speakerName,
  encodeWav, createPcmTap, pickReplayMoments, reviewReactions, mountWrapupWizard,
  startupCardHTML, UI_ICONS,
} from './common.js';

// ------------------------------------------------------------- settings
const SETTINGS = {
  prepSeconds: 180,          // optional rehearsal clock, never starts the mic
  pitchSeconds: 120,         // speaking target, followed by a short grace period
  pitchHardStop: 150,        // pitch ends automatically here
  silenceNudgeSeconds: 20,   // initial silence before an investor gently checks in
  pauseMs: 1350,             // silence that counts as a pause
  minSpeechMs: 1200,         // speech needed before a pause triggers a nod + LLM cue
  minCueWords: 4,            // carry shorter fragments forward
  pttTailMs: 250,            // keep recording briefly after releasing Space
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

const DOCKS = ['dock-listen', 'dock-pitch', 'dock-ptt', 'dock-wait', 'dock-typed', 'btn-retry-input'];
function showDock(id) {
  for (const d of DOCKS) show(d, d === id);
}

function setListenDock(whoName, detail) {
  $('listen-title').textContent = 'Listen';
  $('listen-sub').textContent = detail || `${whoName} is speaking…`;
  showDock('dock-listen');
}

function setWaitDock(title = 'Thinking…', sub = 'Watch the panel') {
  $('wait-title').textContent = title;
  $('wait-sub').textContent = sub;
  showDock('dock-wait');
}

// Drive 5-bar waveform visually from a 0..1 audio level
const BAR_WEIGHTS = [0.42, 0.78, 1.0, 0.82, 0.48];
function setWaveBars(container, level) {
  if (!container) return;
  const bars = container.children;
  for (let i = 0; i < bars.length; i++) {
    const h = 4 + Math.round(Math.min(1, level * 1.25) * BAR_WEIGHTS[i % BAR_WEIGHTS.length] * 16);
    bars[i].style.height = `${h}px`;
  }
}

const fromTest = params().get('from') === 'test';
const readyFromHub = takeChecks('index.html');
let pid = 'P01', log, startup, stream;
let consentOk = readyFromHub, headsetOk = readyFromHub;
const pitchLines = [];
let fullPitchText = '';
let carryFragment = '';
const cueCounts = Object.fromEntries(INVESTOR_IDS.map(id => [id, { nod: 0, tilt: 0, frown: 0, smile: 0 }]));
const transcript = [];
const sessionCueEvents = [];

const sttHint = () => {
  if (!startup) return '';
  return startup.id === 'studynest' ? `${startup.name}, Leiden` : startup.name;
};

renderTopbar('index.html');
if (params().get('p')) $('pid').value = params().get('p');

// Mount the untouched real SVG panel once on the left
const panel = new Panel($('stage'));
panel.allLookAtUser();

if (!/Chrome|Edg/i.test(navigator.userAgent)) {
  show('browser-warn', true);
  show('prep-browser-warn', true);
}

function addTranscript(who, text) {
  transcript.push({ who, text });
}

function markAsker(id) {
  panel.svg.querySelectorAll('.plate').forEach(p => p.classList.toggle('target', p.dataset.id === id));
}

async function acquireMicStream() {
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
  $('live-verdict-stream').replaceChildren();
  for (const id of INVESTOR_IDS) {
    for (const c of CUES) cueCounts[id][c] = 0;
  }
  panel.reset();
}

// ------------------------------------------------------------- 1. direct-entry check-in
function updateGate() {
  pid = $('pid').value.trim() || 'P00';
  $('gate-consent').setAttribute('aria-pressed', String(consentOk));
  $('gate-headset').setAttribute('aria-pressed', String(headsetOk));
  const ready = validPid($('pid').value.trim()) && consentOk && headsetOk;
  $('btn-enter').disabled = !ready;
  $('btn-enter').textContent = ready ? 'Enter Pitch Room' : 'Tick Consent & Headset';
}

$('pid').oninput = () => {
  consentOk = headsetOk = false;
  updateGate();
};
$('gate-consent').onclick = () => { consentOk = !consentOk; updateGate(); };
$('gate-headset').onclick = () => { headsetOk = !headsetOk; updateGate(); };
updateGate();

$('btn-enter').onclick = async () => {
  pid = $('pid').value.trim() || 'P00';
  show('mic-error', false);
  try {
    stream = await acquireMicStream();
  } catch {
    $('mic-error').textContent = 'Microphone blocked or missing. Allow mic access and try again.';
    show('mic-error', true);
    return;
  }
  panel.ensureAudio();
  openPrepareScreen();
};

// ------------------------------------------------------------- 2. pick startup + live waveform mic check
let chosen = STARTUPS[0];
const welcomeAudioCache = new Map();
const startupText = () => `${startup.name}: ${startup.pitch} Facts: ${startup.facts.join('; ')}`;
const welcomeTextFor = s => `Welcome! We'd love to hear about ${s.name}. Start whenever you're ready.`;
const welcomeText = () => welcomeTextFor(startup);
let welcomeAudio = null;
let prepStarted, prepInterval, prepDeadline;
let prepLeft = SETTINGS.prepSeconds * 1000;

function updatePrepClock() {
  if (prepInterval) prepLeft = Math.max(0, prepDeadline - Date.now());
  if (!prepLeft) { clearInterval(prepInterval); prepInterval = null; }
  $('prep-timer').classList.toggle('running', !!prepInterval);
  $('prep-time').textContent = prepLeft
    ? `${prepInterval ? 'Pause' : 'Resume'} ${fmt(Math.ceil(prepLeft / 1000))}`
    : 'Restart prep';
}

$('prep-timer').onclick = () => {
  if (prepInterval) {
    updatePrepClock();
    clearInterval(prepInterval);
    prepInterval = null;
  } else {
    prepDeadline = Date.now() + (prepLeft || SETTINGS.prepSeconds * 1000);
    prepInterval = setInterval(updatePrepClock, 250);
  }
  updatePrepClock();
};
let stopPrepMeter = null;

function selectStartup(s) {
  chosen = s;
  document.querySelectorAll('#cards .startup-chip').forEach(x => {
    x.setAttribute('aria-pressed', String(x.dataset.id === s.id));
  });
  $('prep-card').innerHTML = startupCardHTML(s);
  $('btn-pitch-label').textContent = `Pitch ${s.name}`;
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

function attachPrepMeter() {
  if (!stream || stopPrepMeter) return;
  const pill = $('prep-mic-pill');
  const bars = $('prep-bars');
  stopPrepMeter = micLevel(stream, v => {
    setWaveBars(bars, v);
    if (v > 0.1) {
      pill.classList.add('ok');
      $('mic-hint').textContent = 'Mic ready ✓';
    }
  });
}

async function ensurePrepMic() {
  if (stream && !stream.active) {
    stopPrepMeter?.();
    stopPrepMeter = null;
    stopMicStream();
  }
  if (stream) { attachPrepMeter(); return true; }
  show('prep-mic-error', false);
  try {
    stream = await acquireMicStream();
    attachPrepMeter();
    return true;
  } catch {
    $('prep-mic-error').textContent = 'Microphone blocked or missing. Allow mic access in the address bar, then click again.';
    show('prep-mic-error', true);
    return false;
  }
}

$('prep-mic-pill').onclick = () => {
  panel.ensureAudio();
  ensurePrepMic();
};

function openPrepareScreen() {
  prepStarted = Date.now();
  pid = $('pid').value.trim() || 'P00';
  showView('v-prepare');
  selectStartup(chosen || STARTUPS[0]);
  // Try starting the live mic check immediately (works seamlessly once permission is saved on the study laptop)
  if (stream) {
    attachPrepMeter();
  } else {
    acquireMicStream().then(s => {
      if (!stream) { stream = s; attachPrepMeter(); }
      else s.getTracks().forEach(t => t.stop());
    }).catch(() => { /* user can click the mic pill or Start Pitch */ });
  }

  $('btn-pitch').onclick = async () => {
    $('btn-pitch').disabled = true;
    panel.ensureAudio();
    const ok = await ensurePrepMic();
    if (!ok) { $('btn-pitch').disabled = false; return; }
    clearInterval(prepInterval);
    if (stopPrepMeter) { stopPrepMeter(); stopPrepMeter = null; }
    startup = chosen;
    log = makeLogger(pid);
    welcomeAudio = welcomeAudioCache.get(startup.id) || fetchSpeech('numbers', welcomeText());
    $('live-pitch-card').innerHTML = startupCardHTML(startup);
    $('live-qa-card').innerHTML = startupCardHTML(startup);
    $('qa-facts-summary').innerHTML = `<span class="summary-left">${UI_ICONS.card}<span>${startup.name} card</span></span>`;
    await log('session_start', {
      startup: startup.id, settings: SETTINGS,
      consent_checked: consentOk, headset_checked: headsetOk,
    });
    runRoom();
  };
}

// Consume the hub's one-time checks for this participant.
if (readyFromHub) {
  openPrepareScreen();
} else {
  showView('v-checkin');
}

function setStep(step, { skippedQa = false, qIndex = null } = {}) {
  const order = ['pitch', 'qa', 'verdict'];
  document.querySelectorAll('#stepper li').forEach(li => {
    if (skippedQa && li.dataset.step === 'qa') { li.className = 'skipped'; return; }
    const i = order.indexOf(li.dataset.step), now = order.indexOf(step);
    li.className = i < now ? 'done' : i === now ? 'now' : '';
  });
  $('step-qa-label').textContent = step === 'qa' && qIndex !== null ? `Q ${qIndex + 1}/3` : '3 Qs';
  show('q-dots', step === 'qa');
  if (step === 'qa' && qIndex !== null) {
    $('q-dots').querySelectorAll('i').forEach((dot, i) => {
      dot.className = i < qIndex ? 'done' : i === qIndex ? 'on' : '';
    });
  }
  show('live-pitch-facts', step === 'pitch');
  show('live-qa-facts', step === 'qa');
  show('verdict-live-note', step === 'verdict');
  if (step !== 'qa') show('qa-pin', false);
  if (step === 'qa') $('live-qa-facts').open = false;
}

// ------------------------------------------------------------- 3. live room
async function runRoom({ isRetry = false } = {}) {
  if (isRetry) {
    resetSessionState();
    if (!stream) {
      try { stream = await acquireMicStream(); }
      catch {
        setWaitDock('Mic unavailable', 'Refresh and check permissions');
        return;
      }
    }
    await log('session_start', {
      startup: startup.id, settings: SETTINGS,
      consent_checked: consentOk, headset_checked: headsetOk, retry: true,
    });
  }
  showView('v-live');
  panel.ensureAudio();
  panel.allLookAtUser();
  setStep('pitch');
  log('prepare_end', { ms: isRetry ? 0 : Date.now() - prepStarted, timer_used: !isRetry && !!prepDeadline });

  // Fix opening freeze: show Listen Turn Bar while Ms. Okafor welcomes the founder
  setListenDock(INVESTOR_INFO.numbers.name, `${INVESTOR_INFO.numbers.name} is welcoming you…`);
  markAsker('numbers');
  panel.setLean('numbers', true);
  await sleep(160);
  const opener = isRetry
    ? `Welcome back! Tell us about ${startup.name} when you're ready.`
    : welcomeText();
  addTranscript(INVESTOR_INFO.numbers.name, opener);
  await say(panel, 'numbers', opener, null, isRetry ? null : welcomeAudio);
  panel.setLean('numbers', false);
  markAsker(null);

  const pitchOutcome = await runPitchLoop();

  if (pitchOutcome.presented) {
    setStep('qa', { qIndex: 0 });
    await runQA();
    setStep('verdict');
    const v = await runVerdicts({ noPitch: false });
    stopMicStream();
    await log('session_end', { pitch_presented: true });
    showEnd(v, { noPitch: false });
  } else {
    setStep('verdict', { skippedQa: true });
    const v = await runVerdicts({ noPitch: true });
    stopMicStream();
    await log('session_end', { pitch_presented: false, reason: pitchOutcome.reason });
    showEnd(v, { noPitch: true });
  }
}

// ------------------------------------------------------------- pitch: open mic, pause nods, LLM cues
const pending = new Set();
let chunkChain = Promise.resolve();

// Latency begins at the last voiced frame. Keep detection and animation queue
// time separate so an immediate listening nod cannot mask a slow model reply.
function reactionTiming(speechEnd, detected, shown) {
  return {
    t_speech_end: speechEnd, t_pause: detected, detection_ms: detected - speechEnd,
    shown_at: shown,
    delay_ms: Object.fromEntries(Object.entries(shown).map(([id, t]) => [id, t - speechEnd])),
  };
}

function recordReaction(type, data) {
  const starts = Object.values(data.shown_at);
  if (starts.length) sessionCueEvents.push({ type, ...data, t: Math.min(...starts) });
  log(type, data);
}

function updatePitchClock(seconds) {
  const left = Math.ceil(SETTINGS.pitchSeconds - seconds);
  const grace = Math.max(0, Math.ceil(SETTINGS.pitchHardStop - seconds));
  const label = left <= 0 ? 'Finish your thought' : left <= 20 ? 'Start wrapping up' : 'Speak now';
  if ($('pitch-live-title').textContent !== label) $('pitch-live-title').textContent = label;
  $('pitch-timer').textContent = left > 0 ? `${fmt(left)} left` : `Ends in ${fmt(grace)}`;
  $('pitch-timer').classList.toggle('soon', left > 0 && left <= 20);
  $('pitch-timer').classList.toggle('over', left <= 0);
}

// A technical interruption isn't a failed attempt. Let the participant fix it
// and explicitly restart, rather than silently reopening a timed microphone.
async function retryPitchInput(micLost) {
  if (micLost) log('error', { where: 'pitch_mic', message: 'disconnected' });
  showDock('btn-retry-input');
  show('live-error', true);
  $('live-error').textContent = micLost
    ? 'Your mic disconnected. Reconnect it and try again.'
    : 'We couldn’t transcribe your pitch. Ask the researcher to check the connection, then try again.';
  while (true) {
    await new Promise(resolve => { $('btn-retry-input').onclick = resolve; });
    $('btn-retry-input').onclick = null;
    if (await ensurePrepMic()) break;
    $('live-error').textContent = 'We still can’t use your mic. Check your headset and microphone permissions.';
  }
  stopPrepMeter?.();
  stopPrepMeter = null;
  show('live-error', false);
}

async function runPitchLoop() {
  const checkHistory = [];
  let attempt = 1;

  while (true) {
    if (!stream?.active) await retryPitchInput(true);
    const res = await runPitch({ attempt, checkHistory });

    if (res.reason === 'give_up') {
      INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
      log('pitch_check', { attempt, reason: 'give_up', status: 'declined', pitch: '' });
      return { presented: false, reason: 'give_up' };
    }

    if (res.reason === 'mic' || (res.serverError && !res.text)) {
      INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
      await retryPitchInput(res.reason === 'mic');
      pitchLines.length = 0;
      fullPitchText = '';
      continue;
    }

    setWaitDock('Thinking…', 'One moment');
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
        await retryPitchInput(false);
        pitchLines.length = 0;
        fullPitchText = '';
        continue;
      }
    }

    log('pitch_check', {
      attempt, reason: res.reason, pitch: res.text,
      status: check.status, service_error: check.service_error, speaker: check.speaker, cues: check.cues, line: check.line, llm_ms: check.ms,
    });

    if (check.status === 'pitched') {
      // The full recording may be the only transcript on a quiet microphone.
      // Use exactly the same accepted pitch for questions and decisions.
      addTranscript('You (pitch)', res.text);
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
    const line = check.line || dialogue.hesitation;
    const audio = fetchSpeech(sp, line);
    await audio;
    INVESTOR_IDS.forEach(id => panel.setThinking(id, false));

    panel.setLean(sp, true);
    panel.lookAt(sp);
    markAsker(sp);
    setListenDock(INVESTOR_INFO[sp].name);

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

    checkHistory.push({ founder: res.text || '(silence)', speaker: INVESTOR_INFO[sp].name, speaker_id: sp, line });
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
    showDock('dock-pitch');
    show('pitch-retry-note', attempt > 1);
    show('btn-skip-pitch', attempt > 1);
    $('btn-endpitch').disabled = false;
    $('btn-skip-pitch').disabled = false;
    updatePitchClock(0);
    log('pitch_start', { attempt });

    const ctx = panel.ensureAudio();
    const bars = $('pitch-bars');
    const frameMs = (2048 / ctx.sampleRate) * 1000;
    const preRollMax = Math.max(4, Math.ceil(350 / frameMs));

    let floor = 0.004;
    let preRoll = [], utterance = [], fullPitchFrames = [], allPitchFrames = [];
    let hasVoice = false, startedPitch = false, peakRms = 0, sttErrors = 0;
    let speechMs = 0, silenceMs = 0, nodTurn = 0, ended = false;
    let pausedForNudge = false, nudged = false, nudgeInFlight = false;
    let elapsedMs = 0, lastTick = Date.now(), lastSpeech = 0;
    const turn = { active: true };

    const stopTap = createPcmTap(ctx, stream, frame => {
      if (ended || pausedForNudge) return;
      allPitchFrames.push(frame);
      let sum = 0; for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
      const rms = Math.sqrt(sum / frame.length);
      if (rms > peakRms) peakRms = rms;
      setWaveBars(bars, Math.min(1, rms * 10));

      const startThresh = Math.max(0.008, floor * 2.5);
      const keepThresh = Math.max(0.005, floor * 1.6);
      const isSpeech = hasVoice ? rms > keepThresh : rms > startThresh;

      if (!hasVoice && rms < Math.max(0.015, floor * 2.0)) {
        floor = floor * 0.94 + rms * 0.06;
      }

      if (startedPitch) fullPitchFrames.push(frame);

      if (isSpeech) {
        lastSpeech = Date.now();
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
        const nod = { investor: nodder, shown: {} };
        nod.started = new Promise(resolve => {
          track(panel.cue(nodder, 'nod', t => { nod.shown[nodder] = t; resolve(); }));
        });
        const blob = encodeWav(utterance, ctx.sampleRate);
        utterance = []; preRoll = []; hasVoice = false; speechMs = 0; silenceMs = 0;
        track(handleChunk(blob, lastSpeech, tPause, turn, nod).then(ok => { if (!ok) sttErrors++; }));
      }
    });

    const triggerSilenceNudge = async () => {
      nudgeInFlight = true;
      let check;
      try {
        check = await api('/api/pitch_check', {
          pitch: '', startup: startupText(), attempt, reason: 'silence_nudge', history: checkHistory,
        });
      } catch (e) {
        nudged = true;
        if (!ended) log('error', { where: 'silence_nudge', message: String(e) });
        nudgeInFlight = false;
        return;
      }
      if (ended || startedPitch || pitchLines.length || pending.size) {
        nudgeInFlight = false;
        return;
      }
      nudged = true;

      const sp = INVESTOR_IDS.includes(check.speaker) ? check.speaker : 'vision';
      const line = check.line || dialogue.silence;
      const audio = fetchSpeech(sp, line);
      await audio;
      if (ended || startedPitch) { nudgeInFlight = false; return; }
      pausedForNudge = true;
      setWaveBars(bars, 0);

      panel.setLean(sp, true);
      panel.lookAt(sp);
      markAsker(sp);
      setListenDock(INVESTOR_INFO[sp].name, `${INVESTOR_INFO[sp].name} is checking in…`);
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
      checkHistory.push({ founder: '(silence)', speaker: INVESTOR_INFO[sp].name, speaker_id: sp, line });

      if (!ended) {
        preRoll = [];
        lastTick = Date.now();
        pausedForNudge = false;
        showDock('dock-pitch');
      }
      nudgeInFlight = false;
    };

    const timer = setInterval(() => {
      const now = Date.now();
      if (!pausedForNudge) elapsedMs += now - lastTick;
      lastTick = now;
      const s = elapsedMs / 1000;
      updatePitchClock(s);
      if (!nudged && !nudgeInFlight && !startedPitch && !pitchLines.length && !pending.size && s >= SETTINGS.silenceNudgeSeconds) {
        triggerSilenceNudge();
      }
      if (s >= SETTINGS.pitchHardStop) finish('time');
    }, 250);

    const finish = async (why) => {
      if (ended) return; ended = true;
      clearInterval(timer); stopTap();
      stream.removeEventListener('inactive', disconnected);
      $('btn-endpitch').onclick = null;
      $('btn-skip-pitch').onclick = null;
      setWaveBars(bars, 0);
      log('pitch_end', { reason: why, attempt });
      if (why === 'give_up' || why === 'mic') {
        turn.active = false;
        panel.reset();
        pending.clear();
        fullPitchFrames = []; allPitchFrames = []; utterance = []; preRoll = [];
        pitchLines.length = 0; fullPitchText = '';
        resolve({ reason: why, text: '' });
        return;
      }
      setWaitDock('Thinking…', 'Watch the panel');
      // Let the final pitch reactions finish before showing a thinking pose.
      let chunkCount = nodTurn;
      if (hasVoice && utterance.length && speechMs >= 300) {
        const blob = encodeWav(utterance, ctx.sampleRate);
        if (blob.size > 3000) { chunkCount++; track(handleChunk(blob, lastSpeech, Date.now(), turn).then(ok => { if (!ok) sttErrors++; })); }
      }
      let fullWav = null;
      if (chunkCount === 0 && allPitchFrames.length && peakRms > 0.004) {
        const fallbackBlob = encodeWav(allPitchFrames, ctx.sampleRate);
        if (fallbackBlob.size > 3000) fullWav = fallbackBlob;
      } else if (chunkCount > 1 && (fullPitchFrames.length || allPitchFrames.length)) {
        fullWav = encodeWav(fullPitchFrames.length ? fullPitchFrames : allPitchFrames, ctx.sampleRate);
      }
      fullPitchFrames = []; allPitchFrames = []; utterance = []; preRoll = [];
      const fullJob = fullWav
        ? transcribe(fullWav, sttHint())
            .then(r => {
              if (!turn.active) return;
              if (r.error) throw new Error(r.error);
              if (r.text) fullPitchText = r.text;
            })
            .catch(e => {
              if (!turn.active) return;
              sttErrors++;
              log('error', { where: 'pitch_full', message: String(e) });
            })
        : Promise.resolve();
      const done = await Promise.race([Promise.all([...pending, fullJob]), sleep(12000)]);
      turn.active = false;
      if (!done) {
        sttErrors++;
        log('error', { where: 'pitch_finish', message: 'timeout' });
        panel.reset();
        pending.clear();
      }
      await sleep(150);
      if (carryFragment) { pitchLines.push(carryFragment); carryFragment = ''; }
      const finalText = (fullPitchText || pitchLines.join(' ')).trim();
      resolve({ reason: why, text: finalText, serverError: sttErrors > 0 && !finalText });
    };
    const disconnected = () => finish('mic');
    stream.addEventListener('inactive', disconnected);
    $('btn-endpitch').onclick = () => finish('button');
    $('btn-skip-pitch').onclick = () => finish('give_up');
  });
}

function track(p) { pending.add(p); p.finally(() => pending.delete(p)); }

async function handleChunk(blob, speechEnd, tPause, turn, nod = null) {
  const isFinal = !nod;
  const sttPromise = transcribe(blob, sttHint()).then(
    stt => ({ ok: true, stt }),
    err => ({ ok: false, err }),
  );
  const job = chunkChain.then(async () => {
    const out = await sttPromise;
    if (!turn.active) return false;
    if (nod) {
      // The transcript can arrive before the first rendered frame or while
      // this investor is still finishing a previous reaction.
      await nod.started;
      if (!turn.active) return false;
      recordReaction('pause_nod', {
        phase: 'pitch', source: 'scripted', line: out.stt?.text?.trim() || '',
        investor: nod.investor, cues: { [nod.investor]: 'nod' },
        ...reactionTiming(speechEnd, tPause, nod.shown),
      });
    }
    if (!out.ok) {
      console.error(out.err); log('error', { where: 'pitch_chunk', message: String(out.err) });
      return false;
    }
    try {
      const stt = out.stt;
      if (stt.error) throw new Error(stt.error);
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
      const res = await api('/api/cues', { text, context: pitchLines.slice(0, -1), startup: startupText() });
      if (!turn.active) return false;
      const tResult = Date.now();
      const shown = {};
      // Queue animations in sentence order. The next sentence can be
      // analysed while the current faces play, but finish still awaits both.
      const playback = Promise.all(INVESTOR_IDS.map(id => {
        const label = res.cues[id];
        if (!CUES.includes(label)) return null;
        return panel.cue(id, label, t => {
          shown[id] = t;
          cueCounts[id][label]++;
        });
      })).then(() => {
        if (!turn.active) return false;
        recordReaction('pitch_cues', {
          phase: 'pitch', source: 'model', line: text, cues: res.cues, fallbacks: res.fallbacks,
          service_error: res.service_error, stt_ms: stt.ms, llm_ms: res.ms, t_result: tResult,
          ...reactionTiming(speechEnd, tPause, shown),
        });
        return true;
      });
      return { playback };
    } catch (e) {
      if (!turn.active) return false;
      console.error(e); log('error', { where: 'pitch_chunk', message: String(e) });
      return false;
    }
  });
  chunkChain = job.then(() => {}, () => {});
  const result = await job;
  return result.playback ?? result;
}

// ------------------------------------------------------------- Q&A with anchored Turn Bar
async function runQA() {
  const asked = [];
  const history = [];
  const pitchText = fullPitchText || pitchLines.join(' ');
  const prepareQuestion = (inv, askedSnap, historySnap) =>
    api('/api/question', { investor: inv, pitch: pitchText, startup: startupText(), asked: askedSnap, history: historySnap })
      .then(r => {
        if (r.fallback) log('error', { where: 'question', investor: inv, message: 'fallback' });
        return { question: r.question, audio: fetchSpeech(inv, r.question) };
      })
      .catch(e => {
        log('error', { where: 'question', message: String(e) });
        const fallback = dialogue.questions[inv];
        return { question: fallback, audio: fetchSpeech(inv, fallback) };
      });
  let prefetched = null;

  for (let qi = 0; qi < SETTINGS.qaOrder.length; qi++) {
    const inv = SETTINGS.qaOrder[qi];
    const name = INVESTOR_INFO[inv].name;
    setStep('qa', { qIndex: qi });
    panel.setLean(inv, true); panel.lookAt(inv); panel.setThinking(inv, true);
    markAsker(inv);
    setWaitDock('Thinking…', `${name} has a question`);

    const qJob = prefetched || prepareQuestion(inv, asked.slice(), history.slice());
    prefetched = null;
    if (qi === 0) {
      // Prepare the first question while the investor welcomes the Q&A.
      panel.setThinking(inv, false);
      setListenDock(name);
      addTranscript(name, dialogue.questionsIntro);
      await say(panel, inv, dialogue.questionsIntro, null);
      setWaitDock('Thinking…', `${name} has a question`);
    }
    const { question, audio } = await qJob;
    asked.push(question);
    await audio;
    panel.setThinking(inv, false);
    log('qa_question', { investor: inv, question });

    $('qa-pin').style.setProperty('--c', INVESTOR_INFO[inv].color);
    $('qa-pin-who').textContent = name;
    $('qa-pin-meta').innerHTML = `<span class="wave-bars navy active" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>`;
    $('qa-pin-q').textContent = question;
    show('qa-pin', true);
    addTranscript(name, question);
    setListenDock(name, `${name} is asking…`);
    let held = await speakBeforeTurn(inv, question, audio);
    $('qa-pin-meta').textContent = `Q ${qi + 1} of 3`;

    let answer = '', attempts = 0, typed = false, res = null;
    let speechEnd, detected, sttMs, hint = '', typeReason = '';
    while (!res) {
      panel.allLookAtUser(); panel.setLean(inv, true);
      if (attempts < 2 && !typeReason) {
        const take = await pushToTalk({ held, hint, isRetry: attempts > 0 });
        held = false;
        if (take.issue) {
          log('qa_input_issue', { investor: inv, reason: take.issue, ms: take.ms });
          if (take.issue === 'mic') typeReason = 'Mic unavailable. Type your answer.';
          else hint = take.issue === 'short_tap' ? 'Hold while you speak' : 'Recording stopped. Try again.';
          continue;
        }
        setWaitDock('Thinking…', 'Watch the panel');
        panel.setThinking(inv, true);
        const stt = await transcribe(take.blob, sttHint()).catch(() => ({ error: 'connection' }));
        if (stt.error) {
          panel.setThinking(inv, false);
          typeReason = 'Voice service unavailable. Type your answer.';
          log('qa_input_issue', { investor: inv, reason: 'connection', error: stt.error });
          continue;
        }
        answer = (stt.text || '').trim();
        if (!answer && take.ms < 350) {
          panel.setThinking(inv, false);
          hint = 'Hold while you speak';
          log('qa_input_issue', { investor: inv, reason: 'short_tap', ms: take.ms });
          continue;
        }
        sttMs = stt.ms;
        speechEnd = take.speechEnd;
        detected = take.detected;
        attempts++;
      } else {
        typed = true;
        answer = await typedAnswer(typeReason);
        speechEnd = detected = Date.now();
        sttMs = null;
        setWaitDock('Thinking…', 'Watch the panel');
        panel.setThinking(inv, true);
      }
      if (answer) {
        try {
          const candidate = await api('/api/answer', { investor: inv, question, answer, pitch: pitchText, startup: startupText(), history, typed });
          if (typed || candidate.understood !== false) res = candidate;
        } catch (e) {
          log('error', { where: 'answer', message: String(e) });
          res = { reply: dialogue.replies[inv], cues: {}, fallbacks: INVESTOR_IDS, ms: 0 };
        }
      }
      if (!res) {
        panel.setThinking(inv, false);
        const reason = answer ? 'nonsense' : 'empty_stt';
        log('qa_misheard', { investor: inv, attempt: attempts, text: answer, reason, stt_ms: sttMs });
        const msg = attempts === 1 ? dialogue.repeat : dialogue.type;
        addTranscript(name, msg);
        setListenDock(name);
        hint = answer ? 'Try again' : 'No speech heard. Try again.';
        held = await speakBeforeTurn(inv, msg);
      }
    }
    addTranscript('You', answer);
    history.push({ investor: name, question, answer });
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
    recordReaction('qa_cues', {
      phase: 'qa', source: 'model', asker: inv, question, line: answer, attempts, typed, cues: res.cues,
      fallbacks: res.fallbacks, service_error: res.service_error, stt_ms: sttMs, llm_ms: res.ms, t_result: tResult,
      timing_origin: typed ? 'submit' : 'speech', ...reactionTiming(speechEnd, detected, shown),
    });
    panel.lookAt(inv);
    addTranscript(name, res.reply);
    setListenDock(name, `${name} is replying…`);
    await say(panel, inv, res.reply, null, replyAudio);
    log('qa_reply', { investor: inv, reply: res.reply, spoken_fallback: res.spoken_fallback });
    panel.setLean(inv, false);
    markAsker(null);
    await sleep(220);
  }
  panel.allLookAtUser();
}

// Remember a held key across the question/answer boundary, without opening
// the microphone on the investor’s voice or relying on OS key-repeat timing.
async function speakBeforeTurn(inv, text, prepared) {
  let held = false;
  const controller = new AbortController();
  const trackKey = e => {
    if (e.code !== 'Space' || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    held = e.type === 'keydown';
  };
  window.addEventListener('keydown', trackKey, { signal: controller.signal });
  window.addEventListener('keyup', trackKey, { signal: controller.signal });
  window.addEventListener('blur', () => { held = false; }, { signal: controller.signal });
  try {
    await say(panel, inv, text, null, prepared);
    return held;
  } finally { controller.abort(); }
}

function pushToTalk({ isRetry, held, hint }) {
  return new Promise(resolve => {
    const dock = $('dock-ptt');
    const btn = $('btn-ptt');
    const bars = $('ptt-bars');
    dock.classList.remove('rec');
    dock.classList.toggle('retry', isRetry || !!hint);
    $('ptt-title').textContent = hint || (isRetry ? 'Try again' : 'Your turn');
    $('ptt-sub').innerHTML = isRetry
      ? 'Keep <kbd class="spacebar">SPACE</kbd> held down'
      : 'Hold <kbd class="spacebar">SPACE</kbd> to talk';
    setWaveBars(bars, 0);
    showDock('dock-ptt');

    const ctx = panel.ensureAudio();
    const track = stream?.getAudioTracks()[0];
    const controller = new AbortController();
    const opts = { signal: controller.signal };
    const chunks = [];
    let stopTap, input = null, started, speechEnd, stopping = false;

    const stop = issue => {
      if (stopping || (input === null && issue !== 'mic')) return;
      stopping = true;
      controller.abort();
      const released = Date.now();
      const ms = started ? released - started : 0;
      btn.classList.remove('rec');
      dock.classList.remove('rec');
      setTimeout(() => {
        stopTap?.();
        setWaveBars(bars, 0);
        const detected = Date.now();
        // Keep short, voiced words. A tap without speech never uses a retry.
        if (!issue && !speechEnd && ms < 350) issue = 'short_tap';
        if (!issue && !chunks.length) issue = 'mic';
        log('ptt', { ms, issue, t_release: released });
        resolve({ issue, ms, speechEnd: speechEnd || released, detected,
          blob: issue ? null : encodeWav(chunks, ctx.sampleRate) });
      }, issue ? 0 : SETTINGS.pttTailMs);
    };

    const start = control => {
      if (input !== null || stopping) return;
      input = control;
      started = Date.now();
      try {
        stopTap = createPcmTap(ctx, stream, frame => {
          chunks.push(frame);
          let sum = 0; for (const v of frame) sum += v * v;
          const rms = Math.sqrt(sum / frame.length);
          if (rms > 0.005) speechEnd = Date.now();
          setWaveBars(bars, Math.min(1, rms * 10));
        });
      } catch { stop('mic'); return; }
      dock.classList.add('rec');
      dock.classList.remove('retry');
      btn.classList.add('rec');
      $('ptt-title').textContent = '● Talking';
      $('ptt-sub').textContent = 'Let go when done';
    };

    if (!track || !track.enabled || track.readyState !== 'live' || track.muted) return stop('mic');
    track.addEventListener('ended', () => stop('mic'), opts);
    track.addEventListener('mute', () => stop('mic'), opts);
    window.addEventListener('keydown', e => {
      if (e.code !== 'Space' || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      start('space');
    }, opts);
    window.addEventListener('keyup', e => {
      if (e.code === 'Space' && input === 'space') { e.preventDefault(); stop(); }
    }, opts);
    btn.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      start(e.pointerId);
    }, opts);
    window.addEventListener('pointerup', e => { if (input === e.pointerId) stop(); }, opts);
    window.addEventListener('pointercancel', e => { if (input === e.pointerId) stop('interrupted'); }, opts);
    window.addEventListener('blur', () => stop('interrupted'), opts);
    if (held) start('space');
  });
}

function typedAnswer(reason) {
  return new Promise(resolve => {
    $('typed-title').textContent = reason || 'Type your answer';
    showDock('dock-typed');
    $('typed-input').value = '';
    $('typed-input').focus();
    const done = () => {
      const v = $('typed-input').value.trim(); if (!v) return;
      $('btn-typed').onclick = null; $('typed-input').onkeydown = null;
      resolve(v);
    };
    $('btn-typed').onclick = done;
    $('typed-input').onkeydown = e => { if (e.key === 'Enter') done(); };
  });
}

// ------------------------------------------------------------- verdicts
// Service failures and practice mode still use a detail the founder mentioned.
// Match only familiar pitch topics, never read an arbitrary transcript aloud.
function backupVerdict(id, decision, founder) {
  const counts = cueCounts[id];
  decision ||= counts.smile > counts.tilt + counts.frown ? 'in' : 'out';
  const topics = {
    cautious: [
      [/\b(team|developers?|designers?|mechanics?)\b/i, 'your team'],
      [/\bvans?\b/i, 'the van'], [/\blibrary\b/i, 'the library'],
      [/\b(competition|competitors?|rivals?)\b/i, 'the competition'],
      [/\b(trial|pilot)\b/i, 'your trial'],
    ],
    numbers: [
      [/\b(paying (?:customers|users)|people pay)\b/i, 'paying customers'],
      [/\bsubscribers?\b/i, 'your subscribers'],
      [/\b(prices?|fees?|euros?|pay)\b|€/i, 'pricing'],
      [/\bcosts?\b/i, 'your costs'], [/\bsales\b/i, 'sales'],
    ],
    vision: [
      [/\bstudents?\b/i, 'students'], [/\bhousemates?\b/i, 'housemates'],
      [/\b(cyclists?|bike riders?)\b/i, 'cyclists'], [/\bLeiden\b/i, 'Leiden'],
    ],
  };
  const alternatives = [
    [/\bstudy partners?\b/i, 'study partners'], [/\b(study|studying)\b/i, 'finding a place to study'],
    [/\bfridges?\b/i, 'shared fridges'], [/\bstickers?\b/i, 'the stickers'],
    [/\bbikes?\b/i, 'bike repairs'], [/\b(houseplants?|plants?)\b/i, 'houseplants'],
    [/\bapp\b/i, 'your app'],
  ];
  const topic = [...topics[id], ...alternatives].find(([pattern]) => pattern.test(founder))?.[1];
  if (!topic) return { decision, line: dialogue.verdicts[id][decision], fallback: true };
  const reasons = {
    cautious: [`Your point about ${topic} reassures me you can handle the risks.`,
      `Even after hearing about ${topic}, I’m worried a rival could copy this.`],
    numbers: [`What you said about ${topic} makes me think this could pay for itself.`,
      `I heard your point about ${topic}, but I’m unsure you’d cover your costs.`],
    vision: [`Your example about ${topic} helps me see who would use this.`,
      `You mentioned ${topic}, but I’m unsure what would bring people back.`],
  };
  return { decision, line: `${reasons[id][decision === 'in' ? 0 : 1]} I'm ${decision}.`, fallback: true };
}

function verdictCardHTML(id, item) {
  const isIn = item.decision === 'in';
  const art = document.createElement('article');
  art.className = 'verdict-card';
  art.style.setProperty('--vc', INVESTOR_INFO[id].color);
  art.innerHTML = `<h3><span class="verdict-who">${speakerName(id)}</span><span class="verdict-badge ${item.decision}">${isIn ? "I'M IN" : "I'M OUT"}</span></h3><p class="line"></p>`;
  art.querySelector('.line').textContent = item.line;
  return art;
}

async function runVerdicts({ noPitch = false } = {}) {
  setWaitDock('Deciding…', noPitch ? 'No pitch presented' : 'Watch the panel');
  INVESTOR_IDS.forEach(id => panel.setThinking(id, true));
  const founderLines = [fullPitchText || pitchLines.join(' '),
    ...transcript.filter(t => t.who === 'You').map(t => t.text)].filter(Boolean);
  let v;
  try {
    v = await api('/api/verdicts', {
      transcript: transcript.map(t => `${t.who}: ${t.text}`).join('\n'),
      founder_lines: founderLines,
      cue_counts: cueCounts,
      startup: startupText(),
      no_pitch: noPitch,
    });
  } catch (e) {
    v = {};
    log('error', { where: 'verdicts', message: String(e) });
  }
  for (const id of INVESTOR_IDS) {
    if (!v[id] || v[id].fallback) {
      v[id] = noPitch ? { decision: 'out', line: dialogue.noPitch[id], fallback: true }
        : backupVerdict(id, v[id]?.decision, founderLines.join(' '));
    }
  }
  const lines = Object.fromEntries(INVESTOR_IDS.map(id => [id, fetchSpeech(id, v[id].line)]));
  await Promise.race([Promise.all(Object.values(lines)), sleep(12000)]);
  INVESTOR_IDS.forEach(id => panel.setThinking(id, false));
  log('verdicts', { verdicts: v, cue_counts: cueCounts, no_pitch: noPitch });

  $('live-verdict-stream').replaceChildren();
  for (const id of INVESTOR_IDS) {
    panel.setLean(id, true); panel.lookAt(id); markAsker(id);
    setListenDock(INVESTOR_INFO[id].name, `${INVESTOR_INFO[id].name} decides…`);
    panel.showVerdict(id, v[id].decision);
    $('live-verdict-stream').appendChild(verdictCardHTML(id, v[id]));
    addTranscript(INVESTOR_INFO[id].name, `${v[id].decision.toUpperCase()}: ${v[id].line}`);
    await say(panel, id, v[id].line, null, lines[id]);
    panel.setLean(id, false);
    await sleep(550);
  }
  markAsker(null);
  panel.allLookAtUser();
  await sleep(450);
  return v;
}

function showEnd(v, { noPitch = false } = {}) {
  showView('v-end');
  $('end-title').textContent = noPitch ? 'No pitch this time' : 'The investors’ decisions';
  const inCount = INVESTOR_IDS.filter(id => v[id].decision === 'in').length;
  const outCount = INVESTOR_IDS.length - inCount;
  $('verdict-tally').innerHTML = noPitch
    ? ''
    : `${inCount ? `<span class="verdict-badge in">${inCount} IN</span>` : ''}${outCount ? `<span class="verdict-badge out">${outCount} OUT</span>` : ''}`;
  $('end-sub').textContent = noPitch ? 'We didn’t hear a pitch, so we skipped the questions.' : '';
  show('end-sub', noPitch);

  const stack = $('verdict-cards');
  stack.replaceChildren();
  for (const id of INVESTOR_IDS) stack.appendChild(verdictCardHTML(id, v[id]));

  const retryBtn = $('btn-retry-pitch');
  const feedbackBtn = $('btn-start-feedback');
  const link = $('next-link');
  show('btn-retry-pitch', noPitch);
  show('btn-start-feedback', !noPitch);
  show('next-link', noPitch);
  retryBtn.onclick = noPitch ? () => runRoom({ isRetry: true }) : null;

  if (noPitch) {
    link.href = fromTest ? `test.html?p=${encodeURIComponent(pid)}` : 'index.html';
    link.textContent = fromTest ? 'Back to Start' : 'Pick another startup';
  } else {
    const moments = pickReplayMoments(sessionCueEvents, 5);
    feedbackBtn.querySelector('span').textContent = moments.length
      ? `Review ${moments.length} reaction${moments.length === 1 ? '' : 's'} →` : 'Start interview →';
    feedbackBtn.querySelector('.cta-tag').classList.toggle('hidden', !moments.length);
    feedbackBtn.onclick = () => runInlineFeedback(moments);
  }
}

// ------------------------------------------------------------- 4. inline face review + 4-step survey
async function runInlineFeedback(moments) {
  $('btn-start-feedback').disabled = true;
  if (typeof panel.clearVerdicts === 'function') panel.clearVerdicts();
  panel.reset();
  if (moments.length) await runInlineReplay(moments);
  runInlineWrapup();
}

async function runInlineReplay(moments) {
  showView('v-replay');
  await log('replay_start', { moments, inline: true });
  await reviewReactions({ panel, moments, pid, log, inline: true });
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
      $('done-saved-tag').textContent = `Saved · ${pid}`;
      const hubHref = `test.html?p=${encodeURIComponent(pid)}`;
      $('btn-done-hub').href = hubHref;
      $('btn-done-quiet').href = hubHref;
      show('btn-done-hub', !fromTest);
      show('btn-done-again', !fromTest);
      show('done-quiet', fromTest);
    },
  });
}
