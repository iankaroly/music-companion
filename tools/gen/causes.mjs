// THE LOSSES OF A RUN, RANKED: every sure head that did not land (label slack given), by cause, sub-cause, and where it happens.
//   node tools/gen/causes.mjs <out dir of e2e.mjs> [--part]        --part: the players' own transposed parts instead of the main rows
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const OUT = process.argv[2]; const part = process.argv.includes('--part'); const PAGES = join(homedir(), 'data/sync-bench/wave9/generalise/data/pages');
const items = new Map(JSON.parse(readFileSync(join(PAGES, '../items.json'), 'utf8')).items.map((i) => [i.id, i]));
const rs = readdirSync(join(OUT, 'rows')).flatMap((f) => JSON.parse(readFileSync(join(OUT, 'rows', f), 'utf8'))).filter((r) => (r.eng === 'mscore-part') === part);
const cache = new Map(); const page = (r) => { const p = `${PAGES}/${items.get(r.id).engravings[r.eng]}.json`; if (!cache.has(p)) cache.set(p, JSON.parse(readFileSync(p, 'utf8'))); return cache.get(p); };
const all = rs.flatMap((r) => r.rows.map((q) => ({ r, q, clef: page(r).heads[q[0]].clef }))); const lost = all.filter(({ q }) => q[4] !== 'ok');
const pc = (a, b) => (b ? (100 * a / b).toFixed(1) : '-');
const say = (title, keyOf, list = lost, base = all, baseOf = null, top = 14) => {
  const n = new Map(); for (const x of list) { const k = keyOf(x); const e = n.get(k) ?? n.set(k, { n: 0, by: new Map() }).get(k); e.n++; const id = `${x.r.id} ${x.r.eng} ${x.r.cond}`; e.by.set(id, (e.by.get(id) ?? 0) + 1); }
  const of = new Map(); if (baseOf) for (const x of base) { const k = baseOf(x); of.set(k, (of.get(k) ?? 0) + 1); }
  console.log(`\n### ${title}\n| | heads lost | % of all heads |${baseOf ? ' % of its own heads |' : ''} pages | worst pages |\n|---|---|---|${baseOf ? '---|' : ''}---|---|`);
  for (const [k, e] of [...n].sort((a, b) => b[1].n - a[1].n).slice(0, top)) console.log(`| ${k} | ${e.n} | ${pc(e.n, base.length)} |${baseOf ? ` ${pc(e.n, of.get(k))} |` : ''} ${e.by.size} | ${[...e.by].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([i, c]) => `${i} (${c})`).join(', ')} |`);
};
const dur = (ms) => (ms < 125 ? '<125 ms' : ms < 250 ? '125-250' : ms < 500 ? '250-500' : ms < 1000 ? '500-1000' : '>=1000');
const off = (o) => (o === null ? 'none' : o < -500 ? 'early >500' : o < -250 ? 'early 250-500' : o < -100 ? 'early 100-250' : o < 0 ? 'early <100' : o < 100 ? 'late <100' : o < 250 ? 'late 100-250' : o < 500 ? 'late 250-500' : 'late >500');
console.log(`${rs.length} take/page pairs, ${all.length} sure heads, ${lost.length} lost (${pc(lost.length, all.length)} %), ${rs.filter((r) => !r.placed).length} refused`);
say('cause', ({ q }) => q[4]); say('cause x set', ({ r, q }) => `${r.set}: ${q[4]}`, lost, all, null, 20);
say('refusal reason', ({ r }) => r.why ?? '?', lost.filter(({ q }) => q[4] === 'refused'));
say('misread kind (pitch wrong on the page, whatever the press did)', ({ r, q }) => `${q[7]}`, all.filter(({ q }) => q[7]));
say('misread kind x engraver x page', ({ r, q }) => `${q[7]} / ${r.eng} / ${r.cond}`, all.filter(({ q }) => q[7]));
say('head not found x engraver x page', ({ r }) => `${r.eng} / ${r.cond}`, lost.filter(({ q }) => q[4] === 'head not found'), all, ({ r }) => `${r.eng} / ${r.cond}`);
say('any loss by clef', ({ clef }) => clef, lost, all, ({ clef }) => clef);
say('near miss + aligned elsewhere: how far (ms)', ({ r, q }) => `${r.set}: ${off(q[3])}`, lost.filter(({ q }) => ['near miss', 'aligned elsewhere'].includes(q[4])));
say('any loss by length of the note', ({ r, q }) => `${r.set}: ${dur(q[13])}`, lost, all, ({ r, q }) => `${r.set}: ${dur(q[13])}`);
say('any loss by instrument', ({ r }) => `${r.set}: ${r.instrument}`, lost, all, ({ r }) => `${r.set}: ${r.instrument}`);
say('any loss by take', ({ r }) => r.id, lost, all, ({ r }) => r.id, 20);
console.log(`\n### refused pages`); for (const r of rs.filter((x) => !x.placed)) console.log(`- ${r.id} ${r.eng} ${r.cond}: ${r.why}; heads ${r.heads} found ${r.found} pitch ${r.pitchOk} played ${r.played} bits ${r.bits?.toFixed?.(1) ?? r.bits} need ${r.need?.toFixed?.(1) ?? r.need}; ${r.readNotes?.join('; ') ?? ''}`);
