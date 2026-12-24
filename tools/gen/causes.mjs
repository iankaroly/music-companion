// THE LOSSES OF A RUN, RANKED: every sure head that did not land (label slack given), by cause, sub-cause, and where it happens.
//   node tools/gen/causes.mjs <out dir of e2e.mjs> [--part]        --part: the players' own transposed parts instead of the main rows
import { readFileSync, readdirSync, statSync } from 'node:fs';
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
say('misread kind (pitch wrong on the page, whatever the press did)', ({ r, q }) => `${q[7]}`, all.filter(({ q }) => q[7] && q[7] !== 'ok'));
say('misread kind x engraver x page', ({ r, q }) => `${q[7]} / ${r.eng} / ${r.cond}`, all.filter(({ q }) => q[7] && q[7] !== 'ok'));
say('head not found x engraver x page', ({ r }) => `${r.eng} / ${r.cond}`, lost.filter(({ q }) => q[4] === 'head not found'), all, ({ r }) => `${r.eng} / ${r.cond}`);
say('any loss by clef', ({ clef }) => clef, lost, all, ({ clef }) => clef);
say('near miss + aligned elsewhere: how far (ms)', ({ r, q }) => `${r.set}: ${off(q[3])}`, lost.filter(({ q }) => ['near miss', 'aligned elsewhere'].includes(q[4])));
say('any loss by length of the note', ({ r, q }) => `${r.set}: ${dur(q[13])}`, lost, all, ({ r, q }) => `${r.set}: ${dur(q[13])}`);
say('any loss by instrument', ({ r }) => `${r.set}: ${r.instrument}`, lost, all, ({ r }) => `${r.set}: ${r.instrument}`);
say('any loss by take', ({ r }) => r.id, lost, all, ({ r }) => r.id, 20);
// heads the app holds where nothing is printed (what headsOf gives the aligner), and what goes with them
// WHY A PRESS ON A FOUND, PLACED HEAD MISSES: did the app hear the note where it was played? (heard cache of the newest hearing, or --heard <dir>)
const CACHE = join(PAGES, '../cache'); const HEARD = process.argv.includes('--heard') ? process.argv[process.argv.indexOf('--heard') + 1] : readdirSync(CACHE).filter((d) => d.startsWith('heard-')).map((d) => join(CACHE, d)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
const bench = new Map(); const takeOf = (id) => { if (!bench.has(id)) { const it = items.get(id); const B = JSON.parse(readFileSync(it.bench, 'utf8')); const by = new Map(); for (const t of B.truth) (by.get(t.scoreId) ?? by.set(t.scoreId, []).get(t.scoreId)).push(t.start); bench.set(id, { by, heard: JSON.parse(readFileSync(join(HEARD, `${id}.json`), 'utf8')).notes, sounding: new Map(B.scoreNotes.map((n) => [n.id, n.midi])) }); } return bench.get(id); };
const whyOf = ({ r, q }) => {
  const T = takeOf(r.id); const P = page(r); const sid = P.sids[r.id][P.heads[q[0]].k]; const midi = T.sounding.get(sid); const at = T.by.get(sid) ?? []; const W = r.set === 'bach-violin' ? 0.13 : 0.08;
  const near = at.some((t) => T.heard.some((n) => Math.abs(n.start - t) <= W && n.midi === midi)); if (near) return 'heard on time, right pitch (the aligner or the press rule lost it)';
  if (at.some((t) => T.heard.some((n) => Math.abs(n.start - t) <= W && (n.midi - midi) % 12 === 0))) return 'heard on time, an octave out';
  if (at.some((t) => T.heard.some((n) => Math.abs(n.start - t) <= W))) return 'something heard on time, another pitch';
  if (at.some((t) => T.heard.some((n) => n.midi === midi && n.start < t - W && n.end > t + 0.05))) return 'no new note heard: the same pitch rings on (repeated note run together)';
  if (at.some((t) => T.heard.some((n) => n.midi === midi && Math.abs(n.start - t) <= 0.5))) return 'right pitch heard, its start more than 80 ms (Bach 130) away';
  return 'not heard near its time';
};
const pressed = ({ r, q }) => r.placed && q[3] !== null; const missed = lost.filter((x) => ['near miss', 'aligned elsewhere'].includes(x.q[4]));
say('near miss + aligned elsewhere: what the app had heard there', whyOf, missed, all.filter(pressed), whyOf);
const same = ({ r, q }) => { const H = page(r).heads; const h = H[q[0]]; const p = H.find((x) => x.ev === h.ev - 1); return p && p.midi === h.midi ? 'same pitch as the note before' : 'pitch changes'; };
say('any press lost, repeated notes', same, missed, all.filter(pressed), same); const low = ({ r, q }) => { const m = q[5] - (page(r).partShift ?? 0); const b = m < 48 ? 'below C3' : m < 60 ? 'C3 to B3' : m < 72 ? 'C4 to B4' : m < 84 ? 'C5 to B5' : 'C6 and up'; return `${r.family}: ${b}`; }; say('any press lost, by how low it is (printed pitch)', low, missed, all.filter(pressed), low);
say('any press lost, sounded or estimated', ({ q }) => (q[12] ? 'estimated start' : 'start taken from a heard note'), missed, all.filter(pressed), ({ q }) => (q[12] ? 'estimated start' : 'start taken from a heard note'));
console.log('\n### extra heads, page by page\n| extra heads per printed head | pages | refused | printed heads | lost % | pitch right % of found |\n|---|---|---|---|---|---|');
const extra = (r) => r.phantoms / r.heads; const bins = [[-1, 0.02], [0.02, 0.05], [0.05, 0.1], [0.1, 0.25], [0.25, 0.5], [0.5, 99]];
for (const [a, b] of bins) { const x = rs.filter((r) => extra(r) > a && extra(r) <= b); const q = x.flatMap((r) => r.rows); console.log(`| ${a < 0 ? 0 : a} to ${b} | ${x.length} | ${x.filter((r) => !r.placed).length} | ${q.length} | ${pc(q.filter((y) => y[4] !== 'ok').length, q.length)} | ${pc(x.reduce((t, r) => t + r.pitchOk, 0), x.reduce((t, r) => t + r.found, 0))} |`); }
{ const g = new Map(); for (const r of rs) { const k = `${r.eng} / ${r.cond}`; const e = g.get(k) ?? g.set(k, [0, 0]).get(k); e[0] += r.phantoms; e[1] += r.heads; } console.log(`by engraver and page: ${[...g].map(([k, [a, b]]) => `${k} ${pc(a, b)} %`).join('; ')}`); }
console.log(`worst: ${[...rs].sort((a, b) => extra(b) - extra(a)).slice(0, 8).map((r) => `${r.id} ${r.eng} ${r.cond} (${r.phantoms} on ${r.heads})`).join(', ')}`);
console.log(`\n### refused pages`); for (const r of rs.filter((x) => !x.placed)) console.log(`- ${r.id} ${r.eng} ${r.cond}: ${r.why}; heads ${r.heads} found ${r.found} pitch ${r.pitchOk} played ${r.played} bits ${r.bits?.toFixed?.(1) ?? r.bits} need ${r.need?.toFixed?.(1) ?? r.need}; ${r.readNotes?.join('; ') ?? ''}`);
