// The scanned page IN the review, not on a music stand.
//
// What was asked for: recording against a photograph should end the same way
// recording against MusicXML does — the score in the review card, under the
// transport, beside the zoomed graph, with the note being heard lit and every
// note clickable for a drone and a close-up. NOT thrown into the full-screen
// reader, which is for playing from rather than thinking about.
//
// So this checks the review, and it checks it as a player meets it: press Stop
// with a scan chosen, then look at the Score tab.
//
//   npm run dev            (in another terminal, on port 5199)
//   node tools/scan-review-check.mjs
//
import { readFile } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';

// The headless SHELL rather than the Chrome app: launching the app puts a
// bouncing icon in the Dock every time this runs.
const SHELL = process.env.CHROME_SHELL
  ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/`
    + 'mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const PORT = process.env.PORT ?? '5199';
const font = (await readFile(new URL('./fonts/Bravura.otf', import.meta.url))).toString('base64');

const browser = await puppeteer.launch({
  executablePath: SHELL,
  headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1024, height: 1366, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

// THE SCAN ALIGNER (aligner-option.js `scan-aligner`): `SCAN_ALIGNER=hybrid node tools/scan-review-check.mjs` runs the
// whole check with the option on. The take is a tone made from its own notes (it was silence, which an aligner that listens
// cannot be checked on) and the review is handed the recording, as main.js hands it. Unset: the app's default.
// ESTIMATES=on: the whole check with the estimates beside the grey notes (analysis/tuning-option.js), which may change none of it but
// a grey ring's words (the estimate, then the same reason).
if (process.env.ESTIMATES) await page.evaluateOnNewDocument((v) => localStorage.setItem('tuning-estimates', v), process.env.ESTIMATES);
if (process.env.SCAN_ALIGNER) await page.evaluateOnNewDocument((v) => localStorage.setItem('scan-aligner', v), process.env.SCAN_ALIGNER);
// PAIRING=path+scraps+long: the same check with another stored pairing.
if (process.env.PAIRING) await page.evaluateOnNewDocument((v) => localStorage.setItem('pairing', v), process.env.PAIRING);
// …and every question the press times are asked (ui/scan-times.js, a worker per take) is written down: which aligner it
// asked and whether the audio went with it. The last check below holds every take with a pairing to the option.
await page.evaluateOnNewDocument(() => {
  const W = window.Worker;
  window.__asked = [];
  window.Worker = class extends W {
    postMessage(m, ...rest) {
      if (Array.isArray(m?.heads) && Array.isArray(m?.spans) && m.spans.length) {
        window.__asked.push({ aligner: m.options?.aligner ?? 'old', samples: m.options?.audio?.samples?.length ?? 0 });
      }
      return super.postMessage(m, ...rest);
    }
  };
});

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
await new Promise((r) => setTimeout(r, 1800));
await page.evaluate(() => {
  document.querySelector('#welcome')?.remove();
  document.querySelector('#welcome-card')?.remove();
});

// Two pages of real engraving, stored the way the app stores them — as Blobs.
// A data URL falls through readableImage to the missing-page placeholder and
// every page then reads as blank grey, which is a harness testing a fiction.
// Two pages of REAL MUSIC, and a take played from what is written on them.
//
// The pages were drawn ellipses on five lines until this round, and a page with
// no clef prices no notehead — so the review refuses to place a take on it,
// which is right, and which had left fourteen assertions here red: the rings,
// their colours, the press that opens a close-up, the sentence about the bars.
// Engraved in Bravura now, with a bass clef and a signature, and the take is
// built from the page's own written pitches. See src/fixtures/engraved-page.js.
const built = await page.evaluate(async ({ b64 }) => {
  const { engravePart, takeFromWritten } = await import('/src/fixtures/engraved-page.js');
  const { scoreId, written } = await engravePart({
    base64: b64, name: 'Scanned part', pages: 2, systems: 5, perSystem: 8, space: 13,
  });
  const notes = takeFromWritten(written, { from: 0, count: 50, spacing: 0.2, sounding: 0.18, lead: 0 });
  const readings = notes.map((n) => ({
    time: n.start, frequency: n.frequency, confidence: 0.95, rms: 0.05,
    midi: n.midi, cents: n.cents,
  }));
  const { saveRecording, setRecordingScore } = await import('/src/store/db.js');
  const seconds = Math.ceil(notes.at(-1).end) + 1;
  // four harmonics a note, a 10 ms attack and a decay: something a listening aligner can hear (the review check of 9afcd14)
  const toneOf = (list, secs) => {
    const a = new Float32Array(44100 * secs);
    for (const n of list) {
      const f = n.frequency ?? 440 * 2 ** ((n.midi - 69) / 12);
      const s0 = Math.floor(n.start * 44100); const s1 = Math.min(a.length, Math.floor(n.end * 44100));
      for (let i = s0; i < s1; i++) {
        const t = (i - s0) / 44100; let v = 0;
        for (let h = 1; h <= 4; h++) v += Math.sin(2 * Math.PI * f * h * i / 44100) / h;
        a[i] += 0.2 * Math.min(1, t / 0.01) * Math.exp(-t * 2) * v;
      }
    }
    return a;
  };
  const recId = await saveRecording({
    date: Date.now(), duration: seconds, sampleRate: 44100,
    audio: toneOf(notes, seconds), notes, readings, a4: 440,
  });
  await setRecordingScore(recId, scoreId);
  window.__written = written;
  // EVERY TAKE BELOW IS HANDED ITS RECORDING TOO, a tone of its own notes, as main.js hands the review the recorder: with
  // the scan aligner on, a take without audio falls back to the old press, and the coloured rings, the cents, the
  // semitone question, the refusal and the cover page were checked on the old press under every choice (the review of
  // 9694fc9: one request of five asked the option).
  window.__recordingOf = async (list) => {
    const { Recorder } = await import('/src/audio/recording.js');
    const rec = new Recorder(44100);
    rec.push(toneOf(list, Math.ceil(Math.max(...list.map((n) => n.end))) + 1));
    return rec;
  };
  return { scoreId, recId, notes: notes.length };
}, { b64: font });

// NOTHING is read yet, which is the state a fresh import is in: the reading
// pass stands aside whenever the player is doing anything, so importing a part
// and recording straight away leaves it with nothing read. The review has to
// be the thing that fixes that.
const before = await page.evaluate(async (scoreId) => {
  const { loadScorePages } = await import('/src/store/db.js');
  const row = await loadScorePages(scoreId);
  return (row?.layout ?? []).filter(Boolean).length;
}, built.scoreId);
check('the part starts out unread, as a fresh import is', before === 0,
  `${before} pages read before the review`);

// Now stand where a player stands: the take just finished, on the Score tab.
const review = await page.evaluate(async ({ scoreId, recId }) => {
  const { selectScore, annotateTake, renderScoreTab } = await import('/src/ui/score.js');
  const { renderFreeReview } = await import('/src/ui/report.js');
  const { Recorder } = await import('/src/audio/recording.js');
  const { loadRecording } = await import('/src/store/db.js');
  await selectScore(scoreId);
  const data = await loadRecording(recId);
  // Kept, so the click check can ask about the very objects the review and the
  // page were both built from. Reloading it from the store would hand back
  // copies, and identity against a copy proves nothing either way.
  window.__takeNotes = data.notes;
  window.__takeReadings = data.readings;
  // The transport belongs to the review, and the review has to have the take.
  const rec = new Recorder(data.sampleRate ?? 44100);
  rec.push(data.samples ?? new Float32Array(data.audio ?? 0));
  renderFreeReview(document, data.notes, rec, {
    readings: data.readings, a4: data.a4, recordingId: recId,
  });
  await annotateTake(data.notes, { readings: data.readings, a4: data.a4, recordingId: recId, recording: rec });
  // The real flow: TAP the tab and let the app render it, exactly as a player
  // does. Calling renderScoreTab by hand here would hide whether the app's own
  // wiring reaches it — and the pages are read at this moment, which takes a
  // second or two a page, so it is waited for rather than assumed.
  document.querySelector('.tab-btn[data-tab="score"]')?.click();
  // Rendered through THIS module instance, deliberately.
  //
  // A dynamic import of '/src/ui/score.js' from a check is not the same module
  // record as main.js's own './ui/score.js' — the dev server serves them
  // separately, so the app's copy and the check's copy each have their own
  // `current`, `ready` and `onPick`. Everything above was set on this copy, so
  // this copy is the one that has to draw, and the picker has to be wired on it
  // as main.js wires its own. (In a build there is one bundle and one copy;
  // this is a property of driving the app from outside, not of the app.)
  const { selectPlayedNote } = await import('/src/ui/report.js');
  const { initScoreCard } = await import('/src/ui/score.js');
  initScoreCard({ onPickNote: (note) => selectPlayedNote(note) });
  const { onScoreTabShown } = await import('/src/ui/score-tab.js');
  onScoreTabShown();
  await renderScoreTab();

  // A reader that has never been built is not an OPEN reader — and `?.hidden`
  // on a missing element is undefined, which negates to "open" and would have
  // passed this check for the wrong reason in both directions.
  const readerEl = document.querySelector('#reader');
  const readerOpen = !!readerEl && !readerEl.hidden;
  // A ring's colour is the verdict on the sound a PRESS plays (note-verdict.js), and the press times come from a
  // worker a moment after the rings are drawn (scan-times.js): waited for, up to five seconds.
  for (let i = 0; i < 50; i += 1) {
    const all = [...document.querySelectorAll('#score-stage .scan-note')];
    if (all.length && all.every((n) => n.dataset.tone)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const notes = [...document.querySelectorAll('#score-stage .scan-note')];
  const onShownPage = notes.filter((n) => !n.closest('.scan-page')?.hidden);
  const dock = document.querySelector('#score-dock');
  return {
    readerOpen,
    pagesShown: document.querySelectorAll('#score-stage .scan-page').length,
    canvasWide: document.querySelector('#score-stage .scan-page canvas')?.width ?? 0,
    notes: notes.length,
    // A ring has to be big enough to see.
    // …on the page being SHOWN. The review turns pages now rather than
    // stacking them (scan-view.js), and a mark on a page nobody is looking at
    // has no box at all — measuring it says 0 and means nothing.
    smallest: onShownPage.length
      ? Math.round(Math.min(...onShownPage.map((n) => n.getBoundingClientRect().width))) : 0,
    tones: [...new Set(notes.map((n) => n.dataset.tone))].sort(),
    untoned: notes.map((n, i) => (n.dataset.tone ? null : i)).filter((i) => i !== null),
    dockHas: dock ? [...dock.children].map((c) => c.id) : [],
    summary: document.querySelector('#score-tab-summary')?.textContent ?? '',

  };
}, built);

// The pages are read for real — noteheads found in the pixels.
const read = await page.evaluate(async (scoreId) => {
  const { loadScorePages } = await import('/src/store/db.js');
  const row = await loadScorePages(scoreId);
  return {
    pages: (row?.layout ?? []).filter(Boolean).length,
    heads: (row?.layout ?? []).filter(Boolean)
      .reduce((sum, p) => sum + p.staves.reduce((s, st) => s + st.heads.length, 0), 0),
  };
}, built.scoreId);
// Every notehead that was printed, and not many more. An exact count was the
// old assertion and it is the wrong shape for a reader: what matters is that
// none of the eighty is missing, and that the page has not sprouted a dozen
// things that are not notes.
check('and the review finishes the reading, so every notehead is found',
  read.pages === 2 && read.heads >= 80 && read.heads <= 88,
  `${read.pages} pages, ${read.heads} noteheads (80 drawn)`);

check('recording against a scan does NOT throw you into the full-screen reader',
  review.readerOpen === false, `reader open=${review.readerOpen}`);
check('the photograph is in the review, drawn from the real pages',
  review.pagesShown >= 1 && review.canvasWide > 300,
  `${review.pagesShown} pages shown, canvas ${review.canvasWide}px`);
check('every note played has its ring on the page',
  review.notes === 50, `${review.notes} rings for 50 played`);
// The ring is a mark; the finger-sized target is the page's own hit test (note-press.js), measured in
// `npm run sync:e2e -- --shipped`.
check('and each is big enough to see', review.smallest >= 11,
  `smallest ${review.smallest}px`);
// THE TAKE HERE IS 0.18 s A NOTE IN THE BASS CLEF, one reading each: under the cents bench's gate (note-verdict.js)
// none of it can be read to the cent (80 periods of C3 is 612 ms), so every ring answers and every one is grey. The
// colours themselves are checked on a take of long, steady notes further down ("a take that can be judged").
check('every ring answers once the press times are in, and none of this short take is judged to the cent',
  review.tones.length === 1 && review.tones[0] === 'grey', `tones: ${review.tones.join(', ') || 'none'}${review.untoned.length ? `; no tone on rings ${review.untoned.join(',')}` : ''}`);
check('the transport and the zoomed graph are under it',
  review.dockHas.includes('playback-controls') && review.dockHas.includes('note-zoom'),
  `dock: ${review.dockHas.join(', ')}`);
// …AND THE THREE PANELS UNDER THEM. The held-for picker sat here with nothing
// to show — the buttons it builds live in #held-list, which stayed behind on
// the Record tab — and marking a passage and the landing figures were simply
// not on this screen. See BORROWED in score-tab.js.
check('…and so are the held list, the passages and the landing',
  ['held-list', 'passages', 'landing'].every((id) => review.dockHas.includes(id)),
  `missing: ${['held-list', 'passages', 'landing'].filter((id) => !review.dockHas.includes(id)).join(', ') || 'none'}`);


// --- the timing, against the bars the page actually has ----------------------
//
// WHAT THIS ASSERTED AND WHY IT CHANGED. It wanted the words "against the bars
// on the page", which the review said when it would time a take against any
// bars it found. It will not any more: scan-values.js refuses the written route
// unless the values inside the bars ADD UP to equal bars, and on a page like
// this one they do not (`npm run scan:bars-believed` is the measurement of
// why). So the sentence takes the other route and says what it CAN prove —
// where the barlines cut the take, and that an uneven stretch is therefore not
// a fact about anybody's pulse. That is the contract now, and it is the one
// worth holding: a review that claims a verdict it cannot support is the
// failure this whole section exists to prevent.
const timing = await page.evaluate(() => {
  const line = document.querySelector('#score-tab-summary')?.textContent ?? '';
  return {
    line,
    hasBars: /barlines found on this page|against the bars on the page/i.test(line),
    // …and it must not claim steadiness off bars it does not believe.
    overclaims: /bars are steady|steady bars/i.test(line),
  };
});
check('the review reports timing against the page\'s own bars',
  timing.hasBars === true && timing.overclaims === false, timing.line.slice(-140));

// --- pressing the page goes to the BAR, and the rings are not controls -------
//
// THIS BLOCK USED TO ASSERT THE OPPOSITE, and it was right to fail. It checked
// that pressing a ring opened that note's close-up graph and did not throw the
// full-screen score over the top of it — a real bug, fixed at the time. Then
// the contract changed, on purpose and on his instruction:
//
//   "I don't want to be able to press the note head. If you press the note
//    head, I just want to start at the beginning of that bar… No going to
//    individual notes, because I know that's not possible."
//
// A photograph gives the reader roughly one notehead where the paper has one,
// but not reliably THE one, so a note-level control on a scan is a control
// whose subject is the wrong note some of the time. A bar is a rectangle and
// is not wrong. The rings became `<span>`s with `pointer-events: none` and the
// bar layer went over them — so `readerOpen=true` here was the click falling
// through a ring to the stage, which is exactly what is meant to happen when
// you press somewhere that is not a bar.
//
// So the assertions are rewritten against the contract that exists, and the
// old ones are named above rather than deleted quietly. What is checked now:
// a bar press opens the close-up and does NOT open the reader, and a ring is
// not something a finger can press at all.
const picked = await page.evaluate(async () => {
  const { renderFreeReview } = await import('/src/ui/report.js');
  const { Recorder } = await import('/src/audio/recording.js');
  const notes = window.__takeNotes ?? [];
  // The report has to hold THESE notes: everything downstream keys off the
  // object's identity, and a copy reloaded from the store is a different note
  // as far as a Map is concerned.
  const rec = new Recorder(44100);
  rec.push(new Float32Array(44100 * 12));
  renderFreeReview(document, notes, rec, { readings: window.__takeReadings ?? [], a4: 440 });
  await new Promise((r) => setTimeout(r, 400));

  const ring = document.querySelector('#score-stage .scan-note');
  const ringIsAControl = !ring ? 'no rings'
    : `${ring.tagName}, pointer-events: ${getComputedStyle(ring).pointerEvents}`;

  const bars = [...document.querySelectorAll('#score-stage .scan-bar')];
  bars[3]?.click();
  await new Promise((r) => setTimeout(r, 800));

  const zoom = document.querySelector('#note-zoom');
  const reader = document.querySelector('#reader');
  const state = () => ({
    readerOpen: !!document.querySelector('#reader') && !document.querySelector('#reader').hidden,
    fullScreen: document.documentElement.hasAttribute('data-score-full'),
  });
  // …AND NOR DOES THE STRIP ABOVE THE PAGE. The bar boxes have stopped their
  // own click since they were built; the buttons that arm marking sat in the
  // same stage and never did, so pressing "Mark where you are" armed the mode
  // and then threw the part full screen over the page you were about to mark
  // on. Pressed with a real hit test, not `.click()`, because what is being
  // asked is what a finger reaches.
  const strip = [...document.querySelectorAll('#score-stage .bar-sync-bar button')];
  const pressed = [];
  for (const button of strip) {
    if (button.hidden) continue;
    const b = button.getBoundingClientRect();
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    if (hit !== button && !button.contains(hit)) { pressed.push(`${button.textContent}: covered`); continue; }
    hit.click();
    await new Promise((r) => setTimeout(r, 350));
    const after = state();
    pressed.push(`${button.textContent}: reader=${after.readerOpen} full=${after.fullScreen}`);
  }
  // …AND THE TOP OF THE PAGE, WHICH IS MARGIN AND NOT MUSIC.
  //
  // "when I click on the top of the score in the analysis section it opens it
  // which i dont want." A page's top margin has no notehead, no bar and no
  // control on it, so a press there used to fall through to the stage — which
  // had a listener for a click anywhere in it — and threw the part full screen.
  // Everything with something better to do with a tap had to stop the event
  // reaching that listener, and margin has nothing better to do.
  const sheet = document.querySelector('#score-stage .scan-page');
  const box = sheet?.getBoundingClientRect();
  let marginHit = 'no page';
  if (box) {
    sheet.scrollIntoView({ block: 'start' });
    await new Promise((r) => requestAnimationFrame(() => r()));
    const now = sheet.getBoundingClientRect();
    const x = Math.round(now.left + now.width / 2);
    // A row of the paper that NO bar box covers — the top of a page is only
    // margin where the first stave does not reach it, and on some pages it
    // does. Walking down finds the first row that is genuinely between things,
    // which is what a finger lands on when it misses.
    const boxes = [...document.querySelectorAll('#score-stage .scan-bar')]
      .map((b) => b.getBoundingClientRect());
    let y = null;
    for (let dy = 2; dy < Math.min(now.height, 400); dy += 3) {
      const at = now.top + dy;
      if (at < 4 || at > window.innerHeight - 4) continue;
      if (boxes.some((b) => at >= b.top && at <= b.bottom)) continue;
      y = Math.round(at);
      break;
    }
    if (y === null) {
      marginHit = 'no bare row on this page';
    } else {
      const on = document.elementFromPoint(x, y);
      marginHit = on ? `${on.tagName}.${(on.className || '-').toString().split(' ')[0]}` : 'nothing';
      on?.click();
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  // …AND THE STAGE ITSELF, which is where the listener was. A page whose staves
  // tile it has no bare row to press, so this is the part that cannot pass
  // vacuously: the element that used to open the stand on any click, clicked.
  document.querySelector('#score-stage')?.click();
  await new Promise((r) => setTimeout(r, 500));
  const readerAfterMargin = state();

  return {
    bars: bars.length,
    ringIsAControl,
    marginHit,
    readerAfterMargin,
    zoomOpen: !!zoom && zoom.hidden === false,
    zoomLabel: document.querySelector('#zoom-label')?.textContent ?? '',
    readerOpen: !!reader && !reader.hidden,
    fullScreen: document.documentElement.hasAttribute('data-score-full'),
    strip: strip.map((b) => b.textContent),
    pressed,
    ...state(),
  };
});

// Syncing the audio to the bars is on hold for this release (BAR_SYNC in
// ui/score.js). The assertions whose SUBJECT is a bar press are paused with it
// and come back untouched when it moves; everything else here — the rings, what
// they say, which page they land on, and that a tap does not throw the part
// full screen — is about the review and stands either way.
const barsOn = await page.evaluate(async () =>
  (await import('/src/ui/score.js')).barSyncOn?.() ?? true);
if (!barsOn) console.log('      (the bar layer is on hold — its own assertions are paused with it)');
check('a ring on a scanned page is a mark, not a control',
  /^SPAN, pointer-events: none$/.test(picked.ringIsAControl), picked.ringIsAControl);
if (barsOn) {
  check('pressing a bar opens the close-up under the graph',
    picked.zoomOpen === true,
    `${picked.bars} bars; #note-zoom open=${picked.zoomOpen}, label "${picked.zoomLabel}"`);
}
check('and does NOT throw the full-screen score over the top of it',
  picked.readerOpen === false && picked.fullScreen === false,
  `reader=${picked.readerOpen} full-screen=${picked.fullScreen}`);
check('pressing the top of the page does NOT throw it full screen',
  picked.readerAfterMargin?.readerOpen === false
    && picked.readerAfterMargin?.fullScreen === false,
  `landed on ${picked.marginHit}; reader=${picked.readerAfterMargin?.readerOpen}`
  + ` full=${picked.readerAfterMargin?.fullScreen}`);
if (barsOn) {
  check('nor does pressing the marking buttons above the page',
    picked.pressed.length > 0 && picked.pressed.every((line) => /reader=false full=false$/.test(line)),
    picked.pressed.join(' | ') || 'no buttons found');
  check('and the strip is down to the two marks',
    picked.strip.join(', ') === 'Mark where you are, Started here',
    picked.strip.join(', '));
}


// --- every ring carries ITS OWN note's reading -------------------------------
//
// The part a positional pairing gets wrong quietly: the marks are all there,
// they are all the right colour, and they are one notehead out. This used to be
// checked by pressing a ring and reading the box that opened; there is no such
// press any more (see above), so it is checked where the reading now lives —
// on the ring itself, which is what a pointer hovers and what a screen reader
// announces.
//
// Four notes out of the middle of the take, deterministic so a failure can be
// reproduced rather than hunted, each compared against what that note actually
// was rather than against a number typed into this file.
const random = await page.evaluate(async () => {
  const notes = window.__takeNotes ?? [];
  const rings = [...document.querySelectorAll('#score-stage .scan-note')];
  const { midiToName } = await import('/src/analysis/note-utils.js');
  const rows = [];
  for (const i of [3, 11, 23, 40]) {
    const ring = rings[i];
    rows.push({
      i,
      title: ring?.title ?? '',
      label: ring?.getAttribute('aria-label') ?? '',
      tone: ring?.dataset.tone ?? '',
      // the take is played from the written pitches, so the printed name is the played one
      wantName: Number.isFinite(notes[i]?.midi) ? midiToName(notes[i].midi) : '?',
    });
  }
  return { rings: rings.length, rows };
});
// A RING CARRIES ITS OWN PRINTED NOTE, and says why it is not judged. It used to carry the played note's distance from
// its nearest semitone (`+12¢`), which is not a reading of the printed note (cents bench, src-cases A).
check('a note picked out of the middle of the take shows its own printed name',
  random.rows.every((r) => r.title.startsWith(`${r.wantName} ·`)),
  random.rows.map((r) => `${r.i}→"${r.title}" (want ${r.wantName})`).join(' | '));
check('…and says it is not judged, and why, in grey',
  random.rows.every((r) => r.tone === 'grey' && (process.env.ESTIMATES === 'on' ? /an estimate: too short to read/ : /not judged: too short to read/).test(r.title)),
  random.rows.map((r) => `${r.i}→${r.tone || '""'}`).join(' | '));
check('and the ring says it out loud for a screen reader',
  random.rows.every((r) => r.label.includes(r.wantName) && (process.env.ESTIMATES === 'on' ? /an estimate/ : /not judged/).test(r.label)),
  random.rows.map((r) => `"${r.label}"`).join(' | '));

// --- a take across the page break, and one longer than the part -------------
//
// Two shapes that are easy to get wrong and easy not to notice.
//
// WHAT THIS BLOCK USED TO ASSERT, and why it changed. It played 200 notes at a
// part with 81 noteheads and required exactly 81 rings — a take longer than the
// part CAPPED at the heads that exist, with the surplus named. `pairNotes` has
// a confidence floor now (see `npm run scan:floor`), and 200 notes of a part
// played two and a half times through does not clear it: two thirds of the take
// cannot be where the marks say it is, so the pairing declines to place any of
// it. Holding the marks back is the better answer — "the marks are held back
// rather than put somewhere they might not belong" — and a check that demanded
// the cap was demanding the app guess.
//
// So the surplus take now has to be REFUSED, and the refusal has to be said out
// loud on the page. And the page-break case gets a take that can actually pair:
// the whole part, both pages of it, played in order.
const across = await page.evaluate(async () => {
  const { annotateTake, renderScoreTab, clearSheet } = await import('/src/ui/score.js');
  const { takeFromWritten } = await import('/src/fixtures/engraved-page.js');
  clearSheet();
  const written = window.__written ?? [];
  const notes = takeFromWritten(written, {
    from: 0, count: written.length, spacing: 0.3, sounding: 0.28, lead: 0,
  });
  await annotateTake(notes, {
    readings: notes.map((n) => ({
      time: n.start, frequency: n.frequency, confidence: 0.95, rms: 0.05,
      midi: n.midi, cents: n.cents,
    })),
    a4: 440, recording: await window.__recordingOf(notes),
  });
  await renderScoreTab();
  await new Promise((r) => setTimeout(r, 900));
  const rings = [...document.querySelectorAll('#score-stage .scan-note')];
  return {
    played: notes.length,
    rings: rings.length,
    pages: [...new Set(rings.map((r) => r.closest('.scan-page')?.dataset.page))].sort(),
  };
});
check('a take of the whole part is marked on both its pages',
  across.pages.length === 2 && across.rings > 0,
  `${across.rings} rings for ${across.played} notes, on pages ${across.pages.join(', ')}`);

// --- a FAST take: every ring still answers ------------------------------------
//
// The first take is at 0.2 s a note. At ten notes a second, a press the scan aligner puts a few tens of ms before its own
// sound (the frames are 186 ms) found no sound and its ring had no verdict at all (the review of 9694fc9, on a clean tone).
// The same fifty notes at 0.1 s: every ring has to answer, whatever it says.
const fast = await page.evaluate(async () => {
  const { annotateTake, renderScoreTab, clearSheet } = await import('/src/ui/score.js');
  const { takeFromWritten } = await import('/src/fixtures/engraved-page.js');
  clearSheet();
  const written = window.__written ?? [];
  const notes = takeFromWritten(written, { from: 0, count: 50, spacing: 0.1, sounding: 0.09, lead: 0 });
  await annotateTake(notes, {
    readings: notes.map((n) => ({ time: n.start, frequency: n.frequency, confidence: 0.95, rms: 0.05, midi: n.midi, cents: n.cents })),
    a4: 440, recording: await window.__recordingOf(notes),
  });
  await renderScoreTab();
  let rings = [];
  for (let i = 0; i < 60; i += 1) {
    rings = [...document.querySelectorAll('#score-stage .scan-note')];
    if (rings.length && rings.every((n) => n.dataset.tone)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return { rings: rings.length, untoned: rings.map((n, i) => (n.dataset.tone ? null : i)).filter((i) => i !== null) };
});
check('a fast take (0.1 s a note): every ring answers',
  fast.rings >= 40 && fast.untoned.length === 0,
  `${fast.rings} rings${fast.untoned.length ? `; no tone on rings ${fast.untoned.join(',')}` : ', all answer'}`);

// --- a take that can be judged ----------------------------------------------
//
// Long, steady notes (1.1 s, readings every 10 ms, as the analyser gives them), so the cents bench's gate lets them
// through: the colours are the distance from the PRINTED note. Note 5 is played 60 cents sharp of its printed pitch —
// the segmenter calls it the next semitone, 40 flat, and the ring used to say "flat". On a page that was READ a
// semitone is a question, not cents: it has to come back 'near'. Every coloured ring is compared with the played
// note's own cents against its printed pitch, worked out here and not by the app.
const judged = await page.evaluate(async () => {
  const { annotateTake, renderScoreTab, clearSheet } = await import('/src/ui/score.js');
  const { takeFromWritten } = await import('/src/fixtures/engraved-page.js');
  const { intonationHue } = await import('/src/ui/chart-utils.js');
  clearSheet();
  const written = window.__written ?? [];
  const notes = takeFromWritten(written, { from: 0, count: 24, spacing: 1.12, sounding: 1.1, lead: 0 })
    .map((n, i) => (i === 5 ? { ...n, midi: n.midi + 1, cents: -40, frequency: 440 * 2 ** ((n.midi + 0.6 - 69) / 12) } : n));
  const readings = [];
  for (const n of notes) for (let t = n.start; t <= n.end; t += 0.01) readings.push({ time: t, frequency: n.frequency, confidence: 0.95, rms: 0.05 });
  await annotateTake(notes, { readings, a4: 440, recording: await window.__recordingOf(notes) });
  await renderScoreTab();
  for (let i = 0; i < 50; i += 1) {
    const all = [...document.querySelectorAll('#score-stage .scan-note')];
    if (all.length && all.every((n) => n.dataset.tone)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const rings = [...document.querySelectorAll('#score-stage .scan-note')];
  return {
    rings: rings.length,
    rows: rings.map((ring, i) => {
      const n = notes[i];
      const printed = i === 5 ? n.midi - 1 : n.midi;
      const cents = 100 * (n.midi - printed) + n.cents;
      return { i, tone: ring.dataset.tone ?? '', title: ring.title, want: intonationHue(cents), cents: Math.round(cents) };
    }),
  };
});
const coloured = judged.rows.filter((r) => ['good', 'sharp', 'flat'].includes(r.tone));
check('a take that can be judged is coloured, in more than one colour',
  coloured.length >= judged.rows.length / 2 && new Set(coloured.map((r) => r.tone)).size > 1,
  `${coloured.length} of ${judged.rows.length} rings coloured: ${[...new Set(judged.rows.map((r) => r.tone))].join(', ')}`);
check('…each by its cents from the PRINTED note',
  coloured.every((r) => r.tone === r.want && (r.tone === 'good' ? /in tune/.test(r.title) : r.title.includes(`${Math.abs(r.cents)}¢ ${r.tone}`))),
  coloured.filter((r) => r.tone !== r.want).map((r) => `${r.i}: ${r.tone} want ${r.want} (${r.title})`).join(' | ') || 'all agree');
check('…and a note 60 cents sharp of the page is a semitone question, not "40 flat"',
  judged.rows[5]?.tone === 'near' && /played/.test(judged.rows[5]?.title ?? ''),
  `ring 5: ${judged.rows[5]?.tone} "${judged.rows[5]?.title}"`);
check('…and says which A it was judged against',
  coloured.every((r) => /A4 = 440 Hz/.test(r.title)), coloured[0]?.title ?? 'none coloured');

// The part played two and a half times over, asked of both pairings. The note aligner ('old', a stored choice) refuses
// it: 200 notes over 80 noteheads. The path ('path', the default since wave 3 codefix, aligner-option.js DEFAULT_PAIRING)
// follows a part played again from the top, so it places the take and rings each notehead once, played more than once.
const spreadUnder = (pairing) => page.evaluate(async ({ scoreId, pairing }) => {
  if (pairing) localStorage.setItem('pairing', pairing); else localStorage.removeItem('pairing');
  const { annotateTake, renderScoreTab, clearSheet } = await import('/src/ui/score.js');
  clearSheet();
  // The part read from the top and then kept going: 80 noteheads exist and 200
  // notes were played, so 120 of them cannot be on these pages.
  const written = window.__written ?? [];
  const many = Array.from({ length: 200 }, (_, i) => {
    const w = written[i % written.length];
    return {
      midi: w?.midi ?? 48,
      cents: (i % 7) * 5 - 15,
      start: i * 0.3,
      end: i * 0.3 + 0.28,
      frequency: 440 * 2 ** (((w?.midi ?? 48) - 69) / 12),
    };
  });
  await annotateTake(many, {
    readings: many.map((n) => ({
      time: n.start, frequency: n.frequency, confidence: 0.95, rms: 0.05,
      midi: n.midi, cents: n.cents,
    })),
    a4: 440, recording: await window.__recordingOf(many),
  });
  await renderScoreTab();
  await new Promise((r) => setTimeout(r, 900));
  const { loadScorePages } = await import('/src/store/db.js');
  const row = await loadScorePages(scoreId);
  const heads = (row?.layout ?? []).filter(Boolean)
    .reduce((sum, p) => sum + p.staves.reduce((n, st) => n + st.heads.length, 0), 0);
  return {
    rings: document.querySelectorAll('#score-stage .scan-note').length,
    heads,
    // The page STAYS under the refusal — a take that could not be placed is not
    // a reason to take away the music somebody just photographed.
    stillDrawn: !!document.querySelector('#score-stage .scan-page canvas'),
    said: (document.querySelector('#score-stage .score-scan-gap')?.textContent ?? '').trim(),
    // …and the bars are still there to press, which is the half of the review
    // that does not go through a single notehead.
    bars: document.querySelectorAll('#score-stage .scan-bar').length,
    plays: [...document.querySelectorAll('#score-stage .scan-note')].map((n) => Number(n.dataset.plays ?? 1)),
    pairing: (await import('/src/analysis/aligner-option.js')).loadPairing(),
    defaultPairing: (await import('/src/analysis/aligner-option.js')).DEFAULT_PAIRING,
  };
}, { ...built, pairing });
const spread = await spreadUnder('old');
const again = await spreadUnder(null);
await page.evaluate(() => localStorage.removeItem('pairing'));
const twice = again.plays.filter((n) => n >= 2).length;
// The default is a path pairing, whichever one aligner-option.js names (DEFAULT_PAIRING: 'path', then 'path+scraps' from
// wave 4's tempo track, 9d73afe); this asked for the literal 'path' and failed on the flip with the same 80 rings.
check('by default (the path) the part played again from the top is placed: every ring once, most played twice or more',
  again.pairing === again.defaultPairing && /^path/.test(again.pairing) && again.rings > 0 && again.rings <= again.heads && twice >= again.rings * 0.8,
  `pairing ${again.pairing}: ${again.rings} rings over ${again.heads} noteheads, ${twice} played twice or more`);

check('a take far longer than the part is refused, not half-marked (a stored pairing \'old\')',
  spread.rings === 0, `${spread.rings} rings for 200 notes over ${spread.heads} noteheads`);
// THE REFUSAL IS SHOWN AND NOT SAID, which is the other way round from how this
// read before. A paragraph used to be laid over the music — "what was played
// does not match the notes on these pages, so nothing is ringed" — and it was
// removed for two reasons. It is grey prose over a photograph of music. And it
// is about the NOTE-level pairing while claiming to be about the take's place
// on the page, which take-align.js answers separately and often answers well:
// on the photographed Menuet that produced that very sentence, 136 of 185 notes
// matched and the take was placed at the systems it was played from.
//
// So what is asserted is the state a player can see: the page is still there,
// nothing is ringed, and the bars are still pressable.
check('the refusal leaves the page up and unringed',
  spread.stillDrawn === true && spread.rings === 0 && (!barsOn || spread.bars > 0),
  `page drawn=${spread.stillDrawn}, ${spread.rings} rings, ${spread.bars} bars`
  + `${barsOn ? '' : ' (bar layer on hold)'}`);
check('…and says nothing over the music about it',
  spread.said === '', spread.said.slice(0, 120) || 'nothing said');

// --- the reported bug: a cover page, and the music on page two --------------
//
// "It only showed the analysis on the cover page when all the notes I was
// playing were on the next page." The marks were paired from the first
// notehead of the part, so a take of page two landed on page one. This is that
// score, with that take, and the rings have to be on page two and NOT on page
// one.
// A COVER PAGE, then the music — the shape of nearly every part anybody owns,
// and the case where a take must not be counted from the top of page one.
//
// The music page is engraved (clef, signature, Bravura heads) for the same
// reason as everything else here: a page nobody can price gets no marks at all
// now, and this check is about WHERE the marks land, not whether the refusal
// works.
const cover = await page.evaluate(async ({ b64 }) => {
  const { useBravura, engravePage, takeFromWritten } = await import('/src/fixtures/engraved-page.js');
  const { pitchOf } = await import('/src/analysis/scan-notes.js');
  const { keyFromCount } = await import('/src/analysis/scan-key.js');
  await useBravura(b64);
  const title = () => {
    // A title page: words and a rule, no music. The kind of page that either
    // yields no noteheads at all or a few phantom ones — and either way must
    // not swallow the start of the take.
    const c = document.createElement('canvas');
    c.width = 1100; c.height = 1500;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#111';
    g.font = '64px serif';
    g.fillText('Suite No. 1', 300, 500);
    g.font = '34px serif';
    g.fillText('for violoncello solo', 340, 580);
    g.fillRect(300, 640, 500, 3);
    return new Promise((done) => c.toBlob(done, 'image/png'));
  };
  const page2 = engravePage({ space: 13, systems: 5, perSystem: 8, seed: 7654321 });
  const musicBlob = await new Promise((done) => page2.canvas.toBlob(done, 'image/png'));
  const { savePagesScore, saveRecording, setRecordingScore } = await import('/src/store/db.js');
  const scoreId = await savePagesScore({
    name: 'Cover then music', source: 'images', pageCount: 2,
    pages: [await title(), musicBlob],
  });
  const KEY = keyFromCount(1, 'sharp');
  const written = page2.places.map((place) => ({
    ...place, page: 1, midi: pitchOf(place.step, 'bass', KEY)?.midi ?? null,
  }));
  // Played exactly what is on page two, in the order it is written.
  const notes = takeFromWritten(written, {
    from: 0, count: written.length, spacing: 0.3, sounding: 0.28, lead: 0,
  });
  const recId = await saveRecording({
    date: Date.now(), duration: Math.ceil(notes.at(-1).end) + 1, sampleRate: 44100,
    audio: new Float32Array(44100 * 20), notes,
    readings: notes.map((n) => ({
      time: n.start, frequency: n.frequency, confidence: 0.95, rms: 0.05,
      midi: n.midi, cents: n.cents,
    })),
    a4: 440,
  });
  await setRecordingScore(recId, scoreId);

  const { selectScore, annotateTake, renderScoreTab, clearSheet } = await import('/src/ui/score.js');
  clearSheet?.();
  await selectScore(scoreId);
  const { loadRecording } = await import('/src/store/db.js');
  const data = await loadRecording(recId);
  await annotateTake(data.notes, { readings: data.readings, a4: data.a4, recordingId: recId, recording: await window.__recordingOf(data.notes) });
  await renderScoreTab();
  await new Promise((r) => setTimeout(r, 1500));

  const rings = [...document.querySelectorAll('#score-stage .scan-note')];
  const onPages = {};
  for (const ring of rings) {
    const pg = ring.closest('.scan-page')?.dataset.page;
    onPages[pg] = (onPages[pg] ?? 0) + 1;
  }
  return { played: notes.length, rings: rings.length, onPages,
    said: document.querySelector('.score-scan-gap')?.textContent ?? '' };
}, { b64: font });

check('the take is found on the page it was actually played from',
  (cover.onPages['1'] ?? 0) > 30, `rings by page: ${JSON.stringify(cover.onPages)}`);
check('and NOT dumped onto the cover page',
  (cover.onPages['0'] ?? 0) === 0,
  `${cover.onPages['0'] ?? 0} rings on the cover (was all of them)`);

// AND THE RECORD TAB GETS ITS REVIEW BACK IN ONE PIECE.
//
// The whole of #playback is borrowed by this tab now, and `returnPanel` puts
// each panel back before the sibling it remembers — a sibling that is also
// borrowed is not there to go before, so every one lands by `append` and the
// order is only right because the borrow list is already in it. Get that list
// out of order and the Record tab comes back with its graph under its passages
// and nothing anywhere says so.
//
// Driven through the two calls themselves rather than through a tab press: the
// tab machinery borrows again on its own schedule, so a press and a wait reads
// whichever side of that race the clock landed on. What is being asked is the
// round trip, and these are the round trip.
const handedBack = await page.evaluate(async () => {
  const { borrowPanel, returnPanel } = await import('/src/ui/score-tab.js');
  borrowPanel();
  const dockedNow = [...(document.querySelector('#score-dock')?.children ?? [])].map((c) => c.id);
  returnPanel();
  const panel = document.querySelector('#playback');
  return {
    docked: dockedNow,
    order: panel ? [...panel.children].map((c) => c.id) : [],
    dock: [...(document.querySelector('#score-dock')?.children ?? [])].map((c) => c.id),
  };
});
const INORDER = 'clip-head,chart-scroll,note-zoom,playback-controls,held-list,passages,landing';
check('the borrow takes the whole review',
  handedBack.docked.join(',') === INORDER, handedBack.docked.join(', ') || 'nothing docked');
check('…and handing it back puts it in its own order',
  handedBack.order.join(',') === INORDER, handedBack.order.join(', ') || 'nothing came back');
check('…and leaves nothing behind in the dock',
  handedBack.dock.length === 0, handedBack.dock.join(', ') || 'empty');

if (process.env.SCAN_ALIGNER) {
  const asked = await page.evaluate(() => window.__asked ?? []);
  const want = process.env.SCAN_ALIGNER.split('+')[0];
  check(`every take with a pairing asked its press times with the option (${process.env.SCAN_ALIGNER}) and its audio`,
    asked.length >= 5 && asked.every((a) => a.aligner === want && a.samples > 0),
    asked.map((a) => `${a.aligner}/${a.samples}`).join(', ') || 'nothing asked');
}

if (errors.length) {
  console.log('\nerrors on the page:');
  for (const e of errors.slice(0, 8)) console.log(`  ${e}`);
}
const failed = results.filter((r) => !r.pass);
console.log(failed.length ? `\n${failed.length} FAILED` : '\nALL PASS');
await browser.close();
process.exit(failed.length ? 1 : 0);
