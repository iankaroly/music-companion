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
});
// THE NOTATION DEFAULT: what a viewer who never chose gets (and one whose stored choice is not known). The one line to
// flip after the exam (~/data/sync-bench/wave3/exam/RULE.md: 'old', 'jumps' or 'jumps+attack'). A scanned page does not
// read it (its own key, SCAN below).
export const DEFAULT_ALIGNER = 'old';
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
function samplesOf(recording) {
  const kept = copies.get(recording);
  if (kept && kept.duration === recording.duration) return kept.samples;
  const samples = recording.extract(0, recording.duration);
  copies.set(recording, { duration: recording.duration, samples });
  return samples;
}

export function clickOptionsFor(recording, aligner = loadAligner()) {
  const chosen = ALIGNERS[known(aligner)];
  if (!chosen || typeof recording?.extract !== 'function') return null;
  const samples = samplesOf(recording);
  if (!samples?.length) return null;
  // a new options object each time (the samples shared): the route may add to its options (heard, pins), and the table
  // above stays as it is
  return { ...chosen, ...(chosen.jumps ? { jumps: { ...chosen.jumps } } : {}), audio: { samples, sampleRate: recording.sampleRate } };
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
export const DEFAULT_PAIRING = 'path+scraps';
// What each choice hands pairNotes (scan-view.js). 'path+scraps' (tempo track, not the default): the path, and a second path
// where a sound much shorter than the take's own notes costs that much less to leave out (scan-match.js `fragment`), taken
// only where the first refused the take or was judged with a smaller margin (`fragmentPick: 'margin'`): a slow take hears more scraps.
export const PAIRINGS = Object.freeze({
  old: Object.freeze({ match: 'old' }),
  path: Object.freeze({ match: 'path' }),
  'path+scraps': Object.freeze({ match: 'path', fragment: 0.5, fragmentPick: 'margin' }),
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

// WHICH ALIGNER GIVES A SCANNED PAGE ITS PRESS TIMES (scan-clicks.js): the old estimate from the pairing alone ('old', the
// default, unchanged), the hybrid that solves the notes the pairing did not hear cleanly from the audio ('hybrid'), or the
// path with jumps run on the page's heads as the score ('jumps', 'jumps+attack'). Its own key: the notation choice above
// does not move what a scanned page does.
const SCAN = 'scan-aligner';
// The path with jumps asks a head whose name is an estimate (the app's reader: clef alone, no key) also at the pitch of the
// sound the pairing put on it ('heard'): with names as estimated alone it lost most of every page whose key was not read
// (design e2e, key-off control, right note 8.0 against 62.3; scan-clicks.js).
export const SCAN_ALIGNERS = Object.freeze({
  hybrid: { aligner: 'hybrid' },
  jumps: { aligner: 'jumps', names: 'heard' },
  'jumps+attack': { aligner: 'jumps', names: 'heard', jumps: { attack: true } },
});
const scanKnown = (id) => (Object.hasOwn(SCAN_ALIGNERS, id) ? id : 'old');

export function loadScanAligner(storage = globalThis.localStorage) {
  try {
    return scanKnown(storage?.getItem(SCAN));
  } catch {
    return 'old';
  }
}

export function saveScanAligner(id, storage = globalThis.localStorage) {
  const value = scanKnown(id);
  try {
    storage?.setItem(SCAN, value);
  } catch { /* survivable */ }
  return value;
}

// The options scanClicks / clicksSoon take for a take on a scanned page, or null (the old estimate) where 'old' is chosen or
// the recording cannot be read back. The caller adds `heard` (the take's notes: the path with jumps listens with them).
// One read of the recording per take and choice, so the review and the reader ask the one question (ui/scan-times.js
// knows a take by its samples).
// THE SLOW-TAKE CHOICE ALSO GIVES THE AUDIO PATH ITS ROOM (tempo track): with the pairing 'path+scraps' the gaps between
// a take's sure notes may move as far as `bandBeats` of the take's own beats, not only a flat 3 s (gap-path.js), in the
// hybrid and in the path with jumps alike. Any other pairing: the options exactly as before.
export const SCAN_GAP_BY_PAIRING = Object.freeze({ 'path+scraps': Object.freeze({ bandBeats: 8 }) }); // 8 over 4: x0.5 photo hybrid 69.8 vs 68.4, plain within 0.3
function withGap(chosen, gap) {
  if (!gap) return { ...chosen };
  return chosen.aligner === 'jumps'
    ? { ...chosen, jumps: { ...(chosen.jumps ?? {}), gap: { ...(chosen.jumps?.gap ?? {}), ...gap } } }
    : { ...chosen, hybrid: { ...(chosen.hybrid ?? {}), ...gap } };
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
