// NOTE PITCH: the cents of ONE note, measured again on the audio of that note after the take was heard and aligned.
// A separate step, after the pitch engine: it does not touch src/audio/yin.js or what the engine outputs. The engine's
// frames are 93 ms long (4096 samples), so on a short note every frame also hears the notes around it, and its median is
// taken over frames that are mostly someone else's sound. This step reads the note's own span only, with frames as short
// as the pitch allows (two periods), and gives an honest +- with the reading.
//
//   measureNoteCents(samples, sampleRate, { start, end, midi, a4, guessCents, method, vibrato })
//     -> { cents, plusMinus, sigma, periods, frames, mad, edge, method, ... } | null
//   cents     distance from the PRINTED note `midi` (not folded), against `a4`
//   plusMinus the 90% half-width the measurement claims: |true - cents| <= plusMinus nine times in ten, calibrated on the
//             design data (tools/short-notes-bench.mjs, ~/data/sync-bench/wave4/short-notes/REPORT.md).
//   judgeable(r, 5)  plusMinus <= 5 c
//
// WHAT "THE PITCH OF A NOTE" IS HERE: the time-median of the pitch over the note, every voiced moment counting the same
// (not weighted by loudness). That is what the hand-corrected urmp truth is (median of its F0 track over the note), and
// what a listener holds the note to; a note whose pitch moves (a horn's scoop, a slide, a wide vibrato) gets a wide +-.
//
// METHODS '<estimator>:<part>'
//   estimator  per   the period in the time domain, normalised (McLeod's NSDF, so a note that fades does not read flat),
//                    searched only within +-3% of the expected period: a neighbour a semitone away gives no reading.
//                    High notes compare k periods at once (k * period >= 96 samples) so the sub-sample step stays small.
//              harm  the partials (reassigned instantaneous frequency of each h*f0 peak, f0 = inverse-variance mean of f_h/h).
//   part       heard  every voiced frame inside the span given
//              trim   the same without the attack and the release: frames before the pitch first comes within tol of the
//                     note's median, and after it last leaves it, are dropped (adaptive per note)
//              grow   the span widened by half its length each side (30-60 ms) and then cut to the frames that
//                     stay within 55 c of the note, joined to the middle of the span: the note's own sound, wherever the
//                     segmenter put its edges
//              grow-trim  both
//              vibrato    grow-trim, then the centre of a sinusoid fitted to the track (rate 3.5-8 Hz); a note shorter
//                     than one cycle uses the player's own depth and rate (`vibrato`, from long notes nearby)
//              whole  one estimate over the whole span (k periods at once, k doubling): the most cycles, no median

const TWO_PI = 2 * Math.PI;
const fftCache = new Map();
function tablesFor(n) {
  let t = fftCache.get(n);
  if (t) return t;
  const rev = new Uint32Array(n);
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; rev[i] = j; }
  const cos = new Float64Array(n / 2); const sin = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) { cos[k] = Math.cos((TWO_PI * k) / n); sin[k] = -Math.sin((TWO_PI * k) / n); }
  t = { rev, cos, sin }; fftCache.set(n, t);
  return t;
}
// In-place complex radix-2 FFT (forward, e^{-i...}).
export function fft(re, im) {
  const n = re.length; const { rev, cos, sin } = tablesFor(n);
  for (let i = 1; i < n; i++) { const j = rev[i]; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1; const step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0, w = 0; k < half; k++, w += step) {
        const a = i + k; const b = a + half;
        const vr = re[b] * cos[w] - im[b] * sin[w]; const vi = re[b] * sin[w] + im[b] * cos[w];
        re[b] = re[a] - vr; im[b] = im[a] - vi; re[a] += vr; im[a] += vi;
      }
    }
  }
}
const nextPow2 = (x) => { let n = 1; while (n < x) n <<= 1; return n; };
export const hzOf = (midi, a4 = 440) => a4 * 2 ** ((midi - 69) / 12);
export const centsOf = (hz, midi, a4 = 440) => 1200 * Math.log2(hz / hzOf(midi, a4));

function weightedMedian(vals, ws) {
  const idx = vals.map((_, i) => i).sort((a, b) => vals[a] - vals[b]);
  const total = ws.reduce((s, w) => s + w, 0); let acc = 0;
  for (const i of idx) { acc += ws[i]; if (acc >= total / 2) return vals[i]; }
  return vals[idx.at(-1)];
}
const median = (v) => { const s = v.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// STEP 1. f0 (Hz) of x[from, to) by harmonic reassignment around `f0` (Hz). null when no partial stands out.
// opts: maxHarmonic (24), maxHz (8000), window (cents, search half-width around h*f0, 40), keep (cents, 6 x the spread
// floor), pad (zero-padding factor, 2).
export function harmonicPitch(x, sr, from, to, f0, opts = {}) {
  const { maxHarmonic = 24, maxHz = 8000, window = 40, pad = 2, keepCents = 12 } = opts;
  from = Math.max(0, Math.floor(from)); to = Math.min(x.length, Math.floor(to));
  const m = to - from; if (m < 32 || !(f0 > 0)) return null;
  const n = nextPow2(m * pad); const re = new Float64Array(n); const im = new Float64Array(n);
  let energy = 0;
  for (let i = 0; i < m; i++) {
    const ph = (TWO_PI * (i + 0.5)) / m;
    const w = 0.5 - 0.5 * Math.cos(ph); const dw = (Math.PI / m) * Math.sin(ph); // dw/dn per sample
    const v = x[from + i]; re[i] = v * w; im[i] = v * dw; energy += v * v;
  }
  fft(re, im);
  // split the two real transforms: A = FFT(x w), B = FFT(x w')
  const binHz = sr / n; const top = Math.min(maxHz, 0.45 * sr);
  const H = Math.min(maxHarmonic, Math.floor(top / f0));
  const spec = (k) => { const j = (n - k) % n; return { ar: (re[k] + re[j]) / 2, ai: (im[k] - im[j]) / 2, br: (im[k] + im[j]) / 2, bi: (re[j] - re[k]) / 2 }; };
  const mag2 = (k) => { const j = (n - k) % n; const ar = (re[k] + re[j]) / 2; const ai = (im[k] - im[j]) / 2; return ar * ar + ai * ai; };
  const parts = [];
  let maxA = 0;
  const r = 2 ** (window / 1200);
  for (let h = 1; h <= H; h++) {
    const lo = Math.max(1, Math.floor((h * f0) / r / binHz)); const hi = Math.min(n / 2 - 1, Math.ceil((h * f0 * r) / binHz));
    let best = -1; let bm = 0;
    for (let k = lo; k <= hi; k++) { const v = mag2(k); if (v > bm) { bm = v; best = k; } }
    if (best < 0 || bm <= 0) continue;
    if (mag2(best - 1) > bm || mag2(best + 1) > bm) continue; // on the edge of the search: a slope, not a peak
    const s = spec(best);
    // reassigned frequency: omega = omega_k - Im(B / A) (B from the derivative window)
    const corr = (s.bi * s.ar - s.br * s.ai) / (s.ar * s.ar + s.ai * s.ai);
    const f = (best / n) * sr - (corr * sr) / TWO_PI;
    if (!(f > 0)) continue;
    const c = 1200 * Math.log2(f / (h * f0));
    if (Math.abs(c) > window) continue;
    parts.push({ h, f, a2: bm }); if (bm > maxA) maxA = bm;
  }
  if (!parts.length) return null;
  // the floor of the spectrum between the partials, to weigh a partial by how far it stands out
  const strong = parts.filter((p) => p.a2 > maxA * 1e-4);
  if (!strong.length) return null;
  const est = strong.map((p) => p.f / p.h); const ws = strong.map((p) => p.a2 * p.h * p.h);
  const mid = weightedMedian(est, ws);
  let sw = 0; let s = 0;
  const kept = [];
  for (let i = 0; i < strong.length; i++) {
    const c = 1200 * Math.log2(est[i] / mid);
    if (Math.abs(c) > keepCents) continue;
    kept.push({ c, w: ws[i], h: strong[i].h }); sw += ws[i]; s += ws[i] * est[i];
  }
  if (!sw) return null;
  const hz = s / sw;
  let v = 0; let w2 = 0;
  for (const k of kept) { const d = 1200 * Math.log2((k.c ? mid * 2 ** (k.c / 1200) : mid) / hz); v += k.w * d * d; w2 += k.w * k.w; }
  const spread = Math.sqrt(v / sw); // weighted std across partials, cents
  const nEff = (sw * sw) / w2;      // effective number of partials
  return { hz, spread, nEff, partials: kept.length, energy: energy / m };
}

// STEP 1b. The period itself (time domain), normalised square difference (McLeod & Wyvill 2005):
// n(lag) = 2 sum x[j] x[j+lag] / sum (x[j]^2 + x[j+lag]^2) over j in [from, from + w), maximised near k periods of `f0`
// (k > 1: k times the precision, needs the guess within 1/(2k) of a period), parabola through the peak.
// Returns { hz, clarity (n at the peak, 1 = a perfect repeat), energy } or null when the peak is on the edge of the search.
export function periodPitch(x, sr, from, to, f0, { k = 1, reach = 0.06 } = {}) {
  from = Math.max(0, Math.floor(from)); to = Math.min(x.length, Math.floor(to));
  const T = (k * sr) / f0; const lo = Math.max(2, Math.floor(T * (1 - reach))); const hi = Math.ceil(T * (1 + reach)) + 1;
  const w = to - from - hi; if (w < Math.max(16, (0.5 * sr) / f0)) return null;
  let e0 = 0; for (let j = from; j < from + w; j++) e0 += x[j] * x[j];
  let e1 = 0; for (let j = from + lo; j < from + lo + w; j++) e1 += x[j] * x[j];
  const nsdf = new Float64Array(hi - lo + 1); let best = -1;
  for (let lag = lo; lag <= hi; lag++) {
    if (lag > lo) { const out = x[from + lag - 1]; const inn = x[from + lag + w - 1]; e1 += inn * inn - out * out; }
    let r = 0; for (let j = from; j < from + w; j++) r += x[j] * x[j + lag];
    const m = e0 + e1; nsdf[lag - lo] = m > 0 ? (2 * r) / m : 0;
    if (best < 0 || nsdf[lag - lo] > nsdf[best]) best = lag - lo;
  }
  if (best <= 0 || best >= nsdf.length - 1 || !(e0 > 0)) return null;
  const a = nsdf[best - 1]; const b = nsdf[best]; const c = nsdf[best + 1]; const den = a - 2 * b + c;
  const off = den < 0 ? (0.5 * (a - c)) / den : 0;
  return { hz: (k * sr) / (lo + best + off), clarity: b - 0.25 * (a - c) * off, energy: e0 / w };
}

// STEP 2. A track over short frames: 'per' frames integrate `periods` periods (at least 4 ms) at a lag of k periods,
// hop one period (at least 2.5 ms); 'harm' frames are 4 periods long (at least 256 samples), hop a quarter of that.
export function pitchTrack(x, sr, from, to, f0, { estimator = 'per', periods = 2, reach = 0.03, ...opts } = {}) {
  const T = sr / f0; const out = [];
  if (estimator === 'harm') {
    const len = Math.max(256, Math.round(4 * T)); const hop = Math.max(32, Math.round(len / 4));
    if (to - from < len) { const one = harmonicPitch(x, sr, from, to, f0, { window: 25, ...opts }); return one ? [{ t: (from + to) / 2 / sr, clarity: 1, ...one }] : []; }
    for (let a = from; a + len <= to; a += hop) { const r = harmonicPitch(x, sr, a, a + len, f0, { window: 25, ...opts }); if (r) out.push({ t: (a + len / 2) / sr, clarity: 1, ...r }); }
    return out;
  }
  const k = Math.max(1, Math.ceil(96 / T)); const w = Math.max(Math.round(periods * T), Math.round(0.004 * sr));
  const len = w + Math.ceil(k * T * (1 + reach)) + 2; const hop = Math.max(Math.round(T), Math.round(0.0025 * sr));
  if (to - from < len) {
    // shorter than one frame: one reading over all of it, with as many periods at once as fit
    let kk = k; while (kk > 1 && to - from < kk * T * (1 + reach) + T) kk--;
    const one = periodPitch(x, sr, from, to, f0, { k: kk, reach });
    return one ? [{ t: (from + to) / 2 / sr, ...one, w: to - from }] : [];
  }
  for (let a = from; a + len <= to; a += hop) { const r = periodPitch(x, sr, a, a + len, f0, { k, reach }); if (r) out.push({ t: (a + len / 2) / sr, ...r, w }); }
  return out;
}

// STEP 5. Sinusoid + centre fitted to (t, cents) by least squares over a rate grid; or with depth and rate given, only the
// centre and phase.
export function vibratoCentre(ts, cs, ws, { rate = null, depth = null, rates = [3.5, 8] } = {}) {
  const n = ts.length; if (n < 3) return null;
  const sw = ws.reduce((a, b) => a + b, 0);
  const mean = ws.reduce((a, w, i) => a + w * cs[i], 0) / sw;
  const span = ts[n - 1] - ts[0];
  let best = null;
  const tryRate = (r) => {
    // weighted LS for c = mu + a sin + b cos
    let S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; const y = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const ph = TWO_PI * r * (ts[i] - ts[0]); const v = [1, Math.sin(ph), Math.cos(ph)];
      for (let a = 0; a < 3; a++) { y[a] += ws[i] * v[a] * cs[i]; for (let b = 0; b < 3; b++) S[a][b] += ws[i] * v[a] * v[b]; }
    }
    const sol = solve3(S, y); if (!sol) return;
    let err = 0; for (let i = 0; i < n; i++) { const ph = TWO_PI * r * (ts[i] - ts[0]); const d = cs[i] - (sol[0] + sol[1] * Math.sin(ph) + sol[2] * Math.cos(ph)); err += ws[i] * d * d; }
    const amp = Math.hypot(sol[1], sol[2]);
    if (!best || err < best.err) best = { mu: sol[0], amp, rate: r, err: err / sw };
  };
  if (rate && depth && span * rate < 1) {
    // too short for a free fit: known depth and rate, fit the phase and the centre
    for (let p = 0; p < 24; p++) {
      const ph0 = (TWO_PI * p) / 24; let s = 0;
      for (let i = 0; i < n; i++) s += ws[i] * (cs[i] - depth * Math.sin(TWO_PI * rate * (ts[i] - ts[0]) + ph0));
      const mu = s / sw; let err = 0;
      for (let i = 0; i < n; i++) { const d = cs[i] - mu - depth * Math.sin(TWO_PI * rate * (ts[i] - ts[0]) + ph0); err += ws[i] * d * d; }
      if (!best || err < best.err) best = { mu, amp: depth, rate, err: err / sw };
    }
    // a known vibrato may also be absent on this note: keep the plain mean when it fits as well
    let e0 = 0; for (let i = 0; i < n; i++) e0 += ws[i] * (cs[i] - mean) ** 2;
    if (e0 / sw <= best.err * 1.2) return null; // no sign of it on this note: the plain median
    return { ...best, fixed: true };
  }
  if (span * rates[0] < 1) return null;
  for (let r = rates[0]; r <= rates[1] + 1e-9; r += 0.25) tryRate(r);
  if (!best || best.amp < 5) return null;
  return best;
}
function solve3(A, b) {
  const m = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < 3; c++) {
    let p = c; for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-12) return null; [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < 3; r++) if (r !== c) { const f = m[r][c] / m[c][c]; for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k]; }
  }
  return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}

// Uncertainty: sigma (cents) from what the measurement itself shows, the 90% half-width = cal * sigma.
//   noise  the median's own scatter: 1.2533 * 1.4826 * MAD / sqrt(independent frames)
//   edge   how far the median moves when a quarter of the note is dropped at either end (where the note's edges are
//          is not known exactly; a note whose pitch moves has a big edge term)
//   floor  what is left (the truth's own noise, tuning drift inside a frame)
// Fitted on half of the urmp design pieces, checked on the other half (tools/short-notes-bench.mjs --calibrate).
//   short  a term that falls with the periods measured (u.short / periods)
//   agree  the largest disagreement with the other readings of the same note (the heard span alone, the engine's own)
export const UNCERTAINTY = { floor: 1.5, noise: 1, edge: 1, short: 0, agree: 0, cal: 1.645 };
export function sigmaOf({ mad, nIndep, edge, periods, disagree }, u = UNCERTAINTY) {
  const noise = (u.noise * 1.2533 * 1.4826 * (mad ?? 0)) / Math.sqrt(Math.max(1, nIndep ?? 1));
  const e = u.edge * (edge ?? 0); const sh = (u.short ?? 0) / Math.max(1, periods ?? 1); const ag = (u.agree ?? 0) * (disagree ?? 0);
  return Math.sqrt(u.floor * u.floor + noise * noise + e * e + sh * sh + ag * ag);
}

const centsAt = (f, ref) => 1200 * Math.log2(f.hz / ref);
// The centre of a set of frames and how sure it is.
function centreOf(frames, ref, dur, w) {
  const cs = frames.map((f) => centsAt(f, ref));
  const m = median(cs); const mad = median(cs.map((c) => Math.abs(c - m)));
  const n = cs.length; const q = Math.floor(n / 4);
  let edge = 0;
  if (n >= 4) for (const sub of [cs.slice(q), cs.slice(0, n - q)]) edge = Math.max(edge, Math.abs(median(sub) - m));
  const nIndep = Math.max(1, Math.min(n, dur / Math.max(w, 1e-4)));
  return { c: m, mad, edge, nIndep, n };
}
// Voiced frames: clear enough and within 35 dB of the loudest.
function voiced(track, { clarity = 0.6, floorDb = 35 } = {}) {
  if (!track.length) return [];
  const top = Math.max(...track.map((f) => f.energy));
  return track.filter((f) => f.clarity >= clarity && f.energy >= top * 10 ** (-floorDb / 10));
}
// (c) attack and release off: from each end, drop frames until one is within tol of the median.
function trimmed(frames, ref, tol = 20) {
  if (frames.length < 3) return frames;
  const cs = frames.map((f) => centsAt(f, ref)); const m = median(cs);
  const t = Math.max(tol, 2 * median(cs.map((c) => Math.abs(c - m))));
  let a = 0; let b = frames.length - 1;
  while (a < b && Math.abs(cs[a] - m) > t) a++;
  while (b > a && Math.abs(cs[b] - m) > t) b--;
  return frames.slice(a, b + 1);
}
// The run of frames within `tol` of the note that holds the middle of [s, e].
function grown(frames, ref, s, e, tol = 55) {
  if (!frames.length) return frames;
  const inside = frames.filter((f) => f.t >= s && f.t <= e);
  const m = median((inside.length ? inside : frames).map((f) => centsAt(f, ref)));
  const mid = (s + e) / 2; let at = 0;
  for (let i = 1; i < frames.length; i++) if (Math.abs(frames[i].t - mid) < Math.abs(frames[at].t - mid)) at = i;
  const ok = (f) => Math.abs(centsAt(f, ref) - m) <= tol;
  if (!ok(frames[at])) { let best = -1; for (let i = 0; i < frames.length; i++) if (ok(frames[i]) && frames[i].t >= s && frames[i].t <= e && (best < 0 || Math.abs(frames[i].t - mid) < Math.abs(frames[best].t - mid))) best = i; if (best < 0) return []; at = best; }
  let a = at; let b = at; const gap = 2.5 * (frames[1]?.t - frames[0]?.t || 0.01);
  while (a > 0 && ok(frames[a - 1]) && frames[a].t - frames[a - 1].t <= gap) a--;
  while (b < frames.length - 1 && ok(frames[b + 1]) && frames[b + 1].t - frames[b].t <= gap) b++;
  return frames.slice(a, b + 1);
}

// THE CALL. `start`/`end` (seconds) = the heard note the press plays; `midi` = the printed note; `guessCents` = the engine's
// own reading against it (only to find the period). Returns cents against the printed note at `a4`.
export const METHODS = ['per:heard', 'per:trim', 'per:grow', 'per:grow-trim', 'per:vibrato', 'per:whole', 'harm:heard', 'harm:whole'];
export const DEFAULT_METHOD = 'per:grow-trim';
export function measureNoteCents(samples, sr, { start, end, midi, a4 = 440, guessCents = 0, method = DEFAULT_METHOD, vibrato = null, uncertainty = UNCERTAINTY, voicing = {}, reach = 0.03 } = {}) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start) || !Number.isFinite(midi)) return null;
  const [estimator, part] = method.split(':');
  const ref = hzOf(midi, a4);
  let from = Math.max(0, Math.round(start * sr)); let to = Math.min(samples.length, Math.round(end * sr));
  if (to - from < 64) return null;
  const guess = ref * 2 ** ((Number.isFinite(guessCents) ? Math.max(-80, Math.min(80, guessCents)) : 0) / 1200);
  // the guess refined over the span with a wide search; kept only when it lands near the guess
  let f0 = guess;
  const first = estimator === 'harm' ? harmonicPitch(samples, sr, from, to, guess, { maxHarmonic: 6, window: 60 }) : periodPitch(samples, sr, from, to, guess, { reach: 0.06 });
  if (first && Math.abs(1200 * Math.log2(first.hz / guess)) < 60) f0 = first.hz;
  const periods = ((to - from) / sr) * ref;
  const done = (c, extra) => {
    const sigma = sigmaOf({ ...extra, periods }, uncertainty);
    return { cents: c, sigma, plusMinus: uncertainty.cal * sigma, periods, method, ...extra };
  };
  if (part === 'whole') {
    let r = estimator === 'harm' ? harmonicPitch(samples, sr, from, to, f0, { window: 25 }) : periodPitch(samples, sr, from, to, f0, { reach: 0.03 });
    if (!r) return null;
    if (estimator === 'per') for (let k = 2; k <= 8 && to - from >= (2 * k + 1) * (sr / r.hz); k *= 2) { const r2 = periodPitch(samples, sr, from, to, r.hz, { k, reach: 0.4 / k }); if (!r2) break; r = r2; }
    return done(1200 * Math.log2(r.hz / ref), { mad: 0, edge: 0, nIndep: 1, frames: 1, ms: (1000 * (to - from)) / sr });
  }
  const growBy = part.startsWith('grow') || part === 'vibrato' ? Math.min(Math.max(0.5 * (to - from), 0.03 * sr), 0.06 * sr) : 0;
  const a = Math.max(0, Math.round(from - growBy)); const b = Math.min(samples.length, Math.round(to + growBy));
  const track = voiced(pitchTrack(samples, sr, a, b, f0, { estimator, reach }), voicing);
  if (!track.length) return null;
  let fs = growBy ? grown(track, ref, start, end) : track.filter((f) => f.t >= start - 1e-9 && f.t <= end + 1e-9);
  if (!fs.length) fs = track;
  if (part.endsWith('trim') || part === 'vibrato') fs = trimmed(fs, ref);
  const w = (fs[0].w ?? Math.max(256, 4 * (sr / f0))) / sr;
  const dur = fs.length > 1 ? fs.at(-1).t - fs[0].t + w : w;
  const c = centreOf(fs, ref, dur, w);
  const extra = { mad: c.mad, edge: c.edge, nIndep: c.nIndep, frames: c.n, ms: 1000 * dur, from: fs[0].t, to: fs.at(-1).t };
  if (part === 'vibrato' && fs.length >= 3) {
    const v = vibratoCentre(fs.map((f) => f.t), fs.map((f) => centsAt(f, ref)), fs.map(() => 1), vibrato ?? {});
    if (v) return done(v.mu, { ...extra, vibratoDepth: v.amp, vibratoRate: v.rate });
  }
  return done(c.c, extra);
}

export const judgeable = (r, limit = 5) => !!r && Number.isFinite(r.plusMinus) && r.plusMinus <= limit;

// THE FUNCTION THE DISPLAY CALLS (not wired into the app yet). The press gives:
//   start, end     the heard note it plays (the segmenter's span)
//   nextStart      the heard start of the next score note in the alignment (null when there is none)
//   midi           the PRINTED note (a scanned page: the pitch the reader printed, see wave4/gaps)
//   engineCents    the engine's own reading of this note against the printed note (100 * (heard midi - midi) + cents)
// The reading is the time-median of a two-period track over [start, nextStart] (the note's sound to the next onset: the
// segmenter often ends a note early), cut to the frames within +-3% of the note's period. Its +- grows with the track's
// scatter, how much the median moves without a quarter of the note, how few periods there were, and how far the reading
// is from the same measure on [start, end] and from the engine's reading. judgeable = +- <= 5 c.
// The periods term counts the periods of the HEARD note [start, end] when that is shorter than the span: a note the segmenter
// heard short is trusted less even when its sound runs on (with short 100 nothing under ~33 heard periods is judgeable:
// below that the +- was too small, 64-83% inside instead of 90).
// Fitted (session 3, urmp4): tools/short-notes-report.mjs --calibrate combo:per:heard --heard-periods --undisputed on the even
// urmp design pieces (92.7% inside at +-<=5), checked on the odd (92.6%); the fit on the odd pieces agrees except agree 1.
export const NOTE_CENTS_UNCERTAINTY = { floor: 0.25, noise: 0.25, edge: 0.25, short: 100, agree: 1.5, cal: 1.645 };
// THE SAME SPAN READ WHOLE (`whole`, on by default; wave 4 scanfix). The reading above is the MEDIAN of two-period frames. Where
// two sounds beat inside the note (a string ringing on under it, the note before still sounding) the short frames swing and
// their median can sit off the note while every frame-based witness above agrees with it (the engine's frames are periods
// too). Two readings of the whole span at once come back with it: by the period (per:whole, k periods at once: `wholeCents`)
// and by the partials (harm:whole: `partialsCents`); `split` = |wholeCents - cents|. note-verdict.js (outvoted) does not colour
// a note both of them contradict. The case: design 2221 (cello), printed D4 at 103.91 s on a strip-read scan, -5.5 c flat
// (+-3.0) where SwiftF0 reads +6.4; whole +4.9, partials +6.1. `whole: 'pm'` instead widens the +- to the split wherever it is
// over `limit`: MEASURED and not taken (urmp notation, route old, all pieces: 128 note-cents colours refused, median error
// 0.8 c; unseen coloured 55.4 -> 54.4). `whole: false`: neither reading. The +- and `judgeable` are unchanged by default.
// CPU: one NSDF per k (k = 1, 2, 4, 8) and one FFT over the span, only on notes the gate already refused.
export function noteCents(samples, sr, { start, end, nextStart = null, midi, a4 = 440, engineCents = null, limit = 5, uncertainty = NOTE_CENTS_UNCERTAINTY, reach = 0.03, whole = true } = {}) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) return null;
  const guessCents = Number.isFinite(engineCents) && Math.abs(engineCents) < 80 ? engineCents : 0;
  const ioiEnd = Number.isFinite(nextStart) && nextStart > start + 0.02 ? Math.min(nextStart, start + 4) : end;
  const main = measureNoteCents(samples, sr, { start, end: ioiEnd, midi, a4, guessCents, method: 'per:heard', uncertainty, reach });
  if (!main) return null;
  const others = [];
  if (ioiEnd !== end) { const h = measureNoteCents(samples, sr, { start, end, midi, a4, guessCents, method: 'per:heard', uncertainty, reach }); if (h) others.push(h.cents); }
  if (Number.isFinite(engineCents) && Math.abs(engineCents - main.cents) < 100) others.push(engineCents);
  const disagree = others.length ? Math.max(...others.map((c) => Math.abs(c - main.cents))) : 0;
  const heardPeriods = (end - start) * hzOf(midi, a4);
  const sigma = sigmaOf({ mad: main.mad, nIndep: main.nIndep, edge: main.edge, periods: Math.min(main.periods, heardPeriods), disagree }, uncertainty);
  let plusMinus = uncertainty.cal * sigma;
  let wholeCents = null;
  let partialsCents = null;
  // the whole-span readings only where they can matter: a +- already over the limit is refused anyway (the 'rhythm' widening
  // only raises it), and they cost 5-13x the frames' reading (code review: 1.5 s note 6 -> 77 ms on the laptop)
  if (whole && (whole === 'pm' || plusMinus <= limit)) {
    const w = measureNoteCents(samples, sr, { start, end: ioiEnd, midi, a4, guessCents: main.cents, method: 'per:whole', uncertainty, reach });
    if (w && Number.isFinite(w.cents)) {
      wholeCents = w.cents;
      if (whole === 'pm' && Math.abs(w.cents - main.cents) > limit) plusMinus = Math.max(plusMinus, Math.abs(w.cents - main.cents));
    }
    const h = measureNoteCents(samples, sr, { start, end: ioiEnd, midi, a4, guessCents: main.cents, method: 'harm:whole', uncertainty, reach });
    if (h && Number.isFinite(h.cents)) partialsCents = h.cents;
  }
  const split = Number.isFinite(wholeCents) ? Math.abs(wholeCents - main.cents) : null;
  return { ...main, method: 'note-cents', heardPeriods, disagree, wholeCents, partialsCents, split, sigma, plusMinus, judgeable: plusMinus <= limit };
}

// THE UNION (the lead's decision, session 3): today's verdict wherever today's gate (tools/cents-bench-math: match, alone,
// IQR < 40, fits the written length, >= 50 periods / >= 80 below C3) judges the note; the new reading only where that gate
// refuses the note for its LENGTH alone, and only when its own +- <= limit. Everything else stays grey.
//   today    { judged, tooShort, cents }   tooShort = every test of the gate passes except the length floor
//   measure  a noteCents() result, or a function returning one (called only when it is needed: the CPU is spent only on
//            the notes today cannot read)
// -> { cents, plusMinus, source: 'today' | 'note-cents' | null, judgeable, measure? }
export function unionCents(today, measure, { limit = 5 } = {}) {
  if (today?.judged && Number.isFinite(today.cents)) return { cents: today.cents, plusMinus: limit, source: 'today', judgeable: true };
  if (!today?.tooShort) return { cents: null, plusMinus: null, source: null, judgeable: false };
  const m = typeof measure === 'function' ? measure() : measure;
  if (m && Number.isFinite(m.cents) && m.plusMinus <= limit) return { cents: m.cents, plusMinus: m.plusMinus, source: 'note-cents', judgeable: true, measure: m };
  return { cents: null, plusMinus: m?.plusMinus ?? null, source: null, judgeable: false, measure: m ?? null };
}
