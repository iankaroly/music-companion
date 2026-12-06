// THE TWO-TAP FIX FOR A CLICK THE APP IS NOT SURE OF, through the door a finger uses.
//
// A notation score, a take with a stretch the audio did not give up (so those notes are placed by estimate), and
// a tempo that leans in that stretch so the estimate is visibly wrong. What is asserted, in the order a player
// meets it:
//   1. notes the app is unsure of wear a small dotted ring (and a spoken label); notes it heard wear nothing and
//      are not touched by this feature
//   2. tapping one opens the strip, and the strip is on screen and big enough for a finger
//   3. tapping the strip puts the note there, moves its neighbours, and leaves the heard notes alone
//   4. Undo puts everything back exactly
//   5. the same in the dark theme
// Screenshots are left in $OUT to be LOOKED at. NO MICROPHONE, NO CAMERA: the take is synthesised.
//
//   npm run dev -- --port 5199      (another terminal)
//   node tools/click-fix-check.mjs
//   ALIGNER=old node tools/click-fix-check.mjs  a stored aligner choice (aligner-option.js); unset = the app's default
//   STOP=34 node tools/click-fix-check.mjs    the take stops after note 33: the path with jumps does not read it whole in one
//                                              run, which is where a pin once moved nothing (w5-notdef review)

import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const APP = process.env.APP ?? 'http://localhost:5199';
// the shots go to $OUT, or a folder of the system's own temp (the old built-in folder was one session's scratchpad, gone)
const OUT = process.env.OUT ?? join(tmpdir(), 'click-fix-check');
mkdirSync(OUT, { recursive: true });
const SHELL = process.env.CHROME_SHELL
  ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/`
    + 'mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell';

const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox'], protocolTimeout: 240000 });
const page = await browser.newPage();
const STOP = Number(process.env.STOP) || null; // null: the take plays to the end (Infinity would not cross into the page)
const THEME = process.env.THEME === 'dark' ? 'dark' : 'light';
const WIDE = process.env.WIDTH ? Number(process.env.WIDTH) : 390;
await page.setViewport({ width: WIDE, height: 844, deviceScaleFactor: 2, hasTouch: false });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(pass);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
};
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

// ALIGNER=old|hybrid|jumps|jumps+attack|jumps+attack+repeats: the choice a viewer stored (aligner-option.js); unset = the default
if (process.env.ALIGNER) await page.evaluateOnNewDocument((a) => localStorage.setItem('aligner', a), process.env.ALIGNER);
await page.goto(APP, { waitUntil: 'domcontentloaded' });
await settle(1500);
await page.evaluate(() => {
  document.querySelector('#welcome')?.remove();
  [...document.querySelectorAll('button')].find((b) => /start playing/i.test(b.textContent ?? ''))?.click();
});

// Six bars of eight quavers in 4/4, a made-up melody for a melody instrument (the app never asks which).
const MELODY = [0, 2, 4, 5, 7, 5, 4, 2, 0, 4, 7, 9, 7, 4, 2, 0];
const xml = (() => {
  const step = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  let notes = '';
  for (let m = 0; m < 6; m++) {
    notes += `<measure number="${m + 1}">`;
    if (m === 0) notes += '<attributes><divisions>2</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
    for (let k = 0; k < 8; k++) {
      const deg = MELODY[(m * 8 + k) % MELODY.length] % 7;
      const octave = 4 + (MELODY[(m * 8 + k) % MELODY.length] >= 7 ? 1 : 0);
      notes += `<note><pitch><step>${step[deg]}</step><octave>${octave}</octave></pitch><duration>1</duration><type>eighth</type></note>`;
    }
    notes += '</measure>';
  }
  return `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Melody</part-name></score-part></part-list><part id="P1">${notes}</part></score-partwise>`;
})();

// The theme is chosen BEFORE the music is engraved: the engraver takes its ink from the theme when it draws.
await page.evaluate(async (theme) => {
  const { applyTheme } = await import('/src/ui/theme.js');
  applyTheme(theme);
}, THEME);

const setup = await page.evaluate(async ({ text, stop }) => {
  const db = await import('/src/store/db.js');
  const { parseScore } = await import('/src/analysis/musicxml.js');
  const score = await import('/src/ui/score.js');
  const { renderFreeReview, selectPlayedNote } = await import('/src/ui/report.js');
  const { synthRecording } = await import('/src/fixtures/take-fixture.js');
  const id = await db.saveScore({ name: 'Click fix check', xml: text });
  score.clearSheet?.();
  await score.selectScore(id);
  const parsed = parseScore(text, { partIndex: 0 }).notes;
  // The truth: 48 quavers, a steady 0.3 s apart, except that bars 3-4 lean late and come back (a held, then hurried phrase).
  const truth = parsed.map((n, i) => {
    const lean = i >= 16 && i < 32 ? 0.45 * Math.sin((Math.PI * (i - 15)) / 17) : 0;
    return 0.8 + i * 0.3 + lean;
  });
  // The audio gave up notes 18-27 (merged into one sustained sound), and mis-heard nothing else.
  const lost = new Set([18, 19, 20, 21, 22, 23, 24, 25, 26, 27]);
  const played = [];
  parsed.forEach((n, i) => {
    if (lost.has(i) || (stop !== null && i >= stop)) return;
    played.push({ midi: n.midi, name: null, cents: ((i * 7) % 15) - 7, start: truth[i], end: truth[i] + 0.24 });
  });
  const rec = synthRecording([...played, { midi: parsed[22].midi, cents: 0, start: truth[18], end: truth[27] + 0.24 }]);
  const readings = played.map((n) => ({ time: n.start, frequency: 440 * 2 ** ((n.midi - 69) / 12), confidence: 0.95, rms: 0.05, midi: n.midi, cents: n.cents }));
  renderFreeReview(document, played, rec, { readings, a4: 440 });
  await score.annotateTake(played, { readings, a4: 440, recording: rec });
  score.initScoreCard({ onPickNote: (note, at, estimated) => selectPlayedNote(note, at, estimated) });
  const { onScoreTabShown } = await import('/src/ui/score-tab.js');
  document.querySelector('.tab-btn[data-tab="score"]')?.click();
  onScoreTabShown();
  const view = await score.renderScoreTab();
  window.__view = view;
  window.__ids = parsed.map((n) => n.id ?? n.scoreNoteId);
  window.__truth = truth;
  window.__dur = rec.duration;
  window.__lost = [...lost];
  window.__heard = parsed.map((n, i) => i).filter((i) => !lost.has(i) && (stop === null || i < stop));
  return { notes: parsed.length, ok: view?.ok, sample: Object.keys(parsed[0]) };
}, { text: xml, stop: STOP });
await settle(800);
console.log('setup', JSON.stringify(setup));

const snapshot = () => page.evaluate(() => {
  const v = window.__view;
  const out = {};
  for (const [id, c] of v.clicks ?? []) out[id] = { start: c.start, uncertain: !!c.uncertain, pinned: !!c.pinned, estimated: !!c.estimated };
  // under the path with jumps (aligner-option.js 'jumps', 'jumps+attack') a note it found nobody played has no time at
  // all: the page offers it the same fix ("not found in the recording, tap to set it", score-view.js lookAt)
  const refused = [...v.map].filter(([, e]) => e.gnote?.getSVGGElement?.()?.getAttribute('data-refused') === 'true').map(([sid]) => sid);
  return {
    clicks: out,
    refused,
    unsure: document.querySelectorAll('#score-stage .score-mark.unsure').length,
    set: document.querySelectorAll('#score-stage .score-mark.set').length,
    estimated: document.querySelectorAll('#score-stage [data-estimated="true"]').length,
  };
});
const shot = async (name) => {
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
  console.log('  shot', `${OUT}/${name}.png`);
};

const before = await snapshot();
const ids = await page.evaluate(() => window.__ids);
const truth = await page.evaluate(() => window.__truth);
const lostIdx = await page.evaluate(() => window.__lost);
const heardIdx0 = await page.evaluate(() => window.__heard);
const timedAt = (snap, i) => Number.isFinite(snap.clicks[ids[i]]?.start);
const uncertainIdx = ids.map((id, i) => (before.clicks[id]?.uncertain ? i : -1)).filter((i) => i >= 0);
check('the review draws and the page matched the notes', setup.ok === true, `${setup.notes} notes`);
// Every note the audio gave up is marked. A few HEARD notes beside the gap are marked too: the tempo leans there,
// the line the aligner fits rejects their pairing, and a note placed by estimate is a note the app is unsure of.
const refusedIdx = ids.map((id, i) => (before.refused.includes(id) ? i : -1)).filter((i) => i >= 0);
check('every note with no sound of its own is marked (or, with no time at all, offered the fix), and the ring count is the flag count',
  lostIdx.every((i) => uncertainIdx.includes(i) || (refusedIdx.includes(i) && !before.clicks[ids[i]])) && before.unsure === uncertainIdx.length,
  `${before.unsure} dotted rings, uncertain indices ${uncertainIdx.join(',')}${refusedIdx.length ? `; no time, offered the fix: ${refusedIdx.join(',')}` : ''}`);
check('heard notes away from the gap are not marked, and carry no ring',
  ids.every((id, i) => (i >= 12 && i <= 36) || (!before.clicks[id]?.uncertain && !before.clicks[id]?.pinned)));
// ... and have a time at all: a note with no time has no flag, so the check above passed on nothing where the path with jumps
// gave notes 25-47 no time (w5-notdef review: the take's recording ended in the held sound, take-fixture.js synthRecording)
const untimed = heardIdx0.filter((i) => !lostIdx.includes(i) && !timedAt(before, i));
check('every heard note outside the lost stretch has a time', untimed.length === 0, untimed.length ? `no time: ${untimed.join(',')}` : `${heardIdx0.length} heard notes`);
await page.evaluate(() => document.querySelector('#score-stage')?.scrollIntoView({ block: 'start' }));
await settle(300);
await shot(`1-marked-${THEME}-${WIDE}`);

// -- tap 1: a marked note, with a real mouse at its own coordinates
const pick = lostIdx[Math.floor(lostIdx.length / 2)];
const pickId = ids[pick];
// the error of the stretch is summed over the lost notes that have a time before AND after the fix (all of them under
// 'old'; under jumps a note with no time is counted apart, and a note that gets one only by the fix is said)
const timed = (snap, i) => Number.isFinite(snap.clicks[ids[i]]?.start);
const errOf = (snap, list) => list.map((i) => Math.abs(snap.clicks[ids[i]].start - truth[i]));
const aim = await page.evaluate(async (i) => {
  const v = window.__view;
  const entry = [...v.map].find(([sid]) => sid === window.__ids[i]);
  const el = entry[1].gnote.getSVGGElement();
  el.scrollIntoView({ block: 'center' });
  await new Promise((r) => setTimeout(r, 300));
  const b = el.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2, label: el.getAttribute('aria-label') };
}, pick);
console.log('  aria-label of the marked note:', aim.label);
check('the legend explains the ring', await page.evaluate(() => /guess/i.test(document.querySelector('#score-legend')?.textContent ?? '')));
check('a marked note says out loud that its place is a guess', /guess/i.test(aim.label ?? ''), aim.label);
await page.mouse.click(aim.x, aim.y);
await settle(500);
const strip = await page.evaluate(() => {
  const el = document.querySelector('#click-fix');
  if (!el || el.hidden) return null;
  const line = el.querySelector('.click-fix-line').getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return { state: el.dataset.state, say: el.querySelector('.click-fix-say').textContent, line: { x: line.left, y: line.top, w: line.width, h: line.height }, onscreen: r.top >= 0 && r.bottom <= innerHeight, hit: (() => { const e = document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2); return !!e?.closest('.click-fix-line'); })() };
});
check('tapping the marked note opens the strip, in view, reachable by a finger', !!strip && strip.state === 'asking' && strip.onscreen && strip.hit && strip.line.h >= 44,
  strip ? `${strip.say} | line ${Math.round(strip.line.w)}x${Math.round(strip.line.h)}` : 'no strip');
await shot(`2-correcting-${THEME}-${WIDE}`);

// -- tap 2: the right place on the recording. The strip is slid sideways to it first, the way a thumb would.
const scale = await page.evaluate((t) => {
  const l = document.querySelector('.click-fix-line');
  const tr = document.querySelector('.click-fix-track');
  const pps = tr.offsetWidth / window.__dur; // not aria-valuemax: that is rounded to a tenth
  const startedAt = l.scrollLeft;
  l.scrollLeft = Math.max(0, t * pps - l.clientWidth / 2);
  const box = l.getBoundingClientRect();
  return { pps, startedAt, scrollLeft: l.scrollLeft, x: box.left, y: box.top + box.height / 2, w: box.width, scrolls: tr.offsetWidth > l.clientWidth };
}, truth[pick]);
await settle(200);
check('the strip is wider than the screen at a scale a finger can use', scale.scrolls && scale.pps >= 60, `${scale.pps.toFixed(0)} px per second = ${(1000 / scale.pps).toFixed(0)} ms a pixel`);
const wantX = scale.x + 1 + truth[pick] * scale.pps - scale.scrollLeft; // +1: the strip's border
await page.mouse.click(wantX, scale.y);
await settle(700);
const after = await snapshot();
const both = lostIdx.filter((i) => timed(before, i) && timed(after, i));
const errBefore = errOf(before, both);
const errAfter = errOf(after, both);
const sum = (a) => a.reduce((s, v) => s + v, 0);
check('the pinned note lands where it was tapped (within two pixels of the strip)', Math.abs(after.clicks[pickId].start - truth[pick]) < 2 / scale.pps,
  `${after.clicks[pickId].start.toFixed(3)} vs truth ${truth[pick].toFixed(3)}`);
check('it is now a set note, not a guess', after.clicks[pickId].pinned && !after.clicks[pickId].uncertain && after.set === 1);
const moved = both.filter((i) => i !== pick && Math.abs(after.clicks[ids[i]].start - before.clicks[ids[i]].start) > 0.01).length;
// on every aligner choice (the old estimate and the path with jumps alike re-solve the guesses around a pin; w5-notdef review:
// the path with jumps once kept them on their old grid in a take it did not read whole in one run)
const aligner = await page.evaluate(async () => (await import('/src/analysis/aligner-option.js')).loadAligner());
check(`the notes around it moved with it (${aligner})`, moved >= 3, `${moved} of ${lostIdx.length - 1} neighbours moved`);
const timedOrder = ids.map((id, i) => ({ i, t: after.clicks[id]?.start })).filter((x) => Number.isFinite(x.t));
const outOfOrder = timedOrder.filter((x, k) => k > 0 && x.t < timedOrder[k - 1].t - 1e-9).map((x) => x.i);
check('the notes stay in order around the pin', outOfOrder.length === 0,
  outOfOrder.length ? `before its predecessor: ${outOfOrder.join(',')}` : `${pick - 1}: ${after.clicks[ids[pick - 1]]?.start?.toFixed(3)}, pin ${after.clicks[pickId].start.toFixed(3)}, ${pick + 1}: ${after.clicks[ids[pick + 1]]?.start?.toFixed(3)}`);
check('and the stretch is closer to the truth than before', sum(errAfter) < sum(errBefore),
  `summed error ${sum(errBefore).toFixed(2)}s -> ${sum(errAfter).toFixed(2)}s over ${both.length} of ${lostIdx.length} lost notes${both.length < lostIdx.length ? ` (no time before or after: ${lostIdx.filter((i) => !both.includes(i)).join(',')})` : ''}`);
const startOf = (snap, id) => snap.clicks[id]?.start ?? null;
const sameStart = (a, b) => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-9);
// Untouched = within one pixel of the strip. The old estimate keeps them exactly. Under the path with jumps a pin the path reads
// whole in one run goes to the gap path (gap-path.js hybridClicks), and on this synthetic sound (a sine that decays at 6/s) it
// confirms ONE heard anchor of 31: the pin opens a gap from that anchor to itself and the heard notes in it are solved again,
// then put back on their attacks ('attack'), 1-3 ms off (w5-notdef fix report; without 'attack', ~100 ms: not a notation choice).
const pixel = 1 / scale.pps;
const farMoved = ids.map((id, i) => i).filter((i) => !lostIdx.includes(i) && Math.abs(i - pick) >= 14
  && !sameStart(startOf(after, ids[i]), startOf(before, ids[i])) && !(Math.abs(startOf(after, ids[i]) - startOf(before, ids[i])) < pixel));
check('heard notes far from the fix are untouched (to within a pixel of the strip)', farMoved.length === 0,
  farMoved.map((i) => `${i}: ${startOf(before, ids[i])?.toFixed(3)} -> ${startOf(after, ids[i])?.toFixed(3)}`).join(', '));
const done = await page.evaluate(() => ({ state: document.querySelector('#click-fix')?.dataset.state, say: document.querySelector('#click-fix .click-fix-say')?.textContent, undo: !document.querySelector('.click-fix-undo')?.disabled }));
// and only what happened: "moved with it" where its neighbours moved, not where the aligner kept them (jumps)
check('the strip says what happened and offers Undo', done.state === 'done' && done.undo && /moved with it/.test(done.say ?? '') === (moved > 0), done.say);
await shot(`3-corrected-${THEME}-${WIDE}`);

// -- a press on another (heard) note leaves the answer and its Undo: only the QUESTION names a note (click-fix.js
// closeQuestionOf; wave 3 codefix review: hiding on every press lost Undo on the next press)
{
  const heardIdx = ids.findIndex((id, i) => i < 10 && Number.isFinite(after.clicks[id]?.start) && !after.clicks[id]?.uncertain && !after.clicks[id]?.pinned);
  const spot = heardIdx < 0 ? null : await page.evaluate(async (k) => {
    const el = [...window.__view.map].find(([sid]) => sid === window.__ids[k])[1].gnote.getSVGGElement();
    el.scrollIntoView({ block: 'center' });
    await new Promise((r) => setTimeout(r, 250));
    const b = el.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  }, heardIdx);
  if (spot) { await page.mouse.click(spot.x, spot.y); await settle(400); }
  const kept = await page.evaluate(() => { const el = document.querySelector('#click-fix'); return el && !el.hidden ? { state: el.dataset.state, undo: !document.querySelector('.click-fix-undo')?.disabled } : null; });
  check('a press on a heard note after a fix keeps the strip that says so, with Undo', heardIdx >= 0 && kept?.state === 'done' && kept.undo, `note ${heardIdx}: ${JSON.stringify(kept)}`);
  await page.evaluate(() => document.querySelector('.click-fix-undo')?.scrollIntoView({ block: 'center' }));
  await settle(200);
}

// -- undo
await page.click('.click-fix-undo');
await settle(500);
const undone = await snapshot();
const same = ids.every((id) => sameStart(startOf(undone, id), startOf(before, id)));
const worst = Math.max(...ids.map((id) => (sameStart(startOf(undone, id), startOf(before, id)) ? 0 : Math.abs((startOf(undone, id) ?? Infinity) - (startOf(before, id) ?? -Infinity)))));
check('Undo puts every note back exactly where the app had it', same && undone.set === 0 && undone.unsure === before.unsure && undone.refused.join() === before.refused.join(),
  `worst difference ${worst}, set rings ${undone.set}, unsure ${undone.unsure} vs ${before.unsure}, no time ${undone.refused.length} vs ${before.refused.length}`);

// -- the strip names the note it was opened on: a press on another note closes it, a press on another marked note retargets it
const tapNote = async (i) => {
  const at = await page.evaluate(async (k) => {
    const el = [...window.__view.map].find(([sid]) => sid === window.__ids[k])[1].gnote.getSVGGElement();
    el.scrollIntoView({ block: 'center' });
    await new Promise((r) => setTimeout(r, 250));
    const b = el.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  }, i);
  await page.mouse.click(at.x, at.y);
  await settle(400);
  return page.evaluate(() => { const el = document.querySelector('#click-fix'); return el && !el.hidden ? { state: el.dataset.state, say: el.querySelector('.click-fix-say').textContent } : null; });
};
const heardFar = ids.findIndex((id, i) => i < 10 && Number.isFinite(undone.clicks[id]?.start) && !undone.clicks[id]?.uncertain && !undone.clicks[id]?.pinned);
const unsureNow = ids.map((id, i) => (undone.clicks[id]?.uncertain ? i : -1)).filter((i) => i >= 0);
const opened = await tapNote(pick);
const other = unsureNow.find((i) => i !== pick);
const retarget = other === undefined ? null : await tapNote(other);
const labelOf = (i) => page.evaluate((k) => [...window.__view.map].find(([sid]) => sid === window.__ids[k])[1].gnote.getSVGGElement().getAttribute('aria-label') ?? '', i);
const otherBar = other === undefined ? null : (await labelOf(other)).match(/bar \d+/i)?.[0] ?? null;
check('a press on another marked note retargets the strip to that note', opened?.state === 'asking' && (other === undefined || (retarget?.state === 'asking' && retarget.say !== opened.say)),
  `${opened?.say?.slice(0, 40)} -> ${retarget?.say?.slice(0, 40)}${otherBar ? ` (${otherBar})` : ''}`);
const closed = heardFar >= 0 ? await tapNote(heardFar) : 'no heard note';
await shot(`4-pressed-other-${THEME}-${WIDE}`);
check('a press on a heard note closes the strip that named another note', heardFar >= 0 && closed === null, `note ${heardFar}: ${JSON.stringify(closed)}`);

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
const failed = results.filter((r) => !r).length;
console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED');
process.exit(failed ? 1 : 0);
