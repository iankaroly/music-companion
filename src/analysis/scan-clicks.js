// WHERE A PRESS ON A PRINTED NOTE GOES, for every notehead the page reader found.
//
// scan-sync.js already has both halves and nothing joined them for a page: `syncTake` says when a head sounded
// (strictly: null for a head nobody is known to have played) and `clickTimesOf` says, as a labelled estimate, where
// the notes either side put a head the audio merged or missed. This is the join, in the shape a press needs: one
// entry per head, `{ start, estimated }` or null, and NULL IS AN ANSWER — "not found in this take" — which the page
// says out loud rather than jumping somewhere near.
//
// BOUNDED THE WAY THE NOTATION ROUTE IS (scan-sync.js:clicksFromAlignment): nothing before the first head that was
// heard or after the last, because out there the take had not begun or had ended.
//
// AND A PASSAGE NOBODY PLAYED IS NOT SPREAD OVER THE TAKE. A player who skips two systems leaves forty heads between
// two notes that are a quarter of a second apart, and an interpolation puts all forty inside that quarter second. The
// tell is the pace: seconds per printed column in the gap against the take's own. A fast run the audio merged keeps
// the pace and keeps its estimates; a skip does not, and its heads get null. It only ever withholds a time.
//
// WHERE THE TWO DISAGREE, AN EXACT PITCH KEEPS ITS OWN SOUND. clickTimesOf demotes a heard note that sits off the line
// its neighbours make, and on notation that line is the score's beats. Here it is printed COLUMNS, and one phantom head
// in a row moves everything after it by a step: a take played exactly as printed had its first twelve notes (2217)
// sent one note early by it. So a head whose sound agreed with its pitch exactly keeps that sound and is marked as a
// guess, because the line still disagrees. MEASURED, share of sure printed heads right, design, the old way then this:
// vector 58.9 -> 60.3, photo 53.4 -> 54.6 (2980 heads each). Letting EVERY heard head keep its sound was worse than
// either (57.0, 51.5), and so was keeping the ones near the line (56.4-57.2, 50.3-51.9).
//
// MEASURED on the design movements (Suite 3, 2217-2222, the two refusals of pairNotes taken off because they refuse
// every one of these takes): a heard head is right 73% of the time, an estimated one that was never heard 64% alone
// in its gap and 13-33% in runs of three or more (about 50 heads). The estimates are marked as such on the page.

import { clickTimesOf } from './scan-sync.js';

// Printed columns as steps of time: a page gives no durations that can be trusted, so heads stacked in one column
// are one moment and each new column is one step. The same rule tools/e2e-click.mjs measured with.
export function columnsOf(heads) {
  const at = [];
  let k = -1;
  let first = null;
  for (const h of heads ?? []) {
    if (!first || first.page !== h.page || first.staff !== h.staff
      || Math.abs(first.x - h.x) > (h.space ?? 0.01) * 0.45 * (h.aspect ?? 1)) {
      k += 1;
      first = h;
    }
    at.push(k);
  }
  return at;
}

const SKIP_COLUMNS = 4;   // a gap shorter than this says nothing about pace: one late onset moves it
const SKIP_PACE = 1 / 3;  // of the take's own seconds per column; three times the player's own speed is not playing

const middle = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : null;
};

// Indices of heads that sit in a stretch too short, in seconds, for anybody to have played it.
function skippedHeads(columns, heard) {
  const anchors = [];
  for (const [i, t] of heard.entries()) if (t !== null) anchors.push(i);
  const gaps = [];
  const steps = [];
  for (let k = 1; k < anchors.length; k += 1) {
    const [a, b] = [anchors[k - 1], anchors[k]];
    const across = columns[b] - columns[a];
    const took = heard[b] - heard[a];
    if (across === 1 && took > 0) steps.push(took);
    if (b - a > 1) gaps.push({ a, b, across, took });
  }
  const pace = middle(steps);
  const out = new Set();
  if (pace === null) return out;
  for (const { a, b, across, took } of gaps) {
    if (across < SKIP_COLUMNS || took >= across * pace * SKIP_PACE) continue;
    for (let i = a + 1; i < b; i += 1) out.add(i);
  }
  return out;
}

// The sound agreed with the head's pitch to the semitone. A head priced through its clef alone carries 'unpriced'
// whatever the aligner made of it (scan-view.js:alignByPitch), so that one is asked again here.
function exact(span, head) {
  if (span?.verdict === 'match') return true;
  return span?.verdict === 'unpriced' && Number.isFinite(head?.matchMidi) && span.played?.midi === head.matchMidi;
}

/**
 * @param {object[]} heads  headsOf(layout)
 * @param {object} bridge   syncTake(...)
 * @returns {Array<{start:number, estimated:boolean}|null>} one per head
 */
export function scanClicks({ heads, bridge } = {}) {
  const all = heads ?? [];
  const out = all.map(() => null);
  if (!bridge?.placed || !bridge.spans.length) return out;
  const landed = bridge.spans.map((s) => s.headIndex);
  const lo = landed.reduce((a, b) => Math.min(a, b));
  const hi = landed.reduce((a, b) => Math.max(a, b));
  const part = all.slice(lo, hi + 1);
  const columns = columnsOf(all).slice(lo, hi + 1);
  const spans = part.map((_, k) => bridge.timesOf(lo + k)?.[0] ?? null);
  const heard = spans.map((span) => span?.start ?? null);
  const skipped = skippedHeads(columns, heard);
  const clicks = clickTimesOf({ bridge, heads: part, positions: columns });
  for (const [k, click] of clicks.entries()) {
    if (!Number.isFinite(click?.start) || skipped.has(k)) continue;
    const sounded = click.estimated && exact(spans[k], part[k]);
    out[lo + k] = { start: sounded ? spans[k].start : click.start, estimated: !!click.estimated };
  }
  return out;
}
