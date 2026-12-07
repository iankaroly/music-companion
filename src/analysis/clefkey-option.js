// How the strip reader settles each staff line's clef and key (strip-merge.js: CLEFKEYS). 'old': as it was until wave 6.
// 'agree': a cut edge line keeps its key, the clef and key at each line break are made to agree, one mark read as two is
// one, a clef is borrowed only from a mark read surely, a page whose every opening was refused is left unnamed rather
// than handed to the app's own reader, and a line whose signature was read half-surely is not named. 'cut' (wave 7):
// 'agree', and a line at the edge takes the clef its key signature's marks stand under (or is left unnamed), and a
// signature read short is counted back to its length. Kept in the browser, read defensively, like reader-option.js; a
// stored value stays what was chosen.
const KEY = 'clef-key-reading';
export const CLEFKEY_CHOICES = ['old', 'agree', 'cut'];

// THE DEFAULT (wave 6, clefkey track): 'agree'. On the design half of the clef/key bench (41 generated pages, LilyPond and
// verovio Leipzig/Gootville; clean, soft, photo, tight crop, cut 1.0 and 2.4 spaces through the clef: 1629 staff lines),
// strip route, lines named under a WRONG opening clef or key: 149 -> 6 (clean 2 -> 0, soft 1 -> 0, photo 4 -> 3, tight
// 21 -> 1, cut1.0 43 -> 1, cut2.4 78 -> 1); mid-line key changes named wrong 25 -> 10 of 99, clef changes 10 -> 1 of 260.
// Lines read right throughout 71.8 -> 80.5% of the page kinds' 1345; the cost is lines left unnamed where the reader was
// not sure (clean 0 -> 2.5%). The e2e design pages (2217-2222 vector, raster, suite) are named exactly as before.
// Held-out numbers: ~/data/sync-bench/wave6/clefkey/REPORT.md. A stored 'old' stays 'old'.
//
// THE DEFAULT (wave 7, clefcut track): 'cut'. Measured, strip route, against 'agree' (main 610cc01), lines named under a
// WRONG opening clef or key: design pages (now with cut 1.8) 7 -> 2; wave 6's held-out, now seen: MuseScore survey
// 77 -> 36 (cut1.0 6 -> 0, cut1.8 43 -> 28, cut2.4 28 -> 8), verovio Bravura/Leland/Petaluma 26 -> 10 (cut1.0 10 -> 0,
// cut1.8 11 -> 6, tight 1 -> 0); higher on no page kind, photographs included. Opening read right 76.3 -> 80.4,
// 72.5 -> 77.4, 83.7 -> 87.1%, lower on no kind; mid-line changes named wrong 14 -> 12, 3 -> 3, 4 -> 4. New held-out
// numbers (abcm2ps, LilyPond + Gonville, unused MuseScore pages): ~/data/sync-bench/wave7/clefcut/REPORT.md. A stored
// 'agree' or 'old' stays what it was.
export const DEFAULT_CLEFKEY = 'cut';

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
