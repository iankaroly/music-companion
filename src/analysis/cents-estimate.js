// THE ESTIMATE: what a GREY note's tuning probably was, with a +- that is meant to hold for nine notes in ten (tuning.estimate,
// tuning-option.js, OFF by default; wave 9 tuning, ~/data/sync-bench/wave9/tuning/REPORT.md).
//
// The colours (note-verdict.js) demand near certainty, so 97 % of scanned notes and 61 % of notation notes say nothing. They stay
// exactly as they are. This is a SECOND kind of answer beside a grey note, in other words ("about 15¢ sharp, give or take 8") and
// another look (the note stays grey, a thin dashed ring goes round it). It is never handed to anything that colours.
//
// THE NUMBER is the middle of the readings that agree. Four are taken of the sound the press plays: the engine's own, the
// two-period frames (note-pitch.js noteCents), and the whole span at once by its period and by its partials. Not the plain
// median of the four: where a sound holds two notes a semitone apart they split two and two, and the median fell between them, on
// neither (FIT half: |error| p80 11.9 -> 10.2 c on scans).
//
// THE +- is a 0.92 quantile regression of log(|error| + 2) on what the app knows about the note, fitted on the FIT half of the design
// takes against the references (urmp's F0 track, SwiftF0 on cello, whose own noise is p90 ~9 c and is therefore IN the cello +-).
// Tried and left out: 17 more inputs (the note's level, its overlap with another, the iqr of its readings, the place inside the
// sound, the register...): leave-one-take-out they answered fewer notes and held no better.
//
// NOTHING IS SAID where the +- is over 25 c, where there is no sound of the printed pitch, for low brass (the app already says it
// cannot be read to the cent, and the one tuba reference we have is a constant, not a measurement), and for a family no +- was
// ever measured on (CALIBRATED): a voice or a piano is grey as before until there is data. Pure.
import { noteCents } from './note-pitch.js';

export const ESTIMATE = Object.freeze({
  around: 8,          // notes either side whose readings are "what the player was doing here"
  limit: 25,          // cents: a +- above this says nothing
  floor: 3,           // cents: no +- under this
  agree: 10,          // cents: readings this close to the chosen one are the same answer
  near: 12,           // cents: an estimate that lies wholly within this of the note is "about in tune"
  lowBrassBelow: 48,  // C3, as note-verdict.js GATE.lowBelow
});
export const CALIBRATED = Object.freeze(['strings', 'winds', 'brass']);

// A WAY (sharp / flat) IS SAID ONLY WHERE, on the FIT half, it was nearly never the wrong one: |cents| > 1.5 x the +-, at least the
// app's own in-tune band, three readings that agree, and a sound that is one steady note (20 periods, iqr under 30, not a
// fragment of the written length). |cents| > +- alone was wrong 3 % of the time, mostly on fragments and on two notes heard as one;
// this is 0.8 % (5 of 596).
export const WAY = Object.freeze({ times: 1.5, least: 8, readings: 3, within: 8, periods: 20, iqrBelow: 30, stretch: 0.4 });

export const MODEL = Object.freeze({
  one: 2.065,
  lnP: -0.214,   // log of the periods heard
  dEng: 0.112,   // log(1 + distance) of each reading from the middle
  dCents: 0.08,
  dWhole: 0.082,
  dPart: 0.124,
  mad: 0.202,   // scatter of the two-period frames
  guess: 0.209,   // the press is a guess
  off: 0.105,   // log(1 + distance) from the notes around
  aroundMad: 0.083,   // how much those scatter
  long: 0.422,   // heard longer than written (log)
  conf: 0.394,   // 1 - the clarity of its readings
  rim: 0.682,   // per 20 c beyond 30: near the edge of the semitone
  brass: -0.335,   // against strings
  winds: -0.33,
});

const median = (v) => { const s = v.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const readsOf = (f) => [f?.engine, f?.cents, f?.whole, f?.partials].filter(Number.isFinite);

/** How clear each heard note was: Map note -> the median confidence of its readings. `readings` in time order. */
export function clarityOf(notes, readings) {
  const rs = (readings ?? []).filter((r) => Number.isFinite(r?.time));
  const firstAt = (t) => { let lo = 0; let hi = rs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (rs[m].time < t) lo = m + 1; else hi = m; } return lo; };
  const out = new Map();
  for (const n of notes ?? []) {
    if (!Number.isFinite(n?.start) || !Number.isFinite(n?.end)) continue;
    const c = [];
    for (let i = firstAt(n.start); i < rs.length && rs[i].time <= n.end; i++) c.push(rs[i].confidence);
    out.set(n, median(c));
  }
  return out;
}

/** The note measured on its own audio, with both whole-span readings whatever its +- is. */
export const readSound = (samples, sampleRate, args) => noteCents(samples, sampleRate, { ...args, limit: Infinity, whole: true });

/**
 * What the +- depends on, for one note. `own` = per note of the page the engine's cents where the press goes to its own pitch, else
 * null; `k` this note's place in it; `cents` the engine's reading of this sound against the printed pitch.
 */
export function estimateFeatures({ reading, own, k, press, cents, feature, clarity, stretch, midi, family }) {
  const near = [];
  for (let j = k - 1, n = 0; j >= 0 && n < ESTIMATE.around; j--) if (own[j] !== null) { near.push(own[j]); n += 1; }
  for (let j = k + 1, n = 0; j < own.length && n < ESTIMATE.around; j++) if (own[j] !== null) { near.push(own[j]); n += 1; }
  const around = median(near);
  return {
    family, midi, engine: cents, cents: reading?.cents ?? null, whole: reading?.wholeCents ?? null, partials: reading?.partialsCents ?? null,
    heardPeriods: reading?.heardPeriods ?? null, mad: reading?.mad ?? null, guess: press.sure && !press.guessed ? 0 : 1,
    around, aroundMad: around === null ? null : median(near.map((c) => Math.abs(c - around))),
    iqr: feature?.iqr ?? null, clarity: clarity ?? null, stretch: stretch ?? null,
  };
}

// The middle of the readings that agree: the reading with the least distance to the others (one far off counts 20 c, no more) and,
// a tenth as much, to the notes around; then the median of those within `agree` of it.
function middleOf(f) {
  const reads = readsOf(f);
  const around = Number.isFinite(f.around) ? f.around : 0;
  let best = null; let least = Infinity;
  for (const x of reads) {
    const cost = reads.reduce((s, y) => s + Math.min(Math.abs(x - y), 20), 0) + 0.1 * Math.min(Math.abs(x - around), 100);
    if (cost < least) { least = cost; best = x; }
  }
  return median(reads.filter((y) => Math.abs(y - best) <= ESTIMATE.agree));
}

const ln1 = (x) => Math.log1p(Math.abs(x));
function halfWidth(f, cents, m) {
  const off = (x) => (Number.isFinite(x) ? ln1(Math.min(Math.abs(x - cents), 100)) : 0);
  const long = Number.isFinite(f.stretch) ? Math.min(Math.max(0, Math.log(Math.max(f.stretch, 0.05))), 2) : 0;
  const y = m.one + m.lnP * Math.log(Math.max(f.heardPeriods ?? 3, 3))
    + m.dEng * off(f.engine) + m.dCents * off(f.cents) + m.dWhole * off(f.whole) + m.dPart * off(f.partials)
    + m.mad * ln1(f.mad ?? 0) + m.guess * f.guess + m.off * (Number.isFinite(f.around) ? ln1(cents - f.around) : 0) + m.aroundMad * ln1(f.aroundMad ?? 0)
    + m.long * long + m.conf * (1 - (f.clarity ?? 0.5)) + m.rim * (Math.max(0, Math.abs(cents) - 30) / 20)
    + (f.family === 'brass' ? m.brass : f.family === 'winds' ? m.winds : 0);
  return Math.max(ESTIMATE.floor, Math.exp(y) - 2);
}

/** May a note of this family and sounding pitch have one at all? Asked before its audio is read: the reading is the dear part. */
export const canEstimate = (family, midi) => CALIBRATED.includes(family) && !(family === 'brass' && midi < ESTIMATE.lowBrassBelow);

/**
 * The estimate: { cents, plusMinus, way: 'sharp' | 'flat' | null }, or null where the app has nothing honest to say. `goodWithin`:
 * the player's own "in tune means" (Settings), so a way is never said of a distance the colours call in tune.
 */
export function estimateOf(f, { goodWithin = WAY.least } = {}) {
  if (!f || !Number.isFinite(f.cents) || !canEstimate(f.family, f.midi)) return null;
  const cents = middleOf(f);
  const plusMinus = halfWidth(f, cents, MODEL);
  if (!(plusMinus <= ESTIMATE.limit)) return null;
  const sure = Math.abs(cents) > WAY.times * plusMinus && Math.abs(cents) >= Math.max(WAY.least, goodWithin)
    && readsOf(f).filter((x) => Math.abs(x - cents) <= WAY.within).length >= WAY.readings
    && f.heardPeriods >= WAY.periods && f.iqr !== null && f.iqr < WAY.iqrBelow && !(Number.isFinite(f.stretch) && f.stretch < WAY.stretch);
  return { cents, plusMinus, way: !sure ? null : cents > 0 ? 'sharp' : 'flat' };
}

const reach = (e) => Math.ceil(Math.abs(e.cents) + e.plusMinus);

/** The look of an estimate: 'sharp' | 'flat' where it says a way, 'good' where all of it lies near the note, else null (grey). */
export const estimateTone = (e) => (!e ? null : e.way ?? (reach(e) <= ESTIMATE.near ? 'good' : null));

/**
 * An estimate in words, always AS an estimate: 'about 15¢ sharp, give or take 8' where it says a way, 'about in tune, within 10¢'
 * where all of it lies near the note, 'within 22¢, sharp or flat not clear' for the rest. `short` for the pill over a phone
 * page, `spoken` for a label a screen reader says.
 */
export function sayEstimate(e, { short = false, spoken = false } = {}) {
  if (!e) return '';
  const unit = spoken ? ' cents' : '¢';
  const pm = Math.ceil(e.plusMinus);
  if (e.way) return `about ${Math.round(Math.abs(e.cents))}${unit} ${e.way}, ${short ? `±${pm}` : `give or take ${pm}`}`;
  if (reach(e) <= ESTIMATE.near) return `about in tune, within ${reach(e)}${unit}`;
  return `within ${reach(e)}${unit}, ${short ? 'way not clear' : 'sharp or flat not clear'}`;
}
