// A HEAD PLAYED MORE THAN ONCE GETS ITS PRESS ON ITS OWN SOUND (wave 6 presses): the reach rule on every time through
// (scan-clicks.js keep 'each', the path with jumps) and the ring judged on the time through that has a sound
// (note-verdict.js scanVerdicts `playing: 'sounded'`). Both off by default.
import { describe, it, expect } from 'vitest';
import { pairNotes } from '../src/ui/scan-view.js';
import { syncTake } from '../src/analysis/scan-sync.js';
import { scanClicks } from '../src/analysis/scan-clicks.js';
import { scanVerdicts, SCAN_PLAYING } from '../src/analysis/note-verdict.js';

const RATE = 22050;
const hz = (m, c = 0) => 440 * 2 ** ((m - 69 + c / 100) / 12);
const COLOURED = ['good', 'sharp', 'flat'];

// the tone and the forty notes of tests/scan-aligner.test.js
function render(played) {
  const out = new Float32Array(Math.ceil((played[played.length - 1].end + 0.5) * RATE));
  for (const { midi, start, end } of played) {
    const a = Math.floor(start * RATE); const b = Math.min(out.length, Math.floor(end * RATE));
    for (let i = a; i < b; i++) {
      const t = (i - a) / RATE;
      const env = Math.min(1, t / 0.02) * Math.exp(-t * 0.8) * Math.min(1, (b - i) / RATE / 0.03);
      let s = 0;
      for (let h = 1; h <= 8; h++) s += Math.sin(2 * Math.PI * hz(midi) * h * (i / RATE)) / h;
      out[i] += 0.25 * env * s;
    }
  }
  return out;
}
const MIDIS = [57, 60, 64, 62, 65, 59, 69, 67, 71, 66, 64, 72, 70, 62, 57, 68, 65, 73, 61, 60, 67, 63, 70, 58, 66, 69, 74, 62, 71, 59, 64, 68, 61, 72, 65, 57, 63, 69, 60, 66];
function play(order, each = (k) => 0.16 + 0.13 * ((k * 7) % 3)) {
  let t = 0.4; const played = [];
  order.forEach((i, k) => {
    if (i < 0) { t += 0.6; return; }
    const d = each(k);
    played.push({ i, midi: MIDIS[i], start: t, end: t + d });
    t += d;
  });
  return played;
}
const range = (a, b) => Array.from({ length: b - a }, (_, k) => a + k);
const pageOf = () => MIDIS.map((midi, i) => ({
  page: 0, staff: i < 20 ? 0 : 1, x: 0.05 + (i % 20) * 0.04, y: i < 20 ? 0.2 : 0.4, space: 0.01, aspect: 1, midi, matchMidi: midi,
}));
const JUMPS = { minRun: 3, gap: { confirmRise: 0.1 } };

describe("the path with jumps, keep 'each': the reach rule on every time through", () => {
  // a take that goes back: heads 12-23 are played twice
  const played = play([...range(0, 24), -1, ...range(12, 40)]);
  const take = played.map(({ midi, start, end }) => ({ midi, start, end: end - 0.02, cents: 0 }));
  const heads = pageOf();
  const pairing = pairNotes(heads, take);
  const bridge = syncTake({ heads, played: take, pairing });
  const audio = { samples: render(played), sampleRate: RATE };
  const ask = (keep) => scanClicks({ heads, bridge, pairing, options: { aligner: 'jumps', audio, heard: take, jumps: JUMPS, refuse: 'jumps', keep } });
  const before = ask('repeat+reach');
  const after = ask('repeat+reach+each');

  it('a guessed time through just before a sound of its own pitch is told that sound; no time moves', () => {
    expect(after.map((c) => c && [c.start, c.estimated, (c.times ?? []).map((t) => [t.start, t.estimated])]))
      .toEqual(before.map((c) => c && [c.start, c.estimated, (c.times ?? []).map((t) => [t.start, t.estimated])]));
    // before: 'reach' leaves every head played twice out
    expect(before.flatMap((c) => c?.times ?? []).some((t) => Number.isFinite(t.toward))).toBe(false);
    let reached = 0;
    after.forEach((c, i) => {
      for (const t of c?.times ?? []) {
        if (!Number.isFinite(t.toward)) continue;
        reached += 1;
        expect(t.estimated).toBe(true);
        const own = take.find((n) => Math.abs(n.start - t.toward) < 1e-6);
        expect(own.midi).toBe(MIDIS[i]);
        expect(t.toward - t.start).toBeGreaterThan(0);
        expect(t.toward - t.start).toBeLessThanOrEqual(0.093);
      }
      if (c?.times) expect(c.toward).toBe(c.times[0].toward);
    });
    expect(reached).toBeGreaterThan(0);
  });

  it("the ring of such a head is told the sound it plays into (unsure), where without it said nothing", () => {
    const readings = [];
    for (const n of take) for (let t = n.start; t <= n.end; t += 0.01) readings.push({ time: t, frequency: hz(n.midi), confidence: 0.95, rms: 0.1 });
    readings.sort((a, b) => a.time - b.time);
    const judge = (clicks) => scanVerdicts({ heads, marks: pairing.marks, clicks, played: take, readings });
    const was = judge(before); const now = judge(after);
    const gained = after.map((c, i) => (c?.times && Number.isFinite(c.toward) ? i : null)).filter((i) => i !== null);
    expect(gained.length).toBeGreaterThan(0);
    for (const i of gained) {
      expect(was.get(i).kind).toBe('none');
      expect(now.get(i).kind).toBe('grey');
      expect(now.get(i).why).toBe('its place in the recording is a guess');
    }
  });
});

describe("scanVerdicts playing 'sounded': a head played twice is judged on the time through that has its own sound", () => {
  // five heads, a column each, played twice (a repeat); 8 cents sharp throughout
  const heads = [60, 62, 64, 65, 67].map((midi, k) => ({ page: 0, staff: 0, x: 0.1 + k * 0.1, y: 0.5, space: 0.01, midi, matchMidi: midi }));
  const pass = (t0) => heads.map((h, k) => ({ midi: h.midi, cents: 8, start: t0 + k * 0.5, end: t0 + k * 0.5 + 0.48 }));
  const one = pass(0.5); const two = pass(4.0);
  const played = [...one, ...two];
  const readings = [];
  for (const n of played) for (let t = n.start; t <= n.end; t += 0.01) readings.push({ time: t, frequency: hz(n.midi, n.cents), confidence: 0.95, rms: 0.1 });
  readings.sort((a, b) => a.time - b.time);
  const marks = [...one.map((note, k) => ({ headIndex: k, note, estimated: false })), ...two.map((note, k) => ({ headIndex: k, note, estimated: false }))];
  const sure = (n) => ({ start: n.start, estimated: false });
  const clicksWith = (first2, second2) => heads.map((h, k) => {
    const times = [k === 2 ? first2 : sure(one[k]), k === 2 ? second2 : sure(two[k])];
    return { ...times[0], times };
  });

  it('the default is the first time through, as before', () => {
    expect(SCAN_PLAYING).toBe('first');
  });

  it('a first time that is a guess into nothing (a gap of silence) gives way to a later solid one, coloured', () => {
    // head 2's first time is a guess 0.2 s into the silence after the first pass; its second time is its own sound
    const clicks = clicksWith({ start: 3.2, estimated: true }, sure(two[2]));
    expect(scanVerdicts({ heads, marks, clicks, played, readings }).get(2).kind).toBe('none');
    const v = scanVerdicts({ heads, marks, clicks, played, readings, playing: 'sounded' });
    expect(COLOURED).toContain(v.get(2).kind);
    expect(Math.round(v.get(2).cents)).toBe(8);
    expect(v.get(2).sound).toBe(two[2]);
    // every other ring is what it was
    const was = scanVerdicts({ heads, marks, clicks, played, readings });
    for (const k of [0, 1, 3, 4]) expect(v.get(k)).toEqual(was.get(k));
  });

  it('a first time that is only a guess into its own sound gives way to a solid one; a solid first time is kept', () => {
    const guessed = clicksWith({ start: one[2].start + 0.1, estimated: true }, sure(two[2]));
    expect(scanVerdicts({ heads, marks, clicks: guessed, played, readings }).get(2).why).toBe('its place in the recording is a guess');
    expect(COLOURED).toContain(scanVerdicts({ heads, marks, clicks: guessed, played, readings, playing: 'sounded' }).get(2).kind);
    const solid = clicksWith(sure(one[2]), sure(two[2]));
    expect(scanVerdicts({ heads, marks, clicks: solid, played, readings, playing: 'sounded' }).get(2).sound).toBe(one[2]);
  });

  it('never a later time at another pitch: no "played X" where the first time said nothing; a first wrong note stays', () => {
    // head 2's second time lands on head 3's sound (F4 for an E4)
    const clicks = clicksWith({ start: 3.2, estimated: true }, sure(two[3]));
    expect(scanVerdicts({ heads, marks, clicks, played, readings, playing: 'sounded' }).get(2).kind).toBe('none');
    const wrongFirst = clicksWith(sure(one[4]), sure(two[2]));   // a G4 for the E4
    expect(scanVerdicts({ heads, marks, clicks: wrongFirst, played, readings, playing: 'sounded' }).get(2).kind).toBe('wrong');
  });

  it("a later time through that only reaches its own sound (`toward`) is judged on it, unsure", () => {
    const clicks = clicksWith({ start: 3.2, estimated: true }, { start: two[2].start - 0.05, estimated: true, toward: two[2].start });
    const v = scanVerdicts({ heads, marks, clicks, played, readings, playing: 'sounded' });
    expect(v.get(2).kind).toBe('grey');
    expect(v.get(2).why).toBe('its place in the recording is a guess');
    expect(v.get(2).sound).toBe(two[2]);
  });
});

// THE LENGTH TEST OF A LATER TIME THROUGH TAKES ITS TEMPO FROM THE NEAREST LATER SOUND (wave 7 sounded; code review of the
// option). First and second endings: A B C D | E (1st) :| A B C D | F (2nd). D's second time through is followed in TIME by
// F, one step on, but in PRINT by E (played only the first time) and then F, two columns on. Counting columns in print made
// the tempo twice too fast and D's heard length read 1.92 of the written one where it is 0.96, so the ring went grey.
describe("scanVerdicts playing 'sounded': first and second endings", () => {
  const midis = [60, 62, 64, 65, 67, 69];   // A B C D, E = 1st ending, F = 2nd ending
  const heads = midis.map((midi, k) => ({ page: 0, staff: 0, x: 0.1 + k * 0.1, y: 0.5, space: 0.01, midi, matchMidi: midi }));
  const note = (midi, start) => ({ midi, cents: 8, start, end: start + 0.48 });
  const one = [0, 1, 2, 3, 4].map((k) => note(midis[k], 0.5 + k * 0.5));          // A B C D E
  const two = [0, 1, 2, 3, 5].map((k, s) => note(midis[k], 4.0 + s * 0.5));      // A B C D F
  const played = [...one, ...two];
  const readings = [];
  for (const n of played) for (let t = n.start; t <= n.end; t += 0.01) readings.push({ time: t, frequency: hz(n.midi, n.cents), confidence: 0.95, rms: 0.1 });
  readings.sort((a, b) => a.time - b.time);
  const marks = [
    ...[0, 1, 2, 3, 4].map((k) => ({ headIndex: k, note: one[k], estimated: false })),
    ...[0, 1, 2, 3, 5].map((k, s) => ({ headIndex: k, note: two[s], estimated: false })),
  ];
  const sure = (n) => ({ start: n.start, estimated: false });
  // D's first time is a guess into the silence between the two passes; its second time is its own sound
  const clicks = heads.map((h, k) => {
    if (k === 4) return sure(one[4]);
    if (k === 5) return sure(two[4]);
    const times = [k === 3 ? { start: 3.2, estimated: true } : sure(one[k]), sure(two[k])];
    return { ...times[0], times };
  });

  it("D is judged on its second time through and coloured: its length is read against F, the next sound in time", () => {
    const v = scanVerdicts({ heads, marks, clicks, played, readings, playing: 'sounded' });
    expect(v.get(3).sound).toBe(two[3]);
    expect(v.get(3).why).not.toBe('heard longer or shorter than written');
    expect(COLOURED).toContain(v.get(3).kind);
    expect(Math.round(v.get(3).cents)).toBe(8);
  });

  it('every other ring is what it was', () => {
    const v = scanVerdicts({ heads, marks, clicks, played, readings, playing: 'sounded' });
    for (const k of [0, 1, 2, 4, 5]) expect(v.get(k)).toEqual(scanVerdicts({ heads, marks, clicks, played, readings }).get(k));
  });
});

describe("scanVerdicts playing 'sounded': a step played in between with no sound of its own still counts", () => {
  // A B C D E played twice; the second time D is not heard (a guess in the gap): C's length is read against E, TWO steps on
  const midis = [60, 62, 64, 65, 67];
  const heads = midis.map((midi, k) => ({ page: 0, staff: 0, x: 0.1 + k * 0.1, y: 0.5, space: 0.01, midi, matchMidi: midi }));
  const note = (midi, start) => ({ midi, cents: 8, start, end: start + 0.48 });
  const one = midis.map((m, k) => note(m, 0.5 + k * 0.5));
  const two = midis.map((m, k) => note(m, 4.0 + k * 0.5)).filter((n, k) => k !== 3);
  const played = [...one, ...two];
  const readings = [];
  for (const n of played) for (let t = n.start; t <= n.end; t += 0.01) readings.push({ time: t, frequency: hz(n.midi, n.cents), confidence: 0.95, rms: 0.1 });
  readings.sort((a, b) => a.time - b.time);
  const second = [two[0], two[1], two[2], null, two[3]];
  const marks = [...one.map((n, k) => ({ headIndex: k, note: n, estimated: false })), ...second.map((n, k) => (n ? { headIndex: k, note: n, estimated: false } : null)).filter(Boolean)];
  const sure = (n) => ({ start: n.start, estimated: false });
  const clicks = heads.map((h, k) => {
    const times = [k === 2 ? { start: 3.2, estimated: true } : sure(one[k]), k === 3 ? { start: 5.5, estimated: true } : sure(second[k])];
    return { ...times[0], times };
  });

  it('C, judged on its second time, is coloured (0.48 s heard of 0.5 s written), not called short', () => {
    const v = scanVerdicts({ heads, marks, clicks, played, readings, playing: 'sounded' });
    expect(v.get(2).sound).toBe(two[2]);
    expect(COLOURED).toContain(v.get(2).kind);
  });
});

describe("scanVerdicts playing 'sounded': a first ending that is a chord with one head never timed", () => {
  // as the endings case above, but E is a chord E+G (one column) whose upper head the route gave no time at all: the column
  // was played (its other head has a time), so it is not a step printed between and never placed (code review, 2 steps -> 1)
  const heads = [60, 62, 64, 65, 67, 71, 69].map((midi, k) => ({ page: 0, staff: 0, x: 0.1 + (k > 4 ? k - 1 : k) * 0.1, y: k === 5 ? 0.45 : 0.5, space: 0.01, midi, matchMidi: midi }));
  const note = (midi, start) => ({ midi, cents: 8, start, end: start + 0.48 });
  const one = [60, 62, 64, 65, 67].map((m, k) => note(m, 0.5 + k * 0.5));
  const two = [60, 62, 64, 65, 69].map((m, k) => note(m, 4.0 + k * 0.5));
  const played = [...one, ...two];
  const readings = [];
  for (const n of played) for (let t = n.start; t <= n.end; t += 0.01) readings.push({ time: t, frequency: hz(n.midi, n.cents), confidence: 0.95, rms: 0.1 });
  readings.sort((a, b) => a.time - b.time);
  const marks = [...[0, 1, 2, 3, 4].map((k) => ({ headIndex: k, note: one[k], estimated: false })), ...[0, 1, 2, 3, 6].map((k, s) => ({ headIndex: k, note: two[s], estimated: false }))];
  const sure = (n) => ({ start: n.start, estimated: false });
  const clicks = heads.map((h, k) => {
    if (k === 4) return sure(one[4]);
    if (k === 5) return null;
    if (k === 6) return sure(two[4]);
    const times = [k === 3 ? { start: 3.2, estimated: true } : sure(one[k]), sure(two[k])];
    return { ...times[0], times };
  });

  it('D is coloured on its second time through, read against F one step on', () => {
    const v = scanVerdicts({ heads, marks, clicks, played, readings, playing: 'sounded' });
    expect(v.get(3).sound).toBe(two[3]);
    expect(COLOURED).toContain(v.get(3).kind);
  });
});
