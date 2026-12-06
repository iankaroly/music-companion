// Shared plumbing for the dataset adapters in this folder (expressive-violin, bach-violin,
// kraisler, urmp). Nothing here is the app's aligner and nothing here imports it: the audit
// must be an INDEPENDENT look at the audio, or it would only prove that the aligner agrees
// with itself. It reads downloaded files as bytes and text; it never executes anything.
//
// Manifest contract (one JSON per item, under ~/data/sync-bench/<split>/<set>/<id>.json):
//   { id, set, split, instrument, wav, a4, scoreNotes:[{id,midi,onsetBeats,durBeats}],
//     truth:[{scoreId,start,end,occurrence, audit?, suspect?}], labelQuality, labelNote,
//     license, licenseUse, piece, performer, audit:{...} }
// `audit`/`suspect` on a truth row and the top-level `piece`/`performer`/`audit`/`scoreNote`
// are ADDITIONS to the contract: a harness may ignore them. `suspect:true` marks a row whose
// own sound does not support the label; tools/free-bench.mjs leaves such rows out of the score
// (they stay in the list because dropping them would read as "the player skipped this note").
// More additions free-bench reads: `extras` [{start,end}] played but not in the score (they end windows), `unlabelled`
// [scoreId], `labelFloorMs` (nothing tighter than this is reported), `work` (what the `wrong` control must not repeat).
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parseXml } from '../../src/analysis/xml.js';
import { playOrder } from '../../src/analysis/musicxml.js';
import { unzip } from '../../src/analysis/mxl.js';

export const DATA = join(homedir(), 'data');
export const BENCH = join(DATA, 'sync-bench');
// Non-commercial and unclear-licence recordings are written to held-licence/ and stay out of both design and exam until the owner decides.
export const r3 = (x) => Math.round(x * 1000) / 1000;
export const hzToMidi = (hz, a4 = 440) => 69 + 12 * Math.log2(hz / a4);
export const median = (a) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
export const hash = (s) => createHash('sha256').update(s).digest().readUInt32BE(0);
export const toArrayBuffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

// ---- audio -----------------------------------------------------------------------------
export function readWav(path, maxSeconds = Infinity) {
  const b = readFileSync(path);
  if (b.toString('latin1', 0, 4) !== 'RIFF') throw new Error(`not a RIFF wav: ${path}`);
  let at = 12, fmt = null, data = null;
  while (at + 8 <= b.length) {
    const id = b.toString('latin1', at, at + 4); const n = b.readUInt32LE(at + 4);
    if (id === 'fmt ') { fmt = { tag: b.readUInt16LE(at + 8), ch: b.readUInt16LE(at + 10), sr: b.readUInt32LE(at + 12), bits: b.readUInt16LE(at + 22) }; if (fmt.tag === 0xfffe) fmt.tag = b.readUInt16LE(at + 32); }
    if (id === 'data') { data = { at: at + 8, n: Math.min(n, b.length - at - 8) }; break; }
    at += 8 + n + (n & 1);
  }
  if (!fmt || !data) throw new Error(`no fmt/data: ${path}`);
  const bytes = fmt.bits / 8, frame = bytes * fmt.ch;
  const total = Math.min(Math.floor(data.n / frame), Math.floor(maxSeconds * fmt.sr));
  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    let s = 0;
    for (let c = 0; c < fmt.ch; c++) {
      const p = data.at + i * frame + c * bytes;
      if (fmt.tag === 3) s += bytes === 4 ? b.readFloatLE(p) : b.readDoubleLE(p);
      else if (fmt.bits === 16) s += b.readInt16LE(p) / 32768;
      else if (fmt.bits === 24) s += b.readIntLE(p, 3) / 8388608;
      else if (fmt.bits === 32) s += b.readInt32LE(p) / 2147483648;
      else throw new Error(`bits ${fmt.bits}`);
    }
    out[i] = s / fmt.ch;
  }
  return { sr: fmt.sr, samples: out, seconds: total / fmt.sr };
}
// Any container ffmpeg reads -> 44.1 kHz mono 16-bit wav in the bench's own wav folder (never in the repo).
export function toWav(src, dst) {
  if (!existsSync(dst)) {
    mkdirSync(dirname(dst), { recursive: true });
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-i', src, '-ac', '1', '-ar', '44100', '-sample_fmt', 's16', dst]);
  }
  return dst;
}

// ---- scores ----------------------------------------------------------------------------
// Standard MIDI file -> tracks of {midi, beat, dur, channel}, beats in quarter notes. Times in seconds are never made.
export function readMidi(path) {
  const b = readFileSync(path); let p = 0;
  const u32 = () => { const v = b.readUInt32BE(p); p += 4; return v; };
  if (b.toString('latin1', 0, 4) !== 'MThd') throw new Error(`not midi: ${path}`);
  p = 4; const hl = u32(); const ntr = b.readUInt16BE(10); const div = b.readUInt16BE(12); p = 8 + hl;
  if (div & 0x8000) throw new Error('SMPTE midi');
  const tracks = [];
  for (let t = 0; t < ntr; t++) {
    const tag = b.toString('latin1', p, p + 4); p += 4; const len = u32(); const end = p + len;
    if (tag !== 'MTrk') { p = end; t--; continue; }
    let tick = 0, run = 0, name = ''; const open = new Map(); const notes = []; const programs = [];
    const vlq = () => { let v = 0, c; do { c = b[p++]; v = (v << 7) | (c & 127); } while (c & 128); return v; };
    while (p < end) {
      tick += vlq(); let st = b[p];
      if (st & 128) { p++; if (st < 0xf0) run = st; } else st = run;
      if (st === 0xff) { const ty = b[p++]; const l = vlq(); if (ty === 3) name = b.toString('latin1', p, p + l); p += l; }
      else if (st === 0xf0 || st === 0xf7) { const l = vlq(); p += l; }
      else {
        const hi = st & 0xf0, ch = st & 15; const d1 = b[p++]; const d2 = hi === 0xc0 || hi === 0xd0 ? 0 : b[p++];
        const key = ch * 128 + d1;
        if (hi === 0x90 && d2 > 0) { if (!open.has(key)) open.set(key, []); open.get(key).push(tick); }
        else if (hi === 0x80 || hi === 0x90) { const s = open.get(key)?.shift(); if (s !== undefined) notes.push({ midi: d1, beat: s / div, dur: (tick - s) / div, channel: ch }); }
        else if (hi === 0xc0) programs.push(d1);
      }
    }
    p = end;
    notes.sort((x, y) => x.beat - y.beat || x.midi - y.midi);
    tracks.push({ name, notes, programs });
  }
  return { div, tracks };
}
export async function readZip(path) { return unzip(toArrayBuffer(readFileSync(path))); }
export async function zipText(files, test) {
  for (const [n, read] of files) if (test(n)) return new TextDecoder().decode(await read());
  return null;
}
const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// MusicXML part -> EVERY sounding pitch (all voices, chord members, grace notes), ties merged, in print order.
// Unlike src/analysis/musicxml.js it keeps chord members, because a click target is a notehead. Repeats are NOT expanded
// unless `expand`, which walks the app's own playOrder; `key` names the printed notehead so a repeated note keeps one key.
export function musicXmlNotes(xmlText, partIndex = 0, { expand = false } = {}) {
  const root = parseXml(xmlText); const part = root.all('part')[partIndex];
  if (!part) throw new Error('no part'); let div = 1, at = 0; const out = []; const tied = new Map(); let repeats = 0;
  const measures = part.all('measure'); const seq = expand ? playOrder(measures).map((o) => [o.measure, o.index]) : measures.map((m, i) => [m, i]);
  for (const [m, mi] of seq) {
    const all = m.all('note');
    let cur = 0, longest = 0, chordAt = 0, graceN = 0;
    for (const el of m.children) {
      if (el.name === 'attributes') div = el.numberOf('divisions', div);
      else if (el.name === 'backup') cur -= el.numberOf('duration', 0);
      else if (el.name === 'forward') { cur += el.numberOf('duration', 0); longest = Math.max(longest, cur); }
      else if (el.name === 'barline' && el.child('repeat')) repeats++;
      else if (el.name === 'note') {
        const dur = el.numberOf('duration', 0), chord = !!el.child('chord'), grace = !!el.child('grace');
        const start = chord ? chordAt : cur; const pitch = el.child('pitch');
        if (pitch) {
          const midi = (pitch.numberOf('octave', 4) + 1) * 12 + STEP[pitch.textOf('step')] + pitch.numberOf('alter', 0);
          const ties = el.all('tie').map((t) => t.attrs.type); const on = at + start / div;
          const prev = tied.get(midi);
          if (ties.includes('stop') && prev) { prev.durBeats += dur / div; if (!ties.includes('start')) tied.delete(midi); }
          else {
            const n = { key: `${mi}-${all.indexOf(el)}`, midi, onsetBeats: grace ? on - 0.001 * 40 + 0.001 * graceN++ : on, durBeats: grace ? 0.03 : dur / div, grace };
            if (!grace) graceN = 0;
            out.push(n); if (ties.includes('start')) tied.set(midi, n);
          }
        }
        if (!chord && !grace) { chordAt = cur; cur += dur; longest = Math.max(longest, cur); }
        if (grace) chordAt = cur;
      }
    }
    at += longest / div;
  }
  out.sort((a, b) => a.onsetBeats - b.onsetBeats || a.midi - b.midi);
  return { notes: out, repeats };
}
export const extrasOf = (lab, extra) => extra.map((i) => ({ start: r3(lab[i].start), end: r3(Math.max(lab[i].end, lab[i].start)) }));
export const scoreNotesOf = (notes, pre = 's') => notes.map((n, i) => ({ id: `${pre}${i}`, midi: n.midi, onsetBeats: Math.round(n.onsetBeats * 10000) / 10000, durBeats: Math.round(n.durBeats * 10000) / 10000 }));
// The NEUTRAL rhythm: the order of the score's notes is kept, every written length is thrown away. Each distinct
// onset is one beat after the last and every note lasts one beat; a chord stays a chord.
export function neutralRhythm(sn) {
  let k = -1, last = NaN;
  return sn.map((n) => { if (!(Math.abs(n.onsetBeats - last) < 1e-6)) { k++; last = n.onsetBeats; } return { ...n, onsetBeats: k, durBeats: 1 }; });
}

// ---- pairing played labels with score notes (by pitch order only, never by rhythm) --------
// Global edit distance. played/score: arrays of midi (played may be fractional). Returns [[pi,si],...] plus leftovers.
export function pairByPitch(played, score, { near = 0.5 } = {}) {
  const n = played.length, m = score.length, W = m + 1, D = new Float64Array((n + 1) * W), B = new Uint8Array((n + 1) * W);
  const sub = (p, s) => { const d = Math.abs(p - s); return d <= near ? 0.02 * d : d <= 1.3 ? 0.9 : 2.4; };
  for (let i = 1; i <= n; i++) { D[i * W] = i; B[i * W] = 1; }
  for (let j = 1; j <= m; j++) { D[j] = j; B[j] = 2; }
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    let d = D[(i - 1) * W + j - 1] + sub(played[i - 1], score[j - 1]), b = 0;
    if (D[(i - 1) * W + j] + 1 < d) { d = D[(i - 1) * W + j] + 1; b = 1; }
    if (D[i * W + j - 1] + 1 < d) { d = D[i * W + j - 1] + 1; b = 2; }
    D[i * W + j] = d; B[i * W + j] = b;
  }
  const pairs = [], extra = [], missing = []; let i = n, j = m;
  while (i || j) { const b = B[i * W + j]; if (i && j && b === 0) { pairs.push([--i, --j]); } else if (i && (b === 1 || !j)) extra.push(--i); else missing.push(--j); }
  pairs.reverse(); return { pairs, extra: extra.reverse(), missing: missing.reverse(), cost: D[n * W + m] };
}

// ---- THE AUDIT ---------------------------------------------------------------------------
// For every truth row: does the audio at [start,end] carry the pitch it names, and does that pitch BEGIN near `start`?
// Evidence = harmonic-sum salience of a semitone (partials 1..8, sqrt-compressed, +-40 cents), from plain FFT frames.
//   pitch ok : the named semitone is a local peak of salience (beats the pitches 1 and 2 semitones either side) AND is
//              at least 45% of the strongest salience within an octave, in at least half of the frames inside the note.
//              Semitones another label is sounding at that moment are not counted as rivals.
//   onset    : the time within +-span of the label where (salience of this pitch minus salience of the pitch before it)
//              steps up the most; `off` = that time minus the label. Repeated pitches use spectral flux in the same way.
// Both are scored against a NULL (the same rows with the pitch moved a semitone or three / the times moved 200 ms) so a pass rate means something.
const HARM = 8;
export function makeSalience(x, sr) {
  const cache = new Map(); const wins = {};
  const win = (n) => wins[n] ??= Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  function mags(tc, n) {
    const key = n * 1e7 + Math.round(tc * 1000); const hit = cache.get(key); if (hit) return hit;
    const N = n * 2, re = new Float64Array(N), im = new Float64Array(N), w = win(n); const s0 = Math.round(tc * sr) - (n >> 1);
    for (let i = 0; i < n; i++) re[i] = (x[s0 + i] ?? 0) * w[i];
    fft(re, im); const out = new Float32Array(N / 2); for (let k = 0; k < N / 2; k++) out[k] = Math.sqrt(Math.hypot(re[k], im[k]));
    cache.set(key, out); if (cache.size > 4000) cache.clear(); return out;
  }
  function sal(tc, midi, n, a4) {
    const M = mags(tc, n), df = sr / (n * 2); let best = 0;
    for (let c = -40; c <= 40; c += 10) {
      const f0 = a4 * 2 ** ((midi - 69 + c / 100) / 12); let s = 0;
      for (let h = 1; h <= HARM; h++) { const k = (f0 * h) / df; const i = k | 0; if (i + 1 >= M.length) break; s += (M[i] + (M[i + 1] - M[i]) * (k - i)) / Math.sqrt(h); }
      if (s > best) best = s;
    }
    return best;
  }
  function flux(tc, n) { const a = mags(tc - 0.012, n), b = mags(tc + 0.012, n); let f = 0; for (let k = 4; k < a.length; k++) { const d = b[k] - a[k]; if (d > 0) f += d; } return f; }
  return { sal, flux };
}
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) { const a = i + k, b = a + len / 2; const vr = re[b] * cr - im[b] * ci, vi = re[b] * ci + im[b] * cr; re[b] = re[a] - vr; im[b] = im[a] - vi; re[a] += vr; im[a] += vi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
  }
}
export function estimateA4(S, rows) { // best global tuning within a semitone of 440 against the labels' own pitches
  let best = 440, bv = -1; const use = [...rows].sort((p, q) => (q.end - q.start) - (p.end - p.start)).slice(0, 80); // the 80 longest rows: a fast movement has few long ones
  for (let a = 415; a <= 466; a += 1.5) { let v = 0; for (const r of use) v += S.sal1((r.start + r.end) / 2, r.midi, a); if (v > bv) { bv = v; best = a; } }
  return best;
}
// rows: [{midi,start,end}] sorted by start. Returns per-row verdicts and a summary.
export function auditLabels(wavPath, rows, { onsetSpan = 0.2, nulls = true } = {}) {
  const { sr, samples, seconds } = readWav(wavPath); const S = makeSalience(samples, sr);
  S.sal1 = (t, m, a4) => { const n = 4096; const f0 = a4 * 2 ** ((m - 69) / 12); return salExact(S, samples, sr, t, f0, n); };
  const a4 = estimateA4(S, rows);
  const order = rows.map((r, i) => ({ ...r, i })).sort((p, q) => p.start - q.start || p.midi - q.midi);
  const sounding = (t, not) => order.filter((r) => r !== not && r.start - 0.03 <= t && r.end + 0.08 >= t).map((r) => r.midi);
  const pitchOk = (r, midi, shift = 0) => {
    const a = r.start + shift, d = Math.max(0.02, r.end - r.start); const n = d > 0.2 ? 4096 : 2048;
    const from = a + Math.min(0.04, d * 0.25), to = a + d * 0.85; const K = Math.max(1, Math.min(6, Math.round((to - from) / 0.03))); let good = 0;
    for (let k = 0; k < K; k++) {
      const t = K === 1 ? (from + to) / 2 : from + ((to - from) * k) / (K - 1); const co = new Set(sounding(t, r)); const own = S.sal(t, midi, n, a4); let peak = true, mx = 0;
      for (let q = -12; q <= 12; q++) { if (!q || co.has(midi + q)) continue; const s = S.sal(t, midi + q, n, a4); if (Math.abs(q) <= 2 && s > own) peak = false; if (s > mx) mx = s; }
      if (peak && own >= 0.45 * mx) good++;
    }
    return good / K >= 0.5;
  };
  const onsetOff = (r, prev, shift = 0) => {
    const t0 = r.start + shift, n = 2048; const step = 0.005, H = 0.05; const lo = -onsetSpan, hi = onsetSpan;
    const rep = !prev || prev.midi === r.midi; const v = new Map(); const f = (t) => { const k = Math.round(t / step); if (!v.has(k)) { const u = k * step; v.set(k, rep ? S.flux(u, 1024) : S.sal(u, r.midi, n, a4) - S.sal(u, prev.midi, n, a4)); } return v.get(k); };
    let best = -Infinity, at = null;
    for (let d = lo; d <= hi + 1e-9; d += step) { let g = 0; if (rep) g = f(t0 + d); else { for (let k = step; k <= H; k += step) g += f(t0 + d + k) - f(t0 + d - k); } if (g > best) { best = g; at = d; } }
    return at;
  };
  const out = new Array(rows.length); let distinctPrev = null;
  for (let q = 0; q < order.length; q++) {
    const r = order[q]; distinctPrev = null; for (let z = q - 1; z >= 0; z--) if (r.start - order[z].start > 0.03) { distinctPrev = order[z]; break; }
    const ok = r.start >= 0 && r.end > r.start && r.start < seconds;
    out[r.i] = { pitch: ok && pitchOk(r, r.midi), off: ok ? onsetOff(r, distinctPrev) : null, beyond: !ok || r.end > seconds + 0.05, nullPitch: nulls && ok ? pitchOk(r, r.midi + [1, -1, 3, -3, 4][q % 5]) : null, nullOff: nulls && ok ? onsetOff(r, distinctPrev, q % 2 ? 0.2 : -0.2) : null, rep: !distinctPrev || distinctPrev.midi === r.midi };
  }
  const n = out.length, share = (t) => r3(out.filter(t).length / n);
  const offs = out.filter((o) => o.off !== null && !o.beyond).map((o) => o.off);
  const med = median(offs); // a constant lead/lag is a labelling convention, reported, not a fault of one row
  for (const [i, o] of out.entries()) { const tol = rows[i].end - rows[i].start < 0.15 ? 0.06 : 0.1; o.onset = o.off !== null && Math.abs(o.off - med) <= tol; o.nullOnset = o.nullOff === null ? null : Math.abs(o.nullOff - med) <= tol; }
  // A REGION is wrong when its neighbours agree it is: over the 15 rows around a note, either most pitches are unsupported
  // or the median onset is off by more than 60 ms. That is how an automatic alignment fails (it slips for a bar), and one
  // slipped row can still look fine on its own.
  const seq = order.map((r) => out[r.i]);
  seq.forEach((o, q) => { const w = seq.slice(Math.max(0, q - 7), q + 8); o.region = w.filter((z) => !z.pitch).length / w.length > 0.5 || Math.abs(median(w.filter((z) => z.off !== null).map((z) => z.off)) - med) > 0.06; });
  out.forEach((o, i) => { o.own = !o.pitch || o.beyond || !o.onset || o.region || !!rows[i].collapsed; }); // `collapsed`: the adapter knows the row is wrong
  // A row that looks fine among suspect ones is usually a chance match inside a passage that slipped (two of the same pitch, a
  // second apart): suspect when at least half of the 5 rows either side of it are, by their own evidence.
  seq.forEach((o, q) => { const w = [...seq.slice(Math.max(0, q - 5), q), ...seq.slice(q + 1, q + 6)]; o.slipped = w.filter((z) => z.own).length >= 0.5 * w.length && w.length > 0; });
  for (const o of out) o.suspect = o.own || o.slipped;
  return { a4, seconds, rows: out, summary: {
    notes: n, a4, pitchBad: share((o) => !o.pitch), onsetBad: share((o) => !o.onset), badRegion: share((o) => o.region), own: share((o) => o.own), beyondFile: share((o) => o.beyond), suspect: share((o) => o.suspect),
    onsetMedianMs: Math.round(med * 1000), onsetMadMs: Math.round(median(offs.map((o) => Math.abs(o - med))) * 1000), onsetWithin50: share((o) => o.off !== null && Math.abs(o.off - med) <= 0.05),
    nullPitchPass: share((o) => o.nullPitch), nullOnsetPass: share((o) => o.nullOnset) } };
}
function salExact(S, x, sr, t, f0, n) { // salience at an exact frequency, no +-40 cent search (tuning estimate only)
  const N = n * 2, df = sr / N; let s = 0; const re = new Float64Array(N), im = new Float64Array(N), s0 = Math.round(t * sr) - (n >> 1);
  for (let i = 0; i < n; i++) re[i] = (x[s0 + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  fft(re, im);
  for (let h = 1; h <= HARM; h++) { const k = (f0 * h) / df, i = k | 0; if (i + 1 >= N / 2) break; const a = Math.sqrt(Math.hypot(re[i], im[i])), b = Math.sqrt(Math.hypot(re[i + 1], im[i + 1])); s += (a + (b - a) * (k - i)) / Math.sqrt(h); }
  return s;
}

// ---- writing ------------------------------------------------------------------------------
// An item whose labels are not trustworthy goes to quarantine/, never to design/ or exam/. The limits are the
// same for every set and were set by hand before any aligner was run on any item; the null rates only show the audit has power.
// `own` = rows suspect by their own evidence (what `suspect` meant when the 40% was set). `most`: no item of which most rows are suspect.
export const LIMITS = { pitchBad: 0.25, own: 0.4, most: 0.5 };
export function verdict(summary) {
  const why = [];
  if (summary.pitchBad > LIMITS.pitchBad) why.push(`pitch unsupported on ${(summary.pitchBad * 100).toFixed(1)}% of notes (limit ${LIMITS.pitchBad * 100}%)`);
  if (summary.own > LIMITS.own) why.push(`rows suspect by their own evidence ${(summary.own * 100).toFixed(1)}% (limit ${LIMITS.own * 100}%)`);
  if (summary.suspect > LIMITS.most) why.push(`suspect rows with their neighbours ${(summary.suspect * 100).toFixed(1)}% (limit ${LIMITS.most * 100}%)`);
  return why;
}
export function writeItem(item, why = []) {
  const bucket = why.length ? 'quarantine' : item.licenseUse !== 'ok' ? 'held-licence' : item.split; const dir = join(BENCH, bucket, item.set); mkdirSync(dir, { recursive: true });
  if (why.length) item.quarantine = why;
  for (const b of ['design', 'exam', 'fresh', 'cross', 'quarantine', 'held-licence']) if (b !== bucket) rmSync(join(BENCH, b, item.set, `${item.id}.json`), { force: true });
  writeFileSync(join(dir, `${item.id}.json`), JSON.stringify(item)); return bucket;
}
export function dropItem(set, id) { for (const b of ['design', 'exam', 'fresh', 'cross', 'quarantine', 'held-licence']) rmSync(join(BENCH, b, set, `${id}.json`), { force: true }); }
export function attachAudit(item, truthRows, audit) {
  truthRows.forEach((t, i) => { const o = audit.rows[i]; t.audit = { pitch: o.pitch, onset: o.onset, offMs: o.off === null ? null : Math.round(o.off * 1000) }; if (o.suspect) t.suspect = true; });
  item.audit = audit.summary; return item;
}
// One section per set inside SPLITS.md, replaced in place; other agents' sections are left alone.
export function writeSplitSection(name, text) {
  mkdirSync(BENCH, { recursive: true }); const f = join(BENCH, 'SPLITS.md'); const a = `<!-- begin ${name} -->`, z = `<!-- end ${name} -->`;
  let s = existsSync(f) ? readFileSync(f, 'utf8') : '# Splits of the sync bench\n\n'; const block = `${a}\n${text.trim()}\n${z}`;
  s = s.includes(a) ? s.slice(0, s.indexOf(a)) + block + s.slice(s.indexOf(z) + z.length) : `${s.trimEnd()}\n\n${block}\n`; writeFileSync(f, s);
}
export function table(rows) { return rows.map((r) => r.join('\t')).join('\n'); }
export { existsSync, readdirSync, readFileSync, join, mkdirSync };
