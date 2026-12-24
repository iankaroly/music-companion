// THE WHOLE WAY, MEASURED: a real page, a real recording, a tap on a printed note, and where the audio goes.
//
//   python3 -I tools/e2e-truth.py              once: ~/data/sheets/truth.json and parts/ (see that file)
//   npm run sync:e2e                           both splits, all page kinds, both aligners
//   npm run sync:e2e -- --set design           one split       --only 2218      one recording
//   npm run sync:e2e -- --cond vector,photo    page kinds (vector raster photo-soft photo suite)
//   npm run sync:e2e -- --look <dir>           PNGs of the page the app read, with the heads found and missed drawn on it
//   npm run sync:e2e -- --shipped              only: presses on printed notes in the app as shipped, what sounds and what is
//                                              said (tools/e2e-press.mjs); --cond vector,photo  --shots <dir>  --port 5201
//                                              --events <n>: how many notes the take plays (150); --again <n>: and then its first n once more
//   npm run sync:e2e -- --reread / --rehear    throw away the cached page readings / heard notes
//   npm run sync:e2e -- --reader strips     pages read with the strip reader on (docs/strip-reader.md); --reads <dir> keeps its readings apart
//   npm run sync:e2e -- --no-worth             skip the repairs, which are most of the running time
//   npm run sync:e2e -- --pairing path          the pairing of src/analysis/scan-match.js (default old); --no-repeats: the same without
//                                              its jumps. Routes *-off are the old pairing with its refusals removed.
//   npm run sync:e2e -- --json <file>          every number as JSON; --from a.json,b.json prints the tables from saved runs
//   npm run sync:e2e -- --press p-hybrid,p-jumps   more press routes: scan-clicks.js with the scan aligner option (PRESS below):
//                                              the app's press with the audio. --routes marks,press,...: only these of the
//                                              routes before them; --no-off: no '-off' twin; --no-bars: no bar layer
//                                              (none of these change a number of the routes that are run)
//
// WHAT A TAP IS HERE, and what is the app and what is not
//   Until wave 2 the app as shipped took NO press on a scanned page. It does now (--shipped counts the sounds); the share
//   of taps that are right is still bounded by the pairing's refusals, which these routes measure.
//   The routes below are the code the app already has, joined in the smallest way a press could be:
//     press      what a press is answered with in the app (scan-clicks.js), whichever time through comes first
//     marks      scan-view.js pairNotes + scan-sync.js syncTake: the moment of the sound paired to that head
//     est-old    the same + scan-sync.js clickTimesOf (a head without a sound is placed by its neighbours)
//     est-hybrid the same + the hybrid aligner (gap-path.js)
//     bar        bar-sync.js attachBarSync, mounted for real in the browser and every bar box pressed (BAR_SYNC on)
//     bar-x      the same map asked for the tapped x instead of the bar's start
//   and two references that use no page reader at all: xml-old / xml-hybrid (an imported MusicXML of the same piece,
//   through alignScore + clicksFromAlignment, the shipped notation route).
//   Pages go through the app's own door: src/ui/paper.js readPages (worker, crop, 1400 px), photographs through
//   src/ui/straighten.js straightenCanvas first. Takes go through Analyzer + BOTH NoteSegmenters, the second (chord)
//   voice included and in the order main.js collects them, which tools/click-accuracy.mjs leaves out.
//
// PAGE KINDS
//   vector      the Mutopia PDF, only the pages this movement is printed on
//   raster      those pages as 150 dpi JPEG (quality 60) pictures in a PDF
//   photo-soft  tools/import-recall-check.mjs's own photograph: 1008 px across, blur 1, contrast 0.62, lamp, JPEG 0.6,
//               pulled in with the page's own corners given
//   photo       a phone still of the page on a dark desk: 1800x2400, turned and keystoned, bent 0.7 staff spaces, blur 0.8,
//               tools/scan-corpus.mjs's contrast and warm wash, JPEG 0.6, and the app finds the corners itself
//   suite       the whole suite PDF (7 or 8 pages), the take is one movement of it
//
// TRUTH, and what is left out: see tools/e2e-truth.py. Only SURE heads are scored. A head played twice (a repeat) has two
// right answers and either one is right. Landing on the right note = from 30 ms before its start to the next note's start.
//   SPLIT as in tools/click-accuracy.mjs: design = Suite 3, held-out = Suite 4. Held-out prints totals only.
//
// LIMITS: one cellist, one composer, two engravings by one program, synthetic photographs. MusicNet labels were aligned by
// software and checked by ear (about 4% error), so nothing tighter than +/-50 ms is real. The labels' score is very
// probably this same Mutopia edition (note counts are identical), so edition differences are nearly absent here.
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir, tmpdir } from 'node:os';
import { Analyzer } from '../src/audio/analyzer.js';
import { NoteSegmenter } from '../src/analysis/notes.js';
import { segmentation, setInstrument } from '../src/analysis/instruments.js';
import { alignScore } from '../src/analysis/align-score.js';
import { syncTake, clickTimesOf, clickTimesOfPasses, clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { headsOf, pairNotes } from '../src/ui/scan-view.js';
import { frameEvidence } from '../src/analysis/gap-path.js';
import { barAtPoint } from '../src/analysis/bar-map.js';
import { scanClicks } from '../src/analysis/scan-clicks.js';
import { frameEvidence as evidenceOfPitches } from '../src/analysis/gap-path.js';
import { pressCheck } from './e2e-press.mjs';
import { pressSound, scanVerdicts } from '../src/analysis/note-verdict.js';
import { scanDiag } from './w8-grey-lib.mjs'; // wave 8 stage 0: --gdump, per sure head why it is grey
import { timeStretch } from '../src/audio/stretch.js';
import { PAIRINGS, SCAN_GAP_BY_PAIRING, scanClickOptionsForPages } from '../src/analysis/aligner-option.js'; // w5-tempo: the app's pairing options
import { tuningFor } from '../src/analysis/tuning-option.js'; // compare: the app's default tuning
import { Recorder } from '../src/audio/recording.js'; // compare: the app's own recording object
import { cpus } from 'node:os';
const NOSTORE = { getItem: () => null, setItem: () => {}, removeItem: () => {} }; // compare: a viewer who never chose
let CUR_LAYOUT = null; const APP_MORE = JSON.parse(process.argv.includes('--app-more') ? process.argv[process.argv.indexOf('--app-more') + 1] : '{}'); const APPSTAT = {}; // w9: options laid over the app's own

const deep = (a, b) => { const o = { ...(a ?? {}) }; for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === 'object' && !Array.isArray(v) ? deep(o[k], v) : v; return o; };
const withMore = (opts) => ({ ...deep({ ...opts, audio: null }, APP_MORE), audio: opts.audio });
const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const flag = (n, d) => (has(n) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHEETS = flag('sheets', join(homedir(), 'data/sheets'));
const AUDIO = join(homedir(), 'data/musicnet-cello/musicnet');
const CACHE = join(SHEETS, 'cache');
const READER = flag('reader', 'shapes');
const READS = flag('reads', CACHE); // page readings; the heard notes stay in CACHE
if (READER !== 'shapes' && READS === CACHE) throw new Error('--reader needs --reads <dir>: its readings must not land in the shared cache');
const SHELL = process.env.CHROME_SHELL
  ?? `${homedir()}/.cache/puppeteer/chrome-headless-shell/mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const PAIR_ID = flag('pairing', 'old'); // w5-tempo: a known pairing id gets the app's options (aligner-option.js PAIRINGS), and its aligner band below
const PAIRING = { ...(PAIRINGS[PAIR_ID] ?? { match: PAIR_ID }), ...(has('no-repeats') ? { repeats: false } : {}), ...JSON.parse(flag('pair-opts', '{}')) };
const APP_GAP = SCAN_GAP_BY_PAIRING[PAIR_ID] ?? null;
const CONDS = flag('cond', 'vector,raster,photo-soft,photo,suite').split(',');
// THE SCAN ALIGNER (scan-clicks.js options, aligner-option.js `scan-aligner`): press routes that hear the audio
const PRESS = {
  'p-hybrid': { aligner: 'hybrid' },
  'p-hybrid-o': { aligner: 'hybrid', own: true },
  'p-hybrid-k0': { aligner: 'hybrid', keep: 'none' },  // the hybrid press before the fixer's rule (scan-clicks.js KEEP)
  'p-hybrid-ka': { aligner: 'hybrid', keep: 'agree' },
  'p-hybrid-kn': { aligner: 'hybrid', keep: 'next' },
  'p-hybrid-knn': { aligner: 'hybrid', keep: 'next+near' },
  'p-hybrid-kc': { aligner: 'hybrid', keep: 'clash' },
  'p-hybrid-krn': { aligner: 'hybrid', keep: 'repeat+near' },
  'p-hybrid-ks': { aligner: 'hybrid', keep: 'repeat+sound' },        // + a guess within half a frame of its own sound (scan-clicks.js 'sound')
  'p-hybrid-ks2': { aligner: 'hybrid', keep: 'repeat+sound', reach: 0.186 }, // the same within a whole frame
  'p-hybrid-s': { aligner: 'hybrid', keep: 'sound' },
  'p-hybrid-kr': { aligner: 'hybrid', keep: 'repeat+reach' },        // the time stays; the ring is told the sound it reaches ('reach')
  'p-hybrid-krl': { aligner: 'hybrid', keep: 'repeat+reach+late' },  // + a guess past the end of its own short sound goes to its start
  'p-jumps-hr': { aligner: 'jumps', names: 'heard', keep: 'repeat+reach' },
  // scanfix: the app's scan choices since 6649944 (SCAN_REPEATS) and with the path+scraps band (aligner-option.js)
  'p-hybrid-krR': { aligner: 'hybrid', keep: 'repeat+reach', hybrid: { repeats: true } },
  'p-jumps-hrR': { aligner: 'jumps', names: 'heard', keep: 'repeat+reach', jumps: { repeats: true } },
  'p-hybrid-krRA': { aligner: 'hybrid', keep: 'repeat+reach', hybrid: { repeats: true }, arbiter: { aligner: 'jumps', names: 'heard', jumps: { repeats: true } } }, // w6-slow
  'p-hybrid-krRAP': { aligner: 'hybrid', keep: 'repeat+reach', hybrid: { repeats: true }, arbiter: { aligner: 'jumps', names: 'heard', jumps: { repeats: true }, playings: true } }, // w7-playings
  'p-hybrid-krRAPo': { aligner: 'hybrid', keep: 'repeat+reach', hybrid: { repeats: true }, arbiter: { aligner: 'jumps', names: 'heard', jumps: { repeats: true }, playings: 'open' } }, // w7-playings
  'p-hybrid-krRAPf': { aligner: 'hybrid', keep: 'repeat+reach', hybrid: { repeats: true }, arbiter: { aligner: 'jumps', names: 'heard', jumps: { repeats: true }, playings: 'free' } }, // w7-playings
  'p-hybrid-krRAPb': { aligner: 'hybrid', keep: 'repeat+reach', hybrid: { repeats: true }, arbiter: { aligner: 'jumps', names: 'heard', jumps: { repeats: true }, playings: 'both' } }, // w7-playings
  'p-hybrid-krRAPbo': { aligner: 'hybrid', keep: 'repeat+reach', hybrid: { repeats: true }, arbiter: { aligner: 'jumps', names: 'heard', jumps: { repeats: true }, playings: 'both+open' } }, // w7-playings
  'p-jumps-hrl': { aligner: 'jumps', names: 'heard', keep: 'repeat+reach+late' },
  'p-jumps-hs': { aligner: 'jumps', names: 'heard', keep: 'repeat+sound' },
  'p-jumps-hs2': { aligner: 'jumps', names: 'heard', keep: 'repeat+sound', reach: 0.186 },
  'p-jumps-hrn': { aligner: 'jumps', names: 'heard', keep: 'repeat+near' },
  'p-jumps-hc': { aligner: 'jumps', names: 'heard', keep: 'clash' },
  'p-jumps-hnn': { aligner: 'jumps', names: 'heard', keep: 'next+near' },
  'p-jumps': { aligner: 'jumps' },
  'p-jumps-a': { aligner: 'jumps', jumps: { attack: true } },
  'p-jumps-w': { aligner: 'jumps', names: 'wild' },
  'p-jumps-wa': { aligner: 'jumps', names: 'wild', jumps: { attack: true } },
  'p-jumps-s': { aligner: 'jumps', names: 'sure' },
  'p-jumps-h': { aligner: 'jumps', names: 'heard' },
  'p-jumps-h0': { aligner: 'jumps', names: 'heard', keep: 'none', order: false }, // before the fixer's two rules
  'p-jumps-hn': { aligner: 'jumps', names: 'heard', order: false }, // the repeated-note rule alone (no order rule)
  'p-jumps-ha': { aligner: 'jumps', names: 'heard', jumps: { attack: true } },
  'p-jumps-J': { aligner: 'jumps', refuse: 'jumps' },
  'p-jumps-aJ': { aligner: 'jumps', refuse: 'jumps', jumps: { attack: true } },
  'p-jumps-E': { aligner: 'jumps', refuse: 'either' },
  'p-jumps-aE': { aligner: 'jumps', refuse: 'either', jumps: { attack: true } },
};
if (APP_GAP) for (const k of Object.keys(PRESS)) { const c = PRESS[k]; PRESS[k] = c.aligner === 'jumps' ? { ...c, jumps: { ...(c.jumps ?? {}), gap: { ...(c.jumps?.gap ?? {}), ...APP_GAP } } } : { ...c, hybrid: { ...(c.hybrid ?? {}), ...APP_GAP } }; } // as aligner-option.js withGap
for (const k of Object.keys(PRESS)) if (PRESS[k].arbiter && APP_GAP) PRESS[k] = { ...PRESS[k], arbiter: { ...PRESS[k].arbiter, jumps: { ...PRESS[k].arbiter.jumps, gap: { ...APP_GAP } } } }; // w6-slow
if (has('scan-opts')) for (const k of Object.keys(PRESS)) { const x = JSON.parse(flag('scan-opts')); PRESS[k] = { ...PRESS[k], ...(PRESS[k].hybrid || x.hybrid ? { hybrid: { ...PRESS[k].hybrid, ...x.hybrid } } : {}), ...(PRESS[k].jumps || x.jumps ? { jumps: { ...PRESS[k].jumps, ...x.jumps, ...(x.jumps?.gap ? { gap: { ...PRESS[k].jumps?.gap, ...x.jumps.gap } } : {}) } } : {}) }; } // deep-merged --scan-opts
if (has('show-press')) console.error(JSON.stringify({ PAIRING, press: Object.fromEntries((has('press') ? flag('press').split(',') : []).map((p) => [p, PRESS[p]])) }));
const PRESSES = has('press') ? flag('press').split(',') : [];
for (const p of PRESSES) if (!PRESS[p] && p !== 'app') throw new Error(`--press ${p}: one of ${Object.keys(PRESS).join(', ')}`);
// THE KEY THE READER DID NOT READ, as a control (`--key-off`): every estimated name (clef alone) on E, A or B is read a
// semitone high, as a page in three flats whose signature nobody read would be. Sure names are left alone.
const KEY_OFF = has('key-off');
// frame evidence for one set of pitches of one take, computed once (deterministic: the same as the aligner computes itself)
const evidenceShared = (audio) => (pitches) => {
  audio.byPitches ??= new Map();
  const key = pitches.join(',');
  if (!audio.byPitches.has(key)) audio.byPitches.set(key, evidenceOfPitches(audio.samples, audio.sampleRate, pitches));
  return audio.byPitches.get(key);
};
const EARLY = 0.03;
// THE APP'S TUNING (scan-cents track): tuning-option.js 'cents' (the default) as the app builds it, read whole here (no lazy queue)
const TUNING_ID = flag('tuning', 'cents');
const TUNING_OF = (audio) => (TUNING_ID === 'today' ? null : { a2: TUNING_ID.includes('a2'), cents: TUNING_ID.includes('cents'), audio: { samples: audio.samples, sampleRate: audio.sampleRate } });
const TAP = 0.75; // staff spaces: how near a detected head must be to the printed one for a tap on it to mean that head
const log = (...a) => console.log(...a);

// --- the take --------------------------------------------------------------
function readWav(path) {
  const b = readFileSync(path);
  let p = 12; let fmt = null;
  while (p + 8 <= b.length) {
    const tag = b.toString('ascii', p, p + 4); const size = b.readUInt32LE(p + 4);
    if (tag === 'fmt ') fmt = { f: b.readUInt16LE(p + 8), ch: b.readUInt16LE(p + 10), sr: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
    else if (tag === 'data') {
      const bytes = fmt.bits / 8; const n = Math.floor(Math.min(size, b.length - p - 8) / (bytes * fmt.ch));
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let c = 0; c < fmt.ch; c++) { const o = p + 8 + (i * fmt.ch + c) * bytes; s += fmt.f === 3 ? b.readFloatLE(o) : b.readInt16LE(o) / 32768; }
        out[i] = s / fmt.ch;
      }
      if (fmt.f !== 3 && fmt.bits !== 16) throw new Error('wav format');
      return { samples: out, sr: fmt.sr };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error('no data');
}
const GAPS = '/Users/iankaroly/data/sync-bench/wave4/gaps/scan';
const VARIANT = flag('variant', 'plain');
const DESIGN_RECS = ['2217', '2218', '2219', '2220', '2221', '2222'];
const guardRec = (rec) => { if (!DESIGN_RECS.includes(String(rec))) throw new Error(`gaps: rec ${rec} is not a design take`); };
const plainWav = (rec) => ['train', 'test'].map((s) => join(AUDIO, `${s}_data/${rec}.wav`)).find(existsSync);
const SLOW = { 'x0.5': 0.5, 'x0.75': 0.75, 'rb0.5': 0.5, 'rb0.75': 0.75 };
const RBDIR = '/Users/iankaroly/data/sync-bench/wave4/tempo/run-WdnO';
const wavOf = (rec) => { guardRec(rec); if (VARIANT === 'plain') return plainWav(rec); if (VARIANT.startsWith('rb')) return join(RBDIR, `audio/${VARIANT}/${rec}.wav`); if (SLOW[VARIANT]) return join(GAPS, `audio/${VARIANT}/${rec}.wav`); return join(homedir(), `data/sync-bench/audio/mn-${VARIANT}/${rec}.wav`); };
// time map: plain recording time -> variant recording time (monotone, piecewise linear through matched note starts)
// reference cents of a true note: SwiftF0 (listen-scout, 1x only) median over the middle 60% of the label window
function refCentsOf(rec, any = false) {
  if (VARIANT !== 'plain' && !any) return () => null;
  const base = `/Users/iankaroly/data/listen-scout/out/swiftf0/${rec}_1x`;
  if (!existsSync(`${base}.f32`)) return () => null;
  const meta = JSON.parse(readFileSync(`${base}.json`, 'utf8'));
  const buf = readFileSync(`${base}.f32`);
  const f = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const C = meta.cols;
  return (t0, t1, midi) => {
    const a = t0 + 0.2 * (t1 - t0); const b = t1 - 0.2 * (t1 - t0);
    const out = [];
    for (let k = Math.max(0, Math.ceil((a - meta.t0) / meta.hop)); k < meta.frames && meta.t0 + k * meta.hop <= b; k++) {
      const hz = f[k * C]; const conf = f[k * C + 1];
      if (!(hz > 0) || !(conf >= 0.5)) continue;
      const c = 1200 * Math.log2(hz / 440) + 6900 - 100 * midi;
      if (Math.abs(c) < 150) out.push(c);
    }
    if (out.length < 3) return null;
    out.sort((x, y) => x - y);
    return out[out.length >> 1];
  };
}
function timeMapOf(rec) {
  if (VARIANT === 'plain') return (t) => t;
  if (SLOW[VARIANT]) { const sp = SLOW[VARIANT]; const sr = 44100; return (t) => (t * sr <= 1024 ? t : ((t * sr - 1024) / sp + 1024) / sr); }
  const B = join(homedir(), 'data/sync-bench/design');
  const plain = JSON.parse(readFileSync(join(B, 'mn-plain', `mn-plain-${rec}.json`), 'utf8')).truth;
  const v = JSON.parse(readFileSync(join(B, `mn-${VARIANT}`, `mn-${VARIANT}-${rec}.json`), 'utf8')).truth;
  const vk = new Map(v.map((r) => [`${r.scoreId}|${r.occurrence ?? 0}`, r]));
  const pts = [];
  for (const r of plain) { const q = vk.get(`${r.scoreId}|${r.occurrence ?? 0}`); if (q) { pts.push([r.start, q.start]); pts.push([r.end, q.end]); } }
  pts.sort((a, b) => a[0] - b[0]);
  const xs = []; const ys = [];
  for (const [x, y] of pts) { if (xs.length && x <= xs[xs.length - 1] + 1e-6) continue; if (ys.length && y < ys[ys.length - 1]) continue; xs.push(x); ys.push(y); }
  return (t) => {
    if (t <= xs[0]) return ys[0] + (t - xs[0]) * ((ys[1] - ys[0]) / (xs[1] - xs[0]));
    let lo = 0; let hi = xs.length - 1;
    if (t >= xs[hi]) return ys[hi] + (t - xs[hi]) * ((ys[hi] - ys[hi - 1]) / (xs[hi] - xs[hi - 1]));
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= t) lo = m; else hi = m; }
    return ys[lo] + (t - xs[lo]) * (ys[hi] - ys[lo]) / (xs[hi] - xs[lo]);
  };
}

// main.js: feed() + finishRecording(), note for note, both voices in the order they are collected.
const READINGS = [];
function hearAsApp(rec) {
  setInstrument('strings'); // the app's default, and the family a cello is listed under
  const { samples, sr } = readWav(wavOf(rec));
  const analyzer = new Analyzer(sr, { dual: true, hopSize: 512 });
  const main = new NoteSegmenter({ a4: 440, ...segmentation() });
  const second = new NoteSegmenter({ a4: 440, ...segmentation(), minDuration: 0.12 });
  const collected = [];
  const chord = (n) => { n.chord = true; collected.push(n); };
  for (let at = 0; at < samples.length; at += 512) {
    for (const reading of analyzer.push(samples.subarray(at, Math.min(samples.length, at + 512)))) {
      READINGS.push([Math.round(reading.time * 1e4) / 1e4, reading.frequency ?? null, Math.round((reading.confidence ?? 0) * 1e3) / 1e3, reading.secondary ? 1 : 0]);
      for (const n of main.push(reading)) collected.push(n);
      const sec = reading.secondary;
      for (const n of second.push({ frequency: sec?.frequency ?? null, confidence: sec?.confidence ?? 0, rms: reading.rms, time: reading.time })) chord(n);
    }
  }
  for (const n of main.flush()) collected.push(n);
  for (const n of second.flush()) chord(n);
  return collected.map((n) => ({ midi: n.midi, start: n.start, end: n.end, cents: n.cents ?? 0, ...(n.chord ? { chord: true } : {}) }));
}
const HCACHE = process.env.CMP_HCACHE ? join(process.env.CMP_HCACHE, VARIANT) : join(VARIANT.startsWith('rb') ? RBDIR : GAPS, 'cache', VARIANT); // compare: each version hears with its own code
const heardFile = (rec) => { guardRec(rec); return join(HCACHE, `heard-${rec}.json`); };
const readingsFile = (rec) => join(HCACHE, `readings-${rec}.json`);
if (has('hear')) { // worker
  mkdirSync(HCACHE, { recursive: true });
  const h = hearAsApp(flag('hear'));
  writeFileSync(readingsFile(flag('hear')), JSON.stringify(READINGS));
  writeFileSync(heardFile(flag('hear')), JSON.stringify(h));
  process.exit(0);
}
async function hearAll(recs) {
  const todo = recs.filter((r) => has('rehear') || !existsSync(heardFile(r)));
  let next = 0;
  await Promise.all(Array.from({ length: 5 }, async () => {
    while (next < todo.length) {
      const rec = todo[next++];
      await new Promise((ok, bad) => {
        const c = spawn(process.execPath, [fileURLToPath(import.meta.url), '--hear', rec, '--variant', VARIANT], { stdio: ['ignore', 'ignore', 'inherit'] });
        c.on('exit', (code) => (code ? bad(new Error(`hearing ${rec} failed`)) : ok()));
      });
      log(`  heard ${rec}`);
    }
  }));
}

// --- the browser -----------------------------------------------------------
async function openApp() {
  const { createServer } = await import('vite');
  const puppeteer = (await import('puppeteer-core')).default;
  const server = await createServer({
    root: ROOT, configFile: join(ROOT, 'vite.config.js'), logLevel: 'error',
    cacheDir: join(tmpdir(), `e2e-click-vite-${process.pid}`),
    server: { port: Number(flag('port', 5287)), strictPort: false, fs: { strict: false }, hmr: false, watch: null },
  }).catch(async () => createServer({
    root: ROOT, logLevel: 'error', cacheDir: join(tmpdir(), `e2e-click-vite-${process.pid}`),
    server: { port: Number(flag('port', 5287)), fs: { strict: false }, hmr: false },
  }));
  await server.listen();
  const url = server.resolvedUrls.local[0];
  const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox'], protocolTimeout: 1200000 });
  const page = await browser.newPage();
  page.on('pageerror', (e) => log('  page error:', String(e).slice(0, 200)));
  await page.setViewport({ width: 1500, height: 2000 });
  await page.goto(url, { waitUntil: 'load' });
  await new Promise((r) => setTimeout(r, 2500));
  return { page, close: async () => { await browser.close(); await server.close(); } };
}

// Reads one PDF the way the app does. heads: truth heads [{i, p (page within the part), x, y, dx}] as fractions of the
// printed page. Returns the layout, and where each truth head falls in the layout's own coordinates.
async function readIn(page, { b64, kind, heads, look }) {
  return page.evaluate(async ({ b64, kind, heads, look, reader }) => {
    (await import('/src/analysis/reader-option.js')).saveReader(reader);
    const { readPages } = await import('/src/ui/paper.js');
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    let payload = { source: 'pdf', data: bytes.buffer };
    const maps = []; // page -> (u, v) fraction of the printed page -> fraction of the stored picture
    const notes = [];
    if (kind.startsWith('photo')) {
      const pdfjs = await import('/node_modules/pdfjs-dist/build/pdf.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = '/node_modules/pdfjs-dist/build/pdf.worker.mjs';
      const { straightenCanvas } = await import('/src/ui/straighten.js');
      const { homography, through } = await import('/src/analysis/page-edges.js');
      const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
      const files = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const pg = await doc.getPage(n);
        const wide = kind === 'photo-soft' ? 1400 : 1900;
        const view = pg.getViewport({ scale: wide / pg.getViewport({ scale: 1 }).width });
        const sheet = document.createElement('canvas');
        sheet.width = Math.round(view.width); sheet.height = Math.round(view.height);
        await pg.render({ canvasContext: sheet.getContext('2d'), viewport: view, canvas: sheet, background: '#ffffff' }).promise;
        let shot; let frameOf; // frameOf: page fraction -> photo fraction
        if (kind === 'photo-soft') {
          shot = document.createElement('canvas');
          shot.width = Math.round(sheet.width * 0.72); shot.height = Math.round(sheet.height * 0.72);
          const g = shot.getContext('2d', { willReadFrequently: true });
          g.filter = 'blur(1px) contrast(0.62)';
          g.drawImage(sheet, 0, 0, shot.width, shot.height);
          g.filter = 'none';
          const lamp = g.createLinearGradient(0, 0, shot.width, shot.height);
          lamp.addColorStop(0, 'rgb(0 0 0 / 0)'); lamp.addColorStop(1, 'rgb(20 16 8 / 0.42)');
          g.fillStyle = lamp; g.fillRect(0, 0, shot.width, shot.height);
          frameOf = (u, v) => [u, v];
        } else {
          // ON A DESK: the same camera for every page but the hand moves a little, seeded by the page number
          const W = 1800; const H = 2400;
          let seed = 4321 + n * 977;
          const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296 - 0.5; };
          const j = () => rnd() * 46;
          const quad = [[150 + j(), 150 + j()], [W - 150 + j(), 150 + j()], [W - 120 + j(), H - 130 + j()], [120 + j(), H - 130 + j()]];
          const fwd = homography([[0, 0], [1, 0], [1, 1], [0, 1]], quad);
          const inv = homography(quad, [[0, 0], [1, 0], [1, 1], [0, 1]]);
          const bend = 0.0042; // about 0.7 of a staff space on these pages (space = 0.0059 of the height)
          const s = sheet.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sheet.width, sheet.height);
          const raw = document.createElement('canvas'); raw.width = W; raw.height = H;
          const rg = raw.getContext('2d', { willReadFrequently: true });
          const im = rg.createImageData(W, H);
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const at = (y * W + x) * 4;
            const [u, v1] = through(inv, x + 0.5, y + 0.5);
            const v = v1 - bend * Math.sin(u * Math.PI);
            let c = 58 + 10 * Math.sin(x * 0.05 + Math.sin(y * 0.013) * 2); // the desk
            if (u >= 0 && u < 1 && v1 >= 0 && v1 < 1 && v >= 0 && v < 1) {
              const fx = u * (s.width - 1); const fy = v * (s.height - 1);
              const x0 = fx | 0; const y0 = fy | 0; const a = fx - x0; const b = fy - y0;
              const g = (xx, yy) => s.data[(Math.min(s.height - 1, yy) * s.width + Math.min(s.width - 1, xx)) * 4];
              c = (g(x0, y0) * (1 - a) + g(x0 + 1, y0) * a) * (1 - b) + (g(x0, y0 + 1) * (1 - a) + g(x0 + 1, y0 + 1) * a) * b;
            }
            im.data[at] = c; im.data[at + 1] = c; im.data[at + 2] = c; im.data[at + 3] = 255;
          }
          rg.putImageData(im, 0, 0);
          shot = document.createElement('canvas'); shot.width = W; shot.height = H;
          const g2 = shot.getContext('2d', { willReadFrequently: true });
          g2.filter = 'blur(0.8px) contrast(0.6)';
          g2.drawImage(raw, 0, 0);
          g2.filter = 'none';
          const wash = g2.createLinearGradient(0, 0, W, H);
          wash.addColorStop(0, 'rgba(212,194,158,0.42)'); wash.addColorStop(1, 'rgba(212,194,158,0.12)');
          g2.globalCompositeOperation = 'multiply'; g2.fillStyle = wash; g2.fillRect(0, 0, W, H);
          g2.globalCompositeOperation = 'source-over';
          frameOf = (u, v) => { const [x, y] = through(fwd, u, v + bend * Math.sin(u * Math.PI)); return [x / W, y / H]; };
        }
        const jpeg = await new Promise((go) => shot.toBlob(go, 'image/jpeg', 0.6));
        const photo = await createImageBitmap(jpeg);
        const held = document.createElement('canvas'); held.width = photo.width; held.height = photo.height;
        held.getContext('2d').drawImage(photo, 0, 0);
        let cut; const WHOLE = [[0, 0], [1, 0], [1, 1], [0, 1]];
        // photo-soft: corners given, as import-recall-check does. photo: the app's own corner finding (straightenFile's call).
        const square = straightenCanvas(held, held.width, held.height, kind === 'photo-soft' ? WHOLE : null, { onQuad: (q) => { cut = q; } });
        if (!cut) { notes.push(`page ${n}: no corners found`); cut = WHOLE; }
        const back = homography(cut.map(([x, y]) => [x * held.width, y * held.height]), [[0, 0], [1, 0], [1, 1], [0, 1]]);
        const held2 = { w: held.width, h: held.height };
        maps.push((u, v) => { const [fx, fy] = frameOf(u, v); return through(back, fx * held2.w, fy * held2.h); });
        const blob = await new Promise((go) => square.toBlob(go, 'image/jpeg', 0.9));
        files.push(new File([blob], `page${n}.jpg`, { type: 'image/jpeg' }));
      }
      payload = { source: 'photos', pages: files };
    }
    window.__payload = payload;
    const t0 = performance.now();
    const { layout, crops } = await readPages(payload);
    const ms = Math.round(performance.now() - t0);
    const place = (p, u, v) => {
      const [x, y] = maps[p] ? maps[p](u, v) : [u, v];
      const c = crops[p] ?? { x: 0, y: 0, w: 1, h: 1 };
      return [(x - c.x) / c.w, (y - c.y) / c.h];
    };
    const placed = heads.map((h) => { const a = place(h.p, h.x, h.y); const b = place(h.p, h.x + h.dx, h.y); const c = place(h.p, h.x, h.y + h.dy); return [a[0], a[1], Math.hypot(b[0] - a[0], 0), Math.hypot(0, c[1] - a[1])]; });
    let pngs = null;
    if (look) {
      const { openPaper } = await import('/src/ui/paper.js');
      const paper = await openPaper({ ...payload, crops });
      pngs = [];
      for (let i = 0; i < layout.length; i++) {
        const c = document.createElement('canvas');
        await paper.draw(i, c, 1400, 6000, null, { plain: true });
        pngs.push(c.toDataURL('image/jpeg', 0.8));
      }
    }
    return { layout, crops, placed, ms, notes, pngs };
  }, { b64, kind, heads, look, reader: READER });
}

// The real bar layer, with every box pressed once. Returns [{page,left,right,top,bottom,at,to,index,time}].
async function pressBars(page, layout, notes) {
  return page.evaluate(async ({ layout, notes }) => {
    const { attachBarSync } = await import('/src/ui/bar-sync.js');
    const box = document.createElement('div');
    document.body.append(box);
    for (let i = 0; i < layout.length; i++) { const d = document.createElement('div'); d.className = 'scan-page'; d.dataset.page = String(i); box.append(d); }
    let last = null;
    const sync = attachBarSync(box, { layout, notes, play: (t) => { last = t; }, follow: () => () => {} });
    if (!sync) { box.remove(); return null; }
    const out = [];
    const buttons = [...box.querySelectorAll('.scan-bar')];
    const byIndex = new Map(buttons.map((b) => [b.getAttribute('aria-label'), b]));
    for (const bar of sync.bars) {
      last = null;
      byIndex.get(`Bar ${bar.index + 1}`)?.click();
      out.push({ ...bar, time: last });
    }
    const res = { bars: out, anchors: sync.anchors, said: box.querySelector('.bar-sync-say')?.textContent ?? '' };
    sync.destroy(); box.remove();
    return res;
  }, { layout, notes: notes.filter((n) => Number.isFinite(n.midi)) });
}

// --- routes ----------------------------------------------------------------
const finite = Number.isFinite;

// Printed x-columns as "beats": a scanned page gives no trustworthy durations, so a column is one step of time.
function columns(heads) {
  const at = []; let k = -1; let prev = null;
  for (const h of heads) {
    if (!prev || prev.page !== h.page || prev.staff !== h.staff || Math.abs(prev.x - h.x) > h.space * 0.45 * (h.aspect ?? 1)) { k += 1; prev = h; }
    at.push(k);
  }
  return at;
}

// frameEvidence normalises each pitch on its own, so one pass over every pitch serves every list of notes of a take
// (the same numbers hybridClicks would compute itself, once instead of forty times a recording).
function evidenceFor(audio, notes) {
  const want = [...new Set(notes.map((n) => n.midi))].sort((a, b) => a - b);
  const lo = Math.min(...want); const hi = Math.max(...want);
  if (!audio.all || lo < audio.lo || hi > audio.hi) {
    audio.lo = Math.min(30, lo); audio.hi = Math.max(80, hi);
    audio.all = frameEvidence(audio.samples, audio.sampleRate, Array.from({ length: audio.hi - audio.lo + 1 }, (_, i) => audio.lo + i));
  }
  return { ...audio.all, ev: want.map((m) => audio.all.ev[m - audio.lo]) };
}

// the heads a take reached: first to last marked head, as clicksFromAlignment bounds the notation route
function estimate(heads, played, pairing, bridge, aligner, audio, opts = {}) {
  const out = heads.map(() => null);
  if (!bridge.placed || !bridge.spans.length) return out;
  const idx = bridge.spans.map((s) => s.headIndex);
  const lo = Math.min(...idx); const hi = Math.max(...idx);
  const part = []; for (let i = lo; i <= hi; i++) part.push(i);
  const beats = opts.beats ?? columns(heads);
  const usable = aligner === 'hybrid' ? part.filter((i) => finite(heads[i].midi ?? heads[i].matchMidi)) : part;
  const positions = usable.map((i) => beats[i]);
  const notes = usable.map((i, k) => ({ midi: heads[i].midi ?? heads[i].matchMidi, onsetBeats: positions[k], durBeats: Math.max(0.25, (positions.slice(k + 1).find((b) => b > positions[k]) ?? positions[k] + 1) - positions[k]) }));
  const options = aligner === 'hybrid' ? { aligner: 'hybrid', audio, notes, evidence: evidenceFor(audio, notes) } : undefined;
  const clicks = clickTimesOf({ bridge, heads: usable.map((i) => heads[i]), positions, options });
  usable.forEach((i, k) => { if (finite(clicks[k].start)) out[i] = clicks[k].start; });
  return out;
}

// pairNotes as shipped; `gates: false` is the same aligner with the two refusals (FLOOR, COVER_FLOOR) taken off.
function pair(heads, played, { gates = true } = {}) {
  if (gates) return pairNotes(heads, played, PAIRING);
  const window = heads.map((h, id) => ({ ...h, id, midi: h.midi ?? h.matchMidi ?? null }));
  const { attempts } = alignScore(played, window, { nearMiss: true });
  const seen = new Set(); const marks = [];
  for (const a of attempts) {
    if (!a?.played || !a.score) continue;
    const at = played.indexOf(a.played);
    if (at < 0 || seen.has(at)) continue;
    seen.add(at);
    marks.push({ ...heads[a.score.id], note: a.played, index: at, headIndex: a.score.id, verdict: a.verdict });
  }
  marks.sort((a, b) => a.index - b.index);
  return { placed: marks.length > 0, marks };
}

// w7-playings: EACH PLAYING ON ITS OWN. A head played n times (repeats, second time through) has n playings; the route's
// times for the head (in the order the route gives them) are matched to the playings one to one, in order (no time used
// twice, no crossing), the matching that puts most times on their playing's note and then the smallest total offset.
// A playing left with no time is MISSED (a route that gives one time per head misses every later playing it did not hit).
// Per playing: right = its time lands from 30 ms before its start to the next note's start; wNN = |time - start| <= NN ms.
function perPlaying(occ, ts) {
  const O = [...occ].sort((a, b) => a.t - b.t); const n = O.length; const m = ts.length;
  const sc = (i, j) => { const t = ts[j]; const o = O[i]; const ok = t >= o.t - EARLY && t < o.next; return [ok ? 1 : 0, Math.min(10, Math.abs(t - o.t))]; };
  // dp[i][j] best over first i playings and first j times: [rights, matched, sumOff]: most right, then most playings given a
  // time (a time is never left out to spare its offset), then the smallest total offset
  const better = (a, b) => (a[0] !== b[0] ? a[0] > b[0] : a[2] !== b[2] ? a[2] > b[2] : a[1] < b[1]);
  const dp = Array.from({ length: n + 1 }, () => Array(m + 1).fill(null)); const from = Array.from({ length: n + 1 }, () => Array(m + 1).fill(null));
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    if (i === 0 && j === 0) { dp[0][0] = [0, 0, 0]; continue; }
    let best = null; let bf = null;
    if (i > 0 && dp[i - 1][j]) { const c = dp[i - 1][j]; if (!best || better(c, best)) { best = c; bf = 'o'; } }
    if (j > 0 && dp[i][j - 1]) { const c = dp[i][j - 1]; if (!best || better(c, best)) { best = c; bf = 't'; } }
    if (i > 0 && j > 0 && dp[i - 1][j - 1]) { const [k, off] = sc(i - 1, j - 1); const c = [dp[i - 1][j - 1][0] + k, dp[i - 1][j - 1][1] + off, dp[i - 1][j - 1][2] + 1]; if (!best || better(c, best)) { best = c; bf = 'm'; } }
    dp[i][j] = best; from[i][j] = bf;
  }
  const out = O.map(() => ({ ok: false, off: null }));
  for (let i = n, j = m; i > 0 || j > 0;) { const f = from[i][j]; if (f === 'm') { const t = ts[j - 1]; const o = O[i - 1]; out[i - 1] = { ok: t >= o.t - EARLY && t < o.next, off: t - o.t }; i--; j--; } else if (f === 'o') i--; else j--; }
  return out;
}

const landing = (h, t) => {
  if (!finite(t)) return { ok: false, off: null };
  let off = Infinity; let ok = false;
  for (const o of h.occ) {
    if (t >= o.t - EARLY && t < o.next) ok = true;
    if (Math.abs(t - o.t) < Math.abs(off)) off = t - o.t;
  }
  return { ok, off };
};

// which truth head each detected head is: nearest within TAP spaces, one to one
function match(truthHeads, placed, heads) {
  const pairs = [];
  truthHeads.forEach((h, ti) => {
    const [x, y, dx, dy] = placed[ti];
    heads.forEach((d, di) => {
      if (d.page !== h.p) return;
      const r = Math.hypot((d.x - x) / dx, (d.y - y) / dy);
      if (r <= TAP) pairs.push([r, ti, di]);
    });
  });
  pairs.sort((a, b) => a[0] - b[0]);
  const t2d = new Map(); const d2t = new Map();
  for (const [, ti, di] of pairs) { if (t2d.has(ti) || d2t.has(di)) continue; t2d.set(ti, di); d2t.set(di, ti); }
  return { t2d, d2t };
}

function tally(list) {
  const n = list.length; const c = (f) => (100 * list.filter(f).length) / (n || 1);
  // every time through: of the sounds these heads have (a repeat is two), the share some time of the head lands on, and of
  // the heads that were played more than once, the share with every one of their sounds
  const occ = list.reduce((a, r) => a + (r.occ ?? 0), 0); const occOk = list.reduce((a, r) => a + (r.occOk ?? 0), 0);
  const multi = list.filter((r) => r.occ > 1);
  // per head of the list, so that movements pool by what they hold
  // w7-playings: per playing, raw counts (pool by summing). k = every playing; k2 = playings after the first of a head played more than once
  const pp = { n: 0, right: 0, w50: 0, w100: 0, w250: 0, miss: 0, n2: 0, right2: 0, w50_2: 0, w100_2: 0, w250_2: 0, miss2: 0, multi: 0, oneTime: 0, nTimes: 0, extra: 0, extraWrong: 0 };
  for (const r of list) {
    if (!r.pp) continue;
    if (r.pp.length > 1) { pp.multi++; if ((r.nts ?? 0) <= 1) pp.oneTime++; }
    pp.nTimes += r.nts ?? 0;
    // times the route gives beyond the head's playings (a press that would go to a playing that never was), and of those
    // not on any playing of the head at all
    pp.extra += Math.max(0, (r.nts ?? 0) - r.pp.filter((x) => x.off !== null).length);
    pp.extraWrong += (r.ts ?? []).filter((t) => !r.occ1.some((o) => t >= o.t - EARLY && t < o.next)).length;
    r.pp.forEach((x, k) => {
      const a = x.off === null ? null : Math.abs(x.off);
      pp.n++; pp.right += x.ok ? 1 : 0; pp.w50 += a !== null && a <= 0.05 ? 1 : 0; pp.w100 += a !== null && a <= 0.1 ? 1 : 0; pp.w250 += a !== null && a <= 0.25 ? 1 : 0; pp.miss += x.off === null ? 1 : 0;
      if (k > 0) { pp.n2++; pp.right2 += x.ok ? 1 : 0; pp.w50_2 += a !== null && a <= 0.05 ? 1 : 0; pp.w100_2 += a !== null && a <= 0.1 ? 1 : 0; pp.w250_2 += a !== null && a <= 0.25 ? 1 : 0; pp.miss2 += x.off === null ? 1 : 0; }
    });
  }
  return { pp, n, sounds: occ / (n || 1), soundsOk: occOk / (n || 1), twice: multi.length / (n || 1), twiceOk: multi.filter((r) => r.occOk === r.occ).length / (n || 1), tappable: c((r) => r.t !== null), right: c((r) => r.ok), w100: c((r) => r.off !== null && Math.abs(r.off) <= 0.1), w250: c((r) => r.off !== null && Math.abs(r.off) <= 0.25) };
}

function variants(read, truthHeads, placed, d2t) {
  // each variant is a list of {head, truth} in reading order
  const seen = read.map((h, i) => ({ head: h, truth: d2t.has(i) ? d2t.get(i) : null }));
  const fix = (h, t) => ({ ...h, midi: t.midi, matchMidi: t.midi });
  const asHead = (ti) => {
    const h = truthHeads[ti]; const [x, y, dx, dy] = placed[ti];
    return { page: h.p, staff: h.system, x, y, space: dy, aspect: dx / dy, step: h.step, midi: h.midi, matchMidi: h.midi };
  };
  const V = {};
  V.read = seen;
  V.pitch = seen.map((s) => (s.truth === null ? s : { ...s, head: fix(s.head, truthHeads[s.truth]) }));
  V.clean = seen.filter((s) => s.truth !== null);
  const missing = (base) => {
    const got = new Set(base.map((s) => s.truth).filter((x) => x !== null));
    const out = base.slice();
    for (let ti = 0; ti < truthHeads.length; ti++) {
      if (got.has(ti)) continue;
      let at = out.findIndex((s) => s.truth !== null && s.truth > ti); // before the first head that is printed later
      if (at < 0) at = out.length;
      out.splice(at, 0, { head: asHead(ti), truth: ti });
      got.add(ti);
    }
    return out;
  };
  V.add = missing(seen);
  V.perfect = truthHeads.map((h, ti) => ({ head: asHead(ti), truth: ti }));
  return V;
}

// the perfect page with the reader's own pitch put back on every head it found
function variantsMisread(items, t2d, heads) {
  return items.map((it) => (t2d.has(it.truth) ? { ...it, head: { ...it.head, midi: heads[t2d.get(it.truth)].midi, matchMidi: heads[t2d.get(it.truth)].matchMidi } } : it));
}

// the sections of a performance plan, written twice (an unrolled repeat)
function unroll(items, truthHeads, plan, events) {
  if (plan.length < 2) return items.map((it) => ({ ...it, copy: 0 }));
  const starts = [...new Set(plan.map((p) => p[0]))].sort((a, b) => a - b);
  const real = [];
  for (const s of starts) if (!real.length || s - real[real.length - 1] > 12) real.push(s);
  const pos = new Map(events.map((e, i) => [e, i]));
  const secOf = []; let cur = 0;
  for (const it of items) {
    if (it.truth !== null && pos.has(truthHeads[it.truth].event)) {
      const e = pos.get(truthHeads[it.truth].event);
      cur = 0; for (let k = 0; k < real.length; k++) if (e >= real[k]) cur = k;
    } else if (it.truth !== null) cur = -1; // another movement printed on the same page
    secOf.push(cur);
  }
  const out = [];
  let i = 0;
  while (i < items.length) {
    let j = i; while (j < items.length && secOf[j] === secOf[i]) j++;
    const run = items.slice(i, j).map((it, k) => ({ ...it, src: i + k }));
    out.push(...run.map((it) => ({ ...it, copy: 0 })));
    if (secOf[i] >= 0) out.push(...run.map((it) => ({ ...it, copy: 1 })));
    i = j;
  }
  return out;
}

function runVariant(items, truthHeads, played, aligner, audio, { gates = true } = {}) {
  const heads = items.map((it) => ({ ...it.head }));
  const c0 = process.cpuUsage(); const pairing = pair(heads, played, { gates });
  const bridge = syncTake({ heads, played, pairing }); const cu = process.cpuUsage(c0); globalThis.__pairCpuMs = (cu.user + cu.system) / 1000;
  if (aligner === 'app') { // compare: exactly the app's defaults for these pages (aligner-option.js scanClickOptionsForPages, never chose)
    const recd = new Recorder(audio.sampleRate); recd.push(audio.samples);
    const opts = scanClickOptionsForPages(recd, CUR_LAYOUT, NOSTORE);
    const c0 = process.cpuUsage(); const t0 = performance.now();
    const stats = []; const clicks = scanClicks({ heads, bridge, pairing, options: opts ? { ...withMore(opts), heard: played, onStats: (x) => stats.push(x) } : null }); APPSTAT.stats = stats;
    const ms = performance.now() - t0; const cpu = process.cpuUsage(c0);
    APPSTAT.choice = opts ? (opts.arbiter ? `${opts.aligner}+${opts.arbiter.aligner}` : opts.aligner) : 'old'; APPSTAT.cpuMs = (cpu.user + cpu.system) / 1000; APPSTAT.ms = ms;
    APPSTAT.tuning = { ...tuningFor(recd), lazy: false, queue: undefined };
    return { raw: clicks, pairing, bridge, heads, ms, accepted: clicks.some((c) => finite(c?.start)), times: clicks.map((c) => c?.times?.map((t) => t.start) ?? (c ? [c.start] : [])), clicks: clicks.map((c) => c?.start ?? null), est: clicks.map((c) => (c ? !!c.estimated : null)), toward: clicks.map((c) => c?.toward ?? null) };
  }
  if (PRESS[aligner]) { // the app's press, with the scan aligner option: the take's audio and what was heard go along
    const t0 = performance.now();
    const stats = []; if (has('dump')) globalThis.__w5stats = stats; const clicks = scanClicks({ heads, bridge, pairing, options: { ...PRESS[aligner], audio, heard: played, ...(has('own-evidence') ? {} : { evidenceOf: evidenceShared(audio) }), ...(has('dump') ? { onStats: (x) => stats.push(x) } : {}) } });
    const ms = performance.now() - t0;
    return { stats, raw: clicks, pairing, bridge, heads, ms, accepted: clicks.some((c) => finite(c?.start)), times: clicks.map((c) => c?.times?.map((t) => t.start) ?? (c ? [c.start] : [])), clicks: clicks.map((c) => c?.start ?? null), est: clicks.map((c) => (c ? !!c.estimated : null)), toward: clicks.map((c) => c?.toward ?? null) };
  }
  if (aligner === 'press' || aligner === 'press-heard') { // the app's own: scan-clicks.js, what a press on this head is answered with
    const clicks = scanClicks({ heads, bridge, pairing });
    // press-heard: the first press on a head played twice would go to the first time that has a sound of its own instead
    const first = (c) => (aligner === 'press-heard' ? (c?.times?.find((t) => !t.estimated) ?? c) : c)?.start ?? null;
    return { raw: aligner === 'press' ? clicks : null, pairing, bridge, heads, times: clicks.map((c) => c?.times?.map((t) => t.start) ?? (c ? [c.start] : [])), clicks: clicks.map(first), est: clicks.map((c) => (c ? !!c.estimated : null)) };
  }
  if (pairing.passes) { // the path's own pairing: a head may have several times
    const at = aligner === 'marks' ? null
      : clickTimesOfPasses({ bridge, heads, pairing, options: aligner === 'est-hybrid' ? { aligner: 'hybrid', audio } : undefined });
    const times = heads.map((h, i) => (at ? at[i].times.map((t) => t.start) : bridge.timesOf(i).map((t) => t.start)));
    return { pairing, bridge, heads, times, clicks: at ? at.map((a) => a.start) : times.map((t) => t[0] ?? null) };
  }
  const clicks = aligner === 'marks' ? heads.map((h) => bridge.timeOf(h)?.start ?? null) : estimate(heads, played, pairing, bridge, aligner === 'est-hybrid' ? 'hybrid' : 'old', audio);
  return { pairing, bridge, clicks, heads };
}

// --- main ------------------------------------------------------------------
const truth = JSON.parse(readFileSync(join(SHEETS, 'truth.json'), 'utf8'));
const set = flag('set', 'all');
const recs = Object.keys(truth.recs).filter((r) => (has('only') ? flag('only').split(',').includes(r) : set === 'all' || truth.recs[r].split === set));
mkdirSync(CACHE, { recursive: true });
mkdirSync(READS, { recursive: true });
let results = [];
if (has('from')) { results = flag('from').split(',').flatMap((x) => JSON.parse(readFileSync(x, 'utf8'))); recs.length = 0; }
else { log(`hearing the takes (${recs.length})…`); await hearAll(recs); }
const app = (has('from') || has('no-browser')) ? { close: async () => {}, page: null } : await openApp();
try {
  if (has('shipped')) {
    await app.page.evaluate((p) => { localStorage.setItem('pairing', p); }, PAIRING.match);
    const bad = [];
    for (const rec of recs) {
    const R = truth.recs[rec]; const S = truth.suites[R.suite];
    const mine = new Set(R.mvs);
    const truthHeads = S.heads.filter((h) => R.pages.includes(h.page) && mine.has(h.mv)).map((h) => ({ ...h, p: R.pages.indexOf(h.page) }));
    for (const kind of has('cond') ? CONDS : ['vector', 'photo']) {
      const b64 = readFileSync(join(SHEETS, `parts/${rec}-${kind === 'raster' ? 'raster' : 'vector'}.pdf`)).toString('base64');
      // EVERY PAGE IS READ IN THE SAME STATE OF THE BROWSER. The checks before leave it at a phone's size and scale, and a
      // photo read there came back differently (wave 2: 2218 photo 153 rings after vector, 144 alone).
      if (flag('read-at', 'fresh') === 'fresh') { await app.page.setViewport({ width: 1500, height: 2000 }); await app.page.reload({ waitUntil: 'load' }); await new Promise((r) => setTimeout(r, 1500)); }
      else if (flag('read-at') === 'phone') { await app.page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await app.page.reload({ waitUntil: 'load' }); await new Promise((r) => setTimeout(r, 1500)); }
      const read = await readIn(app.page, { b64, kind, look: false, heads: truthHeads.map((h) => ({ p: h.p, x: h.fx, y: h.fy, dx: h.spx, dy: h.sp })) });
      log(`\nTHE APP AS SHIPPED, ${rec} ${kind}: presses on printed notes, a take played from the truth`);
      const res = await pressCheck(app.page, { kind, read, truthHeads, shots: has('shots') ? join(flag('shots'), rec) : null, log, events: Number(flag('events', 150)), again: Number(flag('again', 0)) });
      for (const [k, v] of Object.entries(res)) { if (Array.isArray(v)) { const n = v.filter((r) => !r.ok).length; if (n) bad.push(`${rec} ${kind} ${k}: ${n} of ${v.length}`); } else if (!v.ok) bad.push(`${rec} ${kind} ${k}: ${(v.failed ?? ['failed']).join(', ')}`); }
      if (has('json')) writeFileSync(`${flag('json')}.${rec}.${kind}.json`, JSON.stringify(res, null, 1));
    }
    }
    log(bad.length ? `\nNOT RIGHT:\n  ${bad.join('\n  ')}` : '\nevery press answered right');
    await app.close(); rmSync(join(tmpdir(), `e2e-click-vite-${process.pid}`), { recursive: true, force: true }); process.exit(bad.length ? 1 : 0);
  }
  for (const rec of recs) {
    const R = truth.recs[rec]; const S0 = truth.suites[R.suite];
    guardRec(rec);
    const tmap = timeMapOf(rec);
    const mine0 = new Set(R.mvs);
    const S = { ...S0, heads: S0.heads.map((h) => (mine0.has(h.mv) ? { ...h, occ: h.occ.map((o) => ({ ...o, t: tmap(o.t), next: tmap(o.next) })) } : h)) };
    const played = JSON.parse(readFileSync(heardFile(rec), 'utf8'));
    const readings = JSON.parse(readFileSync(readingsFile(rec), 'utf8')).map(([time, frequency, confidence, sec]) => ({ time, frequency, confidence, secondary: sec ? {} : null }));
    const REF = refCentsOf(rec);
    const finitePlayed = played.filter((n) => finite(n.midi));
    const { samples, sr } = readWav(wavOf(rec));
    const audio = { samples, sampleRate: sr };
    const mine = new Set(R.mvs);
    const events = [...new Set(S.heads.filter((h) => mine.has(h.mv)).map((h) => h.event))].sort((a, b) => a - b);

    for (const cond of CONDS) {
      const pages = cond === 'suite' ? Array.from({ length: S.pages }, (_, i) => i) : R.pages;
      const truthHeads = S.heads.filter((h) => pages.includes(h.page)).map((h) => ({ ...h, p: pages.indexOf(h.page), mine: mine.has(h.mv) }));
      const file = join(READS, cond === 'suite' ? `read-${R.suite}-suite.json` : `read-${rec}-${cond}.json`);
      let read;
      if (existsSync(file) && !has('reread') && !has('look')) read = JSON.parse(readFileSync(file, 'utf8'));
      else if (has('no-browser')) throw new Error(`gaps: no reading ${file}`);
      else {
        const pdf = cond === 'suite' ? join(SHEETS, S.pdf) : join(SHEETS, `parts/${rec}-${cond === 'raster' ? 'raster' : 'vector'}.pdf`);
        read = await readIn(app.page, {
          b64: readFileSync(pdf).toString('base64'), kind: cond, look: has('look'),
          heads: truthHeads.map((h) => ({ p: h.p, x: h.fx, y: h.fy, dx: h.spx, dy: h.sp })),
        });
        const { pngs, ...keep } = read;
        writeFileSync(file, JSON.stringify(keep));
        if (pngs) read.pngs = pngs;
      }
      const layout = read.layout; CUR_LAYOUT = layout;
      const heads = headsOf(layout);
      if (KEY_OFF) for (const h of heads) if (!finite(h.midi) && finite(h.matchMidi) && [4, 9, 11].includes(((h.matchMidi % 12) + 12) % 12)) h.matchMidi += 1;
      const { t2d, d2t } = match(truthHeads, read.placed, heads);
      const sureIdx = truthHeads.map((h, i) => i).filter((i) => truthHeads[i].mine && truthHeads[i].sure);
      const mineIdx = truthHeads.map((h, i) => i).filter((i) => truthHeads[i].mine);
      const found = mineIdx.filter((i) => t2d.has(i));
      const pitchOk = found.filter((i) => heads[t2d.get(i)].midi === truthHeads[i].midi);
      const unpriced = found.filter((i) => !finite(heads[t2d.get(i)].midi));
      const matchOk = found.filter((i) => (heads[t2d.get(i)].midi ?? heads[t2d.get(i)].matchMidi) === truthHeads[i].midi);
      const phantoms = heads.length - d2t.size;
      const V = variants(heads, truthHeads, read.placed, d2t);

      const row = {
        rec, split: R.split, cond, mv: R.movement.join('+'), heads: mineIdx.length, sure: sureIdx.length, found: found.length, pitchOk: pitchOk.length, matchOk: matchOk.length, unpriced: unpriced.length,
        detected: heads.length, phantoms, played: finitePlayed.length, chordNotes: finitePlayed.filter((n) => n.chord).length, readMs: read.ms, readNotes: read.notes,
        staves: layout.reduce((n, l) => n + (l?.staves?.length ?? 0), 0), truthStaves: S.systems.filter((s) => pages.includes(s.page)).length,
        clefs: layout.reduce((n, l) => n + (l?.staves ?? []).filter((s) => s.clef === 'bass').length, 0),
        keys: layout.map((l) => (l?.key ? (l.key.sharps ? l.key.sharps : -(l.key.flats ?? 0)) : null)),
        routes: {}, loss: {}, lossOff: {}, worth: {},
      };
      const scoreClicks = (clickOfTruth, idx = sureIdx) => idx.map((ti) => { const t = clickOfTruth(ti); return { ti, t, ...landing(truthHeads[ti], t) }; });

      // routes on the page as read
      const base = {};
      const ROUTES = ['marks', 'press', ...(PAIRING.match === 'path' ? ['press-heard'] : []), 'est-old', 'est-hybrid'];
      const only = has('routes') ? flag('routes').split(',') : null;
      row.ms = {}; row.accepted = {}; row.back = {};
      const diffs = {};
      for (const route of [...ROUTES.filter((r) => !only || only.includes(r) || r === 'marks'), ...PRESSES]) {
        const v = runVariant(V.read, truthHeads, finitePlayed, route, audio);
        base[route] = v;
        if (v.ms !== undefined) { row.ms[route] = v.ms; row.accepted[route] = v.accepted; }
        // backward steps: printed neighbours with one time each whose times go back (the order a walk along a row hears)
        { let back = 0; let prev = null; for (let i = 0; i < heads.length; i++) { const t = v.times ? v.times[i] : [v.clicks[i]]; if (!t || t.length !== 1 || !finite(t[0])) { prev = null; continue; } if (prev !== null && heads[i - 1]?.staff === heads[i].staff && heads[i - 1]?.page === heads[i].page && t[0] < prev - 1e-6) back++; prev = t[0]; } row.back[route] = back; }
        const every = (list, v2) => {
          for (const r of list) {
            const h = truthHeads[r.ti]; const di = t2d.get(r.ti);
            const ts = di === undefined ? [] : (v2.times?.[di] ?? [v2.clicks[di]]).filter(finite);
            r.occ = h.occ.length; r.occOk = h.occ.filter((o) => ts.some((t) => t >= o.t - EARLY && t < o.next)).length;
            r.pp = perPlaying(h.occ, ts); r.nts = ts.length; r.ts = ts; r.occ1 = h.occ; // w7-playings
          }
          return list;
        };
        const list = every(scoreClicks((ti) => (t2d.has(ti) ? v.clicks[t2d.get(ti)] : null)), v);
        if (has('dump') && PRESS[route]) { mkdirSync(flag('dump'), { recursive: true }); writeFileSync(join(flag('dump'), `${rec}-${cond}-${route}.json`), JSON.stringify({ heads: list.map((r) => { const di = t2d.get(r.ti); const T = truthHeads[r.ti]; return [r.ti, r.t, r.ok ? 1 : 0, r.off, di === undefined ? null : (v.est?.[di] ? 1 : 0), T.occ[0]?.t ?? null, T.midi, di === undefined ? null : (heads[di].midi ?? null)]; }), placed: v.pairing.placed, stats: v.stats ?? null, passes: v.pairing.passes?.map(({ from, to }) => [from, to]) ?? null })); } // w5-tempo: per sure head [ti, click, ok, off (nearest playing), est, truth t, truth midi, read midi]
        row.routes[route] = tally(list);
        if (has('ppdump') && PRESS[route]) { mkdirSync(flag('ppdump'), { recursive: true }); writeFileSync(join(flag('ppdump'), `${rec}-${cond}-${route}.json`), JSON.stringify({ passes: v.pairing.passes?.map(({ from, to }) => [from, to]) ?? null, placed: v.pairing.placed, stats: v.stats ?? null, heads: list.map((r) => { const di = t2d.get(r.ti); const T = truthHeads[r.ti]; const c = di === undefined ? null : v.raw?.[di]; return { ti: r.ti, di: di ?? null, midi: T.midi, rmidi: di === undefined ? null : (heads[di].midi ?? heads[di].matchMidi ?? null), occ: [...T.occ].sort((a, b) => a.t - b.t).map((o) => [o.t, o.next]), ts: r.ts, est: c ? (c.times ?? [c]).map((t) => (t.estimated ? 1 : 0)) : null, pp: r.pp.map((x) => [x.ok ? 1 : 0, x.off === null ? null : Math.round(x.off * 1000)]) }; }) })); } // w7-playings
        (row.rows ??= {})[route] = list.map((r) => [r.ti, r.ok ? 1 : 0, r.off === null ? null : Math.round(r.off * 1000)]);
        if (v.raw && finite(v.raw.length)) {
          const vmap = scanVerdicts({ heads: v.heads, marks: v.pairing.marks, clicks: v.raw, played: finitePlayed, readings, a4: 440, family: 'strings', octaveShift: v.pairing.octaveShift ?? 0, goodWithin: route === 'app' ? 8 : 5, tuning: route === 'app' ? APPSTAT.tuning : TUNING_OF(audio) });
          if (route === 'app') { row.app = { choice: APPSTAT.choice, cpuMs: APPSTAT.cpuMs, ms: APPSTAT.ms, audioSec: audio.samples.length / audio.sampleRate, readerOf: layout.map((p) => (p?.names && typeof p.names === 'object' ? 'strips' : 'shapes')) }; }
          row.verdicts ??= {};
          (row.verdicts ??= {})[route] = list.map((r) => {
            const di = t2d.get(r.ti); const T = truthHeads[r.ti]; const o = T.occ[0];
            const vv = di === undefined ? null : vmap.get(di);
            const d = di === undefined ? null : v.heads[di];
            return [r.ti, vv?.kind ?? 'unringed', finite(vv?.cents) ? Math.round(vv.cents * 10) / 10 : null, o ? REF(o.t, o.next, T.midi) : null, T.midi, d ? (d.midi ?? null) : null, d ? (d.matchMidi ?? null) : null, r.ok ? 1 : 0, vv?.why ?? null, d ? (d.sure ?? layout[d.page]?.staves?.[d.staff]?.heads?.find((x) => x.x === d.x && x.y === d.y)?.sure ?? null) : null, d ? (d.named ? 1 : 0) : null, d ? (layout[d.page]?.staves?.[d.staff]?.borrowed?.length ?? 0) : null, d ? (d.nameSure === false ? 0 : 1) : null, vv?.source ?? null];
          });
          // counterfactual names: the reader's clef estimate taken as sure, and the true pitch on every matched head
          const asSure = v.heads.map((h) => ({ ...h, midi: h.midi ?? h.matchMidi ?? null }));
          const asTrue = v.heads.map((h, di) => (d2t.has(di) ? { ...h, midi: truthHeads[d2t.get(di)].midi } : { ...h, midi: h.midi ?? h.matchMidi ?? null }));
          for (const [tag, hs] of [['+clefnames', asSure], ['+truenames', asTrue]]) {
            const vm = scanVerdicts({ heads: hs, marks: (v.pairing.marks ?? []).map((m) => ({ ...m, estimated: false })), clicks: v.raw, played: finitePlayed, readings, a4: 440, family: 'strings', octaveShift: v.pairing.octaveShift ?? 0, goodWithin: 5, tuning: TUNING_OF(audio) });
            row.verdicts[route + tag] = list.map((r) => {
              const di = t2d.get(r.ti); const T = truthHeads[r.ti]; const o = T.occ[0];
              const vv = di === undefined ? null : vm.get(di);
              return [r.ti, vv?.kind ?? 'unringed', finite(vv?.cents) ? Math.round(vv.cents * 10) / 10 : null, o ? REF(o.t, o.next, T.midi) : null, T.midi, di === undefined ? null : hs[di].midi, null, r.ok ? 1 : 0, vv?.why ?? null];
            });
          }
        }
        // WAVE 8 STAGE 0 (--gdump <dir>): every sure head of the app route, why it has the colour it has (tools/w8-grey-lib.mjs),
        // beside the app's verdict; the truth's playings (plain times and this variant's) and the SwiftF0 reference of each
        // playing on the PLAIN take (a slow take is the plain one stretched, pitch kept). Counting only.
        if (has('gdump') && route === 'app' && v.raw) {
          const vapp = scanVerdicts({ heads: v.heads, marks: v.pairing.marks, clicks: v.raw, played: finitePlayed, readings, a4: 440, family: 'strings', octaveShift: v.pairing.octaveShift ?? 0, goodWithin: 8, tuning: APPSTAT.tuning });
          const diag = scanDiag({ heads: v.heads, marks: v.pairing.marks, clicks: v.raw, played: finitePlayed, readings, a4: 440, family: 'strings', octaveShift: v.pairing.octaveShift ?? 0, tuning: APPSTAT.tuning, samples: audio.samples, sr: audio.sampleRate, goodWithin: 8 });
          const REF0 = refCentsOf(rec, true);
          const truth0 = S0.heads.filter((h) => pages.includes(h.page));
          const outH = sureIdx.map((ti) => {
            const di = t2d.get(ti); const T = truthHeads[ti]; const T0 = truth0[ti];
            const occ0 = [...T0.occ].sort((a, b) => a.t - b.t); const occ = [...T.occ].sort((a, b) => a.t - b.t);
            const app0 = di === undefined ? null : vapp.get(di); const d = di === undefined ? null : diag.get(di);
            const lr = list.find((r) => r.ti === ti);
            return { ti, midi: T.midi, di: di ?? null, occ0: occ0.map((o) => [Math.round(o.t * 1000), Math.round(o.next * 1000)]), occ: occ.map((o) => [Math.round(o.t * 1000), Math.round(o.next * 1000)]),
              refs: occ0.map((o) => { const r = REF0(o.t, o.next, T.midi); return Number.isFinite(r) ? Math.round(r * 10) / 10 : null; }),
              ok: lr?.ok ? 1 : 0, pp: lr?.pp?.map((x) => [x.ok ? 1 : 0, x.off === null ? null : Math.round(x.off * 1000)]) ?? null,
              app: app0 ? { kind: app0.kind, why: app0.why ?? null, cents: finite(app0.cents) ? Math.round(app0.cents * 10) / 10 : null, src: app0.source ?? null } : null,
              same: (app0?.kind ?? 'unringed') === (d?.kind ?? 'unringed') && (app0?.why ?? null) === (d?.why ?? null) ? 1 : 0, d };
          });
          mkdirSync(flag('gdump'), { recursive: true });
          writeFileSync(join(flag('gdump'), `${rec}-${cond}-${VARIANT}.json`), JSON.stringify({ rec, cond, variant: VARIANT, placed: v.pairing.placed, octaveShift: v.pairing.octaveShift ?? 0, nPlayed: finitePlayed.length, heads: outH }));
        }
        // WAVE 9 PRESSES (--pdump <dir>): everything the count needs, one file per take x page kind: every truth head of this
        // take (sure or not) with its playings, every head the reader found with its names, its times and the pairing's spans.
        if (has('pdump') && route === 'app') {
          mkdirSync(flag('pdump'), { recursive: true });
          const r3 = (x) => (finite(x) ? Math.round(x * 1e6) / 1e6 : null);
          writeFileSync(join(flag('pdump'), `${rec}-${cond}-${VARIANT}.json`), JSON.stringify({ rec, cond, variant: VARIANT, placed: v.pairing.placed,
            passes: v.pairing.passes?.map(({ from, to }) => [from, to]) ?? null, stats: APPSTAT.stats,
            truth: truthHeads.map((h, ti) => (h.mine ? { ti, sure: h.sure ? 1 : 0, midi: h.midi, ev: h.event, small: h.small ? 1 : 0, di: t2d.get(ti) ?? null, occ: [...(h.occ ?? [])].sort((a, b) => a.t - b.t).map((o) => [r3(o.t), r3(o.next), o.ev]) } : null)).filter(Boolean),
            heads: v.heads.map((h, di) => ({ p: h.page, s: h.staff, x: Math.round(h.x), y: Math.round(h.y), m: h.midi ?? null, mm: h.matchMidi ?? null, ti: d2t.get(di) ?? null, t: r3(v.clicks[di]), e: v.est?.[di] ? 1 : 0, ts: v.raw?.[di]?.times?.map((x) => [r3(x.start), x.estimated ? 1 : 0]) ?? null, sp: (v.bridge.spans ?? []).filter((q) => q.headIndex === di).map((q) => [r3(q.start), q.midi ?? null]) })),
          }));
        }
        // SOLID AND DOTTED (the press routes): of the sure heads given a time, how many the route marks solid (not a guess)
        // and whose time is a heard sound's start (the press a ring can be coloured on: note-verdict.js pressSound), and
        // how often each kind is on the right note
        if (v.est) {
          const starts = finitePlayed.map((n) => n.start);
          const sol = { solid: 0, solidOk: 0, dotted: 0, dottedOk: 0, sounded: 0, soundedOk: 0 };
          for (const r of list) {
            if (r.t === null) continue;
            const e = v.est[t2d.get(r.ti)];
            if (e) { sol.dotted++; if (r.ok) sol.dottedOk++; continue; }
            sol.solid++; if (r.ok) sol.solidOk++;
            if (starts.some((t) => Math.abs(t - r.t) < 1e-3)) { sol.sounded++; if (r.ok) sol.soundedOk++; }
          }
          // RINGS (note-verdict.js scanVerdicts, as the page asks it): of the sure heads the pairing ringed and the route
          // gave a time, how many presses land on a sound the ring can be judged on (pressSound not null), and how many
          // of those sounds are the true note (its start from 30 ms before the true start to the next note's start)
          const marksOf = new Map();
          for (const m of v.pairing?.marks ?? []) if (Number.isInteger(m?.headIndex)) (marksOf.get(m.headIndex) ?? marksOf.set(m.headIndex, []).get(m.headIndex)).push(m);
          sol.ringed = 0; sol.judged = 0; sol.judgedOk = 0;
          for (const r of list) {
            const di = t2d.get(r.ti);
            const all = marksOf.get(di);
            if (r.t === null || !all) continue;
            sol.ringed++;
            const at = r.t;
            const paired = all.find((m) => m.note && at >= m.note.start - 1e-3 && at < m.note.end)?.note ?? all[0].note ?? null;
            const press = pressSound({ start: at, estimated: !!v.est[di], ...(finite(v.toward?.[di]) ? { toward: v.toward[di] } : {}) }, finitePlayed, { paired });
            if (!press) continue;
            sol.judged++;
            const h = truthHeads[r.ti];
            if (h.occ.some((o) => press.sound.start >= o.t - EARLY && press.sound.start < o.next)) sol.judgedOk++;
          }
          (row.solid ??= {})[route] = sol;
        }
        // --diff A,B: every sure head that one of two press routes puts on the right note and the other does not, printed
        if (has('diff')) {
          const [A, B] = flag('diff').split(',');
          diffs[route] = { list, v }; // kept beside the row, not in it: the JSON would carry every pairing
          if ((route === B && diffs[A]) || (route === A && diffs[B])) { // whichever of the two runs second (the --press order)
            const a = diffs[A]; const { list, v } = diffs[B]; const sounds = finitePlayed;
            const soundAt = (t) => sounds.findIndex((n) => t >= n.start - 1e-3 && t < n.end);
            for (const [q, r] of list.entries()) {
              const ra = a.list[q];
              if (ra.ok === r.ok) continue;
              const di = t2d.get(r.ti); const h = heads[di]; const T = truthHeads[r.ti];
              log(`  DIFF ${rec} ${cond} head ${di} midi ${h?.midi ?? h?.matchMidi} truth ${T.occ.map((o) => o.t.toFixed(3)).join('/')} | ${A} ${ra.ok ? 'ok' : 'NO'} ${ra.t?.toFixed?.(3)} est ${a.v.est?.[di]} snd ${soundAt(ra.t)} | ${B} ${r.ok ? 'ok' : 'NO'} ${r.t?.toFixed?.(3)} est ${v.est?.[di]} snd ${soundAt(r.t)} ${sounds[soundAt(r.t)]?.midi} [${sounds[soundAt(r.t)]?.start?.toFixed?.(3)}-${sounds[soundAt(r.t)]?.end?.toFixed?.(3)}]`);
            }
          }
        }
        if (route === 'marks') { row.pairCpuMs = globalThis.__pairCpuMs; row.audioSec = audio.samples.length / audio.sampleRate; row.placed = v.pairing.placed; row.why = v.pairing.why ?? null; row.agree = v.pairing.exactAgreement ?? null; row.marksN = v.pairing.marks?.length ?? 0; row.bits = v.pairing.bits ?? null; row.need = v.pairing.need ?? null; row.passes = v.pairing.passes?.map(({ from, to }) => [from, to]) ?? null; }
        if (route !== 'marks') {
          const breakdown = (v2, list2) => {
            // each head in the first thing that failed
            const loss = { ok: 0, 'not found on page': 0, 'take refused': 0, 'no time given': 0, 'wrong pitch read': 0, 'page order wrong': 0, 'landed at the same music elsewhere or late': 0, 'aligned to other music': 0 };
            const order = new Map(); // truth -> its rank among truth as the reader ordered them
            heads.forEach((h, di) => { if (d2t.has(di)) order.set(d2t.get(di), di); });
            for (const r of list2) {
              const ti = r.ti;
              if (r.ok) { loss.ok += 1; continue; }
              if (!t2d.has(ti)) { loss['not found on page'] += 1; continue; }
              if (!v2.pairing.placed) { loss['take refused'] += 1; continue; }
              if (r.t === null) { loss['no time given'] += 1; continue; }
              const d = heads[t2d.get(ti)];
              if ((d.midi ?? d.matchMidi) !== truthHeads[ti].midi) { loss['wrong pitch read'] += 1; continue; }
              const near = [ti - 2, ti - 1, ti + 1, ti + 2].filter((q) => order.has(q) && truthHeads[q] && truthHeads[q].event !== truthHeads[ti].event);
              if (near.some((q) => (q < ti) !== (order.get(q) < order.get(ti)))) { loss['page order wrong'] += 1; continue; }
              if (Math.abs(r.off) <= 1.0) loss['landed at the same music elsewhere or late'] += 1; else loss['aligned to other music'] += 1;
            }
            return loss;
          };
          row.loss[route] = breakdown(v, list);
          if (has('no-off')) continue;
          const vo = runVariant(V.read, truthHeads, finitePlayed, route, audio, { gates: false });
          const offList = scoreClicks((ti) => (t2d.has(ti) ? vo.clicks[t2d.get(ti)] : null));
          row.lossOff[route] = breakdown(vo, offList);
          row.routes[`${route}-off`] = tally(every(offList, vo));
        }
      }
      // counterfactuals: what each repair is worth, on the hybrid route and the old one
      for (const route of has('no-worth') ? [] : flag('worth-routes', 'est-old,est-hybrid').split(',')) {
        const w = {};
        const go = (items, opts = {}, pl = finitePlayed) => {
          const v = runVariant(items, truthHeads, pl, route, audio, opts);
          const by = new Map(); items.forEach((it, i) => { if (it.truth !== null && (!by.has(it.truth) || v.clicks[by.get(it.truth)] === null)) by.set(it.truth, i); });
          const out = tally(scoreClicks((ti) => (by.has(ti) ? v.clicks[by.get(ti)] : null)));
          out.placed = v.pairing.placed ? 100 : 0;
          return out;
        };
        const noChord = finitePlayed.filter((n) => !n.chord);
        const off = { gates: false };
        const un = (items) => unroll(items, truthHeads, R.plan, events);
        w['as read'] = go(V.read);
        if (has('worth-lite')) { w['P: as read'] = w['as read']; w['P: pitches right'] = go(V.pitch); w['P: perfect page'] = go(V.perfect); w['P: perfect page + repeats'] = go(un(V.perfect)); row.worth[route] = w; continue; }
        // ONE REPAIR AT A TIME, everything else as it is
        w['1: refusals off'] = go(V.read, off);
        w['1: second voice out'] = go(V.read, {}, noChord);
        w['1: played notes sorted'] = go(V.read, {}, finitePlayed.slice().sort((x, y) => x.start - y.start || x.midi - y.midi));
        w['1: repeats'] = go(un(V.read));
        w['1: pitches right'] = go(V.pitch);
        w['1: no phantoms'] = go(V.clean);
        w['1: missing added'] = go(V.add);
        // ONE REPAIR TAKEN AWAY from a page with all of them (repeats written out, refusals off)
        w['all'] = go(un(V.perfect), off);
        w['all but repeats'] = go(V.perfect, off);
        w['all but pitches'] = go(un(variantsMisread(V.perfect, t2d, heads)), off);
        w['all but missing heads'] = go(un(V.perfect.filter((it) => t2d.has(it.truth))), off);
        // THE LADDER, cumulative
        w['L1 +repeats'] = w['1: repeats'];
        w['L2 +refusals off'] = go(un(V.read), off);
        w['L3 +second voice out'] = go(un(V.read), off, noChord);
        w['L4 +pitches right'] = go(un(V.pitch), off, noChord);
        w['L5 +no phantoms'] = go(un(V.pitch.filter((it) => it.truth !== null)), off, noChord);
        w['L6 +missing heads (perfect page)'] = go(un(V.perfect), off, noChord);
        // PITCH ERRORS BY KIND (read name vs truth), one kind fixed at a time on the page as read, and put back on the perfect page
        const kindOf = (h, tm) => { const m = h.midi ?? h.matchMidi; if (!finite(m)) return 'unnamed'; const k = m - tm; if (k === 0) return 'ok'; if (k % 12 === 0) return 'octave'; if (Math.abs(k) <= 2) return 'semi/tone'; return 'clef/staff'; };
        const KINDS = ['octave', 'semi/tone', 'clef/staff', 'unnamed'];
        row.pitchKinds = {};
        for (const it of V.read) if (it.truth !== null && truthHeads[it.truth].mine && truthHeads[it.truth].sure) { const k = kindOf(it.head, truthHeads[it.truth].midi); row.pitchKinds[k] = (row.pitchKinds[k] ?? 0) + 1; }
        for (const K of KINDS) {
          w[`1: fix ${K}`] = go(V.read.map((it) => (it.truth !== null && kindOf(it.head, truthHeads[it.truth].midi) === K ? { ...it, head: { ...it.head, midi: truthHeads[it.truth].midi, matchMidi: truthHeads[it.truth].midi } } : it)));
          w[`P: perfect but ${K} misread`] = go(V.perfect.map((it) => { if (!t2d.has(it.truth)) return it; const d = heads[t2d.get(it.truth)]; return kindOf(d, truthHeads[it.truth].midi) === K ? { ...it, head: { ...it.head, midi: d.midi, matchMidi: d.matchMidi } } : it; }));
        }
        // THE SAME LADDER WITH THE PAIRING'S GATES ON (the path pairing itself; '-off' steps above use the old pairing ungated)
        w['P: as read'] = w['as read'];
        w['P: pitches right'] = go(V.pitch);
        w['P: + no phantoms'] = go(V.pitch.filter((it) => it.truth !== null));
        w['P: perfect page'] = go(V.perfect);
        w['P: perfect page + repeats'] = go(un(V.perfect));
        w['P: perfect page, second voice out'] = go(V.perfect, {}, noChord);
        row.worth[route] = w;
      }
      // THE BAR LAYER (BAR_SYNC on), pressed for real
      const bars = has('no-bars') ? null : await pressBars(app.page, layout, finitePlayed);
      row.barSaid = bars?.said ?? null;
      const barTime = (ti, fine) => {
        if (!bars) return null;
        const [x, y] = read.placed[ti];
        const h = truthHeads[ti];
        const bi = barAtPoint(bars.bars, h.p, x, y);
        if (bi < 0) return null;
        const bar = bars.bars[bi];
        if (!fine) return bar.time;
        const next = bars.bars[bi + 1];
        if (bar.time === null) return null;
        if (!next || next.time === null || next.time < bar.time) return bar.time;
        const a = (x - bar.left) / Math.max(1e-6, bar.right - bar.left);
        return bar.time + a * (next.time - bar.time);
      };
      // the bar box as a control of its own: one press a box, right = inside the first printed column of that box
      const firsts = [];
      if (bars) for (const bar of bars.bars) {
        const inside = mineIdx.filter((ti) => truthHeads[ti].p === bar.page && read.placed[ti][0] >= bar.left && read.placed[ti][0] <= bar.right && barAtPoint(bars.bars, bar.page, read.placed[ti][0], read.placed[ti][1]) === bar.index);
        if (!inside.length) continue;
        const ti = inside.reduce((m, q) => (read.placed[q][0] < read.placed[m][0] ? q : m));
        if (truthHeads[ti].sure) firsts.push({ t: bar.time, ...landing(truthHeads[ti], bar.time) });
      }
      row.barStart = { ...tally(firsts), w1000: 100 * firsts.filter((r) => r.off !== null && Math.abs(r.off) <= 1).length / (firsts.length || 1) };
      // other movements printed on the same pages: a head of music nobody played that still gets a time
      const others = truthHeads.map((h, i) => i).filter((i) => !truthHeads[i].mine && t2d.has(i));
      row.others = { n: others.length, timed: base['est-hybrid'] ? others.filter((i) => base['est-hybrid'].clicks[t2d.get(i)] !== null).length : null };
      row.routes.bar = tally(scoreClicks((ti) => barTime(ti, false)));
      row.routes['bar-x'] = tally(scoreClicks((ti) => barTime(ti, true)));

      // BLANK SPACE: between two printed columns of one system, half way. Right = inside the left note.
      const blanks = [];
      const cols = [];
      for (const ti of sureIdx) { const c = cols[cols.length - 1]; if (c && c.ev === truthHeads[ti].event) continue; cols.push({ ev: truthHeads[ti].event, ti, sys: truthHeads[ti].system }); }
      for (let k = 0; k + 1 < cols.length; k++) {
        const a = cols[k]; const b = cols[k + 1];
        if (a.sys !== b.sys || b.ev !== a.ev + 1) continue;
        if (read.placed[b.ti][0] - read.placed[a.ti][0] < 2.2 * read.placed[a.ti][2]) continue;
        blanks.push({ a: a.ti, x: (read.placed[a.ti][0] + read.placed[b.ti][0]) / 2 });
      }
      const blank = (clickAt) => { const l = blanks.map((bl) => { const t = clickAt(bl); return { t, ...landing(truthHeads[bl.a], t) }; }); return tally(l); };
      row.blank = {
        n: blanks.length,
        bar: blank((bl) => { if (!bars) return null; const bi = barAtPoint(bars.bars, truthHeads[bl.a].p, bl.x, read.placed[bl.a][1]); return bi < 0 ? null : bars.bars[bi].time; }),
        // the nearest detected head at or before x in the same system, hybrid time
        'head-to-the-left': !base['est-hybrid'] ? null : blank((bl) => {
          const [, y] = read.placed[bl.a];
          let best = null;
          heads.forEach((d, di) => { if (d.page !== truthHeads[bl.a].p || d.x > bl.x || Math.abs(d.y - y) > 8 * read.placed[bl.a][3]) return; if (best === null || d.x > heads[best].x) best = di; });
          return best === null ? null : base['est-hybrid'].clicks[best];
        }),
      };
      results.push({ ...row });
      if (has('look')) {
        const dir = flag('look'); mkdirSync(dir, { recursive: true });
        const clicks = base['est-hybrid'].clicks;
        for (let p = 0; p < layout.length; p++) {
          const marks = truthHeads.map((h, ti) => ({ h, ti })).filter(({ h }) => h.p === p && h.mine).map(({ h, ti }) => {
            const [x, y, dx] = read.placed[ti]; const f = t2d.has(ti);
            const l = f ? landing(h, clicks[t2d.get(ti)]) : { ok: false };
            return { x, y, r: dx, c: !h.sure ? '#888' : !f ? '#e00' : l.ok ? '#0a0' : clicks[t2d.get(ti)] === null ? '#a0f' : '#f80' };
          });
          const ghosts = heads.map((h, di) => ({ h, di })).filter(({ h, di }) => h.page === p && !d2t.has(di)).map(({ h }) => ({ x: h.x, y: h.y }));
          const png = await app.page.evaluate(async ({ src, marks, ghosts }) => {
            const im = new Image(); im.src = src; await im.decode();
            const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
            const g = c.getContext('2d'); g.drawImage(im, 0, 0);
            for (const m of marks) { g.strokeStyle = m.c; g.lineWidth = 2.5; g.beginPath(); g.ellipse(m.x * c.width, m.y * c.height, m.r * c.width * 0.9, m.r * c.width * 0.7, 0, 0, 7); g.stroke(); }
            g.strokeStyle = '#06f'; g.lineWidth = 2;
            for (const b of ghosts) g.strokeRect(b.x * c.width - 7, b.y * c.height - 7, 14, 14);
            return c.toDataURL('image/png');
          }, { src: read.pngs[p], marks, ghosts });
          writeFileSync(join(dir, `${rec}-${cond}-p${p + 1}.png`), Buffer.from(png.split(',')[1], 'base64'));
        }
      }
      const r1 = row.routes;
      if (R.split === 'heldout') log(`${rec} heldout ${cond} done`); else log(`${rec} ${R.split.padEnd(7)} ${cond.padEnd(10)} heads ${row.heads} found ${row.found} pitch ${row.pitchOk}/${row.matchOk} phantom ${row.phantoms} placed ${row.placed}${row.why ? ` (${row.why})` : ''} agree ${row.agree?.toFixed?.(2)} | right: ${Object.entries(r1).map(([k, v]) => `${k} ${v.right.toFixed(1)}`).join(' ')}`);
    }

    // --- the imported MusicXML, which reads no page: the printed score itself, repeats unrolled as notated
    if (!has('xml')) continue; // compare: notation is measured elsewhere
    const list = S.heads.map((h, i) => ({ h, i })).filter(({ h }) => mine.has(h.mv) && h.midiOk);
    const items = list.map(({ h, i }) => ({ head: h, truth: i }));
    const un = unroll(items, S.heads, R.plan, events);
    const lastBeat = {}; let off = 0; let prevBeat = -1; const score = [];
    for (const it of un) {
      const b = it.head.beat;
      const key = it.head.mv;
      if (lastBeat.mv !== undefined && (lastBeat.mv !== key || lastBeat.copy !== it.copy || b < prevBeat - 1e-6)) off = score[score.length - 1].onsetBeats + 1 - b;
      else if (lastBeat.mv === undefined) off = -b;
      score.push({ id: `n${it.truth}`, truth: it.truth, pass: it.copy, midi: it.head.midi, onsetBeats: b + off, durBeats: 0.25 });
      lastBeat.mv = key; lastBeat.copy = it.copy; prevBeat = b;
    }
    for (const [name, pl] of [['xml', finitePlayed], ['xml-nochord', finitePlayed.filter((n) => !n.chord)]]) {
      const aligned = alignScore(pl, score, {});
      const rowX = { rec, split: R.split, cond: name, mv: R.movement.join('+'), routes: {} };
      for (const al of ['old', 'hybrid']) {
        const clicks = clicksFromAlignment(aligned.attempts, al === 'hybrid' ? { aligner: 'hybrid', audio } : undefined);
        const idx = list.filter(({ h }) => h.sure).map(({ i }) => i);
        // what score-view.js does: an estimate or pin seeks to its time; otherwise the attempt's own played note
        const t = (i) => {
          const c = clicks.get(`n${i}`);
          if (c?.estimated) return c.start;
          const at = aligned.latest.get(`n${i}`);
          return at?.played ? at.played.start : (c?.start ?? null);
        };
        rowX.routes[`est-${al}`] = tally(idx.map((i) => { const v = t(i); return { t: v, ...landing(S.heads[i], v) }; }));
        rowX.routes[`map-${al}`] = tally(idx.map((i) => { const v = clicks.get(`n${i}`)?.start ?? null; return { t: v, ...landing(S.heads[i], v) }; }));
      }
      rowX.sure = list.filter(({ h }) => h.sure).length;
      results.push(rowX);
      if (R.split !== 'heldout') log(`${rec} ${R.split.padEnd(7)} ${name.padEnd(10)} right: old ${rowX.routes['est-old'].right.toFixed(1)} hybrid ${rowX.routes['est-hybrid'].right.toFixed(1)} | click map alone old ${rowX.routes['map-old'].right.toFixed(1)} hybrid ${rowX.routes['map-hybrid'].right.toFixed(1)}`);
    }
  }
} finally { await app.close(); rmSync(join(tmpdir(), `e2e-click-vite-${process.pid}`), { recursive: true, force: true }); }

if (has('json')) writeFileSync(flag('json'), JSON.stringify(results));
// --- print -----------------------------------------------------------------
const pool = (rows, get) => { // weighted by sure heads
  let n = 0; const s = {};
  for (const r of rows) { const v = get(r); if (!v) continue; const w = r.sure; n += w; for (const k of Object.keys(v)) if (k !== 'n') s[k] = (s[k] ?? 0) + v[k] * w; }
  for (const k of Object.keys(s)) s[k] /= n;
  return { n, ...s };
};
const sum2 = (rows, k) => rows.reduce((n, r) => n + r.others[k], 0);
const f = (x) => (finite(x) ? x.toFixed(1).padStart(6) : '     -');
for (const split of ['design', 'heldout']) {
  const mineRows = results.filter((r) => r.split === split);
  if (!mineRows.length) continue;
  log(`\n=== ${split.toUpperCase()} (${new Set(mineRows.map((r) => r.rec)).size} movements) ===`);
  for (const cond of [...CONDS, 'xml', 'xml-nochord']) {
    const rows = mineRows.filter((r) => r.cond === cond);
    if (!rows.length) continue;
    const sum = (k) => rows.reduce((n, r) => n + (r[k] ?? 0), 0);
    log(`\n${cond}: ${sum('sure')} sure heads${rows[0].heads ? ` of ${sum('heads')} printed; found ${f(100 * sum('found') / sum('heads'))}%, pitch named right ${f(100 * sum('pitchOk') / sum('heads'))}%, right by the clef alone or better ${f(100 * sum('matchOk') / sum('heads'))}%, phantom ${sum('phantoms')}; takes placed ${rows.filter((r) => r.placed).length} of ${rows.length}` : ''}`);
    log('  route          tappable  right note   within100   within250   all sounds  both times');
    for (const route of Object.keys(rows[0].routes)) {
      const p = pool(rows, (r) => r.routes[route]);
      log(`  ${route.padEnd(14)} ${f(p.tappable)}     ${f(p.right)}      ${f(p.w100)}      ${f(p.w250)}${route.startsWith('bar') || cond.startsWith('xml') ? '' : `      ${f((100 * p.soundsOk) / p.sounds)}      ${f((100 * p.twiceOk) / p.twice)}`}`);
    }
    if (rows[0].ms && Object.keys(rows[0].ms).length) {
      for (const route of Object.keys(rows[0].ms)) {
        const ms = rows.map((r) => r.ms[route]).sort((a, b) => a - b);
        log(`  ${route.padEnd(14)} takes given a time ${rows.filter((r) => r.accepted[route]).length} of ${rows.length}; ms per take median ${ms[ms.length >> 1].toFixed(0)}, max ${ms[ms.length - 1].toFixed(0)} (shared evidence, busy machine: not a speed figure); backward steps ${rows.reduce((n, r) => n + r.back[route], 0)}`);
      }
    }
    if (rows[0].solid) {
      for (const route of Object.keys(rows[0].solid)) {
        const t = {}; for (const r of rows) for (const [k, x] of Object.entries(r.solid?.[route] ?? {})) t[k] = (t[k] ?? 0) + x;
        log(`  ${route.padEnd(14)} rings ${t.ringed} judged ${t.judged} (${f(100 * t.judged / (t.ringed || 1)).trim()}%), on the true note ${f(100 * t.judgedOk / (t.judged || 1)).trim()}%`);
        log(`  ${route.padEnd(14)} solid ${t.solid} right ${f(100 * t.solidOk / (t.solid || 1)).trim()}% (on a heard start ${t.sounded}, right ${f(100 * t.soundedOk / (t.sounded || 1)).trim()}%) | dotted ${t.dotted} right ${f(100 * t.dottedOk / (t.dotted || 1)).trim()}%`);
      }
    }
    if (rows[0].back) log(`  backward steps: ${Object.keys(rows[0].back).map((k) => `${k} ${rows.reduce((n, r) => n + r.back[k], 0)}`).join(' | ')}`);
    if (rows[0].barStart) { const b = pool(rows, (r) => r.barStart); log(`  bar box, as a control of its own (${rows.reduce((n, r) => n + r.barStart.n, 0)} boxes): right first note ${f(b.right)}  within 250 ms ${f(b.w250)}  within 1 s ${f(b.w1000)}`); }
    if (rows[0].others) log(`  heads of OTHER movements on these pages: ${sum2(rows, 'n')} found, ${sum2(rows, 'timed')} given a time`);
    if (rows[0].blank) { const b = pool(rows, (r) => r.blank.bar); const h = pool(rows, (r) => r.blank['head-to-the-left']); log(`  blank space  (${rows.reduce((n, r) => n + r.blank.n, 0)} taps): bar box right ${f(b.right)}   nearest head to the left, hybrid ${f(h.right)}`); }
    if (rows[0].loss && rows[0].loss['est-old']) {
      for (const route of ['est-old', 'est-hybrid']) {
        for (const which of ['', ', refusals off']) {
        const t = {}; for (const r of rows) for (const [k, v] of Object.entries((which ? r.lossOff : r.loss)?.[route] ?? {})) t[k] = (t[k] ?? 0) + v;
        const all = Object.values(t).reduce((a, b) => a + b, 0);
        log(`  losses ${route}${which}: ${Object.entries(t).filter(([k]) => k !== 'ok').map(([k, v]) => `${k} ${f(100 * v / all).trim()}%`).join(' | ')}`);
        }
      }
      if (Object.keys(rows[0].worth).length) for (const route of Object.keys(rows[0].worth)) {
        log(`  what each repair is worth, share on the right note, ${route}: ${Object.keys(rows[0].worth[route]).map((k) => `${k} ${f(pool(rows, (r) => r.worth[route][k]).right).trim()} (${rows.filter((r) => r.worth[route][k].placed).length}/${rows.length} placed)`).join(' | ')}`);
      }
    }
  }
}
if (has('json')) writeFileSync(flag('json'), JSON.stringify(results, null, 1));
process.exit(0);
