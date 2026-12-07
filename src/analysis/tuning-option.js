// WHICH TUNING RULES THE PAGE'S COLOURS USE (note-verdict.js), kept in the browser like aligner-option.js and read
// defensively: a stored choice this build does not know, or no storage, gives the default.
//   today     the gate as wave 3 shipped it
//   a2        + a press whose place is a guess but plays into a sound of the printed pitch is judged (wave 4 gaps, rule A2)
//   cents     + a note the gate refuses only for being short, or for being heard shorter than written, is measured again on its
//             own audio (note-pitch.js noteCents) and coloured when that reading's own +- is small (note-verdict.js CENTS)
//   cents+a2  both
// The default is flipped only on the unseen half of the design data (~/data/sync-bench/wave4/tunewire/REPORT.md).

import { NEAR_S } from './note-verdict.js';

const KEY = 'tuning';
export const TUNINGS = Object.freeze({
  today: Object.freeze({ a2: false, cents: false }),
  a2: Object.freeze({ a2: true, cents: false }),
  cents: Object.freeze({ a2: false, cents: true }),
  'cents+a2': Object.freeze({ a2: true, cents: true }),
  // + a guessed press within NEAR_S of the start of a sound of the printed pitch the pairing gave it is judged (notation only;
  // note-verdict.js nearAsSure, wave 6 keepcolour)
  'cents+near': Object.freeze({ a2: false, cents: true, near: NEAR_S }),
  // + the same, but a note judged that way is not coloured by the second opinion (note-verdict.js nearAsSure `second`)
  'cents+near2': Object.freeze({ a2: false, cents: true, near: NEAR_S, nearSecond: false }),
});
// THE DEFAULT: what a viewer who never chose gets (a stored 'today', 'a2' or 'cents+a2' still gets exactly that).
// 'cents' since wave 4 (~/data/sync-bench/wave4/tunewire/REPORT.md), urmp design, the half of the pieces the +- was NOT fitted on
// (odd, disputed truths out, tools/tuning-wire-bench.mjs + tuning-wire-report.mjs), the app's own click route 'old':
//   coloured 46.2 -> 55.4 % of the notes, |p90| of the coloured 1.9 -> 2.0 c, 97.5 % inside their own +-, wrong-way colours 0 -> 0
//   (path with jumps+a: 31.5 -> 37.9 %, |p90| 1.8 -> 1.8, wrong-way 0 -> 0).
// NOT 'cents+a2': A2 adds 2 points on 'old' but a wrong-way colour on the path with jumps (0 -> 1 unseen, 1 -> 3 on all pieces).
export const DEFAULT_TUNING = 'cents';
const known = (id) => (Object.hasOwn(TUNINGS, id) ? id : DEFAULT_TUNING);

export function loadTuning(storage = globalThis.localStorage) {
  try {
    return known(storage?.getItem(KEY));
  } catch {
    return DEFAULT_TUNING;
  }
}

export function saveTuning(id, storage = globalThis.localStorage) {
  const value = known(id);
  try {
    storage?.setItem(KEY, value);
  } catch { /* survivable */ }
  return value;
}

// What the verdicts take as `tuning`: { a2, cents, audio, lazy, queue }, or null where the choice is 'today'. Where notes are
// measured again, `audio` holds the RECORDING, not a copy of it: each note reads only its own window (note-verdict.js readNote),
// and `lazy` + `queue` leave the first paint on today's verdicts while ui/tuning-refine.js measures the rest.
export function tuningFor(recording, id = loadTuning()) {
  const t = TUNINGS[known(id)];
  if (!t.a2 && !t.cents && !t.near) return null;
  const near = Number.isFinite(t.near) ? { near: t.near, ...(t.nearSecond === false ? { nearSecond: false } : {}) } : {};
  const readable = t.cents && typeof recording?.extract === 'function' && recording.duration > 0;
  if (!t.cents) return { a2: t.a2, cents: false, audio: null, ...near };
  return { a2: t.a2, cents: !!readable, audio: readable ? { recording, sampleRate: recording.sampleRate } : null, lazy: true, queue: [], ...near };
}
