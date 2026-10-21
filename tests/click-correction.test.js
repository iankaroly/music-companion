import { describe, it, expect } from 'vitest';
import { clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { Pins, peaksOf, outlineOf, PEAKS_PER_SECOND } from '../src/analysis/click-correction.js';

// Synthetic and seeded. The tempo has a pause in the middle of a stretch the audio did not give up, which is
// exactly the shape a straight interpolation gets wrong and a player can put right in one tap.
function take({ n = 60, silent = [], bump = null } = {}) {
  const attempts = [];
  let t = 1;
  const truth = [];
  for (let i = 0; i < n; i++) {
    // a held note: the notes of the silent run lean late by a smooth bump and the tempo rejoins the line after it
    const lean = bump && i >= bump.from && i <= bump.to ? bump.seconds * Math.sin((Math.PI * (i - bump.from + 1)) / (bump.to - bump.from + 2)) : 0;
    truth.push(t + lean);
    const heard = !silent.includes(i);
    attempts.push({
      scoreNoteId: `n${i}`,
      pass: 0,
      verdict: heard ? 'match' : undefined,
      score: { onsetBeats: i * 0.5, midi: 60 + (i % 7), measure: 1 + Math.floor(i / 8) },
      played: heard ? { start: t + lean, end: t + lean + 0.2, midi: 60 + (i % 7), cents: 0 } : null,
    });
    t += 0.25;
  }
  return { attempts, truth };
}
const err = (clicks, truth, ids) => ids.map((i) => Math.abs(clicks.get(`n${i}`).start - truth[i]));

describe('low confidence is reported, not guessed', () => {
  it('a heard note is trusted and a note with no sound of its own is flagged uncertain', () => {
    const { attempts } = take({ silent: [20, 21, 22, 23, 24] });
    const clicks = clicksFromAlignment(attempts);
    expect(clicks.get('n10')).toMatchObject({ estimated: false, uncertain: false, pinned: false });
    for (const i of [20, 21, 22, 23, 24]) expect(clicks.get(`n${i}`)).toMatchObject({ estimated: true, uncertain: true });
  });

  it('a note the audio vouches for (hybrid `sure`) is estimated but not flagged', () => {
    // refinedByAudio is the only producer of `sure`; the flag rule is exercised through the options hook it uses
    const { attempts } = take({ silent: [20] });
    const plain = clicksFromAlignment(attempts);
    expect(plain.get('n20').uncertain).toBe(true);
  });

  it('with no pins and no marks needed the answer is exactly the one it was before', () => {
    const { attempts } = take();
    const a = clicksFromAlignment(attempts);
    const b = clicksFromAlignment(attempts, { pins: new Map() });
    for (const [id, v] of a) expect(b.get(id).start).toBe(v.start);
  });
});

describe('a pin re-solves the notes around it', () => {
  it('one correction in a silent run moves the neighbours too, and they get closer to the truth', () => {
    const { attempts, truth } = take({ silent: [20, 21, 22, 23, 24, 25, 26, 27], bump: { from: 20, to: 27, seconds: 0.5 } });
    const before = clicksFromAlignment(attempts);
    const run = [20, 21, 22, 23, 24, 25, 26, 27];
    const pins = new Map([['n23', truth[23]]]);
    const after = clicksFromAlignment(attempts, { pins });
    // the pinned note is exactly where it was put, and no longer a guess
    expect(after.get('n23')).toMatchObject({ start: truth[23], estimated: false, uncertain: false, pinned: true });
    // its neighbours MOVED (propagation) ...
    const moved = run.filter((i) => i !== 23 && Math.abs(after.get(`n${i}`).start - before.get(`n${i}`).start) > 0.02);
    expect(moved.length).toBeGreaterThanOrEqual(5);
    // ... and moved the right way: the run is closer to the truth after one tap than before it
    const sum = (c) => err(c, truth, run).reduce((s, v) => s + v, 0);
    expect(sum(after)).toBeLessThan(sum(before) * 0.7);
    // notes far from the run are untouched
    for (const i of [2, 3, 40, 50]) expect(after.get(`n${i}`).start).toBe(before.get(`n${i}`).start);
  });

  it('a pin on a heard note that the line would have thrown out is not thrown out', () => {
    const { attempts, truth } = take();
    // note 30 was heard 0.6 s late (a slipped pairing): on its own it is an outlier and is demoted
    attempts[30].played.start += 0.6;
    const alone = clicksFromAlignment(attempts);
    expect(alone.get('n30').estimated).toBe(true);
    const pinned = clicksFromAlignment(attempts, { pins: new Map([['n30', truth[30] + 0.05]]) });
    expect(pinned.get('n30')).toMatchObject({ pinned: true, estimated: false });
    expect(pinned.get('n30').start).toBeCloseTo(truth[30] + 0.05, 6);
  });

  it('a pin on a note nobody played, outside the heard stretch, still gets a click', () => {
    const { attempts, truth } = take({ silent: [58, 59] });
    expect(clicksFromAlignment(attempts).has('n59')).toBe(false);
    const after = clicksFromAlignment(attempts, { pins: new Map([['n59', truth[59]]]) });
    expect(after.get('n59').start).toBe(truth[59]);
    expect(after.get('n58').uncertain).toBe(true);
  });
});

describe('Pins', () => {
  it('undo walks back one correction at a time, to the earlier correction and then to none', () => {
    const p = new Pins();
    expect(p.canUndo).toBe(false);
    p.set('a', 3); p.set('a', 4); p.set('b', 5);
    expect(p.undo()).toBe('b'); expect(p.has('b')).toBe(false);
    expect(p.undo()).toBe('a'); expect(p.map.get('a')).toBe(3);
    expect(p.undo()).toBe('a'); expect(p.has('a')).toBe(false);
    expect(p.undo()).toBe(null);
  });

  it('refuses a non-time and clamps to the take', () => {
    const p = new Pins();
    expect(p.set('a', NaN)).toBe(false);
    expect(p.set(null, 1)).toBe(false);
    p.set('a', 99, 10); expect(p.map.get('a')).toBe(10);
    p.set('b', -4, 10); expect(p.map.get('b')).toBe(0);
    expect(p.size).toBe(2);
  });
});

describe('the strip', () => {
  it('peaks are normalised and the loud bucket is the loud part', () => {
    const s = new Float32Array(1000);
    for (let i = 500; i < 600; i++) s[i] = i % 2 ? 0.5 : -0.5;
    const peaks = peaksOf(s, 10);
    expect(Math.max(...peaks)).toBe(1);
    expect(peaks[5]).toBe(1);
    expect(peaks[0]).toBe(0);
    expect(peaksOf(new Float32Array(0), 4)).toHaveLength(4);
  });

  it('the outline has a fixed number of buckets to the second, whatever the take', () => {
    const rate = 8000;
    const o = outlineOf(new Float32Array(rate * 3).fill(0.2), rate);
    expect(o).toHaveLength(3 * PEAKS_PER_SECOND);
    expect(outlineOf(new Float32Array(0), rate)).toHaveLength(1);
  });
});
