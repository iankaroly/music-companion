import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { NOT_FOUND, NO_RECORDING, FINDING, FIND_FAILED, NAME_GUESS, NAME_UNREAD, PLACE_GUESS, BOTH_GUESS, createNoteKeys, createPressTurns, headLabel, nearestHead, oncePerHead, pillWords, pressReach, sayAt } from '../src/ui/note-press.js';
import { judgeNote } from '../src/analysis/note-verdict.js';

const row = (n, gap) => Array.from({ length: n }, (_, at) => ({ at, x: 100 + at * gap, y: 50, timed: true }));

describe('which notehead a press meant', () => {
  it('is the nearest one, on notes far closer together than a finger', () => {
    const points = row(20, 6);
    for (const p of points) {
      for (const [dx, dy] of [[0, 0], [2, 0], [-2, 0], [0, 12], [0, -12], [2, 9]]) {
        expect(nearestHead(points, p.x + dx, p.y + dy, pressReach('touch', 4)).at).toBe(p.at);
      }
    }
  });

  it('is nothing past the reach', () => {
    const points = row(3, 40);
    expect(nearestHead(points, 100, 50 + 23, pressReach('touch', 4))).toBe(null);
    expect(nearestHead(points, 100, 50 + 21, pressReach('touch', 4))?.at).toBe(0);
    expect(nearestHead(points, 100, 50 + 13, pressReach('mouse', 4))).toBe(null);
    expect(nearestHead([], 0, 0, 22)).toBe(null);
  });

  it('gives a finger 44 px and grows with a page shown large', () => {
    expect(pressReach('touch', 3)).toBe(22);
    expect(pressReach('mouse', 3)).toBe(12);
    expect(pressReach('touch', 40)).toBeCloseTo(44);
    // beside a page turn it has to be ON the note, and in the reader the white between the systems is for the bars
    expect(pressReach('touch', 3, { exact: true })).toBe(5);
    expect(pressReach('touch', 3, { beside: true })).toBe(12);
  });

  // "Nearest" is not "nearest that plays": a press on a note that was not played must not answer with the one beside
  // it that was.
  it('does not hand a press on a note with no time to a neighbour that has one', () => {
    const points = [{ at: 0, x: 0, y: 0, timed: false }, { at: 1, x: 8, y: 0, timed: true }];
    expect(nearestHead(points, 1, 0, 22).at).toBe(0);
    expect(nearestHead(points, 7, 0, 22).at).toBe(1);
  });

  it('prefers the one with a time where two heads are at the same place', () => {
    const a = { at: 0, x: 0, y: 0, timed: false };
    const b = { at: 1, x: 0.2, y: 0, timed: true };
    expect(nearestHead([a, b], 0, 0, 22).at).toBe(1);
    expect(nearestHead([b, a], 0, 0, 22).at).toBe(1);
  });
});

describe('what a notehead says it is', () => {
  it('is a place, a guess at a place, or not in this take', () => {
    expect(headLabel({ midi: 60 }, { start: 62.04, estimated: false })).toBe('C4, 1:02.0');
    expect(headLabel({ midi: 60 }, { start: 3, estimated: true })).toContain('estimated');
    expect(headLabel({ midi: null }, null)).toBe('note, not found in this take');
    expect(NOT_FOUND).toBe('Not found in this take');
    // before the times are in it is only a note: nothing has been looked for yet
    expect(headLabel({ midi: 60 }, undefined)).toBe('C4');
  });
});

// As much of a page as these two touch: there is no document in this suite.
function fakeElement() {
  const heard = {};
  const el = {
    style: {}, dataset: {}, attrs: {}, kids: [], hidden: false, offsetWidth: 80, offsetHeight: 20, clientWidth: 390,
    setAttribute(k, v) { this.attrs[k] = v; },
    append(kid) { this.kids.push(kid); },
    querySelector() { return this.kids[0] ?? null; },
    classList: { gone: false, add() { this.gone = true; }, remove() { this.gone = false; } },
    addEventListener(type, fn) { heard[type] = fn; },
    fire(type, e = {}) {
      const event = { ...e, prevented: 0, stopped: 0, preventDefault() { this.prevented += 1; }, stopPropagation() { this.stopped += 1; } };
      heard[type]?.(event);
      return event;
    },
  };
  return el;
}

describe('on the page', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('document', { createElement: fakeElement, activeElement: null }); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('says one thing at a time, inside the page, and takes it away', () => {
    const host = fakeElement();
    const pill = sayAt(host, NOT_FOUND, 385, 100);
    expect(pill.attrs.role).toBe('status');
    expect(pill.style.left).toBe('346px');
    vi.advanceTimersByTime(1000);
    expect(sayAt(host, 'other', 200, 3)).toBe(pill);
    expect(host.kids).toHaveLength(1);
    expect(pill.style.top).toBe('17px');   // no room above
    vi.advanceTimersByTime(1000);
    expect(pill.classList.gone).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(pill.classList.gone).toBe(true);
  });

  // wave 3 codefix review: on a phone page taller than the window three pills of 14 stood at -27 px, above the screen
  it('a pill that stands clear of the music stays inside the part of the page on the screen', () => {
    vi.stubGlobal('innerHeight', 844);
    const host = fakeElement();
    host.clientHeight = 1400;
    host.getBoundingClientRect = () => ({ top: -500, bottom: 900, height: 1400, left: 0, right: 390, width: 390 });
    // the pressed line at 530-560 of the page (30-60 on the screen); a head in the strip above it, the page clear higher up
    const clear = { band: { top: 530, bottom: 560 }, obstacles: [{ left: 150, top: 500, right: 250, bottom: 515 }] };
    const pill = sayAt(host, 'D2? · name a guess', 200, 545, { clear });
    expect(Number.parseFloat(pill.style.top)).toBeGreaterThanOrEqual(500 + 2);
    vi.unstubAllGlobals();
  });

  // wave 3 codefix review 2: only seenRows keeps this pill on the screen (the reach alone would put it at 479, 21 px above)
  it('seenRows alone: a pill whose plain place is above the screen goes under the line instead', () => {
    vi.stubGlobal('innerHeight', 844);
    const host = fakeElement();
    host.clientHeight = 1400;
    host.getBoundingClientRect = () => ({ top: -500, bottom: 900, height: 1400, left: 0, right: 390, width: 390 });
    const clear = { band: { top: 505, bottom: 535 }, obstacles: [] };   // on the screen at 5-35: no room above it
    const pill = sayAt(host, 'D2? · name a guess', 200, 520, { clear });
    expect(Number.parseFloat(pill.style.top)).toBeGreaterThanOrEqual(502);
    expect(Number.parseFloat(pill.style.top)).toBeGreaterThanOrEqual(535);   // and so under the line, not on it
    vi.unstubAllGlobals();
  });

  // wave 3 codefix review 2: at 390 the floating tab bar covers the bottom of the screen
  it('does not stand under the floating tab bar for a note near the bottom of the screen', () => {
    vi.stubGlobal('innerHeight', 844);
    vi.stubGlobal('document', { createElement: fakeElement, activeElement: null, querySelector: (q) => (q === 'nav[role="tablist"]' ? { getBoundingClientRect: () => ({ top: 704, height: 140 }) } : null) });
    const host = fakeElement();
    host.clientHeight = 1400;
    host.getBoundingClientRect = () => ({ top: 0, bottom: 1400, height: 1400, left: 0, right: 390, width: 390 });
    // the line at 660-690, heads filling the strip above it: the plain place under it (696-716) would cross the dock's top at 704
    const clear = { band: { top: 660, bottom: 690 }, obstacles: [{ left: 0, top: 628, right: 390, bottom: 654 }] };
    const pill = sayAt(host, 'E4 · place a guess', 200, 675, { clear });
    expect(Number.parseFloat(pill.style.top) + 20).toBeLessThanOrEqual(704);
    vi.unstubAllGlobals();
  });

  // wave 3 codefix review 2: the short status pills go through the same placement (a failure pill was 256 px at 390 over 11-28 rings)
  it('the status pills are placed clear of the music, short and beside the line', () => {
    vi.stubGlobal('innerHeight', 844);
    const clear = { band: { top: 300, bottom: 330 }, obstacles: [{ left: 20, top: 300, right: 370, bottom: 330 }, { left: 150, top: 262, right: 250, bottom: 296 }, { left: 120, top: 334, right: 280, bottom: 354 }] };
    for (const text of [FINDING, NOT_FOUND, NO_RECORDING, FIND_FAILED]) {
      expect(text.length).toBeLessThanOrEqual(28);
      const host = fakeElement();
      host.clientHeight = 800;
      const pill = sayAt(host, text, 200, 315, { clear });
      const top = Number.parseFloat(pill.style.top);
      const left = Number.parseFloat(pill.style.left);
      const hit = clear.obstacles.some((o) => o.right > left - 40 && o.left < left + 40 && o.bottom > top && o.top < top + 20);
      expect(hit, `${text} at ${left},${top}`).toBe(false);
      expect(top + 20 <= 300 || top >= 330, `${text} on the pressed line at ${left},${top}`).toBe(true);
    }
    vi.unstubAllGlobals();
  });

  it('every pill of the scan page and the reader is asked for with the clear placement', () => {
    for (const file of ['../src/ui/scan-view.js', '../src/ui/reader.js']) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      const calls = [...src.matchAll(/\bsayAt\((?:holders\[index\]|root), (FINDING|NOT_FOUND|NO_RECORDING|FIND_FAILED|said)\b[^\n]*/g)];
      expect(calls.length, file).toBeGreaterThanOrEqual(4);
      for (const c of calls) expect(c[0], `${file}: ${c[0]}`).toMatch(/clear: /);
    }
  });

  it('walks the notes from one tab stop, and keeps its keys from the page turns', () => {
    const pressed = [];
    const keys = createNoteKeys({
      indices: () => [4, 5, 6], label: (at) => `note ${at}`, place: () => {}, press: (at) => pressed.push(at),
    });
    keys.button.fire('focus');
    expect(keys.at).toBe(4);
    const right = keys.button.fire('keydown', { key: 'ArrowRight' });
    expect([right.prevented, right.stopped]).toEqual([1, 1]);
    expect(keys.button.attrs['aria-label']).toBe('note 5');
    keys.button.fire('keydown', { key: 'End' });
    keys.button.fire('keydown', { key: 'ArrowRight' });
    expect(keys.at).toBe(6);
    const enter = keys.button.fire('keydown', { key: 'Enter' });
    keys.button.fire('keydown', { key: 'Enter', repeat: true });
    expect([enter.prevented, enter.stopped]).toEqual([1, 1]);
    expect(pressed).toEqual([6]);
    expect(keys.button.fire('keydown', { key: 'PageDown' }).stopped).toBe(0);
  });
});

describe('a note played more than once', () => {
  const twice = { start: 3, estimated: false, times: [{ start: 3 }, { start: 21.5 }] };

  it('is played the first time on the first press, then the next, then round again', () => {
    const turn = createPressTurns();
    expect([turn(7, twice), turn(7, twice), turn(7, twice)]).toEqual([3, 21.5, 3]);
    expect(turn(8, twice)).toBe(3);   // every head keeps its own place
    expect([turn(9, { start: 4 }), turn(9, { start: 4 })]).toEqual([4, 4]);
  });

  it('says how often', () => {
    expect(headLabel({ midi: 60 }, twice)).toMatch(/0:03\.0, played 2 times$/);
  });

  it('wears one ring, of the latest time through, and both notes light it', () => {
    const marks = [{ headIndex: 4, note: 'a' }, { headIndex: 5, note: 'b' }, { headIndex: 4, note: 'c' }];
    const rings = oncePerHead(marks);
    expect(rings).toHaveLength(2);
    expect(rings[0]).toEqual({ first: marks[0], last: marks[2], all: [marks[0], marks[2]] });
    expect(oncePerHead([{ note: 1 }, { note: 2 }])).toHaveLength(2);   // marks that name no head are not one head
  });
});

describe('what a press says in its pill (ui-check: a page-wide pill at 390 px over 42 rings)', () => {
  const sound = { midi: 64, start: 1, end: 1.05, cents: 3 };
  it('a grey note says it short, the reason in a word or two; the sentence stays in the title', () => {
    const nameGuess = judgeNote({ printed: null, press: { sound, sure: true } });
    expect(pillWords(nameGuess)).toBe(`${NAME_UNREAD} · not judged`);
    expect(pillWords(judgeNote({ printed: 64, nameSure: false, press: { sound, sure: true } }))).toBe(`E4? · ${NAME_GUESS}`);
    expect(pillWords(judgeNote({ printed: 64, press: { sound, sure: true } }))).toBe('E4 · not judged, too short');
    expect(pillWords(judgeNote({ printed: 64, press: { sound, sure: false } }))).toBe(`E4 · ${PLACE_GUESS}`);
    for (const v of [nameGuess, judgeNote({ printed: 64, press: { sound, sure: true } })]) expect(pillWords(v).length).toBeLessThanOrEqual(28);
  });
  // wave 3 codefix review: every press on 2218 said the same 'guess · not judged', with no note name and not which was the guess
  it('a scanned note whose name is a guess says the name it was read as, and which thing is the guess', () => {
    const nameGuess = judgeNote({ printed: null, press: { sound, sure: true } });
    expect(pillWords(nameGuess, { name: 'D2' })).toBe(`D2? · ${NAME_GUESS}`);
    expect(pillWords(nameGuess, { name: 'D2', estimated: true })).toBe(`D2? · ${BOTH_GUESS}`);
    const placeGuess = judgeNote({ printed: 64, press: { sound, sure: false } });
    expect(pillWords(placeGuess, { name: 'E4', estimated: true })).toBe(`E4 · ${PLACE_GUESS}`);
    expect(new Set([NAME_GUESS, PLACE_GUESS, BOTH_GUESS]).size).toBe(3);
    // a head whose pitch the page did not give (2218: no key read) is not named off its clef: it says the name is unread
    expect(pillWords(nameGuess)).toBe(`${NAME_UNREAD} · not judged`);
    expect(pillWords(nameGuess, { estimated: true })).toBe(`${NAME_UNREAD} · ${PLACE_GUESS}`);
    for (const w of [pillWords(nameGuess, { name: 'C#3', estimated: true }), FIND_FAILED]) expect(w.length).toBeLessThanOrEqual(28);
  });
  it('neighbouring notes whose name is unread all lead with "name unread" (one rule, whatever the verdict)', () => {
    const sound = { midi: 64, cents: 0, ms: 600 };
    const grey = (printed, why) => ({ kind: 'grey', printed, why });
    const unread = [
      pillWords(null, { estimated: true }),
      pillWords(judgeNote({ printed: null, press: null }), { estimated: true }),
      pillWords(grey(null, 'its place in the recording is a guess'), { estimated: true }),
      pillWords(grey(null, 'the name on the page is a guess'), { estimated: true }),
      pillWords(grey(null, 'the name on the page is a guess')),
      pillWords(grey(null, 'too short to read')),
    ];
    for (const w of unread) { expect(w).toMatch(new RegExp(`^${NAME_UNREAD} · `)); expect(w.length).toBeLessThanOrEqual(28); }
    // and a note with a name never says it
    for (const w of [pillWords(null, { name: 'E4', estimated: true }), pillWords(grey('E4', 'its place in the recording is a guess'))]) expect(w).toBe(`E4 · ${PLACE_GUESS}`);
    expect(sound.midi).toBe(64);
  });
  it('a guessed place that plays and has no verdict says so, it is not silent', () => {
    const none = judgeNote({ printed: null, press: null });
    expect(pillWords(none, { estimated: true })).toBe(`${NAME_UNREAD} · ${PLACE_GUESS}`);
    expect(pillWords(none, { name: 'D3', estimated: true })).toBe(`D3 · ${PLACE_GUESS}`);
    expect(pillWords(none, { name: 'D3' })).toBe('D3');
    expect(pillWords(null)).toBe(null);
  });
  it('a judged note says what sayVerdict says', () => {
    expect(pillWords({ kind: 'wrong', printed: 'E4', played: 'F4' })).toBe('E4 · played F4');
  });
});
