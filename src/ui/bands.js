// How a photographed page is laid on a screen.
//
// A page of music is roughly square; a screen is not, quite. Fitting one inside
// the other leaves a band of nothing above and below — on a phone, a third of
// the screen.
//
// The music is never rearranged to fix that. A photographed page is shown as a
// photographed page: the same systems in the same order at the same spacing,
// exactly as it looked on the stand. What changes is only which PART of the
// paper the screen is showing.
//
// Two things get it to the edges. The margins come off first, which is most of
// the problem — a phone photograph of a book is a third white paper. Then, if
// what is left is still a different shape from the glass, the page is split at
// the gaps BETWEEN systems, never through one, so a band is the top half of the
// page and the next band is the bottom half. Whatever shape is still missing is
// taken back out of the margins the crop removed, so the music reaches the
// edges instead of sitting in a white frame.
export const MAX_BANDS = 6;

// Where a page may be cut: half way down a gap between two systems. Never
// inside a system, and never where the page could not be read — an unreadable
// page is shown whole, because a blind cut through a photograph is worse than a
// margin. Each cut carries the room either side of it — the bottom of the
// system above, the top of the system below — which is how far the bands may be
// stretched afterwards without any of the music being shown twice.
function bandCuts(staves, count) {
  const gaps = [];
  for (let i = 1; i < staves.length; i++) {
    gaps.push({
      at: (staves[i - 1].bottom + staves[i].top) / 2,
      above: staves[i - 1].bottom,
      below: staves[i].top,
    });
  }
  const cuts = [];
  let start = 0;
  for (let k = 1; k < count; k++) {
    const ideal = k / count;
    let best = null;
    let nearest = Infinity;
    for (const gap of gaps) {
      if (gap.at <= start + 0.05) continue;
      const away = Math.abs(gap.at - ideal);
      if (away < nearest) { nearest = away; best = gap; }
    }
    if (best === null) break;
    cuts.push(best);
    start = best.at;
  }
  return cuts;
}

// A cut in every gap between two systems: the band view, a system to a band. Unlike bandCuts there is no "ideal" place to
// pick, so two systems close together (under 5% of the page) still get their own band.
function everyGap(staves) {
  const cuts = [];
  for (let i = 1; i < staves.length; i++) {
    cuts.push({
      at: (staves[i - 1].bottom + staves[i].top) / 2,
      above: staves[i - 1].bottom,
      below: staves[i].top,
    });
  }
  return cuts;
}

// HALF A LINE (Ian's choice 2026-12-06, portrait phones). A system is no wider than the page, so on a 390 px screen a whole
// system is width-limited and its notes are small. Cut at the barline nearest the middle of the music, each half is shown
// at the full width of the glass: about 1.8x the size. Returns { cut, left, right } in cropped-page terms, or null when the
// system has no barline to cut at (none found, or only the ends: one bar) and stays whole.
const EDGE_SPACES = 2.5;       // the music's own edge, as bar-map.js counts it
const STEM_SPACES = 1;         // a barline this near a notehead's centre is its stem, not a barline
const OVERLAP_SPACES = 0.8;    // how far each half shows past the cut, so the barline and its neighbours are not at the glass edge
// THE WHOLE SYSTEM IS SHOWN, ends included (review 2026-12-06). The first half began 2.5 spaces before the first notehead,
// which is after the clef, the key signature and the time signature: a half you could not read the key of. It now starts at
// the stave's own left end (`edge`, from the page reader) less half a space, or at the left of the cropped page where the
// reader did not say. The second half ended 2.5 spaces past the last notehead, short of a final double bar or the dots of a
// repeat; it now runs to the last barline past the music plus END_SPACES (a final bar is a thin and a thick line), or to the
// right of the cropped page where no barline was found there.
const LEFT_SPACES = 0.5;
const END_SPACES = 1.2;
export function halfCut(stave) {
  if (!stave) return null;
  const space = stave.space ?? 0.01;
  const pad = space * EDGE_SPACES;
  const xs = (stave.heads ?? []).map((head) => head.x).filter((x) => Number.isFinite(x));
  const bars = [...(stave.bars ?? [])].filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  const known = xs.length ? xs : bars;
  if (!known.length) return null;
  // the music: first notehead to last (where a barline may be a divider, not an end)
  const musicFrom = Math.max(0, Math.min(...known) - pad);
  const musicTo = Math.min(1, Math.max(...known) + pad);
  // what is shown: the stave's ends, clef to final barline
  const from = Number.isFinite(stave.edge) ? Math.max(0, Math.min(musicFrom, stave.edge - space * LEFT_SPACES)) : 0;
  const last = bars.length ? bars[bars.length - 1] : null;
  const to = last !== null && last >= Math.max(...known) ? Math.min(1, Math.max(musicTo, last + space * END_SPACES)) : 1;
  // A barline stands between notes. A "bar" within a staff space of a notehead's centre is that note's stem, which the page
  // reader sometimes takes for one: cutting there would slice a note in two.
  const inner = bars.filter((x) => x > musicFrom + pad && x < musicTo - pad && xs.every((hx) => Math.abs(hx - x) >= space * STEM_SPACES));
  if (!inner.length) return null;
  // nearest the middle of what is SHOWN, so the two halves are as near the same width (the same size on the glass) as can be
  const mid = (from + to) / 2;
  const cut = inner.reduce((best, x) => (Math.abs(x - mid) < Math.abs(best - mid) ? x : best), inner[0]);
  const over = space * OVERLAP_SPACES;
  return { cut, from, to, left: [from, Math.min(1, cut + over)], right: [Math.max(0, cut - over), to] };
}

// The band, grown back into the paper until it is the shape of the screen.
//
// Sideways it may go as far as the edge of the photograph: that is white paper
// either side of the music, and taking it back is what puts the staves against
// the edges of the glass. Up and down it may take only the empty space it was
// cut out of — the rest of the gap it was split at, the margin at the head or
// the foot of the page. It stops at the next system, so no line of music is
// ever half on one screen and half on the next.
export function fillScreen(band, room, crop, size, target) {
  const edge = { x0: -crop.x / crop.w, x1: (1 - crop.x) / crop.w };
  const rect = { ...band };
  const aspect = (rect.w * crop.w * size.w) / (rect.h * crop.h * size.h);
  if (aspect < target) {
    const want = Math.min(edge.x1 - edge.x0, rect.w * (target / aspect));
    rect.x = Math.min(edge.x1 - want, Math.max(edge.x0, rect.x - (want - rect.w) / 2));
    rect.w = want;
  } else if (aspect > target) {
    // The room is never less than the band itself. Two systems whose boxes overlap (low notes over the next line's
    // slurs) put the room's edge INSIDE the band, and the band was moved to fit it, off the head of a page with no
    // margin: the picture was clipped to the paper and the marks were not, so every ring sat off its note.
    const y0 = Math.min(room.y0, band.y);
    const y1 = Math.max(room.y1, band.y + band.h);
    const want = Math.min(y1 - y0, rect.h * (aspect / target));
    rect.y = Math.min(y1 - want, Math.max(y0, rect.y - (want - rect.h) / 2));
    rect.h = want;
  }
  return rect;
}

// The bands of one page: which part of the paper each screen shows.
//   staves — what the page reader found, in cropped-page terms
//   crop   — the margins already taken off, in the photograph's terms
//   size   — the photograph, in pixels
//   target — the shape of the screen, width over height
//   zoom   — the reading size, which buys more bands rather than bigger notes
//   lines  — one band per SYSTEM (the phone view: a staff line the width of the glass, the next one a turn away).
//            A page with fewer than two staves found is one band, the whole page, whatever this says.
//   halves — with `lines`: cut each system at the barline nearest its middle, a half to a band, each at the full width of the
//            glass. true = always (portrait phone); 'if-bigger' = only where the half would be at least HALVES_GAIN times
//            the whole system's size on this screen (a phone on its side). A system with no barline stays one band.
//            Each band then carries `system` (its line on the page) and `part` (0 = first half, 1 = second, null = whole)
//            and, for a half, `own` = [x0, x1], the part of the system it answers for (a note at the cut belongs to one),
//            and `core` = [y0, y1], the system itself before the band was grown into the gaps (where its middle is).
export const HALVES_GAIN = 1.3;
export function bandsOfPage({ staves = [], crop, size, target, zoom = 1, lines: perLine = false, halves = false }) {
  const out = [];
  {
    const shape = (crop.w * size.w) / (crop.h * size.h);
    const lines = staves.length;
    // As many bands as it takes for one to be the shape of the screen, and
    // never more than there are gaps to cut at. ± is honoured by splitting
    // more, never by re-cutting the music: two bands of a page are that same
    // page at twice the size.
    const wanted = Math.round((target / shape) * zoom);
    const count = lines >= 2
      ? (perLine ? lines : Math.max(1, Math.min(MAX_BANDS, lines - 1, wanted)))
      : 1;
    const cuts = count > 1 ? (perLine ? everyGap(staves) : bandCuts(staves, count)) : [];
    // The head of the paper, every cut, the foot of the paper.
    const head = { at: 0, above: -crop.y / crop.h, below: 0 };
    const foot = { at: 1, above: 1, below: (1 - crop.y) / crop.h };
    const edges = [head, ...cuts, foot];
    for (let i = 0; i + 1 < edges.length; i++) {
      let top = edges[i].at;
      let bottom = edges[i + 1].at;
      // A system whose box overlaps its neighbour's (low notes over the next line's slurs) is cut at the middle of the
      // overlap; in the line view the band is that system's, so it is never shown with its own notes cut off.
      if (perLine && staves[i]) { top = Math.min(top, staves[i].top); bottom = Math.max(bottom, staves[i].bottom); }
      const band = { x: 0, y: top, w: 1, h: bottom - top };
      const room = { y0: edges[i].above, y1: edges[i + 1].below };
      const cut = perLine && halves && lines >= 2 ? halfCut(staves[i]) : null;
      if (perLine) {
        // screen px per source px of the whole system / of one half (the band is as tall in both; width or height limits)
        const bandH = band.h * crop.h * size.h;
        const fitOf = (w) => Math.min(target / w, 1 / bandH);
        const wholeFit = fitOf(crop.w * size.w);
        const halfW = cut ? Math.max(cut.left[1] - cut.left[0], cut.right[1] - cut.right[0]) * crop.w * size.w : 0;
        const gain = cut ? fitOf(halfW) / wholeFit : 1;
        if (cut && (halves === true || gain >= HALVES_GAIN)) {
          [cut.left, cut.right].forEach(([x0, x1], part) => {
            // Vertically as far as the screen's shape asks (into the gaps only, as ever); sideways exactly the half, never
            // widened into the other one.
            const grown = fillScreen({ ...band, x: x0, w: x1 - x0 }, room, crop, size, target);
            const rect = { x: x0, y: grown.y, w: x1 - x0, h: grown.h };
            Object.assign(rect, { system: i, part, own: part === 0 ? [0, cut.cut] : [cut.cut, 1], gain, core: staves[i] ? [staves[i].top, staves[i].bottom] : [band.y, band.y + band.h] });
            out.push(rect);
          });
          continue;
        }
        const rect = fillScreen(band, room, crop, size, target);
        Object.assign(rect, { system: i, part: null, core: staves[i] ? [staves[i].top, staves[i].bottom] : [band.y, band.y + band.h] });
        out.push(rect);
        continue;
      }
      out.push(fillScreen(band, room, crop, size, target));
    }
  }
  return out;
}

