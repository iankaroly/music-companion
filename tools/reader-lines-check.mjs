// ONE STAFF LINE AT A TIME ON A PHONE (Ian's choice 2026-12-06; wave4 ui-polish item 5).
//
// A scan read on a 390 px phone used to show the whole page shrunk to the width: ~13 systems, a staff space of a few pixels.
// Now the reader shows ONE system, the full width of the glass; the existing turns move from system to system, playback
// follows band to band, and the whole page is one button away. Desktop (1280) and the iPad are unchanged.
//
//   PORT=5199 node tools/reader-lines-check.mjs        (SHOTS=/dir writes screenshots, tag SHOT_TAG=before|after)
import { readFile } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';

const APP = process.env.APP ?? `http://localhost:${process.env.PORT ?? '5199'}`;
const SHELL = process.env.CHROME_SHELL
  ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/`
    + 'mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const SHOTS = process.env.SHOTS ?? null;
const TAG = process.env.SHOT_TAG ?? 'run';
const font = (await readFile(new URL('./fonts/Bravura.otf', import.meta.url))).toString('base64');
const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SYSTEMS = 6;

const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const errors = [];

// One viewport: engrave a 2-page scan, read it, open it on the reader. Returns the page and the row id.
async function session(width, height, touch) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(APP, { waitUntil: 'load' });
  await wait(1500);
  await page.evaluate(() => { document.querySelector('#welcome')?.remove(); document.querySelector('#welcome-card')?.remove(); });
  const id = await page.evaluate(async ({ b64, systems }) => {
    const { engravePart } = await import('/src/fixtures/engraved-page.js');
    const { scoreId } = await engravePart({ base64: b64, name: 'Lines', pages: 2, systems, perSystem: 8, space: 13 });
    const S = await import('/src/ui/score.js');
    await S.selectScore(scoreId);
    await S.measurePages(scoreId);
    return scoreId;
  }, { b64: font, systems: SYSTEMS });
  return { page, id };
}

const openIt = (page, id) => page.evaluate(async (scoreId) => {
  const { listScores } = await import('/src/store/db.js');
  const row = (await listScores()).find((r) => r.id === scoreId);
  const { openReader } = await import('/src/ui/reader.js');
  await openReader(row);
  await new Promise((r) => setTimeout(r, 1500));
}, id);

// The staff space on the glass, measured off the visible canvas's own pixels (first five staff lines), in css px.
const staffSpace = (page) => page.evaluate(() => {
  const node = [...document.querySelectorAll('#reader-sheet .reader-paper')].find((n) => !n.hidden);
  const cv = node.querySelector('canvas');
  const g = cv.getContext('2d');
  const cssPerPx = cv.getBoundingClientRect().width / cv.width;
  const x = Math.floor(cv.width * 0.5);
  const col = g.getImageData(x, 0, 1, cv.height).data;
  const lines = [];
  for (let y = 0; y < cv.height; y++) {
    if (col[y * 4] < 140 && col[y * 4 + 1] < 140) { if (lines.length && y - lines.at(-1).end <= 2) lines.at(-1).end = y; else lines.push({ start: y, end: y }); }
  }
  return lines.length >= 5 ? ((lines[4].start - lines[0].start) / 4) * cssPerPx : 0;
});

// What is on the glass: the visible band's canvas box and the staff size on it, from the layout the reader holds.
const look = (page) => page.evaluate(async () => {
  const { readerState } = await import('/src/ui/reader.js');
  const st = readerState();
  const node = [...document.querySelectorAll('#reader-sheet .reader-paper')].find((n) => !n.hidden);
  const cv = node?.querySelector('canvas');
  const b = cv?.getBoundingClientRect();
  return {
    st, bands: st.pagesKnown, count: document.querySelector('#reader-count')?.textContent,
    w: b?.width ?? 0, h: b?.height ?? 0, left: b?.left ?? 0, top: b?.top ?? 0,
    lines: st.lines, rect: st.band,
  };
});
const tapAt = async (page, x, y) => { await page.touchscreen.tap(x, y); await wait(500); };
const showBar = (page) => page.evaluate(() => document.querySelector('#reader')?.classList.contains('bare'));

// ------------------------------- phone ------------------------------------
// readerHalves=off: one whole system per band (the first phone view); readerLines=off: the whole page.
const spaceOf = async (page, id, flags) => {
  await page.evaluate(async (f) => {
    localStorage.removeItem('readerLines'); localStorage.removeItem('readerHalves');
    for (const [k, v] of Object.entries(f)) localStorage.setItem(k, v);
    const r = await import('/src/ui/reader.js'); r.close();
  }, flags);
  await openIt(page, id);
  return staffSpace(page);
};
{
  const { page, id } = await session(390, 844, true);
  const wholePage = await spaceOf(page, id, { readerLines: 'off' });
  const system = await spaceOf(page, id, { readerHalves: 'off' });
  const lineView = await spaceOf(page, id, {});
  const a = await look(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/390-${TAG}-open.png` });
  // (The page reader finds a false head beside the barline of one system of this fixture, and a barline next to a head is
// taken for a stem, so that one system stays whole: 23, not 24.)
  const SYS = 2 * SYSTEMS;
  check('phone: each system with a barline is cut into two bands (12 systems -> 23-24 screens)', a.bands >= SYS + SYS - 2 && a.bands <= 2 * SYS, `${a.bands} bands for ${SYS} systems`);
  check('phone: the half fills the width of the glass', a.w >= 390 * 0.95, `canvas ${Math.round(a.w)} px wide`);
  check('phone: the half is one system tall at most, not the page', a.h < 844 * 0.45, `canvas ${Math.round(a.h)} px tall`);
  await wait(500);
  const peek = await page.evaluate(() => {
    const e = [...document.querySelectorAll('#reader-sheet .reader-paper')].find((n) => !n.hidden)?.querySelector('.line-peek');
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, h: r.height, op: Number(getComputedStyle(e).opacity), cw: e.querySelector('canvas').width };
  });
  check('phone: the next screen is shown dimmed under the band (fills the grey), on the glass', !!peek && peek.op < 0.6 && peek.top >= a.top + a.h && peek.bottom <= 844 && peek.h > 40 && peek.cw > 0, JSON.stringify(peek));
  check('phone: the counter says which line and which half', /^line 1 of 12 · 1st half$/.test(a.count ?? ''), a.count);
  check('phone: the half is ~1.8x the notes of the whole system (>= 1.6x) and of the whole page',
    wholePage > 0 && system > 0 && lineView >= 1.6 * system && lineView >= 1.6 * wholePage,
    `staff space px: whole page ${wholePage.toFixed(1)}, system ${system.toFixed(1)}, half ${lineView.toFixed(1)} (${(lineView / system).toFixed(2)}x)`);
  results.portraitSpace = { wholePage, system, half: lineView };
  console.log(`STAFFSPACE portrait whole-page=${wholePage.toFixed(2)} system=${system.toFixed(2)} half=${lineView.toFixed(2)}`);

  // the band's rect is only the half: first half starts left of the cut, second half ends at the right edge of the music
  const r1 = a.rect;
  await tapAt(page, 390 * 0.9, 420);
  const b = await look(page);
  check('phone: a tap on the right third moves to the second half of the same line', /^line 1 of 12 · 2nd half$/.test(b.count ?? ''), b.count);
  check('phone: ...and the second half is the right part of the system', b.rect.x > r1.x + r1.w * 0.5 - 0.02 && b.rect.y === r1.y, `x ${r1.x.toFixed(2)}..${(r1.x + r1.w).toFixed(2)} then ${b.rect.x.toFixed(2)}..${(b.rect.x + b.rect.w).toFixed(2)}`);
  await tapAt(page, 390 * 0.9, 420);
  const b2 = await look(page);
  check('phone: next tap is the first half of the next line', /^line 2 of 12 · 1st half$/.test(b2.count ?? ''), b2.count);
  await tapAt(page, 390 * 0.1, 420);
  await tapAt(page, 390 * 0.1, 420);
  const c = await look(page);
  check('phone: the left third goes back half by half', /^line 1 of 12 · 1st half$/.test(c.count ?? ''), c.count);
  // run to the end of page 1 and onto page 2
  for (let i = 0; i < 40 && !/^line 7 /.test((await look(page)).count ?? ''); i++) await tapAt(page, 390 * 0.9, 420);
  const d = await look(page);
  check('phone: past the last half of page 1 comes the first half of page 2', /^line 7 of 12 · 1st half$/.test(d.count ?? ''), d.count);

  // the whole page, one button away
  await page.evaluate(() => document.querySelector('#reader')?.classList.remove('bare'));
  const btn = await page.$('#reader-lines');
  check('phone: the bar has a button for the whole page', !!btn && await btn.evaluate((e) => !e.hidden && e.getBoundingClientRect().width > 0));
  await btn?.evaluate((e) => e.click());
  await wait(1500);
  const e = await look(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/390-${TAG}-whole.png` });
  check('phone: the whole page has no dimmed next screen', e.bands === 2 && !(await page.evaluate(() => !!document.querySelector('#reader-sheet .reader-paper:not([hidden]) .line-peek'))));
  check('phone: pressing it shows the whole page (2 bands, one per page)', e.bands === 2 && /^p\. 2 of 2$/.test(e.count ?? ''), `${e.bands} bands, ${e.count}`);
  await btn?.evaluate((x) => x.click());
  await wait(1500);
  const f = await look(page);
  check('phone: pressing it again comes back to the line, on the same page', f.bands === a.bands && /^line (7|8|9|10|11|12) of 12 · /.test(f.count ?? ''), f.count);
  await page.close();
}

// ----------------- a page with no barline found stays whole-system bands -----------------
{
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(APP, { waitUntil: 'load' });
  await wait(1500);
  await page.evaluate(() => { document.querySelector('#welcome')?.remove(); document.querySelector('#welcome-card')?.remove(); });
  const id = await page.evaluate(async ({ b64, systems }) => {
    const { engravePart } = await import('/src/fixtures/engraved-page.js');
    const { scoreId } = await engravePart({ base64: b64, name: 'No bars', pages: 2, systems, perSystem: 4, space: 13 });
    const S = await import('/src/ui/score.js');
    await S.selectScore(scoreId);
    await S.measurePages(scoreId);
    return scoreId;
  }, { b64: font, systems: SYSTEMS });
  await openIt(page, id);
  const a = await look(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/390-${TAG}-nobars.png` });
  check('no barline: every system stays one whole band (12 systems, 12 bands)', a.bands === 2 * SYSTEMS, `${a.bands} bands`);
  check('no barline: the counter has no half in it', /^line 1 of 12$/.test(a.count ?? ''), a.count);
  await page.close();
}

// ------------------------- rings, pill, follow, on a band --------------------------
{
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(APP, { waitUntil: 'load' });
  await wait(1500);
  await page.evaluate(() => { document.querySelector('#welcome')?.remove(); document.querySelector('#welcome-card')?.remove(); });
  const id = await page.evaluate(async ({ b64, systems }) => {
    const { engravePart, takeFromWritten } = await import('/src/fixtures/engraved-page.js');
    const { scoreId, written } = await engravePart({ base64: b64, name: 'Lines take', pages: 1, systems, perSystem: 8, space: 13 });
    const notes = takeFromWritten(written, { from: 0, count: 40, spacing: 0.35, sounding: 0.3 });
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
    const { listScores } = await import('/src/store/db.js');
    const row = (await listScores()).find((r) => r.id === scoreId);
    const { openReader } = await import('/src/ui/reader.js');
    await openReader(row, { take: { notes, readings, a4: 440 } });
    await new Promise((r) => setTimeout(r, 2500));
    return scoreId;
  }, { b64: font, systems: SYSTEMS });
  const onGlass = () => page.evaluate(async () => {
    const { paperPairing, readerState } = await import('/src/ui/reader.js');
    const P = paperPairing();
    const node = [...document.querySelectorAll('#reader-sheet .reader-paper')].find((n) => !n.hidden);
    const b = node.querySelector('canvas').getBoundingClientRect();
    const inside = P.screen.map((s, i) => (s ? { i, x: s.x, y: s.y } : null)).filter(Boolean);
    return { heads: P.heads, placed: P.placed, inside, box: { l: b.left, t: b.top, r: b.right, b: b.bottom }, count: document.querySelector('#reader-count')?.textContent, lines: readerState().lines };
  });
  const g = await onGlass();
  check('take: the reader holds the take against the scan (rings placed)', g.placed && g.heads >= 40, `${g.heads} heads, placed ${g.placed}`);
  check('take: this is the line view', g.lines === true, g.count);
  check('take: only the heads of the line on the glass have a place, and all inside the band',
    g.inside.length >= 3 && g.inside.length <= 6 && g.inside.every((h) => h.x >= g.box.l && h.x <= g.box.r && h.y >= g.box.t && h.y <= g.box.b),
    `${g.inside.length} heads on this band of ${g.heads}`);
  // a press on a head: the pill comes up beside it, on the glass and clear of the notes' own staff
  const h = g.inside[1];
  await page.touchscreen.tap(h.x, h.y);
  await wait(700);
  const pill = await page.evaluate(() => {
    const e = document.querySelector('.note-say:not(.gone)');
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { text: e.textContent, l: r.left, r: r.right, t: r.top, b: r.bottom };
  });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/390-${TAG}-press.png` });
  check('take: a press on a note on the band answers with a pill, on the glass', !!pill && pill.l >= 0 && pill.r <= 390 && pill.t >= 0 && pill.b <= 844, JSON.stringify(pill));
  // the heads of the band stand on its staff: the pill must be clear of every one of them (above or below)
  const ys = g.inside.map((x) => x.y);
  check('take: ...and clear of the notes (above or below the staff, not over it)', !!pill && (pill.b <= Math.min(...ys) - 6 || pill.t >= Math.max(...ys) + 6), `pill ${Math.round(pill?.t)}-${Math.round(pill?.b)}, heads ${Math.round(Math.min(...ys))}-${Math.round(Math.max(...ys))}`);
  // every screen of the take, in order: each head with a place on a screen has the printed notehead UNDER its ring (ink at that
  // spot on the canvas), and across the screens every head is placed (none lost at the cut), the first half's and the second's.
  await page.evaluate(async () => { const R = await import('/src/ui/report.js'); if (R.takeIsPlaying?.()) R.toggleTakePlayback(); document.querySelector('.note-say')?.remove(); });
  await wait(1500);
  const inkAt = () => page.evaluate(async () => {
    const { paperPairing } = await import('/src/ui/reader.js');
    const P = paperPairing();
    const node = [...document.querySelectorAll('#reader-sheet .reader-paper')].find((n) => !n.hidden);
    const cv = node.querySelector('canvas');
    const b = cv.getBoundingClientRect();
    const g = cv.getContext('2d');
    const out = [];
    P.screen.forEach((s, i) => {
      if (!s) return;
      const cx = ((s.x - b.left) / b.width) * cv.width;
      const cy = ((s.y - b.top) / b.height) * cv.height;
      const r = Math.max(2, Math.round(cv.width / b.width * 3));
      const px = g.getImageData(Math.max(0, Math.round(cx) - r), Math.max(0, Math.round(cy) - r), 2 * r, 2 * r).data;
      let dark = 0;
      for (let k = 0; k < px.length; k += 4) if (px[k] < 110 && px[k + 1] < 110) dark++;
      out.push({ i, dark: dark / (px.length / 4) });
    });
    return out;
  });
  await page.evaluate(async () => { const r = await import('/src/ui/reader.js'); r.showPage?.(0); });
  await wait(600);
  const placedAt = new Map();
  let last = '';
  let halvesCount = 0;
  const perScreen = [];
  const halvesSeen = new Set();
  const screens = (await look(page)).bands;
  for (let step = 0; step < screens; step++) {
    await page.evaluate(async (i) => { const r = await import('/src/ui/reader.js'); await r.showPage(i); }, step);
    await wait(500);
    const now = await onGlass();
    last = now.count;
    halvesCount++;
    halvesSeen.add(/1st/.test(now.count) ? '1st' : /2nd/.test(now.count) ? '2nd' : 'whole');
    const here = await inkAt();
    perScreen.push(`${now.count}:${here.map((o) => o.i + '/' + o.dark.toFixed(1)).join(',')}`);
    for (const o of here) placedAt.set(o.i, Math.max(placedAt.get(o.i) ?? 0, o.dark));
  }
  console.log(perScreen.join('\n'));
  const ink = [...placedAt.values()];
  check('take: across the screens every head of the take gets a place (none lost at a cut)', placedAt.size >= g.heads, `${placedAt.size} of ${g.heads} heads placed over ${halvesCount} screens`);
  check('take: ...and under every ring is ink (the ring is on its own note, in either half; one head is the reader\'s own false head on a barline)', ink.length > 0 && ink.filter((d) => d <= 0.2).length <= 1, `min ink ${Math.min(...ink).toFixed(2)} over ${ink.length} heads`);
  check('take: both halves were walked', halvesSeen.has('1st') && halvesSeen.has('2nd'), [...halvesSeen].join(','));
  await page.evaluate(async () => { const r = await import('/src/ui/reader.js'); r.showPage?.(0); });
  await wait(600);
  // follow along: the take plays and the band moves with it, with no finger on the page
  await page.evaluate(async () => { const R = await import('/src/ui/report.js'); R.playTakeFrom(0); });
  const seen = new Set();
  for (let i = 0; i < 90; i++) {
    seen.add((await onGlass()).count);
    await wait(150);
  }
  await page.evaluate(async () => { const R = await import('/src/ui/report.js'); if (R.takeIsPlaying?.()) R.toggleTakePlayback(); });
  check('take: playing follows the lit note from half to half and line to line', seen.size >= 4 && [...seen].some((c) => /1st half/.test(c)) && [...seen].some((c) => /2nd half/.test(c)) && [...seen].some((c) => /line 2 /.test(c)), [...seen].join(' | '));
  await page.close();
}

// ------------------------------- landscape phone ----------------------------
{
  const { page, id } = await session(844, 390, true);
  const wholePage = await spaceOf(page, id, { readerLines: 'off' });
  const system = await spaceOf(page, id, { readerHalves: 'off' });
  const auto = await spaceOf(page, id, {});
  const a = await look(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/844-${TAG}-open.png` });
  const gain = auto / system;
  console.log(`STAFFSPACE landscape whole-page=${wholePage.toFixed(2)} system=${system.toFixed(2)} auto=${auto.toFixed(2)} (${a.bands} bands)`);
  check('landscape phone: lines on; halves exactly when a half is at least 1.3x the whole system there, else whole systems',
    a.lines === true && (a.bands >= 4 * SYSTEMS - 2 ? gain >= 1.3 : (a.bands === 2 * SYSTEMS && gain < 1.3)) && system >= wholePage * 0.99,
    `${a.bands} bands; staff space: whole page ${wholePage.toFixed(1)}, system ${system.toFixed(1)}, chosen ${auto.toFixed(1)} px (${gain.toFixed(2)}x)`);
  await page.close();
}

// ------------------------------- desktop ----------------------------------
{
  const { page, id } = await session(1280, 800, false);
  await openIt(page, id);
  const a = await look(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/1280-${TAG}-open.png` });
  check('desktop: still whole pages (no per-system bands)', a.bands === 4 && !a.lines, `${a.bands} bands (the same 4 as before this change: 2 per page)`);
  check('desktop: the counter is the old one', /^p\. 1 of 4$/.test(a.count ?? ''), a.count);
  await page.close();
}

check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
await browser.close();
const failed = results.filter((r) => !r.pass).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
