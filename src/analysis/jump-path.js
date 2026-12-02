// ONE PATH WITH JUMPS: a take that starts anywhere, stops anywhere, pauses, goes back, skips ahead.
export const JUMP_DEFAULTS = Object.freeze({
  step: 2,
  theta: 0.5, chordTop: 1, evWeight: 1, evTop: 1,
  heardWeight: 0.2, heardMiss: 0.1,
  quietDb: 40, quiet: 0.3,
  advance: 1.3, durLog: 0, localLog: 0, localSpan: 1, noteFrames: 9, scaleMin: 0.2, heardOn: 0.1, onset: 3, skip: 2.5, rest: 0.6,
  jump: 60, near: 20, nearSpan: 96, startAt: 6, lead: 0.06, slack: 2, gap: {}, anchorNear: 0, anchorFar: 0.4, anchorAt: 0.05, nominal: true,
  takeQuality: 1, runQuality: 0.7, minRun: 6, passEm: 0.05, passRise: 0.45, passSteps: 2.5, passRun: 6,
  strayLow: 0.5, strayHigh: 0.9, trustMin: 0.4, strayNear: 0.12,
});
import { eventsOf, riseAt, frameEvidence, hybridClicks } from './gap-path.js';

export function jumpPath(args) {
  const first = jumpPathOnce(args);
  const o = { ...JUMP_DEFAULTS, ...args.options };
  if (!first || !o.noteFrames) return first;
  let steps = 0; let n = 0;
  for (const v of first.visits) { steps += v.to - v.from + 1; if (v.how !== 5) n++; }
  const scale = Math.max(o.scaleMin, Math.min(1, (o.noteFrames * n) / Math.max(1, steps)));
  return scale > 0.95 ? first : jumpPathOnce({ ...args, options: { ...args.options, scale } });
}

function jumpPathOnce({ F, events, heard = [], samples, sampleRate, options = {} }) {
  const o = { ...JUMP_DEFAULTS, ...options };
  const M = events.length;
  const T = Math.floor(F.frames / o.step);
  if (!M || T < 2) return null;
  const at = (t) => F.centre(t * o.step + (o.step - 1) / 2);
  const tOf = (sec) => Math.round(((sec - F.frameSeconds / 2) / F.hop - (o.step - 1) / 2) / o.step);
  // a pitch that never sounds in this take has its own noise stretched to 0..1: put it back down
  const med = [...F.tops].sort((a, b) => a - b)[F.tops.length >> 1];
  const gain = F.tops.map((x, p) => Math.min(1, Math.max(0, x - F.bottoms[p]) / Math.max(1e-6, 0.7 * (med - F.bottoms[p]))));
  // what the segmenter heard at each step
  const any = new Uint8Array(T);
  const by = new Map();
  for (const n of heard) {
    const m = Math.round(n.midi);
    if (!by.has(m)) by.set(m, new Uint8Array(T));
    const a = Math.max(0, tOf(n.start)); const b = Math.min(T - 1, tOf(n.end ?? n.start));
    for (let t = a; t <= b; t++) { any[t] = 1; by.get(m)[t] = 1; }
  }
  // loudness
  const db = new Float32Array(T).fill(0);
  let quietAt = -Infinity;
  if (samples) {
    const half = Math.round(0.03 * sampleRate);
    for (let t = 0; t < T; t++) {
      const c = Math.round(at(t) * sampleRate); let s = 0; let k = 0;
      for (let i = Math.max(0, c - half); i < Math.min(samples.length, c + half); i += 2) { s += samples[i] * samples[i]; k++; }
      db[t] = 10 * Math.log10(s / Math.max(1, k) + 1e-12);
    }
    quietAt = Float32Array.from(db).sort()[Math.floor(T * 0.9)] - o.quietDb;
  }
  // how long this recording's notes last, against what is written: one number for the take (no tempo map), so that a slow
  // movement charges more for running through its notes than a fast one does
  const mid = (xs) => (xs.length ? xs.sort((a, b) => a - b)[xs.length >> 1] : null);
  const starts = heard.map((n) => n.start).sort((a, b) => a - b);
  const heardIoi = mid(starts.slice(1).map((x, k) => x - starts[k]).filter((x) => x > 0.02));
  const beatIoi = mid(events.map((x) => x.ioi).filter((x) => x > 0));
  const spb = heardIoi && beatIoi ? heardIoi / beatIoi : 0;
  // EVIDENCE PER NOTE, not per second: a take of three-second notes must not be able to buy a jump with one of them
  const scale = o.scale ?? 1;
  const classes = new Map();
  const cls = new Int32Array(M);
  const ems = []; const rises = [];
  events.forEach((ev, e) => {
    const key = ev.pitchRows.join(',');
    if (!classes.has(key)) {
      classes.set(key, ems.length);
      const em = new Float32Array(T); const rs = new Float32Array(T);
      const hs = [...new Set(ev.pitchRows)].map((r) => by.get(F.midis[r])).filter(Boolean);
      const hits = new Uint8Array(T);
      for (const n of heard) if (ev.pitchRows.some((r) => F.midis[r] === Math.round(n.midi))) { const t = tOf(n.start); for (let d = -1; d <= 1; d++) if (t + d >= 0 && t + d < T) hits[t + d] = 1; }
      for (let t = 0; t < T; t++) {
        let s = 0; let top = 0;
        for (const r of ev.pitchRows) {
          let x = 0;
          for (let d = 0; d < o.step; d++) x += Math.min(o.evTop, F.ev[r][t * o.step + d]) * gain[r];
          x /= o.step; s += x; if (x > top) top = x;
        }
        s = (1 - o.chordTop) * (s / ev.pitchRows.length) + o.chordTop * top - o.theta;
        let h = 0;
        if (hs.some((x) => x[t])) h = o.heardWeight; else if (any[t]) h = -o.heardMiss;
        em[t] = scale * (db[t] < quietAt && samples ? -o.quiet : o.evWeight * s + h);
        rs[t] = Math.min(1, Math.max(...Array.from({ length: o.step }, (_, d) => riseAt(F, ev.pitchRows, t * o.step + d))));
        if (db[t] < quietAt && samples) rs[t] = 0;
        if (o.heardOn && hits[t]) rs[t] += o.heardOn;
      }
      ems.push(em); rises.push(rs);
    }
    cls[e] = classes.get(key);
  });
  const leave = new Float32Array(M);
  for (let e = 0; e < M; e++) leave[e] = o.advance + o.durLog * Math.log(1 + (events[e].ioi * spb) / (F.hop * o.step));
  let V = new Float32Array(M).fill(-1e9); let R = new Float32Array(M).fill(-1e9);
  let V2 = new Float32Array(M); let R2 = new Float32Array(M);
  // per cell: low nibble = where V came from, bit 4 = R came from V. The only source of a jump is the best place on the
  // score one step before, so one number per step is kept for it, not one per cell.
  // ... and how often notes begin HERE, by the segmenter's count over a couple of seconds: passing five written notes while
  // one sound is held is not playing them
  const local = new Float32Array(T);
  if (o.localLog) {
    const half = Math.max(1, Math.round(o.localSpan / (F.hop * o.step)));
    const cum = new Float32Array(T + 1);
    for (const x of starts) { const t = tOf(x); if (t >= 0 && t < T) cum[t + 1]++; }
    for (let t = 0; t < T; t++) cum[t + 1] += cum[t];
    for (let t = 0; t < T; t++) {
      const a = Math.max(0, t - half); const b = Math.min(T, t + half + 1);
      local[t] = o.localLog * Math.log(1 + (b - a) / Math.max(1, cum[b] - cum[a]));
    }
  }
  const bp = new Uint8Array(M * T);
  const bestAt = new Int32Array(T).fill(-1); // best state after step t: event * 2 + (1 if resting)
  const jFrom = new Int32Array(T).fill(-1);  // floating at step t came from this state at t - 1; -1 = was floating already
  let J = -1e9;
  let bestV = -1e9;
  for (let t = 0; t < T; t++) {
    const src = t > 0 ? bestAt[t - 1] >> 1 : -1;
    const bv = bestV; const J0 = J;
    bestV = -1e9;
    for (let e = 0; e < M; e++) {
      const c = cls[e]; const on = o.onset * rises[c][t]; const up = on - leave[e > 0 ? e - 1 : 0] - local[t]; const jp = on - o.advance;
      let v = (e === 0 ? 0 : -o.startAt) + jp; let b = 8;
      if (t > 0) {
        let x = V[e]; if (x > v) { v = x; b = 0; }
        x = R[e] + jp; if (x > v) { v = x; b = 5; }
        if (e > 0) { x = V[e - 1] + up; if (x > v) { v = x; b = 1; } x = R[e - 1] + up; if (x > v) { v = x; b = 2; } }
        if (e > 1) { x = V[e - 2] + up - o.skip; if (x > v) { v = x; b = 3; } x = R[e - 2] + up - o.skip; if (x > v) { v = x; b = 4; } }
        if (Math.abs(e - src) <= o.nearSpan) { x = bv - o.near + jp; if (x > v) { v = x; b = 7; } }
        x = J0 - o.jump / 2 + jp; if (x > v) { v = x; b = 6; }
      }
      const val = v + ems[c][t];
      V2[e] = val;
      const fromV = t > 0 ? V[e] - o.rest : -1e9;
      if (t > 0 && R[e] >= fromV) R2[e] = R[e]; else { R2[e] = fromV; b |= 16; }
      bp[t * M + e] = b;
      if (val > bestV) { bestV = val; bestAt[t] = 2 * e; }
      if (R2[e] > bestV) { bestV = R2[e]; bestAt[t] = 2 * e + 1; }
    }
    if (t > 0 && bv - o.jump / 2 > J0) { J = bv - o.jump / 2; jFrom[t] = bestAt[t - 1]; }
    [V, V2] = [V2, V]; [R, R2] = [R2, R];
  }
  const visits = []; // { e, from, to, how }: event e sounds over steps [from, to]
  let t = T - 1;
  let state = 'S'; let e = -1;
  if (bestV > 0) { e = bestAt[t] >> 1; state = bestAt[t] & 1 ? 'R' : 'V'; }
  let end = t;
  const land = (s) => { e = s >> 1; state = s & 1 ? 'R' : 'V'; };
  while (t >= 0 && state !== 'S') {
    if (state === 'J') { const f = jFrom[t]; t--; if (f >= 0) { land(f); end = t; } continue; }
    const code = bp[t * M + e];
    if (state === 'R') { if (code & 16) { state = 'V'; end = t - 1; } t--; continue; }
    const b = code & 15;
    if (b === 0) { t--; continue; }
    visits.push({ e, from: t, to: end, how: b });
    end = t - 1; t--;
    if (b === 1) e -= 1;
    else if (b === 2) { e -= 1; state = 'R'; } else if (b === 3) e -= 2;
    else if (b === 4) { e -= 2; state = 'R'; } else if (b === 5) state = 'R';
    else if (b === 6) state = 'J';
    else if (b === 7) land(bestAt[t]);
    else state = 'S';
  }
  visits.reverse();
  return { visits, at, tOf, ems, cls, rises, T, score: bestV, hop: F.hop * o.step };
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
// of another piece about 0.8 (tools/free-bench.mjs --control wrong, design).
function believe(path, runs, o) {
  const top = new Float32Array(path.T);
  for (const em of path.ems) for (let t = 0; t < path.T; t++) if (em[t] > top[t]) top[t] = em[t];
  let sum = 0; let all = 0;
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
  const quality = all ? sum / all : 0;
  if (quality < o.takeQuality) return { kept: [], quality };
  const kept = runs.filter((r) => r.quality >= o.runQuality && r.count >= o.minRun);
  return { kept: kept.length ? kept : runs.length === 1 ? runs : [], quality };
}

// Stretches of a run the path only passed THROUGH: several written notes running, each a step or two long, none of them
// sounding or beginning. They were left out, not played.
function unheard(path, run, o) {
  const v = run.visits.filter((x) => x.how !== 5);
  const st = v.map((x) => {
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
function strayOf(path, runs, events) {
  const dev = [];
  for (const run of runs) {
    const v = run.visits.filter((x) => x.how !== 5);
    const turns = (x) => path.cls[x.e] !== path.cls[x.e - 1] && path.cls[x.e] !== path.cls[x.e + 1]; // a repeated pitch starts nowhere the path can see
    const r = v.slice(0, -1).map((x, k) => (v[k + 1].e === x.e + 1 && events[x.e].ioi > 0 && turns(x) ? Math.log((path.at(v[k + 1].from) - path.at(x.from)) / events[x.e].ioi) : null));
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
function solveRun({ run, events, notes, heard, F, at, baselineOf, pins, o, whole }) {
  const ids = [];
  for (let e = run.first; e <= run.last; e++) ids.push(...events[e].notes);
  ids.sort((a, b) => a - b);
  const part = ids.map((i) => notes[i]);
  const near = whole ? heard : heard.filter((n) => n.start >= run.from - o.lead && n.start < run.to + o.lead);
  const pairs = baselineOf(near, part);
  const baseline = (whole ?? pairs).map((b) => ({ ...b }));
  // the moment the path gives each event of the run
  const when = new Map();
  for (const v of run.visits) if (!when.has(v.e)) when.set(v.e, at(v.from));
  const eventOf = new Map();
  for (let e = run.first; e <= run.last; e++) for (const i of events[e].notes) eventOf.set(i, e);
  ids.forEach((i, k) => {
    const t = when.get(eventOf.get(i));
    const pin = pins?.[i];
    if (Number.isFinite(pin) && (whole || (pin >= run.from - o.lead && pin < run.to))) { baseline[k] = { start: pin, estimated: false }; return; }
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
    evidence: piece, rows: pitches, options: o.nominal ? { ...o.gap, nominal: nominalOf(run, events, when, shift) } : o.gap,
  });
  return ids.map((i, k) => ({ i, ...clicks[k], start: clicks[k].start === null ? null : clicks[k].start + shift }));
}

// notes: [{ midi, onsetBeats, durBeats }]; heard: the segmenter's notes; baseline: one per note over the whole take;
// baselineOf(heard, notes): the same estimate for a part of both. Returns { clicks: [{ start, times, ... }], stats }.
export function jumpClicks({ samples, sampleRate, notes, heard = [], baseline, baselineOf, pins = null, options = {}, evidence } = {}) {
  const o = { ...JUMP_DEFAULTS, ...options };
  const none = () => notes.map(() => ({ start: null, estimated: true, times: [] }));
  if (!notes.length) return { clicks: [], stats: { runs: [] } };
  const pitches = [...new Set(notes.map((n) => n.midi))].sort((a, b) => a - b);
  const row = new Map(pitches.map((p, i) => [p, i]));
  const F = evidence ?? frameEvidence(samples, sampleRate, pitches, o.gap);
  const events = eventsOf(notes);
  for (const ev of events) ev.pitchRows = [...new Set(ev.notes.map((i) => row.get(notes[i].midi)))];
  const path = jumpPath({ F, events, heard, samples, sampleRate, options: o });
  if (!path) return { clicks: none(), stats: { runs: [] } };
  const runs = runsOf(path);
  const { kept, quality } = believe(path, runs, o);
  if (!kept.length) return { clicks: none(), stats: { runs: [], quality, score: path.score } };
  runs.splice(0, runs.length, ...kept);
  const whole = runs.length === 1 && runs[0].first <= o.slack && runs[0].last >= events.length - 1 - o.slack;
  if (whole) { runs[0].first = 0; runs[0].last = events.length - 1; }
  // HOW FAR THE RECORDING HAS SHOWN IT KEEPS THE WRITTEN RHYTHM decides how much that rhythm may say about where a note is.
  const stray = strayOf(path, runs, events);
  const free = stray === null ? 0 : Math.max(0, Math.min(1, (stray - o.strayLow) / (o.strayHigh - o.strayLow)));
  const how = {
    ...o,
    anchorNear: free > 0.5 ? o.strayNear : o.anchorNear,
    gap: { ...o.gap, trust: 1 - (1 - o.trustMin) * free },
  };
  const found = notes.map(() => []);
  for (const run of runs) {
    const part = solveRun({ run, events, notes, heard, F, at: path.at, baselineOf, pins, o: how, whole: whole ? baseline : null });
    const silent = unheard(path, run, o);
    const event = new Map();
    for (const e of silent) for (const i of events[e].notes) event.set(i, e);
    for (const { i, ...c } of part) if (c.start !== null && !event.has(i)) found[i].push(c);
  }
  const clicks = found.map((list, i) => {
    // where the player put it by hand is where it is, whatever the path says
    if (Number.isFinite(pins?.[i])) return { start: pins[i], estimated: false, times: [pins[i], ...list.map((c) => c.start).filter((t) => Math.abs(t - pins[i]) > 1)].sort((a, b) => a - b) };
    if (!list.length) return { start: null, estimated: true, times: [] };
    list.sort((a, b) => a.start - b.start);
    const pick = list[0];
    return { ...pick, times: list.map((c) => c.start) };
  });
  return { clicks, stats: { runs: runs.map(({ visits, ...r }) => ({ ...r, events: visits.length })), stray, quality, score: path.score } };
}
