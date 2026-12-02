// Which page reader names the notes: the app's own ('shapes', the default, unchanged), or the strip reader on top of it
// ('strips': a small network reads each straightened staff; docs/strip-reader.md). Kept in the browser, read
// defensively, like aligner-option.js. It also needs the model files to have been put in public/strip-reader/
// (tools/strip-reader-assets.mjs); where they are missing the app reads exactly as it always did.
//
// The value may name where the staves come from, for measuring: 'strips' (both), 'strips:app', 'strips:finder'.
const KEY = 'page-reader';
const KNOWN = ['strips', 'strips:app', 'strips:finder'];

export function loadReader(storage = globalThis.localStorage) {
  try {
    const value = storage?.getItem(KEY);
    return KNOWN.includes(value) ? value : 'shapes';
  } catch {
    return 'shapes';
  }
}

export function saveReader(id, storage = globalThis.localStorage) {
  const value = KNOWN.includes(id) ? id : 'shapes';
  try {
    storage?.setItem(KEY, value);
  } catch { /* survivable */ }
  return value;
}
