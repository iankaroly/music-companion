// EVERY TIME THROUGH ON THE TAKE'S OWN TIMELINE (scan-clicks.js `arbitrateTime`, option `arbiter.time`; laterplay track, wave 7).
import { describe, it, expect } from 'vitest';
import { arbitrateTime, clicksOfPack } from '../src/analysis/scan-clicks.js';
import { SCAN_ALIGNERS, SCAN_ARBITER_TIME } from '../src/analysis/aligner-option.js';

const HOP = 0.0116;
const FRAME = 0.186;
function evidence(pitches, seconds, loud) {
  const frames = Math.ceil(seconds / HOP);
  const ev = pitches.map(() => new Float32Array(frames));
  for (const { midi, from, to } of loud) {
    const r = pitches.indexOf(midi);
    // frame f is centred at f * HOP + FRAME / 2
    for (let f = 0; f < frames; f++) { const c = f * HOP + FRAME / 2; if (c >= from && c < to) ev[r][f] = 1; }
  }
  return { hop: HOP, frameSeconds: FRAME, frames, ev };
}
// a page of six heads: 0-3 a repeated stretch (57 60 62 64), then 4-5 printed after the repeat (65 67)
const PITCHES = [57, 60, 62, 64, 65, 67];
const pitchesOf = [[57], [60], [62], [64], [65], [67]];
// the take: 0-3 at 0.2 / 1.0 / 1.5 / 2.0, again at 3.0 / 3.5 / 4.0 / 4.5, then 4-5 at 5.0 / 5.5
const F = evidence(PITCHES, 8, [
  { midi: 57, from: 0.2, to: 1.0 }, { midi: 60, from: 1.0, to: 1.5 }, { midi: 62, from: 1.5, to: 2.0 }, { midi: 64, from: 2.0, to: 3.0 },
  { midi: 57, from: 3.0, to: 3.5 }, { midi: 60, from: 3.5, to: 4.0 }, { midi: 62, from: 4.0, to: 4.5 }, { midi: 64, from: 4.5, to: 5.0 },
  { midi: 65, from: 5.0, to: 5.5 }, { midi: 67, from: 5.5, to: 6.2 },
]);
const t = (s) => ({ start: s, estimated: true });
const head = (...ts) => (ts.length > 1 ? { ...t(ts[0]), times: ts.map(t) } : ts.length ? t(ts[0]) : null);
const starts = (c) => (c?.times ?? (c ? [c] : [])).map((x) => x.start);
const RIGHT = [head(0.2, 3.0), head(1.0, 3.5), head(1.5, 4.0), head(2.0, 4.5), head(5.0), head(5.5)];

describe('arbitrateTime (scan-clicks.js): the stretch of take between agreed times goes to the answer that sounds there', () => {
  it('mends a pairing that ran on past the repeat and came back late', () => {
    // the hybrid ran on from head 3 onto heads 4-5 (at 3.0 / 3.5, which is the repeat's opening) and came back at head 2:
    // heads 0-1 lost their second time, heads 4-5 got a time in the wrong place
    const mine = [head(0.2), head(1.0), head(1.5, 4.0), head(2.0, 4.5), head(3.0, 5.0), head(3.5, 5.5)];
    const { clicks, stretches } = arbitrateTime({ clicks: mine, other: RIGHT, pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks.map(starts)).toEqual(RIGHT.map(starts));
    expect(stretches.filter((s) => s.taken)).toHaveLength(1);
    // heads the stretch did not touch keep the hybrid's own objects
    expect(clicks[2]).toBe(mine[2]);
  });

  it('keeps the hybrid where its times are the ones on the notes', () => {
    const other = [head(0.2), head(1.0), head(1.5, 4.0), head(2.0, 4.5), head(3.0, 5.0), head(3.5, 5.5)];
    const { clicks } = arbitrateTime({ clicks: RIGHT, other, pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks).toEqual(RIGHT);
    clicks.forEach((c, i) => expect(c).toBe(RIGHT[i]));
  });

  it('gives a stretch the hybrid left empty to the path where the path\'s notes sound there', () => {
    // the pairing began at head 2: the opening 0.2-1.5 has no time from the hybrid
    const mine = [head(3.0), head(3.5), head(1.5, 4.0), head(2.0, 4.5), head(5.0), head(5.5)];
    const { clicks } = arbitrateTime({ clicks: mine, other: RIGHT, pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks.map(starts)).toEqual(RIGHT.map(starts));
    // ...and not where nothing sounds: the path's opening placed in silence (6.5 / 7.0) is not taken
    const silent = [head(6.5, 3.0), head(7.0, 3.5), ...RIGHT.slice(2)];
    const kept = arbitrateTime({ clicks: RIGHT, other: silent, pitchesOf, evidence: F, pitches: PITCHES });
    expect(kept.clicks).toEqual(RIGHT);
  });

  it('never trades a time of the hybrid for none', () => {
    // the path gives head 4 no time at all; swapping the stretch would leave it with none
    const mine = [head(0.2), head(1.0), head(1.5, 4.0), head(2.0, 4.5), head(3.0), head(3.5, 5.5)];
    const other = [head(0.2, 3.0), head(1.0, 3.5), head(1.5, 4.0), head(2.0, 4.5), null, head(5.5)];
    const { clicks } = arbitrateTime({ clicks: mine, other, pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks[4]).toBe(mine[4]);
  });

  it('never trades a time for none across two stretches either', () => {
    // head 4 has two times (3.0, 3.5), one in each of two stretches split by an agreed 3.25 on head 5: either stretch alone
    // leaves it one, both together none (code review, wave 7)
    const F2 = evidence(PITCHES, 8, [
      { midi: 57, from: 0.2, to: 1.0 }, { midi: 60, from: 1.0, to: 1.5 }, { midi: 62, from: 1.5, to: 2.0 }, { midi: 64, from: 2.0, to: 3.0 },
      { midi: 57, from: 3.0, to: 3.5 }, { midi: 67, from: 3.25, to: 3.5 }, { midi: 60, from: 3.5, to: 4.0 }, { midi: 62, from: 4.0, to: 4.5 },
      { midi: 64, from: 4.5, to: 5.0 }, { midi: 65, from: 5.0, to: 5.5 }, { midi: 67, from: 5.5, to: 6.2 },
    ]);
    const mine = [head(0.2), head(1.0), head(1.5, 4.0), head(2.0, 4.5), head(3.0, 3.5), head(3.25, 5.5)];
    const other = [head(0.2, 3.0), head(1.0, 3.5), head(1.5, 4.0), head(2.0, 4.5), null, head(3.25, 5.5)];
    const { clicks } = arbitrateTime({ clicks: mine, other, pitchesOf, evidence: F2, pitches: PITCHES });
    expect(starts(clicks[4]).length).toBeGreaterThan(0);
  });

  it('`room`: the path\'s heads must be printed near the agreed heads either side', () => {
    const mine = [head(0.2), head(1.0), head(1.5, 4.0), head(2.0, 4.5), head(3.0, 5.0), head(3.5, 5.5)];
    // agreed either side of the stretch: head 3 (2.0) and head 2 (4.0); the path's heads there are 0-1, within 3 of them
    expect(arbitrateTime({ clicks: mine, other: RIGHT, pitchesOf, evidence: F, pitches: PITCHES, room: 3 }).clicks.map(starts)).toEqual(RIGHT.map(starts));
    expect(arbitrateTime({ clicks: mine, other: RIGHT, pitchesOf, evidence: F, pitches: PITCHES, room: 0 }).clicks).toEqual(mine);
  });

  it('`each`: inside a stretch taken, a head whose note from the path does not sound there keeps the hybrid\'s', () => {
    const mine = [head(0.2), head(1.0), head(1.5, 4.0), head(2.0, 4.5), head(3.0, 5.0), head(3.5, 5.5)];
    // the path has the repeat, but head 1's second time at 3.2 s, where 57 sounds and 60 does not
    const other = [head(0.2, 3.0), head(1.0, 3.2), ...RIGHT.slice(2)];
    const { clicks } = arbitrateTime({ clicks: mine, other, pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks.map(starts)).toEqual([[0.2, 3.0], [1.0], [1.5, 4.0], [2.0, 4.5], [5.0], [5.5]]);
    // with `each` off the whole stretch is the path's
    expect(arbitrateTime({ clicks: mine, other, pitchesOf, evidence: F, pitches: PITCHES, each: null }).clicks.map(starts)[1]).toEqual([1.0, 3.2]);
  });

  it('a head with no pitch rides with the stretch: the path\'s time there, or none if it no longer sits between its neighbours', () => {
    // code review of f9194fd: heads 4-X-5, X with no pitch, hybrid [3.0, 5.0] [3.2, 5.2] [3.5, 5.5], path [5.0] - [5.5]
    const P = [[57], [60], [62], [64], [65], [], [67]];
    const mine = [head(0.2), head(1.0), head(1.5, 4.0), head(2.0, 4.5), head(3.0, 5.0), head(3.2, 5.2), head(3.5, 5.5)];
    const other = [head(0.2, 3.0), head(1.0, 3.5), head(1.5, 4.0), head(2.0, 4.5), head(5.0), null, head(5.5)];
    const { clicks } = arbitrateTime({ clicks: mine, other, pitchesOf: P, evidence: F, pitches: PITCHES });
    // the repeat stretch is the path's; X's 3.2 sat in it before head 4's new 5.0 and goes; its 5.2 is between 5.0 and 5.5
    expect(clicks.map(starts)).toEqual([[0.2, 3.0], [1.0, 3.5], [1.5, 4.0], [2.0, 4.5], [5.0], [5.2], [5.5]]);
    // where the path has X in the stretch taken, X takes the path's
    const theirs = [...other.slice(0, 5), head(5.2), other[6]];
    expect(arbitrateTime({ clicks: mine, other: theirs, pitchesOf: P, evidence: F, pitches: PITCHES }).clicks[5].start).toBe(5.2);
    // a head with no pitch whose times are in no stretch taken is left as it is
    const kept = [...RIGHT.slice(0, 5), head(5.2), RIGHT[5]];
    const k = arbitrateTime({ clicks: kept, other: [...other.slice(0, 5), null, other[6]], pitchesOf: P, evidence: F, pitches: PITCHES });
    expect(k.clicks[5]).toBe(kept[5]);
  });

  it('with no head the two answers agree on anywhere, nothing is taken (no stretch to hold the path to)', () => {
    // the hybrid's every time in silence (6.3 s on), the path's on the notes: weighed as one stretch the path would win
    const mine = [head(6.3), head(6.4), head(6.5), head(6.6), head(6.7), head(6.8)];
    const { clicks, stretches } = arbitrateTime({ clicks: mine, other: RIGHT, pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks).toEqual(mine);
    expect(stretches).toHaveLength(0);
  });

  it('is asked through clicksOfPack when arbiter.time is set (the wiring in `arbitrated`)', () => {
    const SR = 8000;
    // four sounding notes (a silent take gives the path nothing, and with no second answer the arbiter is never asked)
    const samples = new Float32Array(SR * 3);
    for (let k = 0; k < 4; k++) {
      const f = 440 * 2 ** ((57 + 2 * k - 69) / 12);
      for (let n = Math.round((0.3 + 0.6 * k) * SR); n < Math.round((0.8 + 0.6 * k) * SR); n++) samples[n] = 0.3 * Math.sin((2 * Math.PI * f * n) / SR);
    }
    const heads = [0, 1, 2, 3].map((k) => ({ page: 0, staff: 0, x: 100 + 60 * k, space: 10, aspect: 1, midi: 57 + 2 * k }));
    const spans = heads.map((h, k) => ({ headIndex: k, start: 0.3 + 0.6 * k, verdict: 'good', midi: h.midi }));
    const heard = heads.map((h, k) => ({ midi: h.midi, start: 0.3 + 0.6 * k, end: 0.8 + 0.6 * k }));
    const run = (arbiter) => {
      const stats = [];
      const clicks = clicksOfPack({ heads, spans, options: { aligner: 'hybrid', audio: { samples, sampleRate: SR }, heard, placed: true, shift: 0, arbiter, onStats: (s) => stats.push(s) } });
      return { clicks, timed: stats.filter((s) => 'arbiterTime' in s) };
    };
    const off = run({ aligner: 'jumps', names: 'heard' });
    const on = run({ aligner: 'jumps', names: 'heard', time: true });
    expect(off.timed).toHaveLength(0);
    expect(on.timed).toHaveLength(1);
    expect(Array.isArray(on.timed[0].arbiterTime)).toBe(true);
    expect(on.clicks).toEqual(off.clicks); // played once and both answers agree: nothing to move
  });

  it('is on in the app (aligner-option.js SCAN_ARBITER_TIME, the laterplay rule met) and only on the hybrid+jumps arbiter', () => {
    expect(SCAN_ARBITER_TIME).toBe(true);
    expect(SCAN_ALIGNERS['hybrid+jumps'].arbiter.time).toBe(true);
    expect(SCAN_ALIGNERS.hybrid.arbiter).toBeUndefined();
  });
});
