// Bach Violin Dataset v1.0 (Zenodo 6050245, Dong et al. 2022) -> bench manifests, one per movement.
//   node tools/bench-data/bach-violin.mjs
// THE FAST TEST. LABEL ORIGIN: AUTOMATIC. DTW between constant-Q spectrograms of the recording and of a synthesised score
// (https://hermandong.com/bach-violin-dataset/alignment), on a 32 ms grid, never corrected by hand. So labelQuality is "auto", a
// label is at best +-32 ms, and rows the audio does not support are marked `suspect` (see audit in common.mjs); a whole movement
// that is not supported goes to quarantine/. labelFloorMs 100: free-bench prints @100 and @250 for Bach, never RIGHT or @50.
// THE SCORE is the dataset's MusicXML (public domain) as PRINTED. Repeats are walked with the app's own playOrder, so a
// note played in both passes of a repeat has two truth rows (occurrence 1 and 2) on one scoreId. notes/*.csv is the dataset's own
// expanded sequence (24 ticks a beat), row-parallel to alignments/*.csv; it is paired with the walked score by pitch order.
// Audio: each movement is cut from its source file at info.csv's start/end (the alignments count from there) into 44.1 kHz mono wav under
// ~/data/sync-bench/wav/bach-violin (never in git). `shunske-sato` and `young-talents` carry no audio (YouTube only) and are skipped.
// LICENCES are per file (audio/*/LICENSE and audio.csv): PD, CC BY -> ok; CC BY-NC, CC BY-NC-ND -> noncommercial, written to held-licence/ only.
import { DATA, BENCH, join, existsSync, readFileSync, readZip, zipText, musicXmlNotes, scoreNotesOf, pairByPitch, auditLabels, attachAudit, extrasOf, writeItem, writeSplitSection, verdict, toWav, r3, mkdirSync } from './common.mjs';
import { execFileSync } from 'node:child_process';
const ROOT = join(DATA, 'bach-violin');
const csv = (f) => { const [h, ...rows] = readFileSync(f, 'utf8').trim().split(/\r?\n/).map((l) => l.split(',')); return rows.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]]))); };
const lic = Object.fromEntries(csv(join(ROOT, 'audio.csv')).map((r) => [r.filename, r.license]));
const sec = (t) => t.split(':').map(Number).reduce((a, b) => a * 60 + b);
// SPLIT, by PIECE AND PERFORMER together. BWV 1001 and 1003 are design (MusicNet design already holds 1001); 1002 1004 1005 1006 are exam (MusicNet
// held-out already holds 1002 and 1006). Telmanyi plays all six works, so his 1001/1003 would put an exam performer in design: they are `cross`, unused.
const DESIGN = new Set(['BWV1001', 'BWV1003']);
const EXAM_PERFORMERS = new Set(['emil-telmanyi', 'john-garner', 'kinga-augustyn', 'oliver-colbentson', 'karen-gomyo', 'ray-chen']);
// The same recording is MusicNet 2289 (mn-*-2289 in exam, r 0.94), and its numbers have been looked at: not a second, fresh exam item.
const SEEN = new Set(['john-garner_bwv1002_mov3']);
const USE = { PD: 'ok', 'CC BY': 'ok', 'CC BY-NC': 'noncommercial', 'CC BY-NC-ND': 'noncommercial' };
const DES = new Set(csv(join(ROOT, 'info.csv')).filter((r) => DESIGN.has(r.work)).map((r) => r.violinist));
const only = process.argv[2]; const log = [], lines = [], skipped = [];
for (const r of csv(join(ROOT, 'info.csv'))) {
  const audio = join(ROOT, 'audio', r.collection, r.source_filename);
  if (!existsSync(audio)) { skipped.push(r.filename); continue; }
  if (only && !r.filename.includes(only)) continue;
  const id = `bv-${r.filename}`; const wav = join(BENCH, 'wav/bach-violin', `${id}.wav`); const a = sec(r.start), b = sec(r.end);
  if (!existsSync(wav)) { mkdirSync(join(BENCH, 'wav/bach-violin'), { recursive: true }); execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-i', audio, '-ss', String(a), '-to', String(b), '-ac', '1', '-ar', '44100', '-sample_fmt', 's16', wav]); }
  const notes = csv(join(ROOT, 'notes', r.collection, `${r.filename}.csv`)), align = csv(join(ROOT, 'alignments', r.collection, `${r.filename}.csv`));
  const lab = notes.map((n, i) => ({ midi: +n.pitch, tick: +n.onset, start: +align[i].start, end: +align[i].end })).sort((x, y) => x.tick - y.tick || x.midi - y.midi);
  const mxl = join(ROOT, 'scores', r.score_filename.slice(0, 7), `${r.score_filename}.mxl`); const files = await readZip(mxl); const xml = await zipText(files, (n) => /\.(xml|musicxml)$/.test(n) && !n.startsWith('META-INF'));
  const printed = musicXmlNotes(xml).notes, walked = musicXmlNotes(xml, 0, { expand: true }).notes; const sn = scoreNotesOf(printed); const idOf = new Map(printed.map((n, i) => [n.key, sn[i].id]));
  const p = pairByPitch(lab.map((l) => l.midi), walked.map((n) => n.midi)); // COLLAPSED: the DTW gave this row no length, or put it on the same instant as a row of a different beat. Never right, always suspect.
  const collapsed = new Set(); lab.forEach((l, i) => { if (!(l.end > l.start)) collapsed.add(i); for (let k = i + 1; k < lab.length && lab[k].start <= l.start; k++) if (lab[k].tick !== l.tick && lab[k].start === l.start) { collapsed.add(i); collapsed.add(k); } });
  const occ = {}; const truth = [], rowsA = []; const seen = new Set();
  for (const [i, j] of p.pairs) { const sid = idOf.get(walked[j].key); if (!sid) continue; occ[sid] = (occ[sid] ?? 0) + 1; truth.push({ scoreId: sid, start: r3(lab[i].start), end: r3(Math.max(lab[i].end, lab[i].start + 0.032)), occurrence: occ[sid], collapsed: collapsed.has(i) || undefined, mispitch: lab[i].midi !== walked[j].midi || undefined }); rowsA.push({ midi: walked[j].midi, start: lab[i].start, end: lab[i].end, collapsed: collapsed.has(i) }); seen.add(sid); }
  const audit = auditLabels(wav, rowsA); const fit = r3(p.cost / lab.length); const why = verdict(audit.summary); if (fit > 0.1) why.push(`note list does not fit the score (edit cost ${fit} per label)`);
  const split = SEEN.has(r.filename) ? 'cross' : DESIGN.has(r.work) ? (DES.has(r.violinist) && !EXAM_PERFORMERS.has(r.violinist) ? 'design' : 'cross') : 'exam'; const licence = lic[r.source_filename] ?? '?'; const rep = Object.values(occ).filter((c) => c > 1).length;
  const item = { id, set: 'bach-violin', split, instrument: 'violin', wav, a4: audit.a4, scoreNotes: sn, truth, labelQuality: 'auto', labelNote: 'automatic CQT-DTW alignment of a synthesised score, 32 ms grid, not corrected by hand; rows the audio does not support are marked suspect', license: licence, licenseUse: USE[licence] ?? 'unclear', piece: `${r.work} mov${r.mov} ${r.movement}`, performer: r.violinist, scoreNote: `printed MusicXML ${r.score_filename}, ${rep} noteheads sounded twice`, labelFloorMs: 100, work: `${r.work} mov${r.mov}`, extras: extrasOf(lab, p.extra), unlabelled: sn.filter((n) => !seen.has(n.id)).map((n) => n.id), pairing: { labels: lab.length, score: sn.length, walked: walked.length, paired: truth.length, extra: p.extra.length, missing: p.missing.length, fit } };
  attachAudit(item, truth, audit); const bucket = writeItem(item, why);
  log.push([id, bucket, licence, item.piece, `labels ${lab.length} printed ${sn.length} walked ${walked.length} paired ${truth.length} extra ${p.extra.length} missing ${p.missing.length} twice ${rep} fit ${fit}`, JSON.stringify(audit.summary), why.join('; ')].join(' | ')); lines.push(`- ${id}: ${bucket} (${item.piece}, ${r.violinist}, ${licence})`); console.log(log.at(-1));
}
console.log(`no audio in the dataset (YouTube only): ${skipped.length} movements`);
if (!only) writeSplitSection('bach-violin', `## bach-violin\nSplit by PIECE AND PERFORMER: BWV 1001/1003 design (performers ko-donghwi, minji-kim; silei-li is non-commercial), BWV 1002/1004/1005/1006 exam (emil-telmanyi, john-garner, kinga-augustyn). Telmanyi plays every work, so his 1001/1003 are \`cross\` and used for nothing. Non-commercial recordings (Colbentson, Gomyo, Chen, Li) are in \`held-licence/\`, in neither split. Labels automatic: @100 and @250 only.\njohn-garner_bwv1002_mov3 is the same recording as MusicNet 2289 (mn-*-2289, exam), so it is \`cross\`, not a second exam item. Colbentson 1006 mov1 and mov6 are MusicNet 2186 and 2191 (both held for licence, in both datasets).\n${lines.join('\n')}`);
