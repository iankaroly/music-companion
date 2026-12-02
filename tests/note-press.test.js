import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { NOT_FOUND, createNoteKeys, headLabel, nearestHead, pressReach, sayAt } from '../src/ui/note-press.js';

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
    // beside a page turn it has to be ON the note, and in the reader the white between the systems is for the bars
    expect(pressReach('touch', 3, { exact: true })).toBe(5);
    expect(pressReach('touch', 3, { beside: true })).toBe(12);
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
    // before the times are in it is only a note: nothing has been looked for yet
    expect(headLabel({ midi: 60 }, undefined)).toBe('C4');
  });
});

// As much of a page as these two touch: there is no document in this suite.
function fakeElement() {
  const heard = {};
  const el = {
    style: {}, dataset: {}, attrs: {}, kids: [], hidden: false, offsetWidth: 80, offsetHeight: 20, clientWidth: 390,
    setAttribute(k, v) { this.attrs[k] = v; },
    append(kid) { this.kids.push(kid); },
    querySelector() { return this.kids[0] ?? null; },
    classList: { gone: false, add() { this.gone = true; }, remove() { this.gone = false; } },
    addEventListener(type, fn) { heard[type] = fn; },
    fire(type, e = {}) {
      const event = { ...e, prevented: 0, stopped: 0, preventDefault() { this.prevented += 1; }, stopPropagation() { this.stopped += 1; } };
      heard[type]?.(event);
      return event;
    },
  };
  return el;
}

describe('on the page', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('document', { createElement: fakeElement, activeElement: null }); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('says one thing at a time, inside the page, and takes it away', () => {
    const host = fakeElement();
    const pill = sayAt(host, NOT_FOUND, 385, 100);
    expect(pill.attrs.role).toBe('status');
    expect(pill.style.left).toBe('346px');
    vi.advanceTimersByTime(1000);
    expect(sayAt(host, 'other', 200, 3)).toBe(pill);
    expect(host.kids).toHaveLength(1);
    expect(pill.style.top).toBe('17px');   // no room above
    vi.advanceTimersByTime(1000);
    expect(pill.classList.gone).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(pill.classList.gone).toBe(true);
  });

  it('walks the notes from one tab stop, and keeps its keys from the page turns', () => {
    const pressed = [];
    const keys = createNoteKeys({
      indices: () => [4, 5, 6], label: (at) => `note ${at}`, place: () => {}, press: (at) => pressed.push(at),
    });
    keys.button.fire('focus');
    expect(keys.at).toBe(4);
    const right = keys.button.fire('keydown', { key: 'ArrowRight' });
    expect([right.prevented, right.stopped]).toEqual([1, 1]);
    expect(keys.button.attrs['aria-label']).toBe('note 5');
    keys.button.fire('keydown', { key: 'End' });
    keys.button.fire('keydown', { key: 'ArrowRight' });
    expect(keys.at).toBe(6);
    const enter = keys.button.fire('keydown', { key: 'Enter' });
    keys.button.fire('keydown', { key: 'Enter', repeat: true });
    expect([enter.prevented, enter.stopped]).toEqual([1, 1]);
    expect(pressed).toEqual([6]);
    expect(keys.button.fire('keydown', { key: 'PageDown' }).stopped).toBe(0);
  });
});
