// WAVE 8 STAGE 0, NOTATION: why a played note stays grey. Every design take of the known-detune bench (MusicNet cello 2217-2222,
// urmp design parts), heard ONCE as recorded, exactly as tools/detune-bench.mjs hears it (its own `hear`, the take's A4, its
// instrument profile), through the app's default notation route ('jumps+attack+repeats', PATH_LISTEN and DEFAULT_TUNING as
// shipped), and for each of the bench's clean rows (score notes played once, >= 60 ms, labels not overlapping) the app's verdict
// AND tools/w8-grey-lib.mjs's diagnostic, which must give the same verdict (`same`). Counting only: no default is touched.
//   node tools/w8-grey-notation.mjs --out <file.json> [--workers 4] [--only <id part>] [--sets cello,urmp] [--aligner <id>]
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { setInstrument } from '../src/analysis/instruments.js';
import { alignScore } from '../src/analysis/align-score.js';
import { clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { notationVerdicts } from '../src/analysis/note-verdict.js';
import { ALIGNERS, listenAt, PATH_LISTEN, DEFAULT_ALIGNER } from '../src/analysis/aligner-option.js';
import { TUNINGS, DEFAULT_TUNING } from '../src/analysis/tuning-option.js';
import { hear, profileFor } from './detune-bench.mjs';
import { readWavF32 } from './detune-lib.mjs';
import { notationDiag } from './w8-grey-lib.mjs';

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const flag = (n, d) => (has(n) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const BENCH = join(homedir(), 'data/sync-bench');
const CELLO = ['2217', '2218', '2219', '2220', '2221', '2222'];
const SPENT = /229[3-8]|fresh/;
const GOOD = 8;

function runItem(job) {
  const t0 = process.threadCpuUsage();
  const item = JSON.parse(readFileSync(job.path, 'utf8'));
  if (item.split !== 'design' || SPENT.test(item.id) || SPENT.test(job.path)) throw new Error(`grey: ${item.id} is not a design item`);
  const profile = setInstrument(profileFor(item.instrument)).id;
  const a4 = Number.isFinite(item.a4) ? item.a4 : 440;
  const { samples, sr } = readWavF32(item.wav);
  const midiOf = new Map(item.scoreNotes.map((n) => [n.id, n.midi]));
  const count = new Map(); for (const t of item.truth) count.set(t.scoreId, (count.get(t.scoreId) ?? 0) + 1);
  const unl = new Set(item.unlabelled ?? []);
  // the detune bench's clean rows, the same filter (detune-bench.mjs runItem)
  const rows = item.truth.filter((t) => count.get(t.scoreId) === 1 && midiOf.has(t.scoreId) && !unl.has(t.scoreId) && t.end - t.start >= 0.06 && t.end * sr <= samples.length)
    .map((t) => ({ id: t.scoreId, start: t.start, end: t.end, midi: midiOf.get(t.scoreId) })).sort((a, b) => a.start - b.start);
  const clean = rows.filter((r, i) => !(rows[i - 1] && rows[i - 1].end > r.start + 1e-4) && !(rows[i + 1] && r.end > rows[i + 1].start + 1e-4));
  const score = item.scoreNotes.map((n, k) => ({ n, k })).sort((a, b) => a.n.onsetBeats - b.n.onsetBeats || a.n.midi - b.n.midi || a.k - b.k)
    .map(({ n }) => ({ id: n.id, midi: n.midi, onsetBeats: n.onsetBeats, durBeats: n.durBeats }));
  const { notes, readings } = hear(samples, sr, a4);
  const audio = { samples, sampleRate: sr };
  // detune-bench.mjs notationRoute, as the app builds it
  const aligned = alignScore(notes, score, { nearMiss: false });
  const chosen = ALIGNERS[job.aligner];
  const options = listenAt(chosen ? { ...chosen, audio } : null, a4, PATH_LISTEN);
  const everySound = [...new Set([...(aligned?.attempts ?? []).map((a) => a?.played), ...(aligned?.extras ?? [])])]
    .filter((n) => Number.isFinite(n?.start)).sort((a, b) => a.start - b.start);
  const clicks = clicksFromAlignment(aligned.attempts, options ? { ...options, ...(options.aligner === 'jumps' ? { heard: everySound } : {}) } : undefined);
  const tuning = { ...TUNINGS[DEFAULT_TUNING], audio: TUNINGS[DEFAULT_TUNING].cents ? audio : null };
  const vm = notationVerdicts({ attempts: aligned.attempts, clicks, heard: everySound, readings, a4, nearMiss: false, family: profile, goodWithin: GOOD, tuning });
  const dg = notationDiag({ attempts: aligned.attempts, clicks, heard: everySound, readings, a4, family: profile, tuning, samples, sr, goodWithin: GOOD });
  // the next label onset after each row (any truth row): where the note's slot ends
  const onsets = item.truth.map((t) => t.start).sort((a, b) => a - b);
  const nextOnset = (s) => { for (const t of onsets) if (t > s + 1e-4) return t; return null; };
  const out = clean.map((r) => {
    const v = vm.get(r.id); const d = dg.get(r.id) ?? null;
    return { id: r.id, midi: r.midi, s: Math.round(r.start * 1000), e: Math.round(r.end * 1000), next: Number.isFinite(nextOnset(r.start)) ? Math.round(nextOnset(r.start) * 1000) : null,
      app: v ? { kind: v.kind, why: v.why ?? null, cents: Number.isFinite(v.cents) ? Math.round(v.cents * 10) / 10 : null, src: v.source ?? null } : null,
      same: (v?.kind ?? null) === (d?.kind ?? null) && (v?.why ?? null) === (d?.why ?? null) ? 1 : 0, d };
  });
  const cpu = process.threadCpuUsage(t0);
  return { id: item.id, set: item.set, instrument: item.instrument, profile, a4, seconds: samples.length / sr, wav: item.wav, aligner: job.aligner, tuning: DEFAULT_TUNING, listen: PATH_LISTEN, rows: out, cpuSeconds: (cpu.user + cpu.system) / 1e6 };
}

function jobsOf() {
  const sets = flag('sets', 'cello,urmp').split(',');
  const only = has('only') ? flag('only').split(',') : null;
  const aligner = flag('aligner', DEFAULT_ALIGNER);
  const jobs = [];
  if (sets.includes('cello')) for (const rec of CELLO) jobs.push({ path: join(BENCH, 'design/mn-plain', `mn-plain-${rec}.json`), aligner });
  if (sets.includes('urmp')) for (const f of readdirSync(join(BENCH, 'design/urmp')).filter((x) => x.endsWith('.json')).sort()) jobs.push({ path: join(BENCH, 'design/urmp', f), aligner });
  return jobs.filter((j) => !SPENT.test(j.path) && (!only || only.some((o) => basename(j.path).includes(o))));
}

async function main() {
  const out = flag('out'); if (!out) throw new Error('--out <file.json>');
  const jobs = jobsOf();
  const workers = Math.max(1, Math.min(Number(flag('workers', 4)), jobs.length));
  console.log(`grey notation: ${jobs.length} takes, ${workers} workers, aligner ${jobs[0].aligner}, tuning ${DEFAULT_TUNING}, listen ${PATH_LISTEN}`);
  const results = new Array(jobs.length); let next = 0;
  await Promise.all(Array.from({ length: workers }, () => new Promise((done, fail) => {
    const w = new Worker(new URL(import.meta.url), { workerData: 'grey' });
    const give = () => { if (next >= jobs.length) { w.terminate(); done(); return; } const k = next++; w.postMessage({ k, job: jobs[k] }); };
    w.on('message', ({ k, result, error }) => {
      if (error) { w.terminate(); fail(new Error(`${jobs[k].path}: ${error}`)); return; }
      results[k] = result; process.stderr.write(`  ${result.id} ${result.cpuSeconds.toFixed(1)} s cpu, same ${result.rows.filter((r) => r.same).length}/${result.rows.length}\n`); give();
    });
    w.on('error', fail);
    give();
  })));
  writeFileSync(out, JSON.stringify({ command: `node tools/w8-grey-notation.mjs ${argv.join(' ')}`, results }));
  const all = results.flatMap((x) => x.rows);
  console.log(`rows ${all.length}, diagnostic == app verdict on ${all.filter((r) => r.same).length}`);
}
if (!isMainThread && workerData === 'grey') parentPort.on('message', ({ k, job }) => { try { parentPort.postMessage({ k, result: runItem(job) }); } catch (e) { parentPort.postMessage({ k, error: String(e?.stack ?? e) }); } });
else if (isMainThread && process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e); process.exit(1); });
