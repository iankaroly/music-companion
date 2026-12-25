// A PLAYER'S OWN TRANSPOSED PART ON THE SCREEN (wave 9 transpose; src/analysis/transposition.js, ui/score.js sayPart): an engraved page
// and a take that sounds a tone below it (a B flat clarinet reading its own part), and the same as a MusicXML file with <transpose>.
//   APP=http://localhost:5294 OUT=<dir> node tools/transpose-display-check.mjs
// Headless; no microphone, no camera: the takes are made up.
import { readFile, mkdir } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';

const APP = process.env.APP ?? 'http://localhost:5294'; const OUT = process.env.OUT ?? '/tmp/transpose-display';
const SHELL = process.env.CHROME_SHELL ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
await mkdir(OUT, { recursive: true });
const font = (await readFile(new URL('./fonts/Bravura.otf', import.meta.url))).toString('base64');
const results = []; const check = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`); };
const settle = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox'], protocolTimeout: 240000 });

async function open(page, stored) {
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.evaluate((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, stored);
  await page.goto(APP, { waitUntil: 'domcontentloaded' }); await settle(1500);
  await page.evaluate(() => { document.querySelector('#welcome')?.remove(); document.querySelector('#welcome-card')?.remove(); });
}
// makes the page and the take (or opens the stored ones), draws the review and the Score tab
const show = (page, ids = null) => page.evaluate(async ({ b64, ids: had }) => {
  const { saveRecording, setRecordingScore, loadRecording } = await import('/src/store/db.js');
  let got = had;
  if (!got) {
    const { engravePart, takeFromWritten } = await import('/src/fixtures/engraved-page.js');
    const { scoreId, written } = await engravePart({ base64: b64, name: 'Own part', pages: 1, systems: 4, perSystem: 8, space: 13 });
    const notes = takeFromWritten(written, { from: 0, count: 32, spacing: 1.12, sounding: 1.1, lead: 0.5 })
      .map((n, i) => ({ ...n, midi: n.midi - 2 + (i === 7 ? 4 : 0), cents: 9 })).map((n) => ({ ...n, frequency: 440 * 2 ** ((n.midi + n.cents / 100 - 69) / 12) }));
    const { midiToName } = await import('/src/analysis/note-utils.js'); for (const n of notes) n.name = midiToName(n.midi);
    const readings = []; for (const n of notes) for (let t = n.start; t <= n.end; t += 0.0116) readings.push({ time: t, frequency: n.frequency, confidence: 0.95, rms: 0.05 });
    const seconds = Math.ceil(notes.at(-1).end) + 1;
    const recId = await saveRecording({ date: Date.now(), duration: seconds, sampleRate: 8000, audio: new Float32Array(8000 * seconds), notes, readings, a4: 440 });
    await setRecordingScore(recId, scoreId); got = { scoreId, recId, seconds, written: written.map((w) => midiToName(w.midi)), sounding: notes.map((n) => n.name) };
  }
  const score = await import('/src/ui/score.js'); const { renderFreeReview, selectPlayedNote } = await import('/src/ui/report.js'); const { Recorder } = await import('/src/audio/recording.js');
  await score.selectScore(got.scoreId); const data = await loadRecording(got.recId); const rec = new Recorder(8000); rec.push(new Float32Array(8000 * got.seconds));
  renderFreeReview(document, data.notes, rec, { readings: data.readings, a4: 440, recordingId: got.recId });
  await score.annotateTake(data.notes, { readings: data.readings, a4: 440, recordingId: got.recId });
  score.initScoreCard({ onPickNote: (note) => selectPlayedNote(note) }); document.querySelector('.tab-btn[data-tab="score"]')?.click();
  (await import('/src/ui/score-tab.js')).onScoreTabShown(); await score.renderScoreTab(); return got;
}, { b64: font, ids });
const look = async (page) => { await settle(2500); return page.evaluate(() => {
  const button = document.querySelector('#score-tab-summary .scan-part button'); const box = button?.getBoundingClientRect();
  return {
    rings: [...document.querySelectorAll('#score-stage .scan-note')].map((r) => ({ tone: r.dataset.tone ?? '', title: r.title })),
    part: [...document.querySelectorAll('#score-tab-summary .scan-part')].map((n) => n.textContent), high: box?.height ?? 0, on: !!box && box.left >= 0 && box.right <= innerWidth,
    said: document.querySelector('#score-tab-summary')?.textContent ?? '', tiles: [...document.querySelectorAll('.degree:not(#selected-note) b')].map((b) => b.textContent),
  }; }); };
const undo = (page) => page.evaluate(() => document.querySelector('#score-tab-summary .scan-part button').click());
const reader = (page) => page.evaluate(async () => {
  const score = await import('/src/ui/score.js'); const { readerState, close } = await import('/src/ui/reader.js'); await score.readCurrentScore(); let v = {};
  for (let i = 0; i < 25; i += 1) { await new Promise((r) => setTimeout(r, 200)); v = readerState().verdicts ?? {}; if (Object.keys(v).length) break; } close(); return Object.values(v).filter((k) => k !== 'none');
});
const errors = []; const fresh = async (w, h) => { const c = await browser.createBrowserContext(); const page = await c.newPage(); await page.setViewport({ width: w, height: h, deviceScaleFactor: 2, isMobile: w < 600, hasTouch: w < 600 }); page.on('pageerror', (e) => errors.push(String(e).slice(0, 160))); return page; };

for (const [w, h] of [[390, 844], [1280, 900]]) {
  const page = await fresh(w, h); await open(page, { instrument: 'winds', 'scan-transpose': 'on' }); const ids = await show(page); let got = await look(page);
  check(`${w}: only the family is known: the page is read as the B flat part, and says so once`, got.rings.length >= 30 && got.part.length === 1 && got.part[0].startsWith('Read as a part in B flat. Undo') && !/octave (above|below)/.test(got.said), `${got.rings.length} rings, "${got.part.join('|')}"`);
  check(`${w}: the Undo is a finger high and on the screen`, got.high >= 44 && got.on, `${got.high} px`);
  const names = got.rings.map((r) => /^(\S+?)\s*·/.exec(r.title)?.[1]);
  check(`${w}: the rings say the printed names`, names.filter((n, i) => n === ids.written[i]).length >= 30, got.rings[2].title);
  check(`${w}: the wrong note is named as the page would print it`, got.rings[7].tone === 'wrong' && !got.rings[7].title.includes(ids.sounding[7]), got.rings[7].title);
  check(`${w}: the other rings are judged (9 cents sharp), none wrong`, got.rings.filter((r, i) => i !== 7 && r.tone === 'sharp').length >= 20 && got.rings.filter((r) => r.tone === 'wrong').length === 1, got.rings.map((r) => r.tone).join(' '));
  check(`${w}: the tiles beside the page say the page's names`, got.tiles.length >= 30 && ids.written.every((n, i) => i === 7 || got.tiles[i] === n), `${got.tiles.slice(0, 6).join(' ')} | page ${ids.written.slice(0, 6).join(' ')} | sounds ${ids.sounding.slice(0, 6).join(' ')}`);
  await page.screenshot({ path: `${OUT}/part-${w}.png` });
  const paper = await reader(page); check(`${w}: the full-screen page judges the same rings`, paper.length === got.rings.filter((r) => r.tone).length, `${paper.length}`);
  await show(page, ids); await look(page);
  // a note that comes back later in the take: "Compare your other <name>" names it as the page does, and as it sounds once undone
  const at = ids.written.findIndex((n, i) => i !== 7 && ids.written.some((m, k) => k > i && k !== 7 && m === n));
  const compare = () => page.evaluate(() => { const b = document.querySelector('#compare'); return b.hidden ? null : b.textContent; });
  await page.evaluate((i) => document.querySelectorAll('.degree:not(#selected-note)')[i].click(), at); await settle(400); const other = await compare();
  check(`${w}: "Compare your other" names the note as printed`, !!other && other.startsWith(`Compare your other ${ids.written[at]} (`), `${other} | page ${ids.written[at]}, sounds ${ids.sounding[at]}`);
  await undo(page); got = await look(page); const after = await compare();
  check(`${w}: …and as it sounds once undone`, !!after && after.startsWith(`Compare your other ${ids.sounding[at]} (`), after);
  check(`${w}: undone, the page is at the printed pitch: refused, with one line and the way back`, got.rings.length === 0 && got.part.length === 1 && got.part[0].startsWith('Read at the printed pitch: this take does not match it. Undo'), `${got.rings.length} rings, "${got.part.join('|')}"`);
  check(`${w}: …the tiles say the sounding names again`, ids.sounding.every((n, i) => got.tiles[i] === n), got.tiles.slice(0, 6).join(' '));
  await page.screenshot({ path: `${OUT}/undone-${w}.png` });
  check(`${w}: …and so has the full-screen page`, (await reader(page)).length === 0);
  await open(page, {}); await show(page, ids); got = await look(page); check(`${w}: opened again another day it is still undone`, got.rings.length === 0 && got.part.length === 1);
  await undo(page); got = await look(page); check(`${w}: the undo undone: the B flat part again, said once`, got.rings.length >= 30 && got.part.length === 1 && got.part[0].startsWith('Read as a part'), `${got.rings.length} rings`);
  if (w === 390) {
    await open(page, {}); await show(page, ids); got = await look(page); check('stored take opened again: the same part', got.rings.length >= 30 && got.part.length === 1);
    await open(page, { instrument: 'strings' }); await show(page, ids); got = await look(page); console.log(`INFO  the family changed to strings since: ${got.rings.length} rings, "${got.part.join('|')}"`);
    await open(page, { tunerSettings: '["2","equal","0"]' }); await show(page, ids); got = await look(page); check('strings, but the tuner is set to B flat: read as that part', got.rings.length >= 30 && got.part[0]?.startsWith('Read as a part in B flat'));
    const tune = async (set) => { await page.evaluate(async (v) => { localStorage.setItem('tunerSettings', JSON.stringify([v, 'equal', '0'])); await (await import('/src/ui/score.js')).renderScoreTab(); }, set); return look(page); };
    got = await tune('0'); check('the tuner set back to C with the review open: paired again, refused', got.rings.length === 0 && got.part.length === 0, `${got.rings.length} rings`);
    got = await tune('2'); check('…and to B flat again: the part again', got.rings.length >= 30 && got.part.length === 1, `${got.rings.length} rings`);
    await open(page, { instrument: 'winds', tunerSettings: '["9","equal","0"]' }); await show(page, ids); got = await look(page); check('a doubler: the tuner says E flat, the part is in B flat: read as B flat', got.rings.length >= 30 && got.part[0]?.startsWith('Read as a part in B flat'), got.part.join('|'));
    await open(page, { instrument: 'winds', tunerSettings: '["0","equal","0"]', 'scan-transpose': 'off' }); await show(page, ids); got = await look(page); check('the option off: as before, refused and no word of a part', got.rings.length === 0 && got.part.length === 0, got.said.slice(0, 120));
  }
  await page.close();
}
{
  const page = await fresh(390, 844); await open(page, { instrument: 'winds' });
  const part = (by) => page.evaluate(async (by) => {
    const steps = ['C', 'D', 'E', 'F', 'G', 'A', 'G', 'F', 'E', 'D', 'E', 'F', 'G', 'E', 'D', 'C']; const PC = { C: 60, D: 62, E: 64, F: 65, G: 67, A: 69 };
    const xml = `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Clarinet in B flat</part-name></score-part></part-list><part id="P1">${[0, 1, 2, 3].map((m) => `<measure number="${m + 1}">${m ? '' : `<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef>${by ? `<transpose><diatonic>-1</diatonic><chromatic>${by}</chromatic></transpose>` : ''}</attributes>`}${steps.slice(4 * m, 4 * m + 4).map((s) => `<note><pitch><step>${s}</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>`).join('')}</measure>`).join('')}</part></score-partwise>`;
    const { midiToName } = await import('/src/analysis/note-utils.js'); const db = await import('/src/store/db.js'); const score = await import('/src/ui/score.js');
    const notes = steps.map((s, i) => { const midi = PC[s] + by; return { midi, name: midiToName(midi), cents: 9, start: 0.5 + i, end: 1.45 + i, frequency: 440 * 2 ** ((midi + 0.09 - 69) / 12) }; });
    const readings = []; for (const n of notes) for (let t = n.start; t <= n.end; t += 0.0116) readings.push({ time: t, frequency: n.frequency, confidence: 0.95, rms: 0.05 });
    const id = await db.saveScore({ name: 'Clarinet', xml, date: Date.now() }); await score.selectScore(id);
    const { renderFreeReview } = await import('/src/ui/report.js'); const { Recorder } = await import('/src/audio/recording.js'); const rec = new Recorder(8000); rec.push(new Float32Array(8000 * 18));
    renderFreeReview(document, notes, rec, { readings, a4: 440 }); await score.annotateTake(notes, { readings, a4: 440 }); document.querySelector('.tab-btn[data-tab="score"]')?.click();
    (await import('/src/ui/score-tab.js')).onScoreTabShown(); const view = await score.renderScoreTab(); await new Promise((r) => setTimeout(r, 1500));
    return { kinds: [...(view?.verdicts ?? new Map()).values()].map((v) => `${v.kind}:${v.printed}:${v.played}`), tiles: [...document.querySelectorAll('.degree:not(#selected-note) b')].map((b) => b.textContent), want: steps.map((s) => `${s}4`) };
  }, by);
  const plain = await part(0); const got = await part(-2); // the control: the same music with no <transpose>, played as printed
  check('notation: a file with <transpose> played right says, note for note, what the same music without one says, in the page\'s names', got.kinds.length === 16 && got.kinds.join() === plain.kinds.join() && got.kinds.filter((k, i) => k === `sharp:${got.want[i]}:${got.want[i]}`).length >= 15 && got.want.every((n, i) => got.tiles[i] === n), `${got.kinds.join(' ')} | control's last ${plain.kinds.at(-1)} | tiles ${got.tiles.slice(0, 5).join(' ')}`);
  await page.screenshot({ path: `${OUT}/notation-390.png` }); await page.close();
}
{ // the family said in Settings with the review open; nothing stored under scan-transpose: the default
  const page = await fresh(1280, 900); await open(page, { instrument: 'strings' }); await show(page); const before = await look(page);
  const there = await page.evaluate(() => { document.querySelector('#settings-btn')?.click(); const b = document.querySelector('[data-instrument="winds"]'); b?.click(); return !!b; }); const after = await look(page);
  check('strings refuse a B flat page; winds chosen in Settings and the open review has its rings, by default', there && before.part.length === 0 && after.rings.length >= 30 && after.part[0]?.startsWith('Read as a part in B flat.'), `${before.rings.length} -> ${after.rings.length} rings, "${after.part.join('|')}"`);
  await page.close();
}
check('no error in the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); const failed = results.filter((r) => !r).length; console.log(failed ? `\n${failed} FAILED` : '\nALL PASS'); process.exit(failed ? 1 : 0);
