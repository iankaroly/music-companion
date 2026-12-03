// THE MATHS of tools/cents-bench.mjs. Pure functions, no files, no app code (tests/cents-bench.test.js).
//
// THREE NUMBERS FOR ONE NOTE, all in cents, all against one A:
//   shown    what the app writes today: the distance from the NEAREST semitone, always inside +-50 (notes.js closeCurrent)
//   printed  the distance from the note ON THE PAGE: 100 * (heard midi - printed midi) + shown. Not folded.
//   centre   the heard pitch itself, 100 * heard midi + shown. Moves by exactly the applied shift if the reading is right.

export const LENGTH_BINS = ['<80', '80-150', '150-300', '>300'];
export const LOUD_BINS = ['quiet (<-6 dB)', 'mid', 'loud (>+3 dB)'];
export const lengthBin = (ms) => (ms < 80 ? '<80' : ms < 150 ? '80-150' : ms <= 300 ? '150-300' : '>300');
export const loudBin = (db) => (db < -6 ? LOUD_BINS[0] : db > 3 ? LOUD_BINS[2] : 'mid');

export const ratioOf = (cents) => 2 ** (cents / 1200);
export const centsBetween = (a, b) => 1200 * Math.log2(a / b);
export const fold = (c) => c - 100 * Math.round(c / 100);
export const printedCents = (note, printedMidi) => 100 * (note.midi - printedMidi) + note.cents;
export const centreCents = (note) => 100 * note.midi + note.cents;

export function quantile(values, q) {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const at = q * (s.length - 1); const lo = Math.floor(at); const hi = Math.ceil(at);
  return s[lo] + (s[hi] - s[lo]) * (at - lo);
}
export const median = (values) => quantile(values, 0.5);
export const share = (values, test) => (values.length ? (100 * values.filter(test).length) / values.length : null);

// Errors of one cell of a table. `gross` = more than half a semitone out: another sound, not a tuning error. `p90abs` is
// over ALL of them, gross included: it is what a player would meet.
export function summarizeErrors(errs) {
  const e = errs.filter(Number.isFinite); const abs = e.map(Math.abs);
  return { n: e.length, median: median(e), p10: quantile(e, 0.1), p90: quantile(e, 0.9), absMedian: median(abs), p90abs: quantile(abs, 0.9),
    within5: share(abs, (x) => x <= 5), within8: share(abs, (x) => x <= 8), gross: share(abs, (x) => x > 50) };
}

// Which share of the notes has a colour other than the one the truth would give. `rows` = [{ got, want }] in cents.
// `wrongWay` = sharp drawn flat or the reverse, the worst kind.
export function flips(rows, hue) {
  const ok = rows.filter((r) => Number.isFinite(r.got) && Number.isFinite(r.want));
  const h = ok.map((r) => [hue(r.got), hue(r.want)]);
  return { n: ok.length, flip: share(h, ([a, b]) => a !== b), wrongWay: share(h, ([a, b]) => a !== b && a !== 'good' && b !== 'good') };
}

// Overlap of two spans as a share of the shorter one.
export function overlap(a, b) {
  const both = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  const short = Math.min(a.end - a.start, b.end - b.start);
  return short > 0 ? Math.max(0, both) / short : 0;
}

// Median pitch (cents, 100 * midi) of an F0 track [[seconds, hz]] inside a span; unvoiced rows are 0 Hz.
export function trackCents(track, start, end, a4 = 440, least = 3) {
  let lo = 0; let hi = track.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (track[m][0] < start) lo = m + 1; else hi = m; }
  const v = [];
  for (let i = lo; i < track.length && track[i][0] <= end; i++) if (track[i][1] > 0) v.push(6900 + centsBetween(track[i][1], a4));
  if (v.length < least) return null;
  return { cents: median(v), iqr: quantile(v, 0.75) - quantile(v, 0.25), n: v.length };
}

// Band-limited resampling (Kaiser-windowed sinc, 8192 phases): y[n] = x(n * ratio). Played at the old rate the sound is
// `ratio` times higher and that much shorter. This is how the bench shifts a recording: every partial moves together, so the
// applied shift is exact; a time t of the old sound is at t / ratio.
const PHASES = 8192;
const tables = new Map();
const bessel = (x) => { let s = 1; let t = 1; for (let k = 1; k < 40; k++) { t *= (x / (2 * k)) ** 2; s += t; if (t < 1e-12 * s) break; } return s; };
function tableFor(cutoff, half) {
  const key = `${cutoff.toFixed(6)}|${half}`;
  if (tables.has(key)) return tables.get(key);
  const taps = 2 * half; const t = new Float32Array((PHASES + 1) * taps); const beta = 9; const norm = bessel(beta);
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const x = k - half + 1 - p / PHASES; const u = x / half;
      const w = Math.abs(u) >= 1 ? 0 : bessel(beta * Math.sqrt(1 - u * u)) / norm;
      const a = Math.PI * cutoff * x;
      const v = cutoff * (Math.abs(a) < 1e-9 ? 1 : Math.sin(a) / a) * w;
      t[p * taps + k] = v; sum += v;
    }
    for (let k = 0; k < taps; k++) t[p * taps + k] /= sum;
  }
  tables.set(key, t);
  return t;
}
export function resample(x, ratio, half = 32) {
  if (!(ratio > 0)) throw new Error('ratio must be positive');
  const cutoff = 0.96 * Math.min(1, 1 / ratio); const t = tableFor(cutoff, half); const taps = 2 * half;
  // no samples, no output (without the max an empty input asks for length -1 when ratio < 1)
  const out = new Float32Array(x.length ? Math.floor((x.length - 1) / ratio) + 1 : 0);
  for (let n = 0; n < out.length; n++) {
    const pos = n * ratio; const i = Math.floor(pos); const row = Math.round((pos - i) * PHASES) * taps;
    let s = 0;
    for (let k = 0; k < taps; k++) { const j = i + k - half + 1; if (j >= 0 && j < x.length) s += x[j] * t[row + k]; }
    out[n] = s;
  }
  return out;
}

// A synthetic tone: `pitch(t)` in cents above A4 = 440 (t = seconds from the start of the note), partials by amplitude.
export function tone({ sr = 44100, seconds, pitch, partials = [1, 0.6, 0.4, 0.25, 0.15, 0.1], gain = 0.2, attack = 0.01, release = 0.01 }) {
  const n = Math.round(seconds * sr); const out = new Float32Array(n); let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr; const f = 440 * ratioOf(pitch(t)); phase += (2 * Math.PI * f) / sr;
    const env = Math.min(1, t / attack, (seconds - t) / release);
    let s = 0;
    for (let h = 0; h < partials.length; h++) if (partials[h] && f * (h + 1) < sr / 2) s += partials[h] * Math.sin((h + 1) * phase);
    out[i] = gain * env * s;
  }
  return out;
}

// Seeded noise, so a synthetic case is the same on every run.
export function noise(n, rms, seed = 1) {
  let x = seed >>> 0; const out = new Float32Array(n);
  const rnd = () => { x = (x + 0x6d2b79f5) >>> 0; let t = x; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = 0; i < n; i++) out[i] = rms * Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  return out;
}

// STRETCH: how long a heard note lasts against how long its written note lasts at the tempo the take was playing there.
// Something the app knows when it draws (the score, the aligned onsets), not the truth labels. `notes` in score order:
// [{ beats, pair: { start (s), dur (ms), verdict } | null }]. The written length is the time to the next printed onset,
// the tempo the one from this note's heard onset to the next score note heard as a clean match. About 1 for a note played
// as written; well above 1 when two notes were heard as one, well below when the heard note is a piece of one.
export const STRETCH_FIT = [0.7, 1.3];
export function stretchOf(notes) {
  return notes.map((n, i) => {
    const h = n.pair; if (!h || !Number.isFinite(n.beats) || !Number.isFinite(h.start)) return null;
    let ioi = null;
    for (let j = i + 1; j < notes.length; j++) if (notes[j].beats > n.beats + 1e-6) { ioi = notes[j].beats - n.beats; break; }
    if (ioi === null) return null;
    for (let j = i + 1; j < notes.length; j++) {
      const p = notes[j].pair;
      if (notes[j].beats > n.beats + 1e-6 && p?.verdict === 'match' && p.start > h.start + 0.02) {
        const secPerBeat = (p.start - h.start) / (notes[j].beats - n.beats);
        return h.dur / (1000 * ioi * secPerBeat);
      }
    }
    return null;
  });
}
export const fitsWritten = (s) => s !== null && s >= STRETCH_FIT[0] && s <= STRETCH_FIT[1];

// LENGTH FLOOR IN PERIODS of the PRINTED pitch (the app knows it from the score). A low note needs more time than a high one
// before its cents can be read: on urmp's absolute truth the error falls with the number of periods heard, not with the
// milliseconds (gated notes, all instruments: 30-35 periods |p90| 11.7, 40-50 6.8, 50-60 3.7). 50 periods is 100 ms at
// B4, 191 ms at C4, 382 ms at C3, 764 ms at C2. Never below MIN_MS: under 100 ms even violin reads 4.6-8.5 |p90|.
export const MIN_MS = 100;
export const MIN_PERIODS = 50;
export const hzOf = (midi, a4 = 440) => a4 * 2 ** ((midi - 69) / 12);
export const periodsIn = (ms, midi, a4 = 440) => (ms / 1000) * hzOf(midi, a4);
export const floorMs = (midi, { periods = MIN_PERIODS, least = MIN_MS, a4 = 440 } = {}) => Math.max(least, (1000 * periods) / hzOf(midi, a4));
export const longEnough = (ms, midi, opts) => Number.isFinite(ms) && Number.isFinite(midi) && ms >= floorMs(midi, opts);
