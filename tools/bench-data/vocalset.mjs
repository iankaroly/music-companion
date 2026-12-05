// Annotated-VocalSet (Faghih & Timoney 2022; Zenodo 7061507, CC BY 4.0) over VocalSet 1.1 audio (Wilkins et al. 2018;
// Zenodo 1442513, CC BY 4.0) -> SEALED fresh manifests, sets `vocalset` and `vocalset-fast`.
//   python3 ~/.local/share/usage-guard/heavy.py 6 --mem 6 -- node tools/bench-data/vocalset.mjs [--version 1|2|3|4] [--workers 6]
//   node tools/bench-data/vocalset.mjs --compare      audits the onset versions on the songs, writes nothing
// 20 professional singers, unaccompanied, one microphone.
//   vocalset       the three song excerpts (Row Row Row Your Boat, Caro mio ben, Dona nobis pacem), straight tone and
//                  molto vibrato. 'Speak in rhythm' is speech and is left out.
//   vocalset-fast  scales and arpeggios sung FAST AND ARTICULATED (forte and piano), the vowel /a/ only (the four other
//                  vowels are the same exercise again by the same singer, and would only multiply one take).
// LABEL ORIGIN: the annotation tool marks a note's Sound span and the Transition between notes from the F0 contour; the
// paper ("four different methods to define the onset/offset are compared") ships four versions that differ ONLY in where
// a transition goes: 1 its own span (onset = after the glide), 2 joined to the next note (onset = start of the glide),
// 3 joined to the previous note (onset as 1), 4 split in the middle. Whether a person corrected every row is not stated in
// what could be read (the paper's page refused automatic fetching), so labelQuality is 'auto'. The version is chosen by
// the label audit (agreement with the audible onset; no aligner), see --compare.
// THE SCORE is the annotation's own GROUND TRUTH columns: note name / MIDI and written value (Quarter_note, Eighth_note_triplet,
// ...) of each sung note, i.e. the melody as written, NOT taken from the timing. Rests carry no written value in the
// annotation, so the score has none (notes are back to back in beats); grace notes sit 0.04 beat before their main note.
// A Sound span with no ground-truth note is an `extra` (sung, not in the score).
// Everything goes to the sealed split `fresh` (~/data/sync-bench/fresh/SEAL.md): no aligner is run here or on these items.
import { writeFileSync, readdirSync as rd, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DATA, BENCH, join, readFileSync, mkdirSync, auditLabels, attachAudit, writeItem, writeSplitSection, verdict, median, r3 } from './common.mjs';

const ROOT = join(DATA, 'annotated-vocalset');
const ANN = (v) => join(ROOT, 'annotations/Annotated VocalSet', `extended ${v}`, 'with file header');
const AUDIO = join(ROOT, 'vocalset-audio');
const ATTRIBUTION = 'VocalSet 1.1, J. Wilkins, P. Seetharaman, A. Wahl, B. Pardo (2018), Zenodo 10.5281/zenodo.1442513, CC BY 4.0; annotations: Annotated-VocalSet, B. Faghih, J. Timoney (2022), Zenodo 10.5281/zenodo.7061507, CC BY 4.0';
const VALUE = { Whole_note: 4, Half_note: 2, Dotted_Half_note: 3, Quarter_note: 1, Dotted_Quarter_note: 1.5, Eighth_note: 0.5, Dotted_Eighth_note: 0.75, Eighth_note_triplet: 1 / 3, Sixteenth_note: 0.25, Quarter_note_triplet: 2 / 3 };
const SONG = /_(row|caro|dona)_(straight|vibrato)\.csv$/; const FAST = /_(scales|arpeggios)(_[cf])?_fast_(forte|piano)_a\.csv$/;

function walk(dir, out = []) { for (const f of rd(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) walk(p, out); else out.push(p); } return out; }
export function list(v) { return walk(ANN(v)).filter((p) => SONG.test(p) || FAST.test(p)).sort(); }
function readAnn(path) {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/); const at = lines.findIndex((l) => l.startsWith('Sequence'));
  const head = lines.slice(0, at).map((l) => l.trim()).filter(Boolean);
  const rows = lines.slice(at + 1).filter((l) => /^\d/.test(l)).map((l) => l.split(',').map((x) => x.trim()));
  return { head, rows: rows.map((r) => ({ type: r[4], start: Number(r[1]), end: Number(r[2]), gtMidi: r[14] === '' ? null : Number(r[14]), est: r[11] === '' ? null : Number(r[11]), value: r[16], lyric: r[15] })) };
}
let wavIndex = null;
function wavFor(name) { wavIndex ??= new Map(walk(AUDIO).filter((p) => p.endsWith('.wav') && !p.includes('__MACOSX')).map((p) => [p.split('/').pop().replace(/\.wav$/, '').toLowerCase(), p])); return wavIndex.get(name.toLowerCase()) ?? null; }

export function build(rel, v, { write = true } = {}) {
  const path = join(ANN(v), rel); const name = rel.split('/').pop().replace(/\.csv$/, ''); const { rows } = readAnn(path);
  const sounds = rows.filter((r) => r.type === 'Sound');
  // A singer may take a song or an exercise in another key or octave than written (the annotation's own measured pitch,
  // 'Estimated MIDI code', is a whole number of semitones off the written note through a whole file). As urmp.mjs does for a
  // transposed part, that constant is put on the SCORE so scoreNotes are sounding pitches, and said in scoreNote; a single note
  // still off after it is a `mispitch` row (sung, or tracked, at another pitch than written).
  const dev = sounds.filter((s) => Number.isFinite(s.gtMidi) && Number.isFinite(s.est)).map((s) => s.est - s.gtMidi);
  const shift = dev.length ? Math.round(median(dev)) : 0;
  const scoreNotes = []; const truth = []; const extras = []; let beat = 0, noValue = 0;
  for (const s of sounds) {
    if (s.gtMidi === null || !Number.isFinite(s.gtMidi)) { extras.push({ start: r3(s.start), end: r3(s.end) }); continue; }
    const id = `s${scoreNotes.length}`;
    if (s.value === 'Grace_note') scoreNotes.push({ id, midi: s.gtMidi + shift, onsetBeats: Math.round((beat - 0.04) * 10000) / 10000, durBeats: 0.03 });
    else { const d = VALUE[s.value] ?? (noValue++, 1); scoreNotes.push({ id, midi: s.gtMidi + shift, onsetBeats: Math.round(beat * 10000) / 10000, durBeats: Math.round(d * 10000) / 10000 }); beat += d; }
    truth.push({ scoreId: id, start: r3(s.start), end: r3(Math.max(s.end, s.start + 0.001)), occurrence: 1, mispitch: (Number.isFinite(s.est) && Math.abs(s.est - s.gtMidi - shift) > 0.5) || undefined });
  }
  const wav = wavFor(name); if (!wav) return { name, missing: 'no wav' };
  const audit = auditLabels(wav, truth.map((t, k) => ({ midi: scoreNotes[k].midi, start: t.start, end: t.end })));
  const offs = audit.rows.filter((o) => o.off !== null && !o.beyond).map((o) => Math.round(o.off * 1000));
  const fast = FAST.test(rel); const singer = name.split('_')[0];
  const why = verdict(audit.summary); if (noValue) why.push(`${noValue} notes with no written value`);
  const order = scoreNotes.map((n, k) => ({ n, t: truth[k] })).sort((a, b) => a.n.onsetBeats - b.n.onsetBeats); // grace notes move before their main note
  const item = {
    id: `vs-${name.replace(/_/g, '-')}`, set: fast ? 'vocalset-fast' : 'vocalset', split: 'fresh', instrument: 'voice', group: singer[0] === 'f' ? 'voice-female' : 'voice-male', wav, a4: audit.a4,
    scoreNotes: order.map((x) => x.n), truth: order.map((x) => x.t), labelQuality: 'auto',
    labelNote: `Annotated-VocalSet onset/offset version ${v} (transition ${{ 1: 'its own span: onset after the glide', 2: 'joined to the next note: onset at the start of the glide', 3: 'joined to the previous note', 4: 'split in the middle' }[v]}); F0-contour tool, hand correction not confirmed; timing audited against the audio here`,
    license: 'CC-BY-4.0', licenseUse: 'ok', attribution: ATTRIBUTION, piece: name.replace(/^[mf]\d+_/, ''), performer: `vocalset-${singer}`, work: `vocalset-${fast ? name.replace(/^[mf]\d+_/, '') : name.split('_')[1]}`,
    // MEASURED by the audit before any aligner (--compare, version 2): the songs' onsets are within 50 ms of the audible onset for only
    // 58% of rows (p90 170 ms), the fast exercises' for 86% (p90 75 ms). So the songs report nothing tighter than 100 ms, as bach-violin.
    ...(fast ? {} : { labelFloorMs: 100 }),
    scoreNote: `SCORE = the annotation's ground-truth note names and written values (the melody as written); no rests${shift ? `; shifted ${shift} semitones to the key/octave sung` : ''}`, extras, unlabelled: [],
  };
  attachAudit(item, item.truth, audit);
  const bucket = write ? writeItem(item, why) : null;
  return { name, id: item.id, set: item.set, singer, shift, mispitch: item.truth.filter((t) => t.mispitch).length, bucket, notes: truth.length, seconds: audit.seconds, summary: audit.summary, why, offs, suspect: item.truth.filter((t) => t.suspect).length };
}

const argv = process.argv.slice(2);
const value = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
if (argv.includes('--one')) { console.log(JSON.stringify(build(value('one'), Number(value('version', 1)), { write: !argv.includes('--dry') }))); process.exit(0); }
const p90 = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(0.9 * s.length))]; };
const pool = async (rels, args) => { const out = []; let next = 0; await Promise.all(Array.from({ length: Number(value('workers', 6)) }, async () => { while (next < rels.length) { const k = next++; out[k] = await new Promise((res, rej) => { let o = ''; const p = spawn(process.execPath, [fileURLToPath(import.meta.url), '--one', rels[k], ...args], { stdio: ['ignore', 'pipe', 'inherit'] }); p.stdout.on('data', (d) => { o += d; }); p.on('exit', (c) => (c ? rej(new Error(rels[k])) : res(JSON.parse(o)))); }); } })); return out; };
const sum = (rs) => { const offs = rs.flatMap((r) => r.offs ?? []); const m = median(offs); const n = rs.reduce((a, r) => a + (r.notes ?? 0), 0); return { items: rs.length, notes: n, minutes: r3(rs.reduce((a, r) => a + (r.seconds ?? 0), 0) / 60), medianMs: m, p90AbsMs: p90(offs.map(Math.abs)), p90AroundMedianMs: p90(offs.map((o) => Math.abs(o - m))), within50: r3(offs.filter((o) => Math.abs(o) <= 50).length / offs.length), pitchBad: r3(rs.reduce((a, r) => a + (r.summary?.pitchBad ?? 0) * r.notes, 0) / n), own: r3(rs.reduce((a, r) => a + (r.summary?.own ?? 0) * r.notes, 0) / n), suspect: r3(rs.reduce((a, r) => a + (r.suspect ?? 0), 0) / n), wouldQuarantine: rs.filter((r) => r.why?.length).length }; };
const rels = list(1).map((p) => p.slice(ANN(1).length + 1));
if (argv.includes('--compare')) {
  const out = {};
  for (const v of [1, 2, 4]) { const rs = await pool(rels, ['--version', String(v), '--dry']); out[v] = { songs: sum(rs.filter((r) => r.set === 'vocalset')), fast: sum(rs.filter((r) => r.set === 'vocalset-fast')), missing: rs.filter((r) => r.missing).length }; console.log(`version ${v}`, JSON.stringify(out[v])); }
  mkdirSync(join(BENCH, 'fresh'), { recursive: true }); writeFileSync(join(BENCH, 'fresh', 'vocalset-versions.json'), JSON.stringify(out, null, 1));
  process.exit(0);
}
const v = Number(value('version', 1));
const rs = await pool(rels, ['--version', String(v)]);
for (const r of rs) if (r.missing) console.log(`MISSING ${r.name}: ${r.missing}`); else if (r.bucket !== 'fresh') console.log(`QUARANTINE ${r.id}: ${r.why.join('; ')}`);
const ok = rs.filter((r) => !r.missing);
const total = { version: v, vocalset: sum(ok.filter((r) => r.set === 'vocalset' && r.bucket === 'fresh')), 'vocalset-fast': sum(ok.filter((r) => r.set === 'vocalset-fast' && r.bucket === 'fresh')), quarantined: ok.filter((r) => r.bucket !== 'fresh').length, missing: rs.filter((r) => r.missing).length, singers: new Set(ok.filter((r) => r.bucket === 'fresh').map((r) => r.singer)).size };
mkdirSync(join(BENCH, 'fresh'), { recursive: true });
writeFileSync(join(BENCH, 'fresh', 'vocalset-labelcheck.json'), JSON.stringify({ total, items: ok.map(({ offs, ...r }) => r) }, null, 1));
console.log('TOTAL', JSON.stringify(total));
writeSplitSection('vocalset', `## vocalset, vocalset-fast (Annotated-VocalSet; SEALED: fresh)\nEvery kept clip is in \`fresh\`; no design part. 20 singers, each in both sets; work = the song (or the exercise), so the wrong control never pairs two singers of one song. Onset version ${v}.\n${ok.map((r) => `- ${r.id}: ${r.bucket === 'fresh' ? 'fresh' : `QUARANTINE (${r.why.join('; ')})`}`).join('\n')}`);
