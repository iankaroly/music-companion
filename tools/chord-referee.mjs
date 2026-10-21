// Chord-class scorer with an AUDIO REFEREE. node tools/zz-chord-referee.mjs <resultsDir> [<resultsDir> ...] [--data dir] [--ids 2217,...]
// For every note that shares its label start with another note (a chord, one label time for the roll), score the
// click against (a) the label and (b) an audio referee: the rise of that member's OWN pitch (src/audio/own-rise.js
// ownPitchRise) in a window of +/-0.25 s around its label, on members that are isolated (no octave partner in the
// chord, no same pitch within 0.7 s). The label time only bounds the referee's search window; the referee time is
// read from the audio. Evaluation only: nothing here is in the app.
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { SampleHistory, ownPitchRise } from '../src/audio/own-rise.js';

const argv = process.argv.slice(2);
const dirs = argv.filter((a) => !a.startsWith('--') && !/^\d/.test(a));
const DATA = join(homedir(), 'data/musicnet-cello/musicnet');
function wavPath(id) {
  const split = existsSync(join(DATA, `train_data/${id}.wav`)) ? 'train' : 'test';
  return join(DATA, `${split}_data/${id}.wav`);
}
function readWav(path) {
  const buf = readFileSync(path);
  let p = 12; let fmt = null;
  while (p + 8 <= buf.length) {
    const tag = buf.toString('ascii', p, p + 4); const size = buf.readUInt32LE(p + 4);
    if (tag === 'fmt ') fmt = { format: buf.readUInt16LE(p + 8), channels: buf.readUInt16LE(p + 10), sr: buf.readUInt32LE(p + 12), bits: buf.readUInt16LE(p + 22) };
    else if (tag === 'data') {
      const bytes = fmt.bits / 8; const frames = Math.floor(size / (bytes * fmt.channels)); const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < fmt.channels; c++) {
          const o = p + 8 + (i * fmt.channels + c) * bytes;
          s += fmt.format === 3 ? buf.readFloatLE(o) : fmt.bits === 16 ? buf.readInt16LE(o) / 32768 : fmt.bits === 24 ? buf.readIntLE(o, 3) / 8388608 : buf.readInt32LE(o) / 2147483648;
        }
        out[i] = s / fmt.channels;
      }
      return { samples: out, sr: fmt.sr };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error('no data');
}

const REF = '/private/tmp/claude-501/-Users-iankaroly/6df87f90-86f8-4137-b734-6cc199584bbf/scratchpad/swarm2/A2/referee-cache.json';
let cache = {};
try { cache = JSON.parse(readFileSync(REF, 'utf8')); } catch { /* none yet */ }

function refereeFor(id, notes) {
  if (cache[id]) return cache[id];
  const { samples, sr } = readWav(wavPath(id));
  const hist = new SampleHistory(samples.length + 1);
  hist.write(samples);
  const groups = new Map();
  for (const n of notes) { const k = n.trueStart.toFixed(3); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(n); }
  const out = {};
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    for (const n of g) {
      if (g.some((m) => m !== n && (m.midi - n.midi) % 12 === 0)) continue;
      if (notes.some((m) => m !== n && m.midi === n.midi && Math.abs(m.trueStart - n.trueStart) < 0.7)) continue;
      const f0 = 440 * 2 ** ((n.midi - 69) / 12);
      const r = ownPitchRise(hist, sr, f0, Math.round((n.trueStart + 0.25) * sr), Math.max(0, Math.round((n.trueStart - 0.25) * sr)));
      if (r !== null && r !== undefined) out[n.row] = r / sr;
    }
  }
  cache[id] = out;
  return out;
}

const ids = [2217, 2218, 2219, 2220, 2221, 2222, 2293, 2294, 2295, 2296, 2297, 2298];
const within = (xs, k) => (xs.length ? (100 * xs.filter((e) => Math.abs(e) <= k).length) / xs.length : NaN);
const med = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? Math.round(1000 * s[s.length >> 1]) : NaN; };
const f = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');
for (const dir of dirs) {
  const rows = []; // { vsLabel, vsRef|null, heardOwn }
  for (const id of ids) {
    const file = join(dir, 'main', `${id}.json`);
    const alt = join(dir, `${id}.json`);
    const path = existsSync(file) ? file : existsSync(alt) ? alt : null;
    if (!path) continue;
    const res = JSON.parse(readFileSync(path, 'utf8'));
    if (res.quick) continue;
    const ref = refereeFor(id, res.notes);
    const sizes = new Map();
    for (const n of res.notes) { const k = n.trueStart.toFixed(3); sizes.set(k, (sizes.get(k) ?? 0) + 1); }
    for (const n of res.notes) {
      if (sizes.get(n.trueStart.toFixed(3)) < 2 || n.click === null) continue;
      const r = ref[n.row];
      rows.push({ vsLabel: n.click - n.trueStart, vsRef: r === undefined ? null : n.click - r, direct: n.direct, estimated: n.estimated });
    }
  }
  const refd = rows.filter((r) => r.vsRef !== null);
  console.log(`${dir}`);
  console.log(`  chord-group notes ${rows.length}: vs LABEL  @100 ${f(within(rows.map((r) => r.vsLabel), 0.1))}  @250 ${f(within(rows.map((r) => r.vsLabel), 0.25))}`);
  console.log(`  referee-able ${refd.length}:        vs LABEL  @100 ${f(within(refd.map((r) => r.vsLabel), 0.1))}   vs REFEREE @100 ${f(within(refd.map((r) => r.vsRef), 0.1))}  @250 ${f(within(refd.map((r) => r.vsRef), 0.25))}  median signed vs referee ${med(refd.map((r) => r.vsRef))} ms, vs label ${med(refd.map((r) => r.vsLabel))} ms`);
  const est = refd.filter((r) => r.estimated);
  console.log(`  of those, ESTIMATED (no sound of own / rejected) ${est.length}: vs LABEL @100 ${f(within(est.map((r) => r.vsLabel), 0.1))}   vs REFEREE @100 ${f(within(est.map((r) => r.vsRef), 0.1))}`);
}
writeFileSync(REF, JSON.stringify(cache));
