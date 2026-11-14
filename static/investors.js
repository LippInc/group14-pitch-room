// The Pitch Room - three cartoon investors and their cues.
//
// Every investor is drawn as SVG. A small animation engine sets a few face
// parameters (head roll, brows, mouth, eyelids, gaze, lean) every frame.
//
//   const panel = new Panel(document.getElementById('stage'));
//   await panel.cue('numbers', 'smile');      // nod | tilt | frown | smile
//   panel.setGaze('vision', 'numbers');       // 'user' | another investor id
//   panel.setLean('cautious', true);          // leaning in = "my turn"
//   panel.setThinking('cautious', true);      // shown while waiting for the LLM
//   await panel.speak('numbers', audioBuffer);// plays audio with mouth movement
//
// To change what a cue looks like, edit CUE_KEYFRAMES below. Each keyframe is
// [time in ms, {param: offset from the resting face}].

export const INVESTOR_IDS = ['cautious', 'numbers', 'vision'];

export const INVESTOR_INFO = {
  cautious: { name: 'Mr. Hale', role: 'Cautious investor' },
  numbers: { name: 'Ms. Okafor', role: 'Numbers investor' },
  vision: { name: 'Sam', role: 'Vision investor' },
};

// ---------------------------------------------------------------- the cues
// params: rot (head roll, deg), hx/hy (head shift px), brow (up = negative px),
// browTilt (deg, + = inner ends down = frowning), browAsym (extra raise of one brow),
// curve (mouth: + smile, - frown), open (mouth open px), lid (0 open .. 1 closed),
// squint (lower lids up 0..1), gx/gy (pupils), lean (0..1)
export const CUE_KEYFRAMES = {
  // "I follow you": two calm nods
  nod: [
    [0, {}], [180, { hy: 9, lid: 0.15, curve: 2 }], [360, { hy: -1, curve: 2 }],
    [540, { hy: 8, lid: 0.15, curve: 2 }], [760, { hy: 0, curve: 1 }], [900, {}],
  ],
  // "I don't get that": head tilts, brows go up (one higher), small open mouth
  tilt: [
    [0, {}], [260, { rot: 13, hx: 4, brow: -9, browAsym: 6, open: 3, curve: -1, gy: -0.3 }],
    [1500, { rot: 14, hx: 4, brow: -10, browAsym: 7, open: 3, curve: -1, gy: -0.3 }], [1850, {}],
  ],
  // "I doubt that": brows down and pulled together, mouth corners down, eyes narrow, head back
  frown: [
    [0, {}], [240, { brow: 5, browTilt: 16, curve: -7, squint: 0.45, lid: 0.25, hy: -3, rot: -3 }],
    [1500, { brow: 6, browTilt: 17, curve: -8, squint: 0.5, lid: 0.25, hy: -3, rot: -4 }], [1850, {}],
  ],
  // "I like that": big smile, eyes smile, brows lift a bit, one nod
  smile: [
    [0, {}], [220, { curve: 13, open: 2, squint: 0.55, brow: -4 }],
    [420, { curve: 14, open: 3, squint: 0.6, brow: -4, hy: 7 }], [640, { curve: 14, open: 3, squint: 0.6, brow: -4, hy: 0 }],
    [1500, { curve: 13, open: 2, squint: 0.55, brow: -3 }], [1850, {}],
  ],
};

const THINKING_POSE = { gx: 0.6, gy: -0.9, curve: -2, browAsym: 5, brow: -2, rot: -4 };

// ---------------------------------------------------------------- appearance
const LOOKS = {
  cautious: {
    x: 250, skin: '#f1c7a5', skinShade: '#dba886', hair: '#d9d9d9', suit: '#2f3a4f', shirt: '#ffffff', tie: '#7a1f2b',
    hairStyle: 'bald', glasses: true, beard: false, face: { rx: 74, ry: 86 },
  },
  numbers: {
    x: 600, skin: '#8d5a3b', skinShade: '#744629', hair: '#1f1612', suit: '#5b2a6e', shirt: '#f3e9d6', tie: null,
    hairStyle: 'curly', glasses: false, earrings: true, face: { rx: 70, ry: 84 },
  },
  vision: {
    x: 950, skin: '#f6d2b8', skinShade: '#e2b293', hair: '#c4552b', suit: '#3f6f5e', shirt: '#dfeee8', tie: null,
    hairStyle: 'swoop', glasses: false, freckles: true, face: { rx: 68, ry: 82 }, hoodie: true,
  },
};

const NS = 'http://www.w3.org/2000/svg';
const HEAD_Y = 225;   // head centre
const NECK_Y = 318;   // head rotates around this point
const EYE_Y = 218, EYE_DX = 29, BROW_Y = 190, MOUTH_Y = 272;

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}

function hairBack(g, L) {
  if (L.hairStyle === 'curly') {
    for (let i = 0; i < 16; i++) {
      const a = Math.PI * (0.95 + i / 15 * 1.1);
      el('circle', { cx: Math.cos(a) * 82, cy: HEAD_Y - 8 + Math.sin(a) * 88, r: 30, fill: L.hair }, g);
    }
    el('ellipse', { cx: 0, cy: HEAD_Y + 10, rx: 92, ry: 80, fill: L.hair }, g);
  }
}

function hairFront(g, L) {
  if (L.hairStyle === 'bald') {
    el('path', { d: `M-74 ${HEAD_Y - 10} q-6 -38 18 -52 q-10 30 -6 62 z`, fill: L.hair }, g);
    el('path', { d: `M74 ${HEAD_Y - 10} q6 -38 -18 -52 q10 30 6 62 z`, fill: L.hair }, g);
  } else if (L.hairStyle === 'curly') {
    for (let i = 0; i < 9; i++) {
      const x = -60 + i * 15;
      el('circle', { cx: x, cy: HEAD_Y - 80 + Math.abs(x) * 0.25, r: 19, fill: L.hair }, g);
    }
  } else if (L.hairStyle === 'swoop') {
    el('path', {
      d: `M-70 ${HEAD_Y - 20} C-78 ${HEAD_Y - 100} 40 ${HEAD_Y - 130} 74 ${HEAD_Y - 40} C60 ${HEAD_Y - 70} 20 ${HEAD_Y - 78} -10 ${HEAD_Y - 62} C-30 ${HEAD_Y - 52} -55 ${HEAD_Y - 45} -70 ${HEAD_Y - 20} z`,
      fill: L.hair,
    }, g);
  }
}

function buildInvestor(svg, id, defs) {
  const L = LOOKS[id];
  const root = el('g', { class: 'investor', 'data-id': id, transform: `translate(${L.x} 0)` }, svg);
  const lean = el('g', {}, root);

  // torso
  const torso = el('g', {}, lean);
  el('path', { d: 'M-150 470 C-150 370 -110 338 -40 330 L40 330 C110 338 150 370 150 470 Z', fill: L.suit }, torso);
  if (L.hoodie) {
    el('path', { d: 'M-48 330 Q0 382 48 330 L36 326 Q0 360 -36 326 Z', fill: L.shirt }, torso);
  } else {
    el('path', { d: 'M-36 330 L0 400 L36 330 Z', fill: L.shirt }, torso);
    el('path', { d: 'M-36 330 L-8 378 L-30 392 L-52 336 Z', fill: L.suit, stroke: '#00000033', 'stroke-width': 2 }, torso);
    el('path', { d: 'M36 330 L8 378 L30 392 L52 336 Z', fill: L.suit, stroke: '#00000033', 'stroke-width': 2 }, torso);
    if (L.tie) el('path', { d: 'M-8 338 L8 338 L12 400 L0 414 L-12 400 Z', fill: L.tie }, torso);
  }
  el('rect', { x: -20, y: 296, width: 40, height: 40, rx: 12, fill: L.skinShade }, torso); // neck

  // head
  const head = el('g', {}, lean);
  hairBack(head, L);
  el('ellipse', { cx: -L.face.rx + 2, cy: HEAD_Y + 8, rx: 13, ry: 19, fill: L.skinShade }, head);
  el('ellipse', { cx: L.face.rx - 2, cy: HEAD_Y + 8, rx: 13, ry: 19, fill: L.skinShade }, head);
  if (L.earrings) {
    el('circle', { cx: -L.face.rx + 2, cy: HEAD_Y + 32, r: 6, fill: '#e8b93a' }, head);
    el('circle', { cx: L.face.rx - 2, cy: HEAD_Y + 32, r: 6, fill: '#e8b93a' }, head);
  }
  el('ellipse', { cx: 0, cy: HEAD_Y, rx: L.face.rx, ry: L.face.ry, fill: L.skin }, head);
  hairFront(head, L);
  if (L.freckles) {
    for (const [x, y] of [[-34, 246], [-26, 252], [-40, 252], [34, 246], [26, 252], [40, 252]])
      el('circle', { cx: x, cy: y, r: 2, fill: '#c98a62' }, head);
  }
  // cheeks
  const cheekL = el('ellipse', { cx: -42, cy: 254, rx: 13, ry: 8, fill: '#e0787866' }, head);
  const cheekR = el('ellipse', { cx: 42, cy: 254, rx: 13, ry: 8, fill: '#e0787866' }, head);

  // eyes: white, pupil, upper lid and lower lid, clipped to the eye shape
  const eyes = [];
  for (const side of [-1, 1]) {
    const cx = side * EYE_DX;
    const clipId = `clip-${id}-${side}`;
    const clip = el('clipPath', { id: clipId }, defs);
    el('ellipse', { cx, cy: EYE_Y, rx: 13, ry: 14 }, clip);
    const eg = el('g', { 'clip-path': `url(#${clipId})` }, head);
    el('ellipse', { cx, cy: EYE_Y, rx: 13, ry: 14, fill: '#fff' }, eg);
    const pupil = el('circle', { cx, cy: EYE_Y, r: 7.5, fill: '#2a1d17' }, eg);
    const glint = el('circle', { cx: cx + 2.5, cy: EYE_Y - 3, r: 2.2, fill: '#fff' }, eg);
    const upper = el('rect', { x: cx - 16, y: EYE_Y - 44, width: 32, height: 30, fill: L.skin }, eg);
    const lower = el('rect', { x: cx - 16, y: EYE_Y + 14, width: 32, height: 30, fill: L.skin }, eg);
    el('ellipse', { cx, cy: EYE_Y, rx: 13, ry: 14, fill: 'none', stroke: '#2a1d1755', 'stroke-width': 1.5 }, head);
    eyes.push({ cx, pupil, glint, upper, lower });
  }

  // brows
  const brows = [-1, 1].map(side => el('path', {
    d: `M${side * EYE_DX - 17} 0 Q${side * EYE_DX} -5 ${side * EYE_DX + 17} 0`,
    stroke: L.hairStyle === 'bald' ? '#8c8c8c' : L.hair, 'stroke-width': 7, 'stroke-linecap': 'round', fill: 'none',
  }, head));

  // nose
  el('path', { d: `M0 ${EYE_Y + 10} Q-9 ${EYE_Y + 34} -2 ${EYE_Y + 38} Q4 ${EYE_Y + 40} 8 ${EYE_Y + 36}`,
    stroke: L.skinShade, 'stroke-width': 4, fill: 'none', 'stroke-linecap': 'round' }, head);

  // mouth
  const mouth = el('path', { fill: '#5a1f1f', stroke: '#3b1414', 'stroke-width': 4, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, head);

  if (L.glasses) {
    for (const side of [-1, 1])
      el('circle', { cx: side * EYE_DX, cy: EYE_Y, r: 21, fill: '#ffffff18', stroke: '#2b2b2b', 'stroke-width': 4 }, head);
    el('path', { d: `M-8 ${EYE_Y - 2} Q0 ${EYE_Y - 7} 8 ${EYE_Y - 2}`, stroke: '#2b2b2b', 'stroke-width': 4, fill: 'none' }, head);
  }

  return { id, L, root, lean, head, eyes, brows, mouth, cheeks: [cheekL, cheekR] };
}

function drawDesk(svg) {
  el('rect', { x: 0, y: 455, width: 1200, height: 145, fill: 'var(--desk)' }, svg);
  el('rect', { x: 0, y: 448, width: 1200, height: 14, fill: 'var(--desk-top)' }, svg);
  const plates = el('g', {}, svg);
  for (const id of INVESTOR_IDS) {
    const x = LOOKS[id].x;
    el('path', { d: `M${x - 95} 540 L${x - 85} 500 L${x + 85} 500 L${x + 95} 540 Z`, fill: 'var(--plate)' }, plates);
    const t = el('text', { x, y: 522, 'text-anchor': 'middle', class: 'plate-name' }, plates);
    t.textContent = INVESTOR_INFO[id].name;
    const r = el('text', { x, y: 536, 'text-anchor': 'middle', class: 'plate-role' }, plates);
    r.textContent = INVESTOR_INFO[id].role;
  }
}

// ---------------------------------------------------------------- animation engine
const ease = t => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const PARAMS = ['rot', 'hx', 'hy', 'brow', 'browTilt', 'browAsym', 'curve', 'open', 'lid', 'squint', 'gx', 'gy', 'lean'];

function sampleCue(frames, t) {
  const out = {};
  if (t >= frames[frames.length - 1][0]) return out;
  let i = 0;
  while (i < frames.length - 1 && frames[i + 1][0] <= t) i++;
  const [t0, a] = frames[i], [t1, b] = frames[i + 1];
  const k = ease((t - t0) / (t1 - t0));
  for (const p of PARAMS) {
    const va = a[p] || 0, vb = b[p] || 0;
    if (va || vb) out[p] = va + (vb - va) * k;
  }
  return out;
}

class InvestorState {
  constructor(parts) {
    this.parts = parts;
    this.cueQueue = [];      // cues wait for the running one to finish (proposal: LLM cue waits for the nod)
    this.cur = null;         // {frames, start, resolve, label}
    this.leanTarget = 0; this.leanV = 0;
    this.gazeTarget = { x: 0, y: 0 }; this.gaze = { x: 0, y: 0 };
    this.thinkTarget = 0; this.think = 0;
    this.level = 0;          // speech loudness 0..1 for lip-sync
    this.nextBlink = performance.now() + 1500 + Math.random() * 3000; this.blinkStart = -1;
    this.phase = Math.random() * 10;
  }
}

export class Panel {
  constructor(container) {
    this.svg = el('svg', { viewBox: '0 0 1200 600', class: 'panel-svg', role: 'img', 'aria-label': 'Three investors behind a desk' });
    container.appendChild(this.svg);
    const defs = el('defs', {}, this.svg);
    el('rect', { x: 0, y: 0, width: 1200, height: 600, fill: 'var(--wall)' }, this.svg);
    el('rect', { x: 0, y: 380, width: 1200, height: 80, fill: 'var(--wall-low)' }, this.svg);
    this.inv = {};
    for (const id of INVESTOR_IDS) this.inv[id] = new InvestorState(buildInvestor(this.svg, id, defs));
    drawDesk(this.svg);
    this.audioCtx = null;
    this.onCueShown = null; // callback(id, label, timestamp) - used for logging
    this._tick = this._tick.bind(this);
    requestAnimationFrame(this._tick);
  }

  // ---- public API
  // onStart(timestampMs) is called when the cue actually starts playing (after any queued cue)
  cue(id, label, onStart) {
    if (!CUE_KEYFRAMES[label]) return Promise.resolve(); // 'none' / 'neutral' -> rest face
    const s = this.inv[id];
    return new Promise(resolve => s.cueQueue.push({ frames: CUE_KEYFRAMES[label], label, resolve, onStart }));
  }
  isBusy(id) { const s = this.inv[id]; return !!s.cur || s.cueQueue.length > 0; }
  setLean(id, on) { this.inv[id].leanTarget = on ? 1 : 0; }
  setThinking(id, on) { this.inv[id].thinkTarget = on ? 1 : 0; }
  setGaze(id, target) {
    const s = this.inv[id];
    if (target === 'user' || !target) s.gazeTarget = { x: 0, y: 0.15 };
    else {
      const dx = LOOKS[target].x - LOOKS[id].x;
      s.gazeTarget = { x: Math.sign(dx) * (Math.abs(dx) > 400 ? 1 : 0.85), y: 0.1 };
    }
  }
  lookAt(target) { // everyone except target looks at target; target looks at user
    for (const id of INVESTOR_IDS) this.setGaze(id, id === target ? 'user' : target);
  }
  allLookAtUser() { for (const id of INVESTOR_IDS) this.setGaze(id, 'user'); }
  reset() {
    for (const id of INVESTOR_IDS) {
      const s = this.inv[id];
      s.cueQueue = []; if (s.cur) { s.cur.resolve(); s.cur = null; }
      s.leanTarget = 0; s.thinkTarget = 0; s.level = 0;
    }
    this.allLookAtUser();
  }

  ensureAudio() {
    if (!this.audioCtx) this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (this.audioCtx.state === 'suspended') this.audioCtx.resume();
    return this.audioCtx;
  }

  // play an mp3 (ArrayBuffer) with lip-sync; resolves when finished
  async speak(id, arrayBuffer) {
    const ctx = this.ensureAudio();
    const buf = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const src = ctx.createBufferSource(); src.buffer = buf;
    const an = ctx.createAnalyser(); an.fftSize = 1024;
    src.connect(an); an.connect(ctx.destination);
    const data = new Float32Array(an.fftSize);
    const s = this.inv[id];
    let playing = true;
    const loop = () => {
      if (!playing) return;
      an.getFloatTimeDomainData(data);
      let sum = 0; for (const v of data) sum += v * v;
      s.level = Math.min(1, Math.sqrt(sum / data.length) * 6);
      requestAnimationFrame(loop);
    };
    return new Promise(resolve => {
      src.onended = () => { playing = false; s.level = 0; resolve(); };
      src.start(); loop();
    });
  }

  // fallback without audio file: the browser's own voice + simulated mouth movement
  speakBrowser(id, text, voiceIndex = 0) {
    const s = this.inv[id];
    return new Promise(resolve => {
      if (!('speechSynthesis' in window)) { resolve(); return; }
      const u = new SpeechSynthesisUtterance(text);
      const en = speechSynthesis.getVoices().filter(v => v.lang.startsWith('en'));
      if (en.length) u.voice = en[voiceIndex % en.length];
      u.pitch = [0.8, 1.15, 1.0][voiceIndex % 3] || 1;
      let talking = true;
      const loop = () => { if (!talking) return; s.level = 0.35 + 0.35 * Math.abs(Math.sin(performance.now() / 90)); requestAnimationFrame(loop); };
      const done = () => { talking = false; s.level = 0; resolve(); };
      u.onend = done; u.onerror = done;
      speechSynthesis.speak(u); loop();
      setTimeout(() => { if (talking) { speechSynthesis.cancel(); done(); } }, 20000);
    });
  }

  // ---- render loop
  _tick(now) {
    for (const id of INVESTOR_IDS) this._update(this.inv[id], now);
    requestAnimationFrame(this._tick);
  }

  _update(s, now) {
    // start next queued cue
    if (!s.cur && s.cueQueue.length) {
      s.cur = { ...s.cueQueue.shift(), start: now };
      if (s.cur.onStart) s.cur.onStart(Date.now());
      if (this.onCueShown) this.onCueShown(s.parts.id, s.cur.label, Date.now());
    }
    let p = {};
    if (s.cur) {
      const t = now - s.cur.start;
      p = sampleCue(s.cur.frames, t);
      if (t >= s.cur.frames[s.cur.frames.length - 1][0]) { s.cur.resolve(); s.cur = null; }
    }
    // smooth layers
    const k = 0.12;
    s.leanV += (s.leanTarget - s.leanV) * k;
    s.think += (s.thinkTarget - s.think) * 0.08;
    s.gaze.x += (s.gazeTarget.x - s.gaze.x) * 0.15;
    s.gaze.y += (s.gazeTarget.y - s.gaze.y) * 0.15;

    const v = name => p[name] || 0;
    const th = s.think;
    const rot = v('rot') + THINKING_POSE.rot * th;
    const hx = v('hx') + s.gaze.x * 7;
    const breath = Math.sin(now / 900 + s.phase) * 1.2;
    const hy = v('hy') + breath;
    const brow = v('brow') + THINKING_POSE.brow * th;
    const browTilt = v('browTilt');
    const browAsym = v('browAsym') + THINKING_POSE.browAsym * th;
    const talk = s.level;
    const curve = v('curve') + THINKING_POSE.curve * th;
    const open = v('open') + talk * 16;
    const gx = s.gaze.x + v('gx') + THINKING_POSE.gx * th;
    const gy = s.gaze.y + v('gy') + THINKING_POSE.gy * th;
    const lean = s.leanV;

    // blink
    let blink = 0;
    if (s.blinkStart < 0 && now > s.nextBlink) s.blinkStart = now;
    if (s.blinkStart >= 0) {
      const bt = (now - s.blinkStart) / 160;
      blink = bt < 1 ? Math.sin(bt * Math.PI) : 0;
      if (bt >= 1) { s.blinkStart = -1; s.nextBlink = now + 2500 + Math.random() * 3500; }
    }
    const lid = Math.min(1, v('lid') + blink);
    const squint = v('squint');

    const P = s.parts;
    // lean in = closer to the user: larger and a bit lower
    P.lean.setAttribute('transform', `translate(0 ${lean * 14}) scale(${1 + lean * 0.07}) translate(0 ${-lean * 24})`);
    P.head.setAttribute('transform', `translate(${hx} ${hy}) rotate(${rot} 0 ${NECK_Y})`);

    // eyes
    for (const e of P.eyes) {
      const px = e.cx + Math.max(-1, Math.min(1, gx)) * 5.5;
      const py = EYE_Y + Math.max(-1, Math.min(1, gy)) * 5;
      e.pupil.setAttribute('cx', px); e.pupil.setAttribute('cy', py);
      e.glint.setAttribute('cx', px + 2.5); e.glint.setAttribute('cy', py - 3);
      e.upper.setAttribute('y', EYE_Y - 44 + lid * 28);
      e.lower.setAttribute('y', EYE_Y + 14 - squint * 11);
    }
    // brows: side -1 is viewer-left; its inner end is on the right
    P.brows.forEach((b, i) => {
      const side = i === 0 ? -1 : 1;
      const extra = side === -1 ? browAsym : 0;
      b.setAttribute('transform',
        `translate(0 ${BROW_Y + brow - extra}) rotate(${-side * browTilt} ${side * EYE_DX} 0)`);
    });
    // mouth: upper lip curve + lower lip curve (opens downward)
    const w = 22 + Math.max(0, curve) * 0.6;
    const c = curve * 1.4;
    const corner = -Math.max(0, curve) * 0.35 + Math.max(0, -curve) * 0.5;
    const o = Math.max(0, open);
    const y0 = MOUTH_Y + corner;
    P.mouth.setAttribute('d',
      `M${-w} ${y0} Q0 ${MOUTH_Y + c} ${w} ${y0} Q0 ${MOUTH_Y + c + o * 2} ${-w} ${y0} Z`);
    P.mouth.setAttribute('fill', o > 1.5 ? '#5a1f1f' : 'none');
    // cheeks blush a little when smiling
    const ch = 0.4 + Math.max(0, curve) / 14 * 0.6;
    P.cheeks.forEach(e => e.setAttribute('opacity', ch));
  }
}
