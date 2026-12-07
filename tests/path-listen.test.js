// WHERE THE PATH LISTENS (aligner-option.js PATH_LISTEN / listenAt, wave 6 keepcolour): under 'a4' the path's evidence is read
// at the A the player set and +-PATH_HALF_CENTS, so a note played 30 c sharp on a part tuned to A 448 still has its evidence;
// under 'a440' (today) the options are exactly as before.
import { describe, it, expect } from 'vitest';
import { listenAt, clickOptionsFor, PATH_LISTEN, PATH_HALF_CENTS, PATH_OFF_CENTS, ALIGNERS } from '../src/analysis/aligner-option.js';
import { frameEvidence } from '../src/analysis/gap-path.js';

const RATE = 22050;
function tone(f, seconds = 1.5) {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++) { let s = 0; for (let h = 1; h <= 6; h++) s += Math.sin(2 * Math.PI * f * h * (i / RATE)) / h; out[i] = 0.2 * s * Math.min(1, i / (0.02 * RATE)); }
  return out;
}
const REC = { extract: () => new Float32Array(2205), duration: 0.1, sampleRate: RATE };

describe('path listens at the player\'s A', () => {
  it("is 'a4off' by default (2026-12-07): at A 440 the options are as they were; 'a440' still gives them at any A", () => {
    expect(PATH_LISTEN).toBe('a4off');
    const before = clickOptionsFor(REC, 'jumps+attack+repeats');
    expect(before.jumps.gap).toBeUndefined();
    expect(clickOptionsFor(REC, 'jumps+attack+repeats', { a4: 440 }).jumps.gap).toBeUndefined();
    expect(clickOptionsFor(REC, 'jumps+attack+repeats', { a4: 448 }).jumps.gap).toEqual({ a4: 448, halfCents: PATH_HALF_CENTS });
    expect(clickOptionsFor(REC, 'jumps+attack+repeats', { a4: 448, listen: 'a440' }).jumps.gap).toBeUndefined();
    const o = { ...ALIGNERS.hybrid };
    expect(listenAt(o, 448, 'a440')).toBe(o);
    expect(listenAt(null, 448, 'a4')).toBe(null);
  });

  it("under 'a4' hands the path's evidence the A and the wider window, on the path with jumps and the hybrid", () => {
    const j = clickOptionsFor(REC, 'jumps+attack+repeats', { a4: 448, listen: 'a4' });
    expect(j.jumps).toMatchObject({ attack: true, repeats: true, gap: { a4: 448, halfCents: PATH_HALF_CENTS } });
    expect(ALIGNERS['jumps+attack+repeats'].jumps.gap).toBeUndefined(); // the table is not written to
    const h = listenAt({ aligner: 'hybrid', hybrid: { repeats: true } }, 442, 'a4');
    expect(h.hybrid).toEqual({ repeats: true, a4: 442, halfCents: PATH_HALF_CENTS });
    // no A known: the wider window alone, the default A
    expect(listenAt({ aligner: 'jumps' }, null, 'a4').jumps.gap).toEqual({ halfCents: PATH_HALF_CENTS });
  });

  it('a note 30 c sharp on a part tuned to A 448 is heard by its own pitch only under a4', () => {
    const f = 448 * 2 ** (30 / 1200); // A4 played 30 c sharp at A 448: 61 c above A 440
    const x = tone(f);
    const plain = frameEvidence(x, RATE, [69, 70]);
    const listened = frameEvidence(x, RATE, [69, 70], listenAt({ aligner: 'jumps' }, 448, 'a4').jumps.gap);
    // raw strength of each pitch's evidence (tops: before the 0..1 scale)
    const own = (F) => F.tops[0] / F.tops[1];
    expect(own(listened)).toBeGreaterThan(1.5 * own(plain));
    expect(own(listened)).toBeGreaterThan(1);
  });

  it("under 'a4off' the band and the A only where the A is more than PATH_OFF_CENTS from 440; at 440 (or 441) exactly as a440", () => {
    expect(PATH_OFF_CENTS).toBe(5);
    const o = { ...ALIGNERS['jumps+attack+repeats'] };
    for (const a4 of [440, 441, 439, null]) expect(listenAt(o, a4, 'a4off')).toBe(o); // 441 is 3.9 c off
    expect(listenAt(o, 442, 'a4off').jumps.gap).toEqual({ a4: 442, halfCents: PATH_HALF_CENTS }); // 7.9 c off
    expect(listenAt({ aligner: 'jumps' }, 437.5, 'a4off').jumps.gap).toEqual({ a4: 437.5, halfCents: PATH_HALF_CENTS });
    expect(clickOptionsFor(REC, 'jumps+attack+repeats', { a4: 440, listen: 'a4off' }).jumps.gap).toBeUndefined();
  });
});
