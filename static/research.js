import { api, renderTopbar, downloadCSV, MEANINGS, FEEL_TAGS, INTERVIEW, params } from './common.js';
import { INVESTOR_INFO } from './investors.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CUE_NAMES = { nod: 'Nod', tilt: 'Head tilt', frown: 'Frown', smile: 'Smile' };
const TAG_LABELS = Object.fromEntries(FEEL_TAGS.map(t => [t.id, t.label]));
const COLS = [...MEANINGS.map(m => [m.id, m.text]), ['unsure', "Can't tell"], ['other', 'Other'], ['free', 'Own words']];
const codes = { clear: 'Clear', ambiguous: 'Ambiguous', misleading: 'Misleading' };
const categories = { turn: 'Unclear turn', misheard: 'Misheard speech', other: 'Other' };
const issueLabels = {
  short_tap: 'Released too soon', interrupted: 'Recording interrupted', mic: 'Mic unavailable',
  empty_stt: 'No speech recognised', nonsense: 'Answer was unclear', connection: 'Transcription unavailable',
  button: 'Participant ended the pitch', give_up: 'Participant skipped the pitch', time: 'Time ran out',
  pitch_chunk: 'Pitch transcription', pitch_full: 'Full pitch transcription', pitch_mic: 'Mic disconnected',
  pitch_finish: 'Timed out at the end of the pitch', pitch_check: 'Checking the pitch',
  pitch_cues: 'Pitch reactions', qa_cues: 'Q&A reactions', question: 'Investor question',
  answer: 'Investor reply', verdicts: 'Investor decisions',
};
const issueLabel = key => issueLabels[key] || key?.replaceAll('_', ' ') || '';
const sources = { phase1: 'Face Check', replay: 'After pitch' };
const focusPid = params().get('p') || '';
const observing = Boolean(focusPid && params().get('observe') === '1');
const time = e => e.server_time ? e.server_time * 1000 : e.t;
const clock = t => t ? new Date(t).toLocaleTimeString('en-GB') : '–';
const seconds = ms => ms == null ? '–' : (ms / 1000).toFixed(2) + ' s';
const investor = id => INVESTOR_INFO[id]?.name || id;
const last = (events, type) => events.findLast(e => e.type === type);
const median = values => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return (s[Math.floor(s.length / 2)] + s[Math.floor((s.length - 1) / 2)]) / 2;
};
const fields = r => ({ mode, participant: r.pid, run_id: r.id });
const pressed = (selector, key, val) => document.querySelectorAll(selector).forEach(b =>
  b.setAttribute('aria-pressed', String(b.dataset[key] === val)));

let mode, runs = [], answers = [], surveys = [], active, saving = false;
let view = observing ? 'sessions' : location.hash.slice(1) || 'overview';
let role = 'A', src = 'all', index = 0;

// Keep every attempt available for observing and diagnosing breakdowns. A newer
// incomplete retry must not replace a completed set in the comparison.
function groupRuns(pid, events) {
  const groups = new Map();
  let legacyId = 0;
  for (const e of events) {
    if (!e.run_id && ['phase1_start', 'session_start'].includes(e.type)) legacyId++;
    const id = e.run_id || 'archive-' + legacyId;
    if (!groups.has(id)) groups.set(id, { pid, id, events: [], start: time(e), attempt: groups.size + 1 });
    groups.get(id).events.push(e);
  }
  return [...groups.values()].map(r => {
    const { events } = r;
    r.notes = events.filter(e => e.type === 'observer_note');
    r.face = events.some(e => e.type.startsWith('phase1_'));
    r.pitch = last(events, 'session_end')?.pitch_presented !== false && !!last(events, 'session_end');
    r.check = completedAnswers(events, 'phase1');
    r.review = completedAnswers(events, 'replay');
    const surveyEnd = events.findLastIndex(e => e.type === 'survey_end');
    if (surveyEnd >= 0) r.survey = last(events.slice(0, surveyEnd), 'survey_answers');
    r.complete = r.face ? !!r.check : r.pitch && !!r.survey && (!!r.review || !last(events, 'replay_start'));
    r.delays = [];
    r.issues = [];
    for (const [i, e] of events.entries()) {
      if (['pitch_cues', 'qa_cues', 'pause_nod'].includes(e.type)) {
        for (const [inv, ms] of Object.entries(e.delay_ms || {})) {
          r.delays.push({ ...fields(r), phase: e.phase, investor: inv, cue: e.cues[inv],
            source: e.source || (e.type === 'pause_nod' ? 'scripted' : 'model'),
            delay_ms: ms, timing_origin: e.timing_origin || (mode === 'legacy' ? 'unknown' : 'speech'), detection_ms: e.detection_ms, stt_ms: e.stt_ms, llm_ms: e.llm_ms,
            shown_at: e.shown_at?.[inv], t_speech_end: e.t_speech_end, t_pause: e.t_pause,
            line: e.line, typed: e.typed, question: e.question, completed: r.complete });
        }
      }
      const issue = (what, detail, recovery = '') => r.issues.push({ ...fields(r), t: time(e), what,
        detail, recovery, completed: r.complete, investor: e.investor || e.asker,
        event_type:e.type, reason:e.reason, attempt:e.attempt, duration_ms:e.ms, stt_ms:e.stt_ms });
      if (['qa_misheard', 'qa_input_issue'].includes(e.type)) {
        const next = events.slice(i + 1).find(x => ['qa_cues','qa_question','qa_misheard','qa_input_issue','session_start'].includes(x.type));
        const recovery = next?.type === 'qa_cues' ? (next.typed ? 'Typed' : 'Repeated') :
          ['qa_misheard','qa_input_issue'].includes(next?.type) ? 'Retried' : 'No answer logged';
        issue(e.type === 'qa_misheard' ? 'Misheard' : 'Input issue', issueLabel(e.reason), recovery);
      }
      if (e.fallbacks?.length) issue('Neutral fallback', e.fallbacks.map(investor).join(', '));
      if (e.type === 'qa_cues' && e.typed) issue('Typed answer', e.question);
      if (e.type === 'error') issue('Service error', issueLabel(e.where));
      if (e.service_error) issue('Service error', issueLabel(e.type), 'Used a fallback');
      if (e.spoken_fallback) issue('Reply replaced', investor(e.investor), 'Used a prepared reply');
      if (e.type === 'pitch_silence_nudge') issue('Silence', 'No pitch heard', 'Investor checked in');
      if (e.type === 'pitch_chunk_empty') issue('Empty pitch transcript', 'No usable phrase');
      if (e.type === 'pitch_check' && e.status === 'needs_pitch') issue('Pitch retry', issueLabel(e.reason), 'Prompted again');
      if (e.type === 'pitch_check' && e.status === 'declined') issue('No pitch', issueLabel(e.reason), 'Skipped questions');
    }
    return r;
  });
}

// Back/next edits may have saved more than one revision of a reading. Only the
// last saved response for that clip or moment in a finished set is eligible.
function completedAnswers(events, phase) {
  for (let end = events.length - 1; end >= 0; end--) {
    if (events[end].type !== phase + '_end') continue;
    const start = events.slice(0, end).findLastIndex(e => e.type === phase + '_start');
    const block = events.slice(start + 1, end);
    const latest = new Map();
    for (const e of block) {
      if (e.type === phase + '_answer' && e.choice) latest.set(e.clip || e.moment || e.position || e.event_id, e);
    }
    const expected = phase === 'phase1' ? events[start]?.order?.length || 8 : events[start]?.moments?.length;
    if (latest.size && (!expected || expected === latest.size)) return [...latest.values()];
  }
}

function collect() {
  answers = [];
  surveys = [];
  for (const pid of new Set(runs.map(r => r.pid))) {
    const attempts = runs.filter(r => r.pid === pid);
    for (const [key, source] of [['check','phase1'], ['review','replay']]) {
      const r = attempts.findLast(r => r[key]);
      if (!r) continue;
      for (const e of r[key]) {
        const a = { ...fields(r), answer_id: e.event_id, source, phase: e.phase, cue_source: e.cue_source,
          clip: e.clip, cue_time: e.cue_time, position: e.position, moment: e.moment, replay_count: e.replay_count,
          cue: e.cue_intended || e.cue_shown, investor: e.investor,
          question: e.question, asker: e.asker, line: e.line, choice: e.choice, choice_text: e.choice_text,
          own_words: e.own_words, did: e.did || '', code_auto: e.code_auto, code_A: '', code_B: '', code_final: '', misread_cause: '' };
        for (const c of r.events) if (c.type === 'coding' && c.answer_id === e.event_id) {
          a['code_' + c.coder] = c.code;
          if (c.coder === 'final') a.misread_cause = c.misread_cause;
        }
        answers.push(a);
      }
    }
    const r = attempts.findLast(r => r.survey);
    if (r) surveys.push({ ...r.survey, ...fields(r) });
  }
  answers.sort((a,b) => Number(b.participant === focusPid) - Number(a.participant === focusPid));
}

function comparison() {
  const rows = [];
  for (const [cue, name] of Object.entries(CUE_NAMES)) {
    for (const [source, label] of Object.entries(sources)) {
      const items = answers.filter(a => a.cue === cue && a.source === source);
      const n = code => items.filter(a => a.code_final === code).length;
      const pending = n(''), final = items.length - pending;
      const revisit = source === 'phase1' && final === 6 && !pending ? final - n('clear') >= 3 : null;
      const causes = reason => items.filter(a => a.code_final && a.misread_cause === reason).length;
      rows.push({ mode, cue, name, source, label, clear:n('clear'), ambiguous:n('ambiguous'), misleading:n('misleading'),
        pending, final, clear_share: final ? n('clear') / final : '', revisit,
        expression_unclear: causes('cue'), poor_fit: causes('selection'), uncertain_cause: causes('unsure') });
    }
  }
  return rows;
}

function drawOverview() {
  const voted = answers.filter(a => a.code_final).length;
  const finished = runs.filter(r => r.complete);
  const model = runs.flatMap(r => r.delays).filter(d => d.phase === 'pitch' && d.source === 'model');
  const issues = runs.flatMap(r => r.issues);
  const notes = runs.flatMap(r => r.notes);
  const misheard = issues.filter(e => e.what === 'Misheard').length;
  const typed = issues.filter(e => e.what === 'Typed answer').length;
  const turns = notes.filter(e => e.category === 'turn').length;
  const stats = [
    [finished.length, 'Complete runs'],
    [runs.length - finished.length, 'Incomplete runs'],
    [voted + ' / ' + answers.length, 'Agreed codes'],
    [seconds(median(model.map(t => t.delay_ms))), 'Median AI pitch delay'],
    [model.length ? model.filter(t => t.delay_ms <= 3000).length + ' / ' + model.length : '–', 'AI reactions within 3 s'],
    [misheard + ' / ' + typed, 'Misheard / typed'],
    [turns, 'Unclear turns observed'],
    [surveys.length ? avgOf('sus_score')?.toFixed(1) ?? '–' : '–', 'Mean SUS'],
  ];
  $('stats').innerHTML = stats.map(([n,s]) => '<span><b>' + n + '</b>' + s + '</span>').join('');
  $('review').hidden = mode === 'legacy' || !answers.length;
  $('review').textContent = voted === answers.length ? 'View agreed codes' : 'Code answers (' + (answers.length - voted) + ' left)';
  const keys = { ...codes, pending:'Awaiting agreement' };
  $('key').innerHTML = Object.entries(keys).map(([k,v]) => `<span class="swatch"><i class="${k}"></i>${v}</span>`).join('');
  const summary = comparison();
  const cell = r => {
    const segments = Object.keys(keys).filter(k => r[k]).map(k => `<i class="${k}" style="flex:${r[k]}"></i>`).join('');
    const detail = Object.keys(keys).filter(k => r[k]).map(k => r[k] + ' ' + keys[k].toLowerCase()).join(' · ');
    const label = r.final ? `<b>${r.clear} of ${r.final} clear (${Math.round(100*r.clear_share)}%)</b>` : r.pending ? 'No final codes yet' : 'No readings';
    const reasons = [[r.expression_unclear, 'hard to read'], [r.poor_fit, 'poor fit'], [r.uncertain_cause, 'cause unknown']]
      .filter(([n]) => n).map(([n,s]) => n + ' ' + s).join(' · ');
    return `<div class="comparison-value"><b class="small-source">${r.label}</b>${label}
      <div class="split" aria-hidden="true">${segments}</div><small>${detail}</small>
      ${reasons ? '<small><b>Why?</b> ' + reasons + '</small>' : ''}</div>`;
  };
  $('comparison').innerHTML = `<div class="comparison-row"><span>Expression</span><span>Face Check</span><span>After pitch</span><span>Face Check action</span></div>` +
    Object.entries(CUE_NAMES).map(([id,name]) => {
      const [a,b] = summary.filter(r=>r.cue === id);
      const action = a.revisit === true ? '<span class="flag">Revisit cue</span>' :
        `<span class="faint">${a.revisit === false ? 'Keep cue' : a.final + a.pending > 6 ? 'Check sample size' : a.final + ' of 6 agreed'}</span>`;
      return `<div class="comparison-row"><strong>${name}</strong>${cell(a)}${cell(b)}${action}</div>`;
    }).join('');
}
const avgOf = k => {
  const vals = surveys.map(s => s[k]).filter(v => typeof v === 'number');
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
};
const SRC_INFO = {
  all: { label: 'All', empty: 'No face answers yet.' },
  phase1: { label: 'Face Check', empty: 'No Phase 1 Face Check answers yet.' },
  replay: { label: 'After-Pitch', empty: 'No Phase 2 after-pitch replay answers yet.' },
};
const srcCount = k => answers.filter(a => k === 'all' || a.source === k).length;
function drawCounts() { document.querySelectorAll('[data-src]').forEach(b => { b.textContent = `${SRC_INFO[b.dataset.src].label} (${srcCount(b.dataset.src)})`; }); }

function drawMatrix() {
  const rows = answers.filter(a => src === 'all' || a.source === src);
  if (!rows.length) {
    $('matrix').innerHTML = `<tr><td class="faint">${SRC_INFO[src].empty}</td></tr>`;
    return;
  }
  let html = `<tr><th>Face shown</th>${COLS.map(([, t]) => `<th class="col-cue">${esc(t)}</th>`).join('')}<th class="num">Agreed clear</th></tr>`;
  for (const cue of Object.keys(CUE_NAMES)) {
    const r = rows.filter(a => a.cue === cue);
    html += `<tr><td><b>${CUE_NAMES[cue]}</b> <span class="faint">(${r.length})</span></td>`;
    for (const [id] of COLS) {
      const n = r.filter(a => a.choice === id).length;
      const share = r.length ? n / r.length : 0;
      const col = id === cue ? '31,122,85' : id === 'unsure' ? '158,103,16' : (id === 'other' || id === 'free') ? '104,114,133' : '196,59,49';
      const alpha = n ? (0.14 + share * 0.42).toFixed(2) : '0';
      html += `<td class="cell${id === cue ? ' intended' : ''}" style="background:rgba(${col},${alpha})">${n || ''}</td>`;
    }
    const coded = r.filter(a => a.code_final);
    const c = coded.filter(a => a.code_final === 'clear').length;
    html += `<td class="num"><b>${coded.length ? Math.round(c / coded.length * 100) + '% (' + c + '/' + coded.length + ')' : '–'}</b></td></tr>`;
  }
  $('matrix').innerHTML = html;
}
document.querySelectorAll('[data-src]').forEach(b => b.onclick = () => {
  src = b.dataset.src;
  document.querySelectorAll('[data-src]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  drawMatrix();
});


function drawSurveys() {
  if (surveys.length) {
    const bars = [
      ['SUS', avgOf('sus_score'), 100, '#1f7a55', v => Math.round(v)],
      ['Friendly', avgOf('likeability'), 5, '#1f7a65', v => `${v.toFixed(1)}/5`],
      ['Smart', avgOf('intelligence'), 5, '#315c9a', v => `${v.toFixed(1)}/5`],
      ['Clear turns', avgOf('turn_when'), 5, '#6949a8', v => `${v.toFixed(1)}/5`],
    ].filter(([, v]) => v !== null);
    if (bars.length) {
      const box = $('scores-overview');
      box.classList.remove('hidden');
      box.innerHTML = bars.map(([label, v, max, col, fmtFn]) => `
        <div class="score-bar-card">
          <div class="sbc-top"><span>${label}</span><b>${fmtFn(v)}</b></div>
          <div class="sbc-track"><i style="width:${Math.round((v / max) * 100)}%;background:${col}"></i></div>
        </div>`).join('');
    }

    const tagCounts = {};
    for (const s of surveys) for (const id of (s.feel_tags || [])) tagCounts[id] = (tagCounts[id] || 0) + 1;
    const tagEntries = Object.entries(tagCounts).sort((a, b) => b[1] - a[1]);
    $('tag-summary').innerHTML = tagEntries.map(([id, n]) =>
      `<span class="tag-stat">${esc(TAG_LABELS[id] || id)} <b>${n}</b></span>`
    ).join('');

    const hasGodspeed = surveys.some(s => typeof s.likeability === 'number');
    const keys = [
      ['sus_score', 'SUS'],
      ...(hasGodspeed ? [['likeability', 'Friendly'], ['intelligence', 'Smart']] : []),
      ['turn_who', 'Who talked'],
      ['turn_when', 'When to talk'],
      ['faces_noticed', 'Noticed faces'],
    ];
    const avgStr = k => { const v = avgOf(k); return v !== null ? v.toFixed(1) : '–'; };
    const formatNotes = s => {
      const parts = [];
      if (Array.isArray(s.feel_tags) && s.feel_tags.length) {
        parts.push(s.feel_tags.map(t => `<span class="mini-pill">${esc(TAG_LABELS[t] || t)}</span>`).join(' '));
      }
      const texts = [s.comment, s.turn_clear, s.turn_awkward, s.feel, s.confused].filter(Boolean);
      for (const t of texts) parts.push(esc(t));
      return parts.join('<br>') || '<span class="faint">–</span>';
    };
    $('survey').innerHTML = `<tr><th>Participant</th>${keys.map(([, l]) => `<th class="num">${l}</th>`).join('')}<th>Tags &amp; notes</th></tr>` +
      surveys.map(s => `<tr class="${focusPid && s.participant === focusPid ? 'focus-row' : ''}"><td><b>${esc(s.participant)}</b></td>${keys.map(([k]) => `<td class="num">${esc(s[k] ?? '–')}</td>`).join('')}<td>${formatNotes(s)}</td></tr>`).join('') +
      `<tr><td><b>Mean</b></td>${keys.map(([k]) => `<td class="num"><b>${avgStr(k)}</b></td>`).join('')}<td></td></tr>`;
  } else {
    $('survey').innerHTML = '<tr><td class="faint">No survey answers yet.</td></tr>';
  }



  $('interviews').innerHTML = surveys.map(s => `<details ${s.participant === focusPid ? 'open' : ''}>
    <summary>${esc(s.participant)} · ${s.interview?.filter(Boolean).length || 0} of 4 answered</summary>
    ${INTERVIEW.map((q,i) => `<p><b>${esc(q)}</b><br>${esc(s.interview?.[i] || 'No response')}</p>`).join('')}
  </details>`).join('') || '<p class="muted">No interview answers yet.</p>';
}
function drawWords() {
  const worded = answers.filter(a => a.own_words || a.choice === 'other' || a.choice === 'free' || a.did);
  $('words').innerHTML = worded.length
    ? `<tr><th>Who</th><th>Face</th><th>Picked</th><th>Own words</th></tr>` +
      worded.map(a => `<tr class="${focusPid && a.participant === focusPid ? 'focus-row' : ''}"><td><b>${esc(a.participant)}</b><br><span class="faint">${INVESTOR_INFO[a.investor]?.name || ''}</span></td><td>${esc(CUE_NAMES[a.cue] || a.cue)}</td>
        <td>${a.choice === 'free' ? '<span class="mini-pill">Own words</span>' : a.choice === 'other' ? `Other: ${esc(a.choice_text)}` : esc(a.choice_text)}</td><td>${esc([a.own_words, a.did].filter(Boolean).join(' — '))}</td></tr>`).join('')
    : '<tr><td class="faint">No written notes yet.</td></tr>';

}

function changeView(name) {
  view = $(name) && document.querySelector('[data-view="' + CSS.escape(name) + '"]') ? name : 'overview';
  for (const b of document.querySelectorAll('[data-view]')) $(b.dataset.view).hidden = b.dataset.view !== view;
  pressed('[data-view]', 'view', view);
  history.replaceState(null, '', '#' + view);
}

function nextIndex() {
  const pos = answers.findIndex(a => !a['code_' + role] && (role !== 'final' || (a.code_A && a.code_B)));
  return Math.max(0, pos);
}
function drawReview() {
  pressed('[data-role]', 'role', role);
  const a = answers[index];
  const final = role === 'final';
  $('guidance').textContent = final ? 'Once both researchers have coded an answer, discuss differences and save one agreed code.' :
    'Work independently. Save one judgment per answer. The other researcher’s choices stay hidden until you agree together.';
  if (!a || mode === 'legacy') {
    $('review-body').textContent = mode === 'legacy' ? 'Older data is read-only.' : 'Complete a Face Check or replay to begin coding.';
    return;
  }
  const both = a.code_A && a.code_B;
  const previous = a['code_' + role];
  const name = investor(a.investor);
  const meaning = MEANINGS.find(x => x.id === a.cue)?.text;
  const pending = final && !both;
  const picked = !a.own_words || (final && a.choice !== 'free' && a.choice !== 'other');
  const cause = final && a.source === 'replay';
  const origin = a.cue_source === 'scripted' ? 'Listening nod' : a.cue_source === 'model' ? 'AI reaction' : '';
  const count = answers.filter(x => x['code_' + role]).length;
  $('review-body').innerHTML = `
    <header class="row"><button id="prev" class="sm" ${index ? '' : 'disabled'} aria-label="Previous answer">←</button>
    <select id="jump" aria-label="Choose answer">${answers.map((x,i) => `<option value="${i}" ${index === i ? 'selected' : ''}>${i+1} · ${esc(x.participant)} · ${esc(CUE_NAMES[x.cue])}${x['code_'+role] ? ' ✓' : ''}</option>`).join('')}</select>
    <button id="next" class="sm" ${index+1 < answers.length ? '' : 'disabled'} aria-label="Next answer">→</button>
    <span class="spacer"></span><span class="muted">${count} of ${answers.length} saved</span></header>
    <p><b>${esc(a.participant)} · ${sources[a.source]}</b> · ${esc(name)} · ${esc(CUE_NAMES[a.cue])} ${origin ? '· ' + origin : ''}</p>
    ${a.question ? `<p>${esc(investor(a.asker))} asked “${esc(a.question)}”</p>` : ''}
    <p class="muted">Founder said “${esc(a.line)}”</p>
    <p>Intended meaning <b>“${esc(meaning)}”</b></p>
    <blockquote>${a.own_words ? '“' + esc(a.own_words) + '”' : esc(a.choice_text)}</blockquote>
    <p class="muted">${picked ? (a.own_words ? 'Also chose “' + esc(a.choice_text) + '”' : 'Chose from the list') : 'In their own words'}</p>
    ${final && both ? `<p class="notice">Researcher A · <b>${codes[a.code_A]}</b> &nbsp; Researcher B · <b>${codes[a.code_B]}</b></p>` : ''}
    ${pending ? '<p class="notice">Waiting for both researchers to save their judgments.</p>' : `
    <form id="rate">
      <fieldset ${previous ? 'disabled' : ''}><legend>${final ? 'Agreed interpretation' : 'Your interpretation'}</legend>
        <div class="choices">${Object.entries(codes).map(([v,label],i)=>`<label><input required name="code" type="radio" value="${v}" ${both && previous === v ? 'checked' : ''}><b>${label}</b>
          <small>${['Same or similar meaning','Unsure or several meanings','A different meaning'][i]}</small></label>`).join('')}</div>
        ${cause ? `<label class="field" id="cause-field" hidden>Why was it unclear or misleading?
        <select id="cause"><option value="">Choose a reason</option><option value="cue">Hard to read the expression</option>
          <option value="selection">${a.cue_source === 'scripted' ? 'Listening nod came at the wrong time' : 'AI chose a reaction that did not fit'}</option>
          <option value="unsure">Cannot tell</option></select></label>` : ''}
      </fieldset>
      <footer class="row">${previous ? '<b>Saved ✓</b>' : '<button type="submit" class="primary">' + (final ? 'Save agreed code' : 'Save as researcher ' + role) + '</button>'}
        ${answers.some(x => !x['code_'+role] && (!final || x.code_A && x.code_B)) ? '<button type="button" class="ghost sm" id="pending">Find next open answer</button>' : ''}</footer>
    </form>`}`;
  function move(i) { index = i; $('code-status').textContent = ''; drawReview(); }
  $('prev').onclick = () => move(index-1);
  $('next').onclick = () => move(index+1);
  $('jump').onchange = e => move(+e.target.value);
  if (pending) return;
  if ($('pending')) $('pending').onclick = () => move(nextIndex());
  const form = $('rate');
  if (cause) {
    $('cause').value = a.misread_cause || '';
    form.onchange = () => {
      const needed = !!form.elements.code.value && form.elements.code.value !== 'clear';
      $('cause-field').hidden = !needed;
      $('cause').required = needed;
    };
    form.onchange();
  }
  form.onsubmit = async e => {
    e.preventDefault();
    if (previous || saving) return;
    const code = form.elements.code.value;
    const event = { type:'coding', run_id:a.run_id, answer_id:a.answer_id, coder:role, code,
      misread_cause: cause && code !== 'clear' ? $('cause').value : '' };
    await save(a.participant, event, 'code-status', saved => {
      a['code_' + saved.coder] = saved.code;
      if (saved.coder === 'final') a.misread_cause = saved.misread_cause;
      index = nextIndex();
      drawReview(); drawOverview(); drawMatrix(); bindExports();
    });
  };
}

let retryRecord;
async function save(participant, event, target, onSaved) {
  if (saving || mode === 'legacy') return;
  saving = true;
  const status = $(target);
  status.classList.remove('error');
  status.textContent = 'Saving…';
  const controls = document.querySelectorAll('button:enabled, select:enabled, input:enabled, textarea:enabled');
  controls.forEach(x => x.disabled = true);
  try {
    const key = JSON.stringify([participant, mode, event]);
    if (retryRecord?.key !== key) retryRecord = { key, id: crypto.randomUUID() };
    const response = await fetch('/api/research', { method:'POST', headers:{ 'Content-Type':'application/json' },
      body: JSON.stringify({ participant, mode, event: { ...event, event_id:retryRecord.id } }),
      signal:AbortSignal.timeout(8000) });
    const saved = await response.json();
    if (!response.ok || saved?.event_id !== retryRecord.id || saved.type !== event.type) throw new Error('Unconfirmed save');
    retryRecord = null;
    onSaved(saved);
    status.textContent = 'Saved for ' + participant + ' · ' + clock(time(saved));
  } catch {
    status.textContent = 'Save not confirmed. Check your connection and try again, or refresh to check for another entry.';
    status.classList.add('error');
  } finally {
    controls.forEach(x => x.disabled = false);
    saving = false;
  }
}

function drawNotes() {
  $('notes').innerHTML = active.notes.slice().reverse().map(e => `<article>
    <b>${esc(categories[e.category] || 'Other')}</b> · ${clock(time(e))}
    <p>${esc(e.note)}</p>${e.recovery ? '<span class="muted">Then · ' + esc(e.recovery) + '</span>' : ''}</article>`).join('')
    || '<p class="muted">No observations yet.</p>';
}

function drawSession() {
  $('runs').innerHTML = runs.map((r,i) =>
    `<option value="${i}" ${r === active ? 'selected' : ''}>${esc(r.pid)} · ${r.face ? 'Face Check' : 'Pitch'} ${r.attempt} · ${clock(r.start)} · ${r.complete ? 'Complete' : 'Incomplete'}</option>`).join('');
  $('runs').disabled = !runs.length;
  if (!active) $('runs').selectedIndex = -1;
  $('session-body').hidden = !active;
  $('monitor').textContent = active ? '' : observing ? 'Waiting for ' + focusPid + ' to start…' : 'No sessions yet.';
  if (!active) return;
  $('note-heading').textContent = 'Add an observation for ' + active.pid;
  $('observe').hidden = mode === 'legacy';
  drawNotes();
  const events = active.events;
  const count = t => events.filter(e => e.type === t).length;
  const typed = events.filter(e => e.type === 'qa_cues' && e.typed).length;
  const neutral = events.reduce((n,e) => n + (e.fallbacks || []).length, 0);
  $('breakdown-summary').textContent = `${count('qa_misheard')} misheard · ${count('qa_input_issue')} input issues · ${typed} typed · ${neutral} neutral fallbacks`;
  $('issues').innerHTML = active.issues.length ?
    '<tr><th>Time</th><th>What happened</th><th>Details</th><th>Next</th></tr>' +
    active.issues.map(e=>`<tr><td>${clock(e.t)}</td><td>${esc(e.what)}</td><td>${esc(e.detail?.replaceAll('_',' '))}</td><td>${esc(e.recovery)}</td></tr>`).join('')
    : '<tr><td>No breakdowns logged.</td></tr>';
  $('delays').innerHTML = active.delays.length ?
    '<tr><th>Shown at</th><th>Stage</th><th>Investor</th><th>Reaction</th><th>Delay</th><th>Words</th></tr>' +
    active.delays.map(t => `<tr><td>${clock(t.shown_at)}</td><td>${t.phase === 'qa' ? (t.typed ? 'Typed' : 'Q&A') : 'Pitch'}</td>
    <td>${esc(investor(t.investor))}</td><td>${esc(CUE_NAMES[t.cue])} · ${t.source === 'scripted' ? 'Scripted' : 'AI'}</td>
    <td>${seconds(t.delay_ms)}</td><td>${esc(t.line)}</td></tr>`).join('') : '<tr><td>No reaction timings logged.</td></tr>';
}

$('observe').onsubmit = async e => {
  e.preventDefault();
  const note = $('note').value.trim();
  if (!note) { $('note').focus(); return; }
  const action = { type:'observer_note', run_id:active.id, category:$('category').value, note, recovery:$('recovery').value.trim() };
  await save(active.pid, action, 'note-status', saved => {
    active.notes.push(saved);
    $('note').value = $('recovery').value = '';
    drawNotes(); drawOverview(); bindExports();
  });
};
const unsaved = () => $('note').value.trim() || $('recovery').value.trim();
$('runs').onchange = e => {
  if (unsaved() && !confirm('Discard this unsaved observation?')) {
    e.target.value = runs.indexOf(active);
    return;
  }
  $('note').value = $('recovery').value = $('note-status').textContent = '';
  active = runs[+e.target.value];
  drawSession();
};
window.addEventListener('beforeunload', e => { if (unsaved() || saving) e.preventDefault(); });

function bindExports() {
  const exportRows = (id, filename, data) => {
    const button = $('csv-' + id);
    button.disabled = !data.length;
    button.onclick = () => { downloadCSV(mode + '_' + filename + '.csv', data); $('exports').open = false; };
  };
  // Do not leak either judgment through CSV while the other is still missing.
  exportRows('cues', 'cue_answers', answers.map(a => a.code_A && a.code_B ? a : { ...a, code_A:'', code_B:'' }));
  exportRows('survey', 'questionnaire', surveys.map(({ type, t, t_rel_ms, server_time, interview, ...r }) => ({
    ...r, ...Object.fromEntries(INTERVIEW.map((q,i) => ['interview_'+(i+1), interview?.[i] || ''])),
  })));
  exportRows('events', 'reaction_timing', runs.flatMap(r => r.delays));
  exportRows('observations', 'observer_notes', runs.flatMap(r => r.notes.map(e => ({ ...fields(r), t:time(e),
    category:e.category, note:e.note, recovery:e.recovery }))));
  exportRows('breakdowns', 'breakdowns', runs.flatMap(r => r.issues));
  exportRows('summary', 'cue_comparison', comparison());
}

async function load() {
  try {
    const status = await api('/api/status');
    if (status.records_version !== 2) {
      $('load-status').textContent = 'Restart the local server to load separated study and practice results.';
      return;
    }
    mode = ['study','practice','legacy'].includes(params().get('mode')) ? params().get('mode') : status.fake ? 'practice' : 'study';
    $('dataset').value = mode;
    $('dataset').disabled = false;
    const ids = await api('/api/logs?mode=' + mode);
    const logs = await Promise.all(ids.map(async pid =>
      groupRuns(pid, await api('/api/log/' + encodeURIComponent(pid) + '?mode=' + mode))));
    runs = logs.flat().sort((a,b) => a.start - b.start);
    active = runs.findLast(r=>r.pid === focusPid) || (observing ? null : runs.at(-1));
    collect();
    index = nextIndex();
    drawOverview(); drawCounts(); drawMatrix(); drawWords(); drawSurveys(); drawSession(); drawReview();
    bindExports();
    changeView(view);
    $('load-status').className = '';
    $('load-status').textContent = mode === 'legacy' ? 'Older sessions have no verified study mode. Shown separately for reference only.' : '';
    $('workspace').hidden = false;
    if (observing && !active && mode !== 'legacy') {
      setTimeout(() => { if (!active && view === 'sessions' && !saving) load(); }, 3000);
    }
  } catch (e) {
    console.error(e);
    $('load-status').textContent = 'Could not load every session. Check the server and refresh to retry.';
    $('load-status').className = 'notice error';
  }
}
$('refresh').onclick = () => location.reload();
$('dataset').onchange = e => {
  const url = new URL(location.href);
  url.searchParams.set('mode', e.target.value);
  e.target.value = mode;
  location.href = url.href;
};
$('review').onclick = () => {
  if (answers.every(a => a.code_final)) role = 'final';
  index = nextIndex();
  drawReview();
  changeView('coding');
};
document.querySelectorAll('[data-view]').forEach(b=>b.onclick = () => changeView(b.dataset.view));
document.querySelectorAll('[data-role]').forEach(b=>b.onclick = () => {
  role = b.dataset.role;
  index = nextIndex();
  $('code-status').textContent = '';
  drawReview();
});
document.addEventListener('click', e => { if (!$('exports').contains(e.target)) $('exports').open = false; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('exports').open = false; });
renderTopbar('results.html');
load();
