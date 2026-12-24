// WHAT A SCANNED PAGE'S REVIEW SAYS ABOVE THE MUSIC: one or two plain lines. The sentences that used to stand there
// (how the take paired, what the barlines cut it into, why the printed values could not be believed, the spacing off an
// equal division) are still written, word for word, behind "more" (score.js scanMore). Pure, for tests.

/**
 * The one or two plain lines a scanned page's review shows above the music (the rest is behind "more"). Pure.
 * `rhythm` is scan-rhythm.js scanRhythm's answer (or null). Returns an array of strings.
 */
export function scanShortLines({ played = 0, unmarked = 0, octaveShift = 0, quiet = 0, rhythm = null } = {}) {
  const lines = [];
  const placed = Math.max(0, played - (unmarked ?? 0));
  let first = `${placed} ${placed === 1 ? 'note' : 'notes'} placed on the page`;
  if (unmarked > 0) first += `, ${unmarked} not found on it`;
  first += '.';
  if (octaveShift) first += ` Heard an octave ${octaveShift < 0 ? 'above' : 'below'} the page.`;
  // 'dashed: not played' is said once, in the line under the page that names every mark (scan-view.js fillMarksLine)
  lines.push(first);
  if (rhythm?.timing) {
    if (rhythm.notesJudged > 0) {
      const count = (v) => rhythm.perNote.filter((n) => n.verdict === v).length;
      lines.push(`Rhythm: ${count('on')} on time, ${count('late')} late, ${count('early')} early.`);
    } else {
      lines.push('Rhythm: not judged on this page.');
    }
  }
  return lines;
}

/** The words over a page read as the player's own transposed part (analysis/transposition.js; the Undo stands beside them). */
export const partLine = (part) => `Read as a part in ${part.name}.`;
/** …and over the same page once that was undone. */
export const CONCERT_LINE = 'Read at the printed pitch: this take does not match it.';
