import { describe, it, expect } from 'vitest';
import { headsOf, pairNotes } from '../src/ui/scan-view.js';
import { mergeStrips } from '../src/analysis/strip-merge.js';
import { syncTake } from '../src/analysis/scan-sync.js';
import { columnsOf, openAfter, packClicks, scanClicks, writtenColumns, writtenSteps } from '../src/analysis/scan-clicks.js';
import { notesOf } from '../src/analysis/strip-tokens.js';
import { ask as ask120, pageOf, piece, rightOf, take } from '../tools/written-rests.mjs';
import { SCAN_ALIGNERS, SCAN_WRITTEN } from '../src/analysis/aligner-option.js';

// WHAT THE PRINTED PAGE SAYS ABOUT WHEN (presses track, wave 9; scan-clicks.js option `written`).
const RATE = 22050;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
function render(played) {
  const out = new Float32Array(Math.ceil((Math.max(...played.map((p) => p.end)) + 0.5) * RATE));
  for (const { midi, start, end } of played) {
    const a = Math.floor(start * RATE); const b = Math.min(out.length, Math.floor(end * RATE));
    for (let i = a; i < b; i++) {
      const env = Math.min(1, (i - a) / RATE / 0.02) * Math.min(1, (b - i) / RATE / 0.03);
      let s = 0;
      for (let h = 1; h <= 8; h++) s += Math.sin(2 * Math.PI * hz(midi) * h * (i / RATE)) / h;
      out[i] += 0.2 * env * s;
    }
  }
  return out;
}
const MIDIS = [57, 60, 64, 62, 65, 59, 69, 67, 71, 66, 64, 72, 70, 62, 57, 68, 65, 73, 61, 60, 67, 63, 70, 58, 66, 69, 74, 62, 71, 59, 64, 68, 61, 72, 65, 57, 63, 69, 60, 66];
const LONG = 0.75; const SHORT = 0.25; // a dotted quaver and a semiquaver, in crotchets
const headAt = (midi, x, more = {}) => ({ page: 0, staff: 0, x, y: 0.2, space: 0.01, tall: 1, midi, matchMidi: midi, ...more });
// heads on two staves of twenty, each a column of its staff's line, in dotted rhythm
function page() {
  const heads = []; let at = 0;
  MIDIS.forEach((m, i) => {
    if (i === 20) at = 0;
    const until = at + (i % 2 ? SHORT : LONG);
    heads.push(headAt(m, 0.05 + (i % 20) * 0.04, { staff: i < 20 ? 0 : 1, when: { line: i < 20 ? 0 : 1, column: i % 20, at, until } }));
    at = until;
  });
  return heads;
}
function played(heads, sec = 0.6) {
  let t = 0.4;
  return heads.map((h, i) => { const d = (i % 2 ? SHORT : LONG) * sec; const n = { midi: h.midi, start: t, end: t + d }; t += d; return n; });
}
function ask(heads, take, heard, options = {}) {
  const pairing = pairNotes(heads, heard);
  const bridge = syncTake({ heads, played: heard, pairing });
  return scanClicks({ heads, bridge, pairing, options: { aligner: 'jumps', names: 'heard', audio: { samples: render(take), sampleRate: RATE }, heard, jumps: { minRun: 3, gap: { confirmRise: 0.1 } }, ...options } });
}
const heardOf = (take) => take.map((n) => ({ ...n, end: n.end - 0.02, cents: 0 }));
const blank = ({ when, ...h }) => ({ ...h, midi: null, matchMidi: null });
const W = { written: true };

const mark = (n) => [n.restBefore && 'before', n.restAfter && 'after'].filter(Boolean).join('+') || undefined;

describe("the strip reader's line in time (strip-tokens.js notesOf, `at` and `until`)", () => {
  const times = (line) => notesOf(line.split(' '), { clef: 'clef-F4', key: 'key-0' }).notes.map((n) => [n.at, n.until]);
  it('a rest takes its time: a quaver and its rest last as long as the crotchet before them', () => {
    expect(times('note-L1_4 note-L2_8 rest-8 note-L1_4 note-L2_8 rest-8')).toEqual([[0, 1], [1, 2], [2, 3], [3, 4]]);
  });
  it('a note held in one voice does not hold back the other, and does not push it on', () => {
    expect(times('time-4/4 note-L4_2 chord note-L1_4 note-L1_2 note-L4_2 note-L1_4 barline note-L1_4'))
      .toEqual([[0, 1], [0, 1], [1, 2], [2, 3], [3, 4], [4, 5]]);
  });
  it('a length misread in a chord does not reach the notes after it where the measure is full without it', () => {
    // the chord's upper note read a dotted crotchet beside its crotchet: as voices the third note would come early
    expect(times('time-3/4 note-L4_4. chord note-L1_4 note-L2_4 note-L3_4 barline')).toEqual([[0, 1], [0, 1], [1, 2], [2, 3]]);
  });
  it('a `chord` with nothing before it (a line start, after a bar line or a rest) is a column of its own, and loses no name', () => {
    expect(times('chord note-L4_4 note-L5_4')).toEqual([[0, 1], [1, 2]]);
    expect(times('note-L1_4 barline chord note-L4_4 rest-4 chord note-L5_4 time-3/4 chord note-L3_4')).toEqual([[0, 1], [1, 3], [3, 4], [3, 4]]);
  });
  it('a measure of rest takes no time and is marked, however it is written; a grace note takes none either', () => {
    const open = (line) => notesOf(line.split(' '), { clef: 'clef-F4', key: 'key-0' }).notes.map((n) => [n.at, n.until, mark(n)]);
    expect(times('time-3/4 note-L1_4 rest-2 barline grace-L1 note-L2_2.')).toEqual([[0, 3], [3, 3], [3, 6]]);
    for (const rest of ['rest-measure', 'rest-measure barline rest-measure', 'multirest count-1 count-2', 'rest-1', 'rest-2.', 'rest-4 rest-2']) {
      expect(open(`time-3/4 note-L1_2. barline ${rest} barline note-L2_2. barline`)).toEqual([[0, 3, 'after'], [3, 6, undefined]]);
      expect(open(`time-3/4 ${rest} barline note-L2_2. barline note-L1_2.`)).toEqual([[0, 3, 'before'], [3, 6, undefined]]);
    }
    expect(open('time-3/4 note-L1_2 rest-4 barline rest-4 note-L2_2 barline')).toEqual([[0, 4, undefined], [4, 6, undefined]]);
  });
  it('the part of a measure beside a measure of rest goes with it, and two parts that make a measure are one', () => {
    const of = (rest) => notesOf(`time-3/4 note-L1_4 ${rest} note-L2_4 barline`.split(' '), { clef: 'clef-F4', key: 'key-0' }).notes.map((n) => [n.at, n.until, mark(n)]);
    for (const rest of ['rest-2 barline rest-measure barline rest-measure barline rest-2', 'rest-2 barline rest-2', 'rest-2 barline rest-measure barline', 'rest-4 rest-4 barline rest-1 rest-1 barline'])
      expect(of(rest)).toEqual([[0, 1, 'after'], [1, 2, undefined]]);
  });
  it('a rest under a note another voice holds is no silence', () => {
    const held = notesOf('time-3/4 note-L5_2. chord note-L1_4 rest-4 rest-4 barline note-L2_2.'.split(' '), { clef: 'clef-F4', key: 'key-0' }).notes;
    expect(held.map((n) => [n.at, mark(n)])).toEqual([[0, undefined], [0, undefined], [3, undefined]]);
    const long = notesOf('time-4/4 note-L5_1 chord note-L1_4 rest-4 rest-2 barline rest-2 note-L2_2'.split(' '), { clef: 'clef-F4', key: 'key-0' }).notes;
    expect(long.map((n) => [n.at, mark(n)])).toEqual([[0, undefined], [0, undefined], [6, undefined]]);
  });
  it('a column between two measures of rest has both marks', () => {
    const { notes } = notesOf('time-3/4 rest-measure barline note-L1_2. barline rest-measure barline note-L2_2.'.split(' '), { clef: 'clef-F4', key: 'key-0' });
    expect(notes.map(mark)).toEqual(['before+after', undefined]);
    const at = (staff, column, more) => headAt(60, 0.1 + column * 0.1, { staff, when: { line: staff, column, at: column, until: column + 1, ...more } });
    const heads = [at(0, 0), at(1, 0, { restBefore: true, restAfter: true }), at(1, 1)];
    expect(Object.keys(openAfter(heads, writtenColumns(heads)))).toEqual(['0', '1']);
  });
  it('a grace note in a chord does not end the chord', () => {
    expect(times('note-L1_4 chord grace-L3 note-L2_4')).toEqual([[0, 1], [0, 1], [1, 2]]);
    expect(times('grace-L1 chord grace-L3 note-L2_4')).toEqual([[0, 0], [0, 0], [0, 1]]);
  });
});

it("the merge leaves the line's time and the page's shape on every head it names, and the meter carries to the next line", () => {
  const five = (y) => [0, 1, 2, 3, 4].map((k) => Array.from({ length: 17 }, (_, i) => [50 + (900 * i) / 16, y + k * 10]));
  const line = (y, tokens) => ({ lines: five(y), tokens, at: tokens.map((_, k) => 2 + k * 6), sure: tokens.map(() => 1), source: 'finder' });
  const heads = headsOf([mergeStrips(null, [
    line(100, ['clef-F4', 'key-0', 'time-3/4', 'note-L4_4', 'note-L5_8', 'rest-8', 'note-S4_4', 'barline']),
    // full only as two voices: a dotted minim held over a crotchet and a minim
    line(300, ['clef-F4', 'key-0', 'note-L4_2.', 'chord', 'note-L1_4', 'note-L2_2', 'barline', 'note-L4_4']),
  ], 1000, 500)]);
  expect(heads.map((h) => h.tall)).toEqual(heads.map(() => 0.5));
  expect(heads.map((h) => [h.when.line, h.when.column, h.when.at, h.when.until]).sort((a, b) => a[0] - b[0] || a[2] - b[2]))
    .toEqual([[0, 0, 0, 1], [0, 1, 1, 2], [0, 2, 2, 3], [1, 0, 0, 1], [1, 0, 0, 1], [1, 1, 1, 3], [1, 2, 3, 4]]);
});

it('a line of nothing but measures of rest marks the notes around it', () => {
  const five = (y) => [0, 1, 2, 3, 4].map((k) => Array.from({ length: 17 }, (_, i) => [50 + (900 * i) / 16, y + k * 10]));
  const line = (y, text) => { const tokens = ['clef-F4', 'key-0', ...text.split(' ')]; return { lines: five(y), tokens, at: tokens.map((_, k) => 2 + k * 6), sure: tokens.map(() => 1), source: 'finder' }; };
  const rest = (y) => line(y, 'rest-measure barline rest-measure barline'); const notes = (y) => line(y, 'note-L4_4 note-L5_4');
  const marks = (...lines) => headsOf([mergeStrips(null, lines, 1000, 1000)]).map((h) => mark(h.when) ?? '');
  expect(marks(notes(100), rest(250), notes(400))).toEqual(['', 'after', 'before', '']);
  expect(marks(rest(100), notes(250), notes(400), rest(550))).toEqual(['before', '', '', 'after']);
  expect(marks(notes(100), line(250, 'rest-4 barline'), notes(400))).toEqual(['', '', '', '']);
});

it('a rest across a line break: its two parts make a measure, or one of them is beside a measure of rest', () => {
  const five = (y) => [0, 1, 2, 3, 4].map((k) => Array.from({ length: 17 }, (_, i) => [50 + (900 * i) / 16, y + k * 10]));
  const line = (y, text) => { const tokens = ['clef-F4', 'key-0', ...text.split(' ')]; return { lines: five(y), tokens, at: tokens.map((_, k) => 2 + k * 6), sure: tokens.map(() => 1), source: 'finder' }; };
  const page = (a, b) => { const heads = headsOf([mergeStrips(null, [line(100, `time-3/4 note-L4_4 ${a}`), line(300, `${b} note-L5_4 barline note-L4_4`)], 1000, 1000)]); return [heads.map((h) => [h.when.at, h.when.until, mark(h.when)]), writtenSteps(heads, writtenColumns(heads))]; };
  const open = [[[0, 1, 'after'], [0, 1, 'before'], [1, 2, undefined]], [0, 1, 2]];
  expect(page('rest-2 barline', 'rest-2')).toEqual(open);
  expect(page('rest-2 barline', 'rest-measure barline')).toEqual(open);
  expect(page('rest-measure barline', 'rest-2')).toEqual(open);
  // the measure is the one the rest ends in, and a rest on one side only is what it is in its own line
  expect(page('note-L4_4 barline time-4/4 note-L4_2 rest-2 barline', 'time-3/8')[0][2]).toEqual([2, 6, undefined]);
  expect(page('note-L4_4 rest-4 barline time-2/4', 'rest-4')[0].map((h) => h[2])).toEqual([undefined, 'after', 'before', undefined]);
  // under a note another voice holds the rest above counts: only the measure of rest after it has no length
  expect(page('note-L5_4 note-L4_4 barline note-L5_2. chord note-L4_4 note-L3_4 rest-4 barline', 'rest-measure barline')[0][5]).toEqual([4, 6, 'after']);
  expect(page('rest-4 note-L4_4 barline', 'rest-4')[1]).toEqual([0, 1, 2, 2.5]); // two thirds of a measure: counted

});

describe('the page as columns and steps (`written`)', () => {
  it('steps: the usual one is 1, a grace note a quarter of it, a rest counted, a line end closed by the last note', () => {
    const when = (line, column, at, until) => ({ when: { line, column, at, until } });
    const heads = [headAt(60, 0.1, when(0, 0, 0, 1)), headAt(62, 0.2, when(0, 1, 1, 1)), headAt(64, 0.3, when(0, 2, 1, 3)), headAt(65, 0.4, when(0, 3, 3, 4)), headAt(67, 0.1, { staff: 1, ...when(1, 0, 0, 1) }), headAt(69, 0.2, { staff: 1, ...when(1, 1, 1, 2) })];
    expect(writtenSteps(heads, writtenColumns(heads))).toEqual([0, 1, 1.25, 3.25, 4.25, 5.25]);
  });
  it('a rest that opens the next line is counted', () => {
    const on = (staff, column, at, until) => headAt(60, 0.1 + column * 0.1, { staff, when: { line: staff, column, at, until } });
    const heads = [on(0, 0, 0, 1), on(0, 1, 1, 2), on(0, 2, 2, 3), on(1, 0, 2, 3), on(1, 1, 3, 4)];
    expect(writtenSteps(heads, writtenColumns(heads))).toEqual([0, 1, 2, 5, 6]);
  });
  it('a line read a constant factor out is the same line, and a page without its times keeps its columns', () => {
    const heads = page(); const cols = writtenColumns(heads);
    const twice = heads.map((h) => ({ ...h, when: { ...h.when, at: h.when.at * 2, until: h.when.until * 2 } }));
    expect(writtenSteps(twice, cols)).toEqual(writtenSteps(heads, cols));
    expect(writtenSteps(heads.map((h, i) => (i % 3 ? { ...h, when: undefined } : h)), cols)).toBe(cols);
  });
  it('one chord is what the reader read as one, however far apart its heads, and notes close together are not', () => {
    const at = (column, x) => headAt(60 + column, x, { when: { line: 0, column, at: column, until: column + 1 } });
    expect(writtenColumns([at(0, 0.1), at(0, 0.118), at(1, 0.13), at(2, 0.139)])).toEqual([0, 0, 1, 2]);
  });
  it('two notes the reader took for one chord, three noteheads apart, are two: each lasts as it is written', () => {
    const at = (column, x, more) => headAt(60 + column, x, { when: { line: 0, column, at: column, until: column + 1 }, ...more });
    const heads = [at(0, 0.1), at(0, 0.136), at(1, 0.17), at(2, 0.2)];
    expect(writtenColumns(heads)).toEqual([0, 1, 2, 3]);
    expect(writtenSteps(heads, writtenColumns(heads))).toEqual([0, 1, 2, 3]);
    const flat = { tall: 0.5 }; // the same print on a page twice as wide as it is high: a space is half as large a share of it
    expect(writtenColumns([at(0, 0.1, flat), at(0, 0.112, flat), at(1, 0.2, flat), at(1, 0.218, flat)])).toEqual([0, 0, 1, 2]);
  });
  it('a measure of rest is a mark between two columns, on whichever line it was printed', () => {
    const on = (staff, column, open) => headAt(60, 0.1 + column * 0.1, { staff, when: { line: staff, column, at: column, until: column + 1, ...(open ? { [open]: true } : {}) } });
    const heads = [on(0, 0, 'restBefore'), on(0, 1, 'restAfter'), on(0, 2), on(1, 0, 'restBefore'), on(1, 1)];
    expect(Object.keys(openAfter(heads, writtenColumns(heads)))).toEqual(['1', '2']);
    // a chord split in two (above) has it after its second note, or before its first
    const pair = (open) => [on(0, 0), on(0, 1, open), { ...on(0, 1, open), x: 0.25 }, on(0, 2)];
    expect(writtenColumns(pair('restAfter'))).toEqual([0, 1, 2, 3]);
    expect(Object.keys(openAfter(pair('restAfter'), [0, 1, 2, 3]))).toEqual(['2']);
    expect(Object.keys(openAfter(pair('restBefore'), [0, 1, 2, 3]))).toEqual(['0']);
  });
  it('a head without a name is in the chord it overlaps, measured in the shape of the page', () => {
    const one = headAt(60, 0.1, { when: { line: 0, column: 0, at: 0, until: 1 } });
    const other = (x, tall) => writtenColumns([{ ...one, tall }, { ...blank(one), x, tall }]);
    expect(other(0.111, 1)).toEqual([0, 0]);
    expect(other(0.115, 1)).toEqual([0, 1]);
    expect(other(0.115, 1.4)).toEqual([0, 0]);   // a page taller than wide: a space is a larger share of its width
    expect(other(0.111, 0.5)).toEqual([0, 1]);
    expect(other(0.111, undefined)).toEqual(columnsOf([one, { ...blank(one), x: 0.111 }])); // a page stored without its shape
  });
  it('goes to the worker only when asked for', () => {
    const heads = page(); const audio = { samples: new Float32Array(10), sampleRate: RATE };
    expect(packClicks({ heads, options: { aligner: 'jumps', audio } }).heads[0]).not.toHaveProperty('when');
    expect(packClicks({ heads, options: { aligner: 'jumps', audio, ...W } }).heads[0]).toMatchObject({ tall: 1, when: { until: LONG } });
  });
});

describe('press times on such a page', () => {
  it('notes the audio says nothing of are placed by the lengths, not one step a column', () => {
    const heads = page(); const take = played(heads, 1);
    // four notes in the middle sound as one long note of no pitch on the page
    const sound = [...take.slice(0, 9), { midi: 50, start: take[9].start, end: take[12].end }, ...take.slice(13)];
    const off = (clicks) => Math.max(...[10, 11, 12].map((i) => Math.abs(clicks[i].start - take[i].start)));
    expect(off(ask(heads, sound, heardOf(sound)))).toBeGreaterThan(0.5);
    expect(off(ask(heads, sound, heardOf(sound), W))).toBeLessThan(0.2);
  });
  it('both heads of a second get one time', () => {
    const heads = page(); const take = played(heads); const k = 8;
    const second = { ...heads[k], midi: heads[k].midi + 2, matchMidi: heads[k].midi + 2, x: heads[k].x + 0.012 };
    const list = [...heads.slice(0, k + 1), second, ...heads.slice(k + 1)];
    const sound = [...take, { ...take[k], midi: second.midi }];
    const [a, b] = ask(list, sound, heardOf(take), W).slice(k, k + 2).map((c) => c?.start);
    expect(Math.abs(a - take[k].start)).toBeLessThan(0.1);
    expect(b).toBe(a);
    const without = ask(list, sound, heardOf(take));
    expect(without[k + 1]?.start).not.toBe(without[k]?.start);
  });
  it('a head without a name has the time of its chord, as a guess; alone, or in a chord not played, none', () => {
    const base = page(); const take = played(base).slice(0, 27);
    const beside = (i) => blank({ ...base[i], x: base[i].x + 0.001 });
    const heads = [...base.slice(0, 9), beside(8), ...base.slice(9, 33), beside(32), ...base.slice(33)].map((h, i) => (i === 5 ? blank(h) : h));
    expect(ask(heads, take, heardOf(take))[9]).toBeNull();
    const clicks = ask(heads, take, heardOf(take), W);
    expect(clicks[9]).toEqual({ start: clicks[8].start, estimated: true });
    expect(clicks[5]).toBeNull();
    expect(clicks[34]).toBeNull();
  });
});

it('a chord played twice: a mate has both times, and each time that was heard stays as it was', () => {
  const base = page(); const once = played(base);
  const end = once[once.length - 1].end + 0.6;
  const take = [...once, ...once.map((n) => ({ ...n, start: n.start + end, end: n.end + end }))];
  const mate = { ...base[8], midi: 73, matchMidi: 73, x: base[8].x + 0.012 };
  const heads = [...base.slice(0, 9), mate, blank({ ...base[8], x: base[8].x + 0.001 }), ...base.slice(9)];
  const [chord, second, nameless] = ask(heads, take, heardOf(take), W).slice(8, 11);
  expect(chord.times.map((t) => t.estimated)).toEqual([false, false]);
  for (const c of [second, nameless]) {
    expect(c.times.map((t) => t.start)).toEqual(chord.times.map((t) => t.start));
    expect(c.start).toBe(c.times[0].start);
    expect(c.estimated).toBe(true);
  }
});

it('the choices built on the path with jumps carry it, or none does (SCAN_WRITTEN); the arbiter never', () => {
  for (const id of ['jumps', 'jumps+attack']) expect(!!SCAN_ALIGNERS[id].written).toBe(SCAN_WRITTEN);
  expect(SCAN_ALIGNERS['hybrid+jumps'].arbiter).not.toHaveProperty('written');
});

// THE REVIEW'S CASES (tools/written-rests.mjs, whose takes these are; there every length of rest, six seeds each)
describe('a measure of rest the player skips, or counts', () => {
  const both = (seed, skipped, more = {}) => {
    const { lines, notes } = piece(seed, 4); const heads = pageOf(lines); const t = take(notes, seed, skipped);
    return [{}, W].map((o) => rightOf(ask120(heads, t, { ...more, ...o }), t.played).filter(Boolean).length);
  };
  it.each([[true], [false]])('four measures, skipped %s: the presses around it stay on their notes', (skipped) => {
    const [off, on] = both(3, skipped);
    expect(on).toBeGreaterThanOrEqual(off);
    expect(on).toBe(120);
  }, 30000);
  it('counted, where nothing was heard on one side of it: the path says how long it was', () => {
    const { lines, notes } = piece(3, 4); const heads = pageOf(lines); const t = take(notes, 3, false, { deaf: [106, 120] });
    expect(rightOf(ask120(heads, t, W), t.played).filter(Boolean).length).toBe(120);
  }, 30000);
  it('a heard note near the path holds its place on such a page, though no beat line does', () => {
    const [off, on] = both(5, true, { ring: 0.12 });
    expect(on).toBeGreaterThan(off + 12);
  }, 30000);
});
it('two notes read as one chord: the second keeps its own time', () => {
  const base = page(); const sound = played(base); const at = [3, 9, 14, 23, 29, 34];
  // the pair as the reader left it: one column, one moment
  const heads = base.map((h, i) => (at.includes(i - 1) ? { ...h, when: { ...h.when, column: base[i - 1].when.column, at: base[i - 1].when.at } } : h));
  const near = (clicks) => at.filter((i) => Math.abs(clicks[i + 1].start - sound[i + 1].start) < 0.1).length;
  expect(near(ask(heads, sound, heardOf(sound), W))).toBe(at.length);
});
