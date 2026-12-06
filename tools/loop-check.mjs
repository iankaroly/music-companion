// wave 4 loops: the practice-loop rule (scan-match.js judgeOnePass), per take, against the whole-take path.
// Builds the same cases as tools/scan-times-check.mjs (same splice of heard notes, same stretches, same loops, same foreign
// items) but WITHOUT audio: the pairings only see heard notes. Design split only (2217-2222).
//   node tools/loop-check.mjs --cond vector --own 2217 --reads DIR --foreign ITEMS --foreign-heard DIR --out F.json
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { headsOf, pairNotes } from '../src/ui/scan-view.js';
import { matchTake } from '../src/analysis/scan-match.js';

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const flag = (n, d) => (has(n) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const finite = Number.isFinite;
const SHEETS = join(homedir(), 'data/sheets');
const truth = JSON.parse(readFileSync(join(SHEETS, 'truth.json'), 'utf8'));
const recs = Object.keys(truth.recs).filter((r) => truth.recs[r].split === 'design');
const owns = flag('own').split(',');
for (const r of owns) if (truth.recs[r]?.split !== 'design') throw new Error(`${r} is not design`);
const READS = flag('reads');
const ONE = JSON.parse(flag('one', '{}')); // overrides of MATCH.onePass; loose values make every take report its statistics
const NONE = -999;

function splice(heard, pieces, gap = 0) {
  const notes = []; let at = 0;
  for (const { from, to } of pieces) {
    const shift = at - from;
    for (const h of heard) if (h.start >= from && h.start < to) notes.push({ ...h, start: h.start + shift, end: Math.min(h.end, to) + shift });
    at += (to - from) + gap; // seconds (the tool rounds to samples; differences < 1 sample)
  }
  return notes;
}
function match(truthHeads, placed, heads) {
  const pairs = [];
  truthHeads.forEach((h, ti) => {
    const [x, y, dx, dy] = placed[ti];
    heads.forEach((d, di) => { if (d.page !== h.p) return; const r = Math.hypot((d.x - x) / dx, (d.y - y) / dy); if (r <= 0.75) pairs.push([r, ti, di]); });
  });
  pairs.sort((a, b) => a[0] - b[0]);
  const t2d = new Map(); const d2t = new Map();
  for (const [, ti, di] of pairs) { if (t2d.has(ti) || d2t.has(di)) continue; t2d.set(ti, di); d2t.set(di, ti); }
  return { t2d };
}
function expected(truthHeads, t2d, maps) {
  const out = [];
  truthHeads.forEach((h, ti) => {
    if (!h.mine || !h.sure || !t2d.has(ti)) return;
    for (const o of h.occ) for (const m of maps) if (o.t >= m.from && o.t < m.to) out.push([t2d.get(ti), o.t - m.from + m.at, Math.min(o.next, m.to) - m.from + m.at]);
  });
  return out;
}
// assignment: [[noteIndex, headIndex]] -> share of sounds landed (a note given to the sound's head starts inside it)
function landed(assign, notes, sounds) {
  if (!sounds) return null;
  const byHead = new Map();
  for (const [k, h] of assign) { if (!byHead.has(h)) byHead.set(h, []); byHead.get(h).push(notes[k].start); }
  const ok = sounds.filter(([h, a, b]) => (byHead.get(h) ?? []).some((t) => t >= a - 0.03 && t < b)).length;
  return { sounds: sounds.length, ok };
}


const rows = [];
function ask({ kind, own, who, heads, notes, sounds = null }) {
  notes = notes.filter((n) => finite(n.midi));
  const row = { kind, own, who, n: notes.length };
  const asked = (loops) => {
    const t0 = performance.now();
    const m = matchTake(heads, notes, { loops, onePass: { ...ONE } });
    row[loops ? 'msLoops' : 'ms'] = performance.now() - t0;
    return m;
  };
  const base = asked(false);
  row.path = !!base?.accepted;
  if (!row.path) {
    const m = asked(true);
    row.loop = m?.loop ?? null; // period (0: judged whole, short) or null when the rule did not apply
    if (m?.loop !== undefined) {
      row.bits = m.bits; row.ownNull = m.own; row.elsewhere = m.elsewhere; row.accepted = !!m.accepted; row.notes = m.notes;
      if (sounds && m.segs?.length) {
        const assign = m.segs.flatMap((s) => s.marks.map((k) => [k.index, k.headIndex]));
        row.landed = landed(assign, notes, sounds);
      }
    }
  } else if (sounds) {
    const m = base;
    row.landed = landed(m.segs.flatMap((s) => s.marks.map((k) => [k.index, k.headIndex])), notes, sounds);
  }
  rows.push(row);
}

const heardOf = (rec) => JSON.parse(readFileSync(join(SHEETS, `cache/heard-${rec}.json`), 'utf8')).filter((n) => finite(n.midi));
const foreign = readFileSync(flag('foreign'), 'utf8').split('\n').filter(Boolean).map((f) => JSON.parse(readFileSync(f, 'utf8')));
for (const f of foreign) if (f.split !== 'design' || f.licenseUse !== 'ok') throw new Error(`${f.id}: not design/ok`);
const LOOPS = [8, 12, 16].flatMap((len) => [3, 4, 6].map((times) => [len, times]));
const stretch = (heard, at, len) => {
  const m = heard.filter((n) => !n.chord); const from = Math.floor(Math.max(0, m.length - len) * at);
  const part = m.slice(from, from + len); if (part.length < len) return null;
  return { from: Math.max(0, part[0].start - 0.03), to: part[part.length - 1].end + 0.03 };
};
const cond = flag('cond', 'vector');
for (const own of owns) {
  const R = truth.recs[own]; const S = truth.suites[R.suite];
  const read = JSON.parse(readFileSync(join(READS, `read-${own}-${cond}.json`), 'utf8'));
  const heads = headsOf(read.layout);
  for (const who of recs) {
    const W = truth.recs[who];
    const shares = R.pages.some((p) => W.pages.includes(p));
    const kind = who === own ? 'right' : shares ? 'overlap' : 'wrong';
    if (kind === 'overlap') continue;
    const heard = heardOf(who);
    const mine = new Set(W.mvs);
    const truthHeads = S.heads.filter((h) => R.pages.includes(h.page)).map((h) => ({ ...h, p: R.pages.indexOf(h.page), mine: mine.has(h.mv) }));
    const { t2d } = kind === 'right' ? match(truthHeads, read.placed, heads) : { t2d: null };
    const scored = (maps) => (kind === 'right' ? expected(truthHeads, t2d, maps) : null);
    ask({ kind, own, who, heads, notes: heard, sounds: scored([{ from: 0, to: Infinity, at: 0 }]) });
    for (const len of [200, 80, 40, 20]) for (const at of [0.1, 0.5, 0.9]) {
      const s = stretch(heard, at, len); if (!s) continue;
      ask({ kind: `${kind}-${len}`, own, who: `${who}@${at}`, heads, notes: splice(heard, [s]), sounds: scored([{ ...s, at: 0 }]) });
    }
    for (const at of kind === 'right' ? [0.1, 0.5, 0.9] : [0.5]) for (const [len, times] of LOOPS) {
      const s = stretch(heard, at, len); if (!s) continue;
      const span = s.to - s.from + 0.3;
      const maps = Array.from({ length: times }, (_, k) => ({ ...s, at: k * span }));
      ask({ kind: kind === 'right' ? 'loop' : 'wrong-loop', own, who: `${who}@${at}:${len}x${times}`, heads, notes: splice(heard, Array.from({ length: times }, () => s), 0.3), sounds: scored(maps) });
    }
    if (kind !== 'right') continue;
    for (const by of [1, 4, 6, 7, 8, 9, 10, 11].flatMap((k) => [k, -k])) {
      const moved = heads.map((h) => ({ ...h, midi: finite(h.midi) ? h.midi - by : h.midi, matchMidi: finite(h.matchMidi) ? h.matchMidi - by : h.matchMidi }));
      ask({ kind: 'key', own, who: `${who}${by > 0 ? '+' : ''}${by}`, heads: moved, notes: heard });
    }
  }
  for (const f of foreign) {
    const heard = JSON.parse(readFileSync(join(flag('foreign-heard'), `${f.id}.json`), 'utf8')).filter((n) => finite(n.midi));
    if (heard.length < 20) continue;
    ask({ kind: 'foreign', own, who: f.id, heads, notes: heard });
    for (const [len, times] of [[12, 4], [8, 6], [16, 3]]) {
      const s = stretch(heard, 0.5, len); if (!s) continue;
      ask({ kind: 'foreign-loop', own, who: `${f.id}:${len}x${times}`, heads, notes: splice(heard, Array.from({ length: times }, () => s), 0.3) });
    }
  }
  console.log(`${cond} ${own}: ${rows.length} rows`);
  writeFileSync(flag('out'), JSON.stringify(rows));
}
writeFileSync(flag('out'), JSON.stringify(rows));
