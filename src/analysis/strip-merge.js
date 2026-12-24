// The strip reader's names put onto the app's own noteheads.
//
// POSITIONS FROM THE APP, NAMES FROM THE READER. The reader knows a note's place to a step of 8 px along its picture,
// which is no place to draw a ring; scan-read.js knows where the head is and often not what it is called. They are
// matched along the staff in printed order, by x and by height. A head with no partner is left WITHOUT a name (it is
// usually an accidental, a letter or a rest the head finder circled) and a note with no partner becomes a head at the
// reader's own place, marked `via: 'strip'`, so that music the head finder missed can still be paired with a take.
//
// The page that comes out has exactly scan-read.js's shape. A staff that was named carries `named: true` and its heads
// carry `midi` themselves; notesInOrder takes that and works nothing out from the clef and key.
import { placeOf, staffPath, interp, SIDE, LONG, TRACE_STEP } from './strip-image.js';
import { DEFAULT_CLEFKEY } from './clefkey-option.js';
import { accidentalsFit, agreeAtBreaks, carryLines, closingOf, notesOf, meterAfter, oneMark, opening, repaired, withoutOpening } from './strip-tokens.js';

const CLEF_NAME = { 'clef-G2': 'treble', 'clef-F4': 'bass', 'clef-C3': 'alto', 'clef-C4': 'tenor' };
// CTC marks a note a little before its head's middle (measured, docs/strip-reader.md); in staff spaces.
export const X_BIAS = 0.42;
const DX = 0.9; const DSTEP = 0.9;   // how far apart a pair may usually be: staff spaces, and half spaces
const FAR_X = 1.7; const FAR_STEP = 1.6;
const GAP = 2.2;                     // the cost of leaving one unpaired
// How sure the reader must be of a line, on average, for it to be music. Looked at on four photographs: real lines
// 0.93 to 1.00 (0.85 for one cut from a staff line that had left the print), titles and wood grain 0.40 to 0.66.
const SURE = 0.8;
// A LINE THAT STARTS AT THE PAGE'S EDGE MAY HAVE LOST ITS START. Straightening a bent or slanted photograph can cut the
// left of the page off, clef and key with it, and the reader then makes a clef of whatever it sees first. Measured on the
// reader author's angled and curved photographs as the app stores them (docs/strip-reader.md): of the staves starting at
// the left edge, 134 of 190 opening clefs were wrong; further in, 0 of 203. So those openings are not believed, only
// their neighbours', unless the lines bear each other out (openingsHold below: a clean page cropped tight starts there too).
// At the edge is: in the first column the staff finder's marks are looked up in, half way to the second and no further.
const CUT = 1.5 * TRACE_STEP;
const NEAR = 2.5 * TRACE_STEP; // ...and the second column (option nearEdge, below)
// all but a handful of whole lines read their clef at 0.99 or more. Higher believes fewer pages cut evenly through their
// clefs and fewer soft scans; on the photographs and on pages cropped at the staff's start 0.5 to 0.99 gave the same, but
// not on pages cut a space in or more: 0.99 there costs right names (88 survey pages cut 1 space in, 99.4 -> 97.7%;
// 1.5 spaces in, 44.9 -> 19.0), and it changes 26 of 989 wave 2 pages, one of them a tight crop of the Concerto photograph
const SURE_CLEF = 0.9;
const SAME_X = 0.7; const SAME_STEP = 0.75; // a note and a head this near, both left over, are the same ink
const CHORD = 0.55;                  // heads this near in x (staff spaces) are one chord

/**
 * Which head each note is. `notes` [{ x, y, chord }] and `heads` [{ x, y }] in pixels, `space` in pixels.
 * Order-preserving, so one missed head cannot pull the rest of the line over by one. Returns head index or -1 per note.
 */
export function pairAlong(notes, heads, space) {
  const order = heads.map((_, i) => i).sort((a, b) => heads[a].x - heads[b].x);
  const sorted = [];
  for (let i = 0; i < order.length;) {
    let j = i + 1;
    while (j < order.length && heads[order[j]].x - heads[order[i]].x < CHORD * space) j += 1;
    sorted.push(...order.slice(i, j).sort((a, b) => heads[b].y - heads[a].y));
    i = j;
  }
  // the reader writes a chord's notes one after another, two to five steps apart and AROUND the place the chord stands
  // (looked at on five chords of the third cello suite: the mean of the marks was within a space of the heads where the
  // first was up to 2.2 before them, out of reach), so all of them stand at their mean, with no lead to take off
  const columns = new Map();
  notes.forEach((n) => columns.set(n.chord, [...(columns.get(n.chord) ?? []), n.x]));
  const xs = notes.map((n) => { const c = columns.get(n.chord); return c.reduce((a, b) => a + b, 0) / c.length; });
  const alone = notes.map((n) => columns.get(n.chord).length === 1);
  const run = (bias) => {
    const N = notes.length; const M = sorted.length;
    const cost = Array.from({ length: N + 1 }, () => new Float64Array(M + 1));
    const move = Array.from({ length: N + 1 }, () => new Uint8Array(M + 1));
    for (let i = 1; i <= N; i++) { cost[i][0] = i * GAP; move[i][0] = 1; }
    for (let j = 1; j <= M; j++) { cost[0][j] = j * GAP; move[0][j] = 2; }
    for (let i = 1; i <= N; i++) for (let j = 1; j <= M; j++) {
      const h = heads[sorted[j - 1]];
      const dx = (h.x - xs[i - 1]) / space - (alone[i - 1] ? bias : 0); const ds = (h.y - notes[i - 1].y) / (space / 2);
      const pair = Math.abs(dx) <= FAR_X && Math.abs(ds) <= FAR_STEP ? cost[i - 1][j - 1] + (dx / DX) ** 2 + (ds / DSTEP) ** 2 : Infinity;
      const a = cost[i - 1][j] + GAP; const b = cost[i][j - 1] + GAP;
      if (pair <= a && pair <= b) { cost[i][j] = pair; move[i][j] = 0; } else if (a <= b) { cost[i][j] = a; move[i][j] = 1; } else { cost[i][j] = b; move[i][j] = 2; }
    }
    const out = new Array(N).fill(-1);
    for (let i = N, j = M; i > 0 || j > 0;) {
      const m = i === 0 ? 2 : j === 0 ? 1 : move[i][j];
      if (m === 0) { out[i - 1] = sorted[j - 1]; i -= 1; j -= 1; } else if (m === 1) i -= 1; else j -= 1;
    }
    return out;
  };
  // twice: the first pass says how far this line's marks really sit from its heads
  const first = run(X_BIAS);
  const off = first.map((h, i) => (h < 0 || !alone[i] ? null : (heads[h].x - xs[i]) / space)).filter((v) => v !== null).sort((a, b) => a - b);
  const bias = off.length < 5 ? X_BIAS : Math.max(0, Math.min(0.9, off[off.length >> 1]));
  const head = off.length < 5 ? first : run(bias);
  // THE SAME INK LEFT OVER TWICE. Where a chord's heads stand side by side the order the notes are written in is not the
  // order the heads stand in, and the pairing above cannot cross. The heads it left go to the notes it left that stand there.
  const over = [];
  head.forEach((h, i) => {
    if (h >= 0) return;
    heads.forEach((x, j) => {
      // a second's head is pushed to the other side of its stem, where its own mark is nearer than the chord's middle
      const dx = Math.min(...[[xs[i], alone[i] ? bias : 0], [notes[i].x, bias]].map(([from, lead]) => Math.abs((x.x - from) / space - lead)));
      const ds = Math.abs((x.y - notes[i].y) / (space / 2));
      if (dx <= SAME_X && ds <= SAME_STEP) over.push({ i, j, far: dx * dx + ds * ds });
    });
  });
  const used = new Set(head);
  for (const { i, j } of over.sort((a, b) => a.far - b.far)) if (head[i] < 0 && !used.has(j)) { head[i] = j; used.add(j); }
  return { head, bias, at: xs.map((x, i) => x + (alone[i] ? bias * space : 0)) };
}

const middleAt = (lines, x) => {
  const { middle } = staffPath(lines);
  return interp(x, middle.map((p) => p[0]), middle.map((p) => p[1]));
};

/** Which of the app's staves a traced line is, or -1. Its middle, half way along, within `near` of a space of theirs. */
export function staffOfLine(page, lines, w, h, near = 1.5) {
  const { middle, space } = staffPath(lines);
  const s = space[space.length >> 1];
  let best = -1; let dist = near;
  (page?.staves ?? []).forEach((staff, i) => {
    // the nearest of three places along it: the app's line can leave the print at one end of a bent page
    for (const k of [0.25, 0.5, 0.75]) {
      const m = middle[Math.round((middle.length - 1) * k)];
      const at = Math.max(0, Math.min(staff.lines[2].length - 1, Math.floor((m[0] / w) * staff.lines[2].length)));
      const d = Math.abs(staff.lines[2][at] * h - m[1]) / s;
      if (d < dist) { best = i; dist = d; }
    }
  });
  return best;
}

// a staff of the app's shape for a line the app found no staff on
function madeStaff(line, w, h, strips) {
  const { space } = staffPath(line.lines);
  const s = [...space].sort((a, b) => a - b)[space.length >> 1];
  const rows = line.lines.map((pts) => {
    const xs = pts.map((p) => p[0]); const ys = pts.map((p) => p[1]);
    return Array.from({ length: strips }, (_, i) => interp(((i + 0.5) / strips) * w, xs, ys) / h);
  });
  const mid = (row) => row[strips >> 1];
  return {
    clef: null, clefConfidence: 0, clefChanges: [], edge: line.lines[0][0][0] / w, clefZone: null, keyBand: null,
    keyScanned: false, keyEmpty: false, keyWhy: null, key: null, keyConfidence: 0, lines: rows, space: s / h,
    top: mid(rows[0]) - (4.5 * s) / h, bottom: mid(rows[4]) + (4.5 * s) / h, bars: [], heads: [], via: 'strip',
  };
}

/** Is a line the reader was handed music at all? A title, or the grain of a table, makes tokens too. */
export function isMusic(line) {
  return line.tokens.some((t) => /^(note|grace)-/.test(t))
    && line.sure.reduce((a, b) => a + b, 0) / line.sure.length >= SURE;
}

/** ...or a line of music with no note on it, only measures of rest (its opening clef read, so no table and no title)? */
const isRests = (line) => line.tokens.some((t) => t === 'rest-measure' || t.startsWith('multirest')) && !line.tokens.some((t) => /^(note|grace)-/.test(t))
  && !!opening(line.tokens).clef && line.sure.reduce((a, b) => a + b, 0) / line.sure.length >= SURE;

/**
 * Whether the openings of the lines that start at the page's edge are whole all the same: the page was cropped tight, or
 * scanned against the edge, and not cut by the straightening. `lines` are the page's, top to bottom, `atEdge` says which.
 * Told by the reader's own tokens and by the neighbours, with no measure of the picture:
 *   every line at the edge has a clef the reader was sure of (a cut page has lines with none, or a doubtful one);
 *   and each opens in a clef and a key that the line above it opened in or ended in, which is how music is printed: a
 *   change is announced at the end of the line before. The line above may be one further in, whose opening is whole.
 * Two lines at least: one line is its own only witness.
 * A SCRAP IS NO WITNESS. The finder traces a line of words as a little staff now and then ("mf leggiero" under a staff,
 * 0.6 of the page's staff space and 8 spaces long), and the reader makes a clef of its first letter. Such a piece, further
 * in and so taken as whole, vetoed five lines that all said the same, and every line then took its clef (97 names of 98
 * wrong). A line of music runs most of the way across the page; the last line of a piece can be short, but holds a bar or
 * two at least. Of 2386 lines further in with a clef (photographs, PDFs, crops), the shortest real one was 0.14 of the
 * page's longest line; two scraps of words 0.07 and 0.075. So a piece shorter than a tenth of the longest says nothing.
 */
const SCRAP = 0.1;
const lengthOf = (l) => Math.max(...l.lines.map((k) => k[k.length - 1][0])) - Math.min(...l.lines.map((k) => k[0][0]));
// PAGES CUT EVENLY THROUGH THEIR CLEFS read surely and alike on every line, so the rules above believe them. Measured on
// 88 survey pages cut 1.5 to 4.5 spaces in, in steps of 0.3 (docs/strip-reader.md): treble clefs read right to 2.1 spaces
// and then, cut further, as a TENOR clef made of the treble clef's remains or of the key signature; bass and alto clefs
// read as each other from 1.8. Two things on such a page say so:
//   A TENOR CLEF ON EVERY LINE AT THE EDGE, NO WHOLE LINE TO SAY SO, AND NO TENOR CLEF TO SEE. On those cut pages 74
//   pages were believed in a tenor clef and all 74 were cuts; on the same pages uncut, and on the photographs, PDFs and
//   phone pictures, no page at the edge opens in one. But a part really in tenor clef (cello, bassoon, trombone) cropped
//   tight opens in one on every line too, and reads right. What tells them apart is in the picture: a C clef stands on
//   two upright bars as tall as the clef, and a tenor clef's run from the second line to a space above the top line
//   (-1 to +3 spaces from the middle). The worker measures the tallest stroke at each line's opening (openingStroke in
//   strip-image.js) and sends it as `stroke`; the bar is there where it reaches from at most -0.8 to at least +2.5, a
//   margin of a fifth and a half of a space set from the clef's shape before anything was measured. A barline stops at
//   the top line (+2), a sharp is under three spaces tall, a stem ends near the middle line. Measured (REPORT, wave 3):
//   29 tenor pages (LilyPond at five sizes, verovio in five fonts), cropped tight or cut half a space in: 508 of 510 lines
//   show it, about -1.05 to +3.06, and every page holds; cut a space in, 25 of 29 hold (the bars of a Leland clef go
//   first); cut 1.5 spaces or more, the bars are gone and so is the tell, and those pages are given back as the app read
//   them. 507 survey and LilyPond pages cut through their treble or bass clefs and read as tenor: 2 of 3752 lines show it,
//   both on a cello page whose last lines really are in tenor, and no page holds. More than half the lines at the edge
//   must show it: one is not enough, as that page shows. A line with no `stroke` (an older worker) shows none. A line
//   further in that opens in a tenor clef is a witness too.
//   THE ACCIDENTALS DO NOT FIT THE CLEF AND KEY (accidentalsFit in strip-tokens.js): at least two that change nothing and
//   that nothing earlier on the page explains, and at least half as many as those that do change a note. On the same
//   pages, believed: 0 of 444 pages read right were caught, 41 of 103 read wrong were (a third instead of a half caught
//   47, but one page read right stood exactly at a third: 3 idle to 9). It needs accidentals to say anything, so a page
//   with few is believed as before.
const IDLE = 2; const IDLE_SHARE = 1 / 2;
const TENOR_BAR = { bottom: -0.8, top: 2.5 };
export function openingsHold(lines, atEdge) {
  if (lines.length < 2) return false;
  const longest = Math.max(...lines.map(lengthOf));
  let above = null; let witness = false;
  const agree = lines.every(({ tokens, sure }, i) => {
    const { clef, key } = opening(tokens);
    if (atEdge[i] && (!clef || sure[tokens.indexOf(clef)] < SURE_CLEF)) return false;
    if (!clef) return true; // a piece of a line, traced from its middle: no witness
    if (!atEdge[i] && lengthOf(lines[i]) < SCRAP * longest) return true;
    if (!atEdge[i]) witness = true;
    const mine = { clef, key: key ?? 'key-0' };
    const ok = !atEdge[i] || !above || (above.clefs.includes(mine.clef) && above.keys.includes(mine.key));
    const end = closingOf(tokens, mine);
    above = { clefs: [mine.clef, end.clef], keys: [mine.key, end.key] };
    return ok;
  });
  if (!agree) return false;
  const edge = lines.filter((_, i) => atEdge[i]).map(({ tokens, stroke }) => ({ tokens, stroke, ...opening(tokens) }));
  const seen = edge.filter(({ stroke }) => stroke && stroke.bottom <= TENOR_BAR.bottom && stroke.top >= TENOR_BAR.top);
  if (!witness && edge.length && edge.every((l) => l.clef === 'clef-C4') && !(2 * seen.length > edge.length)) return false;
  const fit = accidentalsFit(edge);
  return !(fit.idle >= IDLE && fit.idle >= IDLE_SHARE * fit.need);
}

// WHICH CLEF A KEY SIGNATURE STANDS UNDER (option sigCheck). Engravers put a signature's sharps and flats at fixed places,
// set by the clef: under a treble clef the first flat (B) sits on the middle line, under an alto clef a step lower (the
// second space), under a bass clef two steps lower (the second line); a tenor clef's flats a step higher, its sharps in
// their own order. In staff spaces above the middle line, in the order they are printed:
const SIG = {
  treble: { '#': [2, 0.5, 2.5, 1, -0.5, 1.5, 0], b: [0, 1.5, -0.5, 1, -1, 0.5, -1.5] },
  alto: { '#': [1.5, 0, 2, 0.5, -1, 1, -0.5], b: [-0.5, 1, -1, 0.5, -1.5, 0, -2] },
  bass: { '#': [1, -0.5, 1.5, 0, -1.5, 0.5, -1], b: [-1, 0.5, -1.5, 0, -2, -0.5, -2.5] },
  tenor: { '#': [-1, 1, -0.5, 1.5, 0, 2, 0.5], b: [0.5, 2, 0, 1.5, -0.5, 1, -1] },
};
export const SIG_FAMILY = { 'clef-G2': 'treble', 'clef-G2_8vb': 'treble', 'clef-C3': 'alto', 'clef-F4': 'bass', 'clef-C4': 'tenor' };
const FAMILY_CLEF = { alto: 'clef-C3', bass: 'clef-F4', tenor: 'clef-C4' };
// where a mark stands, from its ink: a sharp is about its place (the middle of its extent), a flat's bowl hangs below its
// place (its bottom, plus SIG_TUNE.lean). SIG_TUNE.fit: how far a mark may be from where its family puts it.
// MEASURED (median flat bottom under its place, wave 6/7 seen pages): LilyPond 0.52, MuseScore 0.62, verovio Bravura
// 0.62, Leland 0.63, Gootville 0.58, Leipzig 0.61, Petaluma 0.74 spaces. Tuned on LilyPond alone (0.5, fit 0.25) the
// Petaluma flats fell a family low: 49 wrong verdicts on the seen verovio pages; at 0.62 and fit 0.2, 2 (both seven
// tenor flats read as five, which mergeStrips does not ask: half-sure) of about 2300.
export const SIG_TUNE = { lean: { '#': 0, b: 0.62 }, fit: 0.2, height: [1.5, 3.4], width: [0.5, 1.5], past: 0.6, least: 2, gap: [0.5, 1.7], before: 0.5, even: 0.25 };
/**
 * Which clef family (treble, alto, bass, tenor) a line's key signature marks stand under, or null where they do not say:
 * `sig` the worker's measure (signatureMarks: pieces, and where the reader put its clef, key and next token), `key` the
 * key token. The marks are pieces of an accidental's size before the token after the key (and a little past it: the
 * reader marks a token before its ink); the signature is `count` of them side by side. Every run of `count` such pieces
 * is put against every family's places; a family says so when every mark of a run stands within SIG_TUNE.fit of where
 * it puts them, and no other family fits any run.
 */
export function signatureSays(sig, key, tune = SIG_TUNE) {
  if (!sig?.pieces?.length || !key) return null;
  const sharps = Number(key.slice(4, -1)) * (key.endsWith('#') ? 1 : -1);
  const count = Math.abs(sharps); const kind = sharps > 0 ? '#' : 'b';
  if (count < tune.least) return null;
  const until = (sig.next ?? Infinity) + tune.past;
  const marks = sig.pieces.filter((p) => p.x <= until && p.top - p.bottom >= tune.height[0] && p.top - p.bottom <= tune.height[1]
    && p.w >= tune.width[0] && p.w <= tune.width[1]);
  const place = (p) => (kind === '#' ? (p.top + p.bottom) / 2 : p.bottom + tune.lean.b);
  const fits = new Set();
  for (let a = 0; a + count <= marks.length; a++) {
    const run = marks.slice(a, a + count);
    if (run.some((p, i) => i && (p.x - run[i - 1].x < tune.gap[0] || p.x - run[i - 1].x > tune.gap[1]))) continue;
    // a longer signature read short (seven flats as five) has its next mark where this family puts the one after
    // (or the piece after it is a scrap of a mark, two flats that touched and were cut apart badly)
    const after = marks[a + count];
    const last = run[count - 1];
    const scrap = sig.pieces.find((p) => p.x > last.x && p.x - last.x <= tune.gap[1] && p.w >= tune.width[0] && p.w <= tune.width[1] && p.top - p.bottom < tune.height[0]);
    // ...and one read short may also be the LAST marks of it: seven tenor flats' last five stand where a treble clef puts
    // five. A signature follows the clef, not another mark of a sharp's or a flat's size.
    const first = run[0];
    const before = sig.pieces.some((p) => p.x < first.x && first.x - p.x <= tune.gap[1] && p.w >= tune.width[0] && p.w <= tune.width[1]
      && p.top - p.bottom >= 0.8 && p.top - p.bottom <= tune.height[1]);
    if (before) continue;
    const longer = (f) => count < 7 && (!!scrap || (after && after.x - last.x <= tune.gap[1] && Math.abs(place(after) - SIG[f][kind][count]) <= tune.fit));
    for (const f of Object.keys(SIG)) if (run.every((p, i) => Math.abs(place(p) - SIG[f][kind][i]) <= tune.fit) && !longer(f)) fits.add(f);
  }
  return fits.size === 1 ? [...fits][0] : null;
}

/**
 * A SIGNATURE READ SHORT (option sigKey). The reader drops the last marks of a long signature (seven flats read as five,
 * surely, on clean pages too), and every note of the missing degrees is then named a semitone out. Where the clef's
 * family is known, the marks are counted: a run of more marks than the key token says, each where `family` puts it,
 * after the clef and not after another mark, is the signature. Returns the key token it makes, or null.
 */
export function signatureLonger(sig, key, family, tune = SIG_TUNE) {
  if (!sig?.pieces?.length || !key || !SIG[family]) return null;
  const sharps = Number(key.slice(4, -1)) * (key.endsWith('#') ? 1 : -1);
  const count = Math.abs(sharps); const kind = sharps > 0 ? '#' : 'b';
  if (!count) return null;
  // Only marks before the token read after the key: the first note's own accidental stands just past it (measured on the
  // design pages: the last mark of every signature read short stands 1.9 spaces or more before that token), and the
  // marks of a signature are evenly spaced (within a quarter space of their first gap).
  const until = (sig.next ?? Infinity) - tune.before;
  const marks = sig.pieces.filter((p) => p.x <= until && p.top - p.bottom >= tune.height[0] && p.top - p.bottom <= tune.height[1]
    && p.w >= tune.width[0] && p.w <= tune.width[1]);
  const place = (p) => (kind === '#' ? (p.top + p.bottom) / 2 : p.bottom + tune.lean.b);
  for (let m = 7; m > count; m--) {
    for (let a = 0; a + m <= marks.length; a++) {
      const run = marks.slice(a, a + m);
      if (run.some((p, i) => i && (p.x - run[i - 1].x < tune.gap[0] || p.x - run[i - 1].x > tune.gap[1]))) continue;
      const step = run[1].x - run[0].x;
      if (run.some((p, i) => i && Math.abs(p.x - run[i - 1].x - step) > tune.even)) continue;
      // the marks it adds stand apart: a piece cut out of a wider one may be a beamed group's heads (wave 6's survey page
      // 15730717-3, tight: three beamed eighths on the line a third flat would sit on, 5 lines given three flats for two)
      if (run.some((p, i) => i >= count && p.split)) continue;
      const before = sig.pieces.some((p) => p.x < run[0].x && run[0].x - p.x <= tune.gap[1] && p.w >= tune.width[0] && p.w <= tune.width[1]
        && p.top - p.bottom >= 0.8 && p.top - p.bottom <= tune.height[1]);
      if (before) continue;
      if (run.every((p, i) => Math.abs(place(p) - SIG[family][kind][i]) <= tune.fit)) return `key-${m}${kind}`;
    }
  }
  return null;
}

// HOW THE CLEFS AND KEYS OF A PAGE ARE SETTLED (wave 6, clefkey track; clefkey-option.js). 'old': as before. 'agree':
//   keepKeys   a refused edge line keeps its key (KEYS STAND WHERE THE CLEF IS CUT, below)
//   oneMark    two clefs (or keys) side by side are one mark read twice: the surer stays (strip-tokens.js oneMark)
//   breaks     the clef and key at each line break are made to agree (strip-tokens.js agreeAtBreaks)
//   sureCarry  a line borrows a clef only from a mark read surely (carryLines)
//   wipe       a page whose openings were all refused is left unnamed, not handed to the app's reader
//   unsureKey  a line whose signature was read half-surely is not named
// 'cut' (wave 7, clefcut track): 'agree' and
//   nearEdge   a line a finder column further in than a line at the edge is at the edge too
//   sigCheck   the key signature's marks say the clef of a line at the edge (signatureSays)
//   sigKey     the key signature's marks, counted, make a signature read short whole (signatureLonger)
// Measured on the clef/key bench: ~/data/sync-bench/wave6/clefkey/REPORT.md, ~/data/sync-bench/wave7/clefcut/REPORT.md.
export const CLEFKEYS = Object.freeze({
  old: Object.freeze({}),
  agree: Object.freeze({ keepKeys: true, breaks: true, oneMark: true, sureCarry: true, wipe: true, unsureKey: true }),
  // wave 7 (clefcut track): 'agree', and a line a finder column further in than one at the edge is at the edge too
  // (nearEdge), and the key signature's marks say the clef of a line cut through it (sigCheck)
  cut: Object.freeze({ keepKeys: true, breaks: true, oneMark: true, sureCarry: true, wipe: true, unsureKey: true, nearEdge: true, sigCheck: true, sigKey: true }),
});

/**
 * `page` is scan-read.js's reading (or null). `read` is [{ lines, tokens, sure, at, stroke }], the strips read off the
 * same picture, `lines` in its pixels, `stroke` the tallest stroke at the line's opening (openingStroke). Returns a page
 * of the same shape with the names on it, or `page` where nothing read. `clefkey`: one of CLEFKEYS, or its options.
 */
export function mergeStrips(page, read, w, h, { addMissed = true, clefkey = DEFAULT_CLEFKEY } = {}) {
  const ck = typeof clefkey === 'string' ? (CLEFKEYS[clefkey] ?? CLEFKEYS[DEFAULT_CLEFKEY]) : (clefkey ?? {});
  const strips = page?.strips ?? 40;
  const lines = read.map((l) => ({ ...l, staff: l.app ?? staffOfLine(page, l.lines, w, h) })).filter(isMusic)
    .sort((a, b) => middleAt(a.lines, w / 2) - middleAt(b.lines, w / 2));
  if (!lines.length) return page;
  const edge = CUT / Math.min(SIDE / w, LONG / h);
  const startOf = (l) => Math.min(...l.lines.map((k) => k[0][0]));
  let atEdge = lines.map((l) => startOf(l) < edge);
  // A LINE A COLUMN FURTHER IN THAN A LINE AT THE EDGE IS AT THE EDGE TOO (option nearEdge). On a page cut through its
  // clefs the finder now and then starts a line in its SECOND column, and that line was taken as whole: its opening,
  // read from the same cut remains, vetoed the lines at the edge that read right and lent them its own. Counted on the
  // clef/key bench (wave 7 design pages and wave 6's pages, every kind; tools of wave 7, nearcount.mjs): 4 such lines,
  // all on pages cut 1.0 or 1.8 spaces in; the 2 whose truth could be matched had their opening clef read WRONG (wave 6
  // verovio pages h24 and h39). None on a clean, soft, tight or photo page. Only where another line of the page is at the edge, so a page that simply starts there is as before.
  if (ck.nearEdge && atEdge.some(Boolean)) atEdge = lines.map((l, i) => atEdge[i] || startOf(l) < NEAR / Math.min(SIDE / w, LONG / h));
  // THE SIGNATURE SAYS THE CLEF OF A LINE CUT THROUGH IT (option sigCheck; signatureSays above). Only lines at the edge:
  // further in the reader sees the clef whole. Where the marks stand under another family than the clef read, the
  // clef read is the cut's remains: an alto, bass or tenor family names its clef outright (read surely: the marks are
  // the witness), a treble one leaves the opening unread (a treble clef and a treble-8vb clef put their marks alike).
  // Where they stand under the clef read, that line's opening is confirmed and kept even if the page's are refused.
  const confirmed = lines.map(() => false);
  if (ck.sigCheck) {
    lines.forEach((l, i) => {
      if (!atEdge[i]) return;
      const { clef, key } = opening(l.tokens);
      // a signature read half-surely may be read short (seven flats as five), and its marks then fall at other places
      const family = key && l.sure[l.tokens.indexOf(key)] >= SURE_CLEF ? signatureSays(l.sig, key) : null;
      if (!family || !clef) return;
      if (SIG_FAMILY[clef] === family) { confirmed[i] = family !== 'treble' || clef === 'clef-G2_8vb'; return; }
      const k = l.tokens.indexOf(clef);
      const tokens = [...l.tokens]; const sure = [...l.sure];
      if (family === 'treble') tokens[k] = 'unread';
      else { tokens[k] = FAMILY_CLEF[family]; sure[k] = 1; confirmed[i] = true; }
      lines[i] = { ...l, tokens, sure, sigSaid: family };
    });
  }
  // the signature counted (option sigKey): on every line whose clef family is known, a key read short is made whole
  if (ck.sigKey) {
    lines.forEach((l, i) => {
      const { clef, key } = opening(l.tokens);
      const family = l.sigSaid ?? SIG_FAMILY[clef];
      const longer = family ? signatureLonger(l.sig, key, family) : null;
      if (!longer) return;
      const k = l.tokens.indexOf(key);
      const tokens = [...l.tokens]; const sure = [...l.sure];
      tokens[k] = longer; sure[k] = 1;
      lines[i] = { ...l, tokens, sure, sigLonger: key };
    });
  }
  // a confirmed line is no witness for the rest of the page: one cut line read surely with its courtesy clef misread
  // made a misread page agree with it (design d13 cut 2.4 spaces in)
  const whole = openingsHold(lines, atEdge);
  // KEYS STAND WHERE THE CLEF IS CUT (option keepKeys). A refused page used to lose its edge lines' keys with their clefs,
  // and every line then took C major from carryLines: a cut or a tight crop takes the clef, which stands at the staff's
  // start, and leaves the signature, which stands two to four spaces further in.
  let tokens = repaired(lines).map((t, i) => (atEdge[i] && !whole && !confirmed[i] ? withoutOpening(t, { keepKey: !!ck.keepKeys }) : t));
  if (ck.oneMark) tokens = oneMark(tokens.map((t, i) => ({ tokens: t, sure: lines[i].sure })));
  // how sure the reader was of each token, as settled here (a token copied across a line break keeps its own sureness)
  let sures = lines.map((l) => l.sure);
  if (ck.breaks) {
    const agreed = agreeAtBreaks(tokens.map((t, i) => ({ tokens: t, sure: sures[i] })), SURE_CLEF);
    tokens = agreed.map((l) => l.tokens); sures = agreed.map((l) => l.sure);
  }
  // A CLEF THE SIGNATURE SAID IS NOT LENT. On a page whose openings are refused, a line whose signature said its clef is
  // named under it, and the refused lines around it stay unnamed: clefs change from line to line, and a line borrowing
  // it named whole lines wrong (design pages cut 2.4 spaces in: 51 lines).
  const lend = lines.map((l, i) => !(ck.sigCheck && atEdge[i] && !whole && (confirmed[i] || l.sigSaid)));
  const starts = carryLines(tokens, { ...(ck.sureCarry ? { sure: sures, least: SURE_CLEF } : {}), ...(ck.sigCheck ? { lend } : {}) });
  // ...and a line whose signature said treble, its clef unread, borrows only a treble or treble-8vb clef (from a whole
  // line above it, say): its own marks say it is no alto or bass. (Borrowing none cost 7 lines read right on the design
  // pages cut 2.4 spaces in, a treble-8vb taken from above, and saved none.)
  if (ck.sigCheck) {
    lines.forEach((l, i) => {
      if (l.sigSaid === 'treble' && starts[i].from.includes('clef') && SIG_FAMILY[starts[i].clef] !== 'treble') starts[i] = { ...starts[i], clef: null };
    });
  }
  // A SIGNATURE READ HALF-SURELY IS NOT NAMED UNDER (option unsureKey). The reader's wrong opening keys on clean pages are
  // long signatures read short (seven flats as five), and it is never fully sure of them (0.78-0.87 on the bench's design
  // pages, where 97% of its right ones are read at 0.9 or more): such a line keeps its heads and loses its names.
  const unsure = tokens.map((t) => { const k = opening(t).key; return !!ck.unsureKey && !!k && t; });
  unsure.forEach((t, i) => { if (t) unsure[i] = sures[i][t.indexOf(opening(t).key)] < SURE_CLEF; });
  // NO LINE SAYS ITS CLEF, SO NOTHING WOULD BE NAMED: then the page the app read is worth more than one with its names off.
  // …UNLESS THE PAGE'S OPENINGS WERE REFUSED (option wipe): then the page was cut or cropped through its clefs, and the
  // app's own reader, which reads the same remains, names it wrong (on the clef/key bench's pages cut 2.4 spaces in:
  // 0% of lines right, 24% named wrong). Its heads stay, unnamed.
  if (page && starts.every((x) => !x.clef)) {
    if (!(ck.wipe && !whole && atEdge.some(Boolean))) return page;
    return { ...page, staves: page.staves.map((s) => ({ ...s, named: true, clefChanges: [], heads: s.heads.map((x) => ({ ...x })) })), names: { refused: true } };
  }
  const staves = (page?.staves ?? []).map((s) => ({ ...s, heads: s.heads.map((x) => ({ ...x })) }));
  const count = { notes: 0, paired: 0, added: 0, unnamed: 0, borrowed: 0, staves: 0, made: 0, moved: 0 };
  const added = [];
  let meter = null; // the time signature stands on the first line only
  const meters = lines.map((_, i) => { const above = meter; meter = meterAfter(tokens[i], meter); return above; });
  // A LINE WITH NOTHING ON IT BUT MEASURES OF REST (isMusic leaves it out above) has no head to carry their mark (strip-tokens.js
  // `open`): the first column named after it has it, or below the last named line that line's last column.
  const middleOf = (l) => middleAt(l.lines, w / 2);
  const rests = read.filter((l) => !lines.some((x) => x.lines === l.lines) && isRests(l)).map(middleOf);
  let ended = null; let quiet = false;
  lines.forEach((line, i) => {
    if (rests.some((y) => y < middleOf(line) && (i === 0 || y >= middleOf(lines[i - 1])))) quiet = true;
    let si = line.staff;
    if (si < 0) { staves.push(madeStaff(line, w, h, strips)); si = staves.length - 1; count.made += 1; }
    const staff = staves[si];
    if (unsure[i]) { count.unsure = (count.unsure ?? 0) + 1; return; }
    let { notes, bars } = notesOf(tokens[i], { ...starts[i], meter: meters[i] });
    // A LINE NAMED ON ITS SIGNATURE'S WORD IS NOT NAMED PAST A CHANGE IT DID NOT WITNESS. On a page whose openings are
    // refused, the signature witnesses the opening and nothing after it: a key changed further along was misread as often
    // as on a whole page (seven sharps read surely as five), and so was a clef read half-surely; such lines used to be
    // unnamed up to their next sure clef (which names the rest, as before). Naming past them gave the seen pages 4 + 2
    // more mid-line changes named wrong (wave 6 verovio h41, design d23). Those heads stay unnamed.
    if (ck.sigCheck && confirmed[i] && atEdge[i] && !whole) {
      const first = tokens[i].findIndex((t) => ['note', 'grace', 'rest', 'multirest'].includes(t.split('-')[0]));
      let keep = true;
      const kept = tokens[i].map((t, j) => {
        if (first >= 0 && j > first && t.startsWith('key-')) keep = false;
        if (first >= 0 && j > first && t.startsWith('clef-')) keep = sures[i][j] >= SURE_CLEF;
        return keep;
      });
      notes = notes.filter((n) => kept[n.token]);
    }
    if (!notes.length) return;
    if (starts[i].from.length) count.borrowed += 1;
    const spaceMid = staffPath(line.lines).space;
    const space = [...spaceMid].sort((a, b) => a - b)[spaceMid.length >> 1];
    const left = line.lines[0][0][0] - 2 * space; const right = line.lines[0][line.lines[0].length - 1][0] + 2 * space;
    const spots = notes.map((n) => ({ ...n, ...placeOf(line.lines, line.at[n.token], n.place) }));
    const mine = staff.heads.map((x, k) => ({ k, x: x.x * w, y: x.y * h })).filter((x) => x.x >= left && x.x <= right && !staff.heads[x.k].named);
    const { head, at } = pairAlong(spots, mine, space);
    count.notes += notes.length;
    const made = []; const whens = [];
    spots.forEach((n, k) => {
      const beats = n.grace ? null : n.beats;
      // which column of which line the reader heard it in, and that column's place in time (notesOf): scan-clicks.js `written`
      const when = { line: i, column: n.moment, at: n.at, until: n.until, ...(n.open ? { open: n.open } : quiet && n.moment === notes[0].moment ? { open: 'before' } : {}) };
      whens.push(when);
      if (head[k] >= 0) {
        const target = staff.heads[mine[head[k]].k];
        Object.assign(target, { named: true, midi: n.midi, beats, step: n.place, accidental: null, grace: n.grace || undefined, sure: line.sure[n.token], under: n.under, when });
        count.paired += 1;
      } else if (addMissed) {
        made.push({ x: at[k] / w, y: n.y / h, step: n.place, accidental: null, via: 'strip', beats, beams: 0, named: true, midi: n.midi, grace: n.grace || undefined, sure: line.sure[n.token], under: n.under, when });
        count.added += 1;
      }
    });
    staff.heads.push(...made);
    ended = whens.filter((x) => x.column === whens[whens.length - 1].column); quiet = false;
    for (const head of made) added.push({ staff, head, space });
    staff.clef = CLEF_NAME[starts[i].clef] ?? null;
    staff.clefConfidence = staff.clef ? 1 : 0;
    staff.clefChanges = [];
    staff.borrowed = starts[i].from;
    if (!staff.bars.length) staff.bars = bars.map((t) => placeOf(line.lines, line.at[t], 4).x / w);
  });
  if (quiet || rests.some((y) => y >= middleOf(lines[lines.length - 1]))) for (const x of ended ?? []) x.open = 'after';
  // …and a staff the app found and the reader could make nothing of is not music on a page where it read the rest: its
  // heads keep their places and lose their names.
  for (const staff of staves) staff.named = true;
  // A HEAD ON THE WRONG STAFF. A note high over one staff stands nearer the staff above it, and the app gives it to that
  // one, so it found no partner on its own line. The same ink seen twice is one head: the app's place, this staff's name.
  for (const { staff, head, space } of added) {
    let best = null; let dist = 0.9;
    for (const other of staves) for (const x of other.heads) {
      if (x.named || other === staff) continue;
      const d = Math.hypot((x.x - head.x) * w, (x.y - head.y) * h) / space;
      if (d < dist) { dist = d; best = { other, x }; }
    }
    if (!best) continue;
    best.other.heads.splice(best.other.heads.indexOf(best.x), 1);
    Object.assign(head, { x: best.x.x, y: best.x.y, via: best.x.via });
    count.added -= 1; count.paired += 1; count.moved += 1;
  }
  for (const staff of staves) staff.heads.sort((a, b) => a.x - b.x);
  for (const staff of staves) if (staff.named) count.unnamed += staff.heads.filter((x) => !x.named).length;
  count.staves = staves.filter((s) => s.heads.some((x) => x.named)).length;
  const kept = staves.sort((a, b) => a.lines[2][strips >> 1] - b.lines[2][strips >> 1]);
  const spaces = kept.map((s) => s.space).sort((a, b) => a - b);
  count.lines = lines.map((l) => [l.source, l.staff, l.tokens.filter((t) => /^note-/.test(t)).length, l.tokens.slice(0, 3).join(' '), +(l.sure.reduce((a, b) => a + b, 0) / l.sure.length).toFixed(3), +[...l.sure].sort((a, b) => a - b)[l.sure.length >> 2].toFixed(3), l.strength]);
  return { ...(page ?? { strips, key: null, keySource: null, keyAgreement: { systems: 0, read: 0, agreed: 0, scanned: 0, empty: 0 }, keyReach: null }), tall: h / w, staves: kept, space: page?.space ?? spaces[spaces.length >> 1] ?? 0.01, names: count };
}
