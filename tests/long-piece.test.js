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

describe('a heavy pairing is made in a worker (ui/pair-soon.js)', () => {
  const heads = page(PIECE); const played = play(heard(DA_CAPO, 8));
  const long = { match: 'path', maxCells: 5e4, long: true }; const fits = { match: 'path', ahead: 5e4 };
  let pairSoon; let pairNotes; let soonFile; let workers;
  beforeEach(async () => {
    vi.resetModules(); workers = [];
    ({ pairSoon, pairNotes } = await import('../src/ui/scan-view.js')); soonFile = await import('../src/ui/pair-soon.js');
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
  const stub = (answer) => vi.stubGlobal('Worker', class {
    constructor() { workers.push(this); }

    postMessage(q) { this.q = structuredClone(q); if (answer) setTimeout(() => answer(this)); }

    terminate() { this.ended = true; }
  });
  const work = (w) => { const { heads: h, played: p, options } = w.q; w.onmessage({ data: { begun: true } }); w.onmessage({ data: { found: matchTake(h, p, options) } }); };

  it('places nothing and says so until the answer is in, then exactly what pairNotes says; two screens ask once', async () => {
    for (const o of [long, fits]) {
      workers = [];
      stub(work);
      const first = pairSoon(heads, played, o);
      expect(first.pairing).toMatchObject({ placed: false, marks: [], heads: heads.length, played: played.length });
      expect(first.pairing.why).toMatch(/still being found/);
      expect(first.over).toBe(o === long);
      const reader = pairSoon(structuredClone(heads), structuredClone(played), { ...o }, 'reader');
      expect(await Promise.all([first.soon, reader.soon])).toEqual(['in', 'in']);
      expect(workers).toHaveLength(1);
      expect(workers[0].ended).toBe(true);
      const then = pairSoon(heads, played, o);
      expect(then.soon).toBe(null);
      expect(then.pairing.placed).toBe(true);
      expect(then.pairing).toEqual(pairNotes(heads, played, o));
    }
  });

  it('is asked in the worker from 10 million cells on, as the app pairs by default', async () => {
    const { pairingOptions } = await import('../src/analysis/aligner-option.js');
    stub(null);
    const notes = (n) => play(Array.from({ length: n }, (_, i) => 50 + (i % 12)));
    const many = page(line(1500, 7));
    expect(pairSoon(page(line(300, 7)), notes(300), pairingOptions()).soon).toBe(null);
    expect(workers).toHaveLength(0);
    expect(pairSoon(many, notes(1200), pairingOptions())).toMatchObject({ over: false, pairing: { placed: false } });
    expect(workers).toHaveLength(1);
  });

  it('asks sooner where the page may be the player\'s own part: that is up to four keys of work', async () => {
    const { pairingOptions } = await import('../src/analysis/aligner-option.js'); const { transposeFor } = await import('../src/analysis/transposition.js');
    stub(null);
    const h = page(line(700, 7)); const p = play(Array.from({ length: 700 }, (_, i) => 50 + (i % 12)));
    const { cells } = sizeOfMatch(700, 700, pairingOptions()); expect(cells).toBeLessThan(10e6); expect(cells * 4).toBeGreaterThan(10e6);
    expect(pairSoon(h, p, pairingOptions()).soon).toBe(null);
    expect(workers).toHaveLength(0);
    expect(pairSoon(h, p, { ...pairingOptions(), transpose: transposeFor({ family: 'winds' }) })).toMatchObject({ over: false, pairing: { placed: false } });
    expect(workers).toHaveLength(1);
  });

  it('asks sooner where a refused take is asked a second time: that is half as much work again', async () => {
    const { pairingOptions } = await import('../src/analysis/aligner-option.js');
    stub(null);
    const h = page(line(1200, 7)); const p = play(Array.from({ length: 1200 }, (_, i) => 50 + (i % 12)));
    const { cells } = sizeOfMatch(1200, 1200, pairingOptions()); expect(cells).toBeLessThan(10e6); expect(cells * 1.5).toBeGreaterThan(10e6);
    expect(pairSoon(h, p, pairingOptions('path+scraps')).soon).toBe(null);
    expect(workers).toHaveLength(0);
    expect(pairSoon(h, p, pairingOptions('path+scraps+named'))).toMatchObject({ over: false, pairing: { placed: false } });
    expect(workers).toHaveLength(1);
  });

  it('asks no worker for a small one, or one too long without the option', () => {
    stub(work);
    for (const o of [{ match: 'path', long: true }, { match: 'path', ahead: 1e9 }, { match: 'path', maxCells: 5e4 }, { match: 'path', maxCells: 5e4, ahead: 1e4 }, { match: 'old', ahead: 1 }]) {
      const { pairing, soon } = pairSoon(heads, played, o);
      expect(soon).toBe(null);
      expect(pairing).toEqual(pairNotes(heads, played, o));
    }
    expect(workers).toHaveLength(0);
  });

  it('a piece that fits is paired on the spot where the worker fails, cannot be made, or cannot be asked', async () => {
    const whole = pairNotes(heads, played, fits);
    expect(whole.placed).toBe(true);
    const refuses = class { constructor() { throw new Error('no workers here'); } };
    for (const make of [() => stub((w) => w.onerror({ message: 'out of memory' })), () => stub((w) => w.onmessage({ data: { error: 'x' } })), () => vi.stubGlobal('Worker', refuses)]) {
      make();
      expect(await pairSoon(heads, played, fits).soon).toBe('failed');
      const { pairing, soon, failed } = pairSoon(heads, played, fits);
      expect([soon, failed]).toEqual([null, false]);
      expect(pairing).toEqual(whole);
      soonFile.retryAhead();
    }
  });

  it('a long piece says that it failed, and is asked again when that is wanted', async () => {
    stub((w) => w.onerror({ message: 'out of memory' }));
    expect(await pairSoon(heads, played, long).soon).toBe('failed');
    const { pairing, soon, failed } = pairSoon(heads, played, long);
    expect([soon, failed]).toEqual([null, true]);
    expect(pairing).toEqual(pairNotes(heads, played, { ...long, long: false }));
    expect(workers).toHaveLength(1);
    stub(work); soonFile.retryAhead();
    expect(await pairSoon(heads, played, long).soon).toBe('in');
    expect(pairSoon(heads, played, long)).toMatchObject({ failed: false, pairing: { placed: true } });
  });

  it('gives up on a worker that never begins, or never answers', async () => {
    vi.useFakeTimers();
    for (const [begins, ms] of [[false, 16000], [true, 65000]]) {
      stub(null);
      const { soon } = pairSoon(heads, played, fits); const w = workers.at(-1);
      if (begins) { w.onmessage({ data: { begun: true } }); vi.advanceTimersByTime(30000); expect(w.ended).toBe(undefined); }
      vi.advanceTimersByTime(ms);
      expect(await soon).toBe('failed');
      expect(w.ended).toBe(true);
      soonFile.retryAhead();
    }
  });

  it('is stopped when nobody waits for it any more, says so, and is asked afresh', async () => {
    stub(null);
    const review = pairSoon(heads, played, fits); pairSoon(heads, played, fits, 'reader');
    soonFile.stopAhead('reader'); // the reader is closed: the review still waits
    expect(workers[0].ended).toBe(undefined);
    pairSoon(heads, played, fits, 'reader');
    soonFile.stopAhead(); // a take is being recorded
    expect(await review.soon).toBe('stopped');
    expect(workers[0].ended).toBe(true);
    expect(pairSoon(heads, played, fits).soon).not.toBe(null);
    expect(workers).toHaveLength(2);
  });

  it('stops a question its screen has left for another, and no other screen\'s', async () => {
    stub(null);
    const first = pairSoon(heads, played, fits); pairSoon(heads, played.slice(9), fits, 'reader');
    pairSoon(heads, played.slice(5), fits);
    expect(workers.map((w) => !!w.ended)).toEqual([true, false, false]);
    expect(await first.soon).toBe('stopped');
    pairSoon(heads, played.slice(0, 20), { match: 'path' }); // a small take now
    expect(workers.map((w) => !!w.ended)).toEqual([true, false, true]);
  });
});
