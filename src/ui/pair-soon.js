// A HEAVY PAIRING DOES NOT HOLD UP THE HAND.
//
// A small take is judged against its pages where it is asked for, on the main thread. A big one is seconds of work (BWV 1003
// mov 2, 9 minutes on 5 pages: 4 s on a laptop, several times that on a phone), and one over the size that is traced in one
// table (scan-match.js `maxCells`, only with the option `long`) is up to minutes. Those are asked in a worker: whoever asked
// draws the page without rings and asks again when the answer is in. The answer is the same to the last bit, it is the same
// function.
//
// The review and the reader pair the same take with the same page, so a question is asked once and its answer shared. Each of
// them (`who`) has one question at a time: a new one (a page more has been read, another A) lets go of the last, and a
// question nobody waits for is stopped.
import { sizeOfMatch } from '../analysis/scan-match.js';

// From this many cells on a worker is asked (`ahead` in the pairing's options says otherwise; Infinity: only over `maxCells`).
// ON since wave 9. MEASURED: 5,024 dev pairs under `maxCells` asked this way, all the same to the byte as the code before; the
// longest main-thread task on BWV 1003 mov 2 13.3 s -> 0.23 s, its rings after 13.8 -> 3.5 s (laptop, shared); 10e6 is some
// 0.7 s of work there (~/data/sync-bench/wave9/longpiece/REPORT.md, round 2).
export const AHEAD = 10e6;
const KEEP = 2; // answers kept that nobody holds
const BEGIN_MS = 15000; // a worker that has not said it began by then is not going to
const longest = (cells) => 60000 + cells * 2e-3; // ... nor to answer: over ten times what a laptop takes

const asked = []; // { key, who: Set, how: null until it settles, found, soon, stop }, the newest last

const headFor = ({ page, staff, step, midi, matchMidi, clef, key, named }) => ({ page, staff, step, midi, matchMidi, clef, key, named });
const noteFor = ({ midi, start, end, chord }) => ({ midi, start, end, chord });
/** What a worker is asked: all that matchTake reads of a head, of a note and of the options, and nothing else. */
export const questionOf = (heads, played, options) => ({
  heads: heads.map(headFor), played: played.map(noteFor), options: { ...options, loops: options.match === 'path+loops' },
});

function inWorker(question, cells) {
  const worker = new Worker(new URL('../analysis/scan-match-worker.js', import.meta.url), { type: 'module' });
  let stop; let timer;
  const answer = new Promise((resolve, reject) => {
    const done = (how, what) => { clearTimeout(timer); worker.terminate(); how(what); };
    const within = (ms) => { clearTimeout(timer); timer = setTimeout(() => done(reject, new Error('no answer')), ms); };
    worker.onmessage = ({ data }) => {
      if (data?.begun) within(longest(cells));
      else if (data?.error) done(reject, new Error(data.error));
      else done(resolve, data.found);
    };
    worker.onerror = (err) => done(reject, new Error(String(err?.message ?? 'worker failed')));
    stop = () => done(reject, new Error('stopped'));
    within(BEGIN_MS);
    worker.postMessage(question);
  });
  return { answer, stop };
}

function letGo(a, who) {
  a.who.delete(who);
  if (a.who.size || a.how) return;
  asked.splice(asked.indexOf(a), 1);
  a.how = 'stopped';
  a.stop();
}

/** `who` waits for nothing any more; without `who`, nobody does (a take is being recorded: the processor is the recorder's). */
export function stopAhead(who = null) {
  for (const a of [...asked]) for (const w of who ? [who] : [...a.who]) if (a.who.has(w)) letGo(a, w);
}

/** What failed is asked again at the next asking. */
export function retryAhead() {
  for (const a of asked.filter((x) => x.how === 'failed')) asked.splice(asked.indexOf(a), 1);
}

/**
 * @returns {{ options: object, soon: Promise<'in'|'failed'|'stopped'>|null, failed?: boolean, over?: boolean }} `soon` null:
 *   pair it now, with these options (they carry `found`, the answer, where a worker has given it). Else the answer is being
 *   worked out: ask again when `soon` settles, unless it says 'stopped'. Where the worker fails, a piece that fits (not
 *   `over`) is paired here and now as it always was; one that does not is `failed`: say so, and `retryAhead` to try again.
 */
export function matchAhead(heads, played, options, who = 'review', ask = typeof Worker === 'function' ? inWorker : null) {
  const now = { options, soon: null };
  const size = ask && String(options?.match).startsWith('path')
    ? sizeOfMatch(heads.length, played.filter((n) => Number.isFinite(n?.midi) && !n.chord).length, options) : null;
  // a part that may be the player's own is asked in up to four keys (scan-match.js `transpose`): that much more work
  // ... and a take that is refused is asked again on the named heads (`named`): measured half as much again (wave 10 review)
  const work = size ? size.cells * (options.transpose ? 4 : 1) * (options.named ? 1.5 : 1) : 0;
  if (!size?.asked || !(size.over || work > (options.ahead ?? AHEAD))) { stopAhead(who); return now; }
  const question = questionOf(heads, played, options);
  const key = JSON.stringify(question);
  let mine = asked.find((a) => a.key === key);
  for (const a of [...asked]) if (a !== mine && a.who.has(who)) letGo(a, who);
  if (!mine) {
    mine = { key, who: new Set(), how: null, found: null, stop: () => {}, soon: null };
    let answer;
    try { ({ answer, stop: mine.stop } = ask(question, size.cells)); } catch (err) { answer = Promise.reject(err); }
    mine.soon = answer.then((found) => { mine.found = found ?? null; mine.how = 'in'; }, () => { mine.how ??= 'failed'; }).then(() => mine.how);
    asked.push(mine);
    for (const a of asked.filter((x) => !x.who.size && x !== mine).slice(0, Math.max(0, asked.length - KEEP))) asked.splice(asked.indexOf(a), 1);
  }
  mine.who.add(who);
  if (!mine.how) return { options, soon: mine.soon, over: size.over };
  if (mine.how === 'in') return { options: { ...options, found: mine.found }, soon: null };
  return size.over ? { options: { ...options, found: null }, soon: null, failed: true } : now;
}
