// URMP (Li et al. 2018, Dryad/Zenodo 5034983, CC0) -> bench manifests, one per single-instrument track.
//   node tools/bench-data/urmp.mjs        rerun any time: folders that are not complete yet are listed as PENDING
// 13 instruments of strings, woodwind and brass, each track recorded ALONE (AuSep_*.wav), 48 kHz 24-bit.
// LABEL ORIGIN: Notes_*.txt (onset s, Hz, duration s) come from the F0 annotation the authors made by pYIN in Tony and then
// corrected by hand (Li et al. 2019, sec. III). So "corrected". One labeller, so never read tighter than +-30 ms.
// THE SCORE is Sco_*.mid, one track per player in file order, times thrown away except the beats. Labels are paired with the score
// by pitch order only. A constant transposition between score and sound (an octave-written bass, a mis-printed part) is searched
// over whole octaves and semitones and, if the whole part fits only there, applied to the SCORE so scoreNotes are sounding pitches; it is listed.
// The players conducted themselves to a piano video, so rhythm here follows the score: this is the INSTRUMENT COVERAGE test, not the free-rhythm one.
// Performers are not named in the dataset, so the split is by PIECE TITLE only (all versions of a title stay together).
import { DATA, join, existsSync, readdirSync, readFileSync, readMidi, scoreNotesOf, pairByPitch, hzToMidi, median, auditLabels, attachAudit, extrasOf, writeItem, dropItem, writeSplitSection, verdict, hash, r3 } from './common.mjs';
import { statSync } from 'node:fs';
import { createHash } from 'node:crypto';
const ROOT = join(DATA, 'urmp/Dataset');
const NAME = { vn: 'violin', va: 'viola', vc: 'cello', db: 'double bass', fl: 'flute', ob: 'oboe', cl: 'clarinet', sax: 'saxophone', bn: 'bassoon', tpt: 'trumpet', hn: 'horn', tbn: 'trombone', tba: 'tuba' };
const titles = [...new Set(['Jupiter', 'Sonata', 'Dance', 'Allegro', 'Entertainer', 'GString', 'Spring', 'Jesus', 'March', 'Maria', 'Hark', 'Waltz', 'Surprise', 'Nocturne', 'Pavane', 'Rejouissance', 'Pirates', 'King', 'Fugue', 'Slavonic', 'Elise', 'Rondeau', 'Jerusalem', 'Miserere', 'Arioso', 'Chorale', 'K515'])].sort((a, b) => hash(a) - hash(b));
const SPLIT = Object.fromEntries(titles.map((t, i) => [t, i % 2 ? 'exam' : 'design']));
// A player's stem is reused in several versions of a piece (the tuba of 22 is the tuba of 23). The second and later uses are dropped: one recording, one item.
const seen = new Map(), dups = [];
const log = [], lines = [], pending = [];
for (const d of readdirSync(ROOT).filter((x) => /^\d\d_/.test(x)).sort()) {
  const [num, title, ...ins] = d.split('_'); const dir = join(ROOT, d); const files = readdirSync(dir);
  const mid = files.find((f) => /^Sco_.*\.mid$/.test(f)); // Files are found by track NUMBER: folder 15 says tbn for track 3 and its files say tpt. The folder's (and the score's) instrument is kept.
  const pick = (kind, i, ext) => files.find((f) => f.startsWith(`${kind}_${i + 1}_`) && f.endsWith(ext)) ?? `${kind}_${i + 1} missing`;
  const need = ins.map((c, i) => [pick('AuSep', i, '.wav'), pick('Notes', i, '.txt')]);
  const have = need.filter(([a, b]) => files.includes(a) && files.includes(b));
  const fresh = files.length && Date.now() - Math.max(...files.map((f) => statSync(join(dir, f)).ctimeMs)) < 90000; // still being unpacked
  if (!mid || have.length < need.length || fresh) { pending.push(`${d} (${have.length}/${need.length} tracks${mid ? '' : ', no score yet'}${fresh ? ', still unpacking' : ''})`); continue; }
  const tracks = readMidi(join(dir, mid)).tracks.filter((t) => t.notes.length); const bad = tracks.length < ins.length;
  ins.forEach((code, i) => {
    const key = createHash('sha1').update(readFileSync(join(dir, need[i][1]))).digest('hex'); const id = `urmp-${num}-${i + 1}-${code}`;
    if (seen.has(key)) { dups.push(`${id} = ${seen.get(key)}`); dropItem('urmp', id); return; }
    seen.set(key, id);
    const lab = readFileSync(join(dir, need[i][1]), 'utf8').trim().split(/\r?\n/).map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length >= 3 && r.every(Number.isFinite)).map((r) => ({ start: r[0], raw: hzToMidi(r[1]), end: r[0] + r[2] }));
    const tune = median(lab.map((l) => l.raw - Math.round(l.raw))); const played = lab.map((l) => l.raw - tune);
    // The track in the player's position is the part; only if it does not fit is another track tried (and said so).
    let best = null; const tryFit = (ti) => { for (const sh of [0, -12, 12, -24, 24, ...[-2, 2, -3, 3, -5, 5, -7, 7, -9, 9, -10, 10]]) { const p = pairByPitch(played, tracks[ti].notes.map((n) => n.midi + sh)); if (!best || p.cost < best.p.cost - 1) best = { ti, sh, p }; } };
    if (tracks[i]) tryFit(i); if (!best || best.p.cost / lab.length > 0.2) tracks.forEach((_, ti) => { if (ti !== i) tryFit(ti); });
    const sn = scoreNotesOf(tracks[best.ti].notes.map((n) => ({ midi: n.midi + best.sh, onsetBeats: n.beat, durBeats: n.dur }))); const { p } = best;
    const rows = p.pairs.map(([a, b]) => ({ midi: sn[b].midi, start: lab[a].start, end: lab[a].end })); const wav = join(dir, need[i][0]); const audit = auditLabels(wav, rows); const why = verdict(audit.summary); const fit = r3(p.cost / lab.length); if (fit > 0.35) why.push(`labels do not fit the part (edit cost ${fit} per label)`);
    const truth = p.pairs.map(([a, b]) => ({ scoreId: sn[b].id, start: r3(lab[a].start), end: r3(lab[a].end), occurrence: 1, mispitch: Math.abs(played[a] - sn[b].midi) > 0.5 || undefined }));
    const item = { id: `urmp-${num}-${i + 1}-${code}`, set: 'urmp', split: SPLIT[title] ?? 'exam', instrument: NAME[code] ?? code, wav, a4: audit.a4, scoreNotes: sn, truth, labelQuality: 'corrected', labelNote: 'pYIN/Tony pitch track corrected by hand by the dataset authors; note table derived from it; paired to the MIDI score by pitch order', license: 'CC0-1.0', licenseUse: 'ok', piece: title, performer: `urmp-${code}-unnamed`, scoreNote: `${mid} track ${best.ti + 1}${best.ti !== i ? ' (NOT the position of the player)' : ''}${best.sh ? `, score shifted ${best.sh} semitones to sounding pitch` : ''}`, work: `urmp-${title}`, extras: extrasOf(lab, p.extra), unlabelled: p.missing.map((j) => sn[j].id), pairing: { labels: lab.length, score: sn.length, paired: truth.length, extra: p.extra.length, missing: p.missing.length, fit } };
    attachAudit(item, truth, audit); const bucket = writeItem(item, why);
    log.push([item.id, bucket, item.instrument, item.scoreNote, `labels ${lab.length} score ${sn.length} paired ${truth.length} extra ${p.extra.length} missing ${p.missing.length} fit ${fit}`, JSON.stringify(audit.summary), why.join('; ')].join(' | ')); lines.push(`- ${item.id}: ${item.split}${why.length ? ' -> QUARANTINE' : ''} (${title}, ${item.instrument})`);
  });
  if (bad) log.push(`${d}: fewer score tracks (${tracks.length}) than players (${ins.length})`);
}
console.log(log.join('\n')); console.log(`same recording as an earlier track, dropped (${dups.length}): ${dups.join(', ')}`); console.log(`PENDING ${pending.length}: ${pending.join(', ')}`);
writeSplitSection('urmp', `## urmp\nSplit by PIECE TITLE (titles ordered by sha256, alternating design/exam; versions of one title stay together). Performers are unnamed in the dataset, so a player may appear on both sides.\nDesign titles: ${titles.filter((t) => SPLIT[t] === 'design').join(', ')}.\nExam titles: ${titles.filter((t) => SPLIT[t] === 'exam').join(', ')}.\n${lines.join('\n')}\nSame stem reused in another version, dropped: ${dups.join(', ') || 'none'}.\nPending (folder not downloaded yet): ${pending.length}`);
