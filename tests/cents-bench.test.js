// The maths of tools/cents-bench.mjs: the shift that is applied is the shift that is meant, the truth is the truth, and the
// tables count what they say. A bench that is wrong by five cents would say the app is.
import { describe, it, expect } from 'vitest';
import { lengthBin, loudBin, ratioOf, fold, printedCents, centreCents, quantile, median, share, summarizeErrors, flips, overlap, trackCents, resample, tone, noise, stretchOf, fitsWritten, periodsIn, floorMs, longEnough } from '../tools/cents-bench-math.mjs';
import { VARIANTS, shiftRows, absRows, offeredA, hearTones, pairTake, GATE, OLD_GATE, MID_GATE } from '../tools/cents-bench.mjs';

// The frequency of a nearly pure tone: the phase advance of a windowed DFT at `near` between two places.
function frequencyOf(x, sr, near) {
  const N = 8192; const at = (from) => { let re = 0; let im = 0; for (let i = 0; i < N; i++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N); const a = (2 * Math.PI * near * (from + i)) / sr; re += w * x[from + i] * Math.cos(a); im -= w * x[from + i] * Math.sin(a); } return Math.atan2(im, re); };
  const gap = 4096; const d = at(6000 + gap) - at(6000);
  return near + (Math.atan2(Math.sin(d), Math.cos(d)) * sr) / (2 * Math.PI * gap);
}
const sine = (f, sr, n) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * f * i) / sr));

describe('the resampler', () => {
  it('moves the pitch by the asked cents, to a hundredth of a cent', () => {
    for (const c of [10, -10, 25, -25]) for (const f of [110, 440, 1760]) {
      const y = resample(sine(f, 48000, 40000), ratioOf(c)); const want = f * ratioOf(c);
      expect(Math.abs(1200 * Math.log2(frequencyOf(y, 48000, want * 1.0005) / want))).toBeLessThan(0.01);
    }
  });
  it('moves a time t to t / ratio and keeps the level', () => {
    const x = new Float32Array(20000); x[10000] = 1; const y = resample(x, ratioOf(25));
    let best = 0; for (let i = 0; i < y.length; i++) if (Math.abs(y[i]) > Math.abs(y[best])) best = i;
    expect(Math.abs(best - 10000 / ratioOf(25))).toBeLessThanOrEqual(1);
    const z = resample(sine(440, 44100, 30000), ratioOf(-10)); let p = 0; for (let i = 5000; i < 20000; i++) p += z[i] ** 2;
    expect(Math.sqrt(p / 15000)).toBeCloseTo(0.5 / Math.SQRT2, 3);
  });
  it('an empty input gives an empty output, whichever way the shift goes', () => {
    for (const c of [-25, -10, 10, 25]) expect(resample(new Float32Array(0), ratioOf(c))).toHaveLength(0);
    expect(resample(new Float32Array(1), ratioOf(-25))).toHaveLength(1);
  });
});

describe('stretch: the heard length against the written one at the local tempo', () => {
  // four quarter notes at 0.5 s a beat, then a half note, then the end
  const pair = (start, ms, verdict = 'match') => ({ start, dur: ms, verdict });
  it('a note played as long as written is 1, two notes heard as one about 2, a clipped one below 1', () => {
    const notes = [{ beats: 0, pair: pair(0, 500) }, { beats: 1, pair: pair(0.5, 1000) }, { beats: 2, pair: null }, { beats: 3, pair: pair(1.5, 150) }, { beats: 4, pair: pair(2, 900) }, { beats: 6, pair: pair(3, 900) }];
    const s = stretchOf(notes);
    expect(s[0]).toBeCloseTo(1, 9); // 500 ms over 1 beat of 0.5 s
    expect(s[1]).toBeCloseTo(2, 9); // swallowed beat 2: tempo from beat 1 to beat 3 is still 0.5 s a beat
    expect(s[2]).toBeNull(); // not heard
    expect(s[3]).toBeCloseTo(0.3, 9);
    expect(s[4]).toBeCloseTo(0.9, 9); // a half note: 2 beats, the tempo from beat 4 to beat 6
    expect(s[5]).toBeNull(); // the last note: no written length, no tempo after it
  });
  it('the tempo comes from the next clean match only, chords count once', () => {
    const notes = [{ beats: 0, pair: pair(0, 400) }, { beats: 0, pair: null }, { beats: 1, pair: pair(0.4, 100, 'wrong') }, { beats: 2, pair: pair(1.6, 300) }, { beats: 3, pair: pair(2.2, 300) }];
    expect(stretchOf(notes)[0]).toBeCloseTo(400 / (1000 * 1 * 0.8), 9); // 1.6 s over 2 beats; the wrong note does not set the tempo
  });
  it('periods and the length floor', () => {
    expect(periodsIn(100, 69)).toBeCloseTo(44, 9); // 0.1 s of 440 Hz
    expect(floorMs(69)).toBeCloseTo(1000 * 50 / 440, 9); expect(floorMs(81)).toBe(100); // A5: 57 ms of periods, 100 ms floor
    expect(floorMs(36)).toBeCloseTo(1000 * 50 / 65.406, 1); // C2: 764 ms
    expect(floorMs(57, { periods: 40, least: 150 })).toBeCloseTo(1000 * 40 / 220, 9);
    expect([longEnough(400, 48), longEnough(380, 48), longEnough(NaN, 48), longEnough(400, null)]).toEqual([true, false, false, false]);
  });
  it('fits written is 0.7 to 1.3; unknown does not fit', () => {
    expect([0.69, 0.7, 1, 1.3, 1.31, null].map(fitsWritten)).toEqual([false, true, true, true, false, false]);
  });
});

describe('cents', () => {
  it('printed cents do not fold, shown cents do', () => {
    const note = { midi: 70, cents: -30 }; // 70 cents sharp of the printed 69
    expect(printedCents(note, 69)).toBe(70); expect(fold(70)).toBe(-30); expect(centreCents(note)).toBe(6970);
  });
  it('an F0 track is read over the span, without its unvoiced rows', () => {
    const track = [[0, 440], [0.01, 0], [0.02, 440 * ratioOf(20)], [0.03, 440 * ratioOf(20)], [0.04, 440 * ratioOf(20)], [0.5, 880]];
    expect(trackCents(track, 0.015, 0.045).cents).toBeCloseTo(6920, 6);
    expect(trackCents(track, 0.005, 0.025)).toBeNull(); // fewer than three voiced rows
  });
});

describe('the tables', () => {
  it('quantiles, shares and bins', () => {
    expect(median([3, 1, 2])).toBe(2); expect(quantile([0, 10], 0.9)).toBeCloseTo(9); expect(median([])).toBeNull(); expect(share([1, 2, 3, 4], (x) => x > 2)).toBe(50); expect(share([], () => true)).toBeNull();
    expect([79.9, 80, 149.9, 150, 300, 300.1].map(lengthBin)).toEqual(['<80', '80-150', '80-150', '150-300', '150-300', '>300']);
    expect([-7, 0, 4].map(loudBin)).toEqual(['quiet (<-6 dB)', 'mid', 'loud (>+3 dB)']);
  });
  it('a gross error is counted and kept in the spread', () => {
    const s = summarizeErrors([0, 1, -1, 4, 1200]); expect(s.n).toBe(5); expect(s.gross).toBe(20); expect(s.within5).toBe(80); expect(s.median).toBe(1); expect(s.p90abs).toBeGreaterThan(500);
  });
  it('a flip is a change of colour; sharp for flat is the wrong way', () => {
    const hue = (c) => (Math.abs(c) < 8 ? 'good' : c > 0 ? 'sharp' : 'flat');
    const f = flips([{ got: 0, want: 0 }, { got: 9, want: 7 }, { got: -20, want: 20 }, { got: 30, want: 10 }, { got: NaN, want: 1 }], hue);
    expect(f).toEqual({ n: 4, flip: 50, wrongWay: 25 });
  });
  it('overlap is a share of the shorter span', () => { expect(overlap({ start: 0, end: 1 }, { start: 0.5, end: 3 })).toBeCloseTo(0.5); expect(overlap({ start: 0, end: 1 }, { start: 2, end: 3 })).toBe(0); });
});

const trk = { iqr: 5, conf: 0.97, second: 0, over: 0 };
const h = (midi, cents) => ({ midi, cents, verdict: 'match', chord: false, dur: 300, on: 1, trk });
const row = (over = {}) => ({ id: 's0', midi: 69, plays: 1, suspect: false, len: 300, db: 0, chordWritten: false, truth: null, at: Object.fromEntries(VARIANTS.map((v) => [v.key, { off: h(69, 5 + v.c), on: h(69, 5) }])), ...over });
const item = (rows) => [{ id: 'x', set: 'urmp', instrument: 'violin', mix: 0, offered: {}, rows }];

describe('rows', () => {
  it('a reading that follows the shift has no error', () => { const r = shiftRows(item([row()])); expect(r).toHaveLength(4); for (const x of r) expect(x.err).toBeCloseTo(0, 9); });
  it('a reading that does not move is wrong by the shift', () => {
    const at = Object.fromEntries(VARIANTS.map((v) => [v.key, { off: h(69, 5), on: null }]));
    expect(shiftRows(item([row({ at })])).map((x) => x.err)).toEqual([-10, 10, -25, 25]);
  });
  it('a note that is renamed by the shift keeps its printed cents and loses its shown ones', () => {
    const at = { ...row().at, 0: { off: h(69, 40), on: null }, '+25': { off: h(70, -35), on: null } };
    const x = shiftRows(item([row({ at })]), { variants: ['+25'] })[0];
    expect(x.err).toBeCloseTo(0); expect(x.shownErr).toBeCloseTo(-100); expect(x.renamed).toBe(true);
  });
  it('with the reference on, the change itself is the error', () => { for (const x of shiftRows(item([row()]), { ref: 'on' })) expect(x.err).toBeCloseTo(0); });
  it('a suspect note and a note played twice are left out', () => { expect(shiftRows(item([row({ suspect: true }), row({ plays: 2 }), row({ plays: 0 })]))).toHaveLength(0); });
  it('the recommended gate wants a heard note that fits its written length; the old one wanted 150 ms and conf .9', () => {
    const x = (over) => ({ r: { midi: over.midi ?? 69 }, h: { ...h(over.midi ?? 69, 0), ...over.h, trk: { ...trk, ...over.trk } }, st: 'st' in over ? over.st : 1 });
    expect(GATE(x({ midi: 76, h: { dur: 110 } }))).toBe(true); expect(OLD_GATE(x({ midi: 76, h: { dur: 110 } }))).toBe(false);
    expect(GATE(x({ h: { dur: 600 }, st: 2.1 }))).toBe(false); expect(OLD_GATE(x({ h: { dur: 600 }, st: 2.1 }))).toBe(true);
    expect(GATE(x({ h: { dur: 300 }, st: null }))).toBe(false);
    expect(GATE(x({ h: { dur: 300 }, trk: { iqr: 45 } }))).toBe(false); expect(GATE(x({ h: { dur: 300, chord: true } }))).toBe(false);
    expect(GATE(x({ h: { dur: 300, verdict: 'near' } }))).toBe(false);
  });
  it('the recommended gate asks a low note for more time: 50 periods of the PRINTED pitch, never under 100 ms', () => {
    const x = (midi, dur) => ({ r: { midi }, h: { ...h(midi, 0), dur }, st: 1 });
    // C3 (130.8 Hz): 50 periods = 382 ms. The flat 100 ms floor of the first review let a 200 ms C3 through; this does not.
    expect(MID_GATE(x(48, 200))).toBe(true); expect(GATE(x(48, 200))).toBe(false); expect(GATE(x(48, 390))).toBe(true);
    // E5 (659 Hz): the 100 ms floor binds, not the periods
    expect(GATE(x(76, 99))).toBe(false); expect(GATE(x(76, 101))).toBe(true);
    // the floor is read off the printed note, not the heard one: an E5 heard where a C3 is printed still needs 382 ms
    expect(GATE({ r: { midi: 48 }, h: { ...h(76, 0), dur: 200 }, st: 1 })).toBe(false);
  });
  it('rows carry the stretch of their own pairing', () => {
    const at = (start) => Object.fromEntries(VARIANTS.map((v) => [v.key, { off: { ...h(69, 5 + v.c), start, dur: 500 }, on: null }]));
    const r = shiftRows(item([row({ beats: 0, at: at(0) }), row({ beats: 1, at: at(0.5) }), row({ beats: 2, at: at(1) })]));
    expect(r.filter((x) => x.r.beats === 0).map((x) => x.st)).toEqual([1, 1, 1, 1]); expect(r.filter((x) => x.r.beats === 2).every((x) => x.st === null)).toBe(true);
  });
  it('the absolute truth moves with the shift', () => { const r = absRows(item([row({ truth: { printed: 7, iqr: 1, n: 9 } })])); expect(r).toHaveLength(5); for (const x of r) expect(x.err).toBeCloseTo(-2, 9); });
});

describe('through the app', () => {
  it('a steady synthetic tone is read at its own cents', () => {
    const got = hearTones([{ seconds: 0.5, pitch: () => -2400 + 17 }, { seconds: 0.5, pitch: () => -700 - 33 }]);
    expect(centreCents(got[0].note)).toBeGreaterThan(6900 - 2400 + 15); expect(centreCents(got[0].note)).toBeLessThan(6900 - 2400 + 19);
    expect(Math.abs(centreCents(got[1].note) - (6900 - 733))).toBeLessThan(2);
  });
  it('pairs in order and hands back one entry per score note', () => {
    const heard = [60, 62, 64].map((midi, i) => ({ midi, cents: i, start: i, end: i + 0.5 })); const p = pairTake(heard, [60, 62, 64, 65].map((midi, i) => ({ midi, onsetBeats: i, durBeats: 1 })), false);
    expect(p.map((x) => x?.note.cents ?? null)).toEqual([0, 1, 2, null]);
  });
  it('the report offers another A only for a steady offset', () => {
    const at = (c) => Array.from({ length: 30 }, (_, i) => ({ midi: 60 + (i % 12), cents: c + (i % 3) - 1 }));
    expect(offeredA(at(0))).toBeNull(); expect(offeredA(at(20))).toBe(445); expect(offeredA(at(20).map((n, i) => ({ ...n, cents: ((i * 37) % 100) - 50 })))).toBeNull();
  });
  it('noise is seeded', () => { expect(noise(8, 0.1, 3)).toEqual(noise(8, 0.1, 3)); expect(tone({ seconds: 0.01, pitch: () => 0 })).toHaveLength(441); });
});
