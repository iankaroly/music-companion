// A refused take asked again (scan-match.js `named`, `folded`; wave 10 refusals): the heads nobody printed, and the ear's octave hops.
import { describe, it, expect } from 'vitest';
import { matchTake, onlyNamed, foldHops } from '../src/analysis/scan-match.js';
import { pairNotes } from '../src/ui/scan-view.js';
import { questionOf } from '../src/ui/pair-soon.js';
import { pairingOptions, SCAN_GAP_BY_PAIRING } from '../src/analysis/aligner-option.js';
import { pitchOf } from '../src/analysis/scan-notes.js';
import { NO_KEY } from '../src/analysis/scan-key.js';

const rng = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
function line(n, seed) {
  const r = rng(seed); const out = []; let at = 2;
  for (let i = 0; i < n; i++) { at = Math.max(-5, Math.min(13, at + (r() < 0.5 ? -1 : 1) * (r() < 0.6 ? 1 : r() < 0.7 ? 2 : 4))); out.push(at); }
  return out;
}
const sound = (step) => pitchOf(step, 'treble', NO_KEY).midi;
// a page as the strip reader leaves it: every printed head named, and after each `rests` heads that are not notes, unnamed
const page = (steps, rests = 0) => steps.flatMap((step, i) => {
  const at = { page: 0, staff: Math.floor(i / 20), space: 0.005, y: 0.05 };
  return [{ ...at, x: (i % 20) / 20, step, clef: 'treble', key: null, midi: sound(step), matchMidi: sound(step), named: true },
    ...Array.from({ length: rests }, (_, k) => ({ ...at, x: (i % 20) / 20 + 0.01 * (k + 1), step: 4, clef: null, key: null, midi: null, matchMidi: null, named: false }))];
});
const play = (midis, each = 0.25) => midis.map((midi, i) => ({ midi, start: i * each, end: (i + 0.95) * each, cents: 0 }));
const PLAIN = pairingOptions('path+scraps'); const NAMED = pairingOptions('path+scraps+named'); const BOTH = pairingOptions('path+scraps+named+folded');
const TUNE = line(60, 5); const OTHER = line(60, 4242);

describe('a refused take is asked again on the heads with a name', () => {
  const heads = page(TUNE, 2); const take = play(TUNE.map(sound));
  it('places the right take that rests read as heads had refused, each sound on its own head', () => {
    expect(pairNotes(heads, take, PLAIN).placed).toBe(false);
    const p = pairNotes(heads, take, NAMED);
    expect(p.placed).toBe(true);
    expect(p.marks.map((m) => m.headIndex)).toEqual(TUNE.map((_, i) => 3 * i));
    expect(p.marks.every((m) => heads[m.headIndex].named && m.verdict === 'match')).toBe(true);
    for (const { from, to, midis } of p.passes) { expect(midis).toHaveLength(to - from + 1); midis.forEach((m, k) => expect(m).toBe(heads[from + k].midi)); }
  });
  it('still refuses another piece, and the same one moved by a tone', () => {
    for (const wrong of [play(OTHER.map(sound)), play(TUNE.map((s) => sound(s) + 2)), play(OTHER.map(sound).slice(0, 16))]) for (const o of [NAMED, BOTH]) expect(pairNotes(heads, wrong, o).placed).toBe(false);
  });
  it('answers a take the whole page takes exactly as before', () => {
    const few = page(TUNE).concat(page(OTHER, 1).map((h) => ({ ...h, staff: h.staff + 3 })));
    const was = matchTake(few, take, PLAIN);
    expect(was.accepted).toBe(true);
    expect(matchTake(few, take, NAMED)).toEqual(was); expect(matchTake(few, take, BOTH)).toEqual(was);
  });
  it('leaves the heads of a line with no name alone, and a page read by shapes', () => {
    expect(onlyNamed(heads)).toHaveLength(60);
    const unread = heads.map((h) => (h.staff === 1 ? { ...h, named: false } : h));
    expect(onlyNamed(unread)).toHaveLength(20 + 60 + 20);
    expect(onlyNamed(heads.map(({ named, ...h }) => h))).toBe(null);
    expect(onlyNamed(page(TUNE))).toBe(null); expect(onlyNamed(null)).toBe(null);
  });
  it('the worker is told which heads have a name, and the presses know the choice', () => {
    expect(questionOf(heads, take, NAMED).heads.map((h) => h.named)).toEqual(heads.map((h) => h.named));
    const q = questionOf(heads, take, NAMED); expect(matchTake(q.heads, q.played, q.options)).toEqual(matchTake(heads, take, NAMED));
    for (const id of ['path+scraps+named', 'path+scraps+named+folded']) expect(SCAN_GAP_BY_PAIRING[id]).toBe(SCAN_GAP_BY_PAIRING['path+scraps']);
  });
});

describe("the ear's octave hops", () => {
  // each note heard as itself, its octave and itself again, three times over
  const hop = (midis) => play(midis.flatMap((m) => [m, m + 12, m, m + 12, m, m + 12, m]), 0.1);
  it('a take full of them is placed, on the first sound of each note', () => {
    const heads = page(TUNE.slice(0, 40), 1); const take = hop(TUNE.slice(0, 40).map(sound));
    expect(pairNotes(heads, take, NAMED).placed).toBe(false);
    const p = pairNotes(heads, take, BOTH);
    expect(p.placed).toBe(true);
    expect(p.marks.filter((m) => m.index % 7 === 0 && m.headIndex === (m.index / 7) * 2).length).toBeGreaterThan(36);
    expect(p.marks.every((m) => Number.isFinite(m.note.midi))).toBe(true);
    expect(pairNotes(heads, hop(OTHER.slice(0, 40).map(sound)), BOTH).placed).toBe(false);
  });
  it('folds three or more that touch, into the octave that sounded longer; two, a gap, or a repeated note are left', () => {
    const at = (midi, start, end) => ({ midi, start, end });
    const f = foldHops([at(72, 0, 0.1), at(60, 0.1, 0.5), at(72, 0.5, 0.6), at(64, 0.6, 1)]);
    expect(f.map((n) => n.midi)).toEqual([60, null, null, 64]); expect(f[0]).toMatchObject({ start: 0, end: 0.6 });
    expect(foldHops([at(60, 0, 0.1), at(72, 0.1, 0.2), at(64, 0.2, 0.3)])).toBe(null);
    expect(foldHops([at(60, 0, 0.1), at(72, 0.3, 0.4), at(60, 0.6, 0.7)])).toBe(null);
    expect(foldHops([at(60, 0, 0.1), at(60, 0.1, 0.2), at(60, 0.2, 0.3)])).toBe(null);
    expect(foldHops([at(60, 0, 0.1), at(72, 0.1, 0.2), at(84, 0.2, 0.3)])).toBe(null);
  });
});
