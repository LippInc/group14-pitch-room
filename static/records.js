// The launcher hands off readiness once, for one participant and one task.
// Copying the URL, using Back or changing the ID never carries consent forward.
const ticket = 'pitch-room-checks';

export function grantChecks(pid, page) {
  sessionStorage.setItem(ticket, JSON.stringify({ pid, page, time: Date.now() }));
}

export function takeChecks(page) {
  const grant = JSON.parse(sessionStorage.getItem(ticket) || 'null');
  sessionStorage.removeItem(ticket);
  return grant?.page === page && grant.pid === new URLSearchParams(location.search).get('p')
    && Date.now() - grant.time < 60000;
}

export const validPid = id => /^[A-Za-z0-9_-]{1,12}$/.test(id);

export function lastRun(events, type = 'session_start') {
  const start = events.findLast(e => e.type === type);
  return start ? events.filter(e => e.run_id === start.run_id) : [];
}

export async function savedRun(pid, type) {
  if (!validPid(pid)) throw Error('Enter a participant ID.');
  const r = await fetch('/api/log/' + encodeURIComponent(pid));
  if (r.status === 404) return [];
  if (!r.ok) throw Error('Could not load this session. Check the connection and try again.');
  return lastRun(await r.json(), type);
}

async function retrySave(detail) {
  const dialog = document.createElement('dialog');
  dialog.className = 'confirm-dialog';
  dialog.innerHTML = `<h2>Still saving your session</h2>
    <p role="alert"></p><p>Keep this page open. Ask the researcher for help if this keeps happening.</p>
    <button class="primary full" type="button">Try again</button>`;
  dialog.querySelector('p').textContent = detail;
  dialog.oncancel = e => e.preventDefault();
  document.body.append(dialog);
  dialog.showModal();
  await new Promise(resolve => { dialog.querySelector('button').onclick = resolve; });
  dialog.close();
  dialog.remove();
}

// Queue writes without slowing speech. Awaiting an answer or finish event
// also waits for every earlier event. Retries reuse the same event ID.
export function makeLogger(participant, recovered = null) {
  const t0 = Date.now();
  let runId = recovered?.run_id, mode = recovered?.mode;
  let queue = Promise.resolve();
  return (type, data = {}) => {
    if (type === 'session_start' || type === 'phase1_start') runId = crypto.randomUUID();
    const event = { ...data, type, t: Date.now(), t_rel_ms: Date.now() - t0,
      run_id: runId, event_id: crypto.randomUUID() };
    queue = queue.then(async () => {
      for (;;) {
        let detail = 'The server hasn’t confirmed this save yet.';
        try {
          if (!mode) {
            const status = await fetch('/api/status', { signal: AbortSignal.timeout(6000) });
            const info = await status.json();
            if (!status.ok || info.records_version !== 2) throw Error('Server unavailable');
            mode = info.fake ? 'practice' : 'study';
          }
          const r = await fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ participant, mode, event }), signal: AbortSignal.timeout(8000) });
          const saved = await r.json();
          if (r.ok && saved.ok && saved.event_id === event.event_id) return event;
          if (typeof saved.detail === 'string') detail = saved.detail;
        } catch { /* Retry only with the same participant, mode and event ID. */ }
        await retrySave(detail);
      }
    });
    return queue;
  };
}
