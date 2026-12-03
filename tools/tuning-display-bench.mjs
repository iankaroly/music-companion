// WHAT THE PAGE SAYS ABOUT TUNING, before and after note-verdict.js, against urmp's hand-corrected F0 track (design
// split only). For every urmp design item: the take as the app hears it (the cents bench's cached hearing, variant 0),
// paired as score.js pairs it, and then three displays of the same take:
//   before   every paired note coloured by its distance from the NEAREST semitone, a cross on every wrong pairing
//            (score-view.js as it was)
//   old      note-verdict.js with the old click route (clicksFromAlignment, no options)
//   hybrid   note-verdict.js with the hybrid click route (the take's audio)
//   jumps    note-verdict.js with the path that jumps (jump-path.js; the take's audio and every heard note, as
//            score-view.js hands them), and jumps+a the same with `jumps: { attack: true }` (an option, not in the app's
//            setting). `--no-jumps` leaves both out (they are the slow ones).
// Per display: share of score notes coloured, |p90| of the coloured notes' cents against the truth (cents of the F0
// track's median against the printed note), colour flips against the truth's colour, sharp drawn flat or the reverse,
// and crosses drawn (urmp players play the printed notes: a cross where the truth's pitch is the printed one is false).
//
//   node tools/tuning-display-bench.mjs [--only <id part>] [--cache <cents cache>] > out.txt
// The hearing comes from the cents bench's cache (~/data/sync-bench/wave3/cents/run/cache); a missing entry is heard now.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { readWav, readF0, hearTake, sourceHash, profileFor } from './cents-bench.mjs';
import { trackCents, summarizeErrors } from './cents-bench-math.mjs';
import { setInstrument } from '../src/analysis/instruments.js';
import { alignScore } from '../src/analysis/align-score.js';
import { clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { notationVerdicts } from '../src/analysis/note-verdict.js';
import { intonationHue } from '../src/ui/chart-utils.js';

const argv = process.argv.slice(2);
const value = (n) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
const CACHE = value('cache') ?? join(homedir(), 'data/sync-bench/wave3/cents/run/cache');
const DIR = join(homedir(), 'data/sync-bench/design/urmp');
const A4 = 440;
const srcHash = sourceHash();

const tally = () => ({ notes: 0, coloured: 0, errs: [], flips: 0, wrongWay: 0, crosses: 0, falseCrosses: 0, byInst: new Map() });
const JUMPS = !argv.includes('--no-jumps');
const T = { before: tally(), old: tally(), hybrid: tally(), ...(JUMPS ? { jumps: tally(), 'jumps+a': tally() } : {}) };
const COLOURED = ['good', 'sharp', 'flat'];

for (const f of readdirSync(DIR).filter((x) => x.endsWith('.json')).sort()) {
  const item = JSON.parse(readFileSync(join(DIR, f), 'utf8'));
  if (item.split !== 'design') continue;
  if (value('only') && !item.id.includes(value('only'))) continue;
  const profile = setInstrument(profileFor(item.instrument)).id;
  const key = createHash('sha1').update(`${srcHash}|${item.wav}|${statSync(item.wav).size}||${profile}|0`).digest('hex');
  const { samples, sr } = readWav(item.wav);
  const file = join(CACHE, `${key}.json`);
  const heard = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : hearTake(samples, sr);
  const score = item.scoreNotes.map((n, k) => ({ n, k })).sort((a, b) => a.n.onsetBeats - b.n.onsetBeats || a.n.midi - b.n.midi || a.k - b.k)
    .map(({ n }) => ({ id: n.id, midi: n.midi, onsetBeats: n.onsetBeats, durBeats: n.durBeats, measure: 1 }));
  const f0 = readF0(item.wav);
  const plays = new Map();
  for (const t of item.truth) plays.set(t.scoreId, [...(plays.get(t.scoreId) ?? []), t]);
  const truthOf = new Map();
  for (const n of score) {
    const ts = plays.get(n.id) ?? [];
    if (ts.length !== 1 || !f0) continue;
    const tr = trackCents(f0, ts[0].start, ts[0].end, A4);
    if (tr) truthOf.set(n.id, tr.cents - 100 * n.midi);   // cents of what was played, from the printed note
  }
  const { attempts } = alignScore(heard, score);
  const features = new Map(heard.map((n) => [n, n.trk ? { iqr: n.trk.iqr, second: n.trk.second, over: n.trk.over } : null]));
  const displays = {
    old: notationVerdicts({ attempts, clicks: clicksFromAlignment(attempts), heard, features, family: profile, goodWithin: 8 }),
    hybrid: notationVerdicts({ attempts, clicks: clicksFromAlignment(attempts, { aligner: 'hybrid', audio: { samples, sampleRate: sr } }), heard, features, family: profile, goodWithin: 8 }),
  };
  if (JUMPS) {
    // every heard note, in time order: what score-view.js hands the path (the pairing's sounds and its leftovers)
    const all = [...heard].filter((n) => Number.isFinite(n?.start)).sort((x, y) => x.start - y.start);
    for (const [k, extra] of [['jumps', {}], ['jumps+a', { jumps: { attack: true } }]]) {
      const clicks = clicksFromAlignment(attempts, { aligner: 'jumps', audio: { samples, sampleRate: sr }, heard: all, ...extra });
      displays[k] = notationVerdicts({ attempts, clicks, heard, features, family: profile, goodWithin: 8 });
    }
  }
  const first = attempts.filter((a) => (a.pass ?? 0) === 0);
  for (const a of first) {
    const truth = truthOf.get(a.scoreNoteId);
    if (!Number.isFinite(truth)) continue;
    const wantHue = intonationHue(truth);
    const add = (t, hue, cents, cross) => {
      t.notes += 1;
      const inst = t.byInst.get(item.instrument) ?? { notes: 0, coloured: 0, errs: [] };
      inst.notes += 1;
      if (cross) { t.crosses += 1; if (Math.abs(truth) < 50) t.falseCrosses += 1; }
      if (hue) {
        t.coloured += 1; inst.coloured += 1;
        t.errs.push(cents - truth); inst.errs.push(cents - truth);
        if (hue !== wantHue) { t.flips += 1; if (hue !== 'good' && wantHue !== 'good') t.wrongWay += 1; }
      }
      t.byInst.set(item.instrument, inst);
    };
    // before: the pairing's sound, its nearest-semitone cents, a cross on wrong / octave
    const p = a.played;
    add(T.before, p ? intonationHue(p.cents) : null, p ? p.cents : null, ['wrong', 'octave'].includes(a.verdict));
    for (const k of Object.keys(displays)) {
      const v = displays[k].get(a.scoreNoteId);
      add(T[k], COLOURED.includes(v?.kind) ? v.kind : null, v?.cents, ['wrong', 'octave'].includes(v?.kind));
    }
  }
  process.stderr.write(`${item.id} `);
}
process.stderr.write('\n');

const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');
console.log('URMP DESIGN, absolute (F0 truth), score notes played once: display | notes | coloured% | |p90| of coloured | within 8c | gross% | flip% | wrong-way% | crosses (false)');
for (const [k, t] of Object.entries(T)) {
  const s = summarizeErrors(t.errs);
  console.log(`${k.padEnd(7)} | ${t.notes} | ${f1((100 * t.coloured) / t.notes)} | ${f1(s.p90abs)} | ${f1(s.within8)} | ${f1(s.gross)} | ${f1((100 * t.flips) / t.coloured)} | ${f1((100 * t.wrongWay) / t.coloured)} | ${t.crosses} (${t.falseCrosses})`);
}
console.log('\nby instrument: display instrument | notes | coloured% | |p90|');
for (const [k, t] of Object.entries(T)) {
  for (const [inst, x] of [...t.byInst.entries()].sort()) console.log(`${k.padEnd(7)} ${inst.padEnd(10)} | ${x.notes} | ${f1((100 * x.coloured) / x.notes)} | ${f1(summarizeErrors(x.errs).p90abs)}`);
}
