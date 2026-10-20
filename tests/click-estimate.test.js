import { describe, it, expect } from 'vitest';
import { estimateTimes, clicksFromAlignment } from '../src/analysis/scan-sync.js';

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
