// A SCAN BEING READ SAYS SO ON THE STAND, AND THE TOUR STAYS OFF THE MUSIC.
//
// Two faults the strip reader's import (ui-checker, 2026-12-05) put in front of a first-time player at 390 wide:
//  1. The reading pass takes 17-35 s at 4x CPU and the only line about it ("reading the pages… 1 of 2") is on the Score tab,
//     behind the reader: the part on the stand looked finished while it was not.
//  2. The tour's first card ("Tap to listen… 1 of 10") sat over the freshly imported part, a third of the screen of music.
//
// So: a two-page part is stored unread (as an import stores it), opened on the reader as a new player has it (welcome done,
// the tour on its first stop) and the pass is run at 4x CPU. Every text `#reader-reading` ever holds is recorded.
//
//   PORT=5199 node tools/reader-progress-check.mjs
import { readFile } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';

const APP = process.env.APP ?? `http://localhost:${process.env.PORT ?? '5199'}`;
const SHELL = process.env.CHROME_SHELL
  ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/`
    + 'mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const SHOTS = process.env.SHOTS ?? null;
const font = (await readFile(new URL('./fonts/Bravura.otf', import.meta.url))).toString('base64');
const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(APP, { waitUntil: 'load' });
await wait(1500);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /start playing/i.test(b.textContent))?.click());
await wait(700);

const shown = (sel) => page.evaluate((s) => {
  const e = document.querySelector(s);
  if (!e) return false;
  const r = e.getBoundingClientRect();
  return getComputedStyle(e).display !== 'none' && r.width > 0 && r.height > 0;
}, sel);
check('the tour is up on its first stop', await shown('#tour-card')
  && (await page.$eval('#tour-count', (e) => e.textContent)) === '1 of 10');

const id = await page.evaluate(async ({ b64 }) => {
  const { engravePart } = await import('/src/fixtures/engraved-page.js');
  const { scoreId } = await engravePart({ base64: b64, name: 'Progress', pages: 2, systems: 6, perSystem: 8, space: 13 });
  window.__lines = [];
  new MutationObserver(() => {
    const t = document.querySelector('#reader-reading')?.textContent;
    if (t && window.__lines.at(-1) !== t) window.__lines.push(t);
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
  const { listScores } = await import('/src/store/db.js');
  const row = (await listScores()).find((r) => r.id === scoreId);
  const { openReader } = await import('/src/ui/reader.js');
  await openReader(row);
  return scoreId;
}, { b64: font });
const cdp = await page.createCDPSession();
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
await page.evaluate((scoreId) => { window.__pass = import('/src/ui/score.js').then((S) => S.measurePages(scoreId)); }, id);

let sawPill = false, tourOver = false, midShot = false;
for (let i = 0; i < 400; i++) {
  if (await shown('#reader-reading')) {
    sawPill = true;
    if (SHOTS && !midShot) { midShot = true; await page.screenshot({ path: `${SHOTS}/reading.png` }); }
  }
  if (await shown('#tour-card')) tourOver = true;
  if (await page.evaluate(() => window.__pass && Promise.race([window.__pass.then(() => true), new Promise((r) => setTimeout(() => r(false), 50))]))) break;
  await wait(100);
}
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
await wait(500);
const lines = await page.evaluate(() => window.__lines);
check('the reader says which page is being read', lines.some((l) => /^Reading page 1 of 2/.test(l)), JSON.stringify(lines));
check('...and moves on to the second', lines.some((l) => /^Reading page 2 of 2/.test(l)));
check('the line was on screen while it ran', sawPill);
check('the line is gone when the pass is done', !(await shown('#reader-reading')));
check('the tour card was never on screen over the reader', !tourOver);
if (SHOTS) await page.screenshot({ path: `${SHOTS}/reader-after.png` });

// Escape closes the PART, and the tour (waiting behind it) is still there, on its first stop, once the part is shut.
await page.keyboard.press('Escape');
await wait(500);
check('Escape closed the part', await page.evaluate(() => document.querySelector('#reader')?.hidden === true));
check('the tour is back on the same stop after the part is closed', await shown('#tour-card')
  && (await page.$eval('#tour-count', (e) => e.textContent)) === '1 of 10');
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
await browser.close();
const failed = results.filter((r) => !r.pass).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
