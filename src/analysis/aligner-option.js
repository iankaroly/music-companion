// Which click-time aligner the app uses: the segmenter-and-pairing estimate alone ('old', the default, unchanged),
// or the hybrid that keeps its confident notes and solves the gaps between them from the audio frame by frame
// ('hybrid', src/analysis/gap-path.js). A per-viewer convenience in the same style as instruments.js: stored in the
// browser, read defensively, and the app renders the same without it.
const KEY = 'aligner';

export function loadAligner(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(KEY) === 'hybrid' ? 'hybrid' : 'old';
  } catch {
    return 'old';
  }
}

export function saveAligner(id, storage = globalThis.localStorage) {
  const value = id === 'hybrid' ? 'hybrid' : 'old';
  try {
    storage?.setItem(KEY, value);
  } catch { /* survivable */ }
  return value;
}

// The options `clicksFromAlignment` takes for a take's recording, or null where the old aligner is chosen or
// the recording cannot be read back. `recording` is an audio/recording.js Recorder.
export function clickOptionsFor(recording, aligner = loadAligner()) {
  if (aligner !== 'hybrid' || typeof recording?.extract !== 'function') return null;
  const samples = recording.extract(0, recording.duration);
  if (!samples?.length) return null;
  return { aligner: 'hybrid', audio: { samples, sampleRate: recording.sampleRate } };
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
