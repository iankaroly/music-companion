// WHOSE NAME A SCANNED NOTE CARRIES decides whether its cents are shown (note-verdict.js NAMES / trustedName): the strip
// reader's names are sure where the reader was sure of the note; a name it was unsure of, a head it did not name and a
// page it did not read (the app's own clef-and-key reading, its fallback) say "name a guess" and are never coloured.
import { describe, it, expect } from 'vitest';
import { scanVerdicts, trustedName, NAMES } from '../src/analysis/note-verdict.js';
import { mergeStrips } from '../src/analysis/strip-merge.js';
import { placeOf } from '../src/analysis/strip-image.js';
import { notesInOrder } from '../src/analysis/scan-read.js';
import { keyFromCount } from '../src/analysis/scan-key.js';
import { headsOf } from '../src/ui/scan-view.js';

const COLOURED = ['good', 'sharp', 'flat'];
const GUESS = 'the name on the page is a guess';
const hz = (m, c = 0) => 440 * 2 ** ((m - 69 + c / 100) / 12);

// one staff of the app's, 1000 x 400 px (as tests/strip-reader.test.js), five heads where the reader will put five notes
const lines = [0, 1, 2, 3, 4].map((k) => Array.from({ length: 17 }, (_, i) => [50 + (900 * i) / 16, 150 + k * 10]));
const staff = (heads, more = {}) => ({ lines: [0, 1, 2, 3, 4].map((k) => new Array(40).fill((150 + k * 10) / 400)), space: 10 / 400, top: 0, bottom: 1, bars: [], clef: 'bass', clefConfidence: 1, heads, ...more });
const tokens = ['clef-F4', 'key-0', 'note-L4_4', 'note-L5_4', 'note-S4_4', 'note-L3_4', 'note-S2_4'];
const at = [2, 5, 20, 34, 48, 62, 76];
const where = (i, place) => { const p = placeOf(lines, at[i], place); return { x: (p.x + 4) / 1000, y: p.y / 400 }; };
const STEPS = [6, 8, 7, 4, 3];
const appPage = () => ({ staves: [staff(STEPS.map((step, k) => ({ ...where(k + 2, step), step, beats: 1 })))], strips: 40, space: 10 / 400, key: keyFromCount(0, 'sharp') });

// a take that plays every printed note 12 cents sharp, one second each, alone and steady
function judge(layout) {
  const heads = headsOf(layout);
  const played = heads.map((h, k) => ({ midi: Number.isFinite(h.midi) ? h.midi : 50, cents: 12, start: 0.5 + k, end: 1.45 + k }));
  const readings = [];
  for (const n of played) for (let t = n.start; t <= n.end; t += 0.01) readings.push({ time: t, frequency: hz(n.midi, n.cents), confidence: 0.95, rms: 0.1 });
  const marks = played.map((note, k) => ({ ...heads[k], headIndex: k, note, index: k, estimated: false }));
  const clicks = played.map((n) => ({ start: n.start, estimated: false }));
  return { heads, v: scanVerdicts({ heads, marks, clicks, played, readings, family: 'strings' }) };
}

describe('scan names: sure where the strip reader is sure, a guess everywhere else', () => {
  it('the strip reader\'s names on its heads, with who named them and how sure it was', () => {
    const read = { lines, tokens, at, sure: [1, 1, 1, 0.97, 1, 0.55, 1], source: 'finder' };
    const notes = notesInOrder(mergeStrips(appPage(), [read], 1000, 400));
    expect(notes.map((n) => n.midi)).toEqual([53, 57, 55, 50, 48]);
    expect(notes.map((n) => n.nameFrom)).toEqual(['strips', 'strips', 'strips', 'strips', 'strips']);
    expect(notes.map((n) => n.nameConfidence)).toEqual([1, 0.97, 1, 0.55, 1]);
    // the same page as the app read it alone: names worked out from clef, key and step
    const own = notesInOrder(appPage());
    expect(own.map((n) => n.midi)).toEqual([53, 57, 55, 50, 48]);   // the same names, by clef and step
    expect(own.map((n) => n.nameFrom)).toEqual(['shapes', 'shapes', 'shapes', 'shapes', 'shapes']);
  });

  it('a note the strip reader named surely is coloured; one it was unsure of is grey "name a guess"', () => {
    const read = { lines, tokens, at, sure: [1, 1, 1, 0.97, 1, 0.55, 1], source: 'finder' };
    const { v } = judge([mergeStrips(appPage(), [read], 1000, 400)]);
    for (const k of [0, 1, 2]) {
      expect(COLOURED).toContain(v.get(k).kind);
      expect(v.get(k).kind).toBe('sharp');
      expect(Math.round(v.get(k).cents)).toBe(12);
    }
    expect(v.get(3).kind).toBe('grey');
    expect(v.get(3).why).toBe(GUESS);
  });

  it('a page the strip reader did not read (its fallback, a stored "shapes" page) is never coloured nor called wrong', () => {
    const { v } = judge([appPage()]);
    for (const k of [0, 1, 2, 3, 4]) {
      expect(v.get(k).kind).toBe('grey');
      expect(v.get(k).why).toBe(GUESS);
    }
    // a wrong note on it is not called wrong either: the page may be what is wrong
    const { heads } = judge([appPage()]);
    const played = heads.map((h, k) => ({ midi: h.midi + 2, cents: 0, start: 0.5 + k, end: 1.45 + k }));
    const marks = played.map((note, k) => ({ ...heads[k], headIndex: k, note, index: k, estimated: false }));
    const w = scanVerdicts({ heads, marks, clicks: played.map((n) => ({ start: n.start, estimated: false })), played, readings: [] });
    expect([...w.values()].map((x) => x.kind)).toEqual(['grey', 'grey', 'grey', 'grey', 'grey']);
  });

  it('a head the strip reader left unnamed on its staff stays "name a guess"', () => {
    const read = { lines, tokens: tokens.slice(0, 6), at, sure: [1, 1, 1, 1, 1, 1], source: 'finder' };
    const page = mergeStrips(appPage(), [read], 1000, 400);
    const { heads, v } = judge([page]);
    const lost = heads.findIndex((h) => !Number.isFinite(h.midi));
    expect(lost).toBeGreaterThanOrEqual(0);
    expect(v.get(lost).why).toBe(GUESS);
  });

  it('the rule, head by head', () => {
    expect(NAMES.stripsSure).toBeGreaterThan(0.5);
    expect(trustedName({ midi: 60, nameFrom: 'strips', nameConfidence: 1 })).toBe(true);
    expect(trustedName({ midi: 60, nameFrom: 'strips', nameConfidence: NAMES.stripsSure - 0.01 })).toBe(false);
    expect(trustedName({ midi: 60, nameFrom: 'strips' })).toBe(true);   // a layout stored with no confidence on it
    expect(trustedName({ midi: 60, nameFrom: 'shapes' })).toBe(false);
    expect(trustedName({ midi: null, nameFrom: 'strips', nameConfidence: 1 })).toBe(false);
    expect(trustedName({ midi: 60 })).toBe(true);                       // handed in by hand: as given
  });
});
