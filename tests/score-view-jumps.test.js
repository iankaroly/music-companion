import { describe, it, expect, vi, beforeAll } from 'vitest';
import { alignScore } from '../src/analysis/align-score.js';

// The notation view under `aligner: 'jumps'` (score-view.js paint): what a note the path found nobody played does when it is
// pressed, and that a painting's presses go when the page is painted again. No browser: a notehead is a small stand-in that
// keeps its attributes and its click listeners (and drops a listener whose signal is aborted, as the DOM does).
beforeAll(() => {
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
});

function notehead() {
  const attrs = new Map(); const listeners = new Set();
  return {
    style: {},
    setAttribute: (k, v) => attrs.set(k, String(v)), getAttribute: (k) => attrs.get(k) ?? null, removeAttribute: (k) => attrs.delete(k),
    addEventListener(type, fn, opts) {
      if (opts?.signal?.aborted) return;
      listeners.add(fn);
      opts?.signal?.addEventListener('abort', () => listeners.delete(fn));
    },
    click() { for (const fn of [...listeners]) fn({ stopPropagation() {} }); },
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
  };
}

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
const score = MIDIS.map((midi, k) => ({ id: `n${k}`, midi, onsetBeats: k, durBeats: 1, measure: 1 + (k >> 2) }));

// the first sixteen notes are played, the rest of the page is not
function take() {
  let t = 0.4;
  const played = MIDIS.slice(0, 16).map((midi, k) => { const d = 0.16 + 0.13 * ((k * 7) % 3); const p = { midi, start: t, end: t + d, cents: 0 }; t += d; return p; });
  const aligned = { ...alignScore(played, score), extras: [] };
  const view = { map: new Map(score.map((n) => { const el = notehead(); return [n.id, { gnote: { setColor() {}, getSVGGElement: () => el } }]; })), page: { querySelectorAll: () => [], querySelector: () => null } };
  const clickOptions = { aligner: 'jumps', audio: { samples: render(played), sampleRate: RATE }, jumps: { minRun: 3 } };
  return { played, aligned, view, clickOptions, el: (k) => view.map.get(`n${k}`).gnote.getSVGGElement() };
}

describe('score view, aligner jumps', () => {
  it('a note it found nobody played is not a press: it is marked, plays nothing, and opens the fix near the last note that has a time', async () => {
    const { paint } = await import('../src/ui/score-view.js');
    const { played, aligned, view, clickOptions, el } = take();
    const picks = []; const fixes = [];
    paint(view, { aligned, clickOptions, onPickNote: (a, how) => picks.push([a, how]), onFixNote: (f) => fixes.push(f) });
    expect(view.clicks.has('n30')).toBe(false);
    expect(el(30).getAttribute('data-refused')).toBe('true');
    expect(el(30).getAttribute('aria-label')).toMatch(/not found in the recording/);
    el(30).click();
    expect(picks).toHaveLength(0);
    expect(fixes).toHaveLength(1);
    expect(fixes[0].scoreNoteId).toBe('n30');
    // the nearest note of the score with a time: the last one played
    expect(Math.abs(fixes[0].start - played[15].start)).toBeLessThan(0.15);
    // a played note is a press, not a fix
    expect(el(5).getAttribute('data-refused')).toBe(null);
    el(5).click();
    expect(picks).toHaveLength(1);
    expect(Math.abs((picks[0][1]?.atTime ?? picks[0][0].played.start) - played[5].start)).toBeLessThan(0.15);
  });

  it('painted again (a fix, an undo), the presses of the painting before are gone: one press, one answer', async () => {
    const { paint } = await import('../src/ui/score-view.js');
    const { aligned, view, clickOptions, el } = take();
    const picks = []; const fixes = [];
    const args = { aligned, clickOptions, onPickNote: (a) => picks.push(a), onFixNote: (f) => fixes.push(f) };
    paint(view, args);
    paint(view, args);
    paint(view, args);
    el(5).click();
    expect(picks).toHaveLength(1);
    el(30).click();
    expect(fixes).toHaveLength(1);
    // a note that had a time and lost it in the new painting does not keep the old press
    paint(view, { ...args, clickOptions: { ...clickOptions, audio: { samples: new Float32Array(RATE * 8), sampleRate: RATE } } });
    picks.length = 0;
    el(5).click();
    expect(picks).toHaveLength(0);
    expect(el(5).getAttribute('data-refused')).toBe('true');
  });

  it('under the default aligner too, three paintings and one tap answer once (code review 1: listeners stacked on repaint)', async () => {
    const { paint } = await import('../src/ui/score-view.js');
    const { aligned, view, el } = take();
    const picks = []; const fixes = [];
    const args = { aligned, onPickNote: (a, how) => picks.push([a, how]), onFixNote: (f) => fixes.push(f) };
    paint(view, args);
    paint(view, args);
    paint(view, args);
    el(5).click();
    expect(picks).toHaveLength(1);
    // a pin moves note 5: the tap after the repaint plays the pinned time only, never the painting before's estimate first
    const at = aligned.latest.get('n5').played.start + 0.3;
    paint(view, { ...args, pins: new Map([['n5', at]]) });
    picks.length = 0; fixes.length = 0;
    el(5).click();
    expect(picks).toHaveLength(1);
    expect(fixes).toHaveLength(1);
    expect(fixes[0].start).toBeCloseTo(at, 3);
  });
});
