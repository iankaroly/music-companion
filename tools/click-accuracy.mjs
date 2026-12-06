// CLICK ACCURACY on REAL recordings — the measure the whole sync effort is for.
//
//   npm run sync:click -- --set design --quick           first 90 s of Suite 3
//   npm run sync:click -- --set heldout                   all of Suite 4, full length
//   npm run sync:click -- --set all --controls            + oracle and null controls
//   npm run sync:click -- --only 2298 --stretch 0.5       one recording, played at half speed
//   options: --set design|heldout|all   --quick   --only <id>   --stretch <f>   --out <dir>
//            --set design|heldout|flute|hard|all (comma list ok: heldout,flute)   --group <name>   --instrument cello|violin|flute
//            --features-out <file.csv>   one row per score note: label-free run-time features + the outcome columns (see click-features.mjs)
//            --profile auto|strings|winds|brass|voice|keys   (auto = the family src/analysis/instruments.js lists the instrument under)
//            --controls (oracle + shifted-audio null + wrong-recording null)
//            --null shift|wrong (run ONLY that null as the main measurement)
//            --workers N   --nearmiss 0|1 (default 1, the scanned-page route)   --a4 <hz>
//            --data <dir>  --leakcheck   --no-png   --allow-partial
//            --readings-cache <dir>  replay cached Analyzer readings (a segmenter/aligner change in seconds)
//
// THE QUESTION: a user uploads a score, plays a recording, taps a note, and the
// audio jumps. For EVERY score note: how far is the time the app jumps to from
// the true start of that note in the recording?
//
// DATA: MusicNet (CC-BY 4.0) solo cello. DESIGN = Bach Suite 3 (2217-2222),
// HELD-OUT = Suite 4 (2293-2298). Tune and diagnose on DESIGN only.
//
// THE SCORE is the label list WITHOUT its times: midi pitch, start_beat (order and
// position) and end_beat (length), sorted by (beat, pitch). The times are read
// in ONE place, `readTruth`, and are used in ONE place, `compare`. `predict`
// (the whole analysis path) is handed samples + that time-free score and nothing
// else. `--leakcheck` proves it: it replaces every label time with random
// numbers and demands byte-identical click times.
//
// HOW A CLICK TIME IS COMPUTED (the same functions the app runs):
//   1. Analyzer(sr, { dual: true, hopSize: 512 }) + NoteSegmenter({ a4, ...segmentation() })
//      fed 512-sample chunks, exactly beginCapture in src/main.js.
//   2. alignScore(heard, score, { nearMiss }) (src/analysis/align-score.js) pairs
//      each score note with the heard note it was played as (or none).
//   3. The pairing is turned into marks the way scan-view.js:alignByPitch does,
//      and src/analysis/scan-sync.js:syncTake joins it to time; the click time is
//      bridge.timeOf(head).start - what the app seeks to.
//   4. The app returns NULL for a note with no sound of its own (rule 3 in
//      scan-sync.js). The goal needs EVERY note clickable, so a note with no
//      sound gets `interpolate`: linear in score beats between the nearest heard
//      notes either side (outside them, the local seconds-per-beat). That
//      function lives HERE, in the harness; it is not shipped in the app.
//      That is now the shipped src/analysis/scan-sync.js:clickTimesOf (robust
//      beat-line fit; a heard time that disagrees with its neighbours' line is
//      demoted to an estimate too), wired into the MusicXML notation view only.
//      `--estimate off` restores the old linear interpolation for a before/after;
//      `--axis index` fits against reading order instead of beats.
//
// LIMITS: MusicNet labels were made by aligning a score to the audio and
// checked by musicians (estimated 4% error). Never read a result tighter than
// +/-50 ms as real, and look at disputed notes before blaming the app.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, realpathSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { isMainThread } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { Analyzer } from '../src/audio/analyzer.js';
import { NoteSegmenter } from '../src/analysis/notes.js';
import { segmentation, setInstrument, instrument, instrumentById, INSTRUMENTS } from '../src/analysis/instruments.js';
import { heardTracks, featuresFor, featureColumns, toCsv } from './click-features.mjs';
import { alignScore } from '../src/analysis/align-score.js';
import { syncTake, clickTimesOf } from '../src/analysis/scan-sync.js';
import { timeStretch } from '../src/audio/stretch.js';
import { hybridClicks } from '../src/analysis/gap-path.js';
import { tuning as ownRiseTuning, broadTuning } from '../src/audio/own-rise.js';

// Imported (tools/free-bench.mjs, tools/bench-data/*) this file runs nothing and reads no flags: every option
// below is its default. Run as a script it behaves exactly as before.
const IS_CLI = isMainThread && Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
const argv = IS_CLI ? process.argv.slice(2) : [];
const has = (n) => argv.includes(`--${n}`);
const flag = (n, d) => (has(n) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const DATA = flag('data', join(homedir(), 'data/musicnet-cello/musicnet'));
const DATA_OTHER = flag('data-other', join(homedir(), 'data/musicnet-other/musicnet'));
// ---------------------------------------------------------------------------
// THE RECORDINGS, with the splits the anti-overfitting rules fix. Never mix them:
//   DESIGN   (split design):  cello 2217-2222, violin 2241 2244. Tune, fit and train on these ONLY.
//   HELD-OUT (split heldout): cello 2293-2298, violin 2289 2186 2191, and the two FLUTE recordings
//            2202 2203 (no flute exists in the design set: a pure unseen-instrument test).
//   HARD     (split hard):    accompanied cello with piano 2113 2114 2521 2522 2523 2586, never tuned on.
// Each recording is scored for its TARGET instrument only: `code` is the MusicNet instrument code and
// the label rows of every other instrument (the piano, the viola and cello lines inside 2241/2186) are
// dropped from the SCORE and from the truth. The audio still holds them, which is the point.
// Not available (the archive never delivered them): 2112 2204 2242 2243 2288 2659.
// ---------------------------------------------------------------------------
export const REC = {};
function addRecs(ids, spec) { for (const id of ids) REC[id] = { id, ...spec }; }
addRecs([2217, 2218, 2219, 2220, 2221, 2222], { instrument: 'cello', code: '43', root: DATA, split: 'design', group: 'cello_design' });
addRecs([2241, 2244], { instrument: 'violin', code: '41', root: DATA_OTHER, split: 'design', group: 'violin_design' });
addRecs([2293, 2294, 2295, 2296, 2297, 2298], { instrument: 'cello', code: '43', root: DATA, split: 'heldout', group: 'cello_heldout' });
addRecs([2289, 2186, 2191], { instrument: 'violin', code: '41', root: DATA_OTHER, split: 'heldout', group: 'violin_heldout' });
addRecs([2202, 2203], { instrument: 'flute', code: '74', root: DATA_OTHER, split: 'heldout', group: 'flute_heldout' });
addRecs([2113, 2114, 2521, 2522, 2523, 2586], { instrument: 'cello', code: '43', root: DATA_OTHER, split: 'hard', group: 'cello_accompanied' });
const SETS = {
  design: Object.values(REC).filter((r) => r.split === 'design').map((r) => r.id),
  heldout: Object.values(REC).filter((r) => r.split === 'heldout' && r.instrument !== 'flute').map((r) => r.id),
  flute: Object.values(REC).filter((r) => r.instrument === 'flute').map((r) => r.id),
  hard: Object.values(REC).filter((r) => r.split === 'hard').map((r) => r.id),
};
SETS.all = [...SETS.design, ...SETS.heldout, ...SETS.flute, ...SETS.hard];
const GROUP_ORDER = ['cello_design', 'violin_design', 'cello_heldout', 'violin_heldout', 'flute_heldout', 'cello_accompanied'];
// The profile the APP selects for an instrument: the family src/analysis/instruments.js lists the
// instrument under (its `examples`), applied by setInstrument() exactly as the settings control does.
// Nothing here is tuned; --profile <id> exists only to see what a different pick would have done.
export function profileFor(instrumentName) {
  const forced = flag('profile', 'auto');
  if (forced !== 'auto') return instrumentById(forced).id;
  // A manifest may name the family itself ('voice', 'winds'): no example word says 'voice', and a singer must get the voice profile.
  const fam = INSTRUMENTS.find((f) => f.id === instrumentName || f.examples.split(/[,\s]+/).includes(instrumentName));
  return (fam ?? instrumentById(undefined)).id;
}
const QUICK = has('quick');
let FEATURES = has('features-out') || has('features'); // workers get --features from main when --features-out is given
const QUICK_SECONDS = 90;
const STRETCH = Number(flag('stretch', 1));
const NEARMISS = flag('nearmiss', '1') !== '0';
const A4 = Number(flag('a4', 440));
const AXIS = flag('axis', 'beat'); // 'beat' | 'index': what the estimate is fitted against
const ESTIMATE = flag('estimate', 'on') !== 'off'; // off = the old harness-side linear interpolation, for before/after
const NULLMODE = flag('null', null); // 'shift' | 'wrong' | null
const LABEL_SR = 44100;
// --ownrise off | '{"depth":0.3,...}': switch the own-pitch lookback off, or move its
// thresholds, for A/B runs and the sensitivity sweep. Default: as shipped.
const OWNRISE = flag('ownrise', null);
const CLICKOPTS = flag('clickopts', null) ? JSON.parse(flag('clickopts')) : null;
// --degrade 14,8,14: the score the app is handed is WRONG the way a read page is:
// 14% of its notes missing, 8% named a semitone or a tone off, and 14% as many
// extra heads that were never played, all seeded so before and after see the
// same score. Only the notes that exist in the recording are scored.
const DEGRADE = flag('degrade', null);
const OWNRISE_ON = OWNRISE !== 'off';
// LEVEL AND SCORE ROBUSTNESS (round 3, R4). --gain <dB>: the recording played that many dB quieter/louder
// (a quiet phone, a far microphone). --noise <rms>: seeded room noise (gaussian rms, e.g. 0.002 = -54 dBFS)
// added AFTER the gain. --silence: the recording replaced by digital silence of the same length.
// --noiseonly: the recording replaced by the room noise alone. --scoreshift <k>: every score pitch moved k
// semitones (a part in the wrong transposition / octave); only the notes in the recording are scored.
const GAIN_DB = Number(flag('gain', 0));
const NOISE_RMS = Number(flag('noise', 0));
const SILENCE = has('silence');
const NOISEONLY = has('noiseonly');
const SCORESHIFT = Number(flag('scoreshift', 0));
// --aligner old|hybrid: hybrid = the segmenter/pairing result kept where confident, every gap between those anchors
// solved by a frame-level path (src/analysis/gap-path.js). --hybridopts '{"onset":8}' moves its numbers.
const ALIGNER = flag('aligner', 'old');
const HYBRIDOPTS = flag('hybridopts', null) ? JSON.parse(flag('hybridopts')) : {};
const OFFSET_ON = flag('offset', 'on') !== 'off'; // --offset off: the aligner without its global pitch-offset estimate
// --broadrise off | '{"range":8,...}': switch the pitch-free broadband cue off, or move its numbers.
const BROADRISE = flag('broadrise', null);
const BROADRISE_ON = BROADRISE !== 'off';
if (BROADRISE && BROADRISE !== 'off') Object.assign(broadTuning, JSON.parse(BROADRISE));
if (OWNRISE && OWNRISE !== 'off') Object.assign(ownRiseTuning, JSON.parse(OWNRISE));
const log = (...a) => console.log(...a);

// ---------------------------------------------------------------------------
// files
// ---------------------------------------------------------------------------
export function paths(id) {
  const root = REC[id]?.root ?? DATA;
  const split = existsSync(join(root, `train_labels/${id}.csv`)) ? 'train' : 'test';
  return { wav: join(root, `${split}_data/${id}.wav`), csv: join(root, `${split}_labels/${id}.csv`) };
}

// RIFF reader: PCM 16/24/32 and float32, any channel count (mixed down).
export function readWav(path) {
  const buf = readFileSync(path);
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error(`${path}: not a RIFF file`);
  let p = 12;
  let fmt = null;
  while (p + 8 <= buf.length) {
    const tag = buf.toString('ascii', p, p + 4);
    let size = buf.readUInt32LE(p + 4);
    if (tag === 'fmt ') {
      fmt = { format: buf.readUInt16LE(p + 8), channels: buf.readUInt16LE(p + 10), sr: buf.readUInt32LE(p + 12), bits: buf.readUInt16LE(p + 22) };
    } else if (tag === 'data') {
      if (!fmt) throw new Error('data before fmt');
      if (size > buf.length - p - 8 + 1) throw new Error(`${path}: truncated (data chunk says ${size} bytes, file has ${buf.length - p - 8}); still downloading?`);
      const bytes = fmt.bits / 8;
      const frames = Math.floor(size / (bytes * fmt.channels));
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < fmt.channels; c++) {
          const o = p + 8 + (i * fmt.channels + c) * bytes;
          if (fmt.format === 3) s += buf.readFloatLE(o);
          else if (fmt.bits === 16) s += buf.readInt16LE(o) / 32768;
          else if (fmt.bits === 24) s += buf.readIntLE(o, 3) / 8388608;
          else s += buf.readInt32LE(o) / 2147483648;
        }
        out[i] = s / fmt.channels;
      }
      return { samples: out, sr: fmt.sr };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error(`${path}: no data chunk`);
}

export function parseCsv(path) {
  const lines = readFileSync(path, 'utf8').trim().split('\n');
  const head = lines[0].split(',');
  return lines.slice(1).map((l) => {
    const c = l.split(',');
    return Object.fromEntries(head.map((h, i) => [h, c[i]]));
  });
}

// ---------------------------------------------------------------------------
// the TWO label readers. The only two places a label is read.
// ---------------------------------------------------------------------------
// The score: NO TIMES. Whitelisted fields only; `row` is the label row index, an
// opaque handle that `compare` uses to find the truth and `predict` never reads.
export function readScore(rows, count) {
  const notes = rows.slice(0, count ?? rows.length).map((r, row) => ({
    row,
    midi: Number(r.note),
    onsetBeats: Number(r.start_beat),
    durBeats: Number(r.end_beat),
  }));
  notes.sort((a, b) => a.onsetBeats - b.onsetBeats || a.midi - b.midi || a.row - b.row);
  return notes.map((n, i) => ({ id: i, row: n.row, midi: n.midi, onsetBeats: n.onsetBeats, durBeats: n.durBeats }));
}
// The truth: times in seconds, by label row. Used by `compare` and the oracle only.
export function readTruth(rows) {
  return rows.map((r) => ({ start: Number(r.start_time) / LABEL_SR, end: Number(r.end_time) / LABEL_SR, midi: Number(r.note) }));
}
// How many score notes an excerpt of `seconds` holds. This is "which part of the
// piece the user gives the app", the same as handing it the excerpt's own score.
function excerptCount(rows, seconds) {
  let n = 0;
  while (n < rows.length && Number(rows[n].start_time) / LABEL_SR < seconds - 0.5) n++;
  return n;
}

function degradeScore(score) {
  const [missed, misnamed, extra] = DEGRADE.split(',').map((x) => Number(x) / 100);
  let seed = 20260101;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  const out = [];
  for (const n of score) {
    if (rnd() < missed) continue;
    let midi = n.midi;
    if (rnd() < misnamed) midi += (rnd() < 0.5 ? -1 : 1) * (rnd() < 0.5 ? 1 : 2);
    out.push({ row: n.row, midi, onsetBeats: n.onsetBeats, durBeats: n.durBeats });
    if (rnd() < extra) out.push({ row: -1, midi: n.midi + (rnd() < 0.5 ? -1 : 1) * (2 + Math.floor(rnd() * 6)), onsetBeats: n.onsetBeats + n.durBeats / 2, durBeats: n.durBeats / 2 });
  }
  out.sort((a, b) => a.onsetBeats - b.onsetBeats || a.midi - b.midi || a.row - b.row);
  return out.map((n, i) => ({ id: i, ...n }));
}

// ---------------------------------------------------------------------------
// predict: samples + time-free score -> click time for every score note.
// This function and everything it calls must never see a label time.
// ---------------------------------------------------------------------------
// --readings-cache <dir>: the Analyzer's readings are the slow half and do not depend on the
// segmenter or the aligner, so a change to either can be measured in seconds by replaying them.
// Keyed by recording id, length and sample rate; only used for the real, unstretched, unshifted audio.
// IT DOES NOT KNOW IF THE ANALYZER CHANGED: delete the directory after touching src/audio/*.
// Replaying a cache reproduced the uncached run exactly (2220, notes + summary identical).
let CACHE_ID = null;
function hear(samples, sr) {
  // --heard-cache <dir>: cache the SEGMENTED notes of a live run (own-pitch lookback ON, identical to an
  // uncached run). Valid for any change downstream of the segmenter (aligner, scan-sync); delete it after
  // touching src/audio/* or src/analysis/notes.js.
  const hdir = flag('heard-cache', null);
  const hfile = hdir && CACHE_ID ? join(hdir, `heard-${CACHE_ID}-${samples.length}-${sr}${FEATURES ? '-f' : ''}.json`) : null;
  if (hfile && existsSync(hfile)) return JSON.parse(readFileSync(hfile, 'utf8'));
  const heardOut = hearLive(samples, sr);
  if (hfile) { mkdirSync(hdir, { recursive: true }); writeFileSync(hfile, JSON.stringify(heardOut)); }
  return heardOut;
}
export function hearLive(samples, sr, a4 = A4) {
  const dir = flag('readings-cache', null);
  const cacheFile = dir && CACHE_ID ? join(dir, `${CACHE_ID}-${samples.length}-${sr}.json`) : null;
  const segmenter = new NoteSegmenter({ a4, ownRise: OWNRISE_ON, broadRise: BROADRISE_ON, ...segmentation() });
  const heard = [];
  let readings = null;
  let live = false;
  if (cacheFile && existsSync(cacheFile)) readings = JSON.parse(readFileSync(cacheFile, 'utf8'));
  else {
    const analyzer = new Analyzer(sr, { dual: true, hopSize: 512 });
    readings = [];
    for (let at = 0; at < samples.length; at += 512) {
      for (const reading of analyzer.push(samples.subarray(at, Math.min(samples.length, at + 512)))) {
        readings.push(reading);
        // LIVE, as beginCapture does: a reading's lazy `ownRise` looks into the analyzer's
        // sample history as it is AT THAT MOMENT, so the segmenter must see the reading
        // before the analyzer moves on. Feeding the segmenter after the whole run found
        // the history already overwritten and the own-pitch lookback silently did nothing.
        for (const n of segmenter.push(reading)) heard.push(n);
      }
    }
    live = true;
    if (cacheFile) { mkdirSync(dir, { recursive: true }); writeFileSync(cacheFile, JSON.stringify(readings)); }
  }
  // A cache REPLAY has no sample history: the own-pitch lookback is off in it (numbers differ from a live run).
  if (!live) for (const reading of readings) for (const n of segmenter.push(reading)) heard.push(n);
  for (const n of segmenter.flush()) heard.push(n);
  const kept = heard.filter((n) => Number.isFinite(n?.midi));
  // FEATURES ONLY: what the readings under each heard note looked like (pitch confidence, level, onset
  // sharpness). Extra property `trk`; nothing downstream of the segmenter reads it.
  if (FEATURES) heardTracks(readings, kept).forEach((t, k) => { kept[k].trk = t; });
  return kept;
}

// The app's join, with the pairing built the way scan-view.js:alignByPitch builds it.
export function appClicks(played, score) {
  const heads = score.map((n, i) => ({ page: 0, x: i, y: 0, midi: n.midi }));
  const window = heads.map((head, id) => ({ ...head, id }));
  if (window.length < 2 || played.length < 2) return { direct: score.map(() => null), pairedNote: score.map(() => null), pairIdx: score.map(() => null), verdict: score.map(() => null), bridge: null, heads };
  const { attempts, offset } = alignScore(played, window, { nearMiss: NEARMISS, estimateOffset: OFFSET_ON });
  const seen = new Set();
  const marks = [];
  for (const attempt of attempts) {
    if (!attempt?.played || !attempt.score) continue;
    const at = played.indexOf(attempt.played);
    if (at < 0 || seen.has(at)) continue;
    seen.add(at);
    marks.push({ ...heads[attempt.score.id], note: attempt.played, index: at, headIndex: attempt.score.id, verdict: attempt.verdict });
  }
  marks.sort((a, b) => a.index - b.index);
  const bridge = syncTake({ heads, played, pairing: { placed: true, marks } });
  const pairIdx = heads.map(() => null);
  const verdict = heads.map(() => null);
  for (const m of marks) { pairIdx[m.headIndex] = m.index; verdict[m.headIndex] = m.verdict; }
  return {
    direct: heads.map((h) => bridge.timeOf(h)?.start ?? null),
    pairedNote: heads.map((h) => bridge.timesOf(h)[0]?.played ?? null),
    pairIdx, verdict,
    bridge, heads, offset: offset ?? 0,
  };
}

// What the app clicks to: src/analysis/scan-sync.js:clickTimesOf, the SHIPPED
// function (the notation view uses it). `--estimate off` is the old harness-side
// linear interpolation, kept only so before/after can be run from one tree.
export function clicksFor(score, direct, bridge, heads, options) {
  const positions = score.map((n, i) => (AXIS === 'index' ? i : n.onsetBeats));
  // --clickopts '{"trust":"all","chords":false}' reproduces the pre-round-2 click rules from the same tree.
  if (ESTIMATE && bridge) return clickTimesOf({ bridge, heads, positions, options: { ...(CLICKOPTS ?? {}), ...(options ?? {}) } });
  return legacyInterpolate(score, direct).map((t, i) => ({ start: t, estimated: direct[i] === null }));
}

// The pre-change harness interpolation (linear in score beats between the nearest heard notes).
function legacyInterpolate(score, direct) {
  const anchors = [];
  for (let i = 0; i < score.length; i++) if (direct[i] !== null) anchors.push({ b: score[i].onsetBeats, t: direct[i] });
  if (!anchors.length) return score.map(() => null);
  const rates = [];
  for (let k = 1; k < anchors.length; k++) {
    const db = anchors[k].b - anchors[k - 1].b; const dt = anchors[k].t - anchors[k - 1].t;
    if (db > 0 && dt > 0) rates.push({ b: anchors[k].b, r: dt / db });
  }
  const globalRate = rates.length ? rates.map((x) => x.r).sort((a, b) => a - b)[rates.length >> 1] : 0.25;
  const localRate = (b) => {
    const near = [...rates].sort((x, y) => Math.abs(x.b - b) - Math.abs(y.b - b)).slice(0, 8).map((x) => x.r).sort((x, y) => x - y);
    return near.length ? near[near.length >> 1] : globalRate;
  };
  return score.map((n, i) => {
    if (direct[i] !== null) return direct[i];
    const b = n.onsetBeats;
    let left = null; let right = null;
    for (const a of anchors) { if (a.b <= b) left = a; else { right = a; break; } }
    if (left && right && right.b > left.b) return left.t + ((b - left.b) / (right.b - left.b)) * (right.t - left.t);
    if (left && !right) return left.t + (b - left.b) * localRate(b);
    if (!left && right) return Math.max(0, right.t - (right.b - b) * localRate(b));
    return (left ?? right).t;
  });
}

function predict(samples, sr, score) {
  let audio = samples;
  if (Math.abs(STRETCH - 1) > 1e-3) audio = timeStretch(samples, sr, STRETCH);
  const heard = hear(audio, sr);
  const { direct, pairedNote, pairIdx, verdict, bridge, heads, offset } = appClicks(heard, score);
  const baseClicks = clicksFor(score, direct, bridge, heads);
  const baseClick = baseClicks.map((c) => c.start);
  let clicks = baseClicks;
  let hyb = null;
  if (ALIGNER === 'hybrid') {
    // the SHIPPED path: scan-sync.js clickTimesOf with aligner 'hybrid' (the audio and the time-free score are all it is handed)
    let stats = null;
    const t0 = Date.now();
    clicks = clicksFor(score, direct, bridge, heads, { aligner: 'hybrid', audio: { samples: audio, sampleRate: sr }, notes: score, hybrid: HYBRIDOPTS, onStats: (s) => { stats = s; } });
    hyb = { moved: clicks.map((c, i) => c.start !== baseClicks[i].start), sure: clicks.map((c) => c.sure ?? null), meanEv: clicks.map((c) => c.meanEv ?? null), rise: clicks.map((c) => c.rise ?? null), stats, seconds: (Date.now() - t0) / 1000, audioSeconds: audio.length / sr };
  }
  const back = (t) => (t === null ? null : t * STRETCH); // stretched clock -> recording clock
  return {
    heard: heard.map((n) => ({ midi: n.midi, start: back(n.start), end: back(n.end) })),
    direct: direct.map(back),
    click: clicks.map((c) => back(c.start)),
    estimated: clicks.map((c) => c.estimated),
    pairedMidi: pairedNote.map((n) => (n ? n.midi : null)),
    offset,
    hybrid: hyb,
    baseClick: baseClick.map(back),
    // label-free run-time features, in the STRETCHED clock the app works in, then times mapped back
    features: FEATURES ? featuresFor({
      score, heard, pairIdx, verdict, direct, click: clicks.map((c) => c.start), estimated: clicks.map((c) => c.estimated),
      offset, profile: instrument().id,
    }) : null,
  };
}

// ORACLE: the true times in place of the analysis. Same pairing + bridge + interpolation.
// BYPASS: the oracle is handed TRUE times, so the production safeguards that exist because the audio's times
// are sometimes wrong (the demotion of a heard time that disagrees with its neighbours' line, the pitch-trust
// rule) have nothing to protect against and only cost it the notes whose true times are not on a straight line
// (rolled chords, rubato). `production: true` runs the same oracle through the shipped settings instead, which is
// the honest ceiling of what the shipped click can reach even with perfect audio (oracleProduction).
const ORACLE_BYPASS = { rounds: 0, wide: 0, trust: 'all', bracket: 0, chordGroups: false };
function oracle(score, truth, production = false) {
  const heard = score.filter((n) => n.row >= 0).map((n) => ({ midi: truth[n.row].midi, start: truth[n.row].start, end: truth[n.row].end, cents: 0 }));
  heard.sort((a, b) => a.start - b.start || a.midi - b.midi);
  const { direct, pairedNote, bridge, heads } = appClicks(heard, score);
  const clicks = clicksFor(score, direct, bridge, heads, production ? undefined : ORACLE_BYPASS);
  return { heard, direct, click: clicks.map((c) => c.start), estimated: clicks.map((c) => c.estimated), pairedMidi: pairedNote.map((n) => (n ? n.midi : null)) };
}

// ---------------------------------------------------------------------------
// compare: the one place truth is used against the prediction
// ---------------------------------------------------------------------------
const CATS = [
  ['exact', 'heard, right pitch'],
  ['octave', 'heard, pitch an octave off'],
  ['semitone', 'heard, pitch a semitone off'],
  ['otherpitch', 'heard, another pitch'],
  ['mispaired', 'paired to a sound >250 ms from the note'],
  ['chord', 'chord partner of a heard note (monophonic reader)'],
  ['merged', 'no sound of its own: inside a longer heard note'],
  ['claimed', 'no sound of its own: a sound was there, paired to another note'],
  ['never', 'no sound of its own: nothing heard near it'],
];

function compare(score, truth, pred) {
  const sameStart = new Map();
  for (const t of truth) sameStart.set(t.start.toFixed(3), (sameStart.get(t.start.toFixed(3)) ?? 0) + 1);
  return score.map((n, i) => (n.row < 0 ? null : n.row)).map((row, i) => {
    if (row === null) return null;
    const n = score[i];
    const t = truth[n.row];
    const click = pred.click[i];
    const err = click === null ? null : click - t.start;
    const direct = pred.direct[i] !== null;
    let cat;
    if (direct) {
      const dm = pred.pairedMidi[i] - n.midi;
      const near250 = Math.abs(pred.direct[i] - t.start) <= 0.25;
      cat = !near250 ? 'mispaired' : dm === 0 ? 'exact' : dm % 12 === 0 ? 'octave' : Math.abs(dm) === 1 ? 'semitone' : 'otherpitch';
    } else if (sameStart.get(t.start.toFixed(3)) > 1) cat = 'chord';
    else if (pred.heard.some((h) => h.start + 0.015 <= t.start && h.end - 0.015 >= t.start)) cat = 'merged';
    else if (pred.heard.some((h) => h.start >= t.start - 0.06 && h.start <= t.start + 0.12)) cat = 'claimed';
    else cat = 'never';
    return { i, row: n.row, midi: n.midi, beat: n.onsetBeats, trueStart: t.start, click, estimated: pred.estimated?.[i] ?? false, hy: pred.hybrid?.moved?.[i] ?? false, sure: pred.hybrid?.sure?.[i] ?? null, meanEv: pred.hybrid?.meanEv?.[i] ?? null, rise: pred.hybrid?.rise?.[i] ?? null, baseErr: pred.baseClick?.[i] == null ? null : pred.baseClick[i] - t.start, direct, directErr: direct ? pred.direct[i] - t.start : null, err, cat, heardMidi: pred.pairedMidi[i] };
  }).filter(Boolean);
}

const pct = (a, b) => (b ? (100 * a) / b : NaN);
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');
const msOf = (x) => (Number.isFinite(x) ? Math.round(x * 1000) : null);
const quant = (xs, f) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * f))]; };

function summarize(notes) {
  const n = notes.length;
  const within = (k, key = 'err') => notes.filter((x) => x[key] !== null && Math.abs(x[key]) <= k / 1000).length;
  const abs = notes.filter((x) => x.err !== null).map((x) => Math.abs(x.err));
  const paired = notes.filter((x) => x.direct);
  const cats = {};
  for (const [c] of CATS) {
    const g = notes.filter((x) => x.cat === c);
    cats[c] = { n: g.length, share: pct(g.length, n), click100: pct(g.filter((x) => x.err !== null && Math.abs(x.err) <= 0.1).length, g.length) };
  }
  return {
    notes: n,
    click50: pct(within(50), n), click100: pct(within(100), n), click250: pct(within(250), n),
    // the notation view ships the same function, so what the app clicks to IS the click; `strict` is the old timeOf-only answer (null = a miss)
    asShipped50: pct(within(50), n), asShipped100: pct(within(100), n), asShipped250: pct(within(250), n),
    strict100: pct(within(100, 'directErr'), n),
    demotedDirect: notes.filter((x) => x.direct && x.estimated).length,
    demotedCorrect100: notes.filter((x) => x.direct && x.estimated && Math.abs(x.directErr) <= 0.1).length,
    estimatedShare: pct(notes.filter((x) => x.estimated).length, n),
    medianErrMs: msOf(quant(abs, 0.5)), p90ErrMs: msOf(quant(abs, 0.9)),
    signedMedianMs: msOf(quant(notes.filter((x) => x.err !== null).map((x) => x.err), 0.5)),
    // THE EARLY-STAMP LIMIT (3%): the share of EXACT notes (heard, right pitch) whose time is more than
    // 100 ms BEFORE the label, at the raw segmenter stamp and at the final click. Back-dating that
    // overshoots shows up here first.
    earlyExactRaw100: pct(notes.filter((x) => x.cat === 'exact' && x.directErr < -0.1).length, notes.filter((x) => x.cat === 'exact').length),
    earlyExactClick100: pct(notes.filter((x) => x.cat === 'exact' && x.err < -0.1).length, notes.filter((x) => x.cat === 'exact').length),
    exactSignedMedianMs: msOf(quant(notes.filter((x) => x.cat === 'exact').map((x) => x.directErr), 0.5)),
    noSoundShare: pct(n - paired.length, n),
    octaveShareOfPaired: pct(paired.filter((x) => x.cat === 'octave').length, paired.length),
    octaveShareOfAll: pct(notes.filter((x) => x.cat === 'octave').length, n),
    wrongPitchShareOfPaired: pct(paired.filter((x) => ['octave', 'semitone', 'otherpitch'].includes(x.cat)).length, paired.length),
    cats,
  };
}

// ---------------------------------------------------------------------------
// one recording
// ---------------------------------------------------------------------------
export function loadRecording(id) {
  const p = paths(id);
  // TARGET INSTRUMENT ONLY: the score is the label list of the instrument the user plays, not the
  // piano under it. Sorted by start so an excerpt (`excerptCount`) is a prefix of the music.
  const code = REC[id]?.code;
  const all = parseCsv(p.csv);
  const rows = (code ? all.filter((r) => r.instrument === code) : all)
    .map((r, k) => ({ r, k })).sort((a, b) => Number(a.r.start_time) - Number(b.r.start_time) || a.k - b.k).map((x) => x.r);
  const wav = readWav(p.wav);
  return { rows, ...wav };
}

function runOne(id, out) {
  const t0 = Date.now();
  // THE INSTRUMENT PROFILE THE APP WOULD SELECT for this recording's target instrument, applied the way
  // the settings control applies it (setInstrument); hearLive then reads segmentation() from it, as main.js does.
  const rec = REC[id];
  const profile = setInstrument(profileFor(rec.instrument)).id;
  const { rows, samples, sr } = loadRecording(id);
  const count = QUICK ? excerptCount(rows, QUICK_SECONDS) : rows.length;
  const limit = QUICK ? Math.floor(QUICK_SECONDS * sr) : samples.length;
  let score = readScore(rows, count);
  if (DEGRADE) score = degradeScore(score);
  if (SCORESHIFT) score = score.map((n) => ({ ...n, midi: n.midi + SCORESHIFT }));
  const truth = readTruth(rows);
  let audio = samples.subarray(0, limit);
  let mode = 'real';
  if (NULLMODE === 'shift') {
    const shifted = new Float32Array(audio.length + sr);
    shifted.set(audio, sr);
    audio = shifted;
    mode = 'null-shift-1s';
  } else if (NULLMODE === 'wrong') {
    // the next recording of the SAME group (a wrong take of the same kind of music); a group of one borrows the next of the same split
    const sameGroup = Object.values(REC).filter((r) => r.group === rec.group).map((r) => r.id);
    const pool = sameGroup.length > 1 ? sameGroup : Object.values(REC).filter((r) => r.split === rec.split).map((r) => r.id);
    const other = pool[(pool.indexOf(id) + 1) % pool.length];
    const w = readWav(paths(other).wav);
    audio = w.samples.subarray(0, Math.min(limit, w.samples.length));
    mode = `null-wrong-recording(${other})`;
  }
  if (SILENCE || NOISEONLY) { audio = new Float32Array(audio.length); mode = SILENCE ? 'silence' : 'noise-only'; }
  if (GAIN_DB) { const g = 10 ** (GAIN_DB / 20); const a = new Float32Array(audio.length); for (let i = 0; i < a.length; i++) a[i] = audio[i] * g; audio = a; }
  if (NOISE_RMS > 0 && !SILENCE) {
    let seed = 987654321;
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed + 0.5) / 4294967296; };
    const a = new Float32Array(audio.length);
    for (let i = 0; i < a.length; i += 2) {
      const r = Math.sqrt(-2 * Math.log(rnd())); const th = 2 * Math.PI * rnd();
      a[i] = audio[i] + NOISE_RMS * r * Math.cos(th);
      if (i + 1 < a.length) a[i + 1] = audio[i + 1] + NOISE_RMS * r * Math.sin(th);
    }
    audio = a;
  }
  CACHE_ID = !NULLMODE && !GAIN_DB && !NOISE_RMS && !SILENCE && !NOISEONLY && Math.abs(STRETCH - 1) < 1e-3 ? id : null;
  const pred = predict(audio, sr, score);
  const notes = compare(score, truth, pred);
  const orc = oracle(score, truth);
  const oracleNotes = compare(score, truth, orc);
  // FEATURE ROWS: label-free features from predict + identifiers + the outcome columns from compare.
  let featureRows = null;
  if (FEATURES && pred.features) {
    featureRows = notes.map((x) => ({
      id_rec: id, id_instrument: rec.instrument, id_group: rec.group, id_split: rec.split, id_note: x.i, id_row: x.row,
      ...pred.features[x.i],
      y_err_ms: x.err === null ? NaN : x.err * 1000,
      y_ok50: x.err !== null && Math.abs(x.err) <= 0.05 ? 1 : 0,
      y_ok100: x.err !== null && Math.abs(x.err) <= 0.1 ? 1 : 0,
      y_ok250: x.err !== null && Math.abs(x.err) <= 0.25 ? 1 : 0,
      y_direct_err_ms: x.directErr === null ? NaN : x.directErr * 1000,
      y_cat: x.cat,
    }));
  }
  const result = {
    id, group: rec.group, split: rec.split, instrument: rec.instrument, profile, mode, quick: QUICK, stretch: STRETCH, nearmiss: NEARMISS, a4: A4, seconds: audio.length / sr,
    scoreNotes: score.length, heardNotes: pred.heard.length, offset: pred.offset,
    runtimeSeconds: (Date.now() - t0) / 1000,
    summary: summarize(notes), oracle: summarize(oracleNotes),
    oracleProduction: summarize(compare(score, truth, oracle(score, truth, true))),
    hybrid: pred.hybrid ? { stats: pred.hybrid.stats, seconds: pred.hybrid.seconds, audioSeconds: pred.hybrid.audioSeconds } : null,
    notes, featureRows,
  };
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `${id}.json`), JSON.stringify(result));
  if (!has('no-png')) renderPng(result, join(out, `${id}.png`));
  return result;
}

// ---------------------------------------------------------------------------
// the PNG: error versus time, notes coloured by outcome. Headless shell only.
// ---------------------------------------------------------------------------
const COLOR = {
  exact: '#1f6feb', octave: '#e8590c', semitone: '#9c36b5', otherpitch: '#c2255c', mispaired: '#e03131',
  chord: '#adb5bd', merged: '#2f9e44', claimed: '#f08c00', never: '#5c3d2e',
};

function findShell() {
  if (process.env.CHROME_HEADLESS_SHELL) return process.env.CHROME_HEADLESS_SHELL;
  const base = join(homedir(), '.cache/puppeteer/chrome-headless-shell');
  if (!existsSync(base)) return null;
  for (const v of readdirSync(base).sort().reverse()) {
    for (const arch of readdirSync(join(base, v))) {
      const bin = join(base, v, arch, 'chrome-headless-shell');
      if (existsSync(bin)) return bin;
    }
  }
  return null;
}

function renderPng(r, file) {
  const W = 1600; const H = 760; const L = 80; const R = 30; const T = 70; const B = 60;
  const dur = Math.max(...r.notes.map((n) => n.trueStart)) + 1;
  const x = (t) => L + ((W - L - R) * t) / dur;
  const ys = (e) => { // symlog: linear to 100 ms, then one decade to 1 s
    const a = Math.abs(e) * 1000; const s = Math.sign(e);
    return s * (a <= 100 ? (a / 100) * 0.5 : Math.min(1, 0.5 + 0.5 * Math.log10(a / 100)));
  };
  const mid = T + (H - T - B) / 2; const half = (H - T - B) / 2;
  const y = (e) => mid - ys(e) * half;
  const parts = [];
  for (const e of [0, 0.05, 0.1, 0.25, 0.5, 1]) {
    for (const s of e === 0 ? [1] : [1, -1]) {
      parts.push(`<line x1="${L}" x2="${W - R}" y1="${y(s * e)}" y2="${y(s * e)}" stroke="${e === 0 ? '#555' : e === 0.1 || e === 0.05 ? '#9bb' : '#ddd'}" stroke-dasharray="${e === 0 ? '' : '4 4'}"/>`);
      parts.push(`<text x="${L - 8}" y="${y(s * e) + 4}" text-anchor="end" font-size="12" fill="#444">${s * e * 1000}${e === 1 ? '+' : ''} ms</text>`);
    }
  }
  for (let t = 0; t <= dur; t += 10) {
    parts.push(`<line x1="${x(t)}" x2="${x(t)}" y1="${T}" y2="${H - B}" stroke="#eee"/><text x="${x(t)}" y="${H - B + 18}" text-anchor="middle" font-size="12" fill="#444">${t}s</text>`);
  }
  for (const n of r.notes) {
    const cx = x(n.trueStart);
    if (n.err === null) { parts.push(`<rect x="${cx - 3}" y="${mid - 3}" width="6" height="6" fill="none" stroke="#000"/>`); continue; }
    const clamped = Math.abs(n.err) >= 1;
    const cy = y(Math.max(-1, Math.min(1, n.err)));
    const shape = !n.estimated
      ? `<circle cx="${cx}" cy="${cy}" r="${clamped ? 4 : 2.8}" fill="${COLOR[n.cat]}" fill-opacity="0.8"/>`
      : `<path d="M${cx} ${cy - 4}L${cx + 4} ${cy + 3}L${cx - 4} ${cy + 3}Z" fill="${COLOR[n.cat]}" fill-opacity="0.85"/>`;
    parts.push(shape);
  }
  const s = r.summary;
  const legend = CATS.map(([c], k) => `<g transform="translate(${L + k * 165} 46)"><circle r="5" cx="0" cy="0" fill="${COLOR[c]}"/><text x="9" y="4" font-size="12" fill="#222">${c}</text></g>`).join('');
  const title = `${r.id} ${r.mode}${r.quick ? ' quick' : ''}${r.stretch !== 1 ? ` x${r.stretch}` : ''}: ${r.scoreNotes} notes   CLICK@50 ${f1(s.click50)}%  @100 ${f1(s.click100)}%  @250 ${f1(s.click250)}%   median ${s.medianErrMs} ms  p90 ${s.p90ErrMs} ms   no sound of own ${f1(s.noSoundShare)}%   (circle = heard time kept, triangle = ESTIMATED from neighbours, clamped at +-1 s)`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="Helvetica,Arial,sans-serif"><rect width="${W}" height="${H}" fill="#fff"/>`
    + `<text x="${L}" y="24" font-size="15" font-weight="bold" fill="#111">${title}</text>${legend}${parts.join('')}`
    + `<text x="${W / 2}" y="${H - 14}" text-anchor="middle" font-size="12" fill="#444">true start of the note in the recording (label), click error = click time - true start (up = late)</text></svg>`;
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#fff}</style>${svg}`;
  const htmlPath = file.replace(/\.png$/, '.html');
  writeFileSync(htmlPath, html);
  const shell = findShell();
  if (!shell) { console.error('no chrome-headless-shell found; PNG skipped'); return; }
  const prof = join(tmpdir(), `clickacc-chrome-${process.pid}`);
  const res = spawnSync(shell, ['--headless', '--no-sandbox', '--disable-gpu', `--user-data-dir=${prof}`, `--screenshot=${file}`, `--window-size=${W},${H}`, '--hide-scrollbars', `file://${htmlPath}`], { timeout: 60000, stdio: 'ignore' });
  if (res.status !== 0 && !existsSync(file)) console.error(`PNG render failed (${r.id})`);
}

// ---------------------------------------------------------------------------
// LEAK CHECK: replace every label time with a random number. If the click times
// move, a label time reached the analysis path.
// ---------------------------------------------------------------------------
function leakCheck() {
  const idv = Number(flag('only', 2298));
  FEATURES = true; // the run-time features must not depend on label times either
  setInstrument(profileFor(REC[idv].instrument));
  const { rows, samples, sr } = loadRecording(idv);
  const seconds = Number(flag('leakseconds', 30));
  const count = excerptCount(rows, seconds);
  const audio = samples.subarray(0, Math.floor(seconds * sr));
  const real = predict(audio, sr, readScore(rows, count));
  // Scramble every time-like field (and the extra columns) in the label rows.
  let s = 12345;
  const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s; };
  const scrambled = rows.map((r) => ({ ...r, start_time: String(rnd() % 9e6), end_time: String(rnd() % 9e6), instrument: 'x', note_value: 'x' }));
  const fake = predict(audio, sr, readScore(scrambled, count));
  const a = JSON.stringify([real.click, real.direct, real.pairedMidi, real.features]);
  const b = JSON.stringify([fake.click, fake.direct, fake.pairedMidi, fake.features]);
  // the second half: a score object that does not carry a time field at all
  const keys = new Set(readScore(rows, count).flatMap((n) => Object.keys(n)));
  log(`LEAK CHECK on ${idv} (${seconds} s, ${count} notes)`);
  log(`  score fields handed to the analysis: ${[...keys].join(', ')}`);
  log(`  click times AND run-time features with TRUE labels vs RANDOMISED label times: ${a === b ? 'IDENTICAL' : 'DIFFERENT'}`);
  if (a !== b) { log('  LEAK: the analysis path depends on label times'); process.exit(1); }
}

// ---------------------------------------------------------------------------
// aggregate + print
// ---------------------------------------------------------------------------
function aggregate(results) {
  return summarize(results.flatMap((r) => r.notes));
}
// Per GROUP (cello_heldout, violin_heldout, flute_heldout, cello_accompanied; and per-instrument DESIGN
// numbers cello_design / violin_design). Notes are pooled within a group, so a long recording weighs more.
function byGroup(results) {
  const out = {};
  for (const g of GROUP_ORDER) {
    const rs = results.filter((r) => r.group === g);
    if (rs.length) out[g] = { recordings: rs.map((r) => r.id), profile: rs[0].profile, split: rs[0].split, ...aggregate(rs) };
  }
  return out;
}
function printGroups(title, groups) {
  log(`\n${title}`);
  log('  group              split    profile  recs  notes  CLICK@50 @100 @250 | median  p90 (ms) | nosound%');
  for (const [g, s] of Object.entries(groups)) {
    log(`  ${g.padEnd(18)} ${String(s.split).padEnd(8)} ${String(s.profile).padEnd(8)} ${String(s.recordings.length).padStart(3)} ${String(s.notes).padStart(6)}   ${f1(s.click50).padStart(5)} ${f1(s.click100).padStart(5)} ${f1(s.click250).padStart(5)} | ${String(s.medianErrMs).padStart(5)} ${String(s.p90ErrMs).padStart(6)} | ${f1(s.noSoundShare).padStart(5)}`);
  }
}
function printSummary(title, results) {
  log(`\n${title}`);
  log('  id    group              notes  CLICK@50 @100 @250 | shipped@100 | median  p90  signed | nosound  oct/paired  wrongpitch/paired | s');
  const line = (label, s, secs, grp = '') => log(`  ${String(label).padEnd(5)} ${String(grp).padEnd(18)} ${String(s.notes).padStart(5)}   ${f1(s.click50).padStart(5)} ${f1(s.click100).padStart(5)} ${f1(s.click250).padStart(5)} | ${f1(s.asShipped100).padStart(10)} | ${String(s.medianErrMs).padStart(5)} ${String(s.p90ErrMs).padStart(5)} ${String(s.signedMedianMs).padStart(7)} | ${f1(s.noSoundShare).padStart(6)}  ${f1(s.octaveShareOfPaired).padStart(9)}  ${f1(s.wrongPitchShareOfPaired).padStart(16)} | ${secs ?? ''}`);
  for (const r of results) line(r.id, r.summary, r.runtimeSeconds.toFixed(0), r.group);
  const all = aggregate(results);
  line('ALL', all);
  log('  causes (share of all notes / of those, share whose click still lands within 100 ms):');
  for (const [c, label] of CATS) log(`    ${c.padEnd(10)} ${f1(all.cats[c].share).padStart(5)}%   lands@100 ${f1(all.cats[c].click100).padStart(5)}%   ${label}`);
  log(`  exact notes more than 100 ms EARLY: raw stamp ${f1(all.earlyExactRaw100)}%  final click ${f1(all.earlyExactClick100)}%   (limit 3% at the click)   exact-note signed median ${all.exactSignedMedianMs} ms`);
  return all;
}

// ---------------------------------------------------------------------------
// driver
// ---------------------------------------------------------------------------
function missingData(ids) {
  return ids.filter((idv) => !existsSync(paths(idv).wav) || !existsSync(paths(idv).csv));
}
// The downloads are FINAL (the archive never delivered 2112 2204 2242 2243 2288 2659), so a log that
// says "still missing" is not a reason to refuse: `missingData` is the check that every file asked for exists.
function extractDone() { return true; }

function runWorker(idv, out, extra) {
  return new Promise((resolve, reject) => {
    const args = [new URL(import.meta.url).pathname, '--worker', String(idv), '--out', out, ...extra];
    const p = spawn(process.execPath, args, { stdio: ['ignore', 'inherit', 'inherit'] });
    p.on('exit', (code) => {
      if (code !== 0) return reject(new Error(`worker ${idv} exit ${code}`));
      resolve(JSON.parse(readFileSync(join(out, `${idv}.json`), 'utf8')));
    });
  });
}

async function pool(jobs, size) {
  const results = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < jobs.length) { const k = next++; results[k] = await jobs[k](); }
  }));
  return results;
}

// flags that every worker must inherit
function inherited() {
  const keep = [];
  for (const k of ['quick', 'no-png', 'silence', 'noiseonly']) if (has(k)) keep.push(`--${k}`);
  if (has('features-out') || has('features')) keep.push('--features');
  for (const k of ['stretch', 'nearmiss', 'a4', 'data', 'data-other', 'profile', 'null', 'readings-cache', 'ownrise', 'degrade', 'heard-cache', 'clickopts', 'aligner', 'hybridopts', 'gain', 'noise', 'scoreshift', 'offset']) if (has(k)) keep.push(`--${k}`, flag(k));
  return keep;
}

// weighted mean of a per-recording percentage (the oracle is summarised inside each worker)
function weightedBy(results, pick, key) {
  const n = results.reduce((acc, r) => acc + pick(r).notes, 0);
  return n ? (100 * results.reduce((acc, r) => acc + ((pick(r)[key] ?? NaN) / 100) * pick(r).notes, 0)) / n : NaN;
}

async function main() {
  if (has('rerender')) { const f = flag('rerender'); renderPng(JSON.parse(readFileSync(f, 'utf8')), f.replace(/\.json$/, '.png')); return; }
  if (has('worker')) { runOne(Number(flag('worker')), flag('out')); return; }
  if (has('leakcheck')) { leakCheck(); return; }
  const only = has('only') ? [Number(flag('only'))] : null;
  const setName = flag('set', 'all');
  let ids = only;
  if (!ids) {
    ids = [];
    for (const name of setName.split(',')) {
      if (!SETS[name]) { console.error('--set must be design, heldout, flute, hard or all (comma list ok)'); process.exit(2); }
      for (const id of SETS[name]) if (!ids.includes(id)) ids.push(id);
    }
    if (has('group')) ids = ids.filter((id) => REC[id].group === flag('group'));
    if (has('instrument')) ids = ids.filter((id) => REC[id].instrument === flag('instrument'));
    if (!ids.length) { console.error('no recordings selected'); process.exit(2); }
  } else if (!REC[only[0]]) { console.error(`recording ${only[0]} is not in the registry`); process.exit(2); }
  const missing = missingData(ids);
  if (missing.length) { console.error(`missing recordings: ${missing.join(', ')}`); process.exit(3); }
  const out = flag('out', join(tmpdir(), 'click-accuracy'));
  const workers = Number(flag('workers', 2));
  const cmd = `npm run sync:click -- ${argv.join(' ')}`;
  log('CLICK ACCURACY on real recordings (MusicNet, CC-BY 4.0; each recording scored for its TARGET instrument only)');
  log(`reproduce: ${cmd}`);
  log(`recordings: ${ids.map((id) => `${id}(${REC[id].group})`).join(' ')}   mode: ${NULLMODE ? `NULL ${NULLMODE}` : 'real'}${QUICK ? `   QUICK first ${QUICK_SECONDS} s, EXCERPT KNOWN (score cut at that moment by the labels; tools/free-bench.mjs --quick gives the whole score)` : '   full length'}   stretch x${STRETCH}   nearMiss ${NEARMISS}   a4 ${A4}   workers ${workers}`);
  log('click time = scan-sync syncTake.timeOf(head).start over alignScore pairing of Analyzer{dual,hop512}+NoteSegmenter(instrument profile) notes; a note with no sound of its own is estimated by the shipped clickTimesOf. Labels: +/-50 ms is the floor of what is knowable.');
  const t0 = Date.now();
  const sub = (name) => join(out, name);
  const run = (name, extra) => pool(ids.map((idv) => () => runWorker(idv, sub(name), [...inherited(), ...extra])), workers);
  const results = await run(NULLMODE ? `null-${NULLMODE}` : 'main', []);
  const summary = { ids };
  summary.main = printSummary(`${NULLMODE ? `NULL ${NULLMODE}` : 'MEASUREMENT'} (${only ? `only ${only[0]}` : setName})`, results);
  summary.byGroup = byGroup(results);
  printGroups('PER GROUP (pooled notes; DESIGN groups are the only ones anything may be tuned on)', summary.byGroup);
  log('\n  instrument profile applied per group: ' + Object.entries(summary.byGroup).map(([g, v]) => `${g}=${v.profile}`).join('  '));
  summary.runtimeSeconds = (Date.now() - t0) / 1000;
  // CONTROLS, per group. The oracle is computed inside every worker from the true times.
  summary.oracleByGroup = {};
  summary.oracleProductionByGroup = {};
  log('\nORACLE control per group (true times through the same pairing + bridge + estimate, safeguards bypassed):');
  for (const g of GROUP_ORDER) {
    const rs = results.filter((r) => r.group === g);
    if (!rs.length) continue;
    summary.oracleByGroup[g] = { click50: weightedBy(rs, (r) => r.oracle, 'click50'), click100: weightedBy(rs, (r) => r.oracle, 'click100'), click250: weightedBy(rs, (r) => r.oracle, 'click250') };
    summary.oracleProductionByGroup[g] = { click100: weightedBy(rs, (r) => ({ ...r.oracleProduction, notes: r.oracle.notes }), 'click100'), click250: weightedBy(rs, (r) => ({ ...r.oracleProduction, notes: r.oracle.notes }), 'click250') };
    const o = summary.oracleByGroup[g]; const op = summary.oracleProductionByGroup[g];
    log(`  ${g.padEnd(18)} CLICK@50 ${f1(o.click50)}%  @100 ${f1(o.click100)}%  @250 ${f1(o.click250)}%   | through the SHIPPED safeguards @100 ${f1(op.click100)}%  @250 ${f1(op.click250)}%`);
  }
  summary.oracleClick100 = weightedBy(results, (r) => r.oracle, 'click100');
  if (has('controls') && !NULLMODE) {
    for (const mode of ['shift', 'wrong']) {
      const res = await pool(ids.map((idv) => () => runWorker(idv, sub(`null-${mode}`), [...inherited(), '--null', mode, '--no-png'])), workers);
      summary[`null_${mode}`] = byGroup(res);
      log(`\nNULL control, ${mode === 'shift' ? 'all audio shifted by 1 s' : 'a different recording of the same group played against this score'}:`);
      for (const [g, v] of Object.entries(summary[`null_${mode}`])) log(`  ${g.padEnd(18)} CLICK@50 ${f1(v.click50)}%  @100 ${f1(v.click100)}%  @250 ${f1(v.click250)}%  median ${v.medianErrMs} ms`);
    }
  }
  if (has('features-out')) {
    const rows = results.flatMap((r) => r.featureRows ?? []);
    const file = flag('features-out');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, toCsv(rows));
    const bySplit = {};
    for (const r of rows) bySplit[r.id_split] = (bySplit[r.id_split] ?? 0) + 1;
    log(`\nFEATURES: ${rows.length} rows (${JSON.stringify(bySplit)}) x ${featureColumns(rows).length} columns -> ${file}   (train on id_split=design ONLY)`);
  }
  summary.command = cmd;
  summary.totalRuntimeSeconds = (Date.now() - t0) / 1000;
  summary.perRecording = results.map((r) => ({ id: r.id, group: r.group, split: r.split, instrument: r.instrument, profile: r.profile, ...r.summary, runtimeSeconds: r.runtimeSeconds }));
  mkdirSync(out, { recursive: true });
  const tag = only ? `only-${only[0]}` : setName.replace(/,/g, '+');
  writeFileSync(join(out, `summary-${tag}${QUICK ? '-quick' : ''}${STRETCH !== 1 ? `-x${STRETCH}` : ''}${NULLMODE ? `-null-${NULLMODE}` : ''}.json`), JSON.stringify(summary, null, 1));
  log(`\nruntime ${summary.totalRuntimeSeconds.toFixed(0)} s   per-recording JSON + PNG in ${sub(NULLMODE ? `null-${NULLMODE}` : 'main')}`);
}

if (IS_CLI) main().catch((e) => { console.error(e); process.exit(1); });
