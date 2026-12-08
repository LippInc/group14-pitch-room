// Shared helpers: server calls, speaking, captions, top bar, WAV capture, logging, CSV,
// 1-tap cue answer card, replay moment picker, and the 3-card quick wrap-up questionnaire.
import { INVESTOR_IDS, INVESTOR_INFO } from './investors.js';
import { pickVoices } from './voices.js';

export async function api(path, body) {
  const r = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

let statusPromise = null;
export function getStatus() {
  if (!statusPromise) statusPromise = api('/api/status').catch(() => ({ fake: true, tts: 'browser' }));
  return statusPromise;
}

export async function transcribe(blob, hint = '') {
  const ct = (blob.type || '').toLowerCase();
  const ext = ct.includes('wav') ? 'wav' : ct.includes('ogg') ? 'ogg' : ct.includes('mp4') ? 'mp4' : 'webm';
  const fd = new FormData();
  fd.append('audio', blob, `speech.${ext}`);
  if (hint) fd.append('hint', hint);
  const r = await fetch('/api/transcribe', { method: 'POST', body: fd });
  if (!r.ok) throw new Error('transcribe failed');
  return r.json();
}

// Clean 16 kHz mono WAV encoder from raw Float32 PCM (avoids WebM/Opus compression & cut gaps)
export function encodeWav(chunks, inRate, outRate = 16000) {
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

// Continuous PCM mic tap: zero drop gaps between chunks
export function createPcmTap(ctx, mediaStream, onFrame) {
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

// Attach a hold-to-speak mic button to any text input/textarea. Opens the mic only while held and closes it on release.
const MIC_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';

export function attachVoiceNote(btn, inputEl, hint = 'startup pitch feedback') {
  if (!btn || !navigator.mediaDevices?.getUserMedia) {
    if (btn) btn.classList.add('hidden');
    return;
  }
  const idleHTML = `${MIC_ICON}<span>Hold to speak</span>`;
  btn.innerHTML = idleHTML;
  let recording = false, activeStream = null, audioCtx = null, stopTap = null, chunks = [], t0 = 0;

  const start = async e => {
    e.preventDefault();
    if (recording || btn.disabled) return;
    recording = true;
    chunks = [];
    t0 = Date.now();
    btn.classList.add('rec');
    btn.innerHTML = `${MIC_ICON}<span>Listening…</span>`;
    try {
      activeStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: true, channelCount: 1 },
      });
      if (!recording) { activeStream.getTracks().forEach(t => t.stop()); activeStream = null; return; }
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      stopTap = createPcmTap(audioCtx, activeStream, f => chunks.push(f));
    } catch {
      recording = false;
      btn.classList.remove('rec');
      btn.innerHTML = idleHTML;
    }
  };

  const stop = async () => {
    if (!recording) return;
    recording = false;
    const ms = Date.now() - t0;
    const rate = audioCtx ? audioCtx.sampleRate : 16000;
    if (stopTap) { stopTap(); stopTap = null; }
    if (activeStream) { activeStream.getTracks().forEach(t => t.stop()); activeStream = null; }
    if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
    btn.classList.remove('rec');
    if (ms < 350 || !chunks.length) {
      btn.innerHTML = idleHTML;
      return;
    }
    btn.disabled = true;
    btn.classList.add('busy');
    btn.innerHTML = `${MIC_ICON}<span>Transcribing…</span>`;
    try {
      const wav = encodeWav(chunks, rate);
      const res = await transcribe(wav, hint);
      const text = (res.text || '').trim();
      if (text) {
        const cur = inputEl.value.trim();
        inputEl.value = cur ? `${cur} ${text}` : text;
        inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
    } catch { /* ignore transient STT errors */ }
    btn.disabled = false;
    btn.classList.remove('busy');
    btn.innerHTML = idleHTML;
  };

  btn.addEventListener('pointerdown', start);
  window.addEventListener('pointerup', stop);
  window.addEventListener('pointercancel', stop);
  return () => {
    stop();
    btn.removeEventListener('pointerdown', start);
    window.removeEventListener('pointerup', stop);
    window.removeEventListener('pointercancel', stop);
  };
}

// ------------------------------------------------------------- speech out
export async function fetchSpeech(speaker, text) {
  const st = await getStatus();
  if (!st.tts || st.tts === 'browser') return null;
  try {
    const r = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, speaker }) });
    return r.status === 200 ? await r.arrayBuffer() : null;
  } catch (e) { console.warn('server voice failed, using the browser voice', e); return null; }
}

export async function say(panel, speaker, text, captionEl, prepared) {
  const buf = await (prepared || fetchSpeech(speaker, text));
  if (captionEl) showCaption(captionEl, speaker, text);
  if (buf) {
    try {
      if (INVESTOR_IDS.includes(speaker)) return await panel.speak(speaker, buf);
      return await playOnly(panel, buf);
    } catch (e) { console.warn('could not play the server audio', e); }
  }
  const voices = await pickVoices();
  const v = voices[speaker] || voices.narrator;
  if (INVESTOR_IDS.includes(speaker)) return panel.speakBrowser(speaker, text, v);
  return new Promise(res => {
    if (!('speechSynthesis' in window)) { res(); return; }
    const u = new SpeechSynthesisUtterance(text);
    if (v && v.voice) { u.voice = v.voice; u.lang = v.voice.lang; }
    u.rate = (v && v.rate) || 1;
    u.onend = res; u.onerror = res; speechSynthesis.speak(u);
    setTimeout(res, 4000 + text.length * 120);
  });
}

async function playOnly(panel, buf) {
  const ctx = panel.ensureAudio();
  if (ctx.state === 'suspended') await ctx.resume();
  const ab = await ctx.decodeAudioData(buf.slice(0));
  const src = ctx.createBufferSource(); src.buffer = ab; src.connect(ctx.destination);
  return new Promise(res => { src.onended = res; src.start(); });
}

const NAMES = { narrator: 'Founder', user: 'You' };
export function speakerName(id) { return INVESTOR_INFO[id]?.name || NAMES[id] || id; }
export function speakerColor(id) { return INVESTOR_INFO[id]?.color || (id === 'user' ? '#cc4a2f' : '#687285'); }

export function showCaption(el, speaker, text) {
  el.replaceChildren();
  if (!text) return;
  const chip = document.createElement('span'); chip.className = 'chip';
  chip.style.setProperty('--c', speakerColor(speaker));
  chip.append(document.createElement('i'), speakerName(speaker));
  const t = document.createElement('span'); t.textContent = text;
  el.append(chip, t);
}

// ------------------------------------------------------------- top bar, simplified for researchers
const MARK = `<svg viewBox="0 0 34 34" aria-hidden="true"><rect x="1" y="1" width="32" height="32" rx="9" fill="#1c2b48"/>
<circle cx="9.5" cy="15" r="4.1" fill="#7da3d9"/><circle cx="17" cy="13.5" r="4.5" fill="#5ec4ac"/><circle cx="24.5" cy="15" r="4.1" fill="#b49be8"/>
<rect x="5" y="21" width="24" height="5" rx="2" fill="#b37d4a"/></svg>`;

const PAGES = [
  ['test.html', 'Run', false],
  ['results.html', 'Results', false],
  ['index.html', 'Room', true],
  ['lab.html', 'Cue lab', true],
];

export async function renderTopbar(active) {
  const bar = document.getElementById('topbar');
  if (!bar) return;
  bar.className = 'topbar';
  if (params().get('from') === 'test') {
    document.body.classList.add('participant');
    bar.innerHTML = `<span class="brand">${MARK}<span>The Pitch Room</span></span>`;
    const pid = document.getElementById('pid');
    if (pid && params().get('p')) pid.readOnly = true;
    return;
  }
  bar.innerHTML = `<a class="brand" href="test.html">${MARK}<span>The Pitch Room</span></a>
    <nav class="topnav">${PAGES.map(([href, label, quiet]) =>
      `<a href="${href}"${quiet ? ' class="sub-nav"' : ''}${href === active ? ' aria-current="page"' : ''}>${label}</a>`
    ).join('')}</nav>
    <span class="mode-note" id="mode-pill"></span>`;
  const st = await getStatus();
  const pill = document.getElementById('mode-pill');
  const voice = { openai: 'OpenAI voices', kokoro: 'Kokoro voices', browser: 'browser voices' }[st.tts] || 'browser voices';
  if (st.fake) {
    pill.textContent = 'Practice mode';
    pill.classList.add('practice');
    pill.title = 'No OpenAI calls: speech is not transcribed and the investors react at random.';
  } else if (active === 'index.html') {
    pill.remove();
  } else {
    pill.textContent = 'OpenAI live';
    pill.title = `Cues: ${st.llm}${st.qa_llm && st.qa_llm !== st.llm ? `, Q&A: ${st.qa_llm}` : ''}, STT: ${st.stt}. Voice: ${voice}.`;
  }
}

// ------------------------------------------------------------- microphone level (0..1)
export function micLevel(stream, onLevel) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const src = ctx.createMediaStreamSource(stream);
  const an = ctx.createAnalyser(); an.fftSize = 1024; src.connect(an);
  const buf = new Float32Array(an.fftSize);
  let on = true;
  const loop = () => {
    if (!on) return;
    an.getFloatTimeDomainData(buf);
    let sum = 0; for (const v of buf) sum += v * v;
    onLevel(Math.min(1, Math.sqrt(sum / buf.length) * 9));
    requestAnimationFrame(loop);
  };
  loop();
  return () => { on = false; ctx.close(); };
}

// ------------------------------------------------------------- log + CSV
export function makeLogger(participant) {
  const t0 = Date.now();
  return (type, data = {}) => {
    const event = { type, t: Date.now(), t_rel_ms: Date.now() - t0, ...data };
    console.log('[log]', event);
    return api('/api/log', { participant, event }).catch(e => console.warn('log failed', e));
  };
}

export function toCSV(rows) {
  if (!rows.length) return '';
  const cols = [...new Set(rows.flatMap(r => Object.keys(r)))];
  const esc = v => `"${String(Array.isArray(v) ? v.join('; ') : (v ?? '')).replace(/"/g, '""')}"`;
  return [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n');
}

export function downloadCSV(filename, rows) {
  if (!rows.length) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + toCSV(rows)], { type: 'text/csv' }));
  a.download = filename; a.click();
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function shuffle(arr, seedStr = '') {
  let seed = 0; for (const c of seedStr) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor((seedStr ? rnd() : Math.random()) * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export function params() { return new URLSearchParams(location.search); }

// ------------------------------------------------------------- replay moment selection (Proposal v2)
export const CUE_IDS = ['nod', 'tilt', 'frown', 'smile'];

export function pickReplayMoments(events, maxCount = 5) {
  let startIdx = 0;
  for (let idx = events.length - 1; idx >= 0; idx--) {
    if (events[idx].type === 'session_start') { startIdx = idx; break; }
  }
  const latest = events.slice(startIdx);
  const cands = [];
  for (const e of latest) {
    if (e.type !== 'pitch_cues' && e.type !== 'qa_cues') continue;
    for (const [inv, label] of Object.entries(e.cues || {})) {
      if (CUE_IDS.includes(label)) cands.push({ investor: inv, cue: label, line: e.line, phase: e.phase, t: e.t });
    }
  }
  const wordCount = s => String(s || '').trim().split(/\s+/).filter(Boolean).length;
  const fullCands = cands.filter(x => wordCount(x.line) >= 4);
  const pool = fullCands.length >= CUE_IDS.length ? fullCands : cands;
  const picked = [];
  const usedLines = new Set();
  for (const c of CUE_IDS) {
    const match = pool.find(x => x.cue === c && !usedLines.has(x.line))
      || pool.find(x => x.cue === c)
      || cands.find(x => x.cue === c);
    if (match) { picked.push(match); usedLines.add(match.line); }
  }
  const rest = shuffle(pool.filter(x => !picked.includes(x)));
  for (const c of [...rest.filter(x => !usedLines.has(x.line)), ...rest]) {
    if (picked.length >= maxCount) break;
    if (!picked.includes(c)) { picked.push(c); usedLines.add(c.line); }
  }
  return picked.slice(0, maxCount).sort((a, b) => a.t - b.t);
}

// ------------------------------------------------------------- 1-tap answer card (cue check + replay)
export const MEANINGS = [
  { id: 'nod', text: 'I follow you' },
  { id: 'tilt', text: "I don't get that" },
  { id: 'frown', text: 'I doubt that' },
  { id: 'smile', text: 'I like that' },
  { id: 'bored', text: "I'm bored" },
  { id: 'annoyed', text: "I'm annoyed" },
];
const UNSURE = { id: 'unsure', text: "Can't tell" };
const OTHER = { id: 'other', text: 'Something else…' };

export function autoCode(intended, choice) {
  if (choice === intended) return 'clear';
  if (choice === 'unsure') return 'ambiguous';
  if (choice === 'other') return 'to_code';
  return 'misleading';
}

export function showWatchingCard(box, who) {
  box.classList.add('watching');
  box.innerHTML = `<div class="answer-wait"><b>Watch ${who}…</b><span>Answer options appear right after the reaction.</span></div>`;
}

// Unified 1-tap answer card: choices are always visible first; optional spoken/typed note lives cleanly below.
// Clicking any direct meaning or "Can't tell" resolves immediately (180 ms confirmation) and includes any optional note.
// Clicking "Something else…" focuses the note input and shows a Save button.
export function answerCard(box, { who, seed, allowVoice = true, inline = false }) {
  box.classList.remove('watching');
  return new Promise(resolve => {
    const thoughts = shuffle(MEANINGS, seed);
    const fallbacks = [UNSURE, OTHER];
    const allOpts = [...thoughts, ...fallbacks];
    const gridClass = inline ? 'inline-replay-options' : 'options';
    box.innerHTML = `
      <p class="ask">What do you think ${who} was thinking here?</p>
      <div class="${gridClass}">${thoughts.map(o =>
        `<button type="button" class="option" data-id="${o.id}" aria-pressed="false">“${o.text}”</button>`
      ).join('')}</div>
      <div class="option-fallbacks">${fallbacks.map(o =>
        `<button type="button" class="option option-meta" data-id="${o.id}" aria-pressed="false">${o.text}</button>`
      ).join('')}</div>
      <div class="ac-note">
        <div class="ac-note-head">
          <label for="ac-words">Own words <span class="faint">(optional)</span></label>
          ${allowVoice ? '<button type="button" class="voice-btn own-mic"></button>' : ''}
        </div>
        <div class="ac-note-row">
          <input id="ac-words" class="words" placeholder="Optional — say or type a quick thought" autocomplete="off">
          <button type="button" class="primary save-other hidden">Save</button>
        </div>
      </div>`;

    const $ = s => box.querySelector(s);
    const cleanupVoice = allowVoice ? attachVoiceNote($('.own-mic'), $('.words'), 'investor facial expression meaning') : null;

    let settled = false;
    let pickingOther = false;
    const finish = (choice, choiceText) => {
      if (settled) return;
      settled = true;
      if (cleanupVoice) cleanupVoice();
      resolve({
        choice,
        choice_text: choiceText,
        own_words: $('.words').value.trim(),
        did: '',
      });
    };

    box.querySelectorAll('.option').forEach(b => {
      b.onclick = () => {
        if (settled) return;
        const id = b.dataset.id;
        box.querySelectorAll('.option').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
        if (id === 'other') {
          pickingOther = true;
          $('.save-other').classList.remove('hidden');
          $('.words').placeholder = 'What did it look like?';
          $('.words').focus();
          return;
        }
        pickingOther = false;
        $('.save-other').classList.add('hidden');
        const picked = allOpts.find(o => o.id === id);
        setTimeout(() => finish(id, picked.text), 180);
      };
    });

    const submitOther = () => {
      const txt = $('.words').value.trim();
      finish('other', txt || 'Something else');
    };
    $('.save-other').onclick = submitOther;
    $('.words').onkeydown = e => {
      if (e.key === 'Enter' && pickingOther) {
        e.preventDefault();
        submitOther();
      }
    };
  });
}

// ------------------------------------------------------------- 4-card quick wrap-up questionnaire (Proposal + Godspeed + SUS)
export const TURN_ITEMS = [
  ['turn_who', 'It was always clear which investor was talking to me.'],
  ['turn_when', 'I knew when it was my turn to speak.'],
  ['faces_noticed', 'I noticed how the investors reacted while I was talking.'],
];

export const FEEL_TAGS = [
  { id: 'clear_turns', label: 'Clear turns' },
  { id: 'natural', label: 'Felt natural' },
  { id: 'faces_clear', label: 'Faces were clear' },
  { id: 'fun', label: 'Fun to pitch' },
  { id: 'wait_slow', label: 'Wait felt slow' },
  { id: 'unsure_turn', label: 'Unsure when to speak' },
  { id: 'faces_off', label: 'Faces felt off' },
  { id: 'stressful', label: 'Felt stressful' },
];

// Godspeed questionnaire (Bartneck et al., 2009) — Likeability & Perceived Intelligence (5-point semantic differential)
export const GODSPEED_LIKEABILITY = [
  ['gs_like_1', 'Dislike', 'Like'],
  ['gs_like_2', 'Unfriendly', 'Friendly'],
  ['gs_like_3', 'Unkind', 'Kind'],
  ['gs_like_4', 'Unpleasant', 'Pleasant'],
  ['gs_like_5', 'Awful', 'Nice'],
];

export const GODSPEED_INTELLIGENCE = [
  ['gs_int_1', 'Incompetent', 'Competent'],
  ['gs_int_2', 'Ignorant', 'Knowledgeable'],
  ['gs_int_3', 'Irresponsible', 'Responsible'],
  ['gs_int_4', 'Unintelligent', 'Intelligent'],
  ['gs_int_5', 'Foolish', 'Sensible'],
];

// System Usability Scale (Brooke, 1996) — all 10 items preserved for a valid 0-100 score
export const SUS_ITEMS = [
  'I think that I would like to use this system frequently.',
  'I found the system unnecessarily complex.',
  'I thought the system was easy to use.',
  'I think that I would need the support of a technical person to be able to use this system.',
  'I found the various functions in this system were well integrated.',
  'I thought there was too much inconsistency in this system.',
  'I would imagine that most people would learn to use this system very quickly.',
  'I found the system very cumbersome to use.',
  'I felt very confident using the system.',
  'I needed to learn a lot of things before I could get going with this system.',
];

// Renders a 4-step progressive questionnaire inside { bodyEl, footEl }.
export function mountWrapupWizard({ bodyEl, footEl, pid, log, onDone, getPid }) {
  const answers = {};
  const selectedTags = new Set();
  let comment = '';
  let step = 0; // 0 = Turn-taking + tags + note, 1 = Godspeed (Likeability + Intelligence), 2 = SUS 1..5, 3 = SUS 6..10
  const TOTAL_STEPS = 4;

  const renderScaleItem = (key, text, lo = 'Strongly disagree', hi = 'Strongly agree') => {
    const val = answers[key] || 0;
    return `
      <div class="scale-item" data-key="${key}">
        <div class="scale-q">${text}</div>
        <div class="scale-row" role="group" aria-label="${text}">
          ${[1, 2, 3, 4, 5].map(n =>
            `<button type="button" class="scale-btn" data-key="${key}" data-val="${n}" aria-pressed="${val === n}">${n}</button>`
          ).join('')}
        </div>
        <div class="scale-ends"><span>${lo}</span><span>${hi}</span></div>
      </div>`;
  };

  const renderBipolarRow = ([key, lo, hi]) => {
    const val = answers[key] || 0;
    return `
      <div class="bipolar-row" data-key="${key}" role="group" aria-label="${lo} to ${hi}">
        <span class="bipolar-end left">${lo}</span>
        <div class="bipolar-dots">
          ${[1, 2, 3, 4, 5].map(n =>
            `<button type="button" class="bipolar-btn" data-key="${key}" data-val="${n}" aria-pressed="${val === n}">${n}</button>`
          ).join('')}
        </div>
        <span class="bipolar-end right">${hi}</span>
      </div>`;
  };

  function validate(keys) {
    const missing = keys.filter(k => !answers[k]);
    bodyEl.querySelectorAll('.scale-item, .bipolar-row').forEach(el => {
      el.classList.toggle('missing', missing.includes(el.dataset.key));
    });
    const errEl = bodyEl.querySelector('.wiz-err');
    if (missing.length) {
      if (errEl) {
        errEl.textContent = `Please pick a number for ${missing.length === 1 ? 'the highlighted item' : `all ${missing.length} highlighted items`}.`;
        errEl.classList.remove('hidden');
      }
      bodyEl.querySelector('.missing')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return false;
    }
    if (errEl) errEl.classList.add('hidden');
    return true;
  }

  function render() {
    const pct = Math.round(((step + 1) / TOTAL_STEPS) * 100);
    const header = `
      <div class="prog-head">
        <span class="prog-count">Step ${step + 1} of ${TOTAL_STEPS}</span>
      </div>
      <div class="prog-track"><div class="prog-fill" style="width:${pct}%"></div></div>`;

    if (step === 0) {
      bodyEl.innerHTML = `
        ${header}
        <h2 class="col-title" style="font-size:24px">How did it feel?</h2>
        <p class="col-sub" style="margin-bottom:14px">Tap your first impression. Takes about a minute.</p>
        <div class="scale-list">
          ${TURN_ITEMS.map(([k, q]) => renderScaleItem(k, q)).join('')}
        </div>
        <div class="tag-block">
          <div class="tag-block-title">Pick anything that fits (optional)</div>
          <div class="tag-chips">
            ${FEEL_TAGS.map(t =>
              `<button type="button" class="tag-chip" data-tag="${t.id}" aria-pressed="${selectedTags.has(t.id)}">${t.label}</button>`
            ).join('')}
          </div>
        </div>
        <div class="voice-note-box">
          <div class="voice-note-head">
            <label for="wiz-comment">Anything stand out? (optional)</label>
            <button type="button" class="voice-btn" id="wiz-mic"></button>
          </div>
          <textarea id="wiz-comment" placeholder="Type a quick line or hold the mic button to say it" style="min-height:62px"></textarea>
        </div>
        <p class="notice error hidden wiz-err" style="margin-top:14px"></p>`;
      const ta = bodyEl.querySelector('#wiz-comment');
      ta.value = comment;
      ta.oninput = () => { comment = ta.value; };
      attachVoiceNote(bodyEl.querySelector('#wiz-mic'), ta, 'startup pitch panel experience');

      bodyEl.querySelectorAll('.tag-chip').forEach(b => {
        b.onclick = () => {
          const id = b.dataset.tag;
          if (selectedTags.has(id)) selectedTags.delete(id); else selectedTags.add(id);
          b.setAttribute('aria-pressed', String(selectedTags.has(id)));
        };
      });

      footEl.innerHTML = `<button type="button" class="primary big full" id="wiz-next">Next: rate the investors</button>`;
      footEl.querySelector('#wiz-next').onclick = () => {
        if (!validate(TURN_ITEMS.map(t => t[0]))) return;
        step = 1;
        render();
        bodyEl.scrollTop = 0;
      };
    } else if (step === 1) {
      const gsKeys = [...GODSPEED_LIKEABILITY, ...GODSPEED_INTELLIGENCE].map(x => x[0]);
      bodyEl.innerHTML = `
        ${header}
        <h2 class="col-title" style="font-size:24px">How did the investors seem?</h2>
        <p class="col-sub" style="margin-bottom:12px">Tap quickly between each word pair — go with your gut.</p>
        <div class="bipolar-group">
          <div class="bipolar-head">Likeability</div>
          <div class="bipolar-list">${GODSPEED_LIKEABILITY.map(renderBipolarRow).join('')}</div>
        </div>
        <div class="bipolar-group">
          <div class="bipolar-head">Perceived intelligence</div>
          <div class="bipolar-list">${GODSPEED_INTELLIGENCE.map(renderBipolarRow).join('')}</div>
        </div>
        <p class="notice error hidden wiz-err" style="margin-top:14px"></p>`;

      footEl.innerHTML = `
        <div class="row" style="flex-wrap:nowrap">
          <button type="button" class="ghost" id="wiz-back">Back</button>
          <button type="button" class="primary big" style="flex:1;justify-content:center" id="wiz-next">Next: usability check</button>
        </div>`;

      footEl.querySelector('#wiz-back').onclick = () => {
        step = 0;
        render();
        bodyEl.scrollTop = 0;
      };
      footEl.querySelector('#wiz-next').onclick = () => {
        if (!validate(gsKeys)) return;
        step = 2;
        render();
        bodyEl.scrollTop = 0;
      };
    } else if (step === 2 || step === 3) {
      const start = step === 2 ? 0 : 5;
      const slice = SUS_ITEMS.slice(start, start + 5);
      const keys = slice.map((_, idx) => `sus_${start + idx + 1}`);
      bodyEl.innerHTML = `
        ${header}
        <h2 class="col-title" style="font-size:24px">Using the system (${step === 2 ? '1–5' : '6–10'})</h2>
        <p class="col-sub" style="margin-bottom:14px">Go with your gut. 1 is strongly disagree, 5 is strongly agree.</p>
        <div class="scale-list">
          ${slice.map((q, idx) => renderScaleItem(`sus_${start + idx + 1}`, q)).join('')}
        </div>
        <p class="notice error hidden wiz-err" style="margin-top:14px"></p>`;

      footEl.innerHTML = `
        <div class="row" style="flex-wrap:nowrap">
          <button type="button" class="ghost" id="wiz-back">Back</button>
          <button type="button" class="primary big" style="flex:1;justify-content:center" id="wiz-next">${step === 2 ? 'Next 5' : 'Finish and save'}</button>
        </div>`;

      footEl.querySelector('#wiz-back').onclick = () => {
        step--;
        render();
        bodyEl.scrollTop = 0;
      };
      footEl.querySelector('#wiz-next').onclick = async () => {
        if (!validate(keys)) return;
        if (step === 2) {
          step = 3;
          render();
          bodyEl.scrollTop = 0;
          return;
        }
        const activePid = (getPid ? getPid() : pid || '').trim();
        if (!activePid) {
          const errEl = bodyEl.querySelector('.wiz-err');
          errEl.textContent = 'Fill in the participant number at the top.';
          errEl.classList.remove('hidden');
          return;
        }
        let s = 0;
        for (let i = 1; i <= 10; i++) s += i % 2 ? answers[`sus_${i}`] - 1 : 5 - answers[`sus_${i}`];
        const avgOf = items => Number((items.reduce((acc, [k]) => acc + answers[k], 0) / items.length).toFixed(2));
        const result = {
          participant: activePid,
          ...answers,
          likeability: avgOf(GODSPEED_LIKEABILITY),
          intelligence: avgOf(GODSPEED_INTELLIGENCE),
          sus_score: s * 2.5,
          feel_tags: [...selectedTags],
          comment: comment.trim(),
        };
        const btn = footEl.querySelector('#wiz-next');
        btn.disabled = true;
        btn.textContent = 'Saving…';
        const logger = log || makeLogger(activePid);
        await logger('survey_answers', result);
        await logger('survey_end');
        if (onDone) onDone(result);
      };
    }

    bodyEl.querySelectorAll('.scale-btn, .bipolar-btn').forEach(b => {
      b.onclick = () => {
        const k = b.dataset.key;
        answers[k] = Number(b.dataset.val);
        const item = b.closest('.scale-item, .bipolar-row');
        item.classList.remove('missing');
        item.querySelectorAll('.scale-btn, .bipolar-btn').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      };
    });
  }

  render();
}
