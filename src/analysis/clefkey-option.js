// How the strip reader settles each staff line's clef and key (strip-merge.js: CLEFKEYS). 'old': as it was until wave 6.
// 'agree': a cut edge line keeps its key, the clef and key at each line break are made to agree, one mark read as two is
// one, a clef is borrowed only from a mark read surely, a page whose every opening was refused is left unnamed rather
// than handed to the app's own reader, and a line whose signature was read half-surely is not named. Kept in the
// browser, read defensively, like reader-option.js; a stored value stays what was chosen.
const KEY = 'clef-key-reading';
export const CLEFKEY_CHOICES = ['old', 'agree'];

export const DEFAULT_CLEFKEY = 'old';

export function loadClefKey(storage = globalThis.localStorage) {
  try {
    const value = storage?.getItem(KEY);
    return CLEFKEY_CHOICES.includes(value) ? value : DEFAULT_CLEFKEY;
  } catch {
    return DEFAULT_CLEFKEY;
  }
}

export function saveClefKey(id, storage = globalThis.localStorage) {
  const value = CLEFKEY_CHOICES.includes(id) ? id : DEFAULT_CLEFKEY;
  try {
    storage?.setItem(KEY, value);
  } catch { /* survivable */ }
  return value;
}
