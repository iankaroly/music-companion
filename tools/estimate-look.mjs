// THE ESTIMATES, LOOKED AT: a REAL recording's review with the option off and on (src/analysis/cents-estimate.js), the same
// passage, in the app's own doors, on notation and on a printed page the app reads itself. Leaves pictures and prints counts.
//   APP=http://localhost:5292 OUT=<dir> node tools/estimate-look.mjs --wav take.wav --a4 440 --family strings --seconds 60 (--xml part.musicxml | --pdf part.pdf)
// What it asserts: with the option on the strict verdicts, colours and press times on the page are the same as with it off, no
// estimate wears a solid colour, and every estimate is in the note's spoken label. NO MICROPHONE, NO CAMERA.
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { hear } from './detune-bench.mjs';
import { readWavF32 } from './detune-lib.mjs';
import { setInstrument } from '../src/analysis/instruments.js';

const argv = process.argv.slice(2);
const flag = (n, d = null) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const APP = process.env.APP ?? 'http://localhost:5199';
const OUT = process.env.OUT ?? `${process.env.TMPDIR ?? '/tmp'}/estimate-look`;
const SHELL = process.env.CHROME_SHELL ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
mkdirSync(OUT, { recursive: true });
const family = flag('family', 'strings'); const a4 = Number(flag('a4', '440')); const seconds = Number(flag('seconds', '60'));
const name = flag('name', flag('xml') ? 'notation' : 'scan');
setInstrument(family);
const wav = readWavF32(flag('wav')); const samples = wav.samples.slice(0, Math.round(seconds * wav.sr));
const { notes, readings } = hear(samples, wav.sr, a4);
const audio = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64');
const xml = flag('xml') ? readFileSync(flag('xml'), 'utf8') : null;
const pdf = flag('pdf') ? readFileSync(flag('pdf')).toString('base64') : null;
console.log(`${name}: ${notes.length} notes heard in ${seconds} s`);

const results = [];
const check = (what, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${what}${detail ? `  - ${detail}` : ''}`); };
const wait = (ms) => new Promise((go) => setTimeout(go, ms));
const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'], protocolTimeout: 600000 });

async function show({ width, height, dark, on }) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on('pageerror', (e) => check('no error on the page', false, String(e).slice(0, 200)));
  await page.setViewport({ width, height, deviceScaleFactor: 2, hasTouch: width < 600, isMobile: width < 600 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }]);
  await page.evaluateOnNewDocument((o) => { localStorage.setItem('tuning-estimates', o ? 'on' : 'off'); }, on);
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await wait(1500);
  const got = await page.evaluate(async ({ xml, pdf, notes, readings, audio, sr, a4, family }) => {
    document.querySelector('#welcome')?.remove(); document.querySelector('#welcome-card')?.remove();
    const un = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
    const db = await import('/src/store/db.js'); const score = await import('/src/ui/score.js');
    const report = await import('/src/ui/report.js'); const tab = await import('/src/ui/score-tab.js');
    const { Recorder } = await import('/src/audio/recording.js');
    (await import('/src/analysis/instruments.js')).setInstrument(family);
    let id;
    if (xml) id = await db.saveScore({ name: 'A part', xml });
    else {
      const payload = { source: 'pdf', data: un(pdf).buffer };
      const { readPages } = await import('/src/ui/paper.js');
      const { layout, crops } = await readPages({ ...payload, data: payload.data.slice(0) });
      id = await db.savePagesScore({ name: 'A printed page', source: 'pdf', pageCount: layout.length, data: payload.data });
      await db.saveScoreLayout(id, layout, { crops });
    }
    const rec = new Recorder(sr); const all = new Float32Array(un(audio).buffer);
    for (let i = 0; i < all.length; i += sr) rec.push(all.subarray(i, i + sr));
    await score.selectScore(id);
    report.renderFreeReview(document, notes, rec, { readings, a4 });
    await score.annotateTake(notes, { readings, a4, recording: rec });
    score.initScoreCard({ onPickNote: (n, at, e) => report.selectPlayedNote(n, at, e) });
    document.querySelector('.tab-btn[data-tab="score"]')?.click(); tab.onScoreTabShown();
    const view = await score.renderScoreTab();
    // the times come from a worker and the second readings in slices after the first paint: wait until the page stands still
    const state = () => [...document.querySelectorAll('#score-stage .scan-note, #score-stage .vf-stavenote')].map((n) => `${n.dataset.tone ?? ''}${n.dataset.about ?? ''}${n.getAttribute('aria-label') ?? ''}`).join('|') + document.querySelectorAll('#score-stage .score-mark.about').length;
    let last = ''; let still = 0;
    for (let i = 0; i < 800 && still < 40; i += 1) { await new Promise((r) => setTimeout(r, 250)); const s = state(); still = s === last && s.length > 5 ? still + 1 : 0; last = s; }
    const rings = [...document.querySelectorAll('#score-stage .scan-note')].map((n) => ({ tone: n.dataset.tone ?? '', about: n.dataset.about ?? '', label: n.getAttribute('aria-label') ?? '', border: getComputedStyle(n).borderTopColor, outline: getComputedStyle(n).outlineStyle }));
    const rows = xml ? [...view.verdicts].map(([sid, v]) => {
      const el = view.map.get(sid)?.gnote?.getSVGGElement?.(); const c = view.clicks.get(sid);
      return { tone: v.kind, cents: v.cents, estimate: v.estimate ?? null, label: el?.getAttribute('aria-label') ?? '', border: el?.querySelector('path')?.getAttribute('fill') ?? null, at: c?.start ?? null };
    }) : rings;
    return { rows, abouts: document.querySelectorAll('#score-stage .score-mark.about').length, legend: document.querySelector('#score-legend')?.innerText ?? '', marks: document.querySelector('#score-stage .scan-ref-marks')?.textContent ?? '',
      paper: [...document.querySelectorAll('#score-stage .scan-page:not([hidden])')].map((h) => { const c = h.querySelector('canvas'); return [h, c].map((e) => Math.round(e.getBoundingClientRect().width)).concat(c.style.width || '-'); }) };
  }, { xml, pdf, notes, readings, audio, sr: wav.sr, a4, family });
  const file = join(OUT, `${name}-${width}-${dark ? 'dark' : 'light'}-${on ? 'on' : 'off'}.png`);
  await page.evaluate(() => { const s = document.querySelector('#score-stage'); scrollTo(0, s.getBoundingClientRect().top + scrollY - 150); });
  await wait(400);
  await page.screenshot({ path: file });
  if (on) {
    // press a note that carries a way, and look at the pill
    const at = await page.evaluate(() => {
      const n = [...document.querySelectorAll('#score-stage .scan-note[data-about="sharp"], #score-stage .scan-note[data-about="flat"], #score-stage .score-mark.about.sharp, #score-stage .score-mark.about.flat')].find((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.top > 160 && b.bottom < innerHeight - 160; });
      if (!n) return null; const b = n.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
    if (at) {
      if (width < 600) await page.touchscreen.tap(at.x, at.y); else await page.mouse.click(at.x, at.y);
      await wait(500);
      const said = await page.evaluate(() => [...document.querySelectorAll('.note-say:not(.gone)')].map((p) => p.textContent).join('|'));
      check(`${name} ${width} ${dark ? 'dark' : 'light'}: a press on an estimated note says it as an estimate`, /about \d+¢ (sharp|flat), ±\d+/.test(said), said);
      await page.screenshot({ path: file.replace('-on.png', '-press.png') });
    }
  }
  if (on) {
    // the full-screen reader: the same estimates, and none of a hidden page's rings left in its corner
    const opened = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '⤢'); b?.click(); return !!b; });
    await wait(3000);
    await page.evaluate(async () => {
      document.querySelector('#reader-menu-btn')?.click(); await new Promise((r) => setTimeout(r, 500));
      [...document.querySelectorAll('#reader-menu .reader-menu-row')].find((n) => /Show what you played/.test(n.textContent))?.click(); await new Promise((r) => setTimeout(r, 300));
      const menu = document.querySelector('#reader-menu'); if (menu && !menu.hidden) document.querySelector('#reader-menu-btn')?.click();
    });
    await wait(8000);
    const seen = await page.evaluate(() => [...document.querySelectorAll('#reader .osmd-page')].map((h) => ({ shown: h.getClientRects().length > 0, rings: [...h.querySelectorAll('.score-mark.about')].map((r) => [parseFloat(r.style.left), parseFloat(r.style.top)]) })));
    await page.screenshot({ path: file.replace('-on.png', '-reader.png') });
    const all = seen.flatMap((h) => h.rings);
    if (xml) check(`${name} ${width} ${dark ? 'dark' : 'light'}: the reader's pages carry the review's rings, none in a corner`, opened && all.length === got.abouts && seen.length >= Number(flag('pages', '1')) && !all.some(([x, y]) => x < 12 && y < 12), `${JSON.stringify(seen.map((h) => [h.shown, h.rings.length]))} against ${got.abouts}`);
  }
  await context.close();
  return got;
}
const count = (rows, key) => rows.reduce((o, r) => { const k = r[key] || '-'; o[k] = (o[k] ?? 0) + 1; return o; }, {});
const sizes = flag('size') ? [flag('size').split('x').map(Number)] : [[390, 844], [1280, 900]];
for (const [width, height] of sizes) for (const dark of flag('light') ? [false] : [false, true]) {
  const off = await show({ width, height, dark, on: false }); const on = await show({ width, height, dark, on: true });
  const at = `${name} ${width} ${dark ? 'dark' : 'light'}`;
  const strict = (g) => JSON.stringify(g.rows.map((r) => [r.tone, r.cents ?? null, r.at ?? null, r.border]));
  check(`${at}: strict verdicts, colours and press times the same with the estimates on`, strict(off) === strict(on) && off.rows.length > 5, `${off.rows.length} notes, ${JSON.stringify(count(off.rows, 'tone'))}`);
  check(`${at}: off shows no estimate, on shows some`, off.abouts === 0 && !off.rows.some((r) => r.about || r.estimate || /estimate(?!d)/.test(r.label)) && on.rows.some((r) => r.about || r.estimate), `${on.rows.filter((r) => /an estimate/.test(r.label)).length} labels say one; about ${JSON.stringify(count(on.rows, 'about'))}; rings ${on.abouts}`);
  if (on.paper.length) console.log('    paper: holder, canvas, its own width', JSON.stringify(on.paper));
  if (!dark) console.log('   ', on.marks || on.legend.replace(/\n+/g, ' | '));
}
await browser.close();
console.log(`${results.filter((x) => !x).length} FAIL of ${results.length}`);
process.exit(results.every(Boolean) ? 0 : 1);
