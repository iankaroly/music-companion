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

const FINGER = 22;   // half of the 44 px target; a notehead on a phone is two millimetres across
const MOUSE = 12;    // a pointer is exact, and the space between two notes should not be a third one
// The reader, where every tap that is not a press is a page turn or the bars, gives a note less room (reader-press.js).
// BESIDE: the middle of the page, 24 px across, the least a finger can be asked to hit. EXACT: the turn zones and the
// strip that brings the bars up, where a press must be on the notehead itself. MEASURED at phone size with every note of
// the page played (2217-2222, first pages): at 10 px the notes took 0.32-0.50 of the right-hand turn zone over the paper
// and at 22 px 0.63-0.72 of the middle third; at these two, 0.12-0.21 and 0.35-0.52.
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

export const NOT_FOUND = 'Not found in this take';
export const NO_RECORDING = 'No recording to play here';
export const FINDING = 'Finding the notes…';

const clock = (seconds) => {
  const t = Math.round(seconds * 10) / 10;
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
};

/** What a notehead is, aloud. `click` undefined: the times are not in yet. */
export function headLabel(head, click) {
  const name = Number.isFinite(head?.midi) ? midiToName(head.midi) : 'note';
  if (click === undefined) return name;
  if (!click) return `${name}, not found in this take`;
  return click.estimated
    ? `${name}, about ${clock(click.start)}, position in the recording estimated`
    : `${name}, ${clock(click.start)}`;
}

/**
 * The one line a press can come back with, beside the note it was about, gone by itself.
 *
 * In `host` at (x, y) in its own px, kept inside its width. A status region, so it is spoken too. One per host: a
 * second press moves it rather than stacking another.
 */
export function sayAt(host, text, x, y, { width = host.clientWidth } = {}) {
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
  pill.style.left = `${Math.round(Math.max(half + 4, Math.min(width - half - 4, x)))}px`;
  // Above the note, or under it where there is no room above.
  const above = y - pill.offsetHeight - 14;
  pill.style.top = `${Math.round(above > 2 ? above : y + 14)}px`;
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
