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
// A FRESH PROFILE PER VIEWPORT: one browser profile shares localStorage, and a readerLines/readerHalves override stored by
// one session leaked into the next.
const freshPage = async () => (await browser.createBrowserContext()).newPage();
async function session(width, height, touch) {
  const page = await freshPage();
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
// the bottom of the reader's bar (tab strip + tool row) where it stands when shown, whether it is shown or not
const barBottom = (page) => page.evaluate(() => {
  const bar = document.querySelector('#reader-top');
  return bar ? (parseFloat(getComputedStyle(bar).top) || 0) + bar.offsetHeight : 0;
});
// The first and second half of the line on the glass show the whole system: from the stave's own left end (clef, key,
// time) to past its last barline (a final double bar, repeat dots). In the page's 0-1 terms, from the reader's own layout.
const showsEnds = (st) => {
  const s = st.stave;
  if (!s || !st.band) return { ok: false, why: 'no stave' };
  const left = Number.isFinite(s.edge) ? s.edge : 0;
  const lastBar = s.bars.length ? Math.max(...s.bars) : null;
  const right = lastBar !== null && lastBar >= s.last ? lastBar + 0.5 * s.space : 0.999;
  return { left, right, from: st.band.x, to: st.band.x + st.band.w, part: st.part };
};
// rings on the glass that a rectangle covers: every head with a place, a ring of radius r round it
const covered = (rect, heads, r) => heads.filter((h) => h.x + r > rect.l && h.x - r < rect.r && h.y + r > rect.t && h.y - r < rect.b).map((h) => h.i);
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
  // WAVE 7 PHONEFILL: the grey below the band is filled with the next 2-3 screens, dimmed in order, untouchable, moving with the turn
  const peeksOf = () => page.evaluate(() => {
    const node = [...document.querySelectorAll('#reader-sheet .reader-paper')].find((n) => !n.hidden);
    return [...(node?.querySelectorAll('.line-peek') ?? [])].map((e) => {
      const r = e.getBoundingClientRect();
      const mx = r.left + r.width / 2, my = r.top + Math.min(r.height, 30) / 2;
      const hit = document.elementFromPoint(mx, my);
      return { of: Number(e.dataset.of), top: r.top, bottom: r.bottom, h: r.height, op: Number(getComputedStyle(e).opacity),
        pe: getComputedStyle(e).pointerEvents, hitsPeek: !!hit?.closest('.line-peek'), cw: e.querySelector('canvas').width };
    });
  });
  const peeks = await peeksOf();
  const lastBottom = peeks.length ? Math.max(...peeks.map((x) => x.bottom)) : a.top + a.h;
  check('phone: 2-3 next screens are shown below the band', peeks.length >= 2 && peeks.length <= 3 && peeks.every((x) => x.cw > 0), `${peeks.length} peeks`);
  check('phone: the peeks are dimmed in order (nearest ~30%, each further one lighter)',
    peeks.length >= 2 && Math.abs(peeks[0].op - 0.3) < 0.02 && peeks.every((x, i) => i === 0 || x.op < peeks[i - 1].op), JSON.stringify(peeks.map((x) => x.op)));
  check('phone: the peeks follow the band in order, none overlapping, none off the glass',
    peeks.every((x, i) => x.top >= (i ? peeks[i - 1].bottom : a.top + a.h) - 0.5 && x.bottom <= 844 + 0.5 && x.of === peeks[0].of + i), JSON.stringify(peeks.map((x) => [x.of, Math.round(x.top), Math.round(x.bottom)])));
  check('phone: empty grey below the last peek is <= 10% of the screen height', 844 - lastBottom <= 84.4, `${Math.round(844 - lastBottom)} px of 844 (${((844 - lastBottom) / 8.44).toFixed(1)}%)`);
  check('phone: the peeks take no touch (pointer-events none, nothing under a finger on them is a peek)', peeks.length > 0 && peeks.every((x) => x.pe === 'none' && !x.hitsPeek), JSON.stringify(peeks.map((x) => [x.pe, x.hitsPeek])));
  check('phone: the counter says which line and which half', /^line 1 of 12 · 1st half$/.test(a.count ?? ''), a.count);
  // REVIEW ITEM 2: the band under the bar, not centred with a third of grey above it (52da202: top 284 px at 390x844)
  const bb = await barBottom(page);
  check('phone: the band stands right under the bar (no grey third above it)', a.top >= bb - 1 && a.top <= bb + 12, `band top ${Math.round(a.top)} px, bar bottom ${Math.round(bb)} px`);
  // REVIEW ITEM 1: the first half shows the clef, the key and the time
  const e1 = showsEnds(a.st);
  check("phone: the first half starts at the stave's own left end (clef, key and time on the glass)", a.st.part === 0 && e1.from <= e1.left + 1e-3, JSON.stringify(e1));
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
  const e2 = showsEnds(b.st);
  check('phone: the second half runs past the last barline (a final double bar, repeat dots)', b.st.part === 1 && e2.to >= e2.right - 1e-3, JSON.stringify(e2));
  check('phone: ...and the second half is the right part of the system', b.rect.x > r1.x + r1.w * 0.5 - 0.02 && b.rect.y === r1.y, `x ${r1.x.toFixed(2)}..${(r1.x + r1.w).toFixed(2)} then ${b.rect.x.toFixed(2)}..${(b.rect.x + b.rect.w).toFixed(2)}`);
  await tapAt(page, 390 * 0.9, 420);
  const b2 = await look(page);
  check('phone: next tap is the first half of the next line', /^line 2 of 12 · 1st half$/.test(b2.count ?? ''), b2.count);
  const pk2 = await peeksOf();
  check('phone: two turns move the peeks on two screens (the first peek is the old third screen, still the nearest dimming)', pk2.length >= 2 && pk2[0].of === peeks[0].of + 2 && pk2[0].op === peeks[0].op, `${peeks.map((x) => x.of)} -> ${pk2.map((x) => x.of)}`);
  await tapAt(page, 390 * 0.1, 420);
  await tapAt(page, 390 * 0.1, 420);
  const c = await look(page);
  check('phone: the left third goes back half by half', /^line 1 of 12 · 1st half$/.test(c.count ?? ''), c.count);
  // run to the end of page 1 and onto page 2
  for (let i = 0; i < 40 && !/^line 7 /.test((await look(page)).count ?? ''); i++) await tapAt(page, 390 * 0.9, 420);
  const d = await look(page);
  check('phone: past the last half of page 1 comes the first half of page 2', /^line 7 of 12 · 1st half$/.test(d.count ?? ''), d.count);

  // REVIEW ITEM 4: Bigger / Smaller do nothing in the line view, so they say so (and work again on the whole page)
  const zoomRows = () => page.evaluate(async () => {
    const menu = () => document.querySelector('#reader-menu-btn');
    menu()?.click();
    await new Promise((r) => setTimeout(r, 250));
    const rows = [...document.querySelectorAll('#reader-menu .reader-menu-row')].filter((x) => /^(Bigger|Smaller)$/.test(x.querySelector('b')?.textContent ?? ''));
    const out = rows.map((x) => ({ name: x.querySelector('b').textContent, aria: x.getAttribute('aria-disabled'), title: x.title, op: Number(getComputedStyle(x).opacity) }));
    menu()?.click();
    await new Promise((r) => setTimeout(r, 250));
    return out;
  });
  const zl = await zoomRows();
  check('phone: in the line view Bigger and Smaller are shown disabled (aria-disabled, dimmed, a title saying why)',
    zl.length === 2 && zl.every((r) => r.aria === 'true' && r.title.length > 10 && r.op < 0.6), JSON.stringify(zl));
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
  const zw = await zoomRows();
  check('phone: on the whole page Bigger and Smaller are enabled again', zw.length === 2 && zw.every((r) => r.aria === null && r.op > 0.9), JSON.stringify(zw));
  await btn?.evaluate((x) => x.click());
  await wait(1500);
  const f = await look(page);
  check('phone: pressing it again comes back to the line, on the same page', f.bands === a.bands && /^line (7|8|9|10|11|12) of 12 · /.test(f.count ?? ''), f.count);
  await page.close();
}

// ----------------- a page with no barline found stays whole-system bands -----------------
{
  const page = await freshPage();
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
  const page = await freshPage();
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
  // REVIEW ITEM 7: the pill covers no ring on the glass, measured as rectangles (the old test compared the pill with the
  // heads' y span only, and passed over a pill sitting across two rings of the next line)
  const ringR = 0.62 * (await staffSpace(page)) + 2;
  const nowOn = async () => (await onGlass()).inside;
  check('take: ...and covers no ring on the glass', !!pill && covered(pill, await nowOn(), ringR).length === 0, `pill ${JSON.stringify(pill && [pill.l, pill.t, pill.r, pill.b].map(Math.round))}, covers ${JSON.stringify(pill ? covered(pill, await nowOn(), ringR) : null)}, r ${ringR.toFixed(1)}`);
  // ...and after the press has played on into the next line (follow-along turns the screen): a pill left on the glass
  // must not stand over the new line's rings (52da202: "G3 · not judged, too short" across two heads of line 2)
  await page.evaluate(async () => { const R = await import('/src/ui/report.js'); if (R.takeIsPlaying?.()) R.toggleTakePlayback(); document.querySelector('.note-say')?.remove(); const r = await import('/src/ui/reader.js'); r.showPage(1); });
  await wait(900);
  const g1 = await onGlass();
  const lastHead = g1.inside.reduce((m, h) => (h.x > m.x ? h : m), g1.inside[0]);
  await page.touchscreen.tap(lastHead.x, lastHead.y);
  // measured the moment follow-along has turned (the pill's own timer is 1.8 s, and a check that waits that long passes
  // because the pill timed out, not because it was cleared)
  for (let i = 0; i < 30 && (await onGlass()).count === g1.count; i++) await wait(100);
  await wait(120);
  const after = await onGlass();
  const pill2 = await page.evaluate(() => {
    const e = document.querySelector('.note-say:not(.gone)');
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { text: e.textContent, l: r.left, r: r.right, t: r.top, b: r.bottom };
  });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/390-${TAG}-pressturn.png` });
  check('take: a press that plays on into the next line leaves no pill over that line\'s rings',
    after.count !== g1.count && (!pill2 || covered(pill2, after.inside, ringR).length === 0),
    `${g1.count} -> ${after.count}; pill ${pill2 ? `${pill2.text} covers ${JSON.stringify(covered(pill2, after.inside, ringR))}` : 'gone'}`);
  // REVIEW ITEM 8: a turn by hand while the take plays stays turned (52da202: follow-along turned it back at the next
  // note, so the tap looked swallowed). BACK, so the music moving on by itself cannot pass it.
  const playing = await page.evaluate(async () => (await import('/src/ui/report.js')).takeIsPlaying?.());
  const t0 = after.count;
  await page.touchscreen.tap(390 * 0.07, 844 * 0.8);
  await wait(250);
  const t1 = (await onGlass()).count;
  await wait(1200);
  const t2 = (await onGlass()).count;
  check('take: a left-third tap while the take plays turns back, and the page stays turned', playing && t1 !== t0 && t2 === t1, `playing ${playing}: ${t0} -> ${t1} -> 1.2 s later ${t2}`);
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
  const screensOf = new Map();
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
    for (const o of here) screensOf.set(o.i, (screensOf.get(o.i) ?? 0) + 1);
  }
  console.log(perScreen.join('\n'));
  const ink = [...placedAt.values()];
  check('take: across the screens every head of the take gets a place (none lost at a cut)', placedAt.size >= g.heads, `${placedAt.size} of ${g.heads} heads placed over ${halvesCount} screens`);
  check('take: ...and under every ring is ink (the ring is on its own note, in either half; one head is the reader\'s own false head on a barline)', ink.length > 0 && ink.filter((d) => d <= 0.2).length <= 1, `min ink ${Math.min(...ink).toFixed(2)} over ${ink.length} heads`);
  // REVIEW ITEM 6: a head near the cut was ringed on both halves (the 0.8-space overlap); it belongs to one screen
  const twice = [...screensOf.entries()].filter(([, n]) => n !== 1);
  check('take: every head is ringed on exactly one screen (its own half, its own line)', twice.length === 0, twice.length ? `on 2+ screens: ${JSON.stringify(twice)}` : `${screensOf.size} heads, one screen each`);
  // The fixture has no notehead in the overlap, so the rule is asked directly: a head in the overlap past the cut (the
  // second half's) has no place on the first half, and has one on the second; a head of the NEXT line seen at the foot of
  // this band has no place on it either.
  const own = await page.evaluate(async () => {
    const r = await import('/src/ui/reader.js');
    r.showPage(0);
    await new Promise((k) => setTimeout(k, 600));
    const st = r.readerState();
    const rect = st.band;
    const P = r.paperPairing();
    const staff = Number.isInteger(st.system) ? st.system : 0;
    const past = { page: 0, x: (rect.own[1] + rect.x + rect.w) / 2, y: rect.y + rect.h / 2, staff };
    const below = { page: 0, x: (rect.own[0] + rect.own[1]) / 2, y: rect.y + rect.h * 0.95, staff: staff + 1 };
    const onFirst = !!P.screenOf(past.page, past.x, past.y, past);
    const nextLine = !!P.screenOf(below.page, below.x, below.y, below);
    r.showPage(1);
    await new Promise((k) => setTimeout(k, 600));
    const onSecond = !!r.paperPairing().screenOf(past.page, past.x, past.y, past);
    return { part: st.part, onFirst, onSecond, nextLine };
  });
  check('take: a head in the overlap past the cut is ringed on the second half only; a next-line head not on this band',
    own.part === 0 && !own.onFirst && own.onSecond && !own.nextLine, JSON.stringify(own));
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
  // REVIEW ITEM 9: with the bar down the top of the band is not under it
  await page.evaluate(() => document.querySelector('#reader')?.classList.remove('bare'));
  await wait(500);
  const lb = await barBottom(page);
  const la = await look(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/844-${TAG}-bar.png` });
  check('landscape phone: with the bar open the band starts below it', la.lines && la.top >= lb - 1, `band top ${Math.round(la.top)} px, bar bottom ${Math.round(lb)} px`);
  check('landscape phone: lines on; halves exactly when a half is at least 1.3x the whole system there, else whole systems',
    a.lines === true && (a.bands >= 4 * SYSTEMS - 2 ? gain >= 1.3 : (a.bands === 2 * SYSTEMS && gain < 1.3)) && system >= wholePage * 0.99,
    `${a.bands} bands; staff space: whole page ${wholePage.toFixed(1)}, system ${system.toFixed(1)}, chosen ${auto.toFixed(1)} px (${gain.toFixed(2)}x)`);
  await page.close();
}

// ------------------- REVIEW FIXES 2026-12-07 (peeks: memory, landscape inset, speed) -------------------
// The getComputedStyle answer for the reader's safe-area probe, stubbed: headless Chrome has no home indicator (env() = 0).
const stubInset = (page, px) => page.evaluate((v) => {
  const real = window.__realCS ?? window.getComputedStyle;
  window.__realCS = real;
  window.getComputedStyle = function (e, ...r) {
    const cs = real.call(window, e, ...r);
    if (!e?.style?.cssText?.includes('safe-area-inset-bottom')) return cs;
    return new Proxy(cs, { get: (t, k) => (k === 'paddingBottom' ? `${v}px` : Reflect.get(t, k)) });
  };
}, px);
const peeksNow = (page) => page.evaluate(() => {
  const node = [...document.querySelectorAll('#reader-sheet .reader-paper')].find((n) => !n.hidden);
  return [...(node?.querySelectorAll('.line-peek') ?? [])].map((e) => {
    const r = e.getBoundingClientRect();
    return { of: Number(e.dataset.of), top: r.top, bottom: r.bottom, h: r.height, cw: e.querySelector('canvas').width };
  });
});
{
  const { page, id } = await session(390, 844, true);
  // every decode started from inside showPeek, and every distinct peek canvas drawn into
  await page.evaluate(() => {
    Error.stackTraceLimit = 200;
    window.__peekDecodes = [];
    const note = (what) => { if (/showPeek/.test(new Error().stack ?? '')) window.__peekDecodes.push(what); };
    const cou = URL.createObjectURL;
    URL.createObjectURL = function (b) { if (b instanceof Blob) note('objectURL'); return cou.call(URL, b); };
    const cib = window.createImageBitmap;
    window.createImageBitmap = function (...a) { note('bitmap'); return cib.apply(window, a); };
    window.__peekCanvases = new Set();
    const di = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...a) {
      if (this.canvas?.closest?.('.line-peek')) window.__peekCanvases.add(this.canvas);
      return di.apply(this, a);
    };
  });
  await openIt(page, id);
  await wait(1200);
  // SPEED: one turn forward draws only the one new peek (two of the three already show their screen)
  await page.evaluate(() => window.__peekCanvases.clear());
  await tapAt(page, 390 * 0.9, 420);
  await wait(1200);
  const drewOnTurn = await page.evaluate(() => window.__peekCanvases.size);
  const after1 = await peeksNow(page);
  check('review fix 3: a turn forward draws only the new peek (the two already showing their screens are kept, not redrawn)', drewOnTurn <= 1 && after1.length === 3 && after1.every((x) => x.cw > 0), `${drewOnTurn} peek canvases drawn on the turn; ${after1.length} peeks shown`);
  // MEMORY: turn through the part (to the end and back), counting the peek canvases that hold pixels, anywhere
  let turns = 1;
  const counts = [null, (await look(page)).count];
  for (let i = 0; i < 22; i++) {
    await tapAt(page, 390 * 0.9, 420);
    turns += 1;
    counts.push((await look(page)).count ?? '');
  }
  for (let i = 0; i < 3; i++) { await tapAt(page, 390 * 0.1, 420); turns += 1; }
  await wait(1500);
  const live = await page.evaluate(() => {
    const all = [...document.querySelectorAll('.line-peek')];
    return { els: all.length, withPixels: all.filter((e) => e.querySelector('canvas')?.width > 0).length };
  });
  results.livePeeks = live;
  console.log(`LIVEPEEKS after ${turns} turns: ${JSON.stringify(live)}`);
  check(`review fix 1: after ${turns} turns at most 3 peek canvases hold pixels in the whole document (the old screens' are freed)`, turns >= 20 && live.withPixels <= 3 && live.els <= 3, JSON.stringify(live));
  results.counts = counts;
  // UPRIGHT keeps the home-indicator inset clear (unchanged): stubbed 34 px, the last peek ends above it
  await stubInset(page, 34);
  await tapAt(page, 390 * 0.1, 420);
  await wait(1200);
  const up = await peeksNow(page);
  check('review fix 2: upright the last peek still ends above a (stubbed) 34 px home-indicator inset', up.length >= 2 && Math.max(...up.map((x) => x.bottom)) <= 844 - 34 + 0.5, JSON.stringify(up.map((x) => [x.of, Math.round(x.top), Math.round(x.bottom)])));
  await page.close();
}
{
  // A JUMP to the last screen of page 1 (all its peeks are cut from page 2, which nobody has decoded yet): the peeks must
  // not start that decode themselves, and must still come once the look-ahead has it.
  const { page, id } = await session(390, 844, true);
  await page.evaluate(() => {
    Error.stackTraceLimit = 200;
    window.__peekDecodes = [];
    const note = (what) => { if (/showPeek/.test(new Error().stack ?? '')) window.__peekDecodes.push(what); };
    const cou = URL.createObjectURL;
    URL.createObjectURL = function (b) { if (b instanceof Blob) note('objectURL'); return cou.call(URL, b); };
    const cib = window.createImageBitmap;
    window.createImageBitmap = function (...a) { note('bitmap'); return cib.apply(window, a); };
  });
  await openIt(page, id);
  const lastOfPage1 = results.counts.reduce((at, c, i) => (/^line 6 of 12/.test(c ?? '') ? i : at), -1);
  await page.evaluate(async (k) => { const r = await import('/src/ui/reader.js'); r.showPage(k); }, lastOfPage1);
  await wait(2500);
  const cnt = (await look(page)).count;
  const pk = await peeksNow(page);
  const decodes = await page.evaluate(() => window.__peekDecodes);
  check('review fix 3: a jump onto peeks from an undecoded photograph starts no decode from the peek (the look-ahead queue decodes it)', lastOfPage1 > 0 && decodes.length === 0, `screen ${lastOfPage1} (${cnt}): ${decodes.length} decodes from showPeek ${decodes.slice(0, 3).join(',')}`);
  check('review fix 3: ...and those peeks still come, drawn, down to the foot of the glass', pk.length >= 2 && pk.every((x) => x.cw > 0) && 844 - Math.max(...pk.map((x) => x.bottom)) <= 84.4, JSON.stringify(pk.map((x) => [x.of, Math.round(x.top), Math.round(x.bottom), x.cw])));
  await page.close();
}
{
  // LANDSCAPE: the one peek is not cut by a bottom inset (viewport-fit=cover, ~21 px on a notched iPhone on its side)
  const { page, id } = await session(844, 390, true);
  // whole systems on its side (readerHalves off): a band short enough for its one peek to show at all
  await spaceOf(page, id, { readerHalves: 'off' });
  await wait(800);
  await tapAt(page, 844 * 0.9, 200);
  await wait(1200);
  const p0 = await peeksNow(page);
  await stubInset(page, 21);
  await tapAt(page, 844 * 0.9, 200);
  await tapAt(page, 844 * 0.1, 200);
  await wait(1200);
  const p1 = await peeksNow(page);
  check('review fix 2: on its side a (stubbed) 21 px bottom inset leaves the one peek as it was (not shrunk, not lost)',
    p0.length === 1 && p1.length === 1 && p0[0].of === p1[0].of && Math.abs(p1[0].h - p0[0].h) < 0.5 && p1[0].cw > 0,
    `no inset ${JSON.stringify(p0.map((x) => [x.of, Math.round(x.h)]))}, 21 px inset ${JSON.stringify(p1.map((x) => [x.of, Math.round(x.h)]))}`);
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

// ------------------------------- tablet (iPad upright) --------------------
{
  const { page, id } = await session(820, 1180, true);
  await openIt(page, id);
  const a = await look(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/820-${TAG}-open.png` });
  check('tablet 820x1180: whole pages, no dimmed screens below (phone-only)', !a.lines && !(await page.evaluate(() => !!document.querySelector('.line-peek'))), `${a.bands} bands, lines ${a.lines}`);
  await page.close();
}

// --------------- REVIEW ITEM 5: a re-cut (rotate / resize) lands on the same music --------------------
{
  const { page, id } = await session(1280, 800, false);
  page.on('dialog', (d) => d.dismiss());
  await openIt(page, id);
  const go = async (i) => { await page.evaluate(async (k) => { const r = await import('/src/ui/reader.js'); r.showPage(k); }, i); await wait(300); };
  const to = async (w, h) => { await page.setViewport({ width: w, height: h, deviceScaleFactor: 2, hasTouch: false, isMobile: false }); await wait(2200); return (await look(page)).count; };
  await go(3);
  await wait(800);
  const p4 = (await look(page)).count;
  const down = await to(390, 844);
  check('re-cut: 4 page-bands -> 24 halves: the lower band of page 2 lands in the lower half of page 2', /^p\. 4 of 4$/.test(p4 ?? '') && /^line (10|11|12) of 12 · 1st half$/.test(down ?? ''), `${p4} -> ${down}`);
  // line 7 (the first line of page 2) -> the desktop: page 2's upper band
  for (let i = 10; i < 16; i++) { await go(i); await wait(250); if (/^line 7 of 12 · 1st half$/.test((await look(page)).count ?? '')) break; }
  const l7 = (await look(page)).count;
  const up = await to(1280, 800);
  check('re-cut: 24 halves -> 4 page-bands: line 7 lands on page 2\'s upper band', /^line 7 of 12 · 1st half$/.test(l7 ?? '') && /^p\. 3 of 4$/.test(up ?? ''), `${l7} -> ${up}`);
  // upright -> on its side: line 8 second half stays line 8 (halves or whole lines there)
  await to(390, 844);
  for (let i = 12; i < 18; i++) { await go(i); await wait(250); if (/^line 8 of 12 · 2nd half$/.test((await look(page)).count ?? '')) break; }
  const l8 = (await look(page)).count;
  const side = await to(844, 390);
  check('re-cut: upright -> on its side keeps the line', /^line 8 of 12 · 2nd half$/.test(l8 ?? '') && /^line 8 of 12/.test(side ?? ''), `${l8} -> ${side}`);
  await page.close();
}

check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
await browser.close();
const failed = results.filter((r) => !r.pass).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
