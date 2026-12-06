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
