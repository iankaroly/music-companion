// THE SECOND OPINION, OFF THE FIRST PAINT (tuning option 'cents'). The first paint shows today's verdicts and queues the notes
// the gate refused for a second reading (note-verdict.js centsMeasure, tuning.lazy). This measures the queue in slices of about
// `sliceMs` (idle time where the browser has it), then calls `repaint` once. A newer call for the same tuning cancels the older
// one, and `alive()` turning false (the page was left) ends it without measuring more.
const idle = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => fn(), { timeout: 250 }) : setTimeout(fn, 0));

export function refineTuning(tuning, repaint, { alive = () => true, sliceMs = 8, schedule = idle, now = () => performance.now() } = {}) {
  tuning?.cancel?.();
  const queue = tuning?.queue;
  if (!tuning?.lazy || !Array.isArray(queue) || !queue.length) return () => {};
  const seen = new Set();
  const work = queue.splice(0).filter((w) => !seen.has(w.key) && seen.add(w.key));
  let cancelled = false;
  let at = 0;
  const cancel = () => { cancelled = true; if (tuning.cancel === cancel) tuning.cancel = null; };
  tuning.cancel = cancel;
  const slice = () => {
    if (cancelled) return;
    if (!alive()) { cancel(); return; }
    const until = now() + sliceMs;
    do { work[at++].run(); } while (at < work.length && now() < until);
    if (at < work.length) { schedule(slice); return; }
    cancel();
    repaint();
  };
  schedule(slice);
  return cancel;
}
