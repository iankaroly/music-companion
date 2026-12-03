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
//   - a press says the printed name and the verdict beside the note.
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
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'], protocolTimeout: 240000 });

async function open(width, height) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 2, hasTouch: width < 600, isMobile: width < 600 });
  page.on('pageerror', (e) => console.log('  pageerror', String(e).slice(0, 200)));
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
  const got = await page.evaluate(async ({ xml, aligner }) => {
    localStorage.setItem('aligner', aligner);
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
      played.push({ midi, name: midiToName(midi), cents, start, end: start + (i === 12 ? 0.09 : 0.58) });
    });
    const readings = [];
    for (const n of played) for (let t = n.start; t <= n.end; t += 0.0116) readings.push({ time: t, frequency: A4 * 2 ** ((n.midi + n.cents / 100 - 69) / 12), confidence: 0.95, rms: 0.05 });
    const rec = synthRecording(played, { sampleRate: 22050, decay: 0.5 });
    renderFreeReview(document, played, rec, { readings, a4: A4 });
    await score.annotateTake(played, { readings, a4: A4, recording: rec });
    score.initScoreCard({ onPickNote: (note, at, estimated) => selectPlayedNote(note, at, estimated) });
    const { onScoreTabShown } = await import('/src/ui/score-tab.js');
    document.querySelector('.tab-btn[data-tab="score"]')?.click();
    onScoreTabShown();
    const view = await score.renderScoreTab();
    window.__view = view;
    const byId = new Map(parsed.map((n) => [n.id ?? n.scoreNoteId, n]));
    const rows = [];
    for (const [sid, v] of view.verdicts ?? []) {
      const n = byId.get(sid); const click = view.clicks.get(sid);
      const element = view.map.get(sid)?.gnote?.getSVGGElement?.();
      rows.push({
        sid, printed: n?.midi, kind: v.kind, cents: v.cents, label: element?.getAttribute('aria-label') ?? '',
        soundStart: v.sound?.start ?? null, soundMidi: v.sound?.midi ?? null, soundCents: v.sound?.cents ?? null,
        clickStart: click?.start ?? null, clickEstimated: !!click?.estimated,
        fill: element?.querySelector('path')?.getAttribute('fill') ?? null,
      });
    }
    return { ok: view?.ok, rows, legend: document.querySelector('#score-legend')?.textContent ?? '' };
  }, { xml: XML, aligner });
  return { page, got };
}

for (const aligner of ['old', 'hybrid']) {
  const { page, got } = await notation(390, 844, aligner);
  const hue = (c) => (Math.abs(c) < 8 ? 'good' : c > 0 ? 'sharp' : 'flat');
  const coloured = got.rows.filter((r) => ['good', 'sharp', 'flat'].includes(r.kind));
  check(`notation (${aligner}): the page matched and notes are coloured`, got.ok && coloured.length >= 6,
    `${coloured.length} of ${got.rows.length} coloured: ${got.rows.map((r) => r.kind).join(' ')}`);
  check(`notation (${aligner}): every coloured note is judged on the sound its press starts at`,
    coloured.every((r) => !r.clickEstimated && Math.abs(r.soundStart - r.clickStart) < 1e-3),
    coloured.filter((r) => r.clickEstimated || Math.abs(r.soundStart - r.clickStart) >= 1e-3).map((r) => r.sid).join(',') || 'all');
  check(`notation (${aligner}): …by its cents from the PRINTED note (worked out here)`,
    coloured.every((r) => r.soundMidi === r.printed && hue(100 * (r.soundMidi - r.printed) + r.soundCents) === r.kind),
    coloured.map((r) => `${r.kind}${Math.round(r.cents)}`).join(' '));
  const n5 = got.rows[5]; const n9 = got.rows[9]; const n12 = got.rows[12];
  check(`notation (${aligner}): a semitone up is a wrong note with both names`, n5?.kind === 'wrong' && /A4, played A#4/.test(n5.label), n5?.label);
  check(`notation (${aligner}): 60 cents sharp of the page is a wrong note, not "40 flat"`, n9?.kind === 'wrong' && /played/.test(n9.label), `${n9?.kind}: ${n9?.label}`);
  check(`notation (${aligner}): a 90 ms note is grey and says why`, n12?.kind === 'grey' && /too short/.test(n12.label), `${n12?.kind}: ${n12?.label}`);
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
    return document.querySelector('#score-stage .note-say')?.textContent ?? '';
  });
  check(`notation (${aligner}): a press says the printed name and the verdict`, /^G4 · 16¢ flat$/.test(pill), pill);
  await page.screenshot({ path: `${OUT}/notation-${aligner}-390-pressed.png` });
  await page.close();
}
{
  const { page } = await notation(1280, 900, 'old');
  await page.screenshot({ path: `${OUT}/notation-old-1280.png` });
  await page.close();
}

// --- a scanned page ---------------------------------------------------------------------------------------------------
async function scan(width, height) {
  const page = await open(width, height);
  const got = await page.evaluate(async ({ b64 }) => {
    const { engravePart, takeFromWritten } = await import('/src/fixtures/engraved-page.js');
    const { scoreId, written } = await engravePart({ base64: b64, name: 'Scanned part', pages: 1, systems: 4, perSystem: 8, space: 13 });
    const A4 = 442;
    const notes = takeFromWritten(written, { from: 0, count: 24, spacing: 1.12, sounding: 1.1, lead: 0.5 })
      .map((n, i) => (i === 5 ? { ...n, midi: n.midi + 1, cents: -40 } : i === 8 ? { ...n, end: n.start + 0.12 } : n))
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
      rings: rings.map((r, i) => ({ i, tone: r.dataset.tone ?? '', title: r.title, label: r.getAttribute('aria-label') })),
      notes: data.notes.map((n) => ({ midi: n.midi, cents: n.cents })),
      written: written.slice(0, 24).map((w) => w.midi),
      ref: document.querySelector('#score-stage .scan-ref')?.textContent ?? '',
    };
  }, { b64: font });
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
  check('scan: a 120 ms note is grey and says why', got.rings[8]?.tone === 'grey' && /too short/.test(got.rings[8]?.title), `${got.rings[8]?.tone}: ${got.rings[8]?.title}`);
  check('scan: a coloured ring says which A, and so does the line under the page',
    coloured.every((r) => /A4 = 442 Hz/.test(r.title)) && /A4 = 442 Hz/.test(got.ref), `${coloured[0]?.title} | ${got.ref}`);
  await page.screenshot({ path: `${OUT}/scan-390.png` });
  // a press on the third ring: the page takes the press (note-press.js), the pill says the verdict
  const said = await page.evaluate(async () => {
    const ring = document.querySelectorAll('#score-stage .scan-note')[2];
    const box = ring.getBoundingClientRect();
    const holder = ring.closest('.scan-page');
    holder.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, pointerType: 'touch' }));
    holder.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }));
    await new Promise((r) => setTimeout(r, 250));
    return { pill: holder.querySelector('.note-say')?.textContent ?? '', title: ring.title };
  });
  check('scan: a press says the printed name and the verdict', said.pill && said.title.startsWith(said.pill.split(' (')[0]), `pill "${said.pill}" ring "${said.title}"`);
  await page.screenshot({ path: `${OUT}/scan-390-pressed.png` });
  await page.close();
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
