// Writes ~/data/sync-bench/fresh/SEAL.md and SEAL-sources.sha256: what the sealed `fresh` split holds and a sha256 of every
// file a fresh number depends on (each manifest = the labels the bench scores against, each wav, each source label file).
//   node tools/bench-data/fresh-seal.mjs            reads only; runs no aligner
// Re-running it after the seal and diffing the two files is how anyone checks nothing was changed.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, DATA, r3 } from './common.mjs';

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const FRESH = join(BENCH, 'fresh');
const walk = (d, out = []) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p, out); else out.push(p); } return out; };
const sets = readdirSync(FRESH).filter((s) => statSync(join(FRESH, s)).isDirectory() && !['results', 'pages'].includes(s)).sort();
const rows = [], manifests = [], wavs = new Set();
for (const set of sets) {
  const files = readdirSync(join(FRESH, set)).filter((f) => f.endsWith('.json')).sort();
  let notes = 0, seconds = 0; const lic = new Set(), att = new Set(), groups = new Set(), perf = new Set();
  for (const f of files) {
    const p = join(FRESH, set, f); const it = JSON.parse(readFileSync(p, 'utf8'));
    notes += it.truth.filter((t) => !t.suspect).length; seconds += Math.max(...it.truth.map((t) => t.end)); lic.add(it.license); att.add(it.attribution); groups.add(it.group ?? it.instrument); perf.add(it.performer); wavs.add(it.wav);
    manifests.push(`${sha(p)}  ${p}`);
  }
  rows.push(`| ${set} | ${files.length} | ${notes} | ${r3(seconds / 60)} | ${[...groups].join(', ')} | ${perf.size} | ${[...lic].join(', ')} |`);
}
const sources = [
  ...walk(join(DATA, 'choralebricks/01_AudioAndAnnotations')).filter((p) => /\/(annotations\/[^/]+_notes|alignments\/[^/]+|[^/]+\/[^/]+)\.csv$/.test(p) && !p.endsWith('_f0.csv') && !p.endsWith('_f0_filled.csv')),
  ...walk(join(DATA, 'vocadito/Annotations/Notes')).filter((p) => p.endsWith('.csv')),
];
const vs = join(DATA, 'annotated-vocalset/annotations');
if (existsSync(vs)) {
  const used = new Set(); for (const m of manifests) { const it = JSON.parse(readFileSync(m.slice(66), 'utf8')); if (it.set?.startsWith('vocalset')) used.add(`${it.id.replace(/^vs-/, '').replace(/-/g, '_')}.csv|${it.labelNote.match(/version (\d)/)?.[1]}`); }
  for (const p of walk(vs)) { const v = p.match(/extended (\d)\/with file header\//)?.[1]; if (v && used.has(`${p.split('/').pop()}|${v}`)) sources.push(p); }
}
if (existsSync(join(FRESH, 'pages'))) sources.push(...walk(join(FRESH, 'pages')).filter((p) => /\.(pdf|json)$/.test(p))); // the printed parts are sealed too
const srcLines = [...manifests, ...[...wavs].sort().map((p) => `${sha(p)}  ${p}`), ...sources.sort().map((p) => `${sha(p)}  ${p}`)];
writeFileSync(join(FRESH, 'SEAL-sources.sha256'), `${srcLines.join('\n')}\n`);
const md = `# SEAL of the fresh split (~/data/sync-bench/fresh/)

Sealed ${new Date().toISOString().slice(0, 10)} by the wave-4 data track. Built with tools/bench-data/{choralebricks,vocadito,vocalset}.mjs on branch w4-data.

## THE RULE
**No aligner run until the lead runs the pre-registered test once** (\`fresh/run.sh\`: old, hybrid, jumps, jumps+attack, then the
leak control, totals only). Not one item, not --quick, not a module: aligner, not \`wrong\`/\`shift\`/\`oracle-path\`/\`leak\` (they run
the aligner too). Nobody looks at click results on a fresh item before or after. Allowed before the test: label checks
(common.mjs auditLabels), \`--control oracle\` (true times straight into the scoring; no aligner), file counts, durations.
After the test fresh is spent like the exam: totals may be quoted, nothing is tuned on it.
Done before sealing, all of it allowed: the label audit of every row, \`free-bench --split fresh --control oracle\` (100.0 on every
column of every set), tools/bench-data/check.mjs.

## What is in it (notes = scored rows: suspect labels left out, as free-bench does; minutes = to the last label)

| set | items | notes | minutes | instruments / voices | performers | licence |
|---|---|---|---|---|---|---|
${rows.join('\n')}

Score sources: choralebricks = the printed chorale part (MusicXML-derived csv); vocalset* = the annotation's written note values;
**fresh-voice = the labels themselves** (rhythm known), fresh-voice-norhythm = the same with the rhythm removed.
Details, licences and label-check numbers: ~/data/sync-bench/wave4/data/REPORT.md.

## Hashes
SEAL-sources.sha256 lists sha256 of every manifest (the labels the bench scores against), every wav, every source label file and
every printed page (fresh/pages/choralebricks: 40 parts x vector + raster PDF, engraved from the dataset's MusicXML; sealed like the rest:
no tap, aligner or e2e run on them).
sha256 of SEAL-sources.sha256 itself: ${createHash('sha256').update(`${srcLines.join('\n')}\n`).digest('hex')}

Manifests (label files read by the bench):
\`\`\`
${manifests.map((l) => l.replace(`${FRESH}/`, '')).join('\n')}
\`\`\`
`;
writeFileSync(join(FRESH, 'SEAL.md'), md);
console.log(rows.join('\n')); console.log(`${manifests.length} manifests, ${wavs.size} wavs, ${sources.length} source label files hashed`);
