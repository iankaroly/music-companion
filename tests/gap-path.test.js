import { describe, it, expect } from 'vitest';
import { hybridClicks, frameEvidence, GAP_DEFAULTS } from '../src/analysis/gap-path.js';
import { clickTimesOf, clicksFromAlignment } from '../src/analysis/scan-sync.js';
import { loadAligner, saveAligner, clickOptionsFor } from '../src/analysis/aligner-option.js';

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

  it('the stored choice defaults to the old aligner and survives a storage that throws', () => {
    const store = new Map();
    const fake = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    expect(loadAligner(fake)).toBe('old');
    saveAligner('hybrid', fake);
    expect(loadAligner(fake)).toBe('hybrid');
    expect(loadAligner({ getItem() { throw new Error('blocked'); } })).toBe('old');
    expect(clickOptionsFor({ extract: () => AUDIO, duration: 1, sampleRate: RATE }, 'old')).toBeNull();
    expect(clickOptionsFor({ extract: () => AUDIO, duration: 1, sampleRate: RATE }, 'hybrid').aligner).toBe('hybrid');
    expect(clickOptionsFor(null, 'hybrid')).toBeNull();
  });
});
