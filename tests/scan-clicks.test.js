import { describe, it, expect } from 'vitest';
import { pairNotes } from '../src/ui/scan-view.js';
import { syncTake } from '../src/analysis/scan-sync.js';
import { clicksOfPack, columnsOf, packClicks, scanClicks } from '../src/analysis/scan-clicks.js';
import { pitchOf } from '../src/analysis/scan-notes.js';
import { NO_KEY } from '../src/analysis/scan-key.js';
import { bachTake, bachPlayed, wrongPieceTake } from '../src/fixtures/take-fixture.js';

const clicksFor = (heads, played) => {
  const pairing = pairNotes(heads, played);
  const bridge = syncTake({ heads, played, pairing });
  return { bridge, clicks: scanClicks({ heads, bridge }) };
};

// A bridge written by hand: heads of one line, some of them heard.
function made(starts, { space = 0.01, columns = null } = {}) {
  const heads = starts.map((_, i) => ({ page: 0, staff: 0, x: (columns?.[i] ?? i) * 0.02, y: 0.5, space, midi: 60 }));
  const spans = starts.map((t, headIndex) => (t === null ? null : {
    headIndex, head: heads[headIndex], start: t, end: t + 0.2, verdict: 'match',
  })).filter(Boolean);
  const of = (h) => spans.filter((s) => s.headIndex === (typeof h === 'number' ? h : heads.indexOf(h)));
  return {
    heads,
    bridge: {
      placed: spans.length > 0, spans, timesOf: of, timeOf: (h) => of(h)[0] ?? null,
    },
  };
}

describe('where a press on a printed note goes', () => {
  it('gives every head of a whole take its own note, and none of them as a guess', () => {
    const { heads, played } = bachTake();
    const { clicks } = clicksFor(heads, played);
    expect(clicks.map((c) => c?.start)).toEqual(played.map((n) => n.start));
    expect(clicks.some((c) => c.estimated)).toBe(false);
  });

  it('gives no time to a note the take never reached', () => {
    const { heads } = bachTake();
    const half = bachPlayed().slice(0, 16);
    const { clicks } = clicksFor(heads, half);
    expect(clicks.slice(0, 16).every((c) => Number.isFinite(c?.start))).toBe(true);
    expect(clicks.slice(16)).toEqual(Array(16).fill(null));
  });

  it('gives no times at all where the take could not be placed', () => {
    const { heads, played } = wrongPieceTake();
    const { bridge, clicks } = clicksFor(heads, played);
    expect(bridge.placed).toBe(false);
    expect(clicks).toEqual(heads.map(() => null));
  });

  it('places a note with no sound of its own between its neighbours, and says it is a guess', () => {
    const starts = Array.from({ length: 24 }, (_, i) => (i === 11 || i === 12 ? null : i * 0.5));
    const { heads, bridge } = made(starts);
    const clicks = scanClicks({ heads, bridge });
    expect(clicks[11].estimated).toBe(true);
    expect(clicks[11].start).toBeCloseTo(5.5, 1);
    expect(clicks[12].start).toBeCloseTo(6, 1);
    expect(clicks[10]).toEqual({ start: 5, estimated: false });
  });

  // Forty printed heads between two notes a half second apart: nobody played them, and spreading them over that
  // half second is forty confident wrong places.
  it('gives a skipped passage no times rather than spreading it over a moment', () => {
    const starts = Array.from({ length: 80 }, (_, i) => (i < 20 ? i * 0.5 : i >= 60 ? (i - 40) * 0.5 : null));
    const { heads, bridge } = made(starts);
    const clicks = scanClicks({ heads, bridge });
    expect(clicks.slice(20, 60)).toEqual(Array(40).fill(null));
    expect(clicks[19]).not.toBe(null);
    expect(clicks[60]).not.toBe(null);
  });

  it('keeps the estimates of a run the audio merged, which takes as long as it should', () => {
    const starts = Array.from({ length: 60 }, (_, i) => (i >= 24 && i < 34 ? null : i * 0.12));
    const { heads, bridge } = made(starts);
    const clicks = scanClicks({ heads, bridge });
    for (let i = 24; i < 34; i += 1) {
      expect(clicks[i]?.estimated).toBe(true);
      expect(Math.abs(clicks[i].start - i * 0.12)).toBeLessThan(0.05);
    }
  });

  // A phantom head in the row moves the printed columns and not the playing. The notes after it sit off the line by a
  // step, and are still the notes that were heard there.
  it('keeps the sound of a head whose pitch was exact when only the printed columns disagree, and marks it', () => {
    const starts = Array.from({ length: 40 }, (_, i) => (i < 6 ? i * 0.4 : i < 9 ? null : (i - 3) * 0.4));
    const { heads, bridge } = made(starts);
    const clicks = scanClicks({ heads, bridge });
    for (let i = 0; i < 6; i += 1) expect(clicks[i].start).toBeCloseTo(i * 0.4, 5);
    expect(clicks.slice(0, 6).some((c) => c.estimated)).toBe(true);
    // …as do heads the page priced through its clef alone, where that is what was played, and not where it was not
    const priced = (midi) => {
      const bare = made(starts);
      for (const s of bare.bridge.spans) {
        s.verdict = 'unpriced';
        s.played = { midi };
        s.head.matchMidi = 60;
      }
      return scanClicks(bare);
    };
    expect(priced(60)[2].start).toBeCloseTo(0.8, 5);
    expect(Math.abs(priced(61)[2].start - 0.8)).toBeGreaterThan(0.1);
    // …and one whose pitch was NOT exact goes where the line puts it, as on notation.
    const other = made(starts);
    for (const s of other.bridge.spans) if (s.headIndex < 6) s.verdict = 'near';
    const moved = scanClicks(other);
    expect(Math.abs(moved[2].start - 0.8)).toBeGreaterThan(0.1);
  });

  // Some heads keep their sound and the ones between follow the line, a step away from them: walked left to right that
  // was a zigzag through the take (415 backward steps over six real movements, 70 without the rule).
  it('never goes back in time along the row', () => {
    const starts = Array.from({ length: 40 }, (_, i) => (i < 9 ? (i === 2 || i === 4 ? null : i * 0.4)
      : i < 12 ? null : (i - 3) * 0.4));
    const { heads, bridge } = made(starts);
    const clicks = scanClicks({ heads, bridge });
    const times = clicks.map((c) => c?.start);
    const walk = times.filter(Number.isFinite);
    expect(walk.length).toBeGreaterThan(35);
    for (let i = 1; i < walk.length; i += 1) expect(walk[i]).toBeGreaterThanOrEqual(walk[i - 1]);
    // the ones with no sound go between the sounds either side of them, and the sounds are not moved
    expect(times[1]).toBeCloseTo(0.4, 5);
    expect(times[2]).toBeGreaterThan(0.4);
    expect(times[2]).toBeLessThan(1.2);
    expect(times[3]).toBeCloseTo(1.2, 5);
  });

  it('never moves a head that is shown as certain to make the order', () => {
    const starts = Array.from({ length: 30 }, (_, i) => i * 0.5);
    const { heads, bridge } = made(starts);
    expect(scanClicks({ heads, bridge }).map((c) => c.start)).toEqual(starts);
  });

  // What the worker is handed is plain data, and it gives the same answer.
  it('gives the same answer from a copy that has been through a message', () => {
    const { heads, played } = bachTake();
    const { bridge, clicks } = clicksFor(heads, played);
    expect(clicksOfPack(JSON.parse(JSON.stringify(packClicks({ heads, bridge }))))).toEqual(clicks);
  });

  it('counts a chord as one step of time', () => {
    const { heads } = made([0, 0, 1, 2], { columns: [0, 0, 1, 2] });
    expect(columnsOf(heads)).toEqual([0, 0, 1, 2]);
    // …and the first head of the next line is a new one, however near its x is.
    expect(columnsOf([...heads, { ...heads[3], staff: 1 }])).toEqual([0, 0, 1, 2, 3]);
  });
});

// A page read once and a take that goes back: |: A :| B. The pairing by path says so in `passes`.
describe('a head that was played twice', () => {
  const rng = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const line = (n, seed) => {
    const r = rng(seed); let at = 2;
    return Array.from({ length: n }, () => {
      at += (r() < 0.5 ? -1 : 1) * (r() < 0.6 ? 1 : r() < 0.7 ? 2 : 4);
      at = Math.max(-5, Math.min(13, at));
      return at;
    });
  };
  const steps = [...line(60, 5), ...line(60, 99)];
  const midiOf = (step) => pitchOf(step, 'bass', NO_KEY).midi;
  const heads = steps.map((step, i) => ({
    page: 0, staff: Math.floor(i / 20), x: (i % 20) / 20, y: 0.05 * Math.floor(i / 20), space: 0.005, step, clef: 'bass', key: null, midi: midiOf(step), matchMidi: midiOf(step),
  }));
  const order = [...Array(60).keys(), ...Array(120).keys()];
  const take = order.map((i, k) => ({ midi: midiOf(steps[i]), start: k * 0.25, end: k * 0.25 + 0.2, cents: 0 }));
  const answer = (played) => {
    const pairing = pairNotes(heads, played, { match: 'path' });
    return { pairing, clicks: scanClicks({ heads, bridge: syncTake({ heads, played, pairing }), pairing }) };
  };

  it('goes to its first time, and carries both', () => {
    const { pairing, clicks } = answer(take);
    expect(pairing.passes.map((p) => [p.from, p.to])).toEqual([[0, 59], [0, 119]]);
    expect(clicks[10]).toEqual({ start: 2.5, estimated: false, times: [{ start: 2.5, estimated: false }, { start: 17.5, estimated: false }] });
    expect(clicks[100]).toEqual({ start: 40, estimated: false });
  });

  it('is placed in each time through where it was not heard, and the times of a pass stay in order', () => {
    const { clicks } = answer(take.filter((_, k) => k !== 10 && k !== 70));
    expect(clicks[10].times.map((t) => t.estimated)).toEqual([true, true]);
    expect(clicks[10].times[0].start).toBeCloseTo(2.5, 1);
    expect(clicks[10].times[1].start).toBeCloseTo(17.5, 1);
    expect(clicks[10].start).toBe(clicks[10].times[0].start);
    for (const pass of [0, 1]) {
      const row = clicks.slice(0, 60).map((c) => c.times[pass].start);
      expect(row).toEqual([...row].sort((a, b) => a - b));
    }
  });

  it('is asked of the worker as one question with its passes in it', () => {
    const { pairing } = answer(take);
    const bridge = syncTake({ heads, played: take, pairing });
    const pack = structuredClone(packClicks({ heads, bridge, pairing }));
    expect(pack.passes).toEqual([{ from: 0, to: 59 }, { from: 0, to: 119 }]);
    expect(clicksOfPack(pack)).toEqual(scanClicks({ heads, bridge, pairing }));
    expect(packClicks({ heads, bridge }).passes).toBeUndefined();
  });
});
