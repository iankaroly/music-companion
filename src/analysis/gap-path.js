// HYBRID SCORE FOLLOWING: keep the segmenter-and-pairing result where it is CONFIDENT, and solve every
// gap between those anchors with a constrained frame-level path through the audio.
//
// WHY. The pairing (align-score.js) lines up the notes the SEGMENTER heard with the score by pitch. Where the
// segmenter hears a note cleanly that is as exact as the labels; where it merges, misses or mis-pitches notes
// (slow chord-heavy music, repeated figures, octave errors) the pairing slips and then stays slipped for a
// RUN of notes, every one of which looks fine to its neighbours. The estimate in scan-sync.js can demote a run
// shorter than its window but it can only INTERPOLATE across the hole: it has no more to go on than beats.
// A gap between two confident notes is a much smaller problem than the whole piece: the notes in it are
// known (the score), their order is known, the first and last time are known. All that is left is WHERE in
// the audio each one starts, and the audio itself can answer that frame by frame.
//
// HOW (plain JS, no model, no training):
//   1. FRAMES. The take is decimated to about 22 kHz and cut into 186 ms Hann frames (4096 samples) every 11.6 ms. For each
//      DISTINCT PITCH THE SCORE USES (not a fixed range, so a flute, a voice and a bass all run the same
//      code) the frame's evidence for that pitch is a harmonic comb over the whitened spectrum.
//   2. ANCHORS. An event is an anchor only if the baseline kept its heard time (own sound, exact pitch,
//      consistent with its neighbours and the beat line: scan-sync.js estimateTimes) AND the frames agree
//      that its pitch begins there (evidence rises across the stamp).
//   3. GAPS. Between two consecutive anchors, the events (notes written at one beat are ONE event) are
//      placed by dynamic programming over frames: each event takes a contiguous segment, in score order,
//      whose evidence is the frame evidence of its pitches, with a start bonus where that evidence RISES,
//      a duration prior from the score's own beats (log-ratio against the local seconds per beat), and a
//      ghost option for an event the audio never shows (a missed or mis-pitched note stays on the tempo
//      line instead of being dragged onto its neighbour's sound).
//   4. Everything outside a gap keeps the baseline time unchanged.
//
// WHAT IT NEVER READS: a label, a recording id, a tempo. Seconds per beat comes from the anchors.

import { snapAttacks } from './attack-snap.js';
import { placeRepeats } from './repeat-attack.js';

export const GAP_DEFAULTS = Object.freeze({
  targetRate: 22050,   // the analysis rate: about 11 kHz of bandwidth is enough for a fundamental and its harmonics
  frameSeconds: 0.186, // the Hann frame, rounded to a power of two samples at the target rate (4096 at 22.05 kHz). NOT the analyser's 93 ms: see the note above `frameEvidence`
  hopSeconds: 0.0116,
  a4: 440,             // the reference the score's pitches are read against
  tuning: 0,           // cents added to it; 'recording' = measured from the take's own audio (recordingTuning)
  lowFrameSeconds: 0,  // a longer frame (s) for the pitches below `lowBelowHz`; 0 = one frame for every pitch
  lowBelowHz: 130,     // at 93 ms the Hann lobe is 2 / 0.093 = 21 Hz from centre to zero: below 130 Hz neither the 1st nor the 2nd partial of two neighbouring semitones is that far apart
  harmonics: 8,
  halfCents: 25,       // a harmonic peak is searched within this many cents of where the pitch puts it
  whiten: 80,          // bins either side that the spectrum is divided by (timbre and the room, not the note)
  theta: 0.3,          // the normalised evidence at which a frame counts for neither the note nor against it
  ghost: 0.12,         // a ghost event (the audio never shows it) pays this per frame
  onset: 8,            // weight of the start bonus (rise of the event's evidence across the boundary), in frames
  durWeight: 10,       // weight of the squared log-ratio of a segment's length to the score's expectation, in frames
  durMax: 3.0,         // a segment may be this many times longer or shorter than the tempo says
  band: 0.6,           // the minimum half-width (s) a start may move from the baseline's interpolation
  bandShare: 0.25,     // ... and the share of the gap it may move, whichever is larger
  bandMax: 3,          // ... never more than this many seconds
  bandBeats: null,     // OFF. A number (tempo track): the cap is also this many of the take's own beats (the median seconds per
                       // beat between its confirmed anchors), whichever is larger, so a slow take keeps the room a normal one has
  rival: 0,            // how much of the amount by which another pitch of the score out-sounds this event's pitch is taken off its evidence
  sureEv: 0.5,         // a solved start is SURE when its pitch's mean evidence over the event is at least this ...
  sureRise: 0.15,      // ... and the evidence rises at least this much at the start
  ownEvidence: false,  // true: the pinned event before a gap is credited with its own evidence up to the first gap event's start. MEASURED (design, quick): it fixes a repeated note beside an anchor on synthetic audio and costs CLICK@100 87.6 -> 86.3 on the real recordings, where a sounding note's resonance keeps its evidence up under the next one: off
  edges: true,         // also solve the events before the first anchor and after the last
  maxEvents: 400,      // a gap with more events than this keeps the baseline
  confirm: true,       // an anchor must also be confirmed by the frames
  confirmRise: 0.4,    // evidence after the stamp minus before it, normalised
  // A NOTE ENTERING FROM SILENCE. The 'before' frames above sit 23-58 ms ahead of the stamp, and a 186 ms frame there already
  // holds 35-70 ms of the note; after silence the whitening reads that leading edge as the pitch, the rise falls under
  // confirmRise and a clean, exact anchor is refused, then re-solved up to half a frame early, into the silence (the browser
  // check tuning-display-check.mjs, TUNING=cents: note 12 at 82 ms early, so the 90 ms note before it lost the tempo it is judged
  // by; tests/hybrid-confirm.test.js). A number = dB: where the audio over the frame before the stamp is that much quieter than
  // the note's first 100 ms, 'before' is read from frames whose window ends before the stamp. true = everywhere, false = never.
  // MEASURED, free bench design (wave 4 tunewire REPORT-fixer2), RIGHT0 / @50z / @100:
  //   true (everywhere): @100 down on every MusicNet set (mn-plain 86.3 -> 81.3, mn-mid 83.7 -> 79.3), bach-violin 92.7 -> 87.6:
  //     on real legato takes the refused stamps are late and the frames' time is the better one. Dead end.
  //   30 dB, hybrid: no set worse by more than 0.1 (mn-restart RIGHT0 70.4 -> 70.3); expressive-violin 75.8 -> 76.2 RIGHT0,
  //     urmp 79.2 -> 79.4, mn-silence 73.9 -> 74.0. jumps+attack: within 0.2 everywhere (expressive-violin-written RIGHT0 81.5 ->
  //     81.3, urmp @100 96.0 -> 95.9; mn-silence +0.1). 20 dB the same within 0.1, urmp RIGHT0 80.0. 30: the default.
  confirmClear: 30,
  nominal: null,       // one time per event from jump-path.js: an event may also be looked for around it ...
  leanHalf: 0.3,       // ... within this many seconds
  trust: 1,            // 1 = an event is expected to last as written; less = leaning towards the time `nominal` gives it
  lead: 0,             // seconds added to every solved start; 'anchors' = the median offset between the segmenter's stamp and the frame clock's rise at the confirmed anchors (label-free)
  attack: false,       // true (or attack-snap.js options): a solved note that came out of near silence is put on its own attack. Off: nothing changes
  repeats: false,      // true (or repeat-attack.js options): solved notes that repeat the pitch before them are put, in order, on the re-attacks of that pitch's own energy (repeat-attack.js). Off: nothing changes
});

// NAMED SETS OF NUMBERS, asked for with `options.preset`; anything else in `options` still wins over the set.
// 'short': a 93 ms frame for pitches from 130 Hz up and 186 ms for those below, and the take's own tuning. A short
// frame's evidence rises faster across a true start, so an anchor is asked for a bigger rise than at 186 ms.
// Better on most design sets and worse on some (rhythm07 and head by RIGHT0, head, mid and restart by @100: handover,
// "SHORT FRAME"), so it is off unless asked for. Choosing the frame per PASSAGE, by speed, was built and was worse.
// The tuning is for a take away from A440; on the design sets, which are near it, it buys nothing measurable.
export const GAP_PRESETS = Object.freeze({
  short: Object.freeze({ frameSeconds: 0.093, lowFrameSeconds: 0.186, confirmRise: 0.5, tuning: 'recording' }),
});
const settings = (options) => {
  // null, and a key whose value is undefined (an `a4` nobody knows), mean "the default"
  const given = Object.fromEntries(Object.entries(options ?? {}).filter(([, v]) => v !== undefined));
  return { ...GAP_DEFAULTS, ...(GAP_PRESETS[given.preset] ?? {}), ...given };
};

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// ---------------------------------------------------------------------------
// frames
// ---------------------------------------------------------------------------
function makeFft(n) {
  const levels = Math.log2(n);
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) if (i & (1 << b)) r |= 1 << (levels - 1 - b);
    rev[i] = r;
  }
  return (re, im) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tr = re[l] * cos[k] - im[l] * sin[k];
          const ti = re[l] * sin[k] + im[l] * cos[k];
          re[l] = re[j] - tr; im[l] = im[j] - ti;
          re[j] += tr; im[j] += ti;
        }
      }
    }
  };
}

const hz = (midi, a4 = 440) => a4 * 2 ** ((midi - 69) / 12);

// Crude, and enough: the comb reads below ~4 kHz, where a boxcar of 2 is flat to within a dB, and what aliases in
// from above is broadband and removed by the whitening.
function decimated(samples, sampleRate, targetRate) {
  const factor = Math.max(1, Math.round(sampleRate / targetRate));
  const m = Math.floor(samples.length / factor);
  const x = new Float32Array(m);
  for (let i = 0; i < m; i++) { let s = 0; for (let k = 0; k < factor; k++) s += samples[i * factor + k]; x[i] = s / factor; }
  return { x, factor, rate: sampleRate / factor };
}

function frameLength(seconds, rate) {
  let N = 1;
  while (N * 1.4142 < seconds * rate) N <<= 1; // the power of two nearest the asked length
  return N;
}

function hann(N) {
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  return win;
}

// THE RECORDING'S OWN TUNING, in cents against `a4`, from the audio alone: where the spectral peaks near the score's
// pitches sit on the circle of one semitone (a circular mean, as in tuning-offset.js, because +-50 is a fold). Read
// from up to 600 frames spread over the take, so it costs the same for a long take as for a short one. Only peaks
// where the score's pitches have their 1st, 2nd or 4th partial vote: the 5th and 7th are not where equal temperament
// puts a note. 0 when the peaks
// do not agree (`tightness` under 0.1; thousands of unrelated peaks give about 0.03) or are too few.
export function recordingTuning(samples, sampleRate, midis, { a4 = 440, targetRate = GAP_DEFAULTS.targetRate } = {}) {
  const { x, rate } = decimated(samples, sampleRate, targetRate);
  const N = frameLength(0.186, rate);
  const Z = N * 2;
  const frames = Math.min(600, Math.floor(x.length / N));
  const none = { cents: 0, tightness: 0, peaks: 0 };
  if (frames < 1) return none;
  const wanted = new Set();
  for (const m of midis) for (const up of [0, 12, 24]) wanted.add(Math.round(m) + up);
  const win = hann(N);
  const fft = makeFft(Z);
  const re = new Float64Array(Z); const im = new Float64Array(Z);
  const mag = new Float64Array(Z / 2);
  const lo = Math.max(2, Math.ceil((150 * Z) / rate));
  const hi = Math.min(Z / 2 - 2, Math.floor((3000 * Z) / rate));
  let sin = 0; let cos = 0; let weight = 0; let peaks = 0;
  for (let f = 0; f < frames; f++) {
    const at = frames > 1 ? Math.floor((f * (x.length - N)) / (frames - 1)) : 0;
    re.fill(0); im.fill(0);
    for (let i = 0; i < N; i++) re[i] = x[at + i] * win[i];
    fft(re, im);
    let top = 0;
    for (let k = lo - 1; k <= hi + 1; k++) { mag[k] = Math.hypot(re[k], im[k]); if (k >= lo && k <= hi && mag[k] > top) top = mag[k]; }
    if (top < 1e-6) continue;
    for (let k = lo; k <= hi; k++) {
      if (mag[k] < 0.1 * top || mag[k] < mag[k - 1] || mag[k] <= mag[k + 1]) continue;
      const a = Math.log(mag[k - 1] + 1e-12); const b = Math.log(mag[k] + 1e-12); const c = Math.log(mag[k + 1] + 1e-12);
      const p = k + (a - c) / (2 * (a - 2 * b + c) || -1);
      const midi = 69 + 12 * Math.log2(((p * rate) / Z) / a4);
      if (!wanted.has(Math.floor(midi)) && !wanted.has(Math.ceil(midi))) continue;
      const w = mag[k] / top;
      const angle = 2 * Math.PI * midi;
      sin += w * Math.sin(angle); cos += w * Math.cos(angle); weight += w; peaks++;
    }
  }
  if (peaks < 50) return none;
  const tightness = Math.hypot(sin, cos) / weight;
  return { cents: tightness >= 0.1 ? (Math.atan2(sin, cos) / (2 * Math.PI)) * 100 : 0, tightness, peaks };
}

// A NOTE ON THE FRAME LENGTH. 186 ms is long for locating an onset and was not chosen for that: a semitone at the
// bottom of a cello is 4 Hz and only a window this long (or the harmonics, which need less) tells one pitch of the
// score from the next. The sweep on the DESIGN recordings (frame 93 / 186 / 372 ms) put the CLICK@100 within a point
// of each other and CLICK@50 4 points higher at 186 ms; the start of an event is not read off one frame's value but
// off where the evidence RISES across several, so the length blurs the edge without moving its middle.
// 2026-12-02, free bench (RIGHT0, @50z, twelve instruments): with 93 ms (GAP_PRESETS.short) the starts lie closer
// together around their delay on most sets, urmp and expressive most of all, for all but the low pitches; it is NOT
// better everywhere, and as the app uses the clicks (no delay taken off) @50 is 1-3 points lower on the MusicNet sets
// at their own speed (whose labels are 25-40 ms early).
//
// Evidence for each pitch in `midis`, every frame: { hop (s), frames, centre(f) (s), ev[pitch][frame], flux[frame] },
// each pitch normalised to its own 98th percentile over the take, so a pitch the instrument plays quietly and one
// it plays loudly both reach about 1 when they sound.
export function frameEvidence(samples, sampleRate, midis, options = {}) {
  const o = settings(options);
  const { x, factor, rate } = decimated(samples, sampleRate, o.targetRate);
  const m = x.length;
  const N = frameLength(o.frameSeconds, rate);
  const hop = Math.max(1, Math.round(o.hopSeconds * rate));
  const frames = Math.max(0, Math.floor((m - N) / hop) + 1);
  const ps = midis.length;
  const cents = o.tuning === 'recording' ? recordingTuning(samples, sampleRate, midis, o).cents : o.tuning;
  const reference = o.a4 * 2 ** (cents / 1200);
  const raw = Array.from({ length: ps }, () => new Float32Array(frames));
  const flux = new Float32Array(frames);
  // One pass over the take with frames of `len` samples, filling the rows `rows`. The frames of every length are
  // centred at the same instants (those of the N-sample frame), so a longer one only looks further on both sides.
  const pass = (len, rows, withFlux) => {
    const Z = len * 2; // zero padded: bins every rate / Z
    const win = hann(len);
    const fft = makeFft(Z);
    const re = new Float64Array(Z);
    const im = new Float64Array(Z);
    const bins = Z / 2;
    const binHz = rate / Z;
    const csum = new Float64Array(bins + 1);
    const mag = new Float32Array(bins);
    const white = new Float32Array(bins);
    const prev = new Float32Array(bins);
    const plan = rows.map((p) => {
      const f0 = hz(midis[p], reference);
      const list = [];
      for (let h = 1; h <= o.harmonics; h++) {
        const f = f0 * h;
        if (f > 0.45 * rate) break;
        const lo = Math.max(1, Math.floor((f * 2 ** (-o.halfCents / 1200)) / binHz));
        const hi = Math.min(bins - 2, Math.ceil((f * 2 ** (o.halfCents / 1200)) / binHz));
        if (hi < lo) continue;
        list.push({ lo, hi, w: 1 / Math.sqrt(h) });
      }
      return list;
    });
    const wsum = plan.map((l) => l.reduce((a, b) => a + b.w, 0) || 1);
    const before = (len - N) / 2;
    for (let f = 0; f < frames; f++) {
      const at = f * hop - before;
      for (let i = 0; i < len; i++) { const k = at + i; re[i] = k >= 0 && k < m ? x[k] * win[i] : 0; im[i] = 0; }
      for (let i = len; i < Z; i++) { re[i] = 0; im[i] = 0; }
      fft(re, im);
      csum[0] = 0;
      for (let k = 0; k < bins; k++) { mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]); csum[k + 1] = csum[k] + mag[k]; }
      const wb = o.whiten;
      let fl = 0;
      for (let k = 0; k < bins; k++) {
        const a = Math.max(0, k - wb); const b = Math.min(bins, k + wb + 1);
        const bg = (csum[b] - csum[a]) / (b - a) + 1e-9;
        white[k] = Math.sqrt(Math.min(mag[k] / bg, 25));
      }
      if (withFlux) {
        if (f > 0) for (let k = 0; k < bins; k++) { const d = white[k] - prev[k]; if (d > 0) fl += d; }
        flux[f] = fl;
        prev.set(white);
      }
      for (let q = 0; q < rows.length; q++) {
        let s = 0;
        for (const { lo, hi, w } of plan[q]) { let best = 0; for (let k = lo; k <= hi; k++) if (white[k] > best) best = white[k]; s += w * best; }
        raw[rows[q]][f] = s / wsum[q];
      }
    }
  };
  const L = o.lowFrameSeconds > 0 ? frameLength(o.lowFrameSeconds, rate) : N;
  const isLow = midis.map((mi) => L > N && hz(mi, reference) < o.lowBelowHz);
  const rowsWhere = (low) => midis.map((_, p) => p).filter((p) => isLow[p] === low);
  pass(N, rowsWhere(false), true);
  if (isLow.includes(true)) pass(L, rowsWhere(true), false);
  const tops = []; // each pitch's own loud end and floor, before it is put on a 0..1 scale
  const bottoms = [];
  const ev = raw.map((arr) => {
    const sorted = Float32Array.from(arr).sort();
    const top = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.98))] || 1;
    const bottom = sorted[Math.floor(sorted.length * 0.2)] || 0;
    tops.push(top); bottoms.push(bottom);
    const out = new Float32Array(arr.length);
    const span = Math.max(1e-6, top - bottom);
    for (let i = 0; i < arr.length; i++) out[i] = clamp((arr[i] - bottom) / span, 0, 1.5);
    return out;
  });
  const fs = Float32Array.from(flux).sort();
  const ftop = fs[Math.min(fs.length - 1, Math.floor(fs.length * 0.95))] || 1;
  for (let i = 0; i < flux.length; i++) flux[i] = Math.min(1.5, flux[i] / ftop);
  // the strongest and second strongest pitch of the score in every frame (to say how much a pitch is out-sounded)
  const top1 = new Float32Array(frames); const top1row = new Int32Array(frames).fill(-1); const top2 = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let a = -1; let ar = -1; let b = -1;
    for (let p = 0; p < ps; p++) { const v = ev[p][f]; if (v > a) { b = a; a = v; ar = p; } else if (v > b) b = v; }
    top1[f] = Math.max(0, a); top1row[f] = ar; top2[f] = Math.max(0, b);
  }
  const hopSec = (hop * factor) / sampleRate;
  const frameSec = (N * factor) / sampleRate;
  return { hop: hopSec, frames, cents, frameSeconds: frameSec, centre: (f) => f * hopSec + frameSec / 2, ev, flux, midis, top1, top1row, top2, tops, bottoms };
}

// ---------------------------------------------------------------------------
// events: notes written at one beat are one event
// ---------------------------------------------------------------------------
export function eventsOf(notes) {
  const order = notes.map((n, i) => i).sort((a, b) => notes[a].onsetBeats - notes[b].onsetBeats || a - b);
  const events = [];
  for (const i of order) {
    const last = events[events.length - 1];
    if (last && Math.abs(notes[i].onsetBeats - last.beat) < 1e-6) last.notes.push(i);
    else events.push({ beat: notes[i].onsetBeats, notes: [i] });
  }
  for (let e = 0; e < events.length; e++) {
    const next = events[e + 1];
    const longest = Math.max(...events[e].notes.map((i) => notes[i].durBeats || 0));
    events[e].ioi = next ? next.beat - events[e].beat : Math.max(longest, 0.25);
    if (events[e].notes.some((i) => notes[i].open)) events[e].open = true;
  }
  return events;
}

// A REST NOBODY KNOWS THE LENGTH OF (`open` on the notes before it: measures of rest on a scanned page, which one player counts
// and another skips). The heard notes say: between the two pins around it the notes take their beats at the pace of the
// stretches nearest by, and what is left over was the rest (of several rests there, shared as the path has them). Before the
// first pin and after the last there is nothing to measure between, and the path's own moments (`nominal`) say it alone. Never
// less than nothing. The beats after it move by that much, so the line between pins, the expected lengths and the repeats all
// go by the take. Without such a note nothing here runs.
const OPEN_NEAR = 4; // stretches between pins on either side that give the pace
export function openRests(events, pins, pinned, nominal = null) {
  const pace = [];
  for (let q = 1; q < pins.length; q++) {
    const P = pins[q - 1]; const Q = pins[q];
    const beats = events[Q].beat - events[P].beat; const sec = pinned[Q] - pinned[P];
    pace.push({ P, Q, beats, sec, open: events.slice(P, Q).filter((e) => e.open).length });
  }
  const add = new Array(events.length).fill(0);
  const good = (x) => !x.open && x.beats > 0 && x.sec > 0;
  const middle = (list) => list.sort((a, b) => a - b)[list.length >> 1];
  // with no such stretch, the path's own pace
  const path = nominal ? middle(events.map((ev, e) => (nominal[e + 1] - nominal[e]) / ev.ioi).filter((x, e) => x > 0 && !events[e].open && Number.isFinite(x))) : undefined;
  // the pace of the stretches nearest: those before `before` and those from `after` on
  const paceAt = (before, after) => middle([...pace.slice(0, before).filter(good).slice(-OPEN_NEAR), ...pace.slice(after).filter(good).slice(0, OPEN_NEAR)].map((x) => x.sec / x.beats)) ?? path;
  const seen = (e, sec) => (nominal && e + 1 < events.length ? Math.max(0, (nominal[e + 1] - nominal[e]) / sec - events[e].ioi) || 0 : 0);
  const share = (from, to, sec, total = null) => {
    const list = [];
    for (let e = from; e < to; e++) if (events[e].open) list.push(e);
    const by = list.map((e) => seen(e, sec)); const sum = by.reduce((a, b) => a + b, 0);
    list.forEach((e, k) => { add[e] = total === null ? by[k] : sum > 0 ? (total * by[k]) / sum : total / list.length; });
  };
  pace.forEach(({ P, Q, beats, sec, open }, q) => {
    const by = open && sec > 0 ? paceAt(q, q + 1) : 0;
    if (by > 0) share(P, Q, by, Math.max(0, sec / by - beats));
  });
  const [head, tail] = [paceAt(0, 0), paceAt(pace.length, pace.length)];
  if (head > 0) share(0, pins[0] ?? events.length, head);
  if (tail > 0 && pins.length) share(pins[pins.length - 1], events.length, tail);
  let moved = 0;
  for (let e = 0; e < events.length; e++) { events[e].beat += moved; events[e].ioi += add[e]; moved += add[e]; }
}

// The rise of an event's evidence across frame f: the mean of the three frames from f on minus the mean of the three
// before it, plus half the broadband flux where the pitch is there at all. One definition, used by the path
// (a start bonus) and by the anchors (to put the path's clock on the segmenter's).
export function riseAt(F, rows, f) {
  const at = (g) => clamp(g, 0, F.frames - 1);
  let before = 0; let after = 0;
  for (let d = 1; d <= 3; d++) {
    for (const r of rows) { before += F.ev[r][at(f - d)]; after += F.ev[r][at(f + d - 1)]; }
  }
  before /= 3 * rows.length; after /= 3 * rows.length;
  return Math.max(0, after - before) + 0.5 * F.flux[at(f)] * (after > 0.25 ? 1 : 0);
}

// ---------------------------------------------------------------------------
// the path through one gap
// ---------------------------------------------------------------------------
// HOW FAR A START MAY MOVE from the line between two pins `gap` seconds apart: a share of the gap, at least `band`, at most
// `bandMax` seconds. A flat cap in seconds is a cap in music that shrinks as the player slows: at half speed a gap of the
// same notes is twice as long and its drift twice as wide, and design 2220 at x0.5 lost its gaps against 3 s (strips, as
// read 52.6, perfect page 37.9; with a cap of 8 s 59.7 / 53.6). With `bandBeats` the cap is also that many of the take's
// own beats (`takeBeat`, set by hybridClicks), whichever is larger: never narrower than before.
export function bandHalf(o, gap) {
  const cap = o.bandBeats > 0 && o.takeBeat > 0 ? Math.max(o.bandMax, o.bandBeats * o.takeBeat) : o.bandMax;
  return clamp(Math.max(o.band, o.bandShare * gap), o.band, cap);
}

// The take's own seconds per beat: the median over the stretches between neighbouring pins (times `t`, beats `b`).
export function medianBeat(t, b) {
  const r = [];
  for (let k = 1; k < t.length; k++) if (b[k] > b[k - 1] && t[k] > t[k - 1]) r.push((t[k] - t[k - 1]) / (b[k] - b[k - 1]));
  r.sort((x, y) => x - y);
  return r.length ? r[r.length >> 1] : 0;
}

// events[first .. first+count-1] lie strictly between the pinned time tP (the start of the event before them) and
// tQ (the start of the event after). Returns the start time of each, or null where the gap cannot be solved.
function solveGap({ F, events, first, count, tP, tQ, bP, bQ, spb, rowsP = null, o }) {
  const k = count;
  const hop = F.hop;
  // A missing pin (the take's first or last stretch) is an open end: the line comes from the nearest pins on the
  // other side and the path may run to the first or last frame.
  if (tP === null && tQ === null) return null;
  const beatOf = (e) => events[first + e].beat;
  const nominal = (e) => (tP !== null ? tP + (beatOf(e) - bP) * spb : tQ - (bQ - beatOf(e)) * spb);
  const half = tP !== null && tQ !== null ? bandHalf(o, tQ - tP) : o.band * 2.5;
  const frameAt = (t) => Math.round((t - F.frameSeconds / 2) / hop);
  const fLo = new Int32Array(k);
  const fHi = new Int32Array(k);
  const fP = tP !== null ? frameAt(tP) : -1;
  const fQ = tQ !== null ? frameAt(tQ) : F.frames - 1;
  if ((tP !== null && fP < 0) || fQ > F.frames - 1 || fQ <= fP + k) return null;
  for (let e = 0; e < k; e++) {
    // `o.nominal` (one time per event, from jump-path.js): where a path that did not use the rhythm has the event.
    const lean = o.nominal ? o.nominal[first + e] : null;
    const lo = lean === null ? nominal(e) - half : Math.min(nominal(e) - half, lean - o.leanHalf);
    const hi = lean === null ? nominal(e) + half : Math.max(nominal(e) + half, lean + o.leanHalf);
    fLo[e] = Math.max(fP + 1, frameAt(lo));
    fHi[e] = Math.min(fQ - 1, frameAt(hi));
    if (fHi[e] < fLo[e]) return null;
  }
  // monotone bounds: an event cannot start before its predecessor can, nor after its successor can
  for (let e = 1; e < k; e++) fLo[e] = Math.max(fLo[e], fLo[e - 1] + 1);
  for (let e = k - 2; e >= 0; e--) fHi[e] = Math.min(fHi[e], fHi[e + 1] - 1);
  for (let e = 0; e < k; e++) if (fHi[e] < fLo[e]) return null;
  const evOf = (e, f) => {
    const list = events[first + e].pitchRows;
    let s = 0;
    for (let q = 0; q < list.length; q++) s += F.ev[list[q]][f];
    s /= list.length;
    if (o.rival > 0) {
      const own = list.includes(F.top1row[f]);
      const other = own ? F.top2[f] : F.top1[f];
      if (other > s) s -= o.rival * (other - s);
    }
    return s;
  };
  const lo0 = Math.max(0, fP - 1);
  const hi0 = Math.min(F.frames - 1, fQ + 1);
  const W = hi0 - lo0 + 1;
  const pref = [];
  const rise = [];
  const at = (f) => clamp(f, 0, F.frames - 1);
  for (let e = 0; e < k; e++) {
    const p = new Float64Array(W + 1);
    const rs = new Float32Array(W);
    for (let i = 0; i < W; i++) {
      const f = lo0 + i;
      p[i + 1] = p[i] + (evOf(e, f) - o.theta);
      rs[i] = riseAt(F, events[first + e].pitchRows, f);
    }
    pref.push(p); rise.push(rs);
  }
  // The pinned event before the gap also owns the frames up to the first gap event's start. Without its evidence in
  // the sum, a gap event of the SAME pitch (a repeated note) would harvest P's own sound by starting early.
  let prefP = null;
  if (rowsP && tP !== null) {
    prefP = new Float64Array(W + 1);
    for (let i = 0; i < W; i++) {
      let v = 0;
      for (const r of rowsP) v += F.ev[r][lo0 + i];
      v /= rowsP.length;
      if (o.rival > 0) { const own = rowsP.includes(F.top1row[lo0 + i]); const other = own ? F.top2[lo0 + i] : F.top1[lo0 + i]; if (other > v) v -= o.rival * (other - v); }
      prefP[i + 1] = prefP[i] + (v - o.theta);
    }
  }
  const idx = (f) => f - lo0;
  const beatSec = (e) => Math.max(hop * 2, (e < 0 ? beatOf(0) - (bP ?? beatOf(0)) : events[first + e].ioi) * spb);
  // how long an event is expected to last: what is written, or (`o.trust` < 1) leaning towards what the path has
  const leanAt = (e) => (e < 0 ? tP : e >= k ? tQ : o.nominal[first + e]);
  // a note at the pitch of the one before it begins nowhere a pitch path can see: the written length stands
  const again = (e) => `${events[first + e]?.pitchRows}` === `${events[first + e - 1]?.pitchRows}`;
  const expSec = (e) => {
    if (!o.nominal || o.trust >= 1) return beatSec(e);
    const a = leanAt(e); const b = leanAt(e + 1);
    if (a === null || b === null || !(b > a) || again(e) || again(e + 1)) return beatSec(e);
    return Math.max(hop * 2, beatSec(e) ** o.trust * Math.max(hop * 2, b - a) ** (1 - o.trust));
  };
  const best = []; const back = [];
  for (let e = 0; e < k; e++) {
    const n = fHi[e] - fLo[e] + 1;
    best.push(new Float64Array(n).fill(-Infinity));
    back.push(new Int32Array(n).fill(-1));
  }
  // event e occupies frames [s, t)
  const segScore = (e, s, t, free = false) => {
    const lenS = (t - s) * hop;
    const real = pref[e][idx(t)] - pref[e][idx(s)];
    const ghost = -o.ghost * (t - s);
    const ratio = Math.log(Math.max(lenS, hop) / expSec(e));
    return Math.max(real, ghost) - (free ? 0 : o.durWeight * ratio * ratio);
  };
  const startBonus = (e, s) => o.onset * rise[e][idx(s)];
  const preSeg = (s) => {
    if (tP === null) return 0;
    const len = Math.max(hop, (s - fP) * hop);
    const ratio = Math.log(len / expSec(-1));
    const own = prefP ? Math.max(prefP[idx(s)] - prefP[idx(fP)], -o.ghost * (s - fP)) : 0;
    return own - o.durWeight * ratio * ratio;
  };
  for (let s = fLo[0]; s <= fHi[0]; s++) best[0][s - fLo[0]] = preSeg(s) + startBonus(0, s);
  for (let e = 1; e < k; e++) {
    const exp = expSec(e - 1);
    const dMin = Math.max(1, Math.floor(exp / o.durMax / hop));
    const dMax = Math.max(dMin, Math.ceil((exp * o.durMax) / hop));
    for (let s = fLo[e]; s <= fHi[e]; s++) {
      let bestV = -Infinity; let bestFrom = -1;
      const a = Math.max(fLo[e - 1], s - dMax);
      const b = Math.min(fHi[e - 1], s - dMin);
      for (let sp = a; sp <= b; sp++) {
        const pv = best[e - 1][sp - fLo[e - 1]];
        if (pv === -Infinity) continue;
        const v = pv + segScore(e - 1, sp, s);
        if (v > bestV) { bestV = v; bestFrom = sp; }
      }
      if (bestFrom >= 0) { best[e][s - fLo[e]] = bestV + startBonus(e, s); back[e][s - fLo[e]] = bestFrom; }
    }
  }
  let endV = -Infinity; let endAt = -1;
  const lastFrames = Math.max(1, Math.ceil(expSec(k - 1) / hop));
  for (let s = fLo[k - 1]; s <= fHi[k - 1]; s++) {
    const v = best[k - 1][s - fLo[k - 1]];
    if (v === -Infinity || fQ <= s) continue;
    const total = tQ !== null ? v + segScore(k - 1, s, fQ) : v + segScore(k - 1, s, Math.min(fQ, s + lastFrames), true);
    if (total > endV) { endV = total; endAt = s; }
  }
  if (endAt < 0) return null;
  const starts = new Array(k);
  let s = endAt;
  for (let e = k - 1; e >= 0; e--) {
    starts[e] = s;
    s = back[e][s - fLo[e]];
  }
  // What the path itself can say about each event: the mean evidence of its pitch over its segment, the rise at
  // its start, and whether it would rather have been a ghost. `sure` is the label the click carries.
  return starts.map((f, e) => {
    const t = e + 1 < k ? starts[e + 1] : (tQ !== null ? fQ : Math.min(fQ, f + lastFrames));
    const len = Math.max(1, t - f);
    const meanEv = (pref[e][idx(t)] - pref[e][idx(f)]) / len + o.theta;
    const rs = rise[e][idx(f)];
    return { time: F.centre(f), meanEv, rise: rs, sure: meanEv >= o.sureEv && rs >= o.sureRise };
  });
}

// GAP_DEFAULTS.confirmClear: true = always; a number = only where the mean square of the audio over the frame before the stamp
// is that many dB under the note's first 100 ms (a note entering from silence). `at` in the seconds of `samples`.
function clearBefore(rule, samples, sampleRate, at, F) {
  if (!rule) return false;
  if (rule === true) return true;
  if (!samples || !Number.isFinite(at)) return false;
  const ms = (a, b) => {
    const i0 = Math.max(0, Math.floor(a * sampleRate)); const i1 = Math.min(samples.length, Math.floor(b * sampleRate));
    let e = 0; for (let i = i0; i < i1; i++) e += samples[i] * samples[i];
    return i1 > i0 ? e / (i1 - i0) : 0;
  };
  const quiet = ms(at - F.frameSeconds, at - 0.01); const loud = ms(at, at + 0.1);
  return loud > 0 && 10 * Math.log10((quiet + 1e-12) / loud) <= -rule;
}

// ---------------------------------------------------------------------------
// the whole refinement
// ---------------------------------------------------------------------------
// notes: [{ midi, onsetBeats, durBeats }]; baseline: [{ start, estimated }] one per note (what clickTimesOf returned).
// `evidence` may be a piece of a take (jump-path.js cut): `audioFrom` is then where in `samples` (s) its clock has its zero.
// Returns { clicks: [{ start, estimated, hybrid }], stats }.
export function hybridClicks({ samples, sampleRate, notes, baseline, options = {}, evidence, rows, audioFrom = 0 } = {}) {
  const o = settings(options);
  const out = baseline.map((b) => ({ start: b.start, estimated: b.estimated, hybrid: false }));
  const stats = { anchors: 0, confirmed: 0, gaps: 0, solved: 0, notesMoved: 0, events: 0 };
  if (!notes.length) return { clicks: out, stats };
  const pitches = [...new Set(notes.map((n) => n.midi))].sort((a, b) => a - b);
  // `rows`: where each pitch's row is, when the evidence handed in was made for more pitches than these notes use
  const row = rows ?? new Map(pitches.map((p, i) => [p, i]));
  const F = evidence ?? frameEvidence(samples, sampleRate, pitches, o);
  const events = eventsOf(notes);
  stats.events = events.length;
  for (const ev of events) ev.pitchRows = [...new Set(ev.notes.map((i) => row.get(notes[i].midi)))];
  const evAt = (r, f) => F.ev[r][clamp(f, 0, F.frames - 1)];
  const frameOf = (t) => Math.round((t - F.frameSeconds / 2) / F.hop);

  const pinned = new Array(events.length).fill(null);
  const pinnedRow = new Array(events.length).fill(null);
  for (let e = 0; e < events.length; e++) {
    const heard = events[e].notes.filter((i) => baseline[i].start !== null && !baseline[i].estimated);
    if (!heard.length) continue;
    // a note set by hand is a fixed anchor: it is not asked to prove itself, and nothing moves it
    const byHand = heard.filter((j) => baseline[j].hand);
    const i = (byHand.length ? byHand : heard).reduce((a, b) => (baseline[b].start < baseline[a].start ? b : a));
    stats.anchors++;
    if (o.confirm && !baseline[i].hand) {
      const f = frameOf(baseline[i].start);
      const r = row.get(notes[i].midi);
      let before = 0; let after = 0;
      const clear = clearBefore(o.confirmClear, samples, sampleRate, baseline[i].start + audioFrom, F) ? Math.round(F.frameSeconds / 2 / F.hop) : 0;
      for (let d = 1; d <= 4; d++) { before += evAt(r, f - d - 1 - clear); after += evAt(r, f + d); }
      if ((after - before) / 4 < o.confirmRise) continue;
    }
    stats.confirmed++;
    pinned[e] = baseline[i].start;
    pinnedRow[e] = [row.get(notes[i].midi)];
  }
  // THE CLOCKS. A solved start is the centre of the frame where the event's evidence begins; a segmenter stamp is
  // where the segmenter says the sound began. They are not the same instant (the window, the segmenter's own
  // latency), so before the two are mixed along one piece the path's clock is put on the stamps' clock: the
  // median, over the confirmed anchors, of (stamp - the frame centre where that anchor's own rise peaks nearby).
  // Nothing here reads a label.
  let lead = typeof o.lead === 'number' ? o.lead : 0;
  if (o.lead === 'anchors') {
    const offs = [];
    for (let e = 0; e < events.length; e++) {
      if (pinned[e] === null) continue;
      const f0 = frameOf(pinned[e]);
      let bestF = -1; let bestR = 0.2;
      for (let f = f0 - 6; f <= f0 + 6; f++) { const r = riseAt(F, pinnedRow[e], f); if (r > bestR) { bestR = r; bestF = f; } }
      if (bestF >= 0) offs.push(pinned[e] - F.centre(bestF));
    }
    offs.sort((a, b) => a - b);
    lead = offs.length >= 8 ? offs[offs.length >> 1] : 0;
    stats.lead = lead;
  }
  const pins = [];
  for (let e = 0; e < events.length; e++) if (pinned[e] !== null) pins.push(e);
  if (events.some((e) => e.open)) openRests(events, pins, pinned, o.nominal ?? null);
  const place = (first, count, starts) => {
    if (!starts) return;
    stats.solved++;
    for (let g = 0; g < count; g++) {
      for (const i of events[first + g].notes) {
        const t = Math.max(0, starts[g].time + lead);
        if (Math.abs(t - (out[i].start ?? -9)) > 1e-6) stats.notesMoved++;
        out[i] = { start: t, estimated: true, hybrid: true, sure: starts[g].sure, meanEv: starts[g].meanEv, rise: starts[g].rise };
      }
    }
  };
  if (o.bandBeats > 0) {
    o.takeBeat = medianBeat(pins.map((e) => pinned[e]), pins.map((e) => events[e].beat));
    stats.takeBeat = o.takeBeat;
  }
  for (let q = 1; q < pins.length; q++) {
    const P = pins[q - 1]; const Q = pins[q];
    const count = Q - P - 1;
    if (count < 1) continue;
    stats.gaps++;
    if (count > o.maxEvents) continue;
    const tP = pinned[P]; const tQ = pinned[Q];
    if (!(tQ > tP)) continue;
    place(P + 1, count, solveGap({ F, events, first: P + 1, count, tP, tQ, bP: events[P].beat, bQ: events[Q].beat, spb: (tQ - tP) / Math.max(1e-6, events[Q].beat - events[P].beat), rowsP: o.ownEvidence ? events[P].pitchRows : null, o }));
  }
  // THE TAKE'S OPEN ENDS: events before the first pin and after the last. The line comes from the nearest few pins.
  if (o.edges && pins.length >= 3) {
    const lineOf = (a, b) => (pinned[pins[b]] - pinned[pins[a]]) / (events[pins[b]].beat - events[pins[a]].beat);
    const m = Math.min(5, pins.length - 1);
    const front = lineOf(0, m); const back = lineOf(pins.length - 1 - m, pins.length - 1);
    if (pins[0] > 0 && front > 0 && Number.isFinite(front) && pins[0] <= o.maxEvents) {
      place(0, pins[0], solveGap({ F, events, first: 0, count: pins[0], tP: null, tQ: pinned[pins[0]], bP: null, bQ: events[pins[0]].beat, spb: front, o }));
    }
    const lastPin = pins[pins.length - 1];
    const tail = events.length - 1 - lastPin;
    if (tail > 0 && back > 0 && Number.isFinite(back) && tail <= o.maxEvents) {
      place(lastPin + 1, tail, solveGap({ F, events, first: lastPin + 1, count: tail, tP: pinned[lastPin], tQ: null, bP: events[lastPin].beat, bQ: null, spb: back, rowsP: o.ownEvidence ? events[lastPin].pitchRows : null, o }));
    }
  }
  if (o.attack && samples) {
    const times = snapAttacks({
      samples, sampleRate, reach: F.frameSeconds / 2, begin: audioFrom, options: o.attack === true ? {} : o.attack,
      events: events.map((ev) => {
        const timed = ev.notes.map((i) => out[i].start).filter(Number.isFinite);
        return { time: timed.length ? Math.min(...timed) + audioFrom : null, midis: [...new Set(ev.notes.map((i) => notes[i].midi))], placed: ev.notes.every((i) => out[i].hybrid) };
      }),
    });
    stats.attacks = 0;
    times.forEach((t, e) => { if (t !== null) { stats.attacks++; for (const i of events[e].notes) out[i].start = t - audioFrom; } });
  }
  if (o.repeats && samples) {
    const placed = placeRepeats({
      samples, sampleRate, a4: o.a4, options: o.repeats === true ? {} : o.repeats,
      events: events.map((ev) => {
        const timed = ev.notes.map((i) => out[i].start).filter(Number.isFinite);
        const heard = ev.notes.map((i) => baseline[i]).filter((b) => Number.isFinite(b?.start) && !b.estimated).map((b) => b.start + audioFrom);
        return { time: timed.length ? Math.min(...timed) + audioFrom : null, beat: ev.beat, midis: [...new Set(ev.notes.map((i) => notes[i].midi))], movable: ev.notes.every((i) => out[i].hybrid), stamp: heard.length ? Math.min(...heard) : null };
      }),
    });
    stats.repeats = 0;
    placed.forEach((p, e) => {
      if (!p) return;
      stats.repeats++;
      for (const i of events[e].notes) out[i] = { ...out[i], start: Math.max(0, p.time - audioFrom), reattack: p.depth !== null, sure: p.depth !== null && p.depth >= 0.5 };
    });
  }
  return { clicks: out, stats };
}
