// A MusicXML part that says it sounds at another pitch than it is printed (<transpose>): a clarinet's, a horn's, a guitar's. Played
// right it is right (align-score.js alignPart), its cents are of the pitch that sounds and its names are the page's.
import { describe, it, expect } from 'vitest';
import { clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { notationVerdicts } from '../src/analysis/note-verdict.js';
import { alignPart, alignScore } from '../src/analysis/align-score.js';
import { parseScore } from '../src/analysis/musicxml.js';

const hz = (m, c = 0) => 440 * 2 ** ((m - 69 + c / 100) / 12);
const readingsFor = (notes) => notes.flatMap((n) => Array.from({ length: Math.round((n.end - n.start) * 100) + 1 }, (_, i) => ({ time: n.start + i / 100, frequency: hz(n.midi, n.cents), confidence: 0.95, rms: 0.1 })));

describe("a MusicXML file's own <transpose>", () => {
  const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  const steps = [0, 2, 4, 3, 1, 5, 4, 2, 0, 1, 3, 5, 6, 4, 2, 1];
  const xmlNote = (s) => `<note><pitch><step>${LETTERS[s]}</step><octave>4</octave></pitch><duration>1</duration></note>`;
  const bar = (n, inside, attributes = '') => `<measure number="${n}">${attributes ? `<attributes>${attributes}</attributes>` : ''}${inside}</measure>`;
  const T = (chromatic, octave = null) => `<transpose><chromatic>${chromatic}</chromatic>${octave === null ? '' : `<octave-change>${octave}</octave-change>`}</transpose>`;
  const file = (bars) => `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Clarinet</part-name></score-part></part-list><part id="P1">${bars}</part></score-partwise>`;
  const four = (n) => steps.slice(n * 4, n * 4 + 4).map(xmlNote).join('');
  const part = (first, third = '') => parseScore(file([0, 1, 2, 3].map((n) => bar(n + 1, four(n), n === 0 ? `<divisions>1</divisions>${first}` : n === 2 ? third : '')).join(''))).notes;

  it('is read, with its octaves, from the bar it stands in on, and a repeat goes back to the one that stood there', () => {
    expect(part('').every((n) => !('transpose' in n))).toBe(true);
    expect(part(T(-2)).map((n) => n.transpose)).toEqual(Array(16).fill(-2));
    expect(part(T(-2, -1))[0].transpose).toBe(-14);
    expect(part(T(-2), T(-3)).map((n) => n.transpose)).toEqual([...Array(8).fill(-2), ...Array(8).fill(-3)]);
    const back = '<barline location="right"><repeat direction="backward"/></barline>';
    const from = '<barline location="left"><repeat direction="forward"/></barline>';
    const twice = parseScore(file(bar(1, four(0), `<divisions>1</divisions>${T(-2)}`) + bar(2, from + four(1)) + bar(3, four(2) + back, T(-3)))).notes;
    expect(twice.map((n) => n.transpose)).toEqual([-2, -2, -3, -2, -3].flatMap((t) => [t, t, t, t]));
  });

  it('a page played right is right: every note matched and coloured by its own cents, under its printed name', () => {
    const notes = part(T(-2)); const take = notes.map((n, i) => ({ midi: n.midi - 2, cents: 11, start: 0.3 + i * 0.5, end: 0.3 + i * 0.5 + 0.48 }));
    take[6] = { ...take[6], midi: take[6].midi + 4 };
    expect(alignScore(take, notes).attempts.filter((a) => a.verdict === 'match').length).toBeLessThan(8); // as it was
    const aligned = alignPart(take, notes);
    expect(aligned.attempts.filter((a) => a.verdict === 'match')).toHaveLength(15);
    expect(aligned.attempts.every((a, i) => a.score === notes[i])).toBe(true);
    const clicks = clicksFromAlignment(aligned.attempts);
    const v = notationVerdicts({ attempts: aligned.attempts, clicks, heard: take, readings: readingsFor(take), family: 'winds' });
    expect([v.get(notes[2].id).kind, Math.round(v.get(notes[2].id).cents), v.get(notes[2].id).printed]).toEqual(['sharp', 11, 'G4']);
    expect([v.get(notes[6].id).kind, v.get(notes[6].id).printed, v.get(notes[6].id).played]).toEqual(['wrong', 'G4', 'B4']);
  });

  it('a press on it goes where the same music printed as it sounds would send it, whichever aligner is asked', () => {
    const notes = part(T(-2)); const take = notes.map((n, i) => ({ midi: n.midi - 2, cents: 0, start: 0.3 + i * 0.5, end: 0.3 + i * 0.5 + 0.48 }));
    const heard = take.filter((_, i) => i !== 5 && i !== 6 && i !== 10); // three the segmenter lost: only the audio knows
    const samples = new Float32Array(9 * 22050);
    for (const n of take) for (let i = Math.floor(n.start * 22050); i < n.end * 22050; i++) {
      const t = i / 22050 - n.start; const env = Math.min(1, t / 0.02) * Math.min(1, (n.end - n.start - t) / 0.03);
      for (let h = 1; h <= 6; h++) samples[i] += 0.2 * Math.max(0, env) * Math.sin(2 * Math.PI * hz(n.midi) * h * t) / h;
    }
    const sounding = notes.map(({ transpose, ...n }) => ({ ...n, midi: n.midi + transpose }));
    for (const aligner of ['hybrid', 'jumps']) {
      const options = { aligner, audio: { samples, sampleRate: 22050 } };
      const at = (list) => [...clicksFromAlignment(alignPart(heard, list).attempts, options)];
      expect(at(notes)).toEqual(at(sounding));
      expect(at(notes)).toHaveLength(16);
    }
  });

  it('played at the printed pitch all the same, it is a part at the printed pitch; and a file without one is alignScore', () => {
    const notes = part(T(-2)); const take = notes.map((n, i) => ({ midi: n.midi, cents: 0, start: i, end: i + 0.9 }));
    const aligned = alignPart(take, notes);
    expect(aligned.attempts.every((a) => a.verdict === 'match' && !a.score.transpose)).toBe(true);
    expect(alignPart(take, part(''))).toEqual(alignScore(take, part('')));
  });

  it("a guitar's or a double bass's octave is not a page of octave mistakes", () => {
    const notes = part(T(0, -1)); const take = notes.map((n, i) => ({ midi: n.midi - 12, cents: 0, start: i, end: i + 0.9 }));
    expect(alignPart(take, notes).attempts.every((a) => a.verdict === 'match')).toBe(true);
  });
});
