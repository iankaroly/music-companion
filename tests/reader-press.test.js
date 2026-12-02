import { describe, it, expect } from 'vitest';
import {
  headPressed, ringStamp, saysSo, sliceShowing, takesTheTap, tapIsSpokenFor, turnFor,
} from '../src/ui/reader-press.js';

const phone = { width: 390, height: 844, zoom: 1 };
const press = (points, x, y, more = {}) => headPressed(points, x, y, { pointerType: 'touch', space: 2.8, ...phone, ...more });
const note = (x, y, timed = true) => [{ at: 7, x, y, timed }];

describe('what a tap on the reader is for', () => {
  it('is the turn in the outer thirds, the bars in the top strip, the note in the middle', () => {
    for (const [x, y, spoken] of [[10, 500, true], [129, 500, true], [195, 500, false], [270, 500, true], [195, 100, true], [195, 290, false]]) {
      expect(tapIsSpokenFor({ x, y, ...phone })).toBe(spoken);
      // magnified, you are looking at the notes
      expect(tapIsSpokenFor({ x, y, ...phone, zoom: 2 })).toBe(false);
    }
  });

  it('turns the page unless the press is ON a note that plays', () => {
    for (const y of [500, 100]) {
      expect(takesTheTap(press(note(330, y), 330, y + 4))).toBe(true);
      expect(takesTheTap(press(note(330, y), 330, y + 6))).toBe(false);
      expect(takesTheTap(press(note(330, y, false), 330, y))).toBe(false);
    }
    // …and a finger's reach once the page is magnified
    expect(takesTheTap(press(note(330, 500), 330, 520, { zoom: 2 }))).toBe(true);
  });

  it('takes a note in the middle within 24 px across, and leaves the white between the systems to the bars', () => {
    expect(press(note(195, 500), 195, 511)?.at).toBe(7);
    expect(press(note(195, 500), 195, 514)).toBe(null);
  });

  // The share of the screen the notes take from the turns and from the bars, on a phone with EVERY note of a page
  // played: 9 systems of 56 notes, as dense as the pages it was measured on.
  it('leaves most of a turn zone to the turn and most of the middle to the bars', () => {
    const points = [];
    for (let row = 0; row < 9; row += 1) {
      for (let k = 0; k < 56; k += 1) points.push({ at: points.length, x: 20 + k * 6.4, y: 175 + row * 60 + ((k * 5) % 13) - 6, timed: true });
    }
    let turned = 0; let zone = 0; let bars = 0; let middle = 0;
    for (let y = 285; y < 698; y += 3) {
      for (let x = 1; x < 390; x += 3) {
        const taken = takesTheTap(press(points, x, y));
        if (x > 260) { zone += 1; turned += taken ? 0 : 1; } else if (x > 130) { middle += 1; bars += taken ? 0 : 1; }
      }
    }
    expect(turned / zone).toBeGreaterThan(0.75);
    expect(bars / middle).toBeGreaterThan(0.45);
  });

  it('says a note is not in the take without swallowing the way to the controls', () => {
    const none = press(note(195, 500, false), 195, 505);
    expect([takesTheTap(none), saysSo(none)]).toEqual([false, true]);
    const played = press(note(195, 500), 195, 505);
    expect([takesTheTap(played), saysSo(played)]).toEqual([true, false]);
    // in a turn zone the page goes, and nothing is said on its way out
    const edge = press(note(330, 500, false), 330, 500);
    expect([takesTheTap(edge), saysSo(edge)]).toEqual([false, false]);
    expect([takesTheTap(null), saysSo(null)]).toEqual([false, false]);
  });
});

describe('following the take on a page', () => {
  const slices = [
    { page: 0, rect: { y: 0, h: 0.5 } }, { page: 0, rect: { y: 0.5, h: 0.5 } }, { page: 1, rect: { y: 0, h: 1 } },
  ];

  it('finds the half of a cut page a note is on', () => {
    expect(sliceShowing(slices, { page: 0, y: 0.2 })).toBe(0);
    expect(sliceShowing(slices, { page: 0, y: 0.8 })).toBe(1);
    expect(sliceShowing(slices, { page: 1, y: 0.8 })).toBe(2);
    expect(sliceShowing(slices, { page: 4, y: 0.8 })).toBe(-1);
  });

  it('turns to a note that is not on the glass, and stays for one that is', () => {
    const low = { page: 0, y: 0.8 };
    expect(turnFor(slices, low, { onGlass: true, showing: 1 })).toBe(-1);
    expect(turnFor(slices, low, { onGlass: false, showing: 0 })).toBe(1);
    expect(turnFor(slices, low, { onGlass: false, showing: 1 })).toBe(-1);
    // two pages up: the note is on the right-hand one
    expect(turnFor(slices, { page: 1, y: 0.1 }, { onGlass: true, showing: 1 })).toBe(-1);
    expect(turnFor(slices, null, { onGlass: false, showing: 0 })).toBe(-1);
  });

  it('paints the rings again when another note is lit', () => {
    expect(ringStamp({ painted: true, lit: 3 })).not.toBe(ringStamp({ painted: true, lit: 4 }));
    expect(ringStamp({ painted: false, lit: 3 })).toBe(ringStamp({ painted: false, lit: 4 }));
    expect(ringStamp({ painted: false, lit: 0 })).not.toBe(ringStamp({ painted: true, lit: 0 }));
  });
});
