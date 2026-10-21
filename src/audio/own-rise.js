// WHERE A NOTE'S OWN SOUND STARTED RISING, read from the note's own pitch.
//
// A note is opened by the segmenter on the first frame whose PITCH it believes,
// and on a real bowed cello that frame is a long way behind the sound. MEASURED
// by looking (spectrogram crops of 12 disputed Bach notes from MusicNet, see
// the handover): on the slow movement, the label, the visible start of the
// harmonic stack and the broadband bow noise agree, and the first confident
// analyzer frame is 117, 128, 163 and 233 ms later. The pitch tracker is not
// wrong, it is slow: the previous note is still ringing in the room and YIN
// stays locked on it until the new note fills most of the window, and then the
// segmenter wants two agreeing frames. A synthesised tone has none of that (0 to
// 22 ms), which is why it was never visible before.
//
// Broadband loudness cannot find the start (that is `attackIn`): a soft bowed
// attack has no step, and the room is never quiet. But the NOTE'S OWN PITCH can
// be read directly. Once the pitch is known, the energy at its fundamental and
// next two harmonics is a trace of when that note, and no other, came in. This
// walks that trace backwards from the moment the note was believed to the foot
// of its rise.
//
// WHAT "THE START" MEANS HERE, chosen before the code and stated so it cannot
// slide: the start of the AUDIBLE RISE, the first moment the note's own energy
// is a tenth of the way from the floor it rose from up to the level it reached
// (about -20 dB under the top). Not the steepest slope, which is later and is
// what a loudness meter would call the attack; not the first flicker above the
// noise, which is earlier and is not audible.
//
// BOUNDED BY THE NOTE ITSELF, with relative thresholds only:
//  - the peak is the loudest the note's own pitch has been since the foot, and
//    every level below is a share of the way from the floor to it;
//  - the foot is the MOST RECENT moment, walking back from now, at which the
//    trace was under DEPTH of the loudest it has been since. Most recent, so a
//    louder note of the same pitch an arpeggio ago is behind it and can never be
//    taken for the peak (the first version took the loudest in the whole span,
//    and its stamps landed on the previous note's attack);
//  - and if there is no such moment (the floor is not clearly under the peak)
//    there is no rise to find: the pitch was already sounding, and the answer is
//    null. That is a slur, or a note growing out of energy that was already
//    there, and the handover is explicit that an attack must not be invented for
//    one. Null leaves the note exactly where it was.
//
// WHAT WAS TRIED AND DID NOT HELP, MEASURED on the design set (first 90 s of
// each of Bach suite 3, `tools/click-accuracy.mjs --quick`):
//  - dropping the partials the new note shares with the note before it (an
//    octave, a fifth), so that a rise out of a ringing note has a lower floor:
//    CLICK@100 49.8 against 50.7 without it. It also fails when the tracker has
//    the old note's octave wrong, which is exactly when it was needed.
//  - the slow movement does not move with ANY depth from 0.35 to 0.7: its
//    notes start out of resonance (the open strings and the bass note still
//    sound), so the new pitch's own energy is already about half of its peak
//    before it begins and there is no foot. See the handover.
//
// It is the caller's job never to go behind the previous note's end.
export const DEPTH = 0.5;
export const FRAC = 0.1;
// How far back to look, in analysis windows (about 0.46 s at 4096 / 44.1 kHz).
// A bound on how much audio is kept, not a measured quantity.
export const REACH_WINDOWS = 5;
const HOP_SECONDS = 0.002;
// The thresholds as one object so a sensitivity sweep can move them without
// editing the file (tools/click-accuracy.mjs --ownrise '{...}'). The app never does.
export const tuning = { depth: DEPTH, frac: FRAC };

// The last `capacity` samples, addressable by absolute sample number.
export class SampleHistory {
  constructor(capacity) {
    this.capacity = capacity;
    this.buffer = new Float32Array(capacity);
    this.total = 0;
  }

  write(chunk) {
    const n = chunk.length;
    for (let i = Math.max(0, n - this.capacity); i < n; i++) {
      this.buffer[(this.total + i) % this.capacity] = chunk[i];
    }
    this.total += n;
  }

  get oldest() {
    return Math.max(0, this.total - this.capacity);
  }

  // Samples [from, to) as one array; anything not kept reads as null.
  slice(from, to) {
    if (from < this.oldest || to > this.total || to <= from) return null;
    const out = new Float32Array(to - from);
    for (let i = 0; i < out.length; i++) out[i] = this.buffer[(from + i) % this.capacity];
    return out;
  }
}

// The envelope of the energy at f0, 2*f0 and 3*f0 (Hann window, two periods
// long) with a centre every HOP_SECONDS from `from` to `to`. Returns
// { values, centres } with centres as absolute sample numbers.
export function ownEnvelope(history, sampleRate, f0, from, to) {
  const W = Math.max(16, Math.round((2 * sampleRate) / f0));
  const hop = Math.max(1, Math.round(HOP_SECONDS * sampleRate));
  const a = Math.max(history.oldest, from - (W >> 1));
  const b = Math.min(history.total, to + (W >> 1));
  const x = history.slice(a, b);
  if (!x) return null;
  const hann = new Float32Array(W);
  for (let i = 0; i < W; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (W - 1));
  const values = [];
  const centres = [];
  const maxH = Math.min(3, Math.floor(sampleRate / 2 / f0));
  for (let c = from; c <= to; c += hop) {
    const s = c - (W >> 1) - a;
    if (s < 0 || s + W > x.length) continue;
    let power = 0;
    for (let h = 1; h <= maxH; h++) {
      const w = (2 * Math.PI * h * f0) / sampleRate;
      let re = 0;
      let im = 0;
      for (let i = 0; i < W; i++) {
        const v = x[s + i] * hann[i];
        re += v * Math.cos(w * i);
        im += v * Math.sin(w * i);
      }
      power += re * re + im * im;
    }
    values.push(Math.sqrt(power));
    centres.push(c);
  }
  return { values, centres };
}

// The sample at which the note of fundamental `f0` started rising, looking back
// from `now` no further than `notBefore`. Null when there is no clear rise.
export function ownPitchRise(history, sampleRate, f0, now, notBefore, opts = {}) {
  const { depth = tuning.depth, frac = tuning.frac } = opts;
  if (!(f0 > 20)) return null;
  const reach = Math.round(REACH_WINDOWS * 0.0928 * sampleRate);
  const from = Math.max(notBefore ?? 0, now - reach, history.oldest);
  const env = ownEnvelope(history, sampleRate, f0, from, now);
  if (!env || env.values.length < 6) return null;
  const v = env.values;
  const s = v.map((x, i) => (i > 0 && i < v.length - 1 ? (v[i - 1] + x + v[i + 1]) / 3 : x));
  // Walking back from now: the loudest the trace has been since, and the most
  // recent moment it was under `depth` of that.
  let top = s[s.length - 1];
  let p = s.length - 1;
  let foot = -1;
  for (let i = s.length - 1; i >= 0; i--) {
    if (s[i] > top) { top = s[i]; p = i; }
    if (s[i] <= depth * top) { foot = i; break; }
  }
  if (!(top > 0) || foot < 0) return null;
  // Down to the bottom of that foot: while the trace is still falling backwards.
  let low = foot;
  for (let i = foot - 1; i >= 0 && s[i] <= s[i + 1]; i--) low = i;
  const level = s[low] + frac * (s[p] - s[low]);
  let i = low;
  while (i < p && s[i] < level) i++;
  return env.centres[i];
}

// ---------------------------------------------------------------------------
// THE PITCH-FREE CUE: the foot of the rise in broadband band-passed energy.
export const broadTuning = { hp: 3000, lp: 10000, window: 0.012, hop: 0.0015, range: 6, frac: 0.25, reachWindows: 1.25, post: 0.03, smooth: 1 };

// RBJ biquad, Q = 1/sqrt(2) (Butterworth), run in place on a copy.
function biquad(x, sr, type, f) {
  const w0 = (2 * Math.PI * Math.min(f, 0.45 * sr)) / sr;
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const cs = Math.cos(w0);
  const hp = type === 'hp';
  const b0 = ((hp ? 1 + cs : 1 - cs) / 2);
  const b1 = hp ? -(1 + cs) : 1 - cs;
  const a0 = 1 + alpha; const a1 = -2 * cs; const a2 = 1 - alpha;
  const out = new Float32Array(x.length);
  let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const y = (b0 * v + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = v; y2 = y1; y1 = y;
    out[i] = y;
  }
  return out;
}

// Energy in dB of the band-passed signal, one value per hop, centres in samples.
export function broadbandEnvelope(history, sampleRate, from, to) {
  const { hp, lp, window, hop } = broadTuning;
  const W = Math.max(16, Math.round(window * sampleRate));
  const step = Math.max(1, Math.round(hop * sampleRate));
  const warm = Math.round(0.03 * sampleRate);
  const a = Math.max(history.oldest, from - (W >> 1) - warm);
  const b = Math.min(history.total, to + (W >> 1));
  const raw = history.slice(a, b);
  if (!raw || raw.length < W + warm) return null;
  const d = biquad(biquad(raw, sampleRate, 'hp', hp), sampleRate, 'lp', lp);
  const hann = new Float32Array(W);
  let norm = 0;
  for (let i = 0; i < W; i++) { hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / W); norm += hann[i] * hann[i]; }
  const values = [];
  const centres = [];
  for (let c = from; c <= to; c += step) {
    const s = c - (W >> 1) - a;
    if (s < warm || s + W > d.length) continue;
    let e = 0;
    for (let i = 0; i < W; i++) { const v = d[s + i] * hann[i]; e += v * v; }
    values.push(10 * Math.log10(e / norm + 1e-14));
    centres.push(c);
  }
  return { values, centres };
}

// The sample at which the broadband energy began to rise towards `stamp` (a
// sample number: where the note was believed). Null when there is no rise of
// `range` dB, or when the history does not hold the span.
export function broadbandRise(history, sampleRate, stamp, notBefore, opts = {}) {
  const { range, frac, reachWindows, post, smooth, windowSeconds = 4096 / sampleRate } = { ...broadTuning, ...opts };
  const from = Math.max(notBefore ?? 0, stamp - Math.round(reachWindows * windowSeconds * sampleRate), history.oldest);
  const to = Math.min(history.total, stamp + Math.round(post * sampleRate));
  const env = broadbandEnvelope(history, sampleRate, from, to);
  if (!env || env.values.length < 6) return null;
  const v = env.values;
  const k = smooth;
  const s = v.map((x, i) => { let t = 0; let m = 0; for (let j = Math.max(0, i - k); j <= Math.min(v.length - 1, i + k); j++) { t += v[j]; m++; } return t / m; });
  let top = s[s.length - 1];
  let p = s.length - 1;
  let foot = -1;
  for (let i = s.length - 1; i >= 0; i--) {
    if (s[i] > top) { top = s[i]; p = i; }
    if (s[i] <= top - range) { foot = i; break; }
  }
  if (foot < 0) return null;
  let low = foot;
  for (let i = foot - 1; i >= 0 && s[i] <= s[i + 1]; i--) low = i;
  const level = s[low] + frac * (s[p] - s[low]);
  let i = low;
  while (i < p && s[i] < level) i++;
  return env.centres[i];
}
