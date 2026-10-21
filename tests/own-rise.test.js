import { describe, it, expect } from 'vitest';
import { Analyzer } from '../src/audio/analyzer.js';
import { NoteSegmenter } from '../src/analysis/notes.js';
import { SampleHistory, ownPitchRise, broadbandRise } from '../src/audio/own-rise.js';
import { yin } from '../src/audio/yin.js';

// A bowed note has no step in loudness, and the note before it is still ringing,
// so the pitch tracker believes the new note a long time after it began (on real
// cello, 117-233 ms in the slow movements). The note's own pitch can be read
// from the audio instead. These run the real Analyzer into the real
// NoteSegmenter on synthesised audio.
const SR = 44100;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

function hear(samples, options) {
  const analyzer = new Analyzer(SR, { windowSize: 4096, hopSize: 512, dual: true });
  const segmenter = new NoteSegmenter(options);
  const notes = [];
  for (let at = 0; at < samples.length; at += 512) {
    for (const reading of analyzer.push(samples.subarray(at, Math.min(samples.length, at + 512)))) {
      notes.push(...segmenter.push(reading));
    }
  }
  notes.push(...segmenter.flush());
  return notes;
}

const tone = (p) => Math.sin(p) + 0.8 * Math.sin(2 * p) + 0.6 * Math.sin(3 * p) + 0.4 * Math.sin(4 * p);

// Note A, then note B whose loudness comes in over `rise` seconds (a bowed
// note: no step) while A fades over `ring` seconds at `ringLevel`.
function bowed({ a = 50, b = 57, switchAt = 1.0, rise = 0.15, ring = 0.3, ringLevel = 0.3 }) {
  const out = new Float32Array(Math.round(SR * 2.2));
  let pa = 0; let pb = 0;
  for (let k = 0; k < out.length; k++) {
    const t = k / SR;
    pa += (2 * Math.PI * hz(a)) / SR;
    pb += (2 * Math.PI * hz(b)) / SR;
    const ea = t < 0.3 ? 0 : t < switchAt ? Math.min(1, (t - 0.3) / 0.02) : Math.max(0, 1 - (t - switchAt) / ring) * ringLevel;
    const eb = t < switchAt ? 0 : Math.min(1, (t - switchAt) / rise) ** 2;
    out[k] = 0.3 * (ea * tone(pa) + eb * tone(pb));
  }
  return out;
}

describe('a soft-attack note over the ring of the one before it', () => {
  const audio = bowed({});
  const on = hear(audio, {});
  const off = hear(audio, { ownRise: false });
  const bOn = on.find((n) => n.midi === 57);
  const bOff = off.find((n) => n.midi === 57);

  it('is heard, on the right pitch, either way', () => {
    expect(bOn).toBeTruthy();
    expect(bOff).toBeTruthy();
  });

  it('is stamped nearer to where it began than the first believed frame', () => {
    // WEAKENED ON PURPOSE when the YIN sub-harmonic repair (yin.js step 4b) was combined with
    // this lookback: on this ONE synthetic fixture the repair already lets the tracker believe
    // the note at 1.107 s (it was 1.126 s), the lookback then finds no earlier foot, and both
    // stamp 1.107 (alone, the lookback gave 1.096, a 30 ms gain). The lookback is NOT dead:
    // on the real recordings it still adds CLICK@100 59.9 -> 63.5 design, held-out 60.4 -> 65.3
    // (node tools/click-accuracy.mjs --ownrise off, vs default). So here: never later than the
    // first believed frame, and within 0.12 s of where the note's energy truly began (1.0 s).
    expect(bOn.start).toBeLessThanOrEqual(bOff.start);
    expect(bOn.start).toBeLessThan(1.12);
  });

  it('is never stamped before it began, and never behind the note before it', () => {
    expect(bOn.start).toBeGreaterThan(1.0 - 0.03);
    const aOn = on.find((n) => n.midi === 50);
    expect(bOn.start).toBeGreaterThanOrEqual(aOn.end);
  });

  it('is off with { ownRise: false }, which is the old behaviour', () => {
    expect(bOff.start).toBeGreaterThan(1.0);
  });
});

describe('ownPitchRise', () => {
  it('finds no rise where the pitch was already sounding at the same level', () => {
    // one steady tone: no floor, so nothing to back-date to
    const h = new SampleHistory(SR);
    const x = new Float32Array(SR);
    for (let k = 0; k < x.length; k++) x[k] = 0.3 * Math.sin((2 * Math.PI * 220 * k) / SR);
    h.write(x);
    expect(ownPitchRise(h, SR, 220, SR - 100, 0)).toBeNull();
  });

  it('finds the foot of a rise out of silence', () => {
    const h = new SampleHistory(SR);
    const x = new Float32Array(SR);
    for (let k = 0; k < x.length; k++) {
      const t = k / SR;
      x[k] = t < 0.5 ? 0 : 0.3 * Math.min(1, (t - 0.5) / 0.1) * Math.sin((2 * Math.PI * 220 * k) / SR);
    }
    h.write(x);
    const at = ownPitchRise(h, SR, 220, Math.round(0.75 * SR), 0) / SR;
    expect(at).toBeGreaterThan(0.5);
    expect(at).toBeLessThan(0.54);
  });

  it('returns null when the history does not hold the span asked for', () => {
    const h = new SampleHistory(1000);
    h.write(new Float32Array(500));
    expect(ownPitchRise(h, SR, 220, 400, 0)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// THE LOOKBACK MUST MATTER IN AT LEAST ONE FIXTURE. The b=57 case above is the honest
// "the YIN repair already covers it" case, so on its own it passes with the lookback
// switched off (it was relaxed for exactly that reason). This pair is a whole tone up
// from a note that is still ringing AT FULL LEVEL: the tracker stays on the old pitch,
// and only the note's own energy says where it began. broadRise is off here, so this is
// the own-pitch cue and nothing else.
describe.each([0.3, 0.6])('a whole tone up out of a note ringing at full level (ring %s s)', (ring) => {
  const audio = bowed({ a: 50, b: 52, rise: 0.1, ring, ringLevel: 1.0 });
  const on = hear(audio, { broadRise: false });
  const off = hear(audio, { ownRise: false });
  const bOn = on.find((n) => n.midi === 52);
  const bOff = off.find((n) => n.midi === 52);

  it('is heard either way', () => {
    expect(bOn).toBeTruthy();
    expect(bOff).toBeTruthy();
  });

  it('is stamped at least 20 ms nearer to where it began than without the lookback', () => {
    expect(bOn.start).toBeLessThanOrEqual(bOff.start - 0.02);
  });

  it('is not stamped before its sound began', () => {
    expect(bOn.start).toBeGreaterThan(0.97);
  });
}, 60000);

// ---------------------------------------------------------------------------
// THE PITCH-FREE CUE. A burst of broadband noise at the start of a note (hair biting the
// string) is there whatever pitch is ringing, so a bowed note whose tone rises slowly out
// of the previous one's ring is still dated by it. White noise from a fixed-seed generator.
function noisy({ burstAt = 1.0, aEnd = 0.95, burst = 0.1, floor = 0.002, rise = 0.003, toneRise = 0.15, a = 50, b = 57 }) {
  const out = new Float32Array(Math.round(SR * 2.2));
  let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
  let pa = 0; let pb = 0;
  for (let k = 0; k < out.length; k++) {
    const t = k / SR;
    pa += (2 * Math.PI * hz(a)) / SR;
    pb += (2 * Math.PI * hz(b)) / SR;
    const ea = t < 0.3 ? 0 : t < aEnd ? Math.min(1, (t - 0.3) / 0.02) : Math.max(0, 1 - (t - aEnd) / 0.01);
    const eb = t < burstAt ? 0 : Math.min(1, (t - burstAt) / toneRise) ** 2;
    // the burst rises in a few ms and dies away in about 50 ms, as bow noise does
    const nb = t < burstAt ? floor : floor + burst * Math.min(1, (t - burstAt) / rise) * Math.exp(-(t - burstAt) / 0.05);
    out[k] = 0.3 * (ea * tone(pa) + eb * tone(pb)) + nb * rnd();
  }
  return out;
}

describe('a bowed note whose attack is a burst of broadband noise', () => {
  const audio = noisy({});
  const both = hear(audio, {});
  const pitchOnly = hear(audio, { broadRise: false });
  const bBoth = both.find((n) => n.midi === 57);
  const bPitch = pitchOnly.find((n) => n.midi === 57);

  it('is heard either way', () => {
    expect(bBoth).toBeTruthy();
    expect(bPitch).toBeTruthy();
  });

  it('is dated by the burst: at least 20 ms nearer its start than the pitch cue alone', () => {
    expect(bBoth.start).toBeLessThanOrEqual(bPitch.start - 0.02);
  });

  it('lands within 20 ms of the burst and never before it', () => {
    expect(bBoth.start).toBeGreaterThan(1.0 - 0.015);
    expect(bBoth.start).toBeLessThan(1.0 + 0.02);
  });

  it('never goes behind the note before it', () => {
    const a = both.find((n) => n.midi === 50);
    expect(bBoth.start).toBeGreaterThanOrEqual(a.end);
  });
}, 60000);

describe('broadbandRise', () => {
  const noiseBurst = ({ at = 0.5, rise = 0.003, level = 0.4, floor = 0.0, total = 1.0 }) => {
    const x = new Float32Array(Math.round(SR * total));
    let seed = 99;
    for (let k = 0; k < x.length; k++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const t = k / SR;
      const env = t < at ? floor : floor + level * Math.min(1, (t - at) / rise);
      x[k] = env * (seed / 4294967296 - 0.5);
    }
    return x;
  };
  const load = (x) => { const h = new SampleHistory(x.length); h.write(x); return h; };

  it('finds the foot of a noise burst out of near silence', () => {
    const h = load(noiseBurst({ floor: 0.001 }));
    const at = broadbandRise(h, SR, Math.round(0.58 * SR), 0) / SR;
    expect(at).toBeGreaterThan(0.49);
    expect(at).toBeLessThan(0.52);
  });

  it('finds no rise in steady noise (nothing to back-date to)', () => {
    const h = load(noiseBurst({ at: 0, floor: 0, level: 0.3 }));
    expect(broadbandRise(h, SR, Math.round(0.6 * SR), 0)).toBeNull();
  });

  it('finds no rise below the range: a 3 dB step is wobble, not an attack', () => {
    const h = load(noiseBurst({ floor: 0.2, level: 0.08 }));
    expect(broadbandRise(h, SR, Math.round(0.58 * SR), 0)).toBeNull();
  });

  it('never goes behind notBefore', () => {
    const h = load(noiseBurst({ floor: 0.001, rise: 0.06 }));
    const free = broadbandRise(h, SR, Math.round(0.6 * SR), 0);
    const notBefore = Math.round(0.53 * SR);
    const bounded = broadbandRise(h, SR, Math.round(0.6 * SR), notBefore);
    expect(free).toBeLessThan(notBefore); // so that the bound is doing something here
    expect(bounded === null || bounded >= notBefore).toBe(true);
  });

  it('returns null when the history does not hold the span', () => {
    const h = new SampleHistory(1000);
    h.write(new Float32Array(500));
    expect(broadbandRise(h, SR, 400, 0)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// THE SEGMENTER'S OWN RULES, on stub readings (no audio), so they are fast and each
// can be broken on its own.
function reading(time, midi, extra = {}) {
  return { time, frequency: midi === null ? null : hz(midi), confidence: 0.9, rms: midi === null ? 0 : 0.2, ...extra };
}
function drive(readings, options = {}) {
  const seg = new NoteSegmenter({ silenceFrames: 2, holdFrames: 2, minDuration: 0.04, ...options });
  const out = [];
  for (const r of readings) out.push(...seg.push(r));
  out.push(...seg.flush());
  return out;
}
const HOP = 0.0116;

describe('a split gets the earlier of the loudness/slur stamp and the own-pitch rise', () => {
  // note 1 (A3) to 0.5 s, note 2 (C4) from 0.5116 s. `own` is what the probe says.
  const frames = (own) => {
    const r = [];
    for (let t = 0; t <= 0.5; t += HOP) r.push(reading(t, 57, { ownRise: () => null }));
    for (let t = 0.5 + HOP; t <= 0.9; t += HOP) r.push(reading(t, 60, { ownRise: () => own }));
    return r;
  };

  it('takes the own-pitch rise when it is earlier than the first believed frame', () => {
    const [a, b] = drive(frames(0.45));
    expect(b.start).toBeCloseTo(0.45, 6);
    expect(a.end).toBeCloseTo(0.45, 6); // the old note gives up the time the new one was rising in
  });

  it('keeps the believed time when the own-pitch rise is later than it', () => {
    const [, b] = drive(frames(0.8));
    expect(b.start).toBeGreaterThan(0.49);
    expect(b.start).toBeLessThanOrEqual(0.5 + 2 * HOP);
  });

  it('keeps the believed time when there is no own-pitch rise', () => {
    const [, b] = drive(frames(null));
    expect(b.start).toBeGreaterThan(0.49);
  });
});

describe('a back-dated start never goes behind the note before it (notBefore)', () => {
  it('clamps a stamp that precedes the previous note\'s end', () => {
    const r = [];
    for (let t = 0; t <= 0.3; t += HOP) r.push(reading(t, 57));
    for (let t = 0.3 + HOP; t < 0.5; t += HOP) r.push(reading(t, null));
    // the probe claims the new note began long before the old one ended
    for (let t = 0.5; t <= 0.9; t += HOP) r.push(reading(t, 60, { ownRise: () => 0.1 }));
    const [a, b] = drive(r);
    expect(b.start).toBeGreaterThanOrEqual(a.end);
    expect(b.start).toBeLessThan(0.5);
  });
});

describe('the YIN sub-harmonic repair', () => {
  // The case the repair exists for: a bright, high note (1568 Hz) on which the first dip
  // below threshold is a lower period. 5 Hz vibrato and a little noise, as in
  // tools/yin-register-check.mjs, through the production Analyzer.
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
  function bright(f0, secs = 1.0) {
    const n = Math.round(secs * SR);
    const amps = [];
    for (let k = 1; k * f0 < (SR / 2) * 0.95 && k < 40; k++) amps.push(1 / Math.sqrt(k));
    const peak = amps.reduce((a, b) => a + b, 0);
    const out = new Float32Array(n);
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      phase += (2 * Math.PI * f0 * 2 ** ((35 * Math.sin(2 * Math.PI * 5 * t)) / 1200)) / SR;
      let s = 0;
      for (let k = 1; k <= amps.length; k++) s += amps[k - 1] * Math.sin(k * phase);
      out[i] = ((0.4 * Math.min(1, t / 0.03) * s) / peak) * 3 + 0.004 * rnd() * 2;
    }
    return out;
  }
  const share = (yinOptions) => {
    const x = bright(1568);
    const an = new Analyzer(SR, { dual: true, hopSize: 512, yinOptions });
    let right = 0; let voiced = 0;
    for (let at = 0; at < x.length; at += 512) {
      for (const r of an.push(x.subarray(at, Math.min(x.length, at + 512)))) {
        if (r.time < 0.15 || r.time > 0.9 || r.frequency === null || r.confidence < 0.6 || r.rms < 0.005) continue;
        voiced++;
        if (Math.abs(12 * Math.log2(r.frequency / 1568)) < 0.6) right++;
      }
    }
    return right / voiced;
  };

  it('names a bright 1568 Hz note right with the repair', () => {
    expect(share({})).toBeGreaterThan(0.95);
  });

  it('names it wrong a good part of the time without it (subRepairMargin -1), which is why it exists', () => {
    expect(share({ subRepairMargin: -1 })).toBeLessThan(0.85);
  });

  it('still names a plain tone right either way (yin alone)', () => {
    const x = new Float32Array(4096);
    for (let i = 0; i < x.length; i++) x[i] = 0.4 * Math.sin((2 * Math.PI * 220 * i) / SR);
    expect(yin(x, SR, {}).frequency).toBeGreaterThan(218);
    expect(yin(x, SR, { subRepairMargin: -1 }).frequency).toBeGreaterThan(218);
  });
}, 60000);
