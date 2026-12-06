// SYNC TRUTH — one end-to-end measurement of "is the recording lined up with the
// notes", in the configuration the app really runs, at the tempi people really
// play, with the sound a bow really makes. Node only: no browser, no camera, no
// microphone, no server.
//
//   npm run sync:truth                       the default grid (see the header it prints)
//   npm run sync:truth -- --quick            a smaller corpus, for a first look
//   npm run sync:truth -- --notes 96         more notes per score (default 48)
//   npm run sync:truth -- --beats 20         the first N beats of each score, same notes at every tempo (default 20)
//   npm run sync:truth -- --workers 6        worker processes for the grid
//   npm run sync:truth -- --seed 7           the base seed; two seeds are run, seed and seed+1
//   npm run sync:truth -- --charts <dir>     where the two PNGs go
//   npm run sync:truth -- --sr 48000         the sample rate (the phone's is usually 48000)
//
// WHY IT EXISTS
//
// Every sync instrument in this repo measures ONE link of the chain on a
// convenient input: `audio:fast` is a clean scale through the OLD analyzer
// configuration, `score:sync` is the aligner fed notes that were never audio at
// all, `scan:align` is the pairing with pitches handed to it. The complaint is
// about the whole chain — a recording at some tempo, through the analyzer the
// app really uses, into the aligner, onto a note — so this runs the whole chain
// and says, for EVERY score note, what became of it:
//
//   never heard      no sound the segmenter reported was near this note's onset
//   merged           the note's onset sits inside a longer note the segmenter reported
//   wrong head       a sound WAS heard for it, but the aligner put it on another note
//   wrong pitch      paired to the right head but heard at another pitch
//   >60 / >30 ms     paired to the right head, onset reported that far from the truth
//   correct          right head, right pitch, onset within 30 ms
//
// THE TRUTH is the render. The audio is built from the score and a tempo map, so
// every note's true onset is known to the sample, and "which heard note belongs
// to which score note" is settled by TIME (nearest onset, one to one) before the
// aligner is asked anything — the aligner is then judged against that, it is
// never the judge.
//
// WHAT IS DELIBERATELY NOT HERE: no gate (nothing exits non-zero for a number),
// no fixture written, no existing tool or test touched. The render function is
// factored from the two copies that already exist (tools/fast-check.mjs `scale`
// and tests/onset.test.js `play`) and the self-check below proves it still
// reproduces `audio:fast` and `score:sync` before anything else is believed.
import { readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync, spawn } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Analyzer } from '../src/audio/analyzer.js';
import { NoteSegmenter } from '../src/analysis/notes.js';
import { parseScore } from '../src/analysis/musicxml.js';
import { alignScore } from '../src/analysis/align-score.js';
import { scoreTiming } from '../src/analysis/score-timing.js';
import { timeStretch } from '../src/audio/stretch.js';

const ROOT = new URL('..', import.meta.url).pathname;
const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const flag = (n, d) => (has(n) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const SR = Number(flag('sr', 44100));
const SEED = Number(flag('seed', 7));
const SEEDS = [SEED, SEED + 1];
const QUICK = has('quick');
const NOTES = Number(flag('notes', QUICK ? 24 : 48));
const STUDY_DIR = flag('dir', `${process.env.HOME}/Downloads/cello-studies`);
const CHARTS = flag('charts', join(tmpdir(), 'sync-truth-charts'));
const SKIP = (flag('skip', '') || '').split(',');
const WORKER = flag('worker', null);
const BEATS = Number(flag('beats', QUICK ? 10 : 20));
const log = (...a) => console.log(...a);
const err = (...a) => process.stderr.write(`${a.join(' ')}\n`);

// ---------------------------------------------------------------------------
// the two analyzer configurations
//
// PRODUCTION is what a take is analysed with: src/main.js:367, inside
// `beginCapture`, which is the one function both doors (the Record tab's
// button, main.js:906, and the tuner's listen, main.js:478) go through:
//     analyzer = new Analyzer(session.sampleRate, { dual: true, hopSize: 512 });
// and the segmenter beside it, main.js:330, is `new NoteSegmenter({ a4, ...segmentation() })`
// whose strings profile is empty, so the segmenter's defaults. OLD is the
// configuration `audio:fast`, tests/onset.test.js and most of the earlier
// numbers in the handover were measured in: dual:false, hop 1024.
// ---------------------------------------------------------------------------
const CONFIGS = {
  old: { label: 'old  dual:false hop1024', opts: { windowSize: 4096, hopSize: 1024 } },
  prod: { label: 'prod dual:true  hop512 ', opts: { dual: true, hopSize: 512 } },
};

function hear(samples, config, collect = null) {
  const analyzer = new Analyzer(SR, CONFIGS[config].opts);
  const segmenter = new NoteSegmenter();
  const heard = [];
  const CHUNK = 512;
  for (let at = 0; at < samples.length; at += CHUNK) {
    for (const reading of analyzer.push(samples.subarray(at, Math.min(samples.length, at + CHUNK)))) {
      collect?.push(reading);
      for (const n of segmenter.push(reading)) heard.push(n);
    }
  }
  for (const n of segmenter.flush()) heard.push(n);
  return heard;
}

// ---------------------------------------------------------------------------
// seeded randomness
// ---------------------------------------------------------------------------
function mulberry(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// the corpus
// ---------------------------------------------------------------------------
// None of the 32 engraved studies contains a repeated pitch or a repeat sign
// (checked: 0 of 32), so a "repeat-heavy" study does not exist. The repeat cases
// come from recognised-page (24 repeated pitches in 188 notes) and printed-part
// (13 in 72), and from SYNTH-REPEATS below, which is built in memory (no
// fixture is written) so that there are runs of the same pitch at semiquaver
// speed and a real repeat sign (pass > 0).
function synthRepeatsXml() {
  const n = (step, oct, dur, type) => `<note><pitch><step>${step}</step><octave>${oct}</octave></pitch><duration>${dur}</duration><voice>1</voice><type>${type}</type></note>`;
  const bar1 = [['G', 3], ['A', 3], ['B', 3], ['C', 4]].flatMap(([s, o]) => [1, 2, 3, 4].map(() => n(s, o, 1, '16th')));
  const bar2 = [['D', 4], ['E', 4], ['F', 4], ['G', 4]].flatMap(([s, o]) => [1, 2].map(() => n(s, o, 2, 'eighth')));
  return `<?xml version="1.0"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>x</part-name></score-part></part-list>
<part id="P1">
<measure number="1"><attributes><divisions>4</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>
<barline location="left"><repeat direction="forward"/></barline>${bar1.join('')}</measure>
<measure number="2">${bar2.join('')}<barline location="right"><repeat direction="backward"/></barline></measure>
<measure number="3">${n('C', 4, 16, 'whole')}</measure>
</part></score-partwise>`;
}

function loadCorpus() {
  const studiesAll = existsSync(STUDY_DIR)
    ? readdirSync(STUDY_DIR).filter((f) => f.endsWith('.musicxml')).sort() : [];
  const wantStudies = QUICK
    ? ['C-major-scale', 'A-minor-arpeggio']
    : ['C-major-scale', 'A-minor-arpeggio', 'G-major-thirds', 'Eb-major-scale', 'D-minor-scale', 'F-major-arpeggio'];
  const files = [
    { name: 'recognised-page', xml: readFileSync(`${ROOT}test/fixtures/recognised-page.musicxml`, 'utf8') },
    { name: 'printed-part', xml: readFileSync(`${ROOT}test/fixtures/printed-part.musicxml`, 'utf8') },
    { name: 'synth-repeats', xml: synthRepeatsXml() },
  ];
  for (const s of wantStudies) {
    if (studiesAll.includes(`${s}.musicxml`)) files.push({ name: s, xml: readFileSync(join(STUDY_DIR, `${s}.musicxml`), 'utf8') });
  }
  return files.map((f) => {
    let notes = parseScore(f.xml, { partIndex: 0, steadyBars: true }).notes;
    // A grace note has no length to hear. Dropped from the score so that the
    // score and the audio are the same notes.
    notes = notes.filter((x) => x.durBeats > 0).slice(0, NOTES);
    return { name: f.name, notes, repeats: notes.some((x) => x.pass > 0) };
  });
}

// ---------------------------------------------------------------------------
// the tempo map: beats -> seconds
// ---------------------------------------------------------------------------
const LEAD = 0.4;
const TEMPOS = [
  { name: '40', kind: 'const', bpm: 40 },
  { name: '84', kind: 'const', bpm: 84 },
  { name: '120', kind: 'const', bpm: 120 },
  { name: '200', kind: 'const', bpm: 200 },
  { name: 'ramp84>132', kind: 'ramp', from: 84, to: 132 },
  { name: 'step84>120', kind: 'step', from: 84, to: 120 },
  { name: 'jit120', kind: 'const', bpm: 120, jitter: [0.010, 0.030] },
];

function tempoMap(spec, notes, rand) {
  const last = notes.at(-1);
  const total = Math.max(1, last.onsetBeats + last.durBeats);
  let at;
  if (spec.kind === 'const') at = (b) => (b * 60) / spec.bpm;
  else if (spec.kind === 'ramp') {
    // bpm rises linearly with the BEAT; seconds are the integral of 60/bpm. Not
    // a warped clock — the same integral score:sync uses for "speeding up".
    const k = (spec.to - spec.from) / total;
    at = (b) => (60 / k) * Math.log((spec.from + k * b) / spec.from);
  } else {
    const switchAt = total / 2;
    at = (b) => (b <= switchAt ? (b * 60) / spec.from : (switchAt * 60) / spec.from + ((b - switchAt) * 60) / spec.to);
  }
  const t0 = notes.map((n) => LEAD + at(n.onsetBeats));
  const nominal = notes.map((n) => at(n.onsetBeats + n.durBeats) - at(n.onsetBeats));
  if (spec.jitter) {
    // 10 to 30 ms either side, never more than a third of the gap to a
    // neighbour so a fast run cannot be reordered by its own wobble.
    for (let i = 0; i < t0.length; i++) {
      const gapPrev = i > 0 ? t0[i] - t0[i - 1] : Infinity;
      const gapNext = i < t0.length - 1 ? t0[i + 1] - t0[i] : Infinity;
      const room = Math.min(gapPrev, gapNext) / 3;
      const mag = spec.jitter[0] + rand() * (spec.jitter[1] - spec.jitter[0]);
      t0[i] += (rand() < 0.5 ? -1 : 1) * Math.min(mag, Number.isFinite(room) ? room : mag);
    }
  }
  // the note's own length: its notated length, but never past the next onset
  const dur = nominal.map((d, i) => (i < t0.length - 1 ? Math.max(0.02, Math.min(d, t0[i + 1] - t0[i])) : d));
  return notes.map((n, i) => ({ midi: n.midi, t0: t0[i], dur: dur[i], id: n.id }));
}

// ---------------------------------------------------------------------------
// THE ONE RENDER FUNCTION — factored from tools/fast-check.mjs `scale` and
// tests/onset.test.js `play`.
//
//   notes: [{ midi, t0, dur }]   t0 the true onset (s), dur the note's whole length (s)
//   timbre: 'fast'   sine + a half-amplitude 2nd harmonic: fast-check's default
//           'sine'   a pure sine: tests/onset.test.js
//           'bowed'  8 harmonics, vibrato, a bowed string
//           'weak'   a weak fundamental (8%) under strong 2nd..6th: a small body, a phone speaker
//   mode:   'gap'    each note its own sound with `gap` of its length silent at the end
//           'legato' notes that abut are ONE tone whose pitch steps (phase runs through)
//           'dip'    legato, but the loudness dips to 40% for ~25 ms across each boundary
//   exact:  notes carry `len` in samples (selfcheck), taken instead of dur*(1-gap)
// ---------------------------------------------------------------------------
const TIMBRES = {
  fast: { amps: [1, 0.5], vib: 0, gain: 0.5 },
  sine: { amps: [1], vib: 0, gain: 0.5 },
  bowed: { amps: [1, 0.8, 0.6, 0.45, 0.3, 0.2, 0.13, 0.08], vib: 0.2, gain: 0.5 / 2.4 },
  weak: { amps: [0.08, 1, 0.8, 0.55, 0.35, 0.2], vib: 0.2, gain: 0.5 / 1.8 },
};

function renderTake(notes, { timbre = 'bowed', mode = 'gap', gap = 0.12, seed = 1, tail = 0.6 } = {}) {
  const T = TIMBRES[timbre];
  const rand = mulberry(seed * 977 + 13);
  const vibPhase = rand() * 2 * Math.PI;
  const end = Math.max(...notes.map((n) => n.t0 + n.dur));
  const out = new Float32Array(Math.ceil((end + tail) * SR));
  const hzOf = (m) => 440 * 2 ** ((m - 69) / 12);
  const ATTACK = SR * 0.004;
  const RELEASE = SR * 0.01;
  const legato = mode === 'legato' || mode === 'dip';

  // segments: a run of notes that are one tone
  const segs = [];
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    const abut = legato && segs.length && Math.abs(n.t0 - (notes[i - 1].t0 + notes[i - 1].dur)) < 0.006;
    if (abut) {
      const s = segs.at(-1);
      s.notes.push(n);
      s.to = Math.round((n.t0 + n.dur) * SR);
    } else {
      const from = Math.round(n.t0 * SR);
      const len = n.len ?? Math.round(n.dur * (legato ? 1 : 1 - gap) * SR);
      segs.push({ notes: [n], from, to: from + len });
    }
  }

  for (const seg of segs) {
    const len = seg.to - seg.from;
    const closed = seg.notes.length === 1 && T.vib === 0;
    let phase = 0;
    let which = 0;
    const bounds = seg.notes.map((n) => Math.round(n.t0 * SR));
    for (let k = 0; k < len; k++) {
      const at = seg.from + k;
      while (which < seg.notes.length - 1 && at >= bounds[which + 1]) which++;
      const hz = hzOf(seg.notes[which].midi);
      const tAbs = at / SR;
      let ph;
      if (closed) ph = 2 * Math.PI * hz * (k / SR);
      else {
        const f = T.vib ? hz * 2 ** ((T.vib * Math.sin(2 * Math.PI * 5.5 * tAbs + vibPhase)) / 12) : hz;
        phase += (2 * Math.PI * f) / SR;
        ph = phase;
      }
      let v = 0;
      for (let h = 0; h < T.amps.length; h++) v += T.amps[h] * Math.sin(ph * (h + 1));
      const env = Math.min(1, k / ATTACK) * Math.min(1, (len - k) / RELEASE);
      let dip = 1;
      if (mode === 'dip' && seg.notes.length > 1) {
        for (let b = 1; b < bounds.length; b++) {
          const d = (at - bounds[b]) / (SR * 0.0125);
          if (Math.abs(d) < 3) dip = Math.min(dip, 1 - 0.6 * Math.exp(-d * d));
        }
      }
      out[at] += T.gain * env * dip * v;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// classification
// ---------------------------------------------------------------------------
const CLASSES = ['never', 'merged', 'wrong', 'pitch', 'o60', 'o30', 'ok'];
const emptyTally = () => ({ n: 0, never: 0, merged: 0, wrong: 0, pitch: 0, o60: 0, o30: 0, ok: 0,
  unmarked: 0, above: 0, below: 0, paired: 0, errs: [] });

// Which heard note belongs to which played note: nearest onset first, one to
// one, by TIME ALONE (pitch is not consulted — the aligner is what is on trial).
function truthPairing(truth, heard) {
  const pairs = [];
  for (const [i, t] of truth.entries()) {
    const after = Math.max(0.06, Math.min(0.25, 0.7 * t.dur));
    // A note's CELL runs from three quarters of the way back to the previous
    // onset to a little after its own. A sound that starts inside the cell is
    // this note's, however early it was reported: a heard note that starts at
    // or before the PREVIOUS onset is that note's (or a merge of both), and is
    // not claimed here. The cell, not a fixed window, because production-config
    // starts come back 20-100 ms EARLY and a fixed -60 ms window turned them into
    // "merged" notes, which they are not.
    const before = i > 0 ? Math.min(0.3, 0.75 * (t.t0 - truth[i - 1].t0)) : 0.3;
    for (const [h, n] of heard.entries()) {
      const d = n.start - t.t0;
      if (d >= -before && d <= after) pairs.push({ i, h, d: Math.abs(d) });
    }
  }
  pairs.sort((a, b) => a.d - b.d);
  const takenI = new Set(); const takenH = new Set();
  const heardOf = new Array(truth.length).fill(null);
  for (const p of pairs) {
    if (takenI.has(p.i) || takenH.has(p.h)) continue;
    takenI.add(p.i); takenH.add(p.h);
    heardOf[p.i] = p.h;
  }
  return { heardOf, takenH };
}

// score: the parseScore notes (what the aligner sees); truth: what was rendered
function evaluate(score, truth, heard, tallies) {
  const { heardOf, takenH } = truthPairing(truth, heard);
  const aligned = alignScore(heard, score, { nearMiss: true });
  const timing = scoreTiming(aligned.attempts);
  const rows = (timing.perNote ?? []);
  const per = [];
  for (let i = 0; i < truth.length; i++) {
    const kind = i > 0 && truth[i].midi === truth[i - 1].midi ? 'repeat' : 'change';
    const h = heardOf[i] === null ? null : heard[heardOf[i]];
    const attempt = aligned.attempts[i];
    let cls;
    let err = null;
    if (h === null) {
      const swallowed = heard.some((n) => n.start + 0.015 <= truth[i].t0 && n.end - 0.015 >= truth[i].t0);
      cls = swallowed ? 'merged' : 'never';
    } else if (attempt?.played !== h) cls = 'wrong';
    else if (h.midi !== truth[i].midi) cls = 'pitch';
    else {
      err = h.start - truth[i].t0;
      cls = Math.abs(err) > 0.06 ? 'o60' : Math.abs(err) > 0.03 ? 'o30' : 'ok';
    }
    per.push({ i, kind, cls, err });
    for (const key of [kind, 'all']) {
      const t = tallies[key] ?? (tallies[key] = emptyTally());
      t.n++; t[cls]++;
      if (!attempt?.played) t.unmarked++;
      if (h) {
        t.paired++;
        if (h.midi > truth[i].midi) t.above++;
        if (h.midi < truth[i].midi) t.below++;
        t.errs.push(h.start - truth[i].t0);
      }
    }
  }
  const extra = heard.length - takenH.size;
  const tAll = tallies.all;
  tAll.extra = (tAll.extra ?? 0) + extra;
  tAll.heard = (tAll.heard ?? 0) + heard.length;
  tAll.scoreTimedOff60 = (tAll.scoreTimedOff60 ?? 0) + rows.filter((r) => r.deviationMs !== null && Math.abs(r.deviationMs) > 60).length;
  tAll.scoreTimed = (tAll.scoreTimed ?? 0) + rows.filter((r) => r.deviationMs !== null).length;
  return { per, aligned, heardOf };
}

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(0)}%` : '-');
const med = (xs) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1]; };
const q = (xs, f) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * f))]; };
const ms = (x) => (Number.isFinite(x) ? `${(x * 1000).toFixed(0)}ms` : '-');

function merge(into, t) {
  if (!t) return;
  for (const k of Object.keys(t)) {
    if (k === 'errs') into.errs.push(...t.errs);
    else into[k] = (into[k] ?? 0) + t[k];
  }
}

const HEAD = '    notes  never merged wrong pitch >60ms 30-60  correct | unmarked  heard>played  heard<played | median err   p90|err|';
function row(label, t) {
  const f = (x) => String(x ?? 0).padStart(5);
  return `${label.padEnd(26)}${f(t.n)}  ${f(t.never)} ${String(t.merged).padStart(6)} ${f(t.wrong)} ${f(t.pitch)}  ${f(t.o60)}  ${f(t.o30)}  ${String(t.ok).padStart(4)} ${pct(t.ok, t.n).padStart(4)}`
    + ` | ${f(t.unmarked)}   ${String(t.above).padStart(9)}   ${String(t.below).padStart(9)} | ${ms(med(t.errs)).padStart(9)}  ${ms(q(t.errs.map(Math.abs), 0.9)).padStart(8)}`;
}

// ---------------------------------------------------------------------------
// HEADER
// ---------------------------------------------------------------------------
const cmdline = `npm run sync:truth -- ${argv.join(' ')}`.trim();
log('SYNC TRUTH — end to end, in the configuration the app runs');
log(`reproduce: ${cmdline}`);
log(`seed ${SEED} (runs at seeds ${SEEDS.join(', ')})   sample rate ${SR}   notes per score <= ${NOTES}, first ${BEATS} beats${QUICK ? '   QUICK' : ''}`);
log(`chain: render -> Analyzer -> NoteSegmenter -> alignScore({nearMiss:true}) -> scoreTiming ; truth settled by time, never by the aligner`);
log(`configs: ${Object.entries(CONFIGS).map(([k, c]) => `${k} = ${c.label.trim()}`).join('   ')}`);
log('gates: none. fixtures written: none. src/ and existing tools/tests touched: none.\n');

// ---------------------------------------------------------------------------
// (c) WHICH CONFIG THE APP USES
// ---------------------------------------------------------------------------
{
  const main = readFileSync(`${ROOT}src/main.js`, 'utf8').split('\n');
  const l = main.findIndex((x) => x.includes('analyzer = new Analyzer('));
  const s = main.findIndex((x) => x.includes('const segmenter = new NoteSegmenter('));
  log('WHICH CONFIG A TAKE USES');
  log(`  src/main.js:${l + 1}   ${main[l].trim()}`);
  log(`  src/main.js:${s + 1}   ${main[s].trim()}   (strings profile has no segmentation entry -> segmenter defaults)`);
  log('  both doors into a take go through beginCapture (main.js:326): the Record tab (main.js:906) and tuner listen (main.js:478).');
  log('  -> PRODUCTION = dual:true, hopSize 512. The OLD config (dual:false, hop 1024) is what audio:fast and onset.test.js measure; it is reported beside it, not instead.\n');
}

// ---------------------------------------------------------------------------
// (a) SELF-CHECK
// ---------------------------------------------------------------------------
if (!SKIP.includes('self')) {
  log('SELF-CHECK (a) — does the harness reproduce audio:fast and score:sync?');
  // fast-check's scale, rebuilt through renderTake with exact sample lengths
  const BASE = 72; const STEPS = [0, 2, 4, 5, 7, 9, 11, 12]; const GAP = 0.12;
  const fastScale = (pace, count = 24) => {
    const step = SR / pace;
    const gapS = Math.round(step * GAP);
    const notes = []; const played = [];
    for (let i = 0; i < count; i++) {
      const midi = BASE + STEPS[i % STEPS.length] + 12 * Math.floor(i / STEPS.length / 2);
      const from = Math.round(i * step);
      const len = Math.round(step) - gapS;
      notes.push({ midi, t0: from / SR, dur: step / SR, len });
      played.push({ midi, start: from / SR, end: (from + len) / SR });
    }
    return { notes, played };
  };
  const fastScore = (played, heard) => {
    const pairs = [];
    for (const [pi, p] of played.entries()) for (const [hi, h] of heard.entries()) {
      const d = Math.abs(h.start - p.start); if (d < 0.2) pairs.push({ pi, hi, d });
    }
    pairs.sort((a, b) => a.d - b.d);
    const tp = new Set(); const th = new Set(); const matched = [];
    for (const p of pairs) { if (tp.has(p.pi) || th.has(p.hi)) continue; tp.add(p.pi); th.add(p.hi); matched.push({ p: played[p.pi], h: heard[p.hi] }); }
    const offs = matched.map((m) => m.h.start - m.p.start).sort((a, b) => a - b);
    return { heard: heard.length, matched: matched.length, right: matched.filter((m) => m.h.midi === m.p.midi).length, lag: offs[Math.floor(offs.length * 0.5)] };
  };
  const ref = spawnSync('node', [`${ROOT}tools/fast-check.mjs`], { encoding: 'utf8' }).stdout;
  const refRows = {};
  for (const line of ref.split('\n')) {
    const m = line.match(/^\s+(\d+)\s+\d+ms\s+(\d+)\s+(\d+)\s+(\d+) of (\d+)\s+(-?\d+)ms/);
    if (m) refRows[Number(m[1])] = { heard: Number(m[3]), right: Number(m[4]), lag: Number(m[6]) };
  }
  let allSame = true;
  log('  notes/s   audio:fast (heard, right, lag)    sync-truth old/fast-sine (heard, right, lag)   same?');
  for (const pace of [2, 4, 6, 8, 10, 12, 16]) {
    const { notes, played } = fastScale(pace);
    const a = renderTake(notes, { timbre: 'fast', mode: 'gap', gap: GAP, tail: 1 });
    const mine = fastScore(played, hear(a, 'old'));
    const r = refRows[pace];
    const same = r && mine.heard === r.heard && mine.right === r.right && Math.round(mine.lag * 1000) === r.lag;
    if (!same) allSame = false;
    log(`  ${String(pace).padStart(5)}      ${r ? `${r.heard}, ${r.right}, ${r.lag}ms` : 'unparsed'}`.padEnd(46)
      + `${`${mine.heard}, ${mine.right}, ${Math.round(mine.lag * 1000)}ms`.padEnd(44)}${same ? 'yes' : 'NO'}`);
  }
  const heardRow = (p) => refRows[p]?.heard;
  log(`  audio:fast itself (this run): ${[2, 4, 6, 8, 10, 12].map(heardRow).join('/')} heard of 24 at 2..12 notes/s, ${heardRow(16)} of 24 at 16/s.`);
  log(`  (brief's "23/24 at 2 to 12" is 23,23,23,23,22,23 in this checkout — 10/s is 22; reported as measured.)`);

  // score:sync's take: same LCG, same score, same bpm, same wobble, no audio
  const syncXml = readFileSync(`${ROOT}test/fixtures/recognised-page.musicxml`, 'utf8');
  const sc = parseScore(syncXml, { partIndex: 0, steadyBars: true }).notes;
  let seed = 7;
  const wobble = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return ((seed / 2147483648) * 2 - 1) * 0.012; };
  const spb = 60 / 84;
  const playedSync = sc.map((n) => { const start = n.onsetBeats * spb + wobble(); return { midi: n.midi, start, end: start + Math.max(0.05, n.durBeats * spb * 0.9) }; });
  const al = alignScore(playedSync, sc, { nearMiss: true });
  const tm = scoreTiming(al.attempts);
  const pairedOk = al.attempts.filter((a, i) => a.played === playedSync[i]).length;
  const truthSync = sc.map((n, i) => ({ midi: n.midi, t0: playedSync[i].start, dur: 0.2 }));
  const t = {};
  evaluate(sc, truthSync, playedSync, t);
  const sy = spawnSync('npm', ['run', '--silent', 'score:sync'], { cwd: ROOT, encoding: 'utf8' }).stdout;
  const wholePage = sy.split('\n').find((x) => x.startsWith('the whole page '));
  log(`  score:sync itself: ${wholePage?.replace(/\s+/g, ' ')}`);
  log(`  sync-truth classifier on the same take (no audio): ${pairedOk}/${sc.length} on their own head, classes ${CLASSES.map((c) => `${c} ${t.all[c]}`).join(', ')}; read as ${tm.bpm?.toFixed(1)}bpm`);
  log(`  -> ${allSame && pairedOk === sc.length && t.all.ok === sc.length ? 'SELF-CHECK PASSES: renderer+hearing reproduce audio:fast row for row, and the classifier gives 188/188 on score:sync\'s take.' : 'SELF-CHECK DOES NOT FULLY REPRODUCE — read the rows above; the harness is wrong until this is fixed.'}\n`);
}

// ---------------------------------------------------------------------------
// the grid
// ---------------------------------------------------------------------------
const corpus = loadCorpus();
log(`CORPUS: ${corpus.map((c) => `${c.name}(${c.notes.length}${c.repeats ? ',repeat sign' : ''})`).join('  ')}`);
{
  const rep = corpus.map((c) => c.notes.reduce((a, n, i) => a + (i > 0 && n.midi === c.notes[i - 1].midi ? 1 : 0), 0));
  log(`        repeated-pitch notes in the corpus: ${rep.reduce((a, b) => a + b, 0)} of ${corpus.reduce((a, c) => a + c.notes.length, 0)}   (the 32 studies have 0 — see the comment in loadCorpus)\n`);
}

const grid = new Map();       // key -> { all, change, repeat } tallies
const runs = [];              // for chart selection
// The score slice and its truth for one case: the first BEATS beats of the
// score, the SAME notes at every tempo, so a row of the tempo table differs from
// the next by tempo and by nothing else. (An audio-length cap, tried first,
// handed 40 bpm fewer repeated notes than 200 bpm and made the columns
// incomparable.) The pitch tracker costs about 0.4 s of CPU per second of audio
// (old) and 0.85 (production), which is what bounds this.
function takeFor(file, tempo, seed) {
  const rand = mulberry(seed * 31 + tempo.name.length);
  const full = tempoMap(tempo, file.notes, rand);
  let k = file.notes.findIndex((n) => n.onsetBeats + n.durBeats > BEATS);
  if (k < 0) k = file.notes.length;
  k = Math.max(Math.min(8, full.length), k);
  return { score: file.notes.slice(0, k), truth: full.slice(0, k) };
}

function runCase({ file, seed, tempo, timbre, mode, gap, config }) {
  const { score, truth } = takeFor(file, tempo, seed);
  const audio = renderTake(truth, { timbre, mode, gap, seed });
  const heard = hear(audio, config);
  const key = [config, timbre, mode === 'gap' ? `gap${Math.round(gap * 100)}` : mode, tempo.name].join('|');
  const tallies = grid.get(key) ?? {};
  const res = evaluate(score, truth, heard, tallies);
  grid.set(key, tallies);
  runs.push({ file: file.name, seed, tempo: tempo.name, timbre, mode, gap, config, merged: res.per.filter((p) => p.cls === 'merged').length,
    n: truth.length });
  return res;
}

// --explain file:tempo:timbre:config:seed[:gapPct|legato|dip]  — one case, note by note, so a
// number in a table can be traced to the notes behind it.
if (has('explain')) {
  const [fname, tname, timbre, cfg, seedS, modeS = '12'] = flag('explain').split(':');
  const file = corpus.find((c) => c.name === fname);
  const tempo = TEMPOS.find((t) => t.name === tname);
  const seed = Number(seedS);
  const mode = modeS === 'legato' || modeS === 'dip' ? modeS : 'gap';
  const gap = mode === 'gap' ? Number(modeS) / 100 : 0;
  const { score, truth } = takeFor(file, tempo, seed);
  const heard = hear(renderTake(truth, { timbre, mode, gap, seed }), cfg);
  const tallies = {};
  const res = evaluate(score, truth, heard, tallies);
  log(`EXPLAIN ${flag('explain')}: ${truth.length} played, ${heard.length} heard`);
  log('  heard: ' + heard.map((h, i) => `#${i} midi${h.midi} ${h.start.toFixed(3)}..${h.end.toFixed(3)}`).join(' | '));
  for (const p of res.per) {
    const t = truth[p.i]; const a = res.aligned.attempts[p.i];
    const hi = a.played ? heard.indexOf(a.played) : null;
    log(`  note ${String(p.i).padStart(2)} ${p.kind.padEnd(6)} midi ${t.midi} t0 ${t.t0.toFixed(3)} -> ${p.cls.padEnd(6)} truth-heard ${res.heardOf[p.i] ?? '-'}  aligner-heard ${hi ?? '-'} (${a.verdict})`
      + `${p.err === null ? '' : `  err ${ms(p.err)}`}`);
  }
  process.exit(0);
}

const T_GRID = Date.now();
const T_START = T_GRID;
if (!SKIP.includes('grid')) {
  const jobs = [];
  for (const file of corpus) for (const seed of SEEDS) for (const config of Object.keys(CONFIGS)) {
    for (const tempo of TEMPOS) for (const timbre of ['bowed', 'weak']) jobs.push({ file, seed, tempo, timbre, mode: 'gap', gap: 0.12, config });
    const t120 = TEMPOS[2];
    for (const g of [0.03, 0.05, 0.25]) jobs.push({ file, seed, tempo: t120, timbre: 'bowed', mode: 'gap', gap: g, config });
    for (const mode of ['dip', 'legato']) jobs.push({ file, seed, tempo: t120, timbre: 'bowed', mode, gap: 0, config });
  }
  if (WORKER) {
    // a child process: do this share of the jobs and hand the tallies back
    const [wi, wn] = WORKER.split('/').map(Number);
    jobs.forEach((job, ix) => { if (ix % wn === wi) runCase(job); });
    process.stdout.write(`@@JSON${JSON.stringify({ grid: [...grid.entries()], runs })}\n`, () => process.exit(0));
    await new Promise(() => {});
  }
  const N = Math.max(1, Math.min(Number(flag('workers', 6)), jobs.length));
  const drop = new Set(['--workers', '--skip', '--worker']);
  const passthrough = argv.filter((a, i) => !drop.has(a) && !drop.has(argv[i - 1]));
  err(`  ${jobs.length} runs across ${N} worker processes (--workers)`);
  const results = await Promise.all(Array.from({ length: N }, (_, wi) => new Promise((resolve, reject) => {
    const child = spawn('node', [new URL(import.meta.url).pathname, ...passthrough, '--skip', 'self,lag,stretch,charts', '--worker', `${wi}/${N}`], { stdio: ['ignore', 'pipe', 'inherit'] });
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; });
    child.on('close', (code) => {
      const line = buf.split('\n').find((l) => l.startsWith('@@JSON'));
      if (code !== 0 || !line) reject(new Error(`worker ${wi} exited ${code}`));
      else resolve(JSON.parse(line.slice(6)));
    });
  })));
  for (const r of results) {
    for (const [key, tallies] of r.grid) {
      const into = grid.get(key) ?? {};
      for (const kind of Object.keys(tallies)) { into[kind] = into[kind] ?? emptyTally(); merge(into[kind], tallies[kind]); }
      grid.set(key, into);
    }
    runs.push(...r.runs);
  }
  err(`  grid done: ${jobs.length} runs in ${((Date.now() - T_GRID) / 1000).toFixed(0)}s`);

  const sub = (key) => grid.get(key) ?? {};
  const printRows = (cfg, timbre, mode, label) => {
    log(`${label}  [${CONFIGS[cfg].label.trim()}]`);
    log(`${' '.repeat(26)}${HEAD}`);
    for (const tempo of TEMPOS) {
      const g = sub([cfg, timbre, mode, tempo.name].join('|'));
      if (!g.all) continue;
      log(row(`${tempo.name} all`, g.all));
      log(row('    pitch-change notes', g.change ?? emptyTally()));
      log(row('    repeated-pitch notes', g.repeat ?? emptyTally()));
    }
    log('');
  };
  log('=== TABLE 1 — by tempo, by config, by note kind. Pooled over every score and both seeds. timbre BOWED, 12% gap ===');
  for (const cfg of Object.keys(CONFIGS)) printRows(cfg, 'bowed', 'gap12', 'BOWED harmonic + vibrato, 12% gap');
  log('=== TABLE 2 — same, timbre WEAK FUNDAMENTAL (fundamental 8% of the 2nd harmonic) ===');
  for (const cfg of Object.keys(CONFIGS)) printRows(cfg, 'weak', 'gap12', 'WEAK fundamental, 12% gap');

  log('=== TABLE 3 — the bow/articulation mode at 120 bpm (constant), bowed ===');
  for (const cfg of Object.keys(CONFIGS)) {
    log(`[${CONFIGS[cfg].label.trim()}]`);
    log(`${' '.repeat(26)}${HEAD}`);
    for (const mode of ['gap3', 'gap5', 'gap12', 'gap25', 'dip', 'legato']) {
      const g = sub([cfg, 'bowed', mode, '120'].join('|'));
      if (!g.all) continue;
      log(row(`${mode} all`, g.all));
      log(row('    pitch-change notes', g.change ?? emptyTally()));
      log(row('    repeated-pitch notes', g.repeat ?? emptyTally()));
    }
    log('');
  }

  // the aligner's own timing metric, for comparison with score:sync's "more than 60ms out"
  log('scoreTiming (the app\'s own report, no target) — notes it calls >60 ms off its fitted pulse / notes it could time, bowed gap12:');
  for (const cfg of Object.keys(CONFIGS)) {
    log(`  ${cfg}: ${TEMPOS.map((t) => { const a = sub([cfg, 'bowed', 'gap12', t.name].join('|')).all; return `${t.name} ${a?.scoreTimedOff60}/${a?.scoreTimed}`; }).join('   ')}`);
  }
  log('');

  // ------------------------------------------------------------------------
  // (b) THE REPORTED FIGURES, reproduced or not
  // ------------------------------------------------------------------------
  log('=== (b) THE REPORTED FIGURES, against this run ===');
  const rate = (t) => (t && t.n ? t.paired / t.n : NaN);
  for (const cfg of Object.keys(CONFIGS)) {
    const rp = [40, 84, 120, 200].map((b) => sub([cfg, 'bowed', 'gap12', String(b)].join('|')).repeat);
    const ch = [40, 84, 120, 200].map((b) => sub([cfg, 'bowed', 'gap12', String(b)].join('|')).change);
    log(`  1. repeated-pitch heard far below played [${cfg}] (share of notes with a sound of their own, 40/84/120/200bpm):`
      + ` repeated ${rp.map((t) => pct(t?.paired, t?.n)).join('/')}   vs pitch-change ${ch.map((t) => pct(t?.paired, t?.n)).join('/')}`);
  }
  for (const cfg of Object.keys(CONFIGS)) {
    const a = [40, 84, 120, 200].map((b) => sub([cfg, 'bowed', 'gap12', String(b)].join('|')).all);
    log(`  2. unmarked / wrong-head by tempo [${cfg}] 40/84/120/200: unmarked ${a.map((t) => t?.unmarked).join('/')}   wrong-head ${a.map((t) => t?.wrong).join('/')}`
      + `   (of ${a.map((t) => t?.n).join('/')} notes)   report: 5/8/13/14 and 3/5/9/11`);
  }
  for (const cfg of Object.keys(CONFIGS)) {
    const w = sub([cfg, 'weak', 'gap12', '120'].join('|')).all;
    const b = sub([cfg, 'bowed', 'gap12', '120'].join('|')).all;
    log(`  3. weak fundamental [${cfg}, 120bpm]: heard ABOVE played ${w.above} / BELOW ${w.below} of ${w.paired} paired   (bowed control: above ${b.above}, below ${b.below} of ${b.paired})`);
  }
  log('  4. dual-mode lag by note length: see the table below.\n');
}

// ---------------------------------------------------------------------------
// the lag by note length, both configs, fast-check scale, bowed and fast-sine
// ---------------------------------------------------------------------------
if (!SKIP.includes('lag')) {
  log('=== LAG BY NOTE LENGTH — a 24-note scale (fast-check\'s), 12% gap; median of (reported start - true start), and 10th..90th ===');
  log('  notes/s  length |  old/fast-sine heard  lag        |  prod/fast-sine heard  lag        |  old/bowed heard  lag          |  prod/bowed heard  lag');
  const STEPS = [0, 2, 4, 5, 7, 9, 11, 12];
  for (const pace of [2, 4, 6, 8, 10, 12, 16, 20]) {
    const step = 1 / pace;
    const notes = Array.from({ length: 24 }, (_, i) => ({
      midi: 72 + STEPS[i % 8] + 12 * Math.floor(i / 16), t0: LEAD + i * step, dur: step }));
    const cells = [];
    for (const [timbre, cfg] of [['fast', 'old'], ['fast', 'prod'], ['bowed', 'old'], ['bowed', 'prod']]) {
      const heard = hear(renderTake(notes, { timbre, mode: 'gap', gap: 0.12, seed: 3 }), cfg);
      const { heardOf } = truthPairing(notes, heard);
      const errs = heardOf.map((h, i) => (h === null ? null : heard[h].start - notes[i].t0)).filter((x) => x !== null);
      cells.push(`${String(heard.length).padStart(2)}/24  ${ms(med(errs)).padStart(5)} ${ms(q(errs, 0.1))}..${ms(q(errs, 0.9))}`);
    }
    log(`  ${String(pace).padStart(5)}  ${ms(step).padStart(6)} |  ${cells[0].padEnd(28)}|  ${cells[1].padEnd(29)}|  ${cells[2].padEnd(27)}|  ${cells[3]}`);
  }
  log('');

  log('=== HELD VIBRATO NOTE — the control: one note, 3 s, ±0.2 semitone at 5.5 Hz (a note that should come back as exactly ONE) ===');
  for (const timbre of ['fast', 'bowed', 'weak']) {
    const parts = [];
    for (const cfg of Object.keys(CONFIGS)) {
      const h = hear(renderTake([{ midi: 57, t0: 0.4, dur: 3 }], { timbre, mode: 'gap', gap: 0.0, seed: 5 }), cfg);
      parts.push(`${cfg}: ${h.length} note(s) ${h.map((n) => `midi ${n.midi} ${ms(n.start)}..${ms(n.end)}`).join(', ')}`);
    }
    log(`  ${timbre.padEnd(6)} ${parts.join('   |   ')}`);
  }
  log('');
}

// ---------------------------------------------------------------------------
// (d) STRETCHED PLAYBACK
//
// The app never analyses stretched audio. It analyses the recording once, and
// when the player slows playback it stretches the SAMPLES (report.js:328,
// timeStretch, WSOLA) and drives the light off a clock: recTime =
// timeMap(outputSeconds * playbackSpeed) (report.js:395). So the light is exact
// arithmetic on where the stretched audio is; the question is whether the SOUND
// of each note really starts where that arithmetic says. Measured here by an
// energy onset in the stretched output (the sound itself, not a pitch estimate)
// against t0/speed, with the same detector run on the unstretched audio as the
// baseline so the detector's own bias is subtracted.
// ---------------------------------------------------------------------------
if (!SKIP.includes('stretch')) {
  log('=== STRETCHED AUDIO — where each onset really falls, against the timeMap the light uses (outT*speed) ===');
  const file = corpus.find((c) => c.name === 'printed-part');
  const take = tempoMap(TEMPOS[2], file.notes.slice(0, 20), mulberry(5));
  const audio = renderTake(take, { timbre: 'bowed', mode: 'gap', gap: 0.12, seed: 5 });
  const BLOCK = Math.round(SR * 0.001);
  // Where the sound of note i first reaches `frac` of its own plateau, searching
  // only from the middle of the silence before it (so the previous note's sound
  // cannot be mistaken for this one's). `scale` is 1/speed: positions in the
  // stretched output are the recording's times times scale.
  const FRACS = [0.3, 0.7];
  const detect = (samples, i, scale) => {
    const n = take[i];
    const env = (a, b) => { let s = 0; for (let k = a; k < b; k++) s += samples[k] * samples[k]; return Math.sqrt(s / Math.max(1, b - a)); };
    const prevEnd = i > 0 ? take[i - 1].t0 + take[i - 1].dur * 0.88 : n.t0 - 0.15;
    const lo = Math.max(0, Math.round(((prevEnd + n.t0) / 2) * scale * SR));
    const spanEnd = Math.min(samples.length - BLOCK * 5, Math.round((n.t0 + n.dur * 0.7) * scale * SR));
    let peak = 0;
    for (let a = Math.round(n.t0 * scale * SR); a < spanEnd; a += BLOCK * 5) peak = Math.max(peak, env(a, a + BLOCK * 5));
    if (env(lo, lo + BLOCK) > FRACS[0] * peak) return null;      // the gap was filled in: no silence to find the start in
    const found = [null, null];
    for (let a = lo; a < spanEnd && (found[0] === null || found[1] === null); a += BLOCK) {
      const e = env(a, a + BLOCK);
      FRACS.forEach((f, k) => { if (found[k] === null && e > f * peak) found[k] = a / SR; });
    }
    return found;
  };
  const base = take.map((n, i) => detect(audio, i, 1));
  const biasOf = (k) => med(take.map((n, i) => (base[i] && base[i][k] !== null ? base[i][k] - n.t0 : null)).filter((x) => x !== null));
  log(`  score: printed-part first ${take.length} notes at constant 120 bpm, bowed, 12% gap (notes ${ms(med(take.map((n) => n.dur)))} long at 1x). Detector bias at 1x (subtracted): ${ms(biasOf(0))} at 30% of plateau, ${ms(biasOf(1))} at 70%.`);
  log('  The onset is where the sound first reaches 30% (first audible) and 70% (the body arrives) of its own plateau; offset = measured minus t0/speed minus the 1x bias.');
  log('  NEGATIVE = the sound arrives BEFORE the light. OUTPUT time is what the listener hears; RECORDING time = output x speed, the unit the light is moved in.');
  log('  speed | WSOLA cost | threshold | notes | OUTPUT-time offset: median   p10..p90      max|.|  | RECORDING-time offset: median   max|.|  | verdict');
  for (const speed of [0.75, 0.5, 0.25]) {
    const started = Date.now();
    const stretched = timeStretch(audio, SR, speed);
    const cost = Date.now() - started;
    for (const [k, f] of FRACS.entries()) {
      const offs = [];
      for (const [i, n] of take.entries()) {
        const m = detect(stretched, i, 1 / speed);
        if (!m || m[k] === null || !base[i] || base[i][k] === null) continue;
        offs.push(m[k] - n.t0 / speed - (base[i][k] - n.t0));
      }
      const rec = offs.map((o) => o * speed);
      const worstRec = Math.max(...rec.map(Math.abs));
      log(`  ${speed.toFixed(2)}  | ${(k === 0 ? `${cost}ms` : '').padStart(8)}   |    ${String(Math.round(f * 100)).padStart(2)}%    | ${String(offs.length).padStart(2)}/${take.length} |   ${ms(med(offs)).padStart(7)}   ${ms(q(offs, 0.1))}..${ms(q(offs, 0.9))}`.padEnd(88)
        + `${ms(Math.max(...offs.map(Math.abs))).padStart(6)}  |   ${ms(med(rec)).padStart(7)}   ${ms(worstRec).padStart(6)}   | ${Math.max(...offs.map(Math.abs)) < 0.01 ? 'output: under 10 ms' : `output: NOT under 10 ms (${ms(Math.max(...offs.map(Math.abs)))} worst)`}`);
    }
  }
  log('  notes < 20/20: the stretch FILLED THE GAP before those notes (sound where silence was), so no onset can be found; they are unmeasured, and they are the smeared ones, so the survivors understate the offset.');
  log('  (WSOLA re-tiles 2048-sample Hann frames, 46 ms at 44.1k, and places a frame\'s contents at the OUTPUT frame\'s own offset without stretching them: an onset inside a frame is pulled earlier by up to (1/speed - 1) x the frame offset.)\n');
}

// ---------------------------------------------------------------------------
// (e) CHARTS — a pitch track, rendered to PNG by hand (no canvas library here)
// ---------------------------------------------------------------------------
const FONT = { 0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001', 5: '111100111001111', 6: '111100111101111', 7: '111001001001001', 8: '111101111101111', 9: '111101111001111', '.': '000000000000010', '-': '000000111000000', ':': '000010000010000', ' ': '000000000000000' };
class Png {
  constructor(w, h) { this.w = w; this.h = h; this.px = new Uint8Array(w * h * 3).fill(255); }
  set(x, y, [r, g, b]) { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= this.w || y >= this.h) return; const o = (y * this.w + x) * 3; this.px[o] = r; this.px[o + 1] = g; this.px[o + 2] = b; }
  rect(x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c); }
  line(x0, y0, x1, y1, c) { const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0))); for (let i = 0; i <= n; i++) this.set(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, c); }
  dot(x, y, r, c) { for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (i * i + j * j <= r * r) this.set(x + i, y + j, c); }
  text(s, x, y, c = [60, 60, 60], k = 2) { for (const ch of String(s)) { const g = FONT[ch] ?? FONT[' ']; for (let j = 0; j < 5; j++) for (let i = 0; i < 3; i++) if (g[j * 3 + i] === '1') this.rect(x + i * k, y + j * k, k, k, c); x += 4 * k; } }
  encode() {
    const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
    const crc = (buf) => { let c = -1; for (const b of buf) c = crcT[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const cr = Buffer.alloc(4); cr.writeUInt32BE(crc(td)); return Buffer.concat([len, td, cr]); };
    const raw = Buffer.alloc((this.w * 3 + 1) * this.h);
    for (let y = 0; y < this.h; y++) { raw[y * (this.w * 3 + 1)] = 0; Buffer.from(this.px.buffer, y * this.w * 3, this.w * 3).copy(raw, y * (this.w * 3 + 1) + 1); }
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(this.w, 0); ihdr.writeUInt32BE(this.h, 4); ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  }
}

// One panel: time on x, semitones on y. BLUE bars = what was played (truth),
// ORANGE bars = notes the segmenter reported, dots = every analyzer reading
// (green when the segmenter would believe it: confidence >= 0.6, grey when not).
function panel(png, top, h, title, truth, heard, readings, t0, t1, m0, m1) {
  const left = 46; const right = png.w - 10; const W = right - left;
  const X = (t) => left + ((t - t0) / (t1 - t0)) * W;
  const Y = (m) => top + h - 14 - ((m - m0) / (m1 - m0)) * (h - 28);
  png.rect(left, top, W, h - 14, [250, 250, 250]);
  for (let m = Math.ceil(m0); m <= m1; m++) { png.line(left, Y(m), right, Y(m), m % 12 === 0 ? [190, 190, 190] : [232, 232, 232]); if ((m1 - m0 <= 16) || m % 12 === 0) png.text(m, 4, Y(m) - 5, [90, 90, 90], 2); }
  for (let t = Math.ceil(t0 * 5) / 5; t <= t1; t += 0.2) { png.line(X(t), top + 4, X(t), top + h - 14, [236, 236, 244]); png.text(t.toFixed(1), X(t) - 8, top + h - 11, [110, 110, 140], 1); }
  for (const n of truth) if (n.t0 + n.dur >= t0 && n.t0 <= t1) png.rect(X(n.t0), Y(n.midi) - 6, Math.max(2, X(n.t0 + n.dur * 0.88) - X(n.t0)), 5, [70, 120, 220]);
  for (const n of heard) if (n.end >= t0 && n.start <= t1) png.rect(X(n.start), Y(n.midi) + 1, Math.max(2, X(n.end) - X(n.start)), 5, [240, 140, 30]);
  for (const r of readings) {
    if (r.time < t0 || r.time > t1 || !r.frequency) continue;
    const m = 69 + 12 * Math.log2(r.frequency / 440);
    if (m < m0 || m > m1) continue;
    png.dot(X(r.time), Y(m), 2, r.confidence >= 0.6 ? [30, 150, 70] : [150, 150, 150]);
  }
  png.text(title, left + 4, top + 3, [0, 0, 0], 2);
}

function chart(path, spec) {
  const { truth, audio, t0, t1, m0, m1, labels } = spec;
  const png = new Png(960, 2 * 330 + 8);
  let i = 0;
  for (const cfg of ['old', 'prod']) {
    const readings = [];
    const heard = hear(audio, cfg, readings);
    panel(png, i * 334, 330, `${cfg === 'old' ? 'OLD' : 'PROD'} ${labels}`, truth, heard, readings, t0, t1, m0, m1);
    i++;
  }
  mkdirSync(CHARTS, { recursive: true });
  writeFileSync(path, png.encode());
  return path;
}

if (!SKIP.includes('charts')) {
  log('=== CHARTS (e) ===');
  // 1. one merged repeat run: synth-repeats at 120 bpm, the production config
  const synth = corpus.find((c) => c.name === 'synth-repeats');
  const cand = runs.filter((r) => r.file === 'synth-repeats' && r.config === 'prod' && r.timbre === 'bowed' && r.merged > 0)
    .sort((a, b) => b.merged - a.merged)[0] ?? { seed: SEED, tempo: '120', mode: 'gap', gap: 0.05, merged: 0 };
  const tempo = TEMPOS.find((t) => t.name === cand.tempo) ?? TEMPOS[2];
  const { score: synthScore, truth } = takeFor(synth, tempo, cand.seed);
  const audio = renderTake(truth, { timbre: 'bowed', mode: cand.mode, gap: cand.gap, seed: cand.seed });
  const heardProd = hear(audio, 'prod');
  const ev = evaluate(synthScore, truth, heardProd, {});
  const firstMerged = ev.per.find((p) => p.cls === 'merged');
  const at = firstMerged ? truth[firstMerged.i].t0 : truth[4].t0;
  const lo = Math.max(0, at - 0.45); const hi = at + 0.55;
  const mids = truth.filter((n) => n.t0 >= lo && n.t0 <= hi).map((n) => n.midi);
  const p1 = chart(join(CHARTS, 'merged-repeat.png'), { truth, audio, t0: lo, t1: hi, m0: Math.min(...mids) - 3, m1: Math.max(...mids) + 3,
    labels: `synth-repeats ${cand.tempo}bpm ${cand.mode === 'gap' ? `gap${Math.round(cand.gap * 100)}` : cand.mode} bowed seed ${cand.seed}` });
  const kinds = ev.per.filter((p) => p.i >= (firstMerged?.i ?? 4) - 4 && p.i <= (firstMerged?.i ?? 4) + 6).map((p) => `${p.i}:${p.kind[0]}:${p.cls}`).join(' ');
  log(`  merged repeat run -> ${p1}`);
  log(`    case: ${cand.file} ${cand.tempo} ${cand.mode === 'gap' ? `gap ${Math.round(cand.gap * 100)}%` : cand.mode} bowed, production config, ${cand.merged} merged in the run; notes around it (index:kind:class) ${kinds}`);
  log('    blue = played (truth), orange = reported notes, dots = every analyzer reading (green confident, grey not). top panel OLD config, bottom PROD config.');

  // 2. one weak-fundamental note, heard above played, in the production config
  const pf = corpus.find((c) => c.name === 'recognised-page');
  const wtruth = tempoMap(TEMPOS[1], pf.notes.slice(0, 16), mulberry(1));
  const waudio = renderTake(wtruth, { timbre: 'weak', mode: 'gap', gap: 0.12, seed: 1 });
  const wheard = hear(waudio, 'prod');
  const { heardOf } = truthPairing(wtruth, wheard);
  let pick = heardOf.findIndex((h, i) => h !== null && wheard[h].midi > wtruth[i].midi);
  if (pick < 0) pick = heardOf.findIndex((h, i) => h !== null && wheard[h].midi !== wtruth[i].midi);
  if (pick < 0) pick = 3;
  const wt = wtruth[pick];
  const p2 = chart(join(CHARTS, 'weak-fundamental.png'), { truth: wtruth, audio: waudio, t0: Math.max(0, wt.t0 - 0.5), t1: wt.t0 + 0.9, m0: wt.midi - 14, m1: wt.midi + 14,
    labels: `recognised-page 84bpm weak fundamental, note ${pick} played midi ${wt.midi}` });
  const wh = heardOf[pick] === null ? null : wheard[heardOf[pick]];
  log(`  weak-fundamental note -> ${p2}`);
  log(`    note ${pick} played midi ${wt.midi}; production config heard ${wh ? `midi ${wh.midi} (${wh.midi - wt.midi > 0 ? '+' : ''}${wh.midi - wt.midi} semitones)` : 'nothing'}.`);
  log('');
}

log(`done in ${((Date.now() - T_GRID) / 1000).toFixed(0)}s`);
