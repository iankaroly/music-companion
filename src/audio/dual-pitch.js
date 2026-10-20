import { yin } from './yin.js';

// Comb filter: subtract the signal delayed by one period (fractional delay
// via linear interpolation). Nulls that frequency and all its multiples.
function comb(buffer, period) {
  const offset = Math.ceil(period);
  const out = new Float32Array(buffer.length - offset);
  for (let n = 0; n < out.length; n++) {
    const pos = n + offset - period;
    const i = Math.floor(pos);
    const frac = pos - i;
    out[n] = buffer[n + offset] - (buffer[i] * (1 - frac) + buffer[i + 1] * frac);
  }
  return out;
}

function centsBetween(a, b) {
  return Math.abs(1200 * Math.log2(a / b));
}

// Hann-windowed magnitude of one frequency (Goertzel-free direct sum; the
// callers ask for a dozen frequencies per probe, so this is cheap).
function magnitudeAt(buffer, sampleRate, freq) {
  const n = buffer.length;
  const w = (2 * Math.PI * freq) / sampleRate;
  const cr = Math.cos(w), ci = Math.sin(w);
  let re = 0, im = 0, pr = 1, pi = 0; // running e^{-iwj} by rotation
  for (let j = 0; j < n; j++) {
    const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / (n - 1));
    const x = buffer[j] * hann;
    re += x * pr;
    im -= x * pi;
    const nr = pr * cr - pi * ci;
    pi = pr * ci + pi * cr;
    pr = nr;
  }
  return Math.hypot(re, im) / n;
}

// Is the (partner, survivor) pair really the 2nd and 3rd (or p-th and q-th)
// harmonics of `base`, i.e. ONE note with a weak fundamental?
//
// Only if the pair sits on small integer multiples of the base, AND the
// spectrum has stable peaks at other multiples of the base that neither pair
// member owns. For 2:3 those are 1, 5, 7, 11 — a real fifth has nothing there,
// a note at `base` has them. Each candidate must stand out against the
// midpoints between harmonics of `base` (so noise, leakage and the pair's own
// skirts do not count) and be a real fraction of the pair's own level. This
// is NOT a rule against 2:1 or 3:2 pairs: a genuine fifth carries no energy at
// the foreign multiples and keeps both its notes.
const FOREIGN_CONTRAST = 4;     // peak this many times its neighbours' midpoints
const FOREIGN_LEVEL = 0.03;     // …and this fraction of the pair's strongest partial
const FOREIGN_NEEDED = 2;       // …at this many foreign multiples
function explainedByBase(buffer, sampleRate, base, a, b, tolerance) {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  const p = Math.round(lo / base), q = Math.round(hi / base);
  if (p < 1 || q > 4 || p === q) return false;
  if (Math.abs(lo / (p * base) - 1) > tolerance || Math.abs(hi / (q * base) - 1) > tolerance) return false;
  const level = Math.max(magnitudeAt(buffer, sampleRate, lo), magnitudeAt(buffer, sampleRate, hi));
  if (!(level > 0)) return false;
  let found = 0;
  for (let h = 1; h <= 13 && base * h < 3000; h++) {
    if (h % p === 0 || h % q === 0) continue;
    const peak = magnitudeAt(buffer, sampleRate, base * h);
    if (peak < FOREIGN_LEVEL * level) continue;
    const around = Math.max(
      magnitudeAt(buffer, sampleRate, base * (h - 0.5)),
      magnitudeAt(buffer, sampleRate, base * (h + 0.5)),
    );
    if (peak >= FOREIGN_CONTRAST * around) found++;
  }
  return found >= FOREIGN_NEEDED;
}

// Two-pitch detection for double stops.
//
// The subtlety: a double stop's *mixture* is periodic at the common
// fundamental (a fifth D3+A3 repeats at D2), so a single YIN pass returns
// that phantom base, not either played note. Strategy:
//   1. YIN gives the harmonic base f0 (true pitch, or the phantom).
//   2. Probe multiples k·f0: comb-cancel each; if a strong different pitch
//      survives the comb, k·f0 was a real constituent and the survivor is
//      its partner.
//   3. Cancel the survivor in the original signal to recover the partner
//      cleanly, and report the pair.
//
// Physical limit (documented): octaves/twelfths share all harmonics of the
// upper note, so they can't be separated and report as one pitch.
export function detectTwoPitches(buffer, sampleRate, options = {}) {
  const {
    minSecondaryConfidence = 0.5,
    minSeparationCents = 80,
    octaveGuardCents = 60,
    maxProbeFreq = 1200,
    ratioTolerance = 0.03,
    ...yinOptions
  } = options;

  const base = yin(buffer, sampleRate, yinOptions);
  if (base.frequency === null) return { primary: base, secondary: null };

  // Both constituents of a double stop sit at ≥2× the harmonic base, so the
  // probe searches never need periods longer than ~1/(1.8×base). This slashes
  // the YIN lag range per probe — on single-note passages (base = the real
  // pitch) probes become nearly free, which is what lets dual mode run at
  // the full hop rate.
  const probeOptions = { ...yinOptions, minFreq: base.frequency * 1.8 };

  for (let k = 2; base.frequency * k <= maxProbeFreq; k++) {
    const probeFreq = base.frequency * k;
    const survivor = yin(comb(buffer, sampleRate / probeFreq), sampleRate, probeOptions);
    if (survivor.frequency === null || survivor.confidence < minSecondaryConfidence) continue;
    if (centsBetween(survivor.frequency, base.frequency) < minSeparationCents) continue;

    const partner = yin(comb(buffer, sampleRate / survivor.frequency), sampleRate, probeOptions);
    if (partner.frequency === null || partner.confidence < minSecondaryConfidence) continue;
    if (centsBetween(partner.frequency, survivor.frequency) < minSeparationCents) continue;

    // A pair sitting on an integer ratio is one note's harmonics, not two strings.
    const ratio = Math.max(partner.frequency, survivor.frequency) /
                  Math.min(partner.frequency, survivor.frequency);
    if (centsBetween(ratio, Math.round(ratio)) < octaveGuardCents && Math.round(ratio) >= 1) continue;

    // A PAIR THAT IS ONE NOTE WITH A WEAK FUNDAMENTAL. Two strings sounding
    // 2:3 over a base that is no real note give exactly the spectrum of ONE
    // note whose fundamental is soft and whose 2nd and 3rd harmonics are loud
    // — every low cello string does this — and YIN had already found that
    // note as `base`. The two cases differ in one place: a note at `base` has
    // partials at 5·base and 7·base, which no 2:3 pair can produce.
    // See `explainedByBase`.
    if (explainedByBase(buffer, sampleRate, base.frequency, partner.frequency, survivor.frequency, ratioTolerance)) {
      return { primary: base, secondary: null };
    }

    return { primary: partner, secondary: survivor };
  }

  return { primary: base, secondary: null };
}
