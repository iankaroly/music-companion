// Which click-time aligner the app uses: the segmenter-and-pairing estimate alone ('old', the default, unchanged),
// or the hybrid that keeps its confident notes and solves the gaps between them from the audio frame by frame
// ('hybrid', src/analysis/gap-path.js), or one path that may start, stop, go back and skip anywhere ('jumps',
// src/analysis/jump-path.js: a note nobody played gets no time, a note played twice gets both). A per-viewer convenience in the same style as instruments.js: stored in the
// browser, read defensively, and the app renders the same without it.
const KEY = 'aligner';
const KNOWN = ['hybrid', 'jumps'];
const known = (id) => (KNOWN.includes(id) ? id : 'old');

export function loadAligner(storage = globalThis.localStorage) {
  try {
    return known(storage?.getItem(KEY));
  } catch {
    return 'old';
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
export function clickOptionsFor(recording, aligner = loadAligner()) {
  if (known(aligner) === 'old' || typeof recording?.extract !== 'function') return null;
  const samples = recording.extract(0, recording.duration);
  if (!samples?.length) return null;
  return { aligner, audio: { samples, sampleRate: recording.sampleRate } };
}

// How a take is found on a scanned page: the note aligner with its agreement floor ('old', the default, unchanged), or
// one path through the page judged against takes that are not this music ('path', src/analysis/scan-match.js).
// The same kind of choice as the one above, kept under its own key.
const PAIRING = 'pairing';

export function loadPairing(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(PAIRING) === 'path' ? 'path' : 'old';
  } catch {
    return 'old';
  }
}

export function savePairing(id, storage = globalThis.localStorage) {
  const value = id === 'path' ? 'path' : 'old';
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
const extracted = new WeakMap();
export function scanClickOptionsFor(recording, choice = loadScanAligner()) {
  const id = scanKnown(choice);
  if (id === 'old' || typeof recording?.extract !== 'function') return null;
  const kept = extracted.get(recording);
  if (kept?.id === id) return kept.options;
  const samples = recording.extract(0, recording.duration);
  if (!samples?.length) return null;
  const options = { ...SCAN_ALIGNERS[id], audio: { samples, sampleRate: recording.sampleRate } };
  extracted.set(recording, { id, options });
  return options;
}
