// ONE PATH WITH JUMPS: a take that begins anywhere, stops anywhere, pauses, goes back, skips ahead.
//
// WHY. The pairing and the hybrid (gap-path.js) both take for granted that the recording is the score from its first note
// to its last. A minute of a four-minute piece is then stretched over all four, and a note played twice has one time.
//
// HOW (plain JS, no model, no training; 0.1 s per minute of audio on a laptop on top of the evidence):
//   1. ONE VITERBI PATH over the whole take, in steps of two evidence frames (23 ms). Its states are "note e sounds",
//      "stopped at note e" (silence, noise, a sound that is not the score) and "not on the score at all". It may stay, go on
//      to the next note, step over one, stop and carry on, or JUMP: a short one (back or forward, `near`) or a long one
//      (`jump`). It may begin and end at any note. Pitch order decides: no note is charged for how long it lasts.
//      With `wrong` set, a second reading lets a note be played WRONG: the path goes on to it where the segmenter heard some
//      other sound begin, so a wrong note or three keep the path in its place instead of sending it off elsewhere. That
//      reading may only redraw what the first one already believes (`withWrong`; off by default).
//   2. What moves it: the frame evidence of the note's pitches, what the segmenter heard (a weak vote: the frames are the
//      better witness), and above all whether that evidence RISES where the path turns to a note. Going on to a note that
//      does not begin costs more than it pays, which is what stops the path from running through notes nobody played.
//   3. BELIEF. A path can be drawn through any recording. `believe` throws out a run, or the whole take, that has not the
//      shape of something played (another piece, a resonance after the last note).
//   4. TIMES. Each run (from one jump to the next) is a piece of score and a piece of recording that belong together, and is
//      handed to the pairing, the estimate and the gap path exactly as if it were a take of its own. The path's own times
//      come along as a second place to look (`nominal`), as a veto on an anchor that is somewhere else (`anchorFar`), and,
//      where the take has shown that it does not keep the written rhythm (`strayOf`), as how long a note is expected to last.
//   A note no run has gets null; a note in two runs gets both times.
//
// WHAT IT NEVER READS: a label, a recording id, a tempo.
import { eventsOf, riseAt, frameEvidence, hybridClicks } from './gap-path.js';

export const JUMP_DEFAULTS = Object.freeze({
  // the path
  step: 2,           // evidence frames per step ...
  cells: 5e7,        // ... more where the take times the score would need more bytes than this (one per note and step)
  theta: 0.5,        // the evidence at which a step speaks neither for nor against a note
  heardWeight: 0.2,  // the segmenter heard this note at this step
  heardMiss: 0.1,    // ... or another one
  heardOn: 0.1,      // ... or this note beginning here
  quietDb: 40,       // a step this far under the take's loud end is silence: no note sounds in it
  quiet: 0.3,
  noteFrames: 9,     // evidence counts per NOTE: a take whose notes are longer than this many steps has it scaled down, or one
  scaleMin: 0.2,     // three-second note could pay for a jump
  advance: 1.3,      // going on to a note costs this ...
  onset: 3,          // ... and pays this times how much its evidence rises here (0 to 1)
  skip: 2.5,         // stepping over one note
  rest: 0.6,         // stopping
  near: 20,          // a jump of at most `nearSpan` notes: about six well-heard notes' worth
  nearSpan: 96,
  jump: 80,          // a longer one: under this the wrong notes of one take (mn-wrong-2222) sent it to another copy of the passage
  startAt: 6,        // beginning anywhere but at the first note
  wrong: null,       // OFF. A number turns on WRONG NOTES: a note played at another pitch costs this (2.5 = what stepping over one
                     // costs) on top of going on to it, and pays for a sound the segmenter heard begin there, of any pitch. Above
                     // onset - advance, so a chain of wrong notes never pays by itself. Only inside runs already believed
                     // without it (`withWrong`), and never changes how free the take's rhythm is judged. MEASURED round 3
                     // (wave 3 sync REPORT.md), 2.5: --control wrong null counts identical on all four wrong controls (mn-*
                     // 100%, urmp 11568 of 12945, both loop benches); score notes outside the loop given a time: bench 2
                     // identical (4451), bench 1 3641 -> 3642 (one note, inside a run already believed and timed without
                     // it); design within 0.25 of off on every set (x2 sets lose up to 0.24); synthetic 40/50% wrong 52/35
                     // -> 64/48% placed right; synthetic other tune of 60 notes 192 -> 213 clicks; real loop benches flat,
                     // so it stays off. Anywhere in the path (round 1) it was 88/76% but let another piece through (null
                     // mn-plain 100 -> 92.7, urmp 89.4 -> 82.6).
  wrongShare: 0.5,   // a run with more wrong notes than right ones is not believed: pitch order no longer says which is which
  // belief
  takeQuality: 1.45, runQuality: 0.7, minRun: 6, shortQuality: 1.2,
  nearAgain: 6,      // the take is read a second time with short jumps at this price (a short passage over and over), and
  startAgain: 2,     // beginning anywhere at this one (the second of two copies), ...
  againGain: 0.2,    // ... and that reading stands where it is believed this much more,
  againAlone: 2,     // or, of a take that is not believed as it stands, where it is believed beyond doubt (another piece got to 1.95, design)
  passEm: 0.05, passRise: 0.45, passSteps: 2.5, passRun: 6, // a stretch of notes the path only ran through (`unheard`)
  // times
  lead: 0.06,        // seconds of recording before a run that belong to it
  slack: 2,          // a single run within this many notes of both ends is the whole piece
  nominal: true,
  anchorFar: 0.4,    // an anchor this far (s) from the path is not one
  anchorAt: 0.05,    // where in time a stamp sits against the path's step
  strayLow: 0.5, strayHigh: 0.9, // `strayOf` from "keeps the rhythm" to "does not"
  trustMin: 0.4,     // how much the written length still says then (1 = all)
  strayNear: 0.12,   // ... and a heard note this near (s) to the path is then an anchor, whatever the beat line says
  inRun: true,       // an estimated time outside its run's stretch of the recording is replaced by the path's moment
  fillNull: false,   // OFF. true: no time at all is replaced too, where most (fillTold) of what was heard in the run is what the
  fillTold: 0.5,     // path says. MEASURED (wave 3 sync REPORT.md): short loops on MusicNet gain (mn-x8-8 press ok +7, x3-8 +13) but
                     // --control wrong on urmp lets another piece through (null 89.4 -> 88.1): the told gate does not tell them apart.
  attack: false,     // true (or attack-snap.js options): a placed note that came out of near silence is put on its own attack (gap-path.js `attack`)
  repeats: false,    // true (or repeat-attack.js options): placed notes that repeat the pitch before them go on its re-attacks (gap-path.js `repeats`)
  gap: {},           // options of gap-path.js
});

// How much each step says for each distinct pitch set of the score (`ems`) and how much it begins there (`rises`).
function evidenceOf({ F, events, heard, samples, sampleRate, o, step, T, at, tOf }) {
  // a pitch that never sounds in this take has its own noise stretched to 0..1 (frameEvidence): put it back down
  const med = [...F.tops].sort((a, b) => a - b)[F.tops.length >> 1];
  const gain = F.tops.map((x, p) => Math.min(1, Math.max(0, x - F.bottoms[p]) / Math.max(1e-6, 0.7 * (med - F.bottoms[p]))));
  const any = new Uint8Array(T);
  const by = new Map();
  for (const n of heard) {
    const m = Math.round(n.midi);
    if (!by.has(m)) by.set(m, { on: new Uint8Array(T), begins: new Uint8Array(T) });
    const a = Math.max(0, tOf(n.start)); const b = Math.min(T - 1, tOf(n.end ?? n.start));
    for (let t = a; t <= b; t++) { any[t] = 1; by.get(m).on[t] = 1; }
    const s = tOf(n.start);
    for (let t = s - 1; t <= s + 1; t++) if (t >= 0 && t < T) by.get(m).begins[t] = 1;
  }
  const silent = new Uint8Array(T);
  if (samples) {
    const db = new Float32Array(T);
    const half = Math.round(0.03 * sampleRate);
    for (let t = 0; t < T; t++) {
      const c = Math.round(at(t) * sampleRate); let s = 0; let k = 0;
      for (let i = Math.max(0, c - half); i < Math.min(samples.length, c + half); i += 2) { s += samples[i] * samples[i]; k++; }
      db[t] = 10 * Math.log10(s / Math.max(1, k) + 1e-12);
    }
    const loud = Float32Array.from(db).sort()[Math.floor(T * 0.9)];
    for (let t = 0; t < T; t++) if (db[t] < loud - o.quietDb) silent[t] = 1;
  }
  // WHAT A WRONG NOTE IS PAID FOR: a sound the segmenter heard begin at this step, of whatever pitch. Not the frames: a
  // broadband rise lasts several steps and would let the path turn to the wrong note anywhere in them; and one step only, or
  // three wrong notes in a row could all be paid for by the first one's start.
  const anyRise = new Float32Array(T);
  if (o.wrong != null) for (const n of heard) { const t = tOf(n.start); if (t >= 0 && t < T && !silent[t]) anyRise[t] = 1; }
  const classes = new Map();
  const cls = new Int32Array(events.length);
  const ems = []; const rises = [];
  events.forEach((event, e) => {
    const rows = event.pitchRows;
    const key = rows.join(',');
    if (!classes.has(key)) {
      classes.set(key, ems.length);
      const em = new Float32Array(T); const rise = new Float32Array(T);
      const sounds = rows.map((r) => by.get(F.midis[r])).filter(Boolean);
      for (let t = 0; t < T; t++) {
        // the best of a chord's pitches: a chord is bowed or rolled, and its low notes are gone long before its top one
        let top = 0; let up = 0;
        for (const r of rows) {
          let x = 0;
          for (let d = 0; d < step; d++) x += Math.min(1, F.ev[r][t * step + d]) * gain[r];
          if (x / step > top) top = x / step;
        }
        for (let d = 0; d < step; d++) up = Math.max(up, riseAt(F, rows, t * step + d));
        const said = sounds.some((x) => x.on[t]) ? o.heardWeight : any[t] ? -o.heardMiss : 0;
        em[t] = silent[t] ? -o.quiet : top - o.theta + said;
        rise[t] = (silent[t] ? 0 : Math.min(1, up)) + (sounds.some((x) => x.begins[t]) ? o.heardOn : 0);
      }
      ems.push(em); rises.push(rise);
    }
    cls[e] = classes.get(key);
  });
  return { ems, rises, cls, anyRise, silent };
}

// The path through the evidence: [{ e, from, to, how, wrong? }], event e sounding over steps [from, to]; how = how the path came
// to it (1-4 from a note before, 5 from a stop at the same note, 6 and 7 by a jump, 8 the first); wrong = it was played at
// another pitch (a sound began there, not this note's).
function viterbi({ ems, rises, cls, anyRise, silent, M, T, o, scale }) {
  const W_ON = o.wrong != null;
  let V = new Float32Array(M).fill(-1e9); let R = new Float32Array(M).fill(-1e9); // sounding; stopped
  let W = new Float32Array(M).fill(-1e9); // sounding at another pitch
  let V2 = new Float32Array(M); let R2 = new Float32Array(M); let W2 = new Float32Array(M).fill(-1e9);
  // Per cell: low bits = where V came from, bit 4 = R came from V, bits 5-6 = where W came from, bit 7 = R came from W. The
  // only source of a jump is the best place on the score one step before, so one number per step is kept for that, not one
  // per cell.
  const bp = new Uint8Array(M * T);
  const bestAt = new Int32Array(T).fill(-1); // the best state after step t: event * 3, + 1 if stopped there, + 2 if wrong
  const left = new Int32Array(T).fill(-1);   // "not on the score" at step t was come to from this state; -1 = was there already
  let J = -1e9; // not on the score
  let best = -1e9;
  for (let t = 0; t < T; t++) {
    const from = t > 0 ? Math.floor(bestAt[t - 1] / 3) : -1;
    const was = best; const J0 = J;
    best = -1e9;
    const wrongOn = W_ON ? o.onset * anyRise[t] - o.advance - o.wrong : 0;
    const wrongEm = W_ON && silent[t] ? -o.quiet * scale : 0;
    for (let e = 0; e < M; e++) {
      const c = cls[e];
      const on = o.onset * rises[c][t] - o.advance;
      let v = (e === 0 ? 0 : -o.startAt) + on; let b = 8;
      if (t > 0) {
        let x = V[e]; if (x > v) { v = x; b = 0; }
        x = R[e] + on; if (x > v) { v = x; b = 5; }
        if (e > 0) { x = V[e - 1] + on; if (x > v) { v = x; b = 1; } x = R[e - 1] + on; if (x > v) { v = x; b = 2; } }
        if (e > 1) { x = V[e - 2] + on - o.skip; if (x > v) { v = x; b = 3; } x = R[e - 2] + on - o.skip; if (x > v) { v = x; b = 4; } }
        if (W_ON && e > 0) { x = W[e - 1] + on; if (x > v) { v = x; b = 9; } }
        if (Math.abs(e - from) <= o.nearSpan) { x = was - o.near + on; if (x > v) { v = x; b = 7; } }
        x = J0 - o.jump / 2 + on; if (x > v) { v = x; b = 6; }
      }
      const stop = t > 0 ? V[e] - o.rest : -1e9;
      V2[e] = v + scale * ems[c][t];
      if (t > 0 && R[e] >= stop) R2[e] = R[e]; else { R2[e] = stop; b |= 16; }
      if (W_ON && t > 0) {
        const stopW = W[e] - o.rest;
        if (stopW > R2[e]) { R2[e] = stopW; b = (b & ~16) | 128; }
        let w = W[e]; let wb = 0;
        if (e > 0) {
          let x = V[e - 1] + wrongOn; if (x > w) { w = x; wb = 1; }
          x = R[e - 1] + wrongOn; if (x > w) { w = x; wb = 2; }
          x = W[e - 1] + wrongOn; if (x > w) { w = x; wb = 3; }
        }
        W2[e] = w + wrongEm;
        b |= wb << 5;
      }
      bp[t * M + e] = b;
      if (V2[e] > best) { best = V2[e]; bestAt[t] = 3 * e; }
      if (R2[e] > best) { best = R2[e]; bestAt[t] = 3 * e + 1; }
      if (W_ON && W2[e] > best) { best = W2[e]; bestAt[t] = 3 * e + 2; }
    }
    if (t > 0 && was - o.jump / 2 > J0) { J = was - o.jump / 2; left[t] = bestAt[t - 1]; }
    [V, V2] = [V2, V]; [R, R2] = [R2, R]; [W, W2] = [W2, W];
  }
  const visits = [];
  let t = T - 1; let end = t; let e = -1;
  let state = 'none';
  const land = (s) => { e = Math.floor(s / 3); state = ['sounds', 'stopped', 'wrong'][s % 3]; };
  if (best > 0) land(bestAt[t]);
  while (t >= 0 && state !== 'none') {
    if (state === 'away') { const s = left[t]; t--; if (s >= 0) { land(s); end = t; } continue; }
    const code = bp[t * M + e];
    if (state === 'stopped') { if (code & 16) { state = 'sounds'; end = t - 1; } else if (code & 128) { state = 'wrong'; end = t - 1; } t--; continue; }
    if (state === 'wrong') {
      const wb = (code >> 5) & 3;
      if (wb === 0) { t--; continue; }
      visits.push({ e, from: t, to: end, how: wb === 2 ? 2 : 1, wrong: true });
      t--; end = t; e -= 1;
      state = wb === 1 ? 'sounds' : wb === 2 ? 'stopped' : 'wrong';
      continue;
    }
    const b = code & 15;
    if (b === 0) { t--; continue; }
    visits.push({ e, from: t, to: end, how: b === 9 ? 1 : b });
    t--; end = t;
    if (b === 1) e -= 1;
    else if (b === 2) { e -= 1; state = 'stopped'; } else if (b === 3) e -= 2;
    else if (b === 4) { e -= 2; state = 'stopped'; } else if (b === 5) state = 'stopped';
    else if (b === 6) state = 'away';
    else if (b === 7) land(bestAt[t]);
    else if (b === 9) { e -= 1; state = 'wrong'; }
    else state = 'none';
  }
  visits.reverse();
  return { visits, score: best };
}

export function jumpPath({ F, events, heard = [], samples, sampleRate, options = {} }) {
  const o = { ...JUMP_DEFAULTS, ...options };
  const M = events.length;
  const step = Math.max(o.step, Math.ceil((F.frames * M) / o.cells));
  const T = Math.floor(F.frames / step);
  if (!M || T < 2) return null;
  const at = (t) => F.centre(t * step + (step - 1) / 2);
  const tOf = (sec) => Math.round(((sec - F.frameSeconds / 2) / F.hop - (step - 1) / 2) / step);
  const { ems, rises, cls, anyRise, silent } = evidenceOf({ F, events, heard, samples, sampleRate, o, step, T, at, tOf });
  const E = { ems, rises, cls, anyRise, silent, M, T };
  // the reading every take gets has no wrong notes; `wrong` is a second reading, asked only inside what this one believes
  const plain = o.wrong == null ? o : { ...o, wrong: null };
  let { visits, score } = viterbi({ ...E, o: plain, scale: 1 });
  let sounding = 0; let n = 0;
  for (const v of visits) { sounding += v.to - v.from + 1; if (v.how !== 5) n++; }
  const scale = Math.max(o.scaleMin, Math.min(1, (o.noteFrames * n) / Math.max(1, sounding)));
  if (scale < 0.95) ({ visits, score } = viterbi({ ...E, o: plain, scale }));
  // the same evidence read again with other prices
  const again = (more) => ({ ...path, ...viterbi({ ...E, o: { ...o, ...more }, scale }) });
  const path = { visits, at, tOf, ems, cls, rises, anyRise, T, score, scale, hop: F.hop * step, again };
  return path;
}

// Runs of the path: what was played from one jump to the next. [{ first, last (events), from, to (seconds), visits }]
export function runsOf(path) {
  const runs = [];
  let run = null;
  for (const v of path.visits) {
    if (!run || v.how >= 6) { run = { first: v.e, last: v.e, from: path.at(v.from), to: path.at(v.to), visits: [] }; runs.push(run); }
    run.last = v.e; run.to = path.at(v.to); run.visits.push(v);
  }
  return runs;
}

// The frames of F from `from` to `to` seconds, as evidence of its own.
function cut(F, from, to) {
  const a = Math.max(0, Math.min(F.frames - 1, Math.round((from - F.frameSeconds / 2) / F.hop)));
  const b = Math.max(a + 1, Math.min(F.frames, Math.round((to - F.frameSeconds / 2) / F.hop) + 1));
  return {
    ...F, frames: b - a, at: a * F.hop,
    ev: F.ev.map((r) => r.subarray(a, b)), flux: F.flux.subarray(a, b),
    top1: F.top1.subarray(a, b), top1row: F.top1row.subarray(a, b), top2: F.top2.subarray(a, b),
  };
}

// WAS THIS RUN PLAYED? A path can always be drawn: any recording has some of the right pitches somewhere. What another
// piece does not have is every note beginning where the path turns to it (rise), sounding for as long as the path stays on
// it (few `thin` notes), and being the best pitch of the score to be on (share). 0 to 2; a real run is about 1.45, a run
// of another piece about 0.8 (tools/free-bench.mjs --control wrong, design). A WHOLE TAKE is asked one thing more, of a
// witness that has nothing to do with the frames: how much of what the segmenter heard is what the path says (`told`, 0 to
// 1, added). About 0.85 for a real take however short, 0.2 for another piece; by the frames alone one in ten short takes
// (5-30 notes) was refused at the same strictness (design, 2026-12-02).
function believe(path, runs, o, heard, pitchesOf) {
  const top = new Float32Array(path.T);
  for (const em of path.ems) for (let t = 0; t < path.T; t++) if (em[t] > top[t]) top[t] = em[t];
  let sum = 0; let all = 0;
  // (no reading this is asked about has wrong notes: those are weighed by `ownRun`, inside runs believed here)
  for (const run of runs) {
    let em = 0; let best = 0; let rise = 0; let thin = 0; let n = 0;
    for (const v of run.visits) {
      let m = 0;
      for (let t = v.from; t <= v.to; t++) { m += path.ems[path.cls[v.e]][t]; best += top[t]; }
      em += m;
      if (v.how === 5) continue;
      n++; rise += path.rises[path.cls[v.e]][v.from];
      if (m < 0) thin++;
    }
    run.quality = best > 0 && n ? rise / n + em / best - thin / n : 0;
    sum += run.quality * n; all += n;
    run.count = n;
  }
  const said = told(path, heard, pitchesOf);
  const quality = (all ? sum / all : 0) + said;
  if (quality < o.takeQuality) return { kept: [], quality };
  const good = runs.filter((r) => r.quality >= o.runQuality);
  const long = good.filter((r) => r.count >= o.minRun);
  // a run too short to be believed by itself is, as another playing of what one that is long enough has played
  const kept = good.filter((r) => r.count >= o.minRun || (r.count >= 3 && r.quality >= o.shortQuality && long.some((x) => x.first <= r.first && r.last <= x.last)));
  // a bar or two over and over may have no run that long: then the ones there are
  return { kept: kept.length ? kept : runs.length === 1 ? runs : good.filter((r) => r.count >= 3), quality };
}

// A RUN OF THE READING WITH WRONG NOTES, believed on its RIGHT notes alone: rise, evidence and thinness of the visits at the
// note's own pitch, as `believe` weighs any run; the wrong ones say nothing for it. Wrong notes at either end are cut off:
// with no right note beyond them nothing says they belong to this run; so is what lies outside the written notes lo..hi.
// Returns the run trimmed, with `own` (0 to 2), `count` (right notes) and `w` (wrong ones), or null.
export function ownRun(path, run, top, lo = 0, hi = Infinity) {
  const isNote = (v) => v.how !== 5;
  let a = 0; let b = run.visits.length - 1;
  const out = (v) => v.wrong || !isNote(v) || v.e < lo || v.e > hi;
  while (a <= b && out(run.visits[a])) a++;
  while (b >= a && out(run.visits[b])) b--;
  if (a > b) return null;
  const visits = run.visits.slice(a, b + 1);
  let em = 0; let best = 0; let rise = 0; let thin = 0; let n = 0; let w = 0;
  for (const v of visits) {
    if (v.wrong) { w++; continue; }
    let m = 0;
    for (let t = v.from; t <= v.to; t++) { m += path.ems[path.cls[v.e]][t]; best += top[t]; }
    em += m;
    if (!isNote(v)) continue;
    n++; rise += path.rises[path.cls[v.e]][v.from];
    if (m < 0) thin++;
  }
  const first = visits[0]; const last = visits[visits.length - 1];
  return {
    first: first.e, last: last.e, from: path.at(first.from), to: path.at(last.to), visits,
    own: best > 0 && n ? rise / n + em / best - thin / n : 0, count: n, w,
  };
}

// The written notes a run has at their own pitch and sounding (the path on them, their evidence for them): each once.
function soundingIn(path, runs) {
  const out = new Set();
  for (const run of runs) {
    for (const v of run.visits) {
      if (v.wrong || v.how === 5) continue;
      let m = 0;
      for (let t = v.from; t <= v.to; t++) m += path.ems[path.cls[v.e]][t];
      if (m >= 0) out.add(v.e);
    }
  }
  return out.size;
}

const meets = (a, b) => a.from <= b.to && a.to >= b.from && a.first <= b.last && a.last >= b.first;

// Whether `b` (a run of the reading with wrong notes, from `ownRun`) may stand for the believed runs it meets (`inside`), with
// `rest` the other believed runs and `sounds` = [what it accounts for, what they did] (see `withWrong`). Exported for its tests.
export function redraws(b, inside, rest, [sounds, theirs], o, tol = 0.25 /* s: a believed run's ends may sit a step or two outside */) {
  if (!b || !b.w || !inside.length) return false;
  // believed on its right notes alone, as strictly as a short run that needs help is, and long enough to be believed alone
  if (b.own < o.shortQuality || b.count < o.minRun) return false;
  if (b.w > o.wrongShare * (b.count + b.w)) return false;
  // it holds them: they lie in its time span ...
  if (!inside.every((a) => meets(a, b) && a.from >= b.from - tol && a.to <= b.to + tol)) return false;
  // ... and takes no stretch of the recording that a believed run of other notes already accounts for: one moment is one place
  // in the score (--control wrong on the loop bench: another recording against u-x3-30-urmp-24-3-va-0.3, two believed runs of
  // chance matches joined across the time of five others, 6 of 90 notes given a time -> 90)
  if (rest.some((a) => a.from < b.to - tol && a.to > b.from + tol)) return false;
  if (sounds < theirs) return false;
  const held = inside.reduce((x, a) => x + a.count, 0);
  return b.own > inside.reduce((x, a) => x + a.quality * a.count, 0) / Math.max(1, held);
}

// WRONG NOTES, ONLY WHERE THE TAKE IS ALREADY BELIEVED. A wrong-note state anywhere lets another piece through: a path of
// chance right notes bridged by "wrong" ones is a path through anything (wave 3 sync REPORT.md: --control wrong null rate
// mn-plain 100 -> 92.7, urmp 89.4 -> 82.6). So the reading without wrong notes decides WHETHER and WHERE the take is this
// piece, as it always has, and the reading with them may only redraw a stretch inside that. A run of it replaces the believed
// runs it holds when
//   - it is believed on its own right notes as strictly as a run that needs help is (`shortQuality`, `minRun`),
//   - it has no more wrong notes than right ones (`wrongShare`),
//   - it accounts for at least as many sounds as they did together (a right note sounding, or a wrong one, which began where
//     a sound began; against their notes sounding),
//   - and it is believed more than they were (a wrong note the plain reading ran through is a thin note there).
// It is cut to their written notes and may not take time that another believed run accounts for: each of those two closed a
// leak found on a --control wrong run (REPORT.md round 2). A take refused whole stays refused whole; a run that meets a
// believed one without holding it changes nothing. How free the take's rhythm is (`strayOf`) is read before, on the plain
// runs: read on the redrawn ones it let another recording through (round 3, at `jumpClicks`). The rules are `redraws`; of
// them only the cut, the time rule and the rhythm closed a leak measured on a bench; shortQuality, minRun, wrongShare, the
// sounds and the belief rule have unit tests but no measured effect on any control or design set at 2.5 (round 2 review).
function withWrong(first, kept, o) {
  const B = first.again({ wrong: o.wrong });
  const top = new Float32Array(B.T);
  for (const em of B.ems) for (let t = 0; t < B.T; t++) if (em[t] > top[t]) top[t] = em[t];
  let out = [...kept];
  let used = 0;
  for (const run of runsOf(B)) {
    if (!run.visits.some((v) => v.wrong)) continue; // no wrong note: nothing the plain reading could not say
    // the believed runs it meets, and the run cut to the written notes between their first and their last: it may redraw
    // what they hold and join them up, never reach past them (another piece's recording, believed in part against the score
    // of urmp-10-1-tpt in --control wrong, was carried on twelve written notes further)
    const inside = out.filter((a) => meets(a, run));
    if (!inside.length) continue;
    const b = ownRun(B, run, top, Math.min(...inside.map((a) => a.first)), Math.max(...inside.map((a) => a.last)));
    if (!b) continue;
    const rest = out.filter((a) => !inside.includes(a));
    if (!redraws(b, inside, rest, [soundingIn(B, [b]) + b.w, soundingIn(B, inside)], o)) continue;
    out = [...rest, { ...b, quality: b.own }].sort((x, y) => x.from - y.from);
    used++;
  }
  return { runs: out, used, path: B };
}

// The share of the heard time (of sounds of 50 ms and more) during which the path is on a note of that pitch. Nothing heard
// at all says nothing, either way.
function told(path, heard, pitchesOf) {
  const spans = path.visits.map((v) => ({ from: path.at(v.from), to: path.at(v.to) + path.hop, pitches: pitchesOf(v.e) }));
  let all = 0; let on = 0; let k = 0;
  for (const n of [...heard].sort((a, b) => a.start - b.start)) {
    const end = n.end ?? n.start;
    if (!Number.isFinite(n.midi) || !(end - n.start >= 0.05)) continue;
    all += end - n.start;
    while (k < spans.length && spans[k].to <= n.start) k++;
    for (let j = k; j < spans.length && spans[j].from < end; j++) {
      if (spans[j].pitches.some((p) => Math.abs(p - n.midi) < 0.6)) on += Math.max(0, Math.min(end, spans[j].to) - Math.max(n.start, spans[j].from));
    }
  }
  return all > 0 ? on / all : 0.5;
}

// Stretches of a run the path only passed THROUGH: several written notes running, each a step or two long, none of them
// sounding or beginning. They were left out, not played.
export function unheard(path, run, o) {
  const v = run.visits.filter((x) => x.how !== 5);
  const st = v.map((x) => {
    if (x.wrong) return { e: x.e, em: 1, rise: 1, steps: x.to - x.from + 1 }; // a sound began there: it was played
    let m = 0;
    for (let t = x.from; t <= x.to; t++) m += path.ems[path.cls[x.e]][t];
    return { e: x.e, em: m / (x.to - x.from + 1), rise: path.rises[path.cls[x.e]][x.from], steps: x.to - x.from + 1 };
  });
  const low = st.map((_, k) => {
    const w = st.slice(Math.max(0, k - 2), k + 3);
    const mean = (key) => w.reduce((a, x) => a + x[key], 0) / w.length;
    return mean('em') < o.passEm && mean('rise') < o.passRise && mean('steps') < o.passSteps;
  });
  const out = new Set();
  for (let k = 0; k < st.length; k++) {
    let e = k;
    while (e < st.length && low[e]) e++;
    if (e - k >= o.passRun) for (let j = st[k].e; j <= st[e - 1].e; j++) out.add(j);
    k = Math.max(k, e);
  }
  return out;
}

// How far the path's note lengths stray from the written ones: the spread (robust, natural log) of seconds per written beat
// about its own local median, so that a tempo that changes is not called free rhythm. About 0.1-0.5 where the player keeps
// the rhythm, 0.6-1.1 where not. null = too little to say.
function strayOf(path, runs, events, ioi = (e) => events[e].ioi) {
  const dev = [];
  for (const run of runs) {
    const v = run.visits.filter((x) => x.how !== 5);
    const turns = (x) => path.cls[x.e] !== path.cls[x.e - 1] && path.cls[x.e] !== path.cls[x.e + 1]; // a repeated pitch starts nowhere the path can see
    const r = v.slice(0, -1).map((x, k) => (v[k + 1].e === x.e + 1 && ioi(x.e) > 0 && turns(x) ? Math.log((path.at(v[k + 1].from) - path.at(x.from)) / ioi(x.e)) : null));
    r.forEach((x, k) => {
      if (x === null) return;
      const near = r.slice(Math.max(0, k - 8), k + 9).filter((y, j) => y !== null && j !== Math.min(8, k));
      if (near.length >= 6) dev.push(Math.abs(x - near.sort((a, b) => a - b)[near.length >> 1]));
    });
  }
  return dev.length >= 12 ? 1.4826 * dev.sort((a, b) => a - b)[dev.length >> 1] : null;
}

// Per event of the run, the path's own moment (seconds of the piece), filled in where the path stepped over one.
function nominalOf(run, events, when, shift) {
  const out = [];
  for (let e = run.first; e <= run.last; e++) out.push(when.has(e) ? when.get(e) - shift : null);
  for (let k = 0; k < out.length; k++) {
    if (out[k] !== null) continue;
    let a = k - 1; let b = k;
    while (b < out.length && out[b] === null) b++;
    out[k] = a < 0 ? out[b] ?? 0 : b >= out.length ? out[a] : out[a] + ((out[b] - out[a]) * (k - a)) / (b - a);
  }
  return out;
}

// The times of a run, from its own piece of the score and its own piece of the recording: pairing, estimate and gap path
// exactly as a take of that piece alone would get them.
function solveRun({ run, events, notes, heard, F, at, samples, sampleRate, baselineOf, pins, o, whole, said = 1 }) {
  const ids = [];
  for (let e = run.first; e <= run.last; e++) ids.push(...events[e].notes);
  ids.sort((a, b) => a - b);
  const part = ids.map((i) => notes[i]);
  const near = whole ? heard : heard.filter((n) => n.start >= run.from - o.lead && n.start < run.to + o.lead);
  // A PIN MOVES ITS NEIGHBOURS HERE TOO. The note a player set by hand is handed to the estimate as a heard, exact time, so the
  // guesses beside it are placed between it and the next trusted note (scan-sync.js estimateTimes, `pinned`). Without it only
  // a take the path read whole in one run (whose baseline already holds the pin) moved them; one with a restart or an early
  // stop kept the guesses on their old grid, one of them before the pin (w5-notdef review, tools/click-fix-check.mjs).
  const inRun = (pin) => Number.isFinite(pin) && (whole || (pin >= run.from - o.lead && pin < run.to));
  const pinsHere = ids.map((i) => (inRun(pins?.[i]) ? pins[i] : null));
  const pairs = pinsHere.some((p) => p !== null) ? baselineOf(near, part, pinsHere) : baselineOf(near, part);
  const baseline = (whole ?? pairs).map((b) => ({ ...b }));
  // the moment the path gives each event of the run
  const when = new Map();
  for (const v of run.visits) if (!when.has(v.e)) when.set(v.e, at(v.from));
  const eventOf = new Map();
  for (let e = run.first; e <= run.last; e++) for (const i of events[e].notes) eventOf.set(i, e);
  // A note of this run is somewhere in this run's stretch of the recording. An estimate from a pairing that went wrong can be
  // anywhere (seconds after the end of the take), and a pairing of a few notes heard over accompaniment can give none at all
  // (then the gap path has no anchor and every note of a believed run came back null: design loop mn-plain-2219, 8 notes x6).
  // Either way the path's own moment is the better guess, for the notes between the first and the last it went through.
  const lo = whole ? 0 : run.from - o.lead; const hi = whole ? F.centre(F.frames - 1) : run.to + o.lead;
  const moment = nominalOf(run, events, when, 0);
  // (not the notes it only ran through on its way in or out, a step each: beginning at the first note costs nothing)
  const stayed = run.visits.filter((v) => v.to - v.from + 1 >= o.passSteps).map((v) => v.e);
  const e0 = stayed.length ? Math.min(...stayed) : Infinity; const e1 = stayed.length ? Math.max(...stayed) : -Infinity;
  ids.forEach((i, k) => {
    const t = when.get(eventOf.get(i));
    const pin = pinsHere[k];
    if (pin !== null) { baseline[k] = { start: pin, estimated: false, hand: true }; return; }
    const b = baseline[k];
    const e = eventOf.get(i);
    const off = Number.isFinite(b?.start) ? o.inRun && (b.start < lo || b.start > hi) : o.fillNull && said >= o.fillTold;
    if (b?.estimated && e >= e0 && e <= e1 && off) baseline[k] = { start: moment[e - run.first], estimated: true };
    if (t === undefined) return;
    const p = pairs[k]?.paired;
    if (o.anchorNear && Number.isFinite(p) && Math.abs(p - t - o.anchorAt) <= o.anchorNear) baseline[k] = { start: p, estimated: false };
    else if (o.anchorFar && !baseline[k].estimated && Math.abs(baseline[k].start - t - o.anchorAt) > o.anchorFar) baseline[k] = { start: t, estimated: true };
  });
  const piece = whole ? F : cut(F, run.from - o.lead, run.to);
  const shift = piece.at ?? 0;
  const pitches = new Map(F.midis.map((m, k) => [m, k]));
  const { clicks } = hybridClicks({
    notes: part, baseline: baseline.map((b) => ({ ...b, start: b.start === null ? null : b.start - shift })),
    samples, sampleRate, audioFrom: shift, evidence: piece, rows: pitches, options: o.nominal ? { ...o.gap, nominal: nominalOf(run, events, when, shift) } : o.gap,
  });
  return ids.map((i, k) => ({ i, ...clicks[k], start: clicks[k].start === null ? null : clicks[k].start + shift }));
}

// notes: [{ midi, onsetBeats, durBeats }]; heard: the segmenter's notes; baseline: one per note over the whole take;
// baselineOf(heard, notes, pins?): the same estimate for a part of both (pins: one per note, seconds or null, only where a note
// was set by hand). Returns { clicks: [{ start, times, ... }], stats }.
export function jumpClicks({ samples, sampleRate, notes, heard = [], baseline, baselineOf, pins = null, options = {}, evidence } = {}) {
  const o = { ...JUMP_DEFAULTS, ...options };
  const none = () => notes.map(() => ({ start: null, estimated: true, times: [] }));
  if (!notes.length) return { clicks: [], stats: { runs: [], wrongRuns: 0 } };
  // `alts` (a scanned page's note whose name was estimated: scan-clicks.js) are other pitches the note may sound at; the path
  // takes the best of them as it takes the best of a chord's. Without them nothing here changes.
  const sounds = (n) => (n.alts?.length ? [n.midi, ...n.alts] : [n.midi]);
  const pitches = [...new Set(notes.flatMap(sounds))].sort((a, b) => a - b);
  const row = new Map(pitches.map((p, i) => [p, i]));
  const F = evidence ?? frameEvidence(samples, sampleRate, pitches, o.gap);
  const events = eventsOf(notes);
  for (const ev of events) ev.pitchRows = [...new Set(ev.notes.flatMap((i) => sounds(notes[i]).map((m) => row.get(m))))];
  let path = jumpPath({ F, events, heard, samples, sampleRate, options: o });
  if (!path) return { clicks: none(), stats: { runs: [], wrongRuns: 0 } };
  const first = path;
  const pitchesOf = (e) => events[e].pitchRows.map((r) => F.midis[r]);
  let runs = runsOf(path);
  let { kept, quality } = believe(path, runs, o, heard, pitchesOf);
  // A passage practised over and over: where the jumps are short the path may rather run through a dozen notes nobody played
  // than pay for one, and the same at the beginning. Read again with both cheap.
  if (o.nearAgain < o.near) {
    // with no wrong notes: cheap jumps and wrong notes together stitch chance matches of another tune into a believed take
    // (reviewer's synthetic other tunes of 12 and 20 notes: refused whole 8 and 7 times in 12 with `wrong` off, about 3 of 12
    // each with wrong notes allowed in this reading too)
    const other = path.again({ near: o.nearAgain, startAt: Math.min(o.startAt, o.startAgain), wrong: null });
    const its = runsOf(other);
    const says = believe(other, its, o, heard, pitchesOf);
    if (says.kept.length && says.quality > (kept.length ? quality + o.againGain : o.againAlone)) { path = other; runs = its; ({ kept, quality } = says); }
  }
  if (!kept.length) return { clicks: none(), stats: { runs: [], quality, score: path.score, wrongRuns: 0 } };
  // HOW FAR THE RECORDING HAS SHOWN IT KEEPS THE WRITTEN RHYTHM decides how much that rhythm may say about where a note is.
  // Measured on the reading WITHOUT wrong notes, before they may redraw anything: a wrong note is placed where any sound began,
  // so a run with some has note lengths that say nothing about the player's rhythm, and they made another piece's recording
  // look free (--control wrong, loop bench: one believed run of chance matches that its pairing left without a time went
  // free with them, near anchors on, 19 of 19 notes given a time; wave 3 sync REPORT.md round 3). Wrong notes only redraw runs.
  const stray = strayOf(path, kept, events);
  // TWO LINES, TWO QUESTIONS. The baseline's sure notes were judged on its own beat line. Where that is not the one given here
  // (`column`: a scanned page whose baseline counts one step a column while the notes carry the written lengths, scan-clicks.js
  // `written`), a take that keeps the written rhythm still strays from the baseline's line, and honest notes were called off it:
  // how far it strays from THAT line decides whether a heard note near the path is an anchor. Without it a page in dotted
  // rhythm had no anchor left and every head came back null (tests/scan-written.test.js).
  const lineAt = (e) => notes[events[e]?.notes[0]]?.column;
  const strayLine = notes.some((n) => Number.isFinite(n.column)) ? strayOf(path, kept, events, (e) => lineAt(e + 1) - lineAt(e)) : stray;
  let wrongRuns = 0;
  if (o.wrong != null) {
    const w = withWrong(first, kept, o);
    if (w.used) { kept = w.runs; path = w.path; wrongRuns = w.used; }
  }
  runs.splice(0, runs.length, ...kept);
  const whole = runs.length === 1 && runs[0].first <= o.slack && runs[0].last >= events.length - 1 - o.slack;
  if (whole) { runs[0].first = 0; runs[0].last = events.length - 1; }
  const freeBy = (x) => (x === null ? 0 : Math.max(0, Math.min(1, (x - o.strayLow) / (o.strayHigh - o.strayLow))));
  const free = freeBy(stray);
  const how = {
    ...o,
    // (nor does any beat line hold across a rest nobody knows the length of: gap-path.js openRests)
    anchorNear: freeBy(strayLine) > 0.5 || events.some((e) => e.open) ? o.strayNear : 0,
    // `gap: null` means the defaults (as it does to gap-path.js itself), not a crash
    gap: { ...(o.gap ?? {}), attack: o.gap?.attack ?? o.attack, repeats: o.gap?.repeats ?? o.repeats, trust: 1 - (1 - o.trustMin) * free },
  };
  const found = notes.map(() => []);
  for (const run of runs) {
    // what the segmenter heard in this run's stretch is mostly what the path says (`told` of this run alone)
    const said = told({ ...path, visits: run.visits }, heard.filter((n) => n.start >= run.from - o.lead && n.start < run.to), pitchesOf);
    const part = solveRun({ run, events, notes, heard, F, at: path.at, samples, sampleRate, baselineOf, pins, o: how, whole: whole ? baseline : null, said });
    const silent = unheard(path, run, o);
    const event = new Map();
    for (const e of silent) for (const i of events[e].notes) event.set(i, e);
    for (const { i, ...c } of part) if (c.start !== null && !event.has(i)) found[i].push(c);
  }
  const clicks = found.map((list, i) => {
    // where the player put it by hand is where it is, whatever the path says
    if (Number.isFinite(pins?.[i])) return { start: pins[i], estimated: false, times: [pins[i], ...list.map((c) => c.start).filter((t) => Math.abs(t - pins[i]) > 1)].sort((a, b) => a - b) };
    if (!list.length) return { start: null, estimated: true, times: [], playings: [] };
    list.sort((a, b) => a.start - b.start);
    const pick = list[0];
    // `playings`: every time with whether it is a guess (a scanned page marks each one; scan-clicks.js)
    return { ...pick, times: list.map((c) => c.start), playings: list.map((c) => ({ start: c.start, estimated: !!c.estimated })) };
  });
  return { clicks, stats: { runs: runs.map(({ visits, ...r }) => ({ ...r, events: visits.length })), stray, strayLine, quality, score: path.score, wrongRuns } };
}
