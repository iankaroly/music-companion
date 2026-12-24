// The join between a notehead on a photograph and a moment in the recording.
//
// Both halves of this have existed for a while and nothing put them together.
// scan-view.js:pairNotes says WHICH notehead each played note landed on — by
// pitch through alignScore where the page read its own clef, by contour
// through findStart where it did not. notes.js:closeCurrent says WHEN each
// played note happened: `start` and `end`, in seconds in the recording. So the
// answer to "when was this notehead played" is one hop through the pairing and
// the answer to "which notehead is sounding now" is the same hop backwards,
// and neither was available to anything.
//
// What that unlocks is the whole point of the scanned side: follow-along on a
// photograph (score-view.js already does it on engraved SVG — `paint` lights
// the sounding notehead off exactly this kind of map), click-a-notehead-to-hear
// -that-moment (buildEmphasizedClip wants targetStart and targetEnd in
// recording seconds, which is what this hands out), and a playhead that means
// something on a page made of pixels.
//
// WHAT THIS MODULE REFUSES TO DO, AND WHY
//
// It does not align. It is handed a pairing and joins it to time. Putting an
// alignment in here would be the second copy of alignByPitch in the tree, and
// the two would drift; worse, it would hide the one thing a caller most needs
// to see, which is that the pairing has its own idea of confidence and its own
// refusal (`placed: false`) that this module must PROPAGATE rather than paper
// over.
//
// It does not guess. Rule 3 of CLAUDE.md is that null propagates and is never
// defaulted, and here that has teeth in four separate places, all of which
// happen on real pages:
//
//   - A notehead nobody played has NO TIME. The reader finds roughly one head
//     in seven that is not there, and a take rarely covers a whole page
//     anyway. `timeOf` returns null and `timesOf` returns an empty array. It
//     does not return the time of the nearest head that WAS played, which is
//     the plausible guess that would make a follow-along look smooth and lie
//     about which note you are hearing.
//   - A moment with nothing sounding has NO HEAD. Between two notes, before
//     the first and after the last, `headAt` returns null. It does not hold
//     the last head lit, because "the note you played four seconds ago" and
//     "the note you are playing" are different claims and only one of them is
//     true.
//   - A played note that landed on no notehead has no head either. That is the
//     reader having MISSED a head, and it is counted (`unheard`) rather than
//     attached to whichever head is nearest in time.
//   - A pairing that refused (`placed: false`) yields a bridge where every
//     answer is null. Not a throw, and not an empty object a caller could
//     mistake for "not loaded yet" — a real structure that says no to every
//     question, so that a UI written against it says "I could not tell where
//     this take is on the page" without a special case.

// A head may be visited more than once — see `timesOf`. The array is the API
// even where the reader can only ever fill one slot of it, because the day
// repeats are expanded is not the day to change every caller.
import { hybridClicks } from './gap-path.js';
import { jumpClicks } from './jump-path.js';
import { alignScore, estimateOffset, soundingAttempt } from './align-score.js';

const NEVER = Object.freeze([]);

// The pairing's marks carry a COPY of the head, spread with `...`. All three
// of pairNotes' routes now also carry `headIndex` — the aligner's own answer to
// "which notehead", which used to die inside `marks.push({ ...heads[id], … })`
// because the spread takes the HEAD and not the window entry. Where that index
// is present and CHECKS OUT the join is free; where it is missing (a hand-built
// pairing in a test, an older mark) the head is found again by place.
//
// It is found on the exact triple (page, x, y), with no tolerance at all,
// because those three fields were copied by value out of the very object being
// searched for — this is an identity test wearing different clothes, not a
// nearest-neighbour search, and a tolerance would only let it match the WRONG
// head on a page where two heads sit at the same place.
//
// MEASURED, on the Bach opening fixture: 32 of 32 marks join, every one to the
// head at its own index. On the wrong-piece fixture 20 of 20 join. Both still
// join to the same indices with the carried index in front of the place-join,
// which is the check that says the two agree rather than the new one merely
// being quieter.
function indexHeads(heads) {
  const byIdentity = new Map();
  const byPlace = new Map();
  const ambiguous = new Set();
  for (const [i, head] of heads.entries()) {
    if (!head) continue;
    if (!byIdentity.has(head)) byIdentity.set(head, i);
    const key = `${head.page ?? 0}|${head.x}|${head.y}`;
    if (byPlace.has(key)) ambiguous.add(key);
    else byPlace.set(key, i);
  }
  return { byIdentity, byPlace, ambiguous };
}

// The carried index, BELIEVED ONLY WHERE IT CAN BE CHECKED.
//
// `heads` and `pairing` arrive as separate arguments and nothing makes them the
// same page reading — a caller can hand this a mark list built against one
// layout and a heads array built against another, and an index taken on trust
// would then be a span attributed to a notehead nobody looked at. That is the
// silent misattribution the rest of this module spends forty lines refusing, so
// the index is only used when the head it points at is the head the mark itself
// is a copy of, on the same exact triple the place-join matches on. Where it
// disagrees it is thrown away rather than preferred, and the place-join answers
// — which is also what makes this change impossible to notice from outside.
function carried(heads, mark) {
  const at = mark?.headIndex;
  if (!Number.isInteger(at) || at < 0 || at >= heads.length) return -1;
  const head = heads[at];
  if (!head) return -1;
  if ((head.page ?? 0) !== (mark.page ?? 0)) return -1;
  if (head.x !== mark.x || head.y !== mark.y) return -1;
  return at;
}

function lookup(index, head) {
  if (head === null || head === undefined) return -1;
  if (typeof head === 'number') return Number.isInteger(head) ? head : -1;
  const direct = index.byIdentity.get(head);
  if (direct !== undefined) return direct;
  const key = `${head.page ?? 0}|${head.x}|${head.y}`;
  // Two heads at the same place is not a head this can answer for. Saying
  // "one of these two" is the defaulting rule 3 forbids.
  if (index.ambiguous.has(key)) return -1;
  const found = index.byPlace.get(key);
  return found === undefined ? -1 : found;
}

// A bridge that says no to everything, for a take that could not be placed.
//
// Every field is present and every answer is null, so the caller that draws a
// follow-along needs no branch for "there is no pairing" — it asks the same
// questions and gets nulls, and rule 3 holds without anybody having to
// remember it.
//
// `silent` and `unheard` are FILLED IN rather than left empty, and that is the
// same rule wearing different clothes. Empty ones would read as "no notehead
// went unplayed" and "every note you played found a head", which are the two
// most confident sentences this structure can say and both of them false on a
// take nobody could place. A panel rendering "12 of 32 noteheads were never
// played" off those fields has to get the refusal right without asking a
// second question, or the branch this function exists to remove comes back.
function refused(why, heads = [], played = []) {
  return {
    placed: false,
    why: why ?? null,
    spans: [],
    // Nothing was placed, so nothing was heard and every head is silent.
    unheard: played.map((note, playedIndex) => ({ played: note, playedIndex })),
    silent: heads.map((_, i) => i),
    unjoined: 0,
    timesOf: () => NEVER,
    timeOf: () => null,
    headAt: () => null,
  };
}

export function syncTake({ heads, played, pairing } = {}) {
  const all = heads ?? [];
  const take = played ?? [];
  if (!pairing) return refused('no pairing was made', all, take);
  // The pairing's own refusal, carried through unchanged. pairByShape returns
  // this when findStart could not say where the take begins, and its `why` is
  // the sentence a UI should be showing.
  if (pairing.placed === false || !pairing.marks?.length) {
    return refused(pairing.why ?? 'the take could not be placed on these pages', all, take);
  }

  const index = indexHeads(all);
  const spans = [];
  const heard = new Set();
  let unjoined = 0;

  for (const mark of pairing.marks) {
    const note = mark?.note;
    const found = carried(all, mark);
    const headIndex = found >= 0 ? found : lookup(index, mark);
    // A mark whose head cannot be found is dropped and COUNTED, never guessed
    // at. A span attributed to the wrong notehead is a specific false claim
    // about a specific note, and this module exists to make such claims.
    if (headIndex < 0 || headIndex >= all.length) { unjoined += 1; continue; }
    // A played note with no start or end is not a moment. The segmenter always
    // gives both (notes.js:closeCurrent builds them from the frame times), but
    // a note that has been to the store and back is a copy, and a copy that
    // lost a field must not become a span at time zero.
    if (!Number.isFinite(note?.start) || !Number.isFinite(note?.end)) { unjoined += 1; continue; }

    // The mark's own index is CHECKED against this take before it is believed.
    //
    // `played` and `pairing` arrive as separate arguments, and `mark.index` was
    // counted by pairNotes against whichever array IT was handed. Pass a
    // different one — a take round-tripped through the store, a filtered copy,
    // the wrong session's notes — and every span would carry an index pointing
    // at a different note from its own `span.played`, while `heard` marked the
    // wrong note as placed, so `unheard` would name notes that WERE played and
    // omit ones that were not. Silent misattribution, which is the one thing
    // this module refuses everywhere else. So the index is used only where it
    // lands on this note; otherwise the note is looked up, and where it is not
    // in this take at all the index is null rather than a number.
    const claimed = Number.isInteger(mark.index) ? mark.index : -1;
    const playedIndex = take[claimed] === note ? claimed : take.indexOf(note);
    if (playedIndex >= 0) heard.add(playedIndex);
    spans.push({
      headIndex,
      head: all[headIndex],
      start: note.start,
      end: note.end,
      played: note,
      playedIndex: playedIndex >= 0 ? playedIndex : null,
      // Carried, not judged. alignByPitch's verdict already withholds on a
      // near-miss because the reference is a READING; this module has nothing
      // to add to that and must not launder it into a confidence of its own.
      verdict: mark.verdict ?? null,
      // What the aligner decided before a verdict was withheld from the player. Only where the pairing says it.
      ...(mark.matchVerdict ? { matchVerdict: mark.matchVerdict } : {}),
      // Which time through, where anything ever expands a repeat. Today
      // nothing does — see `timesOf`.
      pass: mark.pass ?? 0,
    });
  }

  // Sorted by when, because that is the order the time direction reads in and
  // the order a playhead moves through. The pairing's own order is the order
  // the notes were PLAYED, which is the same thing today and would not be if a
  // future pairing ever emitted a head's several passes together.
  spans.sort((a, b) => a.start - b.start || a.end - b.end);

  const byHead = new Map();
  for (const span of spans) {
    if (!byHead.has(span.headIndex)) byHead.set(span.headIndex, []);
    byHead.get(span.headIndex).push(span);
  }

  const unheard = [];
  for (const [i, note] of take.entries()) {
    if (heard.has(i)) continue;
    // A played note on no notehead. Either the reader missed a head, or the
    // player put in a note that is not written. Both are real and this module
    // cannot tell them apart — the pairing knows only that the aligner spent an
    // insert on it — so it says which note and stops there.
    unheard.push({ played: note, playedIndex: i });
  }

  const silent = [];
  for (let i = 0; i < all.length; i++) if (!byHead.has(i)) silent.push(i);

  const starts = spans.map((s) => s.start);

  return {
    placed: true,
    why: null,
    spans,
    unheard,
    silent,
    unjoined,

    // HEAD -> TIME. Every time it sounded, in order.
    //
    // An array rather than one span, and that is a decision about repeats
    // rather than a convenience. Written music sends you over the same
    // noteheads twice — a repeat, a da capo, a first and second time bar — and
    // when it does, one head has several times and any API returning a single
    // span has to pick one and be wrong about the other.
    //
    // WHAT IS SUPPORTED: the representation. Hand this module a pairing whose
    // marks put two played notes on one head and both come back here, sorted.
    // The `pass` field rides along for the same reason.
    //
    // WHAT IS REFUSED: inventing them. Nothing in the scanned route expands a
    // repeat — headsOf walks notesInOrder once per page and never sets `pass`,
    // alignByPitch's window is one entry per notehead, and alignScore's
    // repeatRuns only fires on `pass > 0`, which comes off MusicXML and never
    // off a photograph. Grepped, not assumed. So today a head gets at most one
    // span, the second time through a repeated section becomes `extras` in the
    // aligner and lands here in `unheard`, and this module will NOT pair those
    // orphans up with the heads they probably belong to by proximity. That
    // guess is the exact shape of the errors this reader already makes.
    timesOf(head) {
      const at = lookup(index, head);
      return byHead.get(at) ?? NEVER;
    },

    // The same question where the caller wants one answer: the FIRST time this
    // head sounded, or null. Null is the answer for a head nobody played, and
    // a head nobody played is the common case — a take covers a few bars of a
    // page that holds a few hundred noteheads.
    timeOf(head) {
      const spansHere = byHead.get(lookup(index, head));
      if (!spansHere?.length) return null;
      return { start: spansHere[0].start, end: spansHere[0].end };
    },

    // TIME -> HEAD. What is sounding at t, or null.
    //
    // The interval is HALF-OPEN, [start, end): a note ends at the instant the
    // next one begins on a grid, and closed intervals would have both of them
    // claiming that instant. At t exactly equal to a note's end, nothing is
    // sounding — which is also the honest answer, because the segmenter's `end`
    // is the last frame that carried the pitch.
    //
    // Where two spans overlap — which the segmenter does not produce, since it
    // closes one note before opening the next, but which a future pairing
    // could — the one that started LATER wins, on the grounds that the newer
    // note is the one being played. Written down because a tiebreak left to
    // sort order is a tiebreak nobody chose.
    headAt(t) {
      if (!Number.isFinite(t) || !spans.length) return null;
      // The last span that has begun at t. Binary search, because a
      // follow-along asks this every animation frame against a take that can
      // be thousands of notes long.
      let lo = 0;
      let hi = starts.length - 1;
      let at = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (starts[mid] <= t) { at = mid; lo = mid + 1; } else hi = mid - 1;
      }
      if (at < 0) return null;
      // Silence between notes is silence. Walking back to the last span that
      // ENDED would light a notehead through every rest and every gap, which
      // is the plausible-looking lie rule 3 is about.
      const span = spans[at];
      return t < span.end ? span : null;
    },
  };
}

// ---------------------------------------------------------------------------
// ESTIMATED CLICK TIMES — a time for a head the bridge will not vouch for.
//
// `timeOf` stays strict (rule 3): it answers only for a head that has a sound
// of its own. But a player pressing a note in the notation view still wants to
// land somewhere, and a note the audio analysis merged, missed or pairing-
// claimed sits BETWEEN notes that were heard, in proportion to the score's own
// beats. This is that answer, and it is labelled: every entry says whether it
// is a heard time or an estimate, so a caller can draw the difference.
//
// It uses SCORE BEATS ONLY (or, for a scan whose rhythm cannot be trusted, the
// note index). No label, no tempo, no clock enters.
//
// WHY ROBUST. 18.5% of notes are paired, confidently, to a sound that is more
// than 250 ms from them (MusicNet, Bach suites, measured by tools/
// click-accuracy.mjs), usually in RUNS of a few notes that agree with each
// other: the pairing slipped by one note and stayed slipped. A direct time that
// disagrees with its neighbours' beat line is worth less than an estimate from
// those neighbours, so each heard time is checked against a Theil-Sen line
// (median of pairwise slopes) fitted to the nearest OTHER heard times, and one
// that sits too far from it is demoted to an estimate. The allowance is read
// from the local spread of the residuals, not a fixed number of milliseconds,
// and it grows where the local tempo is changing (a ritardando bends the line;
// a fermata breaks it), so a correct note on a bending line is not demoted.
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Theil-Sen over points {x, t}: median of pairwise slopes, then the median
// intercept. Pairs at the same x carry no slope and are skipped.
function theilSen(pts) {
  const slopes = [];
  for (let a = 0; a < pts.length; a++) {
    for (let b = a + 1; b < pts.length; b++) {
      const dx = pts[b].x - pts[a].x;
      if (Math.abs(dx) > 1e-9) slopes.push((pts[b].t - pts[a].t) / dx);
    }
  }
  if (!slopes.length) return { slope: 0, icpt: median(pts.map((p) => p.t)) };
  const slope = median(slopes);
  return { slope, icpt: median(pts.map((p) => p.t - slope * p.x)) };
}

export const ESTIMATE_DEFAULTS = Object.freeze({
  neighbours: 16, // heard times nearest the note that vote on the local line (12 gives design +1.1 @100 but demotes 0.4 pt more correct notes under bends than tests/click-estimate.test.js allows: not taken)
  rounds: 6,      // demote, refit without them, look again
  reject: 2.5,    // allowance in robust standard deviations of the local residuals
  flank: 6,       // kept anchors either side of a run of demotions that must agree with each other
  bend: 0.5,      // fraction of the window's slope change (x span / 4) added to the allowance (0 = off)
  wide: 64,       // heard times in the first, wide look (longer than the longest wrong run seen, 26)
  wideReject: 3,
  wideFloor: 0.2, // seconds: the wide look only removes what is a fifth of a second off
  floor: 0.04,    // seconds: below the analysis window's own onset jitter nothing is an outlier
  chordGroups: false, // 'late' (or true, which also takes the partners off the vote) - of the notes written at ONE beat only the earliest heard one anchors the line; the others are chord partners, clicked at that note's time (or on the line where it is itself demoted)
  bracket: 0.5,   // fraction of the local gap a kept time may sit from the interpolation of its nearest kept neighbours (0 = off)
  bracketRounds: 2,
  bracketBend: 0.125, // the share of (slope change across the neighbours x their span) a bending tempo is allowed to add
  localInterp: true, // true: a note without a time of its own is placed between its nearest trusted neighbours either side, not on the 16-anchor line
  gapCap: 0,     // fraction of the local inter-onset gap (seconds, from the beat line) that caps how far a heard time may sit from the line before it is demoted (0 = off)
  chords: false,  // true: a note with no sound of its own, written at the same beat as a heard note, takes that note's time (MEASURED, off: it lowers the referee-scored chord class)
});

export function estimateTimes({ positions, times, options = {} } = {}) {
  const o = { ...ESTIMATE_DEFAULTS, ...options };
  const n = positions?.length ?? 0;
  const out = Array.from({ length: n }, () => ({ start: null, estimated: false, demoted: false }));
  const live = [];
  for (let i = 0; i < n; i++) if (Number.isFinite(times[i])) live.push(i);
  if (!live.length) return out;
  // PINNED NOTES (a player put them there by hand, see click-correction.js) are never demoted: a time somebody
  // confirmed by ear is not an outlier of the line the machine fitted, the line is an outlier of it. Every
  // note estimated near a pin is then placed between the pin and its other trusted neighbour.
  const pins = options.pinned instanceof Set ? options.pinned : new Set(options.pinned ?? []);
  const dropped = new class extends Set { add(i) { return pins.has(i) ? this : super.add(i); } }();

  // CHORD PARTNERS DO NOT ANCHOR. Notes written at one beat are one event on the beat line; a monophonic
  // reader hears the strings of a rolled chord one after another and the aligner pairs the later notes to the
  // later sounds. Each such sound is a real time but not the time of the note it was paired to (labels, and
  // the ear, put a chord on its first string). The earliest heard member of each beat group is the
  // representative; the others are taken off the line and clicked at the representative's time.
  const repOf = new Map();
  const chordGroupsOf = () => {
    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const key = Math.round(positions[i] * 1e6);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(i);
    }
    return [...groups.values()].filter((g) => g.length >= 2);
  };
  // `eligible(i)` says which members may represent their chord.
  const assignReps = (eligible) => {
    for (const g of chordGroupsOf()) {
      const heardIn = g.filter((i) => Number.isFinite(times[i]) && eligible(i));
      if (!heardIn.length) continue;
      const rep = heardIn.reduce((a, b) => (times[b] < times[a] ? b : a));
      for (const i of g) if (i !== rep) repOf.set(i, rep);
    }
  };
  if (o.chordGroups === true) {
    assignReps(() => true);
    for (let k = live.length - 1; k >= 0; k--) if (repOf.has(live[k])) live.splice(k, 1);
  }

  // The local inter-onset gap at note i in seconds: the beat distance to its nearest distinct neighbouring beat
  // (either side) times the local seconds per beat of the line. Relative to the music, never a fixed time.
  const distinct = [...new Set(positions.map((p) => Math.round(p * 1e6)))].sort((a, b) => a - b).map((v) => v / 1e6);
  const gapSeconds = (i, slope) => {
    const x = positions[i];
    let lo = 0; let hi = distinct.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (distinct[m] <= x + 1e-9) lo = m; else hi = m - 1; }
    const gaps = [];
    if (lo > 0) gaps.push(x - distinct[lo - 1]);
    if (lo + 1 < distinct.length) gaps.push(distinct[lo + 1] - x);
    const beats = gaps.length ? Math.min(...gaps) : 1;
    return Math.abs(slope) * beats;
  };

  // The line through the `neighbours` live anchors nearest x, never counting `skip`.
  const fitAt = (x, skip, pool, K = o.neighbours) => {
    const near = [];
    for (const j of pool) if (j !== skip) near.push(j);
    near.sort((a, b) => Math.abs(positions[a] - x) - Math.abs(positions[b] - x));
    const used = near.slice(0, K);
    if (used.length < 3) return null;
    const pts = used.map((j) => ({ x: positions[j], t: times[j] }));
    const line = theilSen(pts);
    const res = pts.map((p) => p.t - (line.icpt + line.slope * p.x));
    const scale = 1.4826 * median(res.map(Math.abs));
    // How much the tempo bends across this window: the slopes of the two halves, from the
    // points that sit on the line (a wrong run must not read as a bend). A line that bends
    // leaves honest notes off a straight fit by about a quarter of the slope change times
    // the span, and that is a ritardando, not an outlier.
    let bend = 0;
    if (o.bend) {
      const on = pts.filter((p, k) => Math.abs(res[k]) <= 2 * scale + 1e-9);
      const lo = on.filter((p) => p.x < x); const hi = on.filter((p) => p.x > x);
      if (lo.length >= 4 && hi.length >= 4) {
        const span = Math.max(...on.map((p) => p.x)) - Math.min(...on.map((p) => p.x));
        bend = (o.bend * Math.abs(theilSen(hi).slope - theilSen(lo).slope) * span) / 4;
      }
    }
    return { line, scale, used, bend };
  };

  // FIRST A WIDE LOOK, for the long wrong runs. A run of 20 or 30 notes that
  // slipped together outvotes a 16-anchor window and passes the local check
  // (measured: the runs left standing on 2217 are the 30-note ones), so before
  // the local rounds a window wider than the longest run (64 anchors) throws
  // out what is more than a fifth of a second off its line, which is beyond
  // anything a rubato bends a line by over 64 notes without the MAD growing too.
  for (let round = 0; o.wide && round < 3; round++) {
    const pool = live.filter((i) => !dropped.has(i));
    const next = [];
    for (const i of pool) {
      const f = fitAt(positions[i], i, pool, o.wide);
      if (!f) continue;
      const miss = Math.abs(times[i] - (f.line.icpt + f.line.slope * positions[i]));
      if (miss > Math.max(o.wideFloor, o.wideReject * f.scale)) next.push(i);
    }
    if (!next.length) break;
    for (const i of next) dropped.add(i);
  }

  for (let round = 0; round < o.rounds; round++) {
    const pool = live.filter((i) => !dropped.has(i));
    const next = [];
    for (const i of pool) {
      const f = fitAt(positions[i], i, pool);
      if (!f) continue;
      const predicted = f.line.icpt + f.line.slope * positions[i];
      const miss = Math.abs(times[i] - predicted);
      let allow = o.reject * f.scale;
      if (o.gapCap > 0) allow = Math.min(allow, o.gapCap * gapSeconds(i, f.line.slope));
      if (miss > Math.max(o.floor, allow) + f.bend) next.push(i);
    }
    if (!next.length) break;
    for (const i of next) dropped.add(i);
  }

  // PHANTOM TIMES, tested against the notes' own neighbours rather than a fitted line: a kept time must sit where
  // the nearest kept anchors either side (at other beats) put it, within a fraction of the local gap between
  // onsets. A sound that matches no note near it is a bow noise or a re-attack that the pairing took for a note.
  for (let round = 0; o.bracket > 0 && round < o.bracketRounds; round++) {
    const order = live.filter((i) => !dropped.has(i)).sort((a, b) => positions[a] - positions[b] || a - b);
    const next = [];
    for (let k = 0; k < order.length; k++) {
      const i = order[k];
      let L = null; let R = null;
      for (let q = k - 1; q >= 0; q--) if (positions[order[q]] < positions[i] - 1e-9) { L = order[q]; break; }
      for (let q = k + 1; q < order.length; q++) if (positions[order[q]] > positions[i] + 1e-9) { R = order[q]; break; }
      if (L === null || R === null) continue;
      const spb = (times[R] - times[L]) / (positions[R] - positions[L]);
      const pred = times[L] + (positions[i] - positions[L]) * spb;
      // A tempo that bends leaves an honest note off the straight line between its neighbours by about a sixteenth
      // of the change of slope across them times their span (a parabola's midpoint): allowed, as `bend` does for the fit.
      let LL = null; let RR = null;
      for (let q = k - 1; q >= 0 && LL === null; q--) if (positions[order[q]] < positions[L] - 1e-9) LL = order[q];
      for (let q = k + 1; q < order.length && RR === null; q++) if (positions[order[q]] > positions[R] + 1e-9) RR = order[q];
      let curve = 0;
      if (LL !== null && RR !== null) {
        const sL = (times[L] - times[LL]) / (positions[L] - positions[LL]);
        const sR = (times[RR] - times[R]) / (positions[RR] - positions[R]);
        curve = o.bracketBend * Math.abs(sR - sL) * (positions[R] - positions[L]);
      }
      if (Math.abs(times[i] - pred) > Math.max(o.floor, o.bracket * gapSeconds(i, spb)) + curve) next.push(i);
    }
    if (!next.length) break;
    for (const i of next) dropped.add(i);
  }

  // A STEP IS NOT A SLIP. A fermata or a long pause moves every later time by a
  // constant, and the notes on the minority side of that step look exactly like
  // a wrong run to a local fit. The two differ in one way: after a wrong run the
  // line RETURNS (the anchors either side of it are collinear), after a step it
  // does not. So each contiguous run of demotions is kept demoted only if the
  // kept anchors just before it predict the kept anchors just after it, within
  // the residual spread of those two flanks plus whatever the slope change
  // between them allows (a ritardando bends the line without breaking it).
  {
    const order = live.slice().sort((a, b) => positions[a] - positions[b] || a - b);
    const flank = o.flank;
    let k = 0;
    while (k < order.length) {
      if (!dropped.has(order[k])) { k++; continue; }
      let e = k;
      while (e + 1 < order.length && dropped.has(order[e + 1])) e++;
      const left = []; const right = [];
      for (let q = k - 1; q >= 0 && left.length < flank; q--) if (!dropped.has(order[q])) left.push(order[q]);
      for (let q = e + 1; q < order.length && right.length < flank; q++) if (!dropped.has(order[q])) right.push(order[q]);
      if (left.length >= 3 && right.length >= 3) {
        const pl = left.map((j) => ({ x: positions[j], t: times[j] }));
        const pr = right.map((j) => ({ x: positions[j], t: times[j] }));
        const L = theilSen(pl); const R = theilSen(pr);
        const spread = (pts, ln) => 1.4826 * median(pts.map((p) => Math.abs(p.t - (ln.icpt + ln.slope * p.x))));
        const span = Math.max(...pr.map((p) => p.x)) - Math.min(...pl.map((p) => p.x));
        const allow = Math.max(o.floor, o.reject * Math.max(spread(pl, L), spread(pr, R))) + Math.abs(R.slope - L.slope) * span / 2;
        const miss = median(pr.map((p) => Math.abs(p.t - (L.icpt + L.slope * p.x))));
        if (miss > allow) for (let q = k; q <= e; q++) dropped.delete(order[q]);
      }
      k = e + 1;
    }
  }

  const pool = live.filter((i) => !dropped.has(i));
  const kept = new Set(pool);
  // Same-beat siblings: the kept (trusted, undemoted) notes at each position, for the chord fallback.
  const keptAt = new Map();
  if (o.chords) {
    for (const j of pool) {
      const key = Math.round(positions[j] * 1e6);
      if (!keptAt.has(key)) keptAt.set(key, []);
      keptAt.get(key).push(j);
    }
  }
  const sortedPool = pool.slice().sort((x, y) => positions[x] - positions[y] || x - y);
  // The nearest kept note strictly before (dir -1) or after (dir +1) a place on the beat axis: other notes written at
  // the same beat say nothing about where between two beats a time falls.
  const nearestKept = (x, dir) => {
    let lo = 0; let hi = sortedPool.length - 1; let at = -1;
    if (dir < 0) { while (lo <= hi) { const m = (lo + hi) >> 1; if (positions[sortedPool[m]] < x - 1e-9) { at = m; lo = m + 1; } else hi = m - 1; } }
    else { while (lo <= hi) { const m = (lo + hi) >> 1; if (positions[sortedPool[m]] > x + 1e-9) { at = m; hi = m - 1; } else lo = m + 1; } }
    return at < 0 ? -1 : sortedPool[at];
  };
  const bracketTime = (L, R, x) => times[L] + ((x - positions[L]) / (positions[R] - positions[L])) * (times[R] - times[L]);
  // 'late': every member voted on the line above; the representative of a chord is the earliest note that SURVIVED it.
  // OFF BY DEFAULT: MEASURED, it lifts the slow chord-heavy movements (2220 +3.5, 2296 +1.2 at @100) and costs 2222 1.1, because
  // the earliest survivor is sometimes a note far off its own beat. Requiring the representative to sit within a quarter of
  // the local gap of its neighbours' interpolation removed the 2220 gain entirely (35.3 -> 32.3), so the gain is not
  // coming from well-placed representatives and the rule is not shipped.
  if (o.chordGroups === 'late') assignReps((i) => kept.has(i));
  for (let i = 0; i < n; i++) {
    if (pins.has(i) && Number.isFinite(times[i])) { out[i] = { start: times[i], estimated: false, demoted: false, pinned: true }; continue; }
    if (kept.has(i) && !(o.chordGroups === 'late' && repOf.has(i))) { out[i] = { start: times[i], estimated: false, demoted: false }; continue; }
    const f = fitAt(positions[i], i, pool);
    const mates = o.chords ? keptAt.get(Math.round(positions[i] * 1e6)) : null;
    if (repOf.has(i) && kept.has(repOf.get(i))) {
      out[i] = { start: times[repOf.get(i)], estimated: true, demoted: false };
      continue;
    }
    if (mates?.length) {
      // A chord member with no sound of its own, or one the line rejects: the chord's heard time (the earliest
      // heard member, the first string struck), not a point on a line the heard member is itself an anchor of.
      out[i] = { start: Math.min(...mates.map((j) => times[j])), estimated: true, demoted: dropped.has(i) };
      continue;
    }
    if (o.localInterp && f) {
      const L = nearestKept(positions[i], -1);
      const R = nearestKept(positions[i], 1);
      // PAST THE LAST (or before the first) trusted note, where that note is a pin: the line's tempo from the pin, not the line
      // itself, which a pin does not move and which may put the note on the wrong side of it (w5-notdef review: a take that
      // stops two notes after the pin had the next note 0.15 s BEFORE it). Only where a pin is: nothing else changes.
      const edge = L >= 0 && R < 0 ? L : R >= 0 && L < 0 ? R : -1;
      if (edge >= 0 && pins.has(edge)) {
        out[i] = { start: Math.max(0, times[edge] + f.line.slope * (positions[i] - positions[edge])), estimated: true, demoted: dropped.has(i) };
        continue;
      }
      if (L >= 0 && R >= 0) {
        const tBr = bracketTime(L, R, positions[i]);
        // A PIN IS NOT A VOTE ON THE LINE. The line is a robust fit and one pin among sixteen anchors is, to it,
        // an outlier, so a note next to a pin would ignore the one place somebody confirmed by ear. Beside a pin
        // the note is placed between the pin and its other trusted neighbour, which is how one tap moves a run.
        if (pins.has(L) || pins.has(R)) {
          out[i] = { start: Math.max(0, tBr), estimated: true, demoted: dropped.has(i) };
          continue;
        }
        // WHICH ANSWER FOR THIS NOTE: the local pair, or the line? Whichever predicted the trusted notes around it
        // better, each held out of its own prediction. A tempo that bends is followed by the pair; a steady one
        // by the line, which does not inherit the jitter of two single onsets.
        const around = [];
        for (let q = 0, k = sortedPool.indexOf(L); q < 3 && k - q >= 0; q++) around.push(sortedPool[k - q]);
        for (let q = 0, k = sortedPool.indexOf(R); q < 3 && k + q < sortedPool.length; q++) around.push(sortedPool[k + q]);
        const lineErr = []; const brErr = [];
        for (const j of around) {
          lineErr.push(Math.abs(times[j] - (f.line.icpt + f.line.slope * positions[j])));
          const lj = nearestKept(positions[j], -1); const rj = nearestKept(positions[j], 1);
          if (lj >= 0 && rj >= 0) brErr.push(Math.abs(times[j] - bracketTime(lj, rj, positions[j])));
        }
        if (brErr.length >= 3 && median(brErr) < median(lineErr)) {
          out[i] = { start: Math.max(0, tBr), estimated: true, demoted: dropped.has(i) };
          continue;
        }
      }
    }
    out[i] = f
      ? { start: Math.max(0, f.line.icpt + f.line.slope * positions[i]), estimated: true, demoted: dropped.has(i) }
      : { start: null, estimated: true, demoted: dropped.has(i) };
  }
  return out;
}

// ONLY A PITCH-EXACT PAIR ANCHORS THE LINE. A pairing the aligner made across a wrong pitch (an octave,
// a semitone, another note) is the shape of a slipped run, and a run of them outvotes the line's own
// windows (tests/click-estimate.test.js builds one). MEASURED, tools/click-accuracy.mjs on real cello, this
// rule alone: design CLICK@100 63.5 -> 64.8, @250 92.1 -> 92.9; held-out and the degraded score gain more
// (see the handover, round 2, candidate A). Such a pair is ESTIMATED from the exact ones around
// it instead. A verdict that says nothing about pitch ('unpriced': the page would not give the note up) or no
// verdict at all (a hand-built pairing) is as good as it was before. If the score looks wrong for most of
// what was heard (fewer than a quarter of the pairs exact), pitch says nothing about the pairs and
// everything anchors, as before. `heard`: one { start, verdict } or null per note. Returns the times that
// may vote (null for the rest).
function anchorTimes(heard, everything = false) {
  const isExact = (h) => !h.verdict || h.verdict === 'match' || h.verdict === 'unpriced';
  const paired = heard.filter(Boolean);
  const exact = paired.filter(isExact).length;
  const all = everything || exact < Math.max(3, paired.length * 0.25);
  return heard.map((h) => (h && (all || isExact(h)) ? h.start : null));
}

// The click time of every head, from the bridge, in the order of `heads`.
//
// `positions` is where each head sits on the score's own axis: its onset in
// beats, or its index in reading order for a scan whose rhythm cannot be
// trusted. A head the bridge vouches for keeps the bridge's time unless it
// disagrees with its neighbours (see above); every other head gets an estimate.
// Each entry is { start, estimated } and `start` is null only when there were
// too few heard heads to fit anything. `timeOf`, `headAt` and the verdicts are
// not touched: this is a second, labelled answer beside the strict one.
export function clickTimesOf({ bridge, heads, positions, options } = {}) {
  // options.trust === 'all' restores the old rule (every pair anchors); the oracle control and before/after runs use it.
  const trust = options?.trust ?? 'exact';
  const spans = (heads ?? []).map((h) => {
    const t = bridge?.timesOf?.(h)?.[0] ?? bridge?.timeOf?.(h);
    return Number.isFinite(t?.start) ? t : null;
  });
  const times = anchorTimes(spans.map((sp) => (sp ? { start: sp.start, verdict: sp.verdict } : null)), trust === 'all');
  const clicks = estimateTimes({ positions, times, options }).map(({ start, estimated }) => ({ start, estimated }));
  return refinedByAudio(clicks, options);
}

// Printed columns as the score's axis: a scanned page gives no length that can be trusted, so a column of heads is one
// step of time and the heads of one chord share a step. A new pass starts a new column.
function printedColumns(list) {
  const at = [];
  let k = -1;
  let prev = null;
  for (const entry of list) {
    const h = entry.head;
    const p = prev?.head;
    if (!p || prev.pass !== entry.pass || p.page !== h.page || p.staff !== h.staff
      || Math.abs(p.x - h.x) > (h.space ?? 0.01) * 0.45 * (h.aspect ?? 1)) { k += 1; prev = entry; }
    at.push(k);
  }
  return at;
}

// The click times of every head of a page that may be played more than once: the heads of each of the pairing's
// `passes` written out one after the other in the order they were played, and each written-out head placed as
// clickTimesOf places it. `bridge` is syncTake's, `heads` the page's, in reading order.
//
// Returns one entry per head of `heads`: { start, estimated, times: [{ start, estimated, pass }] }. `times` is every
// time through, in order; `start` is the first that has a sound of its own, else the first. A head outside every pass
// has no times and a null start. A pairing without passes is one pass, from its first marked head to its last.
export function clickTimesOfPasses({ bridge, heads, pairing, options } = {}) {
  const all = heads ?? [];
  const out = all.map(() => ({ start: null, estimated: true, times: [] }));
  if (!bridge?.placed || !bridge.spans.length) return out;
  const reached = bridge.spans.map((s) => s.headIndex);
  const passes = pairing?.passes?.length ? pairing.passes : [{ from: Math.min(...reached), to: Math.max(...reached) }];
  // the pitch the take sounds at: what the path took the head for (another clef than the page's, where the sound said
  // so), an octave away where the whole take is
  const shift = pairing?.octaveShift ?? 0;
  const midiOf = (i, { from, midis }) => {
    const midi = midis?.[i - from] ?? all[i].midi ?? all[i].matchMidi ?? null;
    return midi === null ? null : midi - shift;
  };
  const list = [];
  passes.forEach((stretch, pass) => {
    for (let i = stretch.from; i <= stretch.to; i++) {
      const midi = midiOf(i, stretch);
      if (options?.aligner !== 'hybrid' || Number.isFinite(midi)) list.push({ head: all[i], index: i, pass, midi });
    }
  });
  const heard = new Map();
  for (const span of bridge.spans) {
    const key = `${span.pass}|${span.headIndex}`;
    if (!heard.has(key)) heard.set(key, span);
  }
  const positions = printedColumns(list);
  const times = anchorTimes(list.map((e) => {
    const span = heard.get(`${e.pass}|${e.index}`);
    return span ? { start: span.start, verdict: span.matchVerdict ?? span.verdict } : null;
  }), options?.trust === 'all');
  const placed = estimateTimes({ positions, times, options }).map(({ start, estimated }) => ({ start, estimated }));
  const notes = list.map((e, k) => {
    let next = k + 1;
    while (next < list.length && positions[next] === positions[k]) next += 1;
    return { midi: e.midi, onsetBeats: positions[k], durBeats: next < list.length ? positions[next] - positions[k] : 1 };
  });
  const clicks = refinedByAudio(placed, options && { ...options, notes });
  list.forEach((e, k) => {
    if (!Number.isFinite(clicks[k].start)) return;
    out[e.index].times.push({ start: clicks[k].start, estimated: clicks[k].estimated, pass: e.pass });
  });
  for (const entry of out) {
    const first = entry.times.find((t) => !t.estimated) ?? entry.times[0];
    if (first) { entry.start = first.start; entry.estimated = first.estimated; }
  }
  return out;
}

// OPTION `aligner: 'hybrid'` (this function's default: the old estimate, unchanged; the app's own notation default is chosen in aligner-option.js). With the take's audio and the score's notes
// ({ midi, onsetBeats, durBeats } per head, in the order of `heads`) the notes the baseline did NOT hear cleanly
// are placed by a frame-level path between the ones it did (gap-path.js). Same shape out, same order.
function refinedByAudio(clicks, options) {
  if (options?.aligner === 'jumps' && options.audio?.samples && options.notes) return jumpedByAudio(clicks, options);
  if (options?.aligner !== 'hybrid' || !options.audio?.samples || !options.notes) return clicks;
  const { clicks: out, stats } = hybridClicks({
    samples: options.audio.samples, sampleRate: options.audio.sampleRate, notes: options.notes,
    baseline: clicks, options: options.hybrid, evidence: options.evidence,
  });
  options.onStats?.(stats);
  return out.map(({ start, estimated, sure, meanEv, rise, hybrid }) => (hybrid ? { start, estimated, sure, meanEv, rise } : { start, estimated }));
}

// OPTION `aligner: 'jumps'`: one path over the whole score that may start, stop, go back and skip anywhere (jump-path.js).
// Besides the audio and the notes it needs what the segmenter heard (`heard`: { midi, start, end }). A note nobody
// played has start null; a note played more than once carries every time in `times`.
function jumpedByAudio(clicks, options) {
  const heard = options.heard ?? [];
  // a part written for another transposition (estimateOffset, as alignScore does it): the path listens for what was played
  const { offset } = estimateOffset(heard, options.notes, { nearMiss: true });
  const notes = offset ? options.notes.map((n) => ({ ...n, midi: n.midi + offset })) : options.notes;
  const { clicks: out, stats } = jumpClicks({
    samples: options.audio.samples, sampleRate: options.audio.sampleRate, notes, heard, pins: options.pinTimes,
    baseline: clicks, baselineOf: estimateOf, options: options.jumps, evidence: offset ? undefined : options.evidence,
  });
  options.onStats?.({ ...stats, offset });
  return out.map(({ start, estimated, sure, meanEv, rise, hybrid, times }) => ({ start, estimated, times, ...(hybrid ? { sure, meanEv, rise } : {}) }));
}

// The old estimate, from the segmenter's notes and a piece of score: the pairing and the line, nothing from the audio.
// `pins` (optional, one per note: seconds or null): notes a player set by hand. Each counts as heard there, pitch-exact, and is
// never demoted, so the guesses beside it are placed between it and the next trusted note (as clicksFromAlignment does it).
export function estimateOf(heard, notes, pins = null) {
  const spans = notes.map(() => null);
  if (notes.length >= 2 && heard.length >= 2) {
    const { attempts } = alignScore(heard, notes.map((n, id) => ({ id, midi: n.midi })), { nearMiss: true, estimateOffset: true });
    for (const a of attempts) {
      if (!a?.played || !a.score) continue;
      const k = a.score.id;
      if (!spans[k] || a.played.start < spans[k].start) spans[k] = { start: a.played.start, verdict: a.verdict };
    }
  }
  const pinned = new Set();
  pins?.forEach((pin, k) => { if (Number.isFinite(pin) && k < notes.length) { pinned.add(k); spans[k] = { start: pin, verdict: 'match' }; } });
  const times = anchorTimes(spans);
  // anchorTimes may stand a pin down when "everything anchors" is off; a pin is exact
  for (const k of pinned) times[k] = pins[k];
  const positions = notes.map((n) => n.onsetBeats);
  return estimateTimes({ positions, times, ...(pinned.size ? { options: { pinned } } : {}) }).map(({ start, estimated }, k) => ({ start, estimated, paired: times[k] }));
}

// What pressing a note does under `aligner: 'jumps'`, one entry per playing in the order they were played: { at, sound },
// sound = the heard note that begins exactly there, or null (a moment). Empty: nobody played it, so it is not a press.
export function pressesOf(click, played = []) {
  if (!Number.isFinite(click?.start)) return [];
  const times = click.times?.length ? [...click.times] : [click.start];
  const first = times.indexOf(click.start);
  if (first > 0) times.push(...times.splice(0, first));
  return times.map((at) => ({ at, sound: (!click.pinned && played.find((n) => Math.abs(n.start - at) < 1e-3)) || null }));
}

// Where the fix opens for a note that has no time (a Map id -> seconds, for those only): at the sound the pairing gave it, or
// else at the time of the nearest note in the score that has one, or else at the beginning. A place to look, not a time.
export function lookFor(ids, clicks, soundOf = () => null) {
  const times = ids.map((id) => clicks.get(id)?.start);
  const out = new Map();
  ids.forEach((id, k) => {
    if (Number.isFinite(times[k])) return;
    let at = soundOf(id);
    for (let d = 1; !Number.isFinite(at) && d < ids.length; d++) at = [times[k - d], times[k + d]].find(Number.isFinite);
    out.set(id, at ?? 0);
  });
  return out;
}

// The same, for the MusicXML notation view, where the pairing comes straight
// from alignScore (no bridge, no heads). Returns Map scoreNoteId -> { start,
// estimated } for every note of the first pass between the first and the last
// note that was heard: before and after those the take had not begun or had
// ended, and a click there would be a guess about music nobody played. Repeats
// (pass > 0) are left to the aligner's own answer.
// Under `aligner: 'jumps'`: how far before its paired sound a guess still plays into it (half the path's 186 ms frame,
// the reach of attack-snap.js BOUNDS and of scan-clicks.js 'reach'), and when a time IS a sound's start.
const REACH = 0.186 / 2;
const SAME_START = 1e-3;
export function clicksFromAlignment(attempts, options) {
  // `options.pins`: Map scoreNoteId -> seconds, the places a player set by hand (click-correction.js). A pinned
  // note counts as heard at its pin, pitch-exact, and is never demoted, so the alignment is re-solved around it.
  const pins = options?.pins instanceof Map ? options.pins : null;
  const pinOf = (a) => (pins && Number.isFinite(pins.get(a?.scoreNoteId)) ? pins.get(a.scoreNoteId) : null);
  const rows = (attempts ?? []).filter((a) => a?.score && (a.pass ?? 0) === 0 && Number.isFinite(a.score.onsetBeats)).map(soundingAttempt);
  const timeOf = (a) => pinOf(a) ?? (Number.isFinite(a?.played?.start) ? a.played.start : null);
  const heard = (a) => timeOf(a) !== null;
  const first = rows.findIndex(heard);
  let last = -1;
  rows.forEach((a, k) => { if (heard(a)) last = k; });
  const out = new Map();
  if (first < 0) return out;
  // the path with jumps is asked about every note (it says itself which were not played); the estimate only where it was
  const jumps = options?.aligner === 'jumps' && !!options.audio?.samples;
  const span = rows.slice(first, last + 1);
  const positions = span.map((a) => a.score.onsetBeats);
  const times = anchorTimes(span.map((a) => (heard(a) ? { start: timeOf(a), verdict: pinOf(a) !== null ? 'match' : a.verdict } : null)), options?.trust === 'all');
  // anchorTimes may stand a pin down when "everything anchors" is off and its verdict is not exact; a pin is exact.
  const pinned = new Set();
  span.forEach((a, k) => { if (pinOf(a) !== null) { pinned.add(k); times[k] = pinOf(a); } });
  const estimates = estimateTimes({ positions, times, options: { ...options, pinned } });
  if (jumps) {
    const all = jumpedByAudio(rows.map((_, k) => {
      const c = k >= first && k <= last ? estimates[k - first] : null;
      return { start: Number.isFinite(c?.start) ? c.start : null, estimated: c?.estimated ?? true };
    }), {
      ...options, heard: options.heard ?? (attempts ?? []).map((a) => a?.played).filter((p) => Number.isFinite(p?.start) && Number.isFinite(p.midi)),
      notes: rows.map((a) => ({ midi: a.score.midi, onsetBeats: a.score.onsetBeats, durBeats: a.score.durBeats ?? a.score.duration ?? 0 })), pinTimes: rows.map(pinOf),
    });
    rows.forEach((a, k) => {
      const { start, estimated, sure, times } = all[k];
      if (!Number.isFinite(start)) return;
      const byHand = pinOf(a) !== null;
      const click = { start, times, estimated: byHand ? false : estimated, uncertain: !byHand && estimated && sure !== true, pinned: byHand };
      // THE SOUND A GUESS PLAYS INTO (as scan-clicks.js 'reach' on a scanned page): a guess a little BEFORE the sound the
      // pairing gave this note, by no more than the path's frame could be out, carries `toward` = that sound's start, and
      // note-verdict.js pressSound takes that sound for it (unsure: a wrong note or an octave says so, no cents). Without
      // it the octave of the browser check (tuning-display-check.mjs) had no '8ve' under 'jumps': its guess sat 78 ms
      // before its G5. The time does not move.
      const paired = a.played;
      if (click.estimated && !byHand && Number.isFinite(paired?.start) && start < paired.start - SAME_START && paired.start - start <= REACH) click.toward = paired.start;
      out.set(a.scoreNoteId, click);
    });
    return out;
  }
  const refined = refinedByAudio(
    estimates.map(({ start, estimated }, k) => ({ start: Number.isFinite(start) ? start : null, estimated, ...(pinned.has(k) ? { hand: true } : {}) })),
    options && { ...options, notes: options.aligner === 'hybrid' ? span.map((a) => ({ midi: a.score.midi, onsetBeats: a.score.onsetBeats, durBeats: a.score.durBeats ?? a.score.duration ?? 0 })) : null },
  );
  span.forEach((a, k) => {
    if (!Number.isFinite(refined[k].start)) return;
    const estimated = pinned.has(k) ? false : refined[k].estimated;
    // LOW CONFIDENCE = placed without a clean sound of its own and not vouched for by the audio. The old aligner
    // vouches for nothing it estimated; the hybrid vouches (`sure`) for a gap note whose pitch's evidence rose at
    // the solved start. A heard, unpinned note is trusted as before.
    const uncertain = estimated && refined[k].sure !== true;
    const click = { start: refined[k].start, estimated, uncertain, pinned: pinned.has(k) };
    // THE SOUND A GUESS PLAYS INTO, under 'hybrid' as under 'jumps' above (and scan-clicks.js 'reach' on a scanned page): the gap
    // path places a note on 186 ms frames, and a note entering from silence (whose anchor its confirm refused) comes out up to
    // half a frame BEFORE the sound the pairing gave it. Without `toward` that press had no verdict at all: the octave of the
    // browser check (tuning-display-check.mjs, TUNING=cents ALIGNERS=hybrid) sat 78 ms before its G5, so no '8ve' on the page
    // and its tile spoke cents. The time does not move.
    const paired = a.played;
    if (options?.aligner === 'hybrid' && estimated && Number.isFinite(paired?.start) && click.start < paired.start - SAME_START
      && paired.start - click.start <= REACH) click.toward = paired.start;
    out.set(a.scoreNoteId, click);
  });
  return out;
}
