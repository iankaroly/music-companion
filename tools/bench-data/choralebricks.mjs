// ChoraleBricks (Balke, Berndt, Mueller 2025; Zenodo 20849469, CC BY 4.0) -> SEALED fresh manifests, set `choralebricks`.
//   python3 ~/.local/share/usage-guard/heavy.py 6 --mem 6 -- node tools/bench-data/choralebricks.mjs [--workers 6]
// 193 solo wind and brass tracks (10 chorales x SATB parts x several instruments), each recorded ALONE by a skilled amateur
// playing along to a conducting video. Fermatas are held: the only free-rhythm moments. 44.1 kHz mono.
// LABEL ORIGIN: <stem>_notes.csv, notes derived from a hand-corrected F0 track, corrected by hand (paper sec. 3); the paper only
// ASSUMES the timing is within 50 ms, so every row is audited here against the audio (common.mjs auditLabels; no aligner).
// THE SCORE is the song's <song>.csv (made from its MusicXML), the track's part only. alignments/<stem>.csv names, for every label,
// the score note it plays (start_quarter): that pairing is used, checked against the notes file row by row. The part is put at
// SOUNDING pitch by the track's whole-part octave (flute an octave up, tuba and some baritones an octave down; the most common
// pitch - pitch_written of the track); a single note played in another octave than the part stays a `mispitch` row.
// Everything goes to the sealed split `fresh` (~/data/sync-bench/fresh/SEAL.md): no aligner is run here or on these items.
import { writeFileSync, existsSync } from 'node:fs';
import { DATA, BENCH, join, readFileSync, mkdirSync, auditLabels, attachAudit, writeItem, writeSplitSection, verdict, median, r3 } from './common.mjs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = join(DATA, 'choralebricks/01_AudioAndAnnotations');
// The app asks for a family; the manifest's `instrument` is a word profileFor maps to it, `group` the exact instrument.
const FAMILY = { Flute: 'flute', Oboe: 'oboe', 'English horn': 'oboe', Clarinet: 'clarinet', 'Bass Clarinet': 'clarinet', 'Alto Saxophone': 'sax', 'Baritone Saxophone': 'sax', Trumpet: 'trumpet', Flugelhorn: 'trumpet', 'French horn': 'horn', Baritone: 'trombone', Trombone: 'trombone', Tuba: 'tuba' };
const csv = (f) => { const [h, ...rows] = readFileSync(f, 'utf8').trim().split(/\r?\n/).map((l) => l.split(';')); return rows.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] ?? '']))); };
const tracks = csv(join(ROOT, 'metadata_tracks.csv')).sort((a, b) => (a.song_id + a.path_audio < b.song_id + b.path_audio ? -1 : 1));
const ATTRIBUTION = 'ChoraleBricks, S. Balke, A. Berndt, M. Mueller (2025), Zenodo 10.5281/zenodo.20849469, CC BY 4.0';

function build(t) {
  const song = t.song_id, stem = t.path_audio.replace(/\.wav$/, ''), dir = join(ROOT, song);
  const part = csv(join(dir, `${song}.csv`)).filter((r) => r.part === t.part).sort((a, b) => Number(a.start_quarter) - Number(b.start_quarter));
  const notes = csv(join(dir, 'annotations', `${stem}_notes.csv`)); const ali = csv(join(dir, 'alignments', `${stem}.csv`));
  const problems = [];
  if (notes.length !== ali.length) problems.push(`notes ${notes.length} vs alignment ${ali.length}`);
  const byQ = new Map(part.map((r, i) => [Number(r.start_quarter), i]));
  const deltas = notes.map((n) => Number(n.pitch) - Number(n.pitch_written)); const counts = new Map(); for (const d of deltas) counts.set(d, (counts.get(d) ?? 0) + 1);
  const shift = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const scoreNotes = part.map((r, i) => ({ id: `s${i}`, midi: Number(r.pitch_written) + shift, onsetBeats: Number(r.start_quarter), durBeats: Number(r.dur_quarter) }));
  const truth = []; const used = new Set();
  notes.forEach((n, k) => {
    const a = ali[k]; const si = byQ.get(Number(a?.start_quarter));
    if (!a || a.start_sec !== n.start_sec || si === undefined || part[si].pitch_written !== a.pitch_written || used.has(si)) { problems.push(`row ${k} does not pair`); return; }
    used.add(si);
    truth.push({ scoreId: `s${si}`, start: r3(Number(n.start_sec)), end: r3(Number(n.end_sec)), occurrence: 1, mispitch: Number(n.pitch) !== scoreNotes[si].midi || undefined });
  });
  const wav = join(dir, 'tracks', t.path_audio);
  const midiOf = new Map(scoreNotes.map((s) => [s.id, s.midi]));
  // the audit hears the pitch the player really played (a note an octave off is audited at its own octave)
  const rows = truth.map((r, k) => ({ midi: midiOf.get(r.scoreId) + (r.mispitch ? Number(notes[k].pitch) - midiOf.get(r.scoreId) : 0), start: r.start, end: r.end }));
  const audit = auditLabels(wav, rows); const why = verdict(audit.summary); if (problems.length) why.push(`pairing: ${problems.slice(0, 3).join('; ')}`);
  const item = {
    id: `cb-${song}-${stem}`, set: 'choralebricks', split: 'fresh', instrument: FAMILY[t.instrument] ?? t.instrument.toLowerCase(), group: t.instrument.toLowerCase(), wav, a4: audit.a4,
    scoreNotes, truth, labelQuality: 'corrected',
    labelNote: 'ChoraleBricks note table: from a hand-corrected F0 track, note boundaries corrected by hand by the dataset authors; paired to the score by the dataset\'s own alignment file (checked row by row); timing audited against the audio here',
    license: 'CC-BY-4.0', licenseUse: 'ok', attribution: ATTRIBUTION, piece: song, performer: t.performer, work: `choralebricks-${song}`,
    scoreNote: `${song}.csv part ${t.part}${shift ? `, shifted ${shift} semitones to sounding pitch (${t.comments || 'octave of the whole part'})` : ''}; recorded ${t.date}, ${t.room}, ${t.microphone}`,
    // the printed part (tools/bench-data/choralebricks-pages.py): concert pitch, so an octave-shifted instrument reads it an octave off its sound
    pages: Object.fromEntries(['vector', 'raster'].map((k) => [k, join(BENCH, 'fresh/pages/choralebricks', `${song}-${t.part}-${k}.pdf`)]).filter(([, f]) => existsSync(f))),
    extras: [], unlabelled: scoreNotes.filter((s) => !used.has(Number(s.id.slice(1)))).map((s) => s.id),
    pairing: { labels: notes.length, score: part.length, paired: truth.length, extra: notes.length - truth.length, missing: part.length - truth.length, mispitch: truth.filter((r) => r.mispitch).length, shift },
  };
  attachAudit(item, truth, audit); const bucket = writeItem(item, why);
  const offs = audit.rows.filter((o) => o.off !== null && !o.beyond).map((o) => Math.round(o.off * 1000));
  return { id: item.id, bucket, instrument: t.instrument, song, performer: t.performer, notes: truth.length, seconds: audit.seconds, summary: audit.summary, why, offs, suspect: truth.filter((r) => r.suspect).length, mispitch: item.pairing.mispitch };
}

const argv = process.argv.slice(2);
const value = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
if (value('one') !== undefined) { console.log(JSON.stringify(build(tracks[Number(value('one'))]))); process.exit(0); }

const one = (k) => new Promise((res, rej) => {
  let out = ''; const p = spawn(process.execPath, [fileURLToPath(import.meta.url), '--one', String(k)], { stdio: ['ignore', 'pipe', 'inherit'] });
  p.stdout.on('data', (d) => { out += d; }); p.on('exit', (c) => (c ? rej(new Error(`track ${k} failed`)) : res(JSON.parse(out))));
});
const results = []; let next = 0;
await Promise.all(Array.from({ length: Number(value('workers', 6)) }, async () => { while (next < tracks.length) { const k = next++; results[k] = await one(k); } }));
// LABEL CHECK per instrument: signed median of (audible onset - label), p90 of |offset| and of |offset - median|, share within 50 ms.
const p90 = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(0.9 * s.length))]; };
const byIns = {}; for (const r of results) (byIns[r.instrument] ??= []).push(r);
const check = Object.entries(byIns).sort().map(([ins, rs]) => {
  const offs = rs.flatMap((r) => r.offs); const med = median(offs);
  const notes = rs.reduce((a, r) => a + r.notes, 0);
  return { instrument: ins, tracks: rs.length, quarantined: rs.filter((r) => r.bucket !== 'fresh').length, notes, minutes: r3(rs.reduce((a, r) => a + r.seconds, 0) / 60), medianMs: med, p90AbsMs: p90(offs.map(Math.abs)), p90AroundMedianMs: p90(offs.map((o) => Math.abs(o - med))), within50: r3(offs.filter((o) => Math.abs(o) <= 50).length / offs.length), pitchBad: r3(rs.reduce((a, r) => a + r.summary.pitchBad * r.notes, 0) / notes), suspect: r3(rs.reduce((a, r) => a + r.suspect, 0) / notes), nullPitchPass: r3(rs.reduce((a, r) => a + r.summary.nullPitchPass * r.notes, 0) / notes), nullOnsetPass: r3(rs.reduce((a, r) => a + r.summary.nullOnsetPass * r.notes, 0) / notes), mispitch: rs.reduce((a, r) => a + r.mispitch, 0) };
});
const all = results.flatMap((r) => r.offs); const amed = median(all);
const total = { tracks: results.length, kept: results.filter((r) => r.bucket === 'fresh').length, notes: results.filter((r) => r.bucket === 'fresh').reduce((a, r) => a + r.notes, 0), minutes: r3(results.filter((r) => r.bucket === 'fresh').reduce((a, r) => a + r.seconds, 0) / 60), medianMs: amed, p90AbsMs: p90(all.map(Math.abs)), p90AroundMedianMs: p90(all.map((o) => Math.abs(o - amed))), within50: r3(all.filter((o) => Math.abs(o) <= 50).length / all.length) };
mkdirSync(join(BENCH, 'fresh'), { recursive: true });
writeFileSync(join(BENCH, 'fresh', 'choralebricks-labelcheck.json'), JSON.stringify({ total, byInstrument: check, items: results.map(({ offs, ...r }) => r) }, null, 1));
console.log('instrument'.padEnd(20), 'tracks quar  notes   min  med  p90|off| p90|off-med| <=50ms pitchBad suspect nullPitch nullOnset mispitch');
for (const c of check) console.log(c.instrument.padEnd(20), String(c.tracks).padStart(5), String(c.quarantined).padStart(4), String(c.notes).padStart(6), String(c.minutes).padStart(5), String(c.medianMs).padStart(4), String(c.p90AbsMs).padStart(8), String(c.p90AroundMedianMs).padStart(11), String(c.within50).padStart(6), String(c.pitchBad).padStart(8), String(c.suspect).padStart(7), String(c.nullPitchPass).padStart(9), String(c.nullOnsetPass).padStart(9), String(c.mispitch).padStart(8));
console.log('TOTAL', JSON.stringify(total));
for (const r of results.filter((x) => x.bucket !== 'fresh')) console.log(`QUARANTINE ${r.id}: ${r.why.join('; ')}`);
writeSplitSection('choralebricks', `## choralebricks (SEALED: fresh)\nEvery kept track is in \`fresh\`, the sealed split (fresh/SEAL.md); no design part. Split by PIECE is moot inside fresh; \`work\` = the chorale, so the wrong control never pairs two tracks of one chorale.\n${results.map((r) => `- ${r.id}: ${r.bucket === 'fresh' ? 'fresh' : `QUARANTINE (${r.why.join('; ')})`} (${r.song}, ${r.instrument}, ${r.performer})`).join('\n')}`);
