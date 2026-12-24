import { describe, expect, it } from 'vitest';
import { causeOf, landing, match, misread, occurrences, okAfter } from '../tools/gen/measure.mjs';

describe('tools/gen/measure.mjs', () => {
  it('a press is right from 30 ms before the note to the next note, and the label slack widens both ends only for okSlack', () => {
    const occ = [{ t: 1, next: 1.2 }];
    expect(landing(occ, 0.98).ok).toBe(true);
    expect(landing(occ, 0.96).ok).toBe(false);
    expect(landing(occ, 1.2).ok).toBe(false);
    expect(landing(occ, 1.25, 0.1)).toMatchObject({ ok: false, okSlack: true });
    expect(landing(occ, 1.31, 0.1).okSlack).toBe(false);
    expect(landing(occ, null)).toEqual({ ok: false, okSlack: false, off: null, gap: null });
  });
  it('a constant delay can be taken off afterwards', () => {
    const { off, gap } = landing([{ t: 1, next: 1.2 }], 0.94);
    expect(okAfter(1000 * off, 1000 * gap, 0)).toBe(false);
    expect(okAfter(1000 * off, 1000 * gap, -40)).toBe(true);
    expect(okAfter(null, null, 0)).toBe(false);
  });
  it('a head played twice may be pressed at either playing, and off is from the nearer', () => {
    const r = landing([{ t: 1, next: 2 }, { t: 9, next: 10 }], 9.1);
    expect(r.ok).toBe(true);
    expect(r.off).toBeCloseTo(0.1);
  });
  it('the notes of one chord share the next start', () => {
    const o = occurrences([{ start: 0, end: 1 }, { start: 0, end: 1 }, { start: 0.5, end: 1 }]);
    expect(o.map((x) => x.next)).toEqual([0.5, 0.5, 1.5]);
  });
  it('heads are matched one to one, the nearest first, on their own page', () => {
    const truth = [{ p: 0 }, { p: 0 }, { p: 1 }];
    const placed = [[0.1, 0.1, 0.01, 0.01], [0.106, 0.1, 0.01, 0.01], [0.1, 0.1, 0.01, 0.01]];
    const { t2d } = match(truth, placed, [{ page: 0, x: 0.105, y: 0.1 }]);
    expect([...t2d]).toEqual([[1, 0]]);
  });
  it('a lost head is put on the first thing that failed', () => {
    const base = { found: true, placed: true, t: 5, right: false, off: 3, pitchRight: true };
    expect(causeOf({ ...base, right: true })).toBe('ok');
    expect(causeOf({ ...base, found: false, placed: false })).toBe('head not found');
    expect(causeOf({ ...base, placed: false })).toBe('refused');
    expect(causeOf({ ...base, t: null })).toBe('no time');
    expect(causeOf({ ...base, pitchRight: false, off: 0.1 })).toBe('wrong pitch read');
    expect(causeOf({ ...base, off: -0.4 })).toBe('near miss');
    expect(causeOf({ ...base, neighbours: [{ t: 4.9, next: 5.5 }] })).toBe('near miss');
    expect(causeOf(base)).toBe('aligned elsewhere');
  });
  it('misreadings are named by their distance', () => {
    expect([null, 60, 72, 61, 57, 67].map((m) => misread(m, 60))).toEqual(['unnamed', 'ok', 'octave', 'semitone (key or accidental)', 'step', 'clef or staff']);
  });
});
