// The strip reader, off the main thread: staff finder, straightening and the line reader, on onnxruntime-web's plain
// WebAssembly build with one thread.
//
// WHAT IT DOES NOT NEED, on purpose, because iOS 15 has none of it: WebGPU, SharedArrayBuffer, OffscreenCanvas,
// WASM threads, WASM SIMD (16.4). The page arrives as grey bytes, not as a bitmap. The runtime is version 1.18.0, the
// last that ships a build without SIMD: it picks ort-wasm-simd.wasm where the browser can and ort-wasm.wasm where not.
//
// The runtime is fetched and imported from a blob because it lives in public/ with the models (it is not a package of
// this app), and Vite will not let source code import from there.
import { HEIGHT, WIDTH, LONG, SIDE, inBands, finderPicture, traceStaves, refine, straighten, appStaff, openingStroke, squeezeOf, staffPath } from './strip-image.js';
import { decode } from './strip-tokens.js';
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
  let marks;
  try {
    marks = await inBands(input, async (rows, from, to) => (await kit.finder.run({ picture: tensor(rows, to - from) })).out.data);
  } catch {
    marks = (await kit.finder.run({ picture: tensor(input, LONG) })).out.data; // a finder with a fixed height: the whole picture
  }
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
    lines.push({ ...f, tokens: d.tokens.map((n) => kit.tokens[n]), sure: d.sure, at: d.at, stroke: openingStroke(data, squeezeOf(staffPath(f.lines).along)) });
    say();
  }
  return { lines, ms: performance.now() - t0 };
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
