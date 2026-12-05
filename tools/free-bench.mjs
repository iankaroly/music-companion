// FREE BENCH: click accuracy on the shared benchmark, playing that repeats, skips, rushes and ignores the rhythm.
//
//   node tools/free-bench.mjs --split design --set 'mn-*' --quick --aligner hybrid
//   node tools/free-bench.mjs --split exam --set mn-plain --aligner hybrid --controls --out /tmp/x.json
//
//   --bench <dir>     default ~/data/sync-bench; items are <dir>/<design|exam>/<set>/<id>.json
//   --split design|exam|all      (default design)     --set a,b,'mn-*'  (default every set)    --only <text in the id>,...
//                     fresh = the SEALED set (~/data/sync-bench/fresh/SEAL.md): run by the lead once, totals only, like exam.
//                     It is never part of `all`, it refuses --items, and no per-note row of it is written.
//   --instrument cello,...       --group cello_heldout,...   (manifests may carry a `group`)
//   --aligner old|hybrid|<any name clickTimesOf knows>|module:/abs/file.mjs   (default hybrid, the sync goal's current best)
//                     a module exports default ({ samples, sampleRate, notes, heard, baseline, instrument, a4, options })
//                     -> [{ start, times? } | null] one per note; it may be async. `times` = every occurrence it found.
//   --opts '{"onset":8}'         the aligner's own numbers (passed as options.<aligner>; for `old`, to estimateTimes)
//   --quick [s]       the first 90 (or s) seconds of each recording against the WHOLE score, as when a player stops partway
//   --excerpt-known   with --quick: also cut the score to the part those seconds cover. The cut is read from the truth, so the
//                     aligner is told where the recording stops. An easier task, labelled wherever it is printed or saved.
//                     Every number published before 2026-12-02 (93.6, 93.9, exam 87.4) is one of these.
//   --tuning manifest hand the aligner the manifest's a4, which for urmp, bach-violin and expressive-violin was measured with
//                     the labels' help. Default `app`: 440, the app's own setting (within 0.4 points of it on those sets)
//   --cache <dir>     where the segmenter's notes per recording are kept (default <bench>/cache, shared by every run;
//                     `none` = off); keyed by the audio file AND the source of src/audio, notes.js, instruments.js, so it
//                     never has to be deleted by hand. Files appear whole (temp + rename). Jobs that share a recording
//                     wait for the first of them, so each recording is segmented once
//   --workers N       default 6, the share of one run on this Mac (heavy.py gates the rest)        --items  also print a line per recording
//   --controls        oracle (true times, straight into the scoring), oracle-path (true times as the HEARD notes, through
//                     the app's own pairing; repeats and skips lose notes here and that is the pairing's, not the
//                     audio's, ceiling), shift (audio 5 s late), wrong (another PIECE's recording against this score; a job
//                     with no other piece in the run is dropped and counted), leak (truth times replaced by random ones:
//                     every click must be the same, or truth reaches the prediction; exit 1. With --excerpt-known it is
//                     expected to fail, and does)
//   --control <name>  run only that control        --out <file.json>
//
// THE PATH IS THE APP'S: the functions tools/click-accuracy.mjs measures (Analyzer + NoteSegmenter with the instrument's
// profile, alignScore, syncTake, clickTimesOf) imported from it, not copied. The aligner is handed audio and the
// time-free score (predictInput strips the rest); truth is read only by free-bench-score.mjs after the clicks exist. How a note played twice or never
// is scored is written at the top of free-bench-score.mjs.
// EXAM ITEMS: per-note rows are never written or printed, only totals. DESIGN items write per-note rows to --out.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { serialize, deserialize } from 'node:v8';
import { Worker, isMainThread, parentPort, threadId, workerData } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readWav, hearLive, appClicks, clicksFor, profileFor } from './click-accuracy.mjs';
import { setInstrument } from '../src/analysis/instruments.js';
import { problemsOf, head, excerpt, scoreItem, summarize, realFast, MIN_FAST, FAST_LIMITS, LENGTH_BINS, STRAY_BINS } from './free-bench-score.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONTROLS = ['oracle', 'oracle-path', 'shift', 'wrong', 'leak'];
const SHIFT = 5;
const ORACLE_BYPASS = { rounds: 0, wide: 0, trust: 'all', bracket: 0, chordGroups: false };

// Random truth for the leak control: every row gets a random time in the recording, rows swap their notes.
export function randomTruth(item, seed = 1) {
  let x = seed >>> 0;
  const rnd = () => { x = (x + 0x6d2b79f5) >>> 0; let t = x; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const end = Math.max(...item.truth.map((t) => t.end));
  const ids = item.truth.map((t) => t.scoreId);
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  return { ...item, truth: item.truth.map((t, i) => { const start = rnd() * end; return { scoreId: ids[i], start, end: start + 0.1, occurrence: i }; }) };
}

// known = EXCERPT KNOWN, see the header. The order is the one the app reads a part in (click-accuracy readScore).
export function loadItem(path, seconds, { known = false, random = 0 } = {}) {
  let item = JSON.parse(readFileSync(path, 'utf8'));
  const problems = problemsOf(item);
  if (problems.length) throw new Error(`${path}: ${problems.join('; ')}`);
  if (random) item = randomTruth(item, random);
  const cut = !seconds ? item : known ? excerpt(head(item, seconds), seconds) : head(item, seconds);
  const scoreNotes = cut.scoreNotes.map(({ id, midi, onsetBeats, durBeats }) => ({ id, midi, onsetBeats, durBeats }))
    .map((n, k) => ({ n, k })).sort((a, b) => a.n.onsetBeats - b.n.onsetBeats || a.n.midi - b.n.midi || a.k - b.k).map((x) => x.n);
  return { ...cut, scoreNotes };
}
// All that the prediction gets of an item: no truth, no audit, no edit log, nothing that was made from a label time.
export function predictInput({ id, instrument, a4, scoreNotes }, tuning) {
  return { id, instrument, a4: tuning === 'app' ? 440 : a4, scoreNotes };
}

// ---------------------------------------------------------------------------
// predict: never handed a truth row
// ---------------------------------------------------------------------------
function hear(audio, sr, item, key, job) {
  const file = job.cache && key ? join(job.cache, `${createHash('sha1').update(`${job.srcHash}|${key}|${item.a4}|${item.profile}|${audio.length}`).digest('hex')}.v8`) : null;
  if (file && existsSync(file)) return deserialize(readFileSync(file));
  const heard = hearLive(audio, sr, item.a4);
  if (file) {
    mkdirSync(job.cache, { recursive: true });
    const part = `${file}.${process.pid}-${threadId}.part`;
    writeFileSync(part, serialize(heard)); renameSync(part, file);
  }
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

async function predict(job, item, mode) {
  const notes = item.scoreNotes;
  const path = mode === 'wrong' ? job.wrongWav : job.wav;
  const { samples, sr } = readWav(path);
  let audio = job.seconds ? samples.subarray(0, Math.floor(job.seconds * sr)) : samples;
  if (mode === 'shift') { const a = new Float32Array(audio.length + SHIFT * sr); a.set(audio, SHIFT * sr); audio = a; }
  const st = statSync(path);
  const heard = hear(audio, sr, item, `${path}|${st.size}|${st.mtimeMs}|${mode === 'shift' ? SHIFT : 0}`, job);
  const t1 = Date.now();
  const clicks = await align({ audio, sr, notes, heard, item, job });
  if (clicks?.length !== notes.length) throw new Error(`${item.id}: the aligner returned ${clicks?.length} clicks for ${notes.length} notes`);
  return { clicks, audioSeconds: audio.length / sr, alignSeconds: (Date.now() - t1) / 1000 };
}

async function runJob(job) {
  const t0 = Date.now();
  const full = loadItem(job.path, job.seconds, { known: job.known });
  const item = predictInput(full, job.tuning);
  item.profile = setInstrument(profileFor(item.instrument)).id;
  const { scoreNotes: notes, truth } = full;
  let clicks; let audioSeconds = 0; let alignSeconds = 0;
  if (job.mode === 'oracle') {
    const starts = new Map(notes.map((n) => [n.id, []]));
    for (const t of truth) starts.get(t.scoreId).push(t.start);
    clicks = notes.map((n) => { const times = starts.get(n.id).sort((a, b) => a - b); return times.length ? { start: times[0], times } : null; });
  } else if (job.mode === 'oracle-path') {
    const midi = new Map(notes.map((n) => [n.id, n.midi]));
    const heard = truth.map((t) => ({ midi: midi.get(t.scoreId), start: t.start, end: t.end, cents: 0 })).sort((a, b) => a.start - b.start || a.midi - b.midi);
    clicks = await align({ notes, heard, item, job, safeguards: ORACLE_BYPASS });
  } else if (job.mode === 'leak') {
    const blind = predictInput(loadItem(job.path, job.seconds, { known: job.known, random: 1 }), job.tuning);
    blind.profile = item.profile;
    const a = await predict(job, item, 'real'); const b = await predict(job, blind, 'real');
    const at = (notesOf, r) => new Map(notesOf.map((n, i) => [n.id, JSON.stringify(r.clicks[i])]));
    const A = at(notes, a); const B = at(blind.scoreNotes, b);
    const ids = new Set([...A.keys(), ...B.keys()]);
    return { id: full.id, set: full.set, split: full.split, notes: ids.size, differ: [...ids].filter((k) => A.get(k) !== B.get(k)).length };
  } else {
    ({ clicks, audioSeconds, alignSeconds } = await predict(job, item, job.mode));
    if (job.mode === 'real') { const late = problemsOf(full, audioSeconds).filter((p) => p.includes('after the audio')); if (late.length) throw new Error(`${item.id}: ${late}`); }
  }
  const rows = scoreItem({ scoreNotes: notes, truth, clicks, extras: full.extras, unlabelled: full.unlabelled, labelOffset: job.labelOffset });
  return { id: full.id, set: full.set, split: full.split, instrument: full.instrument, group: full.group ?? full.instrument, labelQuality: full.labelQuality, licenseUse: full.licenseUse, floorMs: full.labelFloorMs ?? 0, synthetic: !!full.synthetic, rows, audioSeconds, alignSeconds, seconds: (Date.now() - t0) / 1000 };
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

// Jobs of one audio file: the first runs alone and fills the cache, the rest wait for it. Without a cache there is nothing
// to wait for. Only the order of the work changes; results keep the order of `jobs`.
const audioOf = (job) => (job.mode === 'wrong' ? job.wrongWav : job.wav);
export function takeJob(todo, jobs, opened, filled) {
  const at = todo.findIndex((k) => !jobs[k].cache || !opened.has(audioOf(jobs[k])) || filled.has(audioOf(jobs[k])));
  if (at < 0) return undefined;
  const [k] = todo.splice(at, 1);
  opened.add(audioOf(jobs[k]));
  return k;
}

function runPool(jobs, size) {
  return new Promise((resolve, reject) => {
    const results = new Array(jobs.length);
    const todo = jobs.map((_, k) => k); const opened = new Set(); const filled = new Set(); const idle = new Set();
    let left = jobs.length;
    if (!left) return resolve(results);
    for (let w = 0; w < Math.min(size, jobs.length); w++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: 'free-bench' });
      const give = () => {
        const k = takeJob(todo, jobs, opened, filled);
        if (k !== undefined) worker.postMessage({ k, job: jobs[k] });
        else if (todo.length) idle.add(give);
        else worker.terminate();
      };
      worker.on('message', ({ k, result, error }) => {
        results[k] = error ? { error, path: jobs[k].path } : result;
        if (error) console.error(`FAILED ${jobs[k].path}: ${error}`);
        if (--left === 0) resolve(results);
        filled.add(audioOf(jobs[k]));
        const waiting = [give, ...idle]; idle.clear();
        for (const g of waiting) g();
      });
      worker.on('error', reject);
      give();
    }
  });
}

export function groupBy(results, keyOf) {
  const out = new Map();
  for (const r of results) { const k = keyOf(r); if (!out.has(k)) out.set(k, []); out.get(k).push(r); }
  return [...out].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, rs]) => ({ key, items: rs.length, ...summarize(rs.flatMap((r) => r.rows), { floorMs: Math.max(...rs.map((r) => r.floorMs)) }) }));
}

const HEAD = `${'items'.padStart(5)} ${'notes'.padStart(6)} | ${'RIGHT'.padStart(5)} RIGHT0 RIGHTc first |  @50  @50z  @50c  @100  @250 | med  p90 sign signc ms | early% none%  occ% | suspect unlab | unplayed refused%`;
function line(label, w, s) {
  return `  ${label.padEnd(w)} ${String(s.items ?? 1).padStart(5)} ${String(s.notes).padStart(6)} | ${f1(s.right).padStart(5)} ${f1(s.right0).padStart(6)} ${f1(s.rightC).padStart(6)} ${f1(s.first).padStart(5)} | ${f1(s.w50).padStart(4)} ${f1(s.w50Z).padStart(5)} ${f1(s.w50C).padStart(5)} ${f1(s.w100).padStart(5)} ${f1(s.w250).padStart(5)} | ${f0(s.medianMs).padStart(3)} ${f0(s.p90Ms).padStart(4)} ${f0(s.signedMedianMs).padStart(4)} ${f0(s.signedMedianCMs).padStart(5)}    | ${f1(s.early).padStart(6)} ${f1(s.none).padStart(5)} ${f1(s.occ).padStart(5)} | ${String(s.suspect).padStart(7)} ${String(s.unlabelled).padStart(5)} | ${String(s.skipped).padStart(8)} ${f1(s.refused).padStart(7)}`;
}
function table(title, rows, key) {
  const w = Math.max(10, ...rows.map((r) => r.key.length));
  console.log(`\n${title}\n  ${''.padEnd(w)} ${HEAD}`);
  for (const s of rows) console.log(line(s.key, w, s));
  if (key === false) return;
  const sus = rows.filter((s) => s.suspect);
  if (sus.length) {
    console.log('\n  the same WITH the suspect-label notes counted: notes | RIGHT @50 @100 @250   (suspect notes left out above)');
    for (const s of sus) { const q = s.withSuspect; console.log(`  ${s.key.padEnd(w)} ${String(q.notes).padStart(6)} | ${[q.right, q.w50, q.w100, q.w250].map((x) => f1(x).padStart(5)).join(' ')}   (${s.suspect} = ${f1((100 * s.suspect) / q.notes)}% left out)`); }
  }
  for (const [field, names, what] of [['byLength', LENGTH_BINS, 'RIGHT % by played length (ms), with notes; @100 marks a set whose labels cannot carry RIGHT'], ['byStray', STRAY_BINS, 'RIGHT % by distance from the local tempo, with notes']]) {
    console.log(`\n  ${what}\n  ${''.padEnd(w)} ${names.map((b) => b.padStart(17)).join('')}`);
    for (const s of rows) console.log(`  ${s.key.padEnd(w)} ${names.map((b) => (s[field][b].n ? `${s.right === null ? '@100 ' : ''}${f1(s.right === null ? s[field][b].w100 : s[field][b].right)} (${s[field][b].n})` : '-').padStart(17)).join('')}`);
  }
}
function fastTable(results) {
  // every other mn-* set is mn-plain's audio again (cut, sped up, or under another score): counting it twice is not more notes
  const real = results.filter((r) => !r.synthetic && (r.set === 'mn-plain' || !r.set.startsWith('mn-')));
  const sets = new Map();
  for (const r of real) { const k = r.set; if (!sets.has(k)) sets.set(k, []); sets.get(k).push(r); }
  if (!sets.size) return null;
  const out = [...sets].map(([key, rs]) => ({ key, limits: realFast(rs.flatMap((r) => r.rows), { floorMs: Math.max(...rs.map((r) => r.floorMs)) }) }));
  // pooled over the sets that carry one kind of score of a recording once: the neutral-rhythm twin of a take is the same take
  const pool = [...sets].filter(([k]) => k !== 'expressive-violin').flatMap(([, rs]) => rs);
  out.push({ key: 'POOLED', limits: realFast(pool.flatMap((r) => r.rows), { floorMs: Math.max(0, ...pool.map((r) => r.floorMs)) }) });
  const cell = (x) => (x.n ? `${f1(x.w100)}${x.right === null ? '' : ` R ${f1(x.right)}`} (${x.n}${x.enough ? '' : '!'})` : '-').padStart(22);
  console.log(`\n  REAL FAST: notes really played shorter than this (audio not sped up, no chords): @100 % (and R = RIGHT % where the labels carry it), with notes. Under ${MIN_FAST} notes: NOT A MEASUREMENT (!)`);
  console.log(`  ${''.padEnd(38)} ${FAST_LIMITS.map((ms) => `<${ms} ms`.padStart(22)).join('')}`);
  for (const s of out) { console.log(`  ${s.key.padEnd(38)} ${s.limits.map(cell).join('')}`); console.log(`  ${'  with the suspect-label notes'.padEnd(38)} ${s.limits.map((x) => cell(x.all)).join('')}`); }
  return out;
}

// The piece a manifest plays, for the `wrong` control: a recording of the same piece shares its notes and its moments.
export const workOf = (it) => it.work ?? it.source ?? it.piece ?? it.id;
export function wrongWavFor(items, k) {
  const it = items[k];
  const rot = [...items.slice(k + 1), ...items.slice(0, k)].filter((o) => o.wav !== it.wav && o.work !== it.work);
  return (rot.find((o) => o.set === it.set) ?? rot[0])?.wav;
}

async function main() {
  const argv = process.argv.slice(2);
  const has = (n) => argv.includes(`--${n}`);
  const value = (n) => { const v = has(n) ? argv[argv.indexOf(`--${n}`) + 1] : undefined; return v === undefined || v.startsWith('--') ? undefined : v; };
  const list = (n) => value(n)?.split(',');
  const bench = value('bench') ?? join(homedir(), 'data/sync-bench');
  const split = value('split') ?? 'design';
  if (!['design', 'exam', 'fresh', 'all'].includes(split)) { console.error('--split must be design, exam, fresh or all'); process.exit(2); }
  if (split === 'fresh' && has('items')) { console.error('--split fresh is sealed: totals only, no --items (~/data/sync-bench/fresh/SEAL.md)'); process.exit(2); }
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
        items.push({ path, id: it.id, set: it.set, split: s, wav: it.wav, work: workOf(it), size: it.truth.length });
      }
    }
  }
  if (!items.length) { console.error('no items selected'); process.exit(2); }
  const known = has('excerpt-known');
  if (known && !has('quick')) { console.error('--excerpt-known needs --quick'); process.exit(2); }
  const tuning = value('tuning') ?? 'app';
  if (!['manifest', 'app'].includes(tuning)) { console.error('--tuning must be manifest or app'); process.exit(2); }
  const offsetFile = join(bench, 'label-offsets.json');
  const offsets = existsSync(offsetFile) ? JSON.parse(readFileSync(offsetFile, 'utf8')) : {};
  const offsetOf = (it) => offsets[`${it.split}/${it.set}`]?.ms;
  const base = {
    known, tuning,
    aligner: value('aligner') ?? 'hybrid', opts: JSON.parse(value('opts') ?? '{}'),
    seconds: has('quick') ? Number(value('quick') ?? 90) : null, cache: value('cache') === 'none' ? null : value('cache') ?? join(bench, 'cache'), srcHash: sourceHash(),
  };
  const jobsFor = (mode) => items.map((it, k) => {
    return { ...base, mode, path: it.path, wav: it.wav, wrongWav: mode === 'wrong' ? wrongWavFor(items, k) : null, labelOffset: mode.startsWith('oracle') ? 0 : (offsetOf(it) ?? 0) / 1000, size: it.size };
  }).filter((j) => mode !== 'wrong' || j.wrongWav).sort((a, b) => b.size - a.size);
  const workers = Number(value('workers') ?? 6);
  const command = `node tools/free-bench.mjs ${argv.map((a) => (/[^\w./:=,-]/.test(a) ? `'${a}'` : a)).join(' ')}`;
  console.log(`FREE BENCH   ${command}`);
  console.log(`${items.length} items   split ${split}   aligner ${base.aligner} ${JSON.stringify(base.opts)}   ${base.seconds ? `first ${base.seconds} s${known ? ', EXCERPT KNOWN (score cut with the truth: easier, not a take)' : ' against the whole score'}` : 'full length'}   tuning ${tuning}   RIGHT = click in [start-30 ms, next note start) of any playing of the note`);
  const noOffset = [...new Set(items.filter((it) => offsetOf(it) === undefined).map((it) => `${it.split}/${it.set}`))];
  if (noOffset.length) console.log(`no label offset known (RIGHTc = RIGHT): ${noOffset.join(', ')}`);
  const t0 = Date.now();
  const report = { command, aligner: base.aligner, opts: base.opts, seconds: base.seconds, excerptKnown: known, tuning, split, modes: {} };
  for (const mode of only ? [only] : ['real', ...(has('controls') ? CONTROLS : [])]) {
    const jobs = jobsFor(mode);
    if (jobs.length < items.length) console.log(`\nCONTROL ${mode}: ${items.length - jobs.length} of ${items.length} items dropped (no other piece in this run)`);
    const all = await runPool(jobs, workers);
    const ok = all.filter((r) => r && !r.error);
    const failed = all.filter((r) => r?.error);
    if (failed.length) process.exitCode = 1;
    if (!ok.length) { console.error(`${mode}: nothing ran`); continue; }
    if (mode === 'leak') {
      const differ = ok.reduce((a, r) => a + r.differ, 0);
      console.log(`\nCONTROL leak: random truth, ${ok.length} items, ${ok.reduce((a, r) => a + r.notes, 0)} notes: ${differ} clicks differ${differ ? (known ? ' (EXCERPT KNOWN: the score cut reads the truth)' : '   TRUTH REACHES THE PREDICTION') : ''}`);
      if (differ) process.exitCode = 1;
      report.modes.leak = { items: ok.map(({ id, set, notes, differ: d }) => ({ id, set, notes, differ: d })), failed };
      continue;
    }
    const name = mode === 'real' ? '' : `CONTROL ${mode}: `;
    const bySet = groupBy(ok, (r) => `${r.split}/${r.set}`);
    const byGroup = groupBy(ok, (r) => `${r.split}/${r.set}/${r.group}`);
    table(`${name}PER SET`, bySet, mode === 'real');
    if (mode === 'real') table('PER SET AND GROUP', byGroup, false);
    if (mode === 'real' && has('items')) table('PER RECORDING', groupBy(ok, (r) => `${r.split}/${r.set}/${r.id}`), false);
    const fast = mode === 'real' ? fastTable(ok) : null;
    const mins = ok.reduce((a, r) => a + r.audioSeconds, 0) / 60;
    if (mins && mode === 'real') console.log(`\n  ${f1(mins)} min of audio   aligner ${f1(ok.reduce((a, r) => a + r.alignSeconds, 0) / mins)} s per minute of audio`);
    if (failed.length) console.log(`  FAILED ITEMS: ${failed.length}`);
    report.modes[mode] = {
      bySet, byGroup, failed, fast,
      items: ok.map(({ rows, ...r }) => ({ ...r, summary: summarize(rows, { floorMs: r.floorMs }), ...(r.split === 'design' && mode === 'real' ? { rows: rows.map(({ win, ...x }) => x) } : {}) })),
    };
  }
  const out = value('out') ?? join(tmpdir(), 'free-bench', `${split}-${base.aligner.replace(/\W+/g, '_')}${base.seconds ? '-quick' : ''}${known ? '-known' : ''}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report));
  console.log(`\n${f0((Date.now() - t0) / 1000)} s   -> ${out}`);
}

if (!isMainThread && workerData === 'free-bench') {
  parentPort.on('message', async ({ k, job }) => {
    try { parentPort.postMessage({ k, result: await runJob(job) }); } catch (e) { parentPort.postMessage({ k, error: String(e?.message ?? e) }); }
  });
} else if (isMainThread && process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e); process.exit(1); });
