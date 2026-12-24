// THE PAIRING ALONE, ON EVERY DEV PAGE AND TAKE, FROM ANY WORKTREE: is the answer the same to the byte, and is a wrong long piece refused?
//   node tools/long/pairs.mjs --root <worktree> --out FILE.jsonl [--opts '{"long":true}'] [--kinds own,foreign,wrong,book] [--jobs 3] [--worker] [--missing DONE.jsonl]
//   node tools/long/pairs.mjs --compare OLD.jsonl NEW.jsonl      every answer under the old cap must have the same hash
// --worker: asked as ui/pair-soon.js asks its worker (the question copied across, the answer copied back). --missing: only what that file has not.
// own      every dev take on every reading of its own pages, and 2217-2222 on theirs (tools/gen/e2e.mjs caches; nothing is read or heard here)
// foreign  the 4,400 pairs of the harness's refusal check (<gen>/out/dev/refuse)
// wrong    OVER THE OLD CAP and not the piece: a Bach take against all the other dev movements bound together (three engravers, vector and
//          photo; other movements of its own work among them), the two 10-minute fugues against other pages, long takes of other movements on the fugue
// book     a Bach take against all dev movements bound together, its own among them: placed, and on its own pages?
import { spawn } from 'node:child_process'; import { createHash } from 'node:crypto'; import { appendFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'; import { performance } from 'node:perf_hooks';
import { dirname, join, resolve } from 'node:path'; import { fileURLToPath } from 'node:url';
const argv = process.argv; const flag = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const GEN = join(process.env.HOME, 'data/sync-bench/wave9/generalise'); const CACHE = join(GEN, 'data/cache');
const lines = (f) => readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); const CAP = 80e6;
if (argv.includes('--compare')) {
  const [a, b] = argv.slice(argv.indexOf('--compare') + 1).map((f) => new Map(lines(f).map((r) => [r.id, r]))); const n = { under: 0, same: 0, over: 0 }; const sum = [0, 0];
  for (const [id, r] of a) { const s = b.get(id); if (!s) { console.log('missing', id); continue; } if (r.cells > CAP) { n.over++; continue; } n.under++; sum[0] += r.ms; sum[1] += s.ms; if (r.hash === s.hash) n.same++; else console.log('DIFFERS', id); }
  console.log(`under the old cap ${n.under}, the same to the byte ${n.same}, different ${n.under - n.same}; over the cap ${n.over}. pairing time under the cap ${(sum[0] / 1000).toFixed(0)} s -> ${(sum[1] / 1000).toFixed(0)} s`); process.exit(n.under === n.same ? 0 : 1);
}
const ROOT = resolve(flag('root', join(dirname(fileURLToPath(import.meta.url)), '../..'))); const OUT = flag('out'); const KINDS = flag('kinds', 'own,foreign,wrong,book').split(','); const JOBS = Number(flag('jobs', 3)); const part = flag('part');
if (part === undefined) {
  rmSync(OUT, { force: true });
  const codes = await Promise.all(Array.from({ length: JOBS }, (_, k) => new Promise((ok) => { spawn(process.execPath, [...argv.slice(1), '--part', String(k)], { stdio: 'inherit' }).on('exit', ok); }))); if (codes.some(Boolean)) process.exit(1);
  const R = lines(OUT); const say = (name, list) => { const over = list.filter((r) => r.cells > CAP); console.log(`${name}: ${list.length} pairs, placed ${list.filter((r) => r.placed).length}; over the old cap ${over.length}, placed ${over.filter((r) => r.placed).length}`); };
  for (const k of KINDS) say(k, R.filter((r) => r.kind === k));
  const wrong = R.filter((r) => r.kind === 'wrong' && r.cells > CAP); if (wrong.length) { console.log(`wrong, over the cap: same work bound in ${wrong.filter((r) => r.sameWork).length}; the nearest to being believed:`); for (const r of wrong.sort((a, b) => b.bits / b.need - a.bits / a.need).slice(0, 5)) console.log(`   ${r.id}: ${r.bits?.toFixed(0)} bits of ${r.need?.toFixed(0)}`); }
  const book = R.filter((r) => r.kind === 'book' && r.placed); if (book.length) console.log(`book: marks on the take's own pages, least ${Math.min(...book.map((r) => r.home)).toFixed(3)}, mean ${(book.reduce((a, r) => a + r.home, 0) / book.length).toFixed(3)}`);
  process.exit(0);
}
const src = (p) => import(`${ROOT}/src/${p}`); const { headsOf, pairNotes } = await src('ui/scan-view.js'); const { pairingOptions } = await src('analysis/aligner-option.js'); const OPTS = { ...pairingOptions(), ...JSON.parse(flag('opts', '{}')) };
const dirs = (p) => readdirSync(CACHE).filter((d) => d.startsWith(p)).map((d) => join(CACHE, d)); const cached = (p) => { const kept = new Map(); return (k) => { if (!kept.has(k)) { let got = null; for (const d of dirs(p)) try { got = JSON.parse(readFileSync(join(d, `${k}.json`), 'utf8')); break; } catch { /* the other cache */ } if (!got) throw new Error(`no ${p}${k}`); kept.set(k, got); } return kept.get(k); }; };
const reading = cached('read-'); const hearing = cached('heard-'); const takeOf = (id) => hearing(id).notes.filter((n) => Number.isFinite(n.midi));
const pagesOf = (keys) => { let at = 0; return keys.flatMap((k) => { const { layout } = reading(k); const hs = headsOf(layout).map((h) => ({ ...h, page: h.page + at, from: k })); at += layout.length; return hs; }); };
const items = JSON.parse(readFileSync(join(GEN, 'data/items.json'), 'utf8')).items; const { works } = JSON.parse(readFileSync(join(GEN, 'data/split.json'), 'utf8')); const dev = items.filter((it) => works[it.work] === 'dev'); // the check half is the lead's
const E = ['verovio', 'mscore', 'lilypond']; const C4 = ['vector', 'raster', 'photo-soft', 'photo']; const todo = [];
if (KINDS.includes('own')) {
  for (const it of dev) for (const e of Object.keys(it.engravings)) for (const c of e === 'mscore-part' ? ['vector', 'photo'] : C4) todo.push({ kind: 'own', take: [it.id], pages: [`${it.score}-${e}-${c}`] });
  for (const r of ['2217', '2218', '2219', '2220', '2221', '2222']) for (const c of C4) todo.push({ kind: 'own', take: [r], pages: [`${r}-${c}`] });
}
if (KINDS.includes('foreign')) for (const f of readdirSync(join(GEN, 'out/dev/refuse')).sort()) for (const r of JSON.parse(readFileSync(join(GEN, 'out/dev/refuse', f), 'utf8'))) todo.push({ kind: 'foreign', take: [r.take], pages: [r.page] });
const bach = dev.filter((it) => it.set === 'bach-violin'); const movs = [...new Set(bach.map((it) => it.score))].sort(); const opus = (s) => s.split('_')[0]; const isFugue = (it) => /1005_mov2/.test(it.score);
for (const kind of ['wrong', 'book']) if (KINDS.includes(kind)) for (const it of bach) for (const e of kind === 'wrong' ? E : ['mscore']) for (const c of ['vector', 'photo']) todo.push({ kind, take: [it.id], pages: movs.filter((m) => kind === 'book' || m !== it.score).map((m) => `${m}-${e}-${c}`), home: `${it.score}-${e}-${c}`, sameWork: movs.some((m) => m !== it.score && opus(m) === opus(it.score)) });
if (KINDS.includes('wrong')) {
  for (const it of bach.filter(isFugue)) for (const e of E) for (const c of C4) todo.push({ kind: 'wrong', take: [it.id], pages: [`bwv1003_mov2-${e}-${c}`] });
  const T = (m) => `bv-emil-telmanyi_${m}`; const long = [[T('bwv1005_mov4'), T('bwv1003_mov2')], [T('bwv1005_mov4'), T('bwv1006_mov1'), T('bwv1001_mov4')], [T('bwv1003_mov2'), T('bwv1002_mov4')]];
  for (const take of long) for (const e of E) for (const c of ['vector', 'photo']) todo.push({ kind: 'wrong', take, pages: [`bwv1005_mov2-${e}-${c}`], sameWork: take.some((t) => /1005/.test(t)) });
}
const ASK = argv.includes('--worker') ? { ...(await src('ui/pair-soon.js')), ...(await src('analysis/scan-match.js')) } : null;
const had = new Set(argv.includes('--missing') ? lines(flag('missing')).map((r) => r.id) : []);
for (const [k, q] of todo.entries()) {
  if (k % JOBS !== Number(part)) continue;
  let at = 0; const played = q.take.flatMap((t) => { const ns = takeOf(t); const from = at; at += Math.max(...ns.map((n) => n.end)) + 1; return from ? ns.map((n) => ({ ...n, start: n.start + from, end: n.end + from })) : ns; });
  const id = `${q.kind} ${q.take.join('+')} on ${q.pages.length > 1 ? `${q.pages.length} bound, ${q.pages[0].split('-').slice(1).join('-')}` : q.pages[0]}`; if (had.has(id)) continue;
  const heads = pagesOf(q.pages); const cells = heads.length * played.filter((n) => !n.chord).length * 6; if (q.kind === 'wrong' && cells <= CAP) continue;
  const t = performance.now(); const w = ASK && structuredClone(ASK.questionOf(heads, played, OPTS)); const p = pairNotes(heads, played, w ? { ...OPTS, found: structuredClone(ASK.matchTake(w.heads, w.played, w.options)) } : OPTS); const ms = Math.round(performance.now() - t);
  appendFileSync(OUT, `${JSON.stringify({ id, kind: q.kind, cells, ms, placed: !!p.placed, bits: p.bits ?? null, need: p.need ?? null, why: p.why ?? null, sameWork: !!q.sameWork, home: q.home && p.placed ? p.marks.filter((m) => m.from === q.home).length / p.marks.length : null, hash: createHash('sha256').update(JSON.stringify(p)).digest('hex') })}\n`);
}
