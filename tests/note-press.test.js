import { describe, it, expect } from 'vitest';
import { NOT_FOUND, headLabel, nearestHead, pressReach } from '../src/ui/note-press.js';

const row = (n, gap) => Array.from({ length: n }, (_, at) => ({ at, x: 100 + at * gap, y: 50, timed: true }));

describe('which notehead a press meant', () => {
  it('is the nearest one, on notes far closer together than a finger', () => {
    const points = row(20, 6);
    for (const p of points) {
      for (const [dx, dy] of [[0, 0], [2, 0], [-2, 0], [0, 12], [0, -12], [2, 9]]) {
        expect(nearestHead(points, p.x + dx, p.y + dy, pressReach('touch', 4)).at).toBe(p.at);
      }
    }
  });

  it('is nothing past the reach', () => {
    const points = row(3, 40);
    expect(nearestHead(points, 100, 50 + 23, pressReach('touch', 4))).toBe(null);
    expect(nearestHead(points, 100, 50 + 21, pressReach('touch', 4))?.at).toBe(0);
    expect(nearestHead(points, 100, 50 + 13, pressReach('mouse', 4))).toBe(null);
    expect(nearestHead([], 0, 0, 22)).toBe(null);
  });

  it('gives a finger 44 px and grows with a page shown large', () => {
    expect(pressReach('touch', 3)).toBe(22);
    expect(pressReach('mouse', 3)).toBe(12);
    expect(pressReach('touch', 40)).toBeCloseTo(44);
    // beside a page turn it has to be ON the note
    expect(pressReach('touch', 3, { exact: true })).toBe(10);
  });

  // "Nearest" is not "nearest that plays": a press on a note that was not played must not answer with the one beside
  // it that was.
  it('does not hand a press on a note with no time to a neighbour that has one', () => {
    const points = [{ at: 0, x: 0, y: 0, timed: false }, { at: 1, x: 8, y: 0, timed: true }];
    expect(nearestHead(points, 1, 0, 22).at).toBe(0);
    expect(nearestHead(points, 7, 0, 22).at).toBe(1);
  });

  it('prefers the one with a time where two heads are at the same place', () => {
    const a = { at: 0, x: 0, y: 0, timed: false };
    const b = { at: 1, x: 0.2, y: 0, timed: true };
    expect(nearestHead([a, b], 0, 0, 22).at).toBe(1);
    expect(nearestHead([b, a], 0, 0, 22).at).toBe(1);
  });
});

describe('what a notehead says it is', () => {
  it('is a place, a guess at a place, or not in this take', () => {
    expect(headLabel({ midi: 60 }, { start: 62.04, estimated: false })).toBe('C4, 1:02.0');
    expect(headLabel({ midi: 60 }, { start: 3, estimated: true })).toContain('estimated');
    expect(headLabel({ midi: null }, null)).toBe('note, not found in this take');
    expect(NOT_FOUND).toBe('Not found in this take');
  });
});
