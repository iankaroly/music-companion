// Tables from tools/tuning-wire-bench.mjs records: per route and choice, coloured share of the score notes, |p90| of the coloured
// notes' cents against the truth, share inside their own +- (a second opinion: |cents - truth| <= its +-; a note today judges: <= 5 c),
// and colours the truth contradicts (a sharp drawn flat or the reverse). By instrument and by heard periods; the half of the urmp
// pieces the +- and the widening were NOT fitted on ("unseen" = odd pieces); disputed truths (tools/cents-truth-check.mjs) out or in.
//   node tools/tuning-wire-report.mjs recs.json [--truth-check truthcheck.json] [--half odd|even|all] [--disputes out|in] [--route old]
import { readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const value = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const recs = JSON.parse(readFileSync(argv[0], 'utf8')).records;
const check = value('truth-check') ? new Map(JSON.parse(readFileSync(value('truth-check'), 'utf8')).notes.map((n) => [`${n.item}|${n.id}`, n.verdict])) : new Map();
const HALF = value('half', 'odd'); const DISPUTES = value('disputes', 'out'); const ROUTES = value('route') ? [value('route')] : ['old', 'jumps+a'];
const piece = (r) => Number(r.item.split('-')[1]);
const COLOURED = new Set(['good', 'sharp', 'flat']);
const hue = (c) => (Math.abs(c) < 8 ? 'good' : c > 0 ? 'sharp' : 'flat');
const p90 = (a) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); const at = 0.9 * (s.length - 1); const lo = Math.floor(at); return s[lo] + (s[Math.ceil(at)] - s[lo]) * (at - lo); };
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');
const rows = recs.filter((r) => (HALF === 'all' || (HALF === 'odd' ? piece(r) % 2 === 1 : piece(r) % 2 === 0))
  && !(DISPUTES === 'out' && check.get(`${r.item}|${r.id}`) === 'disputed'));
const BINS = [['unheard', (h) => h === null], ['<33', (h) => h !== null && h < 33], ['33-50', (h) => h >= 33 && h < 50], ['50-80', (h) => h >= 50 && h < 80], ['80+', (h) => h >= 80]];
const CHOICES = ['today', 'a2', 'cents', 'cents+a2'];

function cell(rs, choice) {
  let n = 0; let col = 0; let ww = 0; let ins = 0; let viaCents = 0; const errs = [];
  for (const r of rs) {
    n += 1; const v = r.v[choice];
    if (!COLOURED.has(v.k)) continue;
    col += 1; const e = Math.abs(v.c - r.truth); errs.push(e);
    if (v.src === 'note-cents') viaCents += 1;
    if (e <= (v.src === 'note-cents' ? v.pm : 5)) ins += 1;
    if (v.k !== hue(r.truth) && v.k !== 'good' && hue(r.truth) !== 'good') ww += 1;
  }
  return { n, col, share: n ? (100 * col) / n : NaN, p90: p90(errs), inside: col ? (100 * ins) / col : NaN, ww, viaCents };
}
const fmt = (c) => `${f1(c.share).padStart(5)} / ${f1(c.p90).padStart(5)} / ${f1(c.inside).padStart(5)} / ${String(c.ww).padStart(3)}`;

console.log(`urmp DESIGN, score notes played once with a truth. half: ${HALF} (odd = unseen by the fits), disputed truths: ${DISPUTES}`);
console.log('cell = coloured % of notes / |p90| of coloured vs truth / inside own +- % / wrong-way colours (count)\n');
for (const route of ROUTES) {
  const base = rows.filter((r) => r.route === route);
  console.log(`== click route ${route}: ${base.length} notes`);
  console.log(`${'group'.padEnd(12)}${'n'.padStart(6)}  ${CHOICES.map((c) => c.padEnd(30)).join('')}`);
  const line = (name, rs) => console.log(`${name.padEnd(12)}${String(rs.length).padStart(6)}  ${CHOICES.map((c) => fmt(cell(rs, c)).padEnd(30)).join('')}`);
  line('ALL', base);
  for (const inst of ['cello', 'viola', 'violin', 'horn', 'tuba', 'trombone', 'trumpet', 'flute', 'clarinet', 'saxophone', 'oboe', 'bassoon']) line(inst, base.filter((r) => r.inst === inst));
  console.log('-- by heard periods of the printed pitch (the sound the choice judged; today\'s for the bins)');
  for (const [name, test] of BINS) line(name, base.filter((r) => test(r.v.today.hp)));
  const c = cell(base, 'cents+a2'); const c2 = cell(base, 'cents');
  console.log(`-- coloured through the second opinion: cents ${c2.viaCents}, cents+a2 ${c.viaCents}; inside own +- of those only: ${f1(100 * base.reduce((s, r) => s + (r.v['cents+a2'].src === 'note-cents' && Math.abs(r.v['cents+a2'].c - r.truth) <= r.v['cents+a2'].pm ? 1 : 0), 0) / Math.max(1, c.viaCents))}%\n`);
}
