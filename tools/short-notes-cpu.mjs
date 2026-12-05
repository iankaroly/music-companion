// CPU cost of noteCents() per note, single thread, plain JS (what a phone would run). Take it ALONE on the machine:
//   python3 ~/.local/share/usage-guard/heavy.py 14 --gpu -- node tools/short-notes-cpu.mjs --rows ~/data/sync-bench/wave3/cents/fix/real.json [--items 8]
// Every heard note paired with a score note in the first --items urmp design items, three passes (the first warms the JIT and
// is not counted). Reports ms per note: median, p90, max, and the union's cost (only notes today refuses for length).
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { readWav } from './cents-bench.mjs';
import { printedCents } from './cents-bench-math.mjs';
import { noteCents } from '../src/analysis/note-pitch.js';

const argv = process.argv.slice(2); const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const saved = JSON.parse(readFileSync(arg('rows'), 'utf8'));
const bench = join(homedir(), 'data/sync-bench');
const its = saved.items.filter((i) => i.set === 'urmp' && !i.mix && existsSync(join(bench, 'design', 'urmp', `${i.id}.json`))).slice(0, Number(arg('items', 8)));
const jobs = [];
for (const it of its) {
  const item = JSON.parse(readFileSync(join(bench, 'design', 'urmp', `${it.id}.json`), 'utf8'));
  if (item.split !== 'design') throw new Error('design only');
  const { samples, sr } = readWav(item.wav);
  for (const [i, r] of it.rows.entries()) {
    const h = r.at['0'].off; if (!h) continue;
    let next = null; for (let j = i + 1; j < it.rows.length && next === null; j++) { const p = it.rows[j].at['0'].off; if (it.rows[j].beats > r.beats + 1e-6 && p && p.start > h.start + 0.02) next = p.start; }
    jobs.push({ samples, sr, a: { start: h.start, end: h.start + h.dur / 1000, nextStart: next, midi: r.midi, engineCents: printedCents(h, r.midi) }, inst: item.instrument });
  }
}
const q = (v, p) => { const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
let times = [];
for (let pass = 0; pass < 3; pass++) { const t = []; for (const j of jobs) { const t0 = performance.now(); noteCents(j.samples, j.sr, j.a); t.push(performance.now() - t0); } if (pass) times = times.concat(t); }
console.log(`${jobs.length} notes from ${its.length} urmp design items, 2 timed passes: ms per note median ${q(times, 0.5).toFixed(2)}  p90 ${q(times, 0.9).toFixed(2)}  max ${Math.max(...times).toFixed(1)}  mean ${(times.reduce((a, b) => a + b, 0) / times.length).toFixed(2)}`);
