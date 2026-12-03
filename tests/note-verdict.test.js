// What one printed note says about how it was played (src/analysis/note-verdict.js): every rule of the cents bench's
// gate greys the note it is for, the sound judged is the one a press goes to, and the printed note is the reference.
import { describe, it, expect } from 'vitest';
import { GATE, floorMs, isLowPart, centsFrom, soundFeatures, stretchOf, pressSound, judgeNote, sayVerdict } from '../src/analysis/note-verdict.js';
import { stretchOf as benchStretch, floorMs as benchFloor } from '../tools/cents-bench-math.mjs';

const note = (midi, cents, start, end, extra = {}) => ({ midi, cents, start, end, ...extra });
// a clean, long, steady note: everything the gate asks for
const sure = (sound) => ({ sound, sure: true });
const clean = { iqr: 8, second: 0, over: 0 };
const ok = (over = {}) => ({ printed: 64, press: sure(note(64, 12, 1, 1.5)), feature: clean, stretch: 1, ...over });

describe('the gate, one rule at a time', () => {
  it('a long, steady, lone note of the printed pitch that fits its written length is coloured by its cents', () => {
    expect(judgeNote(ok()).kind).toBe('sharp');
    expect(judgeNote(ok({ press: sure(note(64, -9, 1, 1.5)) })).kind).toBe('flat');
    expect(judgeNote(ok({ press: sure(note(64, 2, 1, 1.5)) })).kind).toBe('good');
  });
  it('short: under 50 periods of the printed pitch (and never under 100 ms) is grey', () => {
    // E4 = 329.6 Hz: 50 periods = 152 ms
    expect(floorMs(64)).toBeCloseTo(151.7, 0);
    expect(judgeNote(ok({ press: sure(note(64, 12, 1, 1.14)) })).why).toBe('too short to read');
    expect(judgeNote(ok({ press: sure(note(64, 12, 1, 1.16)) })).kind).toBe('sharp');
    // B5: 50 periods is 51 ms, the 100 ms floor holds
    expect(floorMs(83)).toBe(100);
    expect(judgeNote(ok({ printed: 83, press: sure(note(83, 12, 1, 1.09)) })).kind).toBe('grey');
  });
  it('low: below C3, or any note of a low-string part, needs 80 periods (cello at 50-80 read 12.5 c p90)', () => {
    // G2 = 98 Hz: 50 periods 510 ms, 80 periods 816 ms
    const g2 = (end) => ok({ printed: 43, press: sure(note(43, 12, 1, end)) });
    expect(judgeNote(g2(1.7)).kind).toBe('grey');
    expect(judgeNote(g2(1.85)).kind).toBe('sharp');
    // the bench's own 50-period floor would have kept the 700 ms one
    expect(benchFloor(43)).toBeLessThan(700);
    // D4 in a cello part: 80 periods (272 ms), not 50 (170 ms)
    expect(judgeNote(ok({ printed: 62, press: sure(note(62, 12, 1, 1.22)) })).kind).toBe('sharp');
    expect(judgeNote(ok({ printed: 62, lowPart: true, press: sure(note(62, 12, 1, 1.22)) })).kind).toBe('grey');
    expect(isLowPart([62, 50, 70], 'strings')).toBe(true);
    expect(isLowPart([55, 70], 'strings')).toBe(false);   // a violin part
    expect(isLowPart([40, 50], 'winds')).toBe(false);
  });
  it('not alone: a second-voice note, a second pitch in > 30% of readings, or > 30% under another heard note is grey', () => {
    expect(judgeNote(ok({ press: sure(note(64, 12, 1, 1.5, { chord: true })) })).kind).toBe('grey');
    expect(judgeNote(ok({ feature: { ...clean, second: 0.31 } })).kind).toBe('grey');
    expect(judgeNote(ok({ feature: { ...clean, over: 0.31 } })).kind).toBe('grey');
    expect(judgeNote(ok({ feature: { ...clean, second: 0.3, over: 0.3 } })).kind).toBe('sharp');
    expect(judgeNote(ok({ feature: null })).kind).toBe('grey');
  });
  it('unsteady: IQR of 40 cents or more, or too few readings to say, is grey', () => {
    expect(judgeNote(ok({ feature: { ...clean, iqr: 40 } })).kind).toBe('grey');
    expect(judgeNote(ok({ feature: { ...clean, iqr: null } })).kind).toBe('grey');
    expect(judgeNote(ok({ feature: { ...clean, iqr: 39.9 } })).kind).toBe('sharp');
  });
  it('heard longer or shorter than written (stretch outside 0.7-1.3, or unknown) is grey', () => {
    expect(judgeNote(ok({ stretch: 1.31 })).kind).toBe('grey');
    expect(judgeNote(ok({ stretch: 0.69 })).kind).toBe('grey');
    expect(judgeNote(ok({ stretch: null })).kind).toBe('grey');
    expect(judgeNote(ok({ stretch: 0.7 })).kind).toBe('sharp');
  });
  it('low brass is grey however clean (the tuba read +12..+22 c sharp of the truth under every gate)', () => {
    const tuba = ok({ printed: 40, family: 'brass', press: sure(note(40, 12, 1, 3)) });
    expect(judgeNote(tuba).why).toBe('low brass cannot be read to the cent');
    expect(judgeNote({ ...tuba, family: 'strings' }).kind).toBe('sharp');
  });
  it('a name the page reader only estimated is grey', () => {
    expect(judgeNote(ok({ nameSure: false })).kind).toBe('grey');
    expect(judgeNote(ok({ printed: null })).kind).toBe('grey');
  });
  it('a press on a guessed moment is not judged to the cent', () => {
    expect(judgeNote(ok({ press: { sound: note(64, 12, 1, 1.5), sure: false } })).kind).toBe('grey');
  });
});

describe('against the PRINTED note, not the nearest semitone', () => {
  it('60 cents sharp of an E is not "an F, 40 flat": it is the wrong note, with both names', () => {
    // the segmenter writes it as F4 -40 (cents-bench src-cases A)
    const v = judgeNote(ok({ press: sure(note(65, -40, 1, 1.5)) }));
    expect(v.kind).toBe('wrong');
    expect(v.tone).toBe('grey');
    expect(sayVerdict(v)).toBe('E4 · played F4');
  });
  it('a semitone off on a page read off a photograph is a question, an octave says so', () => {
    expect(judgeNote(ok({ nearMiss: true, press: sure(note(65, 0, 1, 1.5)) })).kind).toBe('near');
    expect(judgeNote(ok({ press: sure(note(76, 0, 1, 1.5)) })).kind).toBe('octave');
    expect(judgeNote(ok({ press: sure(note(67, 0, 1, 1.5)) })).kind).toBe('wrong');
  });
  it('a take played an octave down throughout is judged against the pitch it sounds at', () => {
    const v = judgeNote(ok({ printed: 76, intended: 64 }));
    expect(v.kind).toBe('sharp');
    expect(v.printed).toBe('E5');
  });
  it('the cents of the note are taken against the A the take was heard at (the notes carry it)', () => {
    // at A=442 an E4 heard at 332.2 Hz is written midi 64 +3 by the segmenter; nothing here re-reads A=440
    expect(centsFrom(note(64, 3, 0, 1), 64)).toBe(3);
    expect(centsFrom(note(65, -40, 0, 1), 64)).toBe(60);
  });
});

describe('the sound a press goes to, whichever aligner placed it', () => {
  const a = note(60, 5, 1.0, 1.4); const b = note(62, 5, 1.5, 1.9); const c = note(64, 5, 2.0, 2.4);
  const heard = [a, b, c];
  it('a press on a heard start is that sound, sure', () => {
    expect(pressSound({ start: 1.5, estimated: false }, heard)).toEqual({ sound: b, sure: true });
  });
  it('not the sound the pairing gave: a route that put the press elsewhere is followed', () => {
    // the pairing gave this note `a`; the click route (hybrid, jumps) says the press goes to `c`
    expect(pressSound({ start: 2.0, estimated: false }, heard, { paired: a }).sound).toBe(c);
  });
  it('a guessed moment inside the paired sound is that sound, unsure; anywhere else nothing', () => {
    expect(pressSound({ start: 1.2, estimated: true }, heard, { paired: a })).toEqual({ sound: a, sure: false });
    expect(pressSound({ start: 1.7, estimated: true }, heard, { paired: a })).toBe(null);
    expect(pressSound({ start: 1.5, estimated: true }, heard)).toBe(null);
    expect(pressSound(null, heard)).toBe(null);
    expect(pressSound({ start: null }, heard)).toBe(null);
  });
  it('a guess just before the paired sound that the route says it reaches (`toward`) is that sound, unsure; nothing else', () => {
    // scan-clicks.js 'reach': the press plays the gap or the tail before, then the paired sound
    expect(pressSound({ start: 1.45, estimated: true, toward: 1.5 }, heard, { paired: b })).toEqual({ sound: b, sure: false });
    expect(pressSound({ start: 1.45, estimated: true }, heard, { paired: b })).toBe(null);
    expect(pressSound({ start: 1.45, estimated: true, toward: 1.5 }, heard, { paired: a })).toBe(null); // not the sound it reaches
    expect(pressSound({ start: 1.95, estimated: true, toward: 1.5 }, heard, { paired: b })).toBe(null); // after it: plays the next
  });
});

describe('what the readings say about a note (as the bench measures it)', () => {
  const hz = (midi, cents = 0) => 440 * 2 ** ((midi - 69 + cents / 100) / 12);
  const readingsOf = (from, to, f, extra = {}) => {
    const out = []; for (let t = from; t <= to; t += 0.01) out.push({ time: t, frequency: f(t), confidence: 0.95, rms: 0.1, ...extra });
    return out;
  };
  it('a steady note has a small IQR, a wobbly one a large one, and readings of another pitch do not count', () => {
    const n1 = note(64, 0, 0, 0.5); const n2 = note(64, 0, 1, 1.5);
    const rs = [...readingsOf(0, 0.5, () => hz(64, 3)), ...readingsOf(1, 1.5, (t) => hz(64, 60 * Math.sin(40 * t))),
      { time: 0.25, frequency: hz(76), confidence: 0.95 }];
    const f = soundFeatures([n1, n2], rs);
    expect(f.get(n1).iqr).toBeLessThan(1);
    expect(f.get(n2).iqr).toBeGreaterThan(40);
    expect(f.get(n1).n).toBe(rs.filter((r) => r.time >= 0 && r.time <= 0.5 && Math.abs(r.frequency - hz(64, 3)) < 1).length);
  });
  it('second = share of readings with a second pitch; over = the most of it another heard note covers', () => {
    const n1 = note(60, 0, 0, 1); const n2 = note(64, 0, 0.5, 1.5, { chord: true });
    const rs = readingsOf(0, 1, () => hz(60), {}).map((r, i) => (i % 2 ? { ...r, secondary: { frequency: hz(64) } } : r));
    const f = soundFeatures([n1, n2], rs);
    expect(f.get(n1).second).toBeCloseTo(0.5, 1);
    expect(f.get(n1).over).toBeCloseTo(0.5, 5);
    expect(f.get(n2).iqr).toBe(null);
  });
  it('the stretch is the bench\'s, to the digit', () => {
    const rows = [{ beats: 0, pair: { start: 0, dur: 500, verdict: 'match' } }, { beats: 1, pair: { start: 0.5, dur: 1000, verdict: 'match' } },
      { beats: 2, pair: null }, { beats: 3, pair: { start: 1.5, dur: 150, verdict: 'match' } }, { beats: 4, pair: { start: 2, dur: 900, verdict: 'wrong' } }, { beats: 6, pair: { start: 3, dur: 900, verdict: 'match' } }];
    expect(stretchOf(rows)).toEqual(benchStretch(rows));
  });
  it('the gate constants are the bench\'s', () => {
    expect(GATE.iqrBelow).toBe(40);
    expect(GATE.fits).toEqual([0.7, 1.3]);
    expect(floorMs(71)).toBeCloseTo(benchFloor(71), 6);   // B4, 50 periods
  });
});
