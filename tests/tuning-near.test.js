// NEAR (tuning option 'cents+near', note-verdict.js nearAsSure, wave 6 keepcolour): a guessed press is judged only where it is
// within NEAR_S of the start of the sound of the printed pitch the pairing gave the note. Each case fails without the rule.
import { describe, it, expect } from 'vitest';
import { notationVerdicts, NEAR_S } from '../src/analysis/note-verdict.js';
import { clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { alignScore } from '../src/analysis/align-score.js';
import { TUNINGS, tuningFor } from '../src/analysis/tuning-option.js';

const hz = (m, c = 0) => 440 * 2 ** ((m - 69 + c / 100) / 12);
const COLOURED = ['good', 'sharp', 'flat'];
const note = (midi, cents, start, end) => ({ midi, cents, start, end });
const readingsOf = (notes) => notes.flatMap((n) => { const r = []; for (let t = n.start; t <= n.end; t += 0.01) r.push({ time: t, frequency: hz(n.midi, n.cents), confidence: 0.95, rms: 0.1 }); return r; });

describe("tuning 'cents+near': a guessed press at the onset of its own sound is judged", () => {
  const BEAT = 0.5; const MIDIS = [60, 62, 64, 65, 67, 69, 64, 65];
  const take = MIDIS.map((midi, k) => note(midi, 8, 0.3 + k * BEAT, 0.3 + (k + 1) * BEAT - 0.02));
  const score = MIDIS.map((midi, k) => ({ id: `n${k}`, midi, onsetBeats: k, durBeats: 1, measure: 1 }));
  const attempts = alignScore(take, score).attempts;
  const readings = readingsOf(take);
  const near = { near: NEAR_S };
  const at = (dt, k = 3) => { const c = clicksFromAlignment(attempts); c.set(`n${k}`, { start: take[k].start + dt, estimated: true }); return c; };
  it('a guess 20 ms into its own sound: grey "a guess" today, judged with near, on that sound', () => {
    const off = notationVerdicts({ attempts, clicks: at(0.02), heard: take, readings });
    expect(off.get('n3').why).toBe('its place in the recording is a guess');
    const on = notationVerdicts({ attempts, clicks: at(0.02), heard: take, readings, tuning: near });
    expect(on.get('n3').kind).toBe('sharp'); expect(Math.round(on.get('n3').cents)).toBe(8); expect(on.get('n3').sound).toBe(take[3]);
    for (const id of ['n0', 'n1', 'n2', 'n4', 'n5']) expect(on.get(id).kind).toBe(off.get(id).kind);
  });
  it('a guess 100 ms into the sound (path and segmenter disagree on the onset): still grey, where A2 would judge it', () => {
    const on = notationVerdicts({ attempts, clicks: at(0.1), heard: take, readings, tuning: near });
    expect(on.get('n3').why).toBe('its place in the recording is a guess');
    expect(COLOURED).toContain(notationVerdicts({ attempts, clicks: at(0.1), heard: take, readings, tuning: { a2: true } }).get('n3').kind);
  });
  it('a guess at the start of a sound of ANOTHER pitch is never judged', () => {
    const c = clicksFromAlignment(attempts); c.set('n3', { start: take[4].start + 0.01, estimated: true });
    expect(COLOURED).not.toContain(notationVerdicts({ attempts, clicks: c, heard: take, readings, tuning: near }).get('n3').kind);
  });
  it('the option: stored "cents+near" gives the second opinion and the 50 ms window; the default is unchanged', () => {
    expect(TUNINGS['cents+near']).toEqual({ a2: false, cents: true, near: 0.05 });
    const recording = { duration: 1, sampleRate: 22050, extract: () => new Float32Array(22050) };
    const t = tuningFor(recording, 'cents+near');
    expect(t.near).toBe(0.05); expect(t.cents).toBe(true); expect(t.a2).toBe(false);
    expect(tuningFor(recording, 'cents').near).toBeUndefined();
  });

  it("'cents+near2': a guess judged by near is not coloured by the second opinion (real audio); 'cents+near' colours it", () => {
    // a trill of 90 ms A4/B4 notes every 100 ms, 14 c sharp: too short for the gate, coloured by the second opinion (tuning-wire.test.js)
    const RATE = 22050; const n = 10; const gap = 0.1; const heardS = 0.09;
    const take = Array.from({ length: n }, (_, k) => note(k % 2 ? 71 : 69, 14, 0.3 + k * gap, 0.3 + k * gap + heardS));
    const out = new Float32Array(Math.ceil((0.3 + n * gap + 0.3) * RATE));
    for (const x of take) {
      const a = Math.floor(x.start * RATE); const b = Math.floor(x.end * RATE); const f = hz(x.midi, x.cents);
      for (let i = a; i < b; i++) { const t = (i - a) / RATE; const env = Math.min(1, t / 0.004) * Math.min(1, (x.end - i / RATE) / 0.004); let v = 0; for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * f * h * (i / RATE)) / h; out[i] += 0.25 * env * v; }
    }
    const sc = take.map((x, k) => ({ id: `n${k}`, midi: x.midi, onsetBeats: k, durBeats: 1, measure: 1 }));
    const att = alignScore(take, sc).attempts;
    const clicks = clicksFromAlignment(att); clicks.set('n4', { start: take[4].start + 0.01, estimated: true });
    const audio = { samples: out, sampleRate: RATE };
    const run = (extra) => notationVerdicts({ attempts: att, clicks, heard: take, readings: readingsOf(take), tuning: { cents: true, audio, near: NEAR_S, ...extra } });
    const v1 = run({}); const v2 = run({ nearSecond: false });
    expect(COLOURED).toContain(v1.get('n4').kind); expect(v1.get('n4').source).toBe('note-cents');
    expect(v2.get('n4').kind).toBe('grey'); expect(v2.get('n4').why).toBe('too short to read');
    // the sure presses keep their second-opinion colours under near2
    expect(COLOURED).toContain(v2.get('n2').kind);
    expect(TUNINGS['cents+near2']).toEqual({ a2: false, cents: true, near: NEAR_S, nearSecond: false });
  });
});
