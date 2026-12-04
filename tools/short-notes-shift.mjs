// The SHIFT check of tools/short-notes-bench.mjs --shift (relative, no truth needed): the recording resampled by +25 and
// -25 c, the same note measured again; error = reported change - 25. It sees noise and instability, not a bias that is the
// same in both runs. Today's error comes from the cents-bench rows (the whole app path heard again, so its span moves too).
//   node tools/short-notes-shift.mjs <shift.json> [--gate]
import { readFileSync } from 'node:fs';
const argv = process.argv.slice(2); const span = argv.includes('--span') ? argv[argv.indexOf('--span') + 1] : 'heard';
const d = JSON.parse(readFileSync(argv[0], 'utf8'));
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
const q = (v, p) => { const s = v.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return NaN; const at = p * (s.length - 1); const lo = Math.floor(at); return s[lo] + (s[Math.ceil(at)] - s[lo]) * (at - lo); };
const f1 = (x, w = 6) => (Number.isFinite(x) ? x.toFixed(1) : '-').padStart(w);
const methods = [...new Set(d.items.flatMap((i) => i.rows.flatMap((r) => Object.entries(r.m[span] ?? {}).filter(([, v]) => v?.shift).map(([k]) => k))))];
const rows = d.items.flatMap((i) => i.rows.map((r) => ({ ...r, group: `${i.id.startsWith('mn-') || r.set === 'mn-plain' ? r.inst : r.set}` }))).filter((r) => r.verdict === 'match');
const errs = (r, m) => (m === 'today' ? Object.values(r.shiftToday ?? {}) : Object.values(r.m[span]?.[m]?.shift ?? {}));
const PB = [[0, 10], [10, 20], [20, 30], [30, 50], [50, 80], [80, 1e9]];
const all = ['today', ...methods];
console.log(`SHIFT CHECK (+-25 c) span ${span}, verdict match, |p90| of (change - shift) and share within 5 c; ${argv[0]}`);
console.log(`${'group / heard periods'.padEnd(30)}${'n'.padStart(6)}${all.map((m) => m.padStart(16)).join('')}`);
const line = (k, rs) => console.log(`${k.padEnd(30)}${String(rs.length).padStart(6)}${all.map((m) => { const e = rs.flatMap((r) => errs(r, m)).map(Math.abs); return `${f1(q(e, 0.9), 8)}${f1(e.length ? (100 * e.filter((x) => x <= 5).length) / e.length : NaN, 8)}`; }).join('')}`);
for (const g of [...new Set(rows.map((r) => r.group))].sort()) {
  const rg = rows.filter((r) => r.group === g);
  for (const [a, b] of PB) { const rs = rg.filter((r) => { const p = (r.heardMs / 1000) * hz(r.midi); return p >= a && p < b; }); if (rs.length) line(`${g} ${a}-${b > 1e8 ? '' : b}`, rs); }
  line(`${g} ALL`, rg);
}
