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

// NOTE-CENTS (the display's function, rec.nc from the bench) on the same notes: its +- recomputed with the module's
// NOTE_CENTS_UNCERTAINTY (or --uncert <json>). DETECTED = the shifted copy is judged (+- <= 5) and its change is within 5 c
// of the true 25 c shift, as a share of ALL matched notes (today: its wave-3 gate on the unshifted take, shift error <= 5).
const { sigmaOf, NOTE_CENTS_UNCERTAINTY } = await import('../src/analysis/note-pitch.js');
const U = argv.includes('--uncert') ? { ...NOTE_CENTS_UNCERTAINTY, ...JSON.parse(argv[argv.indexOf('--uncert') + 1]) } : NOTE_CENTS_UNCERTAINTY;
let curRow = null; // the +-'s periods term counts min(span periods, heard periods), as noteCents does (periods are the same on a resampled copy)
const pm = (x, r = curRow) => U.cal * sigmaOf({ mad: x.mad, nIndep: x.ni, edge: x.edge, periods: Number.isFinite(r?.heardMs) ? Math.min(x.per, (r.heardMs / 1000) * hz(r.midi)) : x.per, disagree: x.disagree }, U);
const ncRows = rows; // a note with no reading counts as not judged
if (ncRows.some((r) => r.nc)) {
  console.log(`\nNOTE-CENTS (display function) shift check, +- model ${JSON.stringify(U)}`);
  console.log(`${'group / heard periods'.padEnd(30)}${'n'.padStart(6)}   all|p90|  judged%  judged|p90|  in+-%   DETECTED%   today: gate%  detected%   UNION det%`);
  const nline = (k, rs) => {
    const e = rs.flatMap((r) => Object.entries(r.nc?.shift ?? {}).map(([k2, s]) => s.c - r.nc.c - Number(k2)));
    const pairs = rs.flatMap((r) => Object.entries(r.nc?.shift ?? {}).map(([k2, s]) => ({ r, err: s.c - r.nc.c - Number(k2), pm: pm(s, r), pm0: pm(r.nc, r) })));
    const nPairs = 2 * rs.length; // both shifts, every note (a missing reading counts as not detected)
    const judged = pairs.filter((p) => p.pm <= 5);
    const inside = judged.filter((p) => Math.abs(p.err) <= Math.hypot(p.pm, p.pm0)).length;
    const det = judged.filter((p) => Math.abs(p.err) <= 5).length;
    // UNION: today's gate notes keep today's shift error; notes today refuses for length alone use note-cents (judged + within 5)
    const udet = rs.filter((r) => r.gate).flatMap((r) => Object.values(r.shiftToday ?? {})).filter((x) => Math.abs(x) <= 5).length
      + pairs.filter((p) => !p.r.gate && p.r.gateNoFloor && p.pm <= 5 && Math.abs(p.err) <= 5).length;
    const tg = rs.filter((r) => r.gate); const tdet = tg.flatMap((r) => Object.values(r.shiftToday ?? {})).filter((x) => Math.abs(x) <= 5).length;
    console.log(`${k.padEnd(30)}${String(rs.length).padStart(6)}${f1(q(e.map(Math.abs), 0.9), 10)}${f1((100 * judged.length) / nPairs, 9)}${f1(q(judged.map((p) => Math.abs(p.err)), 0.9), 13)}${f1(judged.length ? (100 * inside) / judged.length : NaN, 7)}${f1((100 * det) / nPairs, 12)}${f1((100 * tg.length) / rs.length, 15)}${f1((100 * tdet) / nPairs, 11)}${f1((100 * udet) / nPairs, 11)}`);
  };
  for (const g of [...new Set(ncRows.map((r) => r.group))].sort()) {
    const rg = ncRows.filter((r) => r.group === g);
    for (const [a, b] of PB) { const rs = rg.filter((r) => { const p = (r.heardMs / 1000) * hz(r.midi); return p >= a && p < b; }); if (rs.length) nline(`${g} ${a}-${b > 1e8 ? '' : b}`, rs); }
    nline(`${g} ALL`, rg);
  }
  nline('ALL', ncRows);
}
