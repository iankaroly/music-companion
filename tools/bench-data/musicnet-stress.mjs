// MUSICNET STRESS SETS for tools/free-bench.mjs: real recordings (CC-BY 4.0), each put through one known disturbance.
//
//   node tools/bench-data/musicnet-stress.mjs [--workers 12] [--ids 2217,2298] [--force]
//
// Reads ~/data/musicnet-cello and ~/data/musicnet-other (through click-accuracy.mjs, so the target-instrument rule and
// the registry are the same), writes ~/data/sync-bench/<design|exam>/mn-*/*.json and ~/data/sync-bench/audio/mn-*/*.wav.
// Split = click-accuracy's own: `design` recordings -> design, heldout + flute + hard -> exam. Everything is seeded by
// the recording id and the set name; a second run gives the same bytes.
//
//   mn-plain       the recording and its score
//   mn-rhythm03/07 the score's rhythm scrambled: every inter-onset gap x exp(0.3|0.7 x gaussian), order kept (audio untouched)
//   mn-norhythm    the score's rhythm removed: every event one beat long (audio untouched)
//   mn-x1.5 mn-x2  SYNTHETIC: the audio sped up with src/audio/stretch.js (the app's own WSOLA), pitch kept
//   mn-rubato      SYNTHETIC: the speed wanders smoothly (log-speed, three slow waves, within x0.61-x1.65)
//   mn-accel       SYNTHETIC: accelerandos, x0.7 to x1.65 over 15-30 s, then an easing back
//   mn-repeat      SPLICED: about every 15-30 s a bar (3-5 beats) is played again
//   mn-restart     SPLICED: the player stops mid-phrase, pauses 0.3-1 s, and starts again 4-16 beats earlier
//   mn-skip        SPLICED: 6-20 beats are left out
//   mn-silence     SPLICED: the player stops for 2-6 s and carries on from the same note
//   mn-mix         SPLICED: all four, one after another
// A splice is cut 25 ms before a label onset that has no other onset in the 100 ms before it, 10 ms crossfade, pauses are
// -66 dBFS noise. The cut is exact; the label under it is still MusicNet's (+/-50 ms).
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, readdirSync, renameSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { REC, paths, loadRecording, readScore, readTruth } from '../click-accuracy.mjs';
import { timeStretch } from '../../src/audio/stretch.js';

const BENCH = join(homedir(), 'data/sync-bench');
const SR_FADE = 0.01;
const LEAD = 0.025;

export function rng(text) {
  let s = 2166136261;
  for (const c of text) s = Math.imul(s ^ c.charCodeAt(0), 16777619) >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return { next, gauss, between: (a, b) => a + (b - a) * next() };
}

// ---------------------------------------------------------------------------
// score changes
// ---------------------------------------------------------------------------
const key = (b) => Math.round(b * 1e6);
export function scrambleRhythm(notes, sd, rand) {
  const beats = [...new Set(notes.map((n) => key(n.onsetBeats)))].sort((a, b) => a - b);
  const at = new Map(); const factor = new Map();
  let t = beats[0] / 1e6;
  beats.forEach((b, k) => {
    const f = Math.exp(sd * rand.gauss());
    at.set(b, t); factor.set(b, f);
    if (k + 1 < beats.length) t += ((beats[k + 1] - b) / 1e6) * f;
  });
  return notes.map((n) => ({ ...n, onsetBeats: at.get(key(n.onsetBeats)), durBeats: n.durBeats * factor.get(key(n.onsetBeats)) }));
}
export function removeRhythm(notes) {
  const beats = [...new Set(notes.map((n) => key(n.onsetBeats)))].sort((a, b) => a - b);
  const rank = new Map(beats.map((b, i) => [b, i]));
  return notes.map((n) => ({ ...n, onsetBeats: rank.get(key(n.onsetBeats)), durBeats: 1 }));
}

// ---------------------------------------------------------------------------
// audio changes. Each returns { audio, map } or { audio, truth }.
// ---------------------------------------------------------------------------
// stretch.js lays frame k (2048 samples, read at k*1024*speed) at k*1024, so a sample at the middle of a frame keeps its
// place in the frame: input x comes out at (x - 1024) / speed + 1024.
export function speedMap(speed, sr) { return (t) => (t * sr <= 1024 ? t : ((t * sr - 1024) / speed + 1024) / sr); }

// WSOLA as in stretch.js, with a speed that depends on where in the input we are. `points` are the true input -> output
// positions of every frame's middle, so the truth follows what was really laid down.
export function warp(input, speedAt) {
  const FRAME = 2048; const HOP = 1024; const SEARCH = 300; const CORR = 512;
  const win = new Float32Array(FRAME);
  for (let i = 0; i < FRAME; i++) win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FRAME - 1)));
  const nominals = [0];
  while (nominals[nominals.length - 1] + FRAME + SEARCH < input.length) { const p = nominals[nominals.length - 1]; nominals.push(p + HOP * speedAt(p)); }
  nominals.pop();
  const out = new Float32Array(nominals.length * HOP + FRAME);
  const from = [0]; const to = [0];
  let prev = 0;
  nominals.forEach((nom, k) => {
    let chosen = Math.round(nom);
    if (k > 0) {
      const natural = prev + HOP;
      let best = -Infinity; const base = chosen;
      for (let c = Math.max(0, base - SEARCH); c <= base + SEARCH; c++) {
        let corr = 0;
        for (let i = 0; i < CORR; i++) corr += input[c + i] * input[natural + i];
        if (corr > best) { best = corr; chosen = c; }
      }
    }
    for (let i = 0; i < FRAME; i++) out[k * HOP + i] += input[chosen + i] * win[i];
    prev = chosen;
    from.push(chosen + FRAME / 2); to.push(k * HOP + FRAME / 2);
  });
  return { audio: out, from, to };
}
export function mapper(from, to, sr) {
  return (t) => {
    const x = t * sr;
    if (x > from[from.length - 1]) return NaN;
    let lo = 0; let hi = from.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (from[m] <= x) lo = m; else hi = m; }
    return (to[lo] + ((x - from[lo]) / Math.max(1e-9, from[hi] - from[lo])) * (to[hi] - to[lo])) / sr;
  };
}
function rubato(rand, sr) {
  const waves = [[4, 8], [8, 14], [14, 25]].map(([a, b]) => ({ period: rand.between(a, b), phase: rand.between(0, 2 * Math.PI) }));
  return (p) => Math.exp(Math.max(-0.5, Math.min(0.5, 0.2 * waves.reduce((s, w) => s + Math.sin((2 * Math.PI * p) / sr / w.period + w.phase), 0))));
}
function accel(rand, sr, seconds) {
  const ramps = [];
  for (let t = 0; t < seconds;) { const d = rand.between(15, 30); ramps.push({ t, d }); t += d + 3; }
  return (p) => {
    const t = p / sr;
    let r = ramps[0];
    for (const q of ramps) if (q.t <= t) r = q;
    const u = t - r.t <= r.d ? (t - r.t) / r.d : 1 - (t - r.t - r.d) / 3;
    return Math.exp(-0.36 + 0.86 * Math.max(0, Math.min(1, u)));
  };
}

// The edit list: pieces of source time [a, b) and pauses, in playing order.
export function planEdits(kind, events, seconds, rand) {
  // events: [{ beat, t }] in score order. A cut needs a moment of its own: nothing started in the 100 ms before it, and
  // every event before it in the score has already begun.
  let latest = -Infinity;
  const ok = events.map((e) => { const fine = e.t - latest > 0.1 && e.t > 0.5; latest = Math.max(latest, e.t); return fine; });
  const find = (from, test) => { for (let k = from; k < events.length; k++) if (ok[k] && test(events[k])) return k; return -1; };
  const back = (from, test) => { for (let k = from; k >= 0; k--) if (ok[k] && test(events[k])) return k; return -1; };
  const list = []; const log = [];
  let cursor = 0; let target = rand.between(6, 14); let n = 0;
  const KINDS = ['repeat', 'restart', 'skip', 'silence'];
  for (;;) {
    const j = find(0, (e) => e.t >= target);
    if (j < 0) break;
    const what = kind === 'mix' ? KINDS[n % 4] : kind;
    let go = -1; let pause = 0;
    if (what === 'repeat') go = back(j - 1, (e) => events[j].beat - e.beat >= 3 && events[j].t - e.t >= 1);
    if (what === 'restart') { const b = rand.between(4, 16); go = back(j - 1, (e) => events[j].beat - e.beat >= b); pause = rand.between(0.3, 1); }
    if (what === 'skip') { const b = rand.between(6, 20); go = find(j + 1, (e) => e.beat - events[j].beat >= b); }
    if (what === 'silence') { go = j; pause = rand.between(2, 6); }
    const far = go >= 0 ? Math.abs(events[go].t - events[j].t) : Infinity;
    // a repeat or restart of more than 20 s, or one that reaches before what this stretch started with, is not a practice edit
    if (go < 0 || far > 20 || events[j].t - LEAD <= cursor) { target = events[j].t + 3; if (go < 0 && what === 'skip') break; continue; }
    list.push({ a: cursor, b: events[j].t - LEAD });
    if (pause) list.push({ pause });
    log.push({ what, at: events[j].beat, to: events[go].beat, pause: Math.round(pause * 100) / 100 });
    cursor = events[go].t - LEAD;
    target = Math.max(events[j].t, events[go].t) + rand.between(15, 30);
    n++;
  }
  list.push({ a: cursor, b: seconds });
  return { list, log };
}
export function renderEdits(input, sr, list, truth, rand) {
  const X = Math.round(SR_FADE * sr);
  const length = list.reduce((s, p) => s + (p.pause ? Math.round(p.pause * sr) : Math.round(p.b * sr) - Math.round(p.a * sr)) - X, X);
  const out = new Float32Array(length);
  const rows = []; const count = new Map();
  let at = 0;
  for (const [k, p] of list.entries()) {
    const from = p.pause ? 0 : Math.round(p.a * sr);
    const n = p.pause ? Math.round(p.pause * sr) : Math.round(p.b * sr) - from;
    const pos = k ? at - X : 0;
    for (let i = 0; i < n; i++) {
      const g = k && i < X ? i / X : k + 1 < list.length && i >= n - X ? (n - i) / X : 1;
      out[pos + i] += g * (p.pause ? 0.0005 * rand.gauss() : (input[from + i] ?? 0));
    }
    if (!p.pause) {
      for (const t of truth) {
        if (t.start < p.a || t.start >= p.b) continue;
        const occurrence = count.get(t.scoreId) ?? 0;
        count.set(t.scoreId, occurrence + 1);
        rows.push({ scoreId: t.scoreId, start: pos / sr + t.start - from / sr, end: pos / sr + Math.min(t.end, p.b) - from / sr, occurrence });
      }
    }
    at = pos + n;
  }
  return { audio: out, truth: rows };
}

// ---------------------------------------------------------------------------
// one recording
// ---------------------------------------------------------------------------
function writeWav(file, x, sr) {
  const buf = Buffer.alloc(44 + x.length * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + x.length * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(x.length * 2, 40);
  let peak = 0;
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  const g = peak > 0.999 ? 0.999 / peak : 1;
  for (let i = 0; i < x.length; i++) buf.writeInt16LE(Math.round(x[i] * g * 32767), 44 + i * 2);
  writeFileSync(`${file}.part`, buf);
  renameSync(`${file}.part`, file);
}

const round = (x) => Math.round(x * 1e6) / 1e6;

function build(id, force) {
  const rec = REC[id];
  const { rows, samples, sr } = loadRecording(id);
  const seconds = samples.length / sr;
  const clean = readScore(rows);
  const times = readTruth(rows);
  const score = clean.map((n) => ({ id: `n${n.row}`, midi: n.midi, onsetBeats: n.onsetBeats, durBeats: n.durBeats }));
  const truth = clean.map((n) => ({ scoreId: `n${n.row}`, start: times[n.row].start, end: times[n.row].end, occurrence: 0 }));
  const split = rec.split === 'design' ? 'design' : 'exam';
  const save = (set, { scoreNotes = score, rowsOut = truth, wav = paths(id).wav, synthetic = null, extra = {} }) => {
    const dir = join(BENCH, split, set);
    mkdirSync(dir, { recursive: true });
    const name = `${set}-${id}`;
    const item = {
      id: name, set, split, instrument: rec.instrument, group: rec.group, source: `musicnet-${id}`, wav, a4: 440,
      scoreNotes, truth: rowsOut.map((t) => ({ ...t, start: round(t.start), end: round(t.end) })).sort((a, b) => a.start - b.start),
      labelQuality: 'auto', labelNote: `MusicNet: score aligned to the audio by dynamic time warping and checked by musicians, good to about +/-50 ms.${synthetic ? ` ${synthetic}` : ''}`,
      synthetic, license: 'CC-BY 4.0 (MusicNet)', licenseUse: 'ok', ...extra,
    };
    writeFileSync(join(dir, `${name}.json`), JSON.stringify(item));
  };
  const audioFile = (set) => { const dir = join(BENCH, 'audio', set); mkdirSync(dir, { recursive: true }); return join(dir, `${id}.wav`); };
  const withAudio = (set, make, synthetic) => {
    const wav = audioFile(set); const json = join(BENCH, split, set, `${set}-${id}.json`);
    if (!force && existsSync(wav) && existsSync(json)) return;
    const { audio, rowsOut, extra } = make(rng(`${id}|${set}`));
    writeWav(wav, audio, sr);
    const edge = audio.length / sr;
    save(set, { wav, synthetic, extra, rowsOut: rowsOut.filter((t) => Number.isFinite(t.start) && t.start < edge - 0.02).map((t) => ({ ...t, end: Number.isFinite(t.end) ? Math.max(t.start, Math.min(t.end, edge)) : edge })) });
  };
  const mapped = (f) => truth.map((t) => ({ ...t, start: f(t.start), end: f(t.end) }));

  save('mn-plain', {});
  for (const [set, sd] of [['mn-rhythm03', 0.3], ['mn-rhythm07', 0.7]]) save(set, { scoreNotes: scrambleRhythm(score, sd, rng(`${id}|${set}`)), synthetic: `The SCORE's rhythm is scrambled (log-sd ${sd}, order kept); the audio is the real recording.` });
  save('mn-norhythm', { scoreNotes: removeRhythm(score), synthetic: "The SCORE's rhythm is removed (one beat per event); the audio is the real recording." });
  for (const [set, speed] of [['mn-x1.5', 1.5], ['mn-x2', 2]]) withAudio(set, () => ({ audio: timeStretch(samples, sr, speed), rowsOut: mapped(speedMap(speed, sr)) }), `SYNTHETIC: the real recording sped up x${speed} by src/audio/stretch.js (WSOLA, +/-7 ms, smears very short notes); nobody played this fast.`);
  for (const set of ['mn-rubato', 'mn-accel']) {
    withAudio(set, (rand) => {
      const w = warp(samples, set === 'mn-rubato' ? rubato(rand, sr) : accel(rand, sr, seconds));
      return { audio: w.audio, rowsOut: mapped(mapper(w.from, w.to, sr)) };
    }, `SYNTHETIC: the real recording time-warped (${set === 'mn-rubato' ? 'wandering speed x0.61-1.65' : 'accelerandos x0.7-1.65'}) by a variable-speed WSOLA; truth follows the frames actually laid down.`);
  }
  // one event per score beat, at the first start of its notes
  const first = new Map();
  for (const n of clean) { const t = times[n.row].start; const k = key(n.onsetBeats); if (!first.has(k) || t < first.get(k)) first.set(k, t); }
  const events = [...first].sort((a, b) => a[0] - b[0]).map(([b, t]) => ({ beat: b / 1e6, t }));
  for (const kind of ['repeat', 'restart', 'skip', 'silence', 'mix']) {
    withAudio(`mn-${kind}`, (rand) => {
      const { list, log } = planEdits(kind, events, seconds, rand);
      const r = renderEdits(samples, sr, list, truth, rand);
      return { audio: r.audio, rowsOut: r.truth, extra: { edits: log } };
    }, 'SPLICED from the real recording (10 ms crossfades, cut 25 ms before a label onset); the edit is exact, the labels under it are MusicNet\'s.');
  }
}

// ---------------------------------------------------------------------------
// driver + SPLITS.md
// ---------------------------------------------------------------------------
function writeSplits() {
  const file = join(BENCH, 'SPLITS.md');
  const names = (f) => Object.values(REC).filter(f).map((r) => `${r.id} (${r.group})`).join(', ');
  const block = `<!-- musicnet-stress start -->
## MusicNet stress sets (mn-*), written by tools/bench-data/musicnet-stress.mjs

Split by recording, the same as tools/click-accuracy.mjs; every mn-* set of a recording is in the recording's split.

- design: ${names((r) => r.split === 'design')}
- exam: ${names((r) => r.split !== 'design')}

By piece: no piece is in both. By performer: cello Suite 3 (design) and Suite 4 (exam) come from the same source
(MusicNet metadata says European Archive and names no player), so treat them as one cellist; violin exam (Colbentston, Garner), flute and accompanied cello share no player with design.
The flute and accompanied-cello exam groups have no counterpart in design.
Exam mn-plain is NOT a fresh exam for the hybrid aligner: these recordings' per-recording numbers have been looked at
since it was built (docs/reader-handover.md), so treat them as held-out, not as untouched.
<!-- musicnet-stress end -->
`;
  const old = existsSync(file) ? readFileSync(file, 'utf8') : '# sync-bench splits\n\n';
  const re = /<!-- musicnet-stress start -->[\s\S]*<!-- musicnet-stress end -->\n/;
  writeFileSync(file, re.test(old) ? old.replace(re, block) : `${old.trimEnd()}\n\n${block}`);
}

async function main() {
  const argv = process.argv.slice(2);
  const value = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
  const force = argv.includes('--force');
  if (value('one')) { build(Number(value('one')), force); return; }
  const ids = value('ids')?.split(',').map(Number) ?? Object.keys(REC).map(Number);
  let next = 0; let failed = 0;
  await Promise.all(Array.from({ length: Number(value('workers', 12)) }, async () => {
    while (next < ids.length) {
      const id = ids[next++];
      await new Promise((res) => spawn(process.execPath, [fileURLToPath(import.meta.url), '--one', String(id), ...(force ? ['--force'] : [])], { stdio: 'inherit' }).on('exit', (code) => { if (code) { failed++; console.error(`${id} failed`); } res(); }));
    }
  }));
  writeSplits();
  let bytes = 0; let files = 0;
  const dir = join(BENCH, 'audio');
  for (const s of readdirSync(dir).filter((x) => x.startsWith('mn-'))) for (const f of readdirSync(join(dir, s))) { bytes += statSync(join(dir, s, f)).size; files++; }
  console.log(`${ids.length} recordings, ${failed} failed; generated audio: ${files} files, ${(bytes / 1e9).toFixed(2)} GB in ${dir}/mn-*`);
  if (failed) process.exit(1);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
