// THE TUNING ON THE PAGE: a take whose verdicts are known, on a MusicXML part and on a scanned (engraved) page, read
// back off the screen and LOOKED at (src/analysis/note-verdict.js, ui/score-view.js, ui/scan-view.js).
//
//   npm run dev -- --port 5199     (another terminal)
//   APP=http://localhost:5199 OUT=<dir> node tools/tuning-display-check.mjs
//
// What it asserts, per view:
//   - every coloured note is judged on the sound its PRESS starts at (the click route's own answer, 'old' and 'hybrid'),
//     against the PRINTED pitch: the colour is intonationHue of the cents worked out here, not by the app;
//   - a note played 60 cents sharp of the page is a wrong note on notation and a semitone question on a scan, never
//     "40 flat"; a short note and a note the reader only estimated are grey;
//   - the A the take was judged against is said (A4 = 442 Hz here);
//   - a press says the printed name and the verdict beside the note, in a pill that covers no notehead (polish 4);
//   - the review's graph, tiles and close-up colour each sound as the page does: grey where the page is grey, the
//     page's ✕ / 8ve / ? where it marks one (polish 1);
//   - the full-screen reader judges on the review's click route (hybrid included) and a press on a paper ring says the
//     same verdict (polish 2);
//   - a semitone question is a solid ring with '?' and a caption line, not the dashed ring of "not played" (polish 3);
//   - an octave out is '8ve' on notation and on a scan (polish 5);
//   - a scanned page says one or two short lines over the music, the long sentences behind "more" (polish 6).
// Screenshots at 390x844 and 1280x900 are left in $OUT to be looked at. NO MICROPHONE, NO CAMERA: takes are synthesised.
import { readFile, mkdir } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';

const APP = process.env.APP ?? 'http://localhost:5199';
const OUT = process.env.OUT ?? `${process.env.TMPDIR ?? '/tmp'}/tuning-display`;
const SHELL = process.env.CHROME_SHELL
  ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/`
    + 'mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell';
await mkdir(OUT, { recursive: true });
const font = (await readFile(new URL('./fonts/Bravura.otf', import.meta.url))).toString('base64');

const results = [];
const check = (name, pass, detail = '') => {
  results.push(pass);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
};
// ALIGNERS=old,hybrid (default list of this check, not the app's notation default, which is 'jumps+attack+repeats' since
// 2026-12-06) runs the notation checks once per aligner, each one set in storage; SHOT_ALIGNER=old (default) is the one the
// 1280 picture and the pill sweeps use. ALIGNERS=jumps SHOT_ALIGNER=jumps: the same checks and pictures on the path that
// jumps (jump-path.js), which is an option of its own and not in the default run; ALIGNERS=jumps+attack the same path with
// the attack (aligner-option.js ALIGNERS). Each run first checks that the page really ran the route asked for.
const ALIGNERS = (process.env.ALIGNERS ?? 'old,hybrid').split(',').filter(Boolean);
const SHOT = process.env.SHOT_ALIGNER ?? 'old';
// TUNING=cents+a2 (tuning-option.js: today, a2, cents, cents+a2; default today): the page's stored tuning choice. With 'cents' a note the
// gate refuses for its length is measured again, so the 90 ms note below is coloured and says where its cents came from.
const TUNING = process.env.TUNING ?? 'today';
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'], protocolTimeout: 240000 });

async function open(width, height) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 2, hasTouch: width < 600, isMobile: width < 600 });
  page.on('pageerror', (e) => console.log('  pageerror', String(e).slice(0, 200)));
  // ESTIMATES=on: the whole check with the estimates beside the grey notes (analysis/tuning-option.js), which may change none of it but the grey
  // close-up's words (the estimate in place of the reason).
  if (process.env.ESTIMATES) await page.evaluateOnNewDocument((v) => localStorage.setItem('tuning-estimates', v), process.env.ESTIMATES);
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await settle(1500);
  await page.evaluate(() => {
    document.querySelector('#welcome')?.remove();
    document.querySelector('#welcome-card')?.remove();
    [...document.querySelectorAll('button')].find((b) => /start playing/i.test(b.textContent ?? ''))?.click();
  });
  return page;
}

// --- notation -------------------------------------------------------------------------------------------------------
// Four bars of crotchets in the treble at 0.6 s a beat. The take: steady readings every 11.6 ms (as the analyser at
// 44.1 kHz, hop 512), each note 0.58 s at its own cents; note 5 played a semitone up (an A# for an A), note 9 played 60
// cents sharp (the segmenter writes the next semitone, -40), note 12 clipped to 90 ms, notes 14 and 15 not played.
const MELODY = [0, 2, 4, 5, 7, 5, 4, 2, 0, 4, 7, 9, 7, 4, 2, 0];
const XML = (() => {
  const step = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  let body = '';
  for (let m = 0; m < 4; m++) {
    body += `<measure number="${m + 1}">`;
    if (m === 0) body += '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
    for (let k = 0; k < 4; k++) {
      const d = MELODY[m * 4 + k];
      body += `<note><pitch><step>${step[d % 7]}</step><octave>${4 + (d >= 7 ? 1 : 0)}</octave></pitch><duration>1</duration><type>quarter</type></note>`;
    }
    body += '</measure>';
  }
  return `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Melody</part-name></score-part></part-list><part id="P1">${body}</part></score-partwise>`;
})();

async function notation(width, height, aligner) {
  const page = await open(width, height);
  const got = await page.evaluate(async ({ xml, aligner, tuning }) => {
    localStorage.setItem('aligner', aligner);
    localStorage.setItem('tuning', tuning);
    const db = await import('/src/store/db.js');
    const { parseScore } = await import('/src/analysis/musicxml.js');
    const score = await import('/src/ui/score.js');
    const { renderFreeReview, selectPlayedNote } = await import('/src/ui/report.js');
    const { synthRecording } = await import('/src/fixtures/take-fixture.js');
    const { midiToName } = await import('/src/analysis/note-utils.js');
    const A4 = 442;
    const id = await db.saveScore({ name: 'Tuning check', xml });
    score.clearSheet?.();
    await score.selectScore(id);
    const parsed = parseScore(xml, { partIndex: 0 }).notes;
    const CENTS = [3, 14, -16, 2, 22, -11, 9, -3, 6, 0, -24, 12, 5, 18, 0, 0];
    const played = [];
    parsed.forEach((n, i) => {
      if (i >= 14) return;
      const start = 0.8 + i * 0.6;
      let midi = n.midi; let cents = CENTS[i];
      if (i === 5) midi += 1;
      if (i === 9) { midi += 1; cents = -40; }
      if (i === 13) midi += 12;   // an octave up: '8ve'
      played.push({ midi, name: midiToName(midi), cents, start, end: start + (i === 12 || (i === 11 && tuning.includes('cents')) ? 0.09 : 0.58) });
    });
    const readings = [];
    for (const n of played) for (let t = n.start; t <= n.end; t += 0.0116) readings.push({ time: t, frequency: A4 * 2 ** ((n.midi + n.cents / 100 - 69) / 12), confidence: 0.95, rms: 0.05 });
    const rec = synthRecording(played, { sampleRate: 22050, decay: 0.5, a4: A4 });
    renderFreeReview(document, played, rec, { readings, a4: A4 });
    await score.annotateTake(played, { readings, a4: A4, recording: rec });
    score.initScoreCard({ onPickNote: (note, at, estimated) => selectPlayedNote(note, at, estimated) });
    const { onScoreTabShown } = await import('/src/ui/score-tab.js');
    document.querySelector('.tab-btn[data-tab="score"]')?.click();
    onScoreTabShown();
    const view = await score.renderScoreTab();
    window.__view = view;
    // the second opinion is measured after the first paint, in slices (analysis/tuning-refine.js): wait for its repaint
    for (let i = 0; i < 500 && view.last?.tuning?.cancel; i++) await new Promise((r) => setTimeout(r, 20));
    window.__playedNotes = played; window.__readings = readings;
    window.__played = [...played].sort((x, y) => x.start - y.start).map((n) => n.start);
    const byId = new Map(parsed.map((n) => [n.id ?? n.scoreNoteId, n]));
    const rows = [];
    for (const [sid, v] of view.verdicts ?? []) {
      const n = byId.get(sid); const click = view.clicks.get(sid);
      const element = view.map.get(sid)?.gnote?.getSVGGElement?.();
      rows.push({
        sid, printed: n?.midi, kind: v.kind, cents: v.cents, source: v.source ?? null, plusMinus: v.plusMinus ?? null, label: element?.getAttribute('aria-label') ?? '',
        soundStart: v.sound?.start ?? null, soundMidi: v.sound?.midi ?? null, soundCents: v.sound?.cents ?? null,
        clickStart: click?.start ?? null, clickEstimated: !!click?.estimated,
        fill: element?.querySelector('path')?.getAttribute('fill') ?? null,
      });
    }
    // which route the page ran: the options the setting hands it, and whether the path with jumps answered (`times`)
    const { clickOptionsFor } = await import('/src/analysis/aligner-option.js');
    const asked = clickOptionsFor(rec);
    const route = { aligner: asked?.aligner ?? 'old', attack: !!asked?.jumps?.attack, repeats: !!asked?.jumps?.repeats, times: [...view.clicks.values()].every((c) => Array.isArray(c.times)) };
    return { ok: view?.ok, rows, route, legend: document.querySelector('#score-legend')?.textContent ?? '' };
  }, { xml: XML, aligner, tuning: TUNING });
  return { page, got };
}

for (const aligner of ALIGNERS) {
  const { page, got } = await notation(390, 844, aligner);
  const hue = (c) => (Math.abs(c) < 8 ? 'good' : c > 0 ? 'sharp' : 'flat');
  // a choice the app does not know falls back to 'old' and every check below would pass on the wrong route
  const route = { old: ['old', false], hybrid: ['hybrid', false], jumps: ['jumps', false], 'jumps+attack': ['jumps', true, false], 'jumps+attack+repeats': ['jumps', true, true] }[aligner];
  check(`notation (${aligner}): the page ran this aligner's own route`,
    !!route && got.route.aligner === route[0] && got.route.attack === route[1] && got.route.repeats === !!route[2] && got.route.times === (route[0] === 'jumps'),
    JSON.stringify(got.route));
  const coloured = got.rows.filter((r) => ['good', 'sharp', 'flat'].includes(r.kind));
  check(`notation (${aligner}): the page matched and notes are coloured`, got.ok && coloured.length >= 6,
    `${coloured.length} of ${got.rows.length} coloured: ${got.rows.map((r) => r.kind).join(' ')}`);
  // a sure press is the sound's start; under TUNING a2 / cents+a2 a guessed press inside a sound of the printed pitch is judged,
  // under cents+near only one within NEAR_S (50 ms) of that sound's start (note-verdict.js guessedAsSure / nearAsSure)
  const guessOk = (r) => r.clickEstimated && r.soundMidi === r.printed && (/a2/.test(TUNING ?? '') ? r.clickStart >= r.soundStart - 1e-3
    : /near/.test(TUNING ?? '') ? Math.abs(r.clickStart - r.soundStart) <= 0.05 + 1e-6 : false);
  const onSound = (r) => (!r.clickEstimated && Math.abs(r.soundStart - r.clickStart) < 1e-3) || guessOk(r);
  check(`notation (${aligner}): every coloured note is judged on the sound its press starts at${/a2|near/.test(TUNING ?? '') ? ` (or, under ${TUNING}, a guess its rule allows)` : ''}`,
    coloured.every(onSound),
    coloured.filter((r) => !onSound(r)).map((r) => `${r.sid} est ${r.clickEstimated} off ${Math.round(1000 * (r.clickStart - r.soundStart))} ms`).join(',')
      || `all${coloured.some(guessOk) ? `; guesses judged: ${coloured.filter(guessOk).map((r) => `${r.sid} ${Math.round(1000 * (r.clickStart - r.soundStart))} ms`).join(',')}` : ''}`);
  check(`notation (${aligner}): …by its cents from the PRINTED note (worked out here)`,
    coloured.every((r) => r.soundMidi === r.printed && hue(r.source ? r.cents : 100 * (r.soundMidi - r.printed) + r.soundCents) === r.kind),
    coloured.map((r) => `${r.kind}${Math.round(r.cents)}`).join(' '));
  const n5 = got.rows[5]; const n9 = got.rows[9]; const n12 = got.rows[12]; const n11 = got.rows[11];
  check(`notation (${aligner}): a semitone up is a wrong note with both names`, n5?.kind === 'wrong' && /A4, played A#4/.test(n5.label), n5?.label);
  check(`notation (${aligner}): 60 cents sharp of the page is a wrong note, not "40 flat"`, n9?.kind === 'wrong' && /played/.test(n9.label), `${n9?.kind}: ${n9?.label}`);
  if (TUNING.includes('cents')) {
    // measured again on its own audio (note-verdict.js CENTS): coloured, from the new reading, the cents the take was given (+12)
    // (note 11 is clipped to 90 ms in this mode; note 12, next to nothing played, has no length to judge by: it stays grey)
    check(`notation (${aligner}, tuning ${TUNING}): a 90 ms note is measured again, coloured, and its cents are the played 12`,
      ['good', 'sharp', 'flat'].includes(n11?.kind) && n11.source === 'note-cents' && Math.abs(n11.cents - 12) < 3 && n11.plusMinus <= 5,
      `${n11?.kind} ${n11?.cents?.toFixed?.(1)} +-${n11?.plusMinus?.toFixed?.(1)} ${n11?.source}: ${n11?.label}`);
    check(`notation (${aligner}, tuning ${TUNING}): a 90 ms note with no length to judge it by stays grey`, n12?.kind === 'grey' && /too short/.test(n12.label), `${n12?.kind}: ${n12?.label}`);
  } else {
    check(`notation (${aligner}): a 90 ms note is grey and says why`, n12?.kind === 'grey' && /too short/.test(n12.label), `${n12?.kind}: ${n12?.label}`);
  }
  check(`notation (${aligner}): the legend says which A`, /A4 = 442 Hz/.test(got.legend), got.legend.slice(0, 80));
  await page.screenshot({ path: `${OUT}/notation-${aligner}-390.png` });
  // a press: the pill beside the note
  const pill = await page.evaluate(async () => {
    const v = window.__view;
    const sid = [...v.verdicts.keys()][2];
    const el = v.map.get(sid).gnote.getSVGGElement();
    el.scrollIntoView({ block: 'center' });
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 250));
    const pill = document.querySelector('#score-stage .note-say');
    const b = pill?.getBoundingClientRect();
    const over = !b ? [] : [...document.querySelectorAll('#score-stage .vf-notehead, #score-stage .vf-stavenote, #score-stage .score-mark')]
      .filter((n) => { const o = n.getBoundingClientRect(); return o.width > 0 && o.right > b.left && o.left < b.right && o.bottom > b.top && o.top < b.bottom; })
      .map((n) => n.getAttribute('class'));
    return { text: pill?.textContent ?? '', over: [...new Set(over)], top: Math.round(b?.top ?? -1) };
  });
  check(`notation (${aligner}): a press says the printed name and the verdict`, /^G4 · 16¢ flat$/.test(pill.text), pill.text);
  check(`notation (${aligner}): the pill covers no notehead, stem or mark`, pill.text && pill.over.length === 0,
    pill.over.length ? `over ${pill.over.join(', ')}` : `clear, top ${pill.top}`);
  await page.screenshot({ path: `${OUT}/notation-${aligner}-390-pressed.png` });
  // THE REVIEW BESIDE THE PAGE says what the page says, sound by sound: the tiles, the graph's bands, and the box over
  // the close-up of a pressed note
  const review = await page.evaluate(async () => {
    // every string the graph's canvases draw while the notes play (the live label by the playhead)
    const texts = [];
    const ft = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (t, ...rest) { texts.push(String(t)); return ft.call(this, t, ...rest); };
    // asked of the chart itself (report.js reviewChart, pitch-chart.js toneOf); a build without them answers null
    const v = window.__view;
    const chart = (await import('/src/ui/report.js')).reviewChart?.() ?? null;
    const rows = [];
    for (const [sid, verdict] of v.verdicts) {
      if (!verdict.sound) continue;
      const page = ['good', 'sharp', 'flat'].includes(verdict.kind) ? verdict.kind : 'none';
      if (rows.some((r) => r.start === verdict.sound.start)) continue;
      rows.push({ sid, kind: verdict.kind, page, start: verdict.sound.start, chart: chart?.toneOf?.(verdict.sound)?.hue ?? null, mark: chart?.toneOf?.(verdict.sound)?.mark ?? null });
    }
    const tiles = [...document.querySelectorAll('#report-grid .degree')].map((t) => t.dataset.state);
    const tileLabels = [...document.querySelectorAll('#report-grid .degree')].map((t) => t.getAttribute('aria-label') ?? '');
    // the landing panel: how many notes it counts, against what the page leaves it (a note the page marks as another
    // note has no cents to land with)
    const { landingReport } = await import('/src/analysis/landing.js');
    const { instrument } = await import('/src/analysis/instruments.js');
    const { intonationTolerance } = await import('/src/ui/chart-utils.js');
    const everyone = window.__playedNotes;
    const others = new Set([...v.verdicts.values()].filter((x) => ['wrong', 'octave', 'near'].includes(x.kind)).map((x) => x.sound?.start));
    const opts = { tolerance: intonationTolerance(), motion: instrument().motion };
    const count = (list) => (landingReport(list, window.__readings, 442, opts)?.byBand ?? []).reduce((a, b) => a + b.count, 0);
    const landing = {
      shown: [...document.querySelectorAll('#landing-bars .ld-val')].reduce((a, e) => a + (Number(/^(\d+) notes/.exec(e.title)?.[1]) || 0), 0),
      all: count(everyone), without: count(everyone.filter((n) => !others.has(n.start))),
    };
    const played = window.__played;
    const press = async (k) => {
      const sid = [...v.verdicts.keys()][k];
      const name = v.verdicts.get(sid).played;
      v.map.get(sid).gnote.getSVGGElement().dispatchEvent(new MouseEvent('click', { bubbles: true }));
      // The box over the close-up follows the playhead, which starts a little before the note (the note is played
      // with its neighbours ducked): sampled while the take plays, and read where the playhead is IN the pressed sound.
      const box = document.querySelector('#selected-note');
      const seen = [];
      for (let t = 0; t < 1600; t += 20) {
        if (box?.firstChild?.textContent === name) seen.push(`${box.dataset.state}|${box.textContent}`);
        await new Promise((r) => setTimeout(r, 20));
      }
      const all = [...new Set(seen)];
      return { state: all.map((x) => x.split('|')[0]).join(','), text: all.map((x) => x.split('|')[1]).join(' / '), n: seen.length };
    };
    const marks = [...document.querySelectorAll('#score-stage .score-mark.wrong')].map((m) => m.textContent);
    const wrong = await press(9);
    const live = texts.filter((t) => /[¢✕]/.test(t));
    return { rows, tiles, tileLabels, landing, live, played, wrong, short: await press(12), flat: await press(2), octave: await press(13), marks };
  });
  const differ = review.rows.filter((r) => r.chart !== r.page);
  // the tiles, one per played sound in the order played: each wears the page's word for its sound, and a sound no
  // press goes to is grey (the page says nothing about it)
  const want = review.played.map((t) => review.rows.find((r) => Math.abs(r.start - t) < 1e-3)?.page ?? 'none');
  const tileOff = want.map((w, i) => (review.tiles[i] === w ? null : `${i}:${w}->${review.tiles[i]}`)).filter(Boolean);
  check(`notation (${aligner}): the review's note tiles wear the page's verdicts`,
    review.tiles.length === want.length && tileOff.length === 0,
    `${review.tiles.length} tiles${tileOff.length ? `, ${tileOff.join(' ')}` : `, all agree: ${want.join(' ')}`}`);
  check(`notation (${aligner}): the graph colours every judged sound as the page does (grey where the page is grey)`,
    review.rows.length >= 10 && differ.length === 0,
    differ.length ? differ.map((r) => `${r.kind}->${r.chart}`).join(' ') : `${review.rows.length} sounds: ${review.rows.map((r) => r.chart).join(' ')}`);
  check(`notation (${aligner}): …and the graph carries the page's mark on a wrong note and an octave`,
    review.rows.filter((r) => r.kind === 'wrong').every((r) => r.mark === '✕') && review.rows.filter((r) => r.kind === 'octave').every((r) => r.mark === '8ve'),
    review.rows.filter((r) => r.mark).map((r) => `${r.kind}:${r.mark}`).join(' '));
  check(`notation (${aligner}): a note the page marks wrong or an octave out has no cents in the tile's spoken label`,
    /played A#4, written A4/.test(review.tileLabels[5]) && /played .*written G4/.test(review.tileLabels[9]) && /an octave out/.test(review.tileLabels[13])
      && ![5, 9, 13].some((i) => /cents|flat|sharp/.test(review.tileLabels[i])),
    [5, 9, 13].map((i) => review.tileLabels[i]).join(' | '));
  check(`notation (${aligner}): the landing panel counts no note the page marks as another note`,
    review.landing.without < review.landing.all && review.landing.shown === review.landing.without,
    `panel counts ${review.landing.shown}; all ${review.landing.all}, without the page's wrong notes ${review.landing.without}`);
  check(`notation (${aligner}): the graph's live label inside a wrong note says the names, not cents`,
    review.live.some((t) => /✕ written G4/.test(t)) && !review.live.some((t) => /G#4 -40¢|A4 -40¢/.test(t)),
    review.live.slice(0, 6).join(' | '));
  check(`notation (${aligner}): the close-up of the wrong note is grey and says what was written`,
    review.wrong.state.split(',').every((x) => x === 'none') && /✕ written G4/.test(review.wrong.text), `${review.wrong.n} frames ${review.wrong.state}: ${review.wrong.text}`);
  if (!TUNING.includes('cents')) check(`notation (${aligner}): the close-up of the 90 ms note is grey and says why`,
    review.short.state.split(',').every((x) => x === 'none') && (process.env.ESTIMATES === 'on' ? /(about|within) .*\d+¢/ : /too short/).test(review.short.text), `${review.short.n} frames ${review.short.state}: ${review.short.text}`);
  // (between two sounds the box reads the last reading with no note around it: grey once there is a page, so a judged
  // note's frames are its colour or grey, never another colour)
  check(`notation (${aligner}): the close-up of a judged note wears the page's colour`,
    review.flat.state.split(',').includes('flat') && !/good|sharp/.test(review.flat.state), `${review.flat.n} frames ${review.flat.state}: ${review.flat.text}`);
  check(`notation (${aligner}): an octave out is '8ve' on the page and in the close-up`,
    review.marks.includes('8ve') && review.octave.state.split(',').every((x) => x === 'none') && /8ve written G4/.test(review.octave.text),
    `marks ${review.marks.join(' ')} | ${review.octave.state}: ${review.octave.text}`);
  // THE FULL-SCREEN READER, on the same take: the verdicts it paints are the review's, on the same click route
  const reader = await page.evaluate(async () => {
    const score = await import('/src/ui/score.js');
    const { readerState, close } = await import('/src/ui/reader.js');
    await score.readCurrentScore();
    await new Promise((r) => setTimeout(r, 1500));
    document.querySelector('#reader-menu-btn')?.click();
    await new Promise((r) => setTimeout(r, 250));
    [...document.querySelectorAll('#reader-menu .reader-menu-row')].find((n) => /Show what you played/.test(n.textContent))?.click();
    await new Promise((r) => setTimeout(r, 1500));
    const mine = readerState().verdicts ?? null;
    const theirs = Object.fromEntries([...window.__view.verdicts].map(([k, v]) => [k, v.kind]));
    // and what is DRAWN: each notehead's fill, in order, in the reader and on the review's page
    const fills = (root) => [...document.querySelectorAll(`${root} .vf-notehead`)]
      .map((n) => n.querySelector('path')?.getAttribute('fill') ?? n.getAttribute('fill') ?? '');
    const drawn = { reader: fills('#reader'), review: fills('#score-stage') };
    close();
    return { mine, theirs, drawn };
  });
  const keys = Object.keys(reader.theirs);
  const off = keys.filter((k) => reader.mine?.[k] !== reader.theirs[k]);
  check(`notation (${aligner}): the reader judges every note as the review does (same click route)`,
    keys.length >= 12 && off.length === 0,
    off.length ? `${off.length} differ: ${off.map((k) => `${reader.theirs[k]}/${reader.mine?.[k] ?? '-'}`).join(' ')}` : `${keys.length} notes agree`);
  const drawnOff = reader.drawn.review.map((f, i) => (f === reader.drawn.reader[i] ? null : i)).filter((i) => i !== null);
  check(`notation (${aligner}): …and the reader's noteheads are drawn in the review's colours`,
    reader.drawn.review.length >= 14 && reader.drawn.reader.length === reader.drawn.review.length && drawnOff.length === 0,
    `${reader.drawn.reader.length}/${reader.drawn.review.length} heads${drawnOff.length ? `, differ at ${drawnOff.join(',')}` : ', same'}`);
  await page.close();
}
{
  const { page } = await notation(1280, 900, SHOT);
  await page.screenshot({ path: `${OUT}/notation-${SHOT}-1280.png` });
  await page.close();
}


// --- THE PILL AGAINST EVERY MARK (minor 1): press every note, read where the pill stands -------------------------------
// Every notehead, every mark (✕, 8ve, ?, ○, ×n, timing) and the score's title, in the page's own pixels: the pill box
// may touch none of them, for any note pressed, at phone and desktop width.
async function pillSweepNotation(width, height) {
  const { page } = await notation(width, height, SHOT);
  const res = await page.evaluate(async () => {
    const v = window.__view;
    const host = document.querySelector('#score-stage .osmd-page');
    const hits = [];
    let pressed = 0; let seen = 0; const titleSeen = [];
    const rectOf = (e) => e.getBoundingClientRect();
    for (const sid of v.verdicts.keys()) {
      const el = v.map.get(sid)?.gnote?.getSVGGElement?.();
      if (!el) continue;
      el.scrollIntoView({ block: 'center' });
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 60));
      pressed += 1;
      const pill = host.querySelector(':scope > .note-say');
      const b = pill?.getBoundingClientRect();
      if (!b || !pill.textContent) continue;
      seen += 1;
      const stuff = [...host.querySelectorAll('.vf-notehead, .vf-stavenote, .score-mark, .score-overlay > *, svg text')]
        .filter((n) => !n.closest('.note-say'));
      for (const n of stuff) {
        const o = rectOf(n);
        if (!(o.width > 0 || o.height > 0)) continue;
        if (o.right > b.left + 0.5 && o.left < b.right - 0.5 && o.bottom > b.top + 0.5 && o.top < b.bottom - 0.5) {
          hits.push(`${sid}:${(n.getAttribute('class') ?? n.tagName).split(' ').slice(0, 2).join('.')}${n.tagName === 'text' ? '"' + (n.textContent ?? '').slice(0, 12) + '"' : ''}`);
        }
      }
    }
    titleSeen.push(...[...host.querySelectorAll('svg text')].map((t) => t.textContent.slice(0, 20)));
    return { pressed, seen, hits: [...new Set(hits)], titleSeen };
  });
  await page.screenshot({ path: `${OUT}/notation-pills-${width}.png` });
  await page.close();
  return res;
}
for (const [w, h] of [[390, 844], [1280, 800]]) {
  const r = await pillSweepNotation(w, h);
  check(`notation ${w}: pressing every note, the pill covers no notehead, mark or title`,
    r.pressed >= 14 && r.seen === r.pressed && r.hits.length === 0,
    `${r.seen}/${r.pressed} pills${r.hits.length ? `; over ${r.hits.slice(0, 8).join(' ')}` : ''}; svg text: ${r.titleSeen.join('|') || 'none'}`);
}

// --- a scanned page ---------------------------------------------------------------------------------------------------
async function scan(width, height) {
  const page = await open(width, height);
  const got = await page.evaluate(async ({ b64, tuning }) => {
    localStorage.setItem('tuning', tuning);
    const { engravePart, takeFromWritten } = await import('/src/fixtures/engraved-page.js');
    const { scoreId, written } = await engravePart({ base64: b64, name: 'Scanned part', pages: 1, systems: 4, perSystem: 8, space: 13 });
    const A4 = 442;
    const notes = takeFromWritten(written, { from: 0, count: 24, spacing: 1.12, sounding: 1.1, lead: 0.5 })
      .map((n, i) => (i === 5 ? { ...n, midi: n.midi + 1, cents: -40 } : i === 8 ? { ...n, end: n.start + 0.12 } : i === 10 ? { ...n, midi: n.midi + 12 } : n))
      .map((n) => ({ ...n, frequency: A4 * 2 ** ((n.midi + n.cents / 100 - 69) / 12) }));
    const readings = [];
    for (const n of notes) for (let t = n.start; t <= n.end; t += 0.0116) readings.push({ time: t, frequency: n.frequency, confidence: 0.95, rms: 0.05 });
    const { saveRecording, setRecordingScore, loadRecording } = await import('/src/store/db.js');
    const seconds = Math.ceil(notes.at(-1).end) + 1;
    const recId = await saveRecording({ date: Date.now(), duration: seconds, sampleRate: 8000, audio: new Float32Array(8000 * seconds), notes, readings, a4: A4 });
    await setRecordingScore(recId, scoreId);
    const { selectScore, annotateTake, renderScoreTab, initScoreCard } = await import('/src/ui/score.js');
    const { renderFreeReview, selectPlayedNote } = await import('/src/ui/report.js');
    const { Recorder } = await import('/src/audio/recording.js');
    await selectScore(scoreId);
    const data = await loadRecording(recId);
    const rec = new Recorder(8000); rec.push(new Float32Array(8000 * seconds));
    renderFreeReview(document, data.notes, rec, { readings: data.readings, a4: A4, recordingId: recId });
    await annotateTake(data.notes, { readings: data.readings, a4: A4, recordingId: recId });
    initScoreCard({ onPickNote: (note) => selectPlayedNote(note) });
    document.querySelector('.tab-btn[data-tab="score"]')?.click();
    const { onScoreTabShown } = await import('/src/ui/score-tab.js');
    onScoreTabShown();
    await renderScoreTab();
    for (let i = 0; i < 80; i += 1) {
      const all = [...document.querySelectorAll('#score-stage .scan-note')];
      if (all.length && all.every((n) => n.dataset.tone)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const rings = [...document.querySelectorAll('#score-stage .scan-note')];
    return {
      rings: rings.map((r, i) => ({
        i, tone: r.dataset.tone ?? '', title: r.title, label: r.getAttribute('aria-label'),
        border: getComputedStyle(r).borderTopStyle, mark: getComputedStyle(r, '::before').content,
      })),
      marksLine: document.querySelector('#score-stage .scan-ref-marks')?.textContent ?? '',
      estimated: document.querySelectorAll('#score-stage .scan-note[data-estimated], #score-stage .scan-quiet[data-estimated]').length,
      quiet: (() => {
        const q = document.querySelector('#score-stage .scan-quiet');
        if (!q) return null;
        const c = getComputedStyle(q);
        const [r, g, b] = /rgba?\((\d+), (\d+), (\d+)/.exec(c.borderTopColor).slice(1).map(Number);
        const a = Number(c.opacity);
        // against white paper (a scanned page is a picture of paper, in either theme)
        const mix = [r, g, b].map((v) => v * a + 255 * (1 - a));
        const lum = (rgb) => { const f = rgb.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
        return { ratio: 1.05 / (lum(mix) + 0.05), width: c.borderTopWidth, style: c.borderTopStyle, count: document.querySelectorAll('#score-stage .scan-quiet').length };
      })(),
      dashedWords: (document.querySelector('#score-tab-summary')?.innerText ?? '').concat(' ', document.querySelector('#score-stage')?.innerText ?? '').match(/dashed:? not played/gi)?.length ?? 0,
      summary: {
        seen: (document.querySelector('#score-tab-summary')?.innerText ?? '').trim(),
        all: document.querySelector('#score-tab-summary')?.textContent ?? '',
        short: [...document.querySelectorAll('#score-tab-summary > .scan-short')].map((n) => n.textContent),
        more: !!document.querySelector('#score-tab-summary > details.scan-more:not([open])'),
        route: document.querySelector('#score-tab-summary .scan-rhythm')?.dataset.route ?? null,
      },
      notes: data.notes.map((n) => ({ midi: n.midi, cents: n.cents })),
      written: written.slice(0, 24).map((w) => w.midi),
      ref: document.querySelector('#score-stage .scan-ref')?.textContent ?? '',
    };
  }, { b64: font, tuning: TUNING });
  return { page, got };
}
{
  const { page, got } = await scan(390, 844);
  const hue = (c) => (Math.abs(c) < 8 ? 'good' : c > 0 ? 'sharp' : 'flat');
  const coloured = got.rings.filter((r) => ['good', 'sharp', 'flat'].includes(r.tone));
  check('scan: rings are coloured where the gate lets them', coloured.length >= 12, `${coloured.length} of ${got.rings.length}: ${got.rings.map((r) => r.tone).join(' ')}`);
  check('scan: …by cents from the PRINTED note (worked out here)',
    coloured.every((r) => { const c = 100 * (got.notes[r.i].midi - got.written[r.i]) + got.notes[r.i].cents; return hue(c) === r.tone; }),
    coloured.map((r) => `${r.i}:${r.tone}`).join(' '));
  check('scan: 60 cents sharp of the page is a semitone question, not "40 flat"', got.rings[5]?.tone === 'near', `${got.rings[5]?.tone}: ${got.rings[5]?.title}`);
  if (!TUNING.includes('cents')) check('scan: a 120 ms note is grey and says why', got.rings[8]?.tone === 'grey' && /too short/.test(got.rings[8]?.title), `${got.rings[8]?.tone}: ${got.rings[8]?.title}`);
  else console.log(`INFO  scan (tuning ${TUNING}): the 120 ms ring is ${got.rings[8]?.tone}: ${got.rings[8]?.title}`);
  check('scan: a coloured ring says which A, and so does the line under the page',
    coloured.every((r) => /A4 = 442 Hz/.test(r.title)) && /A4 = 442 Hz/.test(got.ref), `${coloured[0]?.title} | ${got.ref}`);
  const near = got.rings[5]; const oct = got.rings[10];
  check('scan: a semitone question is a SOLID ring with "?", and a caption line says what it is',
    near?.tone === 'near' && near.border === 'solid' && near.mark === '"?"' && /\? a semitone from the page/.test(got.marksLine),
    `${near?.tone} ${near?.border} ${near?.mark} | ${got.marksLine}`);
  check('scan: an octave out is "8ve", as on notation', oct?.tone === 'octave' && oct.mark === '"8ve"' && /8ve an octave out/.test(got.marksLine),
    `${oct?.tone} ${oct?.mark}`);
  check('scan: the dashed "not played" rings are seen: 3:1 or more against the paper',
    got.quiet && got.quiet.style === 'dashed' && got.quiet.ratio >= 3,
    got.quiet ? `${got.quiet.count} rings, ${got.quiet.width} ${got.quiet.style}, contrast ${got.quiet.ratio.toFixed(2)}:1` : 'no not-played ring on this page');
  check('scan: "dashed: not played" is said once over the music (the caption), not twice', got.dashedWords === 1, `${got.dashedWords} times; caption "${got.marksLine}"`);
  check('scan: the small dotted circle is explained in the caption wherever the page has one',
    got.estimated === 0 || /○ place is a guess/.test(got.marksLine), `${got.estimated} dotted; caption "${got.marksLine}"`);
  check('scan: one or two short lines over the music, the long sentences behind a closed "more"',
    got.summary.short.length >= 1 && got.summary.short.length <= 2 && got.summary.more
      && !/EQUAL|division|could not be believed|stretches/.test(got.summary.seen),
    `seen: "${got.summary.seen.replace(/\s+/g, ' ').slice(0, 160)}"`);
  check('scan: …and the facts are all still there, with their routes, behind it',
    /not played in this take/.test(got.summary.all) && got.summary.route !== null && /noteheads/.test(got.summary.all),
    `route ${got.summary.route}, ${got.summary.all.length} chars`);
  await page.screenshot({ path: `${OUT}/scan-390.png` });
  // a press on the third ring: the page takes the press (note-press.js), the pill says the verdict
  const said = await page.evaluate(async () => {
    const ring = document.querySelectorAll('#score-stage .scan-note')[2];
    const box = ring.getBoundingClientRect();
    const holder = ring.closest('.scan-page');
    holder.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, pointerType: 'touch' }));
    holder.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }));
    await new Promise((r) => setTimeout(r, 250));
    const pill = holder.querySelector('.note-say');
    const b = pill?.getBoundingClientRect();
    const over = !b ? [] : [...holder.querySelectorAll('.scan-note, .scan-quiet')]
      .filter((n) => { const o = n.getBoundingClientRect(); return o.right > b.left && o.left < b.right && o.bottom > b.top && o.top < b.bottom; })
      .map((n) => n.dataset.ring ?? n.dataset.head);
    const sel = document.querySelector('#selected-note');
    return { pill: pill?.textContent ?? '', title: ring.title, over, state: sel?.dataset.state ?? null, boxText: sel?.textContent ?? '' };
  });
  check('scan: a press says the printed name and the verdict', said.pill && said.title.startsWith(said.pill.split(' (')[0]), `pill "${said.pill}" ring "${said.title}"`);
  check('scan: the pill covers no ring', said.pill && said.over.length === 0, said.over.length ? `over rings ${said.over.join(',')}` : 'clear');
  await page.screenshot({ path: `${OUT}/scan-390-pressed.png` });
  // the close-up of a press on the semitone question: grey, and the page's own question in words
  const nearBox = await page.evaluate(async () => {
    const ring = document.querySelectorAll('#score-stage .scan-note')[5];
    const box = ring.getBoundingClientRect();
    const holder = ring.closest('.scan-page');
    const name = /played (\S+?):/.exec(ring.title)?.[1] ?? '';
    holder.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }));
    const pill = holder.querySelector('.note-say')?.textContent ?? '';
    // sampled while the take plays, where the playhead is IN the pressed sound (see the notation close-up above)
    const sel = document.querySelector('#selected-note');
    const seen = [];
    for (let t = 0; t < 1600; t += 20) {
      if (sel?.firstChild?.textContent === name) seen.push(`${sel.dataset.state}|${sel.textContent}`);
      await new Promise((r) => setTimeout(r, 20));
    }
    const all = [...new Set(seen)];
    return { state: all.map((x) => x.split('|')[0]).join(','), text: all.map((x) => x.split('|')[1]).join(' / '), pill, n: seen.length };
  });
  check('scan: the close-up of the semitone question is grey and asks it too', nearBox.state.split(',').every((x) => x === 'none') && /\? the page says/.test(nearBox.text),
    `${nearBox.n} frames ${nearBox.state}: ${nearBox.text} | pill ${nearBox.pill}`);
  // THE PAPER READER, on the same page and take: the same verdicts, and a press on a ring says the same words
  const paper = await page.evaluate(async () => {
    const score = await import('/src/ui/score.js');
    const { readerState, close } = await import('/src/ui/reader.js');
    await score.readCurrentScore();
    let state = null;
    for (let i = 0; i < 60; i += 1) {
      await new Promise((r) => setTimeout(r, 200));
      state = readerState();
      if (Object.keys(state.verdicts ?? {}).length) break;
    }
    const keys = document.querySelector('#reader .note-keys');
    let pill = '';
    if (keys) {
      keys.hidden = false;
      keys.focus();
      await new Promise((r) => setTimeout(r, 100));
      for (let k = 0; k < 2; k += 1) keys.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      keys.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      pill = document.querySelector('#reader > .note-say')?.textContent ?? '';
    }
    close();
    return { verdicts: state?.verdicts ?? {}, pill };
  });
  const ringKinds = Object.fromEntries(got.rings.map((r) => [r.i, r.tone]));
  check('scan: the paper reader judges every ring as the review does', Object.keys(paper.verdicts).length >= 20
    && Object.values(paper.verdicts).filter((k) => k !== 'none').length === got.rings.filter((r) => r.tone).length,
    `reader ${Object.values(paper.verdicts).join(' ')} | review ${Object.values(ringKinds).join(' ')}`);
  check('scan: a press on a ring in the paper reader says the verdict in the review\'s words',
    /·/.test(paper.pill) && got.rings.some((r) => r.title.startsWith(paper.pill)), `pill "${paper.pill}"`);
  await page.close();
}
// THE SAME ON A SCANNED PAGE: press every ring, the pill covers no ring, no not-played ring and none of the marks (✕,
// 8ve, ?) or the small dotted circle (○) that hang beside them. The marks are pseudo-elements and have no box of their
// own, so their boxes are worked out from the ring's (index.html .scan-note::before / ::after).
async function pillSweepScan(width, height) {
  const { page } = await scan(width, height);
  const res = await page.evaluate(async () => {
    const rings = [...document.querySelectorAll('#score-stage .scan-note')];
    const hits = []; let seen = 0; let far = 0; let off = 0;
    const boxesOf = (n) => {
      const r = n.getBoundingClientRect();
      const out = [{ l: r.left, t: r.top, r: r.right, b: r.bottom, what: n.className.split(' ')[0] + (n.dataset.ring ?? n.dataset.head ?? '') }];
      const tone = n.dataset.tone;
      if (['wrong', 'octave', 'near'].includes(tone)) {
        const w = tone === 'octave' ? 20 : 9;   // '8ve' / '✕' / '?' at 0.6rem
        out.push({ l: r.right, t: r.bottom - 0.7 * r.height - 10, r: r.right + w, b: r.bottom - 0.7 * r.height, what: `mark${tone}${n.dataset.ring}` });
      }
      if (n.dataset.estimated) {
        const d = Math.max(3, Math.min(0.45 * r.width, 6.7));
        out.push({ l: r.left + r.width / 2 - d / 2, t: r.bottom + 2, r: r.left + r.width / 2 + d / 2, b: r.bottom + 2 + d, what: `dot${n.dataset.ring}` });
      }
      return out;
    };
    const everyRing = () => [...document.querySelectorAll('#score-stage .scan-note, #score-stage .scan-quiet')];
    for (const [k, ring] of rings.entries()) {
      const box = ring.getBoundingClientRect();
      const holder = ring.closest('.scan-page');
      holder.scrollIntoView?.({ block: 'center' });
      const bx = ring.getBoundingClientRect();
      const cx = bx.x + bx.width / 2; const cy = bx.y + bx.height / 2;
      holder.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: cx, clientY: cy, pointerType: 'touch' }));
      holder.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: cx, clientY: cy }));
      await new Promise((r) => setTimeout(r, 60));
      const pill = holder.querySelector(':scope > .note-say');
      const b = pill?.getBoundingClientRect();
      if (!b || !pill.textContent) continue;
      seen += 1;
      // and beside the note it answers, on the screen (wave 3 codefix review: on a real phone page every pill went to the
      // first line, 26-469 px from the note, 3 of 14 above the screen; 'covers no ring' did not see it)
      // Measured against the page as it stands NOW (the boxes were taken once before the first press, and the page can
      // move under a press: a stale box read as a ring under the pill, the flaky 64/65 of earlier runs).
      const all = everyRing().flatMap(boxesOf);
      const r2 = ring.getBoundingClientRect();
      // As a share of the way to the next line of music (lines: the rings' rows, split where they are 2 rings apart): under
      // a half, the pill is in the gap beside the pressed line and not past a line.
      const mids = everyRing().map((n) => { const o = n.getBoundingClientRect(); return o.top + o.height / 2; }).sort((p, q) => p - q);
      const lines = [];
      for (const y of mids) { const last = lines.at(-1); if (last && y - last.at(-1) <= 2 * r2.height) last.push(y); else lines.push([y]); }
      const mean = (l) => l.reduce((t, v) => t + v, 0) / l.length;
      const here = r2.top + r2.height / 2;
      const own = lines.find((l) => l[0] - 1 <= here && here <= l.at(-1) + 1);
      const pitch = Math.min(...lines.filter((l) => l !== own).map((l) => Math.abs(mean(l) - mean(own ?? [here]))));
      const gapPx = b.bottom <= r2.top ? r2.top - b.bottom : b.top >= r2.bottom ? b.top - r2.bottom : 0;
      far = Math.max(far, Number.isFinite(pitch) ? gapPx / pitch : 0);
      if (b.top < 0 || b.bottom > innerHeight) off += 1;
      for (const o of all) {
        if (o.l === o.r) continue;
        if (o.r > b.left + 0.5 && o.l < b.right - 0.5 && o.b > b.top + 0.5 && o.t < b.bottom - 0.5) hits.push(`${k}:${o.what}`);
      }
    }
    return { pressed: rings.length, seen, hits: [...new Set(hits)], far: Math.round(far * 100) / 100, off };
  });
  await page.screenshot({ path: `${OUT}/scan-pills-${width}.png` });
  await page.close();
  return res;
}
for (const [w, h] of [[390, 844], [1280, 800]]) {
  const r = await pillSweepScan(w, h);
  check(`scan ${w}: pressing every ring, the pill covers no ring, not-played ring or mark`,
    r.pressed >= 20 && r.seen === r.pressed && r.hits.length === 0,
    `${r.seen}/${r.pressed} pills${r.hits.length ? `; over ${r.hits.slice(0, 8).join(' ')}` : ''}`);
  check(`scan ${w}: every pill stands beside the ring pressed (under half the way to the next line) and on the screen`, r.seen === r.pressed && r.far < 0.5 && r.off === 0,
    `farthest ${r.far} of the way to the next line, ${r.off} off the screen`);
}
{
  const { page } = await scan(1280, 900);
  await page.screenshot({ path: `${OUT}/scan-1280.png` });
  await page.close();
}

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(failed ? `\n${failed} FAILED` : '\nALL PASS');
process.exit(failed ? 1 : 0);
