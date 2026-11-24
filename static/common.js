// Shared helpers: server calls, speaking, captions, the top bar, logging, CSV download,
// and the answer card used by the cue check and the replay.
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

// Get the server's audio for a line (OpenAI with a key, else Kokoro if installed).
// Resolves with an ArrayBuffer, or null when the page should use the browser voice.
// Start it early (e.g. while the investor still shows the thinking pose) to hide the wait.
export async function fetchSpeech(speaker, text) {
  const st = await getStatus();
  if (!st.tts || st.tts === 'browser') return null;
  try {
    const r = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, speaker }) });
    return r.status === 200 ? await r.arrayBuffer() : null;
  } catch (e) { console.warn('server voice failed, using the browser voice', e); return null; }
}

// Speak `text` as `speaker` with lip-sync. `prepared` = a fetchSpeech() promise started earlier.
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
  return new Promise(res => { // narrator: no mouth to move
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
  const ab = await ctx.decodeAudioData(buf.slice(0));
  const src = ctx.createBufferSource(); src.buffer = ab; src.connect(ctx.destination);
  return new Promise(res => { src.onended = res; src.start(); });
}

const NAMES = { narrator: 'Founder', user: 'You' };
export function speakerName(id) { return INVESTOR_INFO[id]?.name || NAMES[id] || id; }
export function speakerColor(id) { return INVESTOR_INFO[id]?.color || (id === 'user' ? '#e8b64e' : '#bcc2d2'); }

export function showCaption(el, speaker, text) {
  el.replaceChildren();
  if (!text) return;
  const chip = document.createElement('span'); chip.className = 'chip';
  chip.style.setProperty('--c', speakerColor(speaker));
  chip.append(document.createElement('i'), speakerName(speaker));
  const t = document.createElement('span'); t.textContent = text;
  el.append(chip, t);
}

// ------------------------------------------------------------- top bar, the same on every page
const MARK = `<svg viewBox="0 0 34 34" aria-hidden="true"><rect x="1" y="1" width="32" height="32" rx="9" fill="#252e45"/>
<circle cx="9.5" cy="15" r="4.2" fill="#7d9fd6"/><circle cx="17" cy="13.5" r="4.6" fill="#5cc7ae"/><circle cx="24.5" cy="15" r="4.2" fill="#a996ea"/>
<rect x="5" y="21" width="24" height="5" rx="2" fill="#7d5739"/></svg>`;
const PAGES = [['index.html', 'Session'], ['test.html', 'Test runner'], ['results.html', 'Results'], ['lab.html', 'Cue lab']];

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
  bar.innerHTML = `<a class="brand" href="index.html">${MARK}<span>The Pitch Room</span></a>
    <nav class="topnav">${PAGES.map(([href, label]) => `<a href="${href}"${href === active ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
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

// ------------------------------------------------------------- microphone level (0..1) for meters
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
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n');
}

export function downloadCSV(filename, rows) {
  if (!rows.length) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + toCSV(rows)], { type: 'text/csv' }));
  a.download = filename; a.click();
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function shuffle(arr, seedStr = '') {
  // seeded shuffle so a participant id always gives the same order
  let seed = 0; for (const c of seedStr) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor((seedStr ? rnd() : Math.random()) * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export function params() { return new URLSearchParams(location.search); }

// ------------------------------------------------------------- the answer card (cue check + replay)
// What the participant can pick. The first four are the intended meanings of the cues.
export const MEANINGS = [
  { id: 'nod', text: 'I follow you' },
  { id: 'tilt', text: "I don't get that" },
  { id: 'frown', text: 'I doubt that' },
  { id: 'smile', text: 'I like that' },
  { id: 'bored', text: "I'm bored" },
  { id: 'annoyed', text: "I'm annoyed" },
];
const UNSURE = { id: 'unsure', text: "I'm not sure" };
const OTHER = { id: 'other', text: 'Something else' };

// Automatic code, using the proposal's three codes:
// clear = picked the intended meaning, ambiguous = not sure, misleading = picked another meaning,
// to_code = "something else" (two of you code these by hand from the words).
export function autoCode(intended, choice) {
  if (choice === intended) return 'clear';
  if (choice === 'unsure') return 'ambiguous';
  if (choice === 'other') return 'to_code';
  return 'misleading';
}

// Renders the question into `box`. Resolves with {choice, choice_text, own_words, did}.
// openFirst: ask in their own words before the options appear (keeps the open question of the proposal).
export function answerCard(box, { who, seed, openFirst = true, askDid = false }) {
  return new Promise(resolve => {
    const opts = [...shuffle(MEANINGS, seed), UNSURE, OTHER];
    box.innerHTML = `
      <p class="ask">What do you think ${who} was thinking here?</p>
      <div class="own">
        <textarea class="words" placeholder="In your own words (optional)"></textarea>
        <div class="row" style="margin-top:10px"><button class="primary next-step">Next</button>
          <span class="faint">Then pick the answer that fits best.</span></div>
      </div>
      <div class="pick hidden">
        <div class="options">${opts.map(o => `<button class="option" data-id="${o.id}" aria-pressed="false">${o.text}</button>`).join('')}</div>
        <input class="other-text hidden" placeholder="What was it?" style="width:100%;margin-bottom:12px">
        ${askDid ? '<textarea class="did" placeholder="What did you do when you saw that? (optional)" style="min-height:56px;margin-bottom:12px"></textarea>' : ''}
        <div class="row"><button class="primary save" disabled>Save and continue</button></div>
      </div>`;
    const $ = s => box.querySelector(s);
    let choice = null;
    const showPick = () => { $('.own').classList.toggle('hidden', openFirst ? true : false); $('.pick').classList.remove('hidden'); };
    if (!openFirst) { $('.own .row').classList.add('hidden'); $('.pick').classList.remove('hidden'); }
    $('.next-step').onclick = showPick;
    box.querySelectorAll('.option').forEach(b => b.onclick = () => {
      choice = b.dataset.id;
      box.querySelectorAll('.option').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      $('.other-text').classList.toggle('hidden', choice !== 'other');
      if (choice === 'other') $('.other-text').focus();
      $('.save').disabled = false;
    });
    $('.save').onclick = () => {
      const picked = opts.find(o => o.id === choice);
      resolve({
        choice, choice_text: choice === 'other' ? $('.other-text').value.trim() : picked.text,
        own_words: $('.words').value.trim(), did: askDid ? $('.did').value.trim() : '',
      });
    };
    if (openFirst) $('.words').focus();
  });
}
