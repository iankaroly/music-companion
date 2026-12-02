import { describe, it, expect } from 'vitest';
import { hybridClicks } from '../src/analysis/gap-path.js';
import { clickTimesOf } from '../src/analysis/scan-sync.js';
import { quietAttack, snapAttacks } from '../src/analysis/attack-snap.js';

const RATE = 22050;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

// Eight-harmonic tones, 8 ms attack. `gap` seconds of silence before each next onset (0 = the same sound
// carries on); `low` = the share of the level it only falls to instead.
function render(midis, times, { gap, tail = 0.6, low = 0 }) {
  const out = new Float32Array(Math.ceil((times.at(-1) + tail + 0.2) * RATE));
  midis.forEach((m, k) => {
    const t0 = times[k];
    const t1 = k + 1 < midis.length ? times[k + 1] - gap : t0 + tail;
    const stop = low && k + 1 < midis.length ? times[k + 1] : t1;
    for (let i = Math.floor(t0 * RATE); i < stop * RATE && i < out.length; i++) {
      const t = i / RATE - t0;
      const env = Math.max(low, Math.min(1, t / 0.008) * (gap ? Math.max(0, Math.min(1, (t1 - i / RATE) / 0.02)) : 1));
      let s = 0;
      for (let h = 1; h <= 8; h++) s += Math.sin(2 * Math.PI * hz(m) * h * (i / RATE)) / h;
      out[i] += 0.25 * env * s;
    }
  });
  return out;
}
const MIDIS = [57, 64, 60, 60, 67, 64, 69, 62, 65, 65, 60, 57];
const TIMES = MIDIS.map((_, k) => 0.5 + k * 0.45 + 0.004 * k * k);
const NOTES = MIDIS.map((midi, k) => ({ midi, onsetBeats: k, durBeats: 1 }));
const ANCHORS = new Set([0, 11]);
const BASE = NOTES.map((n, i) => ({ start: ANCHORS.has(i) ? TIMES[i] : TIMES[0] + (i / 11) * (TIMES[11] - TIMES[0]), estimated: !ANCHORS.has(i) }));
const OPTS = { confirmRise: 0 };
const run = (audio, attack) => hybridClicks({ samples: audio, sampleRate: RATE, notes: NOTES, baseline: BASE, options: attack ? { ...OPTS, attack } : OPTS });

describe('a placed note is put on its own attack (attack-snap.js)', () => {
  const detached = render(MIDIS, TIMES, { gap: 0.15 });

  it('detached notes: the path leads the attack, `attack: true` lands within 12 ms of it', () => {
    const gap = NOTES.map((_, i) => i).filter((i) => !ANCHORS.has(i));
    const before = run(detached).clicks; const { clicks: after, stats } = run(detached, true);
    const med = (cl) => gap.map((i) => cl[i].start - TIMES[i]).sort((a, b) => a - b)[gap.length >> 1];
    expect(med(before)).toBeLessThan(-0.02);
    for (const i of gap) expect(Math.abs(after[i].start - TIMES[i])).toBeLessThan(0.012);
    expect(stats.attacks).toBe(gap.length);
    for (const a of ANCHORS) expect(after[a].start).toBe(BASE[a].start); // a heard note is not touched
  });

  it('is off by default, and reaches the app through clickTimesOf options', () => {
    expect(run(detached, false).stats.attacks).toBeUndefined();
    const heads = NOTES.map((n, id) => ({ page: 0, x: id, y: 0, id }));
    const bridge = { timesOf: (h) => (ANCHORS.has(h.id) ? [{ start: TIMES[h.id] }] : []), timeOf: () => null };
    const of = (hybrid) => clickTimesOf({ bridge, heads, positions: NOTES.map((n) => n.onsetBeats), options: { aligner: 'hybrid', notes: NOTES, audio: { samples: detached, sampleRate: RATE }, hybrid: { ...OPTS, ...hybrid } } });
    // two heard notes are no line for the old estimate, so only what the path placed can differ
    const a = of({}); const b = of({ attack: true });
    const moved = a.filter((c, i) => c.start !== b[i].start).length;
    expect(moved).toBeGreaterThan(5);
  });

  it('a slur (the sound carries on) and a shallow dip are left exactly where the path put them', () => {
    for (const audio of [render(MIDIS, TIMES, { gap: 0 }), render(MIDIS, TIMES, { gap: 0.1, low: 0.4 })]) {
      // same-pitch pairs are where an own-pitch dip could be taken for an attack
      for (const k of [3, 9]) expect(quietAttack(audio, RATE, MIDIS[k], TIMES[k] - 0.093, TIMES[k] + 0.093)).toBe(null);
    }
  });

  it('a repeated pitch is put on a dip too shallow for any other note, and only with `repeat`', () => {
    const audio = render(MIDIS, TIMES, { gap: 0.1, low: 0.3 });
    const events = NOTES.map((n, i) => ({ time: TIMES[i] - 0.03, midis: [n.midi], placed: true }));
    const of = (options) => snapAttacks({ samples: audio, sampleRate: RATE, events, reach: 0.093, options });
    for (const k of [3, 9]) {
      expect(Math.abs(of({})[k] - TIMES[k])).toBeLessThan(0.012);
      expect(of({ repeat: false })[k]).toBe(null);
    }
    // one string of a double stop held on is not a repeat
    const chords = events.map((e, k) => (k === 3 ? { ...e, midis: [60, 72] } : e));
    expect(snapAttacks({ samples: audio, sampleRate: RATE, events: chords, reach: 0.093 })[3]).toBe(null);
  });

  it('never crosses the event before or after, moves only placed events, gives a chord one time', () => {
    const events = [
      { time: TIMES[4] - 0.04, midis: [67], placed: true },
      { time: TIMES[4] - 0.01, midis: [67], placed: true },
      { time: TIMES[5] - 0.05, midis: [64, 80], placed: true },
      { time: TIMES[6] - 0.05, midis: [69], placed: false },
      { time: null, midis: [62], placed: true },
    ];
    const t = snapAttacks({ samples: detached, sampleRate: RATE, events, reach: 0.093 });
    expect(t[0] === null || t[0] <= events[1].time).toBe(true);
    expect(t[1] === null || t[1] >= (t[0] ?? events[0].time)).toBe(true);
    expect(Math.abs(t[2] - TIMES[5])).toBeLessThan(0.012);
    expect(t[3]).toBe(null);
    expect(t[4]).toBe(null);
  });

  it('silence, a pitch over the Nyquist limit and a span with no audio answer null', () => {
    expect(quietAttack(new Float32Array(RATE), RATE, 60, 0.2, 0.4)).toBe(null);
    expect(quietAttack(detached, RATE, 140, 0.4, 0.6)).toBe(null);
    expect(quietAttack(detached, RATE, 60, 90, 91)).toBe(null);
  });
});
