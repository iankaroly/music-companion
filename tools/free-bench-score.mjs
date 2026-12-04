// THE SCORING RULES of tools/free-bench.mjs. Pure functions, no files, no aligner (tests/free-bench.test.js).
//
// A click is one time per SCORE note. A score note may have been played once, several times (a repeat, a restart) or
// never (a skip), so the truth is keyed by scoreId and may hold 0, 1 or many occurrences.
//
// THE OCCURRENCE RULE
//   1. A note with NO occurrence has no right answer. It is left out of every accuracy denominator and reported on its
//      own: `refused` = the share of such notes the aligner gave no time (null), which is the right answer for them.
//   2. A note with one or more occurrences counts once. It is RIGHT if its click lands in the window of ANY of them:
//      the player tapped a note that was played twice and heard it. `first` is the strict variant: only the first
//      playing counts, which is what the app promises today (scan-sync.js timeOf).
//   3. `err` is the signed distance to the NEAREST occurrence; within 50/100/250 ms is |err|.
//   4. `occ` is the share of all OCCURRENCES (not notes) hit by any time the aligner gave for that note: an aligner
//      that returns `times: [..]` beside `start` can reach 100, one that gives a single time cannot.
//   5. A row the dataset audit marked `suspect` (its own sound does not support the label) only ENDS the window of the note
//      before it. A note with any suspect playing is left out of every accuracy denominator, whatever the click did (a click
//      on that playing cannot be judged), and counted as `suspect`; `withSuspect` gives the numbers with them in.
//   6. An id the manifest lists as `unlabelled` (no label could be paired with it) is neither played nor skipped: left out.
//   7. Length and tempo bins always come from a note's FIRST occurrence, so that the denominators are the same for
//      every aligner.
//
// THE WINDOW of an occurrence is [start - 30 ms, next note start). The next note is the next start in the RECORDING
// (not in the score) of another score event; notes of one chord (same onsetBeats, same occurrence) do not end each
// other's window. The last note of the recording ends at its own end.
// `extras` = things the player played that are not in the score ({start, end}); they end windows and are never scored.
// RIGHTc / @50c: the same with every label moved by the dataset's own label offset (`labelOffset`, seconds: how long after
// the label the sound begins, tools/bench-data/label-offsets.mjs, measured without any aligner). MusicNet labels lie about
// 40 ms before the sound. That alone does not stop the trick: the window is one-sided, so a constant delay raises RIGHT, and
// RIGHTc, on nearly every set (urmp, hybrid: +20 ms takes both from 73.8 to 87.6).
// RIGHT0 / @50z: RIGHT and @50 after the group's own signed median is taken off every click. A constant delay cannot move them:
// COMPARE ALIGNERS BY RIGHT0; a gain in RIGHT that is not in RIGHT0 is a delay, not a better alignment.
// `floorMs` (a manifest's labelFloorMs): labels not good enough for the narrow numbers, so anything tighter is null.
// LENGTH is the sounding length the player gave it: min(end, next note start) - start.
// STRAY is how far the note's seconds-per-written-beat is from the local tempo (the median over the 6 playings either
// side of it, itself left out): max(r, 1/r) - 1. A scrambled score strays by construction. `jump`: the next playing is
// not the next event of the score (repeat, skip, end). `n/a`: fewer than 4 neighbours to take a tempo from.

export const EARLY = 0.03;
export const LENGTH_BINS = ['<60', '60-100', '100-150', '150-300', '>300'];
export const STRAY_BINS = ['<10%', '10-25%', '25-50%', '50-100%', '>100%', 'jump', 'n/a'];
const beatKey = (b) => Math.round(b * 1e6);

export function lengthBin(ms) {
  return ms < 60 ? '<60' : ms < 100 ? '60-100' : ms < 150 ? '100-150' : ms <= 300 ? '150-300' : '>300';
}
export function strayBin(x) {
  if (x === 'jump' || x === 'n/a') return x;
  return x < 0.1 ? '<10%' : x < 0.25 ? '10-25%' : x < 0.5 ? '25-50%' : x <= 1 ? '50-100%' : '>100%';
}

// What is wrong with a manifest, as sentences; [] = usable. `seconds` (the length of the wav) is optional.
export function problemsOf(item, seconds) {
  const out = [];
  for (const k of ['id', 'set', 'split', 'instrument', 'wav', 'labelQuality', 'license', 'licenseUse']) if (!item?.[k]) out.push(`no ${k}`);
  if (!['design', 'exam', 'fresh'].includes(item?.split)) out.push(`split is ${item?.split}`);
  if (!Number.isFinite(item?.a4)) out.push('a4 is not a number');
  if (!item?.scoreNotes?.length || !item?.truth?.length) return [...out, 'no scoreNotes or no truth'];
  const ids = new Set();
  let nan = 0; let timed = 0;
  for (const n of item.scoreNotes) {
    if (ids.has(n.id)) out.push(`score id ${n.id} twice`);
    ids.add(n.id);
    if (![n.midi, n.onsetBeats, n.durBeats].every(Number.isFinite)) nan++;
    if (Object.keys(n).some((k) => !['id', 'midi', 'onsetBeats', 'durBeats'].includes(k))) timed++;
  }
  if (nan) out.push(`${nan} score notes with a missing number`);
  if (timed) out.push(`${timed} score notes carry a field other than id, midi, onsetBeats, durBeats`);
  const seen = new Set();
  let orphan = 0; let bad = 0; let late = 0; let twice = 0;
  for (const t of item.truth) {
    if (!ids.has(t.scoreId)) orphan++;
    if (!(Number.isFinite(t.start) && Number.isFinite(t.end) && t.start >= 0 && t.end >= t.start)) bad++;
    if (seconds && t.start > seconds) late++;
    const k = `${t.scoreId}|${t.occurrence ?? 0}`;
    if (seen.has(k)) twice++;
    seen.add(k);
  }
  if (orphan) out.push(`${orphan} truth rows name no score note`);
  if (bad) out.push(`${bad} truth rows with an impossible start/end`);
  if (late) out.push(`${late} truth rows start after the audio ends`);
  if (twice) out.push(`${twice} truth rows repeat a scoreId+occurrence`);
  return out;
}

// The first `seconds` of the truth. The SCORE is not touched: the aligner is not told where the recording stops.
// A note that starts in the last half second is cut off mid-sound: not scored and not called unplayed.
export function head(item, seconds) {
  const truth = item.truth.filter((t) => t.start < seconds - 0.5);
  const edge = item.truth.filter((t) => t.start >= seconds - 0.5 && t.start < seconds).map((t) => t.scoreId);
  const extras = item.extras?.filter((t) => t.start < seconds);
  return { ...item, truth, extras, unlabelled: [...(item.unlabelled ?? []), ...edge] };
}
// EXCERPT KNOWN: `head`, and the score is cut to the part it covers as well (every note played in it and every note between
// those). The cut is read from the truth, so the aligner is told where the recording stops: an easier task, always labelled.
export function excerpt(item, seconds) {
  const truth = item.truth.filter((t) => t.start < seconds - 0.5);
  const played = new Set(truth.map((t) => t.scoreId));
  let last = -Infinity;
  for (const n of item.scoreNotes) if (played.has(n.id)) last = Math.max(last, n.onsetBeats);
  return { ...item, truth, scoreNotes: item.scoreNotes.filter((n) => played.has(n.id) || n.onsetBeats < last) };
}

// Every occurrence with its window end, length and stray, sorted by time; plus the occurrences of each score note.
export function occurrencesOf(scoreNotes, truth, extras = []) {
  const note = new Map(scoreNotes.map((n) => [n.id, n]));
  const beats = [...new Set(scoreNotes.map((n) => beatKey(n.onsetBeats)))].sort((a, b) => a - b);
  const rank = new Map(beats.map((b, i) => [b, i]));
  const occ = truth.map((t) => ({
    scoreId: t.scoreId, start: t.start, end: t.end, occurrence: t.occurrence ?? 0, suspect: !!t.suspect, beat: beatKey(note.get(t.scoreId).onsetBeats),
  })).sort((a, b) => a.start - b.start || a.beat - b.beat);
  occ.forEach((o, k) => {
    o.next = o.end;
    for (let j = k + 1; j < occ.length; j++) {
      const p = occ[j];
      if (p.start <= o.start + 1e-3) continue;
      if (p.beat === o.beat && p.occurrence === o.occurrence) continue;
      o.next = p.start; break;
    }
    for (const x of extras) if (x.start > o.start + 1e-3 && x.start < o.next) o.next = x.start;
    o.next = Math.max(o.next, o.start + 1e-3);
    o.length = Math.max(0, Math.min(o.end, o.next) - o.start);
  });
  // playings: one entry per event per time it was played
  const playings = [];
  for (const o of occ) {
    const p = playings[playings.length - 1];
    if (p && p.beat === o.beat && p.occurrence === o.occurrence) { p.of.push(o); continue; }
    playings.push({ beat: o.beat, occurrence: o.occurrence, start: o.start, of: [o], rate: null });
  }
  for (let k = 0; k + 1 < playings.length; k++) {
    const a = playings[k]; const b = playings[k + 1];
    if (rank.get(b.beat) === rank.get(a.beat) + 1) a.rate = (b.start - a.start) / ((b.beat - a.beat) / 1e6);
  }
  playings.forEach((p, k) => {
    let stray = 'jump';
    if (p.rate > 0) {
      const near = [];
      for (let j = Math.max(0, k - 6); j <= Math.min(playings.length - 1, k + 6); j++) if (j !== k && playings[j].rate > 0) near.push(playings[j].rate);
      near.sort((x, y) => x - y);
      const r = near.length >= 4 ? p.rate / near[near.length >> 1] : NaN;
      stray = Number.isFinite(r) ? Math.max(r, 1 / r) - 1 : 'n/a';
    }
    for (const o of p.of) o.stray = stray;
  });
  const byNote = new Map(scoreNotes.map((n) => [n.id, []]));
  for (const o of occ) byNote.get(o.scoreId).push(o);
  return { occ, byNote };
}

// clicks: one { start, times? } or null per score note, in the order of scoreNotes. Returns one row per score note.
export function scoreItem({ scoreNotes, truth, clicks, extras = [], unlabelled = [], labelOffset = 0 }) {
  const { byNote } = occurrencesOf(scoreNotes, truth, extras);
  const beats = new Map();
  for (const n of scoreNotes) beats.set(beatKey(n.onsetBeats), (beats.get(beatKey(n.onsetBeats)) ?? 0) + 1);
  const unl = new Set(unlabelled);
  const inside = (t, o, off = 0) => Number.isFinite(t) && t >= o.start + off - EARLY && t < o.next + off;
  return scoreNotes.map((n, i) => {
    const occ = byNote.get(n.id);
    const click = Number.isFinite(clicks[i]?.start) ? clicks[i].start : null;
    const times = (clicks[i]?.times ?? [click]).filter(Number.isFinite);
    if (!occ.length) return unl.has(n.id) ? { i, id: n.id, unlabelled: true, skipped: true, click } : { i, id: n.id, skipped: true, click };
    const nearest = (off) => { let e = null; if (click !== null) for (const o of occ) if (e === null || Math.abs(click - o.start - off) < Math.abs(e)) e = click - o.start - off; return e; };
    return {
      i, id: n.id, midi: n.midi, skipped: false, click, start: occ[0].start, err: nearest(0), errC: nearest(labelOffset),
      right: occ.some((o) => inside(click, o)), rightC: occ.some((o) => inside(click, o, labelOffset)), first: inside(click, occ[0]),
      win: occ.map((o) => [o.start, o.next]), occ: occ.length, occHit: occ.filter((o) => times.some((t) => inside(t, o))).length,
      len: lengthBin(occ[0].length * 1000), stray: strayBin(occ[0].stray), lengthMs: occ[0].length * 1000,
      ...(occ.some((o) => o.suspect) ? { suspect: true } : {}), ...(beats.get(beatKey(n.onsetBeats)) > 1 ? { chord: true } : {}),
    };
  });
}

const pct = (a, b) => (b ? (100 * a) / b : null);
const quant = (xs, f) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(xs.length * f))] : null);

export function summarize(rows, { floorMs = 0 } = {}) {
  const judged = rows.filter((r) => !r.skipped);
  const played = judged.filter((r) => !r.suspect);
  const skipped = rows.filter((r) => r.skipped && !r.unlabelled);
  const n = played.length;
  const narrow = floorMs <= 30; // RIGHT has a 30 ms edge
  const near = (set, ms, key = 'err') => (ms < floorMs ? null : pct(set.filter((r) => r[key] !== null && Math.abs(r[key]) <= ms / 1000).length, set.length));
  const share = (set, key) => (narrow ? pct(set.filter((r) => r[key]).length, set.length) : null);
  const errs = played.filter((r) => r.err !== null).map((r) => r.err * 1000);
  const errsC = played.filter((r) => r.err !== null).map((r) => (r.errC ?? r.err) * 1000).sort((a, b) => a - b);
  const abs = errs.map(Math.abs).sort((a, b) => a - b);
  const signed = quant([...errs].sort((a, b) => a - b), 0.5) / 1000;
  const med = Math.abs(signed) <= 0.1 ? signed : 0; // more than that is not a delay, it is being somewhere else (the `wrong` and `shift` controls)
  const right0 = played.filter((r) => r.click !== null && r.win?.some(([a, b]) => r.click - med >= a - EARLY && r.click - med < b)).length;
  const near0 = played.filter((r) => r.click !== null && r.win?.some(([a]) => Math.abs(r.click - med - a) <= 0.05)).length;
  const bins = (key, names) => Object.fromEntries(names.map((b) => {
    const g = played.filter((r) => r[key] === b);
    return [b, { n: g.length, right: share(g, 'right'), w100: near(g, 100) }];
  }));
  return {
    notes: n, right: share(played, 'right'), rightC: share(played, 'rightC'), right0: narrow ? pct(right0, n) : null, w50Z: floorMs > 50 ? null : pct(near0, n), first: share(played, 'first'),
    w50: near(played, 50), w50C: near(played, 50, 'errC'), w100: near(played, 100), w250: near(played, 250),
    medianMs: quant(abs, 0.5), p90Ms: quant(abs, 0.9), signedMedianMs: quant(errs.sort((a, b) => a - b), 0.5), signedMedianCMs: quant(errsC, 0.5),
    // the near misses the 30 ms edge makes: more than 30 ms before the note, less than 250
    early: narrow ? pct(played.filter((r) => !r.right && r.err !== null && r.err < -EARLY && r.err >= -0.25).length, n) : null,
    none: pct(played.filter((r) => r.click === null).length, n),
    occurrences: played.reduce((a, r) => a + r.occ, 0), occ: narrow ? pct(played.reduce((a, r) => a + r.occHit, 0), played.reduce((a, r) => a + r.occ, 0)) : null,
    skipped: skipped.length, refused: pct(skipped.filter((r) => r.click === null).length, skipped.length),
    suspect: judged.length - n, unlabelled: rows.filter((r) => r.unlabelled).length,
    withSuspect: { notes: judged.length, right: share(judged, 'right'), w50: near(judged, 50), w100: near(judged, 100), w250: near(judged, 250) },
    byLength: bins('len', LENGTH_BINS), byStray: bins('stray', STRAY_BINS),
  };
}
// REAL FAST: notes a person really played fast (not sped-up audio, not one note of a chord). Length bins are too coarse for
// the claim, so they are cumulative; under MIN_FAST notes the number is not a measurement and says so.
export const MIN_FAST = 100;
export const FAST_LIMITS = [60, 80, 100, 120, 150];
// `all` is the same with the suspect-label notes in: the label audit loses its power on short notes (it calls 69% of the URMP
// notes under 100 ms suspect), so dropping them drops most of the fast playing. Read both.
export function realFast(rows, opts) {
  const solo = rows.filter((r) => !r.skipped && !r.chord);
  return FAST_LIMITS.map((ms) => {
    const g = solo.filter((r) => r.lengthMs < ms); const s = summarize(g, opts); const q = s.withSuspect;
    return { ms, n: s.notes, right: s.right, rightC: s.rightC, w50C: s.w50C, w100: s.w100, enough: s.notes >= MIN_FAST, all: { n: q.notes, right: q.right, w100: q.w100, enough: q.notes >= MIN_FAST } };
  });
}
