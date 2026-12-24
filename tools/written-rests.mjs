// MEASURE RESTS ON A SCANNED PAGE, SKIPPED AND PLAYED: does `written` (scan-clicks.js) move a press off its note?
// Who practises alone skips the measures of rest; who plays along counts them. The page cannot say which. Synthetic takes with
// known starts: 120 notes, a rest of N measures after every 12, 25-30 % of the notes not heard by the segmenter (they sound).
// The page goes the app's own way: token lines -> mergeStrips -> headsOf -> pairNotes -> syncTake -> scanClicks.
// With --chords instead: two notes the reader took for one chord, the second note's press.
//   node tools/written-rests.mjs [--chords] [--seeds 6] [--rests 1,2,4] [--print measures|multi|lines|part|halves|edges] [--miss 0.6] [--deaf 105,120] [--more '{"ring":0.12}'] [--each]
// Prints, per rest length and way of playing, the share of notes whose press is within 100 ms, option off -> on.
import { headsOf, pairNotes } from '../src/ui/scan-view.js';
import { mergeStrips } from '../src/analysis/strip-merge.js';
import { syncTake } from '../src/analysis/scan-sync.js';
import { scanClicks } from '../src/analysis/scan-clicks.js';
import { SCAN_ALIGNERS } from '../src/analysis/aligner-option.js';

const RATE = 22050; const NEAR = 0.1; const NOTES = 120; const EVERY = 12; const BEAT = 0.5;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
const dice = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

// `ring`: seconds a note rings on under the next one, as a string in a room does (0: it stops)
export function render(played, ring = 0) {
  const out = new Float32Array(Math.ceil((Math.max(...played.map((p) => p.end)) + 0.5) * RATE));
  for (const { midi, start, end } of played) {
    const a = Math.floor(start * RATE); const e = Math.floor(end * RATE);
    const b = Math.min(out.length, e + Math.floor(3.3 * ring * RATE));
    for (let i = a; i < b; i += 1) {
      const env = Math.min(1, (i - a) / RATE / 0.02) * (ring ? (i < e ? 1 : Math.exp(-(i - e) / RATE / ring)) : Math.min(1, (b - i) / RATE / 0.03));
      let s = 0;
      for (let h = 1; h <= 8; h += 1) s += Math.sin(2 * Math.PI * hz(midi) * h * (i / RATE)) / h;
      out[i] += 0.2 * env * s;
    }
  }
  // the room: a microphone never hears nothing (in digital silence the frames' floor falls away and no attack stands out)
  const rand = dice(1); for (let i = 0; i < out.length; i += 1) out[i] += 0.002 * (rand() - 0.5) * 2;
  return out;
}

// Four measures of 3/4 in twelve notes (a line of the page: 24 notes, so a rest falls inside a line and at its end by turns).
const RHYTHMS = [['8', '8', '4', '4'], ['4', '8', '8', '4'], ['4.', '8', '4'], ['8', '8', '8', '8', '4'], ['4', '4', '4'], ['2', '4']];
const LONG = { 2: 2, '4.': 1.5, 4: 1, 8: 0.5 };
const SCALE = [0, 2, 3, 5, 7, 8, 10]; // letters of the bass staff from its bottom line, G: G A Bb C D Eb F in the key of two flats
const PLACES = ['L1', 'S1', 'L2', 'S2', 'L3', 'S3', 'L4', 'S4', 'L5', 'S5'];
const midiOf = (place) => 43 + 12 * Math.floor(place / 7) + SCALE[place % 7];

// `print`: how the rest between two groups of twelve notes is written.
//   measures  `rest` measures of rest      multi  the same as one rest of several measures      lines  on lines of their own
//   part      half a rest, `rest` measures, half a rest: note-4 rest-2 | rest-measure ... | rest-2 note-4
//   halves    half a rest on either side of a bar line, which is a measure together: note-4 rest-2 | rest-2 note-4
//   edges     lines of twelve notes, a measure of rest at the start and at the end of each
// Lines are 24 notes long (12 for `edges`), so every other rest falls on a line break. `rests` on a note: the beats before it.
export function piece(seed, rest, print = 'measures') {
  const rand = dice(seed); const lines = []; const notes = []; let place = 4;
  const across = print === 'part' || print === 'halves'; const perLine = print === 'edges' ? EVERY : 2 * EVERY;
  const beats = { measures: 3 * rest, multi: 3 * rest, lines: 3 * rest, part: 3 * rest + 4, halves: 4, edges: 6 }[print];
  let tokens = null; let beat = 0;
  while (notes.length < NOTES) {
    const opens = notes.length > 0;
    if (notes.length % perLine === 0) {
      tokens = ['clef-F4', 'key-2b', ...(lines.length ? [] : ['time-3/4']), ...(print === 'edges' ? ['rest-measure', 'barline'] : [])]; lines.push(tokens);
    }
    let left = EVERY - (across ? 1 + opens : 0); const group = [];
    while (left > 0) {
      const fit = RHYTHMS.filter((r) => r.length === left || left - r.length >= 3);
      const r = fit[Math.floor(rand() * fit.length)]; group.push(r); left -= r.length;
    }
    if (across) { if (opens) group.unshift(['4']); group.push(['4']); }
    group.forEach((r, g) => {
      if (across && opens && g === 0) tokens.push('rest-2');
      for (const long of r) {
        // one note in seven repeats the one before it: nothing but the page's length says when it begins
        let next = place; if (rand() >= 1 / 7) do { next = place + Math.round((rand() - 0.5) * 7); } while (next === place || next < 0 || next > 9);
        place = next; tokens.push(`note-${PLACES[place]}_${long}`);
        notes.push({ midi: midiOf(place), beat, beats: LONG[long], rests: notes.length % EVERY === 0 && notes.length ? beats : 0 });
        beat += LONG[long];
      }
      if (across && g === group.length - 1) tokens.push('rest-2');
      tokens.push('barline');
    });
    if (print === 'edges') tokens.push('rest-measure', 'barline');
    else if (notes.length < NOTES && rest && print !== 'halves') {
      if (print === 'lines' && notes.length % perLine === 0) lines.push(['clef-F4', 'key-2b', ...Array.from({ length: rest }, () => ['rest-measure', 'barline']).flat()]);
      else if (print === 'multi') tokens.push('multirest', `count-${rest}`, 'barline');
      else for (let k = 0; k < rest; k += 1) tokens.push('rest-measure', 'barline');
    }
  }
  return { lines, notes };
}
export function pageOf(lines) {
  const five = (y) => [0, 1, 2, 3, 4].map((k) => Array.from({ length: 17 }, (_, i) => [50 + (900 * i) / 16, y + k * 10]));
  return headsOf([mergeStrips(null, lines.map((tokens, k) => ({
    lines: five(80 + k * (lines.length > 7 ? 120 : 180)), tokens, at: tokens.map((_, i) => 1 + (i * 98) / tokens.length), sure: tokens.map(() => 1), source: 'finder',
  })), 1000, 1400)]);
}
// `skipped`: the rest lasts as long as a breath, whatever is printed
// `miss`: the share of notes not heard (25-30 % otherwise); `deaf` [from, to): notes not heard at all
export function take(notes, seed, skipped, { miss = null, deaf = [0, 0] } = {}) {
  const rand = dice(seed * 7919 + 13); let t = 0.4;
  const played = notes.map((n) => {
    if (n.rests) t += skipped ? 0.15 : n.rests * BEAT;
    const long = n.beats * BEAT * (1 + (rand() - 0.5) * 0.1); const one = { midi: n.midi, start: t, end: t + long }; t += long; return one;
  });
  const draw = 0.25 + 0.05 * rand(); const share = miss ?? draw;
  const heard = played.filter((_, i) => rand() >= share && !(i >= deaf[0] && i < deaf[1])).map((n) => ({ ...n, end: n.end - 0.02, cents: 0 }));
  return { played, heard };
}
export function ask(heads, { played, heard }, { ring = 0, ...options } = {}) {
  const pairing = pairNotes(heads, heard); const bridge = syncTake({ heads, played: heard, pairing });
  return scanClicks({ heads, bridge, pairing, options: { ...SCAN_ALIGNERS.jumps, written: false, audio: { samples: render(played, ring), sampleRate: RATE }, heard, ...options } });
}
// TWO NOTES READ AS ONE CHORD: heads 3.6 spaces (three noteheads) apart in every line, and every sixth pair of neighbours given
// one column and one moment, the notes after them early by the length that went missing, as strip-tokens.js counts a `chord`.
export function misread(heads) {
  const seconds = []; let from = 0; let lost = 0; let columns = 0;
  const out = heads.map((h, i) => {
    if (i && h.when.line !== heads[i - 1].when.line) { from = i; lost = 0; columns = 0; }
    const x = 0.05 + (i - from) * 3.6 * h.space * h.tall;
    const pair = i % 6 === 4 && i > from;
    const { when } = h; const b = heads[i - 1]?.when;
    if (!pair) return { ...h, x, when: { ...when, column: when.column - columns, at: when.at - lost, until: when.until - lost } };
    const a = b.at - lost; const long = Math.min(b.until - b.at, when.until - when.at);
    lost += b.until - b.at + when.until - when.at - long; columns += 1; seconds.push(i);
    return { ...h, x, when: { ...when, column: when.column - columns, at: a, until: a + long } };
  });
  for (const i of seconds) out[i - 1].when.until = out[i].when.until;
  return { heads: out, seconds };
}
export const rightOf = (clicks, played) => played.map((n, i) => Math.abs((clicks[i]?.start ?? Infinity) - n.start) <= NEAR);

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const arg = (name, or) => { const k = process.argv.indexOf(`--${name}`); return k < 0 ? or : process.argv[k + 1]; };
  const seeds = Number(arg('seeds', 6)); const more = JSON.parse(arg('more', '{}')); const from = Number(arg('from', 1));
  const pct = (xs) => (100 * xs.filter(Boolean).length) / xs.length;
  if (process.argv.includes('--chords')) {
    const off = []; const on = [];
    for (let seed = from; seed < from + seeds; seed += 1) {
      const { lines, notes } = piece(seed, 0); const { heads, seconds } = misread(pageOf(lines)); const t = take(notes, seed, true);
      const of = (o) => { const all = rightOf(ask(heads, t, { ...more, ...o }), t.played); return seconds.map((i) => all[i]); };
      off.push(...of({})); on.push(...of({ written: true }));
    }
    console.log(`two notes read as one chord, the second: ${pct(off).toFixed(1)} -> ${pct(on).toFixed(1)}  (${off.length} notes)`);
    process.exit(0);
  }
  for (const skipped of [true, false]) {
    for (const rest of arg('rests', '1,2,4').split(',').map(Number)) {
      const off = []; const on = []; const each = []; const by = [[], []];
      for (let seed = from; seed < from + seeds; seed += 1) {
        const { lines, notes } = piece(seed, rest, arg('print', 'measures')); const heads = pageOf(lines);
        if (heads.length !== notes.length || heads.some((h, i) => h.midi !== notes[i].midi)) throw new Error(`the page is not the piece (${heads.length} heads)`);
        const t = take(notes, seed, skipped, { miss: arg('miss', null) === null ? null : Number(arg('miss')), deaf: arg('deaf', '0,0').split(',').map(Number) });
        const a = rightOf(ask(heads, t, more), t.played); const b = rightOf(ask(heads, t, { ...more, written: true }), t.played);
        a.forEach((x, i) => { if (notes[i].rests || notes[i + 1]?.rests) { by[0].push(x); by[1].push(b[i]); } });
        off.push(...a); on.push(...b); each.push(`${pct(a).toFixed(1)}>${pct(b).toFixed(1)}`);
      }
      console.log(`${skipped ? 'skipped' : 'played '} ${rest}: ${pct(off).toFixed(1)} -> ${pct(on).toFixed(1)}  (${off.length} notes)  beside a rest ${pct(by[0]).toFixed(1)} -> ${pct(by[1]).toFixed(1)}${process.argv.includes('--each') ? `  ${each.join(' ')}` : ''}`);
    }
  }
}
