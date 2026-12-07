// The known-detune bench's pure parts (tools/detune-lib.mjs): the splice leaves everything outside the shifted windows
// bit for bit, the read-back is exact on a clean tone, the round plan shifts every note once and never two neighbours
// together, and the tiers are the app's.
import { describe, it, expect } from 'vitest';
import { splice, exactHz, centsBetween, harmonicTone, plan, tierOf, BANDS } from '../tools/detune-lib.mjs';
import { intonationBounds, intonationStatus } from '../src/ui/chart-utils.js';
import { profileFor } from '../tools/detune-bench.mjs';

const SR = 44100;

describe('detune bench', () => {
  it('reads a steady tone back to well under a hundredth of a cent', () => {
    for (const f0 of [65.41, 220, 1046.5]) {
      const x = harmonicTone(f0 * 2 ** (17 / 1200), SR, 1.5);
      expect(Math.abs(centsBetween(exactHz(x, SR, f0 * 2 ** (17 / 1200), 0, x.length), f0) - 17)).toBeLessThan(0.01);
    }
  });

  it('splices only inside the windows, with the fades inside them', () => {
    const x = harmonicTone(196, SR, 1.2);
    const up = new Float32Array(x.length).fill(0.5);
    const y = splice(x, SR, [{ start: 0.4, end: 0.8, cents: 12 }], new Map([[12, up]]), { ramp: 0.01 });
    const a = Math.round(0.4 * SR); const b = Math.round(0.8 * SR); const r = Math.round(0.01 * SR);
    for (let i = 0; i < x.length; i++) if (i < a || i >= b) expect(y[i]).toBe(x[i]);
    for (let i = a + r; i < b - r; i++) expect(y[i]).toBe(0.5);
    expect(Math.abs(y[a] - x[a])).toBeLessThan(0.01 * Math.abs(0.5 - x[a]) + 1e-6);
  });

  it('plans every note into exactly one round, never with a neighbour', () => {
    const rounds = plan(101, 3, [-30, -20, -12, -6, 6, 12, 20, 30], 5);
    const seen = new Map();
    rounds.forEach((pick, r) => {
      const at = new Set(pick.map((p) => p.index));
      for (const p of pick) { expect(at.has(p.index + 1)).toBe(false); seen.set(p.index, (seen.get(p.index) ?? 0) + 1); expect(p.cents).not.toBe(0); }
      expect(r).toBeLessThan(3);
    });
    expect(seen.size).toBe(101);
    expect([...seen.values()].every((n) => n === 1)).toBe(true);
  });

  it('uses the app\'s tiers', () => {
    expect(BANDS.good).toBe(intonationBounds().good);
    expect(BANDS.badly).toBe(intonationBounds().badly);
    const name = { good: 'in tune', off: 'slightly', bad: 'clearly' };
    for (const c of [-40, -25, -24.9, -8, -7.9, 0, 7.9, 8, 24.9, 25, 40]) expect(tierOf(c)).toBe(name[intonationStatus(c)]);
  });

  it('gives every urmp instrument its own family (saxophone a wind, bassoon not a bass)', () => {
    const want = { violin: 'strings', viola: 'strings', cello: 'strings', flute: 'winds', clarinet: 'winds', saxophone: 'winds', oboe: 'winds', bassoon: 'winds', trumpet: 'brass', horn: 'brass', trombone: 'brass', tuba: 'brass' };
    for (const [name, fam] of Object.entries(want)) expect(profileFor(name)).toBe(fam);
  });
});
