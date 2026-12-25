// A PART THAT IS NOT PRINTED AT THE PITCH IT SOUNDS (wave 9 transpose; ~/data/sync-bench/wave9/transpose/REPORT.md).
//
// A clarinet, trumpet, sax or horn player reads a part in B flat, A, F or E flat: the page prints one pitch and the microphone
// hears another. Every one of 26 such parts of the generalisation set was refused as another piece of music. Here is which
// intervals a take may be moved by before it is asked of the page (scan-match.js matchTake `transpose`), and when.
//
// `by` is always WRITTEN MINUS SOUNDING in semitones, the way the tuner's own control has it (index.html #transpose: B flat +2)
// and the way the pairing's `octaveShift` has it: played + by = printed.
//
// Two ways in:
//   the player SET their instrument on the tuner: it is asked first, concert pitch second;
//   the family is winds or brass: the common ones (all four, or the three that are not set) are asked after that was refused, and
//   have to win by more (STRICT). With one set too: a doubler takes up the A clarinet and the tuner still says B flat.
// Strings, voice and keys with nothing set: not asked at all.
import { instrument } from './instruments.js';
import { loadPairing, pairingOptions } from './aligner-option.js';

// The octaves are those of instruments that exist, nearest first. B flat: +2 clarinet, trumpet, soprano sax; +14 tenor sax, bass
// clarinet, baritone in treble clef; +26 tuba in treble clef, contrabass clarinet; -10 piccolo trumpet. A: +3 clarinet, cornet;
// -9 piccolo trumpet. F: +7 horn, English horn; -5 F trumpet, old bass-clef horn; +19 F tuba in treble clef.
// E flat: +9 alto sax, tenor horn; +21 baritone sax, E flat tuba in treble clef; -3 E flat clarinet, E flat trumpet.
export const PARTS = Object.freeze([
  Object.freeze({ id: 'bflat', name: 'B flat', semis: 2, winds: [2, 14, 26], brass: [2, 14, 26, -10] }),
  Object.freeze({ id: 'a', name: 'A', semis: 3, winds: [3], brass: [3, -9] }),
  Object.freeze({ id: 'f', name: 'F', semis: 7, winds: [7], brass: [7, -5, 19] }),
  Object.freeze({ id: 'eflat', name: 'E flat', semis: 9, winds: [9, 21, -3], brass: [9, 21, -3] }),
]);
const every = (part) => [...new Set([...part.winds, ...part.brass])];

// What a part nobody said the player reads has to win by (scan-match.js MATCH: margin 3, floor 12).
export const STRICT = Object.freeze({ margin: 4.5, floor: 24 });

const TUNER = 'tunerSettings'; // main.js applyTunerSettings: [transpose, temperament, root]

/** The transposing instrument set on the tuner, written minus sounding (0..11); 0 where none is, or nothing can be read. */
export function tunerTransposition(storage = globalThis.localStorage) {
  try {
    const by = Number(JSON.parse(storage?.getItem(TUNER) ?? 'null')?.[0]);
    return PARTS.some((p) => p.semis === by) ? by : 0;
  } catch {
    return 0;
  }
}

/**
 * What the pairing is told (scan-match.js `transpose`), or null: today's behaviour, to the byte.
 * @param {{ family?: string|null, set?: number }} who  the player's family (instruments.js id) and the tuner's setting
 */
export function transposeFor({ family = null, set = 0 } = {}) {
  const own = PARTS.find((p) => p.semis === set);
  const wind = family === 'winds' || family === 'brass';
  const asked = (part, by) => ({ id: part.id, name: part.name, by: [...by] });
  if (!own && !wind) return null;
  const first = own ? asked(own, wind ? own[family] : every(own)) : null;
  return wind ? { set: first, common: PARTS.filter((p) => p !== own).map((p) => asked(p, p[family])), strict: { ...STRICT } } : { set: first, common: null };
}

export const playersTranspose = (storage = globalThis.localStorage) =>
  transposeFor({ family: instrument()?.id ?? null, set: tunerTransposition(storage) });

// ON OR OFF. A viewer may store 'on' or 'off' under this key; nothing stored: the default.
// ON since 2026-12-24, Ian's decision: 26 of 26 whole own parts placed (0 before), wrong pieces moved 0 of 104,861 cuts. It had missed
// one line of its rule: of the 16-note cuts of own parts that a looser version took, it takes 41 % (before: none at all).
export const SCAN_TRANSPOSE = true;
const CHOICE = 'scan-transpose';
const on = (storage) => {
  try {
    const kept = storage?.getItem(CHOICE);
    return kept === 'on' || kept === 'off' ? kept === 'on' : SCAN_TRANSPOSE;
  } catch {
    return SCAN_TRANSPOSE;
  }
};

// THE PLAYER'S UNDO, kept per score: this one is read at the pitch it is printed at, whatever the player plays.
const CONCERT = 'scan-concert:';
export function readAtConcert(scoreId, storage = globalThis.localStorage) {
  if (scoreId === null || scoreId === undefined) return false;
  try { return storage?.getItem(`${CONCERT}${scoreId}`) === 'yes'; } catch { return false; }
}
export function setReadAtConcert(scoreId, yes, storage = globalThis.localStorage) {
  if (scoreId === null || scoreId === undefined) return;
  try {
    if (yes) storage?.setItem(`${CONCERT}${scoreId}`, 'yes');
    else storage?.removeItem?.(`${CONCERT}${scoreId}`);
  } catch { /* survivable */ }
}

const offered = (storage) => (on(storage) ? playersTranspose(storage) : null);
/** The player undid it on this score, and taking that back would have it asked again. */
export const partUndone = (scoreId, storage = globalThis.localStorage) => readAtConcert(scoreId, storage) && !!offered(storage);

/** The pairing's options for a score: the stored pairing, and the player's own part where one is asked for. ONE answer for the
 *  review (scan-view.js) and the reader (reader.js), which each pair the take for themselves. */
export function scanPairingFor(scoreId = null, storage = globalThis.localStorage) {
  const options = pairingOptions(loadPairing(storage));
  const transpose = readAtConcert(scoreId, storage) ? null : offered(storage);
  return transpose ? { ...options, transpose } : options;
}
