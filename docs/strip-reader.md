# The strip reader (the default page reader)

Sheet Music Scanner v1.0 reads each staff line of a page and names the notes; the app's own finder keeps placing them.
One-staff parts only. It names; it does not place: positions come from the app's noteheads, and a head the reader has no
partner for stays unnamed. It is the default page reader (`DEFAULT_READER` in `reader-option.js`, reasons in the comment
there); a stored `shapes` keeps the app's own reader.

## Fallback to the app's own reader

The page stays exactly as the app read it, and the strip reader is not asked again, when: a model file is missing (a
build without `tools/strip-reader-assets.mjs`), a fetch fails (first open offline: asked again after 5 minutes), the
worker cannot start or says nothing for 120 s, the WASM runs out of memory, or `navigator.deviceMemory` is 2 GB or less
(Chrome and Android only; iOS does not say). Once the files have been fetched the service worker keeps them, so later
offline opens use them. `stripsState()` in `src/ui/strip-reader.js` says which. Tested in `tests/strip-reader.test.js`.

## Switching it

1. `node tools/strip-reader-assets.mjs` copies the model and the runtime from `~/data/omr-scout` into `public/strip-reader/`
   (not committed). Without the files the app falls back as above.
2. In the app's console: `localStorage.setItem('page-reader', 'shapes')` turns it off. Values: `shapes`, `strips` (the model's
   staff finder, then any staff it missed from the app's), `strips:app` (the app's staves only, no finder), `strips:finder`.

3. How each line's clef and key are settled: `localStorage.setItem('clef-key-reading', 'old')` goes back to the way before
   wave 6. `agree` (the default)
   keeps the key of a line cut through its clef, makes the clef and key agree across each line break, takes one mark read
   twice as one, borrows a clef only from a mark read surely, leaves a page whose openings were all refused unnamed (not
   handed to the app's reader), and does not name a line whose key signature it was not sure of. `src/analysis/clefkey-option.js`,
   `CLEFKEYS` in `strip-merge.js`; measured on the clef/key bench (`~/data/sync-bench/wave6/clefkey/REPORT.md`).

Pieces: `src/analysis/reader-option.js` (the option), `src/ui/strip-reader.js` (the worker's handle), `strip-worker.js`
(model in plain WASM, one thread), `strip-image.js` (straighten, staves), `strip-tokens.js` (tokens to notes, missing clefs
carried from neighbour lines), `strip-merge.js` (pairing with the app's heads). Benches: `tools/strip-bench.mjs`, `npm run
sync:e2e -- --reader strips`.

## What ships, in MB (int8 stored weights, the default of tools/strip-reader-assets.mjs)

| file | MB |
|---|---|
| staff finder (free height, int8 weights) | 1.66 |
| line reader (int8) | 6.61 |
| WASM with SIMD | 10.60 |
| WASM without SIMD | 9.76 |
| runtime JS and vocabulary | 0.16 |
| licences and third-party notices | 0.34 |
| **total** | **29.12** (19.4 without the plain WASM build); a browser fetches 19.0 MB (one WASM) |

`python3 tools/strip-reader-models.py` makes the finder with a free height and the smaller weights first (needs `pip install onnx numpy`).
Against the full weights (21.1 MB of models) right note moved by at most 0.3 on the four design page kinds
(wave4/strip-reader/REPORT.md). `strips:app` (no finder) loses 44 to 75 right-note points: the finder stays.

## Memory

Measured as the renderer's dirty footprint (what a phone counts), real workers, a 2-page PDF: the strip reader adds about
+0.19 GB over the app's own reader at its peak (first and second import alike), and the footprint after the import is
below the app's own. How: the staff finder runs in bands of 128 rows with 96 rows of context (bit-for-bit the same marks),
the finder and the line reader are separate workers, and each is terminated as soon as it is done, so only one is alive
at a time. Cost: two model loads per page and about 2.5 times the finder's arithmetic.

## iOS 15

onnxruntime-web 1.18.0, not a newer one: 1.23 (checked) ships only SIMD builds, and Safari got SIMD in 16.4. 1.18's
`ort-wasm.wasm` needs neither SIMD, threads, bulk memory nor SharedArrayBuffer and uses only sign-extension operators
(Safari 14.1). The runtime picks the SIMD build where the engine has it. Checked: a headless WebKit 27 with the SIMD
build, and the plain build with SIMD forced off. NOT checked: iOS 15 itself, any iPhone, Capacitor's web view, module
workers and blob imports on Safari 15. The rest of the app may not run there either (Vite's default build target is
about Safari 16.4 and pdf.js needs newer features), which is a question older than this reader.

The WASM heap reaches about 450 MB while the staff finder runs (about 60 MB with the line reader alone), so a small phone
may refuse. The worker is put down 15 s after the last page, and one that says nothing for 120 s is given up for the
session (SILENT_MS in `strip-reader.js`, not measured on a phone): the page then stays as the app read it.

## Where the reader's mark sits

The network marks a note a little before its head's middle: about 0.42 staff spaces (X_BIAS in `strip-merge.js`, measured on
four of the author's photographs), and each line's own median error is then taken off before the second pairing. A chord's
notes are marked one after another around the chord, so they stand at their mean and nothing is taken off; pairing them from
the first mark put a wide chord out of reach of its heads and left each head standing twice (a note split in two).
The chord mean and the leftover join (SAME_X, SAME_STEP) were looked at on the third cello suite's chords, and the whole
design split of `sync:e2e` is that suite (bwv1009, recordings 2217-2222), so the e2e gains of that change (strict pitch
97.4 to 98.8, phantoms 663 to 591, the sarabande back from 55.0 to 68.2) are IN-SAMPLE; no chord-heavy page outside it
was checked.

## What breaks

- Bent and slanted photographs whose left edge the app's straightening cuts off lose their clefs. A line that starts at
  the edge takes its neighbours' clef (CUT in `strip-merge.js`), and is unnamed where nothing says. Against the same pages
  before that rule, right names fell on real curve (31.2 to 26.7%) and real curve-shadow (76.8 to 68.1%) while wrong names
  fell far more (real curve 63.8 to 0.2%). Reading the unstraightened photograph does not lose them; the straightening does.
- A page cropped tight on the left starts at the edge with its clefs whole. `openingsHold` believes them where every line
  at the edge has a clef read surely and opens in a clef and key the line above opened in or ended in (a change is
  announced at the end of the line before). No measure of the picture is used. CUT is the first column the staff finder's
  marks are looked up in. Checked, after the rule was
  fixed, on 40 pages of another engraver it was not chosen on: cropped at or within a space of the staff's start, 98.9 to
  99.2% of the names the uncropped page gets (2.5% before this rule, when they were wiped); the same 40 bowed sideways as
  photographs (synthetic), so the straightening cuts lines, 99.04% right, 0.12% wrong (78.7 and 20.2 with every opening believed).
- Not believed, so left to the neighbours or to the app's own reading: one line alone at the edge of a page; a page where
  one line at the edge has no clef, or an unannounced change; a page whose lines at the edge all open in a TENOR clef
  with no whole line further in to say so and no tenor clef's bar to see at the opening of more than half of them (the
  worker measures the tallest upright stroke at each line's opening, `openingStroke` in `strip-image.js`: a tenor clef's
  bars run from the second line to a space above the top line, and nothing else there does); a page whose accidentals do not fit the clef and key its edge lines read (at
  least two that change nothing and that nothing earlier on the page explains, and at least half as many as those that
  do change a note: `accidentalsFit` in `strip-tokens.js`). A scrap further in, shorter than a tenth of the page's
  longest line (a line of words the finder traced as a staff), is no witness either way.
- PAGES CUT EVENLY THROUGH THEIR CLEFS (synthetic crops; no real photograph in the bench is cut like this) are where the
  reader names wrong: it reads the remains surely and alike on every line. Before the two rules above, on 88 survey pages
  cut 1.5 to 4.5 spaces in by steps of 0.3, wrong names rose from 5.5% at 1.5 spaces to a peak of 33.1% at 2.4 and 29.4%
  at 2.7 (on the reviewer's 24 pages 45.2% and 48.9%), then fell to about 10% at 4.5. Treble clefs read right to 2.1
  spaces and then as TENOR (the treble clef's remains or the key signature taken for a C clef); alto and bass clefs read
  as each other from 1.8. With the rules, wrong names the strip reader makes itself (not counting pages it gives back as
  the app read them), on 75 pages of three sets the rules were NOT chosen on (24 survey pages nobody used before, the
  reviewer's 24, which had been looked at under the old code before the rules were set, 27 LilyPond pages): at 2.7 spaces 0.1 / 5.3 / 3.9% (were 22.6 / 33.0 / 9.8), at 2.4 0.1 / 9.9 / 7.4
  (0.1 / 26.1 / 14.2), at 1.8 4.8 / 7.9 / 13.3 (14.1 / 15.4 / 27.7). Uncut and tight pages (A, B0, B2) and pages cut half
  a space or a space in: no name changes. What is left is alto read as bass and bass as alto between 1.8 and 2.7 spaces
  where the page prints too few accidentals to say. The page's total wrong names at those depths are now about the app's
  own reading of the same page, which is what the app shows there with this option off (at 2.7: 22.2 / 26.3 / 31.1%
  against the app's 22.1 / 21.0 / 27.2). These figures are against each page's own uncut reading; against the real
  notes of the MusicXML the 24 fresh pages at 2.7 spaces go from 27.6 to 18.6% wrong (the app alone 18.5).
- PARTS REALLY IN TENOR CLEF (cello, bassoon, trombone) cropped tight read right and are believed: on 29 tenor pages
  (LilyPond at five sizes, verovio in five fonts) cropped at the staff's start or half a space in, every page holds and
  no name changes. Cut a space in, 25 of 29 hold. Cut 1.5 spaces in or more, the clef's bars are gone, the page cannot
  be told from a treble page cut through its clef, and it is given back as the app read it: between 1.5 and 3 spaces,
  right names (against the real notes) fall from 9-73% to 0-23%, and wrong names rise by up to 13 points, to the app's
  own. The tenor rule costs these pages; the cut treble and bass pages, far more common, are what it is for.
  Full tables: `~/data/sync-bench/wave3/reader/REPORT.md`.
- A page on which no line keeps a clef comes back exactly as the app read it.
- `strips:app`: the app's staves often start to the right of the clef, so the reader guesses a clef.
- Two-staff (piano) parts are not supported; a page that does not read as music is left as the app read it.

## Licences, from the licence files

- Sheet Music Scanner v1.0 (model and weights), "Copyright (c) 2026 Greg Clarke", MIT, full text below. The card: "MIT, for the
  weights and the code." Its training pages come from PDMX (CC BY 4.0) and the OpenScore Lieder Corpus (CC0).
- onnxruntime-web 1.18.0 (npm), MIT: "MIT License / Copyright (c) Microsoft Corporation / Permission is hereby granted, free of
  charge, to any person obtaining a copy …" (the same MIT text as below), quoted from the LICENSE in the PyPI wheel of the same
  release, onnxruntime 1.18.0, because the npm package holds no licence file (its package.json says `"license": "MIT"`, its
  `ort.wasm.min.js` "Licensed under the MIT License"). What is linked into the WASM is covered by that wheel's
  ThirdPartyNotices.txt, shipped as THIRD-PARTY-NOTICES.txt (it names among others protobuf, Eigen under MPL 2.0, abseil
  under Apache 2.0, emscripten and XNNPACK). Nobody has checked with a lawyer, and the notices are the native build's.
- A third-party model: if its licence changes or a training source is found to be non-commercial, it goes.

```
MIT License

Copyright (c) 2026 Greg Clarke

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
