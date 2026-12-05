// NOTES THAT REPEAT ONE PITCH, PUT ON THEIR OWN RE-ATTACKS.
//
// WHY. Every other note of the score is found where ITS PITCH begins. A note that repeats the pitch of the note before it
// has no such place: the comb evidence of gap-path.js stays up across the boundary, the path has no rise to turn on, the
// anchor check (`confirm`) refuses the segmenter's stamp for the same reason, and the gap solver then puts the repeats where
// the written rhythm says, between the two neighbours whose pitch did change. MEASURED (wave 4 gaps, notation): on the real
// recordings, repeated same-pitch notes are 22.7% of the misses of jumps+attack and 47.7% of its hard misses; on URMP a
// repeated note misses @100 20% of the time against 1.5% for the rest, and on 192 of 356 such misses the segmenter had heard
// the note begin within 60 ms of its label (the stamp was there, unused).
//
// WHAT MARKS A REPEAT is the player stopping and starting the sound: a tongue, a new bow stroke, a re-struck string. The
// energy AT THE NOTE'S OWN PITCH (f0, 2 f0, 3 f0, on windows two periods long, the trace of src/audio/own-rise.js) dips and
// comes back. A slur over a repeated pitch leaves nothing, and then nothing is invented: the note is spread by its written
// rhythm between its neighbours (`ghost`).
//
// HOW. A RUN is an event whose pitch changed (its time is the path's, found by pitch) followed by events that repeat it.
// Between the run's first event and the next event that is timed and not moved (the next pitch change, or a note the
// segmenter and the frames agree on) the trace is read once; every dip of at least `minDepth` under the peaks either side
// of it is a candidate re-attack, its time the first point a tenth of the way back up (own-rise.js FRAC). The k repeats are
// then put IN ORDER on k of the candidates, or on none (`ghost`), by dynamic programming: each candidate pays its depth,
// each interval pays the squared log of its length against what the written beats give it there. A note the segmenter
// stamped near a candidate adds `heardBonus`.
//
// WHAT IT NEVER READS: a label, a recording id, a tempo. Relative thresholds only (shares of the local peak).
export const REPEAT_DEFAULTS = Object.freeze({
  hop: 0.002,        // trace step (s)
  periods: 2,        // trace window, in periods of the pitch ...
  minWindow: 0.006,  // ... never shorter than this (s)
  smooth: 3,         // points of the moving average over the trace (a low note's own waveform ripples it)
  minDepth: 0.25,    // a dip must go under (1 - this) of the lower of the peaks either side of it
  reach: 0.6,        // the peaks are looked for within this share of the run's expected interval either side (and ...
  reachMax: 0.25,    // ... never further than this, s)
  frac: 0.1,         // the re-attack is the first point this share of the way back up from the dip
  minGap: 0.03,      // no two notes of a run closer than this (s), nor a repeat this close to the run's ends
  depthWeight: 4,    // what a candidate's depth (0..1) pays
  ghost: 1,          // what a note put on no candidate pays (as a candidate of depth ghost / depthWeight)
  rhythm: 20,        // weight of (log of an interval against the written one) squared
  ratio: 3,          // an interval may be at most this many times longer or shorter than written
  heardBonus: 1,     // a note the segmenter stamped (not estimated) within `heardNear` of the candidate
  heardNear: 0.04,
  maxSpan: 8,        // a run longer than this (s) is left alone (a held pedal of one pitch, a tremolo page)
});

const smoothOf = (v, k) => {
  if (k <= 1) return v;
  const h = k >> 1;
  return v.map((_, i) => { let s = 0; let n = 0; for (let j = i - h; j <= i + h; j++) if (j >= 0 && j < v.length) { s += v[j]; n++; } return s / n; });
};

// The energy of `midi`'s own first three partials from `from` to `to` (s), every `hop`: { at: Float64Array, v: Float64Array }.
export function ownTrace(samples, sampleRate, midi, from, to, o = REPEAT_DEFAULTS, a4 = 440) {
  const f0 = a4 * 2 ** ((midi - 69) / 12);
  const W = Math.max(16, Math.round(Math.max(o.periods / f0, o.minWindow) * sampleRate));
  const half = W >> 1;
  const partials = Math.max(1, Math.min(3, Math.floor(sampleRate / 2 / f0)));
  const tables = [];
  for (let h = 1; h <= partials; h++) {
    const w = (2 * Math.PI * h * f0) / sampleRate;
    const c = new Float64Array(W); const s = new Float64Array(W);
    for (let i = 0; i < W; i++) {
      const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (W - 1));
      c[i] = hann * Math.cos(w * i); s[i] = hann * Math.sin(w * i);
    }
    tables.push([c, s]);
  }
  const step = Math.max(1, Math.round(o.hop * sampleRate));
  const raw = []; const at = [];
  for (let m = Math.round(from * sampleRate); m <= to * sampleRate; m += step) {
    const a = m - half;
    if (a < 0 || a + W > samples.length) continue;
    let power = 0;
    for (const [c, s] of tables) {
      let re = 0; let im = 0;
      for (let i = 0; i < W; i++) { const x = samples[a + i]; re += x * c[i]; im += x * s[i]; }
      power += re * re + im * im;
    }
    raw.push(Math.sqrt(power)); at.push(m / sampleRate);
  }
  return { at: Float64Array.from(at), v: Float64Array.from(smoothOf(raw, o.smooth)) };
}

// Candidate re-attacks in a trace: [{ time, depth }] in time order. `reachPts` = how far (points) the peaks either side are
// looked for; `sepPts` = two candidates closer than this keep the deeper one.
export function reattacksIn({ at, v }, { reachPts, sepPts, minDepth = REPEAT_DEFAULTS.minDepth, frac = REPEAT_DEFAULTS.frac }) {
  const n = v.length;
  const found = [];
  for (let j = 1; j < n - 1; j++) {
    if (!(v[j] <= v[j - 1] && v[j] < v[j + 1])) continue;
    let pb = 0; for (let i = Math.max(0, j - reachPts); i < j; i++) if (v[i] > pb) pb = v[i];
    let pa = 0; let pi = j;
    for (let i = j + 1; i <= Math.min(n - 1, j + reachPts); i++) if (v[i] > pa) { pa = v[i]; pi = i; }
    const ref = Math.min(pb, pa);
    if (!(ref > 0)) continue;
    const depth = 1 - v[j] / ref;
    if (depth < minDepth) continue;
    const level = v[j] + frac * (pa - v[j]);
    let i = j;
    while (i < pi && v[i] < level) i++;
    found.push({ k: j, time: at[i], depth });
  }
  // the deepest of candidates closer together than sepPts
  found.sort((a, b) => b.depth - a.depth);
  const kept = [];
  for (const c of found) if (kept.every((x) => Math.abs(x.k - c.k) >= sepPts)) kept.push(c);
  return kept.sort((a, b) => a.time - b.time).map(({ time, depth }) => ({ time, depth }));
}

// Put `count` repeats (written at beats `beats`, between a left end tL at beat bL and a right end tR at bR) on the candidates.
// Returns one { time, depth } per repeat, depth null where it took none (then time = by the written rhythm between its
// placed neighbours).
export function placeRun({ tL, tR, bL, bR, beats, cands, stamps = [], o = REPEAT_DEFAULTS }) {
  const m = beats.length;
  const spb = (tR - tL) / Math.max(1e-9, bR - bL);
  const C = cands.filter((c) => c.time > tL + o.minGap && c.time < tR - o.minGap);
  const n = C.length;
  const gain = C.map((c) => o.depthWeight * c.depth + (stamps.some((s) => Math.abs(s - c.time) <= o.heardNear) ? o.heardBonus : 0));
  const lr = Math.log(o.ratio);
  const cost = (t0, b0, t1, b1) => {
    const want = (b1 - b0) * spb; const got = t1 - t0;
    if (!(want > 0) || !(got >= o.minGap)) return -Infinity;
    const r = Math.log(got / want);
    return Math.abs(r) > lr ? -Infinity : -o.rhythm * r * r;
  };
  // S[j][c+1]: best score with repeats 0..j assigned, the last REAL candidate used being c (-1 = none yet, the left end)
  const S = Array.from({ length: m }, () => new Float64Array(n + 1).fill(-Infinity));
  const B = Array.from({ length: m }, () => new Int32Array(n + 1).fill(-2)); // previous state's c, or -2
  const G = Array.from({ length: m }, () => new Uint8Array(n + 1)); // 1 = repeat j took no candidate
  const tOf = (c) => (c < 0 ? tL : C[c].time);
  const bOfLast = []; // beat of the repeat that used candidate c in the best state is needed for the rhythm: track per state
  const lastBeat = Array.from({ length: m }, () => new Float64Array(n + 1).fill(NaN));
  for (let j = 0; j < m; j++) {
    for (let c = -1; c < n; c++) {
      // previous state
      const prevS = j === 0 ? (c === -1 ? 0 : -Infinity) : null;
      // ghost: stay on c
      const ps = j === 0 ? prevS : S[j - 1][c + 1];
      if (ps > -Infinity) {
        const v = ps - o.ghost;
        if (v > S[j][c + 1]) { S[j][c + 1] = v; B[j][c + 1] = c; G[j][c + 1] = 1; lastBeat[j][c + 1] = j === 0 ? bL : lastBeat[j - 1][c + 1]; }
      }
    }
    for (let c = 0; c < n; c++) {
      for (let p = -1; p < c; p++) {
        const ps = j === 0 ? (p === -1 ? 0 : -Infinity) : S[j - 1][p + 1];
        if (!(ps > -Infinity)) continue;
        const b0 = j === 0 ? bL : lastBeat[j - 1][p + 1];
        const k = cost(tOf(p), b0, C[c].time, beats[j]);
        if (!(k > -Infinity)) continue;
        const v = ps + gain[c] + k;
        if (v > S[j][c + 1]) { S[j][c + 1] = v; B[j][c + 1] = p; G[j][c + 1] = 0; lastBeat[j][c + 1] = beats[j]; }
      }
    }
  }
  // close on the right end
  let best = -Infinity; let bc = -1;
  for (let c = -1; c < n; c++) {
    if (!(S[m - 1][c + 1] > -Infinity)) continue;
    const k = c < 0 ? 0 : cost(C[c].time, lastBeat[m - 1][c + 1], tR, bR);
    if (!(k > -Infinity)) continue;
    const v = S[m - 1][c + 1] + k;
    if (v > best) { best = v; bc = c; }
  }
  void bOfLast;
  const out = new Array(m).fill(null);
  if (!(best > -Infinity)) return out.map(() => ({ time: null, depth: null }));
  let c = bc;
  for (let j = m - 1; j >= 0; j--) {
    out[j] = G[j][c + 1] ? { time: null, depth: null } : { time: C[c].time, depth: C[c].depth };
    c = B[j][c + 1];
  }
  // a repeat on no candidate: by the written rhythm between the placed times either side of it
  for (let j = 0; j < m; j++) {
    if (out[j].time !== null) continue;
    let a = j - 1; while (a >= 0 && out[a].time === null) a--;
    let b = j + 1; while (b < m && out[b].time === null) b++;
    const ta = a < 0 ? tL : out[a].time; const ba = a < 0 ? bL : beats[a];
    const tb = b >= m ? tR : out[b].time; const bb = b >= m ? bR : beats[b];
    out[j].time = ta + ((tb - ta) * (beats[j] - ba)) / Math.max(1e-9, bb - ba);
  }
  return out;
}

// events: [{ time (s, the whole take's clock), beat, midis, movable, stamp? }] in score order. `movable` = the time came off
// the frames (the gap path) and may move; `stamp` = the segmenter's time for it, where it heard it. Returns per event the new
// time and depth, or null (unchanged).
export function placeRepeats({ samples, sampleRate, events, options = {}, a4 = 440 }) {
  const o = { ...REPEAT_DEFAULTS, ...(options === true ? {} : options) };
  const out = new Array(events.length).fill(null);
  const dur = samples.length / sampleRate;
  const repeats = (k) => k > 0 && events[k].midis.length === 1 && events[k - 1].midis.length === 1 && events[k].midis[0] === events[k - 1].midis[0];
  for (let k = 1; k < events.length; k++) {
    if (!repeats(k) || repeats(k - 1)) continue;
    // the run: k-1 (its pitch changed) and k.. while the pitch repeats
    let e = k; while (e + 1 < events.length && repeats(e + 1)) e++;
    // pieces between fixed times: the run's head, any repeat that may not move, and the next event after the run
    const fixedAt = [k - 1];
    for (let j = k; j <= e; j++) if (!events[j].movable && Number.isFinite(events[j].time)) fixedAt.push(j);
    if (e + 1 < events.length) fixedAt.push(e + 1);
    for (let q = 1; q < fixedAt.length; q++) {
      const L = fixedAt[q - 1]; const R = fixedAt[q];
      const ids = []; for (let j = L + 1; j < R; j++) ids.push(j);
      if (!ids.length) continue;
      const tL = events[L].time; const tR = events[R].time;
      if (!Number.isFinite(tL) || !Number.isFinite(tR) || !(tR > tL + o.minGap * (ids.length + 1)) || tR - tL > o.maxSpan) continue;
      if (!(events[R].beat > events[L].beat)) continue;
      const midi = events[L].midis[0];
      const ioi = (tR - tL) / (ids.length + 1);
      const tr = ownTrace(samples, sampleRate, midi, Math.max(0, tL - 0.02), Math.min(dur, tR + 0.02), o, a4);
      if (tr.v.length < 8) continue;
      const reachPts = Math.max(3, Math.round(Math.min(o.reachMax, o.reach * ioi) / o.hop));
      const sepPts = Math.max(2, Math.round(Math.max(o.minGap, 0.4 * ioi) / o.hop));
      const cands = reattacksIn(tr, { reachPts, sepPts, minDepth: o.minDepth, frac: o.frac });
      const placed = placeRun({
        tL, tR, bL: events[L].beat, bR: events[R].beat, beats: ids.map((j) => events[j].beat), cands,
        stamps: ids.map((j) => events[j].stamp).filter(Number.isFinite), o,
      });
      ids.forEach((j, g) => { if (events[j].movable && Number.isFinite(placed[g].time)) out[j] = placed[g]; });
    }
    k = e;
  }
  return out;
}
