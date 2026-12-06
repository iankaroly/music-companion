// The colours follow the PRESS, whichever aligner made it (note-verdict.js notationVerdicts / scanVerdicts): the sound a
// note is judged on is the one a press on it plays, and on a scanned page it is judged against the PRINTED pitch.
import { describe, it, expect } from 'vitest';
import { notationVerdicts, scanVerdicts, columnsOf } from '../src/analysis/note-verdict.js';
import { clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { alignScore } from '../src/analysis/align-score.js';

const RATE = 22050;
const hz = (m, c = 0) => 440 * 2 ** ((m - 69 + c / 100) / 12);
const COLOURED = ['good', 'sharp', 'flat'];

// steady readings every 10 ms over each heard note, at the note's own pitch
function readingsFor(notes) {
  const out = [];
  for (const n of notes) for (let t = n.start; t <= n.end; t += 0.01) out.push({ time: t, frequency: hz(n.midi, n.cents), confidence: 0.95, rms: 0.1 });
  return out.sort((a, b) => a.time - b.time);
}

// a bowed-like tone per heard note (for the hybrid aligner, which reads the audio itself)
function render(notes, end) {
  const out = new Float32Array(Math.ceil(end * RATE));
  for (const n of notes) {
    const a = Math.floor(n.start * RATE); const b = Math.min(out.length, Math.floor(n.end * RATE)); const f = hz(n.midi, n.cents);
    for (let i = a; i < b; i++) {
      const t = (i - a) / RATE; const env = Math.min(1, t / 0.02) * Math.min(1, (n.end - i / RATE) / 0.03);
      let s = 0; for (let h = 1; h <= 8; h++) s += Math.sin(2 * Math.PI * f * h * (i / RATE)) / h;
      out[i] += 0.25 * env * s;
    }
  }
  return out;
}

// sixteen quarter notes at 0.5 s a beat; the take plays them legato, 8 cents sharp, but plays a G for the 7th (an E)
const MIDIS = [60, 62, 64, 65, 67, 69, 64, 65, 64, 62, 60, 62, 64, 65, 67, 69];
const SCORE = MIDIS.map((midi, k) => ({ id: `n${k}`, midi, onsetBeats: k, durBeats: 1, measure: 1 + Math.floor(k / 4) }));
const BEAT = 0.5;
const TAKE = MIDIS.map((midi, k) => ({ midi: k === 6 ? 67 : midi, cents: 8, start: 0.3 + k * BEAT, end: 0.3 + (k + 1) * BEAT - 0.02 }));
const READINGS = readingsFor(TAKE);

function attemptsOf(take = TAKE) {
  return alignScore(take, SCORE).attempts;
}

describe('notation: one source of truth per note, the playing the press goes to', () => {
  it('with the old click route, a clean match is judged on its own sound and the wrong note says so', () => {
    const attempts = attemptsOf();
    const clicks = clicksFromAlignment(attempts);
    const v = notationVerdicts({ attempts, clicks, heard: TAKE, readings: READINGS });
    expect(v.get('n0').kind).toBe('sharp');
    expect(Math.round(v.get('n0').cents)).toBe(8);
    expect(v.get('n0').sound).toBe(TAKE[0]);
    // the G played for the E: the press goes to a moment inside that G (a demoted pair), the two routes agree on it
    expect(clicks.get('n6').estimated).toBe(true);
    expect(v.get('n6').kind).toBe('wrong');
    expect(v.get('n6').played).toBe('G4');
    expect(v.get('n6').printed).toBe('E4');
  });

  it('the click route, not the pairing, decides which sound a note is judged on', () => {
    const attempts = attemptsOf();
    // a route that sends the press for n2 to the sound the pairing gave n3 (as the path with jumps can)
    const clicks = clicksFromAlignment(attempts);
    clicks.set('n2', { start: TAKE[3].start, estimated: false });
    const v = notationVerdicts({ attempts, clicks, heard: TAKE, readings: READINGS });
    expect(attempts.find((a) => a.scoreNoteId === 'n2').verdict).toBe('match');   // what the pairing said
    expect(v.get('n2').kind).toBe('wrong');                                      // what the press plays: an F for an E
    expect(v.get('n2').sound).toBe(TAKE[3]);
    // and a route that finds no time for a note leaves it with no verdict, whatever the pairing heard there
    clicks.delete('n4');
    expect(notationVerdicts({ attempts, clicks, heard: TAKE, readings: READINGS }).get('n4').kind).toBe('none');
  });

  it('a press placed on a guessed moment outside the paired sound gives no verdict (the old pairing used to mark it)', () => {
    const attempts = attemptsOf();
    const clicks = clicksFromAlignment(attempts);
    clicks.set('n6', { start: TAKE[6].start - 0.2, estimated: true, uncertain: true });
    expect(attempts.find((a) => a.scoreNoteId === 'n6').verdict).toBe('wrong');
    expect(notationVerdicts({ attempts, clicks, heard: TAKE, readings: READINGS }).get('n6').kind).toBe('none');
  });

  // THE SAME RULE FOR EVERY ALIGNER. 'jumps' (jump-path.js, merged from w3-sync) runs the path itself here: before the
  // merge clicksFromAlignment took the name it did not know as the old estimate, and the check below that the path's
  // own answer (every playing in `times`) came back is what fails if it ever does again.
  for (const aligner of ['old', 'hybrid', 'jumps', 'jumps+attack']) {
    it(`${aligner}: every judged note is judged on the sound its press starts at, and a note with no press on nothing`, () => {
      // the take skips beats 9-11 (nothing heard there), so the aligners have gaps to fill
      const take = TAKE.filter((_, k) => k < 9 || k > 11);
      const attempts = attemptsOf(take);
      const audio = { samples: render(take, 0.3 + 17 * BEAT), sampleRate: RATE };
      const options = aligner === 'old' ? undefined
        : aligner === 'jumps+attack' ? { aligner: 'jumps', jumps: { attack: true }, audio, heard: take }
          : { aligner, audio, hybrid: { confirmRise: 0.1 }, heard: take };
      const clicks = clicksFromAlignment(attempts, options);
      if (aligner.startsWith('jumps')) expect([...clicks.values()].every((c) => Array.isArray(c.times))).toBe(true);
      const v = notationVerdicts({ attempts, clicks, heard: take, readings: readingsFor(take) });
      let judged = 0;
      for (const a of attempts.filter((x) => (x.pass ?? 0) === 0)) {
        const verdict = v.get(a.scoreNoteId); const click = clicks.get(a.scoreNoteId);
        if (!click) { expect(verdict.kind).toBe('none'); continue; }
        if (COLOURED.includes(verdict.kind)) {
          judged += 1;
          expect(click.estimated).toBeFalsy();
          expect(Math.abs(verdict.sound.start - click.start)).toBeLessThan(1e-3);
          expect(verdict.sound.midi).toBe(a.score.midi);
        }
        // a verdict is on a sound the press plays: from inside it, or (a guess under 'jumps', scan-sync.js) from at most half
        // the path's frame before the sound the pairing gave the note, which the click names (`toward`)
        if (verdict.kind !== 'none' && click.start < verdict.sound.start - 1e-3) {
          expect(click.estimated).toBe(true);
          expect(click.toward).toBe(verdict.sound.start);
          expect(verdict.sound.start - click.start).toBeLessThanOrEqual(0.093 + 1e-9);
          expect(COLOURED).not.toContain(verdict.kind);
        }
      }
      expect(judged).toBeGreaterThan(8);
    });
  }
});

describe('a scanned page: against the PRINTED pitch, from the press', () => {
  // five heads on one staff, a column each; the path took the last one in another clef than the page (estimated)
  const heads = [60, 62, 64, 65, 67].map((midi, k) => ({ page: 0, staff: 0, x: 0.1 + k * 0.1, y: 0.5, space: 0.01, midi, matchMidi: midi }));
  const played = [
    { midi: 60, cents: 4, start: 0.5, end: 0.98 },
    { midi: 63, cents: 45, start: 1.0, end: 1.48 },   // 55 cents sharp of the printed D: the segmenter calls it D#4 +45
    { midi: 63, cents: -40, start: 1.5, end: 1.98 },  // 60 cents flat of the printed E: "D#4 -40"
    { midi: 65, cents: -12, start: 2.0, end: 2.48 },
    { midi: 67, cents: 0, start: 2.5, end: 2.98 },
  ];
  const marks = played.map((note, k) => ({ ...heads[k], headIndex: k, note, index: k, estimated: k === 4 }));
  const clicks = played.map((n) => ({ start: n.start, estimated: false, times: [{ start: n.start, estimated: false, pass: 0 }] }));
  const readings = readingsFor(played);

  it('a note a semitone off the printed one is not given cents from its neighbour: it is asked about, with both names', () => {
    const v = scanVerdicts({ heads, marks, clicks, played, readings });
    expect(v.get(0).kind).toBe('good');
    expect(v.get(1).kind).toBe('near');       // was "sharp, +45" from the nearest semitone
    expect(v.get(1).played).toBe('D#4');
    expect(v.get(1).printed).toBe('D4');
    expect(v.get(2).kind).toBe('near');       // was "flat, -40"
    expect(v.get(3).kind).toBe('flat');
    expect(Math.round(v.get(3).cents)).toBe(-12);
    expect(v.get(4).kind).toBe('grey');       // the name was only estimated
    expect(v.get(4).why).toBe('the name on the page is a guess');
  });

  it('a ring follows the press: no press time, no verdict; a press on another sound, that sound', () => {
    const v = scanVerdicts({ heads, marks, clicks: [null, ...clicks.slice(1)], played, readings });
    expect(v.get(0).kind).toBe('none');
    const moved = [...clicks]; moved[3] = { start: played[0].start, estimated: false };
    expect(scanVerdicts({ heads, marks, clicks: moved, played, readings }).get(3).kind).toBe('wrong');
  });

  it('a take played an octave down throughout is judged at the pitch it sounds', () => {
    const down = played.map((n) => ({ ...n, midi: n.midi - 12 }));
    const v = scanVerdicts({ heads, marks: marks.map((m, k) => ({ ...m, note: down[k] })), clicks, played: down, readings: readingsFor(down), octaveShift: 12 });
    expect(v.get(3).kind).toBe('flat');
  });

  it('a printed column is one step of the scan\'s time, the heads of a chord share it', () => {
    const chord = [{ page: 0, staff: 0, x: 0.1, space: 0.01 }, { page: 0, staff: 0, x: 0.101, space: 0.01 }, { page: 0, staff: 0, x: 0.2, space: 0.01 }, { page: 0, staff: 1, x: 0.2, space: 0.01 }];
    expect(columnsOf(chord)).toEqual([0, 0, 1, 2]);
  });
});
