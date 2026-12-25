// Which click-time aligner the app uses: the segmenter-and-pairing estimate alone ('old'), or the hybrid that keeps its
// confident notes and solves the gaps between them from the audio frame by frame ('hybrid', src/analysis/gap-path.js), or
// one path that may start, stop, go back and skip anywhere ('jumps', src/analysis/jump-path.js: a note nobody played gets
// no time, a note played twice gets both), or that path with each placed note that came out of near silence put on its
// own attack ('jumps+attack': the bench's `--aligner jumps --opts '{"attack":true}'`). A per-viewer convenience in the
// same style as instruments.js: stored in the browser, read defensively, and the app renders the same without it.
const KEY = 'aligner';
// THE OPTIONS EACH CHOICE HANDS clicksFromAlignment (scan-sync.js), besides the take's audio: exactly what
// tools/free-bench.mjs hands it for the same name, so the app's clicks are the bench's. null = the old estimate.
export const ALIGNERS = Object.freeze({
  old: null,
  hybrid: Object.freeze({ aligner: 'hybrid' }),
  jumps: Object.freeze({ aligner: 'jumps' }),
  'jumps+attack': Object.freeze({ aligner: 'jumps', jumps: Object.freeze({ attack: true }) }),
  // the same with every placed note that repeats the pitch before it put on that pitch's own re-attack (repeat-attack.js,
  // wave 4): the bench's `--aligner jumps --opts '{"attack":true,"repeats":true}'`. The notation default since the fresh test.
  'jumps+attack+repeats': Object.freeze({ aligner: 'jumps', jumps: Object.freeze({ attack: true, repeats: true }) }),
});
// THE NOTATION DEFAULT: what a viewer who never chose gets (and one whose stored choice is not known). A scanned page does
// not read it (its own key, SCAN below). 'jumps+attack+repeats' since 2026-12-06 (Ian's OK): the pre-registered fresh test
// (~/data/sync-bench/wave4/fresh-RULE.md OUTCOME, run once on w4-all c7e9ea8, 354 unseen items, pooled) gave @100 82.4 -> 91.4,
// RIGHT0 82.2 -> 88.5, hard miss 10.7 -> 4.8 against 'old'; leak control 0 of 14783 clicks differ. Costs: sung takes with the
// rhythm known @100 99.4 -> 96.8; CPU ~1.4 s per minute of audio against 0.2 (desktop). A stored 'old' still wins.
export const DEFAULT_ALIGNER = 'jumps+attack+repeats';
const known = (id) => (Object.hasOwn(ALIGNERS, id) ? id : DEFAULT_ALIGNER);

export function loadAligner(storage = globalThis.localStorage) {
  try {
    return known(storage?.getItem(KEY));
  } catch {
    return DEFAULT_ALIGNER;
  }
}

export function saveAligner(id, storage = globalThis.localStorage) {
  const value = known(id);
  try {
    storage?.setItem(KEY, value);
  } catch { /* survivable */ }
  return value;
}

// The options `clicksFromAlignment` takes for a take's recording, or null where the old aligner is chosen or
// the recording cannot be read back. `recording` is an audio/recording.js Recorder.
// The recording is read back once per take (and length: a take still growing is read again), as the scan route below:
// every paint (a pin, an undo, a resize) asked for a fresh copy of the whole take (wave 3 code review 3).
const copies = new WeakMap();
export function samplesOf(recording) {
  const kept = copies.get(recording);
  if (kept && kept.duration === recording.duration) return kept.samples;
  const samples = recording.extract(0, recording.duration);
  copies.set(recording, { duration: recording.duration, samples });
  return samples;
}

export function clickOptionsFor(recording, aligner = loadAligner(), { a4 = null, listen = PATH_LISTEN } = {}) {
  const chosen = ALIGNERS[known(aligner)];
  if (!chosen || typeof recording?.extract !== 'function') return null;
  const samples = samplesOf(recording);
  if (!samples?.length) return null;
  // a new options object each time (the samples shared): the route may add to its options (heard, pins), and the table
  // above stays as it is
  return listenAt({ ...chosen, ...(chosen.jumps ? { jumps: { ...chosen.jumps } } : {}), audio: { samples, sampleRate: recording.sampleRate } }, a4, listen);
}

// WHERE THE PATH LISTENS FOR EACH PRINTED PITCH (wave 6 keepcolour; ~/data/sync-bench/wave6/keepcolour/REPORT.md). The path with
// jumps and the hybrid confirm a note's place by the rise of its pitch's evidence (gap-path.js frameEvidence: the strongest
// harmonic peak within `halfCents` of where the pitch is, at `a4`). Their defaults are A 440 and +-25 c, whatever A the player
// set. A note played 30 c sharp on a part tuned to A 448 (+31 c: urmp is tuned 437.5-448) sits ~60 c above where it is listened
// for: its evidence never rises, its place is refused as a guess and the note goes grey ('its place in the recording is a guess').
// Known-detune bench, fit half, jumps+attack+repeats: of the coloured notes that lost their colour once shifted, 69 % went that way.
//   'a440'  as before 2026-12-07: A 440, +-25 c.
//   'a4'    the A the player set (the one the colours are judged against), and +-PATH_HALF_CENTS.
// Notation only: a scanned page's routes (scanClickOptionsFor) are unchanged.
//   'a4off'  as 'a4' only where the player's A is more than PATH_OFF_CENTS from 440; otherwise exactly 'a440' (wave 6 keepcolour
//            round 2: the +-40 c band alone cost MusicNet (A 440) 0.5 @100 on the path, 86.1 -> 85.6, free-bench design).
export const PATH_LISTENS = Object.freeze(['a440', 'a4', 'a4off']);
// DEFAULT since 2026-12-07 (wave 6 keepcolour, LEAD'S CALL with the owner asleep, flagged to him): PATH_LISTEN 'a4off' with tuning
// 'cents+near2'. Known-detune bench (tools/detune-bench.mjs), CHECK half (urmp 04 06 10 13 17 21 23 28 30 32 43 + MusicNet 2218/2220/2222,
// run once), jumps+attack+repeats: share of shifted coloured notes that lose their colour 34.8 -> 17.8 % against a pre-written bar of
// 17.4 % = clause 1 MISSED by 0.4 points (a +-1 c shift alone loses 13.5 % on the fit half: the clause mostly measures the shifter);
// coloured as recorded 29.3 -> 38.2 %, sign right 99.5 -> 99.5 %, wrong-way 1 -> 1, err p90 1.44 -> 1.46 c; route old 17.4 -> 17.2 % lost.
// Notation @100 / RIGHT0 unchanged (free-bench design: MusicNet 86.1 / 77.7 identical; urmp at its own A 97.5 -> 97.6 / 90.1 -> 90.6).
// ~/data/sync-bench/wave6/keepcolour/REPORT.md FINAL-2.
export const PATH_LISTEN = 'a4off';
export const PATH_HALF_CENTS = 40;
export const PATH_OFF_CENTS = 5;
const offCents = (a4) => (Number.isFinite(a4) && a4 > 0 ? Math.abs(1200 * Math.log2(a4 / 440)) : 0);
/** The click options with the path's evidence listening at `a4` (+-PATH_HALF_CENTS) under 'a4' (and 'a4off' where the A is off
 * 440); as given under 'a440' or for 'old'. */
export function listenAt(options, a4, listen = PATH_LISTEN) {
  if (listen === 'a4off' && offCents(a4) <= PATH_OFF_CENTS) return options;
  if (!options || (listen !== 'a4' && listen !== 'a4off')) return options;
  const at = { ...(Number.isFinite(a4) && a4 > 0 ? { a4 } : {}), halfCents: PATH_HALF_CENTS };
  if (options.aligner === 'jumps') return { ...options, jumps: { ...(options.jumps ?? {}), gap: { ...(options.jumps?.gap ?? {}), ...at } } };
  if (options.aligner === 'hybrid') return { ...options, hybrid: { ...(options.hybrid ?? {}), ...at } };
  return options;
}

// How a take is found on a scanned page: the note aligner with its agreement floor ('old'), or one path through the page
// judged against takes that are not this music ('path', src/analysis/scan-match.js). The same kind of choice as the one
// above, kept under its own key; a stored 'old' stays 'old'.
const PAIRING = 'pairing';
// THE SCANNED-PAGE PAIRING DEFAULT (lead's call, wave 3 codefix): 'path'. 'old' refused every whole real take on the design
// pages (e2e 2217-2222: right note 0 on every page kind) and accepted 40 of 234 wrong loops; 'path' accepts the whole takes
// and refuses every wrong and foreign take, and costs practice loops and takes under ~80 notes (scan-times-check).
// FLIPPED TO 'path+scraps' (wave 4 tempo, refusal check ~/data/sync-bench/wave4/tempo/REPORT-refusal.md; design 2217-2222,
// scan-times-check): wrong takes 0 of 78 accepted and foreign 0 of 1482 (same as 'path'), wrong-20 0 of 234, wrong/foreign loops 0
// of 4914; right loops 13 -> 17 of 486, right 80-note stretches 27 -> 35 of 54. Right note % of sure heads, raster/photo-soft/suite,
// plain tempo: no row worse (all +0.2 to +2.6; hybrid raster 82.8 -> 84.2, photo-soft 38.2 -> 40.5, suite 85.0 -> 85.9). Slow takes (x0.5,
// tempo REPORT): shapes vector hybrid 66.7 -> 78.9, strips 81.0 -> 87.3, plain within 0.3. Costs ~2x pairing CPU (0.25 -> 0.52 s per
// minute of audio, median). A stored 'old' or 'path' still wins (pairingKnown below); only a viewer who never chose gets this.
// FLIPPED TO 'path+scraps+named' (wave 10 refusals, 2026-12-25): rests and flags read as heads made a right page look wrong. Held-out
// recordings: placed 756 -> 790 of 804, wrong pieces 0 of 4,320, right note 89.9 -> 91.4; no page 'path+scraps' places changes.
export const DEFAULT_PAIRING = 'path+scraps+named';
// What each choice hands pairNotes (scan-view.js). 'path+scraps' (tempo track, not the default): the path, and a second path
// where a sound much shorter than the take's own notes costs that much less to leave out (scan-match.js `fragment`), taken
// only where the first refused the take or was judged with a smaller margin (`fragmentPick: 'margin'`): a slow take hears more scraps.
// 'path+loops' (loops track, not the default): the path, and where it refuses, one pass judged as a practice loop or short take
// (scan-match.js judgeOnePass; pairNotes reads the match id).
export const PAIRINGS = Object.freeze({
  old: Object.freeze({ match: 'old' }),
  path: Object.freeze({ match: 'path' }),
  'path+loops': Object.freeze({ match: 'path+loops' }),
  // fragmentJump 25 since wave 6 (wave 5 tempo's option, flipped by the slow track as part of the rule above; alone it was
  // +0.83 on the slow pool, no row worse, refusal unchanged: ~/data/sync-bench/wave5/tempo/REPORT.md)
  'path+scraps': Object.freeze({ match: 'path', fragment: 0.5, fragmentPick: 'margin', fragmentJump: 25 }),
  // ... and a take times a page of any size a phone can hold, not only what is traced in one table (scan-match.js `long`; asked
  // in a worker, ui/pair-soon.js). A piece under that size is paired exactly as by 'path+scraps'.
  'path+scraps+long': Object.freeze({ match: 'path', fragment: 0.5, fragmentPick: 'margin', fragmentJump: 25, long: true }),
  // ... and a take that was refused is asked again against the heads the strip reader has a name for, 'folded' with the ear's octave
  // hops as one sound (scan-match.js matchTake, wave 10 refusals). A take 'path+scraps' takes is answered by it exactly as before.
  'path+scraps+named': Object.freeze({ match: 'path', fragment: 0.5, fragmentPick: 'margin', fragmentJump: 25, named: true }),
  'path+scraps+named+folded': Object.freeze({ match: 'path', fragment: 0.5, fragmentPick: 'margin', fragmentJump: 25, named: true, folded: true }),
});
const pairingKnown = (id) => (Object.hasOwn(PAIRINGS, id) ? id : DEFAULT_PAIRING);

export function loadPairing(storage = globalThis.localStorage) {
  try {
    return pairingKnown(storage?.getItem(PAIRING));
  } catch {
    return DEFAULT_PAIRING;
  }
}

// The options pairNotes takes for the stored choice (a fresh object each time).
export function pairingOptions(id = loadPairing()) {
  return { ...PAIRINGS[pairingKnown(id)] };
}

export function savePairing(id, storage = globalThis.localStorage) {
  const value = pairingKnown(id);
  try {
    storage?.setItem(PAIRING, value);
  } catch { /* survivable */ }
  return value;
}

// WHICH ALIGNER GIVES A SCANNED PAGE ITS PRESS TIMES (scan-clicks.js): the old estimate from the pairing alone ('old'), the
// hybrid that solves the notes the pairing did not hear cleanly from the audio ('hybrid'), or the path with jumps run on
// the page's heads as the score ('jumps', 'jumps+attack'); by default the one that suits the reader that read the pages (below). Its own key: the notation choice above
// does not move what a scanned page does.
const SCAN = 'scan-aligner';
// The path with jumps asks a head whose name is an estimate (the app's reader: clef alone, no key) also at the pitch of the
// sound the pairing put on it ('heard'): with names as estimated alone it lost most of every page whose key was not read
// (design e2e, key-off control, right note 8.0 against 62.3; scan-clicks.js).
// REPEATED SAME-PITCH NOTES ON THEIR OWN RE-ATTACKS, ON EVERY SCAN ROUTE (wave 4 merge, lead's decision; repeat-attack.js):
// every scan choice runs its aligner with `repeats` on (the bench routes p-hybrid-krR / p-jumps-hrR). Scans: right note of
// sure heads moved -0.2..+0.1 on every page kind, both readers and every tempo (neutral: the design takes have 18 repeated
// heads in 3018), scan cents identical; the app (urmp-24-3-va, real viola audio, 19 repeated F#4 quavers pressed): 19 of 19
// within 12 ms with repeats, 3 of 19 without (~/data/sync-bench/wave4/repeats/REPORT.md). The notation route is unchanged:
// ALIGNERS above, where 'jumps+attack+repeats' stays a choice and the default is off. false = the scan routes as before.
export const SCAN_REPEATS = true;
const scanRepeats = SCAN_REPEATS ? { repeats: true } : {};
// EVERY TIME THROUGH OF A REPEAT WEIGHED BY THE ARBITER, NOT ONLY THE FIRST (playings track, wave 7; scan-clicks.js
// `arbitrateLater`, option `arbiter.playings`). 'hybrid+jumps' chose between its two answers by each head's FIRST time, so a
// head both agreed on there kept the hybrid's later times however wrong, and a head the pairing played once kept one time
// where the path had found the repeat. With it on, design e2e 2217-2222, app routes, PER PLAYING (each time through a head
// is played scored on its own press; see ~/data/sync-bench/wave7/playings/REPORT.md for the full tables): see the FINAL
// there. OFF: the pre-written rule asked +2.0 points per playing on the plain pool and this is well short of it.
// The first time through never moves, so right note as measured so far, the rings and their colours are unchanged.
export const SCAN_ARBITER_PLAYINGS = false;
// EVERY TIME THROUGH WEIGHED ON THE TAKE'S OWN TIMELINE (laterplay track, wave 7; scan-clicks.js `arbitrateTime`, option
// `arbiter.time`): between two times both answers give, the stretch of take goes to the answer whose notes there sound
// better, the path's heads held to `room` printed heads of the agreed ones. Mends the pairing that ran on past a repeat and
// came back late. Numbers: ~/data/sync-bench/wave7/laterplay/REPORT.md.
// ON BY DEFAULT (lead, 2026-12-07, the pre-written rule met in full): design e2e, app routes, PER PLAYING on shapes pages, plain
// rows pooled, CHECK half 2218/2220/2222 66.33 -> 68.44 (+2.11, bar +2.0; later playings +2.91), fit half +0.89; any-playing
// right and w100 within 0.3 on every row (worst fit photo -0.28); all 16 tempo rows up per playing (worst any-playing x0.75
// photo -0.298); strips identical; refusal table clean (0 wrong piece); CPU 0.57 ms per minute of take. false = the arbiter as before.
export const SCAN_ARBITER_TIME = true;
// WHAT THE PRINTED PAGE SAYS ABOUT WHEN (presses track, wave 9; scan-clicks.js `written`; numbers in
// ~/data/sync-bench/wave9/presses/REPORT.md). The path with jumps takes from the strip reader's line which heads are one chord
// and how long each note and rest lasts, instead of one step a printed column. Only for the choices built on that path (the
// default of pages the strip reader read); a page without those lengths is timed as before. true = on.
// MEASURED, design 2217-2222 x 5 page kinds (15090 sure heads a tempo), right note off -> on: plain 91.90 -> 93.12, x0.5 89.59 ->
// 90.78, x0.75 91.19 -> 92.64, x1.5 92.22 -> 93.20, x2 92.45 -> 94.05; every kind at every tempo up (least +0.43); coloured heads
// 2.74 % both, 4 wrong-way both. The design pages print no measure of rest: those are judged on synthetic takes (tools/written-
// rests.mjs), skipped 95.7 -> 99.3 and counted 86.5-93.1 -> 99.0-99.3 (rests of 1, 2 and 4 measures).
export const SCAN_WRITTEN = true;
const scanWritten = SCAN_WRITTEN ? { written: true } : {};
export const SCAN_ALIGNERS = Object.freeze({
  hybrid: { aligner: 'hybrid', ...(SCAN_REPEATS ? { hybrid: { ...scanRepeats } } : {}) },
  jumps: { aligner: 'jumps', names: 'heard', ...scanWritten, ...(SCAN_REPEATS ? { jumps: { ...scanRepeats } } : {}) },
  'jumps+attack': { aligner: 'jumps', names: 'heard', ...scanWritten, jumps: { attack: true, ...scanRepeats } },
  // BOTH, AND THE AUDIO SAYS WHICH (slow track, wave 6; scan-clicks.js `arbiter`): the hybrid, and the path with jumps asked
  // as well; each run of heads on which they disagree goes to the one whose times sit on their notes' sounds, where the path
  // moved that run and did not take it from another passage. Costs both aligners' CPU and one more frame-evidence pass.
  'hybrid+jumps': {
    aligner: 'hybrid', ...(SCAN_REPEATS ? { hybrid: { ...scanRepeats } } : {}),
    arbiter: {
      aligner: 'jumps', names: 'heard', ...(SCAN_REPEATS ? { jumps: { ...scanRepeats } } : {}),
      ...(SCAN_ARBITER_PLAYINGS ? { playings: SCAN_ARBITER_PLAYINGS } : {}),
      ...(SCAN_ARBITER_TIME ? { time: SCAN_ARBITER_TIME } : {}),
    },
  },
});
// THE SCANNED-PAGE ALIGNER DEFAULT FOLLOWS THE READER THAT READ THE PAGES (wave 4, lead's decision after the strip reader
// became the default reader). The rule, written before the tempo rows were read (~/data/sync-bench/wave4/scan-aligner/
// REPORT.md): the route with the highest mean right note (sure heads, within 100 ms) over 5 page kinds x 7 tempi on design
// 2217-2222, ties within 0.5 to the hybrid, the reader that ships deciding. Both readers ship (strips by default, shapes where
// the strip model cannot load: ui/strip-reader.js), so each reader's own row decides:
//   pages read by the strip reader:  old 73.73, hybrid 87.78, jumps 91.47 -> 'jumps' (+3.7; above hybrid at every tempo,
//                                    x0.5 88.6 vs 81.3; above old in all 35 cells)
//   pages read by shapes alone:      old 58.66, hybrid 70.05, jumps 68.38 -> 'hybrid' (+1.7, almost all photo-soft, where
//                                    jumps loses to old at 5 of 7 tempi; the hybrid is above old in all 35 cells)
// A page carries which reader named it: the strip reader's merge leaves `names` on it (analysis/strip-merge.js), the app's
// own reader does not, and a strip reader that fell back hands the page back untouched. The aligner runs once over all the
// heads of a score (one path through every page: a repeat may jump back a page), so the choice is made per SCORE, by the
// reader that read most of its heads; a tie goes to the shapes reader's choice (the hybrid there, with the path
// with jumps asked as well since wave 6: never below old on either reader).
// Costs per minute of audio (wave 4, busy machine): hybrid 1.47 s, jumps 2.03 s of CPU (wave 3 quiet: 1.08 / 1.46); a press
// before the times are in says 'Finding the notes…' for a few seconds; half as many solid rings as old.
// A viewer who stored a choice keeps it, 'old' included ('old' stays a known choice); anything unknown, or a storage that
// throws, gets the reader's default. DEFAULT_SCAN_ALIGNER is that default where nothing is known of the pages.
// PAGES READ BY SHAPES ALONE: 'hybrid+jumps' SINCE WAVE 6 (slow track; the rule pre-written in ~/data/sync-bench/wave6/briefs/
// slow.md, design 2217-2222, against 7be8ebf, app routes, together with fragmentJump 25 in PAIRINGS below). Pooled right note
// of sure heads over x0.5 + x0.75 + rb0.5 + rb0.75 (shapes vector + photo on this choice, strips vector on 'jumps'): 83.33 ->
// 85.67 (shapes 79.43 -> 82.94; fit half 2217/2219/2221 +2.23, check half 2218/2220/2222 +2.51; re-measured after the code
// review fixes, 0406900). Every other row up, none down: plain vector 85.7 -> 86.6, raster 84.2 -> 86.2, photo 82.2 -> 82.7,
// photo-soft 40.5 -> 41.9, suite 85.9 -> 87.3; x1.5 83.6 -> 86.1 / 80.0 -> 81.7, x2 82.0 -> 85.1 / 76.0 -> 80.8, rubato
// 84.6 -> 86.9 / 78.8 -> 81.7, accel 81.3 -> 82.8 / 83.9 -> 84.7 (vector / photo). Within the check half alone accel photo is
// lower (75.5 -> 74.5, 1211 heads); the fit half has no row lower. Refusal on the app route: no wrong-piece take accepted,
// right takes accepted unchanged (slow REPORT).
// Costs: both aligners and one more frame-evidence pass: median design take (about 3.7 min), each computing its own
// evidence as the app does, 19.4 s against the hybrid's 5.9 and the path's 7.3 (busy machine), so about 5.2 s of CPU per
// minute of audio against 1.6. A stored 'hybrid' keeps the hybrid alone.
export const SCAN_DEFAULT_BY_READER = Object.freeze({ strips: 'jumps', shapes: 'hybrid+jumps' });
export const DEFAULT_SCAN_ALIGNER = 'hybrid';

/** 'strips' where the strip reader named the page, 'shapes' where the app's own reader alone did, null for no page. */
export function readerOfPage(page) {
  if (!page) return null;
  return page.names && typeof page.names === 'object' ? 'strips' : 'shapes';
}

const headCount = (page) => (page?.staves ?? []).reduce((n, staff) => n + (staff?.heads?.length ?? 0), 0);

/** The scan aligner a score's pages get when nothing is stored: by the reader that read most of their heads. */
export function scanDefaultFor(layout) {
  const by = { strips: 0, shapes: 0 };
  for (const page of Array.isArray(layout) ? layout : []) {
    const reader = readerOfPage(page);
    if (reader) by[reader] += headCount(page);
  }
  if (by.strips > by.shapes) return SCAN_DEFAULT_BY_READER.strips;
  if (by.shapes > 0) return SCAN_DEFAULT_BY_READER.shapes;
  return DEFAULT_SCAN_ALIGNER;
}

const scanStored = (id) => (id === 'old' || Object.hasOwn(SCAN_ALIGNERS, id) ? id : null);
const scanKnown = (id) => scanStored(id) ?? DEFAULT_SCAN_ALIGNER;

/** The stored choice, or (none, unknown, storage failing) the default for these pages (`layout`, one entry per page). */
export function loadScanAligner(storage = globalThis.localStorage, layout = null) {
  try {
    return scanStored(storage?.getItem(SCAN)) ?? scanDefaultFor(layout);
  } catch {
    return scanDefaultFor(layout);
  }
}

/** Stores a known choice and returns it; anything unknown clears the key (the pages' reader decides again) and returns null. */
export function saveScanAligner(id, storage = globalThis.localStorage) {
  const value = scanStored(id);
  try {
    if (value) storage?.setItem(SCAN, value);
    else storage?.removeItem?.(SCAN);
  } catch { /* survivable */ }
  return value;
}

// The options scanClicks / clicksSoon take for a take on a scanned page, or null (the old estimate) where 'old' is chosen or
// the recording cannot be read back. The caller adds `heard` (the take's notes: the path with jumps listens with them).
// One read of the recording per take and choice, so the review and the reader ask the one question (ui/scan-times.js
// knows a take by its samples).
// THE SLOW-TAKE CHOICE ALSO GIVES THE AUDIO PATH ITS ROOM (tempo track): with the pairing 'path+scraps' (or '+long') the gaps between
// a take's sure notes may move as far as `bandBeats` of the take's own beats, not only a flat 3 s (gap-path.js), in the
// hybrid and in the path with jumps alike. Any other pairing: the options exactly as before.
const SLOW_GAP = Object.freeze({ bandBeats: 8 }); // 8 over 4: x0.5 photo hybrid 69.8 vs 68.4, plain within 0.3
export const SCAN_GAP_BY_PAIRING = Object.freeze({ 'path+scraps': SLOW_GAP, 'path+scraps+long': SLOW_GAP, 'path+scraps+named': SLOW_GAP, 'path+scraps+named+folded': SLOW_GAP });
function withGap(chosen, gap) {
  if (!gap) return { ...chosen };
  const out = chosen.aligner === 'jumps'
    ? { ...chosen, jumps: { ...(chosen.jumps ?? {}), gap: { ...(chosen.jumps?.gap ?? {}), ...gap } } }
    : { ...chosen, hybrid: { ...(chosen.hybrid ?? {}), ...gap } };
  // the second aligner of 'hybrid+jumps' gets the same room
  return chosen.arbiter ? { ...out, arbiter: withGap(chosen.arbiter, gap) } : out;
}

const extracted = new WeakMap();
export function scanClickOptionsFor(recording, choice = loadScanAligner(), pairing = loadPairing()) {
  const id = scanKnown(choice);
  if (id === 'old' || typeof recording?.extract !== 'function') return null;
  const gap = SCAN_GAP_BY_PAIRING[pairingKnown(pairing)] ?? null;
  const kept = extracted.get(recording);
  if (kept?.id === id && kept.gap === gap) return kept.options;
  const samples = recording.extract(0, recording.duration);
  if (!samples?.length) return null;
  const options = { ...withGap(SCAN_ALIGNERS[id], gap), audio: { samples, sampleRate: recording.sampleRate } };
  extracted.set(recording, { id, gap, options });
  return options;
}

/** scanClickOptionsFor with the choice for these pages: the stored one, else the default of the reader that read them. */
export const scanClickOptionsForPages = (recording, layout, storage = globalThis.localStorage) =>
  scanClickOptionsFor(recording, loadScanAligner(storage, layout), loadPairing(storage));
