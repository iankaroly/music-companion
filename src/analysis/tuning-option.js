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
// THE DEFAULT: what a viewer who never chose gets (a stored 'today', 'a2', 'cents', 'cents+a2' or 'cents+near' still gets exactly that).
// 'cents' from wave 4 until 2026-12-07 (~/data/sync-bench/wave4/tunewire/REPORT.md), urmp design, the half of the pieces the +- was NOT fitted on
// (odd, disputed truths out, tools/tuning-wire-bench.mjs + tuning-wire-report.mjs), the app's own click route 'old':
//   coloured 46.2 -> 55.4 % of the notes, |p90| of the coloured 1.9 -> 2.0 c, 97.5 % inside their own +-, wrong-way colours 0 -> 0
//   (path with jumps+a: 31.5 -> 37.9 %, |p90| 1.8 -> 1.8, wrong-way 0 -> 0).
// NOT 'cents+a2': A2 adds 2 points on 'old' but a wrong-way colour on the path with jumps (0 -> 1 unseen, 1 -> 3 on all pieces).
// DEFAULT since 2026-12-07 (wave 6 keepcolour, LEAD'S CALL with the owner asleep, flagged to him): tuning 'cents+near2' with
// PATH_LISTEN 'a4off' (aligner-option.js). Known-detune bench (tools/detune-bench.mjs), CHECK half (urmp 04 06 10 13 17 21 23 28 30 32 43 + MusicNet 2218/2220/2222,
// run once), jumps+attack+repeats: share of shifted coloured notes that lose their colour 34.8 -> 17.8 % against a pre-written bar of
// 17.4 % = clause 1 MISSED by 0.4 points (a +-1 c shift alone loses 13.5 % on the fit half: the clause mostly measures the shifter);
// coloured as recorded 29.3 -> 38.2 %, sign right 99.5 -> 99.5 %, wrong-way 1 -> 1, err p90 1.44 -> 1.46 c; route old 17.4 -> 17.2 % lost.
// Notation @100 / RIGHT0 unchanged (free-bench design: MusicNet 86.1 / 77.7 identical; urmp at its own A 97.5 -> 97.6 / 90.1 -> 90.6).
// ~/data/sync-bench/wave6/keepcolour/REPORT.md FINAL-2.
export const DEFAULT_TUNING = 'cents+near2';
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

// THE ESTIMATES (cents-estimate.js, wave 9 tuning): beside a grey note, what its tuning probably was with a calibrated +-, in a look
// of its own (never the solid colour). A choice of its own, kept apart from the rules above, because it changes none of them.
// OFF: whether to show it is the owner's call (~/data/sync-bench/wave9/tuning/REPORT.md, before/after picture beside it).
export const DEFAULT_ESTIMATES = false;
const ESTIMATES_KEY = 'tuning-estimates';
export function loadEstimates(storage = globalThis.localStorage) {
  try {
    const kept = storage?.getItem(ESTIMATES_KEY);
    return kept === 'on' ? true : kept === 'off' ? false : DEFAULT_ESTIMATES;
  } catch {
    return DEFAULT_ESTIMATES;
  }
}
export function saveEstimates(on, storage = globalThis.localStorage) {
  try {
    storage?.setItem(ESTIMATES_KEY, on ? 'on' : 'off');
  } catch { /* survivable */ }
  return !!on;
}

// What the verdicts take as `tuning`: { a2, cents, audio, lazy, queue }, or null where the choice is 'today'. Where notes are
// measured again, `audio` holds the RECORDING, not a copy of it: each note reads only its own window (note-verdict.js readNote),
// and `lazy` + `queue` leave the first paint on today's verdicts while ui/tuning-refine.js measures the rest.
export function tuningFor(recording, id = loadTuning(), estimates = loadEstimates()) {
  const t = TUNINGS[known(id)];
  if (!t.a2 && !t.cents && !t.near && !estimates) return null;
  const near = Number.isFinite(t.near) ? { near: t.near, ...(t.nearSecond === false ? { nearSecond: false } : {}) } : {};
  const readable = (t.cents || estimates) && typeof recording?.extract === 'function' && recording.duration > 0;
  if (!t.cents && !(estimates && readable)) return { a2: t.a2, cents: false, audio: null, ...near };
  return { a2: t.a2, cents: !!readable && t.cents, ...(estimates && readable ? { estimate: true } : {}), audio: readable ? { recording, sampleRate: recording.sampleRate } : null, lazy: true, queue: [], ...near };
}
