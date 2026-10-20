// Dual-mode single-note stability harness: weak-fundamental notes must come
// back as ONE note at the true pitch, not an octave flip or fragments, while
// real double stops keep both notes.
// Usage: node tools/dual-weak-check.mjs [--verbose]
import { Analyzer } from '../src/audio/analyzer.js';
import { NoteSegmenter } from '../src/analysis/notes.js';

const SR = 44100;
const verbose = process.argv.includes('--verbose');
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

const saw = (h) => 1 / h;
// a bowed string whose fundamental is much weaker than its 2nd harmonic
const noF0 = (h) => (h === 1 ? 0.05 : h === 2 ? 1 : h === 3 ? 0.8 : 1 / h);
// the same, with the fundamental dying away over the first 150 ms (a bow attack)
const decayF0 = (h, t) => (h === 1 ? 0.5 * Math.exp(-t * 20) : noF0(h));

// phase of a partial-1 at time t with +-vib cents of 5.5 Hz vibrato
const phase = (f, t, vib) => 2 * Math.PI * f * t - (vib ? (2 * Math.PI * f * (2 ** (vib / 1200) - 1)) / (2 * Math.PI * 5.5) * Math.cos(2 * Math.PI * 5.5 * t) : 0);
function render(notes, amp, gap = 0.1, vib = 0) {
  const out = [];
  for (const [m, dur] of notes) {
    const n = Math.floor(dur * SR);
    const f = hz(m);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      let v = 0;
      for (let h = 1; h <= 12 && f * h < SR / 2; h++) v += amp(h, t) * Math.sin(h * phase(f, t, vib));
      out.push(v * 0.25);
    }
    for (let i = 0; i < Math.floor(gap * SR); i++) out.push(0);
  }
  return Float32Array.from(out);
}

function read(audio) {
  const an = new Analyzer(SR, { dual: true, hopSize: 512 });
  const seg = new NoteSegmenter();
  const notes = [];
  for (let i = 0; i < audio.length; i += 128) {
    for (const r of an.push(audio.subarray(i, i + 128))) notes.push(...seg.push(r));
  }
  notes.push(...seg.flush());
  return notes;
}
const midiOf = (n) => n.midi ?? Math.round(69 + 12 * Math.log2(n.frequency / 440));

let fails = 0;
function single(label, m, amp, dur = 1.5) {
  const got = read(render([[m, dur]], amp)).map(midiOf);
  const ok = got.length === 1 && got[0] === m;
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label} midi ${m}: heard [${got.join(',')}]`);
}
single('G2 saw', 43, saw);
single('C4 saw', 60, saw);
single('G2 weak-f0', 43, noF0);
single('C4 weak-f0', 60, noF0);
single('G2 decaying-f0', 43, decayF0);
single('C4 decaying-f0', 60, decayF0);
single('C3 strong', 48, saw);

for (const ms of [500, 250, 125]) {
  const seq = [];
  for (let m = 48; m < 72; m++) seq.push([m, ms / 1000]);
  const got = read(render(seq, noF0, 0.02)).map(midiOf);
  let bad = 0;
  for (const g of got) if (!seq.some(([m]) => m === g)) bad++;
  const ok = got.length === 24 && bad === 0;
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} weak-f0 scale ${ms}ms: heard ${got.length}/24, off-scale/octave ${bad}${verbose ? ' ' + got.join(',') : ''}`);
}

function dbl(label, a, b, vib = 0) {
  const n = Math.floor(1.2 * SR);
  const v = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let s = 0;
    for (let h = 1; h <= 12; h++) {
      s += (0.4 / h) * Math.sin(h * phase(hz(a), t, vib)) + (0.35 / h) * Math.sin(h * phase(hz(b), t, vib));
    }
    v[i] = s * 0.25;
  }
  const an = new Analyzer(SR, { dual: true, hopSize: 512 });
  const rs = [];
  for (let i = 0; i < n; i += 128) rs.push(...an.push(v.subarray(i, i + 128)));
  const pairs = rs.slice(8).map((r) => [r.frequency, r.secondary?.frequency].filter(Boolean)
    .map((f) => Math.round(69 + 12 * Math.log2(f / 440))).sort((x, y) => x - y).join('+'));
  const want = `${a}+${b}`;
  const hit = pairs.filter((p) => p === want).length;
  // an octave pair shares every harmonic of its upper note and is documented as
  // unseparable (dual-pitch.js): it reads as ONE note, and that is its baseline.
  const ok = b - a === 12 ? pairs.every((p) => p === String(a)) : hit / pairs.length >= 0.9;
  if (!ok) fails++;
  const runs = [];
  for (const p of pairs) { if (runs.at(-1)?.[0] === p) runs.at(-1)[1]++; else runs.push([p, 1]); }
  // hops from the first sound to the first reading that names the pair: what persistence costs
  const first = rs.findIndex((r) => [r.frequency, r.secondary?.frequency].filter(Boolean)
    .map((f) => Math.round(69 + 12 * Math.log2(f / 440))).sort((x, y) => x - y).join('+') === want);
  console.log(`${ok ? 'ok  ' : 'FAIL'} double stop ${label} ${want}: ${hit}/${pairs.length} readings, first at reading ${first}; ${runs.slice(0, 6).map(([p, c]) => `${p}x${c}`).join(' ')}`);
}
dbl('fifth G2+D3', 43, 50);
dbl('minor sixth G2+Eb3', 43, 51);
dbl('major sixth C3+A3', 48, 57);
dbl('major sixth D3+B3', 50, 59);
dbl('third C3+E3', 48, 52);
dbl('fourth D3+G3', 50, 55);
dbl('fifth D3+A3', 50, 57);
dbl('octave C3+C4', 48, 60);
dbl('fifth G2+D3 vibrato 25c', 43, 50, 25);
dbl('fifth D3+A3 vibrato 25c', 50, 57, 25);

// vibrato on single notes (strong and weak fundamental) must stay one note
function vibSingle(label, m, amp, vib) {
  const got = read(render([[m, 1.5]], amp, 0.1, vib)).map(midiOf);
  const ok = got.length === 1 && got[0] === m;
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} vibrato ${vib}c ${label} midi ${m}: heard [${got.join(',')}]`);
}
for (const vib of [20, 40]) {
  vibSingle('G2 saw', 43, saw, vib);
  vibSingle('C4 saw', 60, saw, vib);
  vibSingle('G2 weak-f0', 43, noF0, vib);
  vibSingle('C4 weak-f0', 60, noF0, vib);
}
console.log(fails ? `${fails} FAIL` : 'ALL OK');
process.exit(fails ? 1 : 0);
