// THE CHECK'S TAKE UNDER THE AUDIO PATHS (tools/tuning-display-check.mjs, TUNING=cents, ALIGNERS=hybrid or jumps+attack): sixteen
// crotchets at 0.6 s, notes 11 and 12 clipped to 90 ms, note 13 played an octave up, 14 and 15 not played.
// TWO FAULTS. (1) The gap path's confirm (gap-path.js) read its 'before' frames 23-58 ms ahead of the stamp, inside 186 ms windows
// that already hold the note; after SILENCE the whitened spectrum reads the onset's own leading edge as the pitch, the rise fell
// under 0.4 and the anchor was refused: note 0 and note 12 (rise 0.28, 0.36) were re-solved 92 and 82 ms early, into the silence,
// so the 90 ms note 11 lost the tempo it is judged by and note 12 became a guess. confirmClear (30 dB of quiet before the stamp)
// reads 'before' clear of the note there. (2) A notation press the hybrid guessed just before the sound the pairing gave it named
// no sound (`toward`, as 'jumps' and scan-clicks.js 'reach' do): the octave 78 ms before its G5 had no verdict, no '8ve'.
import { describe, it, expect } from 'vitest';
import { alignScore } from '../src/analysis/align-score.js';
import { clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { notationVerdicts } from '../src/analysis/note-verdict.js';
import { synthRecording } from '../src/fixtures/take-fixture.js';
import { GAP_DEFAULTS } from '../src/analysis/gap-path.js';

const A4 = 442;
const MIDIS = [60, 64, 67, 69, 72, 69, 67, 64, 60, 67, 72, 76, 72, 67, 64, 60];
const SCORE = MIDIS.map((midi, k) => ({ id: `n${k}`, midi, onsetBeats: k, durBeats: 1, measure: 1 + Math.floor(k / 4) }));
const CENTS = [3, 14, -16, 2, 22, -11, 9, -3, 6, 0, -24, 12, 5, 18, 0, 0];

function take(clipped) {
  const played = [];
  MIDIS.forEach((m, i) => {
    if (i >= 14) return;
    const start = 0.8 + i * 0.6;
    let midi = m; let cents = CENTS[i];
    if (i === 5) midi += 1;
    if (i === 9) { midi += 1; cents = -40; }
    if (i === 13) midi += 12;
    played.push({ midi, cents, start, end: start + (clipped.includes(i) ? 0.09 : 0.58) });
  });
  const readings = [];
  for (const n of played) for (let t = n.start; t <= n.end; t += 0.0116) readings.push({ time: t, frequency: A4 * 2 ** ((n.midi + n.cents / 100 - 69) / 12), confidence: 0.95, rms: 0.05 });
  const rec = synthRecording(played, { sampleRate: 22050, decay: 0.5, a4: A4 });
  return { played, readings, rec, samples: rec.extract(0, rec.duration) };
}

function judged(t, hybrid) {
  const { attempts } = alignScore(t.played, SCORE);
  const clicks = clicksFromAlignment(attempts, { aligner: 'hybrid', audio: { samples: t.samples, sampleRate: t.rec.sampleRate }, ...(hybrid ? { hybrid } : {}) });
  const verdicts = notationVerdicts({ attempts, clicks, heard: t.played, readings: t.readings, a4: A4, tuning: { cents: true, audio: { recording: t.rec, sampleRate: t.rec.sampleRate } } });
  return { clicks, verdicts };
}

describe('hybrid: a note entering from silence keeps the time it was heard at (confirmClear)', () => {
  const t = take([11, 12]);
  const NEW = { confirmClear: 30 };
  it('every note heard at its printed pitch after silence keeps its own sound', () => {
    const { clicks } = judged(t, NEW);
    for (const k of [0, 1, 2, 3, 4, 6, 7, 8, 11, 12]) {
      expect(clicks.get(`n${k}`).estimated, `n${k}`).toBe(false);
      expect(Math.abs(clicks.get(`n${k}`).start - t.played[k].start), `n${k}`).toBeLessThan(1e-3);
    }
  });
  it('the 90 ms note is measured again (its tempo from the next note), the next 90 ms note is grey for its length, the octave says so', () => {
    const { verdicts } = judged(t, NEW);
    expect(['good', 'sharp', 'flat']).toContain(verdicts.get('n11').kind);
    expect(verdicts.get('n11').source).toBe('note-cents');
    expect(Math.abs(verdicts.get('n11').cents - 12)).toBeLessThan(3);
    expect(verdicts.get('n12').kind).toBe('grey');
    expect(verdicts.get('n12').why).toBe('too short to read');
    expect(verdicts.get('n13').kind).toBe('octave');
    expect(verdicts.get('n0').kind).toBe('good');
  });
  it('is the default: the app\'s hybrid, asked for nothing, keeps them (the browser check: 90 ms note coloured, next one grey for its length)', () => {
    expect(GAP_DEFAULTS.confirmClear).toBe(30);
    const { clicks, verdicts } = judged(t);
    expect(clicks.get('n12').estimated).toBe(false);
    expect(verdicts.get('n11').source).toBe('note-cents');
    expect(verdicts.get('n12').why).toBe('too short to read');
  });
  it('a note entering while another pitch sounds is confirmed as before (the rule reads only after silence)', () => {
    const legato = take([12]);
    const now = judged(legato, NEW).clicks; const before = judged(legato, { confirmClear: false }).clicks;
    for (const k of [1, 2, 3, 4, 6, 7, 8, 10, 11, 12]) {
      expect(now.get(`n${k}`).start, `n${k}`).toBe(before.get(`n${k}`).start);
      expect(now.get(`n${k}`).estimated, `n${k}`).toBe(before.get(`n${k}`).estimated);
    }
  });
});

describe('hybrid: a guess just before the sound the pairing gave it says which sound it plays into', () => {
  // the old confirm, which still refuses these anchors: the guesses the rule is about
  const t = take([11, 12]);
  const OLD = { confirmClear: false };
  it('the octave played 78 ms after its guessed press is an octave (8ve), not nothing', () => {
    const { clicks, verdicts } = judged(t, OLD);
    const c = clicks.get('n13');
    expect(c.estimated).toBe(true);
    expect(t.played[13].start - c.start).toBeGreaterThan(0.05);
    expect(c.toward).toBe(t.played[13].start);
    expect(verdicts.get('n13').kind).toBe('octave');
    expect(verdicts.get('n13').sound).toBe(t.played[13]);
  });
  it('a clean note re-solved into the silence before its own sound is that sound, unsure: grey, never coloured off its press', () => {
    const { clicks, verdicts } = judged(t, OLD);
    for (const k of [0, 12]) {
      const c = clicks.get(`n${k}`);
      expect(c.estimated, `n${k}`).toBe(true);
      expect(c.toward, `n${k}`).toBe(t.played[k].start);
      expect(verdicts.get(`n${k}`).kind, `n${k}`).toBe('grey');
      expect(verdicts.get(`n${k}`).sound, `n${k}`).toBe(t.played[k]);
    }
  });
  it('a guess further off than half a frame, or under the old route, names no sound', () => {
    const { attempts } = alignScore(t.played, SCORE);
    for (const c of clicksFromAlignment(attempts).values()) expect(c.toward).toBeUndefined();
    const { clicks } = judged(t, OLD);
    for (const c of clicks.values()) if (Number.isFinite(c.toward)) expect(c.toward - c.start).toBeLessThanOrEqual(0.093 + 1e-9);
  });
});
