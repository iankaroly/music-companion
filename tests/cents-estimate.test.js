// THE ESTIMATE of a grey note's tuning (cents-estimate.js, tuning.estimate, OFF by default): what it may say, when it must stay
// quiet, and that asking for it changes no strict verdict.
import { describe, it, expect } from 'vitest';
import { estimateOf, estimateTone, sayEstimate, estimateFeatures, clarityOf, ESTIMATE } from '../src/analysis/cents-estimate.js';
import { notationVerdicts, scanVerdicts, sayVerdict, REACH_S } from '../src/analysis/note-verdict.js';
import { clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { alignScore } from '../src/analysis/align-score.js';
import { tuningFor, loadEstimates, saveEstimates, DEFAULT_ESTIMATES } from '../src/analysis/tuning-option.js';
import { refineTuning } from '../src/analysis/tuning-refine.js';
import { pillWords } from '../src/ui/note-press.js';
import { pressWords } from '../src/ui/score-view.js';

// a steady, well heard cello note whose four readings say 30 c sharp
const clean = { family: 'strings', midi: 57, engine: 30, cents: 30, whole: 30.5, partials: 29.5, heardPeriods: 120, mad: 1, guess: 0, around: 5, aroundMad: 4, iqr: 5, clarity: 0.97, stretch: 1 };

describe('estimateOf', () => {
  it('a clean note: its cents, a small +-, and the way', () => {
    const e = estimateOf(clean);
    expect(e.cents).toBeCloseTo(30, 0); expect(e.way).toBe('sharp');
    expect(e.plusMinus).toBeGreaterThanOrEqual(ESTIMATE.floor); expect(e.plusMinus).toBeLessThan(12);
  });
  it('is the middle of the readings that agree, not between two camps', () => {
    expect(estimateOf({ ...clean, engine: 12, cents: 11, whole: 13, partials: -30 }).cents).toBeCloseTo(12, 0);
  });
  it('says nothing where the +- is over the limit', () => {
    expect(estimateOf({ ...clean, engine: 45, cents: -20, whole: 10, partials: -45, heardPeriods: 5, mad: 40, guess: 1, aroundMad: 20, clarity: 0.3 })).toBe(null);
  });
  it('says nothing without a reading, for low brass, and for a family no +- was measured on', () => {
    expect(estimateOf(null)).toBe(null);
    expect(estimateOf({ ...clean, cents: null })).toBe(null);
    expect(estimateOf({ ...clean, family: 'brass', midi: 47 })).toBe(null);
    expect(estimateOf({ ...clean, family: 'brass', midi: 60 })).not.toBe(null);
    for (const family of ['voice', 'keys', null, undefined]) expect(estimateOf({ ...clean, family })).toBe(null);
  });
  it('gives no way where it could be the wrong one, and keeps the number', () => {
    for (const worse of [{ heardPeriods: 12 }, { iqr: 45 }, { iqr: null }, { stretch: 0.2 }, { engine: 7, cents: 7, whole: 7, partials: 7 }, { engine: 5, partials: 45 }]) {
      const e = estimateOf({ ...clean, ...worse });
      expect(e, JSON.stringify(worse)).not.toBe(null); expect(e.way, JSON.stringify(worse)).toBe(null);
    }
  });
});

describe('a way is never said of a distance the player calls in tune', () => {
  it('the setting moves the least distance up, never down', () => {
    const twelve = { ...clean, engine: 10, cents: 10, whole: 10, partials: 10 };
    expect(estimateOf(twelve, { goodWithin: 5 }).way).toBe('sharp');
    expect(estimateOf(twelve, { goodWithin: 8 }).way).toBe('sharp');
    expect(estimateOf(twelve, { goodWithin: 12 }).way).toBe(null);
  });
});

describe('the words and the look', () => {
  it('always as an estimate, never a bare number', () => {
    expect(sayEstimate({ cents: 15.2, plusMinus: 7.6, way: 'sharp' })).toBe('about 15¢ sharp, give or take 8');
    expect(sayEstimate({ cents: -15.2, plusMinus: 7.6, way: 'flat' }, { spoken: true })).toBe('about 15 cents flat, give or take 8');
    expect(sayEstimate({ cents: 15.2, plusMinus: 7.6, way: 'sharp' }, { short: true })).toBe('about 15¢ sharp, ±8');
    expect(sayEstimate({ cents: 3, plusMinus: 6.5, way: null })).toBe('about in tune, within 10¢');
    expect(sayEstimate({ cents: -9, plusMinus: 13, way: null })).toBe('within 22¢, sharp or flat not clear');
    expect(sayEstimate(null)).toBe('');
  });
  it('a tone only for a way or for about in tune', () => {
    expect(estimateTone({ cents: 15, plusMinus: 7, way: 'sharp' })).toBe('sharp');
    expect(estimateTone({ cents: 3, plusMinus: 6, way: null })).toBe('good');
    expect(estimateTone({ cents: 9, plusMinus: 13, way: null })).toBe(null);
    expect(estimateTone(undefined)).toBe(null);
  });
  it('the pill says it in place of the reason; without one it says what it said', () => {
    const grey = { kind: 'grey', printed: 'A3', why: 'too short to read' };
    expect(pillWords(grey)).toBe('A3 · not judged, too short');
    expect(pillWords({ ...grey, estimate: { cents: 15, plusMinus: 8, way: 'sharp' } })).toBe('A3 · about 15¢ sharp, ±8');
    expect(pillWords({ kind: 'none', printed: 'A3', estimate: { cents: 3, plusMinus: 6, way: null } }, { name: 'A3', estimated: true })).toBe('A3 · about in tune, within 9¢');
    expect(pillWords({ kind: 'none', printed: 'A3' }, { name: 'A3', estimated: true })).toBe('A3 · place a guess');
  });
});

describe('estimateFeatures', () => {
  it('takes the notes around from the eight either side, never the note itself', () => {
    const own = [100, ...Array(8).fill(4), 40, ...Array(8).fill(6), 100];
    const f = estimateFeatures({ reading: { cents: 40 }, own, k: 9, press: { sound: {}, sure: true }, cents: 40, stretch: null, midi: 60, family: 'strings' });
    expect(f.around).toBe(5); expect(f.aroundMad).toBe(1); expect(f.guess).toBe(0);
  });
  it('clarity is the median confidence over the note', () => {
    const n = { start: 1, end: 2 };
    const c = clarityOf([n], [{ time: 0.5, confidence: 0 }, { time: 1.2, confidence: 0.8 }, { time: 1.5, confidence: 0.9 }, { time: 1.9, confidence: 1 }, { time: 2.5, confidence: 0 }]);
    expect(c.get(n)).toBe(0.9);
  });
});

// A take of quick notes, too short for the strict gate, synthesised so that the app's own reader measures them.
const RATE = 24000;
const hz = (m, c = 0) => 440 * 2 ** ((m - 69 + c / 100) / 12);
function takeOf(list) {
  const end = list.at(-1).end + 0.4;
  const samples = new Float32Array(Math.ceil(end * RATE));
  for (const n of list) {
    const from = Math.floor(n.start * RATE); const to = Math.floor(n.end * RATE);
    for (let i = from; i < to; i++) {
      const t = (i - from) / RATE; const env = Math.min(1, (i - from) / 120, (to - i) / 120);
      samples[i] = env * 0.25 * [1, 0.5, 0.3, 0.2].reduce((s, a, h) => s + a * Math.sin(2 * Math.PI * (h + 1) * hz(n.midi, n.cents) * t), 0);
    }
  }
  const readings = list.flatMap((n) => { const r = []; for (let t = n.start + 0.01; t < n.end; t += 0.01) r.push({ time: t, frequency: hz(n.midi, n.cents), confidence: 0.95, rms: 0.1 }); return r; });
  return { notes: list, samples, readings };
}
const quick = (cents) => takeOf(Array.from({ length: 12 }, (_, k) => ({ midi: 57 + [0, 2, 4, 5][k % 4], cents, start: 0.3 + k * 0.11, end: 0.3 + k * 0.11 + 0.1 })));
const scoreOf = (notes) => notes.map((s, k) => ({ id: `n${k}`, midi: s.midi, onsetBeats: k, durBeats: 1, measure: 1 }));
const strictPart = (m) => [...m].map(([k, { estimate, ...v }]) => [k, v]);
const judge = (t, estimate, score = scoreOf(t.notes)) => {
  const { attempts } = alignScore(t.notes, score);
  return notationVerdicts({ attempts, clicks: clicksFromAlignment(attempts), heard: t.notes, readings: t.readings, family: 'strings', tuning: { a2: true, cents: false, audio: { samples: t.samples, sampleRate: RATE }, ...(estimate ? { estimate: true } : {}) } });
};

describe('beside the strict verdicts', () => {
  it('off: no verdict carries one; on: the strict verdicts are the same and the grey notes say about where they were played', () => {
    const t = quick(28);
    const off = judge(t, false); const on = judge(t, true);
    expect([...off.values()].some((v) => 'estimate' in v)).toBe(false);
    expect(strictPart(on)).toEqual(strictPart(off));
    const said = [...on.values()].filter((v) => v.estimate);
    expect(said.length).toBeGreaterThanOrEqual(8);
    for (const v of said) { expect(v.kind).toBe('grey'); expect(v.tone).toBe(off.values().next().value.tone); expect(Math.abs(v.estimate.cents - 28)).toBeLessThanOrEqual(v.estimate.plusMinus); }
    expect(sayVerdict(said[0])).toMatch(/· (about|within) .*\(an estimate: /);
  });
  it('the first paint of a review measures nothing: the estimates come with the slices after it', () => {
    const t = quick(28); const score = scoreOf(t.notes); const { attempts } = alignScore(t.notes, score);
    let read = 0;
    const recording = { duration: 3, sampleRate: RATE, extract: (a, b) => { read += 1; return t.samples.slice(Math.floor(a * RATE), Math.floor(b * RATE)); } };
    const tuning = tuningFor(recording, 'today', true);
    const paint = () => [...notationVerdicts({ attempts, clicks: clicksFromAlignment(attempts), heard: t.notes, readings: t.readings, family: 'strings', tuning }).values()];
    expect(paint().some((v) => v.estimate)).toBe(false); expect(read).toBe(0); expect(tuning.queue.length).toBeGreaterThan(0);
    for (const job of tuning.queue.splice(0)) job.run();
    expect(paint().filter((v) => v.estimate).length).toBeGreaterThanOrEqual(8);
  });
  it('a note that was another pitch than the printed one gets none', () => {
    const t = quick(0);
    const score = scoreOf(t.notes); score[5] = { ...score[5], midi: score[5].midi + 1 };
    const v = judge(t, true, score).get('n5');
    expect(v.estimate).toBeUndefined();
  });
  it('a guessed press just before its own sound: still no verdict, with an estimate; further off, none', () => {
    const t = takeOf([{ midi: 57, cents: 20, start: 0.5, end: 1.1 }, { midi: 60, cents: 20, start: 1.2, end: 1.8 }]);
    const heads = [{ midi: 57, x: 10, system: 0 }, { midi: 60, x: 30, system: 0 }];
    const marks = heads.map((h, i) => ({ headIndex: i, note: t.notes[i] }));
    const at = (before) => scanVerdicts({
      heads, marks, clicks: [{ start: 0.5 }, { start: 1.2 - before, estimated: true }], played: t.notes, readings: t.readings, family: 'strings',
      tuning: { a2: true, cents: false, estimate: true, audio: { samples: t.samples, sampleRate: RATE } },
    }).get(1);
    // 1.1..1.2 is a gap, so a press 60 ms early is on no sound at all
    const near = at(0.06); expect(near.kind).toBe('none'); expect(near.tone).toBe(null); expect(near.estimate?.cents).toBeCloseTo(20, 0);
    expect(sayVerdict(near)).toMatch(/an estimate: its place in the recording is a guess/);
    const attempt = { score: { midi: 60 }, verdict: 'match' };
    expect(pressWords(near, attempt)).toMatch(/^C4 · (about|within) /);
    // a place the player set by hand is no guess, and gets none
    const pinned = scanVerdicts({ heads, marks, clicks: [{ start: 0.5 }, { start: 1.14, estimated: false, pinned: true }], played: t.notes, readings: t.readings, family: 'strings', tuning: { a2: true, cents: false, estimate: true, audio: { samples: t.samples, sampleRate: RATE } } }).get(1);
    expect(pinned.estimate).toBeUndefined();
    const far = at(REACH_S + 0.8); expect(far.estimate).toBeUndefined();
  });
});

describe('the cost', () => {
  it('nothing is read for a family that can have no estimate', () => {
    const t = quick(28); const score = scoreOf(t.notes); const { attempts } = alignScore(t.notes, score);
    const tuning = tuningFor({ duration: 3, sampleRate: RATE, extract: () => t.samples }, 'today', true);
    notationVerdicts({ attempts, clicks: clicksFromAlignment(attempts), heard: t.notes, readings: t.readings, family: 'voice', tuning });
    expect(tuning.queue.length).toBe(0);
  });
  it('the colours never wait for the estimates: second opinions first, a repaint, then the estimates', () => {
    const ran = []; const tuning = { lazy: true, queue: [] };
    const est = () => tuning.queue.push({ key: 'e', later: true, run: () => ran.push('estimate') });
    est(); tuning.queue.push({ key: 's', run: () => ran.push('strict') });
    const run = [];
    const refine = () => refineTuning(tuning, () => { ran.push('paint'); if (ran.length < 3) { est(); refine(); } }, { schedule: (fn) => run.push(fn) });
    refine(); while (run.length) run.shift()();
    expect(ran).toEqual(['strict', 'paint', 'estimate', 'paint']);
  });
});

describe('the option', () => {
  const box = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
  const rec = { duration: 3, sampleRate: 48000, extract: () => new Float32Array(10) };
  it('is off until somebody turns it on, and kept', () => {
    const s = box();
    expect(DEFAULT_ESTIMATES).toBe(false); expect(loadEstimates(s)).toBe(false);
    saveEstimates(true, s); expect(loadEstimates(s)).toBe(true);
    saveEstimates(false, s); expect(loadEstimates(s)).toBe(false);
  });
  it('off: the tuning handed to the views is what it was; on: the same rules, plus the estimate', () => {
    const off = tuningFor(rec, 'cents', false); const on = tuningFor(rec, 'cents', true);
    expect('estimate' in off).toBe(false);
    const { estimate, queue, ...rest } = on; const { queue: q, ...was } = off;
    expect(estimate).toBe(true); expect(rest).toEqual(was);
    expect(tuningFor(null, 'cents', true).estimate).toBeUndefined();   // no recording to read: nothing to estimate from
  });
});
