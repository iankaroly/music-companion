import { describe, it, expect } from 'vitest';
import { occurrencesOf, scoreItem, summarize, excerpt, problemsOf, lengthBin, strayBin } from '../tools/free-bench-score.mjs';
import { scrambleRhythm, removeRhythm, planEdits, renderEdits, mapper, speedMap, warp, rng } from '../tools/bench-data/musicnet-stress.mjs';

// n notes a beat apart, played half a second apart
const score = (n) => Array.from({ length: n }, (_, i) => ({ id: `n${i}`, midi: 60 + i, onsetBeats: i, durBeats: 1 }));
const played = (n, spb = 0.5) => Array.from({ length: n }, (_, i) => ({ scoreId: `n${i}`, start: 1 + i * spb, end: 1 + (i + 1) * spb, occurrence: 0 }));
const at = (...ts) => ts.map((t) => (t === null ? null : { start: t }));
const rights = (rows) => rows.map((r) => r.right);

describe('the right-note window', () => {
  it('runs from 30 ms before the start to the next start, not including it', () => {
    const scoreNotes = score(4); const truth = played(4);
    const go = (t) => scoreItem({ scoreNotes, truth, clicks: at(1, t, 2, 2.5) })[1].right;
    expect(go(1.4701)).toBe(true);
    expect(go(1.469)).toBe(false);
    expect(go(1.999)).toBe(true);
    expect(go(2)).toBe(false);
  });
  it('a click inside 100 ms that is past the next note is close but not right', () => {
    const scoreNotes = score(3); const truth = played(3, 0.06);
    const row = scoreItem({ scoreNotes, truth, clicks: at(1, 1.13, 1.12) })[1];
    expect(row.right).toBe(false);
    expect(Math.abs(row.err)).toBeLessThan(0.1);
  });
  it('the notes of a chord do not end each other', () => {
    const scoreNotes = [{ id: 'a', midi: 48, onsetBeats: 0, durBeats: 1 }, { id: 'b', midi: 55, onsetBeats: 0, durBeats: 1 }, { id: 'c', midi: 60, onsetBeats: 1, durBeats: 1 }];
    const truth = [{ scoreId: 'a', start: 1, end: 2, occurrence: 0 }, { scoreId: 'b', start: 1.05, end: 2, occurrence: 0 }, { scoreId: 'c', start: 2, end: 3, occurrence: 0 }];
    expect(rights(scoreItem({ scoreNotes, truth, clicks: at(1.5, 1.5, 2) }))).toEqual([true, true, true]);
  });
  it('the last note ends at its own end', () => {
    const scoreNotes = score(2); const truth = played(2);
    expect(scoreItem({ scoreNotes, truth, clicks: at(1, 1.99) })[1].right).toBe(true);
    expect(scoreItem({ scoreNotes, truth, clicks: at(1, 2.01) })[1].right).toBe(false);
  });
  it('no click is wrong and has no error', () => {
    const rows = scoreItem({ scoreNotes: score(2), truth: played(2), clicks: at(null, 1.5) });
    expect(rows[0]).toMatchObject({ right: false, err: null, click: null });
    expect(summarize(rows)).toMatchObject({ right: 50, w100: 50, none: 50 });
  });
  it('`early` is the near miss the 30 ms edge makes', () => {
    const rows = scoreItem({ scoreNotes: score(2), truth: played(2), clicks: at(0.95, 1.2) });
    expect(summarize(rows)).toMatchObject({ right: 0, early: 50 }); // 50 ms early counts, 300 ms early does not
  });
});

describe('repeats and skips', () => {
  // n1 and n2 played twice, n3 never
  const scoreNotes = score(5);
  const truth = [
    { scoreId: 'n0', start: 1, end: 1.5, occurrence: 0 }, { scoreId: 'n1', start: 1.5, end: 2, occurrence: 0 }, { scoreId: 'n2', start: 2, end: 2.5, occurrence: 0 },
    { scoreId: 'n1', start: 2.5, end: 3, occurrence: 1 }, { scoreId: 'n2', start: 3, end: 3.5, occurrence: 1 }, { scoreId: 'n4', start: 3.5, end: 4, occurrence: 0 },
  ];
  it('any playing is right, `first` wants the first one, the error is to the nearest', () => {
    const rows = scoreItem({ scoreNotes, truth, clicks: at(1, 2.52, 2, null, 3.5) });
    expect(rows[1].right).toBe(true);
    expect(rows[1].first).toBe(false);
    expect(rows[1].err).toBeCloseTo(0.02, 6);
  });
  it('a note never played leaves the denominator and is counted as refused or not', () => {
    const silent = summarize(scoreItem({ scoreNotes, truth, clicks: at(1, 1.5, 2, null, 3.5) }));
    expect(silent).toMatchObject({ notes: 4, right: 100, skipped: 1, refused: 100 });
    const guessed = summarize(scoreItem({ scoreNotes, truth, clicks: at(1, 1.5, 2, 3.2, 3.5) }));
    expect(guessed).toMatchObject({ notes: 4, right: 100, skipped: 1, refused: 0 });
  });
  it('occurrence recall: one time per note cannot reach both, a list can', () => {
    const one = summarize(scoreItem({ scoreNotes, truth, clicks: at(1, 1.5, 2, null, 3.5) }));
    expect(one.occurrences).toBe(6);
    expect(one.occ).toBeCloseTo(100 * 4 / 6, 6);
    const both = summarize(scoreItem({ scoreNotes, truth, clicks: [{ start: 1 }, { start: 1.5, times: [1.5, 2.5] }, { start: 2, times: [2, 3] }, null, { start: 3.5 }] }));
    expect(both.occ).toBe(100);
  });
  it('the next note start is the next one PLAYED: the second n1 ends the first n2', () => {
    const { occ } = occurrencesOf(scoreNotes, truth);
    expect(occ.map((o) => o.next)).toEqual([1.5, 2, 2.5, 3, 3.5, 4]);
    expect(occ.map((o) => o.stray)).toContain('jump'); // n2 -> n1
  });
  it('one note restarted at once is two playings, each ending the other', () => {
    const t = [{ scoreId: 'n0', start: 1, end: 1.2, occurrence: 0 }, { scoreId: 'n0', start: 1.2, end: 1.6, occurrence: 1 }];
    expect(occurrencesOf(score(1), t).occ.map((o) => o.next)).toEqual([1.2, 1.6]);
  });
});

describe('bins', () => {
  it('length in ms', () => expect([10, 60, 99, 100, 150, 300, 301].map(lengthBin)).toEqual(['<60', '60-100', '60-100', '100-150', '150-300', '150-300', '>300']));
  it('stray', () => expect([0, 0.1, 0.3, 0.7, 1.5, 'jump', 'n/a'].map(strayBin)).toEqual(['<10%', '10-25%', '25-50%', '50-100%', '>100%', 'jump', 'n/a']));
  it('one held note in an even passage strays by what it was held', () => {
    const truth = played(20).map((t, i) => (i > 10 ? { ...t, start: t.start + 0.5, end: t.end + 0.5 } : t));
    const { byNote } = occurrencesOf(score(20), truth);
    expect(byNote.get('n10')[0].stray).toBeCloseTo(1, 6);
    expect(byNote.get('n5')[0].stray).toBeCloseTo(0, 6);
    expect(byNote.get('n19')[0].stray).toBe('jump');
  });
});

describe('manifests', () => {
  const good = { id: 'x', set: 's', split: 'design', instrument: 'cello', wav: '/x.wav', a4: 440, scoreNotes: score(3), truth: played(3), labelQuality: 'human', license: 'x', licenseUse: 'ok' };
  it('a good one has no problems', () => expect(problemsOf(good, 10)).toEqual([]));
  it('names what is wrong', () => {
    const say = (change, sec) => problemsOf({ ...good, ...change }, sec).join(' ');
    expect(say({ scoreNotes: score(3).map((n) => ({ ...n, start: 1 })) })).toMatch(/field other than/);
    expect(say({ truth: [...played(3), { scoreId: 'zz', start: 1, end: 2, occurrence: 0 }] })).toMatch(/name no score note/);
    expect(say({ truth: [...played(3), played(3)[0]] })).toMatch(/repeat a scoreId/);
    expect(say({}, 1.2)).toMatch(/after the audio ends/);
    expect(say({ split: 'train' })).toMatch(/split is train/);
  });
  it('an excerpt keeps what was played in it and what was skipped inside it', () => {
    const truth = played(10).filter((t) => t.scoreId !== 'n2'); // n2 skipped; starts 1, 1.5, ...
    const cut = excerpt({ ...good, scoreNotes: score(10), truth }, 4); // keeps starts < 3.5
    expect(cut.scoreNotes.map((n) => n.id)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4']);
    expect(cut.truth.every((t) => t.start < 3.5)).toBe(true);
  });
});

describe('stress generators', () => {
  it('scrambling and removing the rhythm keep the order and the chords', () => {
    const notes = [...score(30), { id: 'c', midi: 40, onsetBeats: 7, durBeats: 1 }];
    for (const out of [scrambleRhythm(notes, 0.7, rng('a')), removeRhythm(notes)]) {
      for (let i = 1; i < 30; i++) expect(out[i].onsetBeats).toBeGreaterThan(out[i - 1].onsetBeats);
      expect(out[30].onsetBeats).toBe(out[7].onsetBeats);
    }
    expect(scrambleRhythm(notes, 0.7, rng('a'))).toEqual(scrambleRhythm(notes, 0.7, rng('a')));
  });
  it.each(['repeat', 'restart', 'skip', 'silence', 'mix'])('%s: the audio under every truth row is the audio of that note', (kind) => {
    const sr = 1000; const N = 240; const seconds = N * 0.5 + 2;
    // the sample value says which moment of the source it is
    const input = Float32Array.from({ length: seconds * sr }, (_, i) => i / (seconds * sr));
    const truth = played(N);
    const events = truth.map((t, i) => ({ beat: i, t: t.start }));
    const { list, log } = planEdits(kind, events, seconds, rng(kind));
    expect(log.length).toBeGreaterThan(2);
    const r = renderEdits(input, sr, list, truth, rng(kind));
    const src = new Map(truth.map((t) => [t.scoreId, t.start]));
    for (const t of r.truth) expect(Math.abs(r.audio[Math.round((t.start + 0.02) * sr)] * seconds - (src.get(t.scoreId) + 0.02))).toBeLessThan(0.003);
    const times = new Map();
    for (const t of r.truth) times.set(t.scoreId, (times.get(t.scoreId) ?? 0) + 1);
    const twice = [...times.values()].some((c) => c > 1); const skipped = times.size < N;
    expect({ twice, skipped }).toEqual({ twice: ['repeat', 'restart', 'mix'].includes(kind), skipped: ['skip', 'mix'].includes(kind) });
  });
  it('the fixed speed map and the warp map agree where the speed is constant', () => {
    const sr = 8000; const x = Float32Array.from({ length: sr * 6 }, (_, i) => Math.sin(i / 9));
    const w = warp(x, () => 1.5);
    const f = mapper(w.from, w.to, sr); const g = speedMap(1.5, sr);
    for (const t of [1, 2, 3, 4, 5]) expect(Math.abs(f(t) - g(t))).toBeLessThan(0.06);
  });
});
