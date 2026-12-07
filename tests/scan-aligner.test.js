import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { pairNotes } from '../src/ui/scan-view.js';
import { syncTake } from '../src/analysis/scan-sync.js';
import { packClicks, scanClicks, clicksOfPack, guessesInOrder } from '../src/analysis/scan-clicks.js';
import { jumpClicks } from '../src/analysis/jump-path.js';
import { estimateOf } from '../src/analysis/scan-sync.js';
import { pressSound } from '../src/analysis/note-verdict.js';
import { DEFAULT_SCAN_ALIGNER, loadScanAligner, saveScanAligner, scanClickOptionsFor, loadAligner, DEFAULT_ALIGNER, SCAN_GAP_BY_PAIRING, SCAN_ALIGNERS } from '../src/analysis/aligner-option.js';

// THE SCAN ALIGNER OPTION (scan-clicks.js): a scanned page's press times from the audio, by the hybrid or by the path with
// jumps run on the page's heads as the score. The tone and the forty notes are tests/jump-path.test.js's.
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
const MIDIS = [57, 60, 64, 62, 65, 59, 69, 67, 71, 66, 64, 72, 70, 62, 57, 68, 65, 73, 61, 60, 67, 63, 70, 58, 66, 69, 74, 62, 71, 59, 64, 68, 61, 72, 65, 57, 63, 69, 60, 66];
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
// the page: one head a column, two staves of twenty, every head named (sure) unless `estimated` says it is not
const pageOf = (estimated = () => false) => MIDIS.map((midi, i) => ({
  page: 0, staff: i < 20 ? 0 : 1, x: 0.05 + (i % 20) * 0.04, y: i < 20 ? 0.2 : 0.4, space: 0.01, aspect: 1,
  midi: estimated(i) ? null : midi, matchMidi: midi,
}));
const heardOf = (played) => played.map(({ midi, start, end }) => ({ midi, start, end: end - 0.02, cents: 0 }));
const JUMPS = { minRun: 3, gap: { confirmRise: 0.1 } };
function ask(played, { heads = pageOf(), options = {}, take = heardOf(played) } = {}) {
  const pairing = pairNotes(heads, take);
  const bridge = syncTake({ heads, played: take, pairing });
  const audio = { samples: render(played), sampleRate: RATE };
  return { heads, pairing, bridge, clicks: scanClicks({ heads, bridge, pairing, options: { aligner: 'jumps', audio, heard: take, jumps: JUMPS, ...options } }) };
}
const near = (c, t) => [c?.start, ...(c?.times ?? []).map((x) => x.start)].some((x) => Math.abs(x - t) < 0.15);

describe('a scanned page with the path with jumps (scan aligner option)', () => {
  it('a take that goes back: the heads played twice carry both times, each with whether it is a guess, the first first', () => {
    const played = play([...range(0, 24), -1, ...range(12, 40)]);
    const { clicks, bridge } = ask(played, { options: { refuse: 'jumps' } });
    void bridge;
    for (const i of range(13, 23)) {
      const twice = played.filter((p) => p.i === i);
      expect(clicks[i].times).toHaveLength(2);
      for (const p of twice) expect(near(clicks[i], p.start)).toBe(true);
      expect(clicks[i].start).toBe(clicks[i].times[0].start);
      expect(clicks[i].times[0].start).toBeLessThan(clicks[i].times[1].start);
      for (const t of clicks[i].times) expect(typeof t.estimated).toBe('boolean');
    }
    for (const i of [...range(0, 11), ...range(25, 40)]) expect(clicks[i].times).toBeUndefined();
    // and the old answer has one time per head: the path is what gives the second
    const { heads, pairing, bridge: b } = ask(played);
    expect(scanClicks({ heads, bridge: b, pairing }).some((c) => c?.times)).toBe(false);
  });

  it('a take that stops partway: the heads it never reached are not found in this take', () => {
    const played = play(range(0, 18));
    const { clicks } = ask(played, { options: { refuse: 'jumps' } });
    for (const p of played.slice(1)) expect(Math.abs(clicks[p.i].start - p.start)).toBeLessThan(0.15);
    for (const i of range(20, 40)) expect(clicks[i]).toBeNull();
  });

  it('who refuses: another piece is nothing; a take the pairing refused is nothing under "both" and timed under "jumps"', () => {
    const other = [81, 79, 83, 84, 80, 86, 77, 82, 78, 85, 76, 83, 79, 88, 81, 84, 77, 80];
    const wrong = other.map((midi, k) => ({ midi, start: 0.4 + k * 0.3, end: 0.7 + k * 0.3 }));
    expect(ask(wrong, { options: { refuse: 'jumps' } }).clicks.every((c) => c === null)).toBe(true);
    // the right music with the take handed to the PAIRING as nothing it can place: refused there, believed by the path
    const played = play(range(0, 40));
    const silent = [{ midi: 30, start: 0.1, end: 0.2 }, { midi: 31, start: 0.3, end: 0.4 }];
    const heads = pageOf();
    const pairing = pairNotes(heads, silent);
    const bridge = syncTake({ heads, played: silent, pairing });
    expect(bridge.placed).toBe(false);
    const audio = { samples: render(played), sampleRate: RATE };
    const options = { aligner: 'jumps', audio, heard: heardOf(played), jumps: JUMPS };
    expect(scanClicks({ heads, bridge, pairing, options: { ...options, refuse: 'both' } }).every((c) => c === null)).toBe(true);
    const alone = scanClicks({ heads, bridge, pairing, options: { ...options, refuse: 'jumps' } });
    expect(alone.filter((c) => c !== null).length).toBeGreaterThan(30);
  });

  it('"either": where the path believes nothing, the old answer of a take the pairing placed', () => {
    const played = play(range(0, 40));
    const { heads, pairing, bridge } = ask(played);
    expect(bridge.placed).toBe(true);
    const audio = { samples: render(played), sampleRate: RATE };
    const never = { ...JUMPS, takeQuality: 99, againAlone: 99 };
    const options = { aligner: 'jumps', audio, heard: heardOf(played), jumps: never };
    expect(scanClicks({ heads, bridge, pairing, options: { ...options, refuse: 'either' } })).toEqual(scanClicks({ heads, bridge, pairing }));
    expect(scanClicks({ heads, bridge, pairing, options: { ...options, refuse: 'both' } }).every((c) => c === null)).toBe(true);
  });

  it('names: an estimated head (clef alone) is asked at that pitch; with "sure" it is left out and gets no time', () => {
    const played = play(range(0, 40));
    const estimated = (i) => i % 4 === 1;
    const clef = ask(played, { heads: pageOf(estimated), options: { refuse: 'jumps', names: 'clef' } }).clicks;
    const sure = ask(played, { heads: pageOf(estimated), options: { refuse: 'jumps', names: 'sure' } }).clicks;
    for (const p of played.slice(1, -1)) {
      expect(Math.abs(clef[p.i].start - p.start)).toBeLessThan(0.15);
      if (estimated(p.i)) expect(sure[p.i]).toBeNull();
    }
  });
});

describe('the pitch the pairing took a head for (path pairing `midis`)', () => {
  it('a staff the page named in the wrong clef is asked at the pitch the pairing took it for, by both listening aligners', () => {
    const played = play(range(0, 40));
    const take = heardOf(played);
    const estimated = () => true; // clef alone: what the app's own reader gives
    const right = pageOf(estimated);
    const pairing = pairNotes(right, take, { match: 'path' });
    expect(pairing.placed).toBe(true);
    expect(pairing.passes.length).toBeGreaterThan(0);
    const bridge = syncTake({ heads: right, played: take, pairing });
    // the same page with the second staff named a fourth too low (an unread clef change); the pairing's `midis` hold the
    // pitches the path took the heads for, which is what the scan-match path does where the sound says another clef
    const wrong = right.map((h) => (h.staff === 1 ? { ...h, matchMidi: h.matchMidi - 5 } : h));
    const audio = { samples: render(played), sampleRate: RATE };
    for (const aligner of ['jumps', 'hybrid']) {
      const base = { aligner, audio, heard: take, jumps: JUMPS };
      const err = (clicks) => played.slice(21, 39).reduce((a, p) => a + Math.min(1, Math.abs((clicks[p.i]?.start ?? 99) - p.start)), 0) / 18;
      const withTaken = scanClicks({ heads: wrong, bridge, pairing, options: base });
      const without = scanClicks({ heads: wrong, bridge, pairing, options: { ...base, taken: false } });
      expect(err(withTaken)).toBeLessThan(0.05);
      expect(err(without)).toBeGreaterThan(err(withTaken));
    }
  });
});

describe('names "heard": an estimated name a semitone off is also asked at the sound the pairing put on it', () => {
  it('heads whose accidental the reader did not read are found more often than with names "clef"', () => {
    const played = play(range(0, 40));
    const take = heardOf(played);
    const off = (i) => i % 5 === 2; // an unread sharp: the page says a semitone lower than was played
    const heads = MIDIS.map((midi, i) => ({
      page: 0, staff: i < 20 ? 0 : 1, x: 0.05 + (i % 20) * 0.04, y: i < 20 ? 0.2 : 0.4, space: 0.01, aspect: 1,
      midi: null, matchMidi: off(i) ? midi - 1 : midi,
    }));
    const pairing = pairNotes(heads, take);
    expect(pairing.placed).toBe(true);
    const bridge = syncTake({ heads, played: take, pairing });
    const audio = { samples: render(played), sampleRate: RATE };
    const base = { aligner: 'jumps', audio, heard: take, jumps: JUMPS };
    const landed = (clicks) => played.filter((p) => off(p.i) && p.i > 0 && p.i < 39 && Number.isFinite(clicks[p.i]?.start) && Math.abs(clicks[p.i].start - p.start) < 0.06).length;
    const heard = scanClicks({ heads, bridge, pairing, options: { ...base, names: 'heard' } });
    const clef = scanClicks({ heads, bridge, pairing, options: { ...base, names: 'clef' } });
    const n = played.filter((p) => off(p.i) && p.i > 0 && p.i < 39).length;
    // (measured: 5 of 8 against 2 of 8; the rest were not paired with their sound, so nothing says what they sound at)
    expect(landed(heard)).toBeGreaterThanOrEqual(n / 2);
    expect(landed(heard)).toBeGreaterThanOrEqual(landed(clef) + 2);
  });
});

describe('the path with jumps keeps the press order where it did not jump', () => {
  it('a guess between two solid heads in order stays between them and the guesses do not go back; a jump is left alone', () => {
    const heads = Array.from({ length: 9 }, (_, i) => ({ page: 0, staff: 0, x: 0.05 + i * 0.05, space: 0.01, aspect: 1 }));
    const at = (start, estimated = false, times) => ({ start, estimated, ...(times ? { times } : {}) });
    const out = [at(1.0), at(0.5, true), at(1.9, true), at(1.6, true), at(2.0), at(5.0), at(0.3, true), at(0.4), at(0.9, true, [at(0.9, true), at(6, true)])];
    guessesInOrder(out, heads);
    const t = out.map((c) => c.start);
    expect(t[1]).toBeGreaterThanOrEqual(1.0);
    expect(t[2]).toBeGreaterThanOrEqual(t[1]);
    expect(t[3]).toBeGreaterThanOrEqual(t[2]);
    expect(t[3]).toBeLessThanOrEqual(2.0);
    expect([t[0], t[4], t[5], t[7]]).toEqual([1.0, 2.0, 5.0, 0.4]); // solid: never moved
    expect(t[6]).toBe(0.3); // between 5.0 and 0.4 the path went back: untouched
    expect(t[8]).toBe(0.9); // played twice: untouched
  });
});

describe('a scanned page with the hybrid (scan aligner option)', () => {
  it('a note the segmenter merged into the one before is placed from the audio, nearer than the line of columns puts it', () => {
    // uneven lengths: a column is one step, so the line is a poor guess where lengths differ
    const played = play(range(0, 40), (k) => (k % 5 === 2 ? 0.5 : 0.18));
    const lost = new Set([7, 12, 22, 27]);
    const take = heardOf(played).filter((_, k) => !lost.has(k));
    const heads = pageOf();
    const pairing = pairNotes(heads, take);
    const bridge = syncTake({ heads, played: take, pairing });
    const audio = { samples: render(played), sampleRate: RATE };
    const old = scanClicks({ heads, bridge, pairing });
    const hybrid = scanClicks({ heads, bridge, pairing, options: { aligner: 'hybrid', audio, heard: take } });
    let errOld = 0; let errHybrid = 0;
    for (const k of lost) {
      expect(hybrid[k].estimated).toBe(true);
      errOld += Math.abs(old[k].start - played[k].start);
      errHybrid += Math.abs(hybrid[k].start - played[k].start);
    }
    expect(errHybrid / lost.size).toBeLessThan(0.05);
    expect(errHybrid).toBeLessThan(errOld);
  });

  it('a note repeated at one pitch on a clean take keeps the sound the pairing heard it at (hybrid and jumps)', () => {
    // the browser review with the option on (tools/scan-review-check.mjs, a tone made from the take's own notes): five B3s in
    // a row, 0.18 s each, 0.2 s apart. The frames show no rise between them, the gap path re-solved four of them ~90 ms early,
    // inside the B3 before, as guesses: the press played the wrong sound and the ring had no verdict.
    const tune = [57, 59, 59, 59, 59, 59, 57, 54, 55, 57, 59, 60, 62, 59, 59, 59, 59, 57, 55, 54, 52, 55, 57, 59];
    const played = tune.map((midi, i) => ({ i, midi, start: 0.2 * i, end: 0.2 * i + 0.18 }));
    const SR = 44100;
    const samples = new Float32Array(SR * 6);
    for (const n of played) {
      const f = hz(n.midi); const a = Math.floor(n.start * SR); const b = Math.floor(n.end * SR);
      for (let i = a; i < b; i++) {
        const t = (i - a) / SR; let v = 0;
        for (let h = 1; h <= 4; h++) v += Math.sin(2 * Math.PI * f * h * i / SR) / h;
        samples[i] += 0.2 * Math.min(1, t / 0.01) * Math.exp(-t * 2) * v;
      }
    }
    const take = played.map(({ midi, start, end }) => ({ midi, start, end, cents: 0 }));
    const heads = tune.map((midi, i) => ({ page: 0, staff: Math.floor(i / 12), x: 0.05 + (i % 12) * 0.07, y: 0.2, space: 0.01, aspect: 1, midi, matchMidi: midi }));
    const pairing = pairNotes(heads, take, { match: 'path' });
    const bridge = syncTake({ heads, played: take, pairing });
    const audio = { samples, sampleRate: SR };
    const repeated = [2, 3, 4, 5, 14, 15, 16];
    const onItsSound = (clicks) => repeated.filter((i) => Math.abs(clicks[i]?.start - played[i].start) < 0.02).length;
    const old = scanClicks({ heads, bridge, pairing });
    expect(onItsSound(old)).toBe(repeated.length);
    for (const aligner of [{ aligner: 'hybrid' }, { aligner: 'jumps', names: 'heard' }]) {
      const options = { ...aligner, audio, heard: take };
      const now = scanClicks({ heads, bridge, pairing, options });
      expect(onItsSound(now)).toBe(repeated.length);
      // the same take before the rule (keep 'none'): the measured fault, so this test can fail
      expect(onItsSound(scanClicks({ heads, bridge, pairing, options: { ...options, keep: 'none' } }))).toBeLessThan(repeated.length);
    }
  });

  it('on a clean take at six tempi, a press on every ring plays a sound it can be judged on, as with today\'s press (hybrid and jumps)', () => {
    // the review of 9694fc9 (its tools/zz-rev-repeat): the same tune at 0.1-0.4 s a note, legato or detached. Guesses from
    // the frames landed 4-60 ms before their own sound, in the gap or in the tail of the note before (repeats shorter than
    // 0.1 s too), so pressSound found no sound and the ring had no verdict: 1-6 of 24 rings, today's press 0.
    const tune = [57, 59, 59, 59, 59, 59, 57, 54, 55, 57, 59, 60, 62, 59, 59, 59, 59, 57, 55, 54, 52, 55, 57, 59];
    const heads = tune.map((midi, i) => ({ page: 0, staff: Math.floor(i / 12), x: 0.05 + (i % 12) * 0.07, y: 0.2, space: 0.01, aspect: 1, midi, matchMidi: midi }));
    const SR = 44100;
    const unjudged = (clicks, take) => take.filter((n, i) => !pressSound(clicks[i], take, { paired: n })).length;
    // NONE IS LEFT. At 0.1 s the first note was placed 93 ms late (the first frame's centre: the audio cannot say earlier), in
    // the silence after its own 90 ms sound, and a press there played the next note; scan-clicks.js beforeFirstFrame gives it
    // its sound's start (wave 4). The path with jumps kept that one ring at 0.1 s until it became the default on pages the
    // strip reader read (16a9194: scan-review-check's fast take, ring 0, no tone); it takes the same rule now (scanfix).
    // 'late' did it too, but cost real takes.
    const allowed = { hybrid: {}, jumps: {} };
    for (const [step, dur] of [[0.1, 0.09], [0.125, 0.11], [0.15, 0.14], [0.2, 0.18], [0.2, 0.2], [0.4, 0.38]]) {
      const take = tune.map((midi, i) => ({ midi, start: step * i, end: step * i + dur, cents: 0 }));
      const samples = new Float32Array(Math.ceil(SR * (step * tune.length + 1)));
      for (const n of take) {
        const f = hz(n.midi); const a = Math.floor(n.start * SR); const b = Math.floor(n.end * SR);
        for (let i = a; i < b; i++) {
          const t = (i - a) / SR; let v = 0;
          for (let h = 1; h <= 4; h++) v += Math.sin(2 * Math.PI * f * h * i / SR) / h;
          samples[i] += 0.2 * Math.min(1, t / 0.01) * Math.exp(-t * 2) * v;
        }
      }
      const pairing = pairNotes(heads, take, { match: 'path' });
      const bridge = syncTake({ heads, played: take, pairing });
      expect(unjudged(scanClicks({ heads, bridge, pairing }), take)).toBe(0);
      let before = 0;
      for (const aligner of [{ aligner: 'hybrid' }, { aligner: 'jumps', names: 'heard' }]) {
        const options = { ...aligner, audio: { samples, sampleRate: SR }, heard: take };
        const now = scanClicks({ heads, bridge, pairing, options });
        expect(unjudged(now, take), `${aligner.aligner} at ${step} s`).toBeLessThanOrEqual(allowed[aligner.aligner][step] ?? 0);
        expect(unjudged(scanClicks({ heads, bridge, pairing, options: { ...options, keep: 'repeat+reach+late' } }), take)).toBe(0);
        const was = scanClicks({ heads, bridge, pairing, options: { ...options, keep: 'repeat' } });
        before += unjudged(was, take);
        // 'reach' moves no time: only the ring is told which sound the press plays into
        expect(now.map((c) => c?.start)).toEqual(was.map((c) => c?.start));
      }
      // without 'reach' (the previous default, keep 'repeat') more rings of each tempo had no verdict
      expect(before, `keep 'repeat' at ${step} s`).toBeGreaterThan(step === 0.1 ? 2 : 0); // as before the jumps allowance went
    }
  });

  it('without audio, or with the old choice, every answer is the old one, and the question is packed as it was', () => {
    const played = play(range(0, 40));
    const { heads, pairing, bridge } = ask(played);
    const old = scanClicks({ heads, bridge, pairing });
    expect(scanClicks({ heads, bridge, pairing, options: { aligner: 'hybrid' } })).toEqual(old);
    expect(scanClicks({ heads, bridge, pairing, options: { aligner: 'jumps', heard: heardOf(played) } })).toEqual(old);
    const pack = packClicks({ heads, bridge, pairing });
    expect(Object.keys(pack.heads[0]).sort()).toEqual(['aspect', 'matchMidi', 'page', 'space', 'staff', 'x']);
    expect(pack.options).toBeUndefined();
    expect(packClicks({ heads, bridge, pairing, options: { aligner: 'old' } })).toEqual(pack);
    expect(clicksOfPack(structuredClone(pack))).toEqual(old);
  });
});

describe('the path with jumps takes other pitches a note may sound at (`alts`)', () => {
  it('a note written a semitone off, with the played pitch among its alts, is followed; each time says whether it is a guess', () => {
    const played = play(range(0, 30));
    const heard = heardOf(played);
    const off = MIDIS.slice(0, 30).map((m, k) => (k % 3 === 0 ? m + 1 : m));
    const notes = off.map((midi, k) => ({ midi, onsetBeats: k, durBeats: 1, ...(k % 3 === 0 ? { alts: [midi - 1] } : {}) }));
    const args = { samples: render(played), sampleRate: RATE, heard, baseline: estimateOf(heard, notes), baselineOf: estimateOf, options: JUMPS };
    const { clicks } = jumpClicks({ ...args, notes });
    for (const p of played.slice(1, -1)) expect(Math.abs(clicks[p.i].start - p.start)).toBeLessThan(0.15);
    for (const c of clicks) if (c.start !== null) expect(c.playings.map((x) => x.start)).toEqual(c.times);
    // without them nothing about a note changes: the same notes with no alts are asked at the written pitch alone
    const plain = jumpClicks({ ...args, notes: notes.map(({ alts, ...n }) => n) }).clicks;
    expect(plain.map((c) => c.start)).not.toEqual(clicks.map((c) => c.start));
  });
});

describe('the scan aligner choice', () => {
  it('is its own key, the hybrid by default and for anything unknown, a stored old stays old, and reads a take once', () => {
    const store = new Map();
    const fake = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
    expect(DEFAULT_SCAN_ALIGNER).toBe('hybrid');
    expect(loadScanAligner(fake)).toBe('hybrid');
    expect(loadScanAligner(null)).toBe('hybrid');
    expect(loadScanAligner({ getItem: () => { throw new Error('no storage'); } })).toBe('hybrid');
    saveScanAligner('jumps+attack', fake);
    expect(loadScanAligner(fake)).toBe('jumps+attack');
    expect(loadAligner(fake)).toBe(DEFAULT_ALIGNER); // the notation choice is not moved
    expect(store.has('aligner')).toBe(false);
    saveScanAligner('nonsense', fake);
    expect(loadScanAligner(fake)).toBe('hybrid');
    // a viewer who chose the old estimate before the flip keeps it: stored, read back, and no audio asked for
    store.set('scan-aligner', 'old');
    expect(loadScanAligner(fake)).toBe('old');
    expect(saveScanAligner('old', fake)).toBe('old');
    expect(store.get('scan-aligner')).toBe('old');
    let reads = 0;
    const recording = { extract: () => { reads += 1; return new Float32Array(100); }, duration: 1, sampleRate: RATE };
    expect(scanClickOptionsFor(recording, 'old')).toBeNull();
    const a = scanClickOptionsFor(recording, 'jumps+attack');
    expect(a).toMatchObject({ aligner: 'jumps', jumps: { attack: true } });
    expect(scanClickOptionsFor(recording, 'jumps+attack')).toBe(a);
    expect(reads).toBe(1);
    expect(scanClickOptionsFor(recording, 'hybrid').aligner).toBe('hybrid');
  });

  it('with nothing stored a scanned take asks the hybrid for its press times, and with old stored it asks nothing', () => {
    const store = new Map();
    vi.stubGlobal('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
    try {
      const recording = { extract: () => new Float32Array(100), duration: 1, sampleRate: RATE };
      expect(scanClickOptionsFor(recording)).toMatchObject({ aligner: 'hybrid', audio: { sampleRate: RATE } });
      store.set('scan-aligner', 'old');
      expect(scanClickOptionsFor({ ...recording })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("with the pairing 'path+scraps' gives the audio path a band in the take's own beats; with any other, nothing new", () => {
    const recording = () => ({ extract: () => new Float32Array(100), duration: 1, sampleRate: RATE });
    const { bandBeats } = SCAN_GAP_BY_PAIRING['path+scraps'];
    expect(bandBeats).toBeGreaterThan(0);
    // (the choice's own aligner options, e.g. `repeats` on every scan route since the wave-4 merge, plus the band; nothing else)
    expect(scanClickOptionsFor(recording(), 'hybrid', 'path+scraps').hybrid).toEqual({ ...SCAN_ALIGNERS.hybrid.hybrid, bandBeats });
    expect(scanClickOptionsFor(recording(), 'jumps+attack', 'path+scraps').jumps).toEqual({ ...SCAN_ALIGNERS['jumps+attack'].jumps, attack: true, gap: { bandBeats } });
    expect(scanClickOptionsFor(recording(), 'jumps', 'path+scraps')).toMatchObject({ names: 'heard', jumps: { gap: { bandBeats } } });
    for (const pairing of ['path', 'old']) {
      const h = scanClickOptionsFor(recording(), 'hybrid', pairing);
      expect(h.hybrid).toEqual(SCAN_ALIGNERS.hybrid.hybrid);
      expect(h.hybrid?.bandBeats).toBeUndefined();
      expect(scanClickOptionsFor(recording(), 'jumps+attack', pairing).jumps).toEqual({ ...SCAN_ALIGNERS['jumps+attack'].jumps, attack: true });
    }
    // the choice is asked again when the pairing changes, not served from the copy of the other
    const r = recording();
    const a = scanClickOptionsFor(r, 'hybrid', 'path');
    expect(scanClickOptionsFor(r, 'hybrid', 'path+scraps')).not.toBe(a);
  });

  // SLOW TRACK, wave 6: 'hybrid+jumps' is the hybrid with the path with jumps asked as well (scan-clicks.js `arbiter`); both
  // halves get the slow take's band, and a stored choice of it is kept
  it("'hybrid+jumps' asks both aligners, each with the band, and is a choice that can be stored", () => {
    const recording = () => ({ extract: () => new Float32Array(100), duration: 1, sampleRate: RATE });
    const { bandBeats } = SCAN_GAP_BY_PAIRING['path+scraps'];
    const o = scanClickOptionsFor(recording(), 'hybrid+jumps', 'path+scraps');
    expect(o).toMatchObject({ aligner: 'hybrid', hybrid: { repeats: true, bandBeats }, arbiter: { aligner: 'jumps', names: 'heard', jumps: { repeats: true, gap: { bandBeats } } } });
    expect(scanClickOptionsFor(recording(), 'hybrid+jumps', 'path').arbiter).toEqual(SCAN_ALIGNERS['hybrid+jumps'].arbiter);
    expect(scanClickOptionsFor(recording(), 'hybrid', 'path+scraps').arbiter).toBeUndefined();
    const store = new Map();
    const fake = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
    expect(saveScanAligner('hybrid+jumps', fake)).toBe('hybrid+jumps');
    expect(loadScanAligner(fake)).toBe('hybrid+jumps');
  });
});

describe('asked off the main thread with the audio (ui/scan-times.js)', () => {
  let clicksSoon;
  beforeEach(async () => { vi.resetModules(); ({ clicksSoon } = await import('../src/ui/scan-times.js')); });
  afterEach(() => vi.unstubAllGlobals());

  it('one question per take and recording, and the samples are handed over, not written into the key', async () => {
    const asked = [];
    vi.stubGlobal('Worker', class {
      postMessage(pack) { asked.push(pack); setTimeout(() => this.onmessage({ data: { clicks: clicksOfPack(pack) } })); }

      terminate() {}
    });
    const played = play(range(0, 40));
    const { heads, pairing, bridge } = ask(played);
    const samples = render(played);
    const options = { aligner: 'jumps', audio: { samples, sampleRate: RATE }, heard: heardOf(played), jumps: JUMPS };
    const a = await clicksSoon({ heads, bridge, pairing, options });
    const b = await clicksSoon({ heads, bridge, pairing, options: { ...options } });
    expect(asked).toHaveLength(1);
    expect(b).toBe(a);
    expect(asked[0].options.audio.samples).toBe(samples);
    expect(a.filter((c) => c !== null).length).toBeGreaterThan(30);
    // another recording of the same notes is another question
    await clicksSoon({ heads, bridge, pairing, options: { ...options, audio: { samples: samples.slice(), sampleRate: RATE } } });
    expect(asked).toHaveLength(2);
  });
});
