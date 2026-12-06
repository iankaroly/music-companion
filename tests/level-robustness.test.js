import { describe, test, expect, vi } from 'vitest';

// Real audio through the real analyzer is slow, and slower on a loaded machine.
vi.setConfig({ testTimeout: 180000 });
import { alignScore, estimateOffset } from '../src/analysis/align-score.js';
import { Analyzer } from '../src/audio/analyzer.js';
import { NoteSegmenter } from '../src/analysis/notes.js';
import { LevelTracker, adaptiveFloor } from '../src/audio/level.js';

// A melody with no period shorter than its length, so a shifted copy of it has
// no accidental exact matches: a seeded walk over a cello range.
function melody(n, seed = 7) {
  let s = seed;
  const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; };
  const out = [];
  let p = 52;
  for (let i = 0; i < n; i++) {
    p += Math.round((rnd() - 0.5) * 9);
    p = Math.max(38, Math.min(76, p));
    out.push(p);
  }
  return out;
}
const scoreOf = (midis) => midis.map((midi, i) => ({ id: `n${i}`, midi, onsetBeats: i, durBeats: 1, pass: 0 }));
const playedOf = (midis) => midis.map((midi, i) => ({ midi, cents: 0, start: i * 0.5, end: i * 0.5 + 0.4 }));

describe('global pitch offset in the aligner', () => {
  const M = melody(60);
  const played = playedOf(M);

  test('a score two semitones up is aligned as if it were right, and its notes are left alone', () => {
    const score = scoreOf(M.map((m) => m + 2));
    const before = score.map((n) => n.midi);
    const r = alignScore(played, score, { nearMiss: true, estimateOffset: true });
    expect(r.offset).toBe(-2);
    expect(r.matched).toBe(60);
    expect(r.attempts.every((a) => a.verdict === 'match')).toBe(true);
    expect(r.attempts.map((a) => a.score.midi)).toEqual(before); // display pitches untouched
    expect(r.attempts.every((a, i) => a.score === score[i])).toBe(true);
  });

  test('an octave off is found too', () => {
    const r = alignScore(played, scoreOf(M.map((m) => m - 12)), { estimateOffset: true });
    expect(r.offset).toBe(12);
  });

  test('a correct score keeps offset 0, and without the option nothing is estimated', () => {
    expect(alignScore(played, scoreOf(M), { nearMiss: true, estimateOffset: true }).offset).toBe(0);
    expect(alignScore(played, scoreOf(M.map((m) => m + 2)), { nearMiss: true }).offset).toBeUndefined();
  });

  test('a degraded score (a third missing, a fifth misnamed) never picks a wrong offset', () => {
    let s = 11;
    const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; };
    for (let trial = 0; trial < 12; trial++) {
      const m = melody(60, 100 + trial);
      const noisy = m.filter(() => rnd() > 0.3).map((p) => (rnd() < 0.2 ? p + (rnd() < 0.5 ? 1 : -2) : p));
      const r = alignScore(playedOf(m), scoreOf(noisy), { nearMiss: true, estimateOffset: true });
      expect(r.offset).toBe(0);
    }
  });

  test('two shifts that explain the playing equally well are not guessed between', () => {
    // a chromatic run against itself matches at every shift by about the same amount
    const run = Array.from({ length: 24 }, (_, i) => 48 + (i % 12));
    const r = estimateOffset(playedOf(run), scoreOf(run.map((m) => m + 12)), { nearMiss: false });
    expect(r.offset === 0 || Math.abs(r.offset) === 12).toBe(true);
  });
});

// ---- level: the segmenter's absolute floor follows the take --------------
const SR = 44100;
function take(gain, { noise = 0, notes = [57, 60, 64, 62, 59, 55, 57, 64], seconds = 0.5 } = {}) {
  const per = Math.floor(SR * seconds);
  const lead = Math.floor(SR * 0.4); // a person presses record, then plays: a take opens on room, not on a note
  const out = new Float32Array(lead + per * notes.length + SR);
  let seed = 5;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
  notes.forEach((midi, k) => {
    const f = 440 * 2 ** ((midi - 69) / 12);
    const body = Math.floor(per * 0.8);
    for (let i = 0; i < body; i++) {
      const t = i / SR;
      const env = Math.min(1, t / 0.01) * Math.exp(-t * 1.5);
      out[lead + k * per + i] = gain * 0.4 * env * (Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(4 * Math.PI * f * t) + 0.2 * Math.sin(6 * Math.PI * f * t));
    }
  });
  if (noise) for (let i = 0; i < out.length; i++) out[i] += noise * 3.46 * rnd();
  return out;
}
function hear(samples) {
  const analyzer = new Analyzer(SR, { dual: true, hopSize: 512 });
  const seg = new NoteSegmenter({ minDuration: 0.08, holdFrames: 6, silenceFrames: 4 });
  const heard = [];
  for (let at = 0; at < samples.length; at += 512) {
    for (const r of analyzer.push(samples.subarray(at, Math.min(samples.length, at + 512)))) for (const n of seg.push(r)) heard.push(n);
  }
  for (const n of seg.flush()) heard.push(n);
  return heard.map((n) => n.midi);
}

describe('the segmenter follows the level of the take', () => {
  const loud = hear(take(1));
  test('a loud take is heard', () => {
    expect(loud.length).toBeGreaterThanOrEqual(7);
  }, 120000);
  for (const db of [-12, -20, -30]) {
    test(`the same take ${-db} dB down is heard as the same notes`, () => {
      expect(hear(take(10 ** (db / 20)))).toEqual(loud);
    });
  }
  test('with the floor switched off a take 40 dB down is NOT heard, with it on it is (the test can fail)', () => {
    const analyzer = new Analyzer(SR, { dual: true, hopSize: 512 });
    const seg = new NoteSegmenter({ minDuration: 0.08, holdFrames: 6, silenceFrames: 4, adaptive: false });
    const samples = take(10 ** (-40 / 20));
    let n = 0;
    for (let at = 0; at < samples.length; at += 512) for (const r of analyzer.push(samples.subarray(at, Math.min(samples.length, at + 512)))) n += seg.push(r).length;
    expect(n).toBe(0);
    expect(hear(samples)).toEqual(loud);
  });
  test('digital silence and room noise alone are not turned into notes', () => {
    expect(hear(new Float32Array(SR * 4))).toEqual([]);
    for (const rms of [0.0005, 0.002, 0.004]) {
      expect(hear(take(0, { noise: rms, notes: Array(8).fill(60) }))).toEqual([]);
    }
  });
  test('a steady hum at room level is not turned into a note either', () => {
    const hum = new Float32Array(SR * 6);
    for (let i = 0; i < hum.length; i++) hum[i] = 0.003 * Math.sin(2 * Math.PI * 110 * i / SR) + 0.001 * Math.sin(2 * Math.PI * 220 * i / SR);
    expect(hear(hum)).toEqual([]);
  });
  test('a quiet take with room noise under it keeps its notes', () => {
    expect(hear(take(10 ** (-20 / 20), { noise: 0.0005 }))).toEqual(loud);
  });
  test('at or above a normal level the floor is exactly the old one', () => {
    const t = new LevelTracker();
    let st;
    for (let i = 0; i < 400; i++) st = t.push(i % 40 < 20 ? 0.2 : 0.01, i * 0.0116);
    expect(adaptiveFloor(0.005, st)).toBe(0.005);
  });
});
