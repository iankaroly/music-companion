// A long piece: over `maxCells` the path is traced a stretch at a time, judged as fast bits, and asked in a worker.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { MATCH, bestPath, matchTake, pathBits, readings, sizeOfMatch } from '../src/analysis/scan-match.js';
import { pitchOf } from '../src/analysis/scan-notes.js';
import { NO_KEY } from '../src/analysis/scan-key.js';

const rng = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
function line(n, seed) {
  const r = rng(seed); const out = []; let at = 2;
  for (let i = 0; i < n; i++) { at = Math.max(-5, Math.min(13, at + (r() < 0.5 ? -1 : 1) * (r() < 0.6 ? 1 : r() < 0.7 ? 2 : 4))); out.push(at); }
  return out;
}
const sound = (step, clef = 'bass') => pitchOf(step, clef, NO_KEY).midi;
// a page as a reader leaves it: some heads with no name, some with no clef, some wrong
const page = (steps, seed = 3, spoilt = 0.2) => { const r = rng(seed); return steps.map((step, i) => {
  const bad = r() < spoilt; const kind = r(); const midi = bad && kind < 0.4 ? null : sound(step) + (bad && kind > 0.7 ? 2 : 0);
  return { page: Math.floor(i / 200), staff: Math.floor(i / 20), x: (i % 20) / 20, y: 0.01, space: 0.005, step, clef: bad && kind < 0.2 ? null : 'bass', key: null, midi, matchMidi: midi };
}); };
const play = (midis) => midis.map((midi, i) => ({ midi, start: i * 0.25, end: i * 0.25 + (i % 5 ? 0.2 : 0.05), cents: 0 }));
const heard = (steps, seed) => { const r = rng(seed); return steps.flatMap((s) => (r() < 0.08 ? [] : r() < 0.1 ? [sound(s), sound(s) + 12] : r() < 0.1 ? [sound(s) + 1] : [sound(s)])); };

const PIECE = line(230, 5); const DA_CAPO = [...PIECE, ...PIECE.slice(0, 90)];

describe('the bits of a path without the path (scan-match pathBits)', () => {
  it('the bits alone are the bits of the path, to the last bit', () => {
    for (const heads of [1, 2, 63, 64, 65, 127, 128, 129, 230]) {
      for (const [k, o] of [{}, { back: null }, { jump: 40 }, { jump: 40, backWithin: 7 }].entries()) {
        const on = readings(page(PIECE.slice(0, heads), 10 * heads + k), MATCH.clefs); const P = heard(DA_CAPO, heads + k);
        const weight = k % 2 ? Float64Array.from(P, (_, i) => (i % 7) / 6) : null;
        expect(pathBits(on, P, { ...MATCH, ...o }, weight)).toBe(bestPath(on, P, { ...MATCH, ...o }, true, weight).bits);
        expect(bestPath(on, P, { ...MATCH, ...o }, false, weight)).toEqual({ bits: bestPath(on, P, { ...MATCH, ...o }, true, weight).bits });
      }
    }
  });

  it('the same where nothing on the page has a name, and for sounds under and over all that is printed', () => {
    const heads = page(PIECE.slice(0, 90)); const names = heads.map((h) => h.midi).filter(Number.isFinite); const low = Math.min(...names); const high = Math.max(...names);
    const P = [low - 1, low - 1, low, high + 1, low - 1, low - 40, high + 1, high + 60, low - 2, low - 1, low, low];
    for (const hs of [heads, heads.map((h) => ({ ...h, midi: null, matchMidi: null })), heads.map((h) => ({ ...h, clef: 'bass' }))]) {
      const whole = readings(hs, MATCH.clefs);
      for (const on of [whole, { ...whole, alts: whole.alts.slice(0, 1) }]) expect(pathBits(on, P, MATCH)).toBe(bestPath(on, P, MATCH, true).bits);
    }
  });
});

describe('a take times a page over maxCells (scan-match, option long)', () => {
  const heads = page(PIECE); const played = play(heard(DA_CAPO, 8)); const tiny = { maxCells: 5e4 };

  it('is not asked without the option', () => {
    expect(MATCH.long).toBe(false);
    expect(matchTake(heads, played, tiny)).toBe(null);
  });

  it('is judged and placed exactly as it would be with all the memory in the world', () => {
    for (const o of [{}, { backPlaced: true }, { fragment: 0.5, fragmentPick: 'margin', fragmentJump: 25 }, { repeats: false }]) {
      const whole = matchTake(heads, played, o);
      expect(whole.accepted).toBe(true);
      expect(matchTake(heads, played, { ...o, ...tiny, long: true })).toEqual(whole);
    }
    expect(matchTake(heads, played, { ...tiny, long: true }).segs.length).toBeGreaterThan(1); // the da capo: a jump across the blocks
  });

  it('is refused like any other where it is another piece', () => {
    const other = play(heard(line(320, 4242), 9));
    const found = matchTake(heads, other, { ...tiny, long: true });
    expect(found.accepted).toBe(false);
    expect(found).toEqual(matchTake(heads, other));
  });

  it('is asked up to a size, in cells and in memory: ten times the old cap in well under 150 MB', () => {
    expect(sizeOfMatch(3000, 4000)).toMatchObject({ over: false, asked: true });
    expect(sizeOfMatch(3375, 4947)).toMatchObject({ over: true, asked: false });
    expect(sizeOfMatch(3375, 4947, { long: true })).toMatchObject({ over: true, asked: true });
    expect(sizeOfMatch(12000, 11200, { long: true, longBytes: 60e6 })).toMatchObject({ over: true, asked: true }); // 806 M cells
    expect(sizeOfMatch(12000, 11200, { long: true, longBytes: 20e6 }).asked).toBe(false);
    expect(sizeOfMatch(50000, 50000, { long: true }).asked).toBe(false);
  });
});

describe("the pairing choice 'path+scraps+long'", () => {
  it('is the default choice with `long`, can be stored, and pairs a piece that fits exactly as the default does', async () => {
    const { PAIRINGS, loadPairing, pairingOptions, scanClickOptionsFor } = await import('../src/analysis/aligner-option.js');
    expect(loadPairing({ getItem: () => 'path+scraps+long' })).toBe('path+scraps+long');
    expect(pairingOptions('path+scraps+long')).toEqual({ ...PAIRINGS['path+scraps'], long: true });
    // the press times are asked with the same options too
    const rec = { sampleRate: 100, length: 100, extract: () => new Float32Array(100) };
    const presses = ['path+scraps', 'path+scraps+long', 'path'].map((id) => JSON.stringify(scanClickOptionsFor({ ...rec }, 'hybrid', id)));
    expect(presses[1]).toBe(presses[0]);
    expect(presses[2]).not.toBe(presses[0]);
    const heads = page(PIECE); const played = play(heard(DA_CAPO, 8));
    expect(matchTake(heads, played, pairingOptions('path+scraps+long'))).toEqual(matchTake(heads, played, pairingOptions('path+scraps')));
  });
});

describe('a long piece is paired in a worker (ui/pair-soon.js)', () => {
  const heads = page(PIECE); const played = play(heard(DA_CAPO, 8));
  const long = { match: 'path', maxCells: 5e4, long: true };
  let pairSoon; let pairNotes; let workers;
  beforeEach(async () => {
    vi.resetModules(); workers = [];
    ({ pairSoon, pairNotes } = await import('../src/ui/scan-view.js'));
  });
  afterEach(() => vi.unstubAllGlobals());
  const stub = (answer) => vi.stubGlobal('Worker', class {
    constructor() { workers.push(this); }

    postMessage(q) { this.q = structuredClone(q); if (answer) setTimeout(() => answer(this)); }

    terminate() { this.ended = true; }
  });
  const work = (w) => { const { heads: h, played: p, options } = w.q; w.onmessage({ data: { found: matchTake(h, p, options) } }); };

  it('places nothing and says so until the answer is in, then exactly what pairNotes says; two screens ask once', async () => {
    stub(work);
    const first = pairSoon(heads, played, long);
    expect(first.pairing).toMatchObject({ placed: false, marks: [], heads: heads.length, played: played.length });
    expect(first.pairing.why).toMatch(/still being found/);
    const reader = pairSoon(structuredClone(heads), structuredClone(played), { ...long });
    await Promise.all([first.soon, reader.soon]);
    expect(workers).toHaveLength(1);
    expect(workers[0].ended).toBe(true);
    const then = pairSoon(heads, played, long);
    expect(then.soon).toBe(null);
    expect(then.pairing.placed).toBe(true);
    expect(then.pairing).toEqual(pairNotes(heads, played, long));
  });

  it('asks no worker for a piece that fits, or without the option', () => {
    stub(work);
    for (const o of [{ match: 'path', long: true }, { match: 'path', maxCells: 5e4 }, { match: 'old' }]) {
      const { pairing, soon } = pairSoon(heads, played, o);
      expect(soon).toBe(null);
      expect(pairing).toEqual(pairNotes(heads, played, o));
    }
    expect(workers).toHaveLength(0);
  });

  it('answers as it always did for a piece too long where the worker fails', async () => {
    stub((w) => w.onerror({ message: 'out of memory' }));
    await pairSoon(heads, played, long).soon;
    const { pairing, soon } = pairSoon(heads, played, long);
    expect(soon).toBe(null);
    expect(pairing).toEqual(pairNotes(heads, played, { ...long, long: false }));
  });

  it('stops the worker when the take goes off the screen, and asks afresh if it comes back', async () => {
    const { stopAhead } = await import('../src/ui/pair-soon.js');
    stub(null);
    const { soon } = pairSoon(heads, played, long);
    stopAhead();
    await soon;
    expect(workers[0].ended).toBe(true);
    expect(pairSoon(heads, played, long).soon).not.toBe(null);
    expect(workers).toHaveLength(2);
  });

  it('stops the oldest of three questions, and settles it', async () => {
    stub(null);
    const all = [played, played.slice(5), played.slice(9)].map((p) => pairSoon(heads, p, long));
    expect(workers.map((w) => !!w.ended)).toEqual([true, false, false]);
    await all[0].soon;
  });
});
