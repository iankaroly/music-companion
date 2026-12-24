// DOES A PLAYER'S OWN TRANSPOSED PART GET PLACED, AND NOTHING ELSE WITH IT? (wave 9 transpose) The pairing alone (pairNotes with the app's
// own options and analysis/transposition.js transposeFor), on the dev half of the generalisation set, from tools/gen/e2e.mjs's caches.
//   node tools/w9-transpose-check.mjs right|wrong|shift --out DIR [--jobs 4] [--only id] [--part-only] [--cut N]
//   right   every dev take on its own pages, in every mode: placed or not, by which part (and at concert pitch: the same marks as mode none?)
//   wrong   every dev take on every page of ANOTHER work, in every mode: must be refused
//   shift   a take on its own page with every printed pitch moved by 1..11 semitones either way: refused, unless that is a part of the mode
//   --cut N  not the whole take but three stretches of N notes of it (at 1/4, 1/2, 3/4; --at 0.1,0.6 for others): a short take proves less
//   --own-pages  (right) the player's own part only, not the concert pages
//   all     `right` (concert pages), `wrong` or `shift` with every mode at once (w9-transpose-modes.mjs): `--every right|wrong|shift`; --proof asks the modes always
//   --shard i/n  only every n-th page/take pair from the i-th, for jobs side by side
// Modes: none | strings | winds | brass (only the family is known) | set2 set3 set7 set9 (the tuner says so; the family is the take's own).
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { headsOf, pairNotes } from '../src/ui/scan-view.js';
import { pairingOptions, DEFAULT_PAIRING } from '../src/analysis/aligner-option.js';
import { transposeFor } from '../src/analysis/transposition.js';
import { everyMode } from './w9-transpose-modes.mjs';

const argv = process.argv.slice(2); const CMD = argv[0]; const has = (n) => argv.includes(`--${n}`); const flag = (n, d) => (has(n) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const DATA = flag('data', join(homedir(), 'data/sync-bench/wave9/generalise/data')); const OUT = flag('out', '/tmp/w9-transpose');
// the caches by NAME (--heard, --read for others): another branch's reader adds its own beside them, and the first of the list was once that
const HEARD = join(DATA, 'cache', flag('heard', 'heard-972edbfb7976')); const READS = join(DATA, 'cache', flag('read', 'read-d3e5e056298c'));
const split = JSON.parse(readFileSync(join(DATA, 'split.json'), 'utf8')).works;
const ITEMS = JSON.parse(readFileSync(join(DATA, 'items.json'), 'utf8')).items.filter((it) => split[it.work] === 'dev');
const notesOf = (it) => JSON.parse(readFileSync(join(HEARD, `${it.id}.json`), 'utf8')).notes.filter((n) => Number.isFinite(n.midi));
const CUT = Number(flag('cut', 0));
const takesOf = (it) => { const all = notesOf(it); return CUT && all.length > CUT ? flag('at', '0.25,0.5,0.75').split(',').map(Number).map((f) => { const a = Math.floor(f * (all.length - CUT)); return all.slice(a, a + CUT); }) : [all]; };
const headsAt = (key) => { const f = join(READS, `${key}.json`); if (!existsSync(f)) throw new Error(`no reading of ${key} in ${READS}`); return headsOf(JSON.parse(readFileSync(f, 'utf8')).layout); };
const partShift = (it) => (it.engravings['mscore-part'] ? JSON.parse(readFileSync(join(DATA, 'pages', `${it.engravings['mscore-part']}.json`), 'utf8')).partShift : 0);
const MODES = flag('modes', 'none,strings,winds,brass,set2,set3,set7,set9').split(',');
const optionsOf = (mode, family) => {
  const transpose = mode === 'none' ? null : transposeFor(mode.startsWith('set') ? { family, set: Number(mode.slice(3)) } : { family: mode });
  return { ...pairingOptions(DEFAULT_PAIRING), ...(transpose ? { transpose } : {}) };
};
const parts = (mode, family) => { const t = optionsOf(mode, family).transpose; return t ? [...(t.set ? [t.set] : []), ...(t.common ?? [])].flatMap((p) => p.by) : []; };
const sign = (p) => (p.placed ? `${p.octaveShift}|${p.marks.map((m) => `${m.index}:${m.headIndex}:${m.pass ?? 0}`).join(',')}` : 'refused');
const row = (p, extra) => ({ ...extra, placed: !!p.placed, by: p.octaveShift ?? 0, part: p.part?.id ?? null, bits: Math.round(p.bits ?? 0), need: Math.round(p.need ?? 0), rival: Math.round(p.rival ?? 0) });

const [SHARD, SHARDS] = flag('shard', '0/1').split('/').map(Number); const EVERY = flag('every', null);
// one row a case: as played (base) and every part of every mode
function every(it) {
  const eng = Object.keys(it.engravings); const o = optionsOf('none'); const rows = []; let k = 0;
  const ask = (heads, notes, extra) => { if (k++ % SHARDS !== SHARD) return; const t = process.cpuUsage(); const p = pairNotes(heads, notes, o); const e = everyMode(heads, notes, o, { always: has('proof') }); const u = process.cpuUsage(t); rows.push({ ...extra, n: notes.length, heads: heads.length, base: !!p.placed, baseBy: p.octaveShift ?? 0, ...e, cpu: (u.user + u.system) / 1e6 }); };
  const first = eng.includes('verovio') ? 'verovio' : eng.find((e) => e !== 'mscore-part');
  if (EVERY === 'right') for (const e of eng) { if (e !== 'mscore-part') for (const cond of ['vector', 'raster', 'photo-soft', 'photo']) ask(headsAt(`${it.score}-${e}-${cond}`), notesOf(it), { page: `${it.score}-${e}-${cond}`, take: it.id }); }
  if (EVERY === 'wrong') for (const [e, cond] of [[first, 'vector'], ...(eng.includes('mscore-part') ? [['mscore-part', 'vector'], ['mscore-part', 'photo']] : [])]) {
    const heads = headsAt(`${it.score}-${e}-${cond}`);
    for (const other of ITEMS) if (other.work !== it.work) takesOf(other).forEach((notes, w) => ask(heads, notes, { page: `${it.score}-${e}-${cond}`, take: other.id, w }));
  }
  if (EVERY === 'shift') {
    const heads = headsAt(`${it.score}-${first}-vector`); const far = Number(flag('far', 23));
    for (let by = -far; by <= far; by += 1) if (by % 12) ask(heads.map((h) => ({ ...h, midi: Number.isFinite(h.midi) ? h.midi + by : h.midi, matchMidi: Number.isFinite(h.matchMidi) ? h.matchMidi + by : h.matchMidi })), notesOf(it), { page: `${it.score}-${first}-vector`, take: it.id, moved: by });
  }
  return rows;
}

function one(it) {
  if (EVERY) return every(it);
  const rows = []; const eng = Object.keys(it.engravings);
  if (CMD === 'right') {
    for (const notes of takesOf(it)) for (const e of has('own-pages') ? ['mscore-part'] : eng) for (const cond of e === 'mscore-part' ? ['vector', 'photo'] : ['vector', 'raster', 'photo-soft', 'photo']) {
      const heads = headsAt(`${it.score}-${e}-${cond}`); let base;
      for (const mode of MODES) { const p = pairNotes(heads, notes, optionsOf(mode, it.family)); if (mode === 'none') base = sign(p); rows.push(row(p, { page: `${it.score}-${e}-${cond}`, take: it.id, instrument: it.instrument, family: it.family, e, cond, mode, want: e === 'mscore-part' ? partShift(it) : 0, same: sign(p) === base })); }
    }
  }
  if (CMD === 'wrong') {
    const pages = [...(has('part-only') ? [] : [[eng.includes('verovio') ? 'verovio' : eng[0], 'vector']]), ...(eng.includes('mscore-part') ? [['mscore-part', 'vector'], ['mscore-part', 'photo']] : [])];
    for (const [e, cond] of pages) {
      const heads = headsAt(`${it.score}-${e}-${cond}`);
      for (const o of ITEMS) { if (o.work === it.work) continue; for (const notes of takesOf(o)) for (const mode of MODES) rows.push(row(pairNotes(heads, notes, optionsOf(mode, 'brass')), { page: `${it.score}-${e}-${cond}`, take: o.id, mode })); }
    }
  }
  if (CMD === 'shift') {
    const notes = notesOf(it); const e = eng.includes('verovio') ? 'verovio' : eng[0]; const heads = headsAt(`${it.score}-${e}-vector`);
    for (let by = -23; by <= 23; by += 1) {
      if (by % 12 === 0) continue;
      const moved = heads.map((h) => ({ ...h, midi: Number.isFinite(h.midi) ? h.midi + by : h.midi, matchMidi: Number.isFinite(h.matchMidi) ? h.matchMidi + by : h.matchMidi }));
      for (const mode of MODES) rows.push(row(pairNotes(moved, notes, optionsOf(mode, 'brass')), { page: `${it.score}-${e}-vector`, take: it.id, moved: by, mode, offered: parts(mode, 'brass').includes(by) }));
    }
  }
  return rows;
}

if (has('id')) { const rows = one(ITEMS.find((x) => x.id === flag('id'))); mkdirSync(join(OUT, CMD), { recursive: true }); writeFileSync(join(OUT, CMD, `${flag('id')}${SHARDS > 1 ? `-${SHARD}` : ''}.json`), JSON.stringify(rows)); process.exit(0); }
if (!has('table')) {
  const seen = new Set(); // two takes of one score are the same pages: `wrong` asks them once
  const list = ITEMS.filter((it) => (!has('only') || flag('only').split(',').some((x) => it.id.includes(x))) && (CMD === 'right' || EVERY === 'right' || !seen.has(it.score)) && seen.add(it.score) && (!has('part-only') || it.engravings['mscore-part'])); let k = 0;
  await Promise.all(Array.from({ length: Number(flag('jobs', 4)) }, async () => { while (k < list.length) { const it = list[k++]; await new Promise((ok) => { spawn(process.execPath, [fileURLToPath(import.meta.url), ...argv, '--id', it.id], { stdio: 'inherit' }).on('exit', (c) => { if (c) console.log(`FAILED ${it.id}`); ok(); }); }); } }));
}
const rows = readdirSync(join(OUT, CMD)).flatMap((f) => JSON.parse(readFileSync(join(OUT, CMD, f), 'utf8'))); console.log(`${CMD}: ${rows.length} rows, ${new Set(rows.map((r) => r.page)).size} pages, ${new Set(rows.map((r) => r.take)).size} takes`); const count = (l, f) => `${l.filter(f).length}/${l.length}`;
if (EVERY) {
  const as = rows.filter((r) => r.base); const part = rows.filter((r) => r.modes.length); const own = part.filter((r) => EVERY === 'shift' && r.modes.every((m) => Number(m.split(':')[1]) === r.moved));
  console.log(`${EVERY}: as played accepted ${as.length}/${rows.length}; as a part in any mode ${part.length}/${rows.length}${EVERY === 'shift' ? ` (the true interval of a part offered: ${own.length})` : ''}; a part won at the usual bar ${rows.filter((r) => r.won.length).length}; ${Math.round(rows.reduce((a, r) => a + r.cpu, 0))} s of cpu`);
  for (const r of part.filter((x) => !own.includes(x))) console.log(`    PART ${r.take}${r.w ?? ''} on ${r.page}${r.moved ? ` moved ${r.moved}` : ''}: ${JSON.stringify(r.won)} ${r.modes.join(' ')}`);
  if (EVERY !== 'right') for (const r of as) console.log(`    BASE ${r.take}${r.w ?? ''} on ${r.page}${r.moved ? ` moved ${r.moved}` : ''} by ${r.baseBy}`);
}
for (const mode of EVERY ? [] : MODES) {
  const r = rows.filter((x) => x.mode === mode); if (!r.length) continue;
  if (CMD === 'right') {
    const part = r.filter((x) => x.e === 'mscore-part'); const con = r.filter((x) => x.e !== 'mscore-part'); const own = mode.startsWith('set') ? part.filter((x) => x.want === Number(mode.slice(3))) : part.filter((x) => mode === 'none' || mode === x.family);
    console.log(`${mode.padEnd(8)} own part ${count(own, (x) => x.placed)} (at its shift ${count(own, (x) => x.placed && x.by === x.want)})  concert pages ${count(con, (x) => x.placed)}, same answer as none ${count(con, (x) => x.same)}`);
  } else if (CMD === 'wrong') {
    const bad = r.filter((x) => x.placed); console.log(`${mode.padEnd(8)} wrong pieces accepted ${bad.length}/${r.length}`); for (const b of bad) console.log(`    ${b.take} on ${b.page}: ${b.part ?? 'concert'} ${b.by} bits ${b.bits} need ${b.need} rival ${b.rival}`);
  } else {
    const off = r.filter((x) => !x.offered); console.log(`${mode.padEnd(8)} moved by an interval not offered: accepted ${count(off, (x) => x.placed)}; by one of the mode's parts: accepted ${count(r.filter((x) => x.offered), (x) => x.placed && x.by === x.moved)}`);
    for (const b of off.filter((x) => x.placed)) console.log(`    ${b.take} moved ${b.moved}: ${b.part ?? 'concert'} ${b.by} bits ${b.bits} need ${b.need} rival ${b.rival}`);
  }
}
