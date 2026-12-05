// THE ONE COPY STEP of the strip reader (docs/strip-reader.md): the model and the WASM runtime into public/strip-reader/,
// from where `vite` serves them and `vite build` puts them in dist/. Nothing here is committed. Without this step the
// option does nothing and the app reads as it always did.
//
//   node tools/strip-reader-assets.mjs                 from ~/data/omr-scout, int8 reader
//   node tools/strip-reader-assets.mjs --fp32          the full-precision reader (25.2 MB instead of 14.8)
//   node tools/strip-reader-assets.mjs --weights W     W = full | fp16 | int8: which stored weights (see WEIGHTS below)
//   node tools/strip-reader-assets.mjs --simd-only     leaves out the build for iOS 15.0 to 16.3 (9.8 MB)
//   node tools/strip-reader-assets.mjs --no-finder     for 'strips:app', which uses the app's own staves (6.3 MB)
//   node tools/strip-reader-assets.mjs --from <dir>    another copy of the folder
//   node tools/strip-reader-assets.mjs --into <dir>    another target folder (tests)
import { cpSync, existsSync, mkdirSync, rmSync, statSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const from = has('from') ? argv[argv.indexOf('--from') + 1] : join(homedir(), 'data/omr-scout');
// The models come from tools/strip-reader-models.py (python3, onnx): the finder with a free height, which the app runs in bands
// of rows (a third of the memory, same marks), and smaller stored weights. The files are checked here so that a missing
// step is said, not silently replaced by the heavy static finder.
export const DEFAULT_WEIGHTS = 'int8'; // right note within 0.3 of the full weights on every page kind (wave4/strip-reader/REPORT.md); the two models 8.3 MB instead of 21.1
const WEIGHTS = {
  full: { finder: 'finder_dyn.onnx', reader: 'reader_int8.onnx' },
  fp16: { finder: 'finder_dyn_h.onnx', reader: 'reader_int8_h.onnx' },
  int8: { finder: 'finder_dyn_q8.onnx', reader: 'reader_int8_q8.onnx' },
};
const weights = has('weights') ? argv[argv.indexOf('--weights') + 1] : DEFAULT_WEIGHTS;
const into = has('into') ? argv[argv.indexOf('--into') + 1] : join(dirname(fileURLToPath(import.meta.url)), '../public/strip-reader');
const ort = join(from, 'dl/ortweb118/package/dist'); // npm onnxruntime-web 1.18.0, unpacked
if (!WEIGHTS[weights]) throw new Error(`--weights ${weights}: one of ${Object.keys(WEIGHTS).join(', ')}`);
const model = (name) => {
  const f = join(from, 'out', name);
  if (!existsSync(f)) throw new Error(`${f} is missing: run  python3 tools/strip-reader-models.py --from ${from}`);
  return f;
};
// everything that can be wrong is checked before the folder is touched
const readerFile = has('fp32') ? join(from, 'out/reader.onnx') : model(WEIGHTS[weights].reader);
if (has('fp32') && !existsSync(readerFile)) throw new Error(`${readerFile} is missing`);
const finderFile = has('no-finder') ? null : model(WEIGHTS[weights].finder);
rmSync(into, { recursive: true, force: true });
mkdirSync(into, { recursive: true });
const copy = (a, b) => cpSync(a, join(into, b));
copy(readerFile, 'reader.onnx');
if (finderFile) copy(finderFile, 'finder.onnx');
copy(join(from, 'dl/sms-weights/vocabulary.json'), 'vocabulary.json');
copy(join(ort, 'esm/ort.wasm.min.js'), 'ort.wasm.min.js');
copy(join(ort, 'ort-wasm-simd.wasm'), 'ort-wasm-simd.wasm');
if (!has('simd-only')) copy(join(ort, 'ort-wasm.wasm'), 'ort-wasm.wasm');
// The npm package of 1.18.0 holds no licence file. These two are the ones in the PyPI wheel of the SAME release (1.18.0,
// built from the same sources); the notices cover what is linked into the WASM (protobuf, Eigen, abseil, emscripten …).
const lic = (f) => readFileSync(join(from, 'lic', `onnxruntime-pypi-1.18.0.${f}`), 'utf8');
writeFileSync(join(into, 'LICENSES.txt'), [
  'Sheet Music Scanner (model and weights) — https://huggingface.co/gregology/sheet-music-scanner',
  readFileSync(join(from, 'dl/sms-model/LICENSE'), 'utf8'),
  'ONNX Runtime Web 1.18.0 (third-party notices: THIRD-PARTY-NOTICES.txt)',
  lic('LICENSE'),
].join('\n\n'));
writeFileSync(join(into, 'THIRD-PARTY-NOTICES.txt'), lic('ThirdPartyNotices.txt'));
let sum = 0;
for (const f of readdirSync(into).sort()) { const b = statSync(join(into, f)).size; sum += b; console.log(`${(b / 1e6).toFixed(2).padStart(7)} MB  ${f}`); }
console.log(`${(sum / 1e6).toFixed(2).padStart(7)} MB  altogether`);
