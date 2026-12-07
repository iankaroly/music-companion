// The strip reader, off the main thread: staff finder, straightening and the line reader, on onnxruntime-web's plain
// WebAssembly build with one thread.
//
// WHAT IT DOES NOT NEED, on purpose, because iOS 15 has none of it: WebGPU, SharedArrayBuffer, OffscreenCanvas,
// WASM threads, WASM SIMD (16.4). The page arrives as grey bytes, not as a bitmap. The runtime is version 1.18.0, the
// last that ships a build without SIMD: it picks ort-wasm-simd.wasm where the browser can and ort-wasm.wasm where not.
//
// The runtime is fetched and imported from a blob because it lives in public/ with the models (it is not a package of
// this app), and Vite will not let source code import from there.
import { HEIGHT, WIDTH, LONG, SIDE, PX, STEP_PX, marksOf, finderPicture, traceStaves, refine, straighten, appStaff, openingStroke, signatureMarks, squeezeOf, staffPath } from './strip-image.js';
import { decode, opening } from './strip-tokens.js';
import { staffOfLine } from './strip-merge.js';

// TWO KINDS OF WORKER, so that the memory each needs can be given back (the WASM heap never shrinks, a terminated worker
// returns all of it): the staff FINDER ('find', about 0.35 GB at its input size, put down as soon as a page's staves are
// found) and the line READER ('read', about 0.13 GB, put down when the import is done). ui/strip-reader.js starts them.
let ready = null;

async function load(base, kind, say) {
  if (!ready) {
    ready = (async () => {
      const get = async (name) => {
        const r = await fetch(base + name);
        // a dev server answers a missing file with its own page
        if (!r.ok || /text\/html/.test(r.headers.get('content-type') ?? '')) throw new Error(`no ${name}`);
        say();
        return r;
      };
      const code = await (await get('ort.wasm.min.js')).text();
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const ort = await import(/* @vite-ignore */ url);
      URL.revokeObjectURL(url);
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = base;
      const model = async (name) => ort.InferenceSession.create(new Uint8Array(await (await get(name)).arrayBuffer()), { executionProviders: ['wasm'] });
      if (kind === 'find') return { ort, finder: await model('finder.onnx') };
      const vocabulary = await (await get('vocabulary.json')).json();
      return { ort, tokens: ['<blank>', '<unknown>', ...[...vocabulary].filter((t) => t !== '<blank>' && t !== '<unknown>')], reader: await model('reader.onnx') };
    })();
    ready.catch(() => { ready = null; });
  }
  return ready;
}

// anything that goes wrong getting the runtime and the models is "no model": the page's reader falls back to the app's own
const loadOrNoModel = (base, kind, say) => load(base, kind, say)
  .catch((err) => { throw new Error(/^no |fetch|network|memory|alloc/i.test(String(err?.message)) ? String(err.message) : `no model (${err?.message ?? err})`); });

// `say` tells the page that this is still working (ui/strip-reader.js gives up on silence)
async function findStaves({ base, photo }, say) {
  const t = performance.now();
  const kit = await loadOrNoModel(base, 'find', say);
  say();
  const found = [];
  const { input, scale } = finderPicture(photo);
  const tensor = (data, rows) => new kit.ort.Tensor('float32', data, [1, 1, rows, SIDE]);
  const marks = await marksOf(
    input,
    async (rows, from, to) => (await kit.finder.run({ picture: tensor(rows, to - from) })).out.data,
    async () => (await kit.finder.run({ picture: tensor(input, LONG) })).out.data, // a finder with a fixed height: the whole picture
  );
  for (const lines of traceStaves(marks, scale)) found.push({ lines: refine(photo, lines), source: 'finder' });
  return { found, ms: performance.now() - t };
}

async function readLines({ base, photo, page, found: fromFinder, staves: mode }, say) {
  const t0 = performance.now();
  const kit = await loadOrNoModel(base, 'read', say);
  say();
  const found = [...(fromFinder ?? [])];
  if (mode !== 'finder') {
    const taken = new Set(found.map((f) => staffOfLine(page, f.lines, photo.w, photo.h)));
    (page?.staves ?? []).forEach((staff, i) => {
      if (!taken.has(i)) found.push({ lines: refine(photo, appStaff(photo, staff, page.strips)), source: 'app', app: i });
    });
  }
  const lines = [];
  for (const f of found) {
    const { data } = straighten(photo, f.lines);
    const x = new Float32Array(HEIGHT * WIDTH);
    for (let i = 0; i < x.length; i++) x[i] = data[i] / 127.5 - 1;
    const out = await kit.reader.run({ picture: new kit.ort.Tensor('float32', x, [1, 1, HEIGHT, WIDTH]) });
    const [, steps, classes] = out.out.dims;
    const d = decode(out.out.data, steps, classes);
    const tokens = d.tokens.map((n) => kit.tokens[n]);
    const squeeze = squeezeOf(staffPath(f.lines).along);
    lines.push({ ...f, tokens, sure: d.sure, at: d.at, stroke: openingStroke(data, squeeze), sig: signatureOf(data, squeeze, tokens, d.at) });
    say();
  }
  return { lines, ms: performance.now() - t0 };
}

// THE KEY SIGNATURE'S MARKS at a line's opening (signatureMarks), for strip-merge.js to ask which clef they stand under:
// the pieces from the picture's left end to a space past the token after the key, and where the reader put the clef, the
// key and that token, in staff spaces from the picture's left end. Null where the line opens with no signature.
function signatureOf(data, squeeze, tokens, at) {
  // only the 'cut' clef/key choice reads it: whatever goes wrong here must not cost a line its reading
  try { return signatureAt(data, squeeze, tokens, at); } catch { return null; }
}

function signatureAt(data, squeeze, tokens, at) {
  const { key } = opening(tokens);
  if (!key || key === 'key-0') return null;
  const k = tokens.indexOf(key);
  const col = (i) => (at[i] + 0.5) * STEP_PX;
  const space = (c) => Math.round((c / squeeze / PX) * 100) / 100;
  const end = k + 1 < tokens.length ? col(k + 1) : col(k) + 4 * PX * squeeze;
  const clef = tokens.slice(0, k).findIndex((t) => t.startsWith('clef-'));
  return { pieces: signatureMarks(data, squeeze, 0, end + PX * squeeze), clef: clef >= 0 ? space(col(clef)) : null, key: space(col(k)), next: k + 1 < tokens.length ? space(col(k + 1)) : null };
}

self.onmessage = async (e) => {
  const { id, stage, ...job } = e.data;
  try {
    const say = () => self.postMessage({ id, busy: true });
    self.postMessage({ id, ...(await (stage === 'find' ? findStaves(job, say) : readLines(job, say))) });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
