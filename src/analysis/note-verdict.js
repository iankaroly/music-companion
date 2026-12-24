// WHAT ONE PRINTED NOTE SAYS ABOUT HOW IT WAS PLAYED: in tune, sharp, flat, a different note, or nothing at all.
//
// One source of truth per note: THE PLAYING A PRESS ON IT GOES TO. Pressing a note plays the recording from the time
// the click route gave it (scan-sync.js clicksFromAlignment on notation, clickTimesOfPasses on a scanned page, whichever
// aligner made them). The colour, the cross and the words are about that same sound, so the page never says one thing
// about a note and plays another. They used to come from the pairing (align-score.js) even where the click route had
// put the press somewhere else (wave 2, aligner-a REPORT: "note COLOURS and X / 8ve marks still come from the old
// pairing").
//
// And the sound is judged against the PRINTED note, not the nearest semitone. A note 60 cents sharp of an E is not
// "an F, 40 cents flat": it is the wrong note, or (on a page read off a photograph) a semitone the page may have wrong.
//
// THE GATE: which notes may be coloured at all. From the cents bench (branch w3-tuning, f6c4d3b,
// tools/cents-bench.mjs; ~/data/sync-bench/wave3/cents/REPORT.md). A note is coloured only when:
//   - its sound is the one the press goes to, heard there, and is the printed pitch (match);
//   - it was heard ALONE: not a second-voice note, a second pitch in <= 30% of its readings, and no other heard note
//     over more than 30% of it (a chord or a double stop reads 24-46% gross under a shift);
//   - its readings are STEADY: interquartile range under 40 cents;
//   - it FITS ITS WRITTEN LENGTH: heard length 0.7-1.3 times the time to the next printed onset at the local tempo
//     (in fast music a note heard long is usually two notes heard as one; outside the band urmp 1.5-2 reads |p90| 28.7,
//     mn violin >1.3 reads 99-111);
//   - it was heard LONG ENOUGH, counted in periods of the printed pitch, never under 100 ms: 50 periods, and 80 for a
//     low note (below C3) or any note of a low-string part (strings going below a violin's G3). urmp absolute |p90| by
//     periods heard: 30-40 10-12 c, 40-50 6.8, 50-60 3.7, 80-120 2.3; cello at 50-80 periods still read 12.5 c p90
//     (n 282), at >= 80 3.5. 50 periods = 101 ms at B4, 191 at C4, 382 at C3; 80 at C2 = 1.2 s.
// Under that gate, urmp absolute |p90| / coverage: every instrument 2.4 c / 49.3% (violin 2.9, viola 5.4, cello 6.1 at
// 50 periods); bach 2.2 / 31.1%, mn cello 4.0 / 8.6%, mn violin 2.4 / 30.9% (by shift).
// GREY whatever the gate says: low brass (brass below C3: the tuba read +12..+22 c sharp of the truth under every gate,
// |p90| 29.9); a name the page reader only estimated; a press whose place is a guess. ACCOMPANIED playing is grey in
// the bench (gated |p90| 14.9-18.3) but the app cannot tell it from what it hears: a take-level rule on the share of
// notes not heard alone left the mixed urmp takes at |p90| 14.1-14.9 at every cut (tuning REPORT). Only the per-note
// "alone" rule guards it.
//
// Pure: no DOM, no store. Used by ui/score-view.js and ui/scan-view.js; tests/note-verdict.test.js.

import { midiToName } from './note-utils.js';
import { soundingAttempt } from './align-score.js';
import { noteCents } from './note-pitch.js';
import { clarityOf, readSound, estimateFeatures, estimateOf, canEstimate, sayEstimate } from './cents-estimate.js';

export const GATE = Object.freeze({
  iqrBelow: 40,         // cents, readings of the note
  fits: [0.7, 1.3],     // heard length / written length at the local tempo
  leastMs: 100,         // never under this, whatever the pitch
  periods: 50,          // of the printed pitch
  lowPeriods: 80,       // below C3, or a low-string part
  lowBelow: 48,         // C3
  lowStringsBelow: 55,  // G3: a strings part that goes below it is a viola, cello or bass part
  alone: 0.3,           // share of readings with a second pitch / of the note covered by another heard note
  confident: 0.6,       // readings this sure or more are the note's readings (as the bench)
  around: 200,          // cents either side of the note's own pitch that count as its readings
});

// THE SECOND OPINION (tuning option 'cents', analysis/tuning-option.js): where today's gate refuses a note for ONE reason that
// is not about its pitch, the note is measured again on its own audio (note-pitch.js noteCents) and coloured only when that
// reading's own +- is small. The reasons, from the wave 4 tuning REPORTs (~/data/sync-bench/wave4/tuning, short-notes):
//   'short'   too short to read, everything else passing (alone, steady, fits the written length): the union. cross-fitted on
//             urmp design: judged 55 -> 58 %, |p90| 2.2 -> 2.3, 97 % inside its +-.
//   'rhythm'  heard SHORTER than written (stretch under 0.7), alone and steady, long enough or not. Not heard LONGER (a note
//             heard long is often two notes heard as one: inside its +- only 66-74 % of the time, |p90| 6.1) and not
//             'unsteady' (the reading moves by more than 5 c under a pure 25 c shift on 21-55 % of them): those stay grey.
//             Its +- was too narrow (82-89 % inside, target 90): widened by 1.25 -> 91.8 % (fit on the even urmp pieces) and
//             92.1 % (odd pieces, unseen).
export const CENTS = Object.freeze({ limit: 5, rhythmWiden: 1.25 });

const remeasured = new WeakMap();   // samples (or the recording) -> Map of readings, so a repaint (a pin, an undo) does not measure a note again
const MARGIN = 0.1;                 // seconds of audio read either side of the span a note is measured on
// The audio a reading is taken from. `audio.samples` (a bench: the whole take, absolute times) or `audio.recording` (the app:
// an audio/recording.js Recorder, read back ONLY for the window of the note, never the whole take: ~115 MB for 600 s at 48 kHz).
function readNote(audio, sound, midi, nextStart, a4, whole = true, read = noteCents) {
  const base = { midi, a4, engineCents: centsFrom(sound, midi), whole };
  if (audio.samples?.length) return read(audio.samples, audio.sampleRate, { start: sound.start, end: sound.end, nextStart, ...base }) ?? null;
  const span = Number.isFinite(nextStart) && nextStart > sound.start + 0.02 ? Math.min(nextStart, sound.start + 4) : sound.end;
  const from = Math.max(0, sound.start - MARGIN);
  const window = audio.recording.extract(from, Math.max(sound.end, span) + MARGIN);
  if (!window?.length) return null;
  return read(window, audio.sampleRate, { start: sound.start - from, end: sound.end - from, nextStart: Number.isFinite(nextStart) ? nextStart - from : null, ...base }) ?? null;
}
// `tuning.lazy` (the app's first paint): a note not measured yet is NOT measured now. It is handed to `tuning.queue` and stays grey
// as today; analysis/tuning-refine.js measures the queue in small slices and paints again (5.1 ms a note, measured: a long take with
// many refused notes froze the first paint for seconds).
function centsMeasure(tuning, { sound, midi, nextStart, a4, whole = true }) {
  const audio = tuning?.audio;
  const source = audio?.samples?.length ? audio.samples : typeof audio?.recording?.extract === 'function' ? audio.recording : null;
  if (!tuning?.cents || !source || !Number.isFinite(midi)) return null;
  return (route) => {
    let memo = remeasured.get(source);
    if (!memo) { memo = new Map(); remeasured.set(source, memo); }
    const key = `${sound.start}|${sound.end}|${nextStart}|${midi}|${a4}|${whole}`;
    let r = memo.get(key);
    if (r === undefined) {
      const run = () => { if (!memo.has(key)) memo.set(key, readNote(audio, sound, midi, nextStart, a4, whole)); };
      if (tuning.lazy && Array.isArray(tuning.queue)) { tuning.queue.push({ key, run }); return null; }
      run();
      r = memo.get(key);
    }
    if (!r || !Number.isFinite(r.cents)) return null;
    const plusMinus = r.plusMinus * (route === 'rhythm' ? CENTS.rhythmWiden : 1);
    const witnesses = [r.wholeCents, r.partialsCents].filter(Number.isFinite);
    return plusMinus <= CENTS.limit ? { cents: r.cents, plusMinus, ...(witnesses.length ? { witnesses } : {}) } : null;
  };
}

// THE ESTIMATE'S READING OF A GREY NOTE (tuning.estimate, cents-estimate.js): the same measurement, never bound to the +- limit
// and always with the two whole-span readings, kept beside the second opinion's and measured as lazily as it. Answers
// { reading } or null while it is still in the queue.
function estimateReading(tuning, sound, midi, nextStart, a4) {
  const audio = tuning?.audio;
  const source = audio?.samples?.length ? audio.samples : typeof audio?.recording?.extract === 'function' ? audio.recording : null;
  if (!source || !Number.isFinite(midi)) return null;
  let memo = remeasured.get(source);
  if (!memo) { memo = new Map(); remeasured.set(source, memo); }
  const key = `estimate|${sound.start}|${sound.end}|${nextStart}|${midi}|${a4}`;
  if (!memo.has(key)) {
    const run = () => { if (!memo.has(key)) memo.set(key, readNote(audio, sound, midi, nextStart, a4, true, readSound)); };
    if (tuning.lazy && Array.isArray(tuning.queue)) { tuning.queue.push({ key, run, later: true }); return null; }
    run();
  }
  return { reading: memo.get(key) ?? null };
}

// A GUESSED PRESS JUST BEFORE ITS OWN SOUND (estimate only). A guess up to REACH_S before the start of the sound of the printed pitch
// the pairing gave the note plays into that sound, though pressSound calls it a press on no sound (kind 'none', and it stays
// that). On the design scans it is the largest single cause of a grey head (wave 8 stage 0: 23 %, half of them within 0.1 s);
// there the press is on the right note for 90-100 % of heads (wave 9 tuning REPORT).
export const REACH_S = 0.1;
const LOW_BRASS = 'low brass cannot be read to the cent';
const reaching = (press, click, paired, printed) => (!press && !click?.pinned && paired && paired.midi === printed && Number.isFinite(click?.start)
  && paired.start > click.start && paired.start - click.start <= REACH_S ? { sound: paired, sure: false } : null);

// One estimator for a whole page. `presses` = each note's press as judged, `printed` its expected pitch, `reached(k)` the sound a
// press on nothing plays into. Answers a function of (k, the strict verdict): that verdict, untouched but for an `estimate` beside
// a grey one.
function estimatorOf(tuning, { presses, printed, reached, heard, readings, features, stretch, nextStart, a4, family, goodWithin }) {
  if (!tuning?.estimate) return (k, v) => v;
  const clarity = clarityOf(heard, readings);
  // each note's own reading by the engine, for `around`: what the notes either side of this one read
  const own = presses.map((p, k) => (p?.sound && Number.isFinite(printed[k]) && p.sound.midi === printed[k] ? centsFrom(p.sound, printed[k]) : null));
  return (k, v) => {
    if (!Number.isFinite(printed[k]) || (v.kind !== 'grey' && v.kind !== 'none') || !canEstimate(family, printed[k]) || v.why === LOW_BRASS) return v;
    const press = v.kind === 'none' ? reached(k) : own[k] !== null ? presses[k] : null;
    if (!press) return v;
    const got = estimateReading(tuning, press.sound, printed[k], nextStart(k, press), a4);
    if (!got) return v;
    const f = estimateFeatures({
      reading: got.reading, own, k, press, cents: centsFrom(press.sound, printed[k]), feature: features.get(press.sound), clarity: clarity.get(press.sound),
      stretch: stretch[k], midi: printed[k], family,
    });
    const e = estimateOf(f, { goodWithin });
    // 'features' (benches): what the model saw, also where it said nothing
    if (tuning.estimate === 'features') return { ...v, estimate: { ...(e ?? { cents: null, plusMinus: null, way: null }), features: f } };
    return e ? { ...v, estimate: e } : v;
  };
}

// THE SECOND OPINION OUTVOTED (wave 4 scanfix). noteCents also reads the note's whole span at once, by its period
// (`wholeCents`, per:whole) and by its partials (`partialsCents`, harm:whole). A note-cents colour is not shown where BOTH
// whole-span readings agree with each other (within CENTS.limit), are more than CENTS.limit from the frames' reading, and give
// the note another colour. The case: design 2221 (cello), a strip-read D4 at 103.91 s, frames -5.5 c flat (+-3.0), whole +4.9,
// partials +6.1, SwiftF0 +6.4: the one wrong-way colour on the design scans. MEASURED, narrower than the alternatives (urmp
// notation, all pieces, route old, note-cents colours 1417): per:whole alone, any colour change -> 28 refused, 25 of them the
// right colour (unseen coloured 55.4 -> 55.1); its +- widened to the split -> 128 refused (55.4 -> 54.4); both witnesses ->
// 5 refused (unseen 55.4, unchanged); this rule -> see the scanfix REPORT. A test: tests/note-cents-whole.test.js.
export function outvoted(m, zone) {
  const w = m?.witnesses;
  if (!Array.isArray(w) || w.length < 2 || !Number.isFinite(m.cents)) return false;
  if (Math.max(...w) - Math.min(...w) > CENTS.limit) return false;
  return w.every((c) => Math.abs(c - m.cents) > CENTS.limit && zone(c) !== zone(m.cents));
}

// The heard start of the next printed onset's sound (any sound, as the bench's ioi span): where this note's own sound ends.
function nextStartOf(k, beats, presses, own = presses[k]) {
  const at = own?.sound?.start;
  if (!Number.isFinite(at)) return null;
  for (let j = k + 1; j < beats.length; j++) {
    const s = presses[j]?.sound?.start;
    if (beats[j] > beats[k] + 1e-6 && Number.isFinite(s) && s > at + 0.02) return s;
  }
  return null;
}

// A2 (tuning option 'a2', wave 4 gaps Q5): a press whose place is a GUESS but plays into a sound of the printed pitch is judged
// like a sure one, its length from its own sound and the tempo of the sure presses. Notation cello 27 -> 41 % coloured at
// |p90| 2.0 (design, ~/data/sync-bench/wave4/gaps/tuning). A guessed press on another pitch stays a wrong note / grey.
const guessedAsSure = (press, printed) => (press && !press.sure && press.sound?.midi === printed ? { ...press, sure: true, guessed: true } : press);

// NEAR (tuning option 'cents+near', wave 6 keepcolour, ~/data/sync-bench/wave6/keepcolour/REPORT.md): A2 only where the guessed press
// is within `tuning.near` seconds of the start of the sound of the printed pitch the pairing gave the note, i.e. where the path's
// guess and the segmenter's heard onset agree which sound it is and when it began. On the path with jumps a note's place flips
// between 'heard' and 'a guess' on small changes of the recording (a shift of 1 c through the known-detune bench's shifter took
// 13.5 % of its colours away, mostly that way): the same sound, the same cents, coloured one time and grey the next.
// Notation only (scanned pages unchanged).
// `second` false ('cents+near2', round 2): a note judged this way is not coloured by the second opinion (CENTS): a guessed place
// AND a sound too short for the gate is one doubt too many. The case (CHECK half, urmp-04-1-fl): a 75 ms G5/F5 trill paired one
// cycle early by both aligners, each G5's press on the G5 before it; near coloured 13 of them through the second opinion.
export const NEAR_S = 0.05;
const nearAsSure = (press, printed, at, within, second = true) => (press && !press.sure && press.sound?.midi === printed && Number.isFinite(at)
  && Number.isFinite(press.sound.start) && Math.abs(at - press.sound.start) <= within
  ? { ...press, sure: true, guessed: true, ...(second ? {} : { noSecond: true }) } : press);

export const hzOf = (midi, a4 = 440) => a4 * 2 ** ((midi - 69) / 12);

/** The shortest a note of this printed pitch can be heard and still be judged, in ms. */
export function floorMs(midi, { a4 = 440, low = false } = {}) {
  const periods = low || midi < GATE.lowBelow ? GATE.lowPeriods : GATE.periods;
  return Math.max(GATE.leastMs, (1000 * periods) / hzOf(midi, a4));
}

/** A strings part that goes below a violin's lowest string: its notes need the low floor. */
export function isLowPart(printedMidis, family) {
  if (family !== 'strings') return false;
  let least = Infinity;
  for (const m of printedMidis ?? []) if (Number.isFinite(m) && m < least) least = m;
  return least < GATE.lowStringsBelow;
}

/** Cents of a heard note from a printed one (not folded): 100 * (heard - printed) + the heard note's own cents. */
export const centsFrom = (sound, midi) => 100 * (sound.midi - midi) + (Number.isFinite(sound.cents) ? sound.cents : 0);

const quantile = (sorted, q) => {
  if (!sorted.length) return null;
  const at = q * (sorted.length - 1); const lo = Math.floor(at); const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
};

/**
 * What the readings say about each heard note, as the cents bench measured it (tools/cents-bench.mjs hearTake):
 * `iqr` of its readings near its own pitch (null under 3), `second` = share of its readings with a second pitch, `over` =
 * the most of it another heard note covers. Map note -> { iqr, second, over, n }. Without readings iqr is null (grey).
 */
export function soundFeatures(notes, readings, a4 = 440) {
  const out = new Map();
  const list = (notes ?? []).filter((n) => Number.isFinite(n?.start) && Number.isFinite(n?.end));
  const rs = (readings ?? []).filter((r) => Number.isFinite(r?.time));
  const sorted = rs.every((r, i) => i === 0 || rs[i - 1].time <= r.time) ? rs : [...rs].sort((a, b) => a.time - b.time);
  const firstAt = (t) => { let lo = 0; let hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m].time < t) lo = m + 1; else hi = m; } return lo; };
  const byStart = [...list].sort((a, b) => a.start - b.start);
  for (const n of list) {
    const own = 100 * n.midi + (Number.isFinite(n.cents) ? n.cents : 0);
    let count = 0; let second = 0; const near = [];
    for (let i = firstAt(n.start); i < sorted.length && sorted[i].time <= n.end; i++) {
      const r = sorted[i];
      if (!Number.isFinite(r.frequency) || r.frequency <= 0 || !(r.confidence >= GATE.confident)) continue;
      count += 1;
      if (r.secondary) second += 1;
      const c = 6900 + 1200 * Math.log2(r.frequency / a4);
      if (Math.abs(c - own) < GATE.around) near.push(c);
    }
    near.sort((a, b) => a - b);
    let over = 0;
    for (const o of byStart) {
      if (o.start >= n.end) break;
      if (o === n || o.end <= n.start) continue;
      const both = Math.min(o.end, n.end) - Math.max(o.start, n.start);
      const short = Math.min(o.end - o.start, n.end - n.start);
      if (short > 0) over = Math.max(over, Math.max(0, both) / short);
    }
    out.set(n, {
      n: near.length,
      iqr: near.length >= 3 ? quantile(near, 0.75) - quantile(near, 0.25) : null,
      second: count ? second / count : 0,
      over,
    });
  }
  return out;
}

/**
 * STRETCH, as the bench (tools/cents-bench-math.mjs stretchOf): heard length over the written length at the local
 * tempo. `rows` in score order: [{ beats, pair: { start (s), dur (ms), verdict } | null }]. The written length is the
 * time to the next printed onset; the tempo, this note's heard onset to the next score note heard as a clean match.
 * `own` (A2): the sound of a guessed press, used for this note's own length only; the tempo never comes from it.
 */
export function stretchOf(rows) {
  return rows.map((n, i) => {
    const h = n.pair ?? n.own; if (!h || !Number.isFinite(n.beats) || !Number.isFinite(h.start)) return null;
    let ioi = null;
    for (let j = i + 1; j < rows.length; j++) if (rows[j].beats > n.beats + 1e-6) { ioi = rows[j].beats - n.beats; break; }
    if (ioi === null) return null;
    for (let j = i + 1; j < rows.length; j++) {
      const p = rows[j].pair;
      if (rows[j].beats > n.beats + 1e-6 && p?.verdict === 'match' && p.start > h.start + 0.02) {
        const secPerBeat = (p.start - h.start) / (rows[j].beats - n.beats);
        return h.dur / (1000 * ioi * secPerBeat);
      }
    }
    return null;
  });
}

const SAME = 1e-3;   // seconds: a press time that IS a heard note's start (scan-sync.js pressesOf uses the same)

/**
 * THE SOUND A PRESS GOES TO, whichever aligner placed it. `click` = { start, estimated?, pinned? } from the click route,
 * `heard` = every heard note of the take, `paired` = the note the pairing gave this printed note (or null).
 * Returns { sound, sure } or null:
 *   sure  - the press time is a heard note's start and the route vouches for it (not estimated): that sound, judged fully;
 *   !sure - the press is a guessed moment that falls inside the very sound the pairing gave this note, or just before it
 *           where the click route says the press reaches it (`click.toward`): the two routes agree which sound it is, so
 *           a wrong note may say so, but its cents are not judged (an unsure match);
 *   null  - anything else: no verdict.
 */
export function pressSound(click, heard = [], { paired = null } = {}) {
  const at = click?.start;
  if (!Number.isFinite(at)) return null;
  if (!click.estimated) {
    const sound = heard.find((n) => Number.isFinite(n?.start) && Math.abs(n.start - at) < SAME);
    if (sound) return { sound, sure: true };
  }
  if (paired && Number.isFinite(paired.start) && at >= paired.start - SAME && at < paired.end) return { sound: paired, sure: false };
  // a guess just before the paired sound that the click route says it reaches (`toward`, scan-clicks.js 'reach', only with
  // the scan aligner option): the press plays into that sound; unsure, as a guess inside it
  if (paired && Number.isFinite(click.toward) && Math.abs(click.toward - paired.start) < SAME && at < paired.start) return { sound: paired, sure: false };
  return null;
}

/**
 * The verdict of one printed note.
 *  printed   the printed MIDI (null when unknown)
 *  intended  the pitch the take is expected to sound for it (printed, minus a whole-take octave shift); default printed
 *  nameSure  false: the page reader only estimated the name
 *  press     pressSound's answer (or null)
 *  feature   soundFeatures' entry for press.sound
 *  stretch   stretchOf's entry for this note (null: unknown -> grey)
 *  a4, family ('strings'|'winds'|'brass'|'voice'|'keys'), lowPart, nearMiss (a page read off a photograph)
 * Returns { kind, tone, cents, printed, played, why, sound }:
 *   kind 'good'|'sharp'|'flat' (coloured), 'grey' (heard, no verdict), 'wrong'|'near'|'octave', 'none' (no sound).
 *   tone the colour token: 'good'|'sharp'|'flat' or 'grey'.
 */
export function judgeNote({
  printed, intended = printed, nameSure = true, press = null, feature = null, stretch = null,
  a4 = 440, family = null, lowPart = false, nearMiss = false, goodWithin = 5, measure = null,
} = {}) {
  const printedName = Number.isFinite(printed) ? midiToName(printed) : null;
  if (!press?.sound || !Number.isFinite(press.sound.midi)) return { kind: 'none', tone: null, cents: null, printed: printedName, played: null, why: null };
  const { sound, sure } = press;
  // A part that is not printed at the pitch it sounds (transposition.js): the played note is named as the page would print it, and
  // from here on what is asked is asked of the pitch that sounded. An octave is no such part: it keeps the names it had.
  const part = Number.isFinite(printed) && (printed - intended) % 12 !== 0 ? printed - intended : 0;
  const played = midiToName(sound.midi + part);
  const grey = (why, cents = null) => ({ kind: 'grey', tone: 'grey', cents, printed: printedName, played, why, sound });
  if (!Number.isFinite(printed) || !nameSure) return grey('the name on the page is a guess');
  const d = sound.midi - intended;
  if (d !== 0) {
    const kind = d % 12 === 0 ? 'octave' : nearMiss && Math.abs(d) === 1 ? 'near' : 'wrong';
    return { kind, tone: 'grey', cents: null, printed: printedName, played, why: null, sound };
  }
  const cents = centsFrom(sound, intended);
  if (part) printed = intended;
  if (!sure) return grey('its place in the recording is a guess', cents);
  if (family === 'brass' && printed < GATE.lowBelow) return grey(LOW_BRASS, cents);
  const ms = 1000 * (sound.end - sound.start);
  const short = !(ms >= floorMs(intended, { a4, low: lowPart }));
  const alone = !!(sound.chord || !feature || feature.second > GATE.alone || feature.over > GATE.alone);
  const steady = !!feature && feature.iqr !== null && feature.iqr < GATE.iqrBelow;
  const fits = stretch !== null && stretch >= GATE.fits[0] && stretch <= GATE.fits[1];
  const colour = (c, extra = {}) => {
    const kind = Math.abs(c) < goodWithin ? 'good' : c > 0 ? 'sharp' : 'flat';
    return { kind, tone: kind, cents: c, printed: printedName, played, why: null, sound, ...extra };
  };
  // the second opinion (CENTS above): only where nothing but the length (or a note heard shorter than written) refuses it
  // …and not where the same span read whole says otherwise (outvoted, above)
  const zone = (c) => (Math.abs(c) < goodWithin ? 'good' : c > 0 ? 'sharp' : 'flat');
  const again = (route) => {
    if (press.noSecond) return null;
    const m = route && measure ? measure(route) : null;
    if (m && outvoted(m, zone)) return null;
    return m ? colour(m.cents, { source: 'note-cents', plusMinus: m.plusMinus }) : null;
  };
  const heardShort = Number.isFinite(stretch) && stretch < GATE.fits[0];
  if (short) return again(!alone && steady && fits ? 'short' : (!alone && steady && heardShort ? 'rhythm' : null)) ?? grey('too short to read', cents);
  if (alone) return grey('another note sounded with it', cents);
  if (!steady) return grey('its pitch was not steady enough to read', cents);
  if (!fits) return again(heardShort ? 'rhythm' : null) ?? grey('heard longer or shorter than written', cents);
  return colour(cents);
}

/** The words for a verdict, short enough for a pill over a phone page. `a4` is said only where asked. */
export function sayVerdict(v, { withA4 = null } = {}) {
  if (!v) return '';
  const name = v.printed ?? 'note';
  const ref = withA4 ? ` (A4 = ${withA4} Hz)` : '';
  const c = Number.isFinite(v.cents) ? Math.round(v.cents) : null;
  switch (v.kind) {
    case 'good': return `${name} · in tune${c ? `, ${c > 0 ? '+' : ''}${c}¢` : ''}${ref}`;
    case 'sharp': return `${name} · ${Math.abs(c)}¢ sharp${ref}`;
    case 'flat': return `${name} · ${Math.abs(c)}¢ flat${ref}`;
    case 'wrong': return `${name} · played ${v.played}`;
    case 'octave': return `${name} · played ${v.played}, an octave out`;
    case 'near': return `${name} · played ${v.played}: page or playing?`;
    case 'grey': return v.estimate ? `${name} · ${sayEstimate(v.estimate)} (an estimate: ${v.why})` : `${name} · not judged: ${v.why}`;
    // a press on no sound says nothing, unless it plays into the note's own sound and was estimated there
    default: return v.estimate ? `${name} · ${sayEstimate(v.estimate)} (an estimate: its place in the recording is a guess)` : name;
  }
}

// --- a whole page of them --------------------------------------------------------------------------------------------

/**
 * Every note of a MusicXML part (ui/score-view.js). Aligner-agnostic: `clicks` is whatever the click route returned
 * (Map scoreNoteId -> { start, estimated, times? }: 'old', 'hybrid', and 'jumps' once it is merged), `heard` every heard
 * note of the take, `readings` the take's pitch readings. Returns Map scoreNoteId -> judgeNote's answer, for the notes
 * of the first time through (a repeat's later passes are where the click route does not go).
 */
export function notationVerdicts({
  attempts, clicks, heard = [], readings = null, a4 = 440, family = null, nearMiss = false, goodWithin = 5, features: given = null,
  tuning = null,
} = {}) {
  const rows = (attempts ?? []).filter((a) => a?.score && (a.pass ?? 0) === 0 && Number.isFinite(a.score.onsetBeats))
    .map((a, k) => ({ a, k })).sort((x, y) => x.a.score.onsetBeats - y.a.score.onsetBeats || x.k - y.k).map((x) => soundingAttempt(x.a));
  // `features` may be handed in (a bench that has them already); the app measures them from the readings
  const features = given ?? soundFeatures(heard, readings, a4);
  const lowPart = isLowPart(rows.map((a) => a.score.midi), family);
  const presses = rows.map((a) => pressSound(clicks?.get?.(a.scoreNoteId), heard, { paired: a.played ?? null }));
  // `tuning` (tuning-option.js): { a2, cents, audio }. a2 judges a guessed press that plays into a sound of the printed pitch.
  const judged = tuning?.a2 ? presses.map((p, k) => guessedAsSure(p, rows[k].score.midi))
    : Number.isFinite(tuning?.near) ? presses.map((p, k) => nearAsSure(p, rows[k].score.midi, clicks?.get?.(rows[k].scoreNoteId)?.start, tuning.near, tuning.nearSecond !== false))
      : presses;
  const stretch = stretchOf(rows.map((a, k) => ({ beats: a.score.onsetBeats, pair: pairOf(presses[k], a.score.midi), own: pairOf(judged[k], a.score.midi) })));
  const beats = rows.map((a) => a.score.onsetBeats);
  const estimated = estimatorOf(tuning, {
    presses: judged, printed: rows.map((a) => a.score.midi), reached: (k) => reaching(judged[k], clicks?.get?.(rows[k].scoreNoteId), rows[k].played, rows[k].score.midi),
    heard, readings, features, stretch, nextStart: (k, own) => nextStartOf(k, beats, presses, own), a4, family, goodWithin,
  });
  const out = new Map();
  rows.forEach((a, k) => {
    const press = judged[k];
    out.set(a.scoreNoteId, estimated(k, judgeNote({
      printed: a.score.midi, press, feature: press ? features.get(press.sound) : null, stretch: stretch[k],
      a4, family, lowPart, nearMiss, goodWithin,
      // whole: false on notation: the outvote rule (outvoted) is scan-only; on urmp notation it removed 5 colours, all right
      measure: press?.sound ? centsMeasure(tuning, { sound: press.sound, midi: a.score.midi, nextStart: nextStartOf(k, beats, presses), a4, whole: false }) : null,
    })));
  });
  for (const a of rows) if (Number.isFinite(a.written)) namedAsPrinted(out.get(a.scoreNoteId), a.written, a.written - a.score.midi);
  return out;
}

// The names of a verdict on a part printed at another pitch than it sounds (align-score.js alignPart): the page's.
function namedAsPrinted(v, written, by) {
  v.printed = midiToName(written);
  if (v.sound) v.played = midiToName(v.sound.midi + by);
}

// What stretchOf is handed for a note: only a sound the press goes to, sure, and a clean match only at the printed pitch.
function pairOf(press, intended) {
  if (!press?.sure) return null;
  const { sound } = press;
  return { start: sound.start, dur: 1000 * (sound.end - sound.start), verdict: sound.midi === intended ? 'match' : 'other' };
}

/**
 * The printed COLUMNS of a scanned page as its only axis of time: a scan has pitch order and no length that can be
 * trusted, so one column of heads is one step and the heads of a chord share it (as scan-sync.js printedColumns).
 * `heads` in reading order. The stretch on a scan is therefore the heard length against the time to the next printed
 * column at the local tempo: a held note before a run reads as stretched and is greyed. Not measured on the cents bench
 * (it ran the MusicXML rhythm on both routes); said in the tuning REPORT.
 */
export function columnsOf(heads) {
  const at = [];
  let k = -1;
  let prev = null;
  for (const h of heads ?? []) {
    if (!h || !prev || prev.page !== h.page || prev.staff !== h.staff
      || Math.abs(prev.x - h.x) > (h.space ?? 0.01) * 0.45 * (h.aspect ?? 1)) { k += 1; prev = h; }
    at.push(k);
  }
  return at;
}

// WHOSE NAME A SCANNED NOTE CARRIES, AND WHETHER IT IS SURE ENOUGH TO JUDGE THE NOTE BY (scan-read.js notesInOrder `nameFrom`).
// Measured on the design pages 2217-2222 (wave 4 gaps, ~/data/sync-bench/wave4/scan-cents/REPORT.md), name right / names given,
// sure heads: the strip reader 99.8-99.9 % on vector, raster, photo-soft, photo and the suite; the app's own reading of
// clef, key and step 57-74 %, and 50-75 % of the 'wrong note' marks it gave were on a note it had misnamed. So:
//   'strips'  the strip reader named it: sure, unless the reader itself was unsure of that note (`nameConfidence`, the
//             probability of its token) below NAMES.stripsSure;
//   'shapes'  the app's own reading (a page the strip reader did not read: a stored 'shapes' choice, its fallback offline or
//             on a small phone, a layout stored before it): a guess, grey 'name a guess', never coloured nor called wrong;
//   none      a head handed in by hand (a bench, a test): its name as given.
export const NAMES = Object.freeze({ stripsSure: 0.9, shapes: false });
export function trustedName(head) {
  if (!Number.isFinite(head?.midi)) return false;
  if (head.nameFrom === 'shapes') return NAMES.shapes;
  if (head.nameFrom === 'strips' && Number.isFinite(head.nameConfidence)) return head.nameConfidence >= NAMES.stripsSure;
  return true;
}

/**
 * WHICH TIME THROUGH A HEAD PLAYED MORE THAN ONCE IS JUDGED (`playing`, scanVerdicts). A repeat or a jump back plays a head
 * twice: the click route gives it every time (`times`, scan-clicks.js) and a press on it goes to the first, then the next.
 *   'first'    (default) the first time through, as before: where that press is a guess into nothing, the ring says nothing,
 *              even where a later time through is the head's own sound.
 *   'sounded'  the first time through, unless its press goes to no sound or only to a guessed one: then the first LATER time
 *              whose press goes to a sound OF THE HEAD'S OWN PITCH, a solid one before a guessed one (never one at another
 *              pitch: that would put a 'played X' mark where the first time said nothing). A ring that had a sound keeps it.
 *              The length test (stretchOf) and the window a note is read in (nextStartOf) take the neighbours' sounds of
 *              that same time through. Wave 6 presses (~/data/sync-bench/wave6/presses/REPORT.md), design 2217-2222, app
              routes, every page kind, sure heads whose press goes to no sound: hybrid (shapes pages) 27.0 -> 21.0 %; with
              scan-clicks.js keep 'each' on the path with jumps (strips pages) 40.8 -> 21.4 %; colours 2.70 -> 3.72 % on the
              strips pages, 0 wrong-way, but the colours added read |p90| 11.6 c vs SwiftF0 where the base's read 10.1 c
              (bootstrap over notes: +0.8 c, 95 % -1.7..+5.4): over the scan tuning rule's bar, so it stays off.
              Wave 7 sounded (~/data/sync-bench/wave7/sounded/REPORT.md), after the later playing's length was read against the
              nearest later sound in time (first/second endings had read 1.92 for 0.96): no sound 34.3 -> 21.2 % pooled, colours
              2.70 -> 3.71 % on the strips pages, 0 wrong-way, right note identical; added colours |p90| 10.9 c vs SwiftF0
              against the base's 10.1 (clause 2 still over the bar on 4 of 5 page kinds), and on the known-detune bench the
              added colours' shift error p90 12.6 c against the base's 3.3 with 2 wrong-sign notes a page kind (a passage the
              route took for a repeat the player never played; a sound heard 240 ms before its label): still off.
 */
export const SCAN_PLAYING = 'first';

// The sound each time through goes to, its own pairing per time: the mark that holds the press, else the one it reaches
// (`toward`, scan-clicks.js 'reach'), else the head's first mark (as before).
function playingsOf(click, all, played) {
  return (click.times?.length > 1 ? click.times : [click]).map((t) => {
    const holds = all.find((m) => m.note && t.start >= m.note.start - SAME && t.start < m.note.end)?.note;
    const reached = Number.isFinite(t.toward) ? all.find((m) => m.note && Math.abs(m.note.start - t.toward) < SAME)?.note : null;
    return pressSound(t, played, { paired: holds ?? reached ?? all[0].note ?? null });
  });
}

// The playing judged under 'sounded' (above): k into `ps`, or 0.
function soundedPlaying(ps, own) {
  const rank = (p) => (!p ? 0 : p.sound.midi !== own ? -1 : p.sure ? 2 : 1);
  const first = rank(ps[0]);
  if (first === -1 || first === 2) return 0;
  let best = 0;
  for (let k = 1; k < ps.length; k += 1) if (rank(ps[k]) > Math.max(first, rank(ps[best]))) best = k;
  return best;
}

// stretchOf / nextStartOf for a head judged on a later time through: the NEAREST LATER SOUND IN TIME of any other column,
// any time through. Not the first later column in PRINT that has a later sound (as before, wave 7 sounded, code review of
// the option): with first and second endings the column printed next after the last head of the repeat is the first
// ending, played only the first time, and the sound that follows the second time through is the second ending's, two or
// more columns on in print but one step on in playing.
// How many steps of the page lie between, IN PLAYING ORDER: one, plus each other column that has a time through between
// the two sounds (a step played there, heard or not), plus, where the later sound is printed after the head, each column
// printed between them that has no time at all (played somewhere the route could not say: counted as print counts it, as
// stretchOf does on the first time). A column is all its heads: a chord with one head timed is a timed column.
// Built once per page (a page has ~3000 heads, and every head judged on a later time asks): sounds sorted by start, the
// times through sorted by time with their column, the columns with no time sorted.
function laterIndex(cols, soundsOf, timesOf) {
  const sounds = [];
  for (let j = 0; j < cols.length; j += 1) for (const p of soundsOf(j)) if (p?.sound && Number.isFinite(p.sound.start)) sounds.push({ j, p, at: p.sound.start });
  sounds.sort((a, b) => a.at - b.at);
  const timed = new Set(); const times = [];
  for (let c = 0; c < cols.length; c += 1) for (const t of timesOf(c)) { times.push({ t, col: cols[c] }); timed.add(cols[c]); }
  times.sort((a, b) => a.t - b.t);
  const untimed = [...new Set(cols)].filter((c) => !timed.has(c)).sort((a, b) => a - b);
  const firstAbove = (list, x, key) => { let lo = 0; let hi = list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (key(list[m]) <= x) lo = m + 1; else hi = m; } return lo; };
  return {
    // the nearest later sound of another column (`ok` filters which): { j, press } or null
    next(i, at, ok = () => true) {
      for (let k = firstAbove(sounds, at + 0.02, (s) => s.at); k < sounds.length; k += 1) {
        const { j, p } = sounds[k];
        if (cols[j] !== cols[i] && ok(p, j)) return { j, press: p };
      }
      return null;
    },
    steps(i, j, from, to) {
      const between = new Set();
      for (let k = firstAbove(times, from + 0.02, (x) => x.t); k < times.length && times[k].t < to - 0.02; k += 1) {
        const c = times[k].col;
        if (c !== cols[i] && c !== cols[j]) between.add(c);
      }
      if (cols[j] > cols[i]) for (let k = firstAbove(untimed, cols[i], (c) => c); k < untimed.length && untimed[k] < cols[j]; k += 1) between.add(untimed[k]);
      return 1 + between.size;
    },
  };
}

/**
 * Every ringed head of a scanned page (ui/scan-view.js). `marks` = the pairing's marks ({ headIndex, note, estimated }),
 * `clicks` = one entry per head from the click route (clickTimesOfPasses: { start, estimated, times }) or null,
 * `played` every heard note, `octaveShift` the pairing's whole-take octave. Returns Map headIndex -> judgeNote's answer.
 * nearMiss is always on: the page was READ, and a semitone may be the reader's.
 */
export function scanVerdicts({
  heads = [], marks = [], clicks = null, played = [], readings = null, a4 = 440, family = null, octaveShift = 0, goodWithin = 5,
  tuning = null, playing = SCAN_PLAYING,
} = {}) {
  const byHead = new Map();
  for (const m of marks ?? []) {
    if (!Number.isInteger(m?.headIndex)) continue;
    if (!byHead.has(m.headIndex)) byHead.set(m.headIndex, []);
    byHead.get(m.headIndex).push(m);
  }
  const features = soundFeatures(played, readings, a4);
  const shift = Number.isFinite(octaveShift) ? octaveShift : 0;
  const sureName = (i) => trustedName(heads[i]) && !(byHead.get(i) ?? []).some((m) => m.estimated);
  const lowPart = isLowPart(heads.filter((h, i) => sureName(i)).map((h) => h.midi - (shift % 12 ? shift : 0)), family);
  const presses = heads.map((h, i) => {
    const all = byHead.get(i);
    const click = clicks?.[i];
    if (!all || !click) return null;
    const at = click.start;
    const paired = all.find((m) => m.note && at >= m.note.start - 1e-3 && at < m.note.end)?.note ?? all[0].note ?? null;
    return pressSound(click, played, { paired });
  });
  const cols = columnsOf(heads);
  // 'sounded' (SCAN_PLAYING above): every time through of each head, and the one each head is judged on
  const later = new Map();   // head -> its sound on a later time through, where that one is judged
  const every = playing === 'sounded' ? heads.map((h, i) => {
    const all = byHead.get(i);
    const click = clicks?.[i];
    return all && click?.times?.length > 1 && Number.isFinite(click.start) ? playingsOf(click, all, played) : null;
  }) : null;
  if (every) {
    every.forEach((ps, i) => {
      const own = Number.isFinite(heads[i]?.midi) ? heads[i].midi - shift : Number.isFinite(heads[i]?.matchMidi) ? heads[i].matchMidi - shift : null;
      const k = ps && own !== null ? soundedPlaying(ps, own) : 0;
      if (k > 0) later.set(i, ps[k]);
    });
  }
  const soundsOf = (j) => every?.[j] ?? [presses[j]];
  // `tuning` (tuning-option.js): the same two options as a notation page; a head's name must be sure before either applies
  const chosen = later.size ? presses.map((p, i) => later.get(i) ?? p) : presses;
  const judged = tuning?.a2 ? chosen.map((p, i) => (Number.isFinite(heads[i]?.midi) ? guessedAsSure(p, heads[i].midi - shift) : p)) : chosen;
  const stretch = stretchOf(heads.map((h, i) => ({
    beats: cols[i], pair: Number.isFinite(h?.midi) ? pairOf(presses[i], h.midi - shift) : null,
    own: Number.isFinite(h?.midi) ? pairOf(judged[i], h.midi - shift) : null,
  })));
  // a head judged on a later time through: its length against the tempo of that same time through (stretchOf's rule, with
  // the neighbours' sounds of every time through), and the note read up to the next sound of that time through
  const nextStart = (i) => nextStartOf(i, cols, presses);
  const laterNext = new Map();
  const timesOf = (c) => { const k = clicks?.[c]; return k ? (k.times?.length ? k.times : [k]).map((t) => t?.start).filter(Number.isFinite) : []; };
  const index = later.size ? laterIndex(cols, soundsOf, timesOf) : null;
  const lastCol = cols.length ? Math.max(...cols) : -Infinity;
  for (const [i, p] of later) {
    const h = judged[i] ?? p;
    const want = (j) => (Number.isFinite(heads[j]?.midi) ? heads[j].midi - shift : null);
    // the written length: one step (a column; the last column of the page has none, as stretchOf)
    const ioi = cols[i] < lastCol ? 1 : null;
    const next = index.next(i, h.sound.start, (q, j) => q.sure && want(j) !== null && q.sound.midi === want(j));
    const steps = next ? index.steps(i, next.j, h.sound.start, next.press.sound.start) : null;
    stretch[i] = h.sure && ioi !== null && next && Number.isFinite(heads[i]?.midi)
      ? (1000 * (h.sound.end - h.sound.start)) / (1000 * ioi * ((next.press.sound.start - h.sound.start) / steps))
      : null;
    laterNext.set(i, index.next(i, h.sound.start)?.press.sound.start ?? null);
  }
  const estimated = estimatorOf(tuning, {
    presses: judged, printed: heads.map((h, i) => (sureName(i) ? h.midi - shift : null)),
    reached: (i) => reaching(judged[i], clicks?.[i], byHead.get(i)?.[0]?.note, heads[i].midi - shift),
    heard: played, readings, features, stretch, nextStart: (i, own) => (laterNext.has(i) ? laterNext.get(i) : nextStartOf(i, cols, presses, own)), a4, family, goodWithin,
  });
  const out = new Map();
  for (const i of byHead.keys()) {
    const h = heads[i];
    const printed = Number.isFinite(h?.midi) ? h.midi : null;
    const press = judged[i];
    const intended = printed === null ? null : printed - shift;
    out.set(i, estimated(i, judgeNote({
      printed, intended, nameSure: sureName(i), press,
      feature: press ? features.get(press.sound) : null, stretch: stretch[i], a4, family, lowPart, nearMiss: true, goodWithin,
      measure: press?.sound && sureName(i) ? centsMeasure(tuning, { sound: press.sound, midi: intended, nextStart: laterNext.has(i) ? laterNext.get(i) : nextStart(i), a4 }) : null,
    })));
  }
  return out;
}
