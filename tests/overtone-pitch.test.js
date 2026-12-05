// src/analysis/overtone-pitch.js (a short note read from its overtones) and tools/cents-truth-check.mjs (is the urmp truth itself
// right?). Synthetic tones only: the real-data numbers are in ~/data/sync-bench/wave4/tuning/REPORT.md.
import { describe, it, expect } from 'vitest';
import { partialsOf, fitPartials, overtoneCents } from '../src/analysis/overtone-pitch.js';
import { hzOf } from '../src/analysis/note-pitch.js';
import { verdictOf, swiftMedian } from '../tools/cents-truth-check.mjs';

const SR = 48000;
// one tone; `glide` = cents added linearly over the note; `stretch` = inharmonicity B (partial h at h f0 sqrt(1 + B h^2))
function tone({ midi, cents = 0, ms, glide = 0, stretch = 0, amps = [0.4, 1, 0.7, 0.5, 0.35, 0.25, 0.18, 0.12], lead = 0.03 }) {
  const n = Math.round((ms / 1000) * SR); const pre = Math.round(lead * SR); const x = new Float32Array(n + 2 * pre);
  const ph = new Float64Array(amps.length);
  for (let i = 0; i < n; i++) {
    const c = cents + glide * (i / n); const f0 = hzOf(midi) * 2 ** (c / 1200);
    const env = Math.min(1, i / 96, (n - i) / 96); let s = 0;
    for (let h = 1; h <= amps.length; h++) { ph[h - 1] += (2 * Math.PI * h * f0 * Math.sqrt(1 + stretch * h * h)) / SR; s += amps[h - 1] * Math.sin(ph[h - 1] + h); }
    x[pre + i] = 0.3 * env * s;
  }
  return { x, start: lead, end: lead + ms / 1000 };
}

describe('overtone-pitch', () => {
  it('every partial of a 15-period C3 is found within 0.5 c of h * f0', () => {
    const { x, start, end } = tone({ midi: 48, cents: 13, ms: (15 / hzOf(48)) * 1000 });
    const f0 = hzOf(48) * 2 ** (13 / 1200);
    const parts = partialsOf(x, SR, start * SR, end * SR, hzOf(48));
    expect(parts.map((p) => p.h)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    for (const p of parts) expect(Math.abs(1200 * Math.log2(p.f / (p.h * f0)))).toBeLessThan(0.5);
  });

  it('the joint fit reads a 20-period C2 within 0.5 c and its partials agree (se under 0.5 c)', () => {
    for (const cents of [-21, 4]) {
      const { x, start, end } = tone({ midi: 36, cents, ms: (20 / hzOf(36)) * 1000 });
      const r = overtoneCents(x, SR, { start, end, midi: 36, engineCents: cents + 1 });
      expect(Math.abs(r.cents - cents)).toBeLessThan(0.5);
      expect(r.se).toBeLessThan(0.5);
      expect(r.judgeable).toBe(true);
    }
  });

  it('a partial far from the others is dropped, and SNR weighting is not h^2 weighting', () => {
    const parts = [1, 2, 3, 4].map((h) => ({ h, f: h * 100, a2: 1, snr: 1000 })).concat([{ h: 5, f: 5 * 100 * 2 ** (40 / 1200), a2: 1, snr: 1000 }]);
    const r = fitPartials(parts, 100, { weight: 'snr' });
    expect(r.n).toBe(4); expect(Math.abs(r.cents)).toBeLessThan(1e-9);
    const off = [{ h: 1, f: 100, snr: 1000 }, { h: 4, f: 400 * 2 ** (6 / 1200), snr: 1000 }];
    expect(fitPartials(off, 100, { weight: 'snr' }).cents).toBeCloseTo(3, 6);
    expect(fitPartials(off, 100, { weight: 'h2snr' }).cents).toBeCloseTo((16 * 6) / 17, 6);
  });

  it('with the stiffness term a stretched (plucked-like) tone reads its f0, not the stretched mean', () => {
    const { x, start, end } = tone({ midi: 43, cents: 0, ms: 400, stretch: 2e-4 });
    const parts = partialsOf(x, SR, start * SR, end * SR, hzOf(43));
    const plain = fitPartials(parts, hzOf(43), { hMax: 8 }); const stiff = fitPartials(parts, hzOf(43), { hMax: 8, inharmonic: true });
    expect(plain.cents).toBeGreaterThan(5);
    expect(Math.abs(stiff.cents - 1200 * Math.log2(Math.sqrt(1 + 2e-4)))).toBeLessThan(0.5);
  });

  it('a short note whose pitch moves 30 c is refused: the two halves disagree', () => {
    const { x, start, end } = tone({ midi: 48, cents: 0, ms: (25 / hzOf(48)) * 1000, glide: 30 });
    const r = overtoneCents(x, SR, { start, end, midi: 48 });
    expect(r.half).toBeGreaterThan(10);
    expect(r.judgeable).toBe(false);
  });
});

describe('truth-check', () => {
  it('disputes a truth only when SwiftF0 and one of our readings agree with each other and both are far from it', () => {
    expect(verdictOf({ truth: -40, swift: 3, period: 4, partials: null })).toBe('disputed');
    expect(verdictOf({ truth: -40, swift: 3, period: 20, partials: null })).toBe('unknown'); // ours do not back SwiftF0
    expect(verdictOf({ truth: -40, swift: -38, period: 4, partials: 3 })).toBe('confirmed'); // SwiftF0 backs the truth
    expect(verdictOf({ truth: 0, swift: null, period: 30, partials: 30 })).toBe('unknown'); // no independent reference
    expect(verdictOf({ truth: 0, swift: 6, period: 6, partials: null })).toBe('unknown'); // 6 c is not far enough
  });
  it('SwiftF0 median uses confident frames near the printed note only', () => {
    const rows = []; const f = hzOf(48);
    for (let k = 0; k < 10; k++) rows.push(0.1 * k, f * 2 ** ((k < 7 ? 10 : 1200) / 1200), k === 3 ? 0.2 : 0.9);
    expect(swiftMedian(Float32Array.from(rows), 0, 1, 48)).toBeCloseTo(10, 3);
  });
});
