// TWO ANSWERS, AND THE AUDIO SAYS WHICH (scan-clicks.js `arbitrate`, option `arbiter`; slow track, wave 6).
import { describe, it, expect } from 'vitest';
import { arbitrate, clicksOfPack } from '../src/analysis/scan-clicks.js';

// frame evidence as gap-path.js frameEvidence gives it: one row per pitch, a 0..1 value per frame
const HOP = 0.0116;
const FRAME = 0.186;
function evidence(pitches, seconds, loud) {
  const frames = Math.ceil(seconds / HOP);
  const ev = pitches.map(() => new Float32Array(frames));
  for (const { midi, from, to } of loud) {
    const r = pitches.indexOf(midi);
    // the frame whose window begins at t holds the note from its start: as frameEvidence's 186 ms window does
    for (let f = Math.round(from / HOP); f < Math.min(frames, Math.round(to / HOP)); f++) ev[r][f] = 1;
  }
  return { hop: HOP, frameSeconds: FRAME, frames, ev };
}
const PITCHES = [57, 60, 62, 64];
// 57 at 0.2 s, 60 at 1.0 s, 62 at 1.5 s, 64 at 5.0 s
const F = evidence(PITCHES, 12, [
  { midi: 57, from: 0.2, to: 1.0 }, { midi: 60, from: 1.0, to: 1.5 }, { midi: 62, from: 1.5, to: 2.0 }, { midi: 64, from: 5.0, to: 6.0 },
]);
const at = (...ts) => ts.map((t) => (t === null ? null : { start: t, estimated: true }));
const pitchesOf = [[57], [60], [62], [64]];

describe('arbitrate (scan-clicks.js): the second answer takes a disputed run where the audio bears it out', () => {
  it('changes nothing where both answers agree', () => {
    const mine = at(0.2, 1.0, 1.5, 5.0);
    const { clicks, runs } = arbitrate({ mine, other: at(0.21, 1.02, 1.5, 5.0), pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks).toEqual(mine);
    expect(runs).toEqual([]);
  });

  it('gives a run to the answer whose times sit on its notes, and only that run', () => {
    const mine = at(0.2, 2.6, 3.0, 5.0);
    const other = at(0.2, 1.0, 1.5, 5.0);
    const { clicks, runs } = arbitrate({ mine, other, pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks.map((c) => c.start)).toEqual([0.2, 1.0, 1.5, 5.0]);
    expect(clicks[0]).toBe(mine[0]);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ from: 1, to: 3, taken: true });
    expect(runs[0].other).toBeGreaterThan(runs[0].mine);
  });

  it('keeps its own answer where that is the one on the notes', () => {
    const mine = at(0.2, 1.0, 1.5, 5.0);
    const other = at(0.2, 2.6, 3.0, 5.0);
    const { clicks } = arbitrate({ mine, other, pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks).toEqual(mine);
  });

  it('does not take a run the other answer found in another passage of the take', () => {
    // the same two sounds, but `mine` has the run 7 s later: the other's times are outside that stretch and its room
    const mine = at(0.2, 8.0, 8.4, 9.0);
    const other = at(0.2, 1.0, 1.5, 9.0);
    const { clicks, runs } = arbitrate({ mine, other, pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks).toEqual(mine);
    expect(runs[0]).toMatchObject({ taken: false, near: 0 });
    expect(runs[0].other).toBeGreaterThan(runs[0].mine); // the audio alone would have taken it
    // with no such limit it is taken: the limit is what refuses it
    expect(arbitrate({ mine, other, pitchesOf, evidence: F, pitches: PITCHES, near: 0 }).clicks[1].start).toBe(1.0);
  });

  it('a head with no pitch rides with a run that changes hands, and never stands out of time order', () => {
    const mine = at(0.2, 2.6, 2.8, 3.0, 5.0);
    const pitchesOf5 = [[57], [60], [], [62], [64]];
    // the path left it out: the hybrid's 2.8 lies past the run's new 1.5, so it goes
    const { clicks } = arbitrate({ mine, other: at(0.2, 1.0, null, 1.5, 5.0), pitchesOf: pitchesOf5, evidence: F, pitches: PITCHES });
    expect(clicks.map((c) => c?.start ?? null)).toEqual([0.2, 1.0, null, 1.5, 5.0]);
    // the path timed it: it takes the path's time
    const both = arbitrate({ mine, other: at(0.2, 1.0, 1.2, 1.5, 5.0), pitchesOf: pitchesOf5, evidence: F, pitches: PITCHES });
    expect(both.clicks.map((c) => c?.start ?? null)).toEqual([0.2, 1.0, 1.2, 1.5, 5.0]);
  });

  it('a head one answer gives no time counts nothing for it', () => {
    const mine = at(0.2, null, null, 5.0);
    const other = at(0.2, 1.0, 1.5, 5.0);
    expect(arbitrate({ mine, other, pitchesOf, evidence: F, pitches: PITCHES }).clicks.map((c) => c?.start ?? null)).toEqual([0.2, 1.0, 1.5, 5.0]);
    // and a run of times that sit on nothing is worth less than no time at all
    const off = at(0.2, 3.2, 3.6, 5.0);
    expect(arbitrate({ mine: at(0.2, null, null, 5.0), other: off, pitchesOf, evidence: F, pitches: PITCHES }).clicks[1]).toBeNull();
  });

  // CODE REVIEW OF 6ce970d (each of these fails on that commit)
  it('never trades a time the hybrid has for none: a run the path left out keeps the hybrid\'s times', () => {
    // the hybrid's run sits on nothing (worth below zero), the path gives it no time (worth zero): it used to be deleted
    const mine = at(0.2, 3.2, 3.6, 5.0);
    const { clicks, runs } = arbitrate({ mine, other: at(0.2, null, null, 5.0), pitchesOf, evidence: F, pitches: PITCHES });
    expect(clicks).toEqual(mine);
    expect(runs[0]).toMatchObject({ taken: false });
    // and a run where the path drops only some of the hybrid's times is not taken either, however well the rest sounds
    expect(arbitrate({ mine: at(0.2, 2.6, 3.0, 5.0), other: at(0.2, 1.0, null, 5.0), pitchesOf, evidence: F, pitches: PITCHES }).clicks[2].start).toBe(3.0);
  });

  it('the hybrid\'s answer stands where the path refuses the whole take', () => {
    const SR = 8000;
    const samples = new Float32Array(SR * 3);
    const heads = [0, 1, 2, 3].map((k) => ({ page: 0, staff: 0, x: 100 + 60 * k, space: 10, aspect: 1, midi: 57 + 2 * k }));
    const spans = heads.map((h, k) => ({ headIndex: k, start: 0.3 + 0.6 * k, verdict: 'good', midi: h.midi }));
    const heard = heads.map((h, k) => ({ midi: h.midi, start: 0.3 + 0.6 * k, end: 0.8 + 0.6 * k }));
    const own = { aligner: 'hybrid', audio: { samples, sampleRate: SR }, heard, placed: true, shift: 0 };
    const mine = clicksOfPack({ heads, spans, options: own });
    expect(mine.some((c) => Number.isFinite(c?.start))).toBe(true);
    // the path refuses (no heard notes to follow): nothing to weigh
    expect(clicksOfPack({ heads, spans, options: { ...own, arbiter: { aligner: 'jumps', heard: [] } } })).toEqual(mine);
  });

  it('a run the hybrid gave no time is held to the stretch between the nearest heads both agree on', () => {
    // 60 and 62 sound again at 9.0 / 9.5 (another passage); the agreed neighbours are at 0.2 and 1.8
    const G = evidence(PITCHES, 12, [
      { midi: 57, from: 0.2, to: 1.0 }, { midi: 60, from: 9.0, to: 9.5 }, { midi: 62, from: 9.5, to: 10.0 }, { midi: 64, from: 1.8, to: 2.4 },
    ]);
    const mine = at(0.2, null, null, 1.8);
    const far = arbitrate({ mine, other: at(0.2, 9.0, 9.5, 1.8), pitchesOf, evidence: G, pitches: PITCHES });
    expect(far.clicks).toEqual(mine);
    expect(far.runs[0]).toMatchObject({ taken: false, near: 0 });
    // the same run found between them is taken
    const close = arbitrate({ mine, other: at(0.2, 1.0, 1.5, 1.8), pitchesOf, evidence: F, pitches: PITCHES });
    expect(close.clicks.map((c) => c?.start ?? null)).toEqual([0.2, 1.0, 1.5, 1.8]);
    // with no agreed head on either side there is no stretch, and the run is not taken
    expect(arbitrate({ mine: at(null, null, null, null), other: at(0.2, 1.0, 1.5, 5.0), pitchesOf, evidence: F, pitches: PITCHES }).clicks)
      .toEqual(at(null, null, null, null));
  });

  it('a head both left out does not split a run: the answer keeps time order', () => {
    // hybrid [.2, .5, -, .9] and path [.2, 1.0, -, 1.2]: settled as two runs it came out [.2, 1.0, -, .9]
    const G = evidence([57, 60, 62, 64], 12, [{ midi: 57, from: 0.2, to: 0.5 }, { midi: 60, from: 1.0, to: 1.2 }, { midi: 64, from: 0.9, to: 1.0 }]);
    const { clicks, runs } = arbitrate({ mine: at(0.2, 0.5, null, 0.9), other: at(0.2, 1.0, null, 1.2), pitchesOf, evidence: G, pitches: PITCHES });
    expect(runs).toHaveLength(1);
    const times = clicks.map((c) => c?.start).filter(Number.isFinite);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it('the hybrid\'s answer stands where the path throws', () => {
    const SR = 8000;
    const samples = new Float32Array(SR * 3);
    const heads = [0, 1, 2, 3].map((k) => ({ page: 0, staff: 0, x: 100 + 60 * k, space: 10, aspect: 1, midi: 57 + 2 * k }));
    const spans = heads.map((h, k) => ({ headIndex: k, start: 0.3 + 0.6 * k, verdict: 'good', midi: h.midi }));
    const heard = heads.map((h, k) => ({ midi: h.midi, start: 0.3 + 0.6 * k, end: 0.8 + 0.6 * k }));
    const own = { aligner: 'hybrid', audio: { samples, sampleRate: SR }, heard, placed: true, shift: 0 };
    const mine = clicksOfPack({ heads, spans, options: own });
    expect(mine.some((c) => Number.isFinite(c?.start))).toBe(true);
    // the path throws: the hybrid's answer, not a rejection
    const broken = { aligner: 'jumps', get jumps() { throw new Error('path failed'); } };
    expect(clicksOfPack({ heads, spans, options: { ...own, arbiter: broken } })).toEqual(mine);
  });

  it('is off unless asked: without `arbiter` the pack is answered by the hybrid alone', () => {
    const pack = { heads: [], spans: [], options: { aligner: 'hybrid', audio: { samples: new Float32Array(10), sampleRate: 22050 } } };
    expect(clicksOfPack(pack)).toEqual([]);
  });
});
