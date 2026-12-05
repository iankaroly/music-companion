// WHICH TUNING RULES THE PAGE'S COLOURS USE (note-verdict.js), kept in the browser like aligner-option.js and read
// defensively: a stored choice this build does not know, or no storage, gives the default.
//   today     the gate as wave 3 shipped it
//   a2        + a press whose place is a guess but plays into a sound of the printed pitch is judged (wave 4 gaps, rule A2)
//   cents     + a note the gate refuses only for being short, or for being heard shorter than written, is measured again on its
//             own audio (note-pitch.js noteCents) and coloured when that reading's own +- is small (note-verdict.js CENTS)
//   cents+a2  both
// The default is flipped only on the unseen half of the design data (~/data/sync-bench/wave4/tunewire/REPORT.md).
import { samplesOf } from './aligner-option.js';

const KEY = 'tuning';
export const TUNINGS = Object.freeze({
  today: Object.freeze({ a2: false, cents: false }),
  a2: Object.freeze({ a2: true, cents: false }),
  cents: Object.freeze({ a2: false, cents: true }),
  'cents+a2': Object.freeze({ a2: true, cents: true }),
});
// THE DEFAULT: what a viewer who never chose gets. See the commit that sets it for the reason.
export const DEFAULT_TUNING = 'today';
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

// What the verdicts take as `tuning`: { a2, cents, audio }, or null where the choice is 'today'. The take's audio is read back
// (once per take, aligner-option.js samplesOf) only where the choice measures notes again.
export function tuningFor(recording, id = loadTuning()) {
  const t = TUNINGS[known(id)];
  if (!t.a2 && !t.cents) return null;
  let audio = null;
  if (t.cents && typeof recording?.extract === 'function') {
    const samples = samplesOf(recording);
    if (samples?.length) audio = { samples, sampleRate: recording.sampleRate };
  }
  return { a2: t.a2, cents: t.cents && !!audio, audio };
}
