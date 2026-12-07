import { describe, it, expect } from 'vitest';
import { bandsOfPage, halfCut } from '../src/ui/bands.js';
import { sameScreen, sliceShowing, turnFor } from '../src/ui/reader-press.js';

// Review of the half-line phone view (52da202), 2026-12-06. Each test here fails on 52da202.

// A page of nine staves 11 spaces apart (top line to top line), each box its lines +- 4.5 spaces, so neighbouring boxes
// overlap; every system has two high ledger notes 3.5 spaces over its top line, one each side of the middle barline.
const SPACE = 10 / 1400;
function ledgerPage() {
  const staves = [];
  for (let s = 0; s < 9; s++) {
    const line = 100 + s * 110;   // px of the top line on a 1000x1400 page
    staves.push({
      top: (line - 45) / 1400, bottom: (line + 85) / 1400, space: SPACE, edge: 0.05, bars: [0.1, 0.5, 0.9],
      heads: [{ x: 0.2, y: (line + 20) / 1400 }, { x: 0.45, y: (line - 35) / 1400 }, { x: 0.55, y: (line - 35) / 1400 },
        { x: 0.8, y: (line + 60) / 1400 }],
    });
  }
  return staves;
}
const crop = { x: 0, y: 0, w: 1, h: 1 };
const size = { w: 1000, h: 1400 };
const slicesOf = (rects, page = 0) => rects.map((rect) => ({ page, rect, system: rect.system ?? null, part: rect.part ?? null }));

describe('the halves show the whole system: clef, key and time at the left, the final barline at the right', () => {
  it('the first half starts at the stave\'s own left end, the second reaches past the last barline', () => {
    const stave = { space: 0.014, edge: 0.03, bars: [0.5, 0.93], heads: [0.2, 0.35, 0.42, 0.58, 0.68, 0.78].map((x) => ({ x })) };
    const c = halfCut(stave);
    expect(c.left[0]).toBeLessThanOrEqual(0.03);
    expect(c.left[0]).toBeGreaterThanOrEqual(0.03 - 0.014);
    expect(c.right[1]).toBeGreaterThanOrEqual(0.93 + 0.014);
  });
  it('with no edge reported, the first half starts at the left of the cropped page; with no final barline, the second ends at its right', () => {
    const c = halfCut({ space: 0.014, bars: [0.5], heads: [0.2, 0.35, 0.42, 0.58, 0.68, 0.78].map((x) => ({ x })) });
    expect(c.left[0]).toBe(0);
    expect(c.right[1]).toBe(1);
  });
  it('the band rects carry those ends', () => {
    const rects = bandsOfPage({ staves: ledgerPage(), crop, size, target: 390 / 844, lines: true, halves: true });
    const first = rects.find((r) => r.part === 0);
    const second = rects.find((r) => r.part === 1);
    expect(first.x).toBeLessThanOrEqual(0.05);
    expect(second.x + second.w).toBeGreaterThanOrEqual(0.9 + SPACE);
  });
});

describe('a note goes to its own line, not to the band above that reaches over it', () => {
  const staves = ledgerPage();
  const slices = slicesOf(bandsOfPage({ staves, crop, size, target: 390 / 844, lines: true, halves: true }));
  const heads = staves.flatMap((st, staff) => st.heads.map((h) => ({ page: 0, staff, ...h })));
  it('every head (ledger notes included) is shown on a screen of its own system and the half that owns its x', () => {
    const wrong = heads.filter((h) => {
      const s = slices[sliceShowing(slices, h)];
      return s.system !== h.staff || (s.part === 0 ? h.x >= s.rect.own[1] : h.x < s.rect.own[0]);
    });
    expect(wrong).toEqual([]);
  });
  it('without its stave (a mark), the band whose middle is nearest wins, not the first that reaches it', () => {
    // 2.5 spaces over each top line (1 space nearer its own band's middle than the band above's); the boxes overlap
    const marks = staves.slice(1).map((st, i) => ({ page: 0, x: 0.3, y: st.top + 2 * SPACE, line: i + 1 }));
    const wrong = marks.filter((m) => slices[sliceShowing(slices, m)].system !== m.line);
    expect(wrong).toEqual([]);
  });
  it('follow-along turns to the lit note\'s own line', () => {
    const h = heads.find((x) => x.staff === 4 && x.x === 0.45);
    const above = slices.findIndex((s) => s.system === 3 && s.part === 0);
    const there = turnFor(slices, h, { onGlass: false, showing: above });
    expect(slices[there].system).toBe(4);
    expect(slices[there].part).toBe(0);
  });
});

describe('a re-cut lands on the same music, not the same screen number', () => {
  const staves = ledgerPage().slice(0, 6);
  const page = (p) => staves.map((s) => ({ ...s }));
  const cut = (opts) => [0, 1].flatMap((p) => slicesOf(bandsOfPage({ staves: page(p), crop, size, ...opts }), p));
  it('24 halves -> 12 lines: line 8 2nd half becomes line 8', () => {
    const halves = cut({ target: 390 / 844, lines: true, halves: true });
    const lines = cut({ target: 844 / 390, lines: true, halves: false });
    expect(halves).toHaveLength(24);
    expect(lines).toHaveLength(12);
    const from = halves.findIndex((s) => s.page === 1 && s.system === 1 && s.part === 1);
    const to = sameScreen(lines, halves[from]);
    expect([lines[to].page, lines[to].system]).toEqual([1, 1]);
  });
  it('4 page-bands -> 24 halves: the lower band of page 2 becomes the first half of a line in the lower half of page 2', () => {
    const bands = cut({ target: 1280 / 800 });
    expect(bands).toHaveLength(4);
    const halves = cut({ target: 390 / 844, lines: true, halves: true });
    const to = sameScreen(halves, bands[3]);
    expect(halves[to].page).toBe(1);
    expect(halves[to].part).toBe(0);
    expect(halves[to].system).toBeGreaterThanOrEqual(3);
  });
  it('whole page -> Bigger (2 bands a page) opens the TOP band, not the one holding the page middle', () => {
    const bands = cut({ target: 1280 / 800 });
    const to = sameScreen(bands, { page: 1, rect: { y: 0, h: 1 } });
    expect(bands[to].page).toBe(1);
    expect(to).toBe(bands.findIndex((s) => s.page === 1));
  });
  it('whole page -> lines opens the first line of that page', () => {
    const lines = cut({ target: 844 / 390, lines: true, halves: false });
    const to = sameScreen(lines, { page: 1, rect: { y: 0, h: 1 } });
    expect([lines[to].page, lines[to].system]).toEqual([1, 0]);
  });
  it('12 lines -> 24 halves keeps the line, first half', () => {
    const lines = cut({ target: 844 / 390, lines: true, halves: false });
    const halves = cut({ target: 390 / 844, lines: true, halves: true });
    const to = sameScreen(halves, lines[9]);
    expect([halves[to].page, halves[to].system, halves[to].part]).toEqual([1, 3, 0]);
  });
});
