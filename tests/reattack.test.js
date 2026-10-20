import { describe, it, expect } from 'vitest';
import { Analyzer } from '../src/audio/analyzer.js';
import { NoteSegmenter } from '../src/analysis/notes.js';

// A note played again at the SAME pitch has no change of pitch to split on. The
// only evidence is the sound dipping and coming back, and a gap of 4-30ms is
// shorter than the segmenter's own silence rule (two hops, 46ms). These run the
// real Analyzer into the real NoteSegmenter on synthesised audio.
const SR = 44100;

function hear(samples, options) {
  const analyzer = new Analyzer(SR, { windowSize: 4096, hopSize: 1024 });
  const segmenter = new NoteSegmenter(options);
  const notes = [];
  for (let at = 0; at < samples.length; at += 1024) {
    for (const reading of analyzer.push(samples.subarray(at, Math.min(samples.length, at + 1024)))) {
      notes.push(...segmenter.push(reading));
    }
  }
  notes.push(...segmenter.flush());
  return notes;
}

// `count` notes of one pitch, `step` apart, with `gap` (a share of the step) at
// `dip` of full loudness between them.
function repeated({ count, step, gap, dip, midi = 72 }) {
  const lead = 0.3;
  const out = new Float32Array(Math.round(SR * (lead + count * step + 0.4)));
  const hz = 440 * 2 ** ((midi - 69) / 12);
  let phase = 0;
  for (let k = 0; k < out.length; k++) {
    const t = k / SR;
    phase += (2 * Math.PI * hz) / SR;
    const x = t - lead;
    let e = 0;
    if (x >= 0 && x < count * step) {
      const i = Math.floor(x / step);
      const into = x - i * step;
      const body = step - gap * step;
      const level = into < body ? 1 : dip;
      const up = i === 0 ? Math.min(1, into / 0.02) : dip + (1 - dip) * Math.min(1, into / 0.003);
      e = level === 1 ? up : level;
    }
    out[k] = 0.4 * e * (Math.sin(phase) + 0.5 * Math.sin(2 * phase));
  }
  return out;
}

describe('a note played again at the same pitch', () => {
  it('is heard as separate notes across a short silence', () => {
    const notes = hear(repeated({ count: 8, step: 0.25, gap: 0.12, dip: 0 }));
    expect(notes).toHaveLength(8);
    expect(new Set(notes.map((n) => n.midi))).toEqual(new Set([72]));
    // and each one starts where it was played, not where it was believed
    notes.forEach((n, i) => expect(Math.abs(n.start - (0.3 + i * 0.25))).toBeLessThan(0.05));
  });

  it('is heard across a dip that never reaches silence', () => {
    expect(hear(repeated({ count: 8, step: 0.25, gap: 0.2, dip: 0.35 }))).toHaveLength(8);
  });

  it('stays ONE note when there is no dip at all, as a true slur does', () => {
    expect(hear(repeated({ count: 8, step: 0.25, gap: 0, dip: 1 }))).toHaveLength(1);
  });

  it('is off with { reattack: false }, which is the old behaviour', () => {
    expect(hear(repeated({ count: 8, step: 0.25, gap: 0.12, dip: 0 }), { reattack: false }).length).toBeLessThan(8);
  });

  it('never splits a held note with vibrato whose loudness swells with it', () => {
    const n = Math.round(SR * 2.5);
    const out = new Float32Array(n);
    let phase = 0;
    for (let k = 0; k < n; k++) {
      const t = k / SR;
      const hz = 523.25 * 2 ** ((0.5 * Math.sin(2 * Math.PI * 5.5 * t)) / 12);
      phase += (2 * Math.PI * hz) / SR;
      const e = Math.min(1, t / 0.03) * Math.min(1, (2.3 - t) / 0.05) * (1 + 0.35 * Math.sin(2 * Math.PI * 5.5 * t + 1));
      out[k] = 0.4 * Math.max(0, e) * (Math.sin(phase) + 0.5 * Math.sin(2 * phase));
    }
    expect(hear(out)).toHaveLength(1);
  });
});
