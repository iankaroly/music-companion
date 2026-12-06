// KNOWN-DETUNE BENCH, the pure parts (tools/detune-bench.mjs is the driver; tools/detune-README.md says what it measures).
//
//   shiftWhole   the whole take pitch-shifted by a known number of cents with the length kept: rubberband, R3 engine with its
//                short window (--fine --window-short). MEASURED on steady harmonic tones (tools/detune-bench.mjs --selfcheck and
//                the scratch runs of 2026-12-06), 0.2 s windows read back from 20 ms after an onset, 1680 windows, 73-1568 Hz:
//                  --fine --window-short                 worst 0.40 c (a +-0.35 c ripple on a 73 Hz tone), onsets kept
//                  --fine (the CLI's R3 default)         worst 7.5 c: rare jumps of 2-7 c at 0.8-1.6 kHz (its multi-band windows)
//                  --fine --realtime --pitch-hq          worst 10.1 c, the same kind; --realtime alone 7.4 c
//                  --fast (R2)                           did not shift by the ratio asked (off by 7-30 c): not usable here
//   splice       the take with only some notes' label windows taken from shifted copies, short raised-cosine crossfades
//                INSIDE each window: outside every window the samples are the original's, bit for bit
//   exactHz      the frequency of a steady partial by maximising a long Blackman-Harris DTFT (sub-0.01 c on a clean tone):
//                the read-back the shifter is checked with, nothing the app uses
//   harmonicTone a synthetic tone with harmonics, for the shifter's self-check
// Measuring only: nothing here is imported by src/.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export const RUBBERBAND = process.env.RUBBERBAND ?? '/opt/homebrew/bin/rubberband';

// float32 mono WAV
export function writeWavF32(path, samples, sr) {
  const n = samples.length; const b = Buffer.alloc(44 + 4 * n);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + 4 * n, 4); b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii'); b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(32, 34);
  b.write('data', 36, 'ascii'); b.writeUInt32LE(4 * n, 40);
  for (let i = 0; i < n; i++) b.writeFloatLE(samples[i], 44 + 4 * i);
  writeFileSync(path, b);
}

export function readWavF32(path) {
  const b = readFileSync(path); let p = 12; let fmt = null;
  while (p + 8 <= b.length) {
    const tag = b.toString('ascii', p, p + 4); const size = b.readUInt32LE(p + 4);
    if (tag === 'fmt ') fmt = { f: b.readUInt16LE(p + 8), ch: b.readUInt16LE(p + 10), sr: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
    else if (tag === 'data') {
      const bytes = fmt.bits / 8; const n = Math.floor(Math.min(size, b.length - p - 8) / (bytes * fmt.ch));
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let c = 0; c < fmt.ch; c++) {
          const o = p + 8 + (i * fmt.ch + c) * bytes;
          s += fmt.f === 3 ? b.readFloatLE(o) : fmt.bits === 16 ? b.readInt16LE(o) / 32768 : fmt.bits === 24 ? b.readIntLE(o, 3) / 8388608 : b.readInt32LE(o) / 2147483648;
        }
        out[i] = s / fmt.ch;
      }
      return { samples: out, sr: fmt.sr };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error(`${path}: no data`);
}

/**
 * The whole take shifted by `cents`, the same length (rubberband keeps time; R3 = --fine). Deterministic: the same input
 * gives the same bytes. Returns a Float32Array of samples.length.
 */
export const ENGINE = Object.freeze(['--fine', '--window-short']);
// cents 0 with `force`: the take through the shifter at a ratio of exactly 1 (the null control: resynthesis, no shift)
export function shiftWhole(samples, sr, cents, { engine = ENGINE, force = false } = {}) {
  if (cents === 0 && !force) return Float32Array.from(samples);
  const dir = mkdtempSync(join(tmpdir(), 'detune-'));
  try {
    const a = join(dir, 'in.wav'); const b = join(dir, 'out.wav');
    writeWavF32(a, samples, sr);
    const args = ['-q', ...engine, '--frequency', String(2 ** (cents / 1200)), a, b];
    const r = spawnSync(RUBBERBAND, args, { encoding: 'utf8', maxBuffer: 1 << 24 });
    if (r.status !== 0) throw new Error(`rubberband ${args.join(' ')}: ${r.stderr}`);
    const out = readWavF32(b).samples;
    // rubberband's output is the input's length to within a block; pad or cut to the exact length (time is kept)
    const exact = new Float32Array(samples.length);
    exact.set(out.subarray(0, Math.min(out.length, samples.length)));
    return exact;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/**
 * The take with each window [start, end) (seconds) taken from `copies.get(window.cents)`, faded in and out over `ramp`
 * seconds (raised cosine) INSIDE the window, never longer than a quarter of it. Outside every window: the original samples.
 * windows must not overlap.
 */
export function splice(samples, sr, windows, copies, { ramp = 0.01 } = {}) {
  const out = Float32Array.from(samples);
  for (const w of windows) {
    const src = copies.get(w.cents);
    if (!src) throw new Error(`no copy shifted by ${w.cents}`);
    const a = Math.max(0, Math.round(w.start * sr)); const b = Math.min(samples.length, Math.round(w.end * sr));
    if (b <= a) continue;
    const r = Math.max(1, Math.min(Math.round(ramp * sr), Math.floor((b - a) / 4)));
    for (let i = a; i < b; i++) {
      const k = Math.min(i - a, b - 1 - i);
      const g = k >= r ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * (k + 0.5)) / r);
      out[i] = (1 - g) * samples[i] + g * src[i];
    }
  }
  return out;
}

// --- the exact read-back ---------------------------------------------------------------------------------------------

/** |DTFT| of x[a..b) at frequency f, Blackman-Harris window (the window kept per length; the phasor turned by recurrence). */
const windows = new Map();
function windowOf(n) {
  if (!windows.has(n)) {
    const w = new Float64Array(n);
    for (let i = 0; i < n; i++) { const t = (2 * Math.PI * i) / (n - 1); w[i] = 0.35875 - 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) - 0.01168 * Math.cos(3 * t); }
    if (windows.size > 8) windows.clear();
    windows.set(n, w);
  }
  return windows.get(n);
}
function dtftMag(x, sr, a, b, f) {
  const n = b - a; const win = windowOf(n); const w = (2 * Math.PI * f) / sr;
  const cr = Math.cos(w); const ci = -Math.sin(w);
  let pr = 1; let pi = 0; let re = 0; let im = 0;
  for (let i = 0; i < n; i++) {
    const v = x[a + i] * win[i];
    re += v * pr; im += v * pi;
    const t = pr * cr - pi * ci; pi = pr * ci + pi * cr; pr = t;
    if ((i & 4095) === 4095) { const m = Math.hypot(pr, pi); pr /= m; pi /= m; } // keep the phasor on the unit circle
  }
  return Math.hypot(re, im);
}

/**
 * The frequency of the strongest partial within +-`searchCents` of `guess` over x[a..b): a coarse grid, then golden-section
 * on |DTFT|. On a steady tone of a second or more this is exact to well under 0.01 cent.
 */
export function exactHz(x, sr, guess, a = 0, b = x.length, { searchCents = 60 } = {}) {
  const lo0 = guess * 2 ** (-searchCents / 1200); const hi0 = guess * 2 ** (searchCents / 1200);
  // the grid a quarter of a bin of this window apart, so the coarse peak is always on the main lobe (48 fixed steps landed on
  // a side lobe of a 4.7 kHz partial over 1.4 s)
  const steps = Math.max(48, Math.ceil((hi0 - lo0) / ((0.25 * sr) / (b - a)))); let best = lo0; let bestM = -1;
  for (let k = 0; k <= steps; k++) { const f = lo0 + ((hi0 - lo0) * k) / steps; const m = dtftMag(x, sr, a, b, f); if (m > bestM) { bestM = m; best = f; } }
  const d = (hi0 - lo0) / steps;
  let lo = best - d; let hi = best + d;
  const g = (Math.sqrt(5) - 1) / 2;
  let c = hi - g * (hi - lo); let e = lo + g * (hi - lo);
  let fc = dtftMag(x, sr, a, b, c); let fe = dtftMag(x, sr, a, b, e);
  for (let it = 0; it < 60 && hi - lo > guess * 1e-9; it++) {
    if (fc > fe) { hi = e; e = c; fe = fc; c = hi - g * (hi - lo); fc = dtftMag(x, sr, a, b, c); }
    else { lo = c; c = e; fc = fe; e = lo + g * (hi - lo); fe = dtftMag(x, sr, a, b, e); }
  }
  return (lo + hi) / 2;
}

export const centsBetween = (f1, f0) => 1200 * Math.log2(f1 / f0);

/** A steady tone: partial h at h*f0 with amplitude amps[h-1]; optional vibrato (depth cents, rate Hz). */
export function harmonicTone(f0, sr, seconds, { amps = [1, 0.5, 0.33, 0.25, 0.2], vibrato = 0, rate = 5.5, phase = 0 } = {}) {
  const n = Math.round(seconds * sr); const out = new Float32Array(n);
  let ph = phase;
  for (let i = 0; i < n; i++) {
    const f = f0 * 2 ** ((vibrato * Math.sin((2 * Math.PI * rate * i) / sr)) / 1200);
    ph += (2 * Math.PI * f) / sr;
    let s = 0;
    for (let h = 0; h < amps.length; h++) s += amps[h] * Math.sin((h + 1) * ph);
    out[i] = 0.25 * s;
  }
  return out;
}

// --- statistics ------------------------------------------------------------------------------------------------------
export function quantile(xs, q) {
  const v = xs.filter(Number.isFinite).slice().sort((p, r) => p - r);
  if (!v.length) return null;
  const at = (v.length - 1) * q; const lo = Math.floor(at); const hi = Math.ceil(at);
  return v[lo] + (v[hi] - v[lo]) * (at - lo);
}

// The app's tiers (ui/chart-utils.js intonationStatus with the default tolerance): in tune under 8 c, off (slightly) under
// 25 c, badly (clearly) from 25 c. Pure copies, so the bench does not import a UI module; tools/detune-bench.mjs checks
// they agree with chart-utils.js at start.
export const BANDS = Object.freeze({ good: 8, badly: 25 });
export const tierOf = (c) => (!Number.isFinite(c) ? null : Math.abs(c) < BANDS.good ? 'in tune' : Math.abs(c) < BANDS.badly ? 'slightly' : 'clearly');

/** Deterministic choice of which notes a round shifts and by how much: every `rounds`-th note, shifts cycling. */
export function plan(n, rounds, shifts, salt = 0) {
  const out = [];
  for (let r = 0; r < rounds; r++) {
    const pick = [];
    for (let i = r; i < n; i += rounds) pick.push({ index: i, cents: shifts[(Math.floor(i / rounds) + salt + r) % shifts.length] });
    out.push(pick);
  }
  return out;
}
