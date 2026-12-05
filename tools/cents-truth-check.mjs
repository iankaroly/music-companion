// TRUTH CHECK for the urmp cents truth (wave 4, tuning track C). The urmp "hand-corrected" F0 truth is wrong on many low-string
// notes (wave4/short-notes REPORT: open C3 reads -19 c on some 1 s notes and +3 c on others). Before an error on cello or viola
// is called ours, the truth of that note is checked against two references that do not share its method:
//   swift    SwiftF0 (a neural pitch model, listen-scout's ONNX, run offline by run.*/swift_urmp.py) median over the middle 60% of the
//            label span, frames with confidence >= 0.5 within 150 c of the printed note
//   period   the period track (note-pitch.js per:heard) median over the same middle 60%
//   partials the partials of the same middle 60% (note-pitch.js harmonicPitch), when 3+ agree within 3 c
// DISPUTED (rule v2) = SwiftF0 and at least one of period/partials agree within `agree` c (4) AND both are more than `off` c (8)
// from the urmp truth. CONFIRMED = SwiftF0 within `agree` c of the truth. Everything else: unknown (kept).
// Only marks truths for the tables (short-notes-report / overtone report); never measures and never changes a label.
//   node tools/cents-truth-check.mjs --swift <dir of <id>.f32 [t,hz,conf]> --out <file.json> [--items a,b]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readWav, readF0 } from './cents-bench.mjs';
import { trackCents } from './cents-bench-math.mjs';
import { measureNoteCents, harmonicPitch, hzOf } from '../src/analysis/note-pitch.js';

const HELD_OUT = /229[3-8]/;
const median = (v) => { const s = v.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export function swiftMedian(frames, a, b, midi, { conf = 0.5, within = 150, least = 3 } = {}) {
  // frames: Float32Array rows [t, hz, conf]
  const out = [];
  for (let i = 0; i + 2 < frames.length; i += 3) {
    const t = frames[i]; if (t < a) continue; if (t > b) break;
    const hz = frames[i + 1]; if (!(hz > 0) || !(frames[i + 2] >= conf)) continue;
    const c = 1200 * Math.log2(hz / hzOf(midi)); if (Math.abs(c) < within) out.push(c);
  }
  return out.length >= least ? median(out) : null;
}

export function verdictOf({ truth, swift, period, partials }, { agree = 4, off = 8 } = {}) {
  if (!Number.isFinite(truth) || !Number.isFinite(swift)) return 'unknown';
  if (Math.abs(swift - truth) <= agree) return 'confirmed';
  const ours = [period, partials].filter(Number.isFinite).filter((c) => Math.abs(c - swift) <= agree && Math.abs(c - truth) > off);
  return Math.abs(swift - truth) > off && ours.length ? 'disputed' : 'unknown';
}

function checkItem(id, swiftDir, bench) {
  const item = JSON.parse(readFileSync(join(bench, 'design/urmp', `${id}.json`), 'utf8'));
  if (item.split !== 'design' || HELD_OUT.test(item.id)) throw new Error(`${id}: not a design item`);
  const f0 = readF0(item.wav); if (!f0) return [];
  const sw = join(swiftDir, `${id}.f32`); if (!existsSync(sw)) throw new Error(`${id}: no SwiftF0 frames`);
  const buf = readFileSync(sw); const frames = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const { samples, sr } = readWav(item.wav);
  const midiOf = new Map(item.scoreNotes.map((n) => [n.id, n.midi]));
  const out = [];
  for (const t of item.truth) {
    const midi = midiOf.get(t.scoreId); if (!Number.isFinite(midi)) continue;
    const tr = trackCents(f0, t.start, t.end); if (!tr) continue;
    const truth = tr.cents - 100 * midi;
    const a = t.start + 0.2 * (t.end - t.start); const b = t.end - 0.2 * (t.end - t.start);
    const swift = swiftMedian(frames, a, b, midi);
    const per = measureNoteCents(samples, sr, { start: a, end: b, midi, guessCents: Math.abs(truth) < 80 ? truth : 0, method: 'per:heard' });
    const f = hzOf(midi) * 2 ** (truth / 1200);
    const pc = b - a >= 3 / f ? harmonicPitch(samples, sr, a * sr, b * sr, f, { maxHarmonic: 16, window: 60, keepCents: 12 }) : null;
    const partials = pc && pc.partials >= 3 && pc.spread <= 3 ? 1200 * Math.log2(pc.hz / hzOf(midi)) : null;
    const rec = { item: id, inst: item.instrument, id: t.scoreId, occ: t.occurrence ?? 1, midi, labelMs: 1000 * (t.end - t.start), truth, swift, period: per?.cents ?? null, partials };
    rec.verdict = verdictOf(rec);
    out.push(rec);
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2); const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
  const swiftDir = arg('swift'); const out = arg('out'); if (!swiftDir || !out) throw new Error('--swift and --out are required');
  const bench = arg('bench', join(homedir(), 'data/sync-bench'));
  const ids = arg('items') ? arg('items').split(',') : JSON.parse(readFileSync(arg('rows'), 'utf8')).items.map((i) => i.id);
  const notes = [];
  for (const id of ids) { notes.push(...checkItem(id, swiftDir, bench)); console.error(id); }
  writeFileSync(out, JSON.stringify({ command: `node tools/cents-truth-check.mjs ${argv.join(' ')}`, notes }));
  console.error(`wrote ${out}: ${notes.length} truths`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e); process.exit(1); });
