// Which page reader names the notes: the strip reader on top of the app's own ('strips': a small network reads each
// straightened staff; docs/strip-reader.md), or the app's own alone ('shapes'). Kept in the browser, read defensively,
// like aligner-option.js. The strip reader needs the model files in public/strip-reader/ (tools/strip-reader-assets.mjs);
// where they are missing, cannot be fetched, or the device is short of memory, the app reads with 'shapes' for that
// session (ui/strip-reader.js: fallback), exactly as it did before there was a choice.
//
// The value may name where the staves come from, for measuring: 'strips' (both), 'strips:app', 'strips:finder'.
const KEY = 'page-reader';
const KNOWN = ['shapes', 'strips', 'strips:app', 'strips:finder'];

// THE PAGE READER DEFAULT (wave 4, strip-reader track): 'strips'. On the design pages (2217-2222, plain tempo, route
// p-hybrid-kr, every page kind) the app's own reader gets 85.0 / 82.8 / 38.2 / 82.0 right note on vector / raster /
// photo-soft / photo, and the strip reader 90.4 / 90.4 / 90.8 / 91.3: a soft photograph loses 22.7% of its heads to
// 'not found on page' with shapes and 0.2% with strips, and strips name 99% of the pitches where shapes name 7% exactly
// (every other scan note is then grey, "name is a guess", so no cents). It costs about 32 MB of download once
// (the service worker keeps it) and seconds per page on the phone: docs/strip-reader.md, wave4/strip-reader/REPORT.md.
// A stored 'shapes' (someone chose it) stays 'shapes'.
export const DEFAULT_READER = 'strips';

export function loadReader(storage = globalThis.localStorage) {
  try {
    const value = storage?.getItem(KEY);
    return KNOWN.includes(value) ? value : DEFAULT_READER;
  } catch {
    return DEFAULT_READER;
  }
}

export function saveReader(id, storage = globalThis.localStorage) {
  const value = KNOWN.includes(id) ? id : DEFAULT_READER;
  try {
    storage?.setItem(KEY, value);
  } catch { /* survivable */ }
  return value;
}
