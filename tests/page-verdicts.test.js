// The review beside a page colours each sound as the page judged it (src/ui/page-verdicts.js), the pill a press shows
// stands off the line of music (note-press.js pillSpot), and a scanned page says two short lines (scan-summary.js).
// Wave 3 tuning polish, points 1, 4 and 6.
import { afterEach, describe, it, expect, vi } from 'vitest';
import { judgeNote } from '../src/analysis/note-verdict.js';
import {
  MARK, publishPageVerdicts, clearPageVerdicts, pageVerdictOf, momentHue, noteHue, noteMark, closeUpWords,
  watchPageVerdicts, notAnotherNote,
} from '../src/ui/page-verdicts.js';
import { pillSpot, pillPlace } from '../src/ui/note-press.js';
import { scanShortLines } from '../src/ui/scan-summary.js';

const sound = (midi, cents, start, end = start + 0.5) => ({ midi, cents, start, end });
const verdictOn = (printed, s, over = {}) => judgeNote({
  printed, press: { sound: s, sure: true }, feature: { iqr: 5, second: 0, over: 0 }, stretch: 1, ...over,
});

afterEach(() => clearPageVerdicts());

describe('the review colours a sound as the page beside it does', () => {
  it('without a page, every sound is coloured by its own cents, as before', () => {
    const s = sound(69, 30, 1);
    expect(pageVerdictOf(s)).toBeUndefined();
    expect(noteHue(s)).toBe('sharp');
    expect(momentHue(s, -20)).toBe('flat');
    expect(noteMark(s)).toBeNull();
    expect(closeUpWords(s)).toBeNull();
  });

  it('a sound 60 cents sharp of a printed E is the page\'s wrong note, grey with a cross, not "40 flat"', () => {
    // the segmenter writes it as an F, 40 cents flat; nearest-semitone colouring made it blue
    const played = sound(65, -40, 2);
    expect(noteHue(played)).toBe('flat');
    publishPageVerdicts(new Map([['n1', verdictOn(64, played)]]));
    expect(pageVerdictOf(played).kind).toBe('wrong');
    expect(noteHue(played)).toBe('none');
    expect(momentHue(played, -40)).toBe('none');
    expect(noteMark(played)).toBe('✕');
    expect(closeUpWords(played)).toBe('✕ written E4');
  });

  it('a sound the page greyed (too short) is grey in the graph, and says why', () => {
    const short = sound(72, 20, 3, 3.09);
    publishPageVerdicts(new Map([['n', judgeNote({ printed: 72, press: { sound: short, sure: true }, feature: { iqr: 5, second: 0, over: 0 }, stretch: 1 })]]));
    expect(noteHue(short)).toBe('none');
    expect(closeUpWords(short)).toBe('not judged: too short to read');
  });

  it('a sound the page coloured keeps the page\'s word, and its moments are coloured by their cents', () => {
    const good = sound(67, -16, 4);
    publishPageVerdicts(new Map([['n', verdictOn(67, good)]]));
    expect(noteHue(good)).toBe('flat');
    expect(momentHue(good, 2)).toBe('good');
    expect(closeUpWords(good)).toBeNull();
  });

  it('with a page, a sound no printed note sends a press to is grey, and so is a moment in no sound', () => {
    publishPageVerdicts(new Map([['n', verdictOn(67, sound(67, 3, 4))]]));
    const extra = sound(70, 3, 9);
    expect(pageVerdictOf(extra)).toBeNull();
    expect(noteHue(extra)).toBe('none');
    expect(momentHue(null, 2)).toBe('none');
    expect(closeUpWords(extra)).toBe('not on the page, not judged');
  });

  it('finds a COPY of the sound (the scan review\'s notes are copies), by start and pitch', () => {
    const s = sound(64, 12, 1.2345);
    publishPageVerdicts(new Map([['n', verdictOn(64, s)]]));
    expect(noteHue({ ...s })).toBe('sharp');
    expect(pageVerdictOf({ ...s, start: 1.2345 + 4e-4 }).kind).toBe('sharp');
    expect(pageVerdictOf({ ...s, start: 1.24 })).toBeNull();
  });

  it('an octave out and a semitone question carry the same mark everywhere', () => {
    const up = sound(76, 0, 5);
    const near = sound(65, 0, 6);
    publishPageVerdicts(new Map([
      ['a', verdictOn(64, up)],
      ['b', verdictOn(64, near, { nearMiss: true })],
    ]));
    expect(noteMark(up)).toBe(MARK.octave);
    expect(MARK.octave).toBe('8ve');
    expect(closeUpWords(up)).toBe('8ve written E4');
    expect(noteMark(near)).toBe('?');
  });

  it('an empty page is no page, and a watcher hears every publish', () => {
    const seen = vi.fn();
    const stop = watchPageVerdicts(seen);
    publishPageVerdicts(new Map());
    expect(pageVerdictOf(sound(60, 0, 1))).toBeUndefined();
    publishPageVerdicts(new Map([['n', verdictOn(60, sound(60, 0, 1))]]));
    expect(seen).toHaveBeenCalledTimes(2);
    stop();
    clearPageVerdicts();
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe('the pill a press shows covers no note', () => {
  // a staff from y 100 to 140 with notes on it, a cross over one at 84-96, and the next staff's notes at 180-200
  const band = { top: 84, bottom: 150 };
  const heads = [
    { left: 90, top: 120, right: 102, bottom: 130 }, { left: 110, top: 110, right: 122, bottom: 120 },
    { left: 112, top: 84, right: 120, bottom: 96 },
    { left: 95, top: 180, right: 107, bottom: 190 }, { left: 140, top: 186, right: 152, bottom: 196 },
  ];
  const overlaps = (y, h, x, w) => heads.some((o) => o.right > x - w / 2 && o.left < x + w / 2 && o.bottom > y && o.top < y + h);

  it('stands above the line of music, clear of its notes and marks', () => {
    const top = pillSpot({ x: 110, w: 100, h: 24, band, obstacles: heads });
    expect(top + 24).toBeLessThanOrEqual(band.top);
    expect(overlaps(top, 24, 110, 100)).toBe(false);
  });

  it('goes under the line, clear of the next one, where there is no room above', () => {
    const top = pillSpot({ x: 110, w: 100, h: 24, band, obstacles: heads, top: 70 });
    expect(top).toBeGreaterThanOrEqual(band.bottom);
    expect(overlaps(top, 24, 110, 100)).toBe(false);
  });

  it('steps past a note in the way rather than sitting on it', () => {
    const above = [...heads, { left: 100, top: 50, right: 112, bottom: 62 }];
    const top = pillSpot({ x: 110, w: 100, h: 24, band, obstacles: above });
    expect(above.some((o) => o.right > 60 && o.left < 160 && o.bottom > top && o.top < top + 24)).toBe(false);
  });
});

describe('a scanned page says one or two plain lines', () => {
  const refused = { timing: { bars: 11 }, notesJudged: 0, perNote: [], bars: [] };
  it('how many notes landed, what the dashed ones are, and that the rhythm was not judged', () => {
    const lines = scanShortLines({ played: 24, unmarked: 0, quiet: 8, rhythm: refused });
    expect(lines).toEqual(['24 notes placed on the page.', 'Rhythm: not judged on this page.']);
    expect(lines.join(' ')).not.toMatch(/EQUAL|division|stretch/);
  });
  it('says the notes not found, the octave, and the written verdicts where there are some', () => {
    const judged = { timing: { bars: 4 }, notesJudged: 3, perNote: [{ verdict: 'on' }, { verdict: 'late' }, { verdict: 'on' }] };
    expect(scanShortLines({ played: 30, unmarked: 4, octaveShift: 12, rhythm: judged })).toEqual([
      '26 notes placed on the page, 4 not found on it. Heard an octave below the page.',
      'Rhythm: 2 on time, 1 late, 0 early.',
    ]);
  });
  it('one line when there is no rhythm to speak of', () => {
    expect(scanShortLines({ played: 1 })).toEqual(['1 note placed on the page.']);
  });
});

describe('a sound the page marks as another note has no cents anywhere beside the page (minor 2)', () => {
  it('says the played and the printed names, and only for wrong, octave and semitone sounds', () => {
    const wrong = sound(70, -40, 1); const ok = sound(69, 3, 3); const oct = sound(81, 0, 5);
    publishPageVerdicts([verdictOn(69, wrong), verdictOn(69, ok), verdictOn(69, oct)]);
    expect(notAnotherNote(ok)).toBeNull();
    const w = notAnotherNote(wrong);
    expect(w.short).toBe('A#4 · ✕ written A4');
    expect(w.spoken).toBe('played A#4, written A4');
    expect(w.spoken).not.toMatch(/cent|flat|sharp/);
    expect(notAnotherNote(oct).spoken).toMatch(/A5, written A4, an octave out/);
  });
  it('is null with no page', () => { expect(notAnotherNote(sound(70, 0, 1))).toBeNull(); });
});

describe('the pill slides along a short line rather than sit on a mark or the title (minor 1)', () => {
  it('no free strip above or below: it moves sideways to the nearest clear place', () => {
    // 36 px strip above the staff, a mark in it right over the note and the title further along; host ends under the staff
    const obstacles = [{ left: 100, top: 20, right: 110, bottom: 34 }, { left: 400, top: 2, right: 520, bottom: 24 }];
    const at = pillPlace({ x: 105, w: 100, h: 28, band: { top: 20, bottom: 100 }, obstacles, bottom: 112, lo: 54, hi: 900 });
    const hit = obstacles.some((o) => o.right > at.x - 50 && o.left < at.x + 50 && o.bottom > at.top && o.top < at.top + 28);
    expect(hit).toBe(false);
  });
});

// wave 3 codefix review, real 2218 at 390 px: a line of music every ~41 px and rings in every gap, so no strip near the
// pressed note was clear and every pill went to the one clear band, over the first line: 26-469 px from the note, off the
// screen for presses lower down. The pill stays near the note it answers, covering as few notes as it can.
describe('on a dense phone page the pill stays beside the pressed note', () => {
  // 12 lines of music, 41 px apart, from y 60; the title clear above them at 10-40. Every line: heads across 20-370 every
  // 14 px on its five lines, and every other one poking 14 px above or under the staff into the gaps.
  const lines = Array.from({ length: 12 }, (_, k) => 60 + k * 41);
  const obstacles = [{ left: 20, top: 10, right: 120, bottom: 24 }];
  for (const [k, y0] of lines.entries()) {
    for (let x = 20, i = 0; x < 370; x += 14, i++) {
      const y = y0 + ((i * 7 + k) % 5) * 2.5 + (i % 2 ? (i % 4 === 1 ? -14 : 14) : 0);
      obstacles.push({ left: x - 5, top: y - 4, right: x + 5, bottom: y + 4 });
    }
  }
  const covered = (at, w, h) => obstacles.filter((o) => o.right > at.x - w / 2 && o.left < at.x + w / 2 && o.bottom > at.top && o.top < at.top + h).length;
  it('for a press on every line, in the gap beside its line (not a line further), and on the host', () => {
    const w = 130; const h = 28;
    for (const y0 of lines) {
      const band = { top: y0 - 18, bottom: y0 + 28 };
      const at = pillPlace({ x: 200, w, h, band, obstacles, bottom: 560, lo: w / 2 + 4, hi: 390 - w / 2 - 4 });
      const gap = at.top + h <= band.top ? band.top - (at.top + h) : at.top >= band.bottom ? at.top - band.bottom : 0;
      expect(gap, `line at ${y0}: pill at ${at.top}`).toBeLessThanOrEqual(h / 2 + 6);
      expect(at.top).toBeGreaterThanOrEqual(2);
      // never on the pressed line itself (its notes, the pressed one among them), while a gap beside it is in reach
      expect(at.top + h <= band.top || at.top >= band.bottom, `line at ${y0}: pill ${at.top}-${at.top + h} on the line ${band.top}-${band.bottom}`).toBe(true);
      // covering a few heads in the gap beside its line is the price: no more than any place in that gap would (every 6 px
      // across, 2 px down; the gap reaches half a pill past the plain place above or under the line)
      let fewest = Infinity;
      for (let x = w / 2 + 4; x <= 390 - w / 2 - 4; x += 6) {
        for (let y = Math.max(2, band.top - 6 - h - h / 2); y <= Math.min(560 - h, band.bottom + 6 + h / 2); y += 2) if (y + h <= band.top || y >= band.bottom) fewest = Math.min(fewest, covered({ x, top: y }, w, h));
      }
      expect(covered(at, w, h), `line at ${y0}`).toBeLessThanOrEqual(fewest);
    }
  });
  it('stays inside the rows given as seen (the window), not above them', () => {
    const band = { top: lines[8] - 18, bottom: lines[8] + 28 };
    const at = pillPlace({ x: 200, w: 130, h: 28, band, obstacles, top: lines[8] - 30, bottom: 560, lo: 69, hi: 321 });
    expect(at.top).toBeGreaterThanOrEqual(lines[8] - 30);
  });
});

describe('a press on another note and the fix strip (wave 3 codefix review: Undo went with any press)', () => {
  it('takes back a question, leaves an answer and its Undo', async () => {
    const { closeQuestionOf } = await import('../src/ui/click-fix.js');
    const strip = (asking) => ({ asking, hidden: 0, hide() { this.hidden += 1; } });
    const asking = strip(true); const done = strip(false);
    closeQuestionOf(asking); closeQuestionOf(done); closeQuestionOf(null);
    expect(asking.hidden).toBe(1);
    expect(done.hidden).toBe(0);
  });
});

