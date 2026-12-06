// EVERY CANDIDATE FOR THE NOTATION DEFAULT RUNS ITS OWN ROUTE, END TO END: the stored choice (aligner-option.js
// loadAligner) -> the options the app hands the click route (clickOptionsFor, as score.js does for the review and the
// reader) -> clicksFromAlignment (scan-sync.js, as score-view.js paint calls it, `heard` included) -> the aligner itself.
// The lead flips DEFAULT_ALIGNER after the exam (~/data/sync-bench/wave3/exam/RULE.md); a candidate that silently fell
// back to the old estimate would ship 'old' under another name, so each one is asked whether its own aligner ran, with
// the options the bench measured it with (tools/free-bench.mjs: `--aligner jumps --opts '{"attack":true}'` hands
// `{ aligner: 'jumps', jumps: { attack: true } }`).
// Before this, 'jumps+attack' was not a known choice: loadAligner read it as 'old' and the route never left the estimate.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls = vi.hoisted(() => ({ jumps: [], hybrid: [], replace: null }));
vi.mock('../src/analysis/jump-path.js', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    jumpClicks: (args) => {
      calls.jumps.push(args.options);
      return calls.replace ? calls.replace(args) : real.jumpClicks(args);
    },
  };
});
vi.mock('../src/analysis/gap-path.js', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, hybridClicks: (args) => { calls.hybrid.push(args.options); return real.hybridClicks(args); } };
});

const { ALIGNERS, DEFAULT_ALIGNER, loadAligner, saveAligner, clickOptionsFor } = await import('../src/analysis/aligner-option.js');
const { clicksFromAlignment } = await import('../src/analysis/scan-sync.js');
const { notationVerdicts } = await import('../src/analysis/note-verdict.js');
const { alignScore } = await import('../src/analysis/align-score.js');

const RATE = 22050;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
function render(notes, end) {
  const out = new Float32Array(Math.ceil(end * RATE));
  for (const n of notes) {
    const a = Math.floor(n.start * RATE); const b = Math.min(out.length, Math.floor(n.end * RATE)); const f = hz(n.midi);
    for (let i = a; i < b; i++) {
      const t = (i - a) / RATE; const env = Math.min(1, t / 0.02) * Math.min(1, (n.end - i / RATE) / 0.03);
      let s = 0; for (let h = 1; h <= 8; h++) s += Math.sin(2 * Math.PI * f * h * (i / RATE)) / h;
      out[i] += 0.25 * env * s;
    }
  }
  return out;
}
const storage = (value) => { const m = new Map(value == null ? [] : [['aligner', value]]); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };

// twelve crotchets at 0.5 s a beat, beats 6-7 not played: the aligners have a gap to fill
const MIDIS = [60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65];
const SCORE = MIDIS.map((midi, k) => ({ id: `n${k}`, midi, onsetBeats: k, durBeats: 1, measure: 1 + Math.floor(k / 4) }));
const TAKE = MIDIS.map((midi, k) => ({ midi, cents: 0, start: 0.3 + k * 0.5, end: 0.3 + (k + 1) * 0.5 - 0.02 })).filter((_, k) => k !== 6 && k !== 7);
const SAMPLES = render(TAKE, 0.3 + 13 * 0.5);
// an audio/recording.js Recorder as far as clickOptionsFor reads one
const RECORDING = { duration: SAMPLES.length / RATE, sampleRate: RATE, extract: (from, to) => SAMPLES.subarray(Math.round(from * RATE), Math.round(to * RATE)) };

// the click route as score-view.js paint asks it: the options from the setting plus every heard sound under jumps
function notationRoute(choice) {
  const options = clickOptionsFor(RECORDING, loadAligner(storage(choice)));
  const attempts = alignScore(TAKE, SCORE).attempts;
  const heard = options?.aligner === 'jumps' ? { heard: [...TAKE].sort((a, b) => a.start - b.start) } : null;
  return { options, attempts, clicks: clicksFromAlignment(attempts, options ? { ...options, ...heard } : undefined) };
}

beforeEach(() => { calls.jumps.length = 0; calls.hybrid.length = 0; calls.replace = null; });

describe('the aligner setting: every candidate is a choice the app can make', () => {
  it('the default is one constant, a known candidate, and what a viewer who never chose gets', () => {
    expect(Object.keys(ALIGNERS)).toEqual(['old', 'hybrid', 'jumps', 'jumps+attack', 'jumps+attack+repeats']);
    expect(Object.keys(ALIGNERS)).toContain(DEFAULT_ALIGNER);
    expect(DEFAULT_ALIGNER).toBe('jumps+attack+repeats');
    expect(loadAligner(storage(null))).toBe(DEFAULT_ALIGNER);
    expect(loadAligner(storage('no such aligner'))).toBe(DEFAULT_ALIGNER);
    expect(loadAligner({ getItem: () => { throw new Error('blocked'); } })).toBe(DEFAULT_ALIGNER);
  });

  it('each candidate is stored and read back as itself', () => {
    for (const id of Object.keys(ALIGNERS)) {
      const s = storage(null);
      expect(saveAligner(id, s)).toBe(id);
      expect(loadAligner(s)).toBe(id);
    }
  });

  it("'jumps+attack' hands the route exactly the bench's options, and a copy each time", () => {
    const a = clickOptionsFor(RECORDING, 'jumps+attack');
    expect(a).toMatchObject({ aligner: 'jumps', jumps: { attack: true }, audio: { sampleRate: RATE } });
    expect(a.audio.samples.length).toBe(SAMPLES.length);
    a.jumps.attack = false;
    expect(clickOptionsFor(RECORDING, 'jumps+attack').jumps.attack).toBe(true);
    expect(clickOptionsFor(RECORDING, 'jumps').jumps).toBeUndefined();
    expect(clickOptionsFor(RECORDING, 'old')).toBeNull();
    expect(clickOptionsFor(null, 'jumps+attack')).toBeNull();
  });

  it("'jumps+attack+repeats' hands the route the attack and the repeated-note option (repeat-attack.js), as the bench does", () => {
    const a = clickOptionsFor(RECORDING, 'jumps+attack+repeats');
    expect(a).toMatchObject({ aligner: 'jumps', jumps: { attack: true, repeats: true } });
    expect(clickOptionsFor(RECORDING, 'jumps+attack').jumps.repeats).toBeUndefined();
  });
});

describe('the notation route, end to end, for each candidate', () => {
  it("'old': the estimate alone, no aligner over the audio", () => {
    const { options, clicks } = notationRoute('old');
    expect(options).toBeNull();
    expect(calls.jumps.length + calls.hybrid.length).toBe(0);
    expect([...clicks.values()].some((c) => 'times' in c)).toBe(false);
  });

  it("'hybrid': the gap path runs", () => {
    const { clicks } = notationRoute('hybrid');
    expect(calls.hybrid.length).toBe(1);
    expect(calls.jumps.length).toBe(0);
    expect(clicks.size).toBeGreaterThan(8);
  });

  for (const [choice, attack] of [['jumps', false], ['jumps+attack', true]]) {
    it(`'${choice}': the path with jumps runs, attack ${attack ? 'on' : 'off'}, and its clicks are the bench's`, () => {
      const { attempts, clicks } = notationRoute(choice);
      expect(calls.jumps.length).toBe(1);
      expect(!!calls.jumps[0]?.attack).toBe(attack);
      // the path's own answer (every playing in `times`): what fails if the route ever falls back to the estimate
      expect(clicks.size).toBeGreaterThan(8);
      expect([...clicks.values()].every((c) => Array.isArray(c.times))).toBe(true);
      // the same times as the options free-bench hands the aligner of that name
      const bench = clicksFromAlignment(attempts, {
        aligner: 'jumps', ...(attack ? { jumps: { attack: true } } : {}), audio: { samples: SAMPLES, sampleRate: RATE }, heard: [...TAKE],
      });
      expect([...clicks].map(([id, c]) => [id, c.start, c.times])).toEqual([...bench].map(([id, c]) => [id, c.start, c.times]));
    });
  }
});

describe("under 'jumps', a guess just before the sound the pairing gave its note plays into it", () => {
  // The browser check's octave (tools/tuning-display-check.mjs): the path put its guess 78 ms before the G5 played for a
  // printed G4, the press found no sound and the page had no '8ve'. The path's answer is replaced here so the case is exact.
  const notes = [60, 67, 64];
  const score = notes.map((midi, k) => ({ id: `m${k}`, midi, onsetBeats: k, durBeats: 1, measure: 1 }));
  const take = [{ midi: 60, start: 0.5, end: 1.0 }, { midi: 79, start: 1.1, end: 1.6 }, { midi: 64, start: 1.7, end: 2.2 }];
  const route = (guess) => {
    calls.replace = ({ notes: ns }) => ({ clicks: ns.map((_, i) => (i === 1 ? { start: guess, estimated: true, times: [guess] } : { start: take[i].start, estimated: false, times: [take[i].start] })), stats: {} });
    const attempts = alignScore(take, score).attempts;
    const clicks = clicksFromAlignment(attempts, { aligner: 'jumps', audio: { samples: new Float32Array(RATE * 3), sampleRate: RATE }, heard: take });
    return { clicks, verdicts: notationVerdicts({ attempts, clicks, heard: take }) };
  };

  it('78 ms before: the time stays, the press is told its sound, and the page says an octave', () => {
    const { clicks, verdicts } = route(1.022);
    expect(clicks.get('m1').start).toBe(1.022);
    expect(clicks.get('m1').toward).toBe(1.1);
    expect(verdicts.get('m1').kind).toBe('octave');
    expect(verdicts.get('m1').cents).toBeNull();
  });

  it('further before than half the frame: no sound, no verdict', () => {
    const { clicks, verdicts } = route(1.0);
    expect(clicks.get('m1').toward).toBeUndefined();
    expect(verdicts.get('m1').kind).toBe('none');
  });

  it('a guess inside its sound, and a heard press, are not touched', () => {
    const { clicks, verdicts } = route(1.2);
    expect(clicks.get('m1').toward).toBeUndefined();
    expect(verdicts.get('m1').kind).toBe('octave');
    expect(clicks.get('m0').toward).toBeUndefined();
  });
});

describe('the recording is read back once per take (code review 3: a copy on every paint)', () => {
  it('two paints of one take read it once; each gets its own options; a take that grew is read again', () => {
    let reads = 0;
    const rec = { ...RECORDING, extract: (a, b) => { reads += 1; return RECORDING.extract(a, b); } };
    const a = clickOptionsFor(rec, 'jumps+attack');
    const b = clickOptionsFor(rec, 'jumps+attack');
    expect(reads).toBe(1);
    expect(a).not.toBe(b);
    expect(a.jumps).not.toBe(b.jumps);
    expect(a.audio.samples).toBe(b.audio.samples);
    a.heard = [1]; expect(b.heard).toBeUndefined();
    expect(clickOptionsFor(rec, 'hybrid').audio.samples).toBe(a.audio.samples);
    expect(reads).toBe(1);
    rec.duration += 0.5;
    clickOptionsFor(rec, 'jumps');
    expect(reads).toBe(2);
    expect(clickOptionsFor(rec, 'old')).toBe(null);
  });
});

