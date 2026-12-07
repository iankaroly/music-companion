// EVERY TIME THROUGH ON THE TAKE'S OWN TIMELINE (scan-clicks.js `arbitrateTime`, option `arbiter.time`; laterplay track, wave 7).
import { describe, it, expect } from 'vitest';
import { arbitrateTime } from '../src/analysis/scan-clicks.js';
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

  it('a head with no pitch is left as it is', () => {
    const mine = [head(0.2), head(1.0), head(1.5, 4.0), head(2.0, 4.5), head(3.0, 5.0), head(3.5, 5.5), head(2.2)];
    const other = [...RIGHT, head(9)];
    const { clicks } = arbitrateTime({ clicks: mine, other, pitchesOf: [...pitchesOf, []], evidence: F, pitches: PITCHES });
    expect(clicks[6]).toBe(mine[6]);
    // ...and the repeat stretch around it is still taken
    expect(clicks.slice(0, 6).map(starts)).toEqual(RIGHT.map(starts));
  });

  it('is on in the app (aligner-option.js SCAN_ARBITER_TIME, the laterplay rule met) and only on the hybrid+jumps arbiter', () => {
    expect(SCAN_ARBITER_TIME).toBe(true);
    expect(SCAN_ALIGNERS['hybrid+jumps'].arbiter.time).toBe(true);
    expect(SCAN_ALIGNERS.hybrid.arbiter).toBeUndefined();
  });
});
