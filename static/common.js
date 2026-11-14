// Shared helpers: server calls, speaking, logging, CSV download.
import { INVESTOR_IDS } from './investors.js';

export async function api(path, body) {
  const r = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

export async function transcribe(blob) {
  const fd = new FormData();
  fd.append('audio', blob, 'speech.webm');
  const r = await fetch('/api/transcribe', { method: 'POST', body: fd });
  if (!r.ok) throw new Error('transcribe failed');
  return r.json();
}

// Speak `text` as `speaker` with lip-sync. Uses gpt-4o-mini-tts via the server;
// falls back to the browser's voice in fake mode or when the call fails.
export async function say(panel, speaker, text, captionEl) {
  if (captionEl) showCaption(captionEl, speaker, text);
  try {
    const r = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, speaker }) });
    if (r.status === 200) {
      const buf = await r.arrayBuffer();
      const target = INVESTOR_IDS.includes(speaker) ? speaker : null;
      if (target) return await panel.speak(target, buf);
      return await playOnly(panel, buf);
    }
  } catch (e) { console.warn('tts failed, using browser voice', e); }
  const idx = Math.max(0, INVESTOR_IDS.indexOf(speaker));
  if (INVESTOR_IDS.includes(speaker)) return panel.speakBrowser(speaker, text, idx);
  return new Promise(res => { // narrator without mouth
    const u = new SpeechSynthesisUtterance(text); u.onend = res; u.onerror = res; speechSynthesis.speak(u);
    setTimeout(res, 15000);
  });
}

async function playOnly(panel, buf) {
  const ctx = panel.ensureAudio();
  const ab = await ctx.decodeAudioData(buf.slice(0));
  const src = ctx.createBufferSource(); src.buffer = ab; src.connect(ctx.destination);
  return new Promise(res => { src.onended = res; src.start(); });
}

export function showCaption(el, speaker, text) {
  const names = { cautious: 'Mr. Hale', numbers: 'Ms. Okafor', vision: 'Sam', narrator: 'Founder', user: 'You' };
  el.innerHTML = '';
  if (!text) return;
  const who = document.createElement('span'); who.className = 'who'; who.textContent = (names[speaker] || speaker) + ':';
  const t = document.createElement('span'); t.textContent = text;
  el.append(who, t);
}

export function makeLogger(participant) {
  const t0 = Date.now();
  return (type, data = {}) => {
    const event = { type, t: Date.now(), t_rel_ms: Date.now() - t0, ...data };
    console.log('[log]', event);
    return api('/api/log', { participant, event }).catch(e => console.warn('log failed', e));
  };
}

export function downloadCSV(filename, rows) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = filename; a.click();
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function shuffle(arr, seedStr = '') {
  // seeded shuffle so a participant id always gives the same clip order
  let seed = 0; for (const c of seedStr) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor((seedStr ? rnd() : Math.random()) * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
