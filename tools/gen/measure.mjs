// The pure half of tools/gen/e2e.mjs: which printed head a found head is, what a press on it is worth, and why it is lost.
export const EARLY = 0.03; // s: a press lands from 30 ms before the note's start to the next note's start
export const TAP = 0.75;   // staff spaces, as tools/e2e-click.mjs
export const NEAR_S = 0.5; // s: a wrong press this close to its own note, or on the note printed next to it, is a near miss
const finite = Number.isFinite;

/** One to one, nearest first, within TAP spaces. truth [{p}], placed [[x, y, dx, dy]], heads [{page, x, y}]. */
export function match(truth, placed, heads) {
  const pairs = [];
  truth.forEach((h, ti) => {
    const [x, y, dx, dy] = placed[ti];
    heads.forEach((d, di) => { if (d.page !== h.p) return; const r = Math.hypot((d.x - x) / dx, (d.y - y) / dy); if (r <= TAP) pairs.push([r, ti, di]); });
  });
  pairs.sort((a, b) => a[0] - b[0]);
  const t2d = new Map(); const d2t = new Map();
  for (const [, ti, di] of pairs) { if (t2d.has(ti) || d2t.has(di)) continue; t2d.set(ti, di); d2t.set(di, ti); }
  return { t2d, d2t };
}

/** ok: on the note (any playing of it). okSlack: the same with the labels' own error (`slack` s) given on both sides. off: s from the nearest start,
 *  gap: s from that start to the next note's (so a table can ask again with a constant delay taken off: `okAfter`). */
export function landing(occ, t, slack = 0) {
  if (!finite(t)) return { ok: false, okSlack: false, off: null, gap: null };
  let gap = null; let off = Infinity; let ok = false; let okSlack = false;
  for (const o of occ) {
    if (t >= o.t - EARLY && t < o.next) ok = true;
    if (t >= o.t - EARLY - slack && t < o.next + slack) okSlack = true;
    if (Math.abs(t - o.t) < Math.abs(off)) { off = t - o.t; gap = o.next - o.t; }
  }
  return { ok, okSlack, off, gap };
}
/** RIGHT0 of the notation bench: on the note once the set's own median delay (ms) is taken off every press; off, gap in ms */
export const okAfter = (off, gap, delay) => off !== null && off - delay >= -1000 * EARLY && off - delay < gap;

/** starts: every labelled start of the take, sorted. occ of each label = its start and the next different start. */
export function occurrences(rows) {
  const starts = [...new Set(rows.map((r) => r.start))].sort((a, b) => a - b);
  const next = (t) => { let lo = 0; let hi = starts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (starts[m] > t + 0.01) hi = m; else lo = m + 1; } return starts[lo] ?? t + 1; };
  return rows.map((r) => ({ t: r.start, next: next(r.start), end: r.end }));
}

/**
 * THE FIRST THING THAT WENT WRONG with one head, in the order the app does them:
 *   'head not found' -> 'refused' (the whole take) -> 'no time' -> 'wrong pitch read' -> 'near miss' -> 'aligned elsewhere'; 'ok' if right.
 * neighbours: the playings of the events printed just before and just after.
 */
export function causeOf({ found, placed, t, right, off, pitchRight, neighbours = [] }) {
  if (right) return 'ok';
  if (!found) return 'head not found';
  if (!placed) return 'refused';
  if (!finite(t)) return 'no time';
  if (!pitchRight) return 'wrong pitch read';
  if (Math.abs(off) <= NEAR_S || neighbours.some((o) => t >= o.t - EARLY && t < o.next)) return 'near miss';
  return 'aligned elsewhere';
}
export const CAUSES = ['ok', 'head not found', 'refused', 'no time', 'wrong pitch read', 'near miss', 'aligned elsewhere'];

/** how a read name differs from the printed pitch */
export function misread(read, truth) {
  if (!finite(read)) return 'unnamed';
  const k = read - truth;
  if (k === 0) return 'ok';
  if (k % 12 === 0) return 'octave';
  return Math.abs(k) === 1 ? 'semitone (key or accidental)' : Math.abs(k) <= 4 ? 'step' : 'clef or staff';
}
