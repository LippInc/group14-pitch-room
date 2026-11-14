// Browser voices: the last fallback when the server has no voice (no OpenAI key and no Kokoro).
//
// The old version took the first three English voices, which on Windows are the robotic
// desktop voices (David, Mark, Zira), and gave Ms. Okafor a male voice. This picks the
// best voice the browser has for each speaker:
//   1. "Natural" / "Online" neural voices (Microsoft Edge has many: Ava, Andrew, Emma, Ryan...)
//   2. Google voices (Chrome)
//   3. anything else in English
// and keeps the gender and a different voice per investor.
// Tip: in Microsoft Edge the browser voices sound almost as good as a paid voice.

const PREFS = {
  // [preferred name fragments in order], gender, rate, pitch
  cautious: { names: ['Ryan', 'Thomas', 'Guy', 'Christopher', 'Roger', 'Eric', 'Steffan', 'George', 'Daniel', 'UK English Male', 'David'], gender: 'm', rate: 0.95 },
  numbers: { names: ['Ava', 'Emma', 'Jenny', 'Aria', 'Michelle', 'Sonia', 'Libby', 'Natasha', 'Samantha', 'Karen', 'UK English Female', 'US English', 'Zira', 'Hazel'], gender: 'f', rate: 1.04 },
  vision: { names: ['Andrew', 'Brian', 'Davis', 'Tony', 'Jason', 'Liam', 'William', 'Connor', 'Alex', 'Aaron', 'Mark', 'David'], gender: 'm', rate: 1.06 },
  narrator: { names: ['Emma', 'Ava', 'Jenny', 'Aria', 'Sonia', 'Samantha', 'US English', 'Zira'], gender: 'f', rate: 1.0 },
};

const FEMALE = /ava|emma|jenny|aria|michelle|sonia|libby|natasha|samantha|karen|zira|hazel|susan|female|clara|ana\b|jane|nancy|sara|moira|tessa|fiona|victoria|serena|kate|catherine|leah|ezinne|neerja|molly|maisie/i;
const MALE = /ryan|thomas|guy|christopher|roger|eric|steffan|george|daniel|david|mark|andrew|brian|davis|tony|jason|liam|william|connor|alex|aaron|male|james|oliver|fred|rishi|abeo|prabhat|mitchell|ken\b|sean/i;

function quality(v) {
  const n = v.name;
  if (/natural|neural|online/i.test(n)) return 100;
  if (/premium|enhanced/i.test(n)) return 70;
  if (/google/i.test(n)) return 45;
  return 0;
}
function genderOf(v) {
  if (/female/i.test(v.name)) return 'f';
  if (/\bmale/i.test(v.name)) return 'm';
  if (FEMALE.test(v.name)) return 'f';
  if (MALE.test(v.name)) return 'm';
  if (/google us english/i.test(v.name)) return 'f';
  return '?';
}

let cache = null;

export function loadVoices() {
  if (!('speechSynthesis' in window)) return Promise.resolve([]);
  const now = speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise(resolve => {
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 1500);
  });
}

// returns {speakerId: {voice, rate, pitch}} with a different voice for each speaker where possible
export async function pickVoices() {
  if (cache) return cache;
  const all = (await loadVoices()).filter(v => /^en(-|_|$)/i.test(v.lang));
  const used = new Set();
  const out = {};
  for (const [id, pref] of Object.entries(PREFS)) {
    let best = null, bestScore = -1;
    for (const v of all) {
      const g = genderOf(v);
      if (g !== '?' && g !== pref.gender) continue;
      let score = quality(v);
      const i = pref.names.findIndex(n => v.name.toLowerCase().includes(n.toLowerCase()));
      if (i >= 0) score += 40 - i * 2;
      if (/en[-_](US|GB)/i.test(v.lang)) score += 10;
      if (g === '?') score -= 30;
      if (used.has(v.name) && id !== 'narrator') score -= 200;
      if (score > bestScore) { best = v; bestScore = score; }
    }
    if (best && id !== 'narrator') used.add(best.name);
    // natural voices sound worse when the pitch is changed, so only the rate is tuned
    out[id] = { voice: best, rate: pref.rate, pitch: 1 };
  }
  cache = out;
  return out;
}

export async function describeVoices() {
  const v = await pickVoices();
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.voice ? x.voice.name : '(browser default)']));
}
