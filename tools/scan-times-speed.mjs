// HOW LONG A SCANNED PAGE'S PRESS TIMES TAKE, per scan aligner choice, computed as the app computes them (scan-clicks.js
// with nothing shared: each choice works out its own frame evidence). Design movements only, cached page readings.
//
//   node tools/scan-times-speed.mjs [--reads DIR] [--cond vector,photo,suite] [--repeat 2]
//
// Run it ALONE (python3 ~/.local/share/usage-guard/heavy.py 14 -- ...): a number taken on a busy machine is not a speed.
// Prints ms per take and seconds per minute of audio, the pairing (pairNotes 'path', unchanged by the option) apart.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { headsOf, pairNotes } from '../src/ui/scan-view.js';
import { syncTake } from '../src/analysis/scan-sync.js';
import { scanClicks } from '../src/analysis/scan-clicks.js';
import { SCAN_ALIGNERS } from '../src/analysis/aligner-option.js';

const argv = process.argv.slice(2);
const flag = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const SHEETS = join(homedir(), 'data/sheets');
const AUDIO = join(homedir(), 'data/musicnet-cello/musicnet');
const READS = flag('reads', join(SHEETS, 'cache'));
const truth = JSON.parse(readFileSync(join(SHEETS, 'truth.json'), 'utf8'));
const recs = Object.keys(truth.recs).filter((r) => truth.recs[r].split === 'design');
const REPEAT = Number(flag('repeat', 2));

function readWav(path) {
  const b = readFileSync(path);
  let p = 12; let fmt = null;
  while (p + 8 <= b.length) {
    const tag = b.toString('ascii', p, p + 4); const size = b.readUInt32LE(p + 4);
    if (tag === 'fmt ') fmt = { f: b.readUInt16LE(p + 8), ch: b.readUInt16LE(p + 10), sr: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
    else if (tag === 'data') {
      const bytes = fmt.bits / 8; const n = Math.floor(Math.min(size, b.length - p - 8) / (bytes * fmt.ch));
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < fmt.ch; c++) { const o = p + 8 + (i * fmt.ch + c) * bytes; s += fmt.f === 3 ? b.readFloatLE(o) : b.readInt16LE(o) / 32768; } out[i] = s / fmt.ch; }
      return { samples: out, sampleRate: fmt.sr };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error('no data');
}

const choices = ['old', ...Object.keys(SCAN_ALIGNERS)];
const total = Object.fromEntries(['pairing', ...choices].map((c) => [c, { ms: 0, min: 0 }]));
for (const cond of flag('cond', 'vector,photo,suite').split(',')) {
  for (const rec of cond === 'suite' ? recs.slice(0, 2) : recs) {
    const R = truth.recs[rec];
    const audio = readWav(['train', 'test'].map((s) => join(AUDIO, `${s}_data/${rec}.wav`)).find(existsSync));
    const minutes = audio.samples.length / audio.sampleRate / 60;
    const played = JSON.parse(readFileSync(join(SHEETS, `cache/heard-${rec}.json`), 'utf8')).filter((n) => Number.isFinite(n.midi));
    const heads = headsOf(JSON.parse(readFileSync(join(READS, cond === 'suite' ? `read-${R.suite}-suite.json` : `read-${rec}-${cond}.json`), 'utf8')).layout);
    const line = [];
    for (const choice of ['pairing', ...choices]) {
      let best = Infinity;
      for (let k = 0; k < REPEAT; k++) {
        const t0 = performance.now();
        const pairing = pairNotes(heads, played, { match: 'path' });
        const bridge = syncTake({ heads, played, pairing });
        const t1 = performance.now();
        if (choice !== 'pairing') scanClicks({ heads, bridge, pairing, options: choice === 'old' ? null : { ...SCAN_ALIGNERS[choice], audio, heard: played } });
        const ms = choice === 'pairing' ? t1 - t0 : performance.now() - t1;
        best = Math.min(best, ms);
      }
      total[choice].ms += best; total[choice].min += minutes;
      line.push(`${choice} ${best.toFixed(0)}`);
    }
    console.log(`${rec} ${cond.padEnd(7)} ${heads.length} heads, ${(minutes * 60).toFixed(0)} s: ${line.join(' | ')} ms`);
  }
}
console.log(`\nseconds per minute of audio (best of ${REPEAT}, summed over the takes): ${Object.entries(total).map(([k, v]) => `${k} ${(v.ms / 1000 / v.min).toFixed(2)}`).join(' | ')}`);
