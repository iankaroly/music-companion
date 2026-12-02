// Expressive Solo Violin (Zenodo 5765676, CC-BY 4.0, Muneratti Ortega / UPF) -> bench manifests.
//   node tools/bench-data/expressive-violin.mjs
// THE FREE-RHYTHM TEST. Nine excerpts, one professional violinist, no accompaniment, no metronome, each played deadpan /
// normal / exaggerated. The labels are <nn>_<style>_2.csv, made on the overhead mic (<nn>_<style>_2.wav), so that wav is used.
//   exaggerated csv: onset s, pitch Hz, duration s.   normal csv: onset s, duration s (no pitch).   deadpan: NO csv.
// LABEL ORIGIN: Tony (pYIN + HMM), onsets and offsets "manually corrected" by the author (Frontiers in Psychology 2019, 00776,
// sec. 2.1). The .ton files are Tony sessions. So labelQuality is "corrected".
//
// THE SCORE: the dataset ships the printed scores (.mscz), so the score is NOT taken from a recording. Every chord of
// the violin staff in print order, ties merged, acciaccaturas kept as notes. Two items per labelled take:
//   set expressive-violin          the NEUTRAL rhythm: every onset one beat after the last, every note one beat long
//   set expressive-violin-written  the written rhythm (what a real user's score says)
// Labels are paired with score notes by PITCH ORDER alone (edit distance, no times). For the normal takes, which carry no pitch,
// the pitch is measured in the middle of each label (YIN median). A label no score note matches is dropped from the truth
// and counted (`extra`); a score note no label matches has no truth row (a skipped note) and is counted (`missing`).
// DEADPAN takes have no labels at all and are not used as truth; take 08 has no labels in any style.
import { DATA, join, existsSync, readdirSync, readFileSync, readZip, zipText, neutralRhythm, scoreNotesOf, pairByPitch, hzToMidi, median, readWav, auditLabels, attachAudit, extrasOf, writeItem, writeSplitSection, verdict, hash, r3 } from './common.mjs';
import { parseXml } from '../../src/analysis/xml.js';
import { yin } from '../../src/audio/yin.js';
const DIR = join(DATA, 'expressive-violin');
// The excerpt's score was found by pitch alone: every labelled take against every .mscz, best edit cost (printed as `fit`).
const WORKS = { DvorakSonatine1: 'dvorak-sonatina', DvorakSonatine2: 'dvorak-sonatina', DvorakSonatine4: 'dvorak-sonatina', ElgarChansonDeMatin: 'elgar-chanson-de-matin', ElgarChansonDeNuit1: 'elgar-chanson-de-nuit', ElgarChansonDeNuit2: 'elgar-chanson-de-nuit', GranadosViolinSonata1: 'granados-sonata', GranadosViolinSonata2: 'granados-sonata', '04_granados_adjusted_for_exaggerated': 'granados-sonata' };
const order = [...new Set(Object.values(WORKS))].sort((a, b) => hash(a) - hash(b));
const SPLIT = Object.fromEntries(order.map((w, i) => [w, i % 2 ? 'design' : 'exam']));
const VALUE = { '128th': 1 / 32, '64th': 1 / 16, '32nd': 1 / 8, '16th': 1 / 4, eighth: 1 / 2, quarter: 1, half: 2, whole: 4, breve: 8 };
async function mscz(path) {
  const root = parseXml(await zipText(await readZip(path), (n) => n.endsWith('.mscx')));
  const staff = root.child('Score').all('Staff')[0]; const out = []; let at = 0, sig = 4; const tied = new Map();
  for (const m of staff.all('Measure')) {
    const items = []; for (const el of m.children) if (el.name === 'voice') items.push(...el.children); else items.push(el);
    let cur = 0; const tup = {}; let open = null, grace = 0;
    const len = m.attrs.len ? m.attrs.len.split('/').map(Number).reduce((a, b) => a / b) * 4 : null;
    for (const el of items) {
      if (el.name === 'TimeSig') sig = (el.numberOf('sigN', 4) / el.numberOf('sigD', 4)) * 4;
      if (el.name === 'Tuplet') { const f = el.numberOf('normalNotes', 1) / el.numberOf('actualNotes', 1); if (el.attrs.id) tup[el.attrs.id] = f; else open = f; }
      if (el.name === 'endTuplet') open = null;
      if (el.name !== 'Chord' && el.name !== 'Rest') continue;
      const type = el.textOf('durationType'); const dots = el.numberOf('dots', 0);
      let d = type === 'measure' ? (len ?? sig) : VALUE[type] * (2 - 2 ** -dots);
      if (d === undefined || Number.isNaN(d)) throw new Error(`duration ${type}`);
      const t = el.child('Tuplet'); if (t) d *= tup[t.text.trim()] ?? 1; else if (open) d *= open;
      if (el.name === 'Rest') { cur += d; continue; }
      const g = !!el.children.find((c) => /^(acciaccatura|appoggiatura|grace)/.test(c.name));
      for (const n of el.all('Note')) {
        const midi = n.numberOf('pitch', 0);
        const ends = !!n.child('endSpanner') || n.all('Spanner').some((s) => s.attrs.type === 'Tie' && s.child('prev'));
        const starts = !!n.child('Tie') || n.all('Spanner').some((s) => s.attrs.type === 'Tie' && s.child('next'));
        if (ends && tied.has(midi)) { const p = tied.get(midi); p.durBeats += d; if (!starts) tied.delete(midi); continue; }
        const note = { midi, onsetBeats: at + cur - (g ? 0.04 - 0.001 * grace : 0), durBeats: g ? 0.03 : d }; out.push(note);
        if (starts) tied.set(midi, note);
      }
      if (g) grace++; else { grace = 0; cur += d; }
    }
    at += len ?? cur;
  }
  return out.sort((a, b) => a.onsetBeats - b.onsetBeats || a.midi - b.midi);
}
function readCsv(f) { return readFileSync(f, 'utf8').trim().split(/\r?\n/).map((l) => l.split(',').map(Number)).filter((r) => r.length >= 2 && r.every(Number.isFinite)); }
function pitchOf(wav, t0, d) { // YIN median over the middle of a label (used only where the csv carries no pitch)
  const n = 4096, out = []; for (let k = 1; k <= 7; k++) { const c = Math.round((t0 + (d * (k + 1)) / 10) * wav.sr) - n / 2; const y = yin(wav.samples.subarray(Math.max(0, c), Math.max(0, c) + n), wav.sr, { minFreq: 180, maxFreq: 3000 }); if (y.frequency) out.push(hzToMidi(y.frequency)); }
  return out.length ? median(out) : 0;
}
const scores = {}; for (const f of readdirSync(DIR)) { const n = f.replace(/\.mscz$/, ''); if (WORKS[n]) scores[n] = await mscz(join(DIR, f)); }
const lines = [], log = [];
for (const f of readdirSync(DIR).filter((x) => /^\d\d_(normal|exaggerated)_2\.csv$/i.test(x)).sort()) {
  const [, nn, style] = f.match(/^(\d\d)_(\w+?)_2/); const cand = [`${nn}_${style}_2.wav`, `${nn}_${style[0].toUpperCase()}${style.slice(1)}_2.wav`].find((w) => existsSync(join(DIR, w)));
  if (!cand) { log.push(`${f}: PENDING (no wav yet)`); continue; }
  const wavPath = join(DIR, cand); const rows = readCsv(join(DIR, f)); const wav = readWav(wavPath); const hasHz = rows[0].length === 3;
  const lab = rows.map((r) => ({ start: r[0], end: r[0] + (hasHz ? r[2] : r[1]), raw: hasHz ? hzToMidi(r[1]) : pitchOf(wav, r[0], r[1]) }));
  const tune = median(lab.filter((l) => l.raw).map((l) => l.raw - Math.round(l.raw)));
  const played = lab.map((l) => l.raw - tune);
  let best = null; for (const [name, notes] of Object.entries(scores)) { if (name.startsWith('04_') && (nn !== '04' || style !== 'exaggerated')) continue; const p = pairByPitch(played, notes.map((n) => n.midi)); if (!best || p.cost < best.p.cost) best = { name, notes, p }; }
  const fit = r3(best.p.cost / lab.length); const work = WORKS[best.name]; const split = SPLIT[work];
  const sn = scoreNotesOf(best.notes);
  const truth = best.p.pairs.map(([pi, si]) => ({ scoreId: sn[si].id, start: r3(lab[pi].start), end: r3(lab[pi].end), occurrence: 1, mispitch: Math.abs(played[pi] - sn[si].midi) > 0.5 || undefined }));
  const rowsA = best.p.pairs.map(([pi, si]) => ({ midi: sn[si].midi, start: lab[pi].start, end: lab[pi].end }));
  const audit = auditLabels(wavPath, rowsA); const why = verdict(audit.summary); if (fit > 0.35) why.push(`labels do not fit any score (edit cost ${fit} per label)`);
  for (const [set, notes] of [['expressive-violin', neutralRhythm(sn)], ['expressive-violin-written', sn]]) {
    const item = { id: `ev-${nn}-${style.toLowerCase()}`, set, split, instrument: 'violin', wav: wavPath, a4: audit.a4, scoreNotes: notes, truth: truth.map((t) => ({ ...t })), labelQuality: 'corrected', labelNote: 'Tony (pYIN+HMM) onsets/offsets, manually corrected by the dataset author; paired to the printed score by pitch order', license: 'CC-BY-4.0', licenseUse: 'ok', piece: best.name, performer: 'expressive-violin-01', work, extras: extrasOf(lab, best.p.extra), unlabelled: best.p.missing.map((j) => sn[j].id), scoreNote: `score from ${best.name}.mscz, ${set.endsWith('written') ? 'written' : 'NEUTRAL (one beat per onset)'} rhythm`, pairing: { labels: lab.length, score: sn.length, paired: truth.length, extra: best.p.extra.length, missing: best.p.missing.length, fit } };
    attachAudit(item, item.truth, audit); item.bucket = writeItem(item, why);
    if (set === 'expressive-violin') { const s = audit.summary; log.push([item.id, item.bucket, best.name, `labels ${lab.length} score ${sn.length} paired ${truth.length} extra ${best.p.extra.length} missing ${best.p.missing.length} mispitch ${truth.filter((t) => t.mispitch).length} fit ${fit}`, JSON.stringify(s), why.join('; ')].join(' | ')); lines.push(`- ${item.id}: ${split}${why.length ? ' -> QUARANTINE' : ''} (${best.name})`); }
  }
}
console.log(log.join('\n'));
writeSplitSection('expressive-violin', `## expressive-violin, expressive-violin-written\nSplit by WORK (one violinist played everything, so the performer cannot be held out). Works ordered by sha256, alternating exam/design: ${order.map((w) => `${w} = ${SPLIT[w]}`).join(', ')}.\nThe neutral-rhythm and written-rhythm items of a take share its split.\n${lines.join('\n')}`);
