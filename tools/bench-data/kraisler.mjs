// KRAISLER (Zenodo 21082251, KAIST 2026) -> bench manifests, violin part of 20 violin-piano duets.
//   node tools/bench-data/kraisler.mjs
// LABEL ORIGIN: NoteEM score-to-audio alignment, then "reviewed and manually refined by a musically trained annotator" (record page). So "corrected".
// The record warns that OFFSETS are less reliable than onsets. Chords in the part carry one label per note.
// LICENCE CONFLICT: the record is tagged CC BY 4.0 but its own text adds "provided primarily for research purposes and may not be used
// for commercial purposes". The two cannot both hold, so licenseUse is "unclear" and the items are written to held-licence/, out of design and
// exam, until the owner decides (or KAIST answers). Nothing has been tuned or measured on them.
// Two sets per track: kraisler (violin stem, dry microphone) and kraisler-mix (the same take with the piano, hall reverb: the accompanied case).
// SCORE: score_musicxml/NN_VN.musicxml (repeats already expanded by the dataset). Labels paired with the score by pitch order.
// One violinist and one pianist in all 20, so the split can only be by PIECE.
import { DATA, join, readFileSync, readdirSync, musicXmlNotes, scoreNotesOf, pairByPitch, auditLabels, attachAudit, writeItem, writeSplitSection, verdict, hash, r3 } from './common.mjs';
const ROOT = join(DATA, 'kraisler/KRAISLER');
const tracks = readdirSync(join(ROOT, 'annotation_csv')).filter((f) => /_notes_VN\.csv$/.test(f)).map((f) => f.slice(0, 2)).sort();
const meta = {}; for (const t of tracks) { const x = readFileSync(join(ROOT, 'score_musicxml', `${t}_VN.musicxml`), 'utf8'); meta[t] = { xml: x, title: (x.match(/<work-title>([^<]*)/) ?? x.match(/<movement-title>([^<]*)/) ?? [, `track ${t}`])[1].replace(/\s+/g, " ").trim(), composer: (x.match(/type="composer">([^<]*)/) ?? [, '?'])[1].trim() }; }
// Split by composer where one is named (a composer's pieces stay together), otherwise by title; hash order, alternating.
const groups = [...new Set(tracks.map((t) => meta[t].composer !== '?' ? meta[t].composer : meta[t].title))].sort((a, b) => hash(a) - hash(b)); const SPLIT = (t) => (groups.indexOf(meta[t].composer !== '?' ? meta[t].composer : meta[t].title) % 2 ? 'exam' : 'design');
const lines = [];
for (const t of tracks) {
  const lab = readFileSync(join(ROOT, 'annotation_csv', `${t}_notes_VN.csv`), 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(',').map(Number)).map((r) => ({ start: r[0], end: r[1], midi: r[2] })).sort((a, b) => a.start - b.start || a.midi - b.midi);
  const sc = musicXmlNotes(meta[t].xml); const sn = scoreNotesOf(sc.notes); const p = pairByPitch(lab.map((l) => l.midi), sn.map((n) => n.midi));
  const truth = p.pairs.map(([i, j]) => ({ scoreId: sn[j].id, start: r3(lab[i].start), end: r3(lab[i].end), occurrence: 1, mispitch: lab[i].midi !== sn[j].midi || undefined })); const rows = p.pairs.map(([i, j]) => ({ midi: lab[i].midi, start: lab[i].start, end: lab[i].end }));
  const wav = join(ROOT, 'performance_wav', `${t}_VN_dry.wav`); const audit = auditLabels(wav, rows); const fit = r3(p.cost / lab.length); const why = verdict(audit.summary); if (fit > 0.35) why.push(`labels do not fit the part (edit cost ${fit} per label)`);
  for (const [set, file] of [['kraisler', wav], ['kraisler-mix', join(ROOT, 'performance_wav', `${t}_mix_hall.wav`)]]) {
    const item = { id: `kr-${t}`, set, split: SPLIT(t), instrument: 'violin', wav: file, a4: audit.a4, scoreNotes: sn, truth: truth.map((x) => ({ ...x })), labelQuality: 'corrected', labelNote: 'NoteEM score-to-audio alignment, reviewed and refined by hand (offsets less reliable than onsets)', license: 'CC-BY-4.0 tag, but the record text forbids commercial use', licenseUse: 'unclear', piece: `${meta[t].composer}: ${meta[t].title}`, performer: 'kraisler-violinist-01', scoreNote: `score_musicxml/${t}_VN.musicxml, repeats already expanded by the dataset`, unlabelled: p.missing.map((j) => sn[j].id), pairing: { labels: lab.length, score: sn.length, paired: truth.length, extra: p.extra.length, missing: p.missing.length, fit } };
    attachAudit(item, item.truth, audit); const bucket = writeItem(item, why); if (set === 'kraisler') { console.log([item.id, bucket, item.split, item.piece, `labels ${lab.length} score ${sn.length} paired ${truth.length} extra ${p.extra.length} missing ${p.missing.length} fit ${fit}`, JSON.stringify(audit.summary), why.join('; ')].join(' | ')); lines.push(`- ${item.id}: would be ${item.split}; held for licence${why.length ? '; QUARANTINE: ' + why.join('; ') : ''} (${item.piece})`); }
  }
}
writeSplitSection('kraisler', `## kraisler, kraisler-mix\nHELD (licence unclear): the items are in \`held-licence/\`, in neither design nor exam. The split written in each item (by composer, else by title; hash order) applies if the owner clears the licence.\n${lines.join('\n')}`);
