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
    heads: (heads ?? []).map(({ page, staff, x, space, aspect, matchMidi, midi }) => ({
      page, staff, x, space, aspect, matchMidi, ...(aligned ? { midi: Number.isFinite(midi) ? midi : null } : {}),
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
  const clicks = hybrid
    ? hybridOf({ timeOf, part, columns, options, taken: list.map(({ at, pass }) => takenAt(passes, pass, at)) })
    : clickTimesOf({ bridge: { timeOf }, heads: part, positions: columns });
  const rows = clicks.map((click, k) => {
    if (!Number.isFinite(click?.start) || skipped.has(k)) return null;
    // NOT UNDER THE HYBRID (`own`, default off there): it re-places a heard note on purpose where the audio does not confirm
    // the sound's start, and giving the sound back undid it (design e2e, 2217+2220 vector: right note 80.0 with, 85.9 without)
    const own = (options?.own ?? !hybrid) && !!click.estimated && exact(heard[k], part[k]);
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


// ---------------------------------------------------------------------------------------------------------------------
// THE ALIGNER CHOICE ON A SCANNED PAGE (option `scan-aligner`, aligner-option.js; 'old', the default, is everything above).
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
function hybridOf({ timeOf, part, columns, options, taken }) {
  const old = clickTimesOf({ bridge: { timeOf }, heads: part, positions: columns });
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
  const columns = columnsOf(list.map(({ i }) => heads[i]));
  let notes = notesOf(list, columns);
  // a part written for another transposition (as the notation route does it): the path listens for what was played
  const { offset } = estimateOffset(heard, notes, { nearMiss: true });
  if (offset) notes = notes.map((n) => ({ ...n, midi: n.midi + offset, ...(n.alts ? { alts: n.alts.map((m) => m + offset) } : {}) }));
  // what the press would say without the audio, where the pairing placed the take: the path's baseline for a whole take
  // (where it did not: the estimate of the notation route, the take paired with these notes alone; with no baseline a take
  // the path believes whole had no anchor and every head came back null)
  const old = placed ? clicksOfPack({ ...pack, options: null }) : null;
  const baseline = old
    ? list.map(({ i }) => (old[i] ? { start: old[i].start, estimated: old[i].estimated } : { start: null, estimated: true }))
    : estimateOf(heard, notes).map(({ start, estimated }) => ({ start: Number.isFinite(start) ? start : null, estimated }));
  const pitches = [...new Set(notes.flatMap((n) => [n.midi, ...(n.alts ?? [])]))].sort((a, b) => a - b);
  const evidence = options.evidenceOf?.(pitches);
  const { clicks, stats } = jumpClicks({
    samples: options.audio.samples, sampleRate: options.audio.sampleRate, notes, heard,
    baseline, baselineOf: estimateOf, options: options.jumps, ...(evidence ? { evidence } : {}),
  });
  options.onStats?.({ ...stats, offset });
  if (!clicks.some((c) => Number.isFinite(c.start))) return fallback();
  const out = nothing();
  list.forEach(({ i }, k) => {
    const c = clicks[k];
    if (!Number.isFinite(c.start)) return;
    const all = c.playings?.length ? c.playings : [{ start: c.start, estimated: !!c.estimated }];
    out[i] = { start: all[0].start, estimated: all[0].estimated, ...(all.length > 1 ? { times: all } : {}) };
  });
  return out;
}
