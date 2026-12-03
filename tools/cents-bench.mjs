// CENTS BENCH: how far the cents the app reports for a note can be trusted. Measuring only, no app behaviour.
//
//   node tools/cents-bench.mjs --set urmp,bach-violin,expressive-violin-written,mn-plain --workers 6 --out /tmp/cents.json
//   node tools/cents-bench.mjs --set urmp --mix --out /tmp/cents-mix.json        the other design parts of the piece play along
//   node tools/cents-bench.mjs --synthetic --out /tmp/cents-syn.json             tones whose cents are known
//   node tools/cents-bench.mjs --report /tmp/cents.json,/tmp/cents-mix.json      the tables again from saved rows, nothing is heard
//
//   --bench <dir> (default ~/data/sync-bench)  DESIGN ONLY, there is no switch for the exam split
//   --set a,'mn-*'   --only <text in the id>   --workers N (6)   --out <file>   --cache <dir> (default beside --out; `none`)
//   --nearmiss       align as the scanned page does (scan-view.js); default is the MusicXML route (score.js)
//
// WHAT IT MEASURES
//   1. SHIFT. Every recording is resampled (tools/cents-bench-math.mjs `resample`, band-limited sinc: the tempo moves with the
//      pitch, at most 1.5%) by 0, +10, -10, +25, -25 cents, sent through the app's own path (Analyzer dual, NoteSegmenter,
//      the second-string segmenter of main.js, alignScore), and for every score note the heard note paired with it is
//      compared with the one of the unshifted run: error = (reported change) - (applied shift). `grid` is the same recording
//      started 193 samples later (4 ms): the noise of where the hops fall. A BIAS that is the same in both runs cannot be
//      seen here; it is what 2 is for.
//   2. ABSOLUTE (urmp only). The dataset's hand-corrected F0 track (pYIN, 10 ms) over the labelled span of the note is the
//      true pitch. The label's span and not the heard note's, so a note paired with another sound is counted as wrong.
//   3. SYNTHETIC tones: known cents, vibrato, portamento, octave traps.
// REFERENCE off = the app's A (440). on = the report's "judge against that" button: tuningOffset, the A it names in whole Hz,
// retuneNotes, aligned again (report.js offerRetune, main.js retuneTake); takes the button is not shown on stay at 440.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, renameSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { Worker, isMainThread, parentPort, threadId, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { Analyzer } from '../src/audio/analyzer.js';
import { NoteSegmenter } from '../src/analysis/notes.js';
import { segmentation, setInstrument, instrumentById, INSTRUMENTS } from '../src/analysis/instruments.js';
import { alignScore } from '../src/analysis/align-score.js';
import { tuningOffset, retuneNotes, centreHz } from '../src/analysis/tuning-offset.js';
import { noteLanding } from '../src/analysis/landing.js';
import { intonationHue } from '../src/ui/chart-utils.js';
import { LENGTH_BINS, LOUD_BINS, lengthBin, loudBin, ratioOf, fold, printedCents, centreCents, quantile, median, share, summarizeErrors, flips, overlap, trackCents, resample, tone, noise, stretchOf, fitsWritten, periodsIn, longEnough, MIN_PERIODS } from './cents-bench-math.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const VARIANTS = [{ key: '0', c: 0 }, { key: 'grid', c: 0, pad: 193 }, { key: '+10', c: 10 }, { key: '-10', c: -10 }, { key: '+25', c: 25 }, { key: '-25', c: -25 }];
const A4 = 440;

// RIFF reader, mixed down (PCM 16/24/32, float32): the one in tools/click-accuracy.mjs, which runs a bench when imported here.
export function readWav(path) {
  const buf = readFileSync(path); let p = 12; let fmt = null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error(`${path}: not a RIFF file`);
  while (p + 8 <= buf.length) {
    const tag = buf.toString('ascii', p, p + 4); const size = buf.readUInt32LE(p + 4);
    if (tag === 'fmt ') fmt = { format: buf.readUInt16LE(p + 8), channels: buf.readUInt16LE(p + 10), sr: buf.readUInt32LE(p + 12), bits: buf.readUInt16LE(p + 22) };
    else if (tag === 'data') {
      const bytes = fmt.bits / 8; const frames = Math.floor(Math.min(size, buf.length - p - 8) / (bytes * fmt.channels)); const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < fmt.channels; c++) {
          const o = p + 8 + (i * fmt.channels + c) * bytes;
          s += fmt.format === 3 ? buf.readFloatLE(o) : fmt.bits === 16 ? buf.readInt16LE(o) / 32768 : fmt.bits === 24 ? buf.readIntLE(o, 3) / 8388608 : buf.readInt32LE(o) / 2147483648;
        }
        out[i] = s / fmt.channels;
      }
      return { samples: out, sr: fmt.sr };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error(`${path}: no data chunk`);
}
export function profileFor(name) { return (INSTRUMENTS.find((f) => f.examples.split(/[,\s]+/).includes(name)) ?? instrumentById(undefined)).id; }

// The take as main.js hears it (beginCapture/feed/finishRecording): both segmenters, in the order the notes arrive. Beside each
// note what the app could know about it when it draws: how many readings, how sure, how spread, how loud, whether a second
// string was sounding, and two other estimates of its pitch (the middle 60% of its readings; landing.js steadyCents).
export function hearTake(samples, sr) {
  const analyzer = new Analyzer(sr, { dual: true, hopSize: 512 });
  const segmenter = new NoteSegmenter({ a4: A4, ...segmentation() });
  const chord = new NoteSegmenter({ a4: A4, ...segmentation(), minDuration: 0.12 });
  const notes = []; const readings = [];
  const take = (n, isChord) => { if (Number.isFinite(n?.midi)) notes.push({ ...n, ...(isChord ? { chord: true } : {}) }); };
  for (let at = 0; at < samples.length; at += 512) {
    for (const r of analyzer.push(samples.subarray(at, Math.min(samples.length, at + 512)))) {
      readings.push({ time: r.time, frequency: r.frequency, confidence: r.confidence, rms: r.rms, secondary: !!r.secondary });
      for (const n of segmenter.push(r)) take(n, false);
      const sec = { frequency: r.secondary?.frequency ?? null, confidence: r.secondary?.confidence ?? 0, rms: r.rms, time: r.time };
      for (const n of chord.push(sec)) take(n, true);
    }
  }
  for (const n of segmenter.flush()) take(n, false);
  for (const n of chord.flush()) take(n, true);
  const loud = [];
  for (const n of notes) {
    const rs = readings.filter((r) => r.time >= n.start && r.time <= n.end && r.frequency !== null && r.confidence >= 0.6);
    const near = rs.map((r) => ({ t: r.time, c: 6900 + 1200 * Math.log2(r.frequency / A4) })).filter((x) => Math.abs(x.c - centreCents(n)) < 200);
    const cut = (n.end - n.start) * 0.2; const mid = near.filter((x) => x.t >= n.start + cut && x.t <= n.end - cut).map((x) => x.c);
    const steady = n.chord ? null : noteLanding(n, readings, A4)?.steadyCents;
    n.trk = { n: near.length, conf: median(rs.map((r) => r.confidence)), iqr: near.length >= 3 ? quantile(near.map((x) => x.c), 0.75) - quantile(near.map((x) => x.c), 0.25) : null,
      second: rs.length ? rs.filter((r) => r.secondary).length / rs.length : 0, rms: median(rs.map((r) => r.rms)),
      mid: mid.length ? median(mid) : null, steady: Number.isFinite(steady) ? 100 * n.midi + steady : null };
    loud.push(n.trk.rms);
  }
  const typical = median(loud) || 1;
  for (const n of notes) { n.trk.db = n.trk.rms > 0 ? 20 * Math.log10(n.trk.rms / typical) : null; n.trk.over = Math.max(0, ...notes.filter((o) => o !== n && o.start < n.end && o.end > n.start).map((o) => overlap(o, n))); }
  return notes;
}

// Pair the take with the score the way the app does; [] of heard notes or null, one per score note.
export function pairTake(heard, score, nearMiss) {
  const window = score.map((n, id) => ({ ...n, id }));
  const out = score.map(() => null);
  if (heard.length < 2 || window.length < 2) return out;
  const { attempts } = alignScore(heard, window, { nearMiss });
  for (const a of attempts) if (a?.played && a.score && out[a.score.id] === null) out[a.score.id] = { note: a.played, verdict: a.verdict };
  return out;
}

// The report's own offer (report.js offerRetune): the A named, or null when the button is hidden.
export function offeredA(notes) {
  const o = tuningOffset(notes);
  const hz = o ? Math.round(centreHz(A4, o.cents)) : null;
  return hz !== null && o.tightness >= 0.6 && hz !== A4 ? hz : null;
}

// Times back on the unshifted recording's clock.
const onClock = (n, v, sr) => { const k = ratioOf(v.c); const pad = (v.pad ?? 0) / sr; return { ...n, start: n.start * k - pad, end: n.end * k - pad }; };

export function variantAudio(samples, v) {
  if (v.pad) { const a = new Float32Array(samples.length + v.pad); a.set(samples, v.pad); return a; }
  return v.c ? resample(samples, ratioOf(v.c)) : samples;
}

// ---------------------------------------------------------------------------
// one item, every variant
// ---------------------------------------------------------------------------
export function sourceHash(tool = [hearTake, variantAudio, readWav, resample]) {
  const h = createHash('sha1'); const audio = join(ROOT, 'src/audio');
  for (const f of [...readdirSync(audio).filter((x) => x.endsWith('.js')).sort().map((x) => join(audio, x)), join(ROOT, 'src/analysis/notes.js'), join(ROOT, 'src/analysis/instruments.js'), join(ROOT, 'src/analysis/landing.js')]) h.update(readFileSync(f));
  // and what this tool does to the audio and the readings; a change to a table must not throw the hearing away
  for (const f of tool) h.update(f.toString());
  return h.digest('hex');
}
const rmsIn = (x, sr, a, b) => { let s = 0; const i0 = Math.max(0, Math.floor(a * sr)); const i1 = Math.min(x.length, Math.ceil(b * sr)); for (let i = i0; i < i1; i++) s += x[i] * x[i]; return i1 > i0 ? Math.sqrt(s / (i1 - i0)) : 0; };

export function readF0(wav) {
  const file = join(dirname(wav), basename(wav).replace(/^AuSep_/, 'F0s_').replace(/\.wav$/, '.txt'));
  if (!/AuSep_/.test(wav) || !existsSync(file)) return null;
  return readFileSync(file, 'utf8').trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => Number.isFinite(r[0]) && Number.isFinite(r[1]));
}

function runItem(job) {
  const item = JSON.parse(readFileSync(job.path, 'utf8'));
  if (item.split !== 'design') throw new Error(`${item.id} is not a design item`);
  const profile = setInstrument(profileFor(item.instrument)).id;
  const score = item.scoreNotes.map((n, k) => ({ n, k })).sort((a, b) => a.n.onsetBeats - b.n.onsetBeats || a.n.midi - b.n.midi || a.k - b.k).map((x) => ({ id: x.n.id, midi: x.n.midi, onsetBeats: x.n.onsetBeats, durBeats: x.n.durBeats }));
  const { samples: own, sr } = readWav(item.wav);
  let samples = own;
  if (job.mix) {
    samples = new Float32Array(own);
    for (const w of job.mix) { const o = readWav(w); if (o.sr !== sr) throw new Error('mix: sample rates differ'); for (let i = 0; i < Math.min(samples.length, o.samples.length); i++) samples[i] += o.samples[i]; }
  }
  const f0 = job.f0 ? readF0(item.wav) : null;
  const truthOf = new Map();
  for (const t of item.truth) { if (!truthOf.has(t.scoreId)) truthOf.set(t.scoreId, []); truthOf.get(t.scoreId).push(t); }
  const starts = item.truth.map((t) => t.start).sort((a, b) => a - b);
  const nextStart = (s) => starts.find((x) => x > s + 0.02) ?? Infinity;
  const beats = new Map();
  for (const n of score) { const k = Math.round(n.onsetBeats * 1e6); beats.set(k, (beats.get(k) ?? 0) + 1); }

  const heard = {}; const offered = {};
  for (const v of VARIANTS) {
    const key = createHash('sha1').update(`${job.srcHash}|${item.wav}|${statSync(item.wav).size}|${(job.mix ?? []).join(',')}|${profile}|${v.key}`).digest('hex');
    const file = job.cache ? join(job.cache, `${key}.json`) : null;
    let notes;
    if (file && existsSync(file)) notes = JSON.parse(readFileSync(file, 'utf8'));
    else {
      notes = hearTake(variantAudio(samples, v), sr);
      if (file) { mkdirSync(job.cache, { recursive: true }); const part = `${file}.${process.pid}-${threadId}`; writeFileSync(part, JSON.stringify(notes)); renameSync(part, file); }
    }
    const hz = offeredA(notes); offered[v.key] = hz;
    const brief = (pairs) => pairs.map((p) => {
      if (!p) return null;
      const n = onClock(p.note, v, sr);
      return { midi: n.midi, cents: n.cents, start: n.start, end: n.end, verdict: p.verdict, chord: !!n.chord, trk: n.trk };
    });
    heard[v.key] = { off: brief(pairTake(notes, score, job.nearMiss)), on: hz ? brief(pairTake(retuneNotes(notes, A4, hz), score, job.nearMiss)) : null, count: notes.length };
  }

  const loudAll = [];
  const base = score.map((n) => {
    const ts = truthOf.get(n.id) ?? []; const t = ts.length === 1 ? ts[0] : null;
    const rms = t ? rmsIn(own, sr, t.start, t.end) : null; if (rms) loudAll.push(rms);
    return { n, t, plays: ts.length, rms };
  });
  const typical = median(loudAll) || 1;
  const rows = base.map(({ n, t, plays, rms }, i) => {
    const truth = t && f0 ? trackCents(f0, t.start, t.end, A4) : null;
    const len = t ? 1000 * (Math.min(t.end, nextStart(t.start)) - t.start) : null;
    const at = {};
    for (const v of VARIANTS) {
      const one = (h) => (h ? { midi: h.midi, cents: h.cents, verdict: h.verdict, chord: h.chord, start: h.start, dur: 1000 * (h.end - h.start), on: t ? overlap(h, t) : null, trk: h.trk } : null);
      at[v.key] = { off: one(heard[v.key].off[i]), on: heard[v.key].on ? one(heard[v.key].on[i]) : null };
    }
    return { id: n.id, midi: n.midi, beats: n.onsetBeats, durBeats: n.durBeats, plays, suspect: !!t?.suspect, len, db: rms ? 20 * Math.log10(rms / typical) : null, chordWritten: beats.get(Math.round(n.onsetBeats * 1e6)) > 1, truth: truth && { printed: truth.cents - 100 * n.midi, iqr: truth.iqr, n: truth.n }, at };
  });
  return { id: item.id, set: item.set, instrument: item.instrument, group: item.group ?? item.instrument, mix: job.mix ? job.mix.length : 0, offered, rows };
}

// ---------------------------------------------------------------------------
// the tables
// ---------------------------------------------------------------------------
const SHIFTS = VARIANTS.filter((v) => v.c);
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');
const HEADS = `${'n'.padStart(7)} |  med   p10   p90 | |med| |p90| | <=5%  <=8% gross% | flip% wrongway%`;
function cell(rows) { const s = summarizeErrors(rows.map((r) => r.err)); const f = flips(rows, intonationHue); return { ...s, flip: f.flip, wrongWay: f.wrongWay }; }
function print(title, entries, w = 34) {
  console.log(`\n${title}\n${''.padEnd(w)} ${HEADS}`);
  for (const [k, s] of entries) console.log(`${String(k).padEnd(w)} ${String(s.n).padStart(7)} | ${f1(s.median).padStart(5)} ${f1(s.p10).padStart(5)} ${f1(s.p90).padStart(5)} | ${f1(s.absMedian).padStart(5)} ${f1(s.p90abs).padStart(5)} | ${f1(s.within5).padStart(5)} ${f1(s.within8).padStart(5)} ${f1(s.gross).padStart(6)} | ${f1(s.flip).padStart(5)} ${f1(s.wrongWay).padStart(5)}`);
}

// The stretch of every paired note (cents-bench-math.mjs stretchOf), per item, variant and reference, from the pairs the rows use.
const stretchCache = new WeakMap();
function stretchFor(it, key, ref) {
  if (!stretchCache.has(it)) stretchCache.set(it, new Map());
  const m = stretchCache.get(it); const k = `${key}|${ref}`;
  if (!m.has(k)) m.set(k, stretchOf(it.rows.map((r) => ({ beats: r.beats, pair: r.at[key][ref] ?? (ref === 'on' ? r.at[key].off : null) }))));
  return m.get(k);
}

// Shift rows: one per note and shift. `got`/`want` are the printed cents the colour would be asked about; `shownGot` the app's.
export function shiftRows(items, { variants = SHIFTS.map((v) => v.key), ref = 'off', offeredOnly = false } = {}) {
  const out = [];
  for (const it of items) for (const [i, r] of it.rows.entries()) {
    if (offeredOnly && !it.offered?.['0']) continue;
    if (r.plays !== 1 || r.suspect) continue;
    const b = r.at['0'].off; if (!b) continue;
    for (const key of variants) {
      if (offeredOnly && !it.offered?.[key]) continue;
      const c = VARIANTS.find((v) => v.key === key).c; const h = r.at[key][ref] ?? (ref === 'on' ? r.at[key].off : null); if (!h) continue;
      const base = ref === 'on' ? (r.at['0'].on ?? b) : b;
      const got = printedCents(h, r.midi); const was = printedCents(base, r.midi); const want = was + (ref === 'on' ? 0 : c);
      out.push({ it, r, h, b, c, key, got, want, err: got - want, shownErr: h.cents - base.cents - (ref === 'on' ? 0 : c), renamed: h.midi !== base.midi, st: stretchFor(it, key, ref)[i] });
    }
  }
  return out;
}
// Absolute rows: urmp, the F0 track as the truth.
export function absRows(items, { variants = ['0', ...SHIFTS.map((v) => v.key)] } = {}) {
  const out = [];
  for (const it of items) for (const [i, r] of it.rows.entries()) {
    if (r.plays !== 1 || r.suspect || !r.truth) continue;
    for (const key of variants) {
      const c = VARIANTS.find((v) => v.key === key).c; const h = r.at[key].off; if (!h) continue;
      const got = printedCents(h, r.midi); const want = r.truth.printed + c;
      out.push({ it, r, h, b: r.at['0'].off, c, key, got, want, err: got - want, shown: h.cents, st: stretchFor(it, key, 'off')[i] });
    }
  }
  return out;
}
const by = (rows, f, order) => {
  const m = new Map(); for (const r of rows) { const k = f(r); if (k === null || k === undefined) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  const keys = order ? order.filter((k) => m.has(k)) : [...m.keys()].sort();
  return keys.map((k) => [k, cell(m.get(k))]);
};
const groupOf = (it) => `${it.set}${it.mix ? ' MIX' : ''}${/^mn-(plain|x1\.5|x2)$/.test(it.set) ? ` ${it.id.includes('2241') ? 'violin 2241 (with va, vc)' : it.instrument}` : ''}`;
const rightSound = (x) => x.h.on >= 0.5;
const matched = (x) => x.h.verdict === 'match';
const REGISTER_BINS = ['<C3', 'C3-B3', 'C4-B4', 'C5-B5', '>=C6'];
const registerBin = (m) => (m < 48 ? '<C3' : m < 60 ? 'C3-B3' : m < 72 ? 'C4-B4' : m < 84 ? 'C5-B5' : '>=C6');
const DUR_BINS = ['<60', '60-80', '80-100', '100-150', '150-200', '200-300', '300-500', '>500'];
const durBin = (ms) => (ms < 60 ? '<60' : ms < 80 ? '60-80' : ms < 100 ? '80-100' : ms < 150 ? '100-150' : ms < 200 ? '150-200' : ms < 300 ? '200-300' : ms < 500 ? '300-500' : '>500');

function report(items, rep) {
  const groups = [...new Set(items.map(groupOf))].sort();
  const keep = (name, v) => { rep[name] = Object.fromEntries(v); return v; };
  // what is there at all
  console.log('\nCOVERAGE (unshifted): score notes played once and not suspect | paired | paired with their own sound (label overlap >= 50%) | verdict match');
  rep.coverage = {};
  for (const g of groups) {
    const rs = items.filter((it) => groupOf(it) === g).flatMap((it) => it.rows).filter((r) => r.plays === 1 && !r.suspect); const p = rs.filter((r) => r.at['0'].off);
    rep.coverage[g] = { items: items.filter((it) => groupOf(it) === g).length, notes: rs.length, paired: share(rs, (r) => r.at['0'].off), own: share(rs, (r) => r.at['0'].off?.on >= 0.5), match: share(p, (r) => r.at['0'].off.verdict === 'match') };
    console.log(`  ${g.padEnd(38)} ${String(rs.length).padStart(6)} | ${f1(rep.coverage[g].paired)} | ${f1(rep.coverage[g].own)} | ${f1(rep.coverage[g].match)}`);
  }
  const grid = shiftRows(items, { variants: ['grid'] }); const all = shiftRows(items);
  print('1a. GRID NOISE (no shift, the recording starts 4 ms later): error of the reported cents', keep('grid', by(grid, (x) => groupOf(x.it))));
  print('1b. SHIFT, every paired note (+-10 and +-25 pooled): reported change minus applied', keep('shift', by(all, (x) => groupOf(x.it))));
  print('1c. SHIFT by the applied shift', keep('shiftByShift', by(all, (x) => `${groupOf(x.it)} ${x.key}`)), 46);
  const good = all.filter((x) => rightSound(x) && matched(x) && x.b.on >= 0.5 && x.b.verdict === 'match');
  print('1d. SHIFT, only notes paired with their own sound and verdict match, shifted AND unshifted', keep('shiftMatch', by(good, (x) => groupOf(x.it))));
  for (const [name, f, order] of [['LENGTH (label)', (x) => (x.r.len === null ? null : lengthBin(x.r.len)), LENGTH_BINS], ['LOUDNESS', (x) => (x.r.db === null ? null : loudBin(x.r.db)), LOUD_BINS], ['WRITTEN CHORD', (x) => (x.r.chordWritten ? 'chord' : 'single'), null]]) {
    for (const g of groups) print(`1e. SHIFT by ${name}: ${g}`, keep(`shift ${name} ${g}`, by(all.filter((x) => groupOf(x.it) === g), f, order)));
  }
  for (const g of groups) print(`1e. SHIFT by HEARD duration, verdict match: ${g}`, keep(`shift HEARD ${g}`, by(all.filter((x) => groupOf(x.it) === g && matched(x)), (x) => durBin(x.h.dur), DUR_BINS)));
  for (const g of groups) print(`1e. SHIFT by printed register, verdict match, heard >= 100 ms: ${g}`, keep(`shift REGISTER ${g}`, by(all.filter((x) => groupOf(x.it) === g && matched(x) && x.h.dur >= 100), (x) => registerBin(x.r.midi), REGISTER_BINS)));
  print('1f. SHIFT by instrument', keep('shiftInstrument', by(all, (x) => `${x.it.set}${x.it.mix ? ' MIX' : ''} ${x.it.instrument}`)));
  const shown = all.map((x) => ({ ...x, err: x.shownErr, got: x.h.cents }));
  print('1g. SHIFT, the cents AS SHOWN TODAY (nearest semitone): change minus applied; flip = its colour is not the one the printed note asks for', keep('shiftShown', by(shown, (x) => groupOf(x.it))));
  console.log('\n    share of notes whose NAME changed with the shift (a renamed note loses or gains 100 cents):');
  rep.renamed = {};
  for (const g of groups) { const r = all.filter((x) => groupOf(x.it) === g); rep.renamed[g] = Object.fromEntries(SHIFTS.map((v) => [v.key, share(r.filter((x) => x.key === v.key), (x) => x.renamed)])); console.log(`    ${g.padEnd(38)} ${SHIFTS.map((v) => `${v.key}: ${f1(rep.renamed[g][v.key])}`).join('   ')}`); }

  const abs = absRows(items);
  if (abs.length) {
    print('2a. ABSOLUTE against the F0 track, every paired note, unshifted', keep('abs', by(abs.filter((x) => x.key === '0'), (x) => groupOf(x.it))));
    print('2b. ABSOLUTE, all shifts pooled (the truth moves with the shift)', keep('absAll', by(abs, (x) => groupOf(x.it))));
    const own = abs.filter((x) => rightSound(x) && matched(x));
    print('2c. ABSOLUTE, own sound and verdict match', keep('absMatch', by(own, (x) => groupOf(x.it))));
    print('2d. ABSOLUTE by verdict', keep('absVerdict', by(abs, (x) => `${groupOf(x.it)} ${x.h.verdict}`)));
    for (const g of groups.filter((k) => abs.some((x) => groupOf(x.it) === k))) {
      const a = abs.filter((x) => groupOf(x.it) === g); const m = a.filter(matched);
      print(`2e. ABSOLUTE by LENGTH (label): ${g}`, keep(`abs LENGTH ${g}`, by(a, (x) => lengthBin(x.r.len), LENGTH_BINS)));
      print(`2f. ABSOLUTE by HEARD duration, verdict match: ${g}`, keep(`abs HEARD ${g}`, by(m, (x) => durBin(x.h.dur), DUR_BINS)));
      print(`2g. ABSOLUTE by loudness, verdict match: ${g}`, keep(`abs LOUD ${g}`, by(m, (x) => loudBin(x.r.db), LOUD_BINS)));
      print(`2h. ABSOLUTE by instrument, verdict match: ${g}`, keep(`abs INSTR ${g}`, by(m, (x) => x.it.instrument)));
      print(`2h2. ABSOLUTE by printed register, verdict match, heard >= 100 ms: ${g}`, keep(`abs REGISTER ${g}`, by(m.filter((x) => x.h.dur >= 100), (x) => registerBin(x.r.midi), REGISTER_BINS)));
      print(`2h3. ABSOLUTE by instrument, the gate "match, >=150 ms, alone, IQR<40, conf>=.9": ${g}`, keep(`abs INSTR GATE ${g}`, by(m.filter((x) => x.h.dur >= 150 && alone(x) && x.h.trk.iqr !== null && x.h.trk.iqr < 40 && x.h.trk.conf >= 0.9), (x) => x.it.instrument)));
      print(`2i. ABSOLUTE by spread of the readings (IQR, cents), verdict match, heard >= 100 ms: ${g}`, keep(`abs IQR ${g}`, by(m.filter((x) => x.h.dur >= 100), (x) => (x.h.trk.iqr === null ? null : x.h.trk.iqr < 10 ? '00-10' : x.h.trk.iqr < 20 ? '10-20' : x.h.trk.iqr < 40 ? '20-40' : '40+'))));
      print(`2j. ABSOLUTE by median confidence, verdict match: ${g}`, keep(`abs CONF ${g}`, by(m, (x) => (x.h.trk.conf === null ? null : x.h.trk.conf < 0.8 ? '<0.80' : x.h.trk.conf < 0.9 ? '0.80-0.90' : x.h.trk.conf < 0.95 ? '0.90-0.95' : '>0.95'))));
      print(`2k. ABSOLUTE by what else was heard, verdict match: ${g}`, keep(`abs CHORD ${g}`, by(m, (x) => (x.h.chord ? 'second voice' : x.h.trk.second > 0.3 ? 'two sounding' : x.h.trk.over > 0.3 ? 'overlapped' : 'alone'))));
      const alt = (name) => by(m.filter((x) => x.h.trk[name] !== null && x.h.trk[name] !== undefined).map((x) => { const got = x.h.trk[name] - 100 * x.r.midi; return { ...x, got, err: got - x.want }; }), (x) => durBin(x.h.dur), DUR_BINS);
      print(`2l. ABSOLUTE with the median of the MIDDLE 60% of the readings, by heard duration: ${g}`, keep(`abs MID ${g}`, alt('mid')));
      print(`2m. ABSOLUTE with landing.js steadyCents, by heard duration: ${g}`, keep(`abs STEADY ${g}`, alt('steady')));
      const same = a.filter((x) => Math.abs(x.want) <= 50).map((x) => ({ ...x, got: x.shown, err: x.shown - x.want }));
      print(`2n. the colour AS DRAWN TODAY (nearest semitone) against the true distance from the printed note: ${g}`, keep(`abs SHOWN ${g}`, by(same, (x) => x.h.verdict)));
    }
  }

  // reference on
  console.log('\n3. REFERENCE. The A the report offers (takes), and what the notes look like');
  rep.reference = {};
  for (const g of groups) {
    const its = items.filter((it) => groupOf(it) === g);
    const line = Object.fromEntries(VARIANTS.map((v) => [v.key, { offered: its.filter((it) => it.offered[v.key]).length, of: its.length, meanHz: median(its.map((it) => it.offered[v.key] ?? A4)) }]));
    const on = shiftRows(its, { ref: 'on', offeredOnly: true });
    const tally = (ref) => { const h = its.flatMap((it) => it.rows).filter((r) => r.plays === 1 && !r.suspect).map((r) => (ref === 'on' ? (r.at['0'].on ?? r.at['0'].off) : r.at['0'].off)).filter((x) => x?.verdict === 'match').map((x) => intonationHue(x.cents)); return Object.fromEntries(['good', 'sharp', 'flat'].map((k) => [k, share(h, (x) => x === k)])); };
    rep.reference[g] = { offers: line, residualOn: cell(on), residualOnByShift: Object.fromEntries(SHIFTS.map((v) => [v.key, cell(on.filter((x) => x.key === v.key))])), coloursOff: tally('off'), coloursOn: tally('on') };
    console.log(`  ${g.padEnd(38)} offered ${VARIANTS.map((v) => `${v.key}: ${line[v.key].offered}/${line[v.key].of} (${line[v.key].meanHz})`).join('  ')}`);
    console.log(`  ${''.padEnd(38)} in tune / sharp / flat   off ${['good', 'sharp', 'flat'].map((k) => f1(rep.reference[g].coloursOff[k])).join(' / ')}   on ${['good', 'sharp', 'flat'].map((k) => f1(rep.reference[g].coloursOn[k])).join(' / ')}`);
  }
  print('3b. REFERENCE ON, takes the button is offered on both unshifted and shifted: the change in cents left when the whole take is shifted (0 = the new A took all of it; whole Hz cost up to 2)', Object.entries(rep.reference).map(([g, v]) => [g, v.residualOn]));
  print('3c. … by shift', Object.entries(rep.reference).flatMap(([g, v]) => Object.entries(v.residualOnByShift).map(([k, s]) => [`${g} ${k}`, s])), 46);

  // printed is not what was played
  const wrong = items.flatMap((it) => it.rows.map((r) => ({ it, r, h: r.at['0'].off }))).filter((x) => x.h && x.r.plays === 1 && !x.r.suspect && x.r.midi !== x.h.midi);
  rep.wrongNote = {};
  console.log('\n4. HEARD NOTE IS NOT THE PRINTED ONE (unshifted): the colour drawn today, % good / sharp / flat, by verdict');
  for (const g of groups) for (const v of ['near', 'wrong', 'octave']) {
    const w = wrong.filter((x) => groupOf(x.it) === g && x.h.verdict === v); if (!w.length) continue;
    const t = Object.fromEntries(['good', 'sharp', 'flat'].map((k) => [k, share(w, (x) => intonationHue(x.h.cents) === k)]));
    rep.wrongNote[`${g} ${v}`] = { n: w.length, ...t }; console.log(`  ${`${g} ${v}`.padEnd(46)} ${String(w.length).padStart(5)}   ${f1(t.good)} / ${f1(t.sharp)} / ${f1(t.flat)}`);
  }

  // gates: what stays, and how good it is. Absolute where there is a truth, the shift response everywhere.
  const at = (ms) => (x) => matched(x) && x.h.dur >= ms;
  const steady = (x, c) => x.h.trk.iqr !== null && x.h.trk.iqr < c;
  const clear = (x) => Math.abs(Math.abs(x.got) - 8) >= 4; // the reported cents are not within 4 of the edge of the green band
  const RULES = {
    'every paired note': () => true, match: matched, 'match, >=80 ms': at(80), 'match, >=100 ms': at(100), 'match, >=150 ms': at(150), 'match, >=200 ms': at(200), 'match, >=300 ms': at(300),
    'match, >=100 ms, alone': (x) => at(100)(x) && alone(x), 'match, >=150 ms, alone': (x) => at(150)(x) && alone(x), 'match, >=200 ms, alone': (x) => at(200)(x) && alone(x),
    'match, >=100 ms, alone, IQR<40': (x) => at(100)(x) && alone(x) && steady(x, 40), 'match, >=100 ms, alone, IQR<20': (x) => at(100)(x) && alone(x) && steady(x, 20),
    'match, >=100 ms, alone, conf>=.9': (x) => at(100)(x) && alone(x) && x.h.trk.conf >= 0.9,
    'match, >=150 ms, alone, IQR<40, conf>=.9': (x) => at(150)(x) && alone(x) && steady(x, 40) && x.h.trk.conf >= 0.9,
    'match, >=150 ms, alone, IQR<20, conf>=.9': (x) => at(150)(x) && alone(x) && steady(x, 20) && x.h.trk.conf >= 0.9,
    'match, >=100 ms, alone, not near the edge': (x) => at(100)(x) && alone(x) && clear(x),
    'match, >=150 ms, alone, IQR<40, conf>=.9, not near the edge': (x) => at(150)(x) && alone(x) && steady(x, 40) && x.h.trk.conf >= 0.9 && clear(x),
    'match, alone, IQR<40, fits written': (x) => matched(x) && alone(x) && steady(x, 40) && fitsWritten(x.st),
    'match, >=80 ms, alone, IQR<40, fits written': (x) => at(80)(x) && alone(x) && steady(x, 40) && fitsWritten(x.st),
    [GATE_NAME]: GATE,
    'match, >=100 ms, alone, IQR<40, conf>=.9, fits written': (x) => GATE(x) && x.h.trk.conf >= 0.9,
    'match, >=150 ms, alone, IQR<40, fits written': (x) => at(150)(x) && alone(x) && steady(x, 40) && fitsWritten(x.st),
    [MID_GATE_NAME]: MID_GATE,
    'match, >=max(100 ms, 40 periods), alone, IQR<40, fits written': (x) => at(100)(x) && periodsIn(x.h.dur, x.r.midi) >= 40 && alone(x) && steady(x, 40) && fitsWritten(x.st),
    'match, >=max(100 ms, 60 periods), alone, IQR<40, fits written': (x) => at(100)(x) && periodsIn(x.h.dur, x.r.midi) >= 60 && alone(x) && steady(x, 40) && fitsWritten(x.st),
  };
  for (const [what, pool] of [['ABSOLUTE', abs], ['SHIFT', all]]) for (const g of groups) {
    const a = pool.filter((x) => groupOf(x.it) === g); if (!a.length) continue;
    const rows = Object.entries(RULES).map(([k, f]) => { const r = a.filter(f); return [`${k}  (${f1((100 * r.length) / a.length)}%)`, { ...cell(r), coverage: (100 * r.length) / a.length }]; });
    print(`5. GATES, ${what}, all shifts pooled, share of the paired notes that stay in brackets: ${g}`, keep(`gates ${what} ${g}`, rows), 68);
  }

  // 6. one gate for every set: OLD (fitted on urmp), MID (a flat 100 ms floor, first review), GATE (the period floor, second review).
  const both = (pool) => groups.flatMap((g) => {
    const a = pool.filter((x) => groupOf(x.it) === g); if (!a.length) return [];
    return [['old', OLD_GATE], ['mid', MID_GATE], ['new', GATE]].map(([k, f]) => { const r = a.filter(f); return [`${g}  ${k} (${f1((100 * r.length) / a.length)}%)`, { ...cell(r), coverage: (100 * r.length) / a.length }]; });
  });
  console.log(`\n6. ONE GATE ACROSS THE SETS.  old = "${OLD_GATE_NAME}" (fitted on urmp)   mid = "${MID_GATE_NAME}" (first review)   new = "${GATE_NAME}"`);
  console.log('   fits written = the heard length is 0.7-1.3 times the written length at the local tempo (cents-bench-math.mjs stretchOf)');
  print('6a. SHIFT, all shifts pooled, share of the paired notes kept in brackets', keep('acrossShift', both(all)), 56);
  if (abs.length) print('6b. ABSOLUTE, all shifts pooled', keep('acrossAbs', both(abs)), 56);
  for (const g of groups) print(`6c. SHIFT, the new gate, by HEARD duration (an upper limit is there if the long notes stay good): ${g}`, keep(`across HEARD ${g}`, by(all.filter((x) => groupOf(x.it) === g && GATE(x)), (x) => durBin(x.h.dur), DUR_BINS)));
  for (const g of groups) print(`6d. SHIFT, the new gate's parts, by stretch (match, >=100 ms, alone, IQR<40): ${g}`, keep(`across STRETCH ${g}`, by(all.filter((x) => groupOf(x.it) === g && at(100)(x) && alone(x) && steady(x, 40)), (x) => stretchBin(x.st), STRETCH_BINS)));
  if (abs.length) for (const g of groups.filter((k) => abs.some((x) => groupOf(x.it) === k))) {
    print(`6e. ABSOLUTE, the new gate, by instrument: ${g}`, keep(`across INSTR ${g}`, by(abs.filter((x) => groupOf(x.it) === g && GATE(x)), (x) => x.it.instrument)));
    print(`6f. ABSOLUTE, the new gate, by heard duration: ${g}`, keep(`across ABS HEARD ${g}`, by(abs.filter((x) => groupOf(x.it) === g && GATE(x)), (x) => durBin(x.h.dur), DUR_BINS)));
  }
  // halves: the items of each set split by their order, odd and even; a gate that is fitted to some pieces shows it here
  const half = new Map(); for (const g of groups) items.filter((it) => groupOf(it) === g).map((it) => it.id).sort().forEach((id, k) => half.set(`${g}|${id}`, k % 2 ? 'odd' : 'even'));
  print('6g. SHIFT, the new gate, the items of each set in two halves', keep('across HALVES', by(all.filter(GATE), (x) => `${groupOf(x.it)} ${half.get(`${groupOf(x.it)}|${x.it.id}`)}`)), 56);
  if (abs.length) print('6h. ABSOLUTE, the new gate, in two halves', keep('across ABS HALVES', by(abs.filter(GATE), (x) => `${groupOf(x.it)} ${half.get(`${groupOf(x.it)}|${x.it.id}`)}`)), 56);
  // the three gates side by side for every instrument, where there is a truth and in the shift response: a gate that helps the
  // set and hurts one instrument shows it here (the 100 ms floor did, to cello and viola)
  const byInst = (pool) => [...new Set(pool.map((x) => `${groupOf(x.it)} ${x.it.instrument}`))].sort().flatMap((k) => {
    const a = pool.filter((x) => `${groupOf(x.it)} ${x.it.instrument}` === k);
    return [['old', OLD_GATE], ['mid', MID_GATE], ['new', GATE]].map(([g, f]) => { const r = a.filter(f); return [`${k}  ${g} (${f1((100 * r.length) / a.length)}%)`, { ...cell(r), coverage: (100 * r.length) / a.length }]; });
  });
  if (abs.length) print('6i. ABSOLUTE by instrument, old / mid / new gate, all shifts pooled', keep('acrossAbsInstr', byInst(abs)), 56);
  print('6j. SHIFT by instrument, old / mid / new gate, all shifts pooled', keep('acrossShiftInstr', byInst(all)), 56);
  // the evidence for the period floor: the gate without any length floor, by the periods of the printed pitch in the heard note
  const parts = (x) => matched(x) && alone(x) && steady(x, 40) && fitsWritten(x.st);
  const PER_BINS = ['<20', '20-30', '30-40', '40-50', '50-60', '60-80', '80-120', '>=120'];
  const perBin = (p) => (p < 20 ? '<20' : p < 30 ? '20-30' : p < 40 ? '30-40' : p < 50 ? '40-50' : p < 60 ? '50-60' : p < 80 ? '60-80' : p < 120 ? '80-120' : '>=120');
  if (abs.length) {
    print('6k. ABSOLUTE, the gate with a 100 ms floor and no period floor, by periods of the printed pitch: all instruments', keep('abs PERIODS', by(abs.filter((x) => parts(x) && x.h.dur >= 100), (x) => perBin(periodsIn(x.h.dur, x.r.midi)), PER_BINS)));
    for (const inst of ['cello', 'viola', 'violin']) { const a = abs.filter((x) => x.it.instrument === inst && parts(x) && x.h.dur >= 100); if (a.length) print(`6k. the same: ${inst}`, keep(`abs PERIODS ${inst}`, by(a, (x) => perBin(periodsIn(x.h.dur, x.r.midi)), PER_BINS))); }
  }
}
// The gates of section 6. OLD = the first conclusion, fitted on urmp; GATE = the one this bench recommends now.
const alone_ = (x) => !x.h.chord && x.h.trk.second <= 0.3 && x.h.trk.over <= 0.3;
const steady_ = (x, c) => x.h.trk.iqr !== null && x.h.trk.iqr < c;
export const OLD_GATE_NAME = 'match, >=150 ms, alone, IQR<40, conf>=.9';
export const OLD_GATE = (x) => x.h.verdict === 'match' && x.h.dur >= 150 && alone_(x) && steady_(x, 40) && x.h.trk.conf >= 0.9;
// MID = the gate of the first review (a flat 100 ms floor). The second review found it made urmp cello and viola WORSE
// than OLD on the absolute truth (|p90| 10.5 -> 16.1, 7.9 -> 11.7): a 100 ms cello note is 13 periods at C2. GATE asks for
// MIN_PERIODS periods of the printed pitch, and never less than 100 ms (cents-bench-math.mjs floorMs).
export const MID_GATE_NAME = 'match, >=100 ms, alone, IQR<40, fits written';
export const MID_GATE = (x) => x.h.verdict === 'match' && x.h.dur >= 100 && alone_(x) && steady_(x, 40) && fitsWritten(x.st);
export const GATE_NAME = `match, >=max(100 ms, ${MIN_PERIODS} periods of the printed pitch), alone, IQR<40, fits written`;
export const GATE = (x) => x.h.verdict === 'match' && longEnough(x.h.dur, x.r.midi) && alone_(x) && steady_(x, 40) && fitsWritten(x.st);
const STRETCH_BINS = ['<0.5', '0.5-0.7', '0.7-1.0', '1.0-1.3', '1.3-1.5', '1.5-2', '>2', 'unknown'];
const stretchBin = (s) => (s === null || s === undefined ? 'unknown' : s < 0.5 ? '<0.5' : s < 0.7 ? '0.5-0.7' : s < 1 ? '0.7-1.0' : s <= 1.3 ? '1.0-1.3' : s < 1.5 ? '1.3-1.5' : s < 2 ? '1.5-2' : '>2');
const alone = (x) => !x.h.chord && x.h.trk.second <= 0.3 && x.h.trk.over <= 0.3;

// ---------------------------------------------------------------------------
// synthetic
// ---------------------------------------------------------------------------
const SR = 44100;
// A run of tones with a gap, through the real ear. Returns, per tone, the heard note that overlaps it most (or null) and how many do.
export function hearTones(tones, { gap = 0.15, floor = 0.0003 } = {}) {
  const spans = []; let len = 0.3; for (const t of tones) { spans.push({ start: len, end: len + t.seconds }); len += t.seconds + gap; }
  const out = noise(Math.ceil((len + 0.5) * SR), floor, 7);
  tones.forEach((t, i) => { const x = tone({ sr: SR, ...t }); const at = Math.round(spans[i].start * SR); for (let k = 0; k < x.length && at + k < out.length; k++) out[at + k] += x[k]; });
  const notes = hearTake(out, SR).filter((n) => !n.chord);
  return spans.map((s) => { const near = notes.filter((n) => Math.min(n.end, s.end) - Math.max(n.start, s.start) > 0.3 * Math.min(n.end - n.start, s.end - s.start)); near.sort((a, b) => (Math.min(b.end, s.end) - Math.max(b.start, s.start)) - (Math.min(a.end, s.end) - Math.max(a.start, s.start))); return { note: near[0] ?? null, pieces: near.length }; });
}
function synthetic(rep) {
  rep.synthetic = {};
  const line = (name, want, tones) => {
    const got = hearTones(tones); const errs = got.map((g, i) => (g.note ? centreCents(g.note) - want[i] : NaN)); const s = summarizeErrors(errs);
    const oct = errs.filter((e) => Number.isFinite(e) && Math.abs(e) > 600); const inOct = oct.map((e) => e - 1200 * Math.round(e / 1200));
    rep.synthetic[name] = { ...s, of: tones.length, missed: got.filter((g) => !g.note).length, split: got.filter((g) => g.pieces > 1).length, octave: oct.length, octaveCents: summarizeErrors(inOct), flip: flips(got.map((g, i) => ({ got: g.note ? g.note.cents : NaN, want: fold(want[i]) })), intonationHue).flip };
    const r = rep.synthetic[name];
    console.log(`  ${name.padEnd(52)} n ${String(r.of).padStart(3)} missed ${String(r.missed).padStart(3)} split ${String(r.split).padStart(3)} octave ${String(r.octave).padStart(3)} | med ${f1(s.median).padStart(6)} p10 ${f1(s.p10).padStart(6)} p90 ${f1(s.p90).padStart(6)} | <=5 ${f1(s.within5).padStart(5)} flip ${f1(r.flip).padStart(5)}`);
  };
  const MIDIS = [38, 43, 50, 57, 62, 69, 76, 84, 91]; const CENTS = [-45, -30, -20, -10, -5, 0, 5, 10, 20, 30, 45];
  const want = (f) => MIDIS.flatMap((m) => CENTS.map((c) => f(m, c))); const at = (m, c) => 100 * m + c; const pitch = (m, c) => 100 * (m - 69) + c;
  console.log('\nSYNTHETIC. error = heard pitch minus the true one, in cents (an octave error is 1200). flip = the colour of the cents as SHOWN (nearest semitone) is not the colour of the true ones');
  for (const ms of [60, 80, 100, 150, 300, 1000]) line(`steady ${ms} ms`, want(at), want((m, c) => ({ seconds: ms / 1000, pitch: () => pitch(m, c) })));
  for (const hz of [5, 6]) for (const ms of [150, 300, 600, 1500]) line(`vibrato +-30 at ${hz} Hz, ${ms} ms (centre is the truth)`, want(at), MIDIS.flatMap((m, i) => CENTS.map((c, j) => ({ seconds: ms / 1000, pitch: (t) => pitch(m, c) + 30 * Math.sin(2 * Math.PI * (hz * t + (i * 11 + j) / 7)) }))));
  for (const from of [-100, -200, 200]) for (const glide of [0.05, 0.1]) for (const ms of [150, 300, 600]) line(`portamento from ${from} over ${glide * 1000} ms, note ${ms} ms`, want(at), want((m, c) => ({ seconds: ms / 1000 + glide, pitch: (t) => pitch(m, c) + (t < glide ? from * (1 - t / glide) : 0) })));
  for (const [name, p] of [['no fundamental', [0, 1, 0.8, 0.6, 0.4, 0.3]], ['weak fundamental (5%)', [0.05, 1, 0.5, 0.5, 0.3, 0.2]], ['strong octave (even partials: the tone itself is ambiguous)', [0.3, 1, 0.05, 0.6, 0.05, 0.3]], ['almost a sine', [1, 0.02]]]) line(`octave trap: ${name}, 300 ms`, want(at), want((m, c) => ({ seconds: 0.3, pitch: () => pitch(m, c), partials: p })));
  for (const db of [-20, -35]) line(`quiet ${db} dB against the same room, 300 ms`, want(at), want((m, c) => ({ seconds: 0.3, pitch: () => pitch(m, c), gain: 0.2 * 10 ** (db / 20) })));
}

// ---------------------------------------------------------------------------
// the driver
// ---------------------------------------------------------------------------
function runPool(jobs, size) {
  return new Promise((resolve, reject) => {
    const results = new Array(jobs.length); let next = 0; let left = jobs.length; if (!left) return resolve(results);
    for (let w = 0; w < Math.min(size, jobs.length); w++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: 'cents-bench' });
      const give = () => { if (next < jobs.length) { const k = next++; worker.postMessage({ k, job: jobs[k] }); } else worker.terminate(); };
      worker.on('message', ({ k, result, error }) => { results[k] = error ? { error, path: jobs[k].path } : result; if (error) console.error(`FAILED ${jobs[k].path}: ${error}`); if (--left === 0) resolve(results); give(); });
      worker.on('error', reject); give();
    }
  });
}
const matches = (name, list) => list.some((p) => (p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : p === name));

async function main() {
  const argv = process.argv.slice(2); const has = (n) => argv.includes(`--${n}`);
  const value = (n) => { const v = has(n) ? argv[argv.indexOf(`--${n}`) + 1] : undefined; return v === undefined || v.startsWith('--') ? undefined : v; };
  if (has('split') || /exam|held-licence|quarantine|cross/.test(value('set') ?? '')) { console.error('design only'); process.exit(2); }
  const command = `node tools/cents-bench.mjs ${argv.map((a) => (/[^\w./:=,+-]/.test(a) ? `'${a}'` : a)).join(' ')}`;
  console.log(`CENTS BENCH   ${command}`);
  const rep = { command, tables: {} };
  const out = value('out') ?? join(tmpdir(), 'cents-bench', 'out.json'); mkdirSync(dirname(out), { recursive: true });
  if (has('synthetic')) { synthetic(rep.tables); writeFileSync(out, JSON.stringify(rep)); console.log(`\n-> ${out}`); return; }
  if (has('report')) { const items = value('report').split(',').flatMap((f) => JSON.parse(readFileSync(f, 'utf8')).items); report(items, rep.tables); if (value('out')) writeFileSync(out, JSON.stringify(rep)); return; }
  const bench = value('bench') ?? join(homedir(), 'data/sync-bench'); const dir = join(bench, 'design'); const sets = value('set')?.split(',') ?? ['urmp', 'bach-violin', 'expressive-violin-written', 'mn-plain'];
  const jobs = []; const manifests = [];
  for (const set of readdirSync(dir).sort()) {
    if (!statSync(join(dir, set)).isDirectory() || !matches(set, sets)) continue;
    for (const f of readdirSync(join(dir, set)).filter((x) => x.endsWith('.json')).sort()) { const path = join(dir, set, f); const it = JSON.parse(readFileSync(path, 'utf8')); if (it?.wav && it.split === 'design') manifests.push({ path, id: it.id, set, wav: it.wav, n: it.truth.length }); }
  }
  const cache = value('cache') === 'none' ? null : value('cache') ?? join(dirname(out), 'cents-cache'); const srcHash = sourceHash();
  for (const m of manifests) {
    if (value('only') && !value('only').split(',').some((o) => m.id.includes(o))) continue;
    const mix = has('mix') ? manifests.filter((o) => o.set === m.set && o.wav !== m.wav && dirname(o.wav) === dirname(m.wav) && /AuSep_/.test(o.wav)).map((o) => o.wav) : null;
    if (has('mix') && !mix.length) continue; // no other design part of this piece
    jobs.push({ path: m.path, mix, f0: m.set === 'urmp', cache, srcHash, nearMiss: has('nearmiss'), n: m.n });
  }
  if (!jobs.length) { console.error('no items selected'); process.exit(2); }
  jobs.sort((a, b) => b.n - a.n);
  const t0 = Date.now(); const all = await runPool(jobs, Number(value('workers') ?? 6)); const items = all.filter((r) => r && !r.error);
  if (items.length < jobs.length) process.exitCode = 1;
  rep.items = items; writeFileSync(out, JSON.stringify(rep));
  console.log(`${items.length} of ${jobs.length} items   ${Math.round((Date.now() - t0) / 1000)} s`);
  if (!has('quiet')) report(items, rep.tables);
  writeFileSync(out, JSON.stringify(rep)); console.log(`\n-> ${out}`);
}

if (!isMainThread && workerData === 'cents-bench') parentPort.on('message', ({ k, job }) => { try { parentPort.postMessage({ k, result: runItem(job) }); } catch (e) { parentPort.postMessage({ k, error: String(e?.stack ?? e) }); } });
else if (isMainThread && process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e); process.exit(1); });
