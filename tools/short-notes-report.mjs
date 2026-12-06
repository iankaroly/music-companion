// The tables of tools/short-notes-bench.mjs from its saved rows (nothing is heard again).
//   node tools/short-notes-report.mjs <rows.json>[,<more.json>] [--span heard|label] [--methods a,b] [--all] [--uncert <json>]
// Rows: urmp notes played once with a non-suspect label and an F0 truth; `--all` keeps every paired verdict (default: match).
// err = method's cents against the printed note - the F0 truth's (median of the hand-corrected track over the label span).
import { readFileSync } from 'node:fs';
import { sigmaOf, UNCERTAINTY, NOTE_CENTS_UNCERTAINTY } from '../src/analysis/note-pitch.js';

const argv = process.argv.slice(2); const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const files = argv[0].split(',');
const data = files.map((f) => JSON.parse(readFileSync(f, 'utf8')));
const span = arg('span', 'heard');
const allMethods = data[0].methods;
const methods = ['today', ...(arg('methods') ? arg('methods').split(',') : allMethods)];
const U = arg('uncert') ? { ...UNCERTAINTY, ...JSON.parse(arg('uncert')) } : null;
const items = data.flatMap((d) => d.items);
let rows = items.flatMap((i) => i.rows).filter((r) => Number.isFinite(r.truth));
if (!argv.includes('--all')) rows = rows.filter((r) => r.verdict === 'match');
// DISPUTED TRUTH: the partials of the note's own label span (middle 60%), 3 or more agreeing within 3 c, are more than
// 10 c from the urmp F0 truth (older rows: the period and partial readings agree and both are 10 c off). The track is then
// the likelier one to be wrong
// (viola open C in urmp-44-4-va reads -19 c in the truth on 1 s notes and +3 c on others; an open string cannot move).
// --truth-check <file> (tools/cents-truth-check.mjs): rule v2 instead, SwiftF0 + our label-span reading against the urmp truth
const TC = arg('truth-check') ? new Map(JSON.parse(readFileSync(arg('truth-check'), 'utf8')).notes.map((n) => [`${n.item}|${n.id}`, n.verdict])) : null;
export const disputed = (r) => {
  if (TC) return TC.get(`${r.item}|${r.id}`) === 'disputed';
  // rows with a partial check (tools/short-notes-bench.mjs): 3+ partials agreeing within 3 c, more than 10 c from the truth
  if (r.partials !== undefined) return !!r.partials && r.partials.n >= 3 && r.partials.spread <= 3 && Math.abs(r.partials.c - r.truth) > 10;
  const P = r.m.label?.['per:heard']?.c; const H = r.m.label?.['harm:heard']?.c; return Number.isFinite(P) && Number.isFinite(H) && Math.abs(P - H) <= 3 && Math.abs(P - r.truth) > 10 && Math.abs(H - r.truth) > 10;
};
const nAll = rows.length; const nDisp = rows.filter(disputed).length;
if (argv.includes('--undisputed')) rows = rows.filter((r) => !disputed(r));
if (argv.includes('--disputed')) rows = rows.filter(disputed);
// --half odd|even: the tables (not the fit) on one half of the urmp pieces only (odd = unseen by the +- fit)
const calRows = rows;
const halfArg = arg('half', null);
if (halfArg) rows = rows.filter((r) => Number(r.item.split('-')[1]) % 2 === (halfArg === 'odd' ? 1 : 0));
// today's gate refuses this note for its LENGTH alone (every other test of the gate passes): the notes the union measures again
const tooShort = (r) => !r.gate && !!r.gateNoFloor;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
// bins: periods of the printed pitch in the HEARD note (what the app knows) unless --bins label (the true note length)
const binsBy = arg('bins', span === 'label' ? 'label' : 'heard');
const periodsOf = (r) => ((binsBy === 'heard' ? r.heardMs : r.labelMs) / 1000) * hz(r.midi);
const q = (v, p) => { const s = v.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return NaN; const at = p * (s.length - 1); const lo = Math.floor(at); return s[lo] + (s[Math.ceil(at)] - s[lo]) * (at - lo); };
const f1 = (x, w = 6) => (Number.isFinite(x) ? x.toFixed(1) : '-').padStart(w);
// combo:<method>: the ioi reading of <method>, its +- widened by how far it is from the same method on the heard span and
// from the engine's own reading (today), when those exist
const res = (r, m) => {
  if (m === 'today') return { c: r.today, pm: r.gate ? 0 : Infinity };
  if (m.startsWith('combo:')) {
    // --combo-from-nc: the display function's own record (rec.nc, e.g. a run with --nc-opts) instead of rebuilding it
    if (argv.includes('--combo-from-nc')) return r.nc ?? null;
    const k = m.slice(6); const x = r.m.ioi?.[k] ?? r.m.heard?.[k]; if (!x) return null;
    const o = [r.m.heard?.[k]?.c, Number.isFinite(r.today) && Math.abs(r.today - x.c) < 100 ? r.today : null].filter(Number.isFinite);
    return { ...x, disagree: o.length ? Math.max(...o.map((v) => Math.abs(v - x.c))) : 0 };
  }
  return r.m[span]?.[m] ?? null;
};
// --measured: the +-'s periods term counts the periods the track actually measured (span of its kept frames), not the span
// --heard-periods: the periods term counts min(span periods, the HEARD note's periods): a note the segmenter heard short is
// trusted less even when its sound runs on to the next onset (what noteCents does since session 3)
const perOf = (x, r) => (argv.includes('--measured') && Number.isFinite(x.ms) ? (x.ms / 1000) * hz(r.midi) : argv.includes('--heard-periods') && Number.isFinite(r.heardMs) ? Math.min(x.per, (r.heardMs / 1000) * hz(r.midi)) : x.per);
// --xfit '{"even":<model fitted on even pieces>,"odd":<fitted on odd>}': CROSS-FITTED +- for the new reading: a note from an odd
// piece is judged by the model fitted on the even pieces and the other way round (no note is judged by a fit that saw it)
const XF = arg('xfit') ? JSON.parse(arg('xfit')) : null;
const pmOf = (r, m) => { if (XF && m.startsWith('combo:')) { const x = res(r, m); if (!x) return Infinity; const u = { cal: 1.645, ...(Number(r.item.split('-')[1]) % 2 ? XF.even : XF.odd) }; return u.cal * sigmaOf({ mad: x.mad, nIndep: x.ni, edge: x.edge, periods: perOf(x, r), disagree: x.disagree }, u); }
  return pmOf0(r, m); };
const pmOf0 = (r, m) => { const x = res(r, m); if (!x) return Infinity; if (m === 'today') return x.pm; if (!U && !m.startsWith('combo:')) return x.pm; const UU = U ?? (m.startsWith('combo:') ? NOTE_CENTS_UNCERTAINTY : UNCERTAINTY); return UU.cal * sigmaOf({ mad: x.mad, nIndep: x.ni, edge: x.edge, periods: perOf(x, r), disagree: x.disagree }, UU); };
const errOf = (r, m) => { const x = res(r, m); return x && Number.isFinite(x.c) ? x.c - r.truth : NaN; };
export const cell = (rs, m) => { const e = rs.map((r) => errOf(r, m)); const ok = e.filter(Number.isFinite); const a = ok.map(Math.abs); return { n: ok.length, miss: rs.length - ok.length, med: q(ok, 0.5), amed: q(a, 0.5), p90: q(a, 0.9), w5: ok.length ? (100 * a.filter((x) => x <= 5).length) / ok.length : NaN }; };
const head = (k) => console.log(`${k.padEnd(22)}${'n'.padStart(6)} ${methods.map((m) => m.slice(0, 17).padStart(18)).join('')}\n${''.padEnd(29)}${methods.map(() => '  |med| |p90| <=5%').join('')}`);
const line = (k, rs) => console.log(`${String(k).padEnd(22)}${String(rs.length).padStart(6)} ${methods.map((m) => { const c = cell(rs, m); return `${f1(c.amed)}${f1(c.p90)}${f1(c.w5)}`; }).join('')}`);
const group = (title, keyOf, order) => {
  console.log(`\n${title}`); head('');
  const m = new Map(); for (const r of rows) { const k = keyOf(r); if (k == null) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  for (const k of order ?? [...m.keys()].sort()) if (m.has(k)) line(k, m.get(k));
  line('ALL', rows);
};
const PB = [[0, 5, '<5'], [5, 10, '5-10'], [10, 20, '10-20'], [20, 30, '20-30'], [30, 50, '30-50'], [50, 80, '50-80'], [80, 1e9, '80+']];
const pbin = (r) => PB.find(([a, b]) => periodsOf(r) >= a && periodsOf(r) < b)?.[2] ?? null;
const reg = (r) => (r.midi < 48 ? 'a <C3' : r.midi < 60 ? 'b C3-B3' : r.midi < 72 ? 'c C4-B4' : r.midi < 84 ? 'd C5-B5' : 'e >=C6');
console.log(`span: ${span}   rows: ${rows.length} (${argv.includes('--all') ? 'every paired verdict' : 'verdict match'})   files: ${files.join(', ')}`);
console.log(`disputed truth: ${nDisp} of ${nAll} (${f1((100 * nDisp) / nAll)}%) ${argv.includes('--undisputed') ? 'LEFT OUT' : argv.includes('--disputed') ? 'ONLY THESE' : 'kept'}`);
console.log(`today = the app's cents for the heard note paired with the score note (notes.js closeCurrent, the engine's frames)`);
group(`1. BY PERIODS of the printed pitch in the ${binsBy} length`, pbin, PB.map((b) => b[2]));
group('2. BY INSTRUMENT', (r) => r.inst);
group('2b. BY INSTRUMENT, notes under 50 periods', (r) => (periodsOf(r) < 50 ? r.inst : null));
group('3. BY REGISTER (printed)', reg);
group('3b. BY REGISTER, notes under 50 periods', (r) => (periodsOf(r) < 50 ? reg(r) : null));

// 4. what each method can JUDGE: its own +- (90%) <= L. today: its gate (match, >= max(100 ms, 50 periods), alone, IQR<40, fits written)
console.log('\n4. JUDGEABLE: notes whose own uncertainty says +-L or better (today: the wave-3 gate), share of all rows, and the error on them');
console.log(`${'method'.padEnd(22)}${[3, 5, 8].map((L) => `   +-${L}: kept%  |p90| in+-%`).join('')}`);
for (const m of methods) {
  const parts = [3, 5, 8].map((L) => { const k = rows.filter((r) => pmOf(r, m) <= L); const c = cell(k, m); const inside = k.filter((r) => Math.abs(errOf(r, m)) <= (m === 'today' ? L : pmOf(r, m))).length; return `${f1((100 * k.length) / rows.length, 12)}${f1(c.p90)}${f1(k.length ? (100 * inside) / k.length : NaN)}`; });
  console.log(`${m.padEnd(22)}${parts.join('')}`);
}
// 4b. the same at +-5, by periods
console.log(`\n4b. JUDGEABLE AT +-5 by periods of the printed pitch in the ${binsBy} length: kept% / |p90| of the kept / n kept`);
console.log(`${'periods'.padEnd(10)}${'n'.padStart(6)}${methods.map((m) => m.slice(0, 20).padStart(22)).join('')}`);
for (const [a, b, k] of PB) {
  const rs = rows.filter((r) => periodsOf(r) >= a && periodsOf(r) < b); if (!rs.length) continue;
  console.log(`${k.padEnd(10)}${String(rs.length).padStart(6)}${methods.map((m) => { const kk = rs.filter((r) => pmOf(r, m) <= 5); return `${f1((100 * kk.length) / rs.length, 8)}${f1(cell(kk, m).p90, 7)}${String(kk.length).padStart(7)}`; }).join('')}`);
}
for (const inst of [...new Set(rows.map((r) => r.inst))].sort()) {
  const rs = rows.filter((r) => r.inst === inst);
  console.log(`${inst.slice(0, 9).padEnd(10)}${String(rs.length).padStart(6)}${methods.map((m) => { const kk = rs.filter((r) => pmOf(r, m) <= 5); return `${f1((100 * kk.length) / rs.length, 8)}${f1(cell(kk, m).p90, 7)}${String(kk.length).padStart(7)}`; }).join('')}`);
}
// 5. calibration: by the method's own +-, how often the truth is inside it (target 90)
console.log('\n5. CALIBRATION: share of notes with |err| <= own +- (target 90%), by the +- it gave');
const CB = [[0, 2], [2, 3], [3, 4], [4, 5], [5, 8], [8, 15], [15, 1e9]];
console.log(`${'method'.padEnd(22)}${CB.map(([a, b]) => `${a}-${b > 1e8 ? '' : b}`.padStart(14)).join('')}`);
for (const m of methods.filter((x) => x !== 'today')) {
  console.log(`${m.padEnd(22)}${CB.map(([a, b]) => { const k = rows.filter((r) => pmOf(r, m) >= a && pmOf(r, m) < b && Number.isFinite(errOf(r, m))); const inside = k.filter((r) => Math.abs(errOf(r, m)) <= pmOf(r, m)).length; return `${String(k.length).padStart(6)} ${f1(k.length ? (100 * inside) / k.length : NaN, 6)} `; }).join('')}`);
}
// 6. label check
console.log(`\n(rows ${rows.length}; disputed truth ${argv.includes('--undisputed') ? 'left out' : 'kept'})`);
console.log('\n6. LABEL CHECK: the truth (median over the label span) against the same track over the middle half only');
for (const [a, b, k] of PB) {
  const rs = rows.filter((r) => { const p = (r.labelMs / 1000) * hz(r.midi); return p >= a && p < b && Number.isFinite(r.truthMid); });
  const d = rs.map((r) => Math.abs(r.truthMid - r.truth)); const iq = rs.map((r) => r.truthIqr);
  console.log(`${k.padEnd(8)} n ${String(rs.length).padStart(5)}   |mid - all| median ${f1(q(d, 0.5))} p90 ${f1(q(d, 0.9))}   truth IQR median ${f1(q(iq, 0.5))}   F0 frames median ${f1(q(rs.map((r) => r.truthN), 0.5))}`);
}
// 7. cpu
console.log('\n7. CPU ms per note per method (one span; this machine, under whatever load the run had)');
for (const m of allMethods) { const t = items.reduce((s, i) => s + (i.cpu?.[m] ?? 0), 0); const n = items.reduce((s, i) => s + 2 * (i.calls ?? 0), 0); console.log(`${m.padEnd(22)}${f1(t / Math.max(1, n), 8)}`); }

// 8. --calibrate <method>: fit the +- model (floor, noise, edge, short, agree) on the urmp pieces with an EVEN piece number,
// check it on the ODD ones (pieces are the split unit: no piece is on both sides). Target: 90% inside, in every +- band.
// --fit-on tooshort: fit and check only on the notes the union hands to the new reading (today's gate refuses them for
// length alone). Runs on calRows (every half, whatever --half says).
const calM = arg('calibrate');
const piece = (r) => Number(r.item.split('-')[1]);
if (calM) {
  const pool = calRows.filter((r) => res(r, calM) && (arg('fit-on') !== 'tooshort' || tooShort(r)));
  const BANDS = [[0, 3], [3, 5], [5, 8], [8, 15], [15, 1e9]];
  // everything the loss needs, once per row
  const prep = (rs) => rs.map((r) => { const x = res(r, calM); return { x, per: perOf(x, r), err: Math.abs(errOf(r, calM)), bin: PB.findIndex(([a, b]) => periodsOf(r) >= a && periodsOf(r) < b) }; });
  const fitPar = arg('fold', 'even') === 'odd' ? 1 : 0; // --fold odd: fit on the odd pieces, check on the even ones
  const fitP = prep(pool.filter((r) => piece(r) % 2 === fitPar)); const checkP = prep(pool.filter((r) => piece(r) % 2 !== fitPar));
  const cover = (P, u) => {
    const pm = P.map((p) => u.cal * sigmaOf({ mad: p.x.mad, nIndep: p.x.ni, edge: p.x.edge, periods: p.per, disagree: p.x.disagree }, u));
    const inside = P.map((p, i) => p.err <= pm[i]);
    const bands = BANDS.map(([a, b]) => { let n = 0; let k = 0; for (let i = 0; i < P.length; i++) if (pm[i] >= a && pm[i] < b) { n++; if (inside[i]) k++; } return { n, cov: n ? (100 * k) / n : NaN }; });
    const j5 = []; for (let i = 0; i < P.length; i++) if (pm[i] <= 5) j5.push(i);
    const binCov = PB.map((_, k) => { const sub = j5.filter((i) => P[i].bin === k); return { n: sub.length, cov: sub.length ? (100 * sub.filter((i) => inside[i]).length) / sub.length : NaN }; });
    return { all: (100 * inside.filter(Boolean).length) / P.length, bands, binCov, kept5: (100 * j5.length) / P.length, p90at5: q(j5.map((i) => P[i].err), 0.9), cov5: j5.length ? (100 * j5.filter((i) => inside[i]).length) / j5.length : NaN };
  };
  // the loss: every +- band and every periods bin's +-<=5 group should hold 90% (groups with 40+ notes); a little credit for
  // judging more notes at +-5
  const lossOf = (P, u) => {
    const c = cover(P, u);
    let loss = c.bands.reduce((s, b) => s + (b.n >= 40 ? (b.n / P.length) * Math.max(0, 90 - b.cov) ** 2 : 0), 0) + 2 * Math.max(0, 90 - c.cov5) ** 2 - 0.05 * c.kept5;
    for (const b of c.binCov) if (b.n >= 40) loss += 0.5 * Math.max(0, 90 - b.cov) ** 2;
    return { loss, c };
  };
  let best = null;
  const agrees = calM.startsWith('combo:') ? [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3] : [0];
  for (const floor of [0.25, 0.5, 1, 1.5, 2]) for (const noise of [0.25, 0.5, 1, 1.5, 2, 3]) for (const edge of [0.25, 0.5, 1, 1.5, 2, 3]) for (const short of [0, 50, 100, 150, 200, 300]) for (const agree of agrees) {
    const u = { floor, noise, edge, short, agree, cal: 1.645 }; const { loss, c } = lossOf(fitP, u);
    if (!best || loss < best.loss) best = { loss, u, c };
  }
  const show = (k, c) => console.log(`${k.padEnd(8)} inside ${f1(c.all)}%  bands ${c.bands.map((b, i) => `${BANDS[i][0]}-${BANDS[i][1] > 1e8 ? '' : BANDS[i][1]}: ${b.n}/${f1(b.cov)}`).join('  ')}   +-<=5: kept ${f1(c.kept5)}% |p90| ${f1(c.p90at5)} inside ${f1(c.cov5)}%`);
  console.log(`\n8. CALIBRATION FIT for ${calM} (span ${span}${arg('fit-on') ? `, fit on ${arg('fit-on')}` : ''}${argv.includes('--measured') ? ', measured periods' : ''}): fitted on ${fitPar ? 'odd' : 'even'} pieces (n ${fitP.length}), checked on the others (n ${checkP.length})\n   model ${JSON.stringify(best.u)}`);
  show('fit', best.c); show('check', cover(checkP, best.u));
}

// 9. --context <method>: SUPPORT ONLY, never a reading on its own. The same printed pitch played by the same player nearby
// (within 40 score notes) and measured with +- <= 3: their median is a prior for this note, held loosely (tau c, the spread
// of one player's long notes at one pitch, measured below). Posterior = inverse-variance blend. Notes with no such
// neighbour keep their own reading.
const ctxM = arg('context');
if (ctxM) {
  const byItem = new Map(); for (const r of rows) { if (!byItem.has(r.item)) byItem.set(r.item, []); byItem.get(r.item).push(r); }
  const pmU = (r) => pmOf(r, ctxM);
  // tau: spread of good readings at one pitch in one item (MAD * 1.4826 of their deviation from that pitch's median)
  const devs = [];
  for (const rs of byItem.values()) { const g = new Map(); for (const r of rs) if (pmU(r) <= 3) { if (!g.has(r.midi)) g.set(r.midi, []); g.get(r.midi).push(res(r, ctxM).c); } for (const v of g.values()) if (v.length >= 3) { const m = q(v, 0.5); for (const c of v) devs.push(Math.abs(c - m)); } }
  const tau = Math.max(2, 1.4826 * q(devs, 0.5));
  const blended = new Map(); let used = 0;
  for (const rs of byItem.values()) for (const r of rs) {
    const x = res(r, ctxM); if (!x) continue;
    const nb = rs.filter((o) => o !== r && o.midi === r.midi && Math.abs((o.k ?? 0) - (r.k ?? 0)) <= 40 && pmU(o) <= 3).map((o) => res(o, ctxM).c);
    if (!nb.length) continue;
    const prior = q(nb, 0.5); const s2 = (pmU(r) / 1.645) ** 2; const t2 = tau * tau + (nb.length > 1 ? 0 : 4);
    blended.set(r, (x.c / s2 + prior / t2) / (1 / s2 + 1 / t2)); used++;
    if (argv.includes('--debug') && used < 6) console.log({ c: x.c, pm: pmU(r), prior, nb: nb.length, tau, truth: r.truth, b: blended.get(r) });
  }
  console.log(`\n9. CONTEXT PRIOR (support only) on ${ctxM}: tau ${tau.toFixed(1)} c; ${used} of ${rows.length} notes have a good neighbour at their pitch`);
  console.log(`${'periods'.padEnd(10)}${'n'.padStart(6)}  own |p90|  with prior |p90|  (only notes that have a neighbour)`);
  for (const [a, b, k] of PB) {
    const rs = rows.filter((r) => blended.has(r) && periodsOf(r) >= a && periodsOf(r) < b);
    console.log(`${k.padEnd(10)}${String(rs.length).padStart(6)}${f1(q(rs.map((r) => Math.abs(errOf(r, ctxM))), 0.9), 10)}${f1(q(rs.map((r) => Math.abs(blended.get(r) - r.truth)), 0.9), 18)}`);
  }
}

// 10. UNION (the lead's decision): today's verdict wherever today's gate judges the note; the new reading (combo:per:heard =
// noteCents) only where today's gate refuses the note for its length alone, and only when its own +- <= 5. Everything else
// stays grey. union-wide: the new reading wherever today's gate refuses a (non-chord) note, for any reason (its IQR and
// spill tests run on the engine's 93 ms frames, which on a short note hear the neighbours too). "inside" = |err| <= 5 for today's notes (today claims +-5), <= own +- for the new ones.
if (argv.includes('--union')) {
  const C = 'combo:per:heard';
  const pick = (r, m) => {
    if (m === 'today') return r.gate ? { c: r.today, pm: 5 } : null;
    if (m === C) { const p = pmOf(r, C); return p <= 5 ? { c: res(r, C).c, pm: p } : null; }
    if (r.gate) return { c: r.today, pm: 5, from: 'today' };
    if (m === 'union' ? tooShort(r) : !r.chord) { const p = pmOf(r, C); if (p <= 5) return { c: res(r, C).c, pm: p, from: 'new' }; }
    return null;
  };
  const U3 = ['today', C, 'union', 'union-wide'];
  const cellU = (rs, m) => { const k = rs.map((r) => [r, pick(r, m)]).filter(([, x]) => x); const e = k.map(([r, x]) => Math.abs(x.c - r.truth)); return `${f1((100 * k.length) / Math.max(1, rs.length), 7)}${f1(q(e, 0.9))}${f1(k.length ? (100 * k.filter(([r, x]) => Math.abs(x.c - r.truth) <= x.pm).length) / k.length : NaN)}`; };
  console.log(`\n10. UNION at +-5 (${halfArg ? `${halfArg} pieces` : 'all pieces'}; ${rows.length} rows): judged% / |p90| of judged / inside own +-%; today too-short notes: ${rows.filter(tooShort).length}`);
  console.log(`${'group'.padEnd(12)}${'n'.padStart(6)}${U3.map((m) => m.slice(0, 19).padStart(20)).join('')}   union from new`);
  const lineU = (k, rs) => console.log(`${String(k).padEnd(12)}${String(rs.length).padStart(6)}${U3.map((m) => cellU(rs, m)).join('')}${f1((100 * rs.filter((r) => pick(r, 'union')?.from === 'new').length) / Math.max(1, rs.length), 10)}`);
  for (const [a, b, k] of PB) { const rs = rows.filter((r) => periodsOf(r) >= a && periodsOf(r) < b); if (rs.length) lineU(k, rs); }
  for (const inst of [...new Set(rows.map((r) => r.inst))].sort()) lineU(inst, rows.filter((r) => r.inst === inst));
  lineU('ALL', rows);
}
