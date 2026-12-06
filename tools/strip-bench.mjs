// THE PAGE READERS SIDE BY SIDE, THROUGH THE APP'S OWN DOOR: photographs go through straighten.js straightenFile, pages
// and PDFs straight in, and all of them through paper.js readPages with the reader option set (reader-option.js).
// Writes what each reader says the notes are; scoring is somebody else's (the truths live outside the repo).
//
//   node tools/strip-reader-assets.mjs                                       once
//   node tools/strip-bench.mjs --out o.json --kind photo a.jpg b.jpg …       photographs of a page on a desk
//   node tools/strip-bench.mjs --out o.json --kind page  a.png …             pictures that are already just the page
//   node tools/strip-bench.mjs --out o.json --kind pdf   a.pdf …
//   --variants shapes,strips,strips:app,strips:finder   --pages 4 (browser pages at once)   --list files.txt
//   --keep <dir>   the page as the app stored it (after straightening), as <dir>/<name>.jpg
// Output: { file: { variant: { notes: [{ midi, beats, x, y, staff, named, via, sure }], staves, names, ms } } }
import { readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir, tmpdir } from 'node:os';

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const flag = (n, d) => (has(n) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHELL = process.env.CHROME_SHELL
  ?? `${homedir()}/.cache/puppeteer/chrome-headless-shell/mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const variants = flag('variants', 'shapes,strips').split(',');
const kind = flag('kind', 'photo');
const taken = new Set();
for (const n of ['out', 'kind', 'variants', 'pages', 'list', 'keep', 'port']) if (has(n)) { taken.add(argv.indexOf(`--${n}`)); taken.add(argv.indexOf(`--${n}`) + 1); }
const files = has('list') ? readFileSync(flag('list'), 'utf8').split('\n').map((s) => s.trim()).filter(Boolean) : argv.filter((_, i) => !taken.has(i));
const keep = flag('keep', null);
if (keep) mkdirSync(keep, { recursive: true });

const { createServer } = await import('vite');
const puppeteer = (await import('puppeteer-core')).default;
const cacheDir = join(tmpdir(), `strip-bench-vite-${process.pid}`);
const server = await createServer({
  root: ROOT, configFile: join(ROOT, 'vite.config.js'), logLevel: 'error', cacheDir,
  server: { port: Number(flag('port', 5311)), strictPort: false, fs: { strict: false }, hmr: false, watch: null },
});
await server.listen();
const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox'], protocolTimeout: 1800000 });
const out = {};
const queue = [...files];
async function one() {
  // its own context: the option lives in localStorage, and pages sharing one would read each other's variant
  const page = await (await browser.createBrowserContext()).newPage();
  page.on('pageerror', (e) => console.log('  page error:', String(e).slice(0, 200)));
  page.on('console', (m) => { if (/strip reader/.test(m.text())) console.log('  ', m.text().slice(0, 200)); });
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'load' });
  await new Promise((r) => setTimeout(r, 2000));
  while (queue.length) {
    const file = queue.shift();
    const got = await page.evaluate(async ({ url, kind, variants, name, wantPicture }) => {
      const { readPages } = await import('/src/ui/paper.js');
      const { notesInOrder } = await import('/src/analysis/scan-read.js');
      const { saveReader } = await import('/src/analysis/reader-option.js');
      const blob = await (await fetch(url)).blob();
      let payload; let picture = null; let straightMs = null;
      if (kind === 'pdf') payload = { source: 'pdf', data: await blob.arrayBuffer() };
      else {
        let f = new File([blob], name, { type: /png$/i.test(name) ? 'image/png' : 'image/jpeg' });
        if (kind === 'photo') {
          const { straightenFile } = await import('/src/ui/straighten.js');
          const t = performance.now();
          f = await straightenFile(f);
          straightMs = performance.now() - t;
        }
        payload = { source: 'photos', pages: [f] };
        if (wantPicture) picture = await new Promise((go) => { const r = new FileReader(); r.onload = () => go(r.result); r.readAsDataURL(f); });
      }
      const res = {};
      for (const v of variants) {
        saveReader(v);
        const t = performance.now();
        const { layout, crops } = await readPages(kind === 'pdf' ? { source: 'pdf', data: payload.data.slice(0) } : payload);
        res[v] = {
          ms: performance.now() - t, crops, staves: layout.map((l) => l?.staves?.length ?? 0), space: layout.map((l) => l?.space ?? null), names: layout.map((l) => l?.names ?? null),
          clefs: layout.map((l) => (l?.staves ?? []).map((s) => `${s.clef ?? '-'}${s.named ? '*' : ''}${s.borrowed?.length ? `(${s.borrowed})` : ''}`)),
          notes: layout.flatMap((l, p) => (l ? notesInOrder(l).map((n, i, all) => ({ page: p, midi: n.midi ?? null, beats: n.beats ?? null, x: n.x, y: n.y, staff: n.staff, step: n.step, via: n.via, named: n.named ?? null })) : [])),
        };
      }
      saveReader('shapes');
      return { res, picture, straightMs };
    }, { url: `/@fs${file.split('/').map(encodeURIComponent).join('/')}`, kind, variants, name: basename(file), wantPicture: !!keep });
    out[file] = got.res;
    if (got.picture && keep) writeFileSync(join(keep, `${basename(file).replace(/\.\w+$/, '')}.jpg`), Buffer.from(got.picture.split(',')[1], 'base64'));
    console.log(basename(file).padEnd(30), variants.map((v) => `${v} ${got.res[v].staves.join('+')} staves ${got.res[v].notes.filter((n) => n.midi !== null).length}/${got.res[v].notes.length} ${Math.round(got.res[v].ms)}ms`).join(' | '));
    if (has('out')) writeFileSync(flag('out'), JSON.stringify(out));
  }
  await page.close();
}
try { await Promise.all(Array.from({ length: Math.min(Number(flag('pages', 1)), files.length) }, one)); } finally { await browser.close(); await server.close(); rmSync(cacheDir, { recursive: true, force: true }); }
