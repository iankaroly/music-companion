import { describe, it, expect, vi, afterEach } from 'vitest';
import { decode, lengthOf, notesOf, carryLines, repaired, placeSteps, accidentalsFit } from '../src/analysis/strip-tokens.js';
import { inBands, marksOf, isShapeError, FINDER_BAND, FINDER_MARGIN, straighten, refine, traceStaves, resize, placeOf, staffPath, openingStroke, signatureMarks, HEIGHT, WIDTH, PX, LONG, SIDE, MARGIN } from '../src/analysis/strip-image.js';
import { pairAlong, mergeStrips, isMusic, openingsHold, signatureSays, signatureLonger, SIG_TUNE } from '../src/analysis/strip-merge.js';
import { loadReader, saveReader } from '../src/analysis/reader-option.js';
import { loadClefKey, saveClefKey } from '../src/analysis/clefkey-option.js';
import { notesInOrder } from '../src/analysis/scan-read.js';
import { headsOf } from '../src/ui/scan-view.js';

const midi = (tokens, start) => notesOf(tokens, start).notes.map((n) => n.midi);
const box = (map = {}) => ({ getItem: (k) => map[k] ?? null, setItem: (k, v) => { map[k] = v; } });

describe('the option', () => {
  it('can be chosen, and a choice is kept', () => {
    const s = box(); saveReader('strips:app', s);
    expect(loadReader(s)).toBe('strips:app');
    saveReader('shapes', s);
    expect(loadReader(s)).toBe('shapes');
  });
});

describe('tokens', () => {
  it('drops repeats and blanks, and keeps the step it was surest at', () => {
    const steps = [[9, 0, 0], [0, 5, 0], [0, 9, 0], [9, 0, 0], [0, 9, 0], [0, 0, 9]];
    const d = decode(Float32Array.from(steps.flat()), 6, 3);
    expect(d.tokens).toEqual([1, 1, 2]);
    expect(d.at).toEqual([2, 4, 5]);
    expect(d.sure.every((s) => s > 0.9)).toBe(true);
  });
  it('reads lengths', () => {
    expect(lengthOf('4')).toBe(1);
    expect(lengthOf('8.')).toBe(0.75);
    expect(lengthOf('4..')).toBe(1.75);
    expect(lengthOf('8:3')).toBeCloseTo(1 / 3);
    expect(lengthOf('16:6')).toBeCloseTo(1 / 6);
    expect(lengthOf('8:2/3')).toBe(0.75);
    expect(lengthOf('x')).toBe(null);
  });
  it('names places under each clef', () => {
    expect(placeSteps('L1')).toBe(0); expect(placeSteps('S0')).toBe(-1); expect(placeSteps('L-1')).toBe(-4);
    expect(midi(['note-L1_4'], { clef: 'clef-G2' })).toEqual([64]);
    expect(midi(['note-L1_4'], { clef: 'clef-F4' })).toEqual([43]);
    expect(midi(['note-L3_4'], { clef: 'clef-C3' })).toEqual([60]);
    expect(midi(['note-L4_4'], { clef: 'clef-C4' })).toEqual([60]);
    expect(midi(['note-L1_4'], { clef: 'clef-G2_8vb' })).toEqual([52]);
  });
  it('names nothing without a clef', () => {
    expect(midi(['note-L1_4'], { clef: null, key: 'key-2#' })).toEqual([null]);
  });
  it('applies the key, the accidental for its bar only, and a tie over the barline', () => {
    const start = { clef: 'clef-G2', key: 'key-1#' };
    expect(midi(['note-S1_4', 'acc-n', 'note-S1_4', 'note-S1_4', 'barline', 'note-S1_4'], start)).toEqual([66, 65, 65, 66]);
    expect(midi(['acc-b', 'note-L3_4', 'tie', 'barline', 'note-L3_4', 'note-L3_4'], start)).toEqual([70, 70, 70]);
    expect(midi(['acc-#', 'note-L3_4', 'barline', 'note-L3_4'], start)).toEqual([72, 71]);
    // an octave away is another note
    expect(midi(['acc-b', 'note-S1_4', 'note-L5_4'], { clef: 'clef-G2' })).toEqual([64, 77]);
  });
  it('changes clef along the line, and lists a chord from the bottom', () => {
    expect(midi(['note-L1_4', 'clef-F4', 'note-L1_4'], { clef: 'clef-G2' })).toEqual([64, 43]);
    const { notes } = notesOf(['note-L5_4', 'chord', 'note-L3_4', 'chord', 'note-L1_4', 'note-L2_4'], { clef: 'clef-G2' });
    expect(notes.map((n) => n.midi)).toEqual([64, 71, 77, 67]);
    expect(notes.map((n) => n.chord)).toEqual([0, 0, 0, 1]);
  });
});

describe('a line with no clef or key of its own', () => {
  const line = (...opens) => [...opens, 'note-L1_4', 'barline'];
  it('takes the clef the line before ended in', () => {
    const got = carryLines([line('clef-F4', 'key-2b'), ['note-L2_4', 'clef-C4', 'note-L2_4'], line()]);
    expect(got[1]).toMatchObject({ clef: 'clef-F4', key: 'key-2b', from: ['clef', 'key'] });
    expect(got[2].clef).toBe('clef-C4');
  });
  it('on the first line takes the next one’s', () => {
    expect(carryLines([line(), line('clef-C3', 'key-1#')])[0]).toMatchObject({ clef: 'clef-C3', key: 'key-1#' });
  });
  it('takes a key only where both neighbours print it: a change to C major is not a missed signature', () => {
    expect(carryLines([line('clef-G2', 'key-3b'), line('clef-G2'), line('clef-G2', 'key-3b')])[1].key).toBe('key-3b');
    expect(carryLines([line('clef-G2', 'key-3b'), line('clef-G2'), line('clef-G2')])[1].key).toBe('key-0');
  });
  it('names nothing on a page where no line has a clef', () => {
    expect(carryLines([line(), line()])[0].clef).toBe(null);
  });
});

describe('the measure check', () => {
  it('makes a triplet of three plain eighths where the measure is too long by exactly that', () => {
    const tokens = ['clef-G2', 'time-2/4', 'note-L1_8', 'note-L1_8', 'note-L1_8', 'note-L1_4', 'barline'];
    const sure = tokens.map(() => 0.9);
    expect(repaired([{ tokens, sure }])[0].slice(2, 5)).toEqual(['note-L1_8:3', 'note-L1_8:3', 'note-L1_8:3']);
  });
  it('leaves a measure alone when two repairs cost the same', () => {
    const tokens = ['time-2/4', 'note-L1_8', 'note-L1_8', 'note-L1_8', 'note-L1_8', 'note-L1_8', 'barline'];
    expect(repaired([{ tokens, sure: tokens.map(() => 0.9) }])[0]).toEqual(tokens);
  });
});

// a grey page with one staff on it, `tilt` px down per px across
function drawn({ w = 900, h = 300, y0 = 120, space = 12, tilt = 0.02, x0 = 60, x1 = 840 } = {}) {
  const data = new Uint8Array(w * h).fill(230);
  for (let x = x0; x < x1; x++) for (let k = 0; k < 5; k++) for (let t = -1; t <= 0; t++) {
    const y = Math.round(y0 + k * space + tilt * x) + t;
    data[y * w + x] = 40;
  }
  const lines = [0, 1, 2, 3, 4].map((k) => Array.from({ length: 17 }, (_, i) => { const x = x0 + ((x1 - x0) * i) / 16; return [x, y0 - 0.5 + k * space + tilt * x]; }));
  return { photo: { data, w, h }, lines };
}
// the five darkest rows of a line picture, averaged over the middle of it
const rows = ({ data, columns }) => {
  const ink = Array.from({ length: HEIGHT }, (_, r) => { let s = 0; for (let x = 60; x < columns - 60; x++) s += 255 - data[r * WIDTH + x]; return s; });
  return [-2, -1, 0, 1, 2].map((k) => { const c = Math.round(HEIGHT / 2 - 0.5 + k * PX); let best = c; for (let r = c - 4; r <= c + 4; r++) if (ink[r] > ink[best]) best = r; return best - (HEIGHT / 2 - 0.5 + k * PX); });
};

describe('the line picture', () => {
  it('lays a tilted staff level, in the middle, at 160/14 px to a space', () => {
    const { photo, lines } = drawn();
    const pic = straighten(photo, lines);
    for (const off of rows(pic)) expect(Math.abs(off)).toBeLessThan(1.2);
    expect(Math.abs(pic.columns - Math.round((staffPath(lines).along[16] + 4) * PX))).toBe(0);
  });
  it('is moved to where the staff really is', () => {
    const { photo, lines } = drawn();
    const wrong = lines.map((l) => l.map(([x, y]) => [x, y + 5])); // 0.4 of a space out
    const back = refine(photo, wrong);
    const off = back[2].map((p, i) => Math.abs(p[1] - lines[2][i][1]));
    expect(Math.max(...off)).toBeLessThan(1.2);
  });
  it('squeezes a line too long for it, and still knows where each step is', () => {
    const lines = [0, 1, 2, 3, 4].map((k) => [[0, 100 + k * 5], [1000, 100 + k * 5]]); // 200 spaces long
    const p = placeOf(lines, 100, 4);
    expect(p.y).toBeCloseTo(110);
    expect(p.x).toBeGreaterThan(480); expect(p.x).toBeLessThan(520);
  });
  it('shrinks by area', () => {
    expect([...resize({ data: Uint8Array.from([0, 100, 200, 100]), w: 4, h: 1 }, 2, 1).data]).toEqual([50, 150]);
  });
  it('traces the staves the finder marks, and drops a short scrap', () => {
    const out = new Float32Array(3 * LONG * SIDE).fill(-9);
    const size = LONG * SIDE;
    const put = (y, x0, x1) => {
      for (let x = x0; x < x1; x++) for (let d = -12; d <= 12; d++) {
        const i = (y + d) * SIDE + x;
        out[i] = 5; out[size + i] = 4 - d * d; out[2 * size + i] = Math.log(6);
      }
    };
    put(200, 60, 700); put(500, 60, 100);
    const staves = traceStaves(out, 0.5);
    expect(staves).toHaveLength(1);
    expect(staves[0][2][8][1]).toBeCloseTo(400, 0);
    expect(staves[0][4][8][1] - staves[0][0][8][1]).toBeCloseTo(48, 0);
  });
});

describe('names onto heads', () => {
  const note = (x, y, chord) => ({ x, y, chord });
  it('leaves a head nobody names alone and does not slide over a head that was missed', () => {
    const notes = [note(100, 50, 0), note(140, 55, 1), note(180, 60, 2), note(220, 50, 3)];
    const heads = [{ x: 104, y: 50 }, { x: 120, y: 80 }, { x: 184, y: 60 }, { x: 224, y: 50 }]; // the 2nd note missed, one extra
    expect(pairAlong(notes, heads, 10).head).toEqual([0, -1, 2, 3]);
  });
  it('pairs a chord from the bottom though its notes are written one after another', () => {
    const notes = [note(100, 70, 0), note(108, 60, 0), note(116, 50, 0), note(150, 60, 1)];
    const heads = [{ x: 103, y: 50 }, { x: 105, y: 60 }, { x: 104, y: 70 }, { x: 154, y: 60 }];
    expect(pairAlong(notes, heads, 10).head).toEqual([2, 1, 0, 3]);
  });

  it('pairs a wide chord, whose marks are written out around its heads', () => {
    const notes = [note(78, 70, 0), note(100, 60, 0), note(122, 50, 0), note(200, 60, 1)];
    const heads = [{ x: 101, y: 50 }, { x: 100, y: 60 }, { x: 102, y: 70 }, { x: 204, y: 60 }];
    expect(pairAlong(notes, heads, 10).head).toEqual([2, 1, 0, 3]);
  });
  it('takes the head a note stands on where the order of the heads is not the order of the notes', () => {
    // two voices in one column: the upper head stands a little to the left, so the pairing in order can keep only one
    const notes = [note(100, 70, 0), note(100, 50, 0), note(150, 60, 1)];
    const heads = [{ x: 98, y: 50 }, { x: 106, y: 70 }, { x: 154, y: 60 }];
    expect(pairAlong(notes, heads, 10).head).toEqual([1, 0, 2]);
    // but a head further off than that (an accidental's circle) is not taken
    expect(pairAlong([note(100, 50, 0), note(150, 60, 1)], [{ x: 81, y: 50 }, { x: 154, y: 60 }], 10).head).toEqual([-1, 1]);
  });

  // one staff of the app's, 1000 x 400 px, its heads put where the reader will say they are
  const lines = [0, 1, 2, 3, 4].map((k) => Array.from({ length: 17 }, (_, i) => [50 + (900 * i) / 16, 150 + k * 10]));
  const staff = (heads) => ({ lines: [0, 1, 2, 3, 4].map((k) => new Array(40).fill((150 + k * 10) / 400)), space: 10 / 400, top: 0, bottom: 1, bars: [], clef: 'treble', clefConfidence: 1, heads });
  const tokens = ['clef-F4', 'key-1#', 'note-L4_4', 'note-S1_8', 'note-L3_2'];
  const at = [2, 5, 20, 40, 60];
  const read = { lines, tokens, at, sure: [1, 1, 1, 1, 1], source: 'finder' };
  const where = (i, place) => { const p = placeOf(lines, at[i], place); return { x: (p.x + 4) / 1000, y: p.y / 400 }; };
  const page = () => ({ staves: [staff([{ ...where(2, 6), step: 6, beats: 1 }, { x: 0.45, y: 0.5, step: 2, beats: 1 }, { ...where(4, 4), step: 4, beats: 1 }])], strips: 40, space: 10 / 400, key: null });

  it('puts the reader’s pitch and length on the app’s head, adds the note it missed, and leaves the stranger unnamed', () => {
    const before = page();
    const merged = mergeStrips(before, [read], 1000, 400);
    const notes = notesInOrder(merged);
    // F sharp 3 (the key’s), A2 (added where the reader saw it), nothing, D3
    expect(notes.map((n) => n.midi)).toEqual([54, 45, null, 50]);
    expect(notes.map((n) => n.beats)).toEqual([1, 0.5, 1, 2]);
    expect(notes.map((n) => n.via)).toEqual(['shape', 'strip', 'shape', 'shape']);
    // the app’s place is kept to the pixel
    expect(notes[0].x).toBe(before.staves[0].heads[0].x);
    expect(merged.names).toMatchObject({ notes: 3, paired: 2, added: 1, unnamed: 1 });
    // an unnamed head is not given a clef-only pitch to match on either
    const heads = headsOf([merged]);
    expect(heads.map((h) => h.matchMidi)).toEqual([54, 45, null, 50]);
    // and the reading handed in was not written on
    expect(before.staves[0].named).toBe(undefined);
    expect(before.staves[0].heads[0].midi).toBe(undefined);
  });
  it('makes a staff where the app lost one, and the whole page where it found none', () => {
    const merged = mergeStrips(null, [read], 1000, 400);
    expect(merged.staves).toHaveLength(1);
    expect(notesInOrder(merged).map((n) => n.midi)).toEqual([54, 45, 50]);
    expect(merged.staves[0].lines[4][20]).toBeCloseTo(190 / 400);
    expect(merged.staves[0].space).toBeCloseTo(10 / 400);
  });
  it('gives the page back untouched where nothing on it reads as music', () => {
    const p = page();
    const junk = { ...read, sure: [0.5, 0.6, 0.4, 0.7, 0.3] };
    expect(isMusic(junk)).toBe(false);
    expect(mergeStrips(p, [junk], 1000, 400)).toBe(p);
  });
  it('takes the names off a staff it could make nothing of, on a page where it read another', () => {
    const p = page();
    p.staves.push({ ...staff([{ x: 0.3, y: 0.9, step: 1, beats: 1 }]), lines: [0, 1, 2, 3, 4].map((k) => new Array(40).fill((330 + k * 10) / 400)) });
    expect(notesInOrder(mergeStrips(p, [read], 1000, 400)).filter((n) => n.staff === 1).map((n) => n.midi)).toEqual([null]);
  });
  it('does not believe the clef of a line that starts at the edge of the page', () => {
    const cut = lines.map((l) => l.map(([x, y]) => [x - 47, y]));
    const below = { ...read, lines: cut.map((l) => l.map(([x, y]) => [x, y + 150])), tokens: ['clef-C3', 'key-3b', ...tokens.slice(2)] };
    const notes = notesInOrder(mergeStrips(null, [read, below], 1000, 400, { clefkey: 'old' }));
    expect(notes.map((n) => n.midi)).toEqual([54, 45, 50, 54, 45, 50]);
    // its key, further in than any cut, is believed now (keepKeys): three flats, not the line above's sharp
    expect(notesInOrder(mergeStrips(null, [read, below], 1000, 400)).map((n) => n.midi)).toEqual([54, 45, 50, 53, 44, 50]);
    // and where nothing else on the page says, it is not named at all
    expect(notesInOrder(mergeStrips(null, [below], 1000, 400)).map((n) => n.midi)).toEqual([null, null, null]);
    // which used to hand the page back to the app's own reader ('old'); now its heads stay, unnamed (wipe)
    const p = page();
    expect(mergeStrips(p, [below], 1000, 400, { clefkey: 'old' })).toBe(p);
    expect(notesInOrder(mergeStrips(p, [below], 1000, 400)).map((n) => n.midi)).toEqual([null, null, null]);
  });

  // three systems of a page cropped tight on the left
  const tight = (opens, { sure, end = [] } = {}) => [0, 120, 240].map((down, i) => {
    const tail = end[i] ?? [];
    return {
      lines: lines.map((l) => l.map(([x, y]) => [x - 47, y + down])), source: 'finder',
      tokens: [...opens[i], 'note-L3_4', 'note-S3_4', ...tail], at: [...opens[i].map((_, k) => 2 + k), 13, 23, ...tail.map(() => 60)], sure: [...opens[i].map(() => sure?.[i] ?? 1), 1, 1, ...tail.map(() => 1)],
    };
  });
  const bass = ['clef-F4', 'key-1#'];
  const all = (read) => openingsHold(read, read.map(() => true));
  const names = (read) => notesInOrder(mergeStrips(null, read, 1000, 600)).map((n) => n.midi);
  it('believes the clefs of a page cropped tight, where every line has one and the lines bear each other out', () => {
    expect(all(tight([bass, bass, bass]))).toBe(true);
    expect(names(tight([bass, bass, bass]))).toEqual([50, 52, 50, 52, 50, 52]);
    // nor is a change of clef or key a disagreement where the line before ends in it
    expect(names(tight([bass, bass, ['clef-C4', 'key-1#']], { end: [[], ['clef-C4']] }))).toEqual([50, 52, 50, 52, 57, 59]);
    expect(names(tight([bass, bass, ['clef-F4', 'key-3b']], { end: [[], ['key-3b']] }))).toEqual([50, 52, 50, 52, 50, 51]);
    // a part in C has no key on any line
    expect(all(tight([['clef-C3'], ['clef-C3'], ['clef-C3']]))).toBe(true);
    // and a piece of a line, traced from its middle, is no witness against it
    const piece = tight([bass, [], bass]);
    piece[1].lines = piece[1].lines.map((l) => l.map(([x, y]) => [x + 400, y]));
    expect(openingsHold(piece, [true, false, true])).toBe(true);
  });
  it('and not where a line has none, is in doubt, or opens in a clef or key nothing above it says', () => {
    const same = [bass, bass, bass];
    for (const read of [tight([bass, [], bass]), tight(same, { sure: [1, 0.7, 1] }), tight([bass, ['clef-F4', 'key-3b'], bass]), tight([bass, ['clef-C3', 'key-1#'], bass]), tight(same).slice(0, 1)]) {
      expect(all(read)).toBe(false);
      expect(names(read).every((m) => m === null)).toBe(true);
    }
    // a whole line further in says the clef the cut ones were misread against: they take its, not their own
    const whole = tight([['clef-C3', 'key-1#'], bass, bass]);
    whole[0].lines = whole[0].lines.map((l) => l.map(([x, y]) => [x + 60, y]));
    expect(openingsHold(whole, [false, true, true])).toBe(false);
    expect(names(whole)).toEqual([60, 62, 60, 62, 60, 62]);
  });
  it('does not believe a page cut evenly through its clefs that reads as tenor on every line, with nothing further in', () => {
    const tenor = ['clef-C4', 'key-2#'];
    expect(all(tight([tenor, tenor, tenor]))).toBe(false);
    expect(names(tight([tenor, tenor, tenor])).every((m) => m === null)).toBe(true);
    // a whole line further in that opens in it too says the part is in tenor clef
    const whole = tight([tenor, tenor, tenor]);
    whole[0].lines = whole[0].lines.map((l) => l.map(([x, y]) => [x + 60, y]));
    expect(openingsHold(whole, [false, true, true])).toBe(true);
    // and a tenor clef among other clefs at the edge is not the cut's
    expect(all(tight([bass, bass, ['clef-C4', 'key-1#']], { end: [[], ['clef-C4']] }))).toBe(true);
  });
  it('believes a part really in tenor clef, cropped tight, where the clef’s bar stands at the opening of most lines', () => {
    // MEASURED: a LilyPond tenor clef's bar runs -1.05 to +3.06 spaces from the middle; a cut treble clef read as tenor
    // leaves at most a sharp (-0.7 to +2.2) or the clef's remains
    const tenor = ['clef-C4', 'key-2#'];
    const bar = { bottom: -1.05, top: 3.06 }; const sharp = { bottom: -0.7, top: 2.19 };
    const read = (strokes) => tight([tenor, tenor, tenor]).map((l, i) => ({ ...l, stroke: strokes[i] }));
    expect(all(read([bar, bar, bar]))).toBe(true);
    expect(names(read([bar, bar, bar]))).toEqual([57, 59, 57, 59, 57, 59]);
    expect(all(read([bar, bar, sharp]))).toBe(true);
    // not where the bar is on half the lines or fewer, nor where it is a barline (up to the top line only), nor unmeasured
    expect(all(read([bar, sharp, null]))).toBe(false);
    expect(all(read([{ bottom: -2, top: 2 }, { bottom: -2, top: 2 }, { bottom: -2, top: 2 }]))).toBe(false);
    expect(all(read([undefined, undefined, undefined]))).toBe(false);
    // and the bar says tenor, not anything else: a page read as treble on every line is judged as before
    expect(all(tight([['clef-G2'], ['clef-G2'], ['clef-G2']]).map((l) => ({ ...l, stroke: bar })))).toBe(true);
  });
  it('does not believe openings that the page’s accidentals contradict', () => {
    // in a key of one sharp, a sharp printed on F changes nothing: twice, and nothing earlier explains it
    const idle = tight([bass, bass, bass], { end: [['acc-#', 'note-L4_4'], ['acc-#', 'note-L4_4'], []] });
    expect(all(idle)).toBe(false);
    // a natural on F changes it, and the sharp after it in the next bar is a courtesy
    const fits = tight([bass, bass, bass], { end: [['acc-n', 'note-L4_4', 'barline', 'acc-#', 'note-L4_4'], ['acc-#', 'note-S3_4'], []] });
    expect(all(fits)).toBe(true);
    expect(accidentalsFit(fits.map((l) => ({ tokens: l.tokens, clef: 'clef-F4', key: 'key-1#' })))).toEqual({ need: 2, idle: 0, polite: 1 });
  });
  it('takes no veto from a scrap of words the finder traced as a staff', () => {
    // MEASURED case: "mf leggiero" under a staff, 160 px of a 2200 px page, read surely as `clef-C3 key-3b`
    const scrap = { lines: [0, 1, 2, 3, 4].map((k) => Array.from({ length: 17 }, (_, i) => [300 + (80 * i) / 16, 210 + k * 6])), source: 'finder', tokens: ['clef-C3', 'key-3b', 'rest-4', 'note-L3_1'], at: [2, 3, 6, 9], sure: [0.97, 0.94, 0.97, 0.6] };
    const read = tight([bass, bass, bass]);
    const page = [read[0], scrap, read[1], read[2]];
    expect(isMusic(scrap)).toBe(true);
    expect(openingsHold(page, [true, false, true, true])).toBe(true);
    expect(names(page).filter((m) => m !== 60)).toEqual([50, 52, 50, 52, 50, 52]);
    // a whole line further in that says another clef still does (above), and so does the same words made long
    const long = { ...scrap, lines: scrap.lines.map((l) => l.map(([x, y], i) => [100 + (800 * i) / 16, y])) };
    expect(openingsHold([read[0], long, read[1], read[2]], [true, false, true, true])).toBe(false);
  });
  it('takes a line that starts just past the first column the finder looks in as whole', () => {
    // at the edge is up to 1.5 of the finder's columns (6 px of its 768 across = 7.8 px of this 1000 px page); a line
    // starting at 12 px is further in, its clef read whole and believed alone. Doubling CUT would wipe it.
    const near = { ...read, lines: lines.map((l) => l.map(([x, y]) => [x - 38, y])) };
    expect(notesInOrder(mergeStrips(null, [near], 1000, 400)).map((n) => n.midi)).toEqual([54, 45, 50]);
    const at = { ...read, lines: lines.map((l) => l.map(([x, y]) => [x - 44, y])) };
    expect(notesInOrder(mergeStrips(null, [at], 1000, 400)).map((n) => n.midi)).toEqual([null, null, null]);
  });
  it('takes a head the app gave to the staff above', () => {
    const p = page();
    const far = where(3, 1);
    p.staves.unshift({ ...staff([{ x: far.x, y: far.y, step: -9, beats: 1 }]), lines: [0, 1, 2, 3, 4].map((k) => new Array(40).fill((60 + k * 10) / 400)) });
    const merged = mergeStrips(p, [read], 1000, 400);
    expect(merged.names).toMatchObject({ paired: 3, added: 0, moved: 1 });
    expect(merged.staves[0].heads).toHaveLength(0);
  });
});

describe('the worker’s handle', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });
  const sheet = { width: 2, height: 2, getContext: () => ({ getImageData: () => ({ data: new Uint8Array(16) }) }) };
  it('gives the app’s page back when the worker goes quiet, and waits while it speaks', async () => {
    vi.useFakeTimers();
    const made = [];
    vi.stubGlobal('location', { href: 'http://localhost/' });
    vi.stubGlobal('Worker', class { constructor() { made.push(this); } postMessage(m) { this.job = m; } terminate() { this.dead = true; } });
    const { nameStrips, stripsWanted } = await import('../src/ui/strip-reader.js');
    vi.stubGlobal('localStorage', box({ 'page-reader': 'strips' }));
    expect(stripsWanted()).not.toBe(null);
    const page = { staves: [] };
    let got = 'waiting';
    nameStrips(page, sheet, { staves: 'both' }).then((p) => { got = p; });
    await vi.advanceTimersByTimeAsync(100000);
    made[0].onmessage({ data: { id: made[0].job.id, busy: true } });
    await vi.advanceTimersByTimeAsync(100000);
    expect(got).toBe('waiting');
    await vi.advanceTimersByTimeAsync(30000);
    expect(got).toBe(page);
    expect(made[0].dead).toBe(true);
    // and it is not asked again this session
    expect(stripsWanted()).toBe(null);
  });
});

describe('the tallest stroke at a line’s opening', () => {
  // a level picture as straighten makes it: white paper, five staff lines one space apart about the middle row
  const picture = () => {
    const data = new Uint8Array(HEIGHT * WIDTH).fill(250);
    for (let k = -2; k <= 2; k++) data.fill(20, Math.round(HEIGHT / 2 - k * PX) * WIDTH, Math.round(HEIGHT / 2 - k * PX) * WIDTH + WIDTH);
    return data;
  };
  const stroke = (data, from, to, at) => { // from..to in spaces above the middle, `at` spaces past the staff's start
    const c = Math.round((MARGIN + at) * PX);
    for (let r = Math.round(HEIGHT / 2 - to * PX); r < Math.round(HEIGHT / 2 - from * PX); r++) { data[r * WIDTH + c] = 10; data[r * WIDTH + c + 1] = 10; }
  };
  it('finds a tenor clef’s bar, from the second line to a space above the top', () => {
    const data = picture(); stroke(data, -1, 3, 0.3);
    const s = openingStroke(data);
    expect(s.bottom).toBeCloseTo(-1, 0); expect(s.top).toBeCloseTo(3, 0);
  });
  it('reads a sharp as a sharp, and looks no further than two spaces past the start', () => {
    const data = picture(); stroke(data, -0.7, 2.2, 0.3); stroke(data, -1, 3, 2.5);
    const s = openingStroke(data);
    expect(s.top - s.bottom).toBeLessThan(3);
    const lines = openingStroke(picture()); // staff lines alone are no stroke: each is a pixel or two tall
    expect(lines.top - lines.bottom).toBeLessThan(0.2);
    expect(openingStroke(new Uint8Array(HEIGHT * WIDTH).fill(250))).toBe(null); // nor is blank paper
  });
});

describe('the default reader and its fallback', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

  it('is the strip reader unless someone chose otherwise, and a stored shapes stays shapes', async () => {
    const { DEFAULT_READER } = await import('../src/analysis/reader-option.js');
    expect(DEFAULT_READER).toBe('strips');
    expect(loadReader(box())).toBe('strips');
    expect(loadReader(box({ 'page-reader': 'nonsense' }))).toBe('strips');
    expect(loadReader(box({ 'page-reader': 'shapes' }))).toBe('shapes');
    expect(loadReader({ getItem() { throw new Error('private'); } })).toBe('strips');
    const s = box(); saveReader('shapes', s);
    expect(loadReader(s)).toBe('shapes');
    expect(loadReader(box({ 'page-reader': 'strips:app' }))).toBe('strips:app');
  });

  // a canvas and a page stand-in: nameStrips only reads pixels through getImageData and hands the page back on failure
  const sheet = { width: 8, height: 8, getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray(8 * 8 * 4) }) }) };
  const page = { staves: [], strips: null, tag: 'the app read this' };
  const worker = (behaviour) => class {
    constructor() { this.terminate = vi.fn(); setTimeout(() => behaviour?.(this), 0); }
    postMessage(m) { this.onmessage?.({ data: { id: m.id, ...this.answer?.(m) } }); }
  };
  const fresh = async (storage = box(), nav = {}) => {
    vi.resetModules();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('navigator', nav);
    vi.stubGlobal('location', { href: 'http://localhost/' });
    return import('../src/ui/strip-reader.js');
  };

  it('gives the page back as the app read it when a model file is missing, and stops asking for the session', async () => {
    const sr = await fresh();
    let asked = 0;
    vi.stubGlobal('Worker', class {
      constructor() { this.terminate = vi.fn(); }
      postMessage(m) { asked++; setTimeout(() => this.onmessage({ data: { id: m.id, error: 'no reader.onnx' } }), 0); }
    });
    const wanted = sr.stripsWanted();
    expect(wanted).toEqual({ staves: 'both' });
    expect(await sr.nameStrips(page, sheet, wanted)).toBe(page);
    expect(sr.stripsState()).toEqual({ state: 'fallback', why: 'no reader.onnx' });
    expect(sr.stripsWanted()).toBe(null);
    expect(asked).toBe(1);
  });

  it('a failed fetch (offline first open) falls back now and tries again after the wait', async () => {
    const sr = await fresh();
    vi.stubGlobal('Worker', class {
      constructor() { this.terminate = vi.fn(); }
      postMessage(m) { setTimeout(() => this.onmessage({ data: { id: m.id, error: 'Failed to fetch' } }), 0); }
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await sr.nameStrips(page, sheet, sr.stripsWanted())).toBe(page);
    expect(sr.stripsWanted()).toBe(null);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60 * 1000);
    expect(sr.stripsWanted()).toEqual({ staves: 'both' });
    vi.restoreAllMocks();
  });

  it('a worker that runs out of memory, or cannot start, falls back for the session', async () => {
    let sr = await fresh();
    vi.stubGlobal('Worker', class {
      constructor() { this.terminate = vi.fn(); }
      postMessage(m) { setTimeout(() => this.onmessage({ data: { id: m.id, error: 'RangeError: WebAssembly.Memory(): could not allocate memory' } }), 0); }
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await sr.nameStrips(page, sheet, sr.stripsWanted())).toBe(page);
    expect(sr.stripsState().state).toBe('fallback');
    expect(sr.stripsWanted()).toBe(null);
    sr = await fresh();
    vi.stubGlobal('Worker', class { constructor() { throw new Error('no workers here'); } });
    expect(await sr.nameStrips(page, sheet, sr.stripsWanted())).toBe(page);
    expect(sr.stripsState()).toEqual({ state: 'fallback', why: 'no worker' });
    vi.restoreAllMocks();
  });

  it('does not even start the worker on a small phone, and shapes chosen means off', async () => {
    let sr = await fresh(box(), { deviceMemory: 1 });
    const made = vi.fn();
    vi.stubGlobal('Worker', class { constructor() { made(); } });
    expect(sr.lowMemory()).toBe(true);
    expect(sr.stripsState()).toEqual({ state: 'fallback', why: 'low memory' });
    expect(sr.stripsWanted()).toBe(null);
    expect(await sr.nameStrips(page, sheet, { staves: 'both' })).toBe(page);
    expect(made).not.toHaveBeenCalled();
    expect(sr.lowMemory({ deviceMemory: 4 })).toBe(false);
    expect(sr.lowMemory({})).toBe(false); // iOS says nothing
    sr = await fresh(box({ 'page-reader': 'shapes' }));
    expect(sr.stripsState()).toEqual({ state: 'off' });
    expect(sr.stripsWanted()).toBe(null);
  });

  it('with the model answering, the names come through (the worker path is not broken by the fallback code)', async () => {
    const sr = await fresh();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const asked = [];
    vi.stubGlobal('Worker', class {
      constructor() { this.terminate = vi.fn(); }
      postMessage(m) { asked.push(m); setTimeout(() => this.onmessage({ data: { id: m.id, ...(m.stage === 'find' ? { found: [], ms: 1 } : { lines: [], ms: 7 }) } }), 0); }
    });
    const out = await sr.nameStrips(page, sheet, sr.stripsWanted());
    expect(sr.stripsState().state).toBe('on');
    expect(warn).not.toHaveBeenCalled(); // no failure was swallowed on the way
    // the finder then the reader were asked, each with the page's picture, and the reader got what the finder found
    expect(asked.map((m) => m.stage)).toEqual(['find', 'read']);
    expect(asked[0].photo).toMatchObject({ w: 8, h: 8 });
    expect(asked[1]).toMatchObject({ staves: 'both', page, found: [] });
    // no line came back, so the merge hands the app's own page back, whole
    expect(out).toBe(page);
    expect(out.tag).toBe('the app read this');
    warn.mockRestore();
  });

  it('two pages started at once are read one after the other: the first one finishing does not take the workers from the second', async () => {
    vi.useFakeTimers();
    const sr = await fresh();
    const made = [];
    vi.stubGlobal('Worker', class {
      constructor() { this.terminate = vi.fn(); made.push(this); }
      postMessage(m) {
        // a worker that was put down answers nothing
        setTimeout(() => { if (!this.terminate.mock.calls.length) this.onmessage({ data: { id: m.id, ...(m.stage === 'find' ? { found: [], ms: 1 } : { lines: [], ms: 1 }) } }); }, 500);
      }
    });
    const wanted = sr.stripsWanted();
    let a = 'waiting'; let b = 'waiting';
    sr.nameStrips({ staves: [], tag: 'A' }, sheet, wanted).then((p) => { a = p; });
    await vi.advanceTimersByTimeAsync(5);
    sr.nameStrips({ staves: [], tag: 'B' }, sheet, wanted).then((p) => { b = p; });
    await vi.advanceTimersByTimeAsync(5000);
    expect(a).not.toBe('waiting');
    expect(b).not.toBe('waiting');
    expect(sr.stripsState().state).toBe('on'); // not given up
    sr.releaseStrips();
    vi.useRealTimers();
  });

  // THE MEMORY: the finder's worker is put down before the line reader works, and the reader's when the import is done
  const trace = () => {
    const made = [];
    vi.stubGlobal('Worker', class {
      constructor() { this.terminate = vi.fn(); this.seen = []; made.push(this); }
      postMessage(m) {
        this.seen.push(m.stage);
        // what the finder's worker was doing when the line reader was asked: has it been terminated by then?
        if (m.stage === 'read') this.finderDownByNow = made.filter((w) => w.seen.includes('find')).every((w) => w.terminate.mock.calls.length > 0);
        setTimeout(() => this.onmessage({ data: { id: m.id, ...(m.stage === 'find' ? { found: [], ms: 1 } : { lines: [], ms: 1 }) } }), 0);
      }
    });
    return made;
  };
  it('puts the staff finder down as soon as a page\'s staves are found, and the line reader when the page is read', async () => {
    const sr = await fresh();
    const made = trace();
    const wanted = sr.stripsWanted();
    await sr.nameStrips(page, sheet, wanted);
    const finder = made.find((w) => w.seen.includes('find'));
    const reader = made.find((w) => w.seen.includes('read'));
    expect(finder).not.toBe(reader);
    expect(finder.terminate).toHaveBeenCalled();
    expect(reader.finderDownByNow).toBe(true);
    expect(reader.terminate).toHaveBeenCalled(); // never two workers alive at once
    await sr.nameStrips(page, sheet, wanted);
    expect(made.filter((w) => w.seen.includes('read'))).toHaveLength(2); // a fresh one for each page
    expect(made.filter((w) => w.seen.includes('find'))).toHaveLength(2);
    expect(made.every((w) => w.terminate.mock.calls.length > 0)).toBe(true);
    sr.releaseStrips();
    sr.releaseStrips(); // harmless twice
  });

  it('strips:app has no finder at all', async () => {
    const sr = await fresh(box({ 'page-reader': 'strips:app' }));
    const made = trace();
    await sr.nameStrips(page, sheet, sr.stripsWanted());
    expect(made.flatMap((w) => w.seen)).toEqual(['read']);
    sr.releaseStrips();
  });

  it('a second import starts from nothing: no worker is left over from the first', async () => {
    const sr = await fresh();
    const made = trace();
    await sr.nameStrips(page, sheet, sr.stripsWanted());
    sr.releaseStrips();
    expect(made.every((w) => w.terminate.mock.calls.length > 0)).toBe(true);
    await sr.nameStrips(page, sheet, sr.stripsWanted());
    sr.releaseStrips();
    expect(made.every((w) => w.terminate.mock.calls.length > 0)).toBe(true);
  });
});

describe('when a page is written down while the pass reads', () => {
  it('page 1 at once, then every third, never the last (the end writes it)', async () => {
    const { saveAfterPage } = await import('../src/ui/paper.js');
    const saved = (count) => [...Array(count).keys()].filter((i) => saveAfterPage(i, count)).map((i) => i + 1);
    expect(saved(10)).toEqual([1, 3, 6, 9]);
    expect(saved(2)).toEqual([1]);
    expect(saved(1)).toEqual([]);
    expect(saved(3)).toEqual([1]);
  });
});

describe('the finder in bands', () => {
  // a stand-in with a receptive field of 40 rows (less than FINDER_MARGIN), three planes, edge rows clamped as padding does
  const rows = 256; const width = 8;
  const input = Float32Array.from({ length: rows * width }, (_, i) => Math.sin(i * 0.37) + ((i / width) | 0) * 0.01);
  const field = (src, h, y, x) => { let m = 0; for (let k = -20; k <= 20; k++) m += src[Math.min(h - 1, Math.max(0, y + k)) * width + x]; return m; };
  const marks = (src, h) => { const o = new Float32Array(3 * h * width); for (let c = 0; c < 3; c++) for (let y = 0; y < h; y++) for (let x = 0; x < width; x++) o[(c * h + y) * width + x] = field(src, h, y, x) * (c + 1); return o; };
  it('gives the marks of the whole picture, from rows with context, and never hands over more than a band and its margins', async () => {
    const seen = [];
    const out = await inBands(input, async (part, from, to) => { seen.push(to - from); return marks(part, to - from); }, rows, width, 64, 32);
    const whole = marks(input, rows);
    expect(out.length).toBe(whole.length);
    // interior rows are the whole picture's marks exactly (a band's own edge is clamped where the picture's is not only
    // beyond the margin, which is why the margin must exceed the receptive field)
    let worst = 0; for (let i = 0; i < whole.length; i++) worst = Math.max(worst, Math.abs(out[i] - whole[i]));
    expect(worst).toBeLessThan(1e-4);
    expect(Math.max(...seen)).toBeLessThanOrEqual(64 + 2 * 32);
    expect(seen.length).toBe(4);
  });
  it('keeps the band and the margin the finder was checked at', () => {
    expect([FINDER_BAND, FINDER_MARGIN]).toEqual([128, 96]);
  });
});

describe('the finder fallback', () => {
  const rows = 256; const width = 8;
  const input = new Float32Array(rows * width);
  it('only a shape complaint retries on the whole picture; any other error goes up', async () => {
    const whole = vi.fn(async () => 'whole');
    const bands = async () => { throw new Error('Got invalid dimensions for input: picture'); };
    expect(isShapeError(new Error('Got invalid dimensions'))).toBe(true);
    expect(isShapeError(new Error('RangeError: could not allocate memory'))).toBe(false);
    // marksOf uses the real band size; a runBand that throws on the first band is enough
    expect(await marksOf(input, bands, whole)).toBe('whole');
    whole.mockClear();
    await expect(marksOf(input, async () => { throw new Error('std::bad_alloc: out of memory'); }, whole)).rejects.toThrow(/memory/);
    expect(whole).not.toHaveBeenCalled();
  });
});

describe('strip-reader-assets', () => {
  it('a bad --weights, or a missing model file, leaves the folder as it was', async () => {
    const { execFileSync, spawnSync } = await import('node:child_process');
    const { mkdtempSync, writeFileSync, existsSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const into = mkdtempSync(join(tmpdir(), 'sr-into-')); const from = mkdtempSync(join(tmpdir(), 'sr-from-'));
    writeFileSync(join(into, 'keep.txt'), 'kept');
    const run = (...args) => spawnSync('node', ['tools/strip-reader-assets.mjs', '--from', from, '--into', into, ...args], { encoding: 'utf8' });
    const bad = run('--weights', 'nonsense');
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toMatch(/one of/);
    const missing = run(); // default weights, but no model files in `from`
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toMatch(/is missing/);
    expect(existsSync(join(into, 'keep.txt'))).toBe(true);
    expect(readFileSync(join(into, 'keep.txt'), 'utf8')).toBe('kept');
    void execFileSync;
  });
});

describe('clefs and keys across a page (clefkey option)', () => {
  const lines = [0, 1, 2, 3, 4].map((k) => Array.from({ length: 17 }, (_, i) => [50 + (900 * i) / 16, 150 + k * 10]));
  // three systems; `edge`: cut on the left, so their openings are in doubt; `end`: tokens after the two notes
  const three = (opens, { sure = [], end = [], edge = false, tailSure = [] } = {}) => [0, 120, 240].map((down, i) => {
    const tail = end[i] ?? [];
    return {
      lines: lines.map((l) => l.map(([x, y]) => [x - (edge ? 47 : 0), y + down])), source: 'finder',
      tokens: [...opens[i], 'note-L3_4', 'note-S3_4', ...tail],
      at: [...opens[i].map((_, k) => 2 + k), 13, 23, ...tail.map((_, k) => 40 + 10 * k)],
      sure: [...opens[i].map(() => sure[i] ?? 1), 1, 1, ...tail.map(() => tailSure[i] ?? 1)],
    };
  });
  const names = (read, clefkey, page = null) => notesInOrder(mergeStrips(page, read, 1000, 600, { clefkey })).map((n) => n.midi);
  const bass = (key) => (key ? ['clef-F4', key] : ['clef-F4']);

  it('is chosen and kept like the reader; cut is the default and a stored old or agree choice stays', () => {
    const s = box();
    expect(loadClefKey(s)).toBe('cut');
    saveClefKey('old', s);
    expect(loadClefKey(s)).toBe('old');
    saveClefKey('agree', s);
    expect(loadClefKey(s)).toBe('agree');
    saveClefKey('nonsense', s);
    expect(loadClefKey(s)).toBe('cut');
    expect(loadClefKey({ getItem: () => { throw new Error('no'); } })).toBe('cut');
  });
  it('keeps the key of a line cut through its clef (keepKeys)', () => {
    // every line cut, the clef read wrong on the last, so no opening is believed; the first line ends in a bass clef
    const read = three([bass('key-3b'), bass('key-3b'), ['clef-C3', 'key-3b']], { edge: true, end: [['clef-F4']] });
    expect(names(read, 'old')).toEqual([null, null, 50, 52, 50, 52]);
    expect(names(read, { keepKeys: true })).toEqual([null, null, 50, 51, 50, 51]);
  });
  it('takes the clef the next line opens with for a change along the line that disagrees with it (breaks)', () => {
    const read = three([bass(), ['clef-C3'], ['clef-C3']], { end: [['clef-C4', 'note-L3_4']] });
    expect(names(read, 'old')).toEqual([50, 52, 57, 60, 62, 60, 62]);
    expect(names(read, { breaks: true })).toEqual([50, 52, 60, 60, 62, 60, 62]);
  });
  it('takes the key the next line opens with for a key change read as C major (breaks)', () => {
    const read = three([bass(), bass('key-3b'), bass('key-3b')], { end: [['barline', 'key-0', 'note-S3_4']] });
    expect(names(read, 'old')).toEqual([50, 52, 52, 50, 51, 50, 51]);
    expect(names(read, { breaks: true })).toEqual([50, 52, 51, 50, 51, 50, 51]);
  });
  it('of two readings of one signature with nothing between them believes the longer (breaks)', () => {
    const read = three([bass('key-1b'), bass('key-2b'), bass('key-2b')]);
    expect(names(read, 'old')).toEqual([50, 52, 50, 51, 50, 51]);
    expect(names(read, { breaks: true })).toEqual([50, 51, 50, 51, 50, 51]);
    // nor is a half-sure reading believed over a sure one, nor named under once it is copied (with unsureKey)
    const half = three([['clef-G2', 'key-7b'], ['clef-G2', 'key-5b'], ['clef-G2', 'key-5b']]);
    half[0].sure[1] = 0.5;
    expect(names(half, 'agree')).toEqual([70, 72, 70, 72]);
    // signatures on two sides are not one misread
    expect(names(three([bass('key-1#'), bass('key-2b'), bass('key-2b')]), { breaks: true })).toEqual([50, 52, 50, 51, 50, 51]);
  });
  it('keeps the surer of two clefs read side by side for one mark (oneMark)', () => {
    const read = three([['clef-G2_8vb', 'clef-G2'], ['clef-G2_8vb'], ['clef-G2_8vb']]);
    read[0].sure[1] = 0.52;
    expect(names(read, 'old').slice(0, 2)).toEqual([71, 72]);
    expect(names(read, { oneMark: true }).slice(0, 2)).toEqual([59, 60]);
  });
  it('borrows a clef only from a mark read surely (sureCarry)', () => {
    const read = three([bass(), bass(), ['clef-C3']], { edge: true, end: [['clef-G2', 'note-L3_4']], tailSure: [0.86] });
    expect(names(read, 'old')).toEqual([null, null, 71, 71, 72, 71, 72]);
    expect(names(read, { sureCarry: true })).toEqual([null, null, 71, null, null, null, null]);
  });
  it('leaves a page with every opening refused unnamed rather than give it to the app’s reader (wipe)', () => {
    const staff = (y) => ({ lines: [0, 1, 2, 3, 4].map((k) => new Array(40).fill((y + k * 10) / 600)), space: 10 / 600, top: 0, bottom: 1, bars: [], clef: 'treble', clefConfidence: 1, heads: [{ x: 0.2, y: (y + 20) / 600, step: 4, beats: 1 }] });
    const page = { staves: [staff(150), staff(270), staff(390)], strips: 40, space: 10 / 600, key: null };
    const read = three([bass(), bass(), ['clef-C3']], { edge: true });
    expect(mergeStrips(page, read, 1000, 600, { clefkey: 'old' })).toBe(page);
    const wiped = mergeStrips(page, read, 1000, 600, { clefkey: { wipe: true } });
    expect(wiped).not.toBe(page);
    expect(wiped.names).toMatchObject({ refused: true });
    expect(wiped.staves.every((s) => s.named && s.heads.every((x) => !x.named))).toBe(true);
    expect(notesInOrder(wiped).map((n) => n.midi)).toEqual([null, null, null]);
    expect(page.staves[0].named).toBe(undefined);
  });
  it('does not name a line whose signature it is not sure of (unsureKey)', () => {
    const read = three([bass('key-3b'), bass('key-3b'), bass('key-3b')], { sure: [1, 0.8, 1] });
    expect(names(read, 'old')).toEqual([50, 51, 50, 51, 50, 51]);
    // its heads are not named (with no page from the app under it, they are not there at all)
    expect(names(read, { unsureKey: true })).toEqual([50, 51, 50, 51]);
  });
});

describe('pages cut through their clefs (clefkey cut)', () => {
  const lines = [0, 1, 2, 3, 4].map((k) => Array.from({ length: 17 }, (_, i) => [50 + (900 * i) / 16, 150 + k * 10]));
  // three systems at `x0` px from the left of a 1000 px page (the finder's columns are 5.2 px of it: at the edge is
  // under 7.8 px, the second column under 13 px)
  const three = (opens, x0s, { sigs = [] } = {}) => [0, 120, 240].map((down, i) => ({
    lines: lines.map((l) => l.map(([x, y]) => [x - 50 + x0s[i], y + down])), source: 'finder',
    tokens: [...opens[i], 'note-L3_4', 'note-S3_4'], at: [...opens[i].map((_, k) => 2 + k), 13, 23],
    sure: [...opens[i].map(() => 1), 1, 1], sig: sigs[i],
  }));
  const names = (read, clefkey) => notesInOrder(mergeStrips(null, read, 1000, 600, { clefkey })).map((n) => n.midi);
  const alto = ['clef-C3', 'key-1#']; const bass = ['clef-F4', 'key-1#'];

  it('is a choice that is kept', () => {
    const s = box();
    saveClefKey('cut', s);
    expect(loadClefKey(s)).toBe('cut');
  });
  // a signature's marks as signatureMarks gives them: flats as a flat's ink (bottom SIG_TUNE.lean.b under its place), sharps
  // as a sharp's (about its place), one space apart from x = 4, the token after the key at x = 4 + count + 1
  const marks = (places, kind) => ({
    pieces: places.map((y, i) => (kind === 'b' ? { x: 4 + i, top: y + 1.4, bottom: y - SIG_TUNE.lean.b, w: 0.9 } : { x: 4 + i, top: y + 1.35, bottom: y - 1.35, w: 1 })),
    clef: 1.5, key: 2.2, next: 4 + places.length + 1,
  });
  it('measures a signature’s marks off the line picture, staff lines out, touching marks cut apart', () => {
    const d = new Uint8Array(HEIGHT * WIDTH).fill(250);
    for (let k = -2; k <= 2; k++) { const r = Math.round(79.5 + k * PX); for (let c = 0; c < WIDTH; c++) d[r * WIDTH + c] = 20; }
    const block = (from, to, up) => { const y = 79.5 - up * PX; for (let r = Math.round(y - 1.3 * PX); r <= Math.round(y + 1.3 * PX); r++) for (let c = from; c <= to; c++) d[r * WIDTH + c] = 10; };
    block(60, 71, 2); // alone
    block(100, 111, 2); block(112, 123, 0.5); block(124, 135, 2.5); // three that touch
    const got = signatureMarks(d, 1, 40, 200).map((p) => [Math.round(p.x * 10) / 10, Math.round(((p.top + p.bottom) / 2) * 4) / 4]);
    expect(got).toEqual([[5.7, 2], [9.2, 2], [10.3, 0.5], [11.3, 2.5]]);
  });
  it('says which clef a key signature stands under, from where its marks stand', () => {
    // MEASURED (wave 7, design pages: LilyPond, verovio Leipzig/Gootville, every page kind): 0 wrong of about 700 lines
    // it spoke on; it says nothing on about half (one mark, marks that touch, a signature read short)
    expect(signatureSays(marks([0, 1.5, -0.5], 'b'), 'key-3b')).toBe('treble');
    expect(signatureSays(marks([-0.5, 1, -1], 'b'), 'key-3b')).toBe('alto');
    expect(signatureSays(marks([-1, 0.5, -1.5], 'b'), 'key-3b')).toBe('bass');
    expect(signatureSays(marks([0.5, 2, 0], 'b'), 'key-3b')).toBe('tenor');
    expect(signatureSays(marks([1, -0.5], '#'), 'key-2#')).toBe('bass');
    expect(signatureSays(marks([-1, 1, -0.5], '#'), 'key-3#')).toBe('tenor');
    // not from one mark, not from marks at no family's places, not from the last five of seven tenor flats read as five
    // (they stand where a treble clef puts five), nor the first five of seven
    expect(signatureSays(marks([-1], 'b'), 'key-1b')).toBe(null);
    expect(signatureSays(marks([-0.75, 0.75, -1.25], 'b'), 'key-3b')).toBe(null);
    const seven = marks([0.5, 2, 0, 1.5, -0.5, 1, -1], 'b');
    expect(signatureSays(seven, 'key-7b')).toBe('tenor');
    expect(signatureSays(seven, 'key-5b')).toBe(null);
    expect(signatureSays(marks([0, 1.5, -0.5, 1, -1, 0.5, -1.5], 'b'), 'key-5b')).toBe(null);
  });
  it('counts a signature read short back to its full length where the clef family is known (sigKey)', () => {
    // MEASURED (wave 7 design pages): seven flats read surely as five on tenor lines (LilyPond d27, d30, d14); every
    // note on the two dropped degrees was named a semitone out
    const seven = marks([0.5, 2, 0, 1.5, -0.5, 1, -1], 'b');
    expect(signatureLonger(seven, 'key-5b', 'tenor')).toBe('key-7b');
    expect(signatureLonger(seven, 'key-7b', 'tenor')).toBe(null);
    expect(signatureLonger(seven, 'key-5b', 'bass')).toBe(null);
    // three flats and a note after them are not four flats, nor is the first note's own flat just past the key token
    expect(signatureLonger(marks([0, 1.5, -0.5], 'b'), 'key-3b', 'treble')).toBe(null);
    const own = marks([0, 1.5, -0.5], 'b');
    own.pieces.push({ x: 7, top: 2.4, bottom: 1 - SIG_TUNE.lean.b, w: 0.9 }); own.next = 6.8;
    expect(signatureLonger(own, 'key-3b', 'treble')).toBe(null);
    // a fourth mark too far on from the third is no part of it either
    const far = marks([0, 1.5, -0.5], 'b');
    far.pieces.push({ x: 7.6, top: 2.4, bottom: 1 - SIG_TUNE.lean.b, w: 0.9 }); far.next = 9.5;
    expect(signatureLonger(far, 'key-3b', 'treble')).toBe(null);
    // nor a piece cut out of a wider one (a beamed group's heads where a third flat would sit, bass clef)
    const beamed = marks([-1, 0.5, -1.5], 'b');
    beamed.pieces[2] = { ...beamed.pieces[2], split: true }; beamed.next = 9;
    expect(signatureLonger(beamed, 'key-2b', 'bass')).toBe(null);
    expect(signatureLonger({ ...beamed, pieces: beamed.pieces.map(({ split, ...p }) => p) }, 'key-2b', 'bass')).toBe('key-3b');
    // tenor clef: the 4th line is middle C, flat under seven flats and not under five
    const read = three([['clef-C4', 'key-5b'], ['clef-C4', 'key-5b'], ['clef-C4', 'key-5b']], [11, 11, 11], { sigs: [seven, seven, seven] })
      .map((l) => ({ ...l, tokens: l.tokens.map((t) => (t === 'note-L3_4' ? 'note-L4_4' : t)) }));
    expect(names(read, 'agree').filter((m, i) => i % 2 === 0)).toEqual([60, 60, 60]);
    expect(names(read, 'cut').filter((m, i) => i % 2 === 0)).toEqual([59, 59, 59]);
  });
  it('names a line cut through its clef under the clef its signature stands under, and lends it to no other line (sigCheck)', () => {
    // MEASURED (wave 6's held-out, survey page 10527526-3 cut 2.4 spaces in): every line's bass clef read as alto, surely
    const altoRead = ['clef-C3', 'key-3b']; const bassSig = marks([-1, 0.5, -1.5], 'b');
    const read = three([altoRead, altoRead, altoRead], [5, 5, 5], { sigs: [bassSig, bassSig, bassSig] });
    expect(names(read, 'agree')).toEqual([60, 62, 60, 62, 60, 62]);
    expect(names(read, 'cut')).toEqual([50, 51, 50, 51, 50, 51]);
    // a signature that says treble leaves the line unread (a treble-8vb clef puts its marks alike)
    const trebleSig = marks([0, 1.5, -0.5], 'b');
    expect(names(three([altoRead, altoRead, altoRead], [5, 5, 5], { sigs: [trebleSig, trebleSig, trebleSig] }), 'cut').every((m) => m === null)).toBe(true);
    // on a page whose openings are refused (one line in doubt), a line its signature confirms is named, and the line
    // above it, refused, does not borrow its clef
    const doubt = three([['clef-F4', 'key-3b'], altoRead, ['clef-F4', 'key-3b']], [5, 5, 5], { sigs: [null, null, bassSig] });
    expect(names(doubt, 'agree').every((m) => m === null)).toBe(true);
    expect(names(doubt, 'cut')).toEqual([null, null, null, null, 50, 51]);
    // a line whose opening is withheld lends its key to no line above (design d31 cut 1.0: a C-major line took seven
    // flats from a line the signature confirmed)
    expect(carryLines([['note-L3_4'], ['clef-C3', 'key-7b', 'note-L3_4']], { lend: [true, false] })[0].key).toBe('key-0');
    expect(carryLines([['note-L3_4'], ['clef-C3', 'key-7b', 'note-L3_4']])[0].key).toBe('key-7b');
    // on a page whose openings are refused, a line its signature confirms is named only up to a clef or key changed
    // further along it (the signature witnessed the opening, not the change)
    const changed = doubt.map((l, i) => (i === 2 ? { ...l, tokens: [...l.tokens, 'key-2#', 'note-L3_4'], at: [...l.at, 30, 40], sure: [...l.sure, 1, 1] } : l));
    expect(names(changed, 'cut')).toEqual([null, null, null, null, 50, 51]);
    // a line at the edge whose marks say treble, its alto clef unread, borrows no clef from the whole lines around it
    const held = three([['clef-F4', 'key-3b'], altoRead, ['clef-F4', 'key-3b']], [30, 5, 30], { sigs: [bassSig, trebleSig, bassSig] });
    expect(names(held, 'cut')).toEqual([50, 51, null, null, 50, 51]);
  });
  it('takes a line a finder column further in than one at the edge as at the edge too (nearEdge)', () => {
    // MEASURED (wave 7): on a page cut a space through its alto clefs, the finder starts one line in its second column
    // and that line reads the cut remains as a bass clef; taken as whole it vetoes the lines at the edge and lends them
    // its clef, and the page is named a seventh out
    const read = three([alto, bass, alto], [5, 11, 5]);
    expect(names(read, 'agree')).toEqual([50, 52, 50, 52, 50, 52]);
    expect(names(read, { ...{ keepKeys: true, breaks: true, oneMark: true, sureCarry: true, wipe: true, unsureKey: true }, nearEdge: true })).toEqual([null, null, null, null, null, null]);
    // a page whose lines all start in the second column is as before: nothing is at the edge
    const inner = three([alto, alto, alto], [11, 11, 11]);
    expect(names(inner, 'cut')).toEqual(names(inner, 'agree'));
    expect(names(inner, 'cut')).toEqual([60, 62, 60, 62, 60, 62]);
  });
});
