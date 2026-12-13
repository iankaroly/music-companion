// WAVE 8 STAGE 0: the reference pitch of every row of a tools/w8-grey-notation.mjs dump, as compare/notation/refs-colour.mjs
// takes it (the colour yardstick's own references): MusicNet cello 2217-2222 SwiftF0 (median over the middle 60 % of the label
// window, conf >= 0.5, |c| < 150, >= 3 frames), urmp the dataset's F0 track over the label window at the take's A4.
// Also the spread (iqr) and frame count, so "a clear pitch" can be asked of it.   node tools/w8-grey-refs.mjs <dump.json> <out.json>
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readF0 } from './cents-bench.mjs';
import { trackCents } from './cents-bench-math.mjs';
const q = (s, p) => { const at = p * (s.length - 1); const lo = Math.floor(at); return s[lo] + (s[Math.ceil(at)] - s[lo]) * (at - lo); };
function swift(rec) {
  const base = join(homedir(), `data/listen-scout/out/swiftf0/${rec}_1x`);
  const m = JSON.parse(readFileSync(`${base}.json`, 'utf8'));
  const buf = readFileSync(`${base}.f32`); const f = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  return (t0, t1, midi) => {
    const lo = t0 + 0.2 * (t1 - t0); const hi = t1 - 0.2 * (t1 - t0);
    const k0 = Math.max(0, Math.ceil((lo - m.t0) / m.hop)); const k1 = Math.min(m.frames - 1, Math.floor((hi - m.t0) / m.hop));
    const c = [];
    for (let k = k0; k <= k1; k++) { const hz = f[k * m.cols]; const cf = f[k * m.cols + 1]; if (hz > 0 && cf >= 0.5) { const x = 1200 * Math.log2(hz / 440) + 6900 - 100 * midi; if (Math.abs(x) < 150) c.push(x); } }
    if (c.length < 3) return { ref: null, n: c.length };
    c.sort((p, r) => p - r); return { ref: c[c.length >> 1], iqr: q(c, 0.75) - q(c, 0.25), n: c.length };
  };
}
const [dump, outFile] = process.argv.slice(2);
const d = JSON.parse(readFileSync(dump, 'utf8'));
const out = {};
for (const x of d.results) {
  let at;
  if (x.set === 'mn-plain') at = swift(x.id.split('-').pop());
  else {
    const f0 = readF0(x.wav);
    at = f0 ? (s, e, midi) => { const t = trackCents(f0, s, e, x.a4); return t ? { ref: t.cents - 100 * midi, iqr: t.iqr, n: t.n } : { ref: null, n: 0 }; } : () => ({ ref: null, n: 0 });
  }
  out[x.id] = x.rows.map((r) => { const v = at(r.s / 1000, r.e / 1000, r.midi); return [Number.isFinite(v.ref) ? Math.round(v.ref * 10) / 10 : null, Number.isFinite(v.iqr) ? Math.round(v.iqr * 10) / 10 : null, v.n]; });
}
writeFileSync(outFile, JSON.stringify(out));
console.log(`refs for ${Object.keys(out).length} takes`);
