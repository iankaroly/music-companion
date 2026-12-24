// DOES THE SCAN ROUTE HOLD UP ON OTHER MUSIC, INSTRUMENTS AND PLAYERS? The whole way (page -> heads -> pairing -> press -> colour), with the
// code and the defaults of ANY worktree, on pages printed by three engravers (tools/gen/engrave.py) and real takes with note times.
//
//   node tools/gen/e2e.mjs all    --root <worktree> --split dev --out <dir> [--jobs 4]      hear, read, score, refuse, table
//   ... hear | read | score | refuse | table      one stage           (each reuses what is cached in <data>/cache)
//   --only a,b   items by id, work or score (substring)      --eng verovio,mscore,lilypond,mscore-part     --cond vector,raster,photo-soft,photo
//   --store '{"page-reader":"shapes"}'   what a viewer has stored (localStorage) in the page and in the options; default: nothing, so the app's defaults
//   --extra '{"press":{..},"pairing":{..},"tuning":{..}}'   options laid over the app's own (scanClicks, pairNotes, tuning): a change that no stored key turns on
//   --player set|family   what the app knows of the player (wave 9 transpose): `set` the tuner's transposing instrument as the page is printed (concert
//                pages: as the player's own part is) and their family, `family` the family alone; without it nothing, as before
//   --worth      also press on the same page with every pitch right, and on a perfect page (what is left is the aligner's own)
//   --look <dir> pictures of the pages as the app read them, each sure head ringed by what became of it
//   --set mutopia     the old bench instead (2217-2222, Mutopia pages, 5 page kinds): the check that this harness is the old one
//   --split check needs --unseal (tools/gen/run-check.sh gives it): the check half is run by the lead, not while tuning
//
// A PRESS IS RIGHT from 30 ms before the note's start to the next note's start (any playing of a repeated head). `slack` = the same with the
// labels' own error given on both sides (Bach labels are an automatic alignment, +-100 ms at best: there only `slack` and w250 mean anything).
// Only SURE heads are scored: printed where the check of tools/gen/engrave.py agrees, with a label the audio supports, not a tied-over head.
// The app's options are built by the app's own functions (scanClickOptionsForPages, pairingOptions, tuningFor); the bench adds nothing.
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir, tmpdir } from 'node:os';
import { CAUSES, causeOf, landing, match, misread, occurrences, okAfter } from './measure.mjs';

const argv = process.argv.slice(2); const CMD = argv[0];
const has = (n) => argv.includes(`--${n}`);
const flag = (n, d) => (has(n) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(flag('root', join(HERE, '../..')));
const HOME = homedir();
const DATA = flag('data', join(HOME, 'data/sync-bench/wave9/generalise/data'));
const SHEETS = join(HOME, 'data/sheets'); const MNET = join(HOME, 'data/musicnet-cello/musicnet');
const SPLIT = flag('split', 'dev'); const SET = flag('set', 'gen');
const OUT = resolve(flag('out', join(DATA, '../out/default')));
const JOBS = Number(flag('jobs', 4));
const STORE = JSON.parse(flag('store', '{}'));
const EXTRA = JSON.parse(flag('extra', '{}'));
const deep = (a, b) => { if (!b) return a; const o = { ...(a ?? {}) }; for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === 'object' && !Array.isArray(v) ? deep(o[k], v) : v; return o; };
const storage = { getItem: (k) => STORE[k] ?? null, setItem: () => {}, removeItem: () => {} };
const SLACK = { 'bach-violin': 0.1, urmp: 0.03, expressive: 0.03, mutopia: 0 }; // s: what the labels themselves may be out by (bench-data makers)
const finite = Number.isFinite;
if (SPLIT === 'check' && !has('unseal')) { console.error('the check half is sealed: run it with tools/gen/run-check.sh'); process.exit(2); }
const src = (p) => import(pathToFileURL(join(ROOT, 'src', p)).href);

// ---- what is run ------------------------------------------------------------
function items() {
  if (SET === 'mutopia') {
    const T = JSON.parse(readFileSync(join(SHEETS, 'truth.json'), 'utf8'));
    return Object.keys(T.recs).filter((r) => /^22(17|18|19|20|21|22)$/.test(r)).map((r) => ({ id: r, set: 'mutopia', work: r, score: r, performer: 'musicnet', instrument: 'cello', family: 'strings', wav: ['train', 'test'].map((s) => join(MNET, `${s}_data/${r}.wav`)).find(existsSync), engravings: { mutopia: r } }));
  }
  const all = JSON.parse(readFileSync(join(DATA, 'items.json'), 'utf8')).items; const split = JSON.parse(readFileSync(join(DATA, 'split.json'), 'utf8'));
  return all.filter((it) => split.works[it.work] === SPLIT).map((it) => ({ ...it, wav: bench(it).wav }));
}
const benchCache = new Map();
const bench = (it) => { if (!benchCache.has(it.bench)) benchCache.set(it.bench, JSON.parse(readFileSync(it.bench, 'utf8'))); return benchCache.get(it.bench); };
const wanted = (it) => !has('only') || flag('only').split(',').some((x) => it.id === x || it.id.includes(x) || it.work === x);
const ITEMS = items().filter(wanted);
const engsOf = (it) => Object.keys(it.engravings).filter((e) => !has('eng') || flag('eng').split(',').includes(e));
const condsOf = (it, eng) => (flag('cond', it.set === 'mutopia' ? 'vector,raster,photo-soft,photo,suite' : eng === 'mscore-part' ? 'vector,photo' : 'vector,raster,photo-soft,photo')).split(',');

let mutopia = null;
/** One printed page set of one item: {key, pdf, heads: [{p, x, y, dx, dy, step, midi, sys, ev, mine, sure, occ}]}, times from the item's labels. */
function pageOf(it, eng, cond) {
  if (it.set === 'mutopia') {
    mutopia ??= JSON.parse(readFileSync(join(SHEETS, 'truth.json'), 'utf8'));
    const R = mutopia.recs[it.id]; const S = mutopia.suites[R.suite]; const mine = new Set(R.mvs); const suite = cond === 'suite';
    const pages = suite ? Array.from({ length: S.pages }, (_, i) => i) : R.pages;
    return {
      key: suite ? `${R.suite}-suite` : `${it.id}-${cond}`, pdf: suite ? join(SHEETS, S.pdf) : join(SHEETS, `parts/${it.id}-${cond === 'raster' ? 'raster' : 'vector'}.pdf`), shift: 0,
      heads: S.heads.filter((h) => pages.includes(h.page)).map((h) => ({ p: pages.indexOf(h.page), x: h.fx, y: h.fy, dx: h.spx, dy: h.sp, step: h.step, midi: h.midi, sys: h.system, ev: h.event, mine: mine.has(h.mv), sure: mine.has(h.mv) && !!h.sure, occ: h.occ })),
    };
  }
  const base = join(DATA, 'pages', it.engravings[eng]); const P = JSON.parse(readFileSync(`${base}.json`, 'utf8')); const B = bench(it);
  const occ = occurrences(B.truth); const by = new Map(); const doubt = new Set();
  // a label the audio does not support (audit) or whose pitch is another note is no truth; an extra played note is a start all the same
  B.truth.forEach((t, i) => { if (t.mispitch || t.collapsed || (it.set === 'bach-violin' && t.suspect)) { doubt.add(t.scoreId); return; } (by.get(t.scoreId) ?? by.set(t.scoreId, []).get(t.scoreId)).push(occ[i]); });
  // the ids of the page file are those of the take it was first made for; the map of the printed notes to THIS take's labels
  if (!P.sids?.[it.id]) throw new Error(`${base}.json has no label map for ${it.id}: run tools/gen/engrave.py with no arguments`);
  const sid = (h) => P.sids[it.id][h.k];
  return {
    key: `${it.score}-${eng}-${cond}`, pdf: `${base}${cond === 'raster' ? '-raster' : ''}.pdf`, shift: P.partShift,
    heads: P.heads.map((h) => { const s = sid(h); const o = by.get(s) ?? []; return { p: h.p, x: h.x, y: h.y, dx: h.dx, dy: h.dy, step: h.step, midi: h.midi, sys: h.sys, ev: h.ev, sid: s ?? null, clef: h.clef, mine: true, sure: !!s && !h.bad && !h.tie && !h.grace && o.length > 0 && !doubt.has(s), occ: o }; }),
  };
}

// ---- caches: keyed by the code that makes them -------------------------------
/** every file of src/ an entry reaches by a relative string ending .js (import, dynamic import, new URL for a worker): its contents, hashed */
function codeHash(entries, extra = []) {
  const seen = new Set(); const todo = entries.map((e) => join(ROOT, 'src', e)); const h = createHash('sha256');
  while (todo.length) { const f = todo.pop(); if (seen.has(f) || !existsSync(f)) continue; seen.add(f); for (const m of readFileSync(f, 'utf8').matchAll(/['"`](\.{1,2}\/[^'"`\s]+?\.m?js)(?:\?[a-z]+)?['"`]/g)) todo.push(resolve(dirname(f), m[1])); }
  for (const f of [...seen].sort()) h.update(f.slice(ROOT.length)).update(readFileSync(f));
  for (const d of extra) for (const f of existsSync(d) ? readdirSync(d).sort() : []) h.update(f).update(readFileSync(join(d, f)));
  return h.digest('hex').slice(0, 12);
}
const HEARD = join(DATA, 'cache', `heard-${codeHash(['audio/analyzer.js', 'analysis/notes.js', 'analysis/instruments.js'])}`);
const READS = join(DATA, 'cache', `read-${codeHash(['ui/paper.js', 'ui/straighten.js', 'analysis/page-edges.js'], [join(ROOT, 'public/strip-reader')])}${Object.keys(STORE).length ? `-${createHash('sha256').update(JSON.stringify(STORE)).digest('hex').slice(0, 6)}` : ''}`);
const heardFile = (it) => join(HEARD, `${it.id}.json`);
const readFile = (key) => join(READS, `${key}.json`);
const log = (...a) => console.log(...a);

// ---- the take -----------------------------------------------------------------
function readWav(path) {
  const b = readFileSync(path); let p = 12; let f = null;
  while (p + 8 <= b.length) {
    const tag = b.toString('ascii', p, p + 4); const size = b.readUInt32LE(p + 4);
    if (tag === 'fmt ') { f = { f: b.readUInt16LE(p + 8), ch: b.readUInt16LE(p + 10), sr: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) }; if (f.f === 0xfffe) f.f = b.readUInt16LE(p + 32); } else if (tag === 'data') {
      const w = f.bits / 8; const n = Math.floor(Math.min(size, b.length - p - 8) / (w * f.ch)); const out = new Float32Array(n);
      const get = f.f === 3 ? (o) => b.readFloatLE(o) : w === 2 ? (o) => b.readInt16LE(o) / 32768 : w === 3 ? (o) => b.readIntLE(o, 3) / 8388608 : (o) => b.readInt32LE(o) / 2147483648;
      for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < f.ch; c++) s += get(p + 8 + (i * f.ch + c) * w); out[i] = s / f.ch; }
      return { samples: out, sr: f.sr };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error(`no sound in ${path}`);
}
// main.js feed() + finishRecording(), as tools/e2e-click.mjs hearAsApp, with the player's own instrument family set
async function hear(it) {
  const { Analyzer } = await src('audio/analyzer.js'); const { NoteSegmenter } = await src('analysis/notes.js'); const { segmentation, setInstrument } = await src('analysis/instruments.js');
  setInstrument(it.family); const { samples, sr } = readWav(it.wav);
  const an = new Analyzer(sr, { dual: true, hopSize: 512 }); const main = new NoteSegmenter({ a4: 440, ...segmentation() }); const second = new NoteSegmenter({ a4: 440, ...segmentation(), minDuration: 0.12 });
  const got = []; const readings = []; const chord = (n) => { n.chord = true; got.push(n); };
  for (let at = 0; at < samples.length; at += 512) for (const r of an.push(samples.subarray(at, Math.min(samples.length, at + 512)))) {
    readings.push([Math.round(r.time * 1e4) / 1e4, r.frequency ?? null, Math.round((r.confidence ?? 0) * 1e3) / 1e3, r.secondary ? 1 : 0]);
    for (const n of main.push(r)) got.push(n);
    for (const n of second.push({ frequency: r.secondary?.frequency ?? null, confidence: r.secondary?.confidence ?? 0, rms: r.rms, time: r.time })) chord(n);
  }
  for (const n of main.flush()) got.push(n);
  for (const n of second.flush()) chord(n);
  mkdirSync(HEARD, { recursive: true });
  writeFileSync(heardFile(it), JSON.stringify({ notes: got.map((n) => ({ midi: n.midi, start: n.start, end: n.end, cents: n.cents ?? 0, ...(n.chord ? { chord: true } : {}) })), readings }));
}
const heardOf = (it) => { const h = JSON.parse(readFileSync(heardFile(it), 'utf8')); return { played: h.notes.filter((n) => finite(n.midi)), readings: h.readings.map(([time, frequency, confidence, s]) => ({ time, frequency, confidence, secondary: s ? {} : null })) }; };

/** N child processes of this script over a list, each job one argument list */
async function pool(list, n, args) {
  let k = 0; let bad = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (k < list.length) {
      const x = list[k++];
      await new Promise((ok) => { const c = spawn(process.execPath, ['--max-old-space-size=6000', fileURLToPath(import.meta.url), ...args(x)], { stdio: ['ignore', 'inherit', 'inherit'] }); c.on('exit', (code) => { if (code) { bad++; log(`  FAILED ${args(x).slice(0, 3).join(' ')}`); } ok(); }); });
    }
  }));
  return bad;
}
const pass = () => argv.slice(1).filter((a, i, l) => !['--only', '--jobs'].includes(a) && !['--only', '--jobs'].includes(l[i - 1]));

// ---- the page, in the app ------------------------------------------------------
async function openApp() {
  const need = createRequire(join(ROOT, 'package.json')); const load = (m) => import(pathToFileURL(need.resolve(m)).href);
  const vite = await load('vite').catch(() => import('vite')); const puppeteer = (await load('puppeteer-core').catch(() => import('puppeteer-core'))).default;
  const cacheDir = join(tmpdir(), `gen-e2e-vite-${process.pid}`);
  const server = await vite.createServer({ root: ROOT, configFile: join(ROOT, 'vite.config.js'), logLevel: 'error', cacheDir, server: { port: Number(flag('port', 5310)), strictPort: false, fs: { strict: false }, hmr: false, watch: null } });
  await server.listen();
  const shell = process.env.CHROME_SHELL ?? `${HOME}/.cache/puppeteer/chrome-headless-shell/mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
  const browser = await puppeteer.launch({ executablePath: shell, headless: true, args: ['--no-sandbox'], protocolTimeout: 1200000 });
  const url = server.resolvedUrls.local[0]; const pages = [];
  const open = async () => {
    const page = await browser.newPage(); page.on('pageerror', (e) => log('  page error:', String(e).slice(0, 200)));
    await page.evaluateOnNewDocument((s) => { try { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); } catch { /* about:blank */ } }, STORE);
    await page.setViewport({ width: 1500, height: 2000 }); await page.goto(url, { waitUntil: 'load' }); await new Promise((r) => setTimeout(r, 2500)); pages.push(page); return page;
  };
  return { open, close: async () => { await browser.close(); await server.close(); rmSync(cacheDir, { recursive: true, force: true }); } };
}
// tools/e2e-click.mjs readIn, unchanged but for the reader (the page's own storage decides): the app's own door, photographs simulated the same way
async function readIn(page, { b64, kind, heads, look }) {
  return page.evaluate(async ({ b64, kind, heads, look }) => {
    const { readPages } = await import('/src/ui/paper.js');
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    let payload = { source: 'pdf', data: bytes.buffer }; const maps = []; const notes = [];
    if (kind.startsWith('photo')) {
      const pdfjs = await import('/node_modules/pdfjs-dist/build/pdf.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = '/node_modules/pdfjs-dist/build/pdf.worker.mjs';
      const { straightenCanvas } = await import('/src/ui/straighten.js');
      const { homography, through } = await import('/src/analysis/page-edges.js');
      const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise; const files = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const pg = await doc.getPage(n); const wide = kind === 'photo-soft' ? 1400 : 1900;
        const view = pg.getViewport({ scale: wide / pg.getViewport({ scale: 1 }).width });
        const sheet = document.createElement('canvas'); sheet.width = Math.round(view.width); sheet.height = Math.round(view.height);
        await pg.render({ canvasContext: sheet.getContext('2d'), viewport: view, canvas: sheet, background: '#ffffff' }).promise;
        let shot; let frameOf;
        if (kind === 'photo-soft') {
          shot = document.createElement('canvas'); shot.width = Math.round(sheet.width * 0.72); shot.height = Math.round(sheet.height * 0.72);
          const g = shot.getContext('2d', { willReadFrequently: true });
          g.filter = 'blur(1px) contrast(0.62)'; g.drawImage(sheet, 0, 0, shot.width, shot.height); g.filter = 'none';
          const lamp = g.createLinearGradient(0, 0, shot.width, shot.height); lamp.addColorStop(0, 'rgb(0 0 0 / 0)'); lamp.addColorStop(1, 'rgb(20 16 8 / 0.42)');
          g.fillStyle = lamp; g.fillRect(0, 0, shot.width, shot.height); frameOf = (u, v) => [u, v];
        } else {
          const W = 1800; const H = 2400; let seed = 4321 + n * 977;
          const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296 - 0.5; }; const j = () => rnd() * 46;
          const quad = [[150 + j(), 150 + j()], [W - 150 + j(), 150 + j()], [W - 120 + j(), H - 130 + j()], [120 + j(), H - 130 + j()]];
          const fwd = homography([[0, 0], [1, 0], [1, 1], [0, 1]], quad); const inv = homography(quad, [[0, 0], [1, 0], [1, 1], [0, 1]]); const bend = 0.0042;
          const s = sheet.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sheet.width, sheet.height);
          const raw = document.createElement('canvas'); raw.width = W; raw.height = H; const rg = raw.getContext('2d', { willReadFrequently: true }); const im = rg.createImageData(W, H);
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const at = (y * W + x) * 4; const [u, v1] = through(inv, x + 0.5, y + 0.5); const v = v1 - bend * Math.sin(u * Math.PI);
            let c = 58 + 10 * Math.sin(x * 0.05 + Math.sin(y * 0.013) * 2);
            if (u >= 0 && u < 1 && v1 >= 0 && v1 < 1 && v >= 0 && v < 1) {
              const fx = u * (s.width - 1); const fy = v * (s.height - 1); const x0 = fx | 0; const y0 = fy | 0; const a = fx - x0; const b = fy - y0;
              const g = (xx, yy) => s.data[(Math.min(s.height - 1, yy) * s.width + Math.min(s.width - 1, xx)) * 4];
              c = (g(x0, y0) * (1 - a) + g(x0 + 1, y0) * a) * (1 - b) + (g(x0, y0 + 1) * (1 - a) + g(x0 + 1, y0 + 1) * a) * b;
            }
            im.data[at] = c; im.data[at + 1] = c; im.data[at + 2] = c; im.data[at + 3] = 255;
          }
          rg.putImageData(im, 0, 0);
          shot = document.createElement('canvas'); shot.width = W; shot.height = H; const g2 = shot.getContext('2d', { willReadFrequently: true });
          g2.filter = 'blur(0.8px) contrast(0.6)'; g2.drawImage(raw, 0, 0); g2.filter = 'none';
          const wash = g2.createLinearGradient(0, 0, W, H); wash.addColorStop(0, 'rgba(212,194,158,0.42)'); wash.addColorStop(1, 'rgba(212,194,158,0.12)');
          g2.globalCompositeOperation = 'multiply'; g2.fillStyle = wash; g2.fillRect(0, 0, W, H); g2.globalCompositeOperation = 'source-over';
          frameOf = (u, v) => { const [x, y] = through(fwd, u, v + bend * Math.sin(u * Math.PI)); return [x / W, y / H]; };
        }
        const jpeg = await new Promise((go) => shot.toBlob(go, 'image/jpeg', 0.6)); const photo = await createImageBitmap(jpeg);
        const held = document.createElement('canvas'); held.width = photo.width; held.height = photo.height; held.getContext('2d').drawImage(photo, 0, 0);
        let cut; const WHOLE = [[0, 0], [1, 0], [1, 1], [0, 1]];
        // where no outline is found the app crops to the bright part and tells nobody where (straighten.js cropToBright): the crop is seen in
        // the canvas call that makes it, or every printed head would be looked for in the wrong place
        const draw = CanvasRenderingContext2D.prototype.drawImage; let crop = null;
        CanvasRenderingContext2D.prototype.drawImage = function (im, ...a) { if (a.length === 8 && a[4] === 0 && a[5] === 0) crop = [a[0] / im.width, a[1] / im.height, (a[0] + a[2]) / im.width, (a[1] + a[3]) / im.height]; return draw.call(this, im, ...a); };
        const square = straightenCanvas(held, held.width, held.height, kind === 'photo-soft' ? WHOLE : null, { onQuad: (q) => { cut = q; } });
        CanvasRenderingContext2D.prototype.drawImage = draw;
        if (!cut) { notes.push(`page ${n}: no corners found${crop ? ', cropped to the bright part' : ''}`); cut = crop ? [[crop[0], crop[1]], [crop[2], crop[1]], [crop[2], crop[3]], [crop[0], crop[3]]] : WHOLE; }
        const back = homography(cut.map(([x, y]) => [x * held.width, y * held.height]), WHOLE); const size = { w: held.width, h: held.height };
        maps.push((u, v) => { const [fx, fy] = frameOf(u, v); return through(back, fx * size.w, fy * size.h); });
        const blob = await new Promise((go) => square.toBlob(go, 'image/jpeg', 0.9)); files.push(new File([blob], `page${n}.jpg`, { type: 'image/jpeg' }));
      }
      payload = { source: 'photos', pages: files };
    }
    const t0 = performance.now(); const { layout, crops } = await readPages(payload); const ms = Math.round(performance.now() - t0);
    const place = (p, u, v) => { const [x, y] = maps[p] ? maps[p](u, v) : [u, v]; const c = crops[p] ?? { x: 0, y: 0, w: 1, h: 1 }; return [(x - c.x) / c.w, (y - c.y) / c.h]; };
    const placed = heads.map((h) => { const a = place(h.p, h.x, h.y); const b = place(h.p, h.x + h.dx, h.y); const c = place(h.p, h.x, h.y + h.dy); return [a[0], a[1], Math.hypot(b[0] - a[0], 0), Math.hypot(0, c[1] - a[1])]; });
    let pngs = null;
    if (look) { const { openPaper } = await import('/src/ui/paper.js'); const paper = await openPaper({ ...payload, crops }); pngs = []; for (let i = 0; i < layout.length; i++) { const c = document.createElement('canvas'); await paper.draw(i, c, 1400, 6000, null, { plain: true }); pngs.push(c.toDataURL('image/jpeg', 0.8)); } }
    return { layout, crops, placed, ms, notes, pngs };
  }, { b64, kind, heads, look });
}
async function readAll() {
  const todo = new Map(); for (const it of ITEMS) for (const e of engsOf(it)) for (const c of condsOf(it, e)) { const P = pageOf(it, e, c); if (!existsSync(readFile(P.key))) todo.set(P.key, { P, kind: c }); }
  log(`reading ${todo.size} page sets (${ROOT}) -> ${READS}`); if (!todo.size) return; mkdirSync(READS, { recursive: true });
  const app = await openApp(); const list = [...todo.values()]; let k = 0; let done = 0;
  try {
    await Promise.all(Array.from({ length: Math.min(Number(flag('tabs', 3)), list.length) }, async () => {
      const page = await app.open();
      while (k < list.length) {
        const { P, kind } = list[k++];
        try { const { pngs, ...keep } = await readIn(page, { b64: readFileSync(P.pdf).toString('base64'), kind, heads: P.heads, look: false }); writeFileSync(readFile(P.key), JSON.stringify(keep)); } catch (e) { log(`  READ FAILED ${P.key}: ${String(e).slice(0, 200)}`); }
        if (++done % 20 === 0) log(`  read ${done} of ${list.length} ${new Date().toTimeString().slice(0, 5)}`);
      }
    }));
  } finally { await app.close(); }
}

// ---- the press ------------------------------------------------------------------
/** URMP's own corrected pitch track (10 ms): median cents of the middle 60 % of the label against A 440 equal temperament, or null */
function referenceOf(it) {
  if (it.set !== 'urmp') return () => null;
  const f = it.wav.replace('/AuSep_', '/F0s_').replace(/\.wav$/, '.txt'); if (!existsSync(f)) return () => null;
  const rows = readFileSync(f, 'utf8').trim().split(/\r?\n/).map((l) => l.trim().split(/\s+/).map(Number));
  return (a, b, midi) => { const lo = a + 0.2 * (b - a); const hi = b - 0.2 * (b - a); const c = rows.filter(([t, hz]) => t >= lo && t <= hi && hz > 0).map(([, hz]) => 1200 * Math.log2(hz / 440) + 6900 - 100 * midi).filter((x) => Math.abs(x) < 150).sort((x, y) => x - y); return c.length < 3 ? null : c[c.length >> 1]; };
}
async function appCode() {
  const [sv, ao, sy, sc, nv, to, rec] = await Promise.all(['ui/scan-view.js', 'analysis/aligner-option.js', 'analysis/scan-sync.js', 'analysis/scan-clicks.js', 'analysis/note-verdict.js', 'analysis/tuning-option.js', 'audio/recording.js'].map(src));
  return { ...sv, ...ao, ...sy, ...sc, ...nv, ...to, ...rec };
}
const PLAYER = flag('player', null);
const partOf = (it) => (it.engravings['mscore-part'] ? JSON.parse(readFileSync(join(DATA, 'pages', `${it.engravings['mscore-part']}.json`), 'utf8')).partShift : 0);
async function playerOptions(it) { if (!PLAYER) return {}; const { transposeFor } = await src('analysis/transposition.js'); const transpose = transposeFor({ family: it.family, set: PLAYER === 'set' ? partOf(it) : 0 }); return transpose ? { transpose } : {}; }
const pairingFor = (A) => ({ ...deep(A.pairingOptions(A.loadPairing(storage)), EXTRA.pairing), ...A.player });
function press(A, { heads, played, audio, layout }) {
  const pairing = A.pairNotes(heads, played, pairingFor(A)); const bridge = A.syncTake({ heads, played, pairing });
  const rec = new A.Recorder(audio.sampleRate); rec.push(audio.samples);
  const chosen = A.scanClickOptionsForPages(rec, layout, storage); const opts = chosen && EXTRA.press ? deep(chosen, EXTRA.press) : chosen;
  const clicks = A.scanClicks({ heads, bridge, pairing, options: opts ? { ...opts, heard: played } : null });
  return { pairing, clicks, choice: opts ? (opts.arbiter ? `${opts.aligner}+${opts.arbiter.aligner}` : opts.aligner) : 'old', tuning: { ...deep(A.tuningFor(rec, A.loadTuning(storage)), EXTRA.tuning), lazy: false, queue: undefined } };
}
async function scoreOne(it) {
  const A = { ...await appCode(), player: await playerOptions(it) }; const { played, readings } = heardOf(it); const { samples, sr } = readWav(it.wav); const audio = { samples, sampleRate: sr }; const REF = referenceOf(it); const slack = SLACK[it.set]; const out = [];
  for (const eng of engsOf(it)) for (const cond of condsOf(it, eng)) {
    const P = pageOf(it, eng, cond); if (!existsSync(readFile(P.key))) { log(`  no reading of ${P.key}`); continue; }
    const read = JSON.parse(readFileSync(readFile(P.key), 'utf8')); const heads = A.headsOf(read.layout); const T = P.heads; const { t2d, d2t } = match(T, read.placed, heads);
    const nameOf = (d) => d.midi ?? d.matchMidi ?? null; const r = press(A, { heads, played, audio, layout: read.layout });
    const verdicts = A.scanVerdicts({ heads, marks: r.pairing.marks, clicks: r.clicks, played, readings, a4: 440, family: it.family, octaveShift: r.pairing.octaveShift ?? 0, goodWithin: 8, tuning: r.tuning });
    const mine = T.map((_, i) => i).filter((i) => T[i].mine); const sure = mine.filter((i) => T[i].sure); const found = mine.filter((i) => t2d.has(i));
    const evs = new Map(); for (const i of mine) (evs.get(T[i].ev) ?? evs.set(T[i].ev, []).get(T[i].ev)).push(...T[i].occ);
    const rows = sure.map((ti) => {
      const h = T[ti]; const di = t2d.get(ti); const d = di === undefined ? null : heads[di]; const c = d ? r.clicks[di] : null; const t = c?.start ?? null; const l = landing(h.occ, t, slack);
      const v = d ? verdicts.get(di) : null; const o = h.occ[0]; const name = d ? nameOf(d) : null;
      const cause = causeOf({ found: !!d, placed: r.pairing.placed, t, right: slack ? l.okSlack : l.ok, off: l.off, pitchRight: name === h.midi, neighbours: [...(evs.get(h.ev - 1) ?? []), ...(evs.get(h.ev + 1) ?? [])] });
      return [ti, l.ok ? 1 : 0, l.okSlack ? 1 : 0, l.off === null ? null : Math.round(l.off * 1000), cause, h.midi, name, d ? misread(name, h.midi) : null, v?.kind ?? 'unringed', finite(v?.cents) ? Math.round(v.cents * 10) / 10 : null, REF(o.t, o.end ?? o.next, h.midi - (P.shift ?? 0)), v?.why ?? null, c?.estimated ? 1 : 0, Math.round((l.gap ?? o.next - o.t) * 1000)];
    });
    const row = {
      id: it.id, set: it.set, work: it.work, performer: it.performer, instrument: it.instrument, family: it.family, eng, cond, slack, key: P.key, heads: mine.length, sure: sure.length, found: found.length,
      named: found.filter((i) => heads[t2d.get(i)].midi === T[i].midi).length, pitchOk: found.filter((i) => nameOf(heads[t2d.get(i)]) === T[i].midi).length, phantoms: heads.length - d2t.size, played: played.length,
      placed: !!r.pairing.placed, why: r.pairing.why ?? null, bits: r.pairing.bits ?? null, need: r.pairing.need ?? null, octaveShift: r.pairing.octaveShift ?? 0, choice: r.choice, readers: read.layout.map((p) => A.readerOfPage(p)), readNotes: read.notes, readMs: read.ms, audioSec: samples.length / sr, rows,
    };
    if (has('worth')) {
      const asked = (hs, clickOf) => { const q = press(A, { heads: hs, played, audio, layout: read.layout }); const l = sure.map((ti) => { const at = clickOf(ti); return landing(T[ti].occ, at === undefined ? null : q.clicks[at]?.start ?? null, slack); }); return { placed: !!q.pairing.placed, right: l.filter((x) => x.ok).length, slack: l.filter((x) => x.okSlack).length, w100: l.filter((x) => x.off !== null && Math.abs(x.off) <= 0.1).length }; };
      row.worth = {
        'pitches right': asked(heads.map((h, di) => (d2t.has(di) ? { ...h, midi: T[d2t.get(di)].midi, matchMidi: T[d2t.get(di)].midi } : h)), (ti) => t2d.get(ti)),
        'perfect page': asked(T.map((h, ti) => { const [x, y, dx, dy] = read.placed[ti]; return { page: h.p, staff: h.sys, x, y, space: dy, aspect: dx / dy, step: h.step, midi: h.midi, matchMidi: h.midi }; }), (ti) => ti),
      };
    }
    out.push(row);
    const n = rows.length || 1; log(`${it.id.padEnd(32)} ${eng.padEnd(11)} ${cond.padEnd(10)} heads ${row.heads} found ${row.found} pitch ${row.pitchOk} ${row.placed ? 'placed' : `REFUSED (${row.why})`} right ${(100 * rows.filter((x) => x[1]).length / n).toFixed(1)} slack ${(100 * rows.filter((x) => x[2]).length / n).toFixed(1)} of ${rows.length}`);
  }
  mkdirSync(join(OUT, 'rows'), { recursive: true }); writeFileSync(join(OUT, 'rows', `${it.id}.json`), JSON.stringify(out));
}
// THE REFUSAL CHECK: takes of OTHER works on this item's pages (ten a page, the same instrument first, then in sha order) must not be placed
async function refuseOne(it) {
  const A = { ...await appCode(), player: await playerOptions(it) }; const out = []; const h = (s) => createHash('sha256').update(s).digest('hex'); const all = items();
  const others = all.filter((o) => o.work !== it.work && existsSync(heardFile(o))).sort((a, b) => (b.instrument === it.instrument) - (a.instrument === it.instrument) || (h(it.id + a.id) < h(it.id + b.id) ? -1 : 1)).slice(0, Number(flag('foreign', 10)));
  for (const eng of engsOf(it)) for (const cond of condsOf(it, eng).filter((c) => has('cond') || c === 'vector' || c === 'photo')) {
    const P = pageOf(it, eng, cond); if (!existsSync(readFile(P.key))) continue; const heads = A.headsOf(JSON.parse(readFileSync(readFile(P.key), 'utf8')).layout);
    for (const o of others) { const { played } = heardOf(o); const p = A.pairNotes(heads, played, pairingFor(A)); out.push({ page: P.key, id: it.id, take: o.id, notes: played.length, heads: heads.length, placed: !!p.placed, why: p.why ?? null }); if (p.placed) log(`  WRONG PIECE ACCEPTED: ${o.id} on ${P.key}`); }
  }
  mkdirSync(join(OUT, 'refuse'), { recursive: true }); writeFileSync(join(OUT, 'refuse', `${it.id}.json`), JSON.stringify(out));
}

// ---- pictures ---------------------------------------------------------------------
async function look() {
  const dir = flag('look', join(OUT, 'look')); mkdirSync(dir, { recursive: true }); const app = await openApp(); const page = await app.open(); const colour = { ok: '#0a0', 'head not found': '#e00', refused: '#808', 'no time': '#a0f', 'wrong pitch read': '#f0f', 'near miss': '#f80', 'aligned elsewhere': '#06f' };
  try {
    for (const it of ITEMS) for (const eng of engsOf(it)) for (const cond of condsOf(it, eng)) {
      const P = pageOf(it, eng, cond); const rows = new Map((JSON.parse(readFileSync(join(OUT, 'rows', `${it.id}.json`), 'utf8')).find((r) => r.eng === eng && r.cond === cond)?.rows ?? []).map((r) => [r[0], r]));
      const { pngs, placed } = await readIn(page, { b64: readFileSync(P.pdf).toString('base64'), kind: cond, heads: P.heads, look: true });
      for (let p = 0; p < pngs.length; p++) {
        const marks = P.heads.map((h, ti) => ({ h, ti })).filter(({ h }) => h.p === p).map(({ h, ti }) => ({ x: placed[ti][0], y: placed[ti][1], r: placed[ti][2], c: rows.has(ti) ? colour[rows.get(ti)[4]] : '#999', say: rows.has(ti) && ['wrong pitch read'].includes(rows.get(ti)[4]) ? `${rows.get(ti)[6]}/${h.midi}` : null }));
        const png = await page.evaluate(async ({ src, marks }) => { const im = new Image(); im.src = src; await im.decode(); const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.drawImage(im, 0, 0); g.font = '11px sans-serif'; for (const m of marks) { g.strokeStyle = m.c; g.fillStyle = m.c; g.lineWidth = 2.5; g.beginPath(); g.ellipse(m.x * c.width, m.y * c.height, m.r * c.width * 0.9, m.r * c.width * 0.7, 0, 0, 7); g.stroke(); if (m.say) g.fillText(m.say, m.x * c.width - 14, m.y * c.height - 12); } return c.toDataURL('image/png'); }, { src: pngs[p], marks });
        writeFileSync(join(dir, `${it.id}-${eng}-${cond}-p${p + 1}.png`), Buffer.from(png.split(',')[1], 'base64'));
      }
    }
  } finally { await app.close(); }
}

// ---- the table ----------------------------------------------------------------------
const DELAY = {}; // ms: each set's own median press delay, over everything in the table (right0)
const pc = (a, b) => (b ? ((100 * a) / b).toFixed(1) : '-');
function tally(rs) {
  const R = rs.flatMap((r) => r.rows); const n = R.length; const c = (f) => R.filter(f).length; const col = R.filter((r) => ['good', 'sharp', 'flat'].includes(r[8])); const err = col.filter((r) => r[9] !== null && r[10] !== null).map((r) => Math.abs(r[9] - r[10])).sort((a, b) => a - b); const s = (k) => rs.reduce((a, r) => a + r[k], 0);
  const on = rs.filter((r) => r.placed).flatMap((r) => r.rows);
  return { pages: rs.length, placed: rs.filter((r) => r.placed).length, n, right: pc(c((r) => r[1]), n), slack: pc(c((r) => r[2]), n), w100: pc(c((r) => r[3] !== null && Math.abs(r[3]) <= 100), n), w250: pc(c((r) => r[3] !== null && Math.abs(r[3]) <= 250), n), right0: pc(rs.reduce((a, r) => a + r.rows.filter((q) => okAfter(q[3], q[13], DELAY[r.set] ?? 0)).length, 0), n), placedSlack: pc(on.filter((r) => r[2]).length, on.length), found: pc(s('found'), s('heads')), pitch: pc(s('pitchOk'), s('found')), coloured: pc(col.length, n), p90: err.length > 9 ? err[Math.floor(0.9 * (err.length - 1))].toFixed(1) : '-', lost: Object.fromEntries(CAUSES.slice(1).map((k) => [k, c((r) => r[4] === k)])) };
}
function table() {
  const rs = readdirSync(join(OUT, 'rows')).flatMap((f) => JSON.parse(readFileSync(join(OUT, 'rows', f), 'utf8'))); const L = []; const say = (x) => { L.push(x); log(x); };
  const head = '| rows | placed/pages | sure heads | right | right +label slack | right0 | w100 | w250 | right where placed (slack) | heads found | pitch right (of found) | coloured | cents p90 | ' + CAUSES.slice(1).map((k) => `lost: ${k}`).join(' | ') + ' |';
  const line = (name, x) => { const t = tally(x); say(`| ${name} | ${t.placed}/${t.pages} | ${t.n} | ${t.right} | ${t.slack} | ${t.right0} | ${t.w100} | ${t.w250} | ${t.placedSlack} | ${t.found} | ${t.pitch} | ${t.coloured} | ${t.p90} | ${CAUSES.slice(1).map((k) => pc(t.lost[k], t.n)).join(' | ')} |`); };
  const group = (title, keyOf, list) => { say(`\n### ${title}\n${head}\n|${'---|'.repeat(19)}`); for (const k of [...new Set(list.map(keyOf))].sort()) line(k, list.filter((r) => keyOf(r) === k)); };
  for (const s of new Set(rs.map((r) => r.set))) { const o = rs.filter((r) => r.set === s && r.eng !== 'mscore-part').flatMap((r) => r.rows).map((q) => q[3]).filter((x) => x !== null).sort((a, b) => a - b); DELAY[s] = o[o.length >> 1] ?? 0; }
  const main = rs.filter((r) => r.eng !== 'mscore-part'); const part = rs.filter((r) => r.eng === 'mscore-part');
  say(`# ${SET === 'mutopia' ? 'mutopia' : SPLIT}: ${new Set(rs.map((r) => r.id)).size} takes, ${rs.length} take/page pairs; code ${ROOT}; store ${JSON.stringify(STORE)}${has('extra') ? ` extra ${JSON.stringify(EXTRA)}` : ''}\nlabel slack (s) ${JSON.stringify(SLACK)}; median press delay taken off for right0 (ms) ${JSON.stringify(DELAY)}`);
  group('all (sounding pitch printed)', () => 'all', main); group('set', (r) => r.set, main); group('set x engraver', (r) => `${r.set} / ${r.eng}`, main); group('set x page kind', (r) => `${r.set} / ${r.cond}`, main); group('engraver x page kind', (r) => `${r.eng} / ${r.cond}`, main); group('set x instrument', (r) => `${r.set} / ${r.instrument}`, main); group('player', (r) => `${r.set} / ${r.performer}`, main); group('work', (r) => `${r.set} / ${r.work}`, main);
  if (part.length) { group("the player's own transposed part", (r) => r.instrument, part); }
  const w = rs.filter((r) => r.worth);
  if (w.length) { say('\n### what is left on a better page (same takes; right, right + slack, placed)'); for (const s of [...new Set(w.map((r) => r.set))]) { const x = w.filter((r) => r.set === s && r.eng !== 'mscore-part'); const n = x.reduce((a, r) => a + r.sure, 0); const sum = (f) => pc(x.reduce((a, r) => a + f(r), 0), n); say(`- ${s}: as read ${sum((r) => r.rows.filter((q) => q[1]).length)} / ${sum((r) => r.rows.filter((q) => q[2]).length)} (${x.filter((r) => r.placed).length}/${x.length}); ${Object.keys(x[0].worth).map((k) => `${k} ${sum((r) => r.worth[k].right)} / ${sum((r) => r.worth[k].slack)} (${x.filter((r) => r.worth[k].placed).length}/${x.length})`).join('; ')}`); } }
  if (existsSync(join(OUT, 'refuse'))) { const q = readdirSync(join(OUT, 'refuse')).flatMap((f) => JSON.parse(readFileSync(join(OUT, 'refuse', f), 'utf8'))); say(`\n### refusal: ${q.filter((x) => x.placed).length} wrong pieces accepted of ${q.length} asked${q.filter((x) => x.placed).map((x) => `\n- ${x.take} on ${x.page}`).join('')}`); }
  writeFileSync(join(OUT, 'TABLE.md'), `${L.join('\n')}\n`); writeFileSync(join(OUT, 'pooled.json'), JSON.stringify({ all: tally(main), ...Object.fromEntries([...new Set(main.map((r) => r.set))].map((s) => [s, tally(main.filter((r) => r.set === s))])) }, null, 1));
}

// ---- go -------------------------------------------------------------------------------
if (CMD === 'one') { const it = ITEMS.find((x) => x.id === flag('id')); await ({ hear, score: scoreOne, refuse: refuseOne })[flag('do')](it); process.exit(0); }
const each = async (what, list) => { const bad = await pool(list.map((i) => i.id), JOBS, (id) => ['one', '--do', what, '--id', id, ...pass()]); if (bad) { log(`${bad} ${what} jobs failed`); process.exitCode = 1; } };
const go = {
  hear: async () => { const todo = ITEMS.filter((it) => !existsSync(heardFile(it))); log(`hearing ${todo.length} takes -> ${HEARD}`); await each('hear', todo); },
  read: readAll, score: () => { rmSync(join(OUT, 'rows'), { recursive: true, force: true }); return each('score', ITEMS); }, refuse: () => { rmSync(join(OUT, 'refuse'), { recursive: true, force: true }); return each('refuse', ITEMS); }, look, table,
};
mkdirSync(OUT, { recursive: true });
if (CMD === 'all') { for (const s of ['hear', 'read', 'score', ...(SET === 'mutopia' ? [] : ['refuse']), 'table']) await go[s](); } else if (go[CMD]) await go[CMD](); else { log('hear | read | score | refuse | look | table | all'); process.exitCode = 2; }
process.exit();
