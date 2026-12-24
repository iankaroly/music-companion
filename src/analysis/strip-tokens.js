// What the strip reader's tokens mean as notes: which step, which length, under which clef, key and accidental.
//
// The reader writes what is PRINTED WHERE (`note-S3_8`, `acc-b`, `clef-F4`, `key-2b`), not pitches, so the naming is
// arithmetic done here. Ported from tokens.py, measures.py and model.py of Sheet Music Scanner (MIT, Greg Clarke; see
// docs/strip-reader.md), with one thing added that it does not have: A LINE WHOSE CLEF OR KEY THE READER MISSED takes
// it from the lines around it (carryLines), because a printed page starts every line with the clef and the key in force.

const LETTERS = 'cdefgab';
const SHARP_ORDER = 'fcgdaeb';
const SEMITONE = [0, 2, 4, 5, 7, 9, 11];
const CLEF_NOTE = { G: 32, F: 24, C: 28 };
const DRAWN = { '##': 2, '#': 1, n: 0, b: -1, bb: -2 };
const BARS = new Set(['barline', 'barline-double', 'barline-end', 'repeat-start', 'repeat-end']);
export const BLANK = 0;

const kindOf = (token) => token.split('-')[0];
const clefOk = (token) => /^clef-[GFC][1-5](_8vb)?$/.test(token);
const keyOk = (token) => /^key-(0|[1-7][#b])$/.test(token);

/** The likeliest tokens of one line by CTC's rule, how sure the reader was of each, and the step each was surest at. */
export function decode(scores, steps, classes) {
  const tokens = []; const sure = []; const at = [];
  let last = BLANK;
  for (let s = 0; s < steps; s++) {
    let best = 0; let top = -Infinity;
    for (let c = 0; c < classes; c++) { const v = scores[s * classes + c]; if (v > top) { top = v; best = c; } }
    let sum = 0; for (let c = 0; c < classes; c++) sum += Math.exp(scores[s * classes + c] - top);
    const p = 1 / sum;
    if (best !== BLANK && best !== last) { tokens.push(best); sure.push(p); at.push(s); }
    else if (best !== BLANK && p > sure[sure.length - 1]) { sure[sure.length - 1] = p; at[at.length - 1] = s; }
    last = best;
  }
  return { tokens, sure, at };
}

/** `8.` = a dotted eighth, `16:6` = a sixteenth of six in the time of four, `8:2/3` = of two in the time of three. In crotchets. */
export function lengthOf(text) {
  const [base, tuplet] = text.split(':');
  const dots = (base.match(/\./g) ?? []).length;
  const unit = Number(base.replace(/\.+$/, ''));
  if (!(unit > 0)) return null;
  let value = (4 / unit) * (2 - 1 / 2 ** dots);
  if (tuplet) {
    const [count, time] = tuplet.split('/').map(Number);
    if (!(count > 0) || (time !== undefined && !(time > 0))) return null;
    value *= (time ?? 2 ** Math.floor(Math.log2(count))) / count;
  }
  return value;
}

export function bottomLine(clef) {
  return CLEF_NOTE[clef[5]] - 2 * (Number(clef[6]) - 1) - (clef.endsWith('_8vb') ? 7 : 0);
}

/** L1 to L5 are the lines from the bottom, S1 to S4 the spaces, L0/S0/S5/L6 and on the ledger lines; in half spaces up from the bottom line. */
export function placeSteps(name) {
  const number = Number(name.slice(1));
  if (!Number.isFinite(number)) return null;
  return name[0] === 'L' ? 2 * (number - 1) : name[0] === 'S' ? 2 * number - 1 : null;
}

export function keySharps(token) {
  const text = token.slice(4);
  return text === '0' ? 0 : Number(text.slice(0, -1)) * (text.endsWith('#') ? 1 : -1);
}

const keyAlter = (sharps, letter) => (sharps > 0 ? (SHARP_ORDER.slice(0, sharps).includes(letter) ? 1 : 0)
  : sharps < 0 ? ([...SHARP_ORDER].reverse().slice(0, -sharps).includes(letter) ? -1 : 0) : 0);

// the clef and the key a line opens with, before its first note or rest
export function opening(tokens) {
  const found = { clef: null, key: null };
  for (const t of tokens) {
    const k = kindOf(t);
    if (['note', 'grace', 'rest', 'multirest'].includes(k)) break;
    if (clefOk(t) && !found.clef) found.clef = t;
    else if (keyOk(t) && !found.key) found.key = t;
  }
  return found;
}
/**
 * The line with its opening clef and key unread; every other token keeps its place. `keepKey`: the clef only (see
 * KEYS STAND WHERE THE CLEF IS CUT in strip-merge.js).
 */
export function withoutOpening(tokens, { keepKey = false } = {}) {
  const first = tokens.findIndex((t) => ['note', 'grace', 'rest', 'multirest'].includes(kindOf(t)));
  return tokens.map((t, i) => ((first < 0 || i < first) && (kindOf(t) === 'clef' || (!keepKey && kindOf(t) === 'key')) ? 'unread' : t));
}

// how many accidentals a key token prints, and which way
const keyCount = (token) => Math.abs(keySharps(token));
const keySide = (token) => Math.sign(keySharps(token));

/**
 * THE CLEF AND KEY IN FORCE AT THE END OF A LINE ARE THE ONES THE NEXT LINE OPENS WITH. A printed page announces a change
 * at the end of the line before it (a courtesy clef or key there) or makes it part way along a line; either way what is
 * in force where one line ends is what the next one opens with. Where the reader's tokens disagree across a line break,
 * one of them is misread, and the next line's opening (full size, read where nothing crowds it) is the one to believe:
 *   CLEF  line i's last clef after its first note (a change part way along, or the courtesy at its end) that is not the
 *         clef line i+1 opens with is taken to be that one (a small treble-8vb clef read without its 8, a small C clef
 *         read on the wrong line).
 *   KEY   line i's last key after its first note likewise (a key change printed as naturals and then the new signature
 *         reads as `key-0` with the new signature's accidentals left over). Where line i has no key after its first
 *         note, its own opening and line i+1's are two readings of one signature with nothing printed between them: of
 *         two on the same side the LONGER is taken for both (a reader drops accidentals of a long signature, seven flats
 *         read as five, and does not invent them); on two sides nothing is said.
 * Only openings that were read (not unread: a refused edge line is no witness) and read surely (`sure` per token, at
 * least `least`) say anything. Returns new lines [{ tokens, sure }]: a token copied carries the sureness it was read with.
 */
export function agreeAtBreaks(lines, least = 0.9) {
  const out = lines.map((l) => [...l.tokens]);
  const sures = lines.map((l) => [...l.sure]);
  const isNote = (t) => kindOf(t) === 'note' || kindOf(t) === 'grace';
  const openAt = (tokens, test) => {
    const first = tokens.findIndex((t) => ['note', 'grace', 'rest', 'multirest'].includes(kindOf(t)));
    const stop = first < 0 ? tokens.length : first;
    for (let k = 0; k < stop; k++) if (test(tokens[k])) return k;
    return -1;
  };
  // a token copied from one place to another takes the sureness it was read with
  const copy = (to, k, from, j) => { out[to][k] = out[from][j]; sures[to][k] = sures[from][j]; };
  for (let i = 0; i + 1 < out.length; i++) {
    const here = out[i]; const next = out[i + 1]; const sure = sures[i + 1];
    const first = here.findIndex(isNote);
    if (first < 0) continue;
    const lastOf = (test) => { for (let k = here.length - 1; k > first; k--) if (test(here[k])) return k; return -1; };
    const oc = openAt(next, clefOk);
    if (oc >= 0 && sure[oc] >= least) {
      const k = lastOf(clefOk);
      if (k >= 0 && here[k] !== next[oc]) copy(i, k, i + 1, oc);
    }
    const ok = openAt(next, keyOk);
    if (ok >= 0 && sure[ok] >= least) {
      const k = lastOf(keyOk);
      if (k >= 0) {
        if (here[k] !== next[ok]) copy(i, k, i + 1, ok);
      } else {
        // two readings of one signature: both read surely, both on one side (not C major), the longer for both
        const own = openAt(here, keyOk);
        if (own >= 0 && sures[i][own] >= least && here[own] !== next[ok] && keySide(here[own]) * keySide(next[ok]) > 0) {
          if (keyCount(here[own]) > keyCount(next[ok])) copy(i + 1, ok, i, own); else copy(i, own, i + 1, ok);
        }
      }
    }
  }
  return out.map((tokens, i) => ({ tokens, sure: sures[i] }));
}

const closing = (tokens, test, start) => tokens.reduce((now, t) => (test(t) ? t : now), start);
/** The clef and key a line that opened in these ends in. */
export const closingOf = (tokens, { clef, key }) => ({ clef: closing(tokens, clefOk, clef), key: closing(tokens, keyOk, key) });

/**
 * The clef and key each line is to be read under, from what its neighbours say. Returns [{ clef, key, from }], `clef`
 * null where no line of the page printed one (then nothing may be named), `from` what was borrowed.
 *   no clef read    the clef the line before ends in; on a first line, the next line's opening clef
 *   no key read     a line with no key is C major OR a missed signature, and only the neighbours can tell: the key in
 *                   force is kept where the line before ends in one and the next line that opens with a clef also
 *                   opens with that same key. A missed key on the LAST line has one witness and takes it.
 */
export function carryLines(lines, { sure = null, least = 0, lend = null } = {}) {
  const opens = lines.map(opening);
  const out = [];
  let clef = null; let key = null; let clefSure = 1; let lent = true;
  lines.forEach((tokens, i) => {
    const from = [];
    // `lend` false: this line's own opening is not lent to a neighbour (a clef changed further along it still is), and
    // its key is not asked either. As a veto (the line above may carry its key down only if this one agrees) it cost
    // more than it saved: on the design pages 2 more lines named wrong (a key changed mid-line the reader did not see,
    // design d35 cut 2.4) and 2 fewer (d31: a C-major line took seven flats from below), against hiding it.
    // Measured on the design half of the clef/key bench, wave 7.
    const below = opens.findIndex((o, j) => j > i && o.clef);
    const next = below >= 0 && (!lend || lend[below]) ? opens[below] : undefined;
    let c = opens[i].clef;
    // A CLEF IS BORROWED ONLY FROM A MARK THE READER WAS SURE OF (`sure`: per line, per token; `least`): a line whose own
    // opening was not believed would otherwise take whatever the line above ended in, a small clef read half-surely
    // (a courtesy treble-8vb read as treble at 0.86) and name a whole line an octave out.
    if (!c) { c = clef ? (clefSure >= least && lent ? clef : null) : next?.clef ?? null; from.push('clef'); }
    let k = opens[i].key;
    if (!k) {
      const before = key && key !== 'key-0' ? key : null;
      const after = next ? next.key : undefined; // undefined: nothing below to ask
      if (before && (after === before || after === undefined)) k = before;
      else if (!before && i === 0 && after && after !== 'key-0' && !opens[i].clef) k = after;
      else k = 'key-0';
      if (k !== 'key-0') from.push('key');
    }
    out.push({ clef: c, key: k, from });
    if (sure) {
      const at = tokens.reduce((last, t, j) => (clefOk(t) ? j : last), -1);
      const first = tokens.findIndex((t) => ['note', 'grace', 'rest', 'multirest'].includes(kindOf(t)));
      // its own opening, or a mark further along: how sure; a borrowed clef keeps the sureness of where it came from
      if (at >= 0 && at > first && first >= 0) clefSure = sure[i][at];
      else if (opens[i].clef) clefSure = 1;
    }
    clef = closing(tokens, clefOk, c);
    key = closing(tokens, keyOk, k);
    // what the next line may borrow: a clef printed further along this line, or else this line's own opening where it
    // may be lent, or else what this line itself borrowed
    const firstNote = tokens.findIndex((t) => ['note', 'grace', 'rest', 'multirest'].includes(kindOf(t)));
    const along = firstNote >= 0 && tokens.slice(firstNote).some(clefOk);
    lent = along ? true : opens[i].clef ? !lend || lend[i] : lent;
  });
  return out;
}

/**
 * ONE MARK, READ TWICE. CTC now and then writes one printed clef (or key) as two tokens side by side, a treble-8vb as
 * `clef-G2_8vb clef-G2`; the later one then wins in notesOf. Two clef tokens (or two key tokens) with nothing between
 * them are one mark: the surer is kept. Returns new token lists; `lines` [{ tokens, sure }].
 */
export function oneMark(lines) {
  return lines.map(({ tokens, sure }) => {
    const out = [...tokens];
    for (let k = 0; k + 1 < out.length; k++) {
      const a = kindOf(out[k]); const b = kindOf(out[k + 1]);
      if (a === b && ((a === 'clef' && clefOk(out[k]) && clefOk(out[k + 1])) || (a === 'key' && keyOk(out[k]) && keyOk(out[k + 1])))) {
        if (sure[k] >= sure[k + 1]) out[k + 1] = 'unread'; else out[k] = 'unread';
      }
    }
    return out;
  });
}

/**
 * One line's tokens as its notes, in printed order, chords bottom note first.
 * { notes: [{ token, place, midi|null, beats|null, grace, acc, bar, chord }], bars: [token index], beats per note in crotchets }
 * `chord` numbers the notes printed over one another alike. `midi` is null where the line has no clef. `rests`: the rests at the
 * line's two ends (joinRests).
 */
export function notesOf(tokens, start) {
  let sharps = start?.key ? keySharps(start.key) : 0;
  let bottom = start?.clef ? bottomLine(start.clef) : null;
  // the clef and key each note is named under, as tokens (`under`): what a bench scores a line's clef and key by
  let clefNow = start?.clef ?? null; let keyNow = start?.key ?? 'key-0';
  const notes = []; const bars = [];
  let marked = new Map(); let held = new Map(); let opens = new Map();
  let pending = null; let last = null; let stacked = false; let tremolo = false; let bar = 0; let column = -1;
  let group = [];
  const line = []; let moment = null; let moments = -1; // what stands on the line in order, for `placeInTime`
  const flush = () => { notes.push(...group.sort((a, b) => a.place - b.place)); group = []; };
  tokens.forEach((token, i) => {
    const kind = kindOf(token); const rest = token.slice(kind.length + 1);
    if (kind === 'acc') { pending = rest in DRAWN ? rest : null; return; }
    if (kind === 'note' || kind === 'grace') {
      const [where, long] = rest.split('_');
      const place = placeSteps(where); const beats = kind === 'grace' ? 0 : lengthOf(long ?? '');
      if (place === null || beats === null) { pending = null; stacked = false; return; }
      if (kind === 'note' && !stacked) { held = opens; opens = new Map(); }
      let midi = null; const acc = pending;
      if (bottom !== null) {
        const count = bottom + place; const letter = LETTERS[((count % 7) + 7) % 7];
        let alter;
        if (pending !== null) alter = DRAWN[pending];
        else if (kind === 'note' && held.has(count)) alter = held.get(count);
        else alter = marked.has(count) ? marked.get(count) : keyAlter(sharps, letter);
        if (kind === 'note' || pending !== null) marked.set(count, alter);
        last = { count, alter };
        midi = 12 * (Math.floor(count / 7) + 1) + SEMITONE[((count % 7) + 7) % 7] + alter;
      }
      // a `chord` with no note before it (a line's start, after a bar line or a rest) has nothing to stand on: a column of its own
      if (!stacked || !group.length) { moment = { notes: [] }; line.push(moment); moments += 1; }
      if (!stacked) { flush(); column += 1; }
      group.push({ token: i, place, midi, beats: kind === 'note' && tremolo ? beats / 2 : beats, grace: kind === 'grace', acc, bar, chord: column, moment: moments, under: [clefNow, keyNow] });
      moment.notes.push(group[group.length - 1]);
      if (!stacked) tremolo = false;
      pending = null; stacked = false;
      return;
    }
    pending = null;
    stacked = token === 'chord';
    if (token === 'tremolo') { group.forEach((n) => { n.beats /= 2; }); tremolo = true; }
    else if (token === 'tie') { if (last) opens.set(last.count, last.alter); }
    else if (kind === 'clef' && clefOk(token)) { bottom = bottomLine(token); clefNow = token; }
    else if (kind === 'key' && keyOk(token)) { sharps = keySharps(token); keyNow = token; }
    else if (kind === 'rest' || kind === 'multirest') {
      flush(); tremolo = false;
      line.push(kind === 'multirest' || token === 'rest-measure' ? { measure: true } : { rest: lengthOf(rest) ?? 0 });
    } else if (kind === 'time') line.push({ meter: meterOf(token) });
    else if (BARS.has(token)) { line.push({ bar: true }); flush(); tremolo = false; marked = new Map(); bars.push(i); bar += 1; }
  });
  flush();
  return { notes, bars, rests: placeInTime(line, start?.meter ?? null) };
}

// WHEN EACH COLUMN OF THE LINE BEGINS, in crotchets from the line's start (`at`), and when the next one does (`until`; for
// the last, when it has sounded out, the rests after it counted). A grace note takes no time.
//
// TWO WAYS TO COUNT A MEASURE, AND THE MEASURE ITSELF SAYS WHICH. As one line of notes: the next thing comes when the shortest
// note of the column, or the rest, is over. As voices: it comes when the first of ALL that still sounds is over, so a note
// held in one voice neither pushes the other on nor is forgotten. (A grace note in a chord does not end it.) Voices are right
// where two are printed, and one length misread in a chord then throws the rest of the measure out (design 2220, chords on a
// cello: 84 % of steps right against 93 as one line). So a measure is counted as voices only where that fills it and one line does not. How long a measure is: the
// meter (printed on the first line only: `before` is what the lines above left it at), or the usual length of the line's
// measures on which both ways agree.
//
// A MEASURE OF REST HAS NO LENGTH HERE. Who plays along counts it, who practises alone skips it, and the page cannot say
// which: counted in full it moved the presses around it for the one, counted as nothing for the other (synthetic takes,
// tools/written-rests.mjs). Nor has the half rest before it or after it, on the other side of a bar line: a run of rests with no
// note between, that holds a measure's rest or adds up to a measure, is skipped or counted as one. It takes no time and leaves a
// mark: `restAfter` on the notes before it, `restBefore` on the first notes of a line that opens with it. How long it lasted is
// for the take to say (gap-path.js openRests).
function countMeasure(items, voices) {
  let t = 0; let ends = [];
  const at = items.map((x) => {
    const here = t; const real = x.notes?.filter((n) => !n.grace);
    const long = !x.notes ? [x.skip ? 0 : x.rest ?? 0] : real.length ? real.map((n) => n.beats) : [0];
    ends = voices ? [...ends.filter((e) => e > here + 1e-6), ...long.map((l) => here + l)] : [here + Math.min(...long)];
    t = Math.min(...ends);
    return here;
  });
  return { at, total: t };
}
const WHOLE = 4; // a whole rest; also a measure whose length nothing says
// Leaves `at` and `until` on the notes. Returns what a rest across the line's break needs (joinRests): `long`, its first measure,
// and the rests the line opens (`lead`) and ends (`tail`) with, in beats, `open` where they have no length already.
function placeInTime(line, before) {
  const measures = [[]]; const meters = []; let meter = before;
  for (const x of line) {
    if (x.meter !== undefined) meter = x.meter ?? meter;
    else if (x.bar) { if (measures[measures.length - 1].length) measures.push([]); } else { measures[measures.length - 1].push(x); meters[measures.length - 1] = meter; }
  }
  const ways = (items) => [false, true].map((voices) => countMeasure(items, voices));
  const agreed = measures.filter((m) => m.length && m.every((x) => !x.measure)).map((m) => ways(m)).filter(([a, b]) => near(a.total, b.total)).map(([a]) => a.total).sort((a, b) => a - b);
  const usual = agreed.length ? agreed[agreed.length >> 1] : null;
  const longs = measures.map((_, m) => meters[m] ?? usual);
  // how each measure is counted, before any rest in it loses its length
  const voiced = measures.map((items, m) => { const [one, voices] = ways(items); return longs[m] !== null && near(voices.total, longs[m]) && !near(one.total, longs[m]); });
  // a rest under a note another voice holds is no silence (where the measure is full counted as voices)
  const under = measures.map((items, m) => {
    const { at, total } = countMeasure(items, true);
    return items.map((x, k) => longs[m] !== null && near(total, longs[m]) && !x.notes && items.slice(0, k).some((y, j) => y.notes?.some((n) => at[j] + n.beats > at[k] + 1e-6)));
  });
  // the runs of rests
  const runs = []; let run = null;
  measures.forEach((items, m) => items.forEach((x, k) => {
    if (x.notes || under[m][k]) { run = null; return; }
    if (!run) runs.push(run = { items: [], beats: 0, open: false });
    run.items.push(x); run.beats += x.rest ?? 0;
    // (a whole rest alone in its measure is a measure's rest, however long the measure)
    if (x.measure || (items.length === 1 && x.rest === WHOLE) || run.beats >= (longs[m] ?? WHOLE) - 1e-6) run.open = true;
  }));
  for (const r of runs) if (r.open) for (const x of r.items) x.skip = true;
  const things = measures.flat();
  const edge = (x) => runs.find((r) => r.items.includes(x)) ?? { items: [], beats: 0, open: false };
  const lead = edge(things[0]); const tail = edge(things[things.length - 1]);

  let from = 0; let last = null; let skipped = false;
  measures.forEach((items, m) => {
    const { at, total } = countMeasure(items, voiced[m]);
    items.forEach((x, k) => {
      if (x.skip) { skipped = true; for (const n of last ?? []) n.restAfter = true; }
      if (!x.notes) return;
      for (const n of last ?? []) n.until = from + at[k];
      if (skipped && !last) for (const n of x.notes) n.restBefore = true;
      last = x.notes;
      for (const n of last) n.at = from + at[k];
    });
    if (items.length) from += total;
  });
  for (const n of last ?? []) n.until = from;
  return { long: longs[0], lead: { beats: lead.beats, open: lead.open }, tail: { beats: tail.beats, open: tail.open } };
}

// THE SAME REST ACROSS A LINE'S BREAK: `above` and `below` are two lines as notesOf gives them, one after the other; `between`,
// whether a line with nothing on it but measures of rest stands between them. Either may be missing (the page's first or last).
export function joinRests(above, below, between = false) {
  const tail = above?.rests.tail; const lead = below?.rests.lead;
  // (a rest on one side only was weighed with its own line)
  const full = tail?.beats > 0 && lead?.beats > 0 && tail.beats + lead.beats >= (below.rests.long ?? WHOLE) - 1e-6;
  if (!between && !tail?.open && !lead?.open && !full) return;
  if (above?.notes.length) {
    const end = Math.max(...above.notes.map((n) => n.moment));
    for (const n of above.notes) if (n.moment === end) { if (!tail.open) n.until -= tail.beats; n.restAfter = true; }
    tail.open = true;
  }
  if (below?.notes.length) {
    const shift = below.notes[0].at;
    for (const n of below.notes) { n.at -= shift; n.until -= shift; if (n.moment === 0) n.restBefore = true; }
    lead.open = true;
  }
}

/**
 * DO THE PRINTED ACCIDENTALS FIT THE CLEF AND KEY? `lines` [{ tokens, clef, key }], each read under its own opening.
 * An engraver prints an accidental to change a note: a sharp on an F the key leaves natural, a natural on an F it makes
 * sharp. Under a wrong clef the same marks fall on other letters, and under a key read short they fall on letters it does
 * not touch, so they change nothing. Counted: `need` (it changes the note), `polite` (it changes nothing, but its letter
 * was printed otherwise earlier on the page: a courtesy, which engravers print often), `idle` (nothing explains it).
 */
export function accidentalsFit(lines) {
  const c = { need: 0, idle: 0, polite: 0 };
  const seen = new Map(); // letter (0..6) -> the alterations printed on it so far
  for (const { tokens, clef, key } of lines) {
    if (!clef) continue;
    let bottom = bottomLine(clef); let sharps = keySharps(key ?? 'key-0');
    let bar = new Map(); let pending = null; let opened = false;
    for (const t of tokens) {
      const kind = kindOf(t);
      if (kind === 'clef' && clefOk(t)) { if (opened) bottom = bottomLine(t); opened = true; continue; }
      if (kind === 'key' && keyOk(t)) { sharps = keySharps(t); continue; }
      if (kind === 'acc') { pending = t.slice(4) in DRAWN ? DRAWN[t.slice(4)] : null; continue; }
      if (kind === 'note' || kind === 'grace') {
        const place = placeSteps(t.slice(kind.length + 1).split('_')[0]);
        if (place !== null && pending !== null) {
          const count = bottom + place; const k = ((count % 7) + 7) % 7;
          const was = bar.has(count) ? bar.get(count) : keyAlter(sharps, LETTERS[k]);
          if (pending !== was) c.need += 1;
          else if ([...(seen.get(k) ?? [])].some((v) => v !== pending)) c.polite += 1;
          else c.idle += 1;
          bar.set(count, pending);
          seen.set(k, new Set([...(seen.get(k) ?? []), pending]));
        }
        pending = null; continue;
      }
      pending = null;
      if (BARS.has(t)) bar = new Map();
    }
  }
  return c;
}

// --- a measure's arithmetic ------------------------------------------------
// A triplet printed with no figure looks like plain notes; only the measure's length tells them apart. The cheapest
// change of triplet marks that makes a measure add up, cheapest by how sure the reader was of what it changes.

const meterOf = (token) => {
  const text = token.slice(5);
  if (text === 'C' || text === 'C|') return 4;
  const [count, unit] = text.split('/').map(Number);
  return count > 0 && unit > 0 ? (count * 4) / unit : null;
};
/** The measure's length in crotchets after this line: its last time signature's, or `before`. */
export const meterAfter = (tokens, before = null) => tokens.filter((t) => t.startsWith('time-')).reduce((m, t) => meterOf(t) ?? m, before);
const TIMED = new Set(['note', 'rest', 'multirest', 'grace', 'chord', 'count', 'tremolo']);
const near = (a, b) => Math.abs(a - b) < 1e-6;

function partsOf(token) {
  const kind = kindOf(token);
  let text = null;
  if (kind === 'note' && token.includes('_')) text = token.split('_')[1];
  else if (kind === 'rest' && token !== 'rest-measure') text = token.slice(5);
  if (text === null) return null;
  const [base, tuplet = ''] = text.split(':');
  return { base, tuplet };
}

function measuresOf(lines) {
  const out = []; let time = null;
  lines.forEach((tokens, line) => {
    let mine = [];
    tokens.forEach((token, place) => {
      if (token.startsWith('time-')) time = meterOf(token) ?? time;
      if (BARS.has(token)) { if (mine.length) out.push({ line, places: mine, time }); mine = []; }
      else if (TIMED.has(kindOf(token))) mine.push(place);
    });
    if (mine.length) out.push({ line, places: mine, time });
  });
  return out;
}

function totalOf(tokens, places) {
  let sum = 0; let stacked = false; let rocked = false;
  for (const place of places) {
    const token = tokens[place]; const kind = kindOf(token);
    if (kind === 'chord') { stacked = true; continue; }
    if (kind === 'tremolo') { rocked = true; continue; }
    if (kind === 'multirest' || kind === 'count' || token === 'rest-measure') return null;
    if (kind === 'grace') continue;
    if (stacked) { stacked = false; continue; }
    if (rocked && kind === 'note') { rocked = false; continue; }
    rocked = false;
    const p = partsOf(token);
    const value = p ? lengthOf(p.tuplet ? `${p.base}:${p.tuplet}` : p.base) : null;
    if (value === null) return null;
    sum += value;
  }
  return sum;
}

function repairMeasure(tokens, sure, places, time) {
  if (places.some((p) => tokens[p] === 'tremolo')) return null;
  const timed = []; const under = new Map(); let stacked = false;
  for (const place of places) {
    if (kindOf(tokens[place]) === 'chord') { stacked = true; continue; }
    const p = partsOf(tokens[place]);
    if (stacked) {
      stacked = false;
      if (timed.length && p) { const k = timed[timed.length - 1].place; under.set(k, [...(under.get(k) ?? []), place]); }
    } else if (p) timed.push({ place, ...p });
  }
  if (timed.length > 20) return null;
  let bestCost = null; let best = null; let tied = false;
  const search = (at, sum, cost, plan) => {
    if (bestCost !== null && cost > bestCost) return;
    if (at === timed.length) {
      if (near(sum, time) && plan.length) {
        if (bestCost !== null && cost === bestCost) tied = true;
        else { bestCost = cost; best = plan; tied = false; }
      }
      return;
    }
    const { place, base, tuplet } = timed[at];
    if (tuplet !== '' && tuplet !== '3') { const v = lengthOf(`${base}:${tuplet}`); if (v !== null) search(at + 1, sum + v, cost, plan); return; }
    const plain = lengthOf(base);
    if (plain === null) return;
    if (!tuplet) search(at + 1, sum + plain, cost, plan);
    else search(at + 1, sum + plain, cost + sure[place], [...plan, { place, base, mark: '' }]);
    const group = timed.slice(at, at + 3);
    if (['2', '4', '8'].includes(base) && group.length === 3 && group.every((g) => g.base === base && (g.tuplet === '' || g.tuplet === '3'))) {
      const change = group.filter((g) => !g.tuplet).map((g) => ({ place: g.place, base, mark: '3' }));
      search(at + 3, sum + 3 * lengthOf(`${base}:3`), change.reduce((s, c) => s + sure[c.place], cost), [...plan, ...change]);
    }
  };
  search(0, 0, 0, []);
  if (!best || tied) return null;
  const out = new Map();
  for (const { place: first, base, mark } of best) for (const place of [first, ...(under.get(first) ?? [])]) {
    const head = tokens[place].startsWith('note') ? `${tokens[place].split('_')[0]}_` : 'rest-';
    out.set(place, head + base + (mark ? `:${mark}` : ''));
  }
  return out;
}

/** A page's lines ([{ tokens, sure }]) with every measure that does not add up repaired where a way is found. */
export function repaired(lines) {
  const out = lines.map((l) => [...l.tokens]);
  for (const { line, places, time } of measuresOf(lines.map((l) => l.tokens))) {
    if (time === null) continue;
    const sum = totalOf(lines[line].tokens, places);
    if (sum === null || near(sum, time)) continue;
    const plan = repairMeasure(lines[line].tokens, lines[line].sure, places, time);
    if (plan) for (const [place, token] of plan) out[line][place] = token;
  }
  return out;
}
