// THE FIRST PRESS ON A SCAN SHOWS THE APP IS WORKING FOR AS LONG AS IT IS.
//
// The first press on a scanned page has to wait for the note times (ui/scan-times.js: a worker, ~4 s for a real take at the
// default aligner, MEASURED on the design page 2218 at 390: tap to sound 4256 ms). "Finding the notes..." was drawn beside
// the note and faded after 1.8 s, so about 2.2 s of that wait showed nothing at all - a press that looks as if it did not
// land. Now the line stays, with a spinner, until the answer comes, and goes the moment it does.
//
// Held to a fixed length here, not to the machine's speed: the worker is given the question 3.5 s late (Worker.postMessage
// wrapped for the scan-clicks worker), so the wait is the same on any laptop. The press is a real tap on a ring.
//
//   PORT=5199 node tools/first-press-check.mjs        (SHOTS=/dir writes the screenshots)
import { readFile } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';

const APP = process.env.APP ?? `http://localhost:${process.env.PORT ?? '5199'}`;
const SHELL = process.env.CHROME_SHELL
  ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/`
    + 'mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const SHOTS = process.env.SHOTS ?? null;
const HELD = 3500;
const font = (await readFile(new URL('./fonts/Bravura.otf', import.meta.url))).toString('base64');
const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.evaluateOnNewDocument((held) => {
  const W = window.Worker;
  window.Worker = class extends W {
    constructor(url, o) { super(url, o); this.__url = String(url); }
    postMessage(m, ...rest) {
      if (/scan-clicks-worker/.test(this.__url)) { setTimeout(() => super.postMessage(m, ...rest), held); return undefined; }
      return super.postMessage(m, ...rest);
    }
  };
}, HELD);
await page.goto(APP, { waitUntil: 'load' });
await wait(1500);
await page.evaluate(() => { document.querySelector('#welcome')?.remove(); document.querySelector('#welcome-card')?.remove(); });

await page.evaluate(async ({ b64 }) => {
  const { engravePart, takeFromWritten } = await import('/src/fixtures/engraved-page.js');
  const { scoreId, written } = await engravePart({ base64: b64, name: 'First press', pages: 1, systems: 5, perSystem: 8, space: 13 });
  const notes = takeFromWritten(written, { from: 0, count: 30, spacing: 0.35, sounding: 0.3 });
  const readings = notes.map((n) => ({ time: n.start, frequency: n.frequency, confidence: 0.95, rms: 0.05, midi: n.midi, cents: n.cents }));
  const seconds = Math.ceil(notes.at(-1).end) + 1;
  const audio = new Float32Array(44100 * seconds);
  for (const n of notes) {
    for (let i = Math.floor(n.start * 44100); i < Math.min(audio.length, Math.floor(n.end * 44100)); i++) audio[i] = 0.2 * Math.sin(2 * Math.PI * n.frequency * i / 44100);
  }
  const { Recorder } = await import('/src/audio/recording.js');
  const rec = new Recorder(44100);
  rec.push(audio);
  const S = await import('/src/ui/score.js');
  const { renderFreeReview } = await import('/src/ui/report.js');
  await S.selectScore(scoreId);
  await S.measurePages(scoreId);
  renderFreeReview(document, notes, rec, { readings, a4: 440 });
  document.querySelector('.tab-btn[data-tab="score"]')?.click();
  await new Promise((r) => setTimeout(r, 400));
  await S.annotateTake(notes, { readings, a4: 440, recording: rec });
  for (let i = 0; i < 40 && !document.querySelectorAll('#score-stage .scan-note').length; i++) await new Promise((r) => setTimeout(r, 250));
}, { b64: font });
const rings = await page.evaluate(() => document.querySelectorAll('#score-stage .scan-note').length);
check('the review is up with rings on the page', rings > 5, `${rings} rings`);

const spot = await page.evaluate(async () => {
  const ring = [...document.querySelectorAll('#score-stage .scan-note')][4];
  ring.scrollIntoView({ block: 'center', behavior: 'instant' });
  await new Promise((r) => setTimeout(r, 200));
  const b = ring.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
});
const sample = () => page.evaluate(() => {
  const p = document.querySelector('.note-say:not(.gone)');
  return { text: p?.textContent ?? null, busy: !!p?.classList.contains('busy'), h: document.documentElement.scrollHeight };
});
const h0 = (await sample()).h;
const t0 = Date.now();
await page.touchscreen.tap(spot.x, spot.y);
const line = [];
let shot = false;
while (Date.now() - t0 < HELD + 3000) {
  const s = await sample();
  line.push({ ms: Date.now() - t0, ...s });
  if (SHOTS && !shot && Date.now() - t0 > 2800) { shot = true; await page.screenshot({ path: `${SHOTS}/first-press-3s.png` }); }
  await wait(100);
}
const upTo = (ms) => line.filter((l) => l.ms >= 200 && l.ms <= ms);
const empty = upTo(HELD - 200).filter((l) => !l.text);
check('"Finding the notes…" is up straight after the tap', line.find((l) => l.ms < 500 && /Finding the notes/.test(l.text ?? '')) !== undefined,
  JSON.stringify(line.slice(0, 2)));
check('...and is still up at every sample until the times are in (no stretch of nothing)', empty.length === 0,
  `${empty.length} of ${upTo(HELD - 200).length} samples from 0.2 s to ${HELD - 200} ms had no line${empty.length ? `, first at ${empty[0].ms} ms` : ''}`);
check('...and carries the busy spinner while it waits', upTo(HELD - 200).every((l) => !l.text || l.busy));
const after = line.filter((l) => l.ms > HELD + 1800);
check('no "working" line is left once the answer has come', after.every((l) => !l.busy), JSON.stringify(after.slice(-1)));
// (what the page does when the answer lands - the review's legend line comes in - is the review's own, not this line's)
check('the page did not change height while the line is up', upTo(HELD - 200).every((l) => l.h === h0),
  `${h0} px, saw ${[...new Set(upTo(HELD - 200).map((l) => l.h))]}`);
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
await browser.close();
const failed = results.filter((r) => !r.pass).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
