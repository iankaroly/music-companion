// OVERTONE PITCH: the cents of a SHORT note read from its overtones (wave 4, tuning track, lead's addition A).
// A separate step after the pitch engine (src/audio/yin.js untouched). Only meant for notes too short for the period track
// of note-pitch.js (under ~33 heard periods). On such a note partial k has k times the cycles of the fundamental, so the
// same error in Hz is k times smaller in cents: a joint fit of f0 to partials 1..8 over the note's whole span.
//
//   partialsOf(x, sr, from, to, f0, opts) -> [{ h, f, a2, snr }]   one window over [from, to) samples, Hann + its derivative,
//        the reassigned frequency of the strongest bin within half a partial spacing of h * f0, its power and its SNR
//        against the spectrum's floor between the partials
//   fitPartials(parts, ref, opts) -> { cents, scatter, se, nEff, n, beta }   weighted least squares of the partials' cents
//        (cents of f_h / (h * ref)) to one centre (and with `inharmonic` a stiffness term beta * h^2), weights h^2 * SNR
//        (Cramer-Rao: the Hz error of a partial ~ 1/sqrt(SNR), in cents of f0 / h) or SNR alone, partials beyond `keep` c
//        of the weighted median dropped
//   overtoneCents(samples, sr, { start, end, nextStart, midi, a4, engineCents, ... }) -> reading + its own +- (below)

import { fft, hzOf, periodPitch } from './note-pitch.js';

const TWO_PI = 2 * Math.PI;
const nextPow2 = (x) => { let n = 1; while (n < x) n <<= 1; return n; };
const medianOf = (v) => { const s = v.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return NaN; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export function partialsOf(x, sr, from, to, f0, { hMax = 8, pad = 4, maxHz = 6000 } = {}) {
  from = Math.max(0, Math.floor(from)); to = Math.min(x.length, Math.floor(to));
  const m = to - from; if (m < 64 || !(f0 > 0)) return [];
  const n = nextPow2(m * pad); const re = new Float64Array(n); const im = new Float64Array(n);
  let mean = 0; for (let i = 0; i < m; i++) mean += x[from + i]; mean /= m;
  for (let i = 0; i < m; i++) {
    const ph = (TWO_PI * (i + 0.5)) / m;
    const w = 0.5 - 0.5 * Math.cos(ph); const dw = (Math.PI / m) * Math.sin(ph);
    const v = x[from + i] - mean; re[i] = v * w; im[i] = v * dw;
  }
  fft(re, im);
  const binHz = sr / n;
  const mag2 = (k) => { const j = (n - k) % n; const ar = (re[k] + re[j]) / 2; const ai = (im[k] - im[j]) / 2; return ar * ar + ai * ai; };
  const H = Math.max(1, Math.min(hMax, Math.floor(Math.min(maxHz, 0.45 * sr) / f0)));
  // the floor: median power of the bins further than 0.3 f0 from every partial, up to (H + 0.5) f0
  const floorBins = [];
  for (let k = Math.max(1, Math.floor((0.5 * f0) / binHz)); k <= Math.min(n / 2 - 1, Math.ceil(((H + 0.5) * f0) / binHz)); k++) {
    const r = (k * binHz) / f0; if (Math.abs(r - Math.round(r)) > 0.3) floorBins.push(mag2(k));
  }
  const floor = Math.max(medianOf(floorBins) || 0, 1e-30);
  const out = [];
  for (let h = 1; h <= H; h++) {
    const lo = Math.max(1, Math.floor(((h - 0.45) * f0) / binHz)); const hi = Math.min(n / 2 - 2, Math.ceil(((h + 0.45) * f0) / binHz));
    let best = -1; let bm = 0;
    for (let k = lo; k <= hi; k++) { const v = mag2(k); if (v > bm) { bm = v; best = k; } }
    if (best <= lo || best >= hi || !(bm > 0)) continue; // on the edge of the search: a slope, not a peak
    const j = (n - best) % n;
    const ar = (re[best] + re[j]) / 2; const ai = (im[best] - im[j]) / 2; const br = (im[best] + im[j]) / 2; const bi = (re[j] - re[best]) / 2;
    const corr = (bi * ar - br * ai) / (ar * ar + ai * ai);
    const f = best * binHz - (corr * sr) / TWO_PI;
    if (!(f > 0) || Math.abs(f - h * f0) > 0.45 * f0) continue;
    out.push({ h, f, a2: bm, snr: bm / floor });
  }
  return out;
}

export function fitPartials(parts, ref, { hMin = 1, hMax = 8, minSnr = 30, keep = 25, inharmonic = false, snrCap = 1e4, weight = 'h2snr' } = {}) {
  // weight 'h2snr' = h^2 * SNR (the noise-limited optimum), 'snr' = SNR only (measured better on real short notes: the
  // error of a high partial is not noise but the note's pitch moving, which does not shrink with h)
  let use = parts.filter((p) => p.h >= hMin && p.h <= hMax && p.snr >= minSnr).map((p) => ({ h: p.h, c: 1200 * Math.log2(p.f / (p.h * ref)), w: (weight === 'snr' ? 1 : p.h * p.h) * Math.min(p.snr, snrCap) }));
  if (use.length < 2) return null;
  // robust start: weighted median, partials more than `keep` c from it dropped
  const sorted = [...use].sort((a, b) => a.c - b.c); const tot = use.reduce((s, p) => s + p.w, 0);
  let acc = 0; let wm = sorted.at(-1).c; for (const p of sorted) { acc += p.w; if (acc >= tot / 2) { wm = p.c; break; } }
  use = use.filter((p) => Math.abs(p.c - wm) <= keep);
  if (use.length < 2) return null;
  let cents; let beta = 0;
  const sw = use.reduce((s, p) => s + p.w, 0);
  if (inharmonic && use.length >= 4) {
    // c_h = c0 + beta h^2, weighted LS
    let S1 = 0; let Sx = 0; let Sxx = 0; let Sy = 0; let Sxy = 0;
    for (const p of use) { const x2 = p.h * p.h; S1 += p.w; Sx += p.w * x2; Sxx += p.w * x2 * x2; Sy += p.w * p.c; Sxy += p.w * x2 * p.c; }
    const det = S1 * Sxx - Sx * Sx;
    if (det > 0) { beta = Math.max(0, (S1 * Sxy - Sx * Sy) / det); cents = (Sy - beta * Sx) / S1; } else cents = Sy / S1;
  } else cents = use.reduce((s, p) => s + p.w * p.c, 0) / sw;
  const res = use.map((p) => p.c - cents - beta * p.h * p.h);
  const scatter = Math.sqrt(use.reduce((s, p, i) => s + p.w * res[i] * res[i], 0) / sw);
  const w2 = use.reduce((s, p) => s + p.w * p.w, 0); const nEff = (sw * sw) / w2;
  const se = scatter / Math.sqrt(Math.max(1, nEff - 1));
  // unweighted spread of the strongest partials' readings (the plain agreement)
  const maxDev = Math.max(...res.map(Math.abs));
  return { cents, scatter, se, nEff, n: use.length, beta, maxDev, hs: use.map((p) => p.h) };
}

// THE CALL (an option, not wired into the app). Same inputs as noteCents (note-pitch.js): the heard note [start, end], the
// next note's heard start, the PRINTED midi, the engine's own cents. Span = [start, nextStart] (capped at 4 s), like noteCents.
// The reading = the partials' joint centre over the whole span (fitPartials, h 1..8). Its +- comes from what the partials
// themselves show:
//   se       the partials' weighted scatter about the centre / sqrt(effective partials - 1)  (partial agreement)
//   half     how far the centre moves between the first and the second half of the span (the pitch moving inside the note)
//   disagree how far the reading is from the period-track reading of the same span and from the engine's own
//   short    a term falling with the heard periods
// sigma^2 = floor^2 + (se*k)^2 + (half*k)^2 + (agree*disagree)^2 + (short/periods)^2, x1.645. judgeable = +- <= limit.
// MEASURED (~/data/sync-bench/wave4/tuning/REPORT.md, urmp design, cross-fitted): as a READING it is worse than the period
// track (noteCents) on notes under 33 heard periods (|p90| 20.0 vs 17.4, median 4.4 vs 2.3 c on the notes today refuses for
// length). The partials are 36 dB above the floor (noise alone would give ~0.06 c), but a short note's pitch moves (its two
// halves differ by 7 c median): the error is the note, not the noise, and does not shrink with h. With this +- it judges
// 15% of 20-33-period notes at |p90| 5.7, 85% inside: NOT good enough to show. An option and a label check only.
// Constants: the fit on the even urmp pieces (floor 1, se 1, half 0, agree 1, short 50); half 0.2 is added BY HAND above
// the fit (it chose 0): a short glide must not be judged on partial agreement alone.
export const OVERTONE_UNCERTAINTY = { floor: 1, se: 1, half: 0.2, agree: 1, short: 50, cal: 1.645 };
export function overtoneCents(samples, sr, { start, end, nextStart = null, midi, a4 = 440, engineCents = null, periodCents = null, limit = 5,
  uncertainty = OVERTONE_UNCERTAINTY, fit = { hMin: 1, hMax: 8, weight: 'snr' } } = {}) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start) || !Number.isFinite(midi)) return null;
  const ref = hzOf(midi, a4);
  const spanEnd = Number.isFinite(nextStart) && nextStart > start + 0.02 ? Math.min(nextStart, start + 4) : end;
  const from = Math.max(0, Math.round(start * sr)); const to = Math.min(samples.length, Math.round(spanEnd * sr));
  if (to - from < 64) return null;
  const g = Number.isFinite(engineCents) && Math.abs(engineCents) < 80 ? engineCents : 0;
  let f0 = ref * 2 ** (g / 1200);
  const p1 = periodPitch(samples, sr, from, to, f0, { reach: 0.06 });
  if (p1 && Math.abs(1200 * Math.log2(p1.hz / f0)) < 60) f0 = p1.hz;
  const whole = fitPartials(partialsOf(samples, sr, from, to, f0), ref, fit);
  if (!whole) return null;
  const mid = Math.round((from + to) / 2);
  const fa = fitPartials(partialsOf(samples, sr, from, mid, f0), ref, fit); const fb = fitPartials(partialsOf(samples, sr, mid, to, f0), ref, fit);
  const half = fa && fb ? Math.abs(fa.cents - fb.cents) : 50;
  const others = [periodCents, engineCents].filter((c) => Number.isFinite(c) && Math.abs(c - whole.cents) < 100);
  const disagree = others.length ? Math.max(...others.map((c) => Math.abs(c - whole.cents))) : 0;
  const heardPeriods = (end - start) * ref; const periods = Math.min(heardPeriods, ((to - from) / sr) * ref);
  const u = uncertainty;
  const sigma = Math.sqrt(u.floor ** 2 + (u.se * whole.se) ** 2 + (u.half * half) ** 2 + (u.agree * disagree) ** 2 + ((u.short ?? 0) / Math.max(1, periods)) ** 2);
  const plusMinus = u.cal * sigma;
  return { cents: whole.cents, plusMinus, sigma, judgeable: plusMinus <= limit, method: 'overtone', se: whole.se, scatter: whole.scatter, nEff: whole.nEff,
    partials: whole.n, half, disagree, periods, heardPeriods };
}
