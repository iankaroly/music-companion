// Aggregate look at the manifests of every set these adapters wrote: contract validity, label quality, how fast and how free the playing is.
//   node tools/bench-data/check.mjs            prints one line per (bucket, set). Totals only: it never prints a single exam note.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, median } from './common.mjs';
const SETS = ['expressive-violin', 'expressive-violin-written', 'bach-violin', 'kraisler', 'kraisler-mix', 'urmp', 'choralebricks', 'fresh-voice', 'fresh-voice-norhythm', 'vocalset', 'vocalset-norhythm']; let bad = 0;
const pct = (a, b) => `${((100 * a) / Math.max(1, b)).toFixed(1)}%`;
console.log('bucket/set'.padEnd(40), 'items  notes  suspect pitchBad onsetBad nullPitch |  <60  60-100 100-150 150-300  >300 ms | off local tempo >10% >25% >50% | twice  unlabelled');
for (const bucket of ['design', 'exam', 'fresh', 'cross', 'held-licence', 'quarantine']) for (const set of SETS) {
  const dir = join(BENCH, bucket, set); if (!existsSync(dir)) continue; const files = readdirSync(dir).filter((f) => f.endsWith('.json')); if (!files.length) continue;
  let notes = 0, sus = 0, pb = 0, ob = 0, np = 0, un = 0, tw = 0; const len = [0, 0, 0, 0, 0], off = [0, 0, 0]; let offN = 0;
  for (const f of files) {
    const it = JSON.parse(readFileSync(join(dir, f), 'utf8')); const by = new Map(it.scoreNotes.map((n) => [n.id, n])); const err = [];
    for (const k of ['id', 'set', 'split', 'instrument', 'wav', 'a4', 'labelQuality', 'labelNote', 'license', 'licenseUse']) if (it[k] === undefined) err.push(`no ${k}`);
    if (!existsSync(it.wav)) err.push('wav missing'); if (by.size !== it.scoreNotes.length) err.push('duplicate score id'); if (it.scoreNotes.some((n, i) => i && n.onsetBeats < it.scoreNotes[i - 1].onsetBeats)) err.push('score out of order');
    if (it.scoreNotes.some((n) => 'start' in n || 'time' in n || !Number.isFinite(n.midi + n.onsetBeats + n.durBeats))) err.push('score note carries a time or a hole');
    const seen = new Set(); for (const t of it.truth) { if (!by.has(t.scoreId)) err.push(`truth for unknown ${t.scoreId}`); if (!(t.end > t.start)) err.push('end<=start'); const k = `${t.scoreId}/${t.occurrence}`; if (seen.has(k)) err.push(`two truths ${k}`); seen.add(k); if (t.occurrence > 1) tw++; }
    if (err.length) { bad++; console.log(`INVALID ${bucket}/${set}/${f}: ${[...new Set(err)].slice(0, 4).join('; ')}`); }
    const T = it.truth.map((t) => ({ ...t, on: by.get(t.scoreId)?.onsetBeats })).sort((a, b) => a.start - b.start); notes += T.length; un += it.unlabelled?.length ?? 0; np += (it.audit?.nullPitchPass ?? 0) * T.length;
    const ch = T.filter((t, i) => !i || t.start - T[i - 1].start > 0.02); const spb = []; // one row per onset
    for (const t of T) { if (t.suspect) sus++; if (!t.audit.pitch) pb++; if (!t.audit.onset) ob++; }
    for (let i = 0; i + 1 < ch.length; i++) { const d = (ch[i + 1].start - ch[i].start) * 1000; len[d < 60 ? 0 : d < 100 ? 1 : d < 150 ? 2 : d < 300 ? 3 : 4]++; const db = ch[i + 1].on - ch[i].on; spb.push(db > 0.1 ? d / db : null); }
    for (let i = 0; i < spb.length; i++) { if (spb[i] === null) continue; const w = spb.slice(Math.max(0, i - 4), i + 5).filter((x) => x !== null); if (w.length < 5) continue; const r = Math.abs(Math.log(spb[i] / median(w))); offN++; if (r > Math.log(1.1)) off[0]++; if (r > Math.log(1.25)) off[1]++; if (r > Math.log(1.5)) off[2]++; }
  }
  const N = len.reduce((a, b) => a + b, 0);
  console.log(`${bucket}/${set}`.padEnd(40), String(files.length).padStart(4), String(notes).padStart(7), pct(sus, notes).padStart(7), pct(pb, notes).padStart(8), pct(ob, notes).padStart(8), pct(np, notes).padStart(8), ' |', len.map((x) => pct(x, N).padStart(6)).join(' '), ' |', off.map((x) => pct(x, offN).padStart(6)).join(' '), ' |', tw, un);
}
console.log(bad ? `${bad} INVALID manifests` : 'every manifest satisfies the contract'); process.exit(bad ? 1 : 0);
