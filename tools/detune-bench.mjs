// KNOWN-DETUNE BENCH: how far the cents the app reports for a note move when that note, and only that note, is played a
// known number of cents out. A DIFFERENCE measure: the same take is heard twice, once as recorded and once with chosen
// notes shifted, and for each shifted note (reported cents now) - (reported cents as recorded) is compared with the shift.
// Whatever the app gets wrong about the note's absolute pitch, and whatever a reference (SwiftF0, urmp's F0 track) gets
// wrong, is the same in both runs and cancels. Measuring only: no app behaviour, nothing under src/ is touched.
//
//   node tools/detune-bench.mjs --selfcheck                         the shifter on synthetic tones (residual must be < 0.5 c)
//   node tools/detune-bench.mjs --out /tmp/detune.json [--workers 6] every design take, all four routes
//   node tools/detune-bench.mjs --report /tmp/detune.json            the tables again from saved rows, nothing is heard
//
//   --sets cello,urmp (default both)   --only <text in the id>,...   --routes old,jar,strips-jumps,shapes-hybrid (default;
//   also shapes-hj, strips-jumps-snd, shapes-hj-snd)   --cond vector (or several: vector,raster,photo-soft,photo,suite)
//   --rounds 3   --shifts -30,-20,-12,-6,6,12,20,30   --cond vector (scan page kind, any of vector,raster,photo-soft,photo)
//   --cache <dir>  the shifted copies (default <dir of --out>/detune-cache; `none` = shift again)   --ramp 0.01 (s)
//   --jumps-a4     DIAGNOSTIC, not the app: the path with jumps (route jar) is also handed the take's A4
//   --listen a440|a4|a4off   where the notation path listens (aligner-option.js PATH_LISTEN; default the app's)
//   --tuning <id>      the notation pages' tuning choice (tuning-option.js TUNINGS; default the app's DEFAULT_TUNING)
//   --window label|slot  the span a shift covers: the note's label window (default), or on to the next label's onset (keepcolour)
//   --no-null      leave out the null control (round 0's notes through the shifter at ratio 1: resynthesis alone)
//
// THE TAKES (design split only; there is no switch for anything else): MusicNet cello 2217-2222 (Bach suite 3, the scan
// pages' takes; ~/data/sync-bench/design/mn-plain) and every urmp design part (~/data/sync-bench/design/urmp, 64 parts).
// Scan held-out 2293-2298 and ~/data/sync-bench/fresh are refused by name.
//
// THE SHIFT (tools/detune-lib.mjs): the whole take is shifted once per amount with rubberband's R3 engine, short window
// (the default R3 jumped by up to 7.5 c on rare windows of a steady tone above 800 Hz; see detune-lib.mjs; length kept),
// and each chosen note's TRUE LABEL WINDOW [start, end) is taken from the copy of its amount, with 10 ms raised-cosine
// fades inside the window (a quarter of it at most). Outside every window the samples are the recording's, bit for bit.
// Notes chosen: the take's notes played once (a score note with exactly one truth row), in time order; round r of R
// shifts every R-th note from the r-th, so each note is shifted in exactly one round and both its neighbours are not.
// The amount cycles through --shifts, offset per take. Each round is one more hearing of the whole take.
//
// THE ROUTES, each exactly as the app builds it (imports, not copies):
//   old            notation, aligner 'old'          (score-view.js: alignScore -> clicksFromAlignment -> notationVerdicts)
//   jar            notation, 'jumps+attack+repeats' (the notation default since 2026-12-06; aligner-option.js ALIGNERS)
//   strips-jumps   scanned page read by the strip reader, scan aligner 'jumps' (its reader's default), pairing 'path+scraps'
//   shapes-hybrid  scanned page read by the app's own reader, 'hybrid' (its default), pairing 'path+scraps'
//                  (scan-view.js: pairNotes -> syncTake -> scanClicks(scanClickOptionsFor) -> scanVerdicts)
//   Tuning 'cents' (the default) read whole (no lazy queue), goodWithin 8 (chart-utils.js default tolerance). A4 = the take's
//   own (manifest a4: urmp parts are tuned 437.5-448, MusicNet 440), as a player sets it in the app: heard at 440, a part
//   at 448 starts ~31 c sharp and a +20 c shift would cross into the next semitone (code review, 2026-12-06).
//   Scan pages: the wave 4 gaps harness's stored readings (reads-strips / reads-shapes, read once by the app's own reader);
//   a truth note is the detected head within 0.75 staff spaces of where it is printed (as e2e-gaps.mjs). Cello takes only.
//
// WHAT IS REPORTED per route: of the shifted notes, the share coloured as recorded and shifted; on the notes coloured in
// both runs the error (measured shift - applied) p50/p90 of |error| and its median (bias), sign right %; the neighbours'
// movement (the notes either side of a shifted note, unshifted); and how |shift| maps onto the app's tiers (in tune < 8 c,
// slightly 8-25, clearly >= 25: chart-utils.js intonationStatus) against the tier the recorded reading + shift should give.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, renameSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { homedir, cpus } from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { Analyzer } from '../src/audio/analyzer.js';
import { NoteSegmenter } from '../src/analysis/notes.js';
import { segmentation, setInstrument, instrumentById, INSTRUMENTS } from '../src/analysis/instruments.js';
import { alignScore } from '../src/analysis/align-score.js';
import { clicksFromAlignment, syncTake } from '../src/analysis/scan-sync.js';
import { notationVerdicts, scanVerdicts } from '../src/analysis/note-verdict.js';
import { ALIGNERS, scanClickOptionsFor, pairingOptions, listenAt, PATH_LISTEN } from '../src/analysis/aligner-option.js';
import { TUNINGS, DEFAULT_TUNING } from '../src/analysis/tuning-option.js';
import { scanClicks } from '../src/analysis/scan-clicks.js';
import { headsOf, pairNotes } from '../src/ui/scan-view.js';
import { intonationBounds } from '../src/ui/chart-utils.js';
import {
  RUBBERBAND, ENGINE, readWavF32, writeWavF32, shiftWhole, splice, exactHz, centsBetween, harmonicTone, quantile, BANDS, tierOf, plan,
} from './detune-lib.mjs';

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const flag = (n, d) => (has(n) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const BENCH = join(homedir(), 'data/sync-bench');
const SHEETS = join(homedir(), 'data/sheets');
const READS = { strips: join(BENCH, 'wave4/gaps/scan/reads-strips'), shapes: join(BENCH, 'wave4/gaps/scan/reads-shapes') };
const CELLO = ['2217', '2218', '2219', '2220', '2221', '2222'];
const SPENT = /229[3-8]|fresh/;
const GOOD = 8;
const ALL_ROUTES = ['old', 'jar', 'strips-jumps', 'shapes-hybrid', 'shapes-hj', 'strips-jumps-snd', 'shapes-hj-snd'];
const DEFAULT_ROUTES = ['old', 'jar', 'strips-jumps', 'shapes-hybrid']; // a plain run as before; the wave 7 routes by name
const NOTATION = { old: 'old', jar: 'jumps+attack+repeats' };
const SCAN = {
  'strips-jumps': { reader: 'strips', choice: 'jumps' }, 'shapes-hybrid': { reader: 'shapes', choice: 'hybrid' },
  // wave 7 sounded: the shapes pages' app route since wave 6 ('hybrid+jumps'), and both app routes with a head played more
  // than once judged on the time through that has a sound (scan-clicks.js keep 'each' + note-verdict.js playing 'sounded')
  'shapes-hj': { reader: 'shapes', choice: 'hybrid+jumps' },
  'strips-jumps-snd': { reader: 'strips', choice: 'jumps', keep: 'repeat+reach+each', playing: 'sounded' },
  'shapes-hj-snd': { reader: 'shapes', choice: 'hybrid+jumps', keep: 'repeat+reach+each', playing: 'sounded' },
};
const TAP = 0.75;

// the bands are copies (detune-lib.mjs BANDS); a bench whose bands drifted from the app's says so and stops
{
  const b = intonationBounds();
  if (b.good !== BANDS.good || b.badly !== BANDS.badly || GOOD !== b.good) throw new Error(`detune: bands ${JSON.stringify(BANDS)} are not the app's ${JSON.stringify(b)}`);
}

// the instrument family a manifest's name belongs to; a word of the list may be a prefix of the name ('sax' -> 'saxophone':
// matched as whole words only, the six urmp saxophone parts got the strings profile; code review, 2026-12-06)
// A whole word first, so 'bassoon' is a wind and not a 'bass'.
const wordsOf = (f) => f.examples.split(/[,\s]+/).filter(Boolean);
const profileFor = (name) => (INSTRUMENTS.find((f) => wordsOf(f).includes(name))
  ?? INSTRUMENTS.find((f) => wordsOf(f).some((w) => w.length >= 3 && name?.startsWith(w))) ?? instrumentById(undefined)).id;
export { profileFor };

// --- the take as main.js hears it (feed + finishRecording: both segmenters, in the order they are collected) ------------
export function hear(samples, sr, a4) {
  const analyzer = new Analyzer(sr, { dual: true, hopSize: 512 });
  const main = new NoteSegmenter({ a4, ...segmentation() });
  const second = new NoteSegmenter({ a4, ...segmentation(), minDuration: 0.12 });
  const notes = []; const readings = [];
  const take = (n, chord) => { if (Number.isFinite(n?.midi)) notes.push(chord ? Object.assign(n, { chord: true }) : n); };
  for (let at = 0; at < samples.length; at += 512) {
    for (const r of analyzer.push(samples.subarray(at, Math.min(samples.length, at + 512)))) {
      readings.push({ time: r.time, frequency: r.frequency ?? null, confidence: r.confidence ?? 0, rms: r.rms, secondary: r.secondary ? { frequency: r.secondary.frequency ?? null } : null });
      for (const n of main.push(r)) take(n, false);
      const sec = r.secondary;
      for (const n of second.push({ frequency: sec?.frequency ?? null, confidence: sec?.confidence ?? 0, rms: r.rms, time: r.time })) take(n, true);
    }
  }
  for (const n of main.flush()) take(n, false);
  for (const n of second.flush()) take(n, true);
  return { notes, readings };
}

// --- the routes ---------------------------------------------------------------------------------------------------------
// tuning-option.js choice (--tuning, default the app's DEFAULT_TUNING), read whole (no lazy queue)
// `estimate` (--estimate on|features, wave 9 tuning): the grey notes' estimate too (cents-estimate.js), stored after the cell.
const tuningOf = (audio, id = DEFAULT_TUNING, estimate = null) => ({ ...TUNINGS[id], audio: TUNINGS[id].cents ? audio : null, ...(estimate ? { estimate: estimate === 'features' ? 'features' : true } : {}) });
// `jumpsA4` (--jumps-a4, a DIAGNOSTIC, not the app): the path with jumps also told the take's A4. The app hands it none
// (aligner-option.js clickOptionsFor), so it listens at its default 440 whatever A4 the player set.
// `gap` (--gap '<json>', a DIAGNOSTIC for fitting, not the app): merged into the path's gap options (gap-path.js GAP_DEFAULTS:
// the frame evidence the path listens with); "a4": "take" = the take's own A4.
// `listen` (--listen a440|a4): where the path's evidence listens (aligner-option.js PATH_LISTEN, listenAt: the app's own helper,
// handed the take's A4 as score.js hands it the player's).
export function notationRoute(id, { notes, readings }, score, audio, family, a4, { jumpsA4 = false, gap = null, listen = PATH_LISTEN, tuning = DEFAULT_TUNING, estimate = null } = {}) {
  const aligned = alignScore(notes, score, { nearMiss: false });
  const chosen = ALIGNERS[id];
  const gapHere = gap ? { ...gap, ...(gap.a4 === 'take' ? { a4 } : {}) } : null;
  const options = listenAt(chosen ? { ...chosen, ...(chosen.jumps ? { jumps: { ...chosen.jumps, ...(jumpsA4 ? { a4 } : {}), ...(gapHere ? { gap: { ...(chosen.jumps.gap ?? {}), ...gapHere } } : {}) } } : {}), audio } : null, a4, listen);
  const everySound = [...new Set([...(aligned?.attempts ?? []).map((a) => a?.played), ...(aligned?.extras ?? [])])]
    .filter((n) => Number.isFinite(n?.start)).sort((a, b) => a.start - b.start);
  const clicks = clicksFromAlignment(aligned.attempts, options ? { ...options, ...(options.aligner === 'jumps' ? { heard: everySound } : {}) } : undefined);
  const vm = notationVerdicts({ attempts: aligned.attempts, clicks, heard: everySound, readings, a4, nearMiss: false, family, goodWithin: GOOD, tuning: tuningOf(audio, tuning, estimate) });
  return { vm, clickOf: (id) => clicks.get(id) ?? null };
}
export function scanRoute(route, { notes, readings }, layout, audio, family, a4, { estimate = null } = {}) {
  const { choice, keep = null, playing = null } = SCAN[route];
  const heads = headsOf(layout);
  const played = notes;
  const pairing = pairNotes(heads, played, pairingOptions('path+scraps'));
  const bridge = syncTake({ heads, played, pairing });
  const recording = { duration: audio.samples.length / audio.sampleRate, sampleRate: audio.sampleRate, extract: () => audio.samples };
  const options = scanClickOptionsFor(recording, choice, 'path+scraps');
  const clicks = scanClicks({ heads, bridge, pairing, options: { ...options, heard: played, ...(keep ? { keep } : {}) } });
  const vm = scanVerdicts({ heads, marks: pairing.marks, clicks, played, readings, a4, family, octaveShift: pairing.octaveShift ?? 0, goodWithin: GOOD, tuning: tuningOf(audio, DEFAULT_TUNING, estimate), ...(playing ? { playing } : {}) });
  return { vm, clickOf: (i) => clicks?.[i] ?? null };
}

// WHY A NOTE HAS THE VERDICT IT HAS (wave 6 keepcolour): note-verdict.js judgeNote's first gate that refused it, as a short code.
//   coloured: 'ok' (the frames' reading) or 'ok2' (the second opinion, note-cents)
//   grey:     'name' (name a guess), 'place' (the press is a guess), 'lowbrass', 'short', 'alone', 'unsteady', 'length' (stretch)
//   'wrong' | 'near' | 'octave': the press's sound is at another pitch
//   none:     'noclick' (the route gave the note no time), 'est' (a guessed time inside no sound the pairing gave it),
//             'nosound' (a solid time that is no heard note's start and inside none)
const WHY = new Map([
  ['the name on the page is a guess', 'name'], ['its place in the recording is a guess', 'place'], ['low brass cannot be read to the cent', 'lowbrass'],
  ['too short to read', 'short'], ['another note sounded with it', 'alone'], ['its pitch was not steady enough to read', 'unsteady'],
  ['heard longer or shorter than written', 'length'],
]);
export function reasonOf(v, click) {
  if (!v) return null;
  if (v.kind === 'good' || v.kind === 'sharp' || v.kind === 'flat') return v.source === 'note-cents' ? 'ok2' : 'ok';
  if (v.kind === 'grey') return WHY.get(v.why) ?? `grey:${v.why}`;
  if (v.kind === 'none') return !Number.isFinite(click?.start) ? 'noclick' : click.estimated ? 'est' : 'nosound';
  return v.kind;
}
// One verdict as stored: [kind, cents, reason, sound start ms, press time ms, press a guess 0/1, sound midi]
const ms = (t) => (Number.isFinite(t) ? Math.round(t * 1000) : null);
export function cellOf(v, click) {
  if (v === undefined) return null;
  return [v?.kind ?? 'none', Number.isFinite(v?.cents) ? Math.round(v.cents * 100) / 100 : null, reasonOf(v ?? { kind: 'none' }, click),
    ms(v?.sound?.start), ms(click?.start), click ? (click.estimated ? 1 : 0) : null, Number.isFinite(v?.sound?.midi) ? v.sound.midi : null, ...(v?.estimate ? [v.estimate] : [])];
}

// which detected head each printed head is: nearest within TAP staff spaces, one to one (tools/e2e-gaps.mjs `match`)
function match(truthHeads, placed, heads) {
  const pairs = [];
  truthHeads.forEach((h, ti) => {
    const [x, y, dx, dy] = placed[ti];
    heads.forEach((d, di) => { if (d.page !== h.p) return; const r = Math.hypot((d.x - x) / dx, (d.y - y) / dy); if (r <= TAP) pairs.push([r, ti, di]); });
  });
  pairs.sort((a, b) => a[0] - b[0]);
  const t2d = new Map(); const d2t = new Map();
  for (const [, ti, di] of pairs) { if (t2d.has(ti) || d2t.has(di)) continue; t2d.set(ti, di); d2t.set(di, ti); }
  return t2d;
}

// for a cello take: per scan route, label row index -> detected head index (or absent)
export function scanMaps(rec, rows, cond) {
  const truth = JSON.parse(readFileSync(join(SHEETS, 'truth.json'), 'utf8'));
  const R = truth.recs[rec]; const S = truth.suites[R.suite];
  // 'suite' (wave 7 sounded): the whole suite's pages read as one (tools/e2e-gaps.mjs), the take one movement of it
  const pages = cond === 'suite' ? Array.from({ length: S.pages }, (_, i) => i) : R.pages; const mine = new Set(R.mvs);
  const truthHeads = S.heads.filter((h) => pages.includes(h.page)).map((h) => ({ ...h, p: pages.indexOf(h.page), mine: mine.has(h.mv) }));
  // a label row is one playing of a printed head of this movement: sure, the same pitch, one of its occurrences starting within
  // 2 ms. A head played twice (2218-2222 repeat most of their music) has two rows: both are shifted in the same round by the
  // same amount (groupsOf below), and the head's one verdict is counted once, on its first row. (The first version took
  // heads played once only and so measured the scan routes on 2217 alone: code review, 2026-12-06.)
  const tiOfRow = rows.map((r) => {
    const ti = truthHeads.findIndex((h) => h.mine && h.sure && h.midi === r.midi && h.occ.some((o) => Math.abs(o.t - r.start) < 0.002));
    return ti >= 0 ? ti : null;
  });
  const firstRow = new Map(); tiOfRow.forEach((ti, i) => { if (ti !== null && !firstRow.has(ti)) firstRow.set(ti, i); });
  const out = {};
  for (const [route, { reader }] of Object.entries(SCAN)) {
    const file = join(READS[reader], cond === 'suite' ? `read-${R.suite}-suite.json` : `read-${rec}-${cond}.json`);
    if (!existsSync(file)) throw new Error(`detune: no stored reading ${file}`);
    const read = JSON.parse(readFileSync(file, 'utf8'));
    if (read.placed.length !== truthHeads.length) throw new Error(`detune: ${file} places ${read.placed.length} heads, truth has ${truthHeads.length}`);
    const t2d = match(truthHeads, read.placed, headsOf(read.layout));
    out[route] = { layout: read.layout, di: tiOfRow.map((ti, i) => (ti === null || !t2d.has(ti) || firstRow.get(ti) !== i ? null : t2d.get(ti))) };
  }
  return { routes: out, tiOfRow };
}

// The end of a note's slot (--window slot): the next label onset after its own start, never past SLOT_MAX after its label's end
// nor past the take, never before its label's end. `onsets` sorted. A slot never reaches into another note's label: a note that
// begins inside this one's label (a label overlap) keeps the label window.
export const SLOT_MAX = 1.0;
export function slotEnd(row, onsets, duration = Infinity) {
  let next = Infinity;
  for (const t of onsets) if (t > row.start + 1e-4) { next = t; break; }
  return Math.max(row.end, Math.min(next, row.end + SLOT_MAX, duration));
}

// --- one take -----------------------------------------------------------------------------------------------------------
export function copiesFor(item, samples, sr, shifts, cacheDir) {
  const st = statSync(item.wav);
  const copies = new Map();
  let rbSeconds = 0;
  for (const c of shifts) {
    const key = createHash('sha1').update(`${item.wav}|${st.size}|${st.mtimeMs}|${c}|${ENGINE.join(' ')}|${RUBBERBAND_VERSION}`).digest('hex');
    const file = cacheDir ? join(cacheDir, `${key}.wav`) : null;
    if (file && existsSync(file)) { copies.set(c, readWavF32(file).samples); continue; }
    const t0 = Date.now();
    const y = shiftWhole(samples, sr, c, { force: true });
    rbSeconds += (Date.now() - t0) / 1000;
    if (file) { mkdirSync(cacheDir, { recursive: true }); const part = `${file}.${process.pid}.part.wav`; writeWavF32(part, y, sr); renameSync(part, file); }
    copies.set(c, y);
  }
  return { copies, rbSeconds };
}

function runItem(job) {
  const t0 = process.threadCpuUsage();
  const w0 = Date.now();
  const item = JSON.parse(readFileSync(job.path, 'utf8'));
  if (item.split !== 'design' || SPENT.test(item.id) || SPENT.test(job.path)) throw new Error(`detune: ${item.id} is not a design item`);
  const profile = setInstrument(profileFor(item.instrument)).id;
  const a4 = Number.isFinite(item.a4) ? item.a4 : 440;
  const { samples, sr } = readWavF32(item.wav);
  const midiOf = new Map(item.scoreNotes.map((n) => [n.id, n.midi]));
  const count = new Map(); for (const t of item.truth) count.set(t.scoreId, (count.get(t.scoreId) ?? 0) + 1);
  const unl = new Set(item.unlabelled ?? []);
  // the notes a round may shift: score notes played once, inside the file, at least 60 ms long
  const rows = item.truth.filter((t) => count.get(t.scoreId) === 1 && midiOf.has(t.scoreId) && !unl.has(t.scoreId) && t.end - t.start >= 0.06 && t.end * sr <= samples.length)
    .map((t) => ({ id: t.scoreId, start: t.start, end: t.end, midi: midiOf.get(t.scoreId) })).sort((a, b) => a.start - b.start);
  // labels that overlap (a chord, a label error) would splice twice: such a row is left out of every round
  const clean = rows.filter((r, i) => !(rows[i - 1] && rows[i - 1].end > r.start + 1e-4) && !(rows[i + 1] && r.end > rows[i + 1].start + 1e-4));
  const score = item.scoreNotes.map((n, k) => ({ n, k })).sort((a, b) => a.n.onsetBeats - b.n.onsetBeats || a.n.midi - b.n.midi || a.k - b.k)
    .map(({ n }) => ({ id: n.id, midi: n.midi, onsetBeats: n.onsetBeats, durBeats: n.durBeats }));
  const routes = job.routes.filter((r) => NOTATION[r] || (SCAN[r] && job.cello));
  // --cond may name several page kinds (wave 7 sounded): one hearing per pass, every scan route on each kind's stored reading.
  // The first kind's verdicts are stored under the route's name (the tables), the others under 'route@kind'.
  const conds = String(job.cond).split(',');
  const mapsBy = job.cello ? conds.map((c) => scanMaps(job.rec, clean, c)) : null;
  const maps = mapsBy?.[0] ?? null;
  // THE UNIT A ROUND SHIFTS: a printed note. On notation every row is its own note; on the cello takes the rows that are
  // playings of one printed head (a repeat) go together, so the scan route's one verdict for that head has one shift behind it.
  const groupOf = clean.map((r, i) => (maps && maps.tiOfRow[i] !== null ? `h${maps.tiOfRow[i]}` : `r${i}`));
  const groups = [...new Set(groupOf)];
  const gIndex = new Map(groups.map((g, k) => [g, k]));
  const salt = [...item.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % job.shifts.length;
  const rounds = plan(groups.length, job.rounds, job.shifts, salt).map((pick) => {
    const by = new Map(pick.map((p) => [p.index, p.cents]));
    return clean.map((r, i) => ({ index: i, cents: by.get(gIndex.get(groupOf[i])) })).filter((p) => p.cents !== undefined);
  });
  // THE NULL CONTROL (on by default, --no-null): round 0's notes spliced again from the take put through the shifter at a ratio of
  // exactly 1. What moves there is the resynthesis and the fades, not the pitch: the floor under every number of the real rounds.
  const nullPick = job.null ? rounds[0].map((p) => ({ index: p.index, cents: 0 })) : null;
  const { copies, rbSeconds } = copiesFor(item, samples, sr, [...new Set([...rounds.flat(), ...(nullPick ?? [])].map((p) => p.cents))].sort((a, b) => a - b), job.cache);

  // one pass as recorded, then one per round (spliced when it is heard, so one spliced take is held at a time)
  // THE SPAN A SHIFT COVERS (--window): 'label' (default, as wave 6) the note's true label window; 'slot' from its label start to
  // the next label's start (any note of the take), at most SLOT_MAX past its own end. wave 6 keepcolour: a label ends where the
  // annotation stops, but the note rings on to the next onset, and the app reads a note up to the next onset (note-pitch.js
  // noteCents: [start, nextStart]); with 'label' that ring stays at the recorded pitch, so the note the app reads is two pitches.
  const onsets = item.truth.map((t) => t.start).filter(Number.isFinite).sort((a, b) => a - b);
  const spanOf = (r) => (job.window === 'slot' ? { start: r.start, end: slotEnd(r, onsets, samples.length / sr) } : { start: r.start, end: r.end });
  const passes = [{ round: -1, samples: () => samples }, ...rounds.map((pick, r) => ({ round: r, samples: () => splice(samples, sr, pick.map((p) => ({ ...spanOf(clean[p.index]), cents: p.cents })), copies, { ramp: job.ramp }) }))];
  // per route, per pass: for each clean row [kind, cents] (null: no verdict for that note on this route)
  const got = {};
  const keyOf = (route, k) => (k === 0 ? route : `${route}@${conds[k]}`);
  for (const route of routes) { if (NOTATION[route]) got[route] = []; else conds.forEach((c, k) => { if (mapsBy) got[keyOf(route, k)] = []; }); }
  if (nullPick) passes.push({ round: 'null', samples: () => splice(samples, sr, nullPick.map((p) => ({ ...spanOf(clean[p.index]), cents: 0 })), copies, { ramp: job.ramp }) });
  for (const pass of passes) {
    const take = pass.samples();
    const audio = { samples: take, sampleRate: sr };
    const heard = hear(take, sr, a4);
    for (const route of routes) {
      if (NOTATION[route]) {
        const { vm, clickOf } = notationRoute(NOTATION[route], heard, score, audio, profile, a4, { jumpsA4: job.jumpsA4, gap: job.gap, listen: job.listen, tuning: job.tuning, estimate: job.estimate });
        got[route].push(clean.map((r) => (vm.has(r.id) ? cellOf(vm.get(r.id), clickOf(r.id)) : null)));
      } else {
        mapsBy.forEach((m, k) => {
          const scan = m.routes;
          const { vm, clickOf } = scanRoute(route, heard, scan[route].layout, audio, profile, a4, { estimate: job.estimate });
          got[keyOf(route, k)].push(clean.map((r, i) => { const di = scan[route].di[i]; return di === null || !vm.has(di) ? null : cellOf(vm.get(di), clickOf(di)); }));
        });
      }
    }
  }
  const cpu = process.threadCpuUsage(t0);
  return {
    id: item.id, set: item.set, instrument: item.instrument, profile, a4, seconds: samples.length / sr, sr,
    rows: clean.map((r) => [r.id, r.midi, Math.round(r.start * 1e4) / 1e4, Math.round(r.end * 1e4) / 1e4]),
    rounds: rounds.map((pick) => pick.map((p) => [p.index, p.cents])), nullRound: nullPick ? nullPick.map((p) => p.index) : null, got,
    cpuSeconds: (cpu.user + cpu.system) / 1e6, wallSeconds: (Date.now() - w0) / 1000, rubberbandWallSeconds: rbSeconds, passes: passes.length,
  };
}

// --- the tables ---------------------------------------------------------------------------------------------------------
const COLOURED = new Set(['good', 'sharp', 'flat']);
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : '-');
const pct = (a, b) => (b ? (100 * a) / b : NaN);
export function tables(results, shifts) {
  const lines = [];
  const say = (s) => lines.push(s);
  const routes = ALL_ROUTES.filter((r) => results.some((x) => x.got[r]));
  for (const group of ['all', 'cello', 'urmp']) {
    const res = results.filter((x) => group === 'all' || (group === 'cello' ? x.set === 'mn-plain' : x.set === 'urmp'));
    if (!res.length) continue;
    say(`\n=== ${group} (${res.length} takes, ${f1(res.reduce((a, x) => a + x.seconds, 0) / 60)} min) ===`);
    say('route          shifted  judged0%  judged%  both   |err|p50  |err|p90  bias   sign%   | neighbours n  |d|p50  |d|p90  colour lost%  | wrong-way');
    for (const route of routes) {
      const S = summarize(res.filter((x) => x.got[route]), route);
      say(`${route.padEnd(14)} ${String(S.n).padStart(7)}  ${f1(pct(S.col0, S.n)).padStart(8)}  ${f1(pct(S.col1, S.n)).padStart(7)}  ${String(S.both.length).padStart(5)}   ${f2(quantile(S.both.map(Math.abs), 0.5)).padStart(8)}  ${f2(quantile(S.both.map(Math.abs), 0.9)).padStart(8)}  ${f2(quantile(S.both, 0.5)).padStart(5)}  ${f1(pct(S.signOk, S.both.length)).padStart(6)}   | ${String(S.nb.length).padStart(12)}  ${f2(quantile(S.nb.map(Math.abs), 0.5)).padStart(6)}  ${f2(quantile(S.nb.map(Math.abs), 0.9)).padStart(6)}  ${f1(pct(S.nbLost, S.nbCol0)).padStart(12)}  | ${S.wrongWay}`);
    }
    if (res.some((x) => x.nullRound)) {
      say('NULL CONTROL (round 0\'s notes through the shifter at ratio 1, nothing shifted): what resynthesis + fades alone move');
      say('route          notes  judged0%  judged%  both   |move|p50  |move|p90  colour lost%  colour gained%  | neighbours |d|p90  colour lost%');
      for (const route of routes) {
        const N = summarizeNull(res.filter((x) => x.got[route] && x.nullRound), route);
        say(`${route.padEnd(14)} ${String(N.n).padStart(5)}  ${f1(pct(N.col0, N.n)).padStart(8)}  ${f1(pct(N.col1, N.n)).padStart(7)}  ${String(N.both.length).padStart(5)}   ${f2(quantile(N.both.map(Math.abs), 0.5)).padStart(9)}  ${f2(quantile(N.both.map(Math.abs), 0.9)).padStart(9)}  ${f1(pct(N.lost, N.col0)).padStart(12)}  ${f1(pct(N.gained, N.n - N.col0)).padStart(14)}  | ${f2(quantile(N.nb.map(Math.abs), 0.9)).padStart(16)}  ${f1(pct(N.nbLost, N.nbCol0)).padStart(12)}`);
      }
    }
    for (const route of routes) {
      const S = summarize(res.filter((x) => x.got[route]), route);
      if (!S.n) continue;
      say(`  ${route}: by applied shift — n | coloured% | of coloured: in tune / slightly / clearly % | tier as expected % (recorded reading + shift) | right way % | |err| p50/p90`);
      for (const c of shifts) {
        const b = S.byShift.get(c) ?? { n: 0, col: 0, tiers: {}, expOk: 0, expN: 0, way: 0, wayN: 0, err: [] };
        const t = (k) => f1(pct(b.tiers[k] ?? 0, b.col)).padStart(5);
        say(`    ${String(c).padStart(4)} c  n ${String(b.n).padStart(5)} | ${f1(pct(b.col, b.n)).padStart(5)} | ${t('in tune')} / ${t('slightly')} / ${t('clearly')} | ${f1(pct(b.expOk, b.expN)).padStart(5)} (${b.expN}) | ${f1(pct(b.way, b.wayN)).padStart(5)} (${b.wayN}) | ${f2(quantile(b.err.map(Math.abs), 0.5))}/${f2(quantile(b.err.map(Math.abs), 0.9))}`);
      }
    }
  }
  // WHY THE LOST COLOURS WENT (wave 6 keepcolour): shifted notes coloured as recorded and not once shifted, by the reason of
  // the shifted verdict (reasonOf); 'moved' = the press's sound starts more than 20 ms from where it did as recorded
  for (const route of routes) {
    const L = lostReasons(results.filter((x) => x.got[route]), route);
    if (!L.lost) continue;
    say(`  ${route}: colours lost when shifted ${L.lost} of ${L.col0} (${f1(pct(L.lost, L.col0))} %) — reason: n (moved / same sound) | neighbours lost ${L.nbLost}: reason n`);
    const keys = [...new Set([...L.by.keys(), ...L.nb.keys()])].sort((a, b) => (L.by.get(b)?.n ?? 0) - (L.by.get(a)?.n ?? 0));
    for (const k of keys) { const b = L.by.get(k) ?? { n: 0, moved: 0 }; say(`    ${String(k).padEnd(10)} ${String(b.n).padStart(6)} (${f1(pct(b.n, L.lost)).padStart(5)} %)  moved ${String(b.moved).padStart(5)} / same ${String(b.n - b.moved).padStart(5)}   | neighbours ${String(L.nb.get(k) ?? 0).padStart(5)}`); }
  }
  const cpu = results.reduce((a, x) => a + x.cpuSeconds, 0); const min = results.reduce((a, x) => a + x.seconds * x.passes, 0) / 60;
  say(`\nCPU (node thread, this machine, busy or not): ${f1(cpu)} s for ${f1(min)} min of audio heard (${results.length} takes x ${results[0]?.passes ?? '-'} hearings) = ${f2(cpu / min)} s per minute heard (all routes); rubberband ${f1(results.reduce((a, x) => a + x.rubberbandWallSeconds, 0))} s wall (0 when the copies were cached)`);
  return lines.join('\n');
}

export function lostReasons(res, route) {
  const L = { col0: 0, lost: 0, by: new Map(), nb: new Map(), nbLost: 0 };
  const col = (v) => !!v && COLOURED.has(v[0]) && Number.isFinite(v[1]);
  const why = (v) => (v.length > 2 ? v[2] : `kind:${v[0]}`);
  for (const x of res) {
    const base = x.got[route][0];
    x.rounds.forEach((pick, r) => {
      const now = x.got[route][r + 1];
      const shifted = new Set(pick.map(([i]) => i));
      for (const [i] of pick) {
        if (!base[i] || !now[i] || !col(base[i])) continue;
        L.col0 += 1;
        if (col(now[i])) continue;
        L.lost += 1;
        const k = why(now[i]);
        const b = L.by.get(k) ?? L.by.set(k, { n: 0, moved: 0 }).get(k);
        b.n += 1;
        if (!(Number.isFinite(now[i][3]) && Number.isFinite(base[i][3]) && Math.abs(now[i][3] - base[i][3]) <= 20)) b.moved += 1;
      }
      const nbs = new Set();
      for (const [i] of pick) for (const j of [i - 1, i + 1]) if (j >= 0 && j < base.length && !shifted.has(j)) nbs.add(j);
      for (const j of nbs) if (base[j] && now[j] && col(base[j]) && !col(now[j])) { L.nbLost += 1; const k = why(now[j]); L.nb.set(k, (L.nb.get(k) ?? 0) + 1); }
    });
  }
  return L;
}

function summarizeNull(res, route) {
  const N = { n: 0, col0: 0, col1: 0, both: [], lost: 0, gained: 0, nb: [], nbCol0: 0, nbLost: 0 };
  const col = (v) => !!v && COLOURED.has(v[0]) && Number.isFinite(v[1]);
  for (const x of res) {
    const base = x.got[route][0]; const now = x.got[route][x.rounds.length + 1];
    const picked = new Set(x.nullRound);
    for (const i of x.nullRound) {
      if (!base[i] || !now[i]) continue;
      N.n += 1;
      if (col(base[i])) { N.col0 += 1; if (!col(now[i])) N.lost += 1; } else if (col(now[i])) N.gained += 1;
      if (col(now[i])) N.col1 += 1;
      if (col(base[i]) && col(now[i])) N.both.push(now[i][1] - base[i][1]);
    }
    const nbs = new Set(); for (const i of x.nullRound) for (const j of [i - 1, i + 1]) if (j >= 0 && j < base.length && !picked.has(j)) nbs.add(j);
    for (const j of nbs) { if (!base[j] || !now[j]) continue; if (col(base[j])) { N.nbCol0 += 1; if (!col(now[j])) N.nbLost += 1; else N.nb.push(now[j][1] - base[j][1]); } }
  }
  return N;
}

function summarize(res, route) {
  const S = { n: 0, col0: 0, col1: 0, both: [], signOk: 0, nb: [], nbCol0: 0, nbLost: 0, wrongWay: 0, byShift: new Map() };
  for (const x of res) {
    const base = x.got[route][0];
    x.rounds.forEach((pick, r) => {
      const now = x.got[route][r + 1];
      const shifted = new Set(pick.map(([i]) => i));
      for (const [i, c] of pick) {
        if (!base[i] || !now[i]) continue; // the note is not on this route (scan: no detected head for it)
        S.n += 1;
        const [k0, c0] = base[i]; const [k1, c1] = now[i];
        const b = S.byShift.get(c) ?? S.byShift.set(c, { n: 0, col: 0, tiers: {}, expOk: 0, expN: 0, way: 0, wayN: 0, err: [] }).get(c);
        b.n += 1;
        const was = COLOURED.has(k0) && Number.isFinite(c0); const is = COLOURED.has(k1) && Number.isFinite(c1);
        if (was) S.col0 += 1;
        if (is) { S.col1 += 1; b.col += 1; const t = tierOf(c1); b.tiers[t] = (b.tiers[t] ?? 0) + 1; }
        if (was && is) {
          const e = c1 - c0 - c;
          S.both.push(e); b.err.push(e);
          if (Math.sign(c1 - c0) === Math.sign(c)) S.signOk += 1;
          const want = c0 + c;
          b.expN += 1; if (tierOf(want) === tierOf(c1)) b.expOk += 1;
          // the colour's direction against the direction recorded + shift says, where that is clearly out of the band
          if (Math.abs(want) >= GOOD + 3) { b.wayN += 1; const way = k1 === 'good' ? 0 : k1 === 'sharp' ? 1 : -1; if (way === Math.sign(want)) b.way += 1; else if (way === -Math.sign(want)) S.wrongWay += 1; }
        }
      }
      // the neighbours: the notes either side of a shifted one, themselves not shifted
      const nbs = new Set();
      for (const [i] of pick) for (const j of [i - 1, i + 1]) if (j >= 0 && j < base.length && !shifted.has(j)) nbs.add(j);
      for (const j of nbs) {
        if (!base[j] || !now[j]) continue;
        const was = COLOURED.has(base[j][0]) && Number.isFinite(base[j][1]); const is = COLOURED.has(now[j][0]) && Number.isFinite(now[j][1]);
        if (was) { S.nbCol0 += 1; if (!is) S.nbLost += 1; }
        if (was && is) S.nb.push(now[j][1] - base[j][1]);
      }
    });
  }
  return S;
}

// --- the shifter's own check ----------------------------------------------------------------------------------------------
function selfcheck({ quick = false } = {}) {
  const sr = 44100; const lines = []; let worst = 0;
  lines.push(`SHIFTER SELF-CHECK (rubberband ${ENGINE.join(' ')}, length kept): steady harmonic tones, 3 s, partials 1-3 read back by a`);
  lines.push('Blackman-Harris DTFT peak on 0.8-2.2 s; and partial 1 of the same tone begun at 1 s after silence, in every 0.2 s');
  lines.push('window from 20 ms after that onset (a short note\'s span: the worst of 22 windows)');
  for (const f0 of quick ? [98, 1046.5] : [65.41, 98, 146.8, 220, 440, 659.3, 830.6, 1046.5, 1174.7, 1568]) for (const c of quick ? [-30, 20] : [-30, -20, -12, -6, 6, 12, 20, 30]) {
    const x = harmonicTone(f0, sr, 3); const y = shiftWhole(x, sr, c);
    const a = Math.round(0.8 * sr); const b = Math.round(2.2 * sr);
    const res = [1, 2, 3].map((h) => centsBetween(exactHz(y, sr, h * f0 * 2 ** (c / 1200), a, b), exactHz(x, sr, h * f0, a, b)) - c);
    // and a short note's worth after an onset: the same tone starting at 1 s after silence, every 0.2 s window from 20 ms in
    const z = new Float32Array(4 * sr); z.set(harmonicTone(f0, sr, 2.5, { phase: 1.3 }), sr);
    const zy = shiftWhole(z, sr, c);
    let win = 0;
    for (let s = 1.02; s + 0.2 <= 3.3 + 1e-9; s += 0.1) { const p = Math.round(s * sr); const q = Math.round((s + 0.2) * sr); win = Math.max(win, Math.abs(centsBetween(exactHz(zy, sr, f0 * 2 ** (c / 1200), p, q, { searchCents: 20 }), exactHz(z, sr, f0, p, q, { searchCents: 20 })) - c)); }
    worst = Math.max(worst, win, ...res.map(Math.abs));
    lines.push(`  f0 ${String(f0).padStart(7)} Hz  shift ${String(c).padStart(4)} c   residual h1 ${f2(res[0]).padStart(6)}  h2 ${f2(res[1]).padStart(6)}  h3 ${f2(res[2]).padStart(6)}  worst 0.2 s window ${f2(win).padStart(5)} c`);
  }
  // the splice: a run of 0.4 s notes, every other one shifted; read back in the middle 0.24 s of each
  const f0s = [130.8, 146.8, 164.8, 174.6, 196, 220, 246.9, 261.6];
  const parts = f0s.map((f) => harmonicTone(f, sr, 0.4));
  const x = new Float32Array(parts.length * parts[0].length); parts.forEach((p, k) => x.set(p, k * p.length));
  const shifts = [20, -30, 12, -6];
  const windows = f0s.map((f, k) => ({ start: k * 0.4, end: (k + 1) * 0.4, cents: k % 2 === 0 ? shifts[(k / 2) % shifts.length] : null })).filter((w) => w.cents !== null);
  const copies = new Map([...new Set(windows.map((w) => w.cents))].map((c) => [c, shiftWhole(x, sr, c)]));
  const y = splice(x, sr, windows, copies);
  let spliceWorst = 0; let outside = 0;
  f0s.forEach((f, k) => {
    const w = windows.find((q) => Math.abs(q.start - k * 0.4) < 1e-9); const c = w?.cents ?? 0;
    const a = Math.round((k * 0.4 + 0.08) * sr); const b = Math.round((k * 0.4 + 0.32) * sr);
    const got = centsBetween(exactHz(y, sr, f * 2 ** (c / 1200), a, b), exactHz(x, sr, f, a, b));
    spliceWorst = Math.max(spliceWorst, Math.abs(got - c));
    if (!w) for (let i = Math.round(k * 0.4 * sr); i < Math.round((k + 1) * 0.4 * sr); i++) if (y[i] !== x[i]) outside += 1;
    lines.push(`  splice note ${k} ${f} Hz applied ${String(c).padStart(4)} c  read ${f2(got).padStart(7)} c  residual ${f2(got - c)}`);
  });
  // timing: a tone burst starting at 1.000 s; where the shifted copy's envelope crosses half its plateau, against the original's
  const burst = new Float32Array(3 * sr); burst.set(harmonicTone(220, sr, 1.5), sr);
  const onset = (s) => { const half = 0.5 * Math.max(...s.subarray(Math.round(1.5 * sr), Math.round(2 * sr)).map(Math.abs)); for (let i = 0; i < s.length; i++) if (Math.abs(s[i]) >= half) return i / sr; return NaN; };
  const lag = (onset(shiftWhole(burst, sr, 30)) - onset(burst)) * 1000;
  lines.push(`  steady tones: worst residual ${f2(worst)} c; splice: worst residual ${f2(spliceWorst)} c, samples changed outside the windows ${outside}; onset moved by the shift ${f1(lag)} ms`);
  const ok = worst < 0.5 && spliceWorst < 0.5 && outside === 0 && Math.abs(lag) < 10;
  lines.push(ok ? 'SELF-CHECK PASS (residual < 0.5 c, outside untouched, onset within 10 ms)' : 'SELF-CHECK FAIL');
  return { ok, text: lines.join('\n'), worst, spliceWorst, outside, lag };
}

// --- the driver ---------------------------------------------------------------------------------------------------------
const RUBBERBAND_VERSION = (() => { const r = spawnSync(RUBBERBAND, ['--version'], { encoding: 'utf8' }); return (r.stdout || r.stderr || '').trim().split('\n').pop(); })();

function jobsOf() {
  const sets = flag('sets', 'cello,urmp').split(',');
  const only = has('only') ? flag('only').split(',') : null;
  const jobs = [];
  const base = {
    routes: flag('routes', DEFAULT_ROUTES.join(',')).split(','), rounds: Number(flag('rounds', 3)),
    shifts: flag('shifts', '-30,-20,-12,-6,6,12,20,30').split(',').map(Number), cond: flag('cond', 'vector'), ramp: Number(flag('ramp', 0.01)), null: !has('no-null'), jumpsA4: has('jumps-a4'), window: flag('window', 'label'), gap: has('gap') ? JSON.parse(flag('gap')) : null, listen: flag('listen', PATH_LISTEN), tuning: flag('tuning', DEFAULT_TUNING), estimate: flag('estimate', null),
  };
  if (!['label', 'slot'].includes(base.window)) throw new Error('--window: label or slot');
  for (const r of base.routes) if (!ALL_ROUTES.includes(r)) throw new Error(`--routes: one of ${ALL_ROUTES.join(', ')}`);
  if (base.shifts.some((c) => !Number.isFinite(c) || c === 0 || Math.abs(c) >= 50)) throw new Error('--shifts: non-zero, under 50 c');
  if (sets.includes('cello')) for (const rec of CELLO) jobs.push({ ...base, path: join(BENCH, 'design/mn-plain', `mn-plain-${rec}.json`), cello: true, rec });
  if (sets.includes('urmp')) for (const f of readdirSync(join(BENCH, 'design/urmp')).filter((x) => x.endsWith('.json')).sort()) jobs.push({ ...base, path: join(BENCH, 'design/urmp', f), cello: false });
  return jobs.filter((j) => !SPENT.test(j.path) && (!only || only.some((o) => basename(j.path).includes(o))));
}

async function main() {
  if (has('selfcheck')) { const s = selfcheck(); console.log(s.text); process.exit(s.ok ? 0 : 1); }
  if (has('report')) {
    const saved = flag('report').split(',').flatMap((f) => { const j = JSON.parse(readFileSync(f, 'utf8')); return j.results.map((r) => ({ ...r, shifts: j.shifts })); });
    console.log(tables(saved, saved[0].shifts));
    return;
  }
  const out = flag('out'); if (!out) throw new Error('--out <file.json>');
  const cacheArg = flag('cache', join(dirname(out), 'detune-cache'));
  const cache = cacheArg === 'none' ? null : cacheArg;
  const jobs = jobsOf().map((j) => ({ ...j, cache }));
  const workers = Math.max(1, Math.min(Number(flag('workers', 6)), jobs.length));
  const check = selfcheck({ quick: true }); // the whole check is --selfcheck (minutes); this guards the run against a broken rubberband
  console.log(check.text.split('\n').slice(-2).join('\n'));
  if (!check.ok) throw new Error('the shifter failed its own check: no bench');
  console.log(`detune: ${jobs.length} takes, ${workers} workers, routes ${jobs[0].routes.join(',')}, ${jobs[0].rounds} rounds, shifts ${jobs[0].shifts.join(',')}, scan pages ${jobs[0].cond}, cache ${cache ?? 'none'}, ${RUBBERBAND_VERSION}`);
  const results = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: workers }, () => new Promise((done, fail) => {
    const w = new Worker(new URL(import.meta.url), { workerData: 'detune' });
    const give = () => { if (next >= jobs.length) { w.terminate(); done(); return; } const k = next++; w.postMessage({ k, job: jobs[k] }); };
    w.on('message', ({ k, result, error }) => {
      if (error) { w.terminate(); fail(new Error(`${jobs[k].path}: ${error}`)); return; }
      results[k] = result; process.stderr.write(`  ${result.id} ${f1(result.cpuSeconds)} s cpu\n`); give();
    });
    w.on('error', fail);
    give();
  })));
  const shifts = jobs[0].shifts;
  writeFileSync(out, JSON.stringify({ command: `node tools/detune-bench.mjs ${argv.join(' ')}`, rubberband: RUBBERBAND_VERSION, shifts, selfcheck: { worst: check.worst, spliceWorst: check.spliceWorst, outside: check.outside, lag: check.lag }, results }));
  console.log(tables(results, shifts));
}

if (!isMainThread && workerData === 'detune') parentPort.on('message', ({ k, job }) => { try { parentPort.postMessage({ k, result: runItem(job) }); } catch (e) { parentPort.postMessage({ k, error: String(e?.stack ?? e) }); } });
else if (isMainThread && process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e); process.exit(1); });
