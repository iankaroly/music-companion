// THE PAGE'S VERDICT ON EACH SOUND, for the review beside the page (report.js: the note tiles and the close-up;
// pitch-chart.js: the graph and the note inset).
//
// The page judges each printed note on the sound a press on it plays (analysis/note-verdict.js): in tune, sharp, flat,
// a different note, an octave out, a semitone question, or grey with a reason. The review used to colour the same
// sounds by their NEAREST semitone, so one note could be grey with a cross on the page and green in the graph under it
// (wave 3 tuning review, point 1). Now the page hands its verdicts here and the review reads them:
//   - no page (a free review, or a page that placed nothing): undefined, and the review colours as it always did;
//   - a page: a sound the page judged wears the page's verdict, and a sound the page did not judge is grey.
//
// Keyed by the sound's start (to the millisecond) and pitch, not by object: the scan review's played notes are copies
// of the take's (score.js analyseScanTake). Pure apart from the one module-level slot and its watchers.

import { midiToName } from '../analysis/note-utils.js';
import { intonationHue } from './chart-utils.js';
import { sayVerdict } from '../analysis/note-verdict.js';
import { sayEstimate } from '../analysis/cents-estimate.js';

export const JUDGED = Object.freeze(new Set(['good', 'sharp', 'flat']));

// The one mark for each kind of "not the printed note", the same on notation, a scanned page, the paper reader and the
// review. An octave is '8ve' everywhere (it used to be '8ve' on notation and a plain ✕ on a scan).
export const MARK = Object.freeze({ wrong: '✕', octave: '8ve', near: '?' });

let byStart = null;
let partBy = 0;   // written minus sounding where the page is the player's own transposed part (transposition.js), else 0
const watchers = new Set();
const keyOf = (t) => Math.round(t * 1000);

/**
 * Hand the page's verdicts to the review: a Map (or any iterable) of note-verdict.js judgeNote answers. Nothing, or a
 * page with no verdict on any sound, is "no page": the review goes back to colouring as it did.
 */
export function publishPageVerdicts(verdicts, { written = 0 } = {}) {
  const list = verdicts ? [...(typeof verdicts.values === 'function' ? verdicts.values() : verdicts)] : [];
  let next = null;
  for (const v of list) {
    const s = v?.sound;
    if (!s || !Number.isFinite(s.start)) continue;
    next ??= new Map();
    const k = keyOf(s.start);
    if (!next.has(k)) next.set(k, []);
    // the first verdict on a sound stands (score order): a later printed note sent to the same sound does not repaint it
    if (!next.get(k).some((e) => e.sound === s || e.midi === s.midi)) next.get(k).push({ sound: s, midi: s.midi, verdict: v });
  }
  byStart = next;
  partBy = next && Number.isFinite(written) ? written : 0;
  for (const fn of [...watchers]) {
    try { fn(); } catch { /* a watcher that throws does not stop the others */ }
  }
}

export function clearPageVerdicts() {
  if (byStart === null) return;
  publishPageVerdicts(null);
}

// THE NAMES BESIDE A TRANSPOSED PART ARE THE PAGE'S. A clarinet's C4 is printed D4: the ring says D4, so the tile, the graph and the
// close-up of the same sound say it too. With no such page both are the names they always were.
/** The name of a heard MIDI pitch, as the page beside it would print it. */
export const writtenName = (midi) => midiToName(midi + partBy);
/** The name of a heard note: its own (`name`) unless the page prints it at another pitch. */
export const shownName = (note, name = note?.name) => (partBy && Number.isFinite(note?.midi) ? writtenName(note.midi) : name);

/** Called after every publish. Returns the unsubscribe. */
export function watchPageVerdicts(fn) {
  watchers.add(fn);
  return () => watchers.delete(fn);
}

/** undefined: no page. null: a page, and it has no verdict on this sound. Else judgeNote's answer. */
export function pageVerdictOf(note) {
  if (!byStart) return undefined;
  if (!note || !Number.isFinite(note.start)) return null;
  const k = keyOf(note.start);
  const list = [...(byStart.get(k) ?? []), ...(byStart.get(k - 1) ?? []), ...(byStart.get(k + 1) ?? [])]
    .filter((e) => Math.abs(e.sound.start - note.start) < 1.5e-3);
  if (!list.length) return null;
  return (list.find((e) => e.sound === note) ?? list.find((e) => e.midi === note.midi)
    ?? (list.length === 1 ? list[0] : null))?.verdict ?? null;
}

/**
 * The colour token of one MOMENT of a sound, `cents` measured against the sound's own note (pitch-chart.js trace,
 * report.js cursor box): 'good' | 'sharp' | 'flat' as before where there is no page, and on a page only inside a sound
 * the page coloured; 'none' (grey) everywhere else. A judged sound is the printed pitch, so its own note IS the printed
 * note and the cents are the page's cents.
 */
export function momentHue(note, cents) {
  const v = pageVerdictOf(note);
  if (v === undefined) return intonationHue(cents);
  return v && JUDGED.has(v.kind) ? intonationHue(cents) : 'none';
}

/** The colour token of a whole sound: the page's own word where it judged it, grey where it did not. */
export function noteHue(note) {
  const v = pageVerdictOf(note);
  if (v === undefined) return intonationHue(note?.cents);
  return v && JUDGED.has(v.kind) ? v.kind : 'none';
}

/** The mark the page puts on this sound's note ('✕', '8ve', '?'), or null. */
export function noteMark(note) {
  const v = pageVerdictOf(note);
  return v ? MARK[v.kind] ?? null : null;
}

/**
 * What the page says about this sound, in its own words (sayVerdict), or null where there is no page. A sound the page
 * did not judge at all says so.
 */
export function noteSays(note) {
  const v = pageVerdictOf(note);
  if (v === undefined) return null;
  if (!v || v.kind === 'none') return 'not on the page: not judged';
  return sayVerdict(v);
}

/** The page's estimate of this sound's tuning (cents-estimate.js, off by default), or null. */
export const pageEstimateOf = (note) => pageVerdictOf(note)?.estimate ?? null;

/**
 * The close-up's words for a sound the page did NOT colour (report.js, the box over the note inset): '✕ written A4',
 * '8ve written A4', '? the page says A4', 'not judged: too short to read', 'not on the page'. null where there is no
 * page or the page coloured it (the box then shows its cents, as it always did).
 */
export function closeUpWords(note) {
  const v = pageVerdictOf(note);
  if (v === undefined || (v && JUDGED.has(v.kind))) return null;
  if (!v || v.kind === 'none') return 'not on the page, not judged';
  if (v.kind === 'wrong' || v.kind === 'octave') return `${MARK[v.kind]} written ${v.printed}`;
  if (v.kind === 'near') return `${MARK.near} the page says ${v.printed}`;
  return v.estimate ? sayEstimate(v.estimate) : `not judged: ${v.why}`;
}

/**
 * A sound the page marks as ANOTHER note (a wrong note, an octave out, a semitone question) is not "n cents" of anything:
 * the page gives it no cents (note-verdict.js). Views beside the page that used to print the nearest semitone's cents for
 * it (the landing panel, the graph's live label, a tile's spoken label) ask here. null where there is no page or the
 * page judged the sound by its cents or not at all.
 *   short   'A#4 · ✕ written A4'   (a label)
 *   spoken  'played A#4, written A4'   (aria-label)
 */
export function notAnotherNote(note) {
  const v = pageVerdictOf(note);
  if (!v || !(v.kind in MARK)) return null;
  const how = { wrong: '', octave: ', an octave out', near: ', a semitone from it' }[v.kind];
  return {
    kind: v.kind, mark: MARK[v.kind], played: v.played, printed: v.printed,
    short: `${v.played} · ${closeUpWords(note)}`,
    spoken: `played ${v.played}, written ${v.printed}${how}`,
  };
}
