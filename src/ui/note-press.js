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
const SHORT_WHY = {
  'too short to read': 'too short',
  'another note sounded with it': 'two notes at once',
  'its pitch was not steady enough to read': 'not steady',
  'heard longer or shorter than written': 'length off',
  'low brass cannot be read to the cent': 'low brass',
};
export const GUESS = 'guess · not judged';
/**
 * @param {object|null} verdict note-verdict.js judgeNote's answer (or null)
 * @param {{name?: string|null, estimated?: boolean}} [about] the printed name if known; the press's place is a guess
 * @returns {string|null}
 */
export function pillWords(verdict, { name = null, estimated = false } = {}) {
  if (verdict?.kind === 'grey') {
    const printed = verdict.printed ?? null;
    if (verdict.why === 'the name on the page is a guess') return printed ? `${printed}? · not judged` : GUESS;
    if (verdict.why === 'its place in the recording is a guess') return `${printed ?? name ?? 'note'} · ${GUESS}`;
    const why = SHORT_WHY[verdict.why] ?? null;
    return `${printed ?? name ?? 'note'} · not judged${why ? `, ${why}` : ''}`;
  }
  if (verdict && verdict.kind !== 'none') return sayVerdict(verdict);
  if (estimated) return name ? `${name} · ${GUESS}` : GUESS;
  return name;
}

export const NOT_FOUND = 'Not found in this take';
export const NO_RECORDING = 'No recording to play here';
export const FINDING = 'Finding the notes…';
// Working the times out failed (scan-times.js rejects): said plainly, and the next press asks again.
export const FIND_FAILED = 'Could not find the notes · tap to try again';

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

function pillFit({ x, w, h, band, obstacles = [], top = 2, bottom = Infinity, gap = 6 }) {
  const hits = (y) => obstacles.filter((o) => o.right > x - w / 2 && o.left < x + w / 2 && o.bottom > y && o.top < y + h);
  const walk = (y, up) => {
    for (let k = 0; k < 40; k++) {
      const hit = hits(y);
      if (!hit.length) return y;
      y = up ? Math.min(...hit.map((o) => o.top)) - gap - h : Math.max(...hit.map((o) => o.bottom)) + gap;
    }
    return y;
  };
  const above = walk(band.top - gap - h, true);
  const below = walk(band.bottom + gap, false);
  const fits = (y) => y >= top && y + h <= bottom && !hits(y).length;
  if (fits(above)) return { top: above, clean: true };
  if (fits(below)) return { top: below, clean: true };
  // Neither strip is free (a short host, marks hung in the strip above): any clear height inside the host, the nearest
  // to the strip above. Across the staff's own lines is allowed; across a notehead, mark or title is not.
  const lowest = Number.isFinite(bottom) ? bottom - h : band.bottom + 200;
  let best = null;
  for (let y = top; y <= lowest; y += 2) {
    if (!hits(y).length && (best === null || Math.abs(y - above) < Math.abs(best - above))) best = y;
  }
  if (best !== null) return { top: best, clean: true };
  // Nowhere clear: the plain place on whichever side has fewer notes under it, inside the host.
  const up = Math.max(top, band.top - gap - h);
  const down = Math.min(Number.isFinite(bottom) ? bottom - h : Infinity, band.bottom + gap);
  return { top: hits(up).length <= hits(down).length ? up : down, clean: false };
}

/**
 * pillSpot, and where a line of music has no free strip above or below it (a short host: the title above, the page's
 * edge under, MEASURED at 1280 px where the pill sat on the next note's cross and the title) the pill slides along the
 * line until it is clear of every notehead, mark and title. Prefers the least slide. Returns { x, top }.
 *   lo, hi   the pill's centre may be anywhere in [lo, hi]
 */
export function pillPlace({ x, lo = -Infinity, hi = Infinity, ...rest }) {
  const first = pillFit({ x, ...rest });
  if (first.clean) return { x, top: first.top };
  for (let d = 6; d <= 600; d += 6) {
    for (const nx of [x - d, x + d]) {
      if (nx < lo || nx > hi) continue;
      const f = pillFit({ x: nx, ...rest });
      if (f.clean) return { x: nx, top: f.top };
    }
  }
  return { x, top: first.top };
}

/**
 * Say something beside a pressed note, for a moment. `x`, `y` in the host's pixels. With `clear` ({ band, obstacles },
 * see pillSpot) it stands off the line of music; without, above the point as it always did.
 */
export function sayAt(host, text, x, y, { width = host.clientWidth, clear = null } = {}) {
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
  const half = pill.offsetWidth / 2;
  let left = Math.round(Math.max(half + 4, Math.min(width - half - 4, x)));
  if (clear?.band) {
    const at = pillPlace({
      x: left, w: pill.offsetWidth, h: pill.offsetHeight, band: clear.band, obstacles: clear.obstacles ?? [],
      bottom: clear.bottom ?? (host.clientHeight || Infinity), lo: half + 4, hi: width - half - 4,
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
  pill.dataset.timer = String(setTimeout(() => pill.classList.add('gone'), 1800));
  return pill;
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
