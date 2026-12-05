// src/analysis/note-pitch.js: the cents of one short note read again on its own audio. Each case is one the pitch engine's
// 93 ms frames cannot do: few periods, neighbours inside the span, a note that fades, a note whose pitch moves.
import { describe, it, expect } from 'vitest';
import { measureNoteCents, noteCents, unionCents, periodPitch, harmonicPitch, fft, hzOf, judgeable, sigmaOf, UNCERTAINTY } from '../src/analysis/note-pitch.js';

const SR = 48000;
// notes = [{ midi, cents, ms, gain?, fade? (dB over the note), scoop? (cents at the start, gone after 40 ms) }], back to back
function play(notes, { partials = [1, 0.7, 0.5, 0.35, 0.25, 0.18, 0.12, 0.08], lead = 0.05 } = {}) {
  const total = lead * 2 + notes.reduce((s, n) => s + n.ms / 1000, 0);
  const x = new Float32Array(Math.ceil(total * SR)); let at = Math.round(lead * SR); let phase = 0; const spans = [];
  for (const n of notes) {
    const len = Math.round((n.ms / 1000) * SR); spans.push({ start: at / SR, end: (at + len) / SR });
    for (let i = 0; i < len; i++) {
      const t = i / SR; const c = n.cents + (n.scoop ? n.scoop * Math.max(0, 1 - t / 0.04) : 0);
      phase += (2 * Math.PI * hzOf(n.midi) * 2 ** (c / 1200)) / SR;
      const env = (n.gain ?? 0.3) * 10 ** (((n.fade ?? 0) * (i / len)) / 20) * Math.min(1, i / 48, (len - i) / 48);
      let s = 0; for (let h = 0; h < partials.length; h++) s += partials[h] * Math.sin((h + 1) * phase + h);
      x[at + i] = env * s;
    }
    at += len;
  }
  return { x, spans };
}

describe('note-pitch', () => {
  it('the complex FFT matches a direct DFT', () => {
    const n = 64; const re = Float64Array.from({ length: n }, (_, i) => Math.sin(i * 0.3) + 0.2 * Math.cos(i * 1.7)); const im = new Float64Array(n); const x = [...re];
    fft(re, im);
    for (const k of [0, 3, 17, 40]) { let a = 0; let b = 0; for (let i = 0; i < n; i++) { a += x[i] * Math.cos((2 * Math.PI * k * i) / n); b -= x[i] * Math.sin((2 * Math.PI * k * i) / n); } expect(re[k]).toBeCloseTo(a, 9); expect(im[k]).toBeCloseTo(b, 9); }
  });

  it('a 100 ms C2 (6.5 periods) reads within half a cent, by the period and by the partials', () => {
    for (const cents of [-17, 0, 9]) {
      const { x, spans } = play([{ midi: 36, cents, ms: 100 }]);
      for (const method of ['per:heard', 'per:grow-trim', 'per:whole', 'harm:whole']) {
        const r = measureNoteCents(x, SR, { ...spans[0], midi: 36, guessCents: cents + 25, method });
        expect(Math.abs(r.cents - cents)).toBeLessThan(0.5);
      }
    }
  });

  it('a short note between two neighbours a semitone away: the span runs 30% into both, the reading stays on the note', () => {
    const { x, spans } = play([{ midi: 47, cents: 0, ms: 200 }, { midi: 48, cents: 12, ms: 120 }, { midi: 49, cents: -5, ms: 200 }]);
    const s = spans[1]; const d = 0.3 * (s.end - s.start);
    const r = measureNoteCents(x, SR, { start: s.start - d, end: s.end + d, midi: 48, guessCents: 10 });
    expect(Math.abs(r.cents - 12)).toBeLessThan(1);
  });

  it('the segmenter cut the note short: grow finds the rest of it, heard does not need to', () => {
    const { x, spans } = play([{ midi: 60, cents: -40, ms: 150 }, { midi: 62, cents: 6, ms: 90 }, { midi: 64, cents: 30, ms: 150 }]);
    const s = spans[1];
    const r = measureNoteCents(x, SR, { start: s.start + 0.03, end: s.end - 0.03, midi: 62, guessCents: 0, method: 'per:grow-trim' });
    expect(Math.abs(r.cents - 6)).toBeLessThan(0.7);
    expect(r.ms).toBeGreaterThan(60);
  });

  it('a low note that fades 20 dB does not read flat (the period search is normalised)', () => {
    const { x, spans } = play([{ midi: 40, cents: 3, ms: 400, fade: -20 }]);
    const r = periodPitch(x, SR, Math.round(spans[0].start * SR), Math.round(spans[0].end * SR), hzOf(40), { reach: 0.03 });
    expect(Math.abs(1200 * Math.log2(r.hz / hzOf(40)) - 3)).toBeLessThan(0.2);
  });

  it('a high note (E6) is read k periods at a time, without the sub-sample step showing', () => {
    const { x, spans } = play([{ midi: 88, cents: 5, ms: 60 }]);
    const r = measureNoteCents(x, SR, { ...spans[0], midi: 88 });
    expect(Math.abs(r.cents - 5)).toBeLessThan(0.5);
  });

  it('the attack is not the note: a 40 ms scoop from 60 c below is trimmed', () => {
    const { x, spans } = play([{ midi: 55, cents: 4, ms: 160, scoop: -60 }]);
    const heard = measureNoteCents(x, SR, { ...spans[0], midi: 55, method: 'per:heard' });
    const trim = measureNoteCents(x, SR, { ...spans[0], midi: 55, method: 'per:trim' });
    expect(Math.abs(trim.cents - 4)).toBeLessThan(1);
    expect(Math.abs(trim.cents - 4)).toBeLessThanOrEqual(Math.abs(heard.cents - 4));
  });

  it('the +- grows when the pitch moves inside the note, and a steady note is judgeable', () => {
    const steady = play([{ midi: 57, cents: 0, ms: 200 }]); const moving = play([{ midi: 57, cents: 0, ms: 200, scoop: -45 }]);
    const a = measureNoteCents(steady.x, SR, { ...steady.spans[0], midi: 57, method: 'per:heard' });
    const b = measureNoteCents(moving.x, SR, { ...moving.spans[0], midi: 57, method: 'per:heard' });
    expect(b.plusMinus).toBeGreaterThan(a.plusMinus);
    expect(judgeable(a, 5)).toBe(true);
    expect(sigmaOf({ mad: 0, nIndep: 1, edge: 0, periods: 1e6 }, UNCERTAINTY)).toBeCloseTo(UNCERTAINTY.floor, 6);
  });

  it('no sound, no span or no pitch: null, never a number', () => {
    const quiet = new Float32Array(SR);
    expect(measureNoteCents(quiet, SR, { start: 0.2, end: 0.4, midi: 60 })).toBeNull();
    expect(measureNoteCents(quiet, SR, { start: 0.4, end: 0.2, midi: 60 })).toBeNull();
    expect(measureNoteCents(quiet, SR, { start: 0.2, end: 0.4 })).toBeNull();
    expect(harmonicPitch(quiet, SR, 0, 1000, 440)).toBeNull();
  });
});

describe('noteCents (the call for the display)', () => {
  it('reads to the next onset when the segmenter ended the note early; judgeable only when the HEARD note had ~33+ periods', () => {
    const { x, spans } = play([{ midi: 55, cents: -8, ms: 260 }, { midi: 57, cents: 3, ms: 200 }]);
    const s = spans[0];
    // heard 200 ms of G3 = 39 periods: read to the next onset, judged
    const r = noteCents(x, SR, { start: s.start, end: s.start + 0.2, nextStart: spans[1].start, midi: 55, engineCents: -9 });
    expect(Math.abs(r.cents + 8)).toBeLessThan(0.5);
    expect(r.judgeable).toBe(true);
    expect(r.periods).toBeGreaterThan(45);
    // heard 60 ms (12 periods): the same good reading, but on the design data such notes were inside their +- only 64-83%
    // of the time, so the +- counts the heard periods and refuses it
    const short = noteCents(x, SR, { start: s.start, end: s.start + 0.06, nextStart: spans[1].start, midi: 55, engineCents: -9 });
    expect(Math.abs(short.cents + 8)).toBeLessThan(0.5);
    expect(short.heardPeriods).toBeLessThan(13);
    expect(short.judgeable).toBe(false);
  });
  it('a reading far from the engine reading gets a wide +-, and is not judged', () => {
    const { x, spans } = play([{ midi: 55, cents: -8, ms: 260 }]);
    const agree = noteCents(x, SR, { ...spans[0], midi: 55, engineCents: -8 });
    const apart = noteCents(x, SR, { ...spans[0], midi: 55, engineCents: 12 });
    expect(apart.plusMinus).toBeGreaterThan(agree.plusMinus + 20);
    expect(apart.judgeable).toBe(false);
    expect(agree.judgeable).toBe(true);
  });
});

describe('noteCents: the same span read whole (`whole`, wave 4 scanfix)', () => {
  // design 2221 (cello), a printed D4 on a strip-read scan: the median of the two-period frames read -5.5 c (+-3.0) where
  // SwiftF0 and the partials say +6..+9; one period estimate over the span read +4.8. The case built here: a D4 played 6 c
  // sharp while another string (G3) rings on under it. The short frames are pulled flat, the whole span is not.
  const ringing = () => {
    const sr = 44100; const x = new Float32Array(Math.round(0.65 * sr));
    const f = hzOf(62) * 2 ** (6 / 1200); const g = hzOf(55) * 2 ** (-5 / 1200);
    const a = Math.round(0.1 * sr); const b = a + Math.round(0.25 * sr);
    for (let i = 0; i < x.length; i++) {
      const t = i / sr; let v = 0.7 * Math.sin(2 * Math.PI * g * t + 1);
      if (i >= a && i < b) { const e = Math.min(1, (i - a) / (0.01 * sr)); for (let h = 1; h <= 6; h++) v += (e * Math.sin(2 * Math.PI * f * h * t)) / h; }
      x[i] = 0.2 * v;
    }
    return { x, sr, start: 0.1, end: 0.35 };
  };
  it('a note whose short frames are pulled off by a ringing string: the frames read flat, the whole span sharp, as played', () => {
    const { x, sr, start, end } = ringing();
    const frames = measureNoteCents(x, sr, { start, end, midi: 62, method: 'per:heard' });
    const r = noteCents(x, sr, { start, end, midi: 62, engineCents: frames.cents });
    // the frames' reading is a confident flat one on a note played sharp (the wrong-way colour the verdict refuses)
    expect(r.cents).toBeLessThan(-5);
    expect(r.judgeable).toBe(true);
    // the whole span is on the sharp side, where the note was played
    expect(r.wholeCents).toBeGreaterThan(3);
    expect(r.partialsCents).toBeGreaterThan(3);
    expect(r.split).toBeGreaterThan(5);
    // 'pm' (measured, not the default): the +- widened to the split, not judgeable at all
    expect(noteCents(x, sr, { start, end, midi: 62, engineCents: frames.cents, whole: 'pm' }).judgeable).toBe(false);
    const none = noteCents(x, sr, { start, end, midi: 62, engineCents: frames.cents, whole: false });
    expect([none.wholeCents, none.partialsCents]).toEqual([null, null]);
  });
  it('a clean note keeps its reading and its +- (the two readings agree)', () => {
    const { x, spans } = play([{ midi: 55, cents: -8, ms: 260 }, { midi: 57, cents: 3, ms: 200 }]);
    const s = spans[0];
    const on = noteCents(x, SR, { start: s.start, end: s.start + 0.2, nextStart: spans[1].start, midi: 55, engineCents: -9 });
    const off = noteCents(x, SR, { start: s.start, end: s.start + 0.2, nextStart: spans[1].start, midi: 55, engineCents: -9, whole: false });
    expect(on.split).toBeLessThan(1);
    expect(Math.abs(on.wholeCents + 8)).toBeLessThan(1);
    expect(Math.abs(on.partialsCents + 8)).toBeLessThan(1);
    expect(on.cents).toBe(off.cents);
    expect(on.plusMinus).toBe(off.plusMinus);
    expect(on.judgeable).toBe(true);
  });
});

describe('unionCents (today where today judges, the new reading only where today says too short)', () => {
  const good = { cents: -7, plusMinus: 3 };
  it("keeps today's verdict wherever today's gate judges, and never measures again there", () => {
    let called = 0;
    const u = unionCents({ judged: true, tooShort: false, cents: 4 }, () => { called++; return good; });
    expect(u).toMatchObject({ cents: 4, source: 'today', judgeable: true });
    expect(called).toBe(0);
  });
  it('uses the new reading on a note today refuses for length alone, when its +- <= 5', () => {
    expect(unionCents({ judged: false, tooShort: true, cents: 30 }, () => good)).toMatchObject({ cents: -7, plusMinus: 3, source: 'note-cents', judgeable: true });
    expect(unionCents({ judged: false, tooShort: true }, { cents: -7, plusMinus: 6 }).judgeable).toBe(false);
    expect(unionCents({ judged: false, tooShort: true }, null).judgeable).toBe(false);
  });
  it('stays grey where today refuses for another reason (chord, spill, wide IQR), without measuring', () => {
    let called = 0;
    const u = unionCents({ judged: false, tooShort: false, cents: 2 }, () => { called++; return good; });
    expect(u).toMatchObject({ cents: null, source: null, judgeable: false });
    expect(called).toBe(0);
  });
});
