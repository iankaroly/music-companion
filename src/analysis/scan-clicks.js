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
// guess, because the line still disagrees.
//
// …AND THEN THE TIMES ARE PUT BACK IN ORDER. Half the heads keeping their sound while the rest follow the line sent a
// walk along a row backwards: 415 (vector) and 431 (photo) backward steps over the six design movements, where
// clickTimesOf alone makes 71 and 66 (5 in all are left, at solid heads). The heads that were heard are in order already (the aligner walks forward), so a
// guess outside the sounds either side of it goes between them by columns, and no guess is earlier than the one before.
//
// MEASURED, share of sure printed heads right on the design movements (Suite 3, 2217-2222, the two refusals of pairNotes
// taken off because they refuse every one of these takes; a withheld time counts as wrong), clickTimesOf -> exact pitch
// -> in order as well: vector 58.9 -> 60.2 -> 59.9, photo 53.4 -> 54.3 -> 55.1 (2986 and 2980 heads). Chosen by looking
// at these numbers; no unseen split was run. Letting EVERY heard head keep its sound was worse, 57.0 and 51.5.
//
// A HEAD PLAYED TWICE. Where the pairing followed a repeat or a restart (`passes`, scan-view.js:pairByPath) the passes are
// written out one after the other in the order they were played, every rule above runs over that longer line, and a head
// gets every one of its times (`times`, in the order played). `start` is the first time through, as a press on notation is
// (jump-path.js), also where only a later one has a sound of its own (clickTimesOfPasses in scan-sync.js prefers that one).
//
// SO A TIME HERE IS NOT A PROMISE. A head shown solid is right 73% of the time on real takes; a dotted one (a guess:
// demoted, or never heard) LESS THAN HALF the time, 49.0% vector and 43.5% photo.

import { clickTimesOf } from './scan-sync.js';

// Printed columns as steps of time: a page gives no durations that can be trusted, so heads stacked in one column
// are one moment and each new column is one step. The same rule tools/e2e-click.mjs measured with.
export function columnsOf(heads) {
  const at = [];
  let k = -1;
  let first = null;
  for (const h of heads ?? []) {
    if (!first || first.pass !== h.pass || first.page !== h.page || first.staff !== h.staff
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
  if (span?.matchVerdict) return span.matchVerdict === 'match'; // the path says it itself, in the clef it read the head in
  if (span?.verdict === 'match') return true;
  return span?.verdict === 'unpriced' && Number.isFinite(head?.matchMidi) && span.midi === head.matchMidi;
}

// Which of the anchors stand in one forward order: the longest run of them whose times never go back.
function inOneOrder(anchors, timeAt) {
  const tails = [];
  const before = new Map();
  for (const k of anchors) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (timeAt(tails[m]) <= timeAt(k)) lo = m + 1; else hi = m;
    }
    before.set(k, lo ? tails[lo - 1] : null);
    tails[lo] = k;
  }
  const out = new Set();
  for (let k = tails.at(-1) ?? null; k !== null; k = before.get(k)) out.add(k);
  return out;
}

// Puts the guesses back in order round the heads that were heard. A solid time is never moved.
function keepOrder(rows, columns) {
  const anchors = [...inOneOrder(
    rows.flatMap((r, k) => (r && (r.own || !r.estimated) ? [k] : [])),
    (k) => rows[k].start,
  )].sort((a, b) => a - b);
  const standing = new Set(anchors);
  let passed = -1;      // the last anchor at or before this head
  let soFar = -Infinity;
  for (const [k, row] of rows.entries()) {
    if (standing.has(k)) { passed += 1; soFar = Math.max(soFar, row.start); continue; }
    if (!row?.estimated) continue;
    const a = anchors[passed];
    const b = anchors[passed + 1];
    const from = a === undefined ? -Infinity : rows[a].start;
    const to = b === undefined ? Infinity : rows[b].start;
    if (row.start < from || row.start > to) {
      if (a === undefined) row.start = to;
      else if (b === undefined) row.start = from;
      else {
        const across = columns[b] - columns[a];
        row.start = from + (across > 0 ? (columns[k] - columns[a]) / across : 0) * (to - from);
      }
    }
    row.start = Math.max(soFar, row.start);
    soFar = row.start;
  }
}

/**
 * The question as plain data: what a worker can be handed, and what tells two askings of the same take apart.
 * @param {object[]} heads  headsOf(layout)
 * @param {object} bridge   syncTake(...)
 * @param {object} [pairing] pairNotes(...), asked only for its `passes`
 */
export function packClicks({ heads, bridge, pairing } = {}) {
  const passes = bridge?.placed && pairing?.passes?.length ? pairing.passes.map(({ from, to }) => ({ from, to })) : null;
  return {
    heads: (heads ?? []).map(({ page, staff, x, space, aspect, matchMidi }) => ({ page, staff, x, space, aspect, matchMidi })),
    spans: bridge?.placed
      ? bridge.spans.map((s) => ({
        headIndex: s.headIndex, start: s.start, verdict: s.verdict ?? null, midi: s.played?.midi ?? null,
        ...(passes ? { pass: s.pass ?? 0, matchVerdict: s.matchVerdict ?? null } : {}),
      }))
      : [],
    ...(passes ? { passes } : {}),
  };
}

// The heads in the order they were played: `{ at, pass }`. One pass from the first head heard to the last where the
// pairing has no passes.
function unrolled({ spans, passes }) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of spans) {
    lo = Math.min(lo, s.headIndex);
    hi = Math.max(hi, s.headIndex);
  }
  const list = [];
  for (const [pass, { from, to }] of (passes ?? [{ from: lo, to: hi }]).entries()) {
    for (let at = from; at <= to; at += 1) list.push({ at, pass });
  }
  return list;
}

/** @returns {Array<{start:number, estimated:boolean, times?:Array<{start:number, estimated:boolean}>}|null>} one per head; `times` where there are several */
export function clicksOfPack({ heads, spans, passes }) {
  const out = heads.map(() => null);
  if (!spans.length) return out;
  const key = (pass, at) => `${passes ? pass ?? 0 : 0}|${at}`;
  // The first time each head sounded in a pass: the spans are in playing order.
  const first = new Map();
  for (const s of spans) if (!first.has(key(s.pass, s.headIndex))) first.set(key(s.pass, s.headIndex), s);
  const list = unrolled({ spans, passes });
  const part = list.map(({ at, pass }) => ({ ...heads[at], pass })); // a head played twice is two of these
  const columns = columnsOf(part);
  const heard = list.map(({ at, pass }) => first.get(key(pass, at)) ?? null);
  const skipped = skippedHeads(columns, heard.map((s) => s?.start ?? null));
  const at = new Map(part.map((head, k) => [head, k]));
  const timeOf = (head) => {
    const s = heard[at.get(head)];
    return s && s.matchVerdict ? { ...s, verdict: s.matchVerdict } : s;
  };
  const clicks = clickTimesOf({ bridge: { timeOf }, heads: part, positions: columns });
  const rows = clicks.map((click, k) => {
    if (!Number.isFinite(click?.start) || skipped.has(k)) return null;
    const own = !!click.estimated && exact(heard[k], part[k]);
    return { start: own ? heard[k].start : click.start, estimated: !!click.estimated, own };
  });
  keepOrder(rows, columns);
  const times = new Map();
  for (const [k, row] of rows.entries()) {
    if (!row) continue;
    const h = list[k].at;
    if (!times.has(h)) times.set(h, []);
    times.get(h).push({ start: row.start, estimated: row.estimated });
  }
  for (const [h, all] of times) {
    out[h] = { ...all[0], ...(all.length > 1 ? { times: all } : {}) };
  }
  return out;
}

/** The answer, here and now. A page asks through ui/scan-times.js, which does not hold up the hand. */
export const scanClicks = (take) => clicksOfPack(packClicks(take));
