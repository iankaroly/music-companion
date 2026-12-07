// EVERY TIME THROUGH, NOT ONLY THE FIRST (scan-clicks.js `arbitrateLater`, option `arbiter.playings`; playings track, wave 7).
import { describe, it, expect } from 'vitest';
import { arbitrateLater, clicksOfPack } from '../src/analysis/scan-clicks.js';
import { SCAN_ALIGNERS, SCAN_ARBITER_PLAYINGS } from '../src/analysis/aligner-option.js';

const HOP = 0.0116;
const FRAME = 0.186;
function evidence(pitches, seconds, loud) {
  const frames = Math.ceil(seconds / HOP);
  const ev = pitches.map(() => new Float32Array(frames));
  for (const { midi, from, to } of loud) {
    const r = pitches.indexOf(midi);
    for (let f = Math.round(from / HOP); f < Math.min(frames, Math.round(to / HOP)); f++) ev[r][f] = 1;
  }
  return { hop: HOP, frameSeconds: FRAME, frames, ev };
}
const PITCHES = [57, 60, 62, 64];
const pitchesOf = [[57], [60], [62], [64]];
// a passage played twice: 57 60 62 64 at 0.2 / 1.0 / 1.5 / 2.0, and again at 4.2 / 5.0 / 5.5 / 6.0
const F = evidence(PITCHES, 12, [
  { midi: 57, from: 0.2, to: 1.0 }, { midi: 60, from: 1.0, to: 1.5 }, { midi: 62, from: 1.5, to: 2.0 }, { midi: 64, from: 2.0, to: 2.6 },
  { midi: 57, from: 4.2, to: 5.0 }, { midi: 60, from: 5.0, to: 5.5 }, { midi: 62, from: 5.5, to: 6.0 }, { midi: 64, from: 6.0, to: 6.6 },
]);
const t = (s) => ({ start: s, estimated: true });
const head = (...ts) => (ts.length > 1 ? { ...t(ts[0]), times: ts.map(t) } : t(ts[0]));
const starts = (c) => (c?.times ?? (c ? [c] : [])).map((x) => x.start);

describe('arbitrateLater (scan-clicks.js): the later times through are weighed as the first ones are', () => {
  it('gives the second time through to the path where its times sit on the notes and the hybrid\'s do not', () => {
    const mine = [head(0.2, 4.2), head(1.0, 6.6), head(1.5, 6.9), head(2.0, 6.0)];
    const other = [head(0.2, 4.2), head(1.0, 5.0), head(1.5, 5.5), head(2.0, 6.0)];
    const { clicks, runs } = arbitrateLater({ clicks: mine, mine, other, pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks.map(starts)).toEqual([[0.2, 4.2], [1.0, 5.0], [1.5, 5.5], [2.0, 6.0]]);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ k: 1, from: 1, to: 3, taken: true });
    // the first time through (the press, the ring) is the hybrid's own object
    expect(clicks.map((c) => c.start)).toEqual(mine.map((c) => c.start));
    expect(clicks[0]).toBe(mine[0]);
  });

  it('keeps the hybrid\'s later times where those are the ones on the notes', () => {
    const mine = [head(0.2, 4.2), head(1.0, 5.0), head(1.5, 5.5), head(2.0, 6.0)];
    const other = [head(0.2, 4.2), head(1.0, 6.6), head(1.5, 6.9), head(2.0, 6.0)];
    const { clicks } = arbitrateLater({ clicks: mine, mine, other, pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks).toEqual(mine);
  });

  it('adds the time through the hybrid missed, held to the stretch between heads both agree on', () => {
    // the pairing missed the repeat of heads 1-2: the hybrid gives them one time; heads 0 and 3 agree on both
    const mine = [head(0.2, 4.2), head(1.0), head(1.5), head(2.0, 6.0)];
    const other = [head(0.2, 4.2), head(1.0, 5.0), head(1.5, 5.5), head(2.0, 6.0)];
    const { clicks } = arbitrateLater({ clicks: mine, mine, other, pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks.map(starts)).toEqual([[0.2, 4.2], [1.0, 5.0], [1.5, 5.5], [2.0, 6.0]]);
    expect(clicks[1].start).toBe(1.0);
    // ...but not one found in another passage outside that stretch (9.0 / 9.5, with the neighbours at 4.2 and 6.0)
    const G = evidence(PITCHES, 12, [{ midi: 57, from: 4.2, to: 5.0 }, { midi: 60, from: 9.0, to: 9.5 }, { midi: 62, from: 9.5, to: 10.0 }, { midi: 64, from: 6.0, to: 6.6 }]);
    const far = arbitrateLater({ clicks: mine, mine, other: [head(0.2, 4.2), head(1.0, 9.0), head(1.5, 9.5), head(2.0, 6.0)], pitchesOf, evidence: G, pitches: PITCHES });
    expect(far.clicks).toEqual(mine);
  });

  it('a run with no agreed head to hold it to is taken only when `open`', () => {
    const mine = [head(0.2), head(1.0), head(1.5), head(2.0)];
    const other = [head(0.2, 4.2), head(1.0, 5.0), head(1.5, 5.5), head(2.0, 6.0)];
    expect(arbitrateLater({ clicks: mine, mine, other, pitchesOf, evidence: F, pitches: PITCHES }).clicks).toEqual(mine);
    const open = arbitrateLater({ clicks: mine, mine, other, pitchesOf, evidence: F, pitches: PITCHES, open: true });
    expect(open.clicks.map(starts)).toEqual([[0.2, 4.2], [1.0, 5.0], [1.5, 5.5], [2.0, 6.0]]);
    // and a run the audio does not bear out is not taken even then
    const off = [head(0.2, 8.2), head(1.0, 8.4), head(1.5, 8.6), head(2.0, 8.8)];
    expect(arbitrateLater({ clicks: mine, mine, other: off, pitchesOf, evidence: F, pitches: PITCHES, open: true }).clicks).toEqual(mine);
  });

  it('never gives a head two times within AGREE, never moves the first, never takes a head handed whole to the path', () => {
    // the hybrid heard only the SECOND time through (5.0); the path has both: its 5.0 is a time the head has
    const mine = [head(0.2, 4.2), head(5.0), head(1.5, 5.5), head(2.0, 6.0)];
    const other = [head(0.2, 4.2), head(1.0, 5.02), head(1.5, 5.5), head(2.0, 6.0)];
    const one = arbitrateLater({ clicks: mine, mine, other, pitchesOf, evidence: F, pitches: PITCHES, open: true });
    expect(starts(one.clicks[1])).toEqual([5.0]);
    // a head whose answer is already the path's (the first-time arbiter took its run) is left alone
    const clicks = [mine[0], other[1], mine[2], mine[3]];
    expect(arbitrateLater({ clicks, mine, other, pitchesOf, evidence: F, pitches: PITCHES }).clicks[1]).toBe(other[1]);
  });

  it('with `both`, a head handed whole to the path has its later times weighed against the hybrid\'s', () => {
    // the first-time rule gave heads 1-2 to the path (their first times were the path's); its second times sit on nothing
    const mine = [head(0.2, 4.2), head(3.0, 5.0), head(3.3, 5.5), head(2.0, 6.0)];
    const other = [head(0.2, 4.2), head(1.0, 6.6), head(1.5, 6.9), head(2.0, 6.0)];
    const clicks = [mine[0], other[1], other[2], mine[3]];
    const one = arbitrateLater({ clicks, mine, other, pitchesOf, evidence: F, pitches: PITCHES });
    expect(one.clicks.map(starts)).toEqual([[0.2, 4.2], [1.0, 6.6], [1.5, 6.9], [2.0, 6.0]]);
    const two = arbitrateLater({ clicks, mine, other, pitchesOf, evidence: F, pitches: PITCHES, both: true });
    expect(two.clicks.map(starts)).toEqual([[0.2, 4.2], [1.0, 5.0], [1.5, 5.5], [2.0, 6.0]]);
    expect(two.clicks[1].start).toBe(1.0); // the first time is still the path's
  });

  it('is off unless asked: arbiter without `playings` answers as before', () => {
    const SR = 8000;
    const samples = new Float32Array(SR * 3);
    const heads = [0, 1, 2, 3].map((k) => ({ page: 0, staff: 0, x: 100 + 60 * k, space: 10, aspect: 1, midi: 57 + 2 * k }));
    const spans = heads.map((h, k) => ({ headIndex: k, start: 0.3 + 0.6 * k, verdict: 'good', midi: h.midi }));
    const heard = heads.map((h, k) => ({ midi: h.midi, start: 0.3 + 0.6 * k, end: 0.8 + 0.6 * k }));
    const own = { aligner: 'hybrid', audio: { samples, sampleRate: SR }, heard, placed: true, shift: 0 };
    const arb = clicksOfPack({ heads, spans, options: { ...own, arbiter: { aligner: 'jumps', names: 'heard' } } });
    const asked = clicksOfPack({ heads, spans, options: { ...own, arbiter: { aligner: 'jumps', names: 'heard', playings: true } } });
    expect(asked).toEqual(arb); // played once: nothing later to weigh
  });

  it('is off in the app until the rule says otherwise: the shapes default asks the arbiter for first times only', () => {
    expect(SCAN_ARBITER_PLAYINGS).toBe(false);
    expect(SCAN_ALIGNERS['hybrid+jumps'].arbiter.playings).toBeUndefined();
  });
});
