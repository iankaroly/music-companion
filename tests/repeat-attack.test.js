import { describe, it, expect } from 'vitest';
import { hybridClicks } from '../src/analysis/gap-path.js';
import { clickTimesOf } from '../src/analysis/scan-sync.js';
import { JUMP_DEFAULTS } from '../src/analysis/jump-path.js';
import { placeRepeats, reattacksIn, placeRun, REPEAT_DEFAULTS } from '../src/analysis/repeat-attack.js';

const RATE = 22050;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

// Eight-harmonic tones, 8 ms attack; each note stops `gap` s before the next one begins (0 = one sound carries on, a slur).
function render(midis, times, gap, tail = 0.5) {
  const out = new Float32Array(Math.ceil((times.at(-1) + tail + 0.2) * RATE));
  midis.forEach((m, k) => {
    const t0 = times[k]; const t1 = k + 1 < midis.length ? times[k + 1] - gap : t0 + tail;
    for (let i = Math.floor(t0 * RATE); i < t1 * RATE && i < out.length; i++) {
      const t = i / RATE - t0;
      const env = (gap || k === 0 ? Math.min(1, t / 0.008) : 1) * (gap ? Math.max(0, Math.min(1, (t1 - i / RATE) / 0.01)) : 1);
      let s = 0;
      for (let h = 1; h <= 8; h++) s += Math.sin(2 * Math.PI * hz(m) * h * (i / RATE)) / h;
      out[i] += 0.25 * env * s;
    }
  });
  return out;
}
// A run of five E4s written as equal crotchets and played unevenly (a fifth longer, a fifth shorter), between an A3 and a G4.
const MIDIS = [57, 64, 64, 64, 64, 64, 67];
const TIMES = [0.4, 0.8, 1.28, 1.6, 2.08, 2.4, 2.8];
const NOTES = MIDIS.map((midi, k) => ({ midi, onsetBeats: k, durBeats: 1 }));
const HEARD = new Set([0, 1, 6]); // the pitch changes; the repeats have no pitch change to be heard by
const BASE = NOTES.map((n, i) => ({ start: HEARD.has(i) ? TIMES[i] : null, estimated: !HEARD.has(i) }));
const OPTS = { confirmRise: 0 };
const run = (audio, repeats) => hybridClicks({ samples: audio, sampleRate: RATE, notes: NOTES, baseline: BASE, options: repeats ? { ...OPTS, repeats } : OPTS });
const REPS = [2, 3, 4, 5];

describe('repeated same-pitch notes go on their own re-attacks (repeat-attack.js)', () => {
  const tongued = render(MIDIS, TIMES, 0.03);

  it('without it the repeats sit where the written rhythm puts them; with `repeats: true` within 15 ms of each re-attack', () => {
    const before = run(tongued).clicks; const { clicks: after, stats } = run(tongued, true);
    expect(Math.max(...REPS.map((i) => Math.abs(before[i].start - TIMES[i])))).toBeGreaterThan(0.08);
    for (const i of REPS) expect(Math.abs(after[i].start - TIMES[i])).toBeLessThan(0.015);
    for (const i of REPS) expect(after[i].reattack).toBe(true);
    expect(stats.repeats).toBe(REPS.length);
    for (const i of HEARD) expect(after[i].start).toBe(before[i].start); // a note whose pitch changed is not touched
  });

  it('a slur over the repeated pitch has no re-attack: nothing is invented, the repeats are spread by the written rhythm', () => {
    const { clicks } = run(render(MIDIS, TIMES, 0), true);
    for (const i of REPS) {
      expect(clicks[i].reattack).toBe(false);
      const spread = TIMES[1] + ((TIMES[6] - TIMES[1]) * (i - 1)) / 5;
      expect(Math.abs(clicks[i].start - spread)).toBeLessThan(0.002);
    }
  });

  it('is off by default (gap path and jump path), and reaches the app through clickTimesOf options', () => {
    expect(run(tongued, false).stats.repeats).toBeUndefined();
    expect(JUMP_DEFAULTS.repeats).toBe(false);
    const heads = NOTES.map((n, id) => ({ page: 0, x: id, y: 0, id }));
    const bridge = { timesOf: (h) => (HEARD.has(h.id) ? [{ start: TIMES[h.id] }] : []), timeOf: () => null };
    const of = (hybrid) => clickTimesOf({ bridge, heads, positions: NOTES.map((n) => n.onsetBeats), options: { aligner: 'hybrid', notes: NOTES, audio: { samples: tongued, sampleRate: RATE }, hybrid: { ...OPTS, ...hybrid } } });
    const a = of({}); const b = of({ repeats: true });
    const err = (cl) => Math.max(...REPS.map((i) => Math.abs(cl[i].start - TIMES[i])));
    expect(err(a)).toBeGreaterThan(0.08);
    expect(err(b)).toBeLessThan(0.015);
  });

  it('the pieces: a dip is a candidate only under minDepth of both peaks; the run takes them in order', () => {
    const at = Float64Array.from({ length: 200 }, (_, i) => i * 0.002);
    const v = Float64Array.from(at, (t) => (Math.abs(t - 0.1) < 0.006 ? 0.2 : Math.abs(t - 0.25) < 0.006 ? 0.9 : 1));
    const c = reattacksIn({ at, v }, { reachPts: 30, sepPts: 10 });
    expect(c.length).toBe(1);
    expect(Math.abs(c[0].time - 0.106)).toBeLessThan(0.006);
    const out = placeRun({ tL: 0, tR: 1, bL: 0, bR: 4, beats: [1, 2, 3], cands: [{ time: 0.3, depth: 0.9 }, { time: 0.52, depth: 0.9 }, { time: 0.7, depth: 0.9 }], o: REPEAT_DEFAULTS });
    expect(out.map((x) => x.time)).toEqual([0.3, 0.52, 0.7]);
    // one candidate too few: the run keeps its order and the missing one is spread between its placed neighbours
    const two = placeRun({ tL: 0, tR: 1, bL: 0, bR: 4, beats: [1, 2, 3], cands: [{ time: 0.27, depth: 0.9 }, { time: 0.74, depth: 0.9 }], o: REPEAT_DEFAULTS });
    expect(two.map((x) => x.depth)).toEqual([0.9, null, 0.9]);
    expect(two[1].time).toBeCloseTo(0.505, 6);
  });

  it('a run longer than maxSpan, or an event that is not movable, is left alone', () => {
    const events = TIMES.map((t, k) => ({ time: t, beat: k, midis: [MIDIS[k]], movable: !HEARD.has(k) }));
    expect(placeRepeats({ samples: tongued, sampleRate: RATE, events, options: { maxSpan: 1 } }).every((x) => x === null)).toBe(true);
    const fixed = events.map((e) => ({ ...e, movable: false }));
    expect(placeRepeats({ samples: tongued, sampleRate: RATE, events: fixed }).every((x) => x === null)).toBe(true);
  });
});
