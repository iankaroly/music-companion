import { describe, it, expect } from 'vitest';
import { estimateTimes, clicksFromAlignment, clickTimesOf } from '../src/analysis/scan-sync.js';

// Estimated click times: a note with no sound of its own, or a pairing that
// disagrees with its neighbours' beat line, gets a time from the notes around
// it. Everything here is synthetic and seeded; the real-recording measurement
// is tools/click-accuracy.mjs.
let seed = 11;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

// 400 sixteenths; truth[i] is the time of note i under the given tempo story.
function performance(kind) {
  const beats = []; const truth = []; let t = 0;
  for (let i = 0; i < 400; i++) {
    beats.push(i * 0.25);
    truth.push(t);
    let rate = 0.5;
    if (kind === 'ritardando') rate = 0.5 * (1 + 1.2 * Math.max(0, (i - 250) / 150));
    if (kind === 'rubato') rate = 0.5 * (1 + 0.25 * Math.sin(i / 20));
    t += rate * 0.25;
    if (kind === 'fermata' && (i === 150 || i === 300)) t += 3;
  }
  return { beats, truth };
}

function run(kind, { heardShare = 0.9, jitter = 0.02 } = {}) {
  seed = 11;
  const { beats, truth } = performance(kind);
  const times = truth.map((x) => (rnd() < heardShare ? x + jitter * gauss() : null));
  const estimates = estimateTimes({ positions: beats, times });
  let heard = 0; let demoted = 0; let within100 = 0;
  estimates.forEach((e, i) => {
    if (times[i] !== null) { heard++; if (e.demoted) demoted++; }
    if (e.start !== null && Math.abs(e.start - truth[i]) <= 0.1) within100++;
  });
  return { rate: demoted / heard, within: within100 / beats.length, estimates, times, truth };
}

describe('estimateTimes', () => {
  it('keeps heard times and estimates the rest, marked as estimates', () => {
    const { estimates, times } = run('steady');
    estimates.forEach((e, i) => { if (times[i] === null) expect(e.estimated).toBe(true); });
    expect(estimates.filter((e) => !e.estimated).length).toBeGreaterThan(300);
  });

  it('does not demote more correct notes under rubato, ritardando or fermata than under a steady tempo', () => {
    const steady = run('steady');
    for (const kind of ['rubato', 'ritardando', 'fermata']) {
      const r = run(kind);
      // the same few percent of noise-driven demotions, not a cascade at the bend or the pause
      expect(r.rate).toBeLessThan(steady.rate + 0.03);
      expect(r.within).toBeGreaterThan(0.95);
    }
  });

  it('demotes a heard time that sits far off its neighbours\' beat line, and lands near the truth', () => {
    seed = 3;
    const { beats, truth } = performance('steady');
    const times = truth.map((x) => x + 0.01 * gauss());
    for (let i = 100; i < 108; i++) times[i] = truth[i] + 0.5; // a run that slipped
    const estimates = estimateTimes({ positions: beats, times });
    for (let i = 100; i < 108; i++) {
      expect(estimates[i].demoted).toBe(true);
      expect(Math.abs(estimates[i].start - truth[i])).toBeLessThan(0.1);
    }
    expect(estimates.filter((e, i) => (i < 100 || i >= 108) && e.demoted).length).toBeLessThan(10);
  });

  it('answers null only when nothing was heard', () => {
    expect(estimateTimes({ positions: [0, 1, 2], times: [null, null, null] }).every((e) => e.start === null)).toBe(true);
  });
});

describe('clicksFromAlignment', () => {
  it('estimates the notes inside the played span and none outside it', () => {
    const attempts = Array.from({ length: 40 }, (_, i) => ({
      scoreNoteId: `n${i}`,
      pass: 0,
      score: { id: `n${i}`, onsetBeats: i * 0.5 },
      played: i >= 5 && i < 30 && i !== 12 ? { start: 1 + i * 0.25, end: 1.2 + i * 0.25 } : null,
    }));
    const map = clicksFromAlignment(attempts);
    expect(map.has('n2')).toBe(false);
    expect(map.has('n35')).toBe(false);
    expect(map.get('n12').estimated).toBe(true);
    expect(map.get('n12').start).toBeCloseTo(1 + 12 * 0.25, 2);
    expect(map.get('n10').estimated).toBe(false);
  });
});

// A bridge as syncTake hands it out, built by hand: head i -> one span with the given start and verdict.
function bridgeOf(spans) {
  return { timesOf: (h) => (spans[h.i] ? [spans[h.i]] : []), timeOf: (h) => spans[h.i] ?? null };
}

describe('clickTimesOf: which pairs may anchor the beat line', () => {
  // A run of 40 notes (of 100) was paired across a wrong pitch AND slipped 0.5 s late: a slip that outvotes the
  // line's own windows. With every pair anchoring, the run IS the line there and all 40 clicks land 0.5 s late
  // (measured: the demotion cannot see it). With only pitch-exact pairs anchoring, the run has no vote.
  const N = 100;
  const beats = Array.from({ length: N }, (_, i) => i * 0.5);
  const truth = beats.map((b) => 1 + b * 0.5);
  const heads = beats.map((b, i) => ({ i }));
  const slip = (i) => i >= 30 && i < 70;
  const spans = truth.map((t, i) => ({ start: slip(i) ? t + 0.5 : t, end: t + 0.2, verdict: slip(i) ? 'wrong' : 'match' }));

  it('does not let a run of wrong-pitch pairs pull the click times onto it', () => {
    const out = clickTimesOf({ bridge: bridgeOf(spans), heads, positions: beats });
    for (let i = 0; i < N; i++) expect(Math.abs(out[i].start - truth[i])).toBeLessThan(0.05);
    // the slipped pairs are estimated, not clicked at their own wrong time
    for (let i = 30; i < 70; i++) expect(out[i].estimated).toBe(true);
  });

  it('is what the rule is for: the same pairs all anchoring (trust: all) land 0.5 s late', () => {
    const all = clickTimesOf({ bridge: bridgeOf(spans), heads, positions: beats, options: { trust: 'all' } });
    const late = all.filter((c, i) => Math.abs(c.start - truth[i]) > 0.1).length;
    expect(late).toBeGreaterThanOrEqual(30);
  });

  it('a wrong-pitch pair is estimated even when its time was right: that is the price, and the estimate is on the line', () => {
    // an octave error in the audio: the time is right, the name is not
    const ok = truth.map((t, i) => ({ start: t, end: t + 0.2, verdict: i === 30 ? 'octave' : 'match' }));
    const out = clickTimesOf({ bridge: bridgeOf(ok), heads, positions: beats });
    expect(out[30].estimated).toBe(true);
    expect(Math.abs(out[30].start - truth[30])).toBeLessThan(0.02);
  });

  it('falls back to every pair anchoring when almost nothing is pitch-exact (a badly read score)', () => {
    const none = truth.map((t) => ({ start: t, end: t + 0.2, verdict: 'wrong' }));
    const out = clickTimesOf({ bridge: bridgeOf(none), heads, positions: beats });
    expect(out.every((c) => !c.estimated)).toBe(true);
  });

  it('treats a pairing with no verdicts (hand built, or a page that would not give the pitch up) as exact', () => {
    const plain = truth.map((t) => ({ start: t, end: t + 0.2 }));
    const out = clickTimesOf({ bridge: bridgeOf(plain), heads, positions: beats });
    expect(out.filter((c) => c.estimated).length).toBeLessThan(5);
  });
});

describe('estimateTimes: chords (the chord rule is OFF by default, MEASURED: it costs 2222 1.1 points)', () => {
  const beats = Array.from({ length: 80 }, (_, i) => Math.floor(i / 2) * 0.5); // 40 two-note chords
  const truth = beats.map((b) => 1 + b * 0.5);
  const OLD = { chordGroups: false }; // the shipped rule: every heard note keeps its own time

  it('with chords: true a member with no sound of its own takes the heard member\'s time, not a point on the line', () => {
    const times = truth.map((t) => t);
    times[40] = truth[40] + 0.03; // the heard member is 30 ms off the line (inside the floor: it is kept)
    times[41] = null; // its partner has no sound
    const out = estimateTimes({ positions: beats, times, options: { ...OLD, chords: true } });
    expect(out[40].estimated).toBe(false);
    expect(out[41].estimated).toBe(true);
    expect(out[41].start).toBe(times[40]);
    // without the fallback and without the chord rule the partner stays on the line
    const plain = estimateTimes({ positions: beats, times, options: OLD });
    expect(plain[41].start).not.toBe(times[40]);
  });

  it('the old rule keeps separate heard onsets of a rolled chord as they are, with the fallback on or off', () => {
    const times = truth.map((t) => t);
    times[40] = truth[40]; times[41] = truth[41] + 0.03; // a roll that was heard member by member
    for (const chords of [false, true]) {
      const out = estimateTimes({ positions: beats, times, options: { ...OLD, chords } });
      expect(out[40].start).toBe(times[40]);
      expect(out[41].start).toBe(times[41]);
      expect(out[41].estimated).toBe(false);
    }
  });

  it('with chordGroups late a chord partner heard LATER than the chord\'s first heard note is clicked at that first note (a roll is one event on the beat line)', () => {
    const times = truth.map((t) => t);
    times[40] = truth[40];
    times[41] = truth[41] + 0.3; // the second string, heard 300 ms after the first: a real sound, not the partner's onset
    const out = estimateTimes({ positions: beats, times, options: { chordGroups: 'late' } });
    expect(out[40].start).toBe(times[40]);
    expect(out[40].estimated).toBe(false);
    expect(out[41].start).toBe(times[40]);
    expect(out[41].estimated).toBe(true);
  });

  it('the chord\'s representative is the earliest note that SURVIVED the line, so an early phantom does not drag its partner', () => {
    const times = truth.map((t) => t);
    times[40] = truth[40] - 0.9; // a bow-noise fragment paired to the first member, far off the beat line
    times[41] = truth[41];
    const out = estimateTimes({ positions: beats, times, options: { chordGroups: 'late' } });
    expect(out[40].estimated).toBe(true); // the phantom is demoted ...
    expect(Math.abs(out[40].start - truth[40])).toBeLessThan(0.05); // ... and lands on the line
    expect(Math.abs(out[41].start - truth[41])).toBeLessThan(0.05); // its partner is not dragged to the phantom
  });
});

describe('estimateTimes: phantom times between neighbours, and local interpolation', () => {
  // A slow passage: one note a second. A heard time half a gap from where its neighbours put it is a phantom
  // (the fit's own allowance is wide here because the sounds that do land have a wide spread).
  const beats = Array.from({ length: 60 }, (_, i) => i);
  const truth = beats.map((b) => 2 + b * 1.0);

  it('demotes a kept time that is more than a bracket of the local gap from the line through its neighbours', () => {
    const times = truth.map((t, i) => t + (i % 2 ? -0.2 : 0.2)); // a loose, honest spread: a fifth of a gap either way
    times[30] = truth[30] + 0.7; // 0.7 of a gap late: matches no note near it
    const only = { rounds: 0, wide: 0 }; // isolate this rule from the line fit's own rounds
    const off = estimateTimes({ positions: beats, times, options: { ...only, bracket: 0 } });
    const on = estimateTimes({ positions: beats, times, options: only });
    expect(off[30].estimated).toBe(false); // the line fit alone lets it stand
    expect(on[30].estimated).toBe(true);
    expect(Math.abs(on[30].start - truth[30])).toBeLessThan(Math.abs(times[30] - truth[30]));
  });

  it('places a note without a sound between its nearest trusted neighbours where the tempo bends, on the line where it is steady', () => {
    // a long ritardando: the 16-anchor line cannot follow it, the neighbours can
    const bend = []; let t = 0;
    for (let i = 0; i < 60; i++) { bend.push(t); t += 0.5 + 0.0004 * i * i; }
    const times = bend.map((x) => x);
    times[45] = null;
    const only = { rounds: 0, wide: 0, bracket: 0 };
    const out = estimateTimes({ positions: beats, times, options: only });
    const lineOnly = estimateTimes({ positions: beats, times, options: { ...only, localInterp: false } });
    expect(Math.abs(out[45].start - bend[45])).toBeLessThan(0.02);
    expect(Math.abs(lineOnly[45].start - bend[45])).toBeGreaterThan(2 * Math.abs(out[45].start - bend[45]));
    // a steady tempo stays on the line
    const steady = beats.map((b) => b * 0.5);
    steady[20] = null;
    expect(Math.abs(estimateTimes({ positions: beats, times: steady })[20].start - 10)).toBeLessThan(1e-6);
  });
});

// w5-notdef review: the pin reaches the estimate the path with jumps starts from (estimateOf), and a guess past the last trusted
// note, where that note is a pin, is not put before it.
import { estimateOf } from '../src/analysis/scan-sync.js';
describe('a pin in estimateOf and at the edge of estimateTimes', () => {
  it('estimateOf places the guesses beside a pin between it and the next trusted note', () => {
    const notes = Array.from({ length: 20 }, (_, i) => ({ midi: 55 + i, onsetBeats: i }));
    const heard = notes.filter((_, i) => i < 6 || i > 13).map((n, k) => ({ midi: n.midi, start: 1 + notes.indexOf(n) * 0.5, end: 1.3 + notes.indexOf(n) * 0.5 }));
    const plain = estimateOf(heard, notes);
    expect(estimateOf(heard, notes, notes.map(() => null))).toEqual(plain);
    const pins = notes.map((_, i) => (i === 9 ? plain[9].start + 0.6 : null));
    const pinned = estimateOf(heard, notes, pins);
    expect(pinned[9].start).toBeCloseTo(plain[9].start + 0.6, 9);
    expect(pinned[9].estimated).toBe(false);
    for (const i of [7, 8, 10, 11, 12, 13]) expect(pinned[i].start).toBeGreaterThan(plain[i].start + 0.01);
    for (let i = 1; i < notes.length; i++) expect(pinned[i].start).toBeGreaterThanOrEqual(pinned[i - 1].start);
    for (const i of [0, 3, 15, 19]) expect(pinned[i].start).toBe(plain[i].start);
  });

  it('a guess after the last trusted note, where that note is a pin, goes after the pin at the tempo of the line', () => {
    const positions = Array.from({ length: 12 }, (_, i) => i);
    const times = positions.map((i) => (i < 8 ? 1 + i * 0.5 : null));
    times[9] = 6.5; // set by hand, 1 s later than the line says
    const out = estimateTimes({ positions, times, options: { pinned: new Set([9]) } });
    expect(out[9]).toMatchObject({ start: 6.5, pinned: true });
    expect(out[10].start).toBeCloseTo(7, 6);
    expect(out[11].start).toBeCloseTo(7.5, 6);
    // and without a pin nothing changes: the line
    const free = estimateTimes({ positions, times: positions.map((i) => (i < 8 ? 1 + i * 0.5 : null)) });
    expect(free[10].start).toBeCloseTo(6, 6);
  });
});
