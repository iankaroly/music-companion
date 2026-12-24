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

import { clickTimesOf, estimateOf } from './scan-sync.js';
import { jumpClicks } from './jump-path.js';
import { estimateOffset } from './align-score.js';
import { frameEvidence } from './gap-path.js';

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

// THE COLUMNS AND THE TIME THE PAGE ITSELF SAYS (option `written`, for the path with jumps). The strip reader reads a staff as
// a line of tokens: which notes are one chord, how long each lasts, where the rests are. strip-merge.js leaves that on each
// head it named (`when`: its line, its column there, that column's place in time and the next one's, in crotchets), so on such
// a page two things need no guess from where the ink stands:
//   which heads are one moment. A head without a name is in the column of the heads it overlaps: nearer than a notehead's
//   width (1.2 spaces) no engraver prints one note after another. Heads read as one chord are one column only where they stand
//   within CHORD_WIDE spaces: a chord with seconds in it is two noteheads wide, and two notes further apart that the reader
//   took for a chord are two notes. `x` is a share of the page's width and `space` of its height, so this needs the page's shape (`tall`, height by width); without it, as columnsOf.
//   how long each column lasts. The path expects a note to last as long as its step says; with one step a column, a dotted
//   quaver and the semiquaver after it were expected to last equally long.
const NOTEHEAD = 1.2;
const CHORD_WIDE = 3;
export function writtenColumns(heads) {
  const at = [];
  let k = -1;
  let first = null; // the column's first head, and the last one in it that the reader placed in time
  let told = null;
  for (const h of heads ?? []) {
    const here = first && first.pass === h.pass && first.page === h.page && first.staff === h.staff;
    const by = told ?? first;
    const chord = () => h.when.line === told.when.line && h.when.column === told.when.column
      && !(h.tall && Math.abs(first.x - h.x) > CHORD_WIDE * h.tall * (h.space ?? 0.01));
    const wide = (h.space ?? 0.01) * (h.tall ? NOTEHEAD * h.tall : 0.45 * (h.aspect ?? 1));
    const same = here && (h.when && told ? chord() : Math.abs(by.x - h.x) <= wide);
    if (!same) { k += 1; first = h; told = null; }
    if (h.when) told = h;
    at.push(k);
  }
  return at;
}

// Per head, the place of its column in time, scaled so that the usual (median) step is 1: every rule counted in columns keeps
// its meaning, and a line read a constant factor out (minims for crotchets) is the same line. A grace note is GRACE of a step
// (it is short, that is all this says: the design pages print one); a column with no time read lasts as long as those around
// it. Where fewer than half the columns have a time (a page the strip reader did not name, or one stored before it kept
// them): the columns, one step each.
const GRACE = 0.25;
const mid = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
export function writtenSteps(heads, columns) {
  const n = columns.length ? columns[columns.length - 1] + 1 : 0;
  const when = new Array(n).fill(null);
  heads.forEach((h, k) => { when[columns[k]] ??= h.when ?? null; });
  const len = when.map((w, c) => {
    if (!w) return null;
    const next = when[c + 1];
    if (next && next.line === w.line && next.at > w.at) return next.at - w.at;
    return w.until - w.at + (next && next.line !== w.line ? next.at : 0); // a rest that opens the next line
  });
  const known = len.filter((x) => x > 0);
  if (known.length < 2 || known.length * 2 < n) return columns;
  const usual = mid(known);
  const at = [0];
  for (let c = 0; c < n; c += 1) {
    const near = len.slice(Math.max(0, c - 4), c + 5).filter((x) => x > 0);
    const step = len[c] > 0 ? len[c] : len[c] !== null ? GRACE * usual : near.length ? mid(near) : usual;
    at.push(at[c] + step / usual);
  }
  return columns.map((c) => at[c]);
}

// Per column, whether a measure of rest stands after it: the page does not say how long that lasted (strip-tokens.js, `restAfter` and `restBefore`; a
// column can have both).
export function openAfter(heads, columns) {
  const at = new Map(); // the first and the last column of each of the reader's (writtenColumns may have made two of one)
  heads.forEach((h, k) => {
    if (!h.when?.restBefore && !h.when?.restAfter) return;
    const key = `${h.pass}|${h.page}|${h.when.line}|${h.when.column}`;
    at.set(key, { from: at.get(key)?.from ?? columns[k], to: columns[k], when: h.when });
  });
  const open = [];
  for (const { from, to, when } of at.values()) {
    if (when.restAfter) open[to] = true;
    if (when.restBefore && from > 0) open[from - 1] = true;
  }
  return open;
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
export function packClicks({ heads, bridge, pairing, options } = {}) {
  const aligned = ALIGNERS.includes(options?.aligner) && options.audio?.samples;
  // with an aligner that listens, each pass also carries the pitch the pairing took each of its heads for (`midis`,
  // scan-match.js: another clef than the page's where the sound said so); the old estimate does not use it
  const passes = bridge?.placed && pairing?.passes?.length
    ? pairing.passes.map(({ from, to, midis }) => ({
      from, to, ...(aligned && Array.isArray(midis) ? { midis: midis.map((m) => (Number.isFinite(m) ? m : null)) } : {}),
    }))
    : null;
  return {
    heads: (heads ?? []).map(({ page, staff, x, space, aspect, matchMidi, midi, tall, when }) => ({
      page, staff, x, space, aspect, matchMidi, ...(aligned ? { midi: Number.isFinite(midi) ? midi : null } : {}),
      ...(aligned && options.written ? { tall, when } : {}),
    })),
    spans: bridge?.placed
      ? bridge.spans.map((s) => ({
        headIndex: s.headIndex, start: s.start, verdict: s.verdict ?? null, midi: s.played?.midi ?? null,
        ...(passes ? { pass: s.pass ?? 0, matchVerdict: s.matchVerdict ?? null } : {}),
      }))
      : [],
    ...(passes ? { passes } : {}),
    // OPTION (scan-aligner, aligner-option.js): the take's audio and what was heard go along. Without it the pack is as it was.
    ...(aligned ? {
      options: {
        ...options,
        heard: (options.heard ?? []).filter((n) => Number.isFinite(n?.midi) && Number.isFinite(n?.start))
          .map(({ midi, start, end }) => ({ midi, start, end: end ?? start })),
        placed: !!bridge?.placed,
        shift: pairing?.octaveShift ?? 0,
      },
    } : {}),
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
export function clicksOfPack({ heads, spans, passes, options }) {
  if (options?.arbiter && options.aligner === 'hybrid' && options.audio?.samples) return arbitrated({ heads, spans, passes, options });
  if (options?.aligner === 'jumps' && options.audio?.samples) return jumpsOfPack({ heads, spans, passes, options });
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
  const hybrid = options?.aligner === 'hybrid' && !!options.audio?.samples;
  const baseline = hybrid ? clickTimesOf({ bridge: { timeOf }, heads: part, positions: columns }) : null;
  const clicks = hybrid
    ? hybridOf({ timeOf, part, columns, options, taken: list.map(({ at, pass }) => takenAt(passes, pass, at)), old: baseline })
    : clickTimesOf({ bridge: { timeOf }, heads: part, positions: columns });
  const sounds = hybrid ? soundsOf(options.heard) : null;
  const rows = clicks.map((click, k) => {
    if (!Number.isFinite(click?.start) || skipped.has(k)) return null;
    if (hybrid) {
      const kept = keptSound({ click, span: heard[k], head: part[k], base: baseline[k], sounds, keep: options.keep ?? KEEP });
      if (kept) return { start: kept.start, estimated: kept.estimated, own: true };
    }
    // NOT UNDER THE HYBRID (`own`, default off there): it re-places a heard note on purpose where the audio does not confirm
    // the sound's start, and giving the sound back undid it (design e2e, 2217+2220 vector: right note 80.0 with, 85.9 without)
    const own = (options?.own ?? !hybrid) && !!click.estimated && exact(heard[k], part[k]);
    return { start: own ? heard[k].start : click.start, estimated: !!click.estimated, own };
  });
  if (hybrid && (options.keep ?? KEEP).split('+').includes('repeat')) {
    repeatsKept(rows.map((row, k) => (row && exact(heard[k], part[k]) ? heard[k] : null)), rows, sounds, (k) => 'sure' in clicks[k] && rows[k].estimated && !rows[k].own,
      (k) => ({ start: heard[k].start, estimated: !!baseline[k]?.estimated, own: true }));
  }
  if (hybrid && (options.keep ?? KEEP).split('+').includes('sound')) {
    ownSoundReached(rows.map((row, k) => (row && 'sure' in clicks[k] && row.estimated && !row.own && exact(heard[k], part[k]) ? heard[k] : null)), rows, sounds,
      (k) => ({ start: heard[k].start, estimated: !!baseline[k]?.estimated, own: true }), options.reach);
  }
  if (hybrid && (options.keep ?? KEEP).split('+').includes('late')) {
    ownSoundReached(rows.map((row, k) => (row && 'sure' in clicks[k] && row.estimated && !row.own && exact(heard[k], part[k]) ? heard[k] : null)), rows, sounds,
      (k) => ({ start: heard[k].start, estimated: !!baseline[k]?.estimated, own: true }), options.reach, 'late');
  }
  if (hybrid && (options.keep ?? KEEP).split('+').includes('clash')) {
    unclashed(rows.map((row, k) => (row && 'sure' in clicks[k] && row.estimated && !row.own && exact(heard[k], part[k]) ? heard[k] : null)), rows, sounds,
      (k) => ({ start: heard[k].start, estimated: !!baseline[k]?.estimated, own: true }));
  }
  if (hybrid) beforeFirstFrame(heard, rows);
  keepOrder(rows, columns);
  if (hybrid && (options.keep ?? KEEP).split('+').includes('reach')) {
    reachingOwn(rows.map((row, k) => (row && row.estimated && Number.isFinite(heard[k]?.start) ? heard[k] : null)), rows, sounds, options.reach,
      rows.map((row, k) => !!row && (exact(heard[k], part[k]) || (Number.isFinite(part[k].midi) ? false : 'estimated'))));
  }
  const times = new Map();
  for (const [k, row] of rows.entries()) {
    if (!row) continue;
    const h = list[k].at;
    if (!times.has(h)) times.set(h, []);
    times.get(h).push({ start: row.start, estimated: row.estimated, ...(Number.isFinite(row.toward) ? { toward: row.toward } : {}) });
  }
  for (const [h, all] of times) {
    out[h] = { ...all[0], ...(all.length > 1 ? { times: all } : {}) };
  }
  return out;
}

// TWO ANSWERS, AND THE AUDIO SAYS WHICH (option `arbiter`, slow track, wave 6; off unless asked). The hybrid places a take
// along the pairing's passes and between its anchors; the path with jumps finds its own passes from the audio. Where the
// pairing went wrong (a slow take heard as scraps breaks one pass into pieces, or pins a run on a scrap of the same pitch
// a bar away) the path is right and the hybrid is not; where the path lost the thread (photo-soft pages, take 2222) it is
// the other way round. Design e2e, app reader, dumps of 7be8ebf: at x0.5 / rb0.5 one or the other is right on 85-87% of
// sure heads where the hybrid alone has 79-80%. So both are asked (`arbiter`: the second aligner's options, { aligner:
// 'jumps', ... }) and where they agree (within AGREE) nothing changes. Each run of heads in printed order on which they
// disagree goes whole to the one whose times the audio bears out better (`arbitrate` below).
const AGREE = 0.05;
const ARB_REACH = 0.1;
const ARB_THETA = 0.3;
const ARB_NEAR = 0.8;
const ARB_ROOM = 2;
function arbitrated(pack) {
  const { arbiter, ...own } = pack.options;
  const playings = arbiter.playings; // (the path is handed it too, and reads nothing of it)
  const mine = clicksOfPack({ ...pack, options: own });
  // THE SECOND ANSWER IS A SECOND OPINION, NEVER A REASON TO LOSE THE FIRST (code review of 6ce970d). It failing throws
  // nothing out of here: a throw rejected the whole answer and ui/scan-times.js then worked BOTH out again on the main thread
  // (about 17 s of a frozen page) to throw again. And where it gave no time at all (the path refused the take: jumpsOfPack
  // `nothing()`) there is nothing to weigh, so the hybrid's answer stands as it is.
  let other;
  try { other = clicksOfPack({ ...pack, options: { ...own, ...arbiter } }); } catch { own.onStats?.({ arbiter: 'threw' }); return mine; }
  if (!other?.some((c) => Number.isFinite(c?.start))) return mine;
  const shift = own.shift ?? 0;
  const heardAt = new Map();
  for (const s of pack.spans) if (Number.isFinite(s.midi)) (heardAt.get(s.headIndex) ?? heardAt.set(s.headIndex, new Set()).get(s.headIndex)).add(s.midi);
  const taken = new Map();
  (pack.passes ?? []).forEach((p, pass) => {
    for (let at = p.from; at <= p.to; at += 1) { const m = takenAt(pack.passes, pass, at); if (m !== null && !taken.has(at)) taken.set(at, m); }
  });
  // the pitches each head may sound at: its name (or the one the pairing took it for), and a sound the pairing put on it
  // within two semitones where the name is only an estimate
  const pitchesOf = pack.heads.map((head, i) => {
    const p = pitchOfHead(head, 'clef', shift, taken.get(i) ?? null);
    if (!p) return [];
    const all = new Set([p.midi]);
    if (!Number.isFinite(head.midi)) for (const m of heardAt.get(i) ?? []) if (Math.abs(m - p.midi) <= 2) all.add(m);
    return [...all];
  });
  const pitches = [...new Set(pitchesOf.flat())].sort((a, b) => a - b);
  if (!pitches.length) return mine;
  const evidence = own.evidenceOf?.(pitches) ?? frameEvidence(own.audio.samples, own.audio.sampleRate, pitches);
  const { clicks, runs } = arbitrate({ mine, other, pitchesOf, evidence, pitches });
  own.onStats?.({ arbiter: runs });
  let out = clicks;
  if (playings) {
    const how = String(playings).split('+');
    const later = arbitrateLater({ clicks, mine, other, pitchesOf, evidence, pitches, open: how.includes('open'), both: how.includes('both'), ...(how.includes('free') ? { near: 0 } : {}) });
    own.onStats?.({ arbiterLater: later.runs });
    out = later.clicks;
  }
  if (!arbiter.time) return out;
  const timed = arbitrateTime({ clicks: out, other, pitchesOf, evidence, pitches, heard: own.heard, ...(typeof arbiter.time === 'object' ? arbiter.time : {}) });
  own.onStats?.({ arbiterTime: timed.stretches });
  return timed.clicks;
}

// THE TAKE'S OWN TIMELINE, NOT THE PAGE'S ORDER (`arbiter.time`, laterplay track, wave 7; off unless asked). `arbitrate`
// cuts the two answers into runs of heads in PRINTED order and weighs a run by its heads' FIRST times; `arbitrateLater` does
// the same for the k-th time through. Both miss the commonest way a repeat goes wrong on a page the app's reader read: the
// pairing runs ON past the end of the repeated stretch, onto the heads printed after it, and comes back late (design 2220
// vector: the first pass runs on to head 104 where the take went back after head 85, and the second starts at head 16, so
// heads 86-104 were given the second time through's opening and heads 0-15 no time at all; 2222 photo the same, 72 heads
// on and 121 back), or jumps over a stretch and leaves it unplaced (2219 photo: 168 -> 221, 40-51 s with no head). Weighed
// by first times, the path's answer there (2220: heads 0-15 at 0.6-8.7 s, where the hybrid has nothing) is "somewhere else"
// from the hybrid's stretch and is not taken; on shapes pages the hybrid's later times through were right 80.6 % (vector)
// against 86.4 % for the first, and that gap is the arbiter's.
// Here every time through of every head is an EVENT on the take's timeline. Events both answers give (same head, within
// AGREE) are agreed; between two agreed events each answer says which heads begin when, and the stretch of take between
// them is the same audio for both. The path's events replace the hybrid's in a stretch where they are worth more by `least`
// (score 'events': the sum over its notes in the stretch of `arbitrate`'s worth, the note's pitch's evidence just after it
// begins over ARB_THETA plus how much it rose there), and never
//   - where that leaves a head of the hybrid's with no time at all that the path gives none (a time is not traded for none);
//   - where a head of the path's there is printed more than `room` heads from the agreed heads either side (and not between
//     them): a look-alike passage elsewhere on the page sounds as well as the right one;
// and inside a stretch taken, a head whose notes from the path there are not each worth `each` keeps the hybrid's (the path
// a note or two off inside a run it otherwise has right).
// MEASURED (design e2e 2217-2222, shapes reader, plain takes, five page kinds; per playing = each time through scored on its
// own; ~/data/sync-bench/wave7/laterplay/REPORT.md): chosen on the fit half 2217/2219/2221.
//   score 'fill' (frame by frame the head(s) each answer has sounding, their evidence over ARB_THETA): check half pp -1.79,
//     any-playing -4.56 (resonance: a held or bunched run fills the frames as well as the right notes); with room 40 +0.51.
//   'events', room 40: fit +0.89, check +2.36, but photo pages' first times within 100 ms -0.46 (a head whose hybrid time
//     was its right LATER playing given a wrong first one); + each 0: fit +0.85, check +2.11, photo w100 -0.13 (each 0.2:
//     +0.87 / +1.95; -0.15: +0.84 / +2.26; a tie on the fit half, 0 is the sign of the arbiter's own worth). room 20: worse
//     (check +0.22 with fill), room 60 = 40. 'heard' (a note worth 1 where the segmenter heard its pitch begin within `near`)
//     and 'heard+events': not better (check +1.41 / +2.02, fit +0.94 / +1.05). 'same' (the hybrid's time kept where the path
//     has the same head within 0.15 / 0.3 s) and `alone` (a stretch the hybrid left empty taken only where the path's notes
//     average this worth): no better on either half.
const TIME_GROUP = 0.03;
export function arbitrateTime({
  clicks, other, pitchesOf, evidence: F, pitches, score = 'events', least = 0.3, room = 40, each = 0,
  margin = 0.02, rise = 0, theta = ARB_THETA, heard = null, near = 0.08, same = 0, alone = null,
}) {
  const row = new Map(pitches.map((m, r) => [m, r]));
  const timed = (c) => Number.isFinite(c?.start);
  const timesOf = (c) => (c?.times?.length ? c.times : timed(c) ? [c] : []).filter(timed);
  const events = (answer, side) => answer.flatMap((c, i) => (pitchesOf[i]?.length ? timesOf(c).map((obj) => ({ i, t: obj.start, obj, side })) : []));
  const A = events(clicks, 'A');
  const B = events(other, 'B');
  const ofHead = new Map();
  for (const b of B) (ofHead.get(b.i) ?? ofHead.set(b.i, []).get(b.i)).push(b);
  for (const a of A) {
    let best = null;
    for (const b of ofHead.get(a.i) ?? []) if (!b.agreed && Math.abs(b.t - a.t) < AGREE && (!best || Math.abs(b.t - a.t) < Math.abs(best.t - a.t))) best = b;
    if (best) { a.agreed = true; best.agreed = true; }
  }
  const anchors = A.filter((a) => a.agreed).sort((x, y) => x.t - y.t);
  const stretchOf = (t) => { let lo = 0; let hi = anchors.length; while (lo < hi) { const m = (lo + hi) >> 1; if (anchors[m].t < t) lo = m + 1; else hi = m; } return lo; };
  const open = new Map();
  for (const e of [...A, ...B]) if (!e.agreed) { const k = stretchOf(e.t); (open.get(k) ?? open.set(k, { A: [], B: [] }).get(k))[e.side].push(e); }
  const frameOf = (t) => Math.round((t - F.frameSeconds / 2) / F.hop); // the frame centred at t
  const level = (i, f) => {
    let best = 0;
    for (const m of pitchesOf[i]) { const r = row.get(m); if (r !== undefined && f >= 0 && f < F.frames) best = Math.max(best, F.ev[r][f]); }
    return best;
  };
  const reach = Math.max(1, Math.round(ARB_REACH / F.hop));
  const whole = Math.ceil(F.frameSeconds / F.hop);
  const mean = (i, a, b) => { let s = 0; let n = 0; for (let f = a; f < b; f++) { s += level(i, f); n++; } return n ? s / n : 0; };
  const risen = (e) => { const f = Math.round(e.t / F.hop); return Math.max(0, mean(e.i, f, f + reach) - mean(e.i, f - whole - reach, f - whole)); };
  // what an answer's heads explain of the frames from..to: `start` sounding first (the agreed heads at the left end)
  const worth = (list, start, from, to) => {
    const moments = [];
    for (const e of [...list].sort((x, y) => x.t - y.t)) {
      const last = moments[moments.length - 1];
      if (last && e.t - last.t < TIME_GROUP) last.heads.push(e.i); else moments.push({ t: e.t, heads: [e.i] });
    }
    let s = 0;
    let now = start;
    let next = 0;
    for (let f = from; f < to; f++) {
      const at = F.hop * f + F.frameSeconds / 2;
      while (next < moments.length && moments[next].t <= at) now = moments[next++].heads;
      if (now.length) s += now.reduce((sum, i) => sum + level(i, f), 0) / now.length - theta;
    }
    return s + rise * reach * list.reduce((sum, e) => sum + risen(e), 0);
  };
  const ownWorth = (e) => { const f = Math.round(e.t / F.hop); return mean(e.i, f, f + reach) - theta + risen(e); };
  const how = new Set(String(score).split('+'));
  const sounds = (heard ?? []).filter((n) => Number.isFinite(n?.start) && Number.isFinite(n?.midi));
  const take = new Set();
  const lost = new Map(); const gained = new Set(); // per head, over the stretches taken so far
  const stretches = [];
  // with no head the two answers agree on anywhere there is no stretch to hold the path to (`room` has no ends to measure
  // from) and the whole take would be weighed as one: refused, as `arbitrate` refuses a run with neither neighbour agreed
  for (const [k, { A: a, B: b }] of anchors.length ? open : []) {
    if (!b.length) continue;
    const left = k > 0 ? anchors[k - 1] : null;
    const right = k < anchors.length ? anchors[k] : null;
    const ts = [...a, ...b].map((e) => e.t);
    const from = frameOf(left ? left.t : Math.min(...ts));
    const tail = Math.max(1, ...ts) - Math.min(...ts);
    const to = frameOf(right ? right.t : Math.max(...ts) + Math.min(2, Math.max(0.5, tail / Math.max(1, b.length))));
    const start = left ? anchors.filter((x) => Math.abs(x.t - left.t) < TIME_GROUP).map((x) => x.i) : [];
    // 'events': each answer worth the sum over its own notes in the stretch of `arbitrate`'s worth (its pitch's evidence
    // just after it begins, over ARB_THETA, and how much it rose there), taken by `least` more
    const own = ownWorth;
    // 'heard' (+'events'): a note is worth 1 where the segmenter heard a sound of its pitch begin within `near` of it
    const met = (e) => (sounds.some((n) => Math.abs(n.start - e.t) <= near && pitchesOf[e.i].includes(n.midi)) ? 1 : 0);
    const by = (list) => list.reduce((x, e) => x + (how.has('heard') ? met(e) : 0) + (how.has('events') ? own(e) : 0), 0);
    const counted = how.has('heard') || how.has('events');
    const wa = counted ? by(a) : worth(a, start, from, to);
    const wb = counted ? by(b) : worth(b, start, from, to);
    let ok = counted ? wb - wa > least : wb - wa > margin * Math.max(1, to - from);
    // `alone`: where the hybrid has no note of its own in the stretch there is nothing to weigh the path against, and its
    // notes must each be worth this much on average (a path a note late lands on rises as well; 2219 photo)
    if (ok && alone !== null && !a.length) ok = wb / b.length >= alone;
    // a time the hybrid has is not traded for none, counted over every stretch taken so far: a head with one time in each of
    // two stretches keeps one by either stretch's count alone and none once both are taken (code review, wave 7)
    if (ok) {
      const losing = new Set(a.map((e) => e.i));
      for (const i of losing) {
        const keeps = timesOf(clicks[i]).length > (lost.get(i) ?? 0) + a.filter((e) => e.i === i).length;
        if (!keeps && !gained.has(i) && !b.some((e) => e.i === i)) { ok = false; break; }
      }
    }
    if (ok && room !== null && (left || right)) {
      const ends = [left?.i, right?.i].filter((x) => x !== undefined);
      const lo = Math.min(...ends) - room; const hi = Math.max(...ends) + room;
      ok = b.every((e) => e.i >= lo && e.i <= hi);
    }
    stretches.push({ from: from * F.hop, to: to * F.hop, mine: wa, other: wb, a: a.length, b: b.length, taken: ok });
    if (ok) {
      take.add(k);
      for (const e of a) lost.set(e.i, (lost.get(e.i) ?? 0) + 1);
      for (const e of b) gained.add(e.i);
    }
  }
  if (!take.size) return { clicks, stretches };
  const kept = new Map();
  const put = (i, obj) => (kept.get(i) ?? kept.set(i, []).get(i)).push(obj);
  const changed = new Set();
  // `same` (s): in a stretch taken, a time of the path's that the hybrid has for the same head within `same` is the same
  // playing placed a little apart, and the hybrid's stays (its times sit closer on the note: within 100 ms fell where the
  // path's replaced them)
  const twin0 = (e, list) => same > 0 && list.some((x) => x.i === e.i && !x.agreed && Math.abs(x.t - e.t) <= same && stretchOf(x.t) === stretchOf(e.t));
  // `each` (worth): in a stretch taken, a head whose own notes from the path there are not each worth this much (its pitch
  // not sounding where the path put it: the path a note or two off in a run it otherwise has right) keeps the hybrid's
  const weak = new Set();
  if (each !== null) {
    for (const b of B) if (!b.agreed && take.has(stretchOf(b.t)) && ownWorth(b) < each) weak.add(`${b.i}|${stretchOf(b.t)}`);
  }
  const twin = (e, list) => weak.has(`${e.i}|${stretchOf(e.t)}`) || twin0(e, list);
  for (const a of A) { if (!a.agreed && take.has(stretchOf(a.t)) && !twin(a, B)) changed.add(a.i); else put(a.i, a.obj); }
  for (const b of B) {
    if (b.agreed || !take.has(stretchOf(b.t)) || twin(b, A)) continue;
    changed.add(b.i);
    put(b.i, { start: b.obj.start, estimated: !!b.obj.estimated });
  }
  const clickOf = (list) => {
    const [first] = list;
    return { start: first.start, estimated: !!first.estimated, ...(first.toward !== undefined ? { toward: first.toward } : {}), ...(list.length > 1 ? { times: list } : {}) };
  };
  const out = clicks.map((c, i) => {
    if (!changed.has(i)) return c;
    const list = [];
    for (const x of (kept.get(i) ?? []).sort((p, q) => p.start - q.start)) if (!list.length || x.start - list[list.length - 1].start >= AGREE) list.push(x);
    if (!list.length) return c; // unreachable while the guard above holds; a head is never left with nothing by this
    return clickOf(list);
  });
  // A HEAD WITH NO PITCH is on no answer's timeline (nothing to weigh it by), so it rode with neither: kept at the hybrid's
  // time inside a stretch handed to the path, its first time sat in the repeat's opening before its printed neighbour's
  // (code review of f9194fd: heads 4-X-5, hybrid [3.0, 5.0] [3.2, 5.2] [3.5, 5.5], path [5.0] - [5.5] gave X [3.2, 5.2]
  // between 4 [5.0] and 5 [5.5]). `arbitrate`'s rule, stretch by stretch: in a stretch taken it takes the path's times
  // there; where the path has none there, the hybrid's stay only if they still sit between its printed neighbours' times.
  const near_ = (i, step) => { for (let j = i + step; j >= 0 && j < out.length; j += step) if (pitchesOf[j]?.length && timed(out[j])) return timesOf(out[j]).map((x) => x.start); return null; };
  const between = (t, lo, hi) => {
    if (lo && !lo.some((x) => x <= t)) return false;
    if (!hi) return true;
    if (!lo) return hi.some((x) => x >= t);
    // the playing it belongs to: the latest neighbour time before it, and the first time after that one on the other side
    const l = Math.max(...lo.filter((x) => x <= t));
    const after = hi.filter((x) => x >= l);
    return after.length > 0 && t <= Math.min(...after);
  };
  for (let i = 0; i < out.length; i++) {
    if (pitchesOf[i]?.length) continue;
    const mineT = timesOf(clicks[i]); const theirs = timesOf(other[i]);
    const hit = (x) => take.has(stretchOf(x.start));
    if (!mineT.some(hit) && !theirs.some(hit)) continue;
    const lo = near_(i, -1); const hi = near_(i, 1);
    const list = mineT.filter((x) => !hit(x) || (!theirs.some((y) => hit(y) && stretchOf(y.start) === stretchOf(x.start)) && between(x.start, lo, hi)));
    for (const y of theirs) if (hit(y)) list.push({ start: y.start, estimated: !!y.estimated });
    list.sort((p, q) => p.start - q.start);
    const dedup = [];
    for (const x of list) if (!dedup.length || x.start - dedup[dedup.length - 1].start >= AGREE) dedup.push(x);
    out[i] = dedup.length ? clickOf(dedup) : null;
  }
  return { clicks: out, stretches };
}

// EVERY TIME THROUGH, NOT ONLY THE FIRST (`arbiter.playings`, playings track, wave 7; off unless asked). `arbitrate` weighs
// the two answers by each head's FIRST time (`start`), and a head whose first time both agree on keeps the hybrid's later
// times whatever they are. The hybrid has a head's later times from the pairing's passes; where the pairing missed a pass,
// or placed it on the wrong sounds, the press on the second time through goes wrong while the path with jumps, which finds
// its passes in the audio, had it. Design e2e (2217-2220 shapes vector, per playing): later times through right 80.1 % for
// 'hybrid+jumps', 85.3 % for the path alone, with first times equal (87.5 / 87.4).
// So the same rule runs again for the k-th time through (k = 1, 2, ...): the k-th of each head's times, earliest first,
// from both answers, over the heads whose answer is still the hybrid's (a head handed whole to the path has the path's
// times already). A head the hybrid gives no k-th time and the path does is a run `mine` gives no time: held to the stretch
// between the nearest heads both agree on, as there; `open` takes such a run on the audio alone where no head agrees.
// MEASURED (plain shapes pages, five kinds, per playing; ~/data/sync-bench/wave7/playings/REPORT.md): true +0.71 points
// (fit half 2217/2219/2221 +0.61, check half +0.82); 'open' +0.78 but 194 more times given for playings that never were;
// 'both' +0.33 and 'both+open' +0.40 (weighing the path's heads the other way round loses more than it finds); 'free'
// (near 0, which is 'open' as well) +0.95, fit half +0.59, with 275 more such times. Chosen on the fit half: true.
// What it never does: move a head's first time (the press, the ring and its colour are the first time's), put two times of
// one head within AGREE of each other, or take a time away.
// `both`: a head the first-time rule handed whole to the path is weighed the other way round (its later times are the
// path's, and the hybrid's are the second opinion): taking a run on its first times took the path's later times with it.
// `near` (default arbitrate's ARB_NEAR): how much of the path's run must lie in the hybrid's own stretch for it ('free': 0).
export function arbitrateLater({ clicks, mine, other, pitchesOf, evidence, pitches, open = false, both = false, near = ARB_NEAR }) {
  const timed = (c) => Number.isFinite(c?.start);
  // a head with one time keeps its `toward` (the reach pairing note-verdict's playingsOf reads; review of the option)
  const sorted = (c) => (c?.times?.length ? [...c.times]
    : timed(c) ? [{ start: c.start, estimated: !!c.estimated, ...(c.toward !== undefined ? { toward: c.toward } : {}) }] : [])
    .filter(timed).sort((a, b) => a.start - b.start);
  const mineAt = mine.map(sorted);
  const otherAt = other.map(sorted);
  // a head whose times are not earliest first (its `start` not the earliest) is left as it is: its press turns stay its own
  const ascending = (c) => !c?.times?.length || (c.times[0].start === c.start && c.times.every((t, k) => k === 0 || t.start >= c.times[k - 1].start));
  const stands = clicks.map((c, i) => timed(c) && (c === mine[i] || (both && c === other[i] && c !== mine[i])) && ascending(c));
  const ownAt = clicks.map((c, i) => (c === mine[i] ? mineAt[i] : otherAt[i]));
  const altAt = clicks.map((c, i) => (c === mine[i] ? otherAt[i] : mineAt[i]));
  let most = 0;
  for (let i = 0; i < clicks.length; i++) if (stands[i]) most = Math.max(most, ownAt[i].length, altAt[i].length);
  const now = clicks.map((c, i) => (stands[i] ? ownAt[i] : null));
  const runs = [];
  for (let k = 1; k < most; k++) {
    const a = now.map((t, i) => (t ? (ownAt[i][k] ?? null) : null));
    const b = now.map((t, i) => (t ? (altAt[i][k] ?? null) : null));
    const r = arbitrate({ mine: a, other: b, pitchesOf, evidence, pitches, open, near });
    for (const run of r.runs) runs.push({ k, ...run });
    r.clicks.forEach((c, i) => {
      if (!now[i] || !timed(c) || c === a[i]) return;
      const at = now[i];
      if (!(c.start > at[0].start + AGREE)) return; // never the first time through
      const rest = at.filter((t) => t !== a[i]);
      if (rest.some((t) => Math.abs(t.start - c.start) < AGREE)) return; // a time this head has already
      now[i] = [...rest, c].sort((x, y) => x.start - y.start);
    });
  }
  const out = clicks.map((c, i) => {
    if (!now[i] || now[i] === ownAt[i]) return c;
    const same = now[i].length === ownAt[i].length && now[i].every((t, k) => t === ownAt[i][k]);
    return same ? c : { ...c, times: now[i] };
  });
  return { clicks: out, runs };
}

// `mine` and `other`: one answer per head ({ start, ... } or null) from two aligners; `pitchesOf[i]`: the pitches head i may
// sound at ([] = none: it is left out); `evidence`: gap-path.js frameEvidence for `pitches`. Returns the answers with every
// disputed run decided, and the runs: { from, to, mine, other, near, taken }.
//   HOW A TIME IS WORTH: at the time, its pitch's evidence over the next ARB_REACH s above ARB_THETA, plus how much it rose
//   from the frame that ends there (a note begins where its pitch rises); the best of the head's pitches. A head one of them
//   gives no time counts nothing for that one. A run is worth the sum over its heads.
//   NOT SOMEWHERE ELSE IN THE TAKE: the path with jumps also finds sounds of the right pitches in another passage, where they
//   rise as well as anywhere (2222 photo-soft: hybrid 67.2 -> 54.9 with every better-sounding run taken; the path alone 25.4).
//   So `other` takes a run only where at least ARB_NEAR of its times lie inside the stretch of take `mine` gives the run,
//   widened each side by that stretch's own length and at least ARB_ROOM s: a run moved there, not taken from elsewhere.
//   Rule chosen on design 2217/2219/2221 alone (per-run dumps, plain vector + photo-soft, x0.5, rb0.5): photo-soft +7 -> +43
//   heads, vector -16 -> +1, slow 364 -> 318; on 2218/2220/2222: photo-soft -53 -> +10, vector 46 -> 25, slow 73 -> 75.
export function arbitrate({ mine, other, pitchesOf, evidence: F, pitches, near = ARB_NEAR, room = ARB_ROOM, open = false }) {
  const row = new Map(pitches.map((m, r) => [m, r]));
  const reach = Math.max(1, Math.round(ARB_REACH / F.hop));
  const whole = Math.ceil(F.frameSeconds / F.hop);
  const mean = (r, a, b) => {
    let sum = 0; let n = 0;
    for (let f = Math.max(0, a); f < Math.min(F.frames, b); f++) { sum += F.ev[r][f]; n++; }
    return n ? sum / n : 0;
  };
  const worth = (i, t) => {
    if (!Number.isFinite(t)) return 0;
    const f = Math.round(t / F.hop); // the frame whose window begins at t
    let best = -Infinity;
    for (const m of pitchesOf[i]) {
      const r = row.get(m);
      if (r === undefined) continue;
      const after = mean(r, f, f + reach);
      const before = mean(r, f - whole - reach, f - whole);
      best = Math.max(best, after - ARB_THETA + Math.max(0, after - before));
    }
    return best === -Infinity ? 0 : best;
  };
  const timed = (c) => Number.isFinite(c?.start);
  const same = (a, b) => (!timed(a) && !timed(b)) || (timed(a) && timed(b) && Math.abs(a.start - b.start) < AGREE);
  const out = [...mine];
  const runs = [];
  // the time of the nearest head before `from` (step -1) or from `to` on (step +1) that both answers give the same time
  const agreed = (i, step) => {
    for (; i >= 0 && i < mine.length; i += step) if (pitchesOf[i].length && timed(mine[i]) && same(mine[i], other[i])) return mine[i].start;
    return null;
  };
  const settle = (from, to) => {
    let a = 0; let b = 0;
    const own = []; const theirs = [];
    let drops = false;
    for (let i = from; i < to; i++) {
      if (!pitchesOf[i].length) continue;
      a += worth(i, mine[i]?.start); b += worth(i, other[i]?.start);
      if (timed(mine[i])) own.push(mine[i].start);
      if (timed(other[i])) theirs.push(other[i].start);
      if (timed(mine[i]) && !timed(other[i])) drops = true;
    }
    // where `mine` gives the run no time, its stretch is the one between the nearest heads both agree on (code review: an
    // untimed run counted as wholly inside, so a run the path found in another passage went in unchecked); with neither
    // neighbour there is no stretch to hold it to and the run is not taken
    if (!own.length) for (const t of [agreed(from - 1, -1), agreed(to, 1)]) if (t !== null) own.push(t);
    let inside = 0;
    // `open` (arbitrateLater): a run with no stretch to hold it to is held to nothing; the audio alone decides
    if (open && !own.length && theirs.length) inside = 1;
    else if (own.length && theirs.length) {
      const lo = Math.min(...own); const hi = Math.max(...own); const pad = Math.max(room, hi - lo);
      inside = theirs.filter((t) => t >= lo - pad && t <= hi + pad).length / theirs.length;
    }
    // a time `mine` has is never traded for none (a weak run scores below zero, and none scores zero: it deleted the
    // hybrid's times wherever the path left heads out; code review of 6ce970d)
    const taken = !drops && b > a && inside >= near;
    if (taken) {
      for (let i = from; i < to; i++) if (pitchesOf[i].length) out[i] = other[i];
      // A HEAD WITH NO PITCH rides with the run (second review): kept at the hybrid's time inside a run moved elsewhere, it
      // stood out of time order (hybrid [.2, 2.6, 2.8, 3.0, 5] path [.2, 1.0, -, 1.5, 5] gave [.2, 1.0, 2.8, 1.5, 5]). It takes
      // the path's time; where the path has none, the hybrid's stays only if it still sits between its new neighbours.
      const at = (i, step) => { for (; i >= 0 && i < out.length; i += step) if (timed(out[i])) return out[i].start; return null; };
      for (let i = from; i < to; i++) {
        if (pitchesOf[i].length) continue;
        if (timed(other[i])) { out[i] = other[i]; continue; }
        if (!timed(mine[i])) continue;
        const lo = at(i - 1, -1); const hi = at(i + 1, 1);
        if ((lo !== null && mine[i].start < lo) || (hi !== null && mine[i].start > hi)) out[i] = null;
      }
    }
    runs.push({ from, to, mine: a, other: b, near: inside, taken });
  };
  let from = -1;
  // A run ends only at a head both give the SAME TIME: a head with no pitch, or one neither placed, neither starts nor ends
  // one (code review: a head both left out split a run in two, and the halves could be settled apart and come out of time
  // order, hybrid [.2, .5, -, .9] and path [.2, 1.0, -, 1.2] giving [.2, 1.0, -, .9]). Bounded by agreed heads, a run
  // swapped whole keeps each answer's own order against the times on both sides of it.
  for (let i = 0; i <= mine.length; i++) {
    if (i < mine.length && (!pitchesOf[i].length || (!timed(mine[i]) && !timed(other[i])))) continue;
    const differ = i < mine.length && !same(mine[i], other[i]);
    if (differ && from < 0) from = i;
    else if (!differ && from >= 0) { settle(from, i); from = -1; }
  }
  return { clicks: out, runs };
}

/** The answer, here and now. A page asks through ui/scan-times.js, which does not hold up the hand. */
export const scanClicks = (take) => clicksOfPack(packClicks(take));


// ---------------------------------------------------------------------------------------------------------------------
// THE ALIGNER CHOICE ON A SCANNED PAGE (option `scan-aligner`, aligner-option.js; 'old' is everything above; the default is 'hybrid').
//
// The page gives pitch order and printed columns, nothing else: a column of heads is one step of time, as above. What a
// head may sound at, for an aligner that listens to the audio:
//   - a SURE name (`midi`: clef, the page's agreed key and the bar's accidentals all read) is that pitch;
//   - an ESTIMATED one (`matchMidi` without `midi`: the clef alone, no key) is that pitch, or with names 'wild' that pitch or a
//     semitone either side of it (an unread key signature moves a degree by a semitone; the path takes the best of the three,
//     as it takes the best of a chord's pitches). names 'sure' leaves estimated heads out of the score. names 'heard' (the
//     app's choice, aligner-option.js) asks an estimated head also at the pitch of the sound the pairing put on it, where that
//     is a semitone or two away, and at the page's own name where the pairing took the head for another.
//   - where the path pairing placed the take, a head is asked first at the pitch the pairing TOOK it for (its `midis`: the
//     staff read in another clef where the sound said so), as clickTimesOfPasses does; `taken: false` turns that off.
// MEASURED (design e2e 2217-2222, pairing path, right note of sure heads, vector / photo): app reader: today's press 72.9 /
// 69.7, hybrid 85.0 / 82.0, jumps 80.4 / 78.5, jumps 'heard' 83.7 / 78.8; strip reader: press 77.0 / 77.7, hybrid 90.4 /
// 91.3, jumps 91.6 / 92.3. Before the pairing's pitches were used, the app reader's 2219 photo was 54.4 under jumps.
// A head with no pitch at all is not in the score: it gets no time from the audio.
// SOLID AND DOTTED UNDER THE OPTION (design e2e, app reader vector, sure heads given a time; tools/e2e-click.mjs prints it):
// today's press marks 1369 solid, right 85.8%, and 1587 dotted, right 64.7%; the hybrid 678 solid, right 94.7%, and 2278
// dotted, right 84.5%; jumps 696 / 94.5% and 2267 / 82.4%. A solid time is always a heard sound's start, so only a solid
// head's ring can take a colour (note-verdict.js pressSound): under either option half as many rings can, and those are
// right more often. (The 73% above was measured on an older bench; here today's solid heads are right 85.8%.)
const ALIGNERS = ['hybrid', 'jumps'];

// The pitch the pairing took the head at `at` for in pass `pass` (scan-match.js `midis`), or null.
function takenAt(passes, pass, at) {
  const p = passes?.[pass ?? 0];
  const m = p?.midis?.[at - p.from];
  return Number.isFinite(m) ? m : null;
}

// The pitch a head is asked at, or null; and its other pitches for 'wild'. `taken`: the pitch the pairing took it for,
// which wins over the page's own name where there is one (the path read that staff in another clef because the sound said
// so); names 'sure' still asks only heads whose name was read.
function pitchOfHead(head, names, shift, taken = null) {
  if (Number.isFinite(head.midi)) return { midi: (Number.isFinite(taken) ? taken : head.midi) - shift, alts: null };
  if (names === 'sure') return null;
  const read = Number.isFinite(taken) ? taken : head.matchMidi;
  if (!Number.isFinite(read)) return null;
  const midi = read - shift;
  return { midi, alts: names === 'wild' ? [midi - 1, midi + 1] : null };
}

// The printed columns of a list of heads as score notes { midi, onsetBeats, durBeats } (one column = one beat).
function notesOf(list, columns) {
  return list.map((e, k) => {
    let next = k + 1;
    while (next < list.length && columns[next] === columns[k]) next += 1;
    return { midi: e.midi, onsetBeats: columns[k], durBeats: next < list.length ? columns[next] - columns[k] : 1, ...(e.alts ? { alts: e.alts } : {}) };
  });
}

// 'hybrid': the same line as the old estimate, and the notes it did not hear cleanly placed from the audio frame by frame
// (gap-path.js), on the heads that have a pitch; a head with none keeps the old estimate.
function hybridOf({ timeOf, part, columns, options, taken, old: given }) {
  const old = [...(given ?? clickTimesOf({ bridge: { timeOf }, heads: part, positions: columns }))];
  const shift = options.shift ?? 0;
  const usable = [];
  part.forEach((head, k) => {
    const p = pitchOfHead(head, options.names === 'sure' ? 'sure' : 'clef', shift, options.taken === false ? null : taken[k]);
    if (p) usable.push({ k, midi: p.midi });
  });
  if (usable.length < 2) return old;
  const positions = usable.map(({ k }) => columns[k]);
  const notes = notesOf(usable, positions);
  const evidence = options.evidenceOf?.([...new Set(notes.map((n) => n.midi))].sort((a, b) => a - b));
  const solved = clickTimesOf({
    bridge: { timeOf }, heads: usable.map(({ k }) => part[k]), positions,
    options: { aligner: 'hybrid', audio: options.audio, notes, hybrid: options.hybrid, ...(evidence ? { evidence } : {}) },
  });
  usable.forEach(({ k }, j) => { old[k] = solved[j]; });
  return old;
}

// WHERE THE HYBRID AND THE PAIRING DISAGREE ABOUT A HEAD THE PAIRING HEARD AT ITS EXACT PITCH (`keep`; scan-times REPORT,
// fixer's section). The gap path re-solves every head whose sound it could not confirm from the frames, and a note repeated
// at one pitch shows no rise at 186 ms: on a clean take of five B3s in a row it put four of them ~90 ms early, inside the B3
// before, as guesses, so the press played the wrong sound and the ring had no verdict (tools/scan-review-check.mjs with
// SCAN_ALIGNER=hybrid or jumps: 4 checks failed). The rules, each on a head the pairing heard at its exact pitch and the
// audio moved (a guess); combined with '+', 'none' is the hybrid as it was:
//   'repeat' (default) A repeated note the segmenter heard as separate sounds (repeatsKept below): the pairing's sound.
//            Design e2e 2217-2222, both readers, five page kinds: no sure head changes right or wrong against 'none'.
//   'reach'  (default) THE RINGS. A guess just BEFORE its own sound, within half a frame, keeps its time and tells the ring
//            the sound it plays into (`toward`, reachingOwn below). The review of 9694fc9 showed 'repeat' fixed one
//            instance only: on clean tones at 0.1-0.4 s a note, 1-6 of 24 rings had no verdict (today's press 0). On REAL
//            takes it is the bigger fault: of the rings on sure heads (design e2e, app reader vector, tools/e2e-click.mjs
//            "rings") today's press gives 75.8% a sound to be judged on, the hybrid 45.9%; with 'reach' 61.4%, and those
//            sounds are the true note 85.2% of the time (today's press 78.4%). Right note and within 100 ms do not move (no
//            time moves); strips vector 48.8 -> 66.6%. Jumps: 45.2 -> 51.2%.
//   'sound'  the same guesses MOVED to the sound's start (either side): as many rings judged, within 100 ms 73.7 -> 69.1
//            (app reader vector; strips 82.1 -> 76.7): the segmenter's starts are late. Not the default.
//   'late'   the far side of 'sound': a guess past the END of its own short sound, in silence, within the reach of its
//            start, goes to that start. It clears the last ring of the 0.1 s take and of the browser check's fast take (the
//            first note, 93 ms late, in the gap after its 90 ms sound). NOT THE DEFAULT: on real takes it cost right note on
//            12 per-take sets of 60 (-0.2 to -0.5; 2220 strips vector 74.4 -> 73.9) and gained on one (+0.2): a short sound
//            followed by silence is mostly a blip before the note, which begins where the audio said (as 'clash').
//            Without the silence test the same sets.
//   'near'   the audio's time inside its own sound and within NEAR of its start: the press goes to the sound's start,
//            solid. Measured: 60% more solid heads (app reader vector 678 -> 1081), each right a little less often
//            (94.7 -> 93.8%), the dotted ones less (84.5 -> 82.5%), within 100 ms 73.7 -> 72.5. Not the default.
//   'agree'  ... anywhere inside its own sound: right note 85.0 -> 80.8 (app reader vector): the second of a repeated note the
//            segmenter MERGED sits inside the first one's sound, and the audio had it right. Dead end.
//   'next'   the audio's time inside the sound just before or after its own at the same pitch: today's press. -0.2 to -0.9.
//   'clash'  ... where another head's press is in that sound too (unclashed below): -0.4 to -0.7; all 28 changed heads on
//            vector+raster were right before and wrong after (sounds under 0.1 s: the segmenter had split one note). Dead end.
const KEEP = 'repeat+reach';
const SAME_SOUND = 1e-3;
const NEAR = 0.05;
function soundsOf(heard) {
  return (heard ?? []).filter((n) => Number.isFinite(n?.start) && Number.isFinite(n?.end)).sort((a, b) => a.start - b.start);
}
function keptSound({ click, span, head, base, sounds, keep }) {
  if (!keep || keep === 'none' || !click?.estimated || !span || !Number.isFinite(span.start) || !exact(span, head)) return null;
  if (!('sure' in click)) return null; // placed by the line, not from the audio: the old rules hold
  const rules = new Set(keep.split('+'));
  const own = sounds.find((n) => Math.abs(n.start - span.start) < SAME_SOUND);
  const end = own ? Math.max(own.end, span.start + SAME_SOUND) : span.start + SAME_SOUND;
  const t = click.start;
  const both = { start: span.start, estimated: false, own: true, rule: 'agree' };
  if (rules.has('agree') && t >= span.start - SAME_SOUND && t < end) return both;
  if (rules.has('near') && Math.abs(t - span.start) <= NEAR && t < end) return both;
  const k = own ? sounds.indexOf(own) : -1;
  const inside = (n) => n && n !== own && t >= n.start - SAME_SOUND && t < n.end;
  const next = [sounds[k - 1], sounds[k + 1]].filter((n) => k >= 0 && n && n.midi === own.midi);
  if (rules.has('next') && next.some(inside)) return { start: span.start, estimated: !!base?.estimated, own: true, rule: 'today' };
  return null;
}

// 'repeat': A NOTE REPEATED AT ONE PITCH, HEARD AS SEPARATE SOUNDS. Two heads one after the other that the pairing heard,
// each at its exact pitch, on two heard sounds of that pitch one after the other, each at least MIN_SOUND long; the first
// head's press is in its sound (from NEAR before its start: the attack snap moves it a little); the second's is a guess from the audio that falls inside the FIRST sound. The
// frames cannot see where a repeated pitch starts again (no rise), the segmenter could (it heard two sounds), so the second
// head keeps its own sound. Forward, so a run of them goes back one after the other. Not a rule on fragments: a sound under
// MIN_SOUND is where the segmenter split one note, and there the audio's time was the right one (design e2e, the 'clash'
// rule that had no length or neighbour test lost 28 sure heads on 2217-2222 vector+raster and gained none).
// `spans[k]`: the pairing's exact sound of row k or null; `guess(k)`: row k is a time from the audio that may go back.
const MIN_SOUND = 0.1;
function repeatsKept(spans, rows, sounds, guess, back) {
  const soundAt = (span) => (span ? sounds.findIndex((n) => Math.abs(n.start - span.start) < SAME_SOUND) : -1);
  for (let k = 1; k < rows.length; k += 1) {
    if (!rows[k] || !rows[k - 1] || !guess(k)) continue;
    const i = soundAt(spans[k]);
    const j = soundAt(spans[k - 1]);
    if (i < 1 || j !== i - 1) continue;
    const [a, b] = [sounds[j], sounds[i]];
    if (a.midi !== b.midi || a.end - a.start < MIN_SOUND || b.end - b.start < MIN_SOUND || a.end > b.start + SAME_SOUND) continue;
    if (!(rows[k - 1].start >= a.start - NEAR && rows[k - 1].start < a.end && rows[k - 1].start <= rows[k].start)) continue;
    // …or a little INTO its own sound: the repeats option (gap-path.js `repeats`, on in every scan route since wave 4) puts a
    // repeated note on its re-attack, a few ms after the segmenter's start of the same sound (the trace's window is two
    // periods long: 8 ms on the browser check's B3s). Two readings of one re-attack that agree are not a guess; before this
    // the rule missed them, so a repeat the segmenter heard as its own sound was pressed as a guess and its ring said
    // 'place a guess' instead of judging the note (scan-review-check: 'not judged, and why', ring 11, after 6649944).
    if (rows[k].start >= a.start - SAME_SOUND && rows[k].start < b.start + NEAR) rows[k] = back(k);
  }
}

// 'sound': A GUESS FROM THE AUDIO JUST OUTSIDE THE HEAD'S OWN SOUND. The gap path places a note on 186 ms frames, so the
// most its time can be out is half a frame (attack-snap.js BOUNDS, the same reach): a time that close to the sound the
// pairing heard this head at, at its exact pitch, but outside it, is that sound placed off by the frame and not another
// note. It goes to the sound's start (today's press for it). Without this a press on a clean take played silence or the
// tail of the note before (the review of 9694fc9: tools/zz-rev-repeat at 0.08-0.4 s a note, 1-14 of 24 rings with no
// verdict, against 0 for today's press; heads that were not repeats 4-9 ms early in the gap before their sound, repeats
// shorter than MIN_SOUND inside the sound before). A guess INSIDE its own sound is left where the audio put it ('agree'
// above, a dead end), and so is one further off than the frame could be out.
// `spans[k]`: the pairing's exact sound of row k where row k is a guess from the audio, else null.
// 'late' is the same rule on the far side only: a guess past the END of its own sound and within the reach of its start
// (a sound shorter than the reach), which a press would miss altogether.
const REACH = 0.186 / 2;
function ownSoundReached(spans, rows, sounds, back, reach = REACH, side = 'both') {
  for (const [k, span] of spans.entries()) {
    if (!span || !rows[k] || !Number.isFinite(span.start)) continue;
    const own = sounds.find((n) => Math.abs(n.start - span.start) < SAME_SOUND);
    const end = own ? Math.max(own.end, span.start + SAME_SOUND) : span.start + SAME_SOUND;
    const t = rows[k].start;
    if (t >= span.start - SAME_SOUND && t < end) continue;
    // 'late': past the end of its own sound and in SILENCE, where a press plays nothing until the next note begins
    if (side === 'late' && (t < end || sounds.some((n) => t >= n.start - SAME_SOUND && t < n.end))) continue;
    if (Math.abs(t - span.start) <= (reach ?? REACH)) rows[k] = back(k);
  }
}

// 'reach' THE TIME STAYS, THE RING IS TOLD WHICH SOUND THE PRESS ARRIVES AT. A guess from the audio a little BEFORE the
// sound the pairing heard its head at (exact pitch), by no more than the frame could be out, plays that sound within the
// reach: its row carries `toward` = that sound's start, and note-verdict.js pressSound takes the paired sound as the one the
// press goes to (unsure: a wrong note may say so, the cents are not judged). Moving the TIME there instead ('sound' above)
// gave the same rings a verdict and cost real takes 4-6 points within 100 ms (the segmenter's starts are late), so here
// nothing moves. Run after the order rule, on the final times.
// …AND A HEAD WHOSE NAME THE READER ONLY ESTIMATED (`exactly[k]` 'estimated': no sure `midi`, the clef alone, a key not read)
// that the pairing heard at another pitch is reached the same way where its paired sound is the NEXT sound to begin after
// the press, so the press plays into nothing else first. Its ring can only say grey 'the name on the page is a guess'
// (note-verdict.js judgeNote), never wrong or a colour. Before this only heads heard at their exact pitch were, and on the
// app's reader (names from the clef alone: 7% of heads exact) a guess 0-93 ms before its own sound had no ring where
// today's press, at the sound's start, had one: design e2e 2217-2222, app reader, of the rings the hybrid gave a time
// 61.4% (vector) could be judged against 75.8% for today's press, and 798 of the 1024 without were pressed on the right
// note (wave 4 scan-aligner REPORT). No time moves. NOT for a SURE name heard at another pitch (`exactly[k]` false): that is
// a real disagreement, and judging the paired sound put a wrong / near / 8ve mark on 168 more heads read at their true
// pitch on the strip reader's vector pages (130 -> 298; today's press 151). Without the next-to-begin test, or with a
// reach of a whole frame, the rings reached were the true note less often (88% and 79% against 91%): not taken.
// `exactly` absent (the path with jumps): exact heads only, as before.
function reachingOwn(spans, rows, sounds, reach = REACH, exactly = null) {
  for (const [k, span] of spans.entries()) {
    const row = rows[k];
    if (!span || !row || !Number.isFinite(span.start)) continue;
    const t = row.start;
    if (!(t < span.start - SAME_SOUND && span.start - t <= (reach ?? REACH))) continue;
    if (exactly && exactly[k] !== true && !(exactly[k] === 'estimated' && nextToBegin(sounds, t, span.start))) continue;
    row.toward = span.start;
  }
}
// no heard sound begins from the press up to `start` (and the sounds are known at all)
const nextToBegin = (sounds, t, start) => sounds?.length > 0
  && !sounds.some((n) => n.start >= t - SAME_SOUND && n.start < start - SAME_SOUND);

// THE FIRST HALF FRAME OF THE TAKE. The frames are 186 ms long and the first one is centred at half that (REACH), so the
// audio cannot put a note earlier than 93 ms: a take whose first note starts at once (a recording begun on the note, the
// browser check's fast take at 0.1 s a note) had that note placed at 93 ms, in the silence after its own 90 ms sound,
// and a press there played the next note (scan-review-check: 'a fast take: every ring answers', ring 0, failing under
// the hybrid; the clean-tone unit test's one allowed ring). A guess at or before the first frame's centre whose paired
// sound began earlier is that sound: its start, still a guess. Nowhere else does a time move. Real design takes start
// later than this (0 heads changed, design e2e).
// THE PATH WITH JUMPS TOO (jumpsOfPack, wave 4 scanfix): it became the default on pages the strip reader read (16a9194),
// its frames are the gap path's, and the browser check's fast take lost ring 0 the same way (0.093 s, after its 0.09 s
// sound). Heads with one time only; a head played more than once keeps its times.
function beforeFirstFrame(heard, rows) {
  for (const [k, row] of rows.entries()) {
    const span = heard[k];
    if (!row?.estimated || !Number.isFinite(span?.start) || row.start > REACH + SAME_SOUND) continue;
    if (span.start < row.start - SAME_SOUND) rows[k] = { ...row, start: span.start };
  }
}

// 'clash': TWO HEADS ON ONE SOUND. A guess the audio put inside the sound just before (or after) the one the pairing heard
// its head at, at the same pitch, where another head's press already sits in that sound, goes back to the pairing's sound.
// The four B3s above: each re-solved head sat in the sound of the head before it. A head the gap path moved off a slip of
// the pairing in a run of one pitch lands in a sound nobody else holds, and keeps the audio's time. Forward through the
// rows for the sound before, backward for the sound after, so a run of them is put back one after the other.
// `spans[k]`: the pairing's exact sound of row k where row k is a guess that may go back, else null.
function unclashed(spans, rows, sounds, back) {
  const holds = (n, j) => rows[j] && rows[j].start >= n.start - SAME_SOUND && rows[j].start < n.end;
  const soundAt = (span) => sounds.findIndex((n) => Math.abs(n.start - span.start) < SAME_SOUND);
  const pass = (order, step) => {
    for (const k of order) {
      const span = spans[k];
      if (!span || !rows[k]) continue;
      const i = soundAt(span);
      const n = sounds[i + step];
      if (i < 0 || !n || n.midi !== sounds[i].midi) continue;
      if (!(rows[k].start >= n.start - SAME_SOUND && rows[k].start < n.end)) continue;
      if (rows.some((_, j) => j !== k && holds(n, j))) { rows[k] = back(k); spans[k] = null; }
    }
  };
  const ks = rows.map((_, k) => k);
  pass(ks, -1);
  pass(ks.reverse(), 1);
}

// THE ORDER RULE OF THE PRESS (keepOrder above), as far as a path that may go back allows it: a GUESS between two solid
// heads of one staff that are themselves in order (no jump between them) is kept between them, and the guesses there do
// not go back from one to the next. Solid times and heads played more than once are never moved; where the solid
// neighbours go back (the path jumped there) nothing is touched. Without it the path's guesses went back along a row 0-4
// times a take (app reader; the review of 9afcd14).
export function guessesInOrder(out, heads, cols = columnsOf(heads)) {
  const single = (i) => out[i] && !out[i].times;
  const sameStaff = (a, b) => heads[a].page === heads[b].page && heads[a].staff === heads[b].staff;
  let p = null; // the last solid single head on this staff
  for (let i = 0; i < heads.length; i += 1) {
    if (p !== null && !sameStaff(p, i)) p = null;
    if (!single(i)) { if (out[i]) p = null; continue; }
    if (out[i].estimated) continue;
    if (p !== null && out[p].start <= out[i].start) {
      let soFar = out[p].start;
      const [from, to] = [out[p].start, out[i].start];
      const across = cols[i] - cols[p];
      for (let k = p + 1; k < i; k += 1) {
        if (!single(k)) continue;
        const r = out[k];
        if (r.start < from || r.start > to) r.start = from + (across > 0 ? (cols[k] - cols[p]) / across : 0) * (to - from);
        r.start = Math.max(soFar, r.start);
        soFar = r.start;
      }
    }
    p = i;
  }
}

// 'jumps': one path through the WHOLE page (jump-path.js), in printed order, which may begin and stop anywhere, go back
// and skip: the page's other movements and phantom heads are notes nobody played, a repeat is a jump back. It gives a head
// every time it was played (`times`, earliest first: the press goes to the first) and null to a head it does not believe
// was played. WHO MAY REFUSE THE TAKE (`refuse`):
//   'both'   (default) the pairing must have placed the take (pairNotes, 'old' or 'path') AND the path must believe it;
//   'jumps'  the path's belief alone (a take the pairing refused is still asked);
//   'either' the path's answer where it believes the take, else the old answer above where the pairing placed it.
function jumpsOfPack(pack) {
  const { heads, options } = pack;
  const nothing = () => heads.map(() => null);
  const refuse = options.refuse ?? 'both';
  const placed = options.placed && pack.spans.length > 0;
  const fallback = () => (refuse === 'either' && placed ? clicksOfPack({ ...pack, options: null }) : nothing());
  if (refuse === 'both' && !placed) return nothing();
  const shift = options.shift ?? 0;
  // the pitch the pairing took each head for, first pass that reached it (where the pairing placed the take)
  const taken = new Map();
  if (placed && options.taken !== false) {
    (pack.passes ?? []).forEach((p, pass) => {
      for (let at = p.from; at <= p.to; at += 1) {
        const m = takenAt(pack.passes, pass, at);
        if (m !== null && !taken.has(at)) taken.set(at, m);
      }
    });
  }
  // names 'heard': an estimated head is also asked at the pitch of the sound the pairing put on it, where that is a
  // semitone or two from its estimated name (an accidental or a key the reader did not read), and at the page's own name
  // where the pairing took it for another; nothing for a head with a sure name, nor for one the pairing did not reach
  const near = new Map();
  if (options.names === 'heard' && placed) {
    for (const s of pack.spans) {
      if (!Number.isFinite(s.midi)) continue;
      if (!near.has(s.headIndex)) near.set(s.headIndex, new Set());
      near.get(s.headIndex).add(s.midi);
    }
  }
  const list = [];
  heads.forEach((head, i) => {
    const p = pitchOfHead(head, options.names === 'heard' ? 'clef' : options.names ?? 'clef', shift, taken.get(i) ?? null);
    if (!p) return;
    if (options.names === 'heard' && !Number.isFinite(head.midi)) {
      const alts = new Set();
      for (const m of near.get(i) ?? []) if (m !== p.midi && Math.abs(m - p.midi) <= 2) alts.add(m);
      if (Number.isFinite(head.matchMidi) && head.matchMidi - shift !== p.midi) alts.add(head.matchMidi - shift);
      if (alts.size) p.alts = [...alts];
    }
    list.push({ i, ...p });
  });
  const heard = options.heard ?? [];
  if (list.length < 2 || heard.length < 2) return fallback();
  const asked = list.map(({ i }) => heads[i]);
  const columns = options.written ? writtenColumns(asked) : columnsOf(asked);
  let notes = notesOf(list, columns);
  let estimate = estimateOf;
  if (options.written) {
    // the path alone goes by the written lengths; the estimate it starts from keeps the columns the pairing was made for
    // (with the lengths there too: design plain 92.09 against 92.37)
    const open = openAfter(asked, columns);
    notes = notesOf(list, writtenSteps(asked, columns)).map((n, k) => ({ ...n, column: columns[k], ...(open[columns[k]] ? { open: true } : {}) }));
    estimate = (h, part, pins) => estimateOf(h, part.map((n) => ({ ...n, onsetBeats: n.column })), pins);
  }
  // a part written for another transposition (as the notation route does it): the path listens for what was played
  const { offset } = estimateOffset(heard, notes, { nearMiss: true });
  if (offset) notes = notes.map((n) => ({ ...n, midi: n.midi + offset, ...(n.alts ? { alts: n.alts.map((m) => m + offset) } : {}) }));
  // what the press would say without the audio, where the pairing placed the take: the path's baseline for a whole take
  // (where it did not: the estimate of the notation route, the take paired with these notes alone; with no baseline a take
  // the path believes whole had no anchor and every head came back null)
  const old = placed ? clicksOfPack({ ...pack, options: null }) : null;
  const baseline = old
    ? list.map(({ i }) => (old[i] ? { start: old[i].start, estimated: old[i].estimated } : { start: null, estimated: true }))
    : estimate(heard, notes).map(({ start, estimated }) => ({ start: Number.isFinite(start) ? start : null, estimated }));
  const pitches = [...new Set(notes.flatMap((n) => [n.midi, ...(n.alts ?? [])]))].sort((a, b) => a - b);
  const evidence = options.evidenceOf?.(pitches);
  const { clicks, stats } = jumpClicks({
    samples: options.audio.samples, sampleRate: options.audio.sampleRate, notes, heard,
    baseline, baselineOf: estimate, options: options.jumps, ...(evidence ? { evidence } : {}),
  });
  options.onStats?.({ ...stats, offset });
  if (!clicks.some((c) => Number.isFinite(c.start))) return fallback();
  const out = nothing();
  // the hybrid's rules (KEEP above) on the path's guesses: 'repeat' (the default) below, 'next' / 'near' here, 'clash' after
  const rules = (options.keep ?? KEEP).split('+').filter((r) => r === 'next' || r === 'near');
  const keep = rules.length && placed ? soundsOf(options.heard) : null;
  const spansOf = new Map();
  if (keep) for (const s of pack.spans) if (exact(s, heads[s.headIndex])) (spansOf.get(s.headIndex) ?? spansOf.set(s.headIndex, []).get(s.headIndex)).push(s);
  const kept = (i, t) => {
    if (!t.estimated || !keep) return t;
    for (const span of spansOf.get(i) ?? []) {
      const back = keptSound({ click: { start: t.start, estimated: true, sure: null }, span, head: heads[i], base: null, sounds: keep, keep: rules.join('+') });
      if (back) return { start: back.start, estimated: back.rule === 'agree' ? false : !(old?.[i] && !old[i].estimated && Math.abs(old[i].start - span.start) < SAME_SOUND) };
    }
    return t;
  };
  list.forEach(({ i }, k) => {
    const c = clicks[k];
    if (!Number.isFinite(c.start)) return;
    const all = (c.playings?.length ? c.playings : [{ start: c.start, estimated: !!c.estimated }]).map((t) => kept(i, t));
    out[i] = { start: all[0].start, estimated: all[0].estimated, ...(all.length > 1 ? { times: all } : {}) };
  });
  if (placed && (options.keep ?? KEEP).split('+').includes('repeat')) {
    const firstSpan = (i) => pack.spans.find((sp) => sp.headIndex === i && exact(sp, heads[i])) ?? null;
    const one = out.map((c) => (c && !c.times ? c : null));
    repeatsKept(one.map((c, i) => (c ? firstSpan(i) : null)), one, soundsOf(options.heard), (i) => one[i].estimated, (i) => {
      const span = firstSpan(i);
      return { start: span.start, estimated: !(old?.[i] && !old[i].estimated && Math.abs(old[i].start - span.start) < SAME_SOUND) };
    });
    one.forEach((c, i) => { if (c) out[i] = c; });
  }
  if (placed && (options.keep ?? KEEP).split('+').includes('sound')) {
    const firstSpan = (i) => pack.spans.find((sp) => sp.headIndex === i && exact(sp, heads[i])) ?? null;
    const one = out.map((c) => (c && !c.times ? c : null));
    ownSoundReached(one.map((c, i) => (c?.estimated ? firstSpan(i) : null)), one, soundsOf(options.heard), (i) => {
      const span = firstSpan(i);
      return { start: span.start, estimated: !(old?.[i] && !old[i].estimated && Math.abs(old[i].start - span.start) < SAME_SOUND) };
    }, options.reach);
    one.forEach((c, i) => { if (c) out[i] = c; });
  }
  if (placed && (options.keep ?? KEEP).split('+').includes('late')) {
    const firstSpan = (i) => pack.spans.find((sp) => sp.headIndex === i && exact(sp, heads[i])) ?? null;
    const one = out.map((c) => (c && !c.times ? c : null));
    ownSoundReached(one.map((c, i) => (c?.estimated ? firstSpan(i) : null)), one, soundsOf(options.heard), (i) => {
      const span = firstSpan(i);
      return { start: span.start, estimated: !(old?.[i] && !old[i].estimated && Math.abs(old[i].start - span.start) < SAME_SOUND) };
    }, options.reach, 'late');
    one.forEach((c, i) => { if (c) out[i] = c; });
  }
  if (placed && (options.keep ?? KEEP).split('+').includes('clash')) {
    const one = out.map((c) => (c && !c.times ? c : null));
    const firstSpan = (i) => (spansOf.get(i) ?? pack.spans.filter((s) => s.headIndex === i && exact(s, heads[i])))[0] ?? null;
    unclashed(one.map((c, i) => (c?.estimated ? firstSpan(i) : null)), one, soundsOf(options.heard), (i) => {
      const span = firstSpan(i);
      return { start: span.start, estimated: !(old?.[i] && !old[i].estimated && Math.abs(old[i].start - span.start) < SAME_SOUND) };
    });
    one.forEach((c, i) => { if (c) out[i] = c; });
  }
  // the first half frame of the take, as under the hybrid (beforeFirstFrame): the path's frames are the same 186 ms
  if (placed) {
    const firstSpan = (i) => pack.spans.find((sp) => sp.headIndex === i) ?? null;
    const one = out.map((c) => (c && !c.times ? c : null));
    beforeFirstFrame(one.map((c, i) => (c ? firstSpan(i) : null)), one);
    one.forEach((c, i) => { if (c) out[i] = c; });
  }
  const cols = options.written ? writtenColumns(heads) : columnsOf(heads);
  if (options.order !== false) guessesInOrder(out, heads, cols);
  if (options.written) chordTimes(out, heads, cols);
  if (placed && (options.keep ?? KEEP).split('+').includes('reach')) {
    const firstSpan = (i) => pack.spans.find((sp) => sp.headIndex === i && exact(sp, heads[i])) ?? null;
    reachingOwn(out.map((c, i) => (c?.estimated && !c.times ? firstSpan(i) : null)), out, null, options.reach);
    if ((options.keep ?? KEEP).split('+').includes('each')) reachingEach(out, pack.spans, heads, options.reach);
  }
  return out;
}

// A CHORD IS ONE MOMENT (option `written`). Two heads of a chord could have two answers: a head the reader found and could not
// name is not asked of the audio (no pitch to listen for), so a press on it said 'not found in this take' beside a chord that
// was; and where one note of the chord was heard, a mate that was not kept its place on the line of the ink's columns, between
// that chord and the next note. Both get the times of the chord, from its heard note where there is one, as guesses. A head
// without a name that stands alone keeps null (placing it between its neighbours was built and bought 3 heads in 15090).
function chordTimes(out, heads, cols) {
  const timed = new Map();
  out.forEach((c, i) => { if (c && (!timed.has(cols[i]) || (timed.get(cols[i]).estimated && !c.estimated))) timed.set(cols[i], c); });
  const each = (c) => c.times ?? [{ start: c.start, estimated: c.estimated }];
  heads.forEach((h, i) => {
    const c = timed.get(cols[i]);
    const named = Number.isFinite(h.midi) || Number.isFinite(h.matchMidi);
    if (!c || c === out[i] || (named && !out[i])) return;
    const own = out[i] ? each(out[i]) : [];
    const chord = each(c);
    if (own.length && own.length !== chord.length) return;
    // time by time: what was heard stays, a guess goes to what the chord was heard at
    const times = chord.map((t, j) => (own[j] && (!own[j].estimated || t.estimated) ? own[j] : { start: t.start, estimated: true }));
    out[i] = { ...(out[i] ?? {}), ...times[0], ...(times.length > 1 ? { times } : {}) };
  });
}

// 'each' (with 'reach'; the path with jumps): THE REACH RULE ON EVERY TIME THROUGH OF A HEAD PLAYED MORE THAN ONCE. 'reach'
// above leaves those heads out: it knows one sound per head (the first the pairing heard it at). Here each time through
// that is a guess is matched to the sound of the head's own pitch the pairing heard it at that BEGINS within the reach after
// it (one of the head's spans, any pass): the time stays, the time through carries `toward`, and note-verdict.js judges
// the sound it plays into (unsure), as for a head played once. No time moves (design e2e: every press time identical).
// Wave 6 presses (~/data/sync-bench/wave6/presses/REPORT.md), design 2217-2222, strip reader, five page kinds, sure heads whose
// press goes to no sound: 40.8 -> 30.1 % ('each' alone), 21.4 % with scanVerdicts playing 'sounded'. OFF (KEEP above): with
// 'sounded' the colours it adds read |p90| 11.6 c against the base's 10.1 c, over the scan tuning rule's bar.
// Wave 7 sounded (~/data/sync-bench/wave7/sounded/REPORT.md): with 'sounded' fixed 10.9 c vs 10.1, and the known-detune
// bench's shift error p90 of the added colours 12.6 c vs 3.3: still off. No press time moves (178212 heads compared).
function reachingEach(out, spans, heads, reach = REACH) {
  for (const [i, c] of out.entries()) {
    if (!c?.times) continue;
    const own = spans.filter((sp) => sp.headIndex === i && exact(sp, heads[i]));
    if (!own.length) continue;
    for (const t of c.times) {
      if (!t.estimated || Number.isFinite(t.toward)) continue;
      const to = own.filter((sp) => sp.start > t.start + SAME_SOUND && sp.start - t.start <= (reach ?? REACH))
        .sort((a, b) => a.start - b.start)[0];
      if (to) t.toward = to.start;
    }
    if (Number.isFinite(c.times[0].toward)) c.toward = c.times[0].toward;
  }
}
