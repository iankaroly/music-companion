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

// wave 6 keepcolour: the bench says WHY a note has no colour, and can shift a note's whole slot
import { reasonOf, cellOf, lostReasons, slotEnd, SLOT_MAX } from '../tools/detune-bench.mjs';
import { judgeNote } from '../src/analysis/note-verdict.js';

describe('detune bench: reasons and slots', () => {
  it('names the gate of judgeNote that refused a note', () => {
    const sound = { start: 1, end: 1.02, midi: 60, cents: 3 };
    const v = judgeNote({ printed: 60, press: { sound, sure: true }, feature: { iqr: 5, second: 0, over: 0 }, stretch: 1 });
    expect(reasonOf(v, { start: 1 })).toBe('short');
    const guess = judgeNote({ printed: 60, press: { sound: { ...sound, end: 2 }, sure: false } });
    expect(reasonOf(guess, { start: 1.5, estimated: true })).toBe('place');
    const ok = judgeNote({ printed: 60, press: { sound: { ...sound, end: 2 }, sure: true }, feature: { iqr: 5, second: 0, over: 0 }, stretch: 1, goodWithin: 8 });
    expect(reasonOf(ok, { start: 1 })).toBe('ok');
    expect(reasonOf({ kind: 'wrong' }, { start: 1 })).toBe('wrong');
    expect(reasonOf({ kind: 'none' }, null)).toBe('noclick');
    expect(reasonOf({ kind: 'none' }, { start: 3, estimated: true })).toBe('est');
    expect(reasonOf({ kind: 'none' }, { start: 3, estimated: false })).toBe('nosound');
    expect(cellOf(ok, { start: 1, estimated: false })).toEqual(['good', 3, 'ok', 1000, 1000, 0, 60]);
    expect(cellOf(undefined, null)).toBe(null);
  });

  it('counts lost colours by the reason of the shifted verdict', () => {
    const x = { rounds: [[[0, 20], [2, -20]]], got: { old: [
      [['good', 1, 'ok', 100], ['sharp', 9, 'ok', 200], ['flat', -9, 'ok', 300]],
      [['grey', 21, 'length', 100], ['grey', 9, 'place', 260], ['flat', -29, 'ok', 300]],
    ] } };
    const L = lostReasons([x], 'old');
    expect(L.col0).toBe(2);
    expect(L.lost).toBe(1);
    expect(L.by.get('length')).toEqual({ n: 1, moved: 0 });
    expect(L.nbLost).toBe(1);
    expect(L.nb.get('place')).toBe(1);
  });

  it('a slot runs from the label to the next onset, never into another label, at most SLOT_MAX on', () => {
    expect(slotEnd({ start: 1, end: 1.5 }, [0, 1, 1.7])).toBe(1.7);
    expect(slotEnd({ start: 1, end: 1.5 }, [0, 1, 1.45, 1.7])).toBe(1.5);
    expect(slotEnd({ start: 1, end: 1.5 }, [0, 1])).toBe(1.5 + SLOT_MAX);
    expect(slotEnd({ start: 1, end: 1.5 }, [0, 1, 9], 2)).toBe(2);
  });
});
