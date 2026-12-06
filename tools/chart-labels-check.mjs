// THE PITCH GRAPH'S NOTE NAMES MUST NOT LAND ON EACH OTHER.
//
// The overview graph labels its rows with note names (pitch-chart.js). A semitone is a few pixels on a phone-sized graph and
// the rule picked rows by NAME (every C, D and G, naturals when there is room) and never by distance, so E4/F4 and B4/C5 -
// one semitone apart - and C3/D3 drew their text over each other (390 wide: "C5/B4, F4/E4, D3/C3").
//
// A take with a wide range is put up as a free review at 390 and at 1280 wide, every note name the graph draws is read off
// the canvas (fillText is wrapped), and the rows are compared: no two names closer than the text is tall.
//
//   PORT=5199 node tools/chart-labels-check.mjs        (SHOTS=/dir writes the graph's screenshot)
import puppeteer from 'puppeteer-core';

const APP = process.env.APP ?? `http://localhost:${process.env.PORT ?? '5199'}`;
const SHELL = process.env.CHROME_SHELL
  ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/`
    + 'mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const SHOTS = process.env.SHOTS ?? null;
const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox'] });
for (const [width, height] of [[390, 844], [1280, 800]]) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 2, hasTouch: width < 600, isMobile: width < 600 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.evaluateOnNewDocument(() => {
    const draw = CanvasRenderingContext2D.prototype.fillText;
    window.__names = [];
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
      if (/^[A-G][#b]?-?\d$/.test(String(text)) && this.textAlign === 'right') window.__names.push({ text: String(text), x, y });
      return draw.call(this, text, x, y, ...rest);
    };
  });
  await page.goto(APP, { waitUntil: 'load' });
  await wait(1500);
  await page.evaluate(() => {
    document.querySelector('#welcome')?.remove();
    document.querySelector('#welcome-card')?.remove();
  });
  // D3 up to C5 and down again: the range that produced the overlaps, one note a step apart.
  const placed = await page.evaluate(async () => {
    const run = [50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62, 60, 59, 57, 55, 53, 52, 50, 62, 74, 76, 77, 79];
    const notes = run.map((midi, i) => ({
      midi, name: '', cents: ((i * 29) % 41) - 20, start: 0.5 + i * 0.4, end: 0.8 + i * 0.4, frequency: 440 * 2 ** ((midi - 69) / 12),
    }));
    const readings = notes.map((n) => ({ time: n.start + 0.1, frequency: n.frequency, confidence: 0.95, rms: 0.05, midi: n.midi, cents: n.cents }));
    const audio = new Float32Array(44100 * 15);
    const { Recorder } = await import('/src/audio/recording.js');
    const rec = new Recorder(44100);
    rec.push(audio);
    const { renderFreeReview } = await import('/src/ui/report.js');
    document.querySelector('.tab-btn[data-tab="analyze"]')?.click();
    renderFreeReview(document, notes, rec, { readings, a4: 440 });
    await new Promise((r) => setTimeout(r, 800));
    const canvas = document.querySelector('#pitch-chart');
    canvas?.scrollIntoView({ block: 'center', behavior: 'instant' });
    return { have: !!canvas, h: canvas?.getBoundingClientRect().height };
  });
  check(`${width}: the graph is up`, placed.have, `${placed.h}px tall`);
  // the last draw's labels: a name drawn twice at the same row is one repaint, not two labels
  const names = await page.evaluate(() => {
    const last = new Map();
    for (const n of window.__names) last.set(n.text, n.y);
    return [...last].map(([text, y]) => ({ text, y })).sort((a, b) => a.y - b.y);
  });
  let tight = null;
  for (let i = 1; i < names.length; i++) {
    const gap = names[i].y - names[i - 1].y;
    if (!tight || gap < tight.gap) tight = { gap, a: names[i - 1].text, b: names[i].text };
  }
  check(`${width}: no two note names closer than the text is tall (11 px)`, !!tight && tight.gap >= 11,
    `${names.length} names (${names.map((n) => n.text).join(' ')}); closest ${tight ? `${tight.a}/${tight.b} ${tight.gap.toFixed(1)} px` : 'n/a'}`);
  check(`${width}: some names are still drawn`, names.length >= 4, String(names.length));
  if (SHOTS) {
    const box = await page.evaluate(() => { const r = document.querySelector('#pitch-chart')?.getBoundingClientRect(); return r && { x: r.x, y: r.y, width: r.width, height: r.height }; });
    if (box) await page.screenshot({ path: `${SHOTS}/chart-${width}.png`, clip: { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(width, box.width), height: box.height } });
  }
  check(`${width}: no page errors`, errors.length === 0, errors.join(' | ').slice(0, 200));
  await page.close();
}
await browser.close();
const failed = results.filter((r) => !r.pass).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
