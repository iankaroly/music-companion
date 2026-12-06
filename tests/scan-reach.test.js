// A GUESS JUST BEFORE THE SOUND THE PAIRING GAVE ITS HEAD PLAYS INTO IT, ALSO WHERE THE PAGE'S NAME FOR THE HEAD WAS A
// SEMITONE OFF (scan-clicks.js reachingOwn, wave 4 scan-aligner track). On the app's reader most names are estimates from
// the clef alone, so the pairing hears most heads at a pitch other than the one read; the hybrid's guess, nearer the true
// start than the segmenter's late start, lands a little before that sound, and the ring had no sound to be judged on.
// The hybrid's own answer (gap-path.js hybridClicks) is replaced here so the case is exact.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const ctl = vi.hoisted(() => ({ move: null }));
vi.mock('../src/analysis/gap-path.js', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    hybridClicks: (args) => {
      const out = args.baseline.map((b) => ({ start: b.start, estimated: b.estimated, hybrid: false }));
      for (const [k, t] of Object.entries(ctl.move ?? {})) out[k] = { start: t, estimated: true, sure: false, hybrid: true };
      return { clicks: out, stats: {} };
    },
  };
});

const { pairNotes } = await import('../src/ui/scan-view.js');
const { syncTake } = await import('../src/analysis/scan-sync.js');
const { scanClicks } = await import('../src/analysis/scan-clicks.js');
const { pressSound } = await import('../src/analysis/note-verdict.js');

// a page read without its key (two sharps): every name an estimate from the clef, F# and C# read a semitone low
const tune = [57, 59, 61, 62, 64, 62, 61, 59, 57, 54, 55, 57, 59, 61, 62, 64, 66, 64, 62, 61];
const heads = tune.map((midi, i) => ({
  page: 0, staff: Math.floor(i / 10), x: 0.05 + (i % 10) * 0.09, y: 0.2, space: 0.01, aspect: 1,
  midi: null, matchMidi: [54, 61, 66].includes(midi) ? midi - 1 : midi,
}));
const STEP = 0.3;
const LATE = 0.07; // the segmenter's starts: late against the tone's
const take = tune.map((midi, i) => ({ midi, start: 0.5 + STEP * i + LATE, end: 0.5 + STEP * (i + 1) - 0.02, cents: 0 }));
const audio = { samples: new Float32Array(Math.ceil(22050 * (STEP * tune.length + 2))), sampleRate: 22050 };

function run(played, move) {
  ctl.move = move;
  const pairing = pairNotes(heads, played, { match: 'path' });
  const bridge = syncTake({ heads, played, pairing });
  const clicks = scanClicks({ heads, bridge, pairing, options: { aligner: 'hybrid', audio, heard: played } });
  const paired = new Map((pairing.marks ?? []).filter((m) => Number.isInteger(m.headIndex)).map((m) => [m.headIndex, m]));
  return { pairing, clicks, paired };
}

describe('the hybrid on a page whose names are a semitone off', () => {
  beforeEach(() => { ctl.move = null; });

  it('a guess 60 ms before its own sound, a head heard at another pitch: the time stays and the ring is told its sound', () => {
    const k = 2; // a C# read as C
    const sound = take[k];
    const { pairing, clicks, paired } = run(take, { [k]: sound.start - 0.06 });
    expect(pairing.placed).toBe(true);
    expect(paired.get(k)?.note?.start).toBe(sound.start);
    expect(heads[k].matchMidi).not.toBe(sound.midi);
    expect(clicks[k].start).toBeCloseTo(sound.start - 0.06, 9);
    expect(clicks[k].estimated).toBe(true);
    expect(clicks[k].toward).toBe(sound.start);
    const press = pressSound(clicks[k], take, { paired: paired.get(k).note });
    expect(press?.sound).toBe(paired.get(k).note);
    expect(press.sure).toBe(false);
  });

  it('another sound begins between the press and its own: no sound is claimed, as before', () => {
    const k = 2;
    const blip = { midi: 50, start: take[k].start - 0.03, end: take[k].start - 0.005, cents: 0 };
    const played = [...take.slice(0, k), blip, ...take.slice(k)];
    const { clicks, paired } = run(played, { [k]: take[k].start - 0.06 });
    expect(paired.get(k)?.note?.start).toBe(take[k].start);
    expect(clicks[k].toward).toBeUndefined();
    expect(pressSound(clicks[k], played, { paired: paired.get(k).note })).toBeNull();
  });

  it('further before than half a frame: nothing claimed; a head heard at its own pitch is reached as before', () => {
    const { clicks } = run(take, { 2: take[2].start - 0.12, 3: take[3].start - 0.06 });
    expect(clicks[2].toward).toBeUndefined();
    expect(clicks[3].toward).toBe(take[3].start); // D read as D: the rule of wave 3
  });
});

describe('a SURE name heard at another pitch is a disagreement, not a reach', () => {
  it('a head named for sure (C) whose paired sound is a C#: the guess before it claims no sound (no wrong mark from a guess)', () => {
    const sure = heads.map((h, i) => ({ ...h, midi: h.matchMidi }));
    ctl.move = { 2: take[2].start - 0.06 };
    const pairing = pairNotes(sure, take, { match: 'path' });
    const bridge = syncTake({ heads: sure, played: take, pairing });
    const clicks = scanClicks({ heads: sure, bridge, pairing, options: { aligner: 'hybrid', audio, heard: take } });
    const paired = new Map((pairing.marks ?? []).filter((m) => Number.isInteger(m.headIndex)).map((m) => [m.headIndex, m]));
    expect(paired.get(2)?.note?.start).toBe(take[2].start);
    expect(clicks[2].toward).toBeUndefined();
  });
});
