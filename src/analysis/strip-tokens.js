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
/** The line with its opening clef and key unread; every other token keeps its place. */
export function withoutOpening(tokens) {
  const first = tokens.findIndex((t) => ['note', 'grace', 'rest', 'multirest'].includes(kindOf(t)));
  return tokens.map((t, i) => ((first < 0 || i < first) && (kindOf(t) === 'clef' || kindOf(t) === 'key') ? 'unread' : t));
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
export function carryLines(lines) {
  const opens = lines.map(opening);
  const out = [];
  let clef = null; let key = null;
  lines.forEach((tokens, i) => {
    const from = [];
    const next = opens.slice(i + 1).find((o) => o.clef);
    let c = opens[i].clef;
    if (!c) { c = clef ?? next?.clef ?? null; from.push('clef'); }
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
    clef = closing(tokens, clefOk, c);
    key = closing(tokens, keyOk, k);
  });
  return out;
}

/**
 * One line's tokens as its notes, in printed order, chords bottom note first.
 * { notes: [{ token, place, midi|null, beats|null, grace, acc, bar, chord }], bars: [token index], beats per note in crotchets }
 * `chord` numbers the notes printed over one another alike. `midi` is null where the line has no clef.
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
      if (!stacked) { flush(); column += 1; }
      group.push({ token: i, place, midi, beats: kind === 'note' && tremolo ? beats / 2 : beats, grace: kind === 'grace', acc, bar, chord: column, under: [clefNow, keyNow] });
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
    else if (kind === 'rest' || kind === 'multirest') { flush(); tremolo = false; }
    else if (BARS.has(token)) { flush(); tremolo = false; marked = new Map(); bars.push(i); bar += 1; }
  });
  flush();
  return { notes, bars };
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
