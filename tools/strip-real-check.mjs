// THE STRIP READER IN THE REAL APP (default reader), headless: a design PDF through #score-pdf and a soft photograph
// through #score-file, each at 390 and 1280 wide; opened from the library, screenshotted, and what the reader made of it
// counted (staves, heads, heads with a pitch name). Real Worker, no throttle.
//
//   PORT=5199 node tools/strip-real-check.mjs <pdf> <photo.jpg> <outdir> [--reader shapes]
import { readFile, mkdir } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';

const SHELL = process.env.CHROME_SHELL
  ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const PORT = process.env.PORT ?? '5199';
const argv = process.argv.slice(2);
const [pdf, photo, out] = argv.filter((a) => !a.startsWith('--') && a !== 'shapes' && a !== 'strips');
const reader = argv.includes('--reader') ? argv[argv.indexOf('--reader') + 1] : null;
await mkdir(out, { recursive: true });
const files = { pdf: { b64: (await readFile(pdf)).toString('base64'), type: 'application/pdf', input: '#score-pdf', ext: 'pdf' },
  photo: { b64: (await readFile(photo)).toString('base64'), type: 'image/jpeg', input: '#score-file', ext: 'jpg' } };
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`); };

const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox'], protocolTimeout: 600000 });
for (const width of [390, 1280]) {
  for (const [kind, f] of Object.entries(files)) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: width === 390 ? 844 : 900, deviceScaleFactor: 2, isMobile: width === 390, hasTouch: width === 390 });
    const errors = []; page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => { if (/strip reader/.test(m.text())) errors.push(m.text()); });
    if (reader) await page.evaluateOnNewDocument((r) => localStorage.setItem('page-reader', r), reader);
    await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
    await new Promise((r) => setTimeout(r, 1500));
    // the first-run welcome card sits over everything: start playing, as a new player would
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /start playing/i.test(b.textContent))?.click());
    await new Promise((r) => setTimeout(r, 800));
    const name = `real${kind}${width}`;
    const t0 = Date.now();
    const got = await page.evaluate(async ({ f, name }) => {
      const data = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
      const file = new File([data], `${name}.${f.ext}`, { type: f.type });
      const input = document.querySelector(f.input);
      const bag = new DataTransfer(); bag.items.add(file); input.files = bag.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const { listScores } = await import('/src/store/db.js');
      let imported = null;
      for (let i = 0; i < 2400 && !imported; i++) { await new Promise((r) => setTimeout(r, 250)); imported = (await listScores()).find((r) => r.name?.startsWith(name)); }
      if (!imported) return { error: 'never imported' };
      const S = await import('/src/ui/score.js');
      await S.openScoreFromLibrary(imported.id);
      const layout = await S.measurePages(imported.id);
      await new Promise((r) => setTimeout(r, 2500));
      const pages = (layout ?? []).filter(Boolean);
      const heads = pages.flatMap((p) => (p.staves ?? []).flatMap((s) => s.heads ?? []));
      const { loadReader } = await import('/src/analysis/reader-option.js');
      const sr = await import('/src/ui/strip-reader.js');
      return { reader: loadReader(), state: sr.stripsState(), pages: pages.length, staves: pages.reduce((n, p) => n + (p.staves?.length ?? 0), 0), heads: heads.length, named: heads.filter((h) => Number.isFinite(h.midi ?? h.matchMidi)).length, stripNames: pages.map((p) => Boolean(p.names)) };
    }, { f, name });
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    await page.screenshot({ path: `${out}/${kind}-${width}.png` });
    console.log(`${kind} ${width}: ${JSON.stringify(got)} in ${secs}s`);
    check(`${kind} ${width}: imported, opened, read`, !got.error && got.staves > 0 && got.heads > 0, got.error ?? '');
    check(`${kind} ${width}: strip reader ${reader === 'shapes' ? 'off' : 'on'}`, reader === 'shapes' ? got.state?.state === 'off' : got.state?.state === 'on' && got.stripNames?.some(Boolean), JSON.stringify(got.state));
    check(`${kind} ${width}: no page errors`, errors.length === 0, errors.join(' | ').slice(0, 200));
    await page.close();
  }
}
await browser.close();
process.exit(failed ? 1 : 0);
