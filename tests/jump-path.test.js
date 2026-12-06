import { describe, it, expect } from 'vitest';
import { jumpClicks, unheard, redraws, ownRun, JUMP_DEFAULTS } from '../src/analysis/jump-path.js';
import { clickTimesOf, clicksFromAlignment, lookFor, pressesOf } from '../src/analysis/scan-sync.js';
import { loadAligner, saveAligner, clickOptionsFor, DEFAULT_ALIGNER } from '../src/analysis/aligner-option.js';

// A bowed-like tone (tests/gap-path.test.js), one voice, each note held to the next one; `pause` = silence after it.
const RATE = 22050;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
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

// Forty notes that do not repeat themselves, written as if all were a beat long.
const MIDIS = [57, 60, 64, 62, 65, 59, 69, 67, 71, 66, 64, 72, 70, 62, 57, 68, 65, 73, 61, 60, 67, 63, 70, 58, 66, 69, 74, 62, 71, 59, 64, 68, 61, 72, 65, 57, 63, 69, 60, 66];
const NOTES = MIDIS.map((midi, k) => ({ midi, onsetBeats: k, durBeats: 1 }));
// The order they are PLAYED in, with lengths that have nothing to do with what is written (0.16-0.42 s); -1 = half a second of nothing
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
function solve(played, { notes = NOTES, options } = {}) {
  const samples = render(played);
  const heard = played.map(({ midi, start, end }) => ({ midi, start, end: end - 0.02, cents: 0 }));
  return clickTimesOf({
    bridge: { timesOf: () => [], timeOf: () => null }, heads: notes.map((n, i) => ({ page: 0, x: i, y: 0, midi: n.midi })), positions: notes.map((n) => n.onsetBeats),
    options: { aligner: 'jumps', audio: { samples, sampleRate: RATE }, notes, heard, jumps: { minRun: 3, gap: { confirmRise: 0.1 } }, ...options },
  });
}
const near = (times, t) => times.some((x) => Math.abs(x - t) < 0.15);

describe('one path with jumps (jump-path.js)', () => {
  it('a take that stops partway: every played note is placed and not one later note gets a time', () => {
    const played = play(range(0, 16));
    const clicks = solve(played);
    for (const p of played) expect(Math.abs(clicks[p.i].start - p.start)).toBeLessThan(0.15);
    for (const i of range(17, 40)) expect(clicks[i].start).toBeNull();
  });

  it('a take that begins in the middle: the notes before it get no time', () => {
    const played = play(range(18, 40));
    const clicks = solve(played);
    for (const i of range(0, 17)) expect(clicks[i].start).toBeNull();
    for (const p of played) expect(Math.abs(clicks[p.i].start - p.start)).toBeLessThan(0.15);
  });

  it('a jump back: the notes played twice carry both times, the others one', () => {
    const played = play([...range(0, 22), -1, ...range(12, 40)]);
    const clicks = solve(played);
    for (const i of range(13, 21)) {
      const all = played.filter((p) => p.i === i);
      expect(all).toHaveLength(2);
      for (const p of all) expect(near(clicks[i].times, p.start)).toBe(true);
      expect(clicks[i].times).toHaveLength(2);
      expect(clicks[i].start).toBe(Math.min(...clicks[i].times));
    }
    for (const i of [...range(0, 11), ...range(24, 40)]) expect(clicks[i].times).toHaveLength(1);
  });

  it('a jump forward: the notes left out get no time, the ones after it are right', () => {
    const played = play([...range(0, 14), ...range(26, 40)]);
    const clicks = solve(played);
    for (const i of range(15, 25)) expect(clicks[i].start).toBeNull();
    for (const p of played) expect(near(clicks[p.i].times, p.start)).toBe(true);
  });

  it('a long jump back, further than any short one, is followed too', () => {
    // 240 notes, no passage the same as another: each is a fixed walk on the numbers 57-74
    const notes = []; let x = 7;
    for (let k = 0; k < 240; k++) { x = (x * 73 + 41) % 1009; notes.push({ midi: 57 + (x % 18), onsetBeats: k, durBeats: 1 }); }
    for (let k = 1; k < 240; k++) if (notes[k].midi === notes[k - 1].midi) notes[k].midi += k % 2 ? 1 : -1;
    const order = [...range(150, 180), -1, ...range(20, 50)];
    let t = 0.4; const played = [];
    order.forEach((i, k) => { if (i < 0) { t += 0.6; return; } const d = 0.2 + 0.1 * ((k * 7) % 3); played.push({ i, midi: notes[i].midi, start: t, end: t + d }); t += d; });
    const clicks = solve(played, { notes });
    for (const p of played.slice(2)) expect(near(clicks[p.i].times, p.start)).toBe(true);
    for (const i of [...range(0, 19), ...range(52, 149), ...range(182, 240)]) expect(clicks[i].start).toBeNull();
  });

  it('another piece: nothing', () => {
    const other = [81, 79, 83, 84, 80, 86, 77, 82, 78, 85, 76, 83, 79, 88, 81, 84, 77, 80];
    const played = other.map((midi, k) => ({ midi, start: 0.4 + k * 0.3, end: 0.7 + k * 0.3 }));
    const clicks = solve(played.map((p, i) => ({ ...p, i })));
    expect(clicks.filter((c) => c.start !== null)).toHaveLength(0);
  });

  it('nothing but silence: nothing, and no exception', () => {
    const { clicks } = jumpClicks({ samples: new Float32Array(RATE * 4), sampleRate: RATE, notes: NOTES, heard: [], baseline: NOTES.map(() => ({ start: null, estimated: true })), baselineOf: (h, n) => n.map(() => ({ start: null, estimated: true })) });
    expect(clicks.every((c) => c.start === null)).toBe(true);
    expect(jumpClicks({ samples: new Float32Array(0), sampleRate: RATE, notes: [] }).clicks).toEqual([]);
  });

  it('a score written a tone away from what sounds (a transposing part) is followed all the same', () => {
    const played = play(range(0, 18));
    const clicks = solve(played, { notes: NOTES.map((n) => ({ ...n, midi: n.midi + 2 })) });
    for (const p of played) expect(Math.abs(clicks[p.i].start - p.start)).toBeLessThan(0.15);
    for (const i of range(19, 40)) expect(clicks[i].start).toBeNull();
  });

  it('`wrong` (an option, off): wrong notes in twos and threes: the path keeps its place through them, and each wrong one is where its sound began', () => {
    // a semitone too high, in clusters; nothing else wrong
    const wrong = new Set([6, 7, 14, 15, 16, 22, 23, 30, 31, 32]);
    const played = play(range(0, 40)).map((p) => (wrong.has(p.i) ? { ...p, midi: p.midi + 1 } : p));
    const clicks = solve(played, { options: { jumps: { minRun: 3, gap: { confirmRise: 0.1 }, wrong: 2.5 } } });
    for (const p of played) expect(Math.abs(clicks[p.i].start - p.start)).toBeLessThan(0.1);
    // without the wrong-note step the path jumps away from every cluster and leaves the notes in it without a time
    const before = solve(played, { options: { jumps: { minRun: 3, gap: { confirmRise: 0.1 }, wrong: null } } });
    expect([...wrong].filter((i) => before[i].start === null).length).toBeGreaterThanOrEqual(6);
  });

  it('`wrong` (an option, off): wrong notes one at a time: each is placed on its own sound, not on the note after it', () => {
    const wrong = new Set([3, 7, 11, 15, 23, 27, 31, 35]);
    const played = play(range(0, 40)).map((p) => (wrong.has(p.i) ? { ...p, midi: p.midi + 1 } : p));
    const clicks = solve(played, { options: { jumps: { minRun: 3, gap: { confirmRise: 0.1 }, wrong: 2.5 } } });
    for (const p of played.filter((x) => wrong.has(x.i))) expect(Math.abs(clicks[p.i].start - p.start)).toBeLessThan(0.05);
    const before = solve(played, { options: { jumps: { minRun: 3, gap: { confirmRise: 0.1 }, wrong: null } } });
    expect(played.filter((p) => wrong.has(p.i) && !(Math.abs(before[p.i].start - p.start) < 0.05)).length).toBeGreaterThanOrEqual(4);
  });

  // A fixed generator, and tunes made of the score's own pitches in another order (the same generator every time).
  const lcg = (seed) => { let x = seed; return () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; }; };
  const otherTune = (seed, n) => { const r = lcg(seed); return Array.from({ length: n }, () => MIDIS[Math.floor(r() * MIDIS.length)]); };

  it('`wrong` (an option, off): about three notes in ten wrong, a semitone up or a tone down: a press on any note plays it, right or wrong', () => {
    const r = lcg(31);
    const wrong = new Set(range(0, 40).filter(() => r() < 0.3));
    const played = play(range(0, 40), () => 0.25).map((p) => (wrong.has(p.i) ? { ...p, midi: p.midi + (r() < 0.5 ? 1 : -2) } : p));
    const plays = (clicks) => played.filter((p) => clicks[p.i].start !== null && Math.abs(clicks[p.i].start - p.start) < 0.1).length;
    // 36 of 40 with, 23 without. Also 23 while the wrong-note reading had to hear as many notes sounding at their own pitch as
    // the believed runs it replaces with its wrong notes not counted as sounds it accounts for.
    expect(plays(solve(played, { options: { jumps: { minRun: 3, gap: { confirmRise: 0.1 }, wrong: 2.5 } } }))).toBeGreaterThanOrEqual(34);
    expect(plays(solve(played, { options: { jumps: { minRun: 3, gap: { confirmRise: 0.1 } } } }))).toBeLessThanOrEqual(26);
  });

  it('`wrong` counts only inside a run already believed without it: another tune refused without wrong notes is refused with them', () => {
    // with a wrong-note state anywhere in the path (before round 2 of wave 3) these two came back with 15 and 14 clicks
    for (const seed of [15, 16]) {
      const played = otherTune(seed * 7919, 24).map((midi, k) => ({ midi, start: 0.4 + k * 0.3, end: 0.7 + k * 0.3 }));
      expect(solve(played, { options: { jumps: { minRun: 3, gap: { confirmRise: 0.1 } } } }).filter((c) => c.start !== null)).toHaveLength(0);
      expect(solve(played, { options: { jumps: { minRun: 3, gap: { confirmRise: 0.1 }, wrong: 2.5 } } }).filter((c) => c.start !== null)).toHaveLength(0);
    }
  });

  // A passage (notes 4-17), then twenty notes of noodling on the score's own pitches.
  const noodle = (seed) => {
    const r = lcg(seed * 104729);
    let t = 0.4; const played = [];
    for (const i of range(4, 18)) { played.push({ i, midi: MIDIS[i], start: t, end: t + 0.28 }); t += 0.3; }
    for (let k = 0; k < 20; k++) { played.push({ i: -1, midi: MIDIS[Math.floor(r() * MIDIS.length)], start: t, end: t + 0.28 }); t += 0.3; }
    return played;
  };
  const outside = (played, jumps) => solve(played, { options: { jumps: { minRun: 3, gap: { confirmRise: 0.1 }, ...jumps } } }).filter((c, i) => c.start !== null && (i < 4 || i > 17)).length;

  it('`wrong` never takes a stretch of the recording that a believed run of other notes accounts for', () => {
    // joining two believed runs across the time of others gave these 17 and 14 notes outside the passage a time, against 8
    // and 12 without wrong notes
    for (const seed of [13, 16]) {
      const played = noodle(seed);
      expect(outside(played, { wrong: 2.5 })).toBe(outside(played, {}));
    }
  });

  it('`wrong` never carries a believed run past its own written notes: a passage, then noodling on the same pitches', () => {
    // with the wrong-note reading allowed to reach past the believed runs it holds, these gave 17 and 11 notes outside the
    // passage a time, against 6 and 6 without wrong notes
    for (const seed of [4, 7]) {
      const played = noodle(seed);
      expect(outside(played, { wrong: 2.5 })).toBe(outside(played, {}));
    }
  });

  it('`wrong` never changes how far the take is judged to keep the written rhythm: that is read without wrong notes', () => {
    // A wrong note is placed where any sound began, so its length says nothing of the player's rhythm. Read on the runs with
    // wrong notes, another recording's believed run of chance matches went "free", near anchors came on and all 19 of its
    // notes got a time where without wrong notes none had (--control wrong, loop bench, mn-plain-2241; REPORT.md round 3).
    for (const [seed, share] of [[31, 0.3], [47, 0.4]]) {
      const r = lcg(seed);
      const wrong = new Set(range(0, 40).filter(() => r() < share));
      const played = play(range(0, 40), () => 0.25).map((p) => (wrong.has(p.i) ? { ...p, midi: p.midi + (r() < 0.5 ? 1 : -2) } : p));
      const stats = (jumps) => { let st = null; solve(played, { options: { jumps: { minRun: 3, gap: { confirmRise: 0.1 }, ...jumps }, onStats: (x) => { st = x; } } }); return st; };
      const on = stats({ wrong: 2.5 }); const off = stats({});
      expect(on.wrongRuns).toBeGreaterThan(0);
      expect(on.stray).toBe(off.stray);
    }
  });

  it('`wrong`: each rule a run with wrong notes must meet to stand for the believed runs it holds', () => {
    const o = JUMP_DEFAULTS;
    const inside = [{ first: 10, last: 20, from: 3, to: 6, quality: 1.0, count: 9 }];
    const ok = { first: 10, last: 20, from: 2.9, to: 6.1, own: 1.4, count: 9, w: 2 };
    const rest = [{ first: 30, last: 40, from: 8, to: 11, quality: 1.4, count: 11 }];
    expect(redraws(ok, inside, rest, [11, 9], o)).toBe(true);
    // believed on its right notes as strictly as a short run that needs help (1.2), not merely as any run (0.7)
    expect(redraws({ ...ok, own: 1.1 }, [{ ...inside[0], quality: 0.8 }], rest, [11, 9], o)).toBe(false);
    expect(redraws({ ...ok, own: 1.25 }, [{ ...inside[0], quality: 0.8 }], rest, [11, 9], o)).toBe(true);
    // long enough to be believed alone
    expect(redraws({ ...ok, count: o.minRun - 1 }, inside, rest, [11, 9], o)).toBe(false);
    // no more wrong notes than right ones
    expect(redraws({ ...ok, count: 6, w: 7 }, inside, rest, [13, 6], o)).toBe(false);
    expect(redraws({ ...ok, count: 7, w: 7 }, inside, rest, [14, 7], o)).toBe(true);
    // at least as many sounds as the runs it replaces accounted for
    expect(redraws(ok, inside, rest, [8, 9], o)).toBe(false);
    // believed more than they were (weighted by their notes)
    expect(redraws(ok, [{ ...inside[0], quality: 1.4 }], rest, [11, 9], o)).toBe(false);
    expect(redraws(ok, [{ ...inside[0], quality: 1.5, count: 2 }, { first: 15, last: 20, from: 4.5, to: 6, quality: 1.2, count: 8 }], rest, [11, 9], o)).toBe(true);
    // it holds them in time, and takes no time a believed run of other notes accounts for
    expect(redraws(ok, [{ ...inside[0], to: 6.5 }], rest, [11, 9], o)).toBe(false);
    expect(redraws(ok, inside, [{ ...rest[0], from: 5 }], [11, 9], o)).toBe(false);
    // no wrong note, or nothing it holds: nothing to redraw
    expect(redraws({ ...ok, w: 0 }, inside, rest, [11, 9], o)).toBe(false);
    expect(redraws(ok, [], rest, [11, 9], o)).toBe(false);
  });

  it('`wrong`: a run is cut at wrong notes at its ends and to the written notes it may redraw', () => {
    // a fake path of four steps per note, every note's evidence 1 and rising where the path turns to it
    const T = 60; const ones = () => new Float32Array(T).fill(1);
    const path = { ems: [ones()], rises: [ones()], cls: new Array(20).fill(0), at: (t) => t * 0.1 };
    const visit = (e, k, wrong = false) => ({ e, from: 4 * k, to: 4 * k + 3, how: 1, wrong });
    const top = ones();
    const run = { visits: [visit(4, 0, true), visit(5, 1, true), visit(6, 2), visit(7, 3, true), visit(8, 4), visit(9, 5), visit(10, 6), visit(11, 7, true)] };
    const b = ownRun(path, run, top);
    expect([b.first, b.last, b.count, b.w]).toEqual([6, 10, 4, 1]);
    expect(b.from).toBeCloseTo(0.8); expect(b.to).toBeCloseTo(2.7);
    const c = ownRun(path, run, top, 0, 8);
    expect([c.first, c.last, c.count, c.w]).toEqual([6, 8, 2, 1]);
    expect(ownRun(path, { visits: [visit(4, 0, true), visit(5, 1, true)] }, top)).toBeNull();
  });

  it('stats.wrongRuns is there on every way out, also a take refused whole or no take at all', () => {
    const nothing = (h, n) => n.map(() => ({ start: null, estimated: true }));
    expect(jumpClicks({ samples: new Float32Array(RATE * 2), sampleRate: RATE, notes: NOTES, heard: [], baseline: nothing([], NOTES), baselineOf: nothing, options: { wrong: 2.5 } }).stats.wrongRuns).toBe(0);
    expect(jumpClicks({ samples: new Float32Array(0), sampleRate: RATE, notes: [] }).stats.wrongRuns).toBe(0);
    expect(jumpClicks({ samples: new Float32Array(100), sampleRate: RATE, notes: NOTES, heard: [], baseline: nothing([], NOTES), baselineOf: nothing }).stats.wrongRuns).toBe(0);
  });

  it('a take that does not keep the written rhythm: the written lengths say less, and a note the segmenter missed lands nearer', () => {
    // written lengths scrambled (0.5 to 3 beats), played lengths that have nothing to do with them; every third note unheard
    const wl = MIDIS.map((_, k) => [0.5, 3, 1, 2, 0.5, 1.5, 3, 0.5][(k * 5 + 3) % 8]);
    let beat = 0;
    const notes = MIDIS.map((midi, k) => { const n = { midi, onsetBeats: beat, durBeats: wl[k] }; beat += wl[k]; return n; });
    const run = (rhythm, jumps) => {
      let t = 0.4;
      const played = MIDIS.map((midi, i) => { const d = rhythm(i); const p = { i, midi, start: t, end: t + d }; t += d; return p; });
      const samples = render(played);
      const heard = played.filter((p) => p.i % 3 !== 1).map(({ midi, start, end }) => ({ midi, start, end: end - 0.02, cents: 0 }));
      let stray = null;
      const clicks = clickTimesOf({
        bridge: { timesOf: () => [], timeOf: () => null }, heads: notes.map((n, i) => ({ page: 0, x: i, y: 0, midi: n.midi })), positions: notes.map((n) => n.onsetBeats),
        options: { aligner: 'jumps', audio: { samples, sampleRate: RATE }, notes, heard, jumps: { minRun: 3, gap: { confirmRise: 0.1 }, ...jumps }, onStats: (s) => { stray = s.stray; } },
      });
      const missed = played.filter((p) => p.i % 3 === 1);
      return { clicks, stray, ok: missed.filter((p) => Math.abs(clicks[p.i].start - p.start) < 0.05).length };
    };
    const free = (i) => 0.16 + 0.13 * ((i * 7) % 3);
    const adaptive = run(free, {});
    const written = run(free, { trustMin: 1 }); // the written rhythm trusted whatever the take shows
    expect(adaptive.stray).toBeGreaterThan(JUMP_DEFAULTS.strayHigh);
    expect(adaptive.ok).toBeGreaterThanOrEqual(written.ok + 2);
    // a take that keeps the written rhythm is not touched by it
    const kept = (i) => 0.12 * wl[i] + 0.04;
    const a = run(kept, {}); const b = run(kept, { trustMin: 1, strayNear: 0 });
    expect(a.stray).toBeLessThan(JUMP_DEFAULTS.strayLow);
    expect(a.clicks).toEqual(b.clicks);
  });

  it('unheard(): a stretch the path only ran through, step by step with nothing sounding, is left out; a short or a held one is not', () => {
    // twenty events, one pitch class each; a visit = [event, steps]; `low` events have no evidence and no rise
    const make = (plan, low) => {
      const T = plan.reduce((a, [, n]) => a + n, 0);
      const ems = []; const rises = []; const visits = []; let t = 0;
      for (const [e, n] of plan) {
        const em = new Float32Array(T); const rise = new Float32Array(T);
        for (let k = t; k < t + n; k++) em[k] = low.has(e) ? -0.5 : 0.5;
        rise[t] = low.has(e) ? 0 : 1;
        ems[e] = em; rises[e] = rise; visits.push({ e, from: t, to: t + n - 1, how: 1 }); t += n;
      }
      return { path: { ems, rises, cls: Int32Array.from(range(0, plan.length)) }, run: { visits } };
    };
    const o = JUMP_DEFAULTS;
    const ran = range(6, 14);
    let { path, run } = make(range(0, 20).map((e) => [e, ran.includes(e) ? 1 : 8]), new Set(ran));
    // the edges are blurred by the five-note window it is judged in: the inner six, and nothing that sounded
    const out = unheard(path, run, o);
    expect(range(7, 13).every((e) => out.has(e))).toBe(true);
    expect([...out].every((e) => ran.includes(e))).toBe(true);
    // three such notes: too few to say
    ({ path, run } = make(range(0, 20).map((e) => [e, e >= 6 && e < 9 ? 1 : 8]), new Set([6, 7, 8])));
    expect(unheard(path, run, o).size).toBe(0);
    // the same eight held for eight steps each (played softly, or not at all, but the path stayed): not passed through
    ({ path, run } = make(range(0, 20).map((e) => [e, 8]), new Set(ran)));
    expect(unheard(path, run, o).size).toBe(0);
  });

  it('reads nothing but the audio, the notes and what was heard', () => {
    const played = play(range(0, 16));
    const a = solve(played);
    const b = solve(played, { notes: NOTES.map((n, k) => ({ ...n, id: k, start_time: 99, row: 3 })) });
    expect(b).toEqual(a);
  });
});

// What is practised most: a bar or two over and over, few pitches, notes written again at the same pitch.
describe('short phrases and little material', () => {
  const scale = [48, 50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67, 69, 71, 72];
  const walk = (n, seed) => {
    let x = seed; let at = 7;
    return Array.from({ length: n }, () => {
      x = (x * 1103515245 + 12345) % 2147483648;
      const by = [-3, -2, -1, 1, 2, 4][Math.floor((x / 2147483648) * 6)];
      at += at + by < 0 || at + by > 14 ? -by : by;
      return scale[at];
    });
  };
  // played evenly at 0.3 s a note, a breath of 0.4 s before every return
  const perform = (midis, order) => {
    let t = 0.5;
    return order.map((i, k) => {
      if (k && i <= order[k - 1]) t += 0.4;
      const n = { i, midi: midis[i], start: t, end: t + 0.27 };
      t += 0.3;
      return n;
    });
  };
  const clicksOf = (midis, played) => solve(played, { notes: midis.map((midi, k) => ({ midi, onsetBeats: k, durBeats: 1 })), options: { jumps: {} } });

  for (const [len, times] of [[6, 3], [8, 2], [8, 4], [12, 2], [16, 3]]) {
    it(`a phrase of ${len} notes played ${times} times: both the playings and the rest of the tune`, () => {
      let all = 0; let hit = 0; let pressed = 0; let presses = 0; let ghosts = 0;
      const seeds = [7, 11, 23, 42, 77, 101, 999, 1234];
      for (const seed of seeds) {
        const midis = walk(60, seed);
        const played = perform(midis, Array.from({ length: times }, () => range(20, 20 + len)).flat());
        const clicks = clicksOf(midis, played);
        for (const p of played) { all++; if (near(clicks[p.i].times, p.start)) hit++; }
        for (const i of range(20, 20 + len)) { presses++; if (clicks[i].start !== null && played.some((p) => p.i === i && Math.abs(p.start - clicks[i].start) < 0.15)) pressed++; }
        ghosts += clicks.filter((c, i) => c.start !== null && (i < 20 || i >= 20 + len)).length;
      }
      expect(pressed / presses).toBeGreaterThanOrEqual(0.98); // a press goes to a playing
      expect(hit / all).toBeGreaterThanOrEqual(0.95);         // every playing is there (the note at a breath may be taken for the one before it)
      expect(ghosts).toBeLessThanOrEqual(seeds.length);       // 60 - len notes a tune nobody played
    });
  }

  it('the middle of a tune whose beginning has the same pitches', () => {
    const midis = [60, 60, 67, 67, 69, 69, 67, 65, 65, 64, 64, 62, 62, 60, 67, 67, 65, 65, 64, 64, 62, 67, 67, 65, 65, 64, 64, 62, 60, 60, 67, 67, 69, 69, 67, 65, 65, 64, 64, 62, 62, 60];
    const played = perform(midis, range(14, 28));
    const clicks = clicksOf(midis, played);
    for (const p of played) expect(near(clicks[p.i].times, p.start)).toBe(true);
    for (const i of [...range(0, 14), ...range(28, 42)]) expect(clicks[i].start).toBeNull();
  });

  it('few pitches, played whole: no note is refused', () => {
    const buns = [64, 62, 60, 64, 62, 60, 60, 60, 60, 60, 62, 62, 62, 62, 64, 62, 60];
    const alberti = Array.from({ length: 8 }, () => [48, 55, 52, 55]).flat();
    for (const midis of [buns, alberti, Array(24).fill(60), Array.from({ length: 32 }, (_, k) => 60 + 2 * (k % 2))]) {
      expect(clicksOf(midis, perform(midis, range(0, midis.length)).map((p, k) => ({ ...p, start: 0.5 + k * 0.3, end: 0.77 + k * 0.3 }))).filter((c) => c.start === null)).toEqual([]);
    }
  });

  it('a short take is believed on what was heard too: another piece in the same key is still nothing', () => {
    const midis = walk(60, 42);
    const other = walk(200, 4321).slice(150, 170).map((m) => m + 1);
    const clicks = clicksOf(midis, perform(other, range(0, 20)));
    expect(clicks.filter((c) => c.start !== null)).toEqual([]);
  });
});

describe('the option, in scan-sync.js and the app', () => {
  it('without it nothing changes, and without audio it is the old estimate', () => {
    const heads = NOTES.map((n, i) => ({ page: 0, x: i, y: 0, midi: n.midi }));
    const bridge = { timesOf: (h) => (h.x % 3 ? [] : [{ start: 1 + h.x * 0.3, verdict: 'match' }]), timeOf: () => null };
    const positions = NOTES.map((n) => n.onsetBeats);
    const plain = clickTimesOf({ bridge, heads, positions });
    expect(clickTimesOf({ bridge, heads, positions, options: { aligner: 'jumps', notes: NOTES } })).toEqual(plain);
    expect(plain.every((c) => !('times' in c))).toBe(true);
  });

  const played = play([...range(0, 22), -1, ...range(12, 30)]);
  // what alignScore hands over: one playing per note, the second playing of 12-21 as sounds with no note
  const attempts = (() => {
    const first = new Map();
    const rest = [];
    for (const p of played) { const sound = { midi: p.midi, start: p.start, end: p.end - 0.02, cents: 0 }; if (first.has(p.i)) rest.push({ played: sound, score: null, verdict: 'extra' }); else first.set(p.i, sound); }
    return [...NOTES.map((n, i) => ({ scoreNoteId: `n${i}`, pass: 0, score: n, played: first.get(i) ?? null, verdict: first.has(i) ? 'match' : 'missed' })), ...rest];
  })();
  const audio = { samples: render(played), sampleRate: RATE };
  const jumps = { minRun: 3, gap: { confirmRise: 0.1 } };

  it('clicksFromAlignment: both playings of a repeated note, and no entry for a note after the end', () => {
    const map = clicksFromAlignment(attempts, { aligner: 'jumps', audio, jumps });
    expect(map.get('n16').times).toHaveLength(2);
    expect(near(map.get('n16').times, played.filter((p) => p.i === 16)[1].start)).toBe(true);
    for (const i of range(31, 40)) expect(map.has(`n${i}`)).toBe(false);
    expect(map.get('n3').pinned).toBe(false);
  });

  it('pressing a note plays every playing in turn; a note nobody played is not a press, even if the pairing had it', () => {
    const map = clicksFromAlignment(attempts, { aligner: 'jumps', audio, jumps });
    const sounds = attempts.map((a) => a.played).filter(Boolean);
    const twice = pressesOf(map.get('n16'), sounds);
    expect(twice).toHaveLength(2);
    expect(twice.map((p) => p.at)).toEqual(map.get('n16').times);
    expect(pressesOf({ start: sounds[2].start, times: [sounds[2].start] }, sounds)[0].sound).toBe(sounds[2]);
    expect(pressesOf({ start: sounds[2].start + 0.05, times: [] }, sounds)[0].sound).toBeNull();
    expect(pressesOf(map.get('n35'), sounds)).toEqual([]);
    expect(pressesOf({ start: 9.5, times: [2, 9.5], pinned: true }, sounds)).toEqual([{ at: 9.5, sound: null }, { at: 2, sound: null }]);
  });

  it('a note with no time still has somewhere for the fix to open', () => {
    const clicks = new Map([['b', { start: 2 }], ['e', { start: 5 }]]);
    expect([...lookFor(['a', 'b', 'c', 'd', 'e', 'f'], clicks, (id) => (id === 'c' ? 3.3 : null))]).toEqual([['a', 2], ['c', 3.3], ['d', 5], ['f', 5]]);
    expect([...lookFor(['a'], new Map())]).toEqual([['a', 0]]);
  });

  it('a note the player put somewhere by hand stays there', () => {
    const map = clicksFromAlignment(attempts, { aligner: 'jumps', audio, jumps, pins: new Map([['n5', 2.345], ['n35', 9.5]]) });
    expect(map.get('n5')).toMatchObject({ start: 2.345, estimated: false, uncertain: false, pinned: true });
    expect(map.get('n35')).toMatchObject({ start: 9.5, pinned: true });
  });

  it('`attack` is an option of its own: a placed note of any run, also one that begins partway through the take, is put on its own attack', () => {
    // detached: 120 ms of silence before each next note, so the 186 ms frame reaches into the note before it begins
    const order = [...range(0, 22), -1, ...range(12, 40)];
    const played = play(order, () => 0.4);
    const samples = render(played.map((p) => ({ ...p, end: p.end - 0.12 })));
    // every third note is not heard, so it is placed by the path
    const heard = played.filter((_, k) => k % 3 !== 1).map(({ midi, start, end }) => ({ midi, start, end: end - 0.14, cents: 0 }));
    const of = (attack) => clickTimesOf({
      bridge: { timesOf: () => [], timeOf: () => null }, heads: NOTES.map((n, i) => ({ page: 0, x: i, y: 0, midi: n.midi })), positions: NOTES.map((n) => n.onsetBeats),
      options: { aligner: 'jumps', audio: { samples, sampleRate: RATE }, notes: NOTES, heard, jumps: { minRun: 3, gap: { confirmRise: 0.1 }, ...(attack === undefined ? {} : { attack }) } },
    });
    const errors = (clicks, from) => played.filter((p, k) => k >= from && k % 3 === 1).map((p) => Math.min(...(clicks[p.i].times ?? []).map((t) => Math.abs(t - p.start)), 9)).sort((a, b) => a - b);
    const off = of(undefined); const on = of(true);
    expect(of(false)).toEqual(off);
    for (const from of [0, 24]) { // 24 = the second run only
      const a = errors(off, from); const b = errors(on, from);
      expect(a[a.length >> 1]).toBeGreaterThan(0.02);
      expect(b[b.length >> 1]).toBeLessThan(0.012);
    }
    expect(on.map((c) => c.times.length)).toEqual(off.map((c) => c.times.length));
  });

  it('a run whose own pairing is poor: no note gets a time outside the stretch of the take the run was played in', () => {
    // one note in three heard, a jump back (builder 1 of wave 3 saw notes of the second run at 28-59 s in a 21 s take)
    const order = [...range(0, 22), -1, ...range(12, 40)];
    const played = play(order, () => 0.4);
    const samples = render(played.map((p) => ({ ...p, end: p.end - 0.12 })));
    const heard = played.filter((_, k) => k % 3 === 0).map(({ midi, start, end }) => ({ midi, start, end: end - 0.14, cents: 0 }));
    const of = (jumps) => clickTimesOf({
      bridge: { timesOf: () => [], timeOf: () => null }, heads: NOTES.map((n, i) => ({ page: 0, x: i, y: 0, midi: n.midi })), positions: NOTES.map((n) => n.onsetBeats),
      options: { aligner: 'jumps', audio: { samples, sampleRate: RATE }, notes: NOTES, heard, jumps: { minRun: 3, gap: { confirmRise: 0.1 }, ...jumps } },
    });
    const end = samples.length / RATE;
    const outside = (clicks) => clicks.flatMap((c) => c.times ?? []).filter((t) => t < 0 || t > end).length;
    expect(outside(of({}))).toBe(0);
    expect(outside(of({ inRun: false }))).toBeGreaterThan(0);
  });

  it('`fillNull` (an option, off): a believed run whose own pairing found nothing: its notes get the path\'s moments, marked as guesses, not nothing', () => {
    const played = play([...range(4, 20), -1, ...range(4, 20)]);
    const samples = render(played);
    const heard = played.map(({ midi, start, end }) => ({ midi, start, end: end - 0.02, cents: 0 }));
    const nothing = (h, n) => n.map(() => ({ start: null, estimated: true }));
    const of = (fillNull) => jumpClicks({ samples, sampleRate: RATE, notes: NOTES, heard, baseline: nothing(heard, NOTES), baselineOf: nothing, options: { minRun: 3, fillNull } }).clicks;
    const on = of(true);
    for (const p of played) expect(near(on[p.i].times, p.start)).toBe(true);
    expect(range(5, 19).every((i) => on[i].estimated)).toBe(true);
    for (const i of [...range(0, 3), ...range(21, 40)]) expect(on[i].start).toBeNull();
    expect(of(false).every((c) => c.start === null)).toBe(true);
  });

  it('`gap: null` means the gap path\'s defaults, as it does to gap-path.js, and does not throw', () => {
    const played = play(range(0, 20));
    const samples = render(played);
    const heard = played.map(({ midi, start, end }) => ({ midi, start, end: end - 0.02, cents: 0 }));
    const nothing = (h, n) => n.map(() => ({ start: null, estimated: true }));
    const of = (gap) => jumpClicks({ samples, sampleRate: RATE, notes: NOTES, heard, baseline: nothing(heard, NOTES), baselineOf: nothing, options: { minRun: 3, gap } }).clicks;
    const off = of(null);
    expect(off.map((c) => c.start)).toEqual(of({}).map((c) => c.start));
    expect(of(undefined).map((c) => c.start)).toEqual(of({}).map((c) => c.start));
  });

  it('is stored and handed on like the hybrid, and anything unknown gets the notation default, a stored old stays old', () => {
    const store = new Map();
    const fake = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    saveAligner('jumps', fake);
    expect(loadAligner(fake)).toBe('jumps');
    saveAligner('nonsense', fake);
    expect(loadAligner(fake)).toBe(DEFAULT_ALIGNER);
    saveAligner('old', fake);
    expect(loadAligner(fake)).toBe('old');
    expect(clickOptionsFor({ extract: () => audio.samples, duration: 1, sampleRate: RATE }, 'jumps').aligner).toBe('jumps');
  });
});

// w5-notdef review, problem 1: under the path with jumps a pin moved its guessed neighbours only where the path read the take whole
// in one run (its baseline already held the pin). A take with a restart or an early stop took its starting times from estimateOf,
// which never saw the pin: the guesses stayed on their old 0.3 s grid, the next one BEFORE the pin. The scenario of
// tools/click-fix-check.mjs (a held sound swallowed notes 18-27, the tempo leans late there), with a take that stops after note 33.
describe('a pin under the path with jumps, in a take that stops early', async () => {
  const { parseScore } = await import('../src/analysis/musicxml.js');
  const { synthRecording } = await import('../src/fixtures/take-fixture.js');
  const { alignScore } = await import('../src/analysis/align-score.js');
  const MELODY = [0, 2, 4, 5, 7, 5, 4, 2, 0, 4, 7, 9, 7, 4, 2, 0];
  const step = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  let bars = '';
  for (let m = 0; m < 6; m++) {
    bars += `<measure number="${m + 1}">`;
    if (m === 0) bars += '<attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
    for (let k = 0; k < 8; k++) { const d = MELODY[(m * 8 + k) % 16]; bars += `<note><pitch><step>${step[d % 7]}</step><octave>${4 + (d >= 7 ? 1 : 0)}</octave></pitch><duration>1</duration><type>eighth</type></note>`; }
    bars += '</measure>';
  }
  const parsed = parseScore(`<?xml version="1.0"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>M</part-name></score-part></part-list><part id="P1">${bars}</part></score-partwise>`, { partIndex: 0 }).notes;
  const truth = parsed.map((n, i) => 0.8 + i * 0.3 + (i >= 16 && i < 32 ? 0.45 * Math.sin((Math.PI * (i - 15)) / 17) : 0));
  const lost = range(18, 28);
  const played = parsed.map((n, i) => ({ midi: n.midi, start: truth[i], end: truth[i] + 0.24, i })).filter((p) => !lost.includes(p.i) && p.i < 34);
  const rec = synthRecording([...played, { midi: parsed[22].midi, start: truth[18], end: truth[27] + 0.24 }].sort((a, b) => a.start - b.start));
  const aligned = alignScore(played, parsed);
  const ids = parsed.map((n) => n.id);
  const options = { ...clickOptionsFor(rec, 'jumps+attack+repeats'), heard: [...played] };
  const pick = 23;

  it('setting one lost note moves the guesses beside it, in order, closer to the truth', () => {
    const before = clicksFromAlignment(aligned.attempts, options);
    const after = clicksFromAlignment(aligned.attempts, { ...options, pins: new Map([[ids[pick], truth[pick]]]) });
    // the case this is about: the path did not read the take whole (the notes after the stop have no time)
    expect(after.has(ids[40])).toBe(false);
    expect(after.get(ids[pick])).toMatchObject({ start: truth[pick], pinned: true });
    const both = lost.filter((i) => i !== pick && Number.isFinite(before.get(ids[i])?.start) && Number.isFinite(after.get(ids[i])?.start));
    const moved = both.filter((i) => Math.abs(after.get(ids[i]).start - before.get(ids[i]).start) > 0.01);
    expect(moved.length).toBeGreaterThanOrEqual(3);
    const err = (m) => both.reduce((s, i) => s + Math.abs(m.get(ids[i]).start - truth[i]), 0);
    expect(err(after)).toBeLessThan(err(before));
    const timed = ids.map((id) => after.get(id)?.start).filter(Number.isFinite);
    for (let k = 1; k < timed.length; k++) expect(timed[k]).toBeGreaterThanOrEqual(timed[k - 1]);
  });
});
