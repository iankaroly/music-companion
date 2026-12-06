import { describe, it, expect } from 'vitest';
import { bandsOfPage } from '../src/ui/bands.js';

// Fifteen systems whose boxes overlap, as low notes and their slurs make them, on a page with no margin to crop. The
// numbers are the photographed 2217's.
const staves = [[0.002, 0.071], [0.072, 0.148], [0.135, 0.212], [0.197, 0.274], [0.26, 0.336], [0.323, 0.399],
  [0.385, 0.461], [0.448, 0.5244], [0.5102, 0.587], [0.573, 0.65], [0.635, 0.712], [0.698, 0.776], [0.761, 0.839],
  [0.824, 0.902], [0.888, 0.966]].map(([top, bottom]) => ({ top, bottom }));

describe('how a page is cut for a wide screen', () => {
  it('never shows a band that starts off the paper, where the marks would sit off their notes', () => {
    const crop = { x: 0, y: 0, w: 1, h: 1 };
    const bands = bandsOfPage({ staves, crop, size: { w: 1544, h: 2094 }, target: 1280 / 900 });
    expect(bands).toHaveLength(2);
    for (const b of bands) {
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.y + b.h).toBeLessThanOrEqual(1 + 1e-9);
    }
  });
});

describe('one staff line at a time, the phone view', () => {
  const crop = { x: 0, y: 0, w: 1, h: 1 };
  const size = { w: 1544, h: 2094 };
  const phone = 390 / 844;
  const tight = (xs) => xs.map(([top, bottom]) => ({ top, bottom }));

  it('cuts one band per system, which the ordinary cut for a phone does not', () => {
    const plain = bandsOfPage({ staves, crop, size, target: phone });
    const lines = bandsOfPage({ staves, crop, size, target: phone, lines: true });
    expect(plain.length).toBeLessThan(3);
    expect(lines).toHaveLength(staves.length);
  });

  it('each band holds its own system and no part of a neighbour', () => {
    const bands = bandsOfPage({ staves, crop, size, target: phone, lines: true });
    bands.forEach((b, i) => {
      expect(b.y).toBeGreaterThanOrEqual(-1e-9);
      expect(b.y + b.h).toBeLessThanOrEqual(1 + 1e-9);
      expect(b.y).toBeLessThanOrEqual(staves[i].top + 1e-9);
      expect(b.y + b.h).toBeGreaterThanOrEqual(staves[i].bottom - 1e-9);
      // not into the music above or below (the neighbour's far edge is as far as a band may reach)
      if (i > 0) expect(b.y).toBeGreaterThanOrEqual(Math.min(staves[i - 1].bottom, staves[i].top) - 1e-9);
      if (i < staves.length - 1) expect(b.y + b.h).toBeLessThanOrEqual(Math.max(staves[i + 1].top, staves[i].bottom) + 1e-9);
    });
  });

  it('is full width: the band is the whole width of the cropped page', () => {
    for (const b of bandsOfPage({ staves, crop, size, target: phone, lines: true })) {
      expect(b.w).toBeGreaterThanOrEqual(1 - 1e-9);
    }
  });

  it('gives systems closer than 5% of the page their own band, which the even cut skips', () => {
    const close = tight([[0.05, 0.1], [0.12, 0.17], [0.19, 0.24]]);
    expect(bandsOfPage({ staves: close, crop, size, target: phone, lines: true })).toHaveLength(3);
  });

  it('a page with no staves found, or one, stays one band: the whole page', () => {
    expect(bandsOfPage({ staves: [], crop, size, target: phone, lines: true })).toHaveLength(1);
    expect(bandsOfPage({ staves: tight([[0.1, 0.2]]), crop, size, target: phone, lines: true })).toHaveLength(1);
  });

  it('the default is untouched: no `lines`, the same cut as before', () => {
    expect(bandsOfPage({ staves, crop, size, target: 1280 / 900 })).toHaveLength(2);
  });
});

describe('half a line, the portrait phone view', () => {
  const crop = { x: 0, y: 0, w: 1, h: 1 };
  const size = { w: 1544, h: 2094 };
  const phone = 390 / 844;
  const heads = (xs) => xs.map((x) => ({ x }));
  const system = (top, bottom, bars, xs = [0.2, 0.35, 0.42, 0.58, 0.68, 0.78]) => ({ top, bottom, space: 0.014, bars, heads: heads(xs) });
  const page = [system(0.1, 0.2, [0.5]), system(0.25, 0.35, [0.45, 0.62]), system(0.4, 0.5, []), system(0.55, 0.65, [0.99])];
  const halved = (opts = {}) => bandsOfPage({ staves: page, crop, size, target: phone, lines: true, halves: true, ...opts });

  it('cuts a system with a barline into two bands, the cut at the barline nearest the middle', () => {
    const b = halved();
    expect(b.filter((r) => r.system === 0).map((r) => r.part)).toEqual([0, 1]);
    const [l, r] = b.filter((x) => x.system === 1);
    // music 0.2-0.8 (+pad): middle ~0.5; 0.45 is nearer than 0.62
    expect(l.own[1]).toBeCloseTo(0.45, 6);
    expect(r.own[0]).toBeCloseTo(0.45, 6);
  });

  it('each half is about half the width, never the other half widened in; both cover the system top to bottom', () => {
    for (const r of halved().filter((x) => x.part !== null)) {
      expect(r.w).toBeLessThan(0.7);
      expect(r.w).toBeGreaterThan(0.25);
    }
    const [l, r] = halved().filter((x) => x.system === 0);
    expect(l.x).toBeLessThan(r.x);
    expect(l.x + l.w).toBeGreaterThan(r.x);   // a little overlap at the barline
    expect(l.x + l.w).toBeLessThan(0.55);
    expect(l.y).toBeLessThanOrEqual(0.1 + 1e-9);
    expect(l.y + l.h).toBeGreaterThanOrEqual(0.2 - 1e-9);
  });

  it('a system with no barline, or only one at the end, stays one whole band', () => {
    const b = halved();
    for (const i of [2, 3]) {
      const mine = b.filter((x) => x.system === i);
      expect(mine).toHaveLength(1);
      expect(mine[0].part).toBeNull();
      expect(mine[0].w).toBeGreaterThanOrEqual(1 - 1e-9);
    }
  });

  it('a "barline" on a notehead (its stem) is not a place to cut', () => {
    const stems = [system(0.1, 0.2, [0.505], [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]), system(0.3, 0.4, [0.505], [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8])];
    const b = bandsOfPage({ staves: stems, crop, size, target: phone, lines: true, halves: true });
    expect(b.every((r) => r.part === null)).toBe(true);
  });

  it('without halves the bands are the whole systems, as before', () => {
    const b = bandsOfPage({ staves: page, crop, size, target: phone, lines: true });
    expect(b).toHaveLength(4);
    expect(b.every((r) => r.part === null)).toBe(true);
  });

  it("'if-bigger' halves only where the half is at least 1.3x the whole system on this screen", () => {
    const wide = 844 / 390;   // landscape
    // tall-ish systems on a wide screen: the whole system is height-limited, so a half is no bigger: stays whole
    const tallStaves = [system(0.1, 0.45, [0.5]), system(0.55, 0.9, [0.5])];
    const whole = bandsOfPage({ staves: tallStaves, crop, size: { w: 1544, h: 1544 }, target: wide, lines: true, halves: 'if-bigger' });
    expect(whole.every((r) => r.part === null)).toBe(true);
    // short systems: the whole is width-limited, the half is much bigger
    const shortStaves = [system(0.1, 0.16, [0.5]), system(0.3, 0.36, [0.5])];
    const cut = bandsOfPage({ staves: shortStaves, crop, size, target: wide, lines: true, halves: 'if-bigger' });
    expect(cut.some((r) => r.part === 1)).toBe(true);
  });
});
