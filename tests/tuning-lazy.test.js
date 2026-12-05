// The second opinion ('cents') costs time and memory, so it is paid for only where a note needs it and only after the first paint:
//  - the take is never copied whole: each note reads its own window of the recording (note-verdict.js readNote),
//  - the first paint measures nothing (tuning.lazy): the queue is measured in slices after it (tuning-refine.js), then repainted,
//  - the x1.25 widening of the 'rhythm' route is in the number (note-verdict.js centsMeasure).
// noteCents is stood in for here (its own tests are in note-pitch tests); the reading it returns is the test's to choose.
import { describe, it, expect, vi, beforeEach } from 'vitest';

let reading = { cents: 14, plusMinus: 3 };
const asked = [];
vi.mock('../src/analysis/note-pitch.js', () => ({ noteCents: (samples, sr, args) => { asked.push({ n: samples.length, ...args }); return { ...reading }; } }));

const { notationVerdicts } = await import('../src/analysis/note-verdict.js');
const { clicksFromAlignment } = await import('../src/analysis/scan-sync.js');
const { alignScore } = await import('../src/analysis/align-score.js');
const { tuningFor } = await import('../src/analysis/tuning-option.js');
const { refineTuning } = await import('../src/analysis/tuning-refine.js');

const RATE = 8000;
const hz = (m, c = 0) => 440 * 2 ** ((m - 69 + c / 100) / 12);
const note = (midi, cents, start, end) => ({ midi, cents, start, end });
const readingsOf = (notes) => notes.flatMap((n) => { const r = []; for (let t = n.start; t <= n.end; t += 0.01) r.push({ time: t, frequency: hz(n.midi, n.cents), confidence: 0.95, rms: 0.1 }); return r; });
function trill(gap, heard, n = 10) {
  const take = Array.from({ length: n }, (_, k) => note(k % 2 ? 71 : 69, 14, 0.3 + k * gap, 0.3 + k * gap + heard));
  const score = take.map((s, k) => ({ id: `n${k}`, midi: s.midi, onsetBeats: k, durBeats: 1, measure: 1 }));
  const attempts = alignScore(take, score).attempts;
  return { take, attempts, clicks: clicksFromAlignment(attempts), readings: readingsOf(take), end: 0.3 + n * gap + 0.3 };
}
// a recording that counts what is read back from it
function fakeRecording(seconds) {
  const calls = [];
  return { calls, duration: seconds, sampleRate: RATE, extract: (a, b) => { const out = new Float32Array(Math.max(0, Math.ceil(Math.min(b, seconds) * RATE) - Math.floor(Math.max(a, 0) * RATE))); calls.push(out.length); return out; } };
}
const verdictsOf = (t, tuning) => notationVerdicts({ attempts: t.attempts, clicks: t.clicks, heard: t.take, readings: t.readings, tuning });
const COLOURED = ['good', 'sharp', 'flat'];
beforeEach(() => { asked.length = 0; reading = { cents: 14, plusMinus: 3 }; });

describe('the take is read back one note at a time, only where a note needs it', () => {
  it('a note that needs a second reading reads its own window, never the whole take', () => {
    const t = trill(0.1, 0.09, 40); const rec = fakeRecording(t.end);
    const tuning = { ...tuningFor(rec, 'cents'), lazy: false };
    expect(rec.calls.length).toBe(0);   // choosing the option copies nothing
    const v = verdictsOf(t, tuning);
    expect([...v.values()].filter((x) => COLOURED.includes(x.kind)).length).toBeGreaterThanOrEqual(5);
    expect(rec.calls.length).toBeGreaterThanOrEqual(5);
    const whole = Math.ceil(t.end * RATE);
    for (const n of rec.calls) expect(n).toBeLessThan(0.1 * whole);
    // and what noteCents is given is that window, its times shifted to the window
    for (const a of asked) { expect(a.n).toBeLessThan(0.1 * whole); expect(a.start).toBeLessThanOrEqual(0.1 + 1e-9); }
  });
  it('nothing needs a second reading: nothing is read back at all', () => {
    const t = trill(0.5, 0.45); const rec = fakeRecording(t.end);   // 0.45 s notes written 0.5 s apart: today judges them
    const v = verdictsOf(t, { ...tuningFor(rec, 'cents'), lazy: false });
    expect([...v.values()].some((x) => COLOURED.includes(x.kind))).toBe(true);
    expect(rec.calls.length).toBe(0); expect(asked.length).toBe(0);
  });
  it('a note is read once, however often the page is painted', () => {
    const t = trill(0.1, 0.09); const rec = fakeRecording(t.end);
    const tuning = { ...tuningFor(rec, 'cents'), lazy: false };
    verdictsOf(t, tuning); const first = rec.calls.length;
    verdictsOf(t, tuning);
    expect(rec.calls.length).toBe(first);
  });
});

describe('the first paint measures nothing; the slices after it do, and paint again', () => {
  const clock = () => { let t = 0; return { now: () => t, tick: (ms) => { t += ms; } }; };
  it('first paint: today\'s verdicts, no reading, the work queued', () => {
    const t = trill(0.1, 0.09); const rec = fakeRecording(t.end);
    const tuning = tuningFor(rec, 'cents');
    expect(tuning.lazy).toBe(true);
    const v = verdictsOf(t, tuning);
    expect(asked.length).toBe(0); expect(rec.calls.length).toBe(0);
    expect([...v.values()].every((x) => x.kind === 'grey')).toBe(true);
    expect(tuning.queue.length).toBeGreaterThanOrEqual(5);
  });
  it('later slices measure, each about sliceMs of work, then one repaint with the readings', () => {
    const t = trill(0.1, 0.09); const rec = fakeRecording(t.end);
    const tuning = tuningFor(rec, 'cents'); verdictsOf(t, tuning);
    const queued = tuning.queue.length;
    const c = clock(); const later = []; let repaints = 0; let sliced = 0;
    // every measured note costs 5 ms on this clock
    const jobs = tuning.queue; for (const w of jobs) { const run = w.run; w.run = () => { run(); c.tick(5); sliced += 1; }; }
    refineTuning(tuning, () => { repaints += 1; }, { schedule: (f) => later.push(f), now: c.now, sliceMs: 8 });
    expect(asked.length).toBe(0); expect(later.length).toBe(1);   // nothing yet: it waits for its turn
    let turns = 0; while (later.length) { later.shift()(); turns += 1; if (turns < Math.ceil(queued / 2)) expect(repaints).toBe(0); }
    expect(sliced).toBe(queued); expect(asked.length).toBe(queued);
    expect(turns).toBe(Math.ceil(queued / 2));   // 8 ms of 5 ms notes: two a slice
    expect(repaints).toBe(1);
    const v = verdictsOf(t, tuning);   // the repaint
    expect([...v.values()].filter((x) => COLOURED.includes(x.kind)).length).toBeGreaterThanOrEqual(5);
    expect(tuning.queue.length).toBe(0);
  });
  it('a new render, or leaving the page, cancels what is pending', () => {
    const t = trill(0.1, 0.09);
    for (const how of ['newer', 'left', 'cancel']) {
      const tuning = tuningFor(fakeRecording(t.end), 'cents'); verdictsOf(t, tuning);
      const later = []; let repaints = 0; let alive = true;
      const stop = refineTuning(tuning, () => { repaints += 1; }, { schedule: (f) => later.push(f), alive: () => alive, now: () => 0 });
      if (how === 'newer') { verdictsOf(t, tuning); refineTuning(tuning, () => {}, { schedule: () => {} }); }
      if (how === 'left') alive = false;
      if (how === 'cancel') stop();
      const before = asked.length;
      while (later.length) later.shift()();
      expect(asked.length).toBe(before); expect(repaints).toBe(0);
    }
  });
});

describe('the 1.25 widening of the rhythm route is in the number', () => {
  it('a reading of +-4.5 c: coloured on the short route, grey on the rhythm route', () => {
    reading = { cents: 14, plusMinus: 4.5 };
    const audio = (t) => ({ recording: fakeRecording(t.end), sampleRate: RATE });
    const short = trill(0.1, 0.09);   // too short, alone and steady, the length fits: route 'short'
    const a = verdictsOf(short, { cents: true, audio: audio(short) });
    const coloured = [...a.values()].filter((x) => COLOURED.includes(x.kind));
    expect(coloured.length).toBeGreaterThanOrEqual(5);
    for (const x of coloured) expect(x.plusMinus).toBe(4.5);
    const rhythm = trill(0.5, 0.2);   // heard 0.4 of written, long enough: route 'rhythm', 4.5 * 1.25 = 5.6 > 5
    const b = verdictsOf(rhythm, { cents: true, audio: audio(rhythm) });
    expect([...b.values()].filter((x) => COLOURED.includes(x.kind)).length).toBe(0);
    expect(asked.length).toBeGreaterThan(0);
    // and a tighter reading still passes on the rhythm route, widened: 3.9 * 1.25 = 4.9
    reading = { cents: 14, plusMinus: 3.9 };
    const c = verdictsOf(rhythm, { cents: true, audio: audio(rhythm) });
    for (const x of [...c.values()].filter((y) => COLOURED.includes(y.kind))) expect(x.plusMinus).toBeCloseTo(4.875, 3);
    expect([...c.values()].filter((y) => COLOURED.includes(y.kind)).length).toBeGreaterThanOrEqual(5);
  });
});
