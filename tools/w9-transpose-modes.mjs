// EVERY MODE OF THE PLAYER'S OWN PART, EACH DISTINCT CASE JUDGED ONCE (wave 9 transpose, round 2). Used by w9-transpose-check.mjs and by
// the 2217-2222 table (~/data/sync-bench/wave9/transpose/tools/refusal-modes.mjs).
// A mode (family winds or brass; nothing set, or B flat, A, F, E flat set) asks the part that is set at the usual bar and the others at a
// stricter one, and each time ONE interval is judged: the best fitting of its list (scan-match.js bestMove). The best of a union of lists is
// the best of one of them, and what the stricter bar takes the usual one takes. So a case no list's own pick wins at the usual bar is
// refused by every mode that the take as played is refused by. Where one does win, the modes themselves are asked.
import { bestMove, matchMoved } from '../src/analysis/scan-match.js';
import { PARTS, transposeFor } from '../src/analysis/transposition.js';
import { pairNotes } from '../src/ui/scan-view.js';

export const LISTS = ['winds', 'brass'].flatMap((family) => PARTS.map((p) => ({ id: p.id, name: p.name, by: p[family] })))
  .filter((l, i, all) => all.findIndex((m) => m.by.join() === l.by.join()) === i);
export const MODES = ['winds', 'brass'].flatMap((family) => [0, 2, 3, 7, 9].map((set) => ({ name: `${family}${set || ''}`, transpose: transposeFor({ family, set }) })));
/** { won: [{ part, by, bits, need }], modes: [names of the modes that placed it as a part, with the interval] } */
export function everyMode(heads, played, options, { always = false } = {}) {
  const picks = new Map();
  for (const l of LISTS) { const m = bestMove(heads, played, options, [l]); if (m) picks.set(m.by, m); }
  const won = [...picks.values()].map((m) => matchMoved(heads, played, options, [{ ...m, by: [m.by] }])).filter(Boolean).map((f) => ({ part: f.part.id, by: f.octave, bits: Math.round(f.bits), need: Math.round(f.need) }));
  const modes = won.length || always ? MODES.map((m) => ({ mode: m.name, p: pairNotes(heads, played, { ...options, transpose: m.transpose }) })).filter(({ p }) => p.placed && p.part).map(({ mode, p }) => `${mode}:${p.octaveShift}`) : [];
  return { picks: picks.size, won, modes };
}
