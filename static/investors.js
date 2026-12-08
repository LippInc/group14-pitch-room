// The Pitch Room - three cartoon investors and their cues (v2 rig).
//
// The look follows Figure 2 of the proposal: a bald older man with glasses, a
// woman with a dark bob and gold earrings, and a young man with ginger curls,
// behind a desk in front of a night skyline.
//
// Every investor is drawn as SVG. An animation engine sets a few face
// parameters every frame and smooths them, so faces never jump.
// Head turns and nods use parallax: the eyes, brows, nose and mouth move a bit
// more than the head outline, which reads as a 3D head movement.
//
//   const panel = new Panel(document.getElementById('stage'));
//   await panel.cue('numbers', 'smile');      // nod | tilt | frown | smile
//   panel.setGaze('vision', 'numbers');       // 'user' | another investor id
//   panel.setLean('cautious', true);          // leaning in = "my turn"
//   panel.setThinking('cautious', true);      // shown while waiting for the LLM
//   await panel.speak('numbers', audioBuffer);// plays audio with mouth movement
//   panel.showVerdict('numbers', 'in');       // stamp on the desk; clearVerdicts()
//
// To change what a cue looks like, edit CUE_KEYFRAMES below. Each keyframe is
// [time in ms, {param: offset from the resting face}].

export const INVESTOR_IDS = ['cautious', 'numbers', 'vision'];

export const INVESTOR_INFO = {
  cautious: { name: 'Mr. Hale', role: 'Cautious investor', color: '#315c9a' },
  numbers: { name: 'Ms. Okafor', role: 'Numbers investor', color: '#1f7a65' },
  vision: { name: 'Sam', role: 'Vision investor', color: '#6949a8' },
};

// ---------------------------------------------------------------- the cues
// params (all offsets from the resting face):
//   rot      head roll in degrees (+ = tilts to the viewer's right)
//   hx, hy   head shift in px
//   pitch    nod, -1..1 (+ = chin down)        yaw   head turn, -1..1 (+ = to viewer's right)
//   brow     brow height in px (negative = up)  browTilt  degrees, + = inner ends down (frowning)
//   browAsym extra raise of the left brow, px    browTiltL  extra tilt of the left brow only (- = arched up)
//   curve    mouth: + smile, - frown           open  mouth open, px      mouthX  mouth shift, px
//   mouthW   mouth width offset, px (- = narrower)                       mouthSlant  left corner up / right corner down, px
//   lid      upper lids 0 (open) .. 1 (closed) squint  lower lids up 0..1 (smiling eyes)
//   lidR     extra upper lid on the viewer-right eye only (one-eye squint)
//   gx, gy   pupils, -1..1                     blush 0..1
export const CUE_KEYFRAMES = {
  // "I follow you": two calm nods with a slight smile
  nod: [
    [0, {}],
    [150, { pitch: 1, hy: 3, lid: 0.12, curve: 2, brow: -1 }],
    [310, { pitch: -0.15, hy: -1, curve: 2 }],
    [470, { pitch: 0.85, hy: 3, lid: 0.12, curve: 2 }],
    [660, { pitch: 0, curve: 1.5 }],
    [900, {}],
  ],
  // "I don't get that" (puzzled): big head tilt and a slight lean in (trying to follow), brows drawn together with
  // the inner ends a little up but NOT lifted overall (lifted brows + wide eyes read as surprise or "really?"),
  // eyes normal, and a small lopsided open mouth (the slanted "huh?" mouth). Head tilt and mouth carry it.
  tilt: [
    [0, {}],
    [300, { rot: 13, hx: 6, yaw: 0.1, lean: 0.35, brow: 0, browTilt: -9, browAsym: 4, lid: -0.06, open: 4.5, curve: -1.2, mouthSlant: 3.2, mouthW: -5, mouthX: -3 }],
    [1450, { rot: 14, hx: 6, yaw: 0.1, lean: 0.35, brow: 0, browTilt: -10, browAsym: 4, lid: -0.06, open: 4.5, curve: -1.2, mouthSlant: 3.5, mouthW: -5, mouthX: -3 }],
    [1850, {}],
  ],
  // "I doubt that" (skeptical): ONE brow raised high and kept nearly level, the other lowered over a narrowed eye
  // (lidR), lips flat and pressed to one side, head pulled back a touch. A symmetric V-frown reads as anger, so no V.
  frown: [
    [0, {}],
    [260, { browAsym: 21, brow: 5, browTilt: 7, browTiltL: -4, lid: -0.08, lidR: 0.2, squint: 0.15, curve: -2.2, mouthX: 7, mouthW: -3, pitch: -0.3, hy: -2, rot: -4, yaw: -0.06 }],
    [1450, { browAsym: 22, brow: 5, browTilt: 7, browTiltL: -4, lid: -0.08, lidR: 0.22, squint: 0.15, curve: -2.2, mouthX: 7.5, mouthW: -3, pitch: -0.3, hy: -2, rot: -5, yaw: -0.06 }],
    [1850, {}],
  ],
  // "I like that": big open smile, smiling eyes, brows lift, one nod
  smile: [
    [0, {}],
    [220, { curve: 13, open: 5, squint: 0.55, brow: -5, blush: 1 }],
    [420, { curve: 14, open: 6, squint: 0.6, brow: -5, blush: 1, pitch: 0.7, hy: 3 }],
    [640, { curve: 14, open: 6, squint: 0.6, brow: -5, blush: 1, pitch: 0 }],
    [1450, { curve: 13, open: 5, squint: 0.55, brow: -4, blush: 1 }],
    [1850, {}],
  ],
};

// shown while the LLM works (eyes up and to the side, mouth pushed aside)
const THINKING_POSE = { gx: 0.55, gy: -0.85, curve: -1.5, browAsym: 6, brow: -2, rot: -5, mouthX: 5, yaw: 0.12 };

// ---------------------------------------------------------------- appearance
const LOOKS = {
  cautious: {
    x: 215, skin: '#f1c4a0', shade: '#d9a07a', lid: '#e3ae88', blush: '#e98b7f', hair: '#a9aeb7', hairShade: '#8e939d',
    brow: '#8a8d94', browW: 8, face: { rx: 96, ry: 108, jaw: 0.64 }, hairStyle: 'bald', glasses: true,
    outfit: 'suit', suit: '#35425f', suitShade: '#29344d', shirt: '#f4f1ea', tie: '#b23b40', prop: 'mug',
  },
  numbers: {
    x: 600, skin: '#c68b5e', shade: '#a66c45', lid: '#b47a50', blush: '#b4584b', hair: '#2b1d18', hairShade: '#3d2a22',
    brow: '#2b1d18', browW: 8, face: { rx: 88, ry: 104, jaw: 0.52 }, hairStyle: 'bob', earrings: true,
    outfit: 'blazer', suit: '#2e7466', suitShade: '#245d52', shirt: '#f1e4d3', prop: 'laptop',
  },
  vision: {
    x: 985, skin: '#f7d8bb', shade: '#e3b28c', lid: '#efc5a2', blush: '#ef9883', hair: '#c9652d', hairShade: '#a8501f',
    brow: '#a8502a', browW: 9, face: { rx: 90, ry: 106, jaw: 0.6 }, hairStyle: 'curly', freckles: true, beard: '#b65a27',
    outfit: 'sweater', suit: '#5f4e8a', suitShade: '#4c3d73', shirt: '#4a3b70', prop: 'coffee',
  },
};

const NS = 'http://www.w3.org/2000/svg';
const VB_W = 1200, VB_H = 620;
const HEAD_Y = 242;     // head centre
const NECK_PIVOT = 342; // the head rolls around this point
const EYE_Y = 236, EYE_DX = 34, EYE_RX = 17, EYE_RY = 19;
const BROW_Y = 203, NOSE_Y = 262, MOUTH_Y = 298;
const DESK_Y = 466;
const REST_LID = 0.14;   // the resting face shows a bit of upper lid, so it doesn't stare
const REST_CURVE = 1.2; // and the mouth corners are slightly up

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}

// Only write an SVG attribute when its value actually changed (avoids thousands of redundant DOM mutations/sec)
const _attrCache = new WeakMap();
function setAttr(node, name, val) {
  const s = String(val);
  let m = _attrCache.get(node);
  if (!m) { m = Object.create(null); _attrCache.set(node, m); }
  if (m[name] === s) return;
  m[name] = s;
  node.setAttribute(name, s);
}
const r1 = n => Math.round(n * 10) / 10;

function facePath(rx, ry, jaw, cy) {
  const k = 0.5523;
  return `M0 ${cy - ry} C${k * rx} ${cy - ry} ${rx} ${cy - k * ry} ${rx} ${cy} ` +
    `C${rx} ${cy + 0.55 * ry} ${jaw * rx} ${cy + 0.98 * ry} 0 ${cy + ry} ` +
    `C${-jaw * rx} ${cy + 0.98 * ry} ${-rx} ${cy + 0.55 * ry} ${-rx} ${cy} ` +
    `C${-rx} ${cy - k * ry} ${-k * rx} ${cy - ry} 0 ${cy - ry} Z`;
}

// ---------------------------------------------------------------- hair
function drawHairBack(g, L) {
  const H = HEAD_Y;
  if (L.hairStyle === 'bald') {
    // short grey hair on the sides and back, sticking out above and behind the ears
    for (const s of [-1, 1]) {
      for (const [dx, dy, r, f] of [[-2, -52, 12, L.hairShade], [6, -36, 15, L.hair], [9, -16, 15, L.hair], [6, 4, 12, L.hairShade]])
        el('circle', { cx: s * (L.face.rx + dx), cy: H + dy, r, fill: f }, g);
    }
  } else if (L.hairStyle === 'bob') {
    el('path', {
      d: `M-116 ${H + 96} C-126 ${H + 40} -128 ${H - 20} -112 ${H - 62} C-92 ${H - 122} -40 ${H - 140} 0 ${H - 140} ` +
        `C40 ${H - 140} 92 ${H - 122} 112 ${H - 62} C128 ${H - 20} 126 ${H + 40} 116 ${H + 96} ` +
        `C108 ${H + 116} 76 ${H + 118} 62 ${H + 104} L-62 ${H + 104} C-76 ${H + 118} -108 ${H + 116} -116 ${H + 96} Z`,
      fill: L.hair,
    }, g);
  } else if (L.hairStyle === 'curly') {
    // a ring of curls around the top and sides of the head
    for (let i = 0; i <= 12; i++) {
      const a = Math.PI * (0.92 + i / 12 * 1.16);
      el('circle', { cx: Math.cos(a) * 98, cy: H - 12 + Math.sin(a) * 104, r: 34, fill: L.hair }, g);
    }
    for (let i = 0; i <= 6; i++) {
      const a = Math.PI * (1.1 + i / 6 * 0.8);
      el('circle', { cx: Math.cos(a) * 92 + 6, cy: H - 20 + Math.sin(a) * 100, r: 13, fill: L.hairShade }, g);
    }
  }
}

function drawHairFront(g, L) {
  const H = HEAD_Y;
  if (L.hairStyle === 'bald') {
    // a bit of shine on the head
    el('ellipse', { cx: -30, cy: H - 80, rx: 28, ry: 11, fill: '#fff', opacity: 0.22, transform: `rotate(-18 -30 ${H - 80})` }, g);
  } else if (L.hairStyle === 'bob') {
    el('path', {
      d: `M-94 ${H + 8} C-100 ${H - 70} -60 ${H - 118} 0 ${H - 118} C60 ${H - 118} 100 ${H - 70} 94 ${H + 8} ` +
        `C88 ${H - 30} 72 ${H - 62} 34 ${H - 76} C0 ${H - 58} -50 ${H - 62} -74 ${H - 40} C-84 ${H - 28} -90 ${H - 10} -94 ${H + 8} Z`,
      fill: L.hair,
    }, g);
    el('path', { d: `M28 ${H - 104} C10 ${H - 92} -30 ${H - 86} -56 ${H - 70}`, stroke: L.hairShade, 'stroke-width': 5, fill: 'none', 'stroke-linecap': 'round' }, g);
  } else if (L.hairStyle === 'curly') {
    for (const x of [-72, -38, 0, 38, 72]) {
      el('circle', { cx: x, cy: H - 90 + (x / 72) ** 2 * 26, r: 28, fill: L.hair }, g);
    }
    for (const s of [-1, 1]) el('circle', { cx: s * 82, cy: H - 46, r: 24, fill: L.hair }, g);
    for (const [x, y] of [[-50, H - 104], [14, H - 112], [56, H - 96]])
      el('circle', { cx: x, cy: y, r: 9, fill: L.hairShade }, g);
  }
}

// ---------------------------------------------------------------- clothes and props
function drawBody(g, L) {
  // neck
  el('rect', { x: -25, y: 318, width: 50, height: 84, rx: 14, fill: L.shade }, g);
  el('ellipse', { cx: 0, cy: 338, rx: 26, ry: 10, fill: '#00000022' }, g);
  // torso
  el('path', {
    d: `M-162 ${DESK_Y + 60} C-162 432 -130 398 -54 390 L54 390 C130 398 162 432 162 ${DESK_Y + 60} Z`, fill: L.suit,
  }, g);
  if (L.outfit === 'suit') {
    el('path', { d: 'M-36 389 L0 456 L36 389 Z', fill: L.shirt }, g);
    el('path', { d: 'M-36 389 L-6 450 L-26 460 L-62 395 Z', fill: L.suitShade }, g);
    el('path', { d: 'M36 389 L6 450 L26 460 L62 395 Z', fill: L.suitShade }, g);
    el('path', { d: 'M-10 396 L10 396 L15 452 L0 472 L-15 452 Z', fill: L.tie }, g);
    el('path', { d: 'M-10 396 L10 396 L7 408 L-7 408 Z', fill: '#00000026' }, g);
  } else if (L.outfit === 'blazer') {
    el('path', { d: 'M-40 389 L0 452 L40 389 Z', fill: L.shirt }, g);
    el('path', { d: 'M-40 389 L-4 448 L-24 462 L-66 396 Z', fill: L.suitShade }, g);
    el('path', { d: 'M40 389 L4 448 L24 462 L66 396 Z', fill: L.suitShade }, g);
    el('path', { d: 'M-24 392 Q0 424 24 392', stroke: '#e3b64e', 'stroke-width': 2.5, fill: 'none' }, g);
    el('circle', { cx: 0, cy: 409, r: 4, fill: '#e3b64e' }, g);
  } else if (L.outfit === 'sweater') {
    el('ellipse', { cx: 0, cy: 393, rx: 52, ry: 17, fill: L.shirt }, g);
    el('path', { d: 'M-34 392 Q0 410 34 392', stroke: L.suitShade, 'stroke-width': 3, fill: 'none' }, g);
  }
}

function drawProp(g, L) {
  const y = DESK_Y + 18; // where things stand on the desk
  if (L.prop === 'mug') {
    el('ellipse', { cx: 108, cy: y, rx: 22, ry: 5, fill: '#00000033' }, g);
    el('path', { d: `M126 ${y - 30} q18 2 16 14 q-2 10 -16 10`, stroke: '#e9e2d6', 'stroke-width': 6, fill: 'none' }, g);
    el('rect', { x: 90, y: y - 40, width: 38, height: 40, rx: 5, fill: '#efe8dc' }, g);
    el('rect', { x: 90, y: y - 28, width: 38, height: 8, fill: '#b23b40' }, g);
    // notepad and pen
    el('path', { d: `M-140 ${y} L-60 ${y} L-70 ${y - 9} L-132 ${y - 9} Z`, fill: '#f2d76b' }, g);
    el('path', { d: `M-120 ${y - 6} L-62 ${y - 13}`, stroke: '#23304a', 'stroke-width': 4, 'stroke-linecap': 'round' }, g);
  } else if (L.prop === 'laptop') {
    el('path', { d: `M-150 ${y} L-46 ${y} L-52 ${y - 6} L-144 ${y - 6} Z`, fill: '#9aa1ae' }, g);
    el('rect', { x: -140, y: y - 70, width: 88, height: 64, rx: 6, fill: '#c9ced8' }, g);
    el('rect', { x: -140, y: y - 70, width: 88, height: 64, rx: 6, fill: 'none', stroke: '#aeb4c0', 'stroke-width': 2 }, g);
    el('circle', { cx: -96, cy: y - 38, r: 7, fill: '#e3e7ee' }, g);
  } else if (L.prop === 'coffee') {
    el('ellipse', { cx: 112, cy: y, rx: 20, ry: 5, fill: '#00000033' }, g);
    el('path', { d: `M95 ${y - 46} L129 ${y - 46} L124 ${y} L100 ${y} Z`, fill: '#f4efe6' }, g);
    el('path', { d: `M97 ${y - 32} L127 ${y - 32} L125 ${y - 16} L99 ${y - 16} Z`, fill: '#c9652d' }, g);
    el('rect', { x: 92, y: y - 53, width: 40, height: 9, rx: 4, fill: '#3a3550' }, g);
    // phone lying on the desk
    el('path', { d: `M-136 ${y} L-82 ${y} L-88 ${y - 7} L-130 ${y - 7} Z`, fill: '#2a2d3a' }, g);
  }
}

// ---------------------------------------------------------------- one investor
function buildInvestor(svg, id, defs) {
  const L = LOOKS[id];
  const root = el('g', { class: 'investor', 'data-id': id, transform: `translate(${L.x} 0)` }, svg);
  const body = el('g', {}, root);
  drawBody(body, L);

  const head = el('g', {}, body);
  const hairBack = el('g', {}, head);
  drawHairBack(hairBack, L);

  // ears (move against the head turn, for depth)
  const ears = el('g', {}, head);
  if (L.hairStyle !== 'bob') {
    for (const s of [-1, 1]) {
      el('ellipse', { cx: s * (L.face.rx - 3), cy: HEAD_Y + 12, rx: 15, ry: 22, fill: L.skin }, ears);
      el('path', { d: `M${s * (L.face.rx + 3)} ${HEAD_Y + 2} q${s * 6} 10 0 22`, stroke: L.shade, 'stroke-width': 3, fill: 'none', 'stroke-linecap': 'round' }, ears);
    }
  }
  if (L.earrings) {
    for (const s of [-1, 1]) {
      el('circle', { cx: s * (L.face.rx + 5), cy: HEAD_Y + 42, r: 7.5, fill: '#e8bc4f', stroke: '#b8872a', 'stroke-width': 1.5 }, ears);
    }
  }

  el('path', { d: facePath(L.face.rx, L.face.ry, L.face.jaw, HEAD_Y), fill: L.skin }, head);
  if (L.beard) {
    // short ginger beard along the jaw and chin, open around the mouth (the moustache is drawn with the features)
    const rx = L.face.rx, ry = L.face.ry, j = L.face.jaw, H = HEAD_Y;
    el('path', {
      d: `M${-rx + 3} ${H + 6} C${-rx + 5} ${H + 0.55 * ry + 10} ${-j * rx} ${H + 0.98 * ry} 0 ${H + ry} ` +
        `C${j * rx} ${H + 0.98 * ry} ${rx - 5} ${H + 0.55 * ry + 10} ${rx - 3} ${H + 6} ` +
        `C${rx - 16} ${H + 42} 54 ${H + 62} 34 ${H + 74} C20 ${H + 84} -20 ${H + 84} -34 ${H + 74} ` +
        `C-54 ${H + 62} ${-rx + 16} ${H + 42} ${-rx + 3} ${H + 6} Z`,
      fill: L.beard,
    }, head);
  }

  // eyes, brows, nose, mouth (+ glasses, cheeks, freckles) move together
  const feat = el('g', {}, head);
  const cheeks = [-1, 1].map(s => el('ellipse', { cx: s * 52, cy: 278, rx: 17, ry: 10, fill: L.blush, opacity: 0.25 }, feat));
  if (L.freckles) {
    for (const [x, y] of [[-30, 266], [-40, 272], [-22, 274], [30, 266], [40, 272], [22, 274], [-34, 280], [34, 280]])
      el('circle', { cx: x, cy: y, r: 2.2, fill: '#cf8a63' }, feat);
  }

  const eyes = [];
  for (const side of [-1, 1]) {
    const cx = side * EYE_DX;
    const clipId = `clip-${id}-${side}-${Math.random().toString(36).slice(2, 7)}`;
    const clip = el('clipPath', { id: clipId }, defs);
    el('ellipse', { cx, cy: EYE_Y, rx: EYE_RX, ry: EYE_RY }, clip);
    const eg = el('g', { 'clip-path': `url(#${clipId})` }, feat);
    el('ellipse', { cx, cy: EYE_Y, rx: EYE_RX, ry: EYE_RY, fill: '#fff' }, eg);
    const pupil = el('circle', { cx, cy: EYE_Y, r: 9, fill: '#211819' }, eg);
    const glint = el('circle', { cx: cx + 3, cy: EYE_Y - 4, r: 3, fill: '#fff' }, eg);
    const upper = el('path', { fill: L.lid }, eg);
    const lash = el('path', { stroke: '#3a2620', 'stroke-width': 3, fill: 'none', 'stroke-linecap': 'round' }, eg);
    const lower = el('path', { fill: L.skin }, eg);
    el('ellipse', { cx, cy: EYE_Y, rx: EYE_RX, ry: EYE_RY, fill: 'none', stroke: '#3a262044', 'stroke-width': 1.5 }, feat);
    eyes.push({ cx, pupil, glint, upper, lash, lower });
  }

  const brows = [-1, 1].map(side => el('path', {
    d: 'M-19 3 Q0 -6 19 3', stroke: L.brow, 'stroke-width': L.browW, 'stroke-linecap': 'round', fill: 'none',
  }, feat));

  el('path', { d: `M5 ${NOSE_Y - 16} Q-9 ${NOSE_Y + 2} 2 ${NOSE_Y + 8}`, stroke: L.shade, 'stroke-width': 4.5, fill: 'none', 'stroke-linecap': 'round' }, feat);

  // mouth: dark inside, teeth clipped to the inside, and the lip line
  const mouthClipId = `mclip-${id}-${Math.random().toString(36).slice(2, 7)}`;
  const mouthClip = el('clipPath', { id: mouthClipId }, defs);
  const mouthClipPath = el('path', {}, mouthClip);
  const mouthInner = el('path', { fill: '#5c1f22' }, feat);
  const teeth = el('path', { fill: '#fbf7f0', 'clip-path': `url(#${mouthClipId})` }, feat);
  const tongue = el('ellipse', { fill: '#c2585a', 'clip-path': `url(#${mouthClipId})` }, feat);
  if (L.beard) el('path', { d: `M-27 ${MOUTH_Y - 8} Q0 ${MOUTH_Y - 21} 27 ${MOUTH_Y - 8} Q0 ${MOUTH_Y - 13} -27 ${MOUTH_Y - 8} Z`, fill: L.beard }, feat);
  const lips = el('path', { stroke: '#6b2a25', 'stroke-width': 5, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, feat);

  if (L.glasses) {
    for (const side of [-1, 1]) {
      el('rect', { x: side * EYE_DX - 26, y: EYE_Y - 22, width: 52, height: 44, rx: 12, fill: '#ffffff14', stroke: '#26272b', 'stroke-width': 5 }, feat);
      el('path', { d: `M${side * (EYE_DX + 26)} ${EYE_Y - 8} L${side * (L.face.rx - 4)} ${EYE_Y - 4}`, stroke: '#26272b', 'stroke-width': 4, 'stroke-linecap': 'round' }, feat);
    }
    el('path', { d: `M-8 ${EYE_Y - 6} Q0 ${EYE_Y - 11} 8 ${EYE_Y - 6}`, stroke: '#26272b', 'stroke-width': 4.5, fill: 'none' }, feat);
  }

  const hairFront = el('g', {}, head);
  drawHairFront(hairFront, L);

  return { id, L, root, body, head, hairBack, hairFront, ears, feat, eyes, brows, cheeks, mouthClipPath, mouthInner, teeth, tongue, lips };
}

// ---------------------------------------------------------------- the room (Daylight Editorial deep slate studio stage)
function drawBackdrop(svg, defs) {
  const sky = el('linearGradient', { id: 'pr-sky', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
  el('stop', { offset: 0, 'stop-color': '#203152' }, sky);
  el('stop', { offset: 1, 'stop-color': '#142038' }, sky);
  el('rect', { x: 0, y: 0, width: VB_W, height: VB_H, fill: 'url(#pr-sky)' }, svg);

  // subtle architectural wall panels behind the investors
  const archGrad = el('linearGradient', { id: 'pr-arch', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
  el('stop', { offset: 0, 'stop-color': '#2e446e', 'stop-opacity': 0.5 }, archGrad);
  el('stop', { offset: 1, 'stop-color': '#16233d', 'stop-opacity': 0.06 }, archGrad);
  for (let i = 0; i < 7; i++) {
    const x = 18 + i * 168;
    el('rect', { x, y: 26, width: 146, height: DESK_Y - 12, rx: 73, fill: 'url(#pr-arch)' }, svg);
  }

  // soft warm key lights behind each investor so expressions read clearly
  const pool = el('radialGradient', { id: 'pr-pool', cx: 0.5, cy: 0.5, r: 0.5 }, defs);
  el('stop', { offset: 0, 'stop-color': '#fff1d9', 'stop-opacity': 0.24 }, pool);
  el('stop', { offset: 0.58, 'stop-color': '#8aa6cf', 'stop-opacity': 0.12 }, pool);
  el('stop', { offset: 1, 'stop-color': '#1a2845', 'stop-opacity': 0 }, pool);
  for (const id of INVESTOR_IDS) el('ellipse', { cx: LOOKS[id].x, cy: 300, rx: 240, ry: 235, fill: 'url(#pr-pool)' }, svg);
}

function drawDesk(svg) {
  el('rect', { x: 0, y: DESK_Y, width: VB_W, height: 22, fill: '#b37d4a' }, svg);
  el('rect', { x: 0, y: DESK_Y, width: VB_W, height: 4, fill: '#cf9b66' }, svg);
  const props = el('g', {}, svg);
  for (const id of INVESTOR_IDS) {
    const g = el('g', { transform: `translate(${LOOKS[id].x} 0)` }, props);
    drawProp(g, LOOKS[id]);
  }
  el('rect', { x: 0, y: DESK_Y + 22, width: VB_W, height: VB_H - DESK_Y - 22, fill: '#5b3b24' }, svg);
  el('rect', { x: 0, y: DESK_Y + 22, width: VB_W, height: 7, fill: '#00000033' }, svg);
  const plates = el('g', {}, svg);
  for (const id of INVESTOR_IDS) {
    const x = LOOKS[id].x;
    el('rect', { x: x - 104, y: 528, width: 208, height: 50, rx: 10, fill: '#00000038' }, plates);
    el('rect', { x: x - 106, y: 524, width: 212, height: 50, rx: 10, fill: '#fbf8f2', class: 'plate', 'data-id': id }, plates);
    const t = el('text', { x, y: 547, 'text-anchor': 'middle', class: 'plate-name' }, plates);
    t.textContent = INVESTOR_INFO[id].name;
    const ro = el('text', { x, y: 565, 'text-anchor': 'middle', class: 'plate-role' }, plates);
    ro.textContent = INVESTOR_INFO[id].role;
  }
}

// ---------------------------------------------------------------- animation engine
const ease = t => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const PARAMS = ['rot', 'hx', 'hy', 'pitch', 'yaw', 'brow', 'browTilt', 'browAsym', 'browTiltL', 'curve', 'open', 'mouthX', 'mouthW', 'mouthSlant', 'lidR',
  'lid', 'squint', 'gx', 'gy', 'blush', 'lean'];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const REDUCED_MOTION = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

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
    this.gazeTarget = { x: 0, y: 0.1 }; this.gaze = { x: 0, y: 0.1 };
    this.thinkTarget = 0; this.think = 0;
    this.level = 0; this.levelS = 0; // speech loudness 0..1 for lip-sync (raw and smoothed)
    this.disp = Object.fromEntries(PARAMS.map(p => [p, 0]));
    this.nextBlink = performance.now() + 1200 + Math.random() * 3000; this.blinkStart = -1; this.blinkAgain = false;
    this.sacc = { x: 0, y: 0 }; this.nextSacc = performance.now() + 800 + Math.random() * 2000;
    this.phase = Math.random() * 10;
    this.verdict = null;
  }
}

export class Panel {
  constructor(container) {
    this.svg = el('svg', { viewBox: `0 0 ${VB_W} ${VB_H}`, class: 'panel-svg', role: 'img', 'aria-label': 'Three investors behind a desk' });
    if (container) container.appendChild(this.svg);
    const defs = el('defs', {}, this.svg);
    drawBackdrop(this.svg, defs);
    this.inv = {};
    for (const id of INVESTOR_IDS) this.inv[id] = new InvestorState(buildInvestor(this.svg, id, defs));
    drawDesk(this.svg);
    this.stamps = el('g', {}, this.svg);
    this.audioCtx = null;
    this.onCueShown = null; // callback(id, label, timestamp) - used for logging
    this._last = performance.now();
    this._tick = this._tick.bind(this);
    requestAnimationFrame(this._tick);
  }

  // move the same panel to another container (e.g. from the start page into the room)
  mount(container) { container.appendChild(this.svg); }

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
    if (target === 'user' || !target) s.gazeTarget = { x: 0, y: 0.1 };
    else {
      const dx = LOOKS[target].x - LOOKS[id].x;
      s.gazeTarget = { x: Math.sign(dx) * (Math.abs(dx) > 500 ? 1 : 0.85), y: 0.05 };
    }
  }
  lookAt(target) { // everyone except target looks at target; target looks at user
    for (const id of INVESTOR_IDS) this.setGaze(id, id === target ? 'user' : target);
  }
  allLookAtUser() { for (const id of INVESTOR_IDS) this.setGaze(id, 'user'); }
  reset() {
    this.stopSpeaking();
    for (const id of INVESTOR_IDS) {
      const s = this.inv[id];
      s.cueQueue = []; if (s.cur) { s.cur.resolve(); s.cur = null; }
      s.leanTarget = 0; s.thinkTarget = 0; s.level = 0;
    }
    this.clearVerdicts();
    this.allLookAtUser();
  }

  stopSpeaking() {
    if (this._stopActiveSpeech) {
      const stop = this._stopActiveSpeech;
      this._stopActiveSpeech = null;
      stop();
    }
  }

  showVerdict(id, decision) {
    const x = LOOKS[id].x;
    const inn = decision === 'in';
    const outer = el('g', { transform: `translate(${x + 70} 452) rotate(${inn ? -7 : 6})` }, this.stamps);
    const g = el('g', { class: 'stamp' }, outer);
    const col = inn ? '#2f9e6a' : '#d2483c';
    el('rect', { x: -64, y: -27, width: 128, height: 54, rx: 10, fill: '#fbf6ec', stroke: col, 'stroke-width': 5 }, g);
    const t = el('text', { x: 0, y: 10, 'text-anchor': 'middle', class: 'stamp-text', fill: col }, g);
    t.textContent = inn ? "I'M IN" : "I'M OUT";
  }
  clearVerdicts() { this.stamps.replaceChildren(); }

  ensureAudio() {
    if (!this.audioCtx) this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (this.audioCtx.state === 'suspended') this.audioCtx.resume();
    return this.audioCtx;
  }

  // play audio (ArrayBuffer: mp3/wav) with lip-sync; resolves when finished
  async speak(id, arrayBuffer) {
    this.stopSpeaking();
    const ctx = this.ensureAudio();
    if (ctx.state === 'suspended') await ctx.resume();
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
      const finish = () => {
        if (!playing) return;
        playing = false;
        s.level = 0;
        if (this._stopActiveSpeech === stop) this._stopActiveSpeech = null;
        resolve();
      };
      const stop = () => {
        try { src.stop(); } catch { /* already stopped */ }
        finish();
      };
      this._stopActiveSpeech = stop;
      src.onended = finish;
      src.start(); loop();
    });
  }

  // fallback without an audio file: the browser's own voice (see voices.js) + simulated mouth movement.
  // opts: {voice: SpeechSynthesisVoice|null, rate, pitch}
  speakBrowser(id, text, opts = {}) {
    const s = this.inv[id];
    return new Promise(resolve => {
      if (!('speechSynthesis' in window)) { resolve(); return; }
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      if (opts.voice) { u.voice = opts.voice; u.lang = opts.voice.lang; }
      u.rate = opts.rate || 1; u.pitch = opts.pitch || 1;
      let talking = true, pulse = 0, sawBoundary = false;
      u.onboundary = () => { pulse = 1; sawBoundary = true; };
      const loop = () => {
        if (!talking) return;
        pulse *= 0.86;
        const osc = Math.abs(Math.sin(performance.now() / 78));
        s.level = sawBoundary ? 0.15 + 0.45 * pulse + 0.2 * osc : 0.3 + 0.35 * osc;
        requestAnimationFrame(loop);
      };
      const done = () => { if (!talking) return; talking = false; s.level = 0; resolve(); };
      u.onend = done; u.onerror = done;
      speechSynthesis.speak(u); loop();
      setTimeout(() => { if (talking) { speechSynthesis.cancel(); done(); } }, 4000 + text.length * 120);
    });
  }

  // ---- render loop
  _tick(now) {
    const dt = Math.min(100, now - this._last); this._last = now;
    for (const id of INVESTOR_IDS) this._update(this.inv[id], now, dt);
    requestAnimationFrame(this._tick);
  }

  _update(s, now, dt) {
    // start the next queued cue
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

    // smooth layers (frame-rate independent)
    const k = tau => 1 - Math.exp(-dt / tau);
    s.leanV += (s.leanTarget - s.leanV) * k(220);
    s.think += (s.thinkTarget - s.think) * k(180);
    s.gaze.x += (s.gazeTarget.x - s.gaze.x) * k(110);
    s.gaze.y += (s.gazeTarget.y - s.gaze.y) * k(110);
    s.levelS += (s.level - s.levelS) * k(35);
    const th = s.think;
    const kc = k(40);
    for (const name of PARAMS) {
      const target = (p[name] || 0) + (THINKING_POSE[name] || 0) * th;
      s.disp[name] += (target - s.disp[name]) * kc;
    }
    const d = s.disp;

    // small idle life: eye movements, sway, breathing
    if (now > s.nextSacc) {
      s.sacc = REDUCED_MOTION ? { x: 0, y: 0 } : { x: (Math.random() - 0.5) * 0.34, y: (Math.random() - 0.5) * 0.22 };
      s.nextSacc = now + 900 + Math.random() * 2600;
    }
    const idle = REDUCED_MOTION ? 0 : 1;
    const idleRoll = Math.sin(now / 1900 + s.phase) * 0.9 * idle;
    const idleYaw = Math.sin(now / 2600 + s.phase * 1.7) * 0.05 * idle;
    const breath = Math.sin(now / 950 + s.phase) * 1.3;

    const gazeX = s.gaze.x + s.sacc.x * (1 - th);
    const gazeY = s.gaze.y + s.sacc.y * (1 - th);
    const yaw = d.yaw + gazeX * 0.35 + idleYaw;
    const talk = s.levelS;
    const pitch = d.pitch + talk * 0.18 * Math.sin(now / 130);
    const rot = d.rot + idleRoll;
    const hx = d.hx + yaw * 4;
    const hy = d.hy + breath * 0.6 + pitch * 4;
    const gx = clamp(gazeX + d.gx, -1, 1);
    const gy = clamp(gazeY + d.gy, -1, 1);
    const open = Math.max(0, d.open + talk * 15);
    const curve = d.curve + REST_CURVE;
    const lean = s.leanV + d.lean;

    // blink, sometimes twice
    let blink = 0;
    if (s.blinkStart < 0 && now > s.nextBlink) s.blinkStart = now;
    if (s.blinkStart >= 0) {
      const bt = (now - s.blinkStart) / 140;
      blink = bt < 1 ? Math.sin(bt * Math.PI) : 0;
      if (bt >= 1) {
        s.blinkStart = -1;
        if (!s.blinkAgain && Math.random() < 0.18) { s.blinkAgain = true; s.nextBlink = now + 120; }
        else { s.blinkAgain = false; s.nextBlink = now + 2400 + Math.random() * 3800; }
      }
    }
    const lid = clamp(REST_LID + d.lid + blink, 0, 1);
    const squint = clamp(d.squint, 0, 1);

    const P = s.parts;
    // lean in = closer to the user: bigger and a bit lower
    setAttr(P.body, 'transform',
      `translate(0 ${r1(lean * 12 + breath * 0.4)}) translate(0 ${HEAD_Y}) scale(${Math.round((1 + lean * 0.075) * 1000) / 1000}) translate(0 ${-HEAD_Y})`);
    setAttr(P.head, 'transform', `translate(${r1(hx)} ${r1(hy)}) rotate(${r1(rot)} 0 ${NECK_PIVOT})`);
    setAttr(P.feat, 'transform', `translate(${r1(yaw * 14)} ${r1(pitch * 9)})`);
    setAttr(P.ears, 'transform', `translate(${r1(-yaw * 7)} ${r1(-pitch * 3)})`);
    setAttr(P.hairBack, 'transform', `translate(${r1(-yaw * 4)} ${r1(-pitch)})`);
    setAttr(P.hairFront, 'transform', `translate(${r1(yaw * 5)} ${r1(pitch * 3)})`);

    // eyes
    const yL = r1(EYE_Y + EYE_RY - squint * 17);
    const squintCurve = r1(yL - 8 * squint);
    for (const e of P.eyes) {
      const lidE = e.cx > 0 ? clamp(lid + d.lidR, 0, 1) : lid;
      const yU = r1(EYE_Y - EYE_RY + lidE * EYE_RY * 2);
      const bow = r1(4 * (1 - lidE));
      const lashOp = r1(clamp((lidE - 0.06) * 6, 0, 1));
      const px = r1(e.cx + gx * 6.5), py = r1(EYE_Y + gy * 6);
      setAttr(e.pupil, 'cx', px); setAttr(e.pupil, 'cy', py);
      setAttr(e.glint, 'cx', r1(px + 3)); setAttr(e.glint, 'cy', r1(py - 4));
      setAttr(e.upper, 'd', `M${e.cx - 22} ${EYE_Y - 44} L${e.cx + 22} ${EYE_Y - 44} L${e.cx + 22} ${yU} Q${e.cx} ${r1(yU + bow)} ${e.cx - 22} ${yU} Z`);
      setAttr(e.lash, 'd', `M${e.cx - 20} ${yU} Q${e.cx} ${r1(yU + bow)} ${e.cx + 20} ${yU}`);
      setAttr(e.lash, 'opacity', lashOp);
      setAttr(e.lower, 'd', `M${e.cx - 22} ${EYE_Y + 44} L${e.cx - 22} ${yL} Q${e.cx} ${squintCurve} ${e.cx + 22} ${yL} L${e.cx + 22} ${EYE_Y + 44} Z`);
    }
    // brows: side -1 is viewer-left; its inner end is on the right
    P.brows.forEach((b, i) => {
      const side = i === 0 ? -1 : 1;
      const extra = side === -1 ? d.browAsym : 0;
      const tilt = d.browTilt + (side === -1 ? d.browTiltL : 0);
      setAttr(b, 'transform', `translate(${side * EYE_DX} ${r1(BROW_Y + d.brow - extra)}) rotate(${r1(-side * tilt)})`);
    });

    // mouth
    const mx = r1(d.mouthX);
    const w = r1(21 + Math.max(0, curve) * 0.75 - Math.max(0, -curve) * 0.15 - open * 0.12 + d.mouthW);
    const sl = d.mouthSlant;
    // sm = how much of a real smile (0..1). An open smile is D-shaped: the upper lip flattens and the lower lip
    // drops, so there is room for a row of upper teeth that follows the lip curve.
    const sm = clamp((curve - 3) / 10, 0, 1);
    const cornerY = r1(MOUTH_Y - curve * 0.45);
    const ctrlU = r1(MOUTH_Y + curve * 0.95 * (1 - 0.5 * sm));
    const ctrlL = r1(ctrlU + open * 2.3 + Math.max(0, curve) * 0.3 + sm * open * 1.4);
    const yLc = r1(cornerY - sl), yRc = r1(cornerY + sl); // left / right corner
    const upper = `M${r1(mx - w)} ${yLc} Q${mx} ${ctrlU} ${r1(mx + w)} ${yRc}`;
    if (open > 1.2) {
      const inner = `${upper} Q${mx} ${ctrlL} ${r1(mx - w)} ${yLc} Z`;
      setAttr(P.mouthInner, 'd', inner);
      setAttr(P.mouthClipPath, 'd', inner);
      setAttr(P.lips, 'd', inner);
      setAttr(P.lips, 'stroke-width', 3.6);
      setAttr(P.mouthInner, 'opacity', 1);
      if (curve > 4) {
        // upper teeth: a band hugging the upper lip, thickest in the middle and tapering into the corners
        const th = (ctrlL - ctrlU) * 0.5 * 0.55;
        setAttr(P.teeth, 'd', `${upper} Q${mx} ${r1(ctrlU + th * 2)} ${r1(mx - w)} ${yLc} Z`);
        setAttr(P.teeth, 'opacity', 1);
      } else setAttr(P.teeth, 'opacity', 0);
      if (open > 4) {
        const lowMid = (cornerY + ctrlL) / 2;
        setAttr(P.tongue, 'cx', mx); setAttr(P.tongue, 'cy', r1(lowMid + 2));
        setAttr(P.tongue, 'rx', r1(w * 0.55)); setAttr(P.tongue, 'ry', r1(Math.max(2, open * 0.7)));
        setAttr(P.tongue, 'opacity', 1);
      } else setAttr(P.tongue, 'opacity', 0);
    } else {
      setAttr(P.lips, 'd', upper);
      setAttr(P.lips, 'stroke-width', 5);
      setAttr(P.mouthInner, 'opacity', 0);
      setAttr(P.teeth, 'opacity', 0);
      setAttr(P.tongue, 'opacity', 0);
    }
    // cheeks blush a little when smiling and rise with smiling eyes
    const blushOp = r1(clamp(0.12 + d.blush * 0.35 + Math.max(0, curve - REST_CURVE) / 14 * 0.2, 0, 0.85));
    const cheekY = r1(278 - squint * 5);
    P.cheeks.forEach(c => { setAttr(c, 'opacity', blushOp); setAttr(c, 'cy', cheekY); });
  }
}
