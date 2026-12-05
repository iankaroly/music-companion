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
  maxCells: 80e6,                                    // above this the path is not traced: the caller keeps its old answer
  fragment: null,                                     // OFF. A share (0.5): a sound shorter than this share of the take's own
                                                      // note length (`ownLength`) costs that much less to leave out (tempo track)
  fragmentPick: false,                                // true / 'passes': the path with `fragment` is a second opinion, taken only
                                                      // where the path without it refused the take or needed more passes;
                                                      // 'margin': ... or was judged with a smaller margin over its rivals (keepScraps)
  clefs: Object.freeze(['bass', 'treble', 'tenor', 'alto']),
});

const NONE = -999;
const KEY_TRIES = 4;
const LOW = -1e9;

// What each head could be: as the page read it, then in each clef.
function readings(heads, clefs) {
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

// The best path of pitches `P` through `page` (from `readings`). Returns { bits } or, traced, { bits, segs }: the
// stretches between jumps in the order played, each a list of { j: played, i: head, c: clef state, d: semitones off }.
function bestPath({ size: S, alts, fresh }, P, o, trace = false, weight = null) {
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
  const codes = trace ? new Uint8Array(n * wide) : null; // code | lane << 4
  // GOING BACK A LITTLE: a player practising a phrase goes back to its start, again and again. That is a smaller step than a
  // jump anywhere on the page: at most `backWithin` heads back, for `back` bits on top of choosing which of them.
  const back = Number.isFinite(o.back) ? o.back + Math.log2(o.backWithin) : null;
  const behind = back === null ? null : new Float64Array(S + 1); const behindAt = back === null ? null : new Int32Array(S + 1);
  const queue = back === null ? null : new Int32Array(S + 1);
  const from = trace && back !== null ? new Map() : null; // where a step back came from, by cell
  const left = trace ? new Int32Array(n + 1).fill(-1) : null; // where `away` was last improved
  for (let j = 0; j < n; j++) {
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
          codes[j * wide + (i - 1) * (C + 1) + c] = code | (lane << 4);
          if (code === BACK) from.set(j * wide + (i - 1) * (C + 1) + c, (behindAt[i] - 1) * (C + 1) + topLane[behindAt[i]]);
        }
      }
    }
    gapNow[0] = LOW;
    for (let i = 1; i <= S; i++) {
      let v = topNow[i] - o.gapOpen; let code = STEP;
      const stay = gap[i] - o.gapNote; if (stay > v) { v = stay; code = INSERT; }
      const on = gapNow[i - 1] - o.gapHead; if (on > v) { v = on; code = SKIP; }
      gapNow[i] = v;
      if (codes) codes[j * wide + (i - 1) * (C + 1) + C] = code | (topLaneNow[i] << 4);
    }
    if (best > away) { away = best; if (left) left[j + 1] = bestAt; }
    [was, now] = [now, was]; [top, topNow] = [topNow, top]; [topLane, topLaneNow] = [topLaneNow, topLane]; [gap, gapNow] = [gapNow, gap];
  }
  if (!trace) return { bits: away };
  const segs = []; let seg = null; let free = true; let at = -1; let j = n;
  while (j > 0) {
    if (free) {
      if (left[j] < 0) { j -= 1; continue; }
      at = left[j]; free = false; seg = []; segs.push(seg);
      continue;
    }
    const i = Math.floor(at / (C + 1)); const c = at % (C + 1);
    const cell = (j - 1) * wide + at; const packed = codes[cell]; const code = packed & 15; const lane = packed >> 4;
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
  return { bits: away, segs: segs.reverse().map((s) => s.reverse()) };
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
  const o = { ...MATCH, ...options };
  if (o.fragment > 0 && o.fragmentPick) {
    const plain = matchTake(heads, played, { ...options, fragment: null, fragmentPick: false });
    if (!plain || (plain.accepted && plain.segs.length <= 1)) return plain; // one pass cannot be bettered: not asked twice
    const scraps = matchTake(heads, played, { ...options, fragmentPick: false });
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
  if (line.length * all.length * (o.clefs.length + 2) > o.maxCells) return null;
  const proof = { ...o, jump: o.proofJump };
  const clamp = (m) => Math.max(0, Math.min(255, Math.round(m)));
  const P0 = line.map(({ note }) => clamp(note.midi));
  const W = fragmentWeights(line.map(({ note }) => note), o.fragment);
  const judge = (P, bits) => {
    const rival = Math.max(0, ...notThis(P, o, W).map((other) => bestPath(page, other.P.map(clamp), proof, false, other.W).bits));
    return { bits, rival, need: rival + Math.max(o.floor, o.margin * Math.sqrt(P.length)) };
  };
  let octave = 0; let P = P0; let verdict = judge(P0, bestPath(page, P0, proof, false, W).bits);
  // A take an octave or two from the page is still this page, if it fits twice as well there as where it was played.
  // Asked only where it was refused as played.
  if (verdict.bits < verdict.need) {
    let best = verdict.bits * 2 + o.floor;
    for (const by of [12, -12, 24, -24]) {
      const moved = P0.map((p) => clamp(p + by));
      const bits = bestPath(page, moved, proof, false, W).bits;
      if (bits > best) { best = bits; octave = by; P = moved; }
    }
    if (octave) verdict = judge(P, best);
  }
  const often = new Map(); // the best any page could do for these notes
  for (const p of P) often.set(p, (often.get(p) ?? 0) + 1);
  const perfect = P.reduce((sum, p) => sum + Math.log2(o.exact / ((often.get(p) + 0.5) / (P.length + 20))), 0);
  // MUSIC THAT IS ITS OWN REVERSE. A scale up and down, an arpeggio, is the same music backwards and nearly the same
  // moved by a fourth, so it can never beat what is made of it. It does not have to where the page explains it outright.
  if (verdict.bits >= Math.max(2 * o.floor, o.whole * perfect)) verdict.need = Math.min(verdict.need, verdict.bits);
  const answer = { ...verdict, perfect, accepted: false, octave, notes: P.length, otherClef: null, segs: [] };
  if (verdict.bits < verdict.need) return answer;
  // IN ANOTHER KEY. A take moved by a fifth is the page read in tenor clef, so the rivals above, which may read any clef,
  // cannot tell it from the page. The page as it was read can: if the take moved by some number of semitones fits the
  // page, in the clefs printed, better than the take as played fits it in any clef, the take is in another key.
  // The moves asked are those up to three octaves either way, not a whole number of octaves, that bring the most of the
  // take's pitches onto pitches the page prints (counted as two lists of pitches, without order): the best KEY_TRIES.
  if (o.keyTest) {
    const asRead = { ...page, alts: page.alts.slice(0, 1) };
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
