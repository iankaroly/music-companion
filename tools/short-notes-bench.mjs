// SHORT-NOTES BENCH: the cents of a note measured again on its own audio (src/analysis/note-pitch.js) against today's
// reading (the pitch engine's frames, median, notes.js closeCurrent), on the SAME notes. Measuring only.
//
//   node tools/short-notes-bench.mjs --rows ~/data/sync-bench/wave3/cents/fix/real.json --set urmp --workers 6 --out $T/urmp.json
//   node tools/short-notes-bench.mjs --rows .../fix/real.json --set mn-plain,bach-violin,expressive-violin-written --shift --out $T/shift.json
//
// --rows: the saved rows of tools/cents-bench.mjs (the app's own path: Analyzer dual, NoteSegmenter, alignScore). Each row
// gives the heard note paired with a score note (its span = what the press plays) and today's cents for it, at 0 and at the
// +-10/+-25 c resampled copies. DESIGN ONLY: an item whose JSON is not split=design is refused.
// For every score note played once (label not suspect), every method is run on two spans:
//   heard  the heard note's own span (what the app has when the press is tapped)
//   label  the hand-made label span (urmp only; to see the measurement apart from the segmenter)
// ABSOLUTE truth (urmp): the dataset's hand-corrected F0 track, median over the label span (cents-bench-math trackCents),
// plus a LABEL CHECK: the same median over the middle half of the span only, and the F0 track's spread there.
// --overtone: also the overtone joint fit (overtone-pitch.js overtoneCents) on noteCents' span, as rec.ot (+ the shifted copies).
// --shift: the recording resampled by +25 and -25 c (cents-bench-math resample), the method run again on the same span
// (moved to the new clock): error = change - shift. Today's shift error comes from the saved rows.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { readWav, readF0 } from './cents-bench.mjs';
import { trackCents, resample, ratioOf, printedCents, stretchOf, fitsWritten, longEnough } from './cents-bench-math.mjs';
import { measureNoteCents, noteCents, METHODS, DEFAULT_METHOD, harmonicPitch, hzOf } from '../src/analysis/note-pitch.js';
import { overtoneCents } from '../src/analysis/overtone-pitch.js';

const HELD_OUT = /229[3-8]/;
const SHIFT_METHODS = [DEFAULT_METHOD, 'per:heard', 'per:whole', 'harm:heard'];

// The player's own vibrato from the long notes of the same take (for notes shorter than one cycle).
function vibratoOf(samples, sr, notes) {
  const long = notes.filter((n) => n.end - n.start > 0.6).slice(0, 40);
  const fits = [];
  for (const n of long) {
    const r = measureNoteCents(samples, sr, { ...n, method: 'per:vibrato' });
    if (r?.vibratoRate && r.vibratoDepth >= 5) fits.push(r);
  }
  if (fits.length < 3) return null;
  const med = (v) => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };
  return { rate: med(fits.map((f) => f.vibratoRate)), depth: med(fits.map((f) => f.vibratoDepth)), n: fits.length };
}

function runItem({ item: path, row, shift, methods, ncOpts = {}, overtone = false }) {
  const item = JSON.parse(readFileSync(path, 'utf8'));
  if (item.split !== 'design' || HELD_OUT.test(item.id)) throw new Error(`${item.id}: not a design item`);
  const { samples, sr } = readWav(item.wav);
  const f0 = readF0(item.wav);
  const truthOf = new Map();
  for (const t of item.truth) { if (!truthOf.has(t.scoreId)) truthOf.set(t.scoreId, []); truthOf.get(t.scoreId).push(t); }
  const st = stretchOf(row.rows.map((r) => ({ beats: r.beats, pair: r.at['0'].off })));
  const heardSpans = row.rows.map((r) => r.at['0'].off).filter(Boolean).map((h) => ({ start: h.start, end: h.start + h.dur / 1000, midi: h.midi, guessCents: h.cents }));
  const vib = vibratoOf(samples, sr, heardSpans);
  const shifted = shift ? Object.fromEntries([25, -25].map((c) => [c, resample(samples, ratioOf(c))])) : null;
  const out = [];
  const cpu = Object.fromEntries(methods.map((m) => [m, 0])); let calls = 0; let ncCpu = 0; let ncCalls = 0;
  for (const [i, r] of row.rows.entries()) {
    const ts = truthOf.get(r.id) ?? [];
    if (ts.length !== 1 || ts[0].suspect || r.plays !== 1) continue;
    const t = ts[0]; const h = r.at['0'].off;
    const rec = { item: item.id, set: item.set, inst: item.instrument, id: r.id, k: i, t: h?.start ?? null, midi: r.midi, labelMs: 1000 * (t.end - t.start), len: r.len, verdict: h?.verdict ?? null,
      heardMs: h ? h.dur : null, heardMidi: h?.midi ?? null, chord: !!h?.chord, over: h?.trk?.over ?? null, iqr: h?.trk?.iqr ?? null, conf: h?.trk?.conf ?? null, stretch: st[i],
      today: h ? printedCents(h, r.midi) : null, todayMid: h?.trk?.mid != null ? h.trk.mid - 100 * r.midi : null, todaySteady: h?.trk?.steady != null ? h.trk.steady - 100 * r.midi : null };
    rec.gate = !!h && h.verdict === 'match' && !h.chord && Number.isFinite(h.trk?.iqr) && h.trk.iqr < 40 && fitsWritten(st[i]) && longEnough(h.dur, r.midi) && (h.trk?.over ?? 0) <= 0.3 && (h.trk?.second ?? 0) <= 0.3;
    // WHY today's gate refuses the note (every failing test; B: the wider union is taken reason by reason)
    rec.why = !h ? ['unheard'] : [h.verdict !== 'match' && 'verdict', h.chord && 'chord', !(Number.isFinite(h.trk?.iqr) && h.trk.iqr < 40) && 'unsteady',
      !fitsWritten(st[i]) && 'rhythm', !longEnough(h.dur, r.midi) && 'short', (h.trk?.over ?? 0) > 0.3 && 'spill', (h.trk?.second ?? 0) > 0.3 && 'second'].filter(Boolean);
    // the same, without the length floor: the notes today's gate drops only for being short
    rec.gateNoFloor = !!h && h.verdict === 'match' && !h.chord && Number.isFinite(h.trk?.iqr) && h.trk.iqr < 40 && fitsWritten(st[i]) && (h.trk?.over ?? 0) <= 0.3 && (h.trk?.second ?? 0) <= 0.3;
    if (f0) {
      const tr = trackCents(f0, t.start, t.end); const q = (t.end - t.start) / 4; const mid = trackCents(f0, t.start + q, t.end - q, 440, 1);
      rec.truth = tr ? tr.cents - 100 * r.midi : null;
      // PARTIAL CHECK of the truth (frequency domain, not the period): the middle 60% of the label span, partials searched
      // +-60 c around the TRUTH's own pitch; valid when 3+ partials agree within 3 c (weighted spread). Used only to mark a
      // truth as disputed in the tables, never to measure.
      if (tr) {
        const a = t.start + 0.2 * (t.end - t.start); const b = t.end - 0.2 * (t.end - t.start); const f = hzOf(r.midi) * 2 ** ((tr.cents - 100 * r.midi) / 1200);
        const pc = b - a >= 3 / f ? harmonicPitch(samples, sr, a * sr, b * sr, f, { maxHarmonic: 16, window: 60, keepCents: 12 }) : null;
        rec.partials = pc && { c: 1200 * Math.log2(pc.hz / hzOf(r.midi)), n: pc.partials, spread: pc.spread };
      } rec.truthIqr = tr?.iqr ?? null; rec.truthN = tr?.n ?? 0; rec.truthMid = mid ? mid.cents - 100 * r.midi : null;
    }
    rec.shiftToday = {};
    for (const k of ['+25', '-25']) { const s = r.at[k]?.off; if (h && s && s.midi === h.midi) rec.shiftToday[k] = printedCents(s, r.midi) - printedCents(h, r.midi) - Number(k); }
    const guess = h && Math.abs(printedCents(h, r.midi)) < 80 ? printedCents(h, r.midi) : 0;
    const spans = { label: { start: t.start, end: t.end } };
    if (h) spans.heard = { start: h.start, end: h.start + h.dur / 1000 };
    // ioi: from this note's heard start to the heard start of the next score note that was heard (what the app knows from
    // the alignment); the heard end when there is none. The pitch track then cuts it where the note's pitch ends.
    if (h) {
      let next = null;
      for (let j = i + 1; j < row.rows.length && next === null; j++) { const o = row.rows[j]; const p = o.at['0'].off; if (o.beats > r.beats + 1e-6 && p && p.start > h.start + 0.02) next = p.start; }
      const hEnd = h.start + h.dur / 1000;
      spans.ioi = { start: h.start, end: next !== null ? Math.min(next, h.start + 4) : hEnd };
      rec.ioiMs = 1000 * (spans.ioi.end - spans.ioi.start);
      // THE DISPLAY'S FUNCTION itself (noteCents), raw parts kept so a refit +- can be recomputed; with --shift also on the
      // +-25 c copies (the engine's reading of the shifted take from the saved rows, against the printed note, as the app gives it)
      const pick = (x) => x && { c: x.cents, mad: x.mad, edge: x.edge, ni: x.nIndep, per: x.periods, disagree: x.disagree, ms: x.ms };
      const t0 = performance.now();
      rec.nc = pick(noteCents(samples, sr, { ...ncOpts, start: h.start, end: hEnd, nextStart: next, midi: r.midi, engineCents: printedCents(h, r.midi) }));
      ncCpu += performance.now() - t0; ncCalls++;
      if (shifted && rec.nc) {
        rec.nc.shift = {};
        for (const c of [25, -25]) {
          const k = ratioOf(c); const key = c > 0 ? '+25' : '-25'; const s = r.at[key]?.off;
          const x = pick(noteCents(shifted[c], sr, { ...ncOpts, start: h.start / k, end: hEnd / k, nextStart: next !== null ? next / k : null, midi: r.midi, engineCents: s ? printedCents(s, r.midi) : null }));
          if (x) rec.nc.shift[key] = x;
        }
      }
      // --overtone: the overtone joint fit (src/analysis/overtone-pitch.js) on the same span, raw parts kept for a refit
      if (overtone) {
        const po = (x) => x && { c: x.cents, se: x.se, half: x.half, disagree: x.disagree, per: x.periods, hp: x.heardPeriods, n: x.partials, ne: x.nEff };
        rec.ot = po(overtoneCents(samples, sr, { start: h.start, end: hEnd, nextStart: next, midi: r.midi, engineCents: printedCents(h, r.midi), periodCents: rec.nc?.c ?? null }));
        if (shifted && rec.ot) {
          rec.ot.shift = {};
          for (const c of [25, -25]) {
            const k = ratioOf(c); const key = c > 0 ? '+25' : '-25'; const s = r.at[key]?.off;
            const x = po(overtoneCents(shifted[c], sr, { start: h.start / k, end: hEnd / k, nextStart: next !== null ? next / k : null, midi: r.midi, engineCents: s ? printedCents(s, r.midi) : null, periodCents: rec.nc?.shift?.[key]?.c ?? null }));
            if (x) rec.ot.shift[key] = x;
          }
        }
      }
    }
    rec.m = {};
    for (const [sk, sp] of Object.entries(spans)) {
      rec.m[sk] = {};
      for (const m of methods) {
        const t0 = performance.now();
        const res = measureNoteCents(samples, sr, { ...sp, midi: r.midi, guessCents: guess, method: m, vibrato: m.endsWith('vibrato') ? vib : null });
        cpu[m] += performance.now() - t0; if (m === methods[0]) calls++;
        rec.m[sk][m] = res && { c: res.cents, pm: res.plusMinus, mad: res.mad, edge: res.edge, ni: res.nIndep, ms: res.ms, per: res.periods, fr: res.frames, vd: res.vibratoDepth ?? null };
        if (shifted && (sk === 'heard' || sk === 'ioi') && SHIFT_METHODS.includes(m)) {
          rec.m[sk][m] && (rec.m[sk][m].shift = {});
          for (const c of [25, -25]) {
            const k = ratioOf(c); const s2 = measureNoteCents(shifted[c], sr, { start: sp.start / k, end: sp.end / k, midi: r.midi, guessCents: guess + c, method: m, vibrato: m.endsWith('vibrato') ? vib : null });
            if (res && s2) rec.m[sk][m].shift[c > 0 ? '+25' : '-25'] = s2.cents - res.cents - c;
          }
        }
      }
    }
    out.push(rec);
  }
  return { id: item.id, vibrato: vib, cpu, calls, ncCpu, ncCalls, rows: out };
}

async function main() {
  const argv = process.argv.slice(2); const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
  const bench = arg('bench', join(homedir(), 'data/sync-bench'));
  const rowsFile = arg('rows'); const out = arg('out'); if (!rowsFile || !out) throw new Error('--rows and --out are required');
  const sets = arg('set', 'urmp').split(','); const only = arg('only', null); const workers = Number(arg('workers', 6));
  const methods = arg('methods', METHODS.join(',')).split(',');
  const saved = JSON.parse(readFileSync(rowsFile, 'utf8'));
  const jobs = [];
  for (const it of saved.items) {
    if (!sets.includes(it.set) || it.mix || (only && !it.id.includes(only))) continue;
    const path = join(bench, 'design', it.set, `${it.id}.json`);
    if (!existsSync(path)) continue;
    jobs.push({ item: path, row: it, shift: argv.includes('--shift'), methods, ncOpts: JSON.parse(arg('nc-opts', '{}')), overtone: argv.includes('--overtone') });
  }
  console.error(`${jobs.length} items`);
  const results = []; let next = 0; let done = 0;
  await Promise.all(Array.from({ length: Math.min(workers, jobs.length) }, () => new Promise((resolve, reject) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: 'short-notes' });
    const feed = () => { if (next >= jobs.length) { w.terminate(); resolve(); return; } const k = next++; w.postMessage({ k, job: jobs[k] }); };
    w.on('message', ({ k, result, error }) => { if (error) { reject(new Error(`${jobs[k].row.id}: ${error}`)); return; } results[k] = result; done++; if (!argv.includes('--quiet')) console.error(`${done}/${jobs.length} ${result.id}`); feed(); });
    w.on('error', reject); feed();
  })));
  writeFileSync(out, JSON.stringify({ command: `node tools/short-notes-bench.mjs ${argv.join(' ')}`, methods, items: results }));
  console.error(`wrote ${out}`);
}
if (!isMainThread && workerData === 'short-notes') parentPort.on('message', ({ k, job }) => { try { parentPort.postMessage({ k, result: runItem(job) }); } catch (e) { parentPort.postMessage({ k, error: String(e?.stack ?? e) }); } });
else if (isMainThread && process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e); process.exit(1); });
