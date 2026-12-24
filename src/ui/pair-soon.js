// A LONG PIECE IS PAIRED WITHOUT HOLDING UP THE HAND.
//
// A take is judged against its pages where it is asked for, on the main thread, and that is as it was. Over the size that is
// traced in one table (scan-match.js `maxCells`) the option `long` takes it on, and that is a matter of many seconds: so it is
// asked in a worker, and whoever asked draws the page without rings and asks again when the answer is in. The review and the
// reader pair the same take with the same page, so the answer is kept and shared. Two are kept, one for each of them; a third
// question (a page more has been read, another take) stops the oldest if it is still being worked out.
import { sizeOfMatch } from '../analysis/scan-match.js';

const KEEP = 2;
const asked = []; // { key, found: undefined until it is in, soon, stop }, the newest last

const headFor = ({ page, staff, step, midi, matchMidi, clef, key }) => ({ page, staff, step, midi, matchMidi, clef, key });
const noteFor = ({ midi, start, end, chord }) => ({ midi, start, end, chord });

function inWorker(question) {
  const worker = new Worker(new URL('../analysis/scan-match-worker.js', import.meta.url), { type: 'module' });
  let stop;
  const answer = new Promise((resolve, reject) => {
    const done = (how, what) => { worker.terminate(); how(what); };
    worker.onmessage = ({ data }) => (data?.error ? done(reject, new Error(data.error)) : done(resolve, data.found));
    worker.onerror = (err) => done(reject, new Error(String(err?.message ?? 'worker failed')));
    stop = () => done(reject, new Error('stopped'));
    worker.postMessage(question);
  });
  return { answer, stop };
}

// The take has gone off the screen: nobody waits for an answer, and it is asked afresh if somebody does again.
export function stopAhead() {
  for (const a of asked.splice(0)) if (a.found === undefined) a.stop();
}

/**
 * @returns {{ options: object, soon: Promise<void>|null }} `soon` null: pair it now, with these options (they carry `found`,
 *   the answer, where a worker has already given it). Else the answer is being worked out: ask again when `soon` settles.
 *   A worker that fails answers null, which pairNotes takes as it always took a piece too long to ask.
 */
export function matchAhead(heads, played, options, ask = typeof Worker === 'function' ? inWorker : null) {
  const now = { options, soon: null };
  if (!options?.long || !String(options.match).startsWith('path') || !ask) return now;
  const size = sizeOfMatch(heads.length, played.filter((n) => Number.isFinite(n?.midi) && !n.chord).length, options);
  if (!size.over || !size.asked) return now;
  const question = { heads: heads.map(headFor), played: played.map(noteFor), options: { ...options, loops: options.match === 'path+loops' } };
  const key = JSON.stringify(question);
  let mine = asked.find((a) => a.key === key);
  if (!mine) {
    let answer = Promise.resolve(null); let stop = () => {};
    try { ({ answer, stop } = ask(question)); } catch { /* no worker to be had: as one that fails */ }
    mine = { key, found: undefined, stop, soon: null };
    mine.soon = answer.catch(() => null).then((found) => { mine.found = found ?? null; });
    asked.push(mine);
    if (asked.length > KEEP) asked.shift().stop();
  }
  return mine.found === undefined ? { options, soon: mine.soon } : { options: { ...options, found: mine.found }, soon: null };
}
