// DOES THE TAKE BELONG TO THE PAGE, asked of real scanned pages and real takes: right pairings against many wrong ones.
//
//   node tools/scan-match-check.mjs --out FILE [--set design|heldout] [--cond vector,raster,photo-soft,photo,suite]
//                                   [--foreign DIR] [--no-parts] [--no-loops] [--reads DIR] [--opts '{"margin":2}']
//   node tools/scan-match-check.mjs --hear DIR ITEM.json [ITEM.json ...]     hear bench takes once, into DIR
//
// Needs what tools/e2e-click.mjs leaves in ~/data/sheets/cache (page readings, heard notes); reads nothing else.
// Judges matchTake (src/analysis/scan-match.js) and, beside it, pairNotes as it was. Prints totals only for heldout.
//
// KINDS
//   right     the take and the pages its movement is printed on (suite: the whole suite PDF)
//   overlap   another movement's take on pages that carry PART of that movement too (a movement ends where the next
//             begins): neither right nor wrong, so counted on its own. E2E-REPORT.md counted these among the wrong ones.
//   wrong     another movement of the same suite, on pages that carry none of it
//   rest      the whole suite without the take's own pages
//   key       the take moved by 1, 4, 6, 7, 8, 9, 10 or 11 semitones, on its own pages
//   shuffle   the take in blocks of 3, 8 or 16 notes in a scrambled order; backwards in blocks of 8
//   shuffle32 the take in blocks of 32 notes in a scrambled order: whole phrases of the right music
//   pages     the take on its own pages with every notehead's place in the order scrambled
//   foreign   a take of another piece, player and instrument (sync-bench design sets)
//   *-200 -80 -40 -20   the same with a stretch of that many notes (right, overlap, wrong)
//   loop      PRACTICE: a phrase of 8, 12 or 16 notes of the take played 3, 4 or 6 times over, on its own pages (from a
//             tenth, half and nine tenths into the take); wrong-loop the same from another movement (half way in) on pages
//             without it; foreign-loop from a foreign take (12 notes x4, 8 x6, 16 x3). The same sounds again on a later
//             clock: a real player's passes differ more than this.
//   --reads DIR   page readings from DIR instead of ~/data/sheets/cache (e2e-click.mjs --reads)
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { headsOf, pairNotes } from '../src/ui/scan-view.js';
import { matchTake, MATCH } from '../src/analysis/scan-match.js';

const argv = process.argv.slice(2);
const flag = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);

if (argv[0] === '--hear') {
  const { Analyzer } = await import('../src/audio/analyzer.js');
  const { NoteSegmenter } = await import('../src/analysis/notes.js');
  const { segmentation, setInstrument } = await import('../src/analysis/instruments.js');
  mkdirSync(argv[1], { recursive: true });
  for (const file of argv.slice(2)) {
    const item = JSON.parse(readFileSync(file, 'utf8'));
    const to = join(argv[1], `${item.id}.json`);
    if (existsSync(to)) continue;
    const b = readFileSync(item.wav); let p = 12; let fmt = null; let samples = null;
    while (p + 8 <= b.length && !samples) {
      const tag = b.toString('ascii', p, p + 4); const size = b.readUInt32LE(p + 4);
      if (tag === 'fmt ') { fmt = { f: b.readUInt16LE(p + 8), ch: b.readUInt16LE(p + 10), sr: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) }; if (fmt.f === 0xfffe) fmt.f = b.readUInt16LE(p + 32); }
      else if (tag === 'data') {
        const bytes = fmt.bits / 8; const n = Math.floor(Math.min(size, b.length - p - 8) / (bytes * fmt.ch));
        samples = new Float32Array(n);
        for (let i = 0; i < n; i++) { const o = p + 8 + i * fmt.ch * bytes; samples[i] = fmt.f === 3 ? b.readFloatLE(o) : fmt.bits === 24 ? b.readIntLE(o, 3) / 8388608 : fmt.bits === 32 ? b.readInt32LE(o) / 2147483648 : b.readInt16LE(o) / 32768; }
      }
      p += 8 + size + (size % 2);
    }
    setInstrument('strings');
    const analyzer = new Analyzer(fmt.sr, { hopSize: 512 }); const main = new NoteSegmenter({ a4: 440, ...segmentation() }); const out = [];
    for (let at = 0; at < samples.length; at += 512) for (const r of analyzer.push(samples.subarray(at, Math.min(samples.length, at + 512)))) out.push(...main.push(r));
    out.push(...main.flush());
    writeFileSync(to, JSON.stringify(out.map((n) => ({ midi: n.midi, start: n.start, end: n.end }))));
    console.log(item.id, out.length);
  }
  process.exit(0);
}

const SHEETS = join(homedir(), 'data/sheets');
const truth = JSON.parse(readFileSync(join(SHEETS, 'truth.json'), 'utf8'));
const set = flag('set', 'design');
const recs = Object.keys(truth.recs).filter((r) => truth.recs[r].split === set);
const opts = JSON.parse(flag('opts', '{}'));
const take = (rec) => JSON.parse(readFileSync(join(SHEETS, `cache/heard-${rec}.json`), 'utf8')).filter((n) => Number.isFinite(n.midi));
const READS = flag('reads', join(SHEETS, 'cache'));
const read = (rec, cond) => JSON.parse(readFileSync(join(READS, cond === 'suite' ? `read-${truth.recs[rec].suite}-suite.json` : `read-${rec}-${cond}.json`), 'utf8')).layout;
const foreign = flag('foreign') ? readdirSync(flag('foreign')).filter((f) => f.endsWith('.json')).map((f) => ({ id: basename(f, '.json'), notes: JSON.parse(readFileSync(join(flag('foreign'), f), 'utf8')) })).filter((f) => f.notes.length >= 20) : [];
const scramble = (list, size, salt = 11) => {
  const b = []; for (let i = 0; i < list.length; i += size) b.push(list.slice(i, i + size));
  let seed = salt; for (let i = b.length - 1; i > 0; i--) { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; const k = Math.floor((seed / 4294967296) * (i + 1)); [b[i], b[k]] = [b[k], b[i]]; }
  return b.flat();
};
// the same notes in another order, on the same clock
const reorder = (notes, f) => { const m = notes.filter((n) => !n.chord); const q = f(m.map((n) => n.midi)); return m.map((n, i) => ({ ...n, midi: q[i] })); };

// a phrase played `times` times over, each pass on its own clock after the one before
const loop = (notes, at, len, times) => {
  const m = notes.filter((n) => !n.chord); const from = Math.floor(Math.max(0, m.length - len) * at);
  const phrase = m.slice(from, from + len); if (phrase.length < len) return null;
  const t0 = phrase[0].start; const span = phrase[phrase.length - 1].end - t0 + 0.3;
  return Array.from({ length: times }, (_, k) => phrase.map((n) => ({ ...n, start: n.start - t0 + k * span, end: n.end - t0 + k * span }))).flat();
};
const LOOPS = [8, 12, 16].flatMap((len) => [3, 4, 6].map((times) => [len, times]));
const rows = [];
const ask = (cond, kind, pages, who, heads, notes) => {
  const m = matchTake(heads, notes, opts); const old = pairNotes(heads, notes);
  rows.push({ cond, kind, pages, who, n: m?.notes ?? notes.length, heads: heads.length, bits: m?.bits ?? null, rival: m?.rival ?? null, need: m?.need ?? null, octave: m?.octave ?? 0, perfect: m?.perfect ?? null, yes: !!m?.accepted, clef: m?.otherClef ?? null, key: m?.key ?? null, keyBits: m?.keyBits ?? null, old: !!old.placed, agree: old.exactAgreement ?? null });
};
for (const cond of flag('cond', 'vector,raster,photo-soft,photo,suite').split(',')) {
  for (const own of cond === 'suite' ? recs.slice(0, 1) : recs) {
    const layout = read(own, cond); const heads = headsOf(layout); const R = truth.recs[own];
    for (const who of recs) {
      const notes = take(who);
      const shares = cond === 'suite' || R.pages.some((p) => truth.recs[who].pages.includes(p));
      const kind = cond === 'suite' || who === own ? 'right' : shares ? 'overlap' : 'wrong';
      ask(cond, kind, cond === 'suite' ? 'suite' : own, who, heads, notes);
      if (cond === 'suite') ask(cond, 'rest', 'suite', who, heads.filter((h) => !truth.recs[who].pages.includes(h.page)), notes);
      else if (!argv.includes('--no-parts')) {
        for (const len of [200, 80, 40, 20]) for (const at of [0.1, 0.5, 0.9]) {
          const from = Math.floor(Math.max(0, notes.length - len) * at);
          ask(cond, `${kind}-${len}`, own, `${who}@${at}`, heads, notes.slice(from, from + len));
        }
      }
      if (cond !== 'suite' && !argv.includes('--no-loops') && kind !== 'overlap') {
        for (const at of kind === 'right' ? [0.1, 0.5, 0.9] : [0.5]) for (const [len, times] of LOOPS) {
          const l = loop(notes, at, len, times); if (l) ask(cond, `${kind === 'right' ? '' : 'wrong-'}loop`, own, `${who}@${at}:${len}x${times}`, heads, l);
        }
      }
      if (kind !== 'right') continue;
      for (const by of [1, 4, 6, 7, 8, 9, 10, 11].flatMap((k) => [k, -k])) ask(cond, 'key', own, `${who}${by > 0 ? '+' : ''}${by}`, heads, notes.map((n) => ({ ...n, midi: n.midi + by })));
      for (const size of [3, 8, 16]) ask(cond, 'shuffle', own, `${who}/${size}`, heads, reorder(notes, (q) => scramble(q, size)));
      ask(cond, 'shuffle32', own, `${who}/32`, heads, reorder(notes, (q) => scramble(q, 32)));
      ask(cond, 'shuffle', own, `${who}/back8`, heads, reorder(notes, (q) => scramble(q.slice().reverse(), 8)));
      ask(cond, 'pages', own, who, scramble(heads, 1, 5), notes);
    }
    for (const f of foreign) {
      ask(cond, 'foreign', own, f.id, heads, f.notes);
      if (cond !== 'suite' && !argv.includes('--no-loops')) for (const [len, times] of [[12, 4], [8, 6], [16, 3]]) {
        const l = loop(f.notes, 0.5, len, times); if (l) ask(cond, 'foreign-loop', own, `${f.id}:${len}x${times}`, heads, l);
      }
    }
  }
}
const kinds = [...new Set(rows.map((r) => r.kind))];
const CLEF = opts.otherClef ?? MATCH.otherClef;
console.log(`${set}: kind, page kind -> accepted by the new rule / by pairNotes as it was, of how many; nearest = largest (or for right: smallest) share of what was needed; whole = largest (right: smallest) bits / the most any page could say (believed outright from MATCH.whole); clef = of those that reached it, the smallest (right: largest) share of sounds on a clef the page did not read (refused over ${CLEF})`);
const share = (r) => (r.bits === null ? 0 : (r.bits - r.rival) / (r.need - r.rival));
const whole = (r) => (r.perfect && r.bits >= 2 * (opts.floor ?? MATCH.floor) ? r.bits / r.perfect : 0); // what the rule for music that is its own reverse looks at
for (const kind of kinds) for (const cond of [...new Set(rows.map((r) => r.cond))]) {
  const q = rows.filter((r) => r.kind === kind && r.cond === cond); if (!q.length) continue;
  const by = q.slice().sort((a, b) => (kind.startsWith('right') ? share(a) - share(b) : share(b) - share(a)));
  const reach = q.filter((r) => r.clef !== null).map((r) => r.clef);
  const tell = set === 'design' ? `${by[0].who} on ${by[0].pages}` : '';
  console.log(`  ${kind.padEnd(12)} ${cond.padEnd(10)} ${String(q.filter((r) => r.yes).length).padStart(3)} / ${String(q.filter((r) => r.old).length).padStart(3)} of ${String(q.length).padEnd(4)} nearest ${share(by[0]).toFixed(2)} ${tell} whole ${(kind.startsWith('right') ? Math.min : Math.max)(...q.map(whole)).toFixed(2)}${reach.length ? `  clef ${(kind.startsWith('right') ? Math.max(...reach) : Math.min(...reach)).toFixed(2)} (${reach.length})` : ''}`);
}
if (flag('out')) writeFileSync(flag('out'), JSON.stringify(rows));
