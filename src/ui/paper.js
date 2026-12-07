// Scores that are paper: a PDF, or a photograph of each page.
//
// Everything else in this app treats a score as NOTATION — bars, pitches,
// something a take can be lined up against. Most of the music a player actually
// owns is not that. It is a part their teacher printed, a movement downloaded
// from IMSLP, a page of an étude book photographed on a phone. None of it can
// be marked up against a recording, and all of it can be read from, paged
// through and written on, which is most of what a stand is for.
//
// So paper is a second kind of score, deliberately less clever: pages in, pages
// out, at whatever size the screen is. The reader treats the two the same from
// the outside — same page turns, same pen, same top bar.
//
// PDF.js is fetched on FIRST USE and never at startup, exactly like the
// engraver. A tuner has no business paying for a PDF renderer.

import { readableImage, readableImageSmall, sizeOfImage } from './straighten.js';
import { why } from './why.js';
import { unshadow } from '../analysis/unshadow.js';
import { loadReader } from '../analysis/reader-option.js';

// THE PAGE, BRIGHTENED FOR LOOKING AT — and only for looking at.
//
// A player asked for what a scanner app does: "makes the page brighter and
// eliminating shadows". The lighting is already divided out of a photograph on
// the way in; what is left is a page the shade it was photographed at, which is
// grey-brown paper. This takes it the rest of the way — the paper to just under
// white, the room's colour off it — and it is done HERE, on the pixels that go
// to the screen, rather than to the page that is stored.
//
// It is stored plain because the reader reads the stored page. MEASURED,
// `npm run scan:import`: brightening what the reader reads costs it notes,
// 51.4% of the marks on three photographed pages down to 49.9%, because taking
// the paper up takes the faintest staff lines with it and they are what a stave
// is found by. So the two are separated — the eye gets the bright page, the
// reader gets the flat one — and neither is asked to pay for the other.
function brighten(context, w, h) {
  if (!(w > 0) || !(h > 0)) return;
  try {
    const image = context.getImageData(0, 0, w, h);
    unshadow(image.data, w, h, { lift: true });
    context.putImageData(image, 0, 0);
  } catch { /* a page that will not read back is still a page on the screen */ }
}

// Where the music actually is on the page.
//
// A photograph of a book, or a PDF made for a printer, is mostly margin: the
// music sits in the middle with two centimetres of white all round it, and on a
// phone that white is a third of the screen. So every page is measured once —
// downscaled, then walked in from each edge until something darker than the
// paper turns up — and only that part of it is ever drawn. It is the reason a
// scan fills the screen instead of floating in it.
//
// Nothing is thrown away: the crop is a rectangle to draw FROM, the original
// image is untouched, and a page with ink to the edges simply crops to itself.
// HOW BIG THE PAGE IS MEASURED AT, and it was 160 pixels across.
//
// At 160 across, an A4 page of music has staff lines a fifth of a pixel wide.
// They wash out to within a few levels of the paper, and so do the noteheads on
// them — so the only thing left under the ink cut is the boldest print on the
// page: a heading, a big rehearsal number, a thick beam. The box then follows
// THAT, and the music is cropped away.
//
// MEASURED, `node tools/.draw-probe.mjs ~/Downloads/Burdett.pdf` (a cello
// method book, five pages): page 1 kept the whole page, and pages 2 to 5 came
// back cropped to 72%, 79%, 61% and 61% of their width — one of them starting
// 27% in. The reader then found ZERO staves and ZERO noteheads on every one of
// them, which is a part that cannot be recorded against at all, and it is a
// user's report: "zero notes were scanned".
//
// 560 across is where a staff line is still a pixel and the measurement is
// still a fraction of a millisecond.
const CROP_AT = 560;
const CROP_PAD = 0.012;      // a little air, so nothing sits against the edge
const INK_MARGIN = 26;       // how much darker than the paper counts as ink

function contentBox(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const { data } = ctx.getImageData(0, 0, w, h);
  const luma = new Float32Array(w * h);
  let total = 0;
  for (let i = 0; i < w * h; i++) {
    const at = i * 4;
    luma[i] = data[at] * 0.299 + data[at + 1] * 0.587 + data[at + 2] * 0.114;
    total += luma[i];
  }
  // The paper is whatever most of the page is; ink is what is darker than that.
  const paper = total / (w * h);
  const dark = paper - INK_MARGIN;

  // HOW MUCH INK IS IN EACH ROW AND EACH COLUMN, rather than where the single
  // darkest pixel in the whole page is.
  //
  // This used to walk the extremes: the topmost dark pixel anywhere set the top
  // of the crop. One speck of sensor noise, one fleck of the table, one dark
  // pixel at the edge of a scan, and the crop is the whole page — which is what
  // was happening. Measured on a photographed page: the top of the crop was set
  // by a speck three rows down, so the margins were never taken off and the
  // reader showed the whole sheet fitted to the glass with a band of nothing
  // above and below it.
  //
  // A row of MUSIC has a staff line in it, which is hundreds of dark pixels. A
  // row of margin has none. So the edge of the printing is the first row with
  // enough ink in it to be printing, and a speck cannot vote.
  const rowInk = new Float64Array(h);
  const colInk = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (luma[y * w + x] > dark) continue;
      rowInk[y] += 1;
      colInk[x] += 1;
    }
  }
  // Half a per cent of the way across is a staff line seen end-on; two pixels
  // is the floor, so this still works on a thumbnail of a very small page.
  const enoughAcross = Math.max(2, w * 0.005);
  const enoughDown = Math.max(2, h * 0.005);

  // AND THE OUTERMOST SLIVER IS NOT PRINTING.
  //
  // Nothing is printed to the very edge of a sheet of paper. What lives there
  // is the edge itself: the dark line a scanner leaves, the shadow under the
  // curl of a book, the sliver of table a photograph could not avoid. All of it
  // reads as ink, all of it hugs the border, and any one of those rows makes
  // the crop the whole page — measured on a photographed page, rows nine to
  // eleven of seven hundred held a dark edge, so the margins were never taken
  // off and the reader showed the whole sheet with a band of nothing above and
  // below it.
  //
  // So the search starts a little way in. A page loses nothing by it: a page
  // that really does have music in its outermost one and a half per cent has
  // been cropped too tight already.
  const insetY = Math.round(h * 0.015);
  const insetX = Math.round(w * 0.015);
  const firstWith = (counts, enough, from) => {
    for (let i = from; i < counts.length - from; i++) if (counts[i] >= enough) return i;
    return -1;
  };
  const lastWith = (counts, enough, from) => {
    for (let i = counts.length - 1 - from; i >= from; i--) if (counts[i] >= enough) return i;
    return -1;
  };

  const top = firstWith(rowInk, enoughAcross, insetY);
  const bottom = lastWith(rowInk, enoughAcross, insetY);
  const left = firstWith(colInk, enoughDown, insetX);
  const right = lastWith(colInk, enoughDown, insetX);

  if (right <= left || bottom <= top) return { x: 0, y: 0, w: 1, h: 1 };
  const pad = CROP_PAD;
  const box = {
    x: Math.max(0, left / w - pad),
    y: Math.max(0, top / h - pad),
    w: Math.min(1, (right - left) / w + pad * 2),
    h: Math.min(1, (bottom - top) / h + pad * 2),
  };
  // A crop that keeps almost everything is not worth having; a crop that keeps
  // almost nothing is a mistake. Both fall back to the whole page.
  if (box.w * box.h > 0.92 || box.w < 0.25 || box.h < 0.25) return { x: 0, y: 0, w: 1, h: 1 };
  return box;
}

// A rectangle of the page, in the page's own coordinates.
//
// The reader works in CROPPED-page terms — 0 to 1 across the music, which is
// also what the page reader measured its staves in — and asks for a band of it
// at a time. A band may reach back OUTSIDE the crop, into the margin the crop
// took off, because that is where the last few pixels of a screenful come from.
// So it is combined with the crop rather than applied inside it, and clipped to
// the paper at the end: there is nothing beyond the edge of a photograph.
function region(crop, rect) {
  if (!rect) return crop;
  const x = crop.x + rect.x * crop.w;
  const y = crop.y + rect.y * crop.h;
  const w = rect.w * crop.w;
  const h = rect.h * crop.h;
  const left = Math.max(0, Math.min(1, x));
  const top = Math.max(0, Math.min(1, y));
  return {
    x: left,
    y: top,
    w: Math.max(0.01, Math.min(1 - left, w - (left - x))),
    h: Math.max(0.01, Math.min(1 - top, h - (top - y))),
  };
}

// A small copy of a page, for measuring rather than showing.
function scratch(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

// What the pages in hand have worked out about themselves, as two arrays the
// score can be asked to remember. A page nobody has looked at yet is a null,
// which is a hole for the next pass to fill rather than an answer.
//
// This exists because the reader was measuring every page of a part it had
// already measured on the last open, and throwing all of it away on close.
function measuredSoFar(count, crops, sizes) {
  const out = { crops: [], sizes: [] };
  for (let i = 0; i < count; i++) {
    out.crops.push(crops.get(i) ?? null);
    out.sizes.push(sizes.get(i) ?? null);
  }
  return out;
}

// Paper, under everything, before anything is drawn on it.
//
// An empty canvas is transparent, and transparent over the reader's ground is
// BLACK — so every moment between "this page has a size" and "this page has
// been drawn" was a black rectangle where the music goes. Sometimes that moment
// is long (a page still rendering), sometimes it arrives out of nowhere (iOS
// taking the pixels back under memory pressure), and either way what you get is
// a screen that goes black while you are playing off it.
//
// One fillRect makes the worst case a blank sheet of paper instead. In night
// mode the whole sheet is inverted by CSS, so this comes out near-black there
// without knowing anything about it.
const PAPER = '#f6f5f2';

function paperUnder(context, w, h) {
  context.fillStyle = PAPER;
  context.fillRect(0, 0, w, h);
}

// Give a canvas a size, and find out whether the device meant it.
//
// MAX_AREA below is a guess about somebody else's hardware, and a guess is a
// poor thing to hang a black screen on: too high and the ceiling it is meant to
// keep us under is still there, too low and the music is blurrier than the
// iPad could have drawn it. So the size is ASKED FOR and then checked. The
// canvas is filled with paper and one pixel of it is read back: paper is
// opaque, an allocation the device quietly refused is not, and the difference
// costs one pixel of readback against a render of several million.
//
// Refused, it halves and asks again. What comes out is the sharpest page this
// device will actually hand over, worked out on the device rather than assumed
// about it.
function sizeToBand(canvas, cssW, cssH, wanted) {
  let pixels = Math.max(0.25, wanted);
  for (let attempt = 0; ; attempt++) {
    canvas.width = Math.max(1, Math.round(cssW * pixels));
    canvas.height = Math.max(1, Math.round(cssH * pixels));
    canvas.style.width = `${Math.max(1, Math.round(cssW))}px`;
    canvas.style.height = `${Math.max(1, Math.round(cssH))}px`;
    const context = canvas.getContext('2d');
    context.setTransform(1, 0, 0, 1, 0, 0);
    paperUnder(context, canvas.width, canvas.height);
    let took = true;
    // A canvas that cannot be read from is not a canvas that was refused —
    // that is a different problem, and guessing "refused" would halve the
    // sharpness of every page for ever.
    try { took = context.getImageData(0, 0, 1, 1).data[3] !== 0; } catch { took = true; }
    if (took || pixels <= 0.25 || attempt >= 4) return { context, pixels };
    pixels /= 2;
  }
}

// The most pixels one canvas is allowed to be.
//
// iOS will not give a canvas more than a certain number of pixels, and what it
// does when asked for more is the dangerous part: it does not throw, it does
// not return null, it hands back a canvas of the size you asked for with
// NOTHING IN IT. Every draw into it succeeds and every one of them is a no-op.
// On screen that is a page of music that is simply black, arriving for no
// reason anybody watching could name.
//
// Which is exactly what pinching to look closer used to do. Zooming asks for
// the page again at screen × zoom, that gets multiplied by the device's own
// pixels, and on an iPad at 5× it comes to about 79 million pixels — 314MB,
// four times over the line. The music went black, and letting go put it back.
//
// So every canvas here is fitted to what a device will actually hand over.
// Past that point a page stops getting sharper, which is the right way for a
// zoom to run out and the difference between a limit and a bug.
const MAX_SIDE = 4096;
const MAX_AREA = 12e6;   // ~48MB, and three times an iPad's own screen

// How much to shrink a canvas of this size by, or 1 if it is already fine.
function withinReach(w, h) {
  let k = 1;
  if (w > MAX_SIDE) k = Math.min(k, MAX_SIDE / w);
  if (h > MAX_SIDE) k = Math.min(k, MAX_SIDE / h);
  const area = (w * k) * (h * k);
  if (area > MAX_AREA) k *= Math.sqrt(MAX_AREA / area);
  return k;
}

let pdfLib = null;

async function loadPdfLib() {
  if (pdfLib) return pdfLib;
  let lib;
  let worker;
  try {
    // The LEGACY build, deliberately.
    //
    // pdf.js's default build is written against whatever the newest browsers
    // have, and one of the things it assumes is Map.prototype.getOrInsertComputed
    // — a method that reached browsers in 2025. On an iPad a version behind
    // that, opening a part died on "this.getOrInsertComputed is not a function"
    // and the import hung there for ever. The legacy build is the same reader
    // with the polyfills for those built-ins compiled in; it costs a larger
    // download of a chunk that is only ever fetched when a PDF is opened, and
    // it is the difference between a reader that works on the tablet somebody
    // actually owns and one that works on this year's.
    [lib, worker] = await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('pdfjs-dist/legacy/build/pdf.worker.mjs?url'),
    ]);
  } catch (err) {
    // The reader itself would not load, and there are two quite different
    // reasons for that which this used to report as one.
    //
    // On an older tablet the PDF engine is genuinely too new for the browser,
    // and saying so is the help. But the commoner reason is that the engine is
    // a CHUNK FETCHED THE FIRST TIME A PDF IS OPENED — so a flaky connection, a
    // deploy landing between the page loading and the part being opened, or an
    // offline practice room all fail here too, and every one of them was told
    // their browser was too old and to photograph the pages instead.
    //
    // A failed fetch has no meaningful message in Safari (often none at all),
    // which is how a player ends up reading the word "null" — see src/ui/why.js.
    const said = why(err, '');
    const offline = /load|fetch|network|import|dynamic/i.test(said)
      || (typeof navigator !== 'undefined' && navigator.onLine === false);
    throw new Error(offline
      ? 'the PDF reader could not be downloaded — this part needs a connection the first'
        + ' time it is opened. Try again once you are online.'
      : `this browser cannot open PDFs — it is too old for the reader this app uses${
        said ? ` (${said})` : ''}. Photograph the pages instead, or open the app in Safari`
        + ' on a newer device');
  }
  // Without this the worker never starts and every page renders blank — silent,
  // and indistinguishable from a broken reader.
  lib.GlobalWorkerOptions.workerSrc = worker.default;
  pdfLib = lib;
  return lib;
}

// Where the rest of the reader lives — the decoders and fonts pdf.js fetches
// when a page turns out to need them. See vite.config.js for what these are.
//
// Unset, which is what they were, the URLs come out as the string "null" and
// every fetch for them fails: a scanned part is JBIG2 or JPEG 2000 inside, so
// its images decode to nothing and the page arrives blank. Nothing says so
// either — the render "succeeds" on an empty canvas.
// Worked out when a PDF is actually opened rather than when this file loads:
// the base URL is a browser thing, and reading it at module scope makes the
// whole module unimportable anywhere else — including the tests that check what
// a refused PDF says.
function pdfAssets() {
  const base = globalThis.document?.baseURI ?? '/';
  const at = (path) => new URL(path, base).href;
  return {
    wasmUrl: at('/pdfjs/wasm/'),
    standardFontDataUrl: at('/pdfjs/standard_fonts/'),
    cMapUrl: at('/pdfjs/cmaps/'),
    cMapPacked: true,
    iccUrl: at('/pdfjs/iccs/'),
  };
}

// What pdf.js is actually complaining about, in words a player can act on.
//
// This is the difference between "there was a problem" and knowing that the
// part is locked, or that the download came down truncated. Publishers encrypt
// PDFs as a matter of course, which makes a password prompt — not an error —
// the right answer to the commonest failure of all.
export function pdfTrouble(err) {
  const name = err?.name ?? '';
  const said = err?.message ?? String(err ?? 'something went wrong');
  if (name === 'PasswordException') {
    return err.code === 2
      ? 'that password was not right for this PDF'
      : 'this PDF is locked and needs its password';
  }
  if (name === 'InvalidPDFException') {
    return 'that file is not a PDF this reader can make sense of — it may have come down'
      + ' incomplete. Download it again, or photograph the pages instead';
  }
  if (name === 'MissingPDFException' || name === 'UnexpectedResponseException') {
    return 'that PDF could not be read off the disk';
  }
  if (/QuotaExceeded/i.test(name) || /quota/i.test(said)) {
    return 'there is no room left on this device for a part that size';
  }
  return said;
}

// Whether a PDF needs a password before anything else can be asked of it.
export function needsPassword(err) {
  return err?.name === 'PasswordException';
}

// How many pages, and how to draw one. Both kinds answer the same two
// questions, so the reader never asks which it is holding.
// `spares`: the key this score's small copies are kept under, so a re-layout
// keeps them — see sparesFor. Left off, the copies live and die with this
// instance, which is what the measuring pass and the scanner's preview want.
export async function openPaper(payload, { spares = null } = {}) {
  // What was measured when the pages came in, if it was: see saveScoreLayout.
  const known = { crops: payload?.crops ?? null, sizes: payload?.sizes ?? null };
  if (payload?.source === 'pdf' && payload.data) return openPdf(payload.data, payload.password, known);
  if (payload?.pages?.length) return openImages(payload.pages, known, spares);
  throw new Error('there are no pages in that score');
}

async function openPdf(data, password = null, known = {}) {
  const lib = await loadPdfLib();
  // A copy, because pdf.js takes ownership of the buffer it is handed and the
  // one in the database is wanted again next time.
  const doc = await lib.getDocument({
    data: new Uint8Array(data.slice(0)),
    ...pdfAssets(),
    ...(password ? { password } : {}),
  }).promise;
  const crops = new Map();
  const sizes = new Map();
  // A small render of every page, kept — see thumbStore and THUMB_WIDE.
  //
  // A PDF has no decode cache at all: `drawBand` renders through pdf.js every
  // single time, and the reader hands a page's pixels back the moment it is
  // more than a page or two behind you. So a jump to a page nobody has been
  // near is a full render with a finger waiting on it, which is the white
  // rectangle. A page rendered at 460 across costs a fraction of one rendered
  // for the glass, and it is drawn instantly while the real one is built.
  const thumbs = thumbStore(THUMB_WIDE_PDF);
  const gate = warmGate();
  let drewThumb = false;
  let warming = null;
  const warm = () => {
    if (warming) return warming;
    warming = (async () => {
      await gate.first();
      for (let i = 0; i < doc.numPages; i += 1) {
        if (thumbs.has(i)) continue;
        await gate.ready();
        await breathe();
        try {
          const page = await doc.getPage(i + 1);
          const base = page.getViewport({ scale: 1 });
          const scale = Math.min(1.5, THUMB_WIDE_PDF / base.width);
          const small = scratch(Math.max(1, Math.round(base.width * scale)),
            Math.max(1, Math.round(base.height * scale)));
          await page.render({
            canvasContext: small.getContext('2d'),
            viewport: page.getViewport({ scale }),
            canvas: small,
            background: PAPER,
          }).promise;
          thumbs.put(i, small, small.width, small.height);
          small.width = 0;
          small.height = 0;
        } catch { /* a page without a small copy is drawn the slow way */ }
      }
    })();
    return warming;
  };
  // Where the music is on this page. Measured off a thumbnail the first time,
  // which means RENDERING the page — so if it was measured when the score came
  // in, that answer is used and nothing is rendered at all.
  // What is already known about where the music sits, without rendering.
  const cropKnown = (index) => crops.get(index) ?? known.crops?.[index] ?? null;
  async function cropFor(index, { guess = false } = {}) {
    if (crops.has(index)) return crops.get(index);
    if (known.crops?.[index]) {
      crops.set(index, known.crops[index]);
      return crops.get(index);
    }
    // A GUESS, WHEN ASKED FOR ONE: the whole page. Laying a part out asks every
    // page where its music is, and answering by rendering each page is a render
    // per page before anything at all appears — "it was slow to load". The
    // reader lays out from the guess and the true crop is measured by the first
    // draw of the page, which has to render it anyway. Not remembered as a
    // measurement: `measured()` reports this page as unmeasured, so the next
    // open asks again, and the draw answers.
    if (guess) return { x: 0, y: 0, w: 1, h: 1 };
    const page = await doc.getPage(index + 1);
    const base = page.getViewport({ scale: 1 });
    const small = scratch(CROP_AT, Math.round(CROP_AT * (base.height / base.width)));
    const thumb = page.getViewport({ scale: small.width / base.width });
    await page.render({
      canvasContext: small.getContext('2d', { willReadFrequently: true }),
      viewport: thumb,
      canvas: small,
    }).promise;
    crops.set(index, contentBox(small));
    return crops.get(index);
  }
  return {
    kind: 'pdf',
    count: doc.numPages,
    warm,
    thumbsReady: () => thumbs.count(),
    /** See the note on the image side: the caller owes this page a real draw. */
    drewAThumb() { const was = drewThumb; drewThumb = false; return was; },
    async aspect(index) {
      const page = await doc.getPage(index + 1);
      const view = page.getViewport({ scale: 1 });
      return view.width / view.height;
    },
    cropOf: cropFor,
    async sizeOf(index) {
      if (sizes.has(index)) return sizes.get(index);
      if (known.sizes?.[index]) {
        sizes.set(index, known.sizes[index]);
        return sizes.get(index);
      }
      const page = await doc.getPage(index + 1);
      const view = page.getViewport({ scale: 1 });
      sizes.set(index, { w: view.width, h: view.height });
      return sizes.get(index);
    },
    measured() { return measuredSoFar(doc.numPages, crops, sizes); },
    // The whole sheet, margins and all, with no crop applied at all.
    //
    // Everything else here draws the CROPPED page, which is the point of the
    // crop. This is the one thing that must not: it is what a new crop is
    // chosen from, and a page you can only see the inside of is a page whose
    // margins you can never give back.
    async drawWhole(index, canvas, width, height) {
      const page = await doc.getPage(index + 1);
      const base = page.getViewport({ scale: 1 });
      const dpr = window.devicePixelRatio || 1;
      const fit = Math.min(width / base.width, height / base.height);
      const { context, pixels } = sizeToBand(canvas, base.width * fit, base.height * fit,
        dpr * withinReach(base.width * fit * dpr, base.height * fit * dpr));
      await page.render({
        canvasContext: context,
        viewport: page.getViewport({ scale: fit * pixels }),
        canvas,
        background: PAPER,
      }).promise;
    },
    draw(index, canvas, width, height, band = null) {
      return this.drawBand(index, canvas, band
        ? { x: 0, y: band.top, w: 1, h: band.bottom - band.top }
        : { x: 0, y: 0, w: 1, h: 1 }, width, height);
    },
    // Only the band, and only ever the band.
    //
    // This used to fit the crop to the screen, render the WHOLE PAGE at that
    // size into a canvas of its own, and copy the sliver it wanted out of it.
    // A band is a third of a page, so the scale that makes a third of a page
    // fill an iPad makes the whole page three iPads tall: a 15–22MB canvas,
    // built and thrown away for every page turn, on a device with a hard
    // ceiling on how much canvas it will hold at once. Past that ceiling iOS
    // does not fail — it quietly takes the pixels back out of canvases that
    // are still on screen, which is a page of music that turns black while you
    // are reading it, and a turn that took a second and a half to do it.
    //
    // pdf.js will render a page anywhere on a canvas, including mostly off the
    // edge of one, and a canvas clips. So the page is slid up and left until the
    // band lands on the origin and the canvas is cut to the band: everything
    // outside it is never rasterised and never allocated. Same pixels on the
    // glass, a fraction of the memory to put them there.
    //
    // The slide is `transform` rather than the viewport's own offsetX/offsetY.
    // Both exist and they are not the same thing: the viewport's offsets are
    // applied inside a transform that has already flipped the page the right way
    // up, so using them renders the music upside down. `transform` is applied in
    // the canvas's own coordinates, where "up and left" means what it says.
    async drawBand(index, canvas, rect, width, height, density = 1, { instant = false } = {}) {
      // The small render first, where the canvas is cold — see `warm` above.
      // Drawn WHOLE rather than cropped: measuring the crop means rendering the
      // page, which is the wait this exists to remove.
      gate.drew();
      if (instant) {
        warm();
        const spare = thumbs.get(index);
        if (spare) {
          drewThumb = true;
          const dpr = window.devicePixelRatio || 1;
          // THE SAME CROP THE SHARP PAGE WILL HAVE, where it is known. Drawn
          // whole, the stand-in was the full sheet with its margins, and the
          // sharp page a moment later was the music alone, larger — which is
          // "it would not be oriented to fit the page for a second and then
          // would size". Nothing is rendered to find the crop here: a page
          // whose crop has never been measured still goes up whole.
          const crop = region(cropKnown(index) ?? { x: 0, y: 0, w: 1, h: 1 }, rect);
          const sw = crop.w * spare.w;
          const sh = crop.h * spare.h;
          const fit = Math.min(width / sw, height / sh);
          const w = Math.max(1, Math.round(sw * fit));
          const h = Math.max(1, Math.round(sh * fit));
          const { context, pixels } = sizeToBand(canvas, w, h,
            dpr * withinReach(w * dpr, h * dpr));
          context.setTransform(pixels, 0, 0, pixels, 0, 0);
          context.drawImage(spare.el, crop.x * spare.w, crop.y * spare.h, sw, sh, 0, 0, w, h);
          return { thumb: true, card: false };
        }
      }
      const page = await doc.getPage(index + 1);
      const base = page.getViewport({ scale: 1 });
      const dpr = window.devicePixelRatio || 1;
      const crop = region(await cropFor(index), rect);
      const cropW = base.width * crop.w;
      const cropH = base.height * crop.h;
      // How big the band is on the glass, and then how many real pixels it is
      // allowed to be made of. The two are kept apart: a canvas cut down to fit
      // the device is a canvas with fewer pixels in the SAME space, not a
      // smaller page.
      const fit = Math.min(width / cropW, height / cropH);
      const { context, pixels } = sizeToBand(canvas, cropW * fit, cropH * fit,
        density * dpr * withinReach(cropW * fit * dpr, cropH * fit * dpr));
      const scale = fit * pixels;
      await page.render({
        canvasContext: context,
        viewport: page.getViewport({ scale }),
        canvas,
        transform: [1, 0, 0, 1,
          -Math.round(crop.x * base.width * scale),
          -Math.round(crop.y * base.height * scale)],
        background: PAPER,
      }).promise;
      // A PDF page has no card: pdf.js either renders it or throws, and a throw
      // is the reader's own "could not be drawn". Said in the same shape as the
      // photograph side so one caller reads one answer.
      return { thumb: false, card: false };
    },
    destroy() { thumbs.drop(); doc.destroy?.(); },
  };
}

// A page that will not decode, drawn as a page that says so. One bad photograph
// in a twelve-page part is a bad photograph; it is not a reason for the part to
// refuse to open, which is what throwing here used to make it.
function missingPage(index) {
  const canvas = scratch(1000, 1400);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f6f5f2';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#8a8794';
  ctx.textAlign = 'center';
  ctx.font = '400 42px system-ui, sans-serif';
  ctx.fillText(`Page ${index + 1} could not be read`, canvas.width / 2, canvas.height / 2 - 24);
  ctx.font = '400 30px system-ui, sans-serif';
  ctx.fillText('Scan or import this page again', canvas.width / 2, canvas.height / 2 + 34);
  return canvas;
}

// How many photographed pages are kept decoded at once.
//
// This must stay comfortably ABOVE the number of pages the reader can be
// drawing at one moment, and that is what makes evicting safe without any
// book-keeping about who is using what: asking for a page moves it to the front
// of the queue, eviction always takes from the back, so a page being drawn is
// only ever thrown out if this many OTHER pages were asked for after it. The
// reader shows at most two pages at once (a spread) and looks two either side,
// so six is the most that can ever be in flight. Eight leaves room to be wrong.
const DECODED_PAGES = 8;

// THE BIGGEST A PAGE IS EVER DECODED AT.
//
// A stored page is up to 2000 pixels across; decoded, that is around 20MB of
// bitmap, and this used to hold eight of them while the measuring pass — which
// opens the same pages through a SECOND reader of its own — decoded them again
// beside it. On a phone that has just been used to photograph the pages, iOS
// answers the next decode with a failure rather than with pixels, and the page
// on screen is replaced by a card saying it could not be read.
//
// The reader draws at about 1400 across. Decoding at 1800 leaves room for a
// pinch without holding four times the memory the screen can show.
const DECODE_MAX = 1800;

// --- A PAGE YOU HAVE NOT LOOKED AT YET, ON SCREEN AT ONCE ---------------------
//
// "as soon as it loads in, you try to tap through it really fast or just tap to
// a page that you haven't tapped to yet. It shows a white screen, and then it
// loads in a couple seconds later. It should be immediate."
//
// The reader looks three pages ahead and draws them early, which makes turning
// instant right up until a hand outruns it — and on the first taps of a part,
// hunting for where you left off, a hand always does. Past the look-ahead there
// is nothing on the canvas at all, because the page has never been decoded, and
// a twelve-megapixel photograph takes a few hundred milliseconds to become
// pixels. White, then music.
//
// So every page gets a SMALL copy, made once in the background while nobody is
// waiting, and a page that has no full decode yet is painted from that
// immediately and sharpened a moment later. The reader already has the
// machinery for "this is soft, sharpen it": see `rough` and `sharpenSoon`.
//
// The size is chosen against memory rather than against sharpness. A copy this
// wide is about 1.2MB of RGBA where the page it stands in for is twenty, and
// the budget below is a hard ceiling on the lot — a forty-page part fills it
// and then keeps only what has been looked at most recently, which is the same
// behaviour this had before for the ten pages it used to keep.
const THUMB_WIDE = 460;
// A PDF's stand-in is wider. A photographed page costs a twelve-megapixel
// decode to make a copy of, and 460 was chosen against that; a PDF page is
// rendered by pdf.js at whatever size is asked for, and at 720 across the copy
// that goes up while the sharp page is built is close enough to sharp that a
// jump onto an unvisited page no longer reads as "blurry for a second". The
// same THUMB_PIXELS budget bounds it: 720x1018 is 0.73M, eight pages' worth.
const THUMB_WIDE_PDF = 720;
// The least a stand-in may be made of, as a fraction of what the screen would
// take. `own` above is normally the binding term — the copy's own resolution —
// and this is the floor under it for a page shown very small.
const ROUGH_ENOUGH = 0.5;
const THUMB_PIXELS = 6_000_000;   // ≈24MB of RGBA, whatever the page count is

// Small copies of pages, kept by LAST USE and bounded by total pixels.
//
// Two jobs, and they used to be one: standing in for a decode that FAILED (a
// phone short of memory answers with nothing rather than with pixels, and a
// page that has been seen must never be replaced by a card saying it cannot
// be), and standing in for a decode that has not HAPPENED yet. Same picture,
// same store.
// WHEN THE SMALL COPIES ARE MADE, which matters more than that they are.
//
// The obvious moment is the first draw — and that is the worst one available.
// A part just scanned opens its reader at the same instant the READING PASS
// starts, which decodes every page a second time through a reader of its own;
// that window is exactly the one being complained about ("as soon as it loads
// in"), and it is the window in which iOS starts taking pixels back out of
// canvases that are still on screen. Adding twenty-odd megabytes of canvas to
// it to make turning faster later would be paying for the fix out of the fault.
//
// So the pass waits: a spell after it is first asked for, and then it only ever
// takes a page while nothing has been DRAWN for a moment. It does not need to
// be finished before the score opens — only before a hand gets ahead of the
// look-ahead, which is seconds later.
const WARM_AFTER = 2500;   // ms after the first ask, before any of it runs
const WARM_QUIET = 700;    // ms since the last draw, before taking another page

function warmGate() {
  let lastDraw = 0;
  return {
    drew() { lastDraw = Date.now(); },
    async ready() {
      for (let i = 0; i < 600; i += 1) {
        if (Date.now() - lastDraw >= WARM_QUIET) return;
        await new Promise((go) => { setTimeout(go, 120); });
      }
    },
    async first() {
      await new Promise((go) => { setTimeout(go, WARM_AFTER); });
      await this.ready();
    },
  };
}

function thumbStore(wide = THUMB_WIDE) {
  const held = new Map();
  let pixels = 0;
  const touch = (index) => {
    if (!held.has(index)) return null;
    const one = held.get(index);
    held.delete(index);
    held.set(index, one);
    return one;
  };
  return {
    get: touch,
    has: (index) => held.has(index),
    count: () => held.size,
    // One page's copy thrown away, because the page itself has changed. The
    // only caller is a page somebody has just re-cropped: a spare of the OLD
    // picture is worse than no spare at all — it would stand in for the new one
    // and read as a crop that did nothing.
    forget(index) {
      const one = held.get(index);
      if (!one) return;
      held.delete(index);
      pixels -= one.w * one.h;
      one.el.width = 0;
      one.el.height = 0;
    },
    put(index, image, w, h) {
      if (held.has(index)) { touch(index); return; }
      try {
        const scale = Math.min(1, wide / w);
        const small = scratch(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
        small.getContext('2d').drawImage(image, 0, 0, small.width, small.height);
        held.set(index, { el: small, w: small.width, h: small.height });
        pixels += small.width * small.height;
        // Kept by LAST USE, not by when it was made: the first version of this
        // threw away the copy of page 1 as soon as pages 2 to 12 had been
        // looked at, which is exactly the part a reader does before coming back
        // to page 1.
        while (pixels > THUMB_PIXELS && held.size > 1) {
          const oldest = held.keys().next().value;
          const going = held.get(oldest);
          held.delete(oldest);
          if (going?.el) {
            pixels -= going.w * going.h;
            going.el.width = 0;
            going.el.height = 0;
          }
        }
      } catch { /* no small copy is still a page */ }
    },
    drop() {
      for (const one of held.values()) { one.el.width = 0; one.el.height = 0; }
      held.clear();
      pixels = 0;
    },
  };
}

// --- SMALL COPIES THAT OUTLIVE A RE-LAYOUT ------------------------------------
//
// A card is only ever possible for a page with NO small copy to fall back on,
// and until now every re-layout made that true of every page at once: the
// reader destroys its paper and builds a new one — on a rotation, on a page
// being recropped, and on the reading pass storing what it measured — and the
// new one started with an empty store and decoded the whole visible spread
// again from nothing. That is the twenty seconds the complaint measures, and
// what is on screen while it happens is a page that HAS been read, being
// replaced by a card saying it could not be.
//
// So the copies are keyed to the score rather than to the instance holding
// them, and a re-layout hands them on. One score's worth is kept, bounded by
// THUMB_PIXELS like any other store, and it goes when another score takes the
// key or when the reader closes.
//
// OPT-IN, and deliberately: the measuring pass opens paper of its own over the
// same payload, and it must not be able to drop the copies the reader is
// reading from. Only a caller that passes a key shares them.
const kept = { key: null, count: 0, store: null };

// KEYED BY THE PAGE COUNT AS WELL AS BY THE SCORE, because a copy is held under
// a page NUMBER and a number means something different once a page has been
// thrown away or the order changed. Reordering and deleting are both done off
// the shelf, which means the reader is shut and `dropSpares` has already run —
// so this is a second lock on a door that should already be closed. A spare
// standing in for the wrong page is worse than no spare: it is the last page
// you looked at, drawn where this one should be, with nothing saying so.
function sparesFor(key, count = 0) {
  if (key == null) return thumbStore();
  if (kept.key !== key || kept.count !== count) {
    kept.store?.drop();
    kept.key = key;
    kept.count = count;
    kept.store = thumbStore();
  }
  return kept.store;
}

/**
 * A page somebody has just MADE, put straight into the store.
 *
 * The one case where a small copy costs nothing at all: the page is already a
 * canvas in the caller's hand, so there is no decode to do and no memory to
 * find. It is also the one case where a card would be least forgivable — the
 * app was handed the pixels and then said it could not read them.
 */
export function keepSpare(key, index, image, w, h) {
  if (key == null || !(w > 0) || !(h > 0)) return;
  // The count is not passed: this is a page of the score already being read, so
  // the store it belongs to is the one that is already open. Handing a 0 here
  // would throw that store away and cost every other page its copy.
  const store = key === kept.key ? kept.store : null;
  if (!store) return;
  store.forget(index);     // the old picture of that page is not the page now
  store.put(index, image, w, h);
}

/** The copies of a score nobody is reading any more. */
export function dropSpares(key) {
  if (key != null && kept.key !== key) return;
  kept.store?.drop();
  kept.key = null;
  kept.count = 0;
  kept.store = null;
}

async function openImages(blobs, known = {}, key = null) {
  const cache = new Map();
  const crops = new Map();
  const sizes = new Map();

  // A small copy of each page — see thumbStore. It stands in both for a decode
  // that failed and for one that has not happened yet, and it is shared with
  // whatever laid this score out before: see sparesFor.
  const thumbs = sparesFor(key, blobs.length);
  const shared = key != null;
  const failures = { soft: 0, card: 0 };
  // WHAT THE LAST DRAW PUT UP, said by the draw itself.
  //
  // These were two booleans for the WHOLE SCORE, drained by whichever caller
  // asked first. Two pages drawing at once — a turn and the look-ahead behind
  // it — and the second was told it had drawn neither a card nor a small copy.
  // MEASURED: four cards drawn, `drewACard()` true for the first page and false
  // for the second; and in the reader that page is then marked finished and
  // never asked again, so its card stayed on the music for the rest of the
  // session. `drawBand` RETURNS what it drew now, so a caller learns about its
  // own page and nothing is drained by anybody. The two readers below stay for
  // `page:card`, which asks bare.
  let drewCard = false;
  let drewThumb = false;
  // Every page is decoded through the same door as the importer, so a format
  // one of them accepts is a format the other one draws.
  //
  // Only the last few pages looked at are kept decoded. A phone photograph of a
  // page is twelve megapixels — around 48MB once it is pixels rather than JPEG
  // — and this used to keep every page it had ever drawn, for as long as the
  // score was open. Twenty pages of a scanned part is a gigabyte of decoded
  // photographs held against a device that has nothing like that to give, and
  // what iOS does about it is take the pixels back out of the canvases the
  // reader is using to show them. Which is the page going black.
  // WHICH PAGES ARE ACTUALLY PIXELS. `cache` holds a PROMISE, put there the
  // moment a decode is asked for — so "is it in the cache" answers yes for a
  // page the look-ahead started fetching a moment ago and will not have for
  // another second. Waiting on that is the white screen. This is the set of
  // pages that have finished.
  const ready = new Set();
  // Who is waiting for a page to become pixels WITHOUT asking for it (the reader's dimmed peeks: see whenDecoded).
  const waits = new Map();
  const settle = (index) => { const w = waits.get(index); if (w) { waits.delete(index); w.go(); } };
  const load = (index) => {
    if (cache.has(index)) {
      // Looked at again: back to the front of the queue.
      const held = cache.get(index);
      cache.delete(index);
      cache.set(index, held);
      return held;
    }
    const promise = (async () => {
      const blob = blobs[index];
      if (!blob) return { el: missingPage(index), w: 1000, h: 1400, missing: true };

      // Decoded no bigger than the reader can use — see DECODE_MAX. The size
      // measured when the page came in says whether it needs shrinking, so
      // this costs nothing to ask.
      const already = sizes.get(index) ?? known.sizes?.[index] ?? null;
      const big = already?.w > DECODE_MAX;

      // ONE FAILED DECODE IS NOT A BROKEN PAGE.
      //
      // "when i finish scanning something it says page not read after a couple
      // of seconds" — and the page was fine. A phone that has just taken half a
      // dozen photographs, straightened them and opened the reader has no
      // memory to spare, and iOS answers the next decode with a failure rather
      // than with pixels. That was taken as proof the page was unreadable, the
      // "could not be read" card was drawn, and — because the failure was
      // cached like any other answer — it stayed drawn for as long as the score
      // was open, however much memory came free afterwards.
      //
      // So: try again after a moment, then try at half the size, and if the
      // page still will not come, do not remember the failure. The next page
      // turn asks again.
      let image = big ? await readableImageSmall(blob, DECODE_MAX) : await readableImage(blob);
      if (!image) {
        await new Promise((wait) => setTimeout(wait, 150));
        image = await readableImage(blob);
      }
      if (!image) image = await readableImageSmall(blob, DECODE_MAX);
      if (!image) image = await readableImageSmall(blob, 700);
      // …AND ONE MORE, AFTER LONG ENOUGH FOR THE MEMORY TO COME BACK.
      //
      // The four tries above happen inside about a fifth of a second, and what
      // they are up against lasts longer than that: a phone that has just taken
      // half a dozen photographs, straightened them and started reading the
      // pages is short of memory for as long as that pass runs. A second is
      // nothing to wait for a page that would otherwise be a card, and it is
      // only ever waited when every quick way has already failed.
      if (!image) {
        await new Promise((wait) => setTimeout(wait, 900));
        image = await readableImageSmall(blob, 700);
      }
      if (!image) {
        cache.delete(index);
        // A PAGE THAT HAS BEEN SEEN IS NEVER REPLACED BY A CARD SAYING IT
        // CANNOT BE.
        //
        // "after i open it, i see it for a few seconds and then it says page
        // not read and i have to reopen it." The page was fine both times: the
        // first decode worked, a later one — during a redraw, while the
        // measuring pass was decoding the same page beside it — did not, and
        // the failure was drawn over a page that was already on the screen.
        //
        // So a small copy is kept of every page that has been decoded once, and
        // that is what a failure falls back to. Softer than the page itself,
        // and the player keeps reading. The card is for a page that has never
        // been read at all, which is the only case it was ever true of.
        const spare = thumbs.get(index);
        if (spare) {
          failures.soft += 1;
          return { el: spare.el, w: spare.w, h: spare.h, missing: false, soft: true };
        }
        failures.card += 1;
        return { el: missingPage(index), w: 1000, h: 1400, missing: true };
      }
      const { w, h } = sizeOfImage(image);
      thumbs.put(index, image, w, h);
      ready.add(index);
      return { el: image, w, h, missing: false };
    })();
    cache.set(index, promise);
    promise.then(() => settle(index), () => settle(index));
    // A Map keeps its insertion order, so the oldest key is the first one.
    while (cache.size > DECODED_PAGES) {
      const oldest = cache.keys().next().value;
      const going = cache.get(oldest);
      cache.delete(oldest);
      ready.delete(oldest);
      // close() is what hands an ImageBitmap's memory back; without it the
      // decoded page stays alive until the collector gets round to it, which on
      // the device that needs the memory is far too late.
      Promise.resolve(going).then((page) => page?.el?.close?.()).catch(() => {});
    }
    return promise;
  };
  async function cropFor(index) {
    if (crops.has(index)) return crops.get(index);
    // Measured when the page came in, if it was: measuring means decoding the
    // whole photograph, and the answer cannot have changed since.
    if (known.crops?.[index]) {
      crops.set(index, known.crops[index]);
      return crops.get(index);
    }
    const page = await load(index);
    // A FAILED DECODE IS NOT AN ANSWER, AND MUST NOT BE REMEMBERED AS ONE.
    //
    // `load` is careful never to cache a refusal — the cause is a phone short
    // of memory and it passes — and then this cached its CONSEQUENCE: the card
    // is a whole 1000x1400 sheet, so the crop came out {0,0,1,1} and stuck.
    // MEASURED on one page: {0.088, 0.114, 0.822, 0.748} when it decodes,
    // {0,0,1,1} during a refusal, and {0,0,1,1} still there after the page had
    // healed. `bandPages` cuts every slice of a page from this, so a page that
    // carded once was banded uncropped and at the wrong aspect for the rest of
    // the session — it came back on the glass and stayed wrong.
    if (page.missing) return { x: 0, y: 0, w: 1, h: 1 };
    const small = scratch(CROP_AT, Math.max(1, Math.round(CROP_AT * (page.h / page.w))));
    small.getContext('2d', { willReadFrequently: true })
      .drawImage(page.el, 0, 0, small.width, small.height);
    crops.set(index, contentBox(small));
    return crops.get(index);
  }
  // THE SMALL COPIES, MADE BEFORE ANYBODY ASKS. See THUMB_WIDE.
  //
  // Decoded at a fraction of the size — `readableImageSmall` asks the decoder
  // for a small bitmap rather than decoding the whole photograph and shrinking
  // it — and with a breath between pages, so this never holds up a turn or the
  // measuring pass running beside it. Started once, from the first draw, so a
  // score nobody opens costs nothing.
  const gate = warmGate();
  let warming = null;
  const warm = () => {
    if (warming) return warming;
    warming = (async () => {
      await gate.first();
      for (let i = 0; i < blobs.length; i += 1) {
        if (thumbs.has(i)) continue;
        await gate.ready();
        await breathe();
        const blob = blobs[i];
        if (!blob) continue;
        try {
          const small = await readableImageSmall(blob, THUMB_WIDE);
          if (!small) continue;
          const { w, h } = sizeOfImage(small);
          thumbs.put(i, small, w, h);
          small.close?.();
        } catch { /* a page without a small copy is drawn the slow way */ }
      }
    })();
    return warming;
  };

  return {
    kind: 'images',
    count: blobs.length,
    warm,
    thumbsReady: () => thumbs.count(),
    async aspect(index) {
      const page = await load(index);
      return page.w / page.h;
    },
    cropOf: cropFor,
    async sizeOf(index) {
      if (sizes.has(index)) return sizes.get(index);
      if (known.sizes?.[index]) {
        sizes.set(index, known.sizes[index]);
        return sizes.get(index);
      }
      const page = await load(index);
      // …and the same for the size. The card's 1000x1400 is not the page's
      // size, and remembering it is how a healed page keeps the card's shape.
      if (page.missing) return { w: page.w, h: page.h };
      sizes.set(index, { w: page.w, h: page.h });
      return sizes.get(index);
    },
    measured() { return measuredSoFar(blobs.length, crops, sizes); },
    // Is this page pixels now (no decode needed to draw it)?
    decoded(index) { return ready.has(index); },
    // When it is (or when a decode somebody else asked for gives up), WITHOUT asking for it: the reader's dimmed peeks wait
    // on the look-ahead's decode instead of starting one of their own beside it (review 2026-12-07).
    whenDecoded(index) {
      if (ready.has(index)) return Promise.resolve();
      if (!waits.has(index)) {
        let go;
        const p = new Promise((r) => { go = r; });
        waits.set(index, { p, go });
        // a decode already held in the cache (a page with no photograph resolves at once and is never decoded again) would
        // never settle this wait: the peek above such a page stayed blank until the next turn (second review)
        if (cache.has(index)) cache.get(index).then(() => settle(index), () => settle(index));
      }
      return waits.get(index).p;
    },
    // Decode it (the look-ahead asking, in its own queue), drawing nothing.
    decode(index) { return load(index).then(() => {}); },
    /** Did the last draw put up a card instead of a page, and clear that. */
    drewACard() { const was = drewCard; drewCard = false; return was; },
    /**
     * Did the last draw use the small copy rather than the page, and clear
     * that. The caller owes that page a proper draw — the reader already has
     * somewhere to put it, `rough` and `sharpenSoon`, which is the same debt a
     * page drawn quickly during a fast turn incurs.
     */
    drewAThumb() { const was = drewThumb; drewThumb = false; return was; },
    // For the check that keeps the card off a page that has been read: how many
    // decodes fell back to a spare copy, and how many got as far as the card.
    trouble() { return { ...failures }; },
    // The whole photograph, uncropped — see the note on the PDF side.
    async drawWhole(index, canvas, width, height, { plain = false } = {}) {
      const page = await load(index);
      const dpr = window.devicePixelRatio || 1;
      const fit = Math.min(width / page.w, height / page.h);
      const w = Math.max(1, Math.round(page.w * fit));
      const h = Math.max(1, Math.round(page.h * fit));
      const { context, pixels } = sizeToBand(canvas, w, h, dpr * withinReach(w * dpr, h * dpr));
      context.setTransform(pixels, 0, 0, pixels, 0, 0);
      context.drawImage(page.el, 0, 0, w, h);
      if (!plain) brighten(context, canvas.width, canvas.height);
    },
    draw(index, canvas, width, height, band = null, opts = {}) {
      return this.drawBand(index, canvas, band
        ? { x: 0, y: band.top, w: 1, h: band.bottom - band.top }
        : { x: 0, y: 0, w: 1, h: 1 }, width, height, 1, opts);
    },
    async drawBand(index, canvas, rect, width, height, density = 1,
      { plain = false, instant = false } = {}) {
      // THE SMALL COPY FIRST, WHERE THE PAGE HAS NOT BEEN DECODED YET.
      //
      // A page nobody has turned to has no bitmap, and making one out of a
      // twelve-megapixel photograph is the second of white screen this exists
      // to remove. If there is a small copy, it goes up NOW and the real decode
      // is started behind it; `drewAThumb()` tells the reader it owes this page
      // a proper draw.
      //
      // Drawn WHOLE rather than cropped, deliberately. `cropFor` would have to
      // decode the page to measure it — which is the wait — and a placeholder
      // showing a little more margin for a moment is not worth caching a crop
      // measured off a 460-pixel copy for the sharp draw to inherit.
      gate.drew();
      if (instant && !ready.has(index)) {
        warm();
        const spare = thumbs.get(index);
        if (spare) {
          drewThumb = true;
          load(index).catch(() => {});
          const dpr = window.devicePixelRatio || 1;
          const fit = Math.min(width / spare.w, height / spare.h);
          const w = Math.max(1, Math.round(spare.w * fit));
          const h = Math.max(1, Math.round(spare.h * fit));
          // MADE OF THE COPY'S OWN PIXELS, not of nineteen times as many.
          //
          // This asked `sizeToBand` for a full-resolution canvas — the
          // `density` argument never reaches this branch, it returns before the
          // argument is used — and then brightened all of it. On a 20-page part
          // at 6x throttle that is 2002x2732 = 5.47 MILLION pixels of unshadow
          // (a Float32 grey pass, two box-blur passes, a percentile sample and
          // a per-pixel rescale) spent on a picture whose real content is 460
          // pixels across: 0.28M pixels of information, blown up 4.3x, and then
          // ground over as though it were a photograph.
          //
          // And it sits on the critical path — these ARE the pixels the player
          // is waiting for. MEASURED across eight taps: sixteen full-canvas
          // brightens, eight of them this one; dropping just this one took the
          // riffle from 14643ms to 11262ms and removed eight of the sixteen
          // main-thread stalls.
          //
          // Not dropped, though — an unbrightened copy followed by a brightened
          // sharp page is a visible jump in brightness. The canvas is cut to
          // the copy's own resolution instead, so the brightening costs about a
          // nineteenth and the page still comes up looking like the page.
          const own = Math.min(1, spare.w / Math.max(1, w));
          const { context, pixels } = sizeToBand(canvas, w, h,
            Math.max(own, dpr * withinReach(w * dpr, h * dpr) * ROUGH_ENOUGH));
          context.setTransform(pixels, 0, 0, pixels, 0, 0);
          context.drawImage(spare.el, 0, 0, w, h);
          if (!plain) brighten(context, canvas.width, canvas.height);
          return { thumb: true, card: false };
        }
      }
      const page = await load(index);
      // WHAT WAS DRAWN, said back. A card is a TEMPORARY state — see `load`,
      // where a decode that fails is deliberately not remembered — and the
      // caller is the only one who can put a real page in its place, by asking
      // again. Without this it could not tell a page from a card, so the card
      // stayed up until somebody turned a page or reopened the score: "it'll
      // show the score for about 20 seconds, it'll then say Page 1 could not be
      // read, and I have to go back to the menu and reopen the score."
      if (page.missing) drewCard = true;
      const dpr = window.devicePixelRatio || 1;
      const crop = region(await cropFor(index), rect);
      const sx = crop.x * page.w;
      const sy = crop.y * page.h;
      const sw = crop.w * page.w;
      const sh = crop.h * page.h;
      const scale = Math.min(width / sw, height / sh);
      const w = Math.round(sw * scale);
      const h = Math.round(sh * scale);
      // Same space on the glass, only as many real pixels as the device will
      // actually give — see sizeToBand.
      const { context, pixels } = sizeToBand(canvas, w, h,
        density * dpr * withinReach(w * dpr, h * dpr));
      context.setTransform(pixels, 0, 0, pixels, 0, 0);
      context.drawImage(page.el, sx, sy, sw, sh, 0, 0, w, h);
      // On the pixels that were just drawn — the band, at the size it is being
      // shown — so nothing is held in memory for it and a page that is never
      // looked at is never brightened. See `brighten`.
      if (!plain) brighten(context, canvas.width, canvas.height);
      return { thumb: false, card: !!page.missing };
    },
    destroy({ keepSpares = true } = {}) {
      for (const promise of cache.values()) {
        Promise.resolve(promise).then((page) => page?.el?.close?.()).catch(() => {});
      }
      cache.clear();
      ready.clear();
      for (const w of waits.values()) w.go();
      waits.clear();
      // THE DECODES GO AND THE SMALL COPIES STAY. They are the whole of what a
      // page falls back to, they belong to the score rather than to this
      // instance, and the commonest reason this runs is a re-layout that is
      // about to ask for every one of them again. `dropSpares` is what actually
      // lets them go, on the way out of the score.
      if (!shared || !keepSpares) thumbs.drop();
    },
  };
}

// --- bringing paper in --------------------------------------------------------

// A breath between pages.
//
// Reading a page is a tenth of a second of solid arithmetic, and a run of them
// back to back is a tenth of a second at a time when the screen answers
// nothing — the app looking stuck while it is in fact working. Handing the
// frame back means a tap lands and the page being read from still turns.
//
// A frame AND a timer, whichever comes first, and the timer is the important
// half: a webview that has been put in the background is not painting, so
// requestAnimationFrame there is not "soon", it is NEVER. Waiting on it alone
// stops the pass dead the moment somebody switches apps — which is precisely
// the moment this pass exists to survive.
function breathe() {
  return new Promise((resolve) => {
    let done = false;
    const go = () => { if (!done) { done = true; resolve(); } };
    setTimeout(go, 40);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go);
  });
}

// A yield that only costs a frame when one is due.
//
// The read offers a yield at every stage and between every stave, which is what
// makes the block a tap can land inside small. Handing the frame back at all of
// them is far more waiting than working; handing it back a few times a second
// is enough for a tap to be heard, and every other yield resolves as a
// microtask, which costs nothing measurable.
const SLICE_MS = 40;
function sliced() {
  let last = Date.now();
  return () => {
    const now = Date.now();
    if (now - last < SLICE_MS) return undefined;
    last = now;
    return breathe();
  };
}

// How often the pass stops to write down what it has. Small, because the cost
// of a write is two short arrays and the cost of not having written is the
// whole part read again.
const SAVE_EVERY = 3;

// The first page is written down and shown as soon as it is read, then every SAVE_EVERY pages: with the strip reader a
// page takes seconds (tens on a slow phone), and waiting for the third would leave page 1 'not read yet' for minutes.
export const saveAfterPage = (i, count) => i + 1 < count && (i === 0 || (i + 1) % SAVE_EVERY === 0);

// Reading the shape of every page as it comes in: staves, bars, noteheads. It
// happens once, at import, because it takes a second a page and because the
// answer never changes — the photograph is the photograph.
//
// `onMeasured` is handed what has been read SO FAR, every few pages, and it is
// the difference between a pass that survives being interrupted and one that
// does not. This used to hand back everything at the end and only at the end:
// twenty-six pages of a twenty-seven page part, and then the app was put aside,
// meant nothing was written down at all — and nothing ever ran this again, so
// that part measured itself from scratch on every open for the rest of its life.
// Which is the twenty seconds of black screen this whole thing is about.
// `standAside` is awaited before every page, and is how this pass stays out of
// the way of somebody actually reading. Measuring a part is a second of solid
// arithmetic per page, and until now it took that second whether or not a
// player was tapping to turn a page at the time — so opening a part you had
// just imported and reading from it meant every turn queueing behind a page
// being measured. On a laptop that is invisible. On an iPad it is the
// occasional turn that hangs for a second and then catches up, which is
// exactly what it looked like from the stand.
// --- the reader, off the main thread ------------------------------------------
//
// One worker, made when first needed and kept. Reading a page there costs the
// main thread a render and a bitmap hand-over — a few tens of milliseconds —
// instead of the second or two of arithmetic that used to be the stall behind
// "it takes a while to load before I can tap through the pages". Where a
// worker cannot be had (no OffscreenCanvas, no module workers), the pass falls
// back to reading gently on the main thread as it always did.
let scanWorker = null;
let scanWorkerBroken = false;
let scanTicket = 0;
const scanWaiting = new Map();

function readerWorker() {
  if (scanWorkerBroken) return null;
  if (scanWorker) return scanWorker;
  try {
    if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function'
      || typeof createImageBitmap !== 'function') throw new Error('no worker here');
    scanWorker = new Worker(new URL('../analysis/scan-worker.js', import.meta.url), { type: 'module' });
    scanWorker.onmessage = (e) => {
      const { id, found, error } = e.data ?? {};
      const waiting = scanWaiting.get(id);
      if (!waiting) return;
      scanWaiting.delete(id);
      if (error) waiting.reject(new Error(error));
      else waiting.resolve(found);
    };
    scanWorker.onerror = (err) => {
      // The worker itself failed to load or run: every page waiting on it is
      // handed back to the main thread, and nothing asks it again.
      scanWorkerBroken = true;
      for (const waiting of scanWaiting.values()) waiting.reject(new Error(String(err?.message ?? 'worker failed')));
      scanWaiting.clear();
      scanWorker?.terminate?.();
      scanWorker = null;
    };
    return scanWorker;
  } catch {
    scanWorkerBroken = true;
    return null;
  }
}

/**
 * Read one drawn page, in the worker where there is one and gently here where
 * there is not. `sheet` is a canvas holding the page at reading size.
 */
async function readSheet(sheet, readPageGently) {
  const worker = readerWorker();
  if (worker) {
    try {
      const bitmap = await createImageBitmap(sheet);
      const id = ++scanTicket;
      const found = await new Promise((resolve, reject) => {
        scanWaiting.set(id, { resolve, reject });
        worker.postMessage({ id, bitmap, width: sheet.width, height: sheet.height }, [bitmap]);
      });
      return found;
    } catch {
      if (scanWorkerBroken) { /* fall through to the main thread */ } else throw new Error('page could not be read');
    }
  }
  return readPageGently(sheet, sheet.width, sheet.height, { pause: sliced() });
}

export async function readPages(
  payload, onProgress = null, onMeasured = null, standAside = null,
) {
  const pages = await openPaper(payload);
  const { readPageGently } = await import('../analysis/scan-read.js');
  const strips = loadReader() === 'shapes' ? null : await import('./strip-reader.js').catch(() => null);
  const stripsFrom = strips?.stripsWanted() ?? null;
  const layout = [];
  // Measured here because this is the one pass that already looks at every
  // page. Doing it here means the reader never has to, and opening a long part
  // stops costing a render per page before anything appears.
  const crops = [];
  const sizes = [];
  // One canvas for the whole pass, emptied after every page.
  //
  // A page big enough to read a staff space off is fourteen megabytes, and this
  // used to make a new one for each of them and leave the old one to the
  // collector. Twenty-seven pages is then twenty-seven fourteen-megabyte
  // canvases whose moment of being freed is somebody else's decision — and on
  // an iPad, what happens while that decision is pending is that the pages the
  // reader is SHOWING get emptied to make room. Zero by zero is how a canvas
  // hands its pixels back at a moment of our choosing rather than at one of the
  // collector's.
  const sheet = scratch(8, 8);
  const release = () => { sheet.width = 0; sheet.height = 0; };
  for (let i = 0; i < pages.count; i++) {
    onProgress?.(i, pages.count);
    let found = null;
    try {
      // Big enough to read a staff space, and no bigger. draw() works in device
      // pixels, so the request is divided by them — on a phone at 3× this would
      // otherwise build a 4200px canvas per page to look at 1400px of it.
      const dpr = window.devicePixelRatio || 1;
      // The DRAW is inside the try as well, and that is the point of this.
      // A page that will not render threw straight out of the loop, so the
      // narration stopped on "reading the pages… 1 of 21" and stayed there —
      // the score was already saved and openable, and the only thing broken
      // was the sentence on the screen.
      // PLAIN, because this is the reader's copy. The bright page is for the
      // eye; taking the paper up takes the faintest staff lines with it. See
      // `brighten` above.
      await pages.draw(i, sheet, 1400 / dpr, 6000 / dpr, null, { plain: true });
      // Again here, between the two expensive halves of a page. Drawing it and
      // reading it are each about half a second on a tablet, and standing
      // aside only between whole pages meant a turn could still be a full page
      // behind. This halves the longest a tap can wait.
      if (standAside) await standAside();
      // AND IT STOPS BETWEEN STAVES — see `readPageGently`.
      //
      // Reading a page is 2371ms of solid arithmetic at 6x throttle on a dense
      // page, and 1864ms of that is one loop: findBars and findHeads, once per
      // stave. A turn arriving inside it waits the whole page out.
      //
      // TRIED FIRST AND TAKEN OUT: an await between the two reads `readPage`
      // makes, which is the one place a pause could go without touching the
      // read itself. MEASURED, three runs each way on 20 pages: cold means
      // 1553/1362/2371 with it against 1535/2669/1637 without. Entirely inside
      // the spread, because the stall is INSIDE one read, not between two.
      //
      // `breathe` and not `standAside`: between pages the pass already stands
      // aside properly and waits for the reader to be idle; between staves the
      // job is only to let a pending tap be dispatched, and parking for seconds
      // at every stave would take an age to finish a long part.
      //
      // AND NOT AT EVERY YIELD EITHER. `breathe` is a frame — sixteen
      // milliseconds at best — and the read offers about twenty yields per pass,
      // twice a page. Paid at every one of them the pass is mostly waiting.
      // A tap only needs the thread back a few times a second, so the frame is
      // paid at most that often and the rest of the yields cost a microtask,
      // which is nothing.
      //
      // WHAT IT COSTS, said plainly: on a twenty-page part being riffled
      // through, the pass reads 15 pages where it used to read 20 in the same
      // stretch, because it now gives way to every turn. That is the right way
      // round — the pages are read in the background and the turn is the thing
      // somebody is waiting for — and the pass still finishes; `watchLayouts`
      // refreshes the reader when it does.
      found = await readSheet(sheet, readPageGently);
      // …AND AGAIN, BIGGER, WHERE THE MUSIC IS SMALL.
      //
      // 1400 across is enough for a page with four or five systems on it and
      // nothing like enough for a page with ten. On a cello method book it puts
      // the staff space at four pixels, and at four pixels the reader calls 18
      // staves of a bass-clef part TREBLE — every note a sixth and an octave
      // out, so a player who plays the page exactly is told none of their notes
      // matched it. `readPage` will take a second, larger look by itself, but
      // only if it is HANDED more pixels than it used; this is where they come
      // from. MEASURED, node tools/pdf-open-check.mjs on that book — see the
      // note above WORK_MOST in scan-read.js.
      //
      // Only for the pages that need it, because a re-render is the most
      // expensive thing in this loop and most pages do not.
      const smallSpace = (found?.space ?? 0) * sheet.height;
      if (found && smallSpace > 0 && smallSpace < 9) {
        if (standAside) await standAside();
        await pages.draw(i, sheet, 2400 / dpr, 9000 / dpr, null, { plain: true });
        if (standAside) await standAside();
        const closer = await readSheet(sheet, readPageGently);
        const heads = (read) => (read?.staves ?? [])
          .reduce((n, st) => n + (st.heads?.length ?? 0), 0);
        if (closer && heads(closer) >= heads(found)) found = closer;
      }
      // THE STRIP READER, only where it has been asked for (analysis/reader-option.js; default off, and then nothing
      // below is even downloaded). It names the heads just found, and adds staves this reader lost. See
      // docs/strip-reader.md.
      if (stripsFrom) {
        if (standAside) await standAside();
        await pages.draw(i, sheet, strips.STRIP_WIDE / dpr, 9000 / dpr, null, { plain: true });
        found = await strips.nameStrips(found, sheet, stripsFrom);
      }
    } catch {
      found = null;   // an unreadable page is not a reason to lose the score
    }
    release();
    layout.push(found);
    try {
      crops.push(await pages.cropOf(i));
      sizes.push(await pages.sizeOf(i));
    } catch {
      crops.push(null);
      sizes.push(null);
    }
    // Written down as it goes, not at the end. A pass that gets three pages in
    // and is then interrupted has still made the next open three pages faster.
    if (saveAfterPage(i, pages.count)) {
      // Never fatal: the reading is worth finishing whether or not the disk
      // took this instalment of it.
      await Promise.resolve(onMeasured?.({ layout, crops, sizes })).catch(() => {});
    }
    await breathe();
    // The page in front of the player comes first, always. This pass has
    // nothing to do that will not keep.
    if (standAside) await standAside();
  }
  release();
  strips?.releaseStrips?.(); // the strip reader's workers (and their WASM heaps) go back with the import
  pages.destroy?.();
  // Three arrays, one per page, rather than properties hung off the layout: an
  // array with things attached to it loses them the moment it is stored, and
  // storing them is the entire point. A null in crops or sizes means that page
  // was not measured, and the reader works that one out for itself.
  return { layout, crops, sizes };
}

export function isPdf(file) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name ?? '');
}

export function isImage(file) {
  return file.type?.startsWith('image/') || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(file.name ?? '');
}

// What the FILE says it is, rather than what the phone called it.
//
// A file arriving from an iPad — out of Files, out of another app's share
// sheet, out of iCloud Drive — regularly has an empty type and a name with no
// extension on it, and then a PDF looks like neither a PDF nor a picture and is
// refused as "not pages of music". Every PDF ever written begins %PDF, so ask
// the bytes.
export async function sniffPdf(file) {
  try {
    // Not just the first four bytes: a PDF is allowed a little rubbish in front
    // of its header, and files that have been through a few apps often have it.
    const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
    return String.fromCharCode(...head).includes('%PDF-');
  } catch {
    return false;
  }
}

// The same question for a picture: the four magic numbers that cover
// everything a camera or a scanner produces.
export async function sniffImage(file) {
  try {
    const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const is = (...bytes) => bytes.every((b, i) => head[i] === b);
    if (is(0xff, 0xd8, 0xff)) return true;                                  // JPEG
    if (is(0x89, 0x50, 0x4e, 0x47)) return true;                            // PNG
    if (is(0x47, 0x49, 0x46, 0x38)) return true;                            // GIF
    const tag = String.fromCharCode(...head.slice(4, 12));
    return tag.startsWith('ftyp') || String.fromCharCode(...head.slice(0, 4)) === 'RIFF';
  } catch {
    return false;
  }
}

// A name a player would recognise: the file's, without the extension, without
// the phone's timestamp soup.
export function nameFromFile(file) {
  const raw = String(file.name ?? '').replace(/\.[a-z0-9]+$/i, '').trim();
  if (!raw || /^(img|image|photo|scan|document)[-_ ]?\d*$/i.test(raw)) return 'Scanned score';
  return raw.slice(0, 80);
}

// How many pages a PDF has, without keeping the document open — the shelf wants
// the number the moment it is imported.
//
// It is also where a locked part is unlocked. A publisher's PDF asks for a
// password, and asking for it is the answer: the part opens, the password is
// kept beside it, and every later open is silent. Refusing the file, which is
// what happened before, is the one answer that helps nobody.
export async function pdfPageCount(data, { askPassword = null } = {}) {
  const lib = await loadPdfLib();
  let password = null;
  for (let attempt = 0; ; attempt++) {
    try {
      const doc = await lib.getDocument({
        data: new Uint8Array(data.slice(0)),
        ...pdfAssets(),
        ...(password ? { password } : {}),
      }).promise;
      const count = doc.numPages;
      doc.destroy?.();
      return { count, password };
    } catch (err) {
      if (!needsPassword(err) || !askPassword || attempt >= 3) throw err;
      password = await askPassword(err.code === 2);
      if (!password) throw err;
    }
  }
}
