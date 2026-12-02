// FREE BENCH: click accuracy on the shared benchmark, playing that repeats, skips, rushes and ignores the rhythm.
//
//   node tools/free-bench.mjs --split design --set 'mn-*' --quick --aligner hybrid
//   node tools/free-bench.mjs --split exam --set mn-plain --aligner hybrid --controls --out /tmp/x.json
//
//   --bench <dir>     default ~/data/sync-bench; items are <dir>/<design|exam>/<set>/<id>.json
//   --split design|exam|all      (default design)     --set a,b,'mn-*'  (default every set)    --only <text in the id>,...
//   --instrument cello,...       --group cello_heldout,...   (manifests may carry a `group`)
//   --aligner old|hybrid|<any name clickTimesOf knows>|module:/abs/file.mjs   (default hybrid, the sync goal's current best)
//                     a module exports default ({ samples, sampleRate, notes, heard, baseline, instrument, a4, options })
//                     -> [{ start, times? } | null] one per note; it may be async. `times` = every occurrence it found.
//   --opts '{"onset":8}'         the aligner's own numbers (passed as options.<aligner>; for `old`, to estimateTimes)
//   --quick [s]       the first 90 (or s) seconds of each recording and the part of the score they cover
//   --cache <dir>     keep the segmenter's notes per recording; keyed by the audio file AND the source of src/audio,
//                     notes.js, instruments.js, so it never has to be deleted by hand
//   --workers N       default 14        --items  also print a line per recording
//   --controls        oracle (true times, straight into the scoring), oracle-path (true times as the HEARD notes, through
//                     the app's own pairing; repeats and skips lose notes here and that is the pairing's, not the
//                     audio's, ceiling), shift (audio 5 s late), wrong (another recording against this score)
//   --control <name>  run only that control        --out <file.json>
//
// THE PATH IS THE APP'S: the functions tools/click-accuracy.mjs measures (Analyzer + NoteSegmenter with the instrument's
// profile, alignScore, syncTake, clickTimesOf) imported from it, not copied. The aligner is handed audio and the
// time-free score; truth is read only by free-bench-score.mjs after the clicks exist. How a note played twice or never
// is scored is written at the top of free-bench-score.mjs.
// EXAM ITEMS: per-note rows are never written or printed, only totals. DESIGN items write per-note rows to --out.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { serialize, deserialize } from 'node:v8';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readWav, hearLive, appClicks, clicksFor, profileFor } from './click-accuracy.mjs';
import { setInstrument } from '../src/analysis/instruments.js';
import { problemsOf, excerpt, scoreItem, summarize, LENGTH_BINS, STRAY_BINS } from './free-bench-score.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONTROLS = ['oracle', 'oracle-path', 'shift', 'wrong'];
const SHIFT = 5;
const ORACLE_BYPASS = { rounds: 0, wide: 0, trust: 'all', bracket: 0, chordGroups: false };

export function loadItem(path, seconds) {
  const item = JSON.parse(readFileSync(path, 'utf8'));
  const problems = problemsOf(item);
  if (problems.length) throw new Error(`${path}: ${problems.join('; ')}`);
  const cut = seconds ? excerpt(item, seconds) : item;
  // the order the app reads a part in (click-accuracy readScore), and nothing but the four time-free fields
  const scoreNotes = cut.scoreNotes.map(({ id, midi, onsetBeats, durBeats }) => ({ id, midi, onsetBeats, durBeats }))
    .map((n, k) => ({ n, k })).sort((a, b) => a.n.onsetBeats - b.n.onsetBeats || a.n.midi - b.n.midi || a.k - b.k).map((x) => x.n);
  return { ...cut, scoreNotes };
}

// ---------------------------------------------------------------------------
// predict: never handed a truth row
// ---------------------------------------------------------------------------
function hear(audio, sr, item, key, job) {
  const file = job.cache && key ? join(job.cache, `${createHash('sha1').update(`${job.srcHash}|${key}|${item.a4}|${item.profile}|${audio.length}`).digest('hex')}.v8`) : null;
  if (file && existsSync(file)) return deserialize(readFileSync(file));
  const heard = hearLive(audio, sr, item.a4);
  if (file) { mkdirSync(job.cache, { recursive: true }); writeFileSync(file, serialize(heard)); }
  return heard;
}

async function align({ audio, sr, notes, heard, item, job, safeguards }) {
  const { direct, bridge, heads } = appClicks(heard, notes);
  if (job.aligner === 'old' || safeguards) return clicksFor(notes, direct, bridge, heads, safeguards ?? job.opts);
  if (job.aligner.startsWith('module:')) {
    const baseline = clicksFor(notes, direct, bridge, heads);
    const { default: fn } = await import(pathToFileURL(job.aligner.slice(7)).href);
    return fn({ samples: audio, sampleRate: sr, notes, heard, baseline, instrument: item.instrument, a4: item.a4, options: job.opts });
  }
  return clicksFor(notes, direct, bridge, heads, { aligner: job.aligner, audio: { samples: audio, sampleRate: sr }, notes, heard, a4: item.a4, [job.aligner]: job.opts });
}

async function runJob(job) {
  const t0 = Date.now();
  const item = loadItem(job.path, job.seconds);
  item.profile = setInstrument(profileFor(item.instrument)).id;
  const { scoreNotes: notes, truth } = item;
  let clicks; let audioSeconds = 0; let alignSeconds = 0;
  if (job.mode === 'oracle') {
    const starts = new Map(notes.map((n) => [n.id, []]));
    for (const t of truth) starts.get(t.scoreId).push(t.start);
    clicks = notes.map((n) => { const times = starts.get(n.id).sort((a, b) => a - b); return times.length ? { start: times[0], times } : null; });
  } else if (job.mode === 'oracle-path') {
    const midi = new Map(notes.map((n) => [n.id, n.midi]));
    const heard = truth.map((t) => ({ midi: midi.get(t.scoreId), start: t.start, end: t.end, cents: 0 })).sort((a, b) => a.start - b.start || a.midi - b.midi);
    clicks = await align({ notes, heard, item, job, safeguards: ORACLE_BYPASS });
  } else {
    const path = job.mode === 'wrong' ? job.wrongWav : item.wav;
    const { samples, sr } = readWav(path);
    let audio = job.seconds ? samples.subarray(0, Math.floor(job.seconds * sr)) : samples;
    if (job.mode !== 'wrong') { const late = problemsOf(item, audio.length / sr).filter((p) => p.includes('after the audio')); if (late.length) throw new Error(`${item.id}: ${late}`); }
    if (job.mode === 'shift') { const a = new Float32Array(audio.length + SHIFT * sr); a.set(audio, SHIFT * sr); audio = a; }
    audioSeconds = audio.length / sr;
    const st = statSync(path);
    const heard = hear(audio, sr, item, `${path}|${st.size}|${st.mtimeMs}|${job.mode === 'shift' ? SHIFT : 0}`, job);
    const t1 = Date.now();
    clicks = await align({ audio, sr, notes, heard, item, job });
    alignSeconds = (Date.now() - t1) / 1000;
  }
  if (clicks?.length !== notes.length) throw new Error(`${item.id}: the aligner returned ${clicks?.length} clicks for ${notes.length} notes`);
  const rows = scoreItem({ scoreNotes: notes, truth, clicks });
  return { id: item.id, set: item.set, split: item.split, instrument: item.instrument, group: item.group ?? item.instrument, labelQuality: item.labelQuality, licenseUse: item.licenseUse, rows, audioSeconds, alignSeconds, seconds: (Date.now() - t0) / 1000 };
}

// ---------------------------------------------------------------------------
// the driver
// ---------------------------------------------------------------------------
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');
const f0 = (x) => (Number.isFinite(x) ? String(Math.round(x)) : '-');
const matches = (name, list) => list.some((p) => (p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : p === name));

function sourceHash() {
  const h = createHash('sha1');
  const audio = join(ROOT, 'src/audio');
  for (const f of [...readdirSync(audio).filter((x) => x.endsWith('.js')).sort().map((x) => join(audio, x)), join(ROOT, 'src/analysis/notes.js'), join(ROOT, 'src/analysis/instruments.js')]) h.update(readFileSync(f));
  return h.digest('hex');
}

function runPool(jobs, size) {
  return new Promise((resolve, reject) => {
    const results = new Array(jobs.length);
    let next = 0; let left = jobs.length;
    if (!left) return resolve(results);
    for (let w = 0; w < Math.min(size, jobs.length); w++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: 'free-bench' });
      const give = () => { if (next < jobs.length) { const k = next++; worker.postMessage({ k, job: jobs[k] }); } else worker.terminate(); };
      worker.on('message', ({ k, result, error }) => {
        results[k] = error ? { error, path: jobs[k].path } : result;
        if (error) console.error(`FAILED ${jobs[k].path}: ${error}`);
        if (--left === 0) resolve(results);
        give();
      });
      worker.on('error', reject);
      give();
    }
  });
}

export function groupBy(results, keyOf) {
  const out = new Map();
  for (const r of results) { const k = keyOf(r); if (!out.has(k)) out.set(k, []); out.get(k).push(r); }
  return [...out].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, rs]) => ({ key, items: rs.length, ...summarize(rs.flatMap((r) => r.rows)) }));
}

const HEAD = `${'items'.padStart(5)} ${'notes'.padStart(6)} | ${'RIGHT'.padStart(5)} ${'first'.padStart(5)} |  @50  @100  @250 | med  p90 sign ms | early% none%  occ% | skipped refused%`;
function line(label, w, s) {
  return `  ${label.padEnd(w)} ${String(s.items ?? 1).padStart(5)} ${String(s.notes).padStart(6)} | ${f1(s.right).padStart(5)} ${f1(s.first).padStart(5)} | ${f1(s.w50).padStart(4)} ${f1(s.w100).padStart(5)} ${f1(s.w250).padStart(5)} | ${f0(s.medianMs).padStart(3)} ${f0(s.p90Ms).padStart(4)} ${f0(s.signedMedianMs).padStart(4)}    | ${f1(s.early).padStart(6)} ${f1(s.none).padStart(5)} ${f1(s.occ).padStart(5)} | ${String(s.skipped).padStart(7)} ${f1(s.refused).padStart(7)}`;
}
function table(title, rows, key) {
  const w = Math.max(10, ...rows.map((r) => r.key.length));
  console.log(`\n${title}\n  ${''.padEnd(w)} ${HEAD}`);
  for (const s of rows) console.log(line(s.key, w, s));
  if (key === false) return;
  for (const [field, names, what] of [['byLength', LENGTH_BINS, 'RIGHT % by played length (ms), with notes'], ['byStray', STRAY_BINS, 'RIGHT % by distance from the local tempo, with notes']]) {
    console.log(`\n  ${what}\n  ${''.padEnd(w)} ${names.map((b) => b.padStart(13)).join('')}`);
    for (const s of rows) console.log(`  ${s.key.padEnd(w)} ${names.map((b) => (s[field][b].n ? `${f1(s[field][b].right)} (${s[field][b].n})` : '-').padStart(13)).join('')}`);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const has = (n) => argv.includes(`--${n}`);
  const value = (n) => { const v = has(n) ? argv[argv.indexOf(`--${n}`) + 1] : undefined; return v === undefined || v.startsWith('--') ? undefined : v; };
  const list = (n) => value(n)?.split(',');
  const bench = value('bench') ?? join(homedir(), 'data/sync-bench');
  const split = value('split') ?? 'design';
  if (!['design', 'exam', 'all'].includes(split)) { console.error('--split must be design, exam or all'); process.exit(2); }
  const only = value('control');
  if (only && !CONTROLS.includes(only)) { console.error(`--control must be one of ${CONTROLS.join(' ')}`); process.exit(2); }
  const items = [];
  for (const s of split === 'all' ? ['design', 'exam'] : [split]) {
    const dir = join(bench, s);
    if (!existsSync(dir)) continue;
    for (const set of readdirSync(dir).sort()) {
      if (!statSync(join(dir, set)).isDirectory() || (list('set') && !matches(set, list('set')))) continue;
      for (const f of readdirSync(join(dir, set)).filter((x) => x.endsWith('.json')).sort()) {
        const path = join(dir, set, f);
        const it = JSON.parse(readFileSync(path, 'utf8'));
        // A JSON beside the manifests that is not a manifest (a notes file) is not an item. One that IS and is broken is said.
        if (!it?.wav) continue;
        if (list('only') && !list('only').some((o) => it.id.includes(o))) continue;
        if (list('instrument') && !list('instrument').includes(it.instrument)) continue;
        if (list('group') && !list('group').includes(it.group)) continue;
        const problems = problemsOf(it);
        if (it.split !== s) problems.push(`in ${s}/ but says split ${it.split}`);
        if (!existsSync(it.wav)) problems.push(`no file ${it.wav}`);
        if (problems.length) { console.error(`REFUSED ${path}: ${problems.join('; ')}`); process.exitCode = 1; continue; }
        items.push({ path, id: it.id, set: it.set, wav: it.wav, size: it.truth.length });
      }
    }
  }
  if (!items.length) { console.error('no items selected'); process.exit(2); }
  const base = {
    aligner: value('aligner') ?? 'hybrid', opts: JSON.parse(value('opts') ?? '{}'),
    seconds: has('quick') ? Number(value('quick') ?? 90) : null, cache: value('cache') ?? null, srcHash: sourceHash(),
  };
  const jobsFor = (mode) => items.map((it, k) => {
    // the next item that is another recording: in the same set if there is one, else anywhere in the run
    const rot = [...items.slice(k + 1), ...items.slice(0, k)].filter((o) => o.wav !== it.wav);
    const wrongWav = (rot.find((o) => o.set === it.set) ?? rot[0])?.wav;
    return { ...base, mode, path: it.path, wrongWav, size: it.size };
  }).filter((j) => mode !== 'wrong' || j.wrongWav).sort((a, b) => b.size - a.size);
  const workers = Number(value('workers') ?? 14);
  const command = `node tools/free-bench.mjs ${argv.map((a) => (/[^\w./:=,-]/.test(a) ? `'${a}'` : a)).join(' ')}`;
  console.log(`FREE BENCH   ${command}`);
  console.log(`${items.length} items   split ${split}   aligner ${base.aligner} ${JSON.stringify(base.opts)}   ${base.seconds ? `first ${base.seconds} s` : 'full length'}   RIGHT = click in [start-30 ms, next note start) of any playing of the note`);
  const t0 = Date.now();
  const report = { command, aligner: base.aligner, opts: base.opts, seconds: base.seconds, split, modes: {} };
  for (const mode of only ? [only] : ['real', ...(has('controls') ? CONTROLS : [])]) {
    const all = await runPool(jobsFor(mode), workers);
    const ok = all.filter((r) => r && !r.error);
    const failed = all.filter((r) => r?.error);
    if (failed.length) process.exitCode = 1;
    if (!ok.length) { console.error(`${mode}: nothing ran`); continue; }
    const name = mode === 'real' ? '' : `CONTROL ${mode}: `;
    const bySet = groupBy(ok, (r) => `${r.split}/${r.set}`);
    const byGroup = groupBy(ok, (r) => `${r.split}/${r.set}/${r.group}`);
    table(`${name}PER SET`, bySet, mode === 'real');
    if (mode === 'real') table('PER SET AND GROUP', byGroup, false);
    if (mode === 'real' && has('items')) table('PER RECORDING', groupBy(ok, (r) => `${r.split}/${r.set}/${r.id}`), false);
    const mins = ok.reduce((a, r) => a + r.audioSeconds, 0) / 60;
    if (mins && mode === 'real') console.log(`\n  ${f1(mins)} min of audio   aligner ${f1(ok.reduce((a, r) => a + r.alignSeconds, 0) / mins)} s per minute of audio`);
    if (failed.length) console.log(`  FAILED ITEMS: ${failed.length}`);
    report.modes[mode] = {
      bySet, byGroup, failed,
      items: ok.map(({ rows, ...r }) => ({ ...r, summary: summarize(rows), ...(r.split === 'design' && mode === 'real' ? { rows } : {}) })),
    };
  }
  const out = value('out') ?? join(tmpdir(), 'free-bench', `${split}-${base.aligner.replace(/\W+/g, '_')}${base.seconds ? '-quick' : ''}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report));
  console.log(`\n${f0((Date.now() - t0) / 1000)} s   -> ${out}`);
}

if (!isMainThread && workerData === 'free-bench') {
  parentPort.on('message', async ({ k, job }) => {
    try { parentPort.postMessage({ k, result: await runJob(job) }); } catch (e) { parentPort.postMessage({ k, error: String(e?.message ?? e) }); }
  });
} else if (isMainThread && process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e); process.exit(1); });
