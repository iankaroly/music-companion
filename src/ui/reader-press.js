// WHAT A TAP ON THE READER'S PAGE IS FOR, when there are notes on it that can be pressed.
//
// The page turns own that screen, and they were here first: the outer thirds turn, the top strip and the middle bring
// the bars up. A press on a note is let in beside them. The decisions are here, with no page in them, so that they can
// be tested; reader.js does what they say.

import { nearestHead, pressReach } from './note-press.js';

/** Does a tap here already mean a page turn, or a reach for the bars? Magnified, nothing does: you are looking at notes. */
export function tapIsSpokenFor({ x, y, width, height, zoom = 1, topReach = 1 / 3 }) {
  if (zoom !== 1) return false;
  return y < height * topReach || x < width / 3 || x > (width * 2) / 3;
}

/** The note a tap meant: { at, x, y, timed, exact } or null. `view` is what tapIsSpokenFor takes, without the place. */
export function headPressed(points, x, y, { pointerType, space = 0, ...view }) {
  const exact = tapIsSpokenFor({ x, y, ...view });
  const hit = nearestHead(points, x, y, pressReach(pointerType, space, { exact, beside: (view.zoom ?? 1) === 1 }));
  return hit ? { ...hit, exact } : null;
}

/** Only a note that plays takes a tap away from what it meant. */
export const takesTheTap = (hit) => !!hit?.timed;

/**
 * A note with no time says so, in the middle, and the bars still come up: a page of notes that all answer "not found"
 * must not have swallowed the way to the controls (17 of 24 random taps on a page played a quarter through did). Where
 * the tap turns the page it says nothing: the page is going.
 */
export const saysSo = (hit) => !!hit && !hit.timed && !hit.exact;

/** The screenful a place on the paper is shown on. A page may be cut into several. */
// A half-line band (rect.own = the stretch of the system it answers for) answers for a note whose x is in its stretch.
export const ownsX = (rect, x) => !rect?.own || !Number.isFinite(x) || (x >= rect.own[0] && x < rect.own[1])
  || (rect.own[1] >= 1 && x >= rect.own[0]);

// SYSTEM FIRST, THEN THE NEAREST BAND (review 2026-12-06). In the staff-line view each band grows into the gap round its
// system, so a band reaches over the high ledger notes of the system below it; asking for "the first band whose rect holds
// the head's y" sent every such note to the line ABOVE it (18 of 18 heads 3.5 spaces over their top line, staves 11 spaces
// apart): follow-along and turn-to-note opened the wrong line. A head carries its stave (`staff`, notesInOrder), a band its
// system: that is asked first. A place with no stave (a mark) goes to the band whose middle is nearest it.
export function sliceShowing(slices, { page, y, x, staff }) {
  if (Number.isInteger(staff)) {
    const own = slices.findIndex((s) => s?.page === page && s.system === staff && ownsX(s.rect, x));
    if (own >= 0) return own;
  }
  let best = -1;
  let far = Infinity;
  for (const inside of [true, false]) {
    slices.forEach((s, i) => {
      if (s?.page !== page || !ownsX(s.rect, x)) return;
      if (inside && (y < s.rect.y || y > s.rect.y + s.rect.h)) return;
      // the middle of the SYSTEM where the band says where that is: the last band of a page is grown to its foot
      const d = Math.abs((s.rect.core ? (s.rect.core[0] + s.rect.core[1]) / 2 : s.rect.y + s.rect.h / 2) - y);
      if (d < far) { far = d; best = i; }
    });
    if (best >= 0) return best;
  }
  return slices.findIndex((s) => s?.page === page);
}

/**
 * The same music after the screens were cut again (a rotation, the whole-page button, a size change): the band that
 * holds the middle of the one that was showing. The NUMBER of the screen means nothing across a re-cut (24 halves become
 * 12 lines on a turn of the phone, 4 page-bands become 24 halves), and keeping it landed on another line or another page.
 * The same system and half where both views have systems; else the band holding the top of the old band (its first half);
 * else the first band of the same page.
 */
export function sameScreen(slices, was) {
  if (!was) return 0;
  if (Number.isInteger(was.system)) {
    const same = slices.findIndex((s) => s?.page === was.page && s.system === was.system
      && (was.part === null || was.part === undefined || s.part === null || s.part === undefined || s.part === was.part));
    if (same >= 0) return same;
  }
  // Near the TOP of the old band, not its middle (review 2026-12-06): from a whole page, Bigger cut at 0.42 and the
  // middle (0.5) opened the lower band, skipping the page's top systems; whole page -> lines opened system 4 of 8.
  // A tenth of the way in clears the few-percent overlap the new bands are grown by.
  const near = was.rect.y + was.rect.h * 0.1;
  const holds = sliceShowing(slices.map((s) => (s?.part === 1 ? null : s)), { page: was.page, y: near });
  return Math.max(0, holds);
}

/**
 * The screenful to turn to for the note that is sounding, or -1 to stay. Only where the note is not already on the
 * glass: this asked for the FIRST screenful of the note's page, so on a page cut in two a note in the lower half sent
 * the reader back to the upper one, and with two pages up a note on the right-hand one turned to it.
 */
export function turnFor(slices, note, { onGlass, showing }) {
  if (!note || onGlass) return -1;
  const there = sliceShowing(slices, note);
  return there === showing ? -1 : there;
}

/** The part of the dry layer's stamp that says which rings are on it. THE LIT NOTE IS PART OF THE PICTURE. */
export const ringStamp = ({ painted, lit }) => `${painted ? 1 : 0}|${painted ? lit : 0}`;
