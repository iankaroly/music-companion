// The two tuning rules behind the `tuning` option (analysis/tuning-option.js, note-verdict.js): the second opinion
// (noteCents on a note the gate refuses only for being short, or for being heard shorter than written) and A2 (a guessed press
// that plays into a sound of the printed pitch is judged). Each case fails without its rule.
import { describe, it, expect } from 'vitest';
import { judgeNote, notationVerdicts, stretchOf, CENTS } from '../src/analysis/note-verdict.js';
import { clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { alignScore } from '../src/analysis/align-score.js';
import { TUNINGS, DEFAULT_TUNING, loadTuning, saveTuning, tuningFor } from '../src/analysis/tuning-option.js';

const RATE = 22050;
const hz = (m, c = 0) => 440 * 2 ** ((m - 69 + c / 100) / 12);
const COLOURED = ['good', 'sharp', 'flat'];
const clean = { iqr: 8, second: 0, over: 0 };
const note = (midi, cents, start, end, extra = {}) => ({ midi, cents, start, end, ...extra });
const sure = (sound) => ({ sound, sure: true });
const answers = (c = 11, plusMinus = 3) => (route) => ({ cents: c, plusMinus, route });

describe('judgeNote: which refusals may ask for a second opinion', () => {
  // A4: the floor is 50 periods = 114 ms; this sound is 90 ms
  const short = (over = {}) => ({ printed: 69, press: sure(note(69, 4, 1, 1.09)), feature: clean, stretch: 1, measure: answers(), ...over });
  it('too short and nothing else wrong: the new reading colours it, and says where it came from', () => {
    const v = judgeNote(short());
    expect(v.kind).toBe('sharp'); expect(v.cents).toBe(11); expect(v.source).toBe('note-cents');
    expect(judgeNote(short({ measure: null })).why).toBe('too short to read');
  });
  it('too short AND chord / second voice / unsteady / not alone: stays grey, the second opinion is never asked', () => {
    let asked = 0; const measure = (r) => { asked += 1; return answers()(r); };
    for (const over of [{ press: sure(note(69, 4, 1, 1.09, { chord: true })) }, { feature: { ...clean, second: 0.5 } }, { feature: { ...clean, over: 0.5 } },
      { feature: { ...clean, iqr: 60 } }, { feature: null }]) {
      expect(judgeNote(short({ ...over, measure })).kind).toBe('grey');
    }
    expect(asked).toBe(0);
  });
  it('too short and written much longer or shorter than heard: the rhythm route (heard shorter only)', () => {
    expect(judgeNote(short({ stretch: 0.5 })).source).toBe('note-cents');
    expect(judgeNote(short({ stretch: 2 })).kind).toBe('grey');
    expect(judgeNote(short({ stretch: null })).kind).toBe('grey');
  });
  // a long sound (1 s)
  const long = (over = {}) => ({ printed: 69, press: sure(note(69, 4, 1, 2)), feature: clean, stretch: 0.5, measure: answers(), ...over });
  it('heard SHORTER than written, long enough, alone and steady: measured again', () => {
    const asked = []; const v = judgeNote(long({ measure: (r) => { asked.push(r); return answers()(r); } }));
    expect(v.kind).toBe('sharp'); expect(asked).toEqual(['rhythm']);
  });
  it('heard LONGER than written, unsteady, or without a measure: grey as today', () => {
    expect(judgeNote(long({ stretch: 1.6 })).why).toBe('heard longer or shorter than written');
    expect(judgeNote(long({ feature: { ...clean, iqr: 55 } })).why).toBe('its pitch was not steady enough to read');
    expect(judgeNote(long({ measure: null })).why).toBe('heard longer or shorter than written');
    expect(judgeNote(long({ measure: () => null })).kind).toBe('grey');
  });
  it('a note today judges keeps today\'s verdict whatever the second opinion says', () => {
    const v = judgeNote(long({ stretch: 1, measure: () => { throw new Error('asked'); } }));
    expect(v.kind).toBe('good'); expect(v.cents).toBe(4); expect(v.source).toBeUndefined();
  });
});

// --- on a page, with real audio ---------------------------------------------------------------------------------------

function tone(notes, end) {
  const out = new Float32Array(Math.ceil(end * RATE));
  for (const n of notes) {
    const a = Math.floor(n.start * RATE); const b = Math.min(out.length, Math.floor(n.end * RATE)); const f = hz(n.midi, n.cents);
    for (let i = a; i < b; i++) {
      const t = (i - a) / RATE; const env = Math.min(1, t / 0.004) * Math.min(1, (n.end - i / RATE) / 0.004);
      let s = 0; for (let h = 1; h <= 6; h++) s += Math.sin(2 * Math.PI * f * h * (i / RATE)) / h;
      out[i] += 0.25 * env * s;
    }
  }
  return out;
}
const readingsOf = (notes) => notes.flatMap((n) => { const r = []; for (let t = n.start; t <= n.end; t += 0.01) r.push({ time: t, frequency: hz(n.midi, n.cents), confidence: 0.95, rms: 0.1 }); return r; });
// a trill of A4 / B4 every `gap` s, each heard `heard` s long, 14 cents sharp: score beats one per note
function trill(gap, heard, n = 10) {
  const take = Array.from({ length: n }, (_, k) => note(k % 2 ? 71 : 69, 14, 0.3 + k * gap, 0.3 + k * gap + heard));
  const score = take.map((s, k) => ({ id: `n${k}`, midi: s.midi, onsetBeats: k, durBeats: 1, measure: 1 }));
  const attempts = alignScore(take, score).attempts;
  return { take, attempts, clicks: clicksFromAlignment(attempts), readings: readingsOf(take), audio: { samples: tone(take, 0.3 + n * gap + 0.3), sampleRate: RATE } };
}

describe('notationVerdicts with the second opinion (real audio)', () => {
  it('90 ms notes at a 100 ms pace: grey today, coloured and right (14 c) with the second opinion', () => {
    const t = trill(0.1, 0.09);
    const today = notationVerdicts({ attempts: t.attempts, clicks: t.clicks, heard: t.take, readings: t.readings });
    expect(COLOURED.filter((k) => [...today.values()].some((v) => v.kind === k))).toEqual([]);
    const v = notationVerdicts({ attempts: t.attempts, clicks: t.clicks, heard: t.take, readings: t.readings, tuning: { cents: true, audio: t.audio } });
    const coloured = [...v.values()].filter((x) => COLOURED.includes(x.kind));
    expect(coloured.length).toBeGreaterThanOrEqual(5);
    for (const x of coloured) { expect(x.source).toBe('note-cents'); expect(Math.abs(x.cents - 14)).toBeLessThan(2); expect(x.plusMinus).toBeLessThanOrEqual(CENTS.limit); }
  });
  it('without audio (or with the choice off) the second opinion is not asked', () => {
    const t = trill(0.1, 0.09);
    for (const tuning of [{ cents: true, audio: null }, { cents: false, audio: t.audio }, { a2: true }]) {
      const v = notationVerdicts({ attempts: t.attempts, clicks: t.clicks, heard: t.take, readings: t.readings, tuning });
      expect([...v.values()].some((x) => x.source === 'note-cents')).toBe(false);
    }
  });
  it('notes heard half as long as written (0.2 s of 0.5 s), alone: measured again; the plain page leaves them grey', () => {
    const t = trill(0.5, 0.2);
    const base = notationVerdicts({ attempts: t.attempts, clicks: t.clicks, heard: t.take, readings: t.readings });
    expect([...base.values()].every((x) => x.kind === 'grey')).toBe(true);
    const v = notationVerdicts({ attempts: t.attempts, clicks: t.clicks, heard: t.take, readings: t.readings, tuning: { cents: true, audio: t.audio } });
    const coloured = [...v.values()].filter((x) => COLOURED.includes(x.kind));
    expect(coloured.length).toBeGreaterThanOrEqual(5);
    for (const x of coloured) expect(Math.abs(x.cents - 14)).toBeLessThan(2);
  });
});

describe('A2: a guessed press that plays into a sound of the printed pitch', () => {
  const BEAT = 0.5; const MIDIS = [60, 62, 64, 65, 67, 69, 64, 65];
  const take = MIDIS.map((midi, k) => note(midi, 8, 0.3 + k * BEAT, 0.3 + (k + 1) * BEAT - 0.02));
  const score = MIDIS.map((midi, k) => ({ id: `n${k}`, midi, onsetBeats: k, durBeats: 1, measure: 1 }));
  const attempts = alignScore(take, score).attempts;
  const readings = readingsOf(take);
  const guessed = () => { const c = clicksFromAlignment(attempts); c.set('n3', { start: take[3].start + 0.1, estimated: true }); return c; };
  it('grey "a guess" today, judged on its own sound with A2', () => {
    const off = notationVerdicts({ attempts, clicks: guessed(), heard: take, readings });
    expect(off.get('n3').kind).toBe('grey'); expect(off.get('n3').why).toBe('its place in the recording is a guess');
    const on = notationVerdicts({ attempts, clicks: guessed(), heard: take, readings, tuning: { a2: true } });
    expect(on.get('n3').kind).toBe('sharp'); expect(Math.round(on.get('n3').cents)).toBe(8);
    expect(on.get('n3').sound).toBe(take[3]);
    // the others are as they were
    for (const id of ['n0', 'n1', 'n2', 'n4', 'n5']) expect(on.get(id).kind).toBe(off.get(id).kind);
  });
  it('a guessed press inside a sound of ANOTHER pitch is still the wrong note, never judged', () => {
    const c = clicksFromAlignment(attempts); c.set('n3', { start: take[4].start + 0.1, estimated: true });
    const on = notationVerdicts({ attempts, clicks: c, heard: take, readings, tuning: { a2: true } });
    expect(COLOURED.includes(on.get('n3').kind)).toBe(false);
  });
  it('the guessed note\'s length comes from its own sound, and it never sets the tempo of the others', () => {
    const rows = [0, 1, 2].map((k) => ({ beats: k, pair: k === 1 ? null : { start: k * 0.5, dur: 480, verdict: 'match' }, own: { start: k * 0.5, dur: 480, verdict: 'match' } }));
    const s = stretchOf(rows);
    expect(s[1]).toBeCloseTo(0.96, 2);
    expect(s[0]).toBeCloseTo(0.96, 2);
    expect(stretchOf(rows.map((r) => ({ ...r, own: undefined })))[1]).toBeNull();
  });
});

describe('the stored choice', () => {
  const store = (v) => ({ getItem: () => v, setItem: () => {} });
  it('knows its six choices, falls back to the default for anything else, and survives a blocked store', () => {
    for (const id of Object.keys(TUNINGS)) { expect(loadTuning(store(id))).toBe(id); }
    expect(Object.keys(TUNINGS).sort()).toEqual(['a2', 'cents', 'cents+a2', 'cents+near', 'cents+near2', 'today']);
    expect(loadTuning(store(null))).toBe(DEFAULT_TUNING);
    expect(loadTuning(store('an older choice'))).toBe(DEFAULT_TUNING);
    expect(loadTuning({ getItem: () => { throw new Error('blocked'); } })).toBe(DEFAULT_TUNING);
    let kept; expect(saveTuning('cents', { setItem: (k, v) => { kept = v; } })).toBe('cents'); expect(kept).toBe('cents');
    expect(saveTuning('nonsense', store(null))).toBe(DEFAULT_TUNING);
  });
  it("the default is 'cents+near2' (2026-12-07); a stored older choice keeps its own meaning", () => {
    expect(DEFAULT_TUNING).toBe('cents+near2');
    expect(loadTuning(store(null))).toBe('cents+near2');
    expect(loadTuning(store('cents'))).toBe('cents');
    expect(loadTuning(store('cents+near'))).toBe('cents+near');
    expect(tuningFor({ duration: 1, sampleRate: RATE, extract: () => new Float32Array(10) }, 'cents').near).toBeUndefined();
    expect(loadTuning(store('today'))).toBe('today');
    expect(loadTuning(store('cents+a2'))).toBe('cents+a2');
  });
  it('tuningFor: null for today; audio read back only where notes are measured again', () => {
    const recording = { duration: 1, sampleRate: RATE, extract: () => new Float32Array(100).fill(0.1) };
    expect(tuningFor(recording, 'today')).toBeNull();
    expect(tuningFor(recording, 'a2')).toEqual({ a2: true, cents: false, audio: null });
    const t = tuningFor(recording, 'cents+a2');
    expect(t.a2).toBe(true); expect(t.cents).toBe(true); expect(t.audio.sampleRate).toBe(RATE);
    expect(tuningFor({ duration: 1 }, 'cents').cents).toBe(false);
  });
});

describe('a note read from its own window of the recording', () => {
  it('gives the verdicts of the whole-take read (real audio)', () => {
    const t = trill(0.1, 0.09);
    const rec = { duration: 0.3 + 10 * 0.1 + 0.3, sampleRate: RATE, extract: (a, b) => t.audio.samples.slice(Math.max(0, Math.floor(a * RATE)), Math.ceil(b * RATE)) };
    const whole = notationVerdicts({ attempts: t.attempts, clicks: t.clicks, heard: t.take, readings: t.readings, tuning: { cents: true, audio: t.audio } });
    const window = notationVerdicts({ attempts: t.attempts, clicks: t.clicks, heard: t.take, readings: t.readings, tuning: { cents: true, audio: { recording: rec, sampleRate: RATE } } });
    let compared = 0;
    for (const [id, w] of whole) {
      expect(window.get(id).kind).toBe(w.kind);
      if (Number.isFinite(w.cents)) { expect(Math.abs(window.get(id).cents - w.cents)).toBeLessThan(0.5); compared += 1; }
    }
    expect(compared).toBeGreaterThanOrEqual(5);
  });
});
