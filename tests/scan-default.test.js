import { describe, it, expect, vi } from 'vitest';
import {
  DEFAULT_SCAN_ALIGNER, SCAN_DEFAULT_BY_READER, readerOfPage, scanDefaultFor, loadScanAligner, saveScanAligner,
  scanClickOptionsForPages,
} from '../src/analysis/aligner-option.js';
import { mergeStrips } from '../src/analysis/strip-merge.js';
import { placeOf } from '../src/analysis/strip-image.js';

// The scanned-page aligner default follows the reader that read the pages (aligner-option.js): the strip reader's pages
// get the path with jumps, the app's own reader's pages the hybrid; a stored choice wins.

// one staff of the app's, 1000 x 400 px, as tests/strip-reader.test.js builds it
const lines = [0, 1, 2, 3, 4].map((k) => Array.from({ length: 17 }, (_, i) => [50 + (900 * i) / 16, 150 + k * 10]));
const staff = (heads) => ({ lines: [0, 1, 2, 3, 4].map((k) => new Array(40).fill((150 + k * 10) / 400)), space: 10 / 400, top: 0, bottom: 1, bars: [], clef: 'treble', clefConfidence: 1, heads });
const tokens = ['clef-F4', 'key-1#', 'note-L4_4', 'note-S1_8', 'note-L3_2'];
const at = [2, 5, 20, 40, 60];
const read = { lines, tokens, at, sure: [1, 1, 1, 1, 1], source: 'finder' };
const where = (i, place) => { const p = placeOf(lines, at[i], place); return { x: (p.x + 4) / 1000, y: p.y / 400 }; };
// a page as the app's own reader leaves it (shapes)
const shapesPage = (n = 3) => ({
  staves: [staff(Array.from({ length: n }, (_, k) => (k === 0 ? { ...where(2, 6), step: 6, beats: 1 } : { x: 0.3 + k * 0.05, y: 0.5, step: 2, beats: 1 })))],
  strips: 40, space: 10 / 400, key: null,
});
// …and as the strip reader hands it back after naming it
const stripsPage = () => mergeStrips(shapesPage(), [read], 1000, 400);
const box = (map = {}) => ({ getItem: (k) => map[k] ?? null, setItem: (k, v) => { map[k] = v; }, removeItem: (k) => { delete map[k]; } });

describe('which reader read a page travels with the page', () => {
  it('a page the strip reader named says strips, also after being stored (structured clone), and one it gave back says shapes', () => {
    const named = stripsPage();
    expect(readerOfPage(named)).toBe('strips');
    expect(readerOfPage(structuredClone(named))).toBe('strips');
    expect(readerOfPage(JSON.parse(JSON.stringify(named)))).toBe('strips');
    // nothing on it read as music: the strip reader hands the app's page back untouched -> shapes named it
    const p = shapesPage();
    const junk = { ...read, sure: [0.5, 0.6, 0.4, 0.7, 0.3] };
    expect(mergeStrips(p, [junk], 1000, 400)).toBe(p);
    expect(readerOfPage(mergeStrips(p, [junk], 1000, 400))).toBe('shapes');
    // the strip reader making the whole page where the app found none
    expect(readerOfPage(mergeStrips(null, [read], 1000, 400))).toBe('strips');
    expect(readerOfPage(shapesPage())).toBe('shapes');
    expect(readerOfPage(null)).toBe(null);
  });
});

describe('the scanned-page aligner default follows the reader', () => {
  it('strips -> jumps, shapes -> hybrid+jumps, nothing known -> hybrid', () => {
    expect(SCAN_DEFAULT_BY_READER).toEqual({ strips: 'jumps', shapes: 'hybrid+jumps' });
    expect(scanDefaultFor([stripsPage(), stripsPage()])).toBe('jumps');
    expect(scanDefaultFor([shapesPage(), shapesPage()])).toBe('hybrid+jumps');
    expect(scanDefaultFor(null)).toBe(DEFAULT_SCAN_ALIGNER);
    expect(scanDefaultFor([])).toBe('hybrid');
    expect(scanDefaultFor([null, null])).toBe('hybrid'); // pages not read yet
    expect(DEFAULT_SCAN_ALIGNER).toBe('hybrid');
  });

  it('a score whose pages were read by both (the strip reader fell back part way) goes by the reader of most heads; a tie is the shapes choice', () => {
    const s = stripsPage(); // 5 heads (the app's 3, the strip reader's additions)
    const heads = (p) => p.staves.reduce((n, st) => n + st.heads.length, 0);
    expect(heads(s)).toBe(5);
    expect(scanDefaultFor([s, shapesPage(4)])).toBe('jumps'); // 5 strips heads to 4
    expect(scanDefaultFor([s, shapesPage(6)])).toBe('hybrid+jumps'); // 5 to 6
    expect(scanDefaultFor([s, shapesPage(5)])).toBe('hybrid+jumps'); // a tie
    expect(scanDefaultFor([s, null, shapesPage(2)])).toBe('jumps'); // a page not read counts for neither
  });

  it('a stored choice wins (old included); unknown or a storage that throws gets the reader default', () => {
    const strips = [stripsPage()];
    const shapes = [shapesPage()];
    const map = {};
    const store = box(map);
    expect(loadScanAligner(store, strips)).toBe('jumps');
    expect(loadScanAligner(store, shapes)).toBe('hybrid+jumps');
    expect(loadScanAligner(null, strips)).toBe('jumps');
    expect(loadScanAligner({ getItem: () => { throw new Error('no storage'); } }, strips)).toBe('jumps');
    expect(loadScanAligner({ getItem: () => { throw new Error('no storage'); } }, shapes)).toBe('hybrid+jumps');
    map['scan-aligner'] = 'old';
    expect(loadScanAligner(store, strips)).toBe('old');
    expect(loadScanAligner(store, shapes)).toBe('old');
    map['scan-aligner'] = 'hybrid';
    expect(loadScanAligner(store, strips)).toBe('hybrid');
    expect(loadScanAligner(store, shapes)).toBe('hybrid'); // a stored 'hybrid' keeps the hybrid alone (wave 6 default flip)
    map['scan-aligner'] = 'jumps+attack';
    expect(loadScanAligner(store, shapes)).toBe('jumps+attack');
    map['scan-aligner'] = 'nonsense';
    expect(loadScanAligner(store, strips)).toBe('jumps');
    expect(loadScanAligner(store, shapes)).toBe('hybrid+jumps');
    // saving something unknown takes the stored choice away, so the pages' reader decides again
    map['scan-aligner'] = 'old';
    expect(saveScanAligner('nonsense', store)).toBe(null);
    expect('scan-aligner' in map).toBe(false);
    expect(loadScanAligner(store, strips)).toBe('jumps');
    expect(saveScanAligner('old', store)).toBe('old');
    expect(loadScanAligner(store, strips)).toBe('old');
  });

  it('the press options a take gets on strip-read pages are the path with jumps listening with the take (the bench p-jumps-hr)', () => {
    const RATE = 16000;
    const recording = { extract: () => new Float32Array(100), duration: 1, sampleRate: RATE };
    const map = {};
    expect(scanClickOptionsForPages(recording, [stripsPage()], box(map))).toMatchObject({ aligner: 'jumps', names: 'heard', audio: { sampleRate: RATE } });
    expect(scanClickOptionsForPages({ ...recording }, [shapesPage()], box(map))).toMatchObject({ aligner: 'hybrid', arbiter: { aligner: 'jumps' } });
    map['scan-aligner'] = 'old';
    expect(scanClickOptionsForPages({ ...recording }, [stripsPage()], box(map))).toBeNull();
    // the default storage is the browser's
    vi.stubGlobal('localStorage', box({}));
    try {
      expect(scanClickOptionsForPages({ ...recording }, [stripsPage()])).toMatchObject({ aligner: 'jumps' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
