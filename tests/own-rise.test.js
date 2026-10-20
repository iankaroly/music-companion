import { describe, it, expect } from 'vitest';
import { Analyzer } from '../src/audio/analyzer.js';
import { NoteSegmenter } from '../src/analysis/notes.js';
import { SampleHistory, ownPitchRise } from '../src/audio/own-rise.js';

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
    expect(bOn.start).toBeLessThan(bOff.start - 0.02);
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
