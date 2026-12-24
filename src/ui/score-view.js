// The page you played from, wearing what you actually played.
//
// The music is RE-ENGRAVED from the MusicXML rather than annotated onto a
// photo. That was the deciding design choice: to put a mark on a specific
// notehead in a photograph you need pixel-accurate recognition coordinates on
// a picture taken at an angle, and a mark fifteen pixels out is indis-
// tinguishable from a bug. Engraving it ourselves means every notehead is a
// DOM element whose position we can simply ask for.
//
// OpenSheetMusicDisplay is loaded on FIRST USE, never at startup. It is about
// a megabyte, and it is the first runtime dependency this project has ever
// taken; the tuner, the metronome and the offline shell must not pay for a
// feature they don't open.

import { refineTuning } from '../analysis/tuning-refine.js';
import { palette } from './theme.js';
import { intonationBounds } from './chart-utils.js';
import { midiToName } from '../analysis/note-utils.js';
import { reconcile } from '../analysis/score-map.js';
import { clicksFromAlignment, lookFor, pressesOf } from '../analysis/scan-sync.js';
import { notationVerdicts } from '../analysis/note-verdict.js';
import { estimateTone, sayEstimate } from '../analysis/cents-estimate.js';
import { instrument } from '../analysis/instruments.js';
import { pillWords, sayAt } from './note-press.js';
import { MARK, publishPageVerdicts } from './page-verdicts.js';
import { repairForEngraving } from '../analysis/musicxml-repair.js';

let osmdModulePromise = null;

function loadEngraver() {
  osmdModulePromise ??= import('opensheetmusicdisplay');
  return osmdModulePromise;
}

// OSMD counts half tones from C0 = 0, MIDI counts from C-1 = 0, so the two
// scales sit an octave apart. Verified against a rendered score rather than
// assumed — see tests/score-view.browser.md.
const HALFTONE_TO_MIDI = 12;

// A quarter-note beat. OSMD measures time in whole notes.
const BEATS_PER_WHOLE = 4;

// Everything the reconciler needs to recognise a notehead, plus the notehead.
function engravedNotes(osmd, instrument) {
  const out = [];
  for (const staffMeasures of osmd.graphic?.MeasureList ?? []) {
    for (const measure of staffMeasures ?? []) {
      if (!measure) continue;
      if (instrument && measure.ParentStaff?.ParentInstrument !== instrument) continue;
      const number = measure.MeasureNumber;
      // WHERE THE BAR IS IN THE FILE, which is the only thing both readings of
      // it can agree on. Bar NUMBERS cannot be trusted: a recogniser reading a
      // photograph writes what it thinks it sees (one page came back with two
      // bars numbered 5), and the engraver numbers a pickup 0 on one score and
      // 1 on another. Either one puts every notehead in the wrong bar for
      // anything matching them up.
      const order = measure.parentSourceMeasure?.measureListIndex;
      for (const entry of measure.staffEntries ?? []) {
        const beatInMeasure = (entry.relInMeasureTimestamp?.RealValue ?? 0) * BEATS_PER_WHOLE;
        for (const voiceEntry of entry.graphicalVoiceEntries ?? []) {
          for (const gnote of voiceEntry.notes ?? []) {
            const source = gnote.sourceNote;
            if (!source || source.isRest?.()) continue;
            out.push({
              measure: number,
              order,
              beatInMeasure,
              // The pitch as WRITTEN on this page: the transposed one where the
              // sheet is transposed, the file's own otherwise.
              midi: (source.TransposedPitch?.getHalfTone?.() ?? source.halfTone) + HALFTONE_TO_MIDI,
              gnote,
            });
          }
        }
      }
    }
  }
  return out;
}

// Warm for sharp, cool for flat, green for in tune — one colour each, so a
// page leaning one way is visible before a single number is read. How far off
// a note was is not in the colour anywhere in the app; the review's numbers
// and charts carry that.
//
// THE VERDICT IS THE PRESS'S (analysis/note-verdict.js): the colour, the cross
// and the words are about the sound a press on this notehead plays, judged
// against the PRINTED note, and only where the cents bench says a reading can
// be trusted. Everything else heard is grey: heard, not judged.
//
// A WRONG NOTE IS NO LONGER COLOURED. It used to be ("a wrong note played dead
// in tune comes out green with a cross"), and that colour was the distance from
// the nearest semitone, i.e. from the note that was NOT written: a note 60
// cents sharp of an E came out "flat" because it is 40 under an F. It is grey
// now, with the cross and both names.
function verdictColour(verdict, attempt, colours) {
  if (verdict && ['good', 'sharp', 'flat'].includes(verdict.kind)) return colours[verdict.kind];
  if (verdict && verdict.kind !== 'none') return colours.muted;
  if (!attempt) return null;
  if (attempt.verdict === 'missed') return colours.muted;
  // never played, or outside the take: nothing to say
  if (attempt.verdict === 'not-taken' || attempt.verdict === 'not-reached') return null;
  // heard by the pairing, but the press goes to no sound of it: heard, not judged
  return attempt.played ? colours.muted : null;
}

// Spoken form, because a coloured notehead says nothing to a screen reader.
function describe(verdict, attempt, timing) {
  if (!attempt) return null;
  const bar = `bar ${attempt.score?.measure ?? '?'}`;
  const written = attempt.score?.midi != null ? `${midiToName(attempt.score.midi)}, ` : '';
  if (!verdict || verdict.kind === 'none') {
    // a guessed press that plays into its own sound (note-verdict.js REACH_S): only with the estimates on
    if (verdict?.estimate) return `${bar}: ${written}${sayEstimate(verdict.estimate, { spoken: true })}, an estimate, its place in the recording is a guess`;
    if (attempt.verdict === 'missed') return `${bar}: ${written}not played`;
    if (attempt.verdict === 'not-taken') return `${bar}: repeat not taken`;
    if (attempt.verdict === 'not-reached') return `${bar}: outside this take`;
    return attempt.played ? `${bar}: ${written}heard, not judged` : null;
  }
  let what;
  switch (verdict.kind) {
    case 'octave': what = `played ${verdict.played}, an octave out`; break;
    case 'wrong': what = `played ${verdict.played}, a different note`; break;
    case 'near': what = `played ${verdict.played}, a semitone from what the page says`; break;
    case 'grey': what = verdict.estimate ? `${sayEstimate(verdict.estimate, { spoken: true })}, an estimate, ${verdict.why}` : `not judged, ${verdict.why}`; break;
    case 'good': what = 'in tune'; break;
    default: what = `${Math.abs(Math.round(verdict.cents))} cents ${verdict.kind}`;
  }
  const ms = timing?.deviationMs;
  const late = ms === null || ms === undefined || timing.verdict === 'on' || !['good', 'sharp', 'flat'].includes(verdict.kind)
    ? '' : `, ${Math.abs(Math.round(ms))} milliseconds ${timing.verdict}`;
  return `${bar}: ${verdict.printed ? `${verdict.printed}, ` : ''}${what}${late}`;
}

// pageFormat: { width, height } in OSMD units turns the engraving into real
// pages — the reader hands one screenful at a time. Left out, the music runs on
// endlessly and the panel it sits in is as tall as the music, which is what the
// Score tab wants.
export async function showScore(container, {
  xml,
  scoreNotes,
  partIndex = 0,
  aligned = null,
  timing = null,
  landings = null,
  onPickNote = null,
  zoom = 1,
  pageFormat = null,
  autoRelayout = true,
  asPrinted = false,
  transpose = 0,
} = {}) {
  const { OpenSheetMusicDisplay } = await loadEngraver();

  container.replaceChildren();
  const page = document.createElement('div');
  page.className = 'score-page';
  container.append(page);

  const osmd = new OpenSheetMusicDisplay(page, {
    backend: 'svg', // the overlay and the per-notehead lookup both want real DOM
    drawTitle: true,
    drawPartNames: false,
    autoResize: false, // re-rendered on our own terms, so marks and page stay in step
  });
  // The music is drawn in the app's ink on the app's background — no sheet of
  // white paper laid on top of the screen. A page of engraving inside a panel
  // inside a screen is two edges too many, and on a dark theme a white page is
  // a torch in a dark room. The verdict colours in paint() still override every
  // notehead they touch, so nothing about the marking-up changes.
  const ink = palette().ink || '#000000';
  for (const rule of ['DefaultColorMusic', 'DefaultColorNotehead', 'DefaultColorStem',
    'DefaultColorRest', 'DefaultColorLabel', 'DefaultColorTitle']) {
    osmd.EngravingRules[rule] = ink;
  }
  // "Endless" instead of a paper size: this is a panel on a phone, not a sheet
  // to print, and A4 leaves most of a blank page hanging under a two-bar
  // exercise. The margins go with it for the same reason. The reader asks for
  // real pages instead, shaped like the screen it is about to fill.

  // The title is a label, not a banner. OSMD sizes a sheet title for the top of
  // a printed page — 4 units of staff height, with 5 more above it — which on a
  // phone gave a two-bar exercise a headline taller than its music and pushed
  // the first system off the bottom of the panel. These are the same numbers
  // scaled to a screen: the piece still says what it is, in one line, and the
  // music starts where you can see it.
  osmd.EngravingRules.SheetTitleHeight = 2;
  osmd.EngravingRules.SheetSubtitleHeight = 1.4;
  osmd.EngravingRules.SheetComposerHeight = 1.5;
  osmd.EngravingRules.SheetAuthorHeight = 1.5;
  osmd.EngravingRules.TitleTopDistance = 0.4;
  osmd.EngravingRules.TitleBottomDistance = 0.4;
  // Margins of half a staff space. This is a screen, not a sheet of paper: the
  // music starts at the top of it and ends at the bottom, and a band of empty
  // page above the first system is a band of screen not showing music.
  osmd.EngravingRules.PageTopMargin = 0.5;
  osmd.EngravingRules.PageBottomMargin = 0.5;
  osmd.EngravingRules.PageLeftMargin = 0.5;
  osmd.EngravingRules.PageRightMargin = 0.5;
  // BREAK THE LINES WHERE THE PAGE BROKE THEM.
  //
  // Engraving is a re-flow by default: the music is poured into whatever shape
  // the screen is, so one photographed page came out as three, with the systems
  // nowhere near where the sheet had them. For a score read off a page somebody
  // is looking at, that is the wrong answer — it should be the same music, in
  // the same order, on the same lines. The recogniser writes <print new-system>
  // and <print new-page> where the page had them; these are what make the
  // engraver honour that instead of deciding for itself.
  //
  // BEFORE load(), not after: the breaks are read while the file is being
  // parsed, so rules set afterwards are rules set too late — measured, 20
  // stafflines either way on a page that declares eighteen system breaks.
  osmd.EngravingRules.NewSystemAtXMLNewSystemAttribute = asPrinted;
  osmd.EngravingRules.NewPageAtXMLNewPageAttribute = asPrinted;

  // Repaired on the way in, whatever wrote it: one note an engraver cannot draw
  // makes it refuse the WHOLE score, and a score that was read before the
  // pipeline stopped writing those is already in the library. See
  // analysis/musicxml-repair.js.
  const safe = repairForEngraving(xml);
  await osmd.load(safe.xml);

  // AFTER the load, both of them, and that is not a style choice: load() resets
  // the zoom to 1, so setting it first is setting it for nothing. This cost an
  // afternoon — the music came out the same size on a phone and an iPad however
  // the numbers were juggled, because the number being juggled was thrown away.
  // The page format is set here too, so the two always agree.
  if (pageFormat) osmd.setCustomPageFormat(pageFormat.width, pageFormat.height);
  else osmd.setPageFormat('Endless');
  osmd.zoom = zoom;
  // Moved to another key, notes and key signature together. The engraver's own
  // calculator does it; it is only asked for when there is something to move,
  // and `updateGraphic` is what makes the sheet notice before it is drawn.
  if (transpose) {
    const { TransposeCalculator } = await loadEngraver();
    osmd.TransposeCalculator = new TransposeCalculator();
    osmd.Sheet.Transpose = transpose;
    osmd.updateGraphic();
  }


  // Show only the line that was played. A cellist reading their own part
  // should not be handed the whole quartet.
  //
  // EXCEPT WHEN THE SCORE WAS READ OFF A PAGE. Then the "parts" are not other
  // players — they are the staves the recogniser found on the sheet that was
  // photographed, one part per staff. Showing the first of those hides half of
  // what is on the page and reads as "it did not find all the notes", which is
  // exactly what it was called.
  const instruments = osmd.sheet?.Instruments ?? [];
  const instrument = instruments[partIndex] ?? null;
  if (!asPrinted && instruments.length > 1 && instrument) {
    for (const other of instruments) other.Visible = other === instrument;
  }
  osmd.render();

  // EVERY STAFF THAT IS DRAWN IS ALSO INDEXED.
  //
  // Filtering to one part is right when one part is shown. A score read off a
  // page shows all of them — they are the staves of the sheet, not other
  // players — so filtering there left half the noteheads in no index at all:
  // drawn, but impossible to tap, light or correct.
  const engraved = engravedNotes(osmd, !asPrinted && instruments.length > 1 ? instrument : null);
  // The file's notes are matched to the engraved ones by bar, beat and pitch —
  // and on a transposed page the engraved pitch is the file's moved by the
  // transposition, so the file's notes are moved the same way before they are
  // looked for. The map still answers by the file's own note ids.
  const lookFor = transpose
    ? (scoreNotes ?? []).map((n) => ({ ...n, midi: n.midi + transpose }))
    : (scoreNotes ?? []);
  const { map, unmatched, ok } = reconcile(lookFor, engraved);

  // OSMD draws each page into a container of its own. Tagging them is what lets
  // a mark be placed against the page it belongs to rather than against the
  // whole stack — and it is what the reader shows and hides one at a time.
  function tagPages() {
    const pages = [...page.children];
    for (const [i, node] of pages.entries()) {
      node.classList.add('osmd-page');
      node.dataset.page = String(i);
      if (!node.querySelector(':scope > .score-overlay')) {
        const layer = document.createElement('div');
        layer.className = 'score-overlay';
        layer.setAttribute('aria-hidden', 'true');
        node.append(layer);
      }
    }
    return pages;
  }

  const view = {
    osmd,
    page,
    pages: tagPages(),
    map,
    unmatched,
    ok,
    last: null,
    // Every mark is placed from a measured notehead box, so a reflow that moves
    // the noteheads has to redraw the marks in the same breath — otherwise they
    // stay behind, pointing at whatever note has moved under them.
    relayout() {
      osmd.render();
      this.pages = tagPages();
      if (this.last) paint(this, this.last);
      this.onRelayout?.();
    },
    destroy() {
      window.removeEventListener('resize', onResize);
      container.replaceChildren();
    },
  };

  let resizeTimer = null;
  function onResize() {
    if (!autoRelayout) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => view.relayout(), 150);
  }
  window.addEventListener('resize', onResize);

  if (aligned) paint(view, { aligned, timing, landings, onPickNote });
  return view;
}

// Played note → the notehead drawn for it, so the playhead can light the right
// one while a take plays back. Keyed on the note OBJECT: two notes can share a
// pitch and a bar and still be different notes, and the object is what playback
// hands back.
//
// Separate from paint() because lighting the note you are hearing and colouring
// the page by how in tune it was are two different things, and the reader wants
// the first without the second: you open a score to play from it, not to be
// told what last Tuesday sounded like.
export function indexNoteheads(view, aligned) {
  const noteheads = new Map();
  for (const [scoreNoteId, engravedNote] of view.map) {
    const element = engravedNote.gnote?.getSVGGElement?.();
    if (!element) continue;
    // Every pass that sounded points at this one notehead, so playing a
    // repeated bar lights it both times round.
    for (const attempt of aligned?.byNote?.get(scoreNoteId) ?? []) {
      if (attempt.played) noteheads.set(attempt.played, element);
    }
  }
  view.noteheadFor = (note) => noteheads.get(note) ?? null;
  return view.noteheadFor;
}

// WHAT A PRESS SAYS, beside the note, for a moment (note-press.js sayAt): the printed name and, where it was
// judged, in tune / sharp / flat with the cents. One line, gone by itself, so a phone page carries no labels at rest.
// `heard` (the path with jumps only): the press has a time from the path, which gives none to a note nobody played, so the
// pairing's 'missed' is not said over a note the press then plays (wave 3 ui-check: #16, played at -6c after two skipped
// notes, said 'not played' and played its sound); its place is a guess and the pill says that instead.
export function pressWords(verdict, attempt, { heard = false } = {}) {
  const name = attempt?.score?.midi != null ? midiToName(attempt.score.midi) : null;
  return verdict && (verdict.kind !== 'none' || verdict.estimate) ? pillWords(verdict)
    : heard ? pillWords(verdict, { name, estimated: true })
      : name ? `${name}${attempt.verdict === 'missed' ? ' · not played' : ''}` : null;
}

function tell(element, verdict, attempt, how) {
  const host = element.closest('.osmd-page');
  if (!host) return;
  const text = pressWords(verdict, attempt, how);
  if (!text) return;
  const hostBox = host.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  sayAt(host, text, box.left - hostBox.left + box.width / 2, box.top - hostBox.top, { clear: clearOf(host, element) });
}

// WHAT THE PILL MUST NOT COVER, in the page's pixels: the line of music the pressed note stands in (OSMD's
// `g.staffline`: its five lines and every note, stem and ledger on it, with the marks hung over them), and every
// notehead and mark on the page. The pill used to sit 14 px over the note's own top: over its stem, the note beside it
// and that note's cross (wave 3 tuning review, notation-old-390-pressed.png).
function clearOf(host, element) {
  const hostBox = host.getBoundingClientRect();
  const rel = (b) => ({ left: b.left - hostBox.left, top: b.top - hostBox.top, right: b.right - hostBox.left, bottom: b.bottom - hostBox.top });
  const line = element.closest('g.staffline') ?? element;
  const band = rel(line.getBoundingClientRect());
  const things = [...host.querySelectorAll('.vf-notehead, .vf-stavenote, .score-mark, .score-overlay > *, svg text')]
    .map((e) => ({ b: rel(e.getBoundingClientRect()), text: e.tagName === 'text' }))
    .filter(({ b }) => b.right > b.left || b.bottom > b.top);
  const obstacles = things.map((t) => t.b);
  // the marks over this line's notes belong to the line: the pill stands clear of them too (the title and the bar
  // numbers are in the way but are not part of the line, or a title above it would push the pill off the page)
  for (const { b, text } of things) {
    if (text) continue;
    if (b.right > band.left && b.left < band.right && b.bottom > band.top - 24 && b.top < band.bottom + 24) {
      band.top = Math.min(band.top, b.top);
      band.bottom = Math.max(band.bottom, b.bottom);
    }
  }
  return { band, obstacles };
}

// THE PRESS TIMES OF A PAINTING, kept per take: a pin, an undo, a resize or an engraving paints again, and the click route
// ran again each time on the main thread. MEASURED (wave 3 codefix, longest design pieces, Mac under load from other jobs):
// bv-minji-kim bwv1003/2 (2366 notes, 467 s) old 2.4 s, jumps 14.1 s, jumps+attack 14.3 s, hybrid 8.9-12.4 s a paint;
// mn-plain-2244 (1623 notes, 214 s) old 1.9 s, jumps 7.6 s. The answer is a pure function of the take's pairing, the
// options (the aligner, its settings, the recording) and the pins, so it is asked again only when one of them changes.
const clickCache = new WeakMap();
function clicksOf(aligned, clickOptions, pins, work) {
  if (!aligned || typeof aligned !== 'object') return work();
  const { audio, ...rest } = clickOptions ?? {};
  const key = JSON.stringify([rest, pins?.size ? [...(pins.map ?? pins)] : null]);
  const kept = clickCache.get(aligned);
  if (kept && kept.key === key && kept.samples === audio?.samples && kept.rate === audio?.sampleRate) return kept.clicks;
  const clicks = work();
  clickCache.set(aligned, { key, samples: audio?.samples, rate: audio?.sampleRate, clicks });
  return clicks;
}

// THE READER'S PAINTING OF A TAKE (reader.js, on an engraved score): the review's click route AND the review's hand fixes
// (`pins`, score.js), so a note the player set by hand wears the same colour on both screens. Without the pins the reader
// judged a fixed note at the place the app had guessed (wave 3 code review 3). No picker: the reader's taps are its own.
export function paintTake(view, take) {
  return paint(view, {
    aligned: take.aligned, timing: take.timing, landings: take.landings, readings: take.readings, a4: take.a4, nearMiss: take.nearMiss,
    clickOptions: take.clickOptions ?? null,
    tuning: take.tuning ?? null,
    pins: take.pins ?? null,
  });
}

// Colour every notehead by what happened on it, and hang the marks that OSMD
// has no concept of over the top.
export function paint(view, {
  aligned, timing = null, landings = null, onPickNote = null, comparison = null, clickOptions = null,
  pins = null, onFixNote = null, readings = null, a4 = 440, nearMiss = false, family = null, tuning = null,
} = {}) {
  const colours = palette();
  const { map, page } = view;
  view.last = { aligned, timing, landings, onPickNote, comparison, clickOptions, pins, onFixNote, readings, a4, nearMiss, family, tuning };
  // One overlay per engraved page, so a mark lands on the page its notehead is
  // drawn on. With the music running on endlessly there is exactly one.
  for (const layer of page.querySelectorAll('.score-overlay')) layer.replaceChildren();

  const timingByNote = new Map();
  for (const entry of timing?.perNote ?? []) {
    if (entry.scoreNoteId) timingByNote.set(entry.scoreNoteId, entry);
  }

  // Every note that missed the beat gets an arrow — including all of them.
  // Against a set tempo the grid does not move, so playing faster than it puts
  // note after note further ahead, and seeing that run of arrows build IS the
  // reading: it is drift, drawn. Hiding all but the worst ten would flatten the
  // one thing a fixed tempo is there to show.
  const flagged = new Set(
    (timing?.perNote ?? [])
      .filter((n) => n.scoreNoteId && n.deviationMs !== null && n.verdict !== 'on')
      .map((n) => n.scoreNoteId),
  );

  indexNoteheads(view, aligned);

  // `pins` are the places the player set by hand (analysis/click-correction.js); the alignment is solved
  // around them, so a correction moves its neighbours too.
  // The path that jumps reads the whole take again, so it is handed every sound of it: what the pairing left over may be a
  // second playing. Its answer is where a press goes, and the presses of the painting before have to go first (a fix and its
  // undo paint again, and a note can lose its time as well as get one).
  const jumps = clickOptions?.aligner === 'jumps';
  const jumpsHeard = jumps ? { heard: [...(aligned?.attempts ?? []).map((a) => a?.played), ...(aligned?.extras ?? [])].filter(Boolean).sort((a, b) => a.start - b.start) } : null;
  // Asked for even where nothing can be pressed (the reader paints without a picker): the colours are the press's
  // verdict, so they need the press's answer. Without clickOptions that is the old estimate, cheap and pure.
  const clicks = clicksOf(aligned, clickOptions, pins, () => clicksFromAlignment(aligned?.attempts, pins?.size ? { ...(clickOptions ?? {}), ...jumpsHeard, pins: pins.map ?? pins } : (clickOptions ? { ...clickOptions, ...jumpsHeard } : undefined)));
  view.clicks = onPickNote ? clicks : new Map();
  // Every painting's listeners go with the next painting, under every aligner: a pin or an undo paints again (score.js), and a
  // listener left behind would answer a tap a second time with the old painting's estimate (wave 3 code review 1).
  view.presses?.abort();
  view.presses = new AbortController();
  const listening = { signal: view.presses.signal };
  // a note it found nobody played is played from nowhere, and the player can still say where it is
  const lookAt = jumps && onFixNote ? lookFor([...map.keys()], view.clicks, (id) => aligned?.latest?.get(id)?.played?.start) : null;
  // Every sound of the take, the pairing's leftovers too: the click route may put a press on one of them.
  const heard = [...new Set([...(aligned?.attempts ?? []).map((a) => a?.played), ...(aligned?.extras ?? [])])]
    .filter((n) => Number.isFinite(n?.start)).sort((a, b) => a.start - b.start);
  const verdicts = notationVerdicts({
    attempts: aligned?.attempts, clicks, heard, readings, a4, nearMiss,
    family: family ?? instrument()?.id ?? null, goodWithin: intonationBounds().good, tuning,
  });
  view.verdicts = verdicts;
  // the second opinion on the notes the gate refused is measured after this paint, in slices, and the page is painted again
  if (tuning?.lazy) {
    const mine = view.last;
    refineTuning(tuning, () => paint(view, mine), { alive: () => view.last === mine && page.isConnected });
  }
  // …and handed to the review beside the page (report.js, pitch-chart.js), so the graph and the close-up colour each
  // sound as the page does. Only the review's own page publishes (it is the one with a picker); the reader paints the
  // same take without one.
  // the review's names are the page's (page-verdicts.js writtenName), where the whole part is printed the one interval off
  const off = new Set((aligned?.attempts ?? []).filter((a) => a?.played).map((a) => -(a.score?.transpose ?? 0)));
  if (onPickNote && !comparison) publishPageVerdicts(verdicts, { written: off.size === 1 ? [...off][0] : 0 });
  // The played note nearest an estimated moment: the report keys its close-up
  // on a played note, and the moment itself rides alongside as `atTime`.
  const playedNotes = jumpsHeard?.heard ?? (aligned?.attempts ?? []).map((a) => a.played).filter(Boolean);
  const nearestPlayed = (t) => {
    let best = null; let bestDistance = Infinity;
    for (const note of playedNotes) {
      const d = t < note.start ? note.start - t : t > note.end ? t - note.end : 0;
      if (d < bestDistance) { bestDistance = d; best = note; }
    }
    return best;
  };

  const abouts = [];
  for (const [scoreNoteId, engravedNote] of map) {
    const attempts = aligned.byNote.get(scoreNoteId) ?? [];
    // A repeated notehead is drawn once and played more than once. It wears
    // the LATEST pass that actually sounded, and says how many there were.
    const attempt = aligned.latest.get(scoreNoteId) ?? attempts.at(-1) ?? null;
    // In comparison mode the page answers a different question — not "how in
    // tune is this note" but "is it better than last time" — so the whole
    // colour scale is replaced rather than mixed with. Notes with no history
    // go grey: no comparison exists, and colouring them by intonation would
    // put two meanings on the page at once.
    const change = comparison?.get(scoreNoteId) ?? null;
    const colour = comparison
      ? (change
        ? { better: colours.good, worse: colours.bad, same: colours.muted }[change.verdict]
        : colours.muted)
      : verdictColour(verdicts.get(scoreNoteId), attempt, colours);
    const gnote = engravedNote.gnote;

    if (colour) {
      try {
        gnote.setColor(colour, { applyToStem: true, applyToBeams: false });
      } catch {
        // An engraver that will not take a colour is not a reason to lose the
        // whole page — the marks below still land.
      }
    }

    const element = gnote.getSVGGElement?.();
    if (!element) continue;

    const label = comparison
      ? (change
        ? `bar ${attempt?.score?.measure ?? '?'}: ${Math.abs(change.delta).toFixed(0)} cents ${change.verdict === 'better' ? 'closer' : change.verdict === 'worse' ? 'further' : 'the same'} than last time`
        : null)
      : describe(verdicts.get(scoreNoteId), attempt, timingByNote.get(scoreNoteId));
    if (label) {
      element.setAttribute('role', 'img');
      element.setAttribute('aria-label', label);
    }

    // A note with no sound of its own, or whose pairing disagrees with its
    // neighbours' beat line, still lands somewhere: on the time the notes either
    // side put it at, in proportion to the score's own beats (scan-sync.js:
    // clicksFromAlignment). It is an ESTIMATE and is marked as one, because a
    // click that looks exact and is not would be the plausible lie again. Only
    // here, on a part imported as MusicXML, where each notehead is known by
    // construction; a photographed page has its own press (ui/note-press.js).
    const click = onPickNote ? clicks.get(scoreNoteId) : null;
    const estimated = !!click?.estimated;
    // LOW CONFIDENCE: placed without a clean sound of its own and not vouched for by the audio. Marked with a
    // small dotted ring and offered the two-tap fix. A note the player has set by hand wears a solid dot instead.
    const uncertain = !!click?.uncertain && !!onFixNote;
    const pinned = !!click?.pinned;
    const moment = estimated || pinned;
    // with the path that jumps (analysis/jump-path.js) the click says what was played, not the pairing: every playing of the
    // note in turn, and a note it found nobody played is not a press, whatever the pairing gave it
    const presses = onPickNote && jumps ? pressesOf(click, playedNotes) : null;
    let press = 0;
    const fix = (start) => onFixNote({
      scoreNoteId, start, pinned, played: nearestPlayed(start),
      label: `${attempt?.score?.measure != null ? `Bar ${attempt.score.measure}, ` : ''}${attempt?.score?.midi != null ? midiToName(attempt.score.midi) : 'this note'}`,
    });
    // painted again: what the painting before said about this note may no longer be so
    element.removeAttribute('data-refused'); element.removeAttribute('data-estimated');
    element.style.opacity = ''; element.style.cursor = '';
    if (!label) element.removeAttribute('aria-label');
    if (onPickNote && (presses ? presses.length : moment || attempt?.played)) {
      element.style.cursor = 'pointer';
      if (estimated) {
        element.setAttribute('data-estimated', 'true');
        element.style.opacity = '0.75';
      }
      if (uncertain || pinned) {
        const base = element.getAttribute('aria-label');
        element.setAttribute('aria-label', `${base ? `${base}, ` : ''}${pinned
          ? 'position in the recording set by you, tap to change it'
          : 'position in the recording is a guess, tap to set it'}`);
      } else if (estimated) {
        const base = element.getAttribute('aria-label');
        element.setAttribute('aria-label', `${base ? `${base}, ` : ''}position in the recording estimated`);
      }
      // Stopped here on purpose: a tap on the page itself opens the full-screen
      // reader (score-tab.js), and picking a note is not asking for that.
      element.addEventListener('click', (e) => {
        e.stopPropagation();
        tell(element, verdicts.get(scoreNoteId), attempt, { heard: !!presses?.length && attempt?.verdict === 'missed' });
        if (presses) {
          const { at, sound } = presses[press++ % presses.length];
          if (sound) onPickNote({ ...(attempt ?? {}), played: sound });
          else onPickNote({ ...(attempt ?? {}), played: nearestPlayed(at) }, { atTime: at, estimated: true });
        } else if (moment) onPickNote({ ...(attempt ?? {}), played: nearestPlayed(click.start) }, { atTime: click.start, estimated: true });
        else onPickNote(attempt);
        // The second half of the fix is the player's: the page has said where it THINKS the note is.
        if ((uncertain || pinned) && onFixNote) fix(click.start);
      }, listening);
    } else if (lookAt?.has(scoreNoteId)) {
      element.style.cursor = 'pointer';
      element.setAttribute('data-refused', 'true');
      element.setAttribute('role', 'img');
      element.setAttribute('aria-label', `${label ? `${label}, ` : ''}not found in the recording, tap to set it`);
      element.addEventListener('click', (e) => { e.stopPropagation(); fix(lookAt.get(scoreNoteId)); }, listening);
    }

    // Measured against the page the notehead is ON, not against the stack of
    // pages: in the reader every page but one is hidden, and a hidden page has
    // no box to measure from.
    const host = element.closest('.osmd-page') ?? page;
    const overlay = host.querySelector(':scope > .score-overlay');
    if (!overlay) continue;
    const hostBox = host.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const x = box.left - hostBox.left + box.width / 2;
    const y = box.top - hostBox.top;

    const marks = [];

    // A note that was not the written one says so in words, since no amount of
    // cents describes it. The verdict is the PRESS'S (see verdictColour): the
    // sound a press here plays, against the printed note.
    const verdict = comparison ? null : verdicts.get(scoreNoteId);
    if (verdict?.kind === 'wrong') {
      marks.push({
        className: 'score-mark wrong',
        text: MARK.wrong,
        title: `written ${verdict.printed}, played ${verdict.played}`,
      });
    } else if (verdict?.kind === 'near') {
      // A SEMITONE OUT, ON A SCORE THAT WAS READ OFF A PAGE.
      //
      // On those the aligner forgives a semitone, because an accidental the
      // recogniser dropped is a semitone that was never played wrongly — and
      // accusing somebody of a wrong note the reader invented is the worst
      // thing this can do. But forgiving it silently threw away the one fact
      // that matters when it WAS the player: a note a semitone out is the
      // commonest mistake there is.
      //
      // So it is marked, and marked as the open question it is: this note and
      // the page disagree by a semitone, and either of you could be right. The
      // page can be corrected by tapping it (see reader.js), which settles it.
      marks.push({
        className: 'score-mark near',
        text: MARK.near,
        title: `the page says ${verdict.printed}, you played `
          + `${verdict.played} — a semitone apart, and the page was read `
          + 'off a photograph, so either could be the one that is wrong',
      });
    } else if (verdict?.kind === 'octave') {
      marks.push({
        className: 'score-mark wrong',
        text: MARK.octave,
        title: `written ${verdict.printed}, played ${verdict.played}, an octave ${verdict.sound.midi > attempt.score.midi + (attempt.score.transpose ?? 0) ? 'up' : 'down'}`,
      });
    }

    // The mark no other app can draw. The pitch engine already knows whether a
    // note SPOKE in tune or arrived under it and was corrected — the shift
    // scoop on a string, the embouchure settling on a wind. Averaged over the
    // note it vanishes, which is why a professional's tendency map says
    // "everything is centring, nothing to fix". On the notehead it is the
    // whole point: "this shift arrives flat, every time."
    // …and only where the page judged the note, on the sound the pairing measured it from: the landing is a cents
    // reading too, and a grey note's cents are not to be read.
    const landing = ['good', 'sharp', 'flat'].includes(verdict?.kind) && verdict.sound === attempt?.played
      ? landings?.get(scoreNoteId) : null;
    if (landing && landing.approach !== 'centred' && Math.abs(landing.travelCents) >= 8) {
      marks.push({
        className: `score-mark landing ${landing.approach}`,
        text: landing.approach === 'flat' ? '↗' : '↘',
        title: `came in ${Math.abs(Math.round(landing.onsetCents))}¢ ${landing.approach}`
          + `${landing.settleMs === null ? ' and never settled' : ' and corrected'}`,
      });
    }

    const when = timingByNote.get(scoreNoteId);
    if (when && flagged.has(scoreNoteId) && when.deviationMs !== null) {
      marks.push({
        className: `score-mark timing ${when.verdict}`,
        text: when.verdict === 'late' ? '›' : '‹',
        title: `${Math.abs(Math.round(when.deviationMs))} ms ${when.verdict}`,
      });
    }

    if (attempts.length > 1) {
      const played = attempts.filter((a) => a.played).length;
      if (played > 1) marks.push({ className: 'score-mark passes', text: `×${played}`, title: `played ${played} times` });
    }

    // One question at a time: while the page is showing what changed, the
    // timing and landing marks from this take would be answering a different
    // one over the top of it.
    if (!comparison && (uncertain || pinned)) {
      const dot = document.createElement('span');
      dot.className = `score-mark ${pinned ? 'set' : 'unsure'}`;
      dot.setAttribute('aria-hidden', 'true');
      dot.style.left = `${x}px`;
      dot.style.top = `${box.bottom - hostBox.top + 2}px`;
      overlay.append(dot);
    }
    // AN ESTIMATE (cents-estimate.js, off by default): the notehead stays grey, and a thin dashed ring round it says which way it
    // probably lies. Never the solid colour, which is a verdict.
    const about = estimateTone(verdict?.estimate);
    if (about) {
      // this note's OWN head: in a chord the group's first head is the lowest note's
      const head = gnote.getNoteheadSVGs?.()?.[gnote.vfnote?.[1] ?? 0] ?? element.querySelector('.vf-notehead') ?? element;
      abouts.push({ host, overlay, head, about });
    }
    let offset = 0;
    for (const mark of comparison ? [] : marks) {
      const el = document.createElement('span');
      el.className = mark.className;
      el.textContent = mark.text;
      el.title = mark.title;
      el.style.left = `${x + offset}px`;
      el.style.top = `${y}px`;
      overlay.append(el);
      offset += 12;
    }
  }
  ringAbouts(abouts);
}

// The estimates' rings, measured last. They only exist on the repaint after the slices (tuning-refine.js), when the reader has
// hidden every page but one, and a hidden page has no box: its rings would pile up in its corner. So a hidden page is shown for
// the length of the measuring, which nobody sees (no frame is painted in between).
function ringAbouts(abouts) {
  for (const host of new Set(abouts.map((a) => a.host))) {
    const mine = abouts.filter((a) => a.host === host);
    const was = host.style.display;
    const hidden = host.hidden;
    if (!host.getClientRects().length) { host.hidden = false; host.style.display = 'block'; }
    const hostBox = host.getBoundingClientRect();
    const boxes = mine.map((a) => a.head.getBoundingClientRect());
    host.style.display = was; host.hidden = hidden;
    mine.forEach(({ overlay, about }, i) => {
      if (!boxes[i].width) return;
      const ring = document.createElement('span');
      ring.className = `score-mark about ${about}`;
      ring.setAttribute('aria-hidden', 'true');
      ring.style.left = `${boxes[i].left - hostBox.left + boxes[i].width / 2}px`;
      ring.style.top = `${boxes[i].top - hostBox.top + boxes[i].height / 2}px`;
      ring.style.width = `${boxes[i].width + 7}px`;
      ring.style.height = `${boxes[i].height + 7}px`;
      overlay.append(ring);
    });
  }
}
