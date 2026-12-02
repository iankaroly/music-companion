# The strip reader (an option, off)

Sheet Music Scanner v1.0 reads each staff line of a page and names the notes; the app's own finder keeps placing them.
One-staff parts only. It names; it does not place: positions come from the app's noteheads, and a head the reader has no
partner for stays unnamed. Off unless asked for, and then nothing of it is downloaded.

## Switching it on

1. `node tools/strip-reader-assets.mjs` copies the model and the runtime from `~/data/omr-scout` into `public/strip-reader/`
   (not committed). Without the files the option does nothing.
2. In the app's console: `localStorage.setItem('page-reader', 'strips')`, then read the page again. Values: `shapes` (the
   app's reader, the default), `strips` (the model's staff finder, then any staff it missed from the app's), `strips:app`
   (the app's staves only, no finder), `strips:finder`.

Pieces: `src/analysis/reader-option.js` (the option), `src/ui/strip-reader.js` (the worker's handle), `strip-worker.js`
(model in plain WASM, one thread), `strip-image.js` (straighten, staves), `strip-tokens.js` (tokens to notes, missing clefs
carried from neighbour lines), `strip-merge.js` (pairing with the app's heads). Benches: `tools/strip-bench.mjs`, `npm run
sync:e2e -- --reader strips`.

## What ships, in MB (int8 reader)

| file | MB |
|---|---|
| staff finder | 6.32 |
| line reader, int8 | 14.79 |
| WASM with SIMD | 10.60 |
| WASM without SIMD | 9.76 |
| runtime JS and vocabulary | 0.16 |
| licences and third-party notices | 0.34 |
| **total** | **41.97** (32.2 without the plain WASM build) |

Compressed for download the two models do not shrink (gzip 13.1 + 5.8 MB) and each WASM is about 2.7 MB gzipped; an installed app pays
the full size. `strips:app` without the finder is 35.3 MB but reads much worse (below).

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
  one line at the edge has no clef, or an unannounced change; a page the model itself misread surely on EVERY line (cut
  evenly through the clefs, 2 or 4 spaces in): its openings can be believed and the names are then wrong (synthetic, about
  30% of the names on such pages at 2 spaces, 10% at 4; the app's own reader gives 18% and 5% wrong there).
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
