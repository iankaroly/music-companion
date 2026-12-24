// A PRESS ON A PRINTED NOTE, on a page made of pixels.
//
// Both views that show a scanned page need the same three things — which notehead a finger meant, what to say when
// that note is not in the take, and a way to reach the notes without a finger — so they are here once. What the press
// DOES (seek the one player, report.js) is the caller's: this file cannot reach the recording.
//
// THE HISTORY, because it was asked for, built, removed and asked for again. Rings were buttons; the press was taken
// out in August ("I don't want to be able to press the note head… because I know that's not possible") when the only
// pairing there was put a press on the wrong notehead. The goal since is the opposite — press any note and the audio
// goes there — so the press is back, and what it learned is in it: the NEAREST head wins and nothing wins beyond a
// finger's reach; a head with no time says so and plays nothing.

import { midiToName } from '../analysis/note-utils.js';
import { sayVerdict } from '../analysis/note-verdict.js';
import { sayEstimate } from '../analysis/cents-estimate.js';

const FINGER = 22;   // half of the 44 px target; a notehead on a phone is two millimetres across
const MOUSE = 12;    // a pointer is exact, and the space between two notes should not be a third one
// The reader, where every tap that is not a press is a page turn or the bars, gives a note less room (reader-press.js).
// BESIDE: the middle of the page, 24 px across, the least a finger can be asked to hit. EXACT: the turn zones and the
// strip that brings the bars up, where a press must be on the notehead itself. MEASURED at phone size with every note of
// the page played (2217-2222, first pages), share of the paper that plays a note: right-hand turn zone 0.32-0.52 at 10 px
// and 0.12-0.21 at 5; middle third 0.86-0.97 at 22 px and 0.48-0.71 at 12.
const BESIDE = 12;
const EXACT = 5;

/** How far from a notehead's centre a press still means it, in CSS px. */
export function pressReach(pointerType, spacePx = 0, { exact = false, beside = false } = {}) {
  if (exact) return Math.max(EXACT, spacePx * 0.9);
  return Math.max(pointerType === 'mouse' ? MOUSE : beside ? BESIDE : FINGER, spacePx * 1.1);
}

/**
 * The notehead a press meant: the nearest within reach, or null.
 *
 * ONE COMPARISON OVER ALL OF THEM rather than a target per head. Finger-sized boxes round notes a few pixels apart
 * overlap, and then the one drawn last takes its neighbour's press. Two heads at the same distance (a unison, a head
 * found twice) go to the one that has a time.
 *
 * @param {{at:number,x:number,y:number,timed?:boolean}[]} points in CSS px
 */
export function nearestHead(points, x, y, reach) {
  let best = null;
  let bestAway = Infinity;
  for (const p of points) {
    const away = Math.hypot(p.x - x, p.y - y);
    if (!(away <= reach)) continue;
    if (away < bestAway - 0.5 || (away <= bestAway + 0.5 && p.timed && !best?.timed)) {
      best = p;
      bestAway = Math.min(away, bestAway);
    }
  }
  return best;
}

// WHAT A PRESS SAYS IN ITS PILL, short enough to stay clear of the music at 390 px. The pill used to carry the grey verdict's
// whole sentence ('note · not judged: the name on the page is a guess', ~330 px at 390, over up to 42 rings: wave 3 ui-check,
// e2e-shipped/2218/vector-phone-review-played.png); the sentence stays in the ring's title and label. A press that plays a
// GUESSED place and has nothing else to say used to say nothing; it says so.
// It says WHICH thing is the guess: the printed name ('D3?', or 'name unread' where the page gave none) or the place in the
// recording. A bare 'guess · not judged' on every press of a scanned page (wave 3 codefix review: 14/14 on 2218) said
// neither. A head whose pitch was not read is not named here off the clef alone (CLAUDE.md rule 5: null is never defaulted).
const SHORT_WHY = {
  'too short to read': 'too short',
  'another note sounded with it': 'two notes at once',
  'its pitch was not steady enough to read': 'not steady',
  'heard longer or shorter than written': 'length off',
  'low brass cannot be read to the cent': 'low brass',
};
export const NAME_GUESS = 'name a guess';
export const PLACE_GUESS = 'place a guess';
export const BOTH_GUESS = 'name, place guessed';
export const NAME_UNREAD = 'name unread';
/**
 * @param {object|null} verdict note-verdict.js judgeNote's answer (or null)
 * @param {{name?: string|null, estimated?: boolean}} [about] the name the page was read as, if any; the press's place is a guess
 * @returns {string|null}
 */
export function pillWords(verdict, { name = null, estimated = false } = {}) {
  // ONE RULE for the first words, whatever the verdict (wave 3 codefix review 2: "place a guess" beside "name unread · place
  // a guess" for neighbours on the same page): a note with a name leads with that name; a note whose name the page did not
  // give leads with 'name unread'. Only then comes what is known about the place and the judgement.
  const called = (verdict?.kind === 'grey' || verdict?.estimate ? verdict.printed : null) ?? name ?? null;
  const lead = called ?? NAME_UNREAD;
  // an estimate (cents-estimate.js, off by default) says its number and its +- in place of the reason; the reason stays in the
  // ring's title and label
  if (called && verdict?.estimate) return `${lead} · ${sayEstimate(verdict.estimate, { short: true })}`;
  if (verdict?.kind === 'grey') {
    if (verdict.why === 'the name on the page is a guess') {
      if (!called) return `${NAME_UNREAD} · ${estimated ? PLACE_GUESS : 'not judged'}`;
      return `${called}? · ${estimated ? BOTH_GUESS : NAME_GUESS}`;
    }
    if (verdict.why === 'its place in the recording is a guess') return `${lead} · ${PLACE_GUESS}`;
    const why = called ? SHORT_WHY[verdict.why] ?? null : null;   // an unnamed note's reason would not fit the pill
    return `${lead} · not judged${why ? `, ${why}` : ''}`;
  }
  if (verdict && verdict.kind !== 'none') return sayVerdict(verdict);
  if (estimated) return `${lead} · ${PLACE_GUESS}`;
  return name;
}

export const NOT_FOUND = 'Not found in this take';
export const NO_RECORDING = 'No recording to play here';
export const FINDING = 'Finding the notes…';
// Working the times out failed (scan-times.js rejects): said plainly, and the next press asks again. Short, as every pill
// (the long sentence was 256 px at 390 over 11-28 rings: wave 3 codefix review).
export const FIND_FAILED = 'Finding failed · tap again';

/**
 * Where each press of a head goes: the first time it was played, then the next, and round again, as a press on notation
 * does (scan-sync.js:pressesOf on the aligner's branch). One per answer: throw it away with the `clicks` it was asked about.
 */
export function createPressTurns() {
  const done = new Map();
  return (at, click) => {
    const times = click.times?.length > 1 ? click.times.map((t) => t.start) : [click.start];
    const n = done.get(at) ?? 0;
    done.set(at, n + 1);
    return times[n % times.length];
  };
}

/**
 * One mark per notehead, in the order the heads were first heard: a head played twice wears ONE ring, coloured by the
 * LATEST time through (as a repeated notehead on notation is, score-view.js:paint), and not two on the same spot.
 * Returns [{ first, last, all }] of whatever was handed in.
 */
export function oncePerHead(marks, headOf = (m) => m.headIndex) {
  const by = new Map();
  for (const mark of marks) {
    const at = headOf(mark);
    const key = Number.isInteger(at) ? at : mark;
    const seen = by.get(key);
    if (seen) { seen.last = mark; seen.all.push(mark); } else by.set(key, { first: mark, last: mark, all: [mark] });
  }
  return [...by.values()];
}

const clock = (seconds) => {
  const t = Math.round(seconds * 10) / 10;
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
};

/** What a notehead is, aloud. `click` undefined: the times are not in yet. */
export function headLabel(head, click) {
  const name = Number.isFinite(head?.midi) ? midiToName(head.midi) : 'note';
  if (click === undefined) return name;
  if (!click) return `${name}, not found in this take`;
  const again = click.times?.length > 1 ? `, played ${click.times.length} times` : '';
  return click.estimated
    ? `${name}, about ${clock(click.start)}, position in the recording estimated${again}`
    : `${name}, ${clock(click.start)}${again}`;
}

/**
 * The one line a press can come back with, beside the note it was about, gone by itself.
 *
 * In `host` at (x, y) in its own px, kept inside its width. A status region, so it is spoken too. One per host: a
 * second press moves it rather than stacking another.
 */
/**
 * WHERE A PILL GOES SO IT COVERS NO NOTE: above the line of music the pressed note stands in, or under it, never on it.
 *
 * It used to sit 14 px over the pressed note's own top, which on a phone page is over the note's stem, the note beside
 * it and the cross over that one (notation-old-390-pressed.png, wave 3 tuning review). Now it is placed clear of
 * `band` (the pressed note's staff: its lines and every head and mark on it) and stepped past any `obstacles` (every
 * notehead and mark on the page, rects in the host's pixels) it would land on. Above is tried first, then below; where
 * neither is clear inside [top, bottom], the side with fewer notes under it.
 *   x, w, h   the pill's centre x and size; band { top, bottom }; obstacles [{ left, top, right, bottom }]
 * Returns the pill's top, in the host's pixels.
 */
export function pillSpot(args) { return pillFit(args).top; }

// NEAR THE NOTE, OR IT IS NOT AN ANSWER TO THE PRESS. `reach`: how far past the plain place above (or under) the line the
// pill may be stepped. Unbounded, a dense phone page (2218 at 390: a line of music every ~41 px, rings in every gap) had no
// clear strip anywhere but over the first line, so every pill went there: 26-469 px from the note pressed, and off the
// screen for presses lower down (wave 3 codefix review). Half a pill: the gap beside the pressed line and no further (two
// pill heights let it jump a line on that page and sit over the clef two lines down). Inside the reach and nowhere clear,
// it covers the fewest notes: 0-3 rings on 2218 at 390, where the long pill of e6337c2 covered 16-42.
function pillFit({ x, w, h, band, obstacles = [], top = 2, bottom = Infinity, gap = 6, reach = h / 2 }) {
  const plainUp = band.top - gap - h;
  const plainDown = band.bottom + gap;
  const lo = Math.max(top, plainUp - reach);
  const hi = Math.min(Number.isFinite(bottom) ? bottom - h : Infinity, plainDown + reach);
  const near = obstacles.filter((o) => o.right > x - w / 2 && o.left < x + w / 2 && o.bottom > lo - h && o.top < hi + 2 * h);
  const hits = (y) => near.filter((o) => o.bottom > y && o.top < y + h);
  const walk = (y, up) => {
    for (let k = 0; k < 40; k++) {
      const hit = hits(y);
      if (!hit.length) return y;
      y = up ? Math.min(...hit.map((o) => o.top)) - gap - h : Math.max(...hit.map((o) => o.bottom)) + gap;
    }
    return y;
  };
  if (!(lo <= hi)) {
    // no room inside the host at all: the plain place, inside it as far as it goes
    const up = Math.max(top, plainUp);
    return { top: up, clean: !hits(up).length, covers: hits(up).length };
  }
  const above = walk(plainUp, true);
  const below = walk(plainDown, false);
  const fits = (y) => y >= lo && y <= hi && !hits(y).length;
  if (fits(above)) return { top: above, clean: true, covers: 0 };
  if (fits(below)) return { top: below, clean: true, covers: 0 };
  // Neither strip is free (a short host, marks hung in the strip above): any clear height inside the reach, the nearest
  // to the strip above. Across the staff's own lines is allowed; across a notehead, mark or title is not.
  // Off the line first, then across its lines.
  const offLine = (y) => y + h <= band.top || y >= band.bottom;
  let best = null;
  for (let y = Math.ceil(lo); y <= hi; y += 2) {
    if (hits(y).length) continue;
    const better = best === null || (offLine(y) && !offLine(best))
      || (offLine(y) === offLine(best) && Math.abs(y - plainUp) < Math.abs(best - plainUp));
    if (better) best = y;
  }
  if (best !== null) return { top: best, clean: true, covers: 0 };
  // Nowhere clear: the height inside the reach that covers the fewest notes, and NEVER on the pressed line while a height
  // off it is in reach (a pill there covers the pressed note's neighbours or the note itself: 2218 at 390, #12, with a
  // half-note penalty), the nearest to the strip above among equals.
  let fewest = null;
  for (let y = Math.ceil(lo); y <= hi; y += 2) {
    const n = hits(y).length + (offLine(y) ? 0 : 1000);
    if (fewest === null || n < fewest.n || (n === fewest.n && Math.abs(y - plainUp) < Math.abs(fewest.y - plainUp))) fewest = { y, n };
  }
  return { top: fewest.y, clean: false, covers: hits(fewest.y).length, cost: fewest.n };
}

/**
 * pillSpot, and where a line of music has no free strip above or below it (a short host: the title above, the page's
 * edge under, MEASURED at 1280 px where the pill sat on the next note's cross and the title) the pill slides along the
 * line until it is clear of every notehead, mark and title. Prefers the least slide. Where no place inside the reach is
 * clear at any slide, the place that covers the fewest notes, the least slide among equals. Returns { x, top }.
 *   lo, hi   the pill's centre may be anywhere in [lo, hi]
 */
export function pillPlace({ x, lo = -Infinity, hi = Infinity, ...rest }) {
  const first = pillFit({ x, ...rest });
  if (first.clean) return { x, top: first.top };
  let least = { x, top: first.top, cost: first.cost ?? first.covers ?? Infinity };
  for (let d = 6; d <= 600; d += 6) {
    for (const nx of [x - d, x + d]) {
      if (nx < lo || nx > hi) continue;
      const f = pillFit({ x: nx, ...rest });
      if (f.clean) return { x: nx, top: f.top };
      const cost = f.cost ?? f.covers ?? Infinity;
      if (cost < least.cost) least = { x: nx, top: f.top, cost };
    }
  }
  return { x: least.x, top: least.top };
}

// The rows of `host` (its own px) that are inside the window and not under the floating tab bar (the dock, fixed to the
// bottom of a phone: ~140 px at 390); the whole host where it cannot be told.
function seenRows(host) {
  const box = typeof host.getBoundingClientRect === 'function' ? host.getBoundingClientRect() : null;
  let tall = typeof innerHeight === 'number' ? innerHeight : 0;
  if (!box || !tall || !(box.height > 0) || box.bottom <= 0 || box.top >= tall) return { top: 2, bottom: Infinity };
  const dock = typeof document?.querySelector === 'function' ? document.querySelector('nav[role="tablist"]') : null;
  const d = dock && typeof dock.getBoundingClientRect === 'function' ? dock.getBoundingClientRect() : null;
  if (d && d.height > 0 && d.top > 0 && d.top < tall) tall = d.top;
  return { top: Math.max(2, 2 - box.top), bottom: tall - box.top - 2 };
}

/**
 * Say something beside a pressed note, for a moment. `x`, `y` in the host's pixels. With `clear` ({ band, obstacles },
 * see pillSpot) it stands off the line of music; without, above the point as it always did.
 */
export function sayAt(host, text, x, y, { width = host.clientWidth, clear = null, busy = false } = {}) {
  let pill = host.querySelector(':scope > .note-say');
  if (!pill) {
    pill = document.createElement('div');
    pill.className = 'note-say';
    pill.setAttribute('role', 'status');
    host.append(pill);
  }
  clearTimeout(Number(pill.dataset.timer));
  pill.textContent = text;
  pill.classList.remove('gone');
  // A pill that says the app is WORKING (the first press waits ~4 s for the note times) stays, with a small spinner, until
  // `settleSay` is called when the answer comes; it used to fade at 1.8 s and leave ~2 s of nothing. The spinner is in the
  // pill (it is placed by its measured size, so the class goes on first) and the pill is absolute: nothing else moves.
  if (busy) pill.classList.add('busy'); else pill.classList.remove('busy');
  const half = pill.offsetWidth / 2;
  let left = Math.round(Math.max(half + 4, Math.min(width - half - 4, x)));
  if (clear?.band) {
    // and on the screen: a host taller than the window (a phone page) has rows above and under what is seen
    const seen = seenRows(host);
    const at = pillPlace({
      x: left, w: pill.offsetWidth, h: pill.offsetHeight, band: clear.band, obstacles: clear.obstacles ?? [],
      top: seen.top, bottom: Math.min(clear.bottom ?? (host.clientHeight || Infinity), seen.bottom), lo: half + 4, hi: width - half - 4,
    });
    left = Math.round(at.x);
    pill.style.left = `${left}px`;
    pill.style.top = `${Math.round(at.top)}px`;
  } else {
    pill.style.left = `${left}px`;
    // Above the note, or under it where there is no room above.
    const above = y - pill.offsetHeight - 14;
    pill.style.top = `${Math.round(above > 2 ? above : y + 14)}px`;
  }
  // a busy pill is held, but never for ever: the answer that would end it may never come (a page turned away, a view closed)
  pill.dataset.timer = String(setTimeout(() => pill.classList.add('gone'), busy ? BUSY_HOLD_MS : 1800));
  return pill;
}

// the longest a "working" pill stays with no answer
export const BUSY_HOLD_MS = 20000;

/**
 * The answer has come (or failed): a pill still saying it is working goes now, so a press that then has nothing to say
 * (a note with no verdict) does not leave "Finding the notes…" behind. A pill that says anything else is left to its timer.
 */
export function settleSay(host) {
  const pill = host?.querySelector?.(':scope > .note-say.busy');
  if (!pill) return;
  clearTimeout(Number(pill.dataset.timer));
  pill.classList.remove('busy');
  pill.classList.add('gone');
}

/**
 * The notes, from a keyboard: ONE tab stop that sits on a notehead, and the arrows move it along the music.
 *
 * Not a tab stop per notehead — a page holds four hundred — and not the ring elements, because the reader draws its
 * page on a canvas and has none. It takes the arrows only while it HAS the focus, so a page-turn pedal (which is a
 * keyboard sending arrows) still turns pages.
 *
 * @param {object} on
 * @param {() => number[]} on.indices        the heads it may visit, in reading order
 * @param {(at:number) => string} on.label
 * @param {(at:number, button:Element) => void} on.place   put the button over that head
 * @param {(at:number) => void} on.press
 * @param {(at:number|null) => number|null} [on.start]   where to stand on arriving, given where it last stood
 */
export function createNoteKeys({ indices, label, place, press, start = (at) => at }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'note-keys';
  button.setAttribute('aria-label', 'Notes on this page. Arrow keys to move, Enter to hear one.');
  let at = null;
  const go = (next) => {
    if (!Number.isInteger(next)) return;
    at = next;
    place(at, button);
    button.setAttribute('aria-label', label(at));
  };
  const step = (by) => {
    const all = indices();
    if (!all.length) return;
    const here = all.indexOf(at);
    go(all[here < 0 ? 0 : Math.max(0, Math.min(all.length - 1, here + by))]);
  };
  button.addEventListener('focus', () => {
    const all = indices();
    const from = start(at);
    if (all.length) go(all.includes(from) ? from : all[0]);
  });
  button.addEventListener('keydown', (e) => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: -Infinity, End: Infinity }[e.key];
    if (by !== undefined) {
      e.preventDefault();
      e.stopPropagation();
      step(by);
    } else if (e.key === 'Enter' || e.key === ' ') {
      // Not left to the button's own click: the reader's keydown reads both of these as a page turn.
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat && at !== null) press(at);
    }
  });
  button.addEventListener('keyup', (e) => { if (e.key === ' ') e.preventDefault(); });
  // A screen reader activates with a click that carries no place.
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    if (at !== null) press(at);
  });
  return {
    button,
    get at() { return at; },
    /** Where it stands has moved (a turn, a resize): put it back over its note. */
    refresh() { if (document.activeElement === button && at !== null) place(at, button); },
  };
}
