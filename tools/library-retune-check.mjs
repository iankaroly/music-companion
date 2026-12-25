// A TAKE OPENED FROM THE LIBRARY, JUDGED AGAINST ANOTHER A, KEEPS ITS PAGE (main.js retuneTake).
// The page is drawn at once only while the Score tab shows; in the library the stage is borrowed (openTakeInLibrary), so the change of A
// left it empty and the tiles went back to what they say without a page. Also: a number the gate refuses stays refused after the change.
//   APP=http://localhost:5331 node tools/library-retune-check.mjs        NO MICROPHONE, NO CAMERA: the take is synthesised.
import puppeteer from 'puppeteer-core';

const APP = process.env.APP ?? 'http://localhost:5199';
const SHELL = process.env.CHROME_SHELL ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
let bad = 0;
const ok = (yes, what) => { console.log(`${yes ? 'PASS' : 'FAIL'}  ${what}`); if (!yes) bad += 1; };
const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'], protocolTimeout: 240000 });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const errors = []; page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
  await page.evaluateOnNewDocument(() => localStorage.setItem('welcomed', '1'));
  const load = async (go) => { await go; await page.waitForSelector('.tab-btn[data-tab="library"]', { timeout: 60000 }); await new Promise((r) => setTimeout(r, 1500)); };
  await load(page.goto(APP, { waitUntil: 'domcontentloaded' }));
  // eight quarter notes and a take of them at A 442; note 4's written cents (+40) contradict its own readings (+22)
  await page.evaluate(async () => {
    const steps = ['C', 'D', 'E', 'F', 'G', 'F', 'E', 'D'];
    const bar = (k) => steps.slice(k, k + 4).map((s) => `<note><pitch><step>${s}</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>`).join('');
    const xml = `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Melody</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${bar(0)}</measure><measure number="2">${bar(4)}</measure></part></score-partwise>`;
    const db = await import('/src/store/db.js'); const { parseScore } = await import('/src/analysis/musicxml.js');
    const { synthRecording } = await import('/src/fixtures/take-fixture.js'); const { midiToName } = await import('/src/analysis/note-utils.js');
    const A4 = 442; const C = [3, 14, -16, 2, 22, -11, 9, -3];
    const scoreId = await db.saveScore({ name: 'Slide piece', xml });
    const notes = parseScore(xml, { partIndex: 0 }).notes.map((n, i) => ({ midi: n.midi, name: midiToName(n.midi), cents: C[i], start: 0.8 + i * 0.6, end: 1.38 + i * 0.6 }));
    const readings = [];
    for (const n of notes) for (let t = n.start; t <= n.end; t += 0.0116) readings.push({ time: t, frequency: A4 * 2 ** ((n.midi + n.cents / 100 - 69) / 12), confidence: 0.95, rms: 0.05 });
    const rec = synthRecording(notes, { sampleRate: 22050, decay: 0.5, a4: A4 }); notes[4].cents = 40;
    await db.saveRecording({ date: Date.now(), duration: rec.duration, sampleRate: 22050, audio: rec.extract(0, rec.duration).buffer, notes, readings, a4: A4, name: 'Slide take', scoreId });
  });
  await load(page.reload({ waitUntil: 'domcontentloaded' }));
  await page.evaluate(() => { document.querySelector('#welcome')?.remove(); document.querySelector('.tab-btn[data-tab="library"]').click(); });
  await page.waitForFunction(() => [...document.querySelectorAll('.lib-open')].some((b) => /Slide take/.test(b.textContent)), { timeout: 30000 });
  await page.evaluate(() => [...document.querySelectorAll('.lib-open')].find((b) => /Slide take/.test(b.textContent)).click());
  const look = async () => {
    await page.waitForFunction(() => document.querySelectorAll('#library-take-stage .vf-stavenote').length === 8, { timeout: 15000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
    return page.evaluate(() => { const t = document.querySelectorAll('#report-grid .degree')[4];
      return { a4: document.querySelector('#report-a4')?.value, heads: document.querySelectorAll('#library-take-stage .vf-stavenote').length, tile: t?.textContent ?? '', said: t?.getAttribute('aria-label') ?? '' }; });
  };
  // only where the app's default has the own-readings gate (tuning-option.js 'cents+near2+own')
  const gate = await page.evaluate(async () => /own/.test((await import('/src/analysis/tuning-option.js')).DEFAULT_TUNING));
  const refused = (o) => /readings differ/.test(o.tile) && !/cents/.test(o.said);
  const before = await look();
  ok(before.a4 === '442' && before.heads === 8, `opened from the library: its page is there (${before.heads} of 8 notes, A ${before.a4})`);
  if (gate) ok(refused(before), `the note its readings contradict shows no number ("${before.tile}")`);
  await page.evaluate(() => { const i = document.querySelector('#report-a4'); i.value = '441'; i.dispatchEvent(new Event('change', { bubbles: true })); });
  await new Promise((r) => setTimeout(r, 500));
  const after = await look();
  ok(after.a4 === '441' && after.heads === 8, `judged against A 441: the page is still there (${after.heads} of 8 notes, A ${after.a4})`);
  if (gate) ok(refused(after), `and that note still shows no number ("${after.tile}")`);
  ok(!errors.length, `no page error${errors.length ? `: ${errors[0]}` : ''}`);
} finally { await browser.close(); }
process.exit(bad ? 1 : 0);
