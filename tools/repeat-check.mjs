// SAME-PITCH RE-ATTACKS, AND WHETHER A HELD NOTE EVER SPLITS.
//
// `npm run audio:fast` plays a SCALE, where every note is a new pitch, so the
// pitch change opens each note and nothing else is ever asked of the segmenter.
// A repeated note has no pitch change. It is the one case where the only
// evidence that a new note began is the sound itself dipping and coming back,
// and nothing measured it: on a page of 188 notes, 24 are the same pitch as the
// note before. This plays those, through the REAL Analyzer + NoteSegmenter
// (no browser, no microphone), and scores them three ways:
//
//   repeats    24 notes of one pitch at 125, 250 and 500 ms, with a gap of
//              3 / 5 / 12 / 25 % between them, and with a PARTIAL dip (the
//              sound falls to 35% and comes back, never silent). Reports how
//              many of the 24 were heard. "SLUR" is the same pitch with no dip
//              at all, which is one tone, and is the residual: expected merged.
//   held       one note held 2 s and 6 s, with vibrato of 50 and 80 cents (and
//              the loudness wobbling with it), over two seeds. Every one of
//              them must come back as ONE note. A split here is a defect.
//   page       the 188-note recognised page, played from its own notes at four
//              tempi, put through the same path and then through alignScore:
//              how many notes got no mark, and how many got the wrong head.
//
// Two CONFIGS (a clean sine with one harmonic, which is what fast-check uses;
// and a bowed, noisy, quiet recording) and a HELD-OUT set that is a different
// pitch, a different seed, a different sample rate and a different timbre.
//
//   node tools/repeat-check.mjs [--set design|heldout] [--baseline] [--attacks]
//
// --baseline passes `{ reattack: false }` to the segmenter. On a build without
// that option it changes nothing, which is how the same command is run on the
// code before and after.
import { readFileSync } from 'node:fs';
import { Analyzer } from '../src/audio/analyzer.js';
import { NoteSegmenter } from '../src/analysis/notes.js';
import { parseScore } from '../src/analysis/musicxml.js';
import { alignScore } from '../src/analysis/align-score.js';

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const opt = (n, d) => (has(n) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const SET = opt('set', 'design');
const BASELINE = has('baseline');
const ONLY = opt('only', null);
const STEP_ONLY = opt('step', null);   // e.g. --step 0.125, for a quick look
const MODE_ONLY = opt('mode', null);   // e.g. --mode partial, a substring of the row label
const TRACE = opt('trace', null);
const DUMP = has('dump');             // list every played note against what was heard, first seed
const CFG_ONLY = opt('config', null); // e.g. --config 0

// ---- the two sets -----------------------------------------------------------
// design: the thresholds were chosen on this. heldout: they were not looked at.
const TIMBRES = {
  // fast-check's own: a sine and half of its second harmonic.
  sine: (h) => (h === 1 ? 1 : h === 2 ? 0.5 : 0),
  // a bowed string: every harmonic at 1/h, six of them.
  bowed: (h) => (h <= 6 ? 1 / h : 0),
  // the fundamental is weak and the second and third do the carrying.
  weak: (h) => (h === 1 ? 0.2 : h === 2 ? 1 : h === 3 ? 0.7 : h === 4 ? 0.4 : 0),
};
const SETS = {
  design: {
    sr: 44100, midi: 72, seeds: [1, 2],
    configs: [
      { name: 'config 1: clean sine, loud', timbre: 'sine', gain: 1, noise: 0, am: 0 },
      { name: 'config 2: bowed, quiet, noisy', timbre: 'bowed', gain: 0.25, noise: 0.002, am: 0.1 },
    ],
  },
  heldout: {
    sr: 48000, midi: 55, seeds: [11, 12],
    configs: [
      { name: 'held-out 1: weak fundamental, G3, 48k', timbre: 'weak', gain: 0.6, noise: 0.001, am: 0.05 },
      { name: 'held-out 2: bowed, G5, quiet, 48k', timbre: 'bowed', gain: 0.12, noise: 0.002, am: 0.15, midi: 79 },
    ],
  },
};
// fresh: written AFTER the held-out set had already forced one change (the
// smoothing length, see `watchEnergy`), so it is the set nothing was tuned on.
SETS.fresh = {
  sr: 44100, midi: 62, seeds: [21, 22],
  configs: [
    { name: 'fresh 1: weak fundamental, D4', timbre: 'weak', gain: 0.3, noise: 0.002, am: 0.1 },
    { name: 'fresh 2: bowed, G2 (a cello open string), noisy', timbre: 'bowed', gain: 0.4, noise: 0.0015, am: 0.08, midi: 43 },
  ],
};
// blind: written after the quickness rule was added, to be read once.
SETS.blind = {
  sr: 32000, midi: 67, seeds: [31, 32],
  configs: [
    { name: 'blind 1: bowed, G4, 32k, noisy', timbre: 'bowed', gain: 0.15, noise: 0.003, am: 0.12 },
    { name: 'blind 2: weak fundamental, E5, 32k', timbre: 'weak', gain: 0.5, noise: 0.0005, am: 0.03, midi: 76 },
  ],
};
// final: written after the onset fix that the blind set's partial dips forced.
SETS.final = {
  sr: 44100, midi: 65, seeds: [41, 42],
  configs: [
    { name: 'final 1: bowed, F4, noisy', timbre: 'bowed', gain: 0.2, noise: 0.003, am: 0.1 },
    { name: 'final 2: weak fundamental, B2, quiet', timbre: 'weak', gain: 0.25, noise: 0.001, am: 0.06, midi: 47 },
  ],
};
const S = SETS[SET];

// ---- synthesis --------------------------------------------------------------
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

// One continuous voiced sound built note by note. `env(t)` is the loudness at
// absolute time t, `hz(t)` the frequency; the phase is integrated so a slur is
// one tone and not several.
function render({ sr, seconds, hz, env, cfg, seed }) {
  const n = Math.round(seconds * sr);
  const out = new Float32Array(n);
  const amp = TIMBRES[cfg.timbre];
  const parts = [];
  for (let h = 1; h <= 8; h++) if (amp(h)) parts.push([h, amp(h)]);
  const rand = rng(seed * 7919);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    phase += (2 * Math.PI * hz(t)) / sr;
    let v = 0;
    const e = env(t);
    if (e !== 0) for (const [h, a] of parts) v += a * Math.sin(phase * h);
    out[i] = 0.5 * cfg.gain * e * v + (cfg.noise ? cfg.noise * (rand() * 2 - 1) : 0);
  }
  return out;
}

const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);
const ramp = (x) => Math.max(0, Math.min(1, x));

// Notes of one pitch, `count` of them, `step` seconds apart. `dip` is the level
// the sound falls to between them (0 = silence, 1 = no dip at all).
function repeats({ cfg, midi, step, gap, dip, count = 24, seed }) {
  const sr = S.sr;
  const lead = 0.4;
  const g = gap * step;
  const played = Array.from({ length: count }, (_, i) => ({ midi, start: lead + i * step, end: lead + (i + 1) * step - g }));
  const r = rng(seed);
  // a note is never exactly on the grid
  const starts = played.map((p) => p.start - lead + (r() - 0.5) * 0.004);
  starts.forEach((s, i) => { played[i].start = lead + s; });
  const ATT = 0.003, EDGE = 0.002;
  const env = (t) => {
    const x = t - lead;
    if (x < 0) return 0;
    let i = 0;
    while (i + 1 < count && x >= starts[i + 1]) i++;
    const into = x - starts[i];
    const last = i === count - 1;
    const body = step - g;
    let level;
    if (into < body) level = (i === 0 ? 0 : dip) + (1 - (i === 0 ? 0 : dip)) * ramp(into / (i === 0 ? 0.02 : ATT));
    else level = last ? 1 - ramp((into - body) / 0.03) : 1 - (1 - dip) * ramp((into - body) / EDGE);
    return level * (1 + cfg.am * Math.sin(2 * Math.PI * 4.7 * t + seed));
  };
  const samples = render({ sr, seconds: lead + count * step + 0.4, hz: () => midiHz(midi), env, cfg, seed });
  return { samples, played, sr };
}

// One note held, with vibrato `cents` either side at 5.5 Hz and the loudness
// following it by `amDepth` (a bowed string's loudness does move with it).
function held({ cfg, midi, seconds, cents, amDepth, seed }) {
  const sr = S.sr;
  const lead = 0.3;
  const p0 = seed * 0.9;
  const hz = (t) => midiHz(midi + (cents / 100) * Math.sin(2 * Math.PI * 5.5 * t + p0));
  const env = (t) => {
    const x = t - lead;
    if (x < 0 || x > seconds) return 0;
    return ramp(x / 0.03) * ramp((seconds - x) / 0.05)
      * (1 + amDepth * Math.sin(2 * Math.PI * 5.5 * t + p0 + 1) + cfg.am * Math.sin(2 * Math.PI * 3.1 * t));
  };
  return { samples: render({ sr, seconds: lead + seconds + 0.4, hz, env, cfg, seed }), sr, played: [{ midi, start: lead, end: lead + seconds }] };
}

// ---- hearing ----------------------------------------------------------------
function hear(samples, sr, { attacks } = {}) {
  const analyzer = new Analyzer(sr, { windowSize: 4096, hopSize: 1024 });
  const segmenter = BASELINE ? new NoteSegmenter({ reattack: false }) : new NoteSegmenter();
  const heard = [];
  const CHUNK = 1024;
  if (TRACE && !hear.traced) {
    // what the re-attack rule saw, for one stretch of time: --trace 5.2,5.8
    hear.traced = true;
    const [t0, t1] = TRACE.split(',').map(Number);
    const settle = segmenter.settleReattack?.bind(segmenter);
    if (settle) segmenter.settleReattack = (f, o) => {
      const r = segmenter.reRises[0];
      const res = settle(f, o);
      if (f.time >= t0 && f.time <= t1) console.log(`    settle  frame ${f.time.toFixed(3)} rise ${r.at.toFixed(3)} midi ${f.midiFloat.toFixed(2)} notes closed ${o.length}`);
      return res;
    };
    const watch = segmenter.watchEnergy?.bind(segmenter);
    if (watch) segmenter.watchEnergy = (b) => {
      const was = segmenter.energy.state;
      const n0 = segmenter.reRises.length;
      watch(b);
      const e = segmenter.energy;
      if (b[0].at >= t0 && b[0].at <= t1 && (was !== e.state || segmenter.reRises.length !== n0)) {
        console.log(`    energy  @${b[0].at.toFixed(3)} ${was} -> ${e.state} top ${e.top.toFixed(4)} floor ${e.floor.toFixed(4)} rises ${segmenter.reRises.length}`);
      }
    };
  }
  for (let at = 0; at < samples.length; at += CHUNK) {
    for (const reading of analyzer.push(samples.subarray(at, Math.min(samples.length, at + CHUNK)))) {
      if (TRACE) {
        const [t0, t1] = TRACE.split(',').map(Number);
        if (reading.time >= t0 && reading.time <= t1) console.log(`    reading ${reading.time.toFixed(3)} f ${reading.frequency?.toFixed(1)} conf ${reading.confidence?.toFixed(2)} rms ${reading.rms.toFixed(4)}`);
      }
      if (attacks && reading.attack) attacks.add(Math.round(reading.attack.at * 1000));
      for (const note of segmenter.push(reading)) heard.push(note);
    }
  }
  for (const note of segmenter.flush()) heard.push(note);
  return heard;
}

// Each played note against the nearest heard one, nearest first, within half a
// step (never more than 150 ms): a note is "heard" if something started near it.
function pair(played, heard, reach) {
  const cand = [];
  played.forEach((p, pi) => heard.forEach((h, hi) => {
    const d = Math.abs(h.start - p.start);
    if (d <= reach) cand.push({ pi, hi, d });
  }));
  cand.sort((a, b) => a.d - b.d);
  const tp = new Set(); const th = new Set(); const m = [];
  for (const c of cand) {
    if (tp.has(c.pi) || th.has(c.hi)) continue;
    tp.add(c.pi); th.add(c.hi); m.push(c);
  }
  return m;
}

const pct = (a, b) => `${a}/${b}`;
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };

// ---- the three measurements -------------------------------------------------
const results = { recovered: {}, extras: {}, falseSplits: 0, falseCases: 0 };
function runRepeats() {
  const STEPS = STEP_ONLY ? [Number(STEP_ONLY)] : [0.125, 0.25, 0.5];
  const MODES = [
    { label: '3% gap', gap: 0.03, dip: 0 },
    { label: '5% gap', gap: 0.05, dip: 0 },
    { label: '12% gap', gap: 0.12, dip: 0 },
    { label: '25% gap', gap: 0.25, dip: 0 },
    { label: 'partial dip 35%', gap: 0.2, dip: 0.35 },
    { label: 'SLUR (no dip)', gap: 0, dip: 1 },
  ];
  for (const [ci, cfg] of S.configs.entries()) {
    if (CFG_ONLY !== null && Number(CFG_ONLY) !== ci) continue;
    const midi = cfg.midi ?? S.midi;
    console.log(`\n${cfg.name} — 24 notes of ONE pitch (midi ${midi}); notes heard of 24 [extra], summed over ${S.seeds.length} seeds as a range`);
    console.log(`  ${'mode'.padEnd(18)}${STEPS.map((s) => `${s * 1000}ms`.padStart(14)).join('')}`);
    for (const mode of MODES) {
      if (MODE_ONLY && !mode.label.includes(MODE_ONLY)) continue;
      let line = `  ${mode.label.padEnd(18)}`;
      for (const step of STEPS) {
        const got = [];
        const ext = [];
        const lags = [];
        for (const seed of S.seeds) {
          const { samples, played, sr } = repeats({ cfg, midi, step, gap: mode.gap, dip: mode.dip, seed });
          const heard = hear(samples, sr);
          const m = pair(played, heard, Math.min(0.15, step / 2));
          if (DUMP && seed === S.seeds[0]) {
            console.log(`  [dump ${mode.label} ${step * 1000}ms] heard ${heard.length}:`);
            played.forEach((p, i) => { const c = m.find((q) => q.pi === i); console.log(`    played ${i} @${p.start.toFixed(3)}  ${c ? `heard @${heard[c.hi].start.toFixed(3)}-${heard[c.hi].end.toFixed(3)}` : 'MISSING'}`); });
            heard.forEach((h) => { if (!m.some((c) => heard[c.hi] === h)) console.log(`    extra @${h.start.toFixed(3)}-${h.end.toFixed(3)}`); });
          }
          got.push(m.length);
          ext.push(heard.length - m.length);
          m.forEach((c) => lags.push(heard[c.hi].start - played[c.pi].start));
        }
        const lo = Math.min(...got); const hi = Math.max(...got);
        const x = Math.max(...ext);
        line += `${(lo === hi ? `${lo}` : `${lo}-${hi}`).padStart(8)}${x ? ` [+${x}]`.padEnd(6) : ''.padEnd(6)}`;
        results.recovered[`${cfg.name}|${mode.label}|${step}`] = lo;
        results.extras[`${cfg.name}|${mode.label}|${step}`] = x;
      }
      console.log(line);
    }
  }
}

function runHeld() {
  for (const cfg of S.configs) {
    const midi = cfg.midi ?? S.midi;
    const cases = [];
    for (const seconds of [2, 6]) {
      for (const [cents, amDepth] of [[0, 0], [50, 0.2], [80, 0.2], [50, 0.35], [80, 0.35]]) {
        const counts = S.seeds.map((seed) => {
          const { samples, sr } = held({ cfg, midi, seconds, cents, amDepth, seed });
          return hear(samples, sr).length;
        });
        cases.push({ seconds, cents, amDepth, counts });
      }
    }
    console.log(`\n${cfg.name} — ONE held note, notes heard (must be 1), per seed [${S.seeds.join(', ')}]`);
    for (const c of cases) {
      const extra = c.counts.reduce((a, n) => a + Math.max(0, n - 1), 0);
      results.falseSplits += extra;
      results.falseCases += c.counts.length;
      console.log(`  ${String(c.seconds).padStart(2)} s  vibrato ±${String(c.cents).padStart(2)} cents  loudness ±${Math.round(c.amDepth * 100)}%   ${c.counts.join(' ')}${extra ? `   <-- ${extra} EXTRA` : ''}`);
    }
  }
}

function runPage() {
  const xml = readFileSync(new URL('../test/fixtures/recognised-page.musicxml', import.meta.url), 'utf8');
  const score = parseScore(xml, { partIndex: 0, steadyBars: true }).notes;
  const sr = S.sr;
  const TEMPI = opt('bpm', null) ? [Number(opt('bpm'))] : [60, 84, 100, 120];
  for (const [ci, cfg] of S.configs.entries()) {
    if (CFG_ONLY !== null && Number(CFG_ONLY) !== ci) continue;
    console.log(`\n${cfg.name} — the 188-note recognised page played from its own notes (12% off the end of each), then alignScore`);
    console.log('  tempo    heard   unmarked (no note found)   of which repeats   wrong head   extra notes');
    for (const bpm of TEMPI) {
      const spb = 60 / bpm;
      const seed = S.seeds[0];
      const events = score.map((n) => {
        const start = 0.4 + n.onsetBeats * spb;
        return { midi: n.midi, start, end: start + Math.max(0.045, n.durBeats * spb * 0.88) };
      });
      const total = events.at(-1).end + 0.5;
      const evAt = (t) => {
        // binary-ish scan is fine at this size
        for (let i = events.length - 1; i >= 0; i--) if (t >= events[i].start - 0.01) return i;
        return -1;
      };
      let lastI = 0;
      const find = (t) => {
        while (lastI + 1 < events.length && t >= events[lastI + 1].start - 0.01) lastI++;
        while (lastI > 0 && t < events[lastI].start - 0.01) lastI--;
        return lastI;
      };
      void evAt;
      const env = (t) => {
        const e = events[find(t)];
        if (t < e.start || t > e.end + 0.004) return 0;
        return ramp((t - e.start) / 0.003) * ramp((e.end - t) / 0.004 + 0.0001);
      };
      const hz = (t) => midiHz(events[find(t)].midi);
      // Phase is integrated through the change of pitch, as a slur does; the
      // gap between notes is silent, so each still has an attack.
      const samples = render({ sr, seconds: total, hz, env, cfg, seed });
      const heard = hear(samples, sr);
      const aligned = alignScore(heard, score, { nearMiss: true });
      const paired = aligned.attempts.filter((a) => a.played);
      if (DUMP && TRACE) {
        const [t0, t1] = TRACE.split(',').map(Number);
        heard.filter((h) => h.end >= t0 && h.start <= t1).forEach((h) => console.log(`    heard ${h.start.toFixed(3)}-${h.end.toFixed(3)} midi ${h.midi}`));
      }
      if (DUMP) {
        // heard notes that were matched to no score note: where, how long, which pitch
        const used = new Set(paired.map((a) => a.played));
        heard.filter((h) => !used.has(h)).forEach((h) => {
          const near = events.reduce((b, e, i) => (Math.abs(e.start - h.start) < Math.abs(events[b].start - h.start) ? i : b), 0);
          console.log(`    extra ${h.start.toFixed(3)}-${h.end.toFixed(3)} midi ${h.midi}; nearest played #${near} @${events[near].start.toFixed(3)} midi ${events[near].midi} dur ${(events[near].end - events[near].start).toFixed(3)}`);
        });
      }
      const unmarked = score.length - paired.length;
      const rep = new Set(score.map((n, i) => (i > 0 && n.midi === score[i - 1].midi ? n.id : null)).filter(Boolean));
      const unmarkedRepeats = aligned.attempts.filter((a, i) => !a.played && rep.has(score[i].id)).length;
      const wrongHead = paired.filter((a) => a.scoreNoteId !== undefined && a.scoreNoteId !== score[aligned.attempts.indexOf(a)].id).length;
      console.log(`  ${String(bpm).padStart(3)}bpm ${String(heard.length).padStart(6)}   ${String(unmarked).padStart(8)}${String(unmarkedRepeats).padStart(22)}`
        + `${String(wrongHead + (aligned.wrong ?? 0)).padStart(17)}${String(aligned.extra).padStart(15)}`);
      results.recovered[`page|${cfg.name}|${bpm}`] = unmarked;
    }
  }
}

if (has('attacks')) {
  // Does reading.attack fire once per real onset?
  const cfg = S.configs[0];
  for (const midi of [36, 48, 60, 72]) {
    for (const step of [0.125, 0.25]) {
      const set = new Set();
      const { samples, sr } = repeats({ cfg, midi, step, gap: 0.12, dip: 0, seed: 1 });
      hear(samples, sr, { attacks: set });
      console.log(`  midi ${midi}  ${step * 1000}ms  24 notes  distinct attack times ${set.size}`);
    }
  }
  process.exit(0);
}

console.log(`\nSET: ${SET}${BASELINE ? ' (baseline: reattack off)' : ''}`);
if (!ONLY || ONLY === 'repeats') runRepeats();
if (!ONLY || ONLY === 'held') {
  runHeld();
  console.log(`\n  held-note false splits: ${results.falseSplits} extra notes over ${results.falseCases} runs`);
}
if (!ONLY || ONLY === 'page') runPage();
