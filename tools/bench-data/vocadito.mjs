// vocadito (Bittner et al. 2021; Zenodo 5578807, CC BY 4.0 on the record; the download carries no licence file) -> SEALED
// fresh manifests, sets `fresh-voice` and `fresh-voice-norhythm`.
//   node tools/bench-data/vocadito.mjs
// 40 short clips of solo, unaccompanied singing, 29 singers, 7 languages, mixed skill, mixed devices (phones among them).
// LABEL ORIGIN: two trained musicians each marked every note (notesA1 / notesA2: onset s, Hz, duration s). A1 is the truth;
// A2 is used only to measure how far two careful people disagree (the label check below), never to make a row.
// THERE IS NO SCORE. The score is BUILT FROM A1's OWN LABELS: each note's pitch rounded to the semitone after the clip's
// median tuning is taken off, and its onset and length in beats = its seconds x 2 (a beat = half a second, so the score's
// rhythm IS the sung rhythm, rests included). So `fresh-voice` is an EASY rhythm case by construction: score = labels, rhythm
// known. `fresh-voice-norhythm` is the same truth against the same notes with every written length thrown away
// (common.mjs neutralRhythm: one beat per onset), which is how a singer's real departures from a printed rhythm look to the
// aligner. Neither can say anything about a wrong printed pitch: the score's pitches are the sung ones.
// Everything goes to the sealed split `fresh` (~/data/sync-bench/fresh/SEAL.md): no aligner is run here or on these items.
import { writeFileSync } from 'node:fs';
import { DATA, BENCH, join, readFileSync, mkdirSync, auditLabels, attachAudit, writeItem, writeSplitSection, verdict, median, neutralRhythm, pairByPitch, hzToMidi, r3 } from './common.mjs';

const DIR = join(DATA, 'vocadito');
const ATTRIBUTION = 'vocadito, R. Bittner, K. Pasalo, J. J. Bosch, G. Meseguer-Brocal, D. Rubinstein (2021), Zenodo 10.5281/zenodo.5578807, CC BY 4.0';
const meta = readFileSync(join(DIR, 'vocadito_metadata.csv'), 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(',')).map(([id, singer, , lang]) => ({ id: Number(id), singer, lang }));
const notesOf = (f) => readFileSync(f, 'utf8').trim().split(/\r?\n/).map((l) => l.split(',').map(Number)).filter((r) => r.length >= 3 && r.every(Number.isFinite) && r[1] > 0).map(([start, hz, dur]) => ({ start, end: start + dur, raw: hzToMidi(hz) })).sort((a, b) => a.start - b.start);
const p90 = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(0.9 * s.length))]; };
const results = [];
for (const m of meta.sort((a, b) => a.id - b.id)) {
  const wav = join(DIR, 'Audio', `vocadito_${m.id}.wav`);
  const a1 = notesOf(join(DIR, 'Annotations/Notes', `vocadito_${m.id}_notesA1.csv`)); const a2 = notesOf(join(DIR, 'Annotations/Notes', `vocadito_${m.id}_notesA2.csv`));
  const tune = median(a1.map((l) => l.raw - Math.round(l.raw)));
  const t0 = a1[0].start;
  const scoreNotes = a1.map((l, k) => ({ id: `s${k}`, midi: Math.round(l.raw - tune), onsetBeats: Math.round((l.start - t0) * 2 * 10000) / 10000, durBeats: Math.round((l.end - l.start) * 2 * 10000) / 10000 }));
  const truth = a1.map((l, k) => ({ scoreId: `s${k}`, start: r3(l.start), end: r3(l.end), occurrence: 1 }));
  // the second annotator against the first: pitch order pairing, then the onset difference of every pair within a semitone
  const p = pairByPitch(a2.map((l) => l.raw - tune), scoreNotes.map((s) => s.midi));
  const agree = p.pairs.filter(([i, j]) => Math.abs(a2[i].raw - tune - scoreNotes[j].midi) <= 0.5).map(([i, j]) => Math.round((a2[i].start - a1[j].start) * 1000));
  const audit = auditLabels(wav, scoreNotes.map((s, k) => ({ midi: s.midi, start: truth[k].start, end: truth[k].end })));
  const why = verdict(audit.summary);
  const base = {
    split: 'fresh', instrument: 'voice', group: 'voice', wav, a4: audit.a4, labelQuality: 'human',
    labelNote: 'vocadito annotator 1 (trained musician), note onsets/offsets/pitch marked by hand; a second annotator\'s marks are the label check, not the truth',
    license: 'CC-BY-4.0', licenseUse: 'ok', attribution: ATTRIBUTION, piece: `vocadito-${m.id} (${m.lang})`, performer: `vocadito-${m.singer}`, work: `vocadito-${m.id}`,
    extras: [], unlabelled: [], annotatorAgreement: { pairs: agree.length, a1: a1.length, a2: a2.length, medianMs: median(agree), p90AbsMs: p90(agree.map(Math.abs)), within50: r3(agree.filter((x) => Math.abs(x) <= 50).length / Math.max(1, agree.length)) },
  };
  let bucket;
  for (const [set, notes, sn] of [['fresh-voice', scoreNotes, 'SCORE = THE LABELS: built from annotator 1, pitch rounded after the clip tuning, rhythm = the sung rhythm (1 beat = 0.5 s). Rhythm known.'], ['fresh-voice-norhythm', neutralRhythm(scoreNotes), 'SCORE = THE LABELS with the rhythm removed (one beat per onset): the order and the pitches are the sung ones.']]) {
    const item = { id: `vocadito-${String(m.id).padStart(2, '0')}`, set, ...base, scoreNotes: notes, truth: truth.map((t) => ({ ...t })), scoreNote: sn };
    attachAudit(item, item.truth, audit); bucket = writeItem(item, why);
  }
  const offs = audit.rows.filter((o) => o.off !== null && !o.beyond).map((o) => Math.round(o.off * 1000));
  results.push({ id: m.id, singer: m.singer, lang: m.lang, bucket, notes: truth.length, seconds: audit.seconds, summary: audit.summary, why, offs, agree, suspect: audit.rows.filter((o) => o.suspect).length });
  console.log(`vocadito-${m.id} ${m.singer} ${m.lang} ${bucket} notes ${truth.length} A2 ${a2.length} pairs ${agree.length} A2-A1 med ${median(agree)} p90|.| ${p90(agree.map(Math.abs))} | audit ${JSON.stringify(audit.summary)} ${why.join('; ')}`);
}
const kept = results.filter((r) => r.bucket === 'fresh');
const offs = kept.flatMap((r) => r.offs), agree = kept.flatMap((r) => r.agree); const om = median(offs);
const total = {
  clips: results.length, kept: kept.length, singers: new Set(kept.map((r) => r.singer)).size, notes: kept.reduce((a, r) => a + r.notes, 0), minutes: r3(kept.reduce((a, r) => a + r.seconds, 0) / 60),
  audit: { medianMs: om, p90AbsMs: p90(offs.map(Math.abs)), p90AroundMedianMs: p90(offs.map((o) => Math.abs(o - om))), within50: r3(offs.filter((o) => Math.abs(o) <= 50).length / offs.length), pitchBad: r3(kept.reduce((a, r) => a + r.summary.pitchBad * r.notes, 0) / kept.reduce((a, r) => a + r.notes, 0)), suspect: r3(kept.reduce((a, r) => a + r.suspect, 0) / kept.reduce((a, r) => a + r.notes, 0)) },
  annotators: { pairs: agree.length, medianMs: median(agree), p90AbsMs: p90(agree.map(Math.abs)), within50: r3(agree.filter((x) => Math.abs(x) <= 50).length / agree.length) },
};
mkdirSync(join(BENCH, 'fresh'), { recursive: true });
writeFileSync(join(BENCH, 'fresh', 'vocadito-labelcheck.json'), JSON.stringify({ total, items: results.map(({ offs: _o, agree: _a, ...r }) => r) }, null, 1));
console.log('TOTAL', JSON.stringify(total));
writeSplitSection('vocadito', `## fresh-voice, fresh-voice-norhythm (vocadito; SEALED: fresh)\nEvery kept clip is in \`fresh\` in both sets; no design part. One clip per song (work = clip); singers S1, S6, S29 sing 3 clips each and some sing 2, all inside fresh. SCORE = THE LABELS (see the adapter header).\n${results.map((r) => `- vocadito-${String(r.id).padStart(2, '0')}: ${r.bucket === 'fresh' ? 'fresh' : `QUARANTINE (${r.why.join('; ')})`} (${r.singer}, ${r.lang})`).join('\n')}`);
