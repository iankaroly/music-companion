// THE TUNING OPTIONS (analysis/tuning-option.js) AGAINST urmp's hand-corrected F0 truth, design split only: for every score note
// played once, what the page colours it under each choice (today, a2, cents, cents+a2) and each click route (old, jumps+a), with
// the cents it prints, where they came from, the +- of a second opinion, and the heard length in periods of the printed pitch.
// Per-note records only; tools/tuning-wire-report.mjs makes the tables (by instrument, by period bin, unseen half, disputed truths).
//
//   node tools/tuning-wire-bench.mjs --set urmp --out recs.json [--only <id part>] [--routes old,jumps+a] [--cache <cents cache>]
// The hearing comes from the cents bench's cache (as tuning-display-bench.mjs); a missing entry is heard now.
import { readFileSync, readdirSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { readWav, readF0, hearTake, sourceHash, profileFor } from './cents-bench.mjs';
import { trackCents } from './cents-bench-math.mjs';
import { setInstrument } from '../src/analysis/instruments.js';
import { alignScore } from '../src/analysis/align-score.js';
import { clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { notationVerdicts } from '../src/analysis/note-verdict.js';
import { TUNINGS } from '../src/analysis/tuning-option.js';

const argv = process.argv.slice(2);
const value = (n) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
if (value('set') !== 'urmp') throw new Error('--set urmp (the only design set with an absolute truth)');
const OUT = value('out'); if (!OUT) throw new Error('--out file');
const CACHE = value('cache') ?? join(homedir(), 'data/sync-bench/wave3/cents/run/cache');
const DIR = join(homedir(), 'data/sync-bench/design/urmp');
const ROUTES = (value('routes') ?? 'old,jumps+a').split(',');
const A4 = 440;
const srcHash = sourceHash();
const hz = (m) => A4 * 2 ** ((m - 69) / 12);
const records = [];

for (const f of readdirSync(DIR).filter((x) => x.endsWith('.json')).sort()) {
  const item = JSON.parse(readFileSync(join(DIR, f), 'utf8'));
  if (item.split !== 'design' || /229[3-8]/.test(item.id)) continue;
  if (value('only') && !item.id.includes(value('only'))) continue;
  const profile = setInstrument(profileFor(item.instrument)).id;
  const key = createHash('sha1').update(`${srcHash}|${item.wav}|${statSync(item.wav).size}||${profile}|0`).digest('hex');
  const { samples, sr } = readWav(item.wav);
  const file = join(CACHE, `${key}.json`);
  const heard = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : hearTake(samples, sr);
  const score = item.scoreNotes.map((n, k) => ({ n, k })).sort((a, b) => a.n.onsetBeats - b.n.onsetBeats || a.n.midi - b.n.midi || a.k - b.k)
    .map(({ n }) => ({ id: n.id, midi: n.midi, onsetBeats: n.onsetBeats, durBeats: n.durBeats, measure: 1 }));
  const f0 = readF0(item.wav);
  if (!f0) continue;
  const plays = new Map();
  for (const t of item.truth) plays.set(t.scoreId, [...(plays.get(t.scoreId) ?? []), t]);
  const truthOf = new Map();
  for (const n of score) {
    const ts = plays.get(n.id) ?? [];
    if (ts.length !== 1) continue;
    const tr = trackCents(f0, ts[0].start, ts[0].end, A4);
    if (tr) truthOf.set(n.id, tr.cents - 100 * n.midi);
  }
  const { attempts } = alignScore(heard, score);
  const features = new Map(heard.map((n) => [n, n.trk ? { iqr: n.trk.iqr, second: n.trk.second, over: n.trk.over } : null]));
  const all = [...heard].filter((n) => Number.isFinite(n?.start)).sort((x, y) => x.start - y.start);
  const audio = { samples, sampleRate: sr };
  const first = attempts.filter((a) => (a.pass ?? 0) === 0);
  for (const route of ROUTES) {
    const clicks = route === 'old' ? clicksFromAlignment(attempts)
      : clicksFromAlignment(attempts, { aligner: 'jumps', audio, heard: all, ...(route === 'jumps+a' ? { jumps: { attack: true } } : {}) });
    const shown = {};
    for (const [name, t] of Object.entries(TUNINGS)) {
      shown[name] = notationVerdicts({ attempts, clicks, heard, features, family: profile, goodWithin: 8, tuning: { a2: t.a2, cents: t.cents, audio: t.cents ? audio : null } });
    }
    for (const a of first) {
      const truth = truthOf.get(a.scoreNoteId);
      if (!Number.isFinite(truth)) continue;
      const rec = { item: item.id, inst: item.instrument, id: a.scoreNoteId, route, midi: a.score.midi, truth, v: {} };
      for (const [name, map] of Object.entries(shown)) {
        const v = map.get(a.scoreNoteId);
        const s = v?.sound;
        rec.v[name] = { hp: s ? (s.end - s.start) * hz(a.score.midi) : null, k: v?.kind ?? null, c: v?.cents ?? null, src: v?.source ?? null, pm: v?.plusMinus ?? null };
      }
      records.push(rec);
    }
  }
  process.stderr.write(`${item.id} `);
}
process.stderr.write('\n');
writeFileSync(OUT, JSON.stringify({ command: process.argv.slice(2).join(' '), records }));
