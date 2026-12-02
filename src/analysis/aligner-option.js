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
