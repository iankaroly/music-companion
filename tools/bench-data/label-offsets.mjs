// HOW FAR THE LABELS LIE FROM THE SOUND, per (split, set): the median of (audible onset - label) over every truth row, from the
// label audit in common.mjs. No aligner is run, so a change to the aligner cannot move it.
//   node tools/bench-data/label-offsets.mjs [--workers 12] [--fresh-only]     writes ~/data/sync-bench/label-offsets.json, totals only
// free-bench adds it to every label for RIGHTc and @50c. One number per set, never per recording: a label convention, not a fit.
// The adapter sets (urmp, bach-violin, expressive-violin*) carry the audit in their rows; suspect rows are left out. The mn-*
// sets do not, so it is run here on the audio each set really plays (x1.5, x2, rubato, accel have their own sound); sets whose
// audio is the recording itself or spliced from it take mn-plain's number. (Seen, cause not established: the
// MusicNet wavs of the Colbentson and Garner takes run 25 ms behind the Bach Violin Dataset's decode of the same files.)
import { readFileSync, readdirSync, writeFileSync, existsSync, statSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BENCH, auditLabels, median } from './common.mjs';

const OWN = ['mn-plain', 'mn-x1.5', 'mn-x2', 'mn-rubato', 'mn-accel'];
const argv = process.argv.slice(2);
const value = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
// the offsets of one manifest, in ms, as one JSON line
if (value('one')) {
  const it = JSON.parse(readFileSync(value('one'), 'utf8')); const midi = new Map(it.scoreNotes.map((n) => [n.id, n.midi]));
  const audit = auditLabels(it.wav, it.truth.map((t) => ({ midi: midi.get(t.scoreId), start: t.start, end: t.end })), { nulls: false });
  console.log(JSON.stringify(audit.rows.filter((r) => !r.suspect && r.off !== null).map((r) => Math.round(r.off * 1000))));
  process.exit(0);
}
const one = (path) => new Promise((res, rej) => {
  let out = ''; const p = spawn(process.execPath, [fileURLToPath(import.meta.url), '--one', path], { stdio: ['ignore', 'pipe', 'inherit'] });
  p.stdout.on('data', (d) => { out += d; }); p.on('exit', (c) => (c ? rej(new Error(`${path} failed`)) : res(JSON.parse(out))));
});
const result = {}; const jobs = [];
// --fresh-only: the sealed fresh sets alone (their audit is in the manifests, so nothing is heard again), merged into the file
// as it stands; every other key is left exactly as it was. The full run includes fresh too.
const freshOnly = argv.includes('--fresh-only');
for (const split of freshOnly ? ['fresh'] : ['design', 'exam', 'fresh']) for (const set of existsSync(join(BENCH, split)) ? readdirSync(join(BENCH, split)).sort() : []) {
  if (!statSync(join(BENCH, split, set)).isDirectory()) continue;
  const dir = join(BENCH, split, set); const files = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => join(dir, f));
  if (set.startsWith('mn-')) { if (OWN.includes(set)) for (const f of files) jobs.push({ key: `${split}/${set}`, f }); continue; }
  const all = files.flatMap((f) => JSON.parse(readFileSync(f, 'utf8')).truth.filter((t) => !t.suspect && Number.isFinite(t.audit?.offMs)).map((t) => t.audit.offMs));
  if (all.length) result[`${split}/${set}`] = { ms: median(all), rows: all.length, items: files.length, from: 'audit in the manifests' };
}
const got = {};
let next = 0;
await Promise.all(Array.from({ length: Number(value('workers', 12)) }, async () => { while (next < jobs.length) { const j = jobs[next++]; (got[j.key] ??= []).push(await one(j.f)); } }));
for (const [k, rs] of Object.entries(got)) result[k] = { ms: median(rs.flat()), rows: rs.flat().length, items: rs.length, from: 'audit of the audio, here' };
for (const split of ['design', 'exam']) for (const set of readdirSync(join(BENCH, split))) {
  if (!set.startsWith('mn-') || result[`${split}/${set}`]) continue;
  const like = set.startsWith('mn-x2') ? 'mn-x2' : 'mn-plain'; const src = result[`${split}/${like}`];
  if (src) result[`${split}/${set}`] = { ms: src.ms, from: `${split}/${like}` };
}
const file = join(BENCH, 'label-offsets.json');
const merged = freshOnly ? { ...Object.fromEntries(Object.entries(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}).filter(([k]) => !k.startsWith('fresh/'))), ...result } : result;
const sorted = Object.fromEntries(Object.entries(merged).sort(([a], [b]) => (a < b ? -1 : 1)));
writeFileSync(`${file}.${process.pid}.part`, JSON.stringify(sorted, null, 1)); renameSync(`${file}.${process.pid}.part`, file);
for (const [k, r] of Object.entries(sorted)) console.log(k.padEnd(36), String(r.ms).padStart(5), 'ms', r.rows ? `(${r.rows} rows, ${r.items} items)` : `= ${r.from}`);
