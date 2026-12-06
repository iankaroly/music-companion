import { describe, it, expect } from 'vitest';
import { hybridClicks, frameEvidence, recordingTuning, GAP_DEFAULTS, GAP_PRESETS, bandHalf, medianBeat } from '../src/analysis/gap-path.js';
import { clickTimesOf, clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { loadAligner, saveAligner, clickOptionsFor, DEFAULT_ALIGNER } from '../src/analysis/aligner-option.js';

// A bowed-like tone: eight harmonics, a 20 ms attack, held until the next note starts.
const RATE = 22050;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

// notes: { midi, beat }, onset time from `clock(beat)`, each held to the next onset (legato, one voice)
function render(notes, clock, tail = 0.6) {
  const end = clock(notes[notes.length - 1].beat) + tail;
  const out = new Float32Array(Math.ceil(end * RATE));
  notes.forEach((n, k) => {
    const t0 = clock(n.beat);
    const t1 = k + 1 < notes.length ? clock(notes[k + 1].beat) : t0 + tail;
    const a = Math.floor(t0 * RATE);
    const b = Math.min(out.length, Math.floor(t1 * RATE));
    const f = hz(n.midi);
    for (let i = a; i < b; i++) {
      const t = (i - a) / RATE;
      // a 30 ms release before the next onset, as a real re-bow or tongued note has: it is what a repeated note shows
      const env = Math.min(1, t / 0.02) * Math.exp(-t * 0.8) * Math.min(1, (t1 - i / RATE) / 0.03);
      let s = 0;
      for (let h = 1; h <= 8; h++) s += Math.sin(2 * Math.PI * f * h * (i / RATE)) / h;
      out[i] += 0.25 * env * s;
    }
  });
  return out;
}

// a scale up and down with a repeated note and a changing tempo (a slowing down: beat -> seconds is not linear)
const MIDIS = [57, 59, 60, 62, 64, 66, 65, 67, 69, 67, 65, 64, 62, 60, 59, 57];
const NOTES = MIDIS.map((midi, k) => ({ midi, onsetBeats: k, durBeats: 1 }));
const clock = (beat) => 0.4 + beat * 0.4 * (1 + 0.06 * beat);
const TRUE = NOTES.map((n) => clock(n.onsetBeats));
const AUDIO = render(MIDIS.map((midi, k) => ({ midi, beat: k })), clock);
const ANCHORS = new Set([0, 4, 10, 15]);
// a clean synthetic attack rises more slowly across the frame than a real onset, so the confirmation is relaxed here;
// the shipped default is measured on real recordings only
const OPTS = { confirmRise: 0.1 };

// what the old estimate would hand over: truth at the anchors, a straight line on the beat axis between them
function baseline() {
  return NOTES.map((n, i) => {
    if (ANCHORS.has(i)) return { start: TRUE[i], estimated: false };
    const lo = [...ANCHORS].filter((a) => a < i).pop();
    const hi = [...ANCHORS].filter((a) => a > i)[0];
    const t = TRUE[lo] + ((n.onsetBeats - lo) / (hi - lo)) * (TRUE[hi] - TRUE[lo]);
    return { start: t, estimated: true };
  });
}

describe('hybrid score following (gap-path.js)', () => {
  it('keeps every confident note exactly as the baseline had it', () => {
    const base = baseline();
    const { clicks } = hybridClicks({ samples: AUDIO, sampleRate: RATE, notes: NOTES, baseline: base, options: OPTS });
    for (const a of ANCHORS) expect(clicks[a].start).toBe(base[a].start);
    for (const a of ANCHORS) expect(clicks[a].hybrid).toBe(false);
  });

  it('places the notes between anchors from the audio, better than the straight line did', () => {
    const base = baseline();
    const { clicks, stats } = hybridClicks({ samples: AUDIO, sampleRate: RATE, notes: NOTES, baseline: base, options: OPTS });
    const gap = NOTES.map((n, i) => i).filter((i) => !ANCHORS.has(i));
    const line = gap.map((i) => Math.abs(base[i].start - TRUE[i]));
    const mine = gap.map((i) => Math.abs(clicks[i].start - TRUE[i]));
    const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(stats.solved).toBeGreaterThan(0);
    expect(mean(mine)).toBeLessThan(mean(line) * 0.6);
    // stronger than "better": every note of the gaps within 60 ms of where the tone really began
    for (const i of gap) expect(mine[gap.indexOf(i)]).toBeLessThan(0.06);
  });

  it('a slipped run of the baseline (a whole gap one note late) is pulled back onto the notes it belongs to', () => {
    const base = baseline();
    // slip: notes 6..9 carry the times of notes 7..10 (what a pairing that slipped by one note does), still "kept"
    for (let i = 6; i <= 9; i++) base[i] = { start: TRUE[i + 1], estimated: false };
    const { clicks } = hybridClicks({ samples: AUDIO, sampleRate: RATE, notes: NOTES, baseline: base, options: OPTS });
    for (let i = 6; i <= 9; i++) expect(Math.abs(clicks[i].start - TRUE[i])).toBeLessThan(0.08);
  });

  it('reads no label: only the audio, the notes (pitch and beats) and the baseline', () => {
    const a = hybridClicks({ samples: AUDIO, sampleRate: RATE, notes: NOTES, baseline: baseline(), options: OPTS }).clicks.map((c) => c.start);
    const withExtra = NOTES.map((n) => ({ ...n, row: 99, start_time: 123, id: 7 }));
    const b = hybridClicks({ samples: AUDIO, sampleRate: RATE, notes: withExtra, baseline: baseline(), options: OPTS }).clicks.map((c) => c.start);
    expect(b).toEqual(a);
  });

  it('KNOWN WEAKNESS, measured: a note repeating the pitch of the anchor before it has no pitch change to start on', () => {
    // 64 64 with the first pinned: the second's evidence is the first's, so only the re-attack and the tempo prior place it.
    const midis = MIDIS.map((m, k) => (k === 5 ? 64 : m));
    const notes = midis.map((midi, k) => ({ midi, onsetBeats: k, durBeats: 1 }));
    const audio = render(midis.map((midi, k) => ({ midi, beat: k })), clock);
    const base = baseline();
    const off = hybridClicks({ samples: audio, sampleRate: RATE, notes, baseline: base, options: OPTS }).clicks[5].start;
    const on = hybridClicks({ samples: audio, sampleRate: RATE, notes, baseline: base, options: { ...OPTS, ownEvidence: true } }).clicks[5].start;
    // With the pinned note credited its own sound the repeat lands within 120 ms. By DEFAULT (what the real
    // recordings preferred, see ownEvidence in GAP_DEFAULTS) it was 340 ms early on this very fixture, so a repeated
    // note beside an anchor is NOT solved by default. Only the option's case is asserted: whoever fixes the default
    // should not have to break a test that asserts the failure.
    expect(Math.abs(on - TRUE[5])).toBeLessThan(0.12);
    expect(Number.isFinite(off)).toBe(true);
  });

  it('is silent on silence: no frame evidence, no moved note beyond the baseline line', () => {
    const quiet = new Float32Array(AUDIO.length);
    const base = baseline();
    const { clicks } = hybridClicks({ samples: quiet, sampleRate: RATE, notes: NOTES, baseline: base, options: OPTS });
    for (const a of ANCHORS) expect(clicks[a].start).toBe(base[a].start);
    expect(clicks.every((c) => Number.isFinite(c.start))).toBe(true);
  });

  it('frame evidence is per pitch of the score, and a sounding pitch beats a silent one', () => {
    const F = frameEvidence(AUDIO, RATE, [57, 62, 72]);
    const frameAtT = (t) => Math.round((t - F.frameSeconds / 2) / F.hop);
    // at the A3 of note 0 (just after it starts) A3 is on, C5 (72) is not part of the music
    const f = frameAtT(TRUE[0] + 0.15);
    expect(F.ev[0][f]).toBeGreaterThan(0.5);
    expect(F.ev[2][f]).toBeLessThan(0.3);
    expect(F.hop).toBeCloseTo(GAP_DEFAULTS.hopSeconds, 2);
  });
});

describe('the short frame and the tuning of the recording (preset: short)', () => {
  // a take that sits `cents` away from A440
  const tuned = (cents) => render(MIDIS.map((midi, k) => ({ midi: midi + cents / 100, beat: k })), clock);

  it('measures the tuning from the audio alone, and says 0 for silence and for noise', () => {
    const midis = [...new Set(MIDIS)];
    for (const cents of [-35, -12, 0, 12, 35]) expect(Math.abs(recordingTuning(tuned(cents), RATE, midis).cents - cents)).toBeLessThan(3);
    expect(recordingTuning(new Float32Array(RATE * 5), RATE, midis).cents).toBe(0);
    let x = 1;
    const noise = Float32Array.from({ length: RATE * 10 }, () => { x = (x * 16807) % 2147483647; return x / 1073741824 - 1; });
    expect(recordingTuning(noise, RATE, midis).cents).toBe(0);
    expect(recordingTuning(new Float32Array(10), RATE, midis).cents).toBe(0);
  });

  it('an accompaniment off the score, tuned otherwise and louder, does not vote on the tuning', () => {
    const line = [57, 60, 64]; const midis = line;
    const x = new Float32Array(RATE * 15);
    for (let i = 0; i < x.length; i++) {
      const t = i / RATE;
      x[i] = 0.1 * Math.sin(2 * Math.PI * hz(line[Math.floor(t * 2) % 3] + 0.2) * t);
      x[i] += 0.4 * Math.sin(2 * Math.PI * hz(78.6) * t); // 60 cents above a pitch the score does not have
    }
    expect(Math.abs(recordingTuning(x, RATE, midis).cents - 20)).toBeLessThan(3);
  });

  it('options null, and a key that is undefined, mean the default', () => {
    const plain = frameEvidence(AUDIO, RATE, [57, 60]);
    for (const o of [null, { a4: undefined }, { tuning: undefined }, { frameSeconds: undefined }]) {
      expect(frameEvidence(AUDIO, RATE, [57, 60], o).ev).toEqual(plain.ev);
    }
    const ask = (options) => hybridClicks({ samples: AUDIO, sampleRate: RATE, notes: NOTES, baseline: baseline(), options }).clicks;
    expect(ask(null)).toEqual(ask(undefined));
  });

  it('a take sharp of A440 is heard as the same take in tune would be', () => {
    const audio = tuned(40);
    const midis = [57, 59, 60, 62, 64, 65, 66, 67, 69];
    const one = (samples, o) => frameEvidence(samples, RATE, midis, o);
    const want = one(AUDIO, {}); const a = one(audio, {}); const b = one(audio, { tuning: 'recording' });
    expect(a.cents).toBe(0);
    expect(Math.abs(b.cents - 40)).toBeLessThan(3);
    // the same playing in tune is the reference: the tuned comb hears nearly that, the untuned one does not
    const off = (F) => F.ev.reduce((s, r, k) => s + r.reduce((q, v, f) => q + Math.abs(v - want.ev[k][f]), 0) / r.length, 0) / midis.length;
    expect(off(b)).toBeLessThan(0.5 * off(a));
    const f = 40;
    // and a player's own reference pitch reaches the comb too
    expect(frameEvidence(audio, RATE, [57], { a4: 440 * 2 ** (40 / 1200) }).ev[0][f]).toBeCloseTo(frameEvidence(audio, RATE, [57], { tuning: 40 }).ev[0][f], 6);
  });

  // E1 to G#1, with no partial above the third: the bottom of a double bass
  it('tells neighbouring low semitones apart, which the short frame alone does not', () => {
    const base = 28; const steps = Array.from({ length: 32 }, (_, k) => (k * 3) % 5);
    const x = new Float32Array(RATE * 16);
    steps.forEach((d, k) => {
      for (let i = Math.floor(k * 0.5 * RATE); i < (k + 1) * 0.5 * RATE; i++) {
        const t = i / RATE - k * 0.5;
        for (let h = 1; h <= 3; h++) x[i] += (0.1 * Math.sin(2 * Math.PI * hz(base + d) * h * t + h) * Math.min(1, t / 0.005) * Math.exp(-t)) / h;
      }
    });
    let seed = 1; // a little noise, as a room has
    for (let i = 0; i < x.length; i++) { seed = (seed * 16807) % 2147483647; x[i] += 0.002 * (seed / 1073741824 - 1); }
    const right = (o) => {
      const F = frameEvidence(x, RATE, [0, 1, 2, 3, 4].map((d) => base + d), o);
      return steps.filter((d, k) => F.top1row[Math.round((k * 0.5 + 0.25 - F.frameSeconds / 2) / F.hop)] === d).length;
    };
    expect(right({ preset: 'short', lowFrameSeconds: 0 })).toBeLessThan(26);
    expect(right({ preset: 'short' })).toBeGreaterThanOrEqual(29);
    expect(right({ preset: 'short' })).toBeGreaterThanOrEqual(right({}) - 1); // what the 186 ms frame gets
  });

  it('gives a pitch from 130 Hz up the same evidence with and without the long frame for the low ones', () => {
    const one = (o) => frameEvidence(AUDIO, RATE, [40, 57, 60], { frameSeconds: 0.093, ...o });
    const a = one({}); const b = one({ lowFrameSeconds: 0.186 });
    expect(b.ev[1]).toEqual(a.ev[1]);
    expect(b.ev[2]).toEqual(a.ev[2]);
    expect(b.flux).toEqual(a.flux);
    expect(b.ev[0]).not.toEqual(a.ev[0]);
    expect(b.frames).toBe(a.frames);
  });

  // 14 notes a second between the two anchors: each note is shorter than half the 186 ms frame
  it('places a run of 70 ms notes the long frame smears, and is off unless asked for', () => {
    const run = [57, 59, 60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62, 60, 59, 57, 60, 64, 67, 72, 67];
    const at = (k) => 0.5 + k * 0.07;
    const audio = render(run.map((midi, k) => ({ midi, beat: k })), at);
    // the beats are wrong on purpose (the player ignores the written lengths): 1, 2, 1, 3, ...
    const beats = []; let b = 0; for (let k = 0; k < run.length; k++) { beats.push(b); b += 1 + (k % 3); }
    const notes = run.map((midi, k) => ({ midi, onsetBeats: beats[k], durBeats: 1 }));
    const last = run.length - 1;
    const base = notes.map((n, k) => (k === 0 || k === last ? { start: at(k), estimated: false } : { start: at(0) + (beats[k] / beats[last]) * (at(last) - at(0)), estimated: true }));
    const off = hybridClicks({ samples: audio, sampleRate: RATE, notes, baseline: base, options: { confirm: false } }).clicks;
    const same = hybridClicks({ samples: audio, sampleRate: RATE, notes, baseline: base, options: { confirm: false, preset: 'none' } }).clicks;
    const on = hybridClicks({ samples: audio, sampleRate: RATE, notes, baseline: base, options: { confirm: false, preset: 'short' } }).clicks;
    const wrong = (clicks) => clicks.filter((c, k) => Math.abs(c.start - at(k)) > 0.035).length;
    expect(same).toEqual(off);
    expect(wrong(on)).toBeLessThan(wrong(off));
    expect(wrong(on)).toBeLessThanOrEqual(4);
  });

  it('what the preset changes is written in one place and an explicit number still wins', () => {
    expect(GAP_PRESETS.short).toEqual({ frameSeconds: 0.093, lowFrameSeconds: 0.186, confirmRise: 0.5, tuning: 'recording' });
    expect(frameEvidence(AUDIO, RATE, [57], { preset: 'short' }).frameSeconds).toBeCloseTo(0.093, 3);
    expect(frameEvidence(AUDIO, RATE, [57], { preset: 'short', frameSeconds: 0.186 }).frameSeconds).toBeCloseTo(0.186, 3);
    expect(GAP_DEFAULTS.frameSeconds).toBe(0.186);
    expect(GAP_DEFAULTS.tuning).toBe(0);
  });
});

describe('the option, in scan-sync.js and the app', () => {
  const heads = NOTES.map((n, i) => ({ page: 0, x: i, y: 0, midi: n.midi }));
  const positions = NOTES.map((n) => n.onsetBeats);
  // eight of the sixteen notes heard: enough for the old estimate to fit a line at all
  const HEARD = new Set([0, 2, 4, 6, 8, 10, 12, 15]);
  const bridge = {
    timesOf: (h) => { const i = heads.indexOf(h); return HEARD.has(i) ? [{ start: TRUE[i], end: TRUE[i] + 0.3, verdict: 'match' }] : []; },
    timeOf: (h) => { const i = heads.indexOf(h); return HEARD.has(i) ? { start: TRUE[i], end: TRUE[i] + 0.3 } : null; },
  };

  it('is OFF unless asked for: the default answer is the old estimate, byte for byte', () => {
    const plain = clickTimesOf({ bridge, heads, positions });
    const asked = clickTimesOf({ bridge, heads, positions, options: { audio: { samples: AUDIO, sampleRate: RATE }, notes: NOTES, hybrid: OPTS } });
    expect(asked).toEqual(plain);
  });

  it("aligner 'hybrid' keeps the shape (one { start, estimated } per head) and improves a bent tempo", () => {
    const plain = clickTimesOf({ bridge, heads, positions });
    const hybrid = clickTimesOf({ bridge, heads, positions, options: { aligner: 'hybrid', audio: { samples: AUDIO, sampleRate: RATE }, notes: NOTES, hybrid: OPTS } });
    expect(hybrid.length).toBe(plain.length);
    for (const c of hybrid) expect(typeof c.estimated).toBe('boolean');
    const err = (cl) => NOTES.map((n, i) => Math.abs(cl[i].start - TRUE[i])).reduce((a, b) => a + b, 0);
    expect(err(hybrid)).toBeLessThan(err(plain));
  });

  it('clicksFromAlignment takes the same option and returns a Map by score note id', () => {
    const attempts = NOTES.map((n, i) => ({
      scoreNoteId: `n${i}`, pass: 0, score: { ...n }, verdict: 'match',
      played: [0, 2, 4, 6, 8, 10, 12, 15].includes(i) ? { start: TRUE[i], end: TRUE[i] + 0.3 } : null,
    }));
    const plain = clicksFromAlignment(attempts);
    const hybrid = clicksFromAlignment(attempts, { aligner: 'hybrid', audio: { samples: AUDIO, sampleRate: RATE }, hybrid: OPTS });
    expect([...hybrid.keys()]).toEqual([...plain.keys()]);
    const err = (m) => [...m.entries()].reduce((a, [id, c]) => a + Math.abs(c.start - TRUE[Number(id.slice(1))]), 0);
    expect(err(hybrid)).toBeLessThan(err(plain));
  });

  it('the stored choice defaults to the notation default, a stored old still wins, and it survives a storage that throws', () => {
    const store = new Map();
    const fake = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    expect(loadAligner(fake)).toBe(DEFAULT_ALIGNER);
    saveAligner('hybrid', fake);
    expect(loadAligner(fake)).toBe('hybrid');
    saveAligner('old', fake);
    expect(loadAligner(fake)).toBe('old');
    expect(loadAligner({ getItem() { throw new Error('blocked'); } })).toBe(DEFAULT_ALIGNER);
    expect(clickOptionsFor({ extract: () => AUDIO, duration: 1, sampleRate: RATE }, 'old')).toBeNull();
    expect(clickOptionsFor({ extract: () => AUDIO, duration: 1, sampleRate: RATE }, 'hybrid').aligner).toBe('hybrid');
    expect(clickOptionsFor(null, 'hybrid')).toBeNull();
  });
});

// TEMPO TRACK (option `bandBeats`): a slow take drifts further from the line between two pins than a flat 3 s allows.
describe('a slow take keeps its room (gap-path.js, option bandBeats)', () => {
  // 17 notes, pins at the first and last: the first half at 0.8 s a beat, the second at 2 s, so the middle of the gap lies
  // 4.8 s before where the straight line puts it (the line: 1.4 s a beat)
  const midis = [57, 59, 60, 62, 64, 66, 67, 69, 71, 69, 67, 66, 64, 62, 60, 59, 57];
  const notes = midis.map((midi, k) => ({ midi, onsetBeats: k, durBeats: 1 }));
  const slow = (b) => 0.4 + (b <= 8 ? b * 0.8 : 6.4 + (b - 8) * 2.0);
  const truth = notes.map((n) => slow(n.onsetBeats));
  const audio = render(midis.map((midi, k) => ({ midi, beat: k })), slow, 1.5);
  const base = notes.map((n, i) => (i === 0 || i === 16
    ? { start: truth[i], estimated: false }
    : { start: truth[0] + (i / 16) * (truth[16] - truth[0]), estimated: true }));
  const worst = (clicks) => Math.max(...notes.map((n, i) => Math.abs((clicks[i].start ?? 1e9) - truth[i])).slice(1, 16));

  it('finds the middle of a long slow gap with bandBeats, and cannot without it', () => {
    const off = hybridClicks({ samples: audio, sampleRate: RATE, notes, baseline: base, options: { ...OPTS, edges: false } });
    const on = hybridClicks({ samples: audio, sampleRate: RATE, notes, baseline: base, options: { ...OPTS, edges: false, bandBeats: 4 } });
    expect(worst(off.clicks)).toBeGreaterThan(1);
    expect(on.stats.takeBeat).toBeCloseTo(1.4, 6);
    expect(worst(on.clicks)).toBeLessThan(0.1);
  });

  it('is off by default, and never narrower than the flat cap', () => {
    expect(GAP_DEFAULTS.bandBeats).toBe(null);
    const o = { ...GAP_DEFAULTS };
    expect(bandHalf(o, 40)).toBe(3);
    expect(bandHalf({ ...o, bandBeats: 4, takeBeat: 0.5 }, 40)).toBe(3); // 4 fast beats are 2 s: the flat 3 s stays
    expect(bandHalf({ ...o, bandBeats: 4, takeBeat: 1.5 }, 40)).toBe(6);
    expect(bandHalf({ ...o, bandBeats: 4, takeBeat: 1.5 }, 2)).toBe(0.6); // a short gap is not widened
    expect(medianBeat([0, 1, 3, 4], [0, 2, 4, 6])).toBe(0.5);
  });
});
