// Is this take this music, and which printed note is each sound — asked of a whole page at once, in bits.
//
// WHY. `pairNotes` refuses on the share of its marks whose pitch agreed exactly. On real pages with real takes that
// number overlaps: right music 0.48 to 0.73, other movements of the same suite 0.28 to 0.65 (~/data/sheets/
// E2E-REPORT.md), so no floor on it both admits a real take and refuses a wrong one. It also cannot go back for a repeat.
//
// WHAT. One path through the page (a hidden Markov model, best path), scored against "these notes have nothing to do
// with this page": log2 of how likely the played pitch is under the printed one over how often the take plays that
// pitch anyway. So a rare pitch that agrees is worth more than a common one, and a run of agreement adds up, which
// is what wrong music in the same key does not have. The path may:
//   - skip a printed head, or play a note that is not printed (a price each; a second sound of the same pitch is cheap)
//   - lose the thread and pick it up further on (`gapOpen`: a system the reader lost, a misread key)
//   - read a head in another clef than the page did (`clefIn` / `clefNew`: the reader mistakes bass for treble in part
//     of a system; the sound knows), one printed stave at a time
//   - jump to any other head (`jump` + log2 of how many heads there are): a repeat, a restart, a da capo, a skip.
//     It costs about 25 bits, so a jump is taken only where a good dozen of notes say so. Nothing on the page marks it.
// The take may begin and end anywhere on the page for nothing.
//
// THE REFUSAL is not a floor on the bits, because a long page in the same key collects some by chance. The same path
// is solved again for takes that are NOT this music but are made of it: the take backwards, its notes shuffled in
// twos, fours and (where there are enough of them) eights and sixteens, and the take transposed by 2, 3 and 5
// semitones. The take is believed when it beats the best of them by MARGIN * sqrt(notes) bits (and by FLOOR). Deterministic: no clock, no random state.
//
// MEASURED (tools/scan-match-check.mjs, design pages and takes only): see the handover entry "SCANNED PAGES ARE REFUSED".
import { pitchOf } from './scan-notes.js';
import { NO_KEY } from './scan-key.js';

export const MATCH = Object.freeze({
  exact: 0.55, near: 0.12, octave: 0.015, other: 0.2, // how likely a played pitch is, given the printed one
  insert: 2.5, again: 0.6, skip: 2.2,                 // bits: a note not printed, the same pitch sounded again, a head not played
  gapOpen: 7, gapNote: 0.2, gapHead: 0.3,             // bits: losing the thread, then per note and per head until it is found
  clefIn: 7, clefNew: 3,                              // bits: another clef inside a system / from the start of one
  jump: 15,                                           // bits on top of log2(heads), when the sounds are placed
  back: 10, backWithin: 64, backPlaced: false,       // bits on top of log2(backWithin) to go back at most that many heads,
                                                      // when the take is judged (null: off); `backPlaced` also when it is placed
  proofJump: 40,                                      // the same when the take is judged: dearer, so that scraps of the music out of order are not proof
  otherClef: 0.5,                                     // the share of sounds that may rest on a clef the page did not read there
  blind: -1,                                          // bits for sitting on a head nobody could price
  margin: 3, floor: 12,                               // the refusal
  keys: Object.freeze([-5, -3, -2, 2, 3, 5]),         // the take moved by these many semitones is a rival
  apart: true,                                        // the take's pieces shuffled so that no two follow each other as played
  keyTest: true,                                      // refused where the take moved (not by octaves) fits the page as read better
  whole: 0.6,                                         // the share of the most any page could say, that is believed as it stands
  maxCells: 80e6,                                    // above this the path is not traced in one table: refused by the caller's old
                                                      // answer or, with `long`, traced a stretch of the take at a time (bestPath)
  long: false,                                        // OFF. A take times a page over `maxCells` is judged and placed like any other ...
  longCells: 3e9, longBytes: 120e6,                   // ... up to this many cells, and this much memory for the path
  fragment: null,                                     // OFF. A share (0.5): a sound shorter than this share of the take's own
                                                      // note length (`ownLength`) costs that much less to leave out (tempo track)
  fragmentPick: false,                                // true / 'passes': the path with `fragment` is a second opinion, taken only
                                                      // where the path without it refused the take or needed more passes;
                                                      // 'margin': ... or was judged with a smaller margin over its rivals (keepScraps)
  fragmentJump: null,                                 // OFF. Bits (25): what a jump costs the path WITH `fragment` when its sounds are
                                                      // placed (`jump` there; the judge's `proofJump` stays): see scrapsPath (wave 5)
  named: false,                                       // OFF. A take refused on the page is asked again with only the heads the strip
                                                      // reader has a name for (onlyNamed, wave 10 refusals)
  folded: false,                                      // OFF. ... and with the ear's octave hops as one sound (foldHops)
  clefs: Object.freeze(['bass', 'treble', 'tenor', 'alto']),
  // ONE PASS (`loops`, off unless asked): see judgeOnePass. A take the whole-take refusal turned away is judged on one pass.
  onePass: Object.freeze({
    over: 8,       // bits the best window must beat its own shuffles, reverse and moves by `keys` by
    unique: 6,     // bits it must beat the best window anywhere else on the page by
    short: 80,     // a take of at most this many notes that repeats nothing is judged whole, as one pass
    period: 0.2,   // the share of notes that may differ between one pass and the next for the take to be a loop
    passes: 2.5,   // a loop is at least this many times through
    shuffles: 24,
    pad: 0,        // heads either side of the window the sounds may be placed on
    loopJump: 4,   // bits on top of log2(heads in the window) for the sounds to start a pass again, when they are placed
  }),
});

const NONE = -999;
const KEY_TRIES = 4;
const LOW = -1e9;

// What each head could be: as the page read it, then in each clef.
export function readings(heads, clefs) {
  const size = heads.length;
  const alts = [Int16Array.from(heads, (h) => h.midi ?? h.matchMidi ?? NONE)];
  for (const clef of clefs) {
    alts.push(Int16Array.from(heads, (h) => (h.clef === clef ? NONE : pitchOf(h.step, clef, h.key ?? NO_KEY)?.midi ?? NONE)));
  }
  const fresh = Uint8Array.from(heads, (h, i) => (i === 0 || h.staff !== heads[i - 1].staff || h.page !== heads[i - 1].page ? 1 : 0));
  return { size, alts, fresh };
}

// traceback codes
const STEP = 1; const SWITCH = 2; const INSERT = 3; const SKIP = 4; const JUMP = 5; const BEGIN = 6; const FOUND = 7; const BACK = 8;

// A LONG PIECE. The table the path is read back from is a byte a cell: 80 MB at `maxCells`, a gigabyte for a long movement
// against a whole book. Over `maxCells` it is not kept. The take is walked once keeping only the rows at every `block`th note,
// and the path is read back from the end one block at a time, each walked again from its rows with a table that size: the same
// path to the last note, for one more walk (there are some 14 to 30 in all) and memory that grows as the root of the take.
function longPlan(n, S, C) {
  const rows = (S + 1) * (8 * (C + 2) + 1); const wide = S * (C + 1);
  const block = Math.min(n, Math.max(1, Math.ceil(Math.sqrt((n * rows) / wide))));
  return { block, bytes: Math.ceil(n / block) * rows + block * wide };
}

// Is a take of `notes` sounds against `heads` heads over what is traced in one table (`matchTake` then takes long: ask it off
// the main thread, ui/pair-soon.js), and can it be asked at all?
export function sizeOfMatch(heads, notes, options = {}) {
  const o = { ...MATCH, ...options }; const cells = notes * heads * (o.clefs.length + 2); const over = cells > o.maxCells;
  return { cells, over, asked: !over || (!!o.long && cells <= o.longCells && longPlan(notes, heads, o.clefs.length + 1).bytes <= o.longBytes) };
}

// The best path of pitches `P` through `page` (from `readings`). Returns { bits } or, traced, { bits, segs }: the
// stretches between jumps in the order played, each a list of { j: played, i: head, c: clef state, d: semitones off }.
export function bestPath(page, P, o, trace = false, weight = null) {
  if (!trace) return { bits: pathBits(page, P, o, weight, page.room ?? undefined) };
  const { size: S, alts, fresh } = page;
  const C = alts.length; const n = P.length; const wide = S * (C + 1);
  const count = new Float64Array(256);
  for (const p of P) count[p] += 1;
  const often = (p) => (count[p] + 0.5) / (n + 20);
  const jump = Math.log2(S) + o.jump; const other = Math.log2(o.other);
  const lanes = () => Array.from({ length: C }, () => new Float64Array(S + 1).fill(LOW));
  let was = lanes(); let now = lanes();
  let top = new Float64Array(S + 1).fill(LOW); let topNow = new Float64Array(S + 1); // the best lane at each head
  let topLane = new Uint8Array(S + 1); let topLaneNow = new Uint8Array(S + 1);
  let gap = new Float64Array(S + 1).fill(LOW); let gapNow = new Float64Array(S + 1).fill(LOW);
  let away = 0; // the best that can be had by this note with no head held
  const block = n * wide > o.maxCells ? longPlan(n, S, C).block : n; // the notes the table holds at once: all of them, but for a long piece
  let codes = null; let base = 0; // code | lane << 4, of the notes from `base` on
  // GOING BACK A LITTLE: a player practising a phrase goes back to its start, again and again. That is a smaller step than a
  // jump anywhere on the page: at most `backWithin` heads back, for `back` bits on top of choosing which of them.
  const back = Number.isFinite(o.back) ? o.back + Math.log2(o.backWithin) : null;
  const behind = back === null ? null : new Float64Array(S + 1); const behindAt = back === null ? null : new Int32Array(S + 1);
  const queue = back === null ? null : new Int32Array(S + 1);
  const from = back !== null ? new Map() : null; // where a step back came from, by cell
  const left = new Int32Array(n + 1).fill(-1); // where `away` was last improved
  const walk = (first, end) => { for (let j = first; j < end; j++) {
    const p = P[j]; const f = often(p);
    const exact = Math.log2(o.exact / f); const near = Math.max(other, Math.log2(o.near / f)); const octave = Math.max(other, Math.log2(o.octave / f));
    const enter = Math.max(away - jump, 0); const enterCode = away - jump >= 0 ? JUMP : BEGIN;
    let best = LOW; let bestAt = -1;
    topNow.fill(LOW);
    if (back !== null) { // behind[i]: the best held head after head i and at most backWithin after it, as of the note before
      let head = 0; let tail = 0;
      for (let i = S; i >= 1; i--) {
        const add = i + 1;
        if (add <= S) { while (tail > head && top[queue[tail - 1]] <= top[add]) tail -= 1; queue[tail++] = add; }
        while (tail > head && queue[head] > i + o.backWithin) head += 1;
        behind[i] = tail > head ? top[queue[head]] : LOW; behindAt[i] = tail > head ? queue[head] : -1;
      }
    }
    for (let c = 0; c < C; c++) {
      const want = alts[c]; const a = was[c]; const b = now[c]; b[0] = LOW;
      const clef = c ? o.clefNew : 0;
      for (let i = 1; i <= S; i++) {
        const h = want[i - 1];
        if (h === NONE && c !== 0) { b[i] = LOW; continue; }
        const d = p - h;
        const s = h === NONE ? o.blind : d === 0 ? exact : d === 1 || d === -1 ? near : d === 12 || d === -12 ? octave : other;
        let v = a[i - 1] + s; let code = STEP; let lane = c;
        const turned = top[i - 1] - (fresh[i - 1] ? o.clefNew : o.clefIn) + s;
        if (turned > v) { v = turned; code = SWITCH; lane = topLane[i - 1]; }
        if (h !== NONE && enter + s - clef > v) { v = enter + s - clef; code = enterCode; lane = c; }
        const found = gap[i - 1] + s - clef; if (found > v) { v = found; code = FOUND; lane = c; }
        if (back !== null && h !== NONE && behind[i] - back + s - clef > v) { v = behind[i] - back + s - clef; code = BACK; lane = c; }
        const extra = a[i] - (d === 0 ? o.again : o.insert) * (weight ? weight[j] : 1); if (extra > v) { v = extra; code = INSERT; lane = c; }
        const over = b[i - 1] - o.skip; if (over > v) { v = over; code = SKIP; lane = c; }
        b[i] = v;
        if (v > topNow[i]) { topNow[i] = v; topLaneNow[i] = c; }
        if (v > best) { best = v; bestAt = (i - 1) * (C + 1) + c; }
        if (codes) {
          codes[(j - base) * wide + (i - 1) * (C + 1) + c] = code | (lane << 4);
          if (code === BACK) from.set((j - base) * wide + (i - 1) * (C + 1) + c, (behindAt[i] - 1) * (C + 1) + topLane[behindAt[i]]);
        }
      }
    }
    gapNow[0] = LOW;
    for (let i = 1; i <= S; i++) {
      let v = topNow[i] - o.gapOpen; let code = STEP;
      const stay = gap[i] - o.gapNote; if (stay > v) { v = stay; code = INSERT; }
      const on = gapNow[i - 1] - o.gapHead; if (on > v) { v = on; code = SKIP; }
      gapNow[i] = v;
      if (codes) codes[(j - base) * wide + (i - 1) * (C + 1) + C] = code | (topLaneNow[i] << 4);
    }
    if (best > away) { away = best; left[j + 1] = bestAt; }
    [was, now] = [now, was]; [top, topNow] = [topNow, top]; [topLane, topLaneNow] = [topLaneNow, topLane]; [gap, gapNow] = [gapNow, gap];
  } };
  const kept = []; // the rows before every block's first note
  if (block >= n) { codes = new Uint8Array(n * wide); walk(0, n); } else {
    for (let first = 0; first < n; first += block) {
      kept.push({ was: was.map((a) => a.slice()), top: top.slice(), topLane: topLane.slice(), gap: gap.slice(), away });
      walk(first, Math.min(n, first + block));
    }
    codes = new Uint8Array(block * wide); base = n; // no block in the table yet
  }
  const bits = away;
  const hold = (note) => { // the table of the block `note` is in
    if (note >= base) return;
    base = Math.floor(note / block) * block; from?.clear();
    const rows = kept[base / block]; kept.length = base / block; // the path only goes back: the later rows are done with
    ({ was, top, topLane, gap, away } = rows);
    walk(base, Math.min(n, base + block));
  };
  const segs = []; let seg = null; let free = true; let at = -1; let j = n;
  while (j > 0) {
    if (free) {
      if (left[j] < 0) { j -= 1; continue; }
      at = left[j]; free = false; seg = []; segs.push(seg);
      continue;
    }
    hold(j - 1);
    const i = Math.floor(at / (C + 1)); const c = at % (C + 1);
    const cell = (j - 1 - base) * wide + at; const packed = codes[cell]; const code = packed & 15; const lane = packed >> 4;
    if (c === C) { // the lost thread
      if (code === STEP) at = i * (C + 1) + lane; else if (code === INSERT) j -= 1; else at -= C + 1;
      continue;
    }
    if (code === INSERT) { j -= 1; continue; }
    if (code === SKIP) { at -= C + 1; continue; }
    seg.push({ j: j - 1, i, c, d: alts[c][i] === NONE ? null : P[j - 1] - alts[c][i] });
    j -= 1;
    if (code === BEGIN) break;
    if (code === JUMP) { free = true; continue; }
    if (code === BACK) { at = from.get(cell); seg = []; segs.push(seg); continue; }
    at = (i - 1) * (C + 1) + (code === FOUND ? C : lane);
  }
  return { bits, segs: segs.reverse().map((s) => s.reverse()) };
}

// WHAT `bestPath` SAYS, WITHOUT THE PATH: its bits and nothing else, which is what the refusal asks some 14 to 30 times a take.
// The same model and, to the last bit, the same number (test: 'the bits alone are the bits of the path'), about three times as
// fast: no codes; what a head's lanes share (the thread, the step back, a jump) is worked out once a head and not once a lane;
// the best of several sums with one addend is the sum of the best, which rounding cannot change (rounding keeps order); a
// played pitch's price is looked up; and a lane is walked only where its clef gives the head another pitch.
const windowOf = (o) => (Number.isFinite(o.back) ? Math.max(1, Math.floor(o.backWithin)) : 0);
const NEVER = -1e12; // added to what a head may not do: far under LOW, and added as 0 elsewhere, so no loop has to ask
// The rows a walk needs, for walks of the same page to share (some thirty of them), and the page as the loops read it: each
// lane's pitches as places in a price list (0: no pitch), and NEVER where a lane has none
function roomFor({ size: S, alts }, o) {
  let low = Infinity; let high = -Infinity;
  for (const a of alts) for (const h of a) if (h !== NONE) { if (h < low) low = h; if (h > high) high = h; }
  const W = windowOf(o); const rows = (k, more = 0) => Array.from({ length: k }, () => new Float64Array(S + 1 + more));
  return {
    low, wide: Math.max(1, high - low + 2), was: rows(alts.length), now: rows(alts.length), rows: [...rows(7), ...rows(2, 2 * W)],
    want: alts.map((a) => Uint16Array.from({ length: S + 1 }, (_, i) => (i === 0 || a[i - 1] === NONE ? 0 : a[i - 1] - low + 1))),
    unread: Float64Array.from({ length: S + 1 }, (_, i) => (i > 0 && alts[0][i - 1] === NONE ? NEVER : 0)),
    // the page as read has every head, priced or not; another clef only those it can price
    pass: alts.map((a, c) => Float64Array.from({ length: S + 1 }, (_, i) => (c && i > 0 && a[i - 1] === NONE ? -NEVER : o.skip))),
  };
}
export function pathBits({ size: S, alts, fresh }, P, o, weight = null, room = roomFor({ size: S, alts }, o)) {
  const C = alts.length; const n = P.length;
  const count = new Float64Array(256);
  for (const p of P) count[p] += 1;
  const jump = Math.log2(S) + o.jump; const other = Math.log2(o.other);
  const { low, wide, rows, want, unread, pass } = room; let { was, now } = room;
  const prices = new Map(); // of a played pitch, by the printed one's place
  const priceOf = (p) => {
    let t = prices.get(p);
    if (!t) {
      const f = (count[p] + 0.5) / (n + 20);
      const exact = Math.log2(o.exact / f); const near = Math.max(other, Math.log2(o.near / f)); const octave = Math.max(other, Math.log2(o.octave / f));
      t = new Float64Array(wide); t[0] = NEVER;
      for (let k = 1; k < wide; k++) { const d = Math.abs(p - low - k + 1); t[k] = d === 0 ? exact : d === 1 ? near : d === 12 ? octave : other; }
      t = [Float64Array.from(t, (x, k) => (k ? x : o.blind)), t]; // a head without a pitch: in the page as read, in another clef
      prices.set(p, t);
    }
    return t;
  };
  for (const a of [...was, ...now, ...rows]) a.fill(LOW);
  let [top, topNow, gap, gapNow] = rows; const [, , , , turned, open, openRead, begins, ends] = rows;
  const turn = Float64Array.from(fresh, (f) => (f ? o.clefNew : o.clefIn));
  const back = Number.isFinite(o.back) ? o.back + Math.log2(o.backWithin) : null; const W = windowOf(o);
  let away = 0;
  for (let j = 0; j < n; j++) {
    const share = weight ? weight[j] : 1; const again = o.again * share; const insert = o.insert * share;
    comeBack(S, W, back, top, begins, ends, open);
    comeTo(S, Math.max(away - jump, 0), top, gap, turn, unread, turned, open, openRead);
    topNow.fill(LOW);
    const price = priceOf(P[j]); const at = P[j] >= low ? P[j] - low + 1 : -1;
    for (let c = 0; c < C; c++) laneOver(S, was[c], now[c], want[c], pass[c], LOW, price[c ? 1 : 0], at, turned, c ? open : openRead, topNow, c ? o.clefNew : 0, again, insert);
    const best = threadLost(S, topNow, gap, gapNow, o.gapOpen, o.gapNote, o.gapHead);
    if (best > away) away = best;
    [was, now] = [now, was]; [top, topNow] = [topNow, top]; [gap, gapNow] = [gapNow, gap];
  }
  return away;
}
// Its loops, each a function of its own so that the browser compiles them as such.
// open[i]: a step back to head i from the best of the next W heads. The heads cut into pieces W long, any such window is the
// end of one piece (`ends`) and the beginning of the next (`begins`)
function comeBack(S, W, back, top, begins, ends, open) {
  if (back === null) { open.fill(LOW); return; }
  let m = LOW;
  for (let i = 1, k = 0; i <= S; i++) { m = k === 0 ? top[i] : Math.max(m, top[i]); begins[i] = m; k = k === W - 1 ? 0 : k + 1; }
  const last = Math.ceil(S / W) * W; for (let i = S + 1; i <= S + W; i++) begins[i] = i <= last ? m : LOW; // no heads past the last
  m = LOW;
  for (let i = S, k = S % W; i >= 1; i--) { m = k === 0 ? top[i] : Math.max(m, top[i]); ends[i] = m; k = k === 0 ? W - 1 : k - 1; }
  for (let i = 1; i <= S; i++) open[i] = Math.max(ends[i + 1], begins[i + W]) - back;
}
// ... or a jump there (`enter`), or the thread found again: all of `open`; `openRead` the same for the page as read, where a
// head nobody could price may only be come to by the thread. `turned`: from another lane at the head before.
function comeTo(S, enter, top, gap, turn, unread, turned, open, openRead) {
  for (let i = 1; i <= S; i++) {
    const g = gap[i - 1]; const f = Math.max(enter, open[i]);
    turned[i] = top[i - 1] - turn[i - 1]; open[i] = Math.max(f, g); openRead[i] = Math.max(f + unread[i], g);
  }
}
// `price` and `pass` (what leaving head i out costs) shut a head this clef does not have; its value is then `floor`
function laneOver(S, a, b, want, pass, floor, price, at, turned, open, topNow, clef, again, insert) {
  let v = b[0]; let before = a[0];
  for (let i = 1; i <= S; i++) {
    const h = want[i]; const s = price[h]; const here = a[i];
    const come = Math.max(Math.max(Math.max(before, turned[i]) + s, open[i] + s - clef), here - (h === at ? again : insert));
    v = Math.max(Math.max(come, floor), v - pass[i]);
    before = here; b[i] = v; topNow[i] = Math.max(topNow[i], v);
  }
}
function threadLost(S, topNow, gap, gapNow, gapOpen, gapNote, gapHead) { // returns the best of the row
  let v = LOW; let best = LOW;
  for (let i = 1; i <= S; i++) {
    const t = topNow[i]; best = Math.max(best, t);
    v = Math.max(Math.max(t - gapOpen, gap[i] - gapNote), v - gapHead); gapNow[i] = v;
  }
  return best;
}

// Takes made of these notes that are not this music. The shuffles are the same every time.
// With `apart`, a shuffle may not put two pieces one after the other where the take has the same two one after the other:
// else a take that plays a phrase over and over is its own rival, since any two of its pieces were played in that order.
function notThis(P, o = MATCH, W = null) {
  // Built on the notes' places in the take, so that with weights (`fragment`) each note keeps its own weight in a rival;
  // which pieces count as played one after the other is still read from their pitches.
  const at = P.map((p, k) => k);
  const back = at.slice().reverse();
  const mix = (list, size) => {
    const blocks = [];
    for (let i = 0; i < list.length; i += size) blocks.push(list.slice(i, i + size));
    const name = (block) => block.map((k) => P[k]).join(',');
    const said = new Map(); // two pieces one after the other, and how often the take has them so
    blocks.slice(1).forEach((b, k) => { const pair = `${name(blocks[k])}|${name(b)}`; said.set(pair, (said.get(pair) ?? 0) + 1); });
    // only a pair the take itself plays more than once: a take that never repeats itself is shuffled as it always was
    const together = (order) => order.slice(1).filter((b, k) => (said.get(`${name(order[k])}|${name(b)}`) ?? 0) > 1).length;
    let seed = 7; let best = null;
    for (let tries = 0; tries < (o.apart ? 24 : 1); tries++) {
      const order = blocks.slice();
      for (let i = order.length - 1; i > 0; i--) {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        const k = Math.floor((seed / 4294967296) * (i + 1));
        [order[i], order[k]] = [order[k], order[i]];
      }
      const bad = o.apart ? together(order) : 0;
      if (!best || bad < best.bad) best = { order, bad };
      if (!bad) break;
    }
    return best.order.flat();
  };
  // phrases of the music out of order are not the music; a take of a few phrases is too short to scramble by the phrase
  const phrases = [8, 16].filter((size) => P.length >= 8 * size).map((size) => mix(at, size));
  const orders = [back, mix(at, 2), mix(at, 4), mix(back, 4), ...phrases];
  const take = (ks) => ({ P: ks.map((k) => P[k]), W: W ? Float64Array.from(ks, (k) => W[k]) : null });
  return [...orders.map(take), ...o.keys.map((by) => ({ P: P.map((p) => p + by), W }))];
}

// The pitch the path took every head of a stretch for. A head it passed over is read as the marked head before it on the
// same printed stave was (else the one after), so a stretch in another clef is in that clef throughout.
function pitchesOf(seg, heads, { alts, fresh }) {
  const from = seg[0].i; const to = seg[seg.length - 1].i;
  const lane = new Array(to - from + 1).fill(null);
  for (const { i, c } of seg) lane[i - from] = c;
  for (let i = from + 1; i <= to; i++) if (lane[i - from] === null && !fresh[i]) lane[i - from] = lane[i - from - 1];
  for (let i = to - 1; i >= from; i--) if (lane[i - from] === null && !fresh[i + 1]) lane[i - from] = lane[i + 1 - from];
  return lane.map((c, k) => {
    const read = heads[from + k].midi ?? heads[from + k].matchMidi ?? null;
    const other = c ? alts[c][from + k] : NONE;
    return other === NONE ? read : other;
  });
}

// THE TAKE'S OWN NOTE LENGTH: the length under which half of its sounding time lies (each sound weighted by how long it
// lasts), so a crowd of short scraps barely moves it while the notes that carry the music do. It grows as the player slows.
export function ownLength(notes) {
  const d = notes.map((n) => n.end - n.start).filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  const total = d.reduce((a, b) => a + b, 0);
  let sum = 0;
  for (const x of d) { sum += x; if (sum >= total / 2) return x; }
  return 0;
}

// SLOW PLAYING HEARS MORE SCRAPS (tempo track, option `fragment`, off by default). A long note is heard as its note and a
// few scraps around it: a bow change, a string ringing on, the change of note itself, a vibrato swing past the split.
// Played at half speed every note is twice as long and carries twice the scraps, each of which the path paid `insert` to
// leave out, until a run of them was dearer than losing the thread, and the take was cut into passes that jump about
// (design 2217 at x0.5: four passes, 142 heads with no time; 2220 refused). Here a sound shorter than `fragment` times
// the take's own note length costs only its share of that to leave out. The take's own length, not seconds: at any tempo
// the same share of its notes are scraps. A longer sound pays in full, and a short one may still be matched to its head.
// ALWAYS ON IT COST CLEAN TAKES: real semiquavers of a fast movement come out of the segmenter at 40-70 ms too, and in a
// figure that repeats (2217 photo, heads 644-666) the cheaper scraps moved the path by one figure; and a slow movement's own
// length is long (2220: 0.91 s, 1.68 s at half speed). So the app asks it only as a second opinion (`fragmentPick`).
function fragmentWeights(notes, fragment) {
  if (!(fragment > 0)) return null;
  const cut = fragment * ownLength(notes);
  if (!(cut > 0)) return null;
  return Float64Array.from(notes, (n) => {
    const d = n.end - n.start;
    return Number.isFinite(d) ? Math.max(0, Math.min(1, d / cut)) : 1;
  });
}

// WHICH OF THE TWO PATHS A TAKE KEEPS (option `fragmentPick`). Either way only an accepted scraps path, and always where the
// plain path was refused. 'passes' (true): the scraps path where it needs fewer passes. 'margin': where its judge's bits over
// what it needed (bits / need: the rivals are weighed with the same weights, so the two shares compare) beat the plain one's.
// FITTED on design 2217, 2219, 2221 (e2e, plain / x0.5 / x0.75 / x1.5 / x2 / rubato / accel, shapes vector + photo and strips):
// hybrid +28.1 against +20.7 (sum of row changes), no row worse than 0.3; told on 2218, 2220, 2222: +30.3 against +28.0,
// jumps +30.1 / +28.5, press +50.2 / +31.7. Fewer passes left 2219 photo x0.5 at 63 (the scraps path: 79, as many passes).
// THE SLOW TAKE'S PATH JUMPS LESS EASILY (option `fragmentJump`, wave 5 tempo). A take played slowly is heard as more sounds per
// printed note: its notes come with scraps, and its own long notes are cut into pieces at a vibrato swing or a bow change. The
// scraps path leaves a scrap out for a share of `insert`, but a stretch whose notes were misheard still costs a sound at a time,
// and at half speed there are twice as many of them, while a jump costs the same 15 bits + log2(heads) at any tempo. So the slow
// take's path jumped away from a stretch it had placed and came back (design 2219 x0.5, vector: [1,218] [254,292] [7,573]
// [297,573] for [1,292] [7,573] [297,573]; 2217 x0.5: [3,1031] [1046,1119] for one pass), and the heads it skipped got no time.
// With `fragmentJump` the scraps path places its sounds with this jump price instead. Only the placing: the judge's
// `proofJump`, and so `bits`, `need` and the keep rule below, are exactly as before: the same path is kept, and only where it is
// the scraps path may its passes change. (The one refusal that reads the placed path, `otherClef`, may in principle move with
// them: checked with the refusal table, wave 5 tempo REPORT.)
export function scrapsPath(options, o = { ...MATCH, ...options }) {
  return { ...options, fragmentPick: false, ...(Number(o.fragmentJump) > 0 ? { jump: Number(o.fragmentJump) } : {}) };
}

export function keepScraps(plain, scraps, rule = 'passes') {
  if (!scraps?.accepted) return false;
  if (!plain?.accepted) return true;
  if (rule === 'margin') return scraps.bits / scraps.need > plain.bits / plain.need;
  return scraps.segs.length < plain.segs.length;
}

/**
 * The take against the page.
 *
 * Returns null where nothing can be asked (no head with a position, too few notes, or a page times a take too large
 * to trace). Otherwise `{ bits, rival, need, accepted, octave, segs }`:
 *   bits     how much better the page explains the take than chance does
 *   rival    the same for the best of the takes that are not this music
 *   need     what bits has to reach: rival + max(floor, margin * sqrt(notes))
 *   segs     [{ from, to, midis, marks: [{ headIndex, index, off, read }] }], one per stretch between jumps, in the order
 *            played. `midis` is the pitch the path took each head from..to for; `off` how many semitones the sound was
 *            from it (null: unpriced), `read` whether it is the pitch the page read.
 */
export function matchTake(heads, played, options = {}) {
  const first = matchOnPage(heads, played, options);
  if (!options.named || !first || first.accepted) return first;
  const kept = onlyNamed(heads); const page = kept ? kept.map((i) => heads[i]) : heads;
  for (const take of [kept ? played : null, options.folded ? foldHops(played) : null]) { // as heard, then with its hops folded
    const again = take && matchOnPage(page, take, { ...options, outright: false, brief: true });
    if (again?.accepted) return onWholePage(again, kept ?? heads.map((_, i) => i));
  }
  return first;
}

// THE HEADS NOBODY PRINTED (option `named`, wave 10 refusals; ~/data/sync-bench/wave10/refusals/REPORT.md). The head finder circles
// rests, flags and letters too, 13 to 37 of them per 100 printed heads, and the strip reader names none of them. Each cost the
// right take `skip` bits to pass over, which is most of what a printed head that agrees is worth: a flute part with 254 of 254
// pitches read right was refused for 458 heads that do not exist, and 36 right notes of an oboe part fell 4 to 14 bits short.
// MEASURED on the 722 dev pages of the generalisation set: on a line where the reader named anything, 99.6 % of the heads
// without a name on the URMP and expressive pages are not on the paper, 83 % on Bach's (whose dense chords it drops).
// So a take that was REFUSED is asked once more against the heads with a name alone, at the same bar, and placed on them.
// Only then: a take the whole page already takes is answered as before, to the byte. And never as "its own reverse" (`outright`,
// matchWhole): 10 notes of one movement of BWV 1002 were taken for another in the same key that way, 3 times in 50,910 cuts.
// A line without a single name was not read, so nothing is known of its heads: they stay.
/** The places of the heads that stay, or null where there is nothing to leave out (or too little left to ask). */
export function onlyNamed(heads) {
  const line = (h) => `${h.page}:${h.staff}`;
  const read = new Set((heads ?? []).filter((h) => h.named).map(line));
  const kept = []; (heads ?? []).forEach((h, i) => { if (h.named !== false || !read.has(line(h))) kept.push(i); });
  return kept.length < 2 || kept.length === heads.length ? null : kept;
}
// THE EAR'S OCTAVE HOPS (option `folded`, asked with `named`, after it). A held note is now and then heard as its own octave and back,
// several times over (ev-06-exaggerated, one C5 of 0.9 s as ten sounds, C5 C6 C5 C6 ...; 186 sounds for 62 notes), and every one
// of them costs the path `insert` and raises the bar. Sounds that touch and go an octave up or down each time, three or more
// of them, are one sound here: at the first one's place, in the octave that sounded longer. Two are left as heard: music
// prints an octave leap, and hardly ever one that leaps back at once and touches.
const TOUCH = 0.06; // s
/** The take with each run of hops as one sound (the others keep their places in the list, without a pitch), or null: no run. */
export function foldHops(played) {
  const line = (played ?? []).map((note, index) => ({ note, index })).filter(({ note }) => Number.isFinite(note?.midi) && !note.chord)
    .sort((x, y) => x.note.start - y.note.start || x.index - y.index);
  let out = null;
  for (let a = 0, b; a < line.length; a = Math.max(b, a + 1)) {
    b = a + 1;
    while (b < line.length && Math.abs(Math.round(line[b].note.midi) - Math.round(line[b - 1].note.midi)) === 12
      && line[b].note.start - line[b - 1].note.end < TOUCH
      && (b - a < 2 || Math.round(line[b].note.midi) === Math.round(line[b - 2].note.midi))) b += 1;
    if (b - a < 3) { b = a + 1; continue; }
    out ??= played.slice();
    const run = line.slice(a, b); const long = [0, 1].map((k) => run.reduce((t, { note }, i) => t + (i % 2 === k ? note.end - note.start : 0), 0));
    out[run[0].index] = { ...run[0].note, midi: run[long[1] > long[0] ? 1 : 0].note.midi, end: run[run.length - 1].note.end };
    for (const { index, note } of run.slice(1)) out[index] = { ...note, midi: null };
  }
  return out;
}
// An answer about the kept heads, said of all of them: a head that was left out has no pitch and no mark.
function onWholePage(found, kept) {
  return {
    ...found, named: true,
    segs: found.segs.map(({ from, to, midis, marks }) => {
      const all = new Array(kept[to] - kept[from] + 1).fill(null);
      midis.forEach((m, k) => { all[kept[from + k] - kept[from]] = m; });
      return { from: kept[from], to: kept[to], midis: all, marks: marks.map((m) => ({ ...m, headIndex: kept[m.headIndex] })) };
    }),
  };
}

function matchOnPage(heads, played, options) {
  const { transpose, ...asked } = options;
  if (!transpose) return matchAsPlayed(heads, played, options);
  const own = transpose.set ? matchMoved(heads, played, asked, [transpose.set]) : null;
  if (own) return own;
  const concert = matchAsPlayed(heads, played, asked);
  if (!concert || concert.accepted || !transpose.common) return concert;
  return matchMoved(heads, played, { ...asked, ...transpose.strict }, transpose.common) ?? concert;
}

// THE PLAYER'S OWN PART (option `transpose`, analysis/transposition.js transposeFor): the page prints the written pitch and the
// microphone hears the sounding one. The take is moved by the one interval of `parts` ({ id, name, by: [semitones] }) whose
// notes fit the page AS IT WAS READ best (in the printed clefs only: a fifth up is also the same stave in tenor clef), and is then
// judged like any other take, against its own shuffles and against every other key (`keyTest`), so moving it buys no easier bar.
// No octaves are searched on top: `by` names those an instrument really sounds in. Accepted: the answer of the moved take, its
// `octave` the whole interval (the pairing's octaveShift: played + shift = printed) and `part` which one; else null.
export function matchMoved(heads, played, options, parts) {
  const best = bestMove(heads, played, options, parts);
  if (!best) return null;
  const moved = played.map((n) => (Number.isFinite(n?.midi) ? { ...n, midi: n.midi + best.by } : n));
  const found = matchWhole(heads, moved, { ...options, octaves: false, outright: false });
  return found?.accepted ? { ...found, octave: best.by, part: { id: best.id, name: best.name } } : null;
}
/** The one interval of `parts` that fits the page as it was read better than the take as played does ({ id, name, by }), or null. */
export function bestMove(heads, played, options, parts) {
  const o = { ...MATCH, ...options };
  const line = (played ?? []).filter((n) => Number.isFinite(n?.midi) && !n.chord).sort((x, y) => x.start - y.start);
  if ((heads ?? []).length < 2 || line.length < 4 || line.length * heads.length * (o.clefs.length + 2) > o.maxCells) return null;
  const asRead = readings(heads, []);
  if (asRead.alts[0].every((m) => m === NONE)) return null;
  const fit = (by) => bestPath(asRead, line.map((n) => Math.max(0, Math.min(255, Math.round(n.midi + by)))), { ...o, jump: o.proofJump }).bits;
  let best = null; let bits = fit(0);
  for (const { id, name, by: all } of parts) for (const by of all) { const got = fit(by); if (got > bits) { bits = got; best = { id, name, by }; } }
  return best;
}

function matchAsPlayed(heads, played, options) {
  const whole = matchWhole(heads, played, options);
  if (!options.loops || whole?.accepted) return whole;
  return judgeOnePass(heads, played, { ...MATCH, ...options }) ?? whole;
}

function matchWhole(heads, played, options) {
  const o = { ...MATCH, ...options };
  if (o.fragment > 0 && o.fragmentPick) {
    // matchWhole, not matchTake: the two whole-take paths are weighed here, and a loop (`loops`) is judged once, after both
    // `brief`: leaving a scrap out costs the scraps path less and nothing costs it more, so where it stays under the bar without
    // any rival, as played and in every octave, the plain path does too: most wrong takes are done with here, for half the work
    const early = o.brief ? matchWhole(heads, played, scrapsPath(options, o)) : null;
    if (early?.under) return early;
    const plain = matchWhole(heads, played, { ...options, fragment: null, fragmentPick: false });
    if (!plain || (plain.accepted && plain.segs.length <= 1)) return plain; // one pass cannot be bettered: not asked twice
    const scraps = early ?? matchWhole(heads, played, scrapsPath(options, o));
    return keepScraps(plain, scraps, o.fragmentPick) ? { ...scraps, scraps: true } : plain;
  }
  const all = heads ?? [];
  // the chord voice is the second string of a double stop, sorted into the take by when it closed: not a line of music
  const line = (played ?? []).map((note, index) => ({ note, index }))
    .filter(({ note }) => Number.isFinite(note?.midi) && !note.chord)
    .sort((x, y) => x.note.start - y.note.start || x.index - y.index);
  if (all.length < 2 || line.length < 4) return null;
  const page = readings(all, o.clefs);
  if (page.alts.every((a) => a.every((m) => m === NONE))) return null;
  if (!sizeOfMatch(all.length, line.length, o).asked) return null;
  const proof = { ...o, jump: o.proofJump }; page.room = roomFor(page, proof);
  const clamp = (m) => Math.max(0, Math.min(255, Math.round(m)));
  const P0 = line.map(({ note }) => clamp(note.midi));
  const W = fragmentWeights(line.map(({ note }) => note), o.fragment);
  const over = Math.max(o.floor, o.margin * Math.sqrt(P0.length));
  const judge = (P, bits) => {
    let rival = 0;
    for (const other of notThis(P, o, W)) {
      if (o.brief && bits < rival + over) break; // only whether it is accepted is asked (matchTake `named`): one rival it cannot beat will do
      rival = Math.max(rival, bestPath(page, other.P.map(clamp), proof, false, other.W).bits);
    }
    return { bits, rival, need: rival + over };
  };
  let octave = 0; let P = P0; let verdict = judge(P0, bestPath(page, P0, proof, false, W).bits);
  let most = verdict.bits;
  // A take an octave or two from the page is still this page, if it fits twice as well there as where it was played.
  // Asked only where it was refused as played.
  if (verdict.bits < verdict.need && o.octaves !== false) {
    let best = verdict.bits * 2 + o.floor;
    for (const by of [12, -12, 24, -24]) {
      const moved = P0.map((p) => clamp(p + by));
      const bits = bestPath(page, moved, proof, false, W).bits;
      most = Math.max(most, bits);
      if (bits > best) { best = bits; octave = by; P = moved; }
    }
    if (octave) verdict = judge(P, best);
  }
  if (o.brief && most < over) return { ...verdict, accepted: false, under: true, segs: [] };
  const often = new Map(); // the best any page could do for these notes
  for (const p of P) often.set(p, (often.get(p) ?? 0) + 1);
  const perfect = P.reduce((sum, p) => sum + Math.log2(o.exact / ((often.get(p) + 0.5) / (P.length + 20))), 0);
  // MUSIC THAT IS ITS OWN REVERSE. A scale up and down, an arpeggio, is the same music backwards and nearly the same
  // moved by a fourth, so it can never beat what is made of it. It does not have to where the page explains it outright.
  // Not for a take moved to the player's own part (`outright: false`, matchMoved): 16 notes of another piece got in this way, a tone off.
  if (o.outright !== false && verdict.bits >= Math.max(2 * o.floor, o.whole * perfect)) verdict.need = Math.min(verdict.need, verdict.bits);
  const answer = { ...verdict, perfect, accepted: false, octave, notes: P.length, otherClef: null, segs: [] };
  if (verdict.bits < verdict.need) return answer;
  // IN ANOTHER KEY. A take moved by a fifth is the page read in tenor clef, so the rivals above, which may read any clef,
  // cannot tell it from the page. The page as it was read can: if the take moved by some number of semitones fits the
  // page, in the clefs printed, better than the take as played fits it in any clef, the take is in another key.
  // The moves asked are those up to three octaves either way, not a whole number of octaves, that bring the most of the
  // take's pitches onto pitches the page prints (counted as two lists of pitches, without order): the best KEY_TRIES.
  if (o.keyTest) {
    const asRead = { ...page, alts: page.alts.slice(0, 1), room: null }; asRead.room = roomFor(asRead, proof);
    const printed = new Float64Array(256); for (const m of page.alts[0]) if (m !== NONE) printed[m] += 1;
    const tries = [];
    for (let by = -36; by <= 36; by++) {
      if (by % 12 === 0) continue;
      let overlap = 0; for (const p of P0) overlap += printed[clamp(p + by)];
      tries.push({ by, overlap });
    }
    tries.sort((x, y) => y.overlap - x.overlap || Math.abs(x.by) - Math.abs(y.by));
    let key = 0; let keyBits = 0;
    for (const { by } of tries.slice(0, KEY_TRIES)) {
      const bits = bestPath(asRead, P0.map((p) => clamp(p + by)), proof, false, W).bits;
      if (bits > keyBits) { keyBits = bits; key = by; }
    }
    answer.key = key; answer.keyBits = keyBits;
    if (keyBits >= verdict.bits) return answer;
  }
  // The sounds are placed without the step back unless asked (`backPlaced`): on whole takes it cut passes into slivers a
  // few heads long where a figure comes round again (2220 raster: right note 59.7 -> 50.7), and a phrase practised
  // over and over earns a jump anyway once it is believed.
  const placed = { ...o, back: o.backPlaced && o.repeats !== false ? o.back : null };
  page.room = null; // the path wants the memory
  const { segs } = bestPath(page, P, o.repeats === false ? { ...placed, jump: 1e9 } : placed, true, W);
  // A TAKE IN ANOTHER KEY IS THE SAME MUSIC READ IN ANOTHER CLEF: a fifth up from a bass stave is that stave in tenor
  // clef. So the path may correct the reader here and there and may not overrule it on most of the page. Where the page
  // read no clef there is nothing to overrule.
  const said = segs.flat().filter(({ i }) => page.alts[0][i] !== NONE);
  const otherClef = said.filter(({ c }) => c !== 0).length / (said.length || 1);
  if (otherClef > o.otherClef) return { ...answer, otherClef };
  return {
    ...answer, accepted: true, otherClef,
    segs: segs.map((seg) => ({
      from: seg[0].i,
      to: seg[seg.length - 1].i,
      midis: pitchesOf(seg, all, page),
      marks: seg.map(({ j, i, c, d }) => ({
        headIndex: i, index: line[j].index, off: d, read: c === 0,
      })),
    })),
  };
}

// ---- A PRACTICE LOOP, OR A SHORT TAKE: JUDGE ONE PASS ---------------------------------------------------------------
// WHY. The refusal above asks a take to beat its rivals by MARGIN * sqrt(notes). A phrase played again and again earns
// nothing for the repeats (going back costs bits, and the notes are the same notes) and raises the bar by its length, so
// 157 of 162 right practice loops were refused (median 8.5 bits against a need of 33.6; ~/data/sync-bench/wave4/gaps/
// REPORT.md Q4). One pass has no repeats to pay for. It is judged alone, as one stretch of the page with no jumps:
//   - it must beat its own shuffles, its reverse and its moves by `keys` by `onePass.over` bits (what the whole-take
//     refusal asks, without the sqrt(notes) growth), and
//   - it must beat the best window ELSEWHERE on the page by `onePass.unique` bits (a phrase that fits two places is not found).
// Only the page as read is asked (no other clef: the reader's clef is not overruled here). A take of at most
// `onePass.short` notes that is not a loop is judged whole the same way. Placement: the take's sounds on the heads around
// the window, going back to the start for the price of a small jump.

// the smallest period (>= 4 notes) at which the pitch line repeats itself, or null
function periodOf(P, o) {
  const n = P.length;
  for (let p = 4; p <= n / o.passes; p++) {
    let miss = 0;
    for (let j = 0; j + p < n; j++) if (P[j] !== P[j + p]) miss += 1;
    if (miss / (n - p) <= o.period) return p;
  }
  return null;
}

function shufflesOf(Q, count) {
  const out = []; let seed = 13;
  for (let t = 0; t < count; t++) {
    const q = Q.slice();
    for (let i = q.length - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      const r = Math.floor((seed / 4294967296) * (i + 1));
      [q[i], q[r]] = [q[r], q[i]];
    }
    out.push(q);
  }
  return out;
}

function judgeOnePass(heads, played, o) {
  const all = heads ?? [];
  const line = (played ?? []).map((note, index) => ({ note, index }))
    .filter(({ note }) => Number.isFinite(note?.midi) && !note.chord)
    .sort((x, y) => x.note.start - y.note.start || x.index - y.index);
  if (all.length < 2 || line.length < 4) return null;
  const clamp = (m) => Math.max(0, Math.min(255, Math.round(m)));
  const P = line.map(({ note }) => clamp(note.midi));
  const one = { ...MATCH.onePass, ...o.onePass };
  const period = periodOf(P, one);
  if (!period && P.length > one.short) return null;
  const Q = period ? P.slice(0, period) : P;
  const full = readings(all, o.clefs);
  const asRead = { ...full, alts: full.alts.slice(0, 1) };
  if (asRead.alts[0].every((m) => m === NONE)) return null;
  if (Q.length * all.length * 2 > o.maxCells) return null;
  const plain = { ...o, jump: 1e9, back: null };
  const top = bestPath(asRead, Q, plain, true);
  const marks = top.segs.flat();
  if (!marks.length) return null;
  const lo = Math.min(...marks.map((m) => m.i)); const hi = Math.max(...marks.map((m) => m.i));
  const masked = { ...asRead, alts: asRead.alts.map((a) => { const b = Int16Array.from(a); for (let i = Math.max(0, lo - Q.length); i <= Math.min(b.length - 1, hi + Q.length); i++) b[i] = NONE; return b; }) };
  const elsewhere = bestPath(masked, Q, plain).bits;
  const own = Math.max(0, bestPath(asRead, Q.slice().reverse(), plain).bits,
    ...shufflesOf(Q, one.shuffles).map((q) => bestPath(asRead, q, plain).bits),
    ...o.keys.map((by) => bestPath(asRead, Q.map((p) => clamp(p + by)), plain).bits));
  const verdict = { bits: top.bits, rival: Math.max(own, elsewhere), need: Math.max(own + one.over, elsewhere + one.unique), own, elsewhere };
  const answer = { ...verdict, perfect: 0, accepted: false, octave: 0, notes: P.length, otherClef: null, segs: [], loop: period ?? 0 };
  if (top.bits < verdict.need) return answer;
  // place every sound: the take against the heads of the window and a little around it, one path, a pass may start again
  const from = Math.max(0, lo - one.pad); const to = Math.min(all.length - 1, hi + one.pad);
  const sub = all.slice(from, to + 1);
  const subPage = readings(sub, o.clefs);
  const placing = { ...o, jump: one.loopJump, back: null };
  const placed = bestPath({ ...subPage, alts: subPage.alts.slice(0, 1) }, P, placing, true);
  const said = placed.segs.filter((seg) => seg.length);
  if (!said.length) return answer;
  return {
    ...answer, accepted: true, otherClef: 0,
    segs: said.map((seg) => ({
      from: from + seg[0].i,
      to: from + seg[seg.length - 1].i,
      midis: pitchesOf(seg, sub, { ...subPage, alts: subPage.alts.slice(0, 1) }),
      marks: seg.map(({ j, i, c, d }) => ({ headIndex: from + i, index: line[j].index, off: d, read: c === 0 })),
    })),
  };
}
