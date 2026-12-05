// THE SECOND OPINION OUTVOTED (note-verdict.js outvoted / judgeNote `again`, wave 4 scanfix). noteCents (note-pitch.js) reads a
// refused note's cents as the median of two-period frames, and also over its whole span at once, by the period and by the
// partials. Where both whole-span readings agree with each other and contradict the frames by more than CENTS.limit, giving
// the note another colour, the note stays grey: design 2221 (cello), a strip-read D4, frames -5.5 c flat (+-3.0), whole +4.9,
// partials +6.1, SwiftF0 +6.4 - the one wrong-way colour on the design scans before this.
import { describe, it, expect } from 'vitest';
import { judgeNote, outvoted, CENTS } from '../src/analysis/note-verdict.js';

// a D4 heard 150 ms: alone, steady, fits its written length, but under the 50-period floor (170 ms) -> today 'too short',
// the second opinion ('short') is asked
const sound = { midi: 62, cents: -5, start: 1, end: 1.15 };
const feature = { iqr: 5, second: 0, over: 0 };
const verdict = (reading) => judgeNote({ printed: 62, press: { sound, sure: true }, feature, stretch: 1, measure: () => reading });
const zone = (c) => (Math.abs(c) < 5 ? 'good' : c > 0 ? 'sharp' : 'flat');

describe('a note-cents colour both whole-span readings contradict is not shown', () => {
  it('the 2221 D4: frames flat, the whole span in tune or sharp by both readings, 10 c away -> grey, not flat', () => {
    expect(verdict({ cents: -5.5, plusMinus: 3.0 }).kind).toBe('flat'); // the frames' reading alone, as before
    const v = verdict({ cents: -5.5, plusMinus: 3.0, witnesses: [4.9, 6.1] });
    expect(v.kind).toBe('grey');
    expect(v.why).toBe('too short to read');
  });
  it('one witness, witnesses that disagree with each other, the same colour, or close by: coloured as before', () => {
    expect(verdict({ cents: -5.5, plusMinus: 3, witnesses: [4.9] }).kind).toBe('flat');         // one reading is not a vote
    expect(verdict({ cents: -5.5, plusMinus: 3, witnesses: [1, 12] }).kind).toBe('flat');      // they do not agree with each other
    expect(verdict({ cents: -12, plusMinus: 3, witnesses: [-5.5, -6] }).kind).toBe('flat');    // 6 apart, all flat
    expect(verdict({ cents: -5.2, plusMinus: 3, witnesses: [-4.8, -4.6] }).kind).toBe('flat'); // across the line by 0.4
    expect(verdict({ cents: 2, plusMinus: 3, witnesses: [2 + CENTS.limit, 2 + CENTS.limit] }).kind).toBe('good'); // exactly the limit
  });
  it('outvoted, the rule alone', () => {
    expect(outvoted({ cents: 8, witnesses: [-1, 1] }, zone)).toBe(true);
    expect(outvoted({ cents: 8, witnesses: [-1, 1, 2] }, zone)).toBe(true);
    expect(outvoted({ cents: 8, witnesses: [-1, 9] }, zone)).toBe(false);
    expect(outvoted({ cents: 8 }, zone)).toBe(false);
    expect(outvoted(null, zone)).toBe(false);
  });
});
