// GUARD for the YIN sub-harmonic repair (src/audio/yin.js, Step 4b) on instruments the
// real recordings cannot cover. The repair prefers a SHORTER period when a dip there is
// nearly as good; the way that could hurt is turning a correct reading into an
// OCTAVE-UP (or higher) one on a bright / odd-harmonic / weak-fundamental / noisy tone.
//
//   node tools/yin-register-check.mjs [--margin 0.2] [--cap 0.4]
//
// Synthetic tones, f0 from 196 Hz to 1568 Hz (violin, flute, soprano range and below),
// timbres: bowed (1/n), bright, clarinet (odd harmonics only), weak-fundamental,
// flute (near sine), soprano vowel (formants), strong-second-partial, even-heavy, breathy pure tone, each with 5 Hz vibrato and breath noise.
// Each is run through the production Analyzer (dual, hop 512) with the repair OFF and ON.
// Voiced frames are classed against the true f0: right, octave-up (+12/+19/+24), sub, other.
// FAIL (exit 1) when, at any register, octave-up share rises by more than 1 point.
import { Analyzer } from '../src/audio/analyzer.js';

const SR = 44100;
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : Number(process.argv[i + 1]); };
const margin = arg('margin', 0.2);
const cap = arg('cap', 0.4);

let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };

// harmonic amplitude by timbre
const TIMBRES = {
  bowed: (k) => 1 / k,
  bright: (k) => 1 / Math.sqrt(k),
  clarinet: (k) => (k % 2 ? 1 / k : 0.02 / k),
  weakf0: (k) => (k === 1 ? 0.12 : 1 / k),
  flute: (k) => (k === 1 ? 1 : k === 2 ? 0.15 : k === 3 ? 0.04 : 0),
  // the cases a "prefer the shorter period" rule could get WRONG: a second partial
  // louder than the fundamental, an even-heavy spectrum, and breath noise on a pure tone.
  second: (k) => (k === 1 ? 0.6 : k === 2 ? 1.2 : 1 / (k * k)),
  even: (k) => (k === 1 ? 0.5 : k % 2 === 0 ? 1 / k : 0.1 / k),
  breathy: (k) => (k === 1 ? 1 : k === 2 ? 0.2 : 0),
  soprano: (k, f0) => { const f = k * f0; const g = (c, w) => Math.exp(-(((f - c) / w) ** 2)); return (1 / k) * (0.15 + g(800, 250) + 0.6 * g(1200, 300) + 0.3 * g(2800, 400)); },
};

function tone(f0, timbre, secs = 1.2) {
  const n = Math.round(secs * SR);
  const out = new Float32Array(n);
  const amps = [];
  for (let k = 1; k * f0 < SR / 2 * 0.95 && k < 40; k++) amps.push(TIMBRES[timbre](k, f0));
  const peak = amps.reduce((a, b) => a + Math.abs(b), 0);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = f0 * 2 ** ((35 * Math.sin(2 * Math.PI * 5 * t)) / 1200); // +-35 cents vibrato at 5 Hz
    phase += (2 * Math.PI * f) / SR;
    let s = 0;
    for (let k = 1; k <= amps.length; k++) s += amps[k - 1] * Math.sin(k * phase);
    const env = Math.min(1, t / 0.03) * Math.min(1, (secs - t) / 0.05);
    out[i] = (0.4 * env * s) / peak * 3 + (timbre === 'breathy' ? 0.06 : 0.004) * rnd() * 2;
  }
  return out;
}

function classify(opts, f0, timbre) {
  const samples = tone(f0, timbre);
  const an = new Analyzer(SR, { dual: true, hopSize: 512, yinOptions: opts });
  const c = { right: 0, up: 0, sub: 0, other: 0, n: 0 };
  for (let at = 0; at < samples.length; at += 512) {
    for (const r of an.push(samples.subarray(at, Math.min(samples.length, at + 512)))) {
      if (r.time < 0.15 || r.time > 1.1) continue;
      if (r.frequency === null || r.confidence < 0.6 || r.rms < 0.005) continue;
      c.n++;
      const d = 12 * Math.log2(r.frequency / f0);
      const near = (v) => Math.abs(d - v) < 0.6;
      if (near(0)) c.right++;
      else if ([12, 19, 24].some(near)) c.up++;
      else if ([-12, -19, -24, -28].some(near)) c.sub++;
      else c.other++;
    }
  }
  return c;
}

const F0S = [196, 262, 330, 392, 440, 523, 659, 784, 988, 1175, 1319, 1568];
const pct = (a, b) => (b ? (100 * a / b).toFixed(1) : '-').padStart(5);
let fail = 0;
const tot = { off: { n: 0, up: 0, right: 0, sub: 0 }, on: { n: 0, up: 0, right: 0, sub: 0 } };
console.log(`YIN repair guard: margin ${margin} cap ${cap}. share of voiced frames, OFF -> ON`);
console.log('f0 Hz  timbre     |  right off  on |  octave-up off  on |  sub off  on | voiced');
for (const f0 of F0S) {
  const acc = { off: { n: 0, up: 0, right: 0, sub: 0 }, on: { n: 0, up: 0, right: 0, sub: 0 } };
  for (const timbre of Object.keys(TIMBRES)) {
    const off = classify({ subRepairMargin: -1 }, f0, timbre);
    const on = classify({ subRepairMargin: margin, subRepairCap: cap }, f0, timbre);
    for (const [k, v] of [['off', off], ['on', on]]) for (const f of ['n', 'up', 'right', 'sub']) { acc[k][f] += v[f]; tot[k][f] += v[f]; }
    if (process.argv.includes('--verbose')) console.log(`${String(f0).padStart(5)}  ${timbre.padEnd(10)} |  ${pct(off.right, off.n)} ${pct(on.right, on.n)} |  ${pct(off.up, off.n)} ${pct(on.up, on.n)} | ${pct(off.sub, off.n)} ${pct(on.sub, on.n)} | ${off.n}/${on.n}`);
  }
  const rise = 100 * (acc.on.up / Math.max(1, acc.on.n) - acc.off.up / Math.max(1, acc.off.n));
  const bad = rise > 1;
  if (bad) fail++;
  console.log(`${String(f0).padStart(5)}  ALL        |  ${pct(acc.off.right, acc.off.n)} ${pct(acc.on.right, acc.on.n)} |  ${pct(acc.off.up, acc.off.n)} ${pct(acc.on.up, acc.on.n)} | ${pct(acc.off.sub, acc.off.n)} ${pct(acc.on.sub, acc.on.n)} | ${acc.off.n}/${acc.on.n}${bad ? '   <-- octave-up rose by more than 1 point' : ''}`);
}
console.log(`TOTAL           |  ${pct(tot.off.right, tot.off.n)} ${pct(tot.on.right, tot.on.n)} |  ${pct(tot.off.up, tot.off.n)} ${pct(tot.on.up, tot.on.n)} | ${pct(tot.off.sub, tot.off.n)} ${pct(tot.on.sub, tot.on.n)}`);
console.log(fail ? `FAIL: ${fail} register(s) where octave-up rose by more than 1 point` : 'PASS: octave-up never rose by more than 1 point at any register');
process.exit(fail ? 1 : 0);
