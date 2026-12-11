// Shared helpers: server calls, speaking, captions, 3-tab top bar, WAV capture, logging, CSV,
// visual startup card, Tap -> Next answer card, replay moment picker, and visual 4-step wrap-up.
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

// Crisp monochrome icons shared across cards, controls, and handoff screens
export const UI_ICONS = {
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  speaker: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 6a8.5 8.5 0 0 1 0 12"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="6,4 20,12 6,20"/></svg>',
  replay: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="#1c2b48" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>',
  users: '<svg viewBox="0 0 24 24" fill="none" stroke="#1f7a65" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  bike: '<svg viewBox="0 0 24 24" fill="none" stroke="#315c9a" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="16" r="4"/><circle cx="19" cy="16" r="4"/><path d="M5 16 10 8l3 8H5m8 0 4-8H9m10 8L16 4h-3M8 6h3"/></svg>',
  mail: '<svg viewBox="0 0 24 24" fill="none" stroke="#315c9a" stroke-width="2" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="3"/><path d="m3 7 9 6 9-6"/></svg>',
  sales: '<svg viewBox="0 0 24 24" fill="none" stroke="#6949a8" stroke-width="2" stroke-linejoin="round"><path d="M5 8h14l2 13H3L5 8Z"/><path d="M9 10V6a3 3 0 0 1 6 0v4"/></svg>',
  rival: '<svg viewBox="0 0 24 24" fill="none" stroke="#cc4a2f" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
  coin: '<svg viewBox="0 0 24 24" fill="none" stroke="#1f7a65" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M14.5 9a3.5 3.5 0 0 0-5 0v6a3.5 3.5 0 0 0 5 0M8 12h5"/></svg>',
  trend: '<svg viewBox="0 0 24 24" fill="none" stroke="#1f7a55" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>',
  quote: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  headset: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>',
  laptop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M2 20h20"/></svg>',
  card: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="7" y1="9" x2="17" y2="9"/><line x1="7" y1="13" x2="13" y2="13"/></svg>',
};

// Small brand marks help the founder recognise the selected company at a glance.
const STARTUP_MARKS = {
  studynest: '<path d="M5 16 20 5l15 11" fill="none" stroke="#fff" stroke-width="3"/><circle cx="20" cy="14" r="2.5" fill="#ffd47a"/><path d="M7 18q7 0 12 4v12q-5-4-12-4Z" fill="#b9d7fc"/><path d="M33 18q-7 0-12 4v12q5-4 12-4Z" fill="#fff"/>',
  fridgeshare: '<rect x="9" y="5" width="22" height="30" rx="4" fill="white"/><path d="M9 17h22m-17-7v3m0 9v4" stroke="#276653" stroke-width="2.5"/><path d="m21 22 6-1 1 6-6 1Z" fill="#ffb057"/>',
  bikedoc: '<g fill="none" stroke="white" stroke-width="2.2"><circle cx="10" cy="25" r="6"/><circle cx="30" cy="25" r="6"/><path d="m10 25 7-11 5 11H10m12 0 5-11H17m13 11L26 9h-5m-8 2h5"/></g>',
  plantpal: '<path d="M20 24V14" stroke="#fff" stroke-width="2"/><path d="M20 19Q7 19 7 8q13 0 13 11Z" fill="#addb9d"/><path d="M20 16Q20 5 33 5 33 16 20 16Z" fill="#fff"/><path d="M11 22h18l-3 12H14Z" fill="#ffbb84"/>',
};

export function startupCardHTML(s) {
  if (!s) return '';
  const mark = STARTUP_MARKS[s.id];
  return `
    <div class="fact-head">
      ${mark ? `<svg class="startup-mark" style="background:${s.hue}" viewBox="0 0 40 40" aria-hidden="true">${mark}</svg>` : ''}
      <h3>${s.name}</h3>
    </div>
    <p class="one">${s.shortPitch || s.pitch}</p>
    <dl class="pitch-facts">${s.stats.map(([icon, label, value]) => `
      <div>
        <dt><span aria-hidden="true">${UI_ICONS[icon]}</span>${label}</dt>
        <dd>${value}</dd>
      </div>`).join('')}
    </dl>
    <p class="fact-ask">We’re offering <strong>${s.share} of ${s.name}</strong> for <strong>${s.investment}</strong>.</p>`;
}

// Render compact visual step pips (e.g. 5 moments or 8 clips or 4 survey steps)
export function stepPipsHTML(total, activeIndex) {
  return `<div class="step-pips" aria-hidden="true">${Array.from({ length: total }, (_, idx) => {
    const cls = idx < activeIndex ? 'done' : idx === activeIndex ? 'now' : '';
    return `<i class="step-pip ${cls}"></i>`;
  }).join('')}</div>`;
}

// Attach a hold-to-speak mic button to any text input/textarea. Opens the mic only while held and closes it on release.
const MIC_ICON = UI_ICONS.mic;

export function attachVoiceNote(btn, inputEl, hint = 'startup pitch feedback', { compact = false, busy = () => {} } = {}) {
  if (!btn || !navigator.mediaDevices?.getUserMedia) {
    if (btn) btn.classList.add('hidden');
    return;
  }
  const hintEl = document.createElement('span');
  hintEl.className = 'voice-hint';
  hintEl.setAttribute('role', 'status');
  btn.after(hintEl);
  const idleHTML = compact ? MIC_ICON : `${MIC_ICON}<span>Hold to speak</span>`;
  const recHTML = compact ? MIC_ICON : `${MIC_ICON}<span>Listening…</span>`;
  const busyHTML = compact ? MIC_ICON : `${MIC_ICON}<span>Transcribing…</span>`;
  btn.innerHTML = idleHTML;
  if (compact) btn.title = 'Hold to speak a note';
  let requestNo = 0;
  let recording = false, activeStream = null, audioCtx = null, stopTap = null, chunks = [], t0 = 0;

  const start = async e => {
    e.preventDefault();
    if (recording || btn.disabled) return;
    recording = true;
    chunks = [];
    const request = ++requestNo;
    busy(true);
    hintEl.textContent = 'Starting mic…';
    t0 = 0;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: true, channelCount: 1 },
      });
      if (!recording || request !== requestNo) { stream.getTracks().forEach(t => t.stop()); return; }
      activeStream = stream;
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      stopTap = createPcmTap(audioCtx, activeStream, f => chunks.push(f));
      t0 = Date.now();
      btn.classList.add('rec');
      btn.innerHTML = recHTML;
      hintEl.textContent = '';
    } catch {
      if (request !== requestNo) return;
      recording = false;
      activeStream?.getTracks().forEach(t => t.stop());
      hintEl.textContent = 'Mic unavailable. Type instead.';
      busy(false);
      btn.classList.remove('rec');
      btn.innerHTML = idleHTML;
    }
  };

  const stop = async () => {
    if (!recording) return;
    recording = false;
    requestNo++;
    const ms = Date.now() - t0;
    const rate = audioCtx ? audioCtx.sampleRate : 16000;
    if (stopTap) { stopTap(); stopTap = null; }
    if (activeStream) { activeStream.getTracks().forEach(t => t.stop()); activeStream = null; }
    if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
    btn.classList.remove('rec');
    if (!t0 || ms < 350 || !chunks.length) {
      hintEl.textContent = 'Hold until you finish speaking.';
      busy(false);
      btn.innerHTML = idleHTML;
      return;
    }
    btn.disabled = true;
    btn.classList.add('busy');
    btn.innerHTML = busyHTML;
    try {
      const wav = encodeWav(chunks, rate);
      const res = await transcribe(wav, hint);
      const text = (res.text || '').trim();
      if (text) {
        const cur = inputEl.value.trim();
        inputEl.value = cur ? `${cur} ${text}` : text;
        inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      } else hintEl.textContent = 'Nothing heard. Try again or type.';
    } catch { hintEl.textContent = 'Couldn’t transcribe. Try again or type.'; }
    busy(false);
    btn.disabled = false;
    btn.classList.remove('busy');
    btn.innerHTML = idleHTML;
  };

  btn.addEventListener('pointerdown', start);
  window.addEventListener('pointerup', stop);
  window.addEventListener('pointercancel', stop);
  window.addEventListener('blur', stop);
  return () => {
    stop();
    btn.removeEventListener('pointerdown', start);
    window.removeEventListener('pointerup', stop);
    window.removeEventListener('pointercancel', stop);
    window.removeEventListener('blur', stop);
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

// ------------------------------------------------------------- top bar (3 clear tabs)
const MARK = `<svg viewBox="0 0 34 34" aria-hidden="true"><rect x="1" y="1" width="32" height="32" rx="9" fill="#1c2b48"/>
<circle cx="9.5" cy="15" r="4.1" fill="#7da3d9"/><circle cx="17" cy="13.5" r="4.5" fill="#5ec4ac"/><circle cx="24.5" cy="15" r="4.1" fill="#b49be8"/>
<rect x="5" y="21" width="24" height="5" rx="2" fill="#b37d4a"/></svg>`;

const PAGES = [
  ['test.html', 'Start', false],
  ['results.html', 'Results', false],
  ['lab.html', 'Test Faces', true],
];

export async function renderTopbar(active) {
  const bar = document.getElementById('topbar');
  if (!bar) return;
  bar.className = 'topbar';
  if (params().get('from') === 'test') {
    document.body.classList.add('participant');
    const p = params().get('p') || '';
    const hubHref = p ? `test.html?p=${encodeURIComponent(p)}` : 'test.html';
    bar.innerHTML = `<span class="brand">${MARK}<span>The Pitch Room</span></span>
      <button type="button" class="exit-session-btn" id="btn-exit-session" aria-label="Stop and exit session">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
        <span>Exit</span>
      </button>`;
    const pid = document.getElementById('pid');
    if (pid && p) pid.readOnly = true;

    let dlg = document.getElementById('exit-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'exit-dialog';
      dlg.className = 'confirm-dialog';
      dlg.setAttribute('aria-labelledby', 'exit-title');
      dlg.innerHTML = `<form method="dialog">
        <h2 id="exit-title">Stop this session?</h2>
        <p>You will return to the Start Hub. Submitted answers are saved. Unfinished answers will be lost.</p>
        <div class="confirm-actions">
          <button type="submit" value="cancel" class="ghost" autofocus>Keep going</button>
          <button type="submit" value="exit" class="danger">Stop &amp; exit</button>
        </div>
      </form>`;
      document.body.appendChild(dlg);
      dlg.addEventListener('close', () => {
        if (dlg.returnValue !== 'exit') return;
        try { if ('speechSynthesis' in window) speechSynthesis.cancel(); } catch { /* ignore */ }
        location.href = hubHref;
      });
    }

    const exitBtn = document.getElementById('btn-exit-session');
    exitBtn.onclick = () => {
      // Skip confirmation if still on the pre-start setup/prepare screen or already finished
      const preOrDone = ['setup', 'v-checkin', 'v-prepare', 'done', 'v-done'].some(id => {
        const el = document.getElementById(id);
        return el && !el.classList.contains('hidden');
      });
      if (preOrDone) {
        try { if ('speechSynthesis' in window) speechSynthesis.cancel(); } catch { /* ignore */ }
        location.href = hubHref;
        return;
      }
      dlg.returnValue = '';
      dlg.showModal();
    };
    return;
  }
  bar.innerHTML = `<a class="brand" href="test.html">${MARK}<span>The Pitch Room</span></a>
    <nav class="topnav" aria-label="Main navigation">${PAGES.map(([href, label, quiet]) =>
      `<a href="${href}"${quiet ? ' class="sub-nav"' : ''}${href === active ? ' aria-current="page"' : ''}>${label}</a>`
    ).join('')}</nav>
    <span class="mode-note" id="mode-pill"></span>`;
  const st = await getStatus();
  const pill = document.getElementById('mode-pill');
  if (!pill) return;
  const voice = { openai: 'OpenAI voices', kokoro: 'Kokoro voices', browser: 'browser voices' }[st.tts] || 'browser voices';
  if (st.fake) {
    pill.textContent = 'Practice mode';
    pill.classList.add('practice');
    pill.title = 'No OpenAI calls: speech is not transcribed and the investors react at random.';
  } else if (active === 'index.html' || active === 'clips.html') {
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
export { makeLogger } from './records.js';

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
  const latest = events.slice(Math.max(0, events.findLastIndex(e => e.type === 'session_start')));
  const candidates = [];
  for (const e of latest) {
    if (!['pitch_cues', 'qa_cues', 'pause_nod'].includes(e.type) || !e.line?.trim()) continue;
    for (const [investor, cue] of Object.entries(e.cues || {})) {
      if (!CUE_IDS.includes(cue)) continue;
      if (e.shown_at && !e.shown_at[investor]) continue;
      candidates.push({ investor, cue, line: e.line, phase: e.phase, question: e.question || '',
        asker: e.asker || '', cue_source: e.type === 'pause_nod' ? 'scripted' : 'model',
        t: e.shown_at?.[investor] ?? e.t });
    }
  }
  candidates.sort((a, b) => a.t - b.t);
  const first = CUE_IDS.map(c => candidates.find(m => m.cue === c)).filter(Boolean);
  const extras = shuffle(candidates.filter(m => !first.includes(m)));
  return [...first, ...extras].slice(0, maxCount).sort((a, b) => a.t - b.t);
}

// ------------------------------------------------------------- Tap -> Next answer card (cue check + replay)
export const MEANINGS = [
  { id: 'nod', text: 'I follow you' },
  { id: 'tilt', text: "I don't get that" },
  { id: 'frown', text: 'I doubt that' },
  { id: 'smile', text: 'I like that' },
  { id: 'bored', text: "I'm bored" },
  { id: 'annoyed', text: "I'm annoyed" },
];
const UNSURE = { id: 'unsure', text: "Can't tell" };
const OTHER = { id: 'other', text: 'Other…' };

export function autoCode(intended, choice) {
  if (choice === intended) return 'clear';
  if (choice === 'unsure') return 'ambiguous';
  if (choice === 'other' || choice === 'free') return 'to_code';
  return 'misleading';
}

export function showWatchingCard(box, who, footEl = null) {
  box.classList.add('watching');
  box.innerHTML = `<div class="answer-wait"><span class="watch-pulse" aria-hidden="true"></span><b>Watch ${who}…</b></div>`;
  if (footEl) {
    footEl.innerHTML = `<button type="button" class="primary big full" disabled>Watching…</button>`;
  }
}

// Capture the participant's unprompted reading before displaying any labels.
// A list choice is secondary and never replaces or edits that reading.
function answerCard(box, foot, who, seed, initial, canBack, nextLabel) {
  return new Promise(resolve => {
    box.classList.remove('watching');
    const choices = [...shuffle(MEANINGS, seed), UNSURE, OTHER];
    const draft = initial?.own_words || '';
    let words = draft;
    let cleanupVoice;
    function finish(answer) {
      cleanupVoice?.();
      foot.inert = box.inert = true;
      resolve(answer);
    }
    function actions(label, back, next) {
      foot.innerHTML = `<div class="row review-actions">
        ${back ? '<button type="button" class="ghost ac-back" aria-label="Back">←</button>' : ''}
        <button type="button" class="primary big ac-next">${label}</button></div>`;
      if (back) foot.querySelector('.ac-back').onclick = back;
      const button = foot.querySelector('.ac-next');
      button.onclick = next;
      return button;
    }
    function firstThought() {
      box.innerHTML = `<label class="ask" for="ac-free">What do you think ${who} was thinking?</label>
        <div class="free-box"><textarea id="ac-free" class="free-input" rows="2" placeholder="Say or type a few words…"></textarea>
        <div class="free-tools"><button type="button" class="voice-btn free-mic"></button></div></div>
        <button type="button" class="ghost unsure-reading">I can’t tell</button>`;
      const ta = box.querySelector('textarea');
      ta.value = words;
      const next = actions('Choose a meaning →', canBack ? () => finish(null) : null, () => {
        if (!ta.value.trim()) return;
        words = ta.value.trim();
        cleanupVoice?.();
        cleanupVoice = null;
        closestMatch();
      });
      const unsure = box.querySelector('.unsure-reading');
      unsure.onclick = () => finish({ choice: UNSURE.id, choice_text: UNSURE.text, own_words: '' });
      const sync = () => {
        next.disabled = !ta.value.trim();
        unsure.hidden = Boolean(ta.value.trim());
      };
      ta.oninput = sync;
      ta.onkeydown = e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          if (!foot.inert && !box.inert) next.click();
        }
      };
      cleanupVoice = attachVoiceNote(box.querySelector('.free-mic'), ta, 'investor facial expression meaning',
        { busy: on => {
          next.disabled = on || !ta.value.trim();
          unsure.disabled = on;
          ta.readOnly = on;
          const back = foot.querySelector('.ac-back');
          if (back) back.disabled = on;
        } });
      sync();
      ta.focus({ preventScroll: true });
    }
    function closestMatch() {
      box.innerHTML = `<p class="ask">Which meaning comes closest?</p>
        <p class="reading-quote"></p>
        <div class="inline-replay-options">${choices.map(o =>
          `<button type="button" class="option" data-id="${o.id}" aria-pressed="false">${o.text}</button>`).join('')}</div>`;
      box.querySelector('.reading-quote').textContent = '“' + words + '”';
      let selected = null;
      const next = actions(nextLabel, firstThought, () => {
        if (selected) finish({ choice: selected.id, choice_text: selected.id === 'other' ? words : selected.text, own_words: words });
      });
      next.disabled = true;
      box.querySelectorAll('.option').forEach((button, i) => {
        button.onclick = () => {
          selected = choices[i];
          box.querySelectorAll('.option').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
          next.disabled = false;
        };
      });
      box.querySelector('button').focus({ preventScroll: true });
    }
    firstThought();
  });
}

// Keep Face Check, the in-room review and the recovery screen in sync.
export async function reviewReactions({ panel, moments, pid, log, clips = false, inline = false, previous = [] }) {
  const byId = id => document.getElementById(id);
  const box = byId(inline ? 'replay-answer' : 'answer');
  const foot = byId(clips ? 'clip-foot' : 'replay-foot');
  const replay = byId(clips ? 'replay' : inline ? 'btn-replay-again' : 'again');
  const line = byId(clips ? 'clip-line' : inline ? 'replay-line' : 'moment-line');
  const pips = byId(clips ? 'clip-pips' : 'replay-pips');
  const rows = moments.map(() => null);
  for (const row of previous) rows[(clips ? row.position : row.moment) - 1] = row;
  let i = rows.findIndex(row => !row);
  if (i < 0) i = moments.length;
  const audio = new Map();
  function prepare(m) {
    if (m && !audio.has(m.id)) audio.set(m.id, fetchSpeech('narrator', m.line));
    return m && audio.get(m.id);
  }
  while (i < moments.length) {
    const m = moments[i], who = INVESTOR_INFO[m.investor].name;
    let count = rows[i] ? rows[i].replay_count + 1 : 0;
    panel.reset();
    panel.svg.querySelectorAll('.plate').forEach(p => p.classList.toggle('target', p.dataset.id === m.investor));
    box.inert = foot.inert = false;
    box.closest('.col-body').scrollTop = 0;
    pips.innerHTML = stepPipsHTML(moments.length, i);
    line.textContent = '“' + m.line + '”';
    if (m.question) {
      const question = document.createElement('span');
      question.className = 'review-question';
      question.textContent = (INVESTOR_INFO[m.asker]?.name || 'Investor') + ' asked “' + m.question + '”';
      line.prepend(question);
    }
    replay.disabled = true;
    if (clips) {
      prepare(m); prepare(moments[i + 1]);
    } else {
      box.classList.remove('watching');
      box.innerHTML = `<p class="ask">When you’re ready, watch ${who}.</p>`;
      foot.innerHTML = '<button type="button" class="primary big full play-reaction">Play reaction</button>';
      await new Promise(resolve => { foot.firstChild.onclick = resolve; });
    }
    const play = async () => {
      replay.disabled = true;
      box.inert = foot.inert = true;
      if (clips) {
        await sleep(360);
        await say(panel, 'narrator', m.line, null, prepare(m));
      }
      await sleep(clips ? 340 : 480);
      await panel.cue(m.investor, m.cue);
      await sleep(180);
      replay.disabled = false;
      box.inert = foot.inert = false;
    };
    showWatchingCard(box, who, foot);
    await play();
    replay.onclick = () => { count++; return play(); };
    const a = await answerCard(box, foot, who, pid, rows[i], i > 0,
      i < moments.length - 1 ? 'Next →' : clips ? 'Finish ✓' : 'Interview →');
    replay.disabled = true;
    replay.onclick = null;
    if (!a) { i--; continue; }
    const row = {
      participant: pid, investor: m.investor, line: m.line, ...a, replay_count: count,
      ...(clips ? { position: i + 1, clip: m.id, cue_intended: m.cue } :
        { moment: i + 1, phase: m.phase, cue_shown: m.cue, cue_source: m.cue_source,
          question: m.question, asker: m.asker, cue_time: m.t, misread_cause: '' }),
      code_auto: autoCode(m.cue, a.choice), code_A: '', code_B: '', code_final: '',
    };
    rows[i++] = await log(clips ? 'phase1_answer' : 'replay_answer', row);
  }
  await log(clips ? 'phase1_end' : 'replay_end', { inline });
  panel.svg.querySelectorAll('.plate').forEach(p => p.classList.remove('target'));
  return rows;
}

// ------------------------------------------------------------- Visual 4-step wrap-up (Proposal + Godspeed + SUS)
export const TURN_ITEMS = [
  ['turn_who', 'I always knew which investor was talking to me.'],
  ['turn_when', 'I knew when it was my turn to speak.'],
  ['faces_noticed', 'I noticed how the investors reacted while I spoke.'],
];

export const FEEL_TAGS = [
  { id: 'clear_turns', label: 'Clear turns' },
  { id: 'natural', label: 'Felt natural' },
  { id: 'faces_clear', label: 'Clear faces' },
  { id: 'fun', label: 'Fun' },
  { id: 'wait_slow', label: 'Felt slow' },
  { id: 'unsure_turn', label: 'Unsure turn' },
  { id: 'faces_off', label: 'Faces felt off' },
  { id: 'stressful', label: 'Stressful' },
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

// System Usability Scale (Brooke, 1996) — all 10 items preserved word-for-word for a valid 0-100 score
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

export const INTERVIEW = [
  'How did you know which investor was talking to you?',
  'How did you know when to speak?',
  'What was it like to pitch to this panel?',
  'Which reaction, if any, stood out to you? Why?',
];

export function mountWrapupWizard({ bodyEl, footEl, pid, log, onDone, draft }) {
  const answers = draft?.answers || {};
  const selectedTags = new Set(draft?.feel_tags || []);
  const interview = draft?.interview || INTERVIEW.map(() => '');
  let comment = draft?.comment || '';
  let step = draft?.step ?? -1;
  const TOTAL_STEPS = 5;
  const stopMics = [];

  async function advance(to) {
    footEl.inert = bodyEl.inert = true;
    await log('survey_draft', { step: to, interview, answers, comment, feel_tags: [...selectedTags] });
    step = to;
    render();
    footEl.inert = bodyEl.inert = false;
  }

  const scaleKeyBar = () => `
    <div class="scale-legend" aria-hidden="true">
      <span>1 · Strongly disagree</span>
      <span>5 · Strongly agree</span>
    </div>`;

  const renderScaleItem = (key, text) => {
    const val = answers[key] || 0;
    return `
      <div class="scale-item compact" data-key="${key}">
        <div class="scale-q">${text}</div>
        <div class="scale-row" role="group" aria-label="${text}">
          ${[1, 2, 3, 4, 5].map(n =>
            `<button type="button" class="scale-btn" data-key="${key}" data-val="${n}" aria-pressed="${val === n}">${n}</button>`
          ).join('')}
        </div>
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
        errEl.textContent = `Pick a number for ${missing.length === 1 ? 'the red item' : `all ${missing.length} red items`}.`;
        errEl.classList.remove('hidden');
      }
      bodyEl.querySelector('.missing')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return false;
    }
    if (errEl) errEl.classList.add('hidden');
    return true;
  }

  function render() {
    stopMics.splice(0).forEach(stop => stop());
    bodyEl.scrollTop = 0;
    if (bodyEl.id === 'wiz-body') window.scrollTo(0, 0);
    const header = `
      <div class="step-pip-row">
        ${stepPipsHTML(TOTAL_STEPS, step + 1)}
        <span class="prog-count">${step + 2} / ${TOTAL_STEPS}</span>
      </div>`;

    if (step === -1) {
      bodyEl.innerHTML = `${header}
        <h2 class="col-title">Your experience</h2>
        <p class="study-notice">Say or type a few words. Skip any question you’d rather leave blank.</p>
        ${INTERVIEW.map((q, i) => `<div class="interview-row">
          <label for="interview-${i}">${q}</label>
          <div class="interview-field"><textarea rows="2" id="interview-${i}"></textarea>
          <button type="button" class="voice-btn icon-only" aria-label="Hold to speak your answer"></button></div>
        </div>`).join('')}`;
      footEl.innerHTML = '<button type="button" class="primary big full" id="wiz-next">Continue to ratings →</button>';
      const next = footEl.querySelector('#wiz-next');
      bodyEl.querySelectorAll('.interview-row').forEach((row, i) => {
        const input = row.querySelector('textarea');
        input.value = interview[i];
        input.oninput = () => { interview[i] = input.value; };
        const mic = row.querySelector('button');
        const cleanup = attachVoiceNote(mic, input, '', { compact: true, busy: on => {
          next.disabled = on;
          input.readOnly = on;
          bodyEl.querySelectorAll('.voice-btn').forEach(b => { if (b !== mic) b.disabled = on; });
        }});
        if (cleanup) stopMics.push(cleanup);
      });
      next.onclick = () => advance(0);
    } else if (step === 0) {
      bodyEl.innerHTML = `
        ${header}
        <h2 class="col-title" style="font-size:24px;margin-bottom:10px">Taking turns</h2>
        ${scaleKeyBar()}
        <div class="scale-list">
          ${TURN_ITEMS.map(([k, q]) => renderScaleItem(k, q)).join('')}
        </div>
        <div class="tag-block">
          <div class="tag-block-title">How did it feel? <span class="faint">(optional)</span></div>
          <div class="tag-chips">
            ${FEEL_TAGS.map(t =>
              `<button type="button" class="tag-chip" data-tag="${t.id}" aria-pressed="${selectedTags.has(t.id)}">${t.label}</button>`
            ).join('')}
          </div>
        </div>
        <div class="ac-note-inline" style="margin-top:14px">
          <input id="wiz-comment" class="words" placeholder="Any quick note? (optional)" aria-label="Optional note" autocomplete="off">
          <button type="button" class="voice-btn icon-only" id="wiz-mic" aria-label="Hold to speak a note"></button>
        </div>
        <p class="notice error hidden wiz-err" style="margin-top:12px"></p>`;
      const ta = bodyEl.querySelector('#wiz-comment');
      ta.value = comment;
      ta.oninput = () => { comment = ta.value; };
      const cleanup = attachVoiceNote(bodyEl.querySelector('#wiz-mic'), ta, '', { compact: true,
        busy: on => { footEl.inert = on; ta.readOnly = on; } });
      if (cleanup) stopMics.push(cleanup);

      bodyEl.querySelectorAll('.tag-chip').forEach(b => {
        b.onclick = () => {
          const id = b.dataset.tag;
          if (selectedTags.has(id)) selectedTags.delete(id); else selectedTags.add(id);
          b.setAttribute('aria-pressed', String(selectedTags.has(id)));
        };
      });

      footEl.innerHTML = `<div class="row review-actions"><button type="button" class="ghost" id="wiz-back" aria-label="Back">←</button><button type="button" class="primary big" id="wiz-next">Next →</button></div>`;
      footEl.querySelector('#wiz-back').onclick = () => { step = -1; render(); };
      footEl.querySelector('#wiz-next').onclick = () => {
        if (!validate(TURN_ITEMS.map(t => t[0]))) return;
        advance(1);
      };
    } else if (step === 1) {
      const gsKeys = [...GODSPEED_LIKEABILITY, ...GODSPEED_INTELLIGENCE].map(x => x[0]);
      bodyEl.innerHTML = `
        ${header}
        <h2 class="col-title" style="font-size:24px;margin-bottom:10px">The investors</h2>
        <div class="bipolar-group">
          <div class="bipolar-head">Friendly?</div>
          <div class="bipolar-list">${GODSPEED_LIKEABILITY.map(renderBipolarRow).join('')}</div>
        </div>
        <div class="bipolar-group">
          <div class="bipolar-head">Smart?</div>
          <div class="bipolar-list">${GODSPEED_INTELLIGENCE.map(renderBipolarRow).join('')}</div>
        </div>
        <p class="notice error hidden wiz-err" style="margin-top:12px"></p>`;

      footEl.innerHTML = `
        <div class="row" style="flex-wrap:nowrap;gap:8px">
          <button type="button" class="ghost" id="wiz-back" aria-label="Back">←</button>
          <button type="button" class="primary big" style="flex:1;justify-content:center" id="wiz-next">Next →</button>
        </div>`;

      footEl.querySelector('#wiz-back').onclick = () => { step = 0; render(); bodyEl.scrollTop = 0; };
      footEl.querySelector('#wiz-next').onclick = () => {
        if (!validate(gsKeys)) return;
        advance(2);
      };
    } else if (step === 2 || step === 3) {
      const start = step === 2 ? 0 : 5;
      const slice = SUS_ITEMS.slice(start, start + 5);
      const keys = slice.map((_, idx) => `sus_${start + idx + 1}`);
      bodyEl.innerHTML = `
        ${header}
        <h2 class="col-title" style="font-size:24px;margin-bottom:10px">Ease of use (${step === 2 ? '1–5' : '6–10'})</h2>
        ${scaleKeyBar()}
        <div class="scale-list">
          ${slice.map((q, idx) => renderScaleItem(`sus_${start + idx + 1}`, q)).join('')}
        </div>
        <p class="notice error hidden wiz-err" style="margin-top:12px"></p>`;

      footEl.innerHTML = `
        <div class="row" style="flex-wrap:nowrap;gap:8px">
          <button type="button" class="ghost" id="wiz-back" aria-label="Back">←</button>
          <button type="button" class="primary big" style="flex:1;justify-content:center" id="wiz-next">${step === 2 ? 'Next →' : 'Finish ✓'}</button>
        </div>`;

      footEl.querySelector('#wiz-back').onclick = () => { step--; render(); bodyEl.scrollTop = 0; };
      footEl.querySelector('#wiz-next').onclick = async () => {
        if (!validate(keys)) return;
        if (step === 2) {
          advance(3);
          return;
        }
        const activePid = pid;
        if (!activePid) {
          const errEl = bodyEl.querySelector('.wiz-err');
          errEl.textContent = 'Fill in the participant ID at the top.';
          errEl.classList.remove('hidden');
          return;
        }
        let s = 0;
        for (let i = 1; i <= 10; i++) s += i % 2 ? answers[`sus_${i}`] - 1 : 5 - answers[`sus_${i}`];
        const avgOf = items => Number((items.reduce((acc, [k]) => acc + answers[k], 0) / items.length).toFixed(2));
        const result = {
          participant: activePid,
          ...answers,
          interview: interview.map(text => text.trim()),
          likeability: avgOf(GODSPEED_LIKEABILITY),
          intelligence: avgOf(GODSPEED_INTELLIGENCE),
          sus_score: s * 2.5,
          feel_tags: [...selectedTags],
          comment: comment.trim(),
        };
        const btn = footEl.querySelector('#wiz-next');
        btn.disabled = true;
        btn.textContent = 'Saving…';
        bodyEl.inert = footEl.inert = true;
        await log('survey_answers', result);
        await log('survey_end');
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
