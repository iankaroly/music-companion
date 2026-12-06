import { describe, it, expect } from 'vitest';
import { pairNotes } from '../src/ui/scan-view.js';
import { syncTake } from '../src/analysis/scan-sync.js';
import { scanClicks } from '../src/analysis/scan-clicks.js';
import {
  ALIGNERS, DEFAULT_ALIGNER, SCAN_ALIGNERS, SCAN_REPEATS, clickOptionsFor, loadScanAligner, scanClickOptionsFor, scanClickOptionsForPages,
} from '../src/analysis/aligner-option.js';

// REPEATS ON EVERY SCAN ROUTE (aligner-option.js SCAN_REPEATS, wave-4 merge): a scanned take whose segmenter heard a run of
// one pitch as one long sound gets each repeat on its own re-attack, whichever scan choice is stored or defaulted.
const RATE = 22050;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
// eight-harmonic tones, 8 ms attack, each stopping 30 ms before the next (tongued / bow lifted): repeat-attack.test.js's
function render(midis, times, gap = 0.03, tail = 0.5) {
  const out = new Float32Array(Math.ceil((times.at(-1) + tail + 0.2) * RATE));
  midis.forEach((m, k) => {
    const t0 = times[k]; const t1 = k + 1 < midis.length ? times[k + 1] - gap : t0 + tail;
    for (let i = Math.floor(t0 * RATE); i < t1 * RATE && i < out.length; i++) {
      const t = i / RATE - t0;
      const env = Math.min(1, t / 0.008) * Math.max(0, Math.min(1, (t1 - i / RATE) / 0.01));
      let s = 0;
      for (let h = 1; h <= 8; h++) s += Math.sin(2 * Math.PI * hz(m) * h * (i / RATE)) / h;
      out[i] += 0.25 * env * s;
    }
  });
  return out;
}
const TUNE = [57, 60, 64, 62, 65, 59, 69, 67, 71, 66, 64, 72, 70, 62, 57, 68, 65, 73, 61, 60, 67, 63, 70, 58];
// a run of five E4s (heads 12-16) in the middle, written as equal crotchets and played unevenly (a fifth longer, a fifth shorter)
const MIDIS = [...TUNE.slice(0, 12), 64, 64, 64, 64, 64, ...TUNE.slice(12)];
const REPS = [13, 14, 15, 16];
const STEP = (k) => (k >= 12 && k <= 16 ? [0.48, 0.32, 0.48, 0.32, 0.4][k - 12] : 0.3);
const TIMES = MIDIS.map((m, k) => 0.4 + MIDIS.slice(0, k).reduce((t, x, j) => t + STEP(j), 0));
const SAMPLES = render(MIDIS, TIMES);
// the segmenter hears the run as ONE sound (no pitch change to split it at): the cause the repeats track measured
const TAKE = [];
MIDIS.forEach((midi, k) => {
  if (REPS.includes(k)) { TAKE.at(-1).end = TIMES[k + 1] - 0.03; return; }
  TAKE.push({ midi, start: TIMES[k], end: (TIMES[k + 1] ?? TIMES[k] + 0.5) - 0.03, cents: 0 });
});
const HEADS = MIDIS.map((midi, i) => ({ page: 0, staff: Math.floor(i / 15), x: 0.05 + (i % 15) * 0.06, y: 0.2, space: 0.01, aspect: 1, midi, matchMidi: midi }));
const recording = () => ({ extract: () => SAMPLES, duration: SAMPLES.length / RATE, sampleRate: RATE });
const worst = (clicks) => Math.max(...REPS.map((i) => Math.abs((clicks[i]?.start ?? Infinity) - TIMES[i])));
// the same options with the repeat pass taken off again (the scan routes before this commit)
const withoutRepeats = (o) => ({
  ...o,
  ...(o.hybrid ? { hybrid: { ...o.hybrid, repeats: false } } : {}),
  ...(o.jumps ? { jumps: { ...o.jumps, repeats: false } } : {}),
});

describe('repeats are on in the scan routes (SCAN_REPEATS), off in the notation route', () => {
  it('every scan choice carries `repeats` to its aligner; the notation choices other than the default do not, and the notation default (jumps+attack+repeats) now does', () => {
    expect(SCAN_REPEATS).toBe(true);
    expect(scanClickOptionsFor(recording(), 'hybrid', 'path').hybrid).toMatchObject({ repeats: true });
    expect(scanClickOptionsFor(recording(), 'jumps', 'path').jumps).toMatchObject({ repeats: true });
    expect(scanClickOptionsFor(recording(), 'jumps+attack', 'path').jumps).toMatchObject({ attack: true, repeats: true });
    // with the slow-take pairing the band is added and repeats stay
    expect(scanClickOptionsFor(recording(), 'hybrid', 'path+scraps').hybrid).toMatchObject({ repeats: true, bandBeats: 8 });
    expect(scanClickOptionsFor(recording(), 'jumps', 'path+scraps').jumps).toMatchObject({ repeats: true, gap: { bandBeats: 8 } });
    // notation: 'old' asks for nothing, 'hybrid' and 'jumps+attack' carry no repeats; the default is 'jumps+attack+repeats', which does
    expect(DEFAULT_ALIGNER).toBe('jumps+attack+repeats');
    expect(clickOptionsFor(recording(), 'old')).toBeNull();
    expect(clickOptionsFor(recording()).jumps).toEqual({ attack: true, repeats: true });
    expect(clickOptionsFor(recording(), 'jumps+attack').jumps).toEqual({ attack: true });
    expect(clickOptionsFor(recording(), 'hybrid').hybrid).toBeUndefined();
    expect(ALIGNERS['jumps+attack+repeats'].jumps.repeats).toBe(true);
  });

  it('a stored scan choice still works, and gets repeats; a stored old still asks nothing; nothing stored = the reader default', () => {
    const store = new Map();
    const fake = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
    const stripPage = [{ names: {}, staves: [{ heads: [{}, {}] }] }];
    for (const id of ['hybrid', 'jumps', 'jumps+attack']) {
      store.set('scan-aligner', id);
      expect(loadScanAligner(fake, stripPage)).toBe(id);
      const o = scanClickOptionsForPages(recording(), stripPage, fake);
      expect(o.aligner).toBe(SCAN_ALIGNERS[id].aligner);
      expect((o.hybrid ?? o.jumps).repeats).toBe(true);
      if (id === 'jumps+attack') expect(o.jumps.attack).toBe(true);
    }
    store.set('scan-aligner', 'old');
    expect(scanClickOptionsForPages(recording(), stripPage, fake)).toBeNull();
    store.delete('scan-aligner');
    expect(scanClickOptionsForPages(recording(), stripPage, fake)).toMatchObject({ aligner: 'jumps', names: 'heard', jumps: { repeats: true } });
  });

  it('a run of one pitch heard as one sound: each repeat within 15 ms of its re-attack with the app options, > 100 ms off without', () => {
    const cases = [
      // the pairing that puts the run's sound on its first head: all three scan choices
      { pairing: pairNotes(HEADS, TAKE), ids: ['hybrid', 'jumps', 'jumps+attack'] },
      // the default pairing ('path') puts it on the run's LAST head; the path with jumps (names 'heard') still finds the run
      { pairing: pairNotes(HEADS, TAKE, { match: 'path' }), ids: ['jumps', 'jumps+attack'] },
    ];
    for (const { pairing, ids } of cases) {
      const bridge = syncTake({ heads: HEADS, played: TAKE, pairing });
      for (const id of ids) {
        const app = { ...scanClickOptionsFor(recording(), id, 'path'), heard: TAKE };
        expect(worst(scanClicks({ heads: HEADS, bridge, pairing, options: app })), id).toBeLessThan(0.015);
        expect(worst(scanClicks({ heads: HEADS, bridge, pairing, options: withoutRepeats(app) })), `${id} without`).toBeGreaterThan(0.1);
      }
    }
  });
});

// A REPEAT THE SEGMENTER HEARD AS ITS OWN SOUND IS NOT A GUESS (wave 4 scanfix). With repeats on, the gap path puts each
// repeat on its re-attack, a few ms INTO the sound the segmenter heard begin there (the trace window is two periods long);
// scan-clicks.js 'repeat' gave a repeat its own sound only from inside the sound BEFORE, so these presses stayed guesses
// and the ring said 'its place in the recording is a guess' instead of judging the note (tools/scan-review-check.mjs, the
// review's 0.2 s take: ring 11, a B3 after a B3, under the strip pages' default 'jumps' after 6649944).
describe('a repeat heard as its own sound, on the scan routes with repeats on', () => {
  it('is pressed at its own sound\'s start, as a sure press, under every scan choice', async () => {
    const { pressSound } = await import('../src/analysis/note-verdict.js');
    const tune = [57, 59, 59, 59, 59, 59, 57, 54, 55, 57, 59, 60, 62, 59, 59, 59, 59, 57, 55, 54, 52, 55, 57, 59];
    const played = tune.map((midi, i) => ({ midi, start: 0.3 + 0.2 * i, end: 0.3 + 0.2 * i + 0.18, cents: 0 }));
    const samples = new Float32Array(RATE * 6);
    for (const n of played) {
      const a = Math.floor(n.start * RATE); const b = Math.floor(n.end * RATE);
      for (let i = a; i < b; i++) {
        const t = (i - a) / RATE; let v = 0;
        for (let h = 1; h <= 4; h++) v += Math.sin(2 * Math.PI * hz(n.midi) * h * i / RATE) / h;
        samples[i] += 0.2 * Math.min(1, t / 0.01) * Math.exp(-t * 2) * v;
      }
    }
    const heads = tune.map((midi, i) => ({ page: 0, staff: Math.floor(i / 12), x: 0.05 + (i % 12) * 0.07, y: 0.2, space: 0.01, aspect: 1, midi, matchMidi: midi }));
    const pairing = pairNotes(heads, played, { match: 'path' });
    const bridge = syncTake({ heads, played, pairing });
    const repeated = [2, 3, 4, 5, 14, 15, 16];
    for (const id of Object.keys(SCAN_ALIGNERS)) {
      expect(SCAN_ALIGNERS[id][SCAN_ALIGNERS[id].aligner]?.repeats, id).toBe(SCAN_REPEATS);
      const clicks = scanClicks({ heads, bridge, pairing, options: { ...SCAN_ALIGNERS[id], audio: { samples, sampleRate: RATE }, heard: played } });
      const guessed = repeated.filter((i) => {
        const press = pressSound(clicks[i], played, { paired: played[i] });
        return !(press?.sure && press.sound === played[i]);
      });
      expect(guessed, `${id}: repeats pressed as guesses`).toEqual([]);
    }
  });
});
