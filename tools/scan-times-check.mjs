// WHO REFUSES A TAKE ON A SCANNED PAGE, AND WHAT A PRESS THEN GETS, asked with the take's AUDIO (tools/scan-match-check.mjs
// asks the pairing alone, with heard notes and no audio): the scan aligner option of scan-clicks.js against the pairings.
//
//   node tools/scan-times-check.mjs --out FILE [--cond vector,...] [--own 2217,...] [--reads DIR] [--foreign ITEMS.txt]
//                                   [--no-parts] [--no-loops] [--kinds right,wrong,...] [--names clef,wild] [--hybrid]
//   node tools/scan-times-check.mjs --table A.json,B.json,...       the tables from saved runs
//
// DESIGN SPLIT ONLY (Suite 3, 2217-2222): it will not run anything else.
// Needs what tools/e2e-click.mjs leaves in ~/data/sheets/cache (heard notes) and page readings (--reads), the MusicNet wavs,
// and for --foreign a list of sync-bench item files (their `wav`).
//
// EACH CASE is a take (audio + the notes the app heard in it) and a page (its heads as read). Asked of each:
//   old       pairNotes as it was ('old' pairing): placed or refused
//   path      pairNotes with { match: 'path' } (scan-match.js): placed or refused
//   J-<names> scan-clicks.js, aligner 'jumps', refuse 'jumps' (the path's belief alone): the path believes a run of it
//   from those: both-<names> = path AND J (refuse 'both', the default of the jumps option); either-<names> = path OR J
// On the kinds that are the right music (right, right-N, loop) the press times are scored too: of the sounds of the take's
// own sure heads in the excerpt, the share some time of the head lands on (from 30 ms before the note to the next one), for
// the old press (path pairing) and for jumps (refuse 'both' and 'jumps').
//
// KINDS (as scan-match-check.mjs, with audio):
//   right     the take on the pages of its movement (suite: the whole suite)
//   overlap   another movement's take on pages that carry part of that movement too: counted on its own
//   wrong     another movement of the suite on pages that carry none of it; rest: the suite without the take's pages
//   key       the PAGE moved by 1, 4, 6, 7, 8, 9, 10 or 11 semitones either way (the audio cannot be moved here; moving the
//             page is the same question to both pairings and to the path, which listens for the page's pitches)
//   shuffle   the take's notes (main voice) in blocks of 3, 8 or 16 in a scrambled order, the AUDIO spliced the same way
//             (each note from its start to the next one's); back8 = the notes backwards, in blocks of 8
//   shuffle32 blocks of 32: whole phrases of the right music (not wrong; counted on its own)
//   pages     the page's heads in a scrambled order
//   foreign   a take of another piece (sync-bench design items), its own audio
//   -200 -80 -40 -20  a stretch of that many notes of the take (audio cut from 30 ms before the first to 30 ms after the last)
//   loop      PRACTICE: a phrase of 8, 12 or 16 notes played 3, 4 or 6 times, the audio of the phrase repeated with 0.3 s of
//             silence between passes (from a tenth, half and nine tenths in); wrong-loop, foreign-loop the same of other music.
//             The passes are copies: a real player's passes differ more.
// The heard notes of a cut or spliced take are the app's notes of the whole take moved with their audio, not heard again.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { headsOf, pairNotes } from '../src/ui/scan-view.js';
import { syncTake } from '../src/analysis/scan-sync.js';
import { scanClicks } from '../src/analysis/scan-clicks.js';
import { frameEvidence } from '../src/analysis/gap-path.js';

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const flag = (n, d) => (has(n) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const finite = Number.isFinite;
const EARLY = 0.03;

// --- tables from saved runs -----------------------------------------------------------------------------------------
if (has('table')) {
  const rows = flag('table').split(',').flatMap((f) => JSON.parse(readFileSync(f, 'utf8')));
  const names = [...new Set(rows.flatMap((r) => Object.keys(r.J ?? {})))];
  const conds = [...new Set(rows.map((r) => r.cond))];
  const kinds = [...new Set(rows.map((r) => r.kind))];
  const routes = ['old', 'path', ...names.flatMap((n) => [`J-${n}`, `both-${n}`, `either-${n}`])];
  const yes = (r, route) => (route === 'old' ? r.old : route === 'path' ? r.path : route.startsWith('J-') ? r.J[route.slice(2)]
    : route.startsWith('both-') ? r.path && r.J[route.slice(5)] : r.path || r.J[route.slice(7)]);
  console.log(`accepted (any head given a time / take placed), of how many; ${conds.join(', ')} pooled, then each`);
  console.log(`  ${'kind'.padEnd(13)} ${'n'.padStart(5)}  ${routes.map((r) => r.padStart(10)).join('')}`);
  for (const kind of kinds) {
    for (const cond of ['all', ...conds]) {
      const q = rows.filter((r) => r.kind === kind && (cond === 'all' || r.cond === cond));
      if (!q.length) continue;
      console.log(`  ${(cond === 'all' ? kind : `  ${cond}`).padEnd(13)} ${String(q.length).padStart(5)}  ${routes.map((rt) => String(q.filter((r) => yes(r, rt)).length).padStart(10)).join('')}`);
    }
  }
  // the press on the right music: sounds landed on, pooled by sounds
  const scored = rows.filter((r) => r.score);
  const keys = [...new Set(scored.flatMap((r) => Object.keys(r.score)))];
  console.log('\nright music: of the sounds of the sure heads in the excerpt, % landed on by some time of the head (all sounds); heads with every sound right (n of sounds, heads)');
  const group = (r) => (r.kind.startsWith('right-') ? r.kind : r.kind === 'loop' ? `loop ${r.who.split(':')[1].split('x')[0]}-note` : r.kind);
  for (const g of [...new Set(scored.map(group))]) {
    for (const cond of ['all', ...conds]) {
      const q = scored.filter((r) => group(r) === g && (cond === 'all' || r.cond === cond));
      if (!q.length) continue;
      const sum = (k, f) => q.reduce((a, r) => a + (r.score[k]?.[f] ?? 0), 0);
      const n = sum(keys[0], 'sounds');
      console.log(`  ${(cond === 'all' ? g : `  ${cond}`).padEnd(16)} sounds ${String(n).padStart(6)}  ${keys.map((k) => `${k} ${(100 * sum(k, 'ok') / (n || 1)).toFixed(1)}`).join('  ')}`);
    }
  }
  process.exit(0);
}

// --- the cases ------------------------------------------------------------------------------------------------------
const SHEETS = join(homedir(), 'data/sheets');
const AUDIO = join(homedir(), 'data/musicnet-cello/musicnet');
const truth = JSON.parse(readFileSync(join(SHEETS, 'truth.json'), 'utf8'));
if (flag('set', 'design') !== 'design') throw new Error('design only');
const recs = Object.keys(truth.recs).filter((r) => truth.recs[r].split === 'design');
const owns = has('own') ? flag('own').split(',') : recs;
for (const r of owns) if (truth.recs[r]?.split !== 'design') throw new Error(`${r} is not a design movement`);
const READS = flag('reads', join(SHEETS, 'cache'));
const NAMES = flag('names', 'clef,wild').split(',');
const KINDS = has('kinds') ? new Set(flag('kinds').split(',')) : null;
const want = (kind) => !KINDS || KINDS.has(kind) || KINDS.has(kind.replace(/-\d+$/, '').replace(/^wrong-|^foreign-/, ''));

function readWav(path) {
  const b = readFileSync(path);
  let p = 12; let fmt = null;
  while (p + 8 <= b.length) {
    const tag = b.toString('ascii', p, p + 4); const size = b.readUInt32LE(p + 4);
    if (tag === 'fmt ') { fmt = { f: b.readUInt16LE(p + 8), ch: b.readUInt16LE(p + 10), sr: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) }; if (fmt.f === 0xfffe) fmt.f = b.readUInt16LE(p + 32); }
    else if (tag === 'data') {
      const bytes = fmt.bits / 8; const n = Math.floor(Math.min(size, b.length - p - 8) / (bytes * fmt.ch));
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let c = 0; c < fmt.ch; c++) {
          const o = p + 8 + (i * fmt.ch + c) * bytes;
          s += fmt.f === 3 ? b.readFloatLE(o) : fmt.bits === 24 ? b.readIntLE(o, 3) / 8388608 : fmt.bits === 32 ? b.readInt32LE(o) / 2147483648 : b.readInt16LE(o) / 32768;
        }
        out[i] = s / fmt.ch;
      }
      return { samples: out, sampleRate: fmt.sr };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error(`no data in ${path}`);
}
const wavOf = (rec) => ['train', 'test'].map((s) => join(AUDIO, `${s}_data/${rec}.wav`)).find(existsSync);

// FRAME EVIDENCE OF A SUBSET OF PITCHES IS THE SUPERSET'S ROWS: each pitch is put on its own 0..1 scale and the frame is the
// same whatever pitches are asked; only the strongest and second strongest pitch of each frame depend on the set, and they
// are worked out again here. Checked against frameEvidence itself on the first case (`--check-evidence`).
const LO = 24; const HI = 100;
function evidenceSource(audio) {
  let all = null;
  return (pitches) => {
    if (pitches[0] < LO || pitches[pitches.length - 1] > HI) return frameEvidence(audio.samples, audio.sampleRate, pitches);
    all ??= frameEvidence(audio.samples, audio.sampleRate, Array.from({ length: HI - LO + 1 }, (_, i) => LO + i));
    const ev = pitches.map((m) => all.ev[m - LO]);
    const frames = all.frames;
    const top1 = new Float32Array(frames); const top1row = new Int32Array(frames).fill(-1); const top2 = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
      let a = -1; let ar = -1; let b = -1;
      for (let p = 0; p < ev.length; p++) { const v = ev[p][f]; if (v > a) { b = a; a = v; ar = p; } else if (v > b) b = v; }
      top1[f] = Math.max(0, a); top1row[f] = ar; top2[f] = Math.max(0, b);
    }
    return { ...all, ev, midis: pitches, top1, top1row, top2, tops: pitches.map((m) => all.tops[m - LO]), bottoms: pitches.map((m) => all.bottoms[m - LO]) };
  };
}
if (has('check-evidence')) {
  const audio = readWav(wavOf(recs[0]));
  audio.samples = audio.samples.subarray(0, audio.sampleRate * 40);
  const pitches = [40, 43, 47, 48, 50, 52, 55, 57, 59, 60, 62, 64, 67];
  const a = frameEvidence(audio.samples, audio.sampleRate, pitches); const b = evidenceSource(audio)(pitches);
  let worst = 0;
  for (const k of ['flux', 'top1', 'top1row', 'top2']) for (let i = 0; i < a[k].length; i++) worst = Math.max(worst, Math.abs(a[k][i] - b[k][i]));
  for (let p = 0; p < pitches.length; p++) for (let i = 0; i < a.ev[p].length; i++) worst = Math.max(worst, Math.abs(a.ev[p][i] - b.ev[p][i]));
  console.log(`superset evidence against frameEvidence on ${pitches.length} pitches, 40 s: largest difference ${worst}`);
  process.exit(worst === 0 ? 0 : 1);
}

// A piece of audio and its heard notes, made of pieces of a take: [{ from, to }] seconds, laid end to end with `gap` s of
// silence after each (30 ms fades at the cuts).
function splice(audio, heard, pieces, gap = 0) {
  const sr = audio.sampleRate; const fade = Math.round(0.03 * sr);
  const len = pieces.reduce((n, p) => n + Math.round((p.to - p.from) * sr) + Math.round(gap * sr), 0);
  const out = new Float32Array(len);
  const notes = [];
  let at = 0;
  for (const { from, to } of pieces) {
    const a = Math.max(0, Math.round(from * sr)); const n = Math.min(audio.samples.length - a, Math.round((to - from) * sr));
    for (let i = 0; i < n; i++) out[at + i] = audio.samples[a + i] * Math.min(1, i / fade, (n - 1 - i) / fade);
    const shift = at / sr - from;
    for (const h of heard) if (h.start >= from && h.start < to) notes.push({ ...h, start: h.start + shift, end: Math.min(h.end, to) + shift });
    at += Math.max(0, n) + Math.round(gap * sr);
  }
  return { audio: { samples: out, sampleRate: sr }, heard: notes };
}

const scramble = (list, size, salt = 11) => {
  const b = []; for (let i = 0; i < list.length; i += size) b.push(list.slice(i, i + size));
  let seed = salt; for (let i = b.length - 1; i > 0; i--) { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; const k = Math.floor((seed / 4294967296) * (i + 1)); [b[i], b[k]] = [b[k], b[i]]; }
  return b.flat();
};

// which truth head each read head is (tools/e2e-click.mjs `match`)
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

// The sounds of the take's own sure heads inside [from, to) of the take, where each lands in the made audio: `maps` =
// [{ from, to, at }] pieces (the made audio's clock = take time - from + at). One entry per sound: [readHead, t0, t1].
function expected(truthHeads, t2d, maps) {
  const out = [];
  truthHeads.forEach((h, ti) => {
    if (!h.mine || !h.sure || !t2d.has(ti)) return;
    for (const o of h.occ) for (const m of maps) if (o.t >= m.from && o.t < m.to) out.push([t2d.get(ti), o.t - m.from + m.at, Math.min(o.next, m.to) - m.from + m.at]);
  });
  return out;
}
const scoreTimes = (clicks, sounds) => {
  const timesOf = (c) => (c?.times ? c.times.map((t) => t.start) : c ? [c.start] : []);
  return { sounds: sounds.length, ok: sounds.filter(([di, a, b]) => timesOf(clicks[di]).some((t) => t >= a - EARLY && t < b)).length };
};

const rows = [];
function ask({ cond, kind, pages, who, heads, audio, heard, evidenceOf, sounds = null }) {
  const notes = heard.filter((n) => finite(n.midi));
  const t0 = performance.now();
  const old = pairNotes(heads, notes);
  const pathPairing = pairNotes(heads, notes, { match: 'path' });
  const row = { cond, kind, pages, who, n: notes.length, heads: heads.length, secs: audio.samples.length / audio.sampleRate, old: !!old.placed, path: !!pathPairing.placed, J: {}, ms: {} };
  const bridge = syncTake({ heads, played: notes, pairing: pathPairing });
  const score = sounds ? {} : null;
  if (sounds) score['press-path'] = scoreTimes(scanClicks({ heads, bridge, pairing: pathPairing }), sounds);
  // --hybrid: the press with aligner 'hybrid' under BOTH pairings, and today's press under the old pairing (the app's default
  // pairing, aligner-option.js loadPairing): what the scan aligner choice changes where each pairing places the take
  if (sounds && has('hybrid')) {
    const oldBridge = syncTake({ heads, played: notes, pairing: old });
    const hybrid = { aligner: 'hybrid', audio, heard: notes, evidenceOf };
    score['press-old'] = scoreTimes(scanClicks({ heads, bridge: oldBridge, pairing: old }), sounds);
    score['hybrid-old'] = scoreTimes(scanClicks({ heads, bridge: oldBridge, pairing: old, options: hybrid }), sounds);
    score['hybrid-path'] = scoreTimes(scanClicks({ heads, bridge, pairing: pathPairing, options: hybrid }), sounds);
  }
  row.ms.pairings = performance.now() - t0;
  for (const names of NAMES) {
    const t1 = performance.now();
    let believed = false;
    const clicks = scanClicks({ heads, bridge, pairing: pathPairing, options: { aligner: 'jumps', refuse: 'jumps', names, audio, heard: notes, evidenceOf, onStats: (st) => { believed = st.runs.length > 0; row.q ??= {}; row.q[names] = { quality: st.quality ?? null, runs: st.runs.length, notes: st.runs.reduce((a, r) => a + (r.count ?? 0), 0) }; } } });
    row.ms[names] = performance.now() - t1;
    // ACCEPTED = the path believes some run of it (`believe`); `timed` = some head got a time (what a press would show)
    row.J[names] = believed;
    row.timed ??= {};
    row.timed[names] = clicks.some((c) => finite(c?.start));
    if (sounds) {
      score[`J-${names}`] = scoreTimes(clicks, sounds);
      score[`both-${names}`] = row.path ? score[`J-${names}`] : { sounds: sounds.length, ok: 0 };
    }
  }
  if (score) row.score = score;
  rows.push(row);
}

const heardOf = (rec) => JSON.parse(readFileSync(join(SHEETS, `cache/heard-${rec}.json`), 'utf8')).filter((n) => finite(n.midi));
const takes = new Map();
const takeOf = (rec) => {
  if (!takes.has(rec)) { const audio = readWav(wavOf(rec)); takes.set(rec, { audio, heard: heardOf(rec), evidenceOf: evidenceSource(audio) }); }
  return takes.get(rec);
};
const foreign = has('foreign') ? readFileSync(flag('foreign'), 'utf8').split('\n').filter(Boolean).map((f) => JSON.parse(readFileSync(f, 'utf8'))) : [];
for (const f of foreign) if (f.split !== 'design' || f.licenseUse !== 'ok') throw new Error(`${f.id}: not a design item with an ok licence`);
const foreignHeard = flag('foreign-heard', null);
const LOOPS = [8, 12, 16].flatMap((len) => [3, 4, 6].map((times) => [len, times]));
// a stretch of `len` notes from `at` of the way in: pieces and the take-time window
const stretch = (heard, at, len) => {
  const m = heard.filter((n) => !n.chord); const from = Math.floor(Math.max(0, m.length - len) * at);
  const part = m.slice(from, from + len); if (part.length < len) return null;
  return { from: Math.max(0, part[0].start - 0.03), to: part[part.length - 1].end + 0.03 };
};
const log = (...a) => console.log(...a);

for (const cond of flag('cond', 'vector,raster,photo-soft,photo,suite').split(',')) {
  for (const own of cond === 'suite' ? owns.slice(0, 1) : owns) {
    const R = truth.recs[own]; const S = truth.suites[R.suite];
    const read = JSON.parse(readFileSync(join(READS, cond === 'suite' ? `read-${R.suite}-suite.json` : `read-${own}-${cond}.json`), 'utf8'));
    const heads = headsOf(read.layout);
    const pagesOf = cond === 'suite' ? Array.from({ length: S.pages }, (_, i) => i) : R.pages;
    for (const who of recs) {
      const W = truth.recs[who];
      const shares = cond === 'suite' || R.pages.some((p) => W.pages.includes(p));
      const kind = cond === 'suite' || who === own ? 'right' : shares ? 'overlap' : 'wrong';
      const take = takeOf(who);
      // the truth of the take `who` on this page, for scoring the right music
      const mine = new Set(W.mvs);
      const truthHeads = S.heads.filter((h) => pagesOf.includes(h.page)).map((h) => ({ ...h, p: pagesOf.indexOf(h.page), mine: mine.has(h.mv) }));
      const { t2d } = kind === 'right' ? match(truthHeads, read.placed, heads) : { t2d: null };
      const scored = (maps) => (kind === 'right' ? expected(truthHeads, t2d, maps) : null);
      const pages = cond === 'suite' ? 'suite' : own;
      if (want(kind)) ask({ cond, kind, pages, who, heads, ...take, sounds: scored([{ from: 0, to: Infinity, at: 0 }]) });
      if (cond === 'suite' && want('rest')) {
        const keep = heads.map((h, i) => i).filter((i) => !W.pages.includes(heads[i].page));
        ask({ cond, kind: 'rest', pages: 'suite', who, heads: keep.map((i) => heads[i]), ...take });
      }
      if (cond !== 'suite' && !has('no-parts')) {
        for (const len of [200, 80, 40, 20]) for (const at of [0.1, 0.5, 0.9]) {
          if (!want(`${kind}-${len}`)) continue;
          const s = stretch(take.heard, at, len); if (!s) continue;
          const made = splice(take.audio, take.heard, [s]);
          ask({ cond, kind: `${kind}-${len}`, pages: own, who: `${who}@${at}`, heads, ...made, evidenceOf: evidenceSource(made.audio), sounds: scored([{ ...s, at: 0 }]) });
        }
      }
      if (cond !== 'suite' && !has('no-loops') && kind !== 'overlap' && want(kind === 'right' ? 'loop' : 'wrong-loop')) {
        for (const at of kind === 'right' ? [0.1, 0.5, 0.9] : [0.5]) for (const [len, times] of LOOPS) {
          const s = stretch(take.heard, at, len); if (!s) continue;
          const span = s.to - s.from + 0.3;
          const made = splice(take.audio, take.heard, Array.from({ length: times }, () => s), 0.3);
          const maps = Array.from({ length: times }, (_, k) => ({ ...s, at: k * span }));
          ask({ cond, kind: kind === 'right' ? 'loop' : 'wrong-loop', pages: own, who: `${who}@${at}:${len}x${times}`, heads, ...made, evidenceOf: evidenceSource(made.audio), sounds: scored(maps) });
        }
      }
      if (kind !== 'right') continue;
      if (want('key')) {
        for (const by of [1, 4, 6, 7, 8, 9, 10, 11].flatMap((k) => [k, -k])) {
          const moved = heads.map((h) => ({ ...h, midi: finite(h.midi) ? h.midi - by : h.midi, matchMidi: finite(h.matchMidi) ? h.matchMidi - by : h.matchMidi }));
          ask({ cond, kind: 'key', pages, who: `${who}${by > 0 ? '+' : ''}${by}`, heads: moved, ...take });
        }
      }
      const main = take.heard.filter((n) => !n.chord);
      const reordered = (order) => splice(take.audio, main, order.map((i) => ({ from: main[i].start, to: i + 1 < main.length ? Math.max(main[i].end, main[i + 1].start) : main[i].end })));
      const idx = main.map((_, i) => i);
      if (want('shuffle')) {
        for (const size of [3, 8, 16]) { const made = reordered(scramble(idx, size)); ask({ cond, kind: 'shuffle', pages, who: `${who}/${size}`, heads, ...made, evidenceOf: evidenceSource(made.audio) }); }
        const made = reordered(scramble(idx.slice().reverse(), 8));
        ask({ cond, kind: 'shuffle', pages, who: `${who}/back8`, heads, ...made, evidenceOf: evidenceSource(made.audio) });
      }
      if (want('shuffle32')) { const made = reordered(scramble(idx, 32)); ask({ cond, kind: 'shuffle32', pages, who: `${who}/32`, heads, ...made, evidenceOf: evidenceSource(made.audio) }); }
      if (want('pages')) ask({ cond, kind: 'pages', pages, who, heads: scramble(heads, 1, 5), ...take });
    }
    for (const f of foreign) {
      if (!want('foreign') && !want('foreign-loop')) break;
      if (!takes.has(f.id)) {
        const audio = readWav(f.wav);
        takes.set(f.id, { audio, heard: JSON.parse(readFileSync(join(foreignHeard, `${f.id}.json`), 'utf8')).filter((n) => finite(n.midi)), evidenceOf: evidenceSource(audio) });
      }
      const { audio, heard, evidenceOf } = takes.get(f.id);
      if (heard.length < 20) continue;
      if (want('foreign')) ask({ cond, kind: 'foreign', pages: cond === 'suite' ? 'suite' : own, who: f.id, heads, audio, heard, evidenceOf });
      if (cond !== 'suite' && !has('no-loops') && want('foreign-loop')) {
        for (const [len, times] of [[12, 4], [8, 6], [16, 3]]) {
          const s = stretch(heard, 0.5, len); if (!s) continue;
          const made = splice({ samples: audio.samples, sampleRate: audio.sampleRate }, heard, Array.from({ length: times }, () => s), 0.3);
          ask({ cond, kind: 'foreign-loop', pages: own, who: `${f.id}:${len}x${times}`, heads, ...made, evidenceOf: evidenceSource(made.audio) });
        }
      }
    }
    log(`${cond} ${own}: ${rows.length} cases so far`);
    if (flag('out')) writeFileSync(flag('out'), JSON.stringify(rows));
  }
}
if (flag('out')) writeFileSync(flag('out'), JSON.stringify(rows));
