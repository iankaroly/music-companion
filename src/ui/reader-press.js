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
export function sliceShowing(slices, { page, y, x }) {
  // A half-line band (rect.own = the stretch of the system it answers for) is the one whose stretch holds the note.
  const mine = (s) => !s.rect.own || !Number.isFinite(x) || (x >= s.rect.own[0] && x < s.rect.own[1]) || (s.rect.own[1] >= 1 && x >= s.rect.own[0]);
  const on = slices.findIndex((s) => s?.page === page && y >= s.rect.y && y <= s.rect.y + s.rect.h && mine(s));
  return on >= 0 ? on : slices.findIndex((s) => s?.page === page);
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
