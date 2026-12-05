// WHAT A PRESS ON A PRINTED NOTE DOES, in the app, through the app's own doors. Used by `tools/e2e-click.mjs --shipped`.
//
// A real Mutopia page is saved as a score, a take PLAYED FROM THE TRUTH FILE (not from what the reader saw: the printed
// heads' own pitches, `SEC` apart, a synthesised recording under it) is put on it by annotateTake + renderScoreTab, and
// then real taps and clicks are made AT THE PRINTED HEADS' OWN PLACES. What is counted is the audio: which buffer
// sources started, and the first moment the player's followers were told. So a press on head k of the truth has one
// right answer, `LEAD + k * SEC`, that no part of the app had a say in.
//
//   timed    a head the take plays                 right = sound starts inside that note
//   missed   a head the take plays in time but whose sound was left out of the heard notes (an estimate)
//            right = within one note of its place, and marked as a guess on the page
//   twice    (--again n) a head the take plays twice   right = the first press sounds the first time, the next the second
//   after    a head the take never reached         right = nothing sounds and the page says so
//
// …on a phone (390x844, touch) and a desktop (1280x900, mouse), in the score view and the full-screen reader, and then
// the gestures the press must not have broken.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { headsOf } from '../src/ui/scan-view.js';

const SEC = 0.4; const LEAD = 0.75;
export const SIZES = {
  phone: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  desktop: { width: 1280, height: 900, deviceScaleFactor: 1 },
};
const wait = (ms) => new Promise((go) => setTimeout(go, ms));

// Which truth heads the take plays, and what the app hears of them.
// `again`: the take goes back and plays its first so many notes a second time.
// `loop` [from, len, times]: instead, a practice loop: events from..from+len played `times` times, three heard notes in ten
// as something else (the segmenter's mistakes, a different three each time), the take's first time through being the one
// a press is answered from. Nothing is lost, nothing is played twice in the sense of `again`.
export function takeFromTruth(heads, { events = 150, missed = [41, 42, 77, 110], again = 0, loop = null } = {}) {
  const order = [...new Set(heads.map((h) => h.event))].sort((a, b) => a - b);
  if (loop) {
    const [from, len, times] = loop; const phrase = order.slice(from, from + len);
    const when = new Map(phrase.map((e, i) => [e, LEAD + i * SEC]));
    const all = [];
    for (let t = 0; t < times; t++) {
      phrase.forEach((e, i) => {
        const h = heads.find((x) => x.event === e && Number.isFinite(x.midi)); if (!h) return;
        const hit = (e * 7 + t * 13 + i * 3) % 10 < 3; const shift = hit ? (((e + t) % 2) ? 3 : -2) : 0;
        const start = LEAD + (t * len + i) * SEC;
        all.push({ midi: h.midi + shift, start, end: start + SEC * 0.85, cents: ((e * 7) % 31) - 15, event: e });
      });
    }
    return { second: new Map(), when, lost: new Set(), all, heard: all, order };
  }
  const when = new Map(order.slice(0, events).map((e, i) => [e, LEAD + i * SEC]));
  const lost = new Set(missed.map((i) => order[i]));
  const all = heads.filter((h) => when.has(h.event) && Number.isFinite(h.midi))
    .map((h) => ({ midi: h.midi, start: when.get(h.event), end: when.get(h.event) + SEC * 0.85, cents: ((h.event * 7) % 31) - 15, event: h.event }))
    .sort((a, b) => a.start - b.start);
  const back = LEAD + when.size * SEC;
  const second = new Map(order.slice(0, Math.min(again, when.size)).map((e, i) => [e, back + i * SEC]));
  all.push(...all.filter((n) => second.has(n.event)).map((n) => ({ ...n, start: second.get(n.event), end: second.get(n.event) + SEC * 0.85 })));
  return { second, when, lost, all, heard: all.filter((n) => !lost.has(n.event)), order };
}

// The page readIn just read, saved as a score of the app's own. In the database, because a change of screen size that
// turns touch on reloads the document.
async function saveAsScore(page, { layout, crops }) {
  return page.evaluate(async ({ layout, crops }) => {
    const db = await import('/src/store/db.js');
    const kept = window.__payload;
    const id = await db.savePagesScore(kept.source === 'pdf'
      ? { name: 'A printed page', source: 'pdf', pageCount: layout.length, data: kept.data.slice(0) }
      : { name: 'A printed page', source: 'photos', pageCount: kept.pages.length, pages: kept.pages });
    await db.saveScoreLayout(id, layout, { crops });
    return id;
  }, { layout, crops });
}

// Puts the take on it and opens the review.
async function openTake(page, { id, heard, all, slow = 0 }) {
  return page.evaluate(async ({ id, heard, all, slow }) => {
    if (slow) { const { postMessage } = Worker.prototype; Worker.prototype.postMessage = function (...a) { setTimeout(() => postMessage.apply(this, a), slow); }; }
    document.querySelector('#welcome')?.remove();
    document.querySelector('#welcome-card')?.remove();
    const { synthRecording } = await import('/src/fixtures/take-fixture.js');
    const report = await import('/src/ui/report.js');
    const score = await import('/src/ui/score.js');
    const tab = await import('/src/ui/score-tab.js');
    if (!window.__press) {
      window.__press = { sources: 0, at: null };
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...a) { window.__press.sources += 1; return start.apply(this, a); };
      report.followPlayback((note, t) => { if (Number.isFinite(t) && window.__press.at === null) window.__press.at = t; });
    }
    const notes = heard.map((n) => ({ ...n, frequency: 440 * 2 ** ((n.midi - 69) / 12) }));
    const recording = synthRecording(all);
    const readings = notes.map((n) => ({ time: n.start, frequency: n.frequency, confidence: 0.95, rms: 0.05, midi: n.midi, cents: n.cents }));
    await score.selectScore(id);
    report.renderFreeReview(document, notes, recording, { readings, a4: 440, recordingId: null });
    await score.annotateTake(notes, { readings, a4: 440 });
    document.querySelector('.tab-btn[data-tab="score"]')?.click();
    score.initScoreCard({ onPickNote: () => {} });
    tab.onScoreTabShown();
    await score.renderScoreTab();
    await new Promise((r) => setTimeout(r, 900));
    // the times come from a worker (ui/scan-times.js): the dotted marks say they are in
    const rings = document.querySelectorAll('#score-stage .scan-note').length;
    for (let i = 0; rings && !slow && i < 100 && !document.querySelector('#score-stage [data-estimated]'); i++) await new Promise((r) => setTimeout(r, 100));
    return {
      rings: document.querySelectorAll('#score-stage .scan-note').length,
      // two rings on one head are one too many
      doubled: document.querySelectorAll('#score-stage .scan-note').length - new Set([...document.querySelectorAll('#score-stage .scan-note')].map((n) => n.dataset.head)).size,
      guesses: document.querySelectorAll('#score-stage [data-estimated]').length,
      pages: document.querySelectorAll('#score-stage .scan-page').length,
    };
  }, { id, heard, all, slow });
}

const quiet = (page) => page.evaluate(async () => {
  const report = await import('/src/ui/report.js');
  if (report.takeIsPlaying()) report.toggleTakePlayback();
  for (const p of document.querySelectorAll('.note-say')) p.remove();
  window.__press.sources = 0;
  window.__press.at = null;
});
const heardNow = (page) => page.evaluate(() => ({
  ...window.__press,
  said: [...document.querySelectorAll('.note-say:not(.gone)')].map((p) => p.textContent).join(' | '),
}));

// The place of a truth head on the glass, or null where its page is not showing or it is off the screen.
async function bringUp(page, where, { p, x, y }) {
  return page.evaluate(({ where, p, x, y }) => {
    let box;
    if (where === 'review') {
      const holder = document.querySelector(`#score-stage .scan-page[data-page="${p}"]`);
      if (!holder || holder.hidden) return null;
      const b = holder.getBoundingClientRect();
      const top = b.top + y * b.height;
      if (top < 80 || top > innerHeight - 160) scrollBy(0, top - innerHeight * 0.45);
      box = holder.getBoundingClientRect();
    } else {
      const c = [...document.querySelectorAll('#reader-sheet canvas')].find((n) => n.getBoundingClientRect().width > 0);
      if (!c) return null;
      box = c.getBoundingClientRect();
    }
    const at = { x: box.left + x * box.width, y: box.top + y * box.height };
    const under = document.elementFromPoint(at.x, at.y);
    return { ...at, under: under ? `${under.tagName}#${under.id}.${under.className}` : null };
  }, { where, p, x, y });
}

async function pressAt(page, size, { x, y }) {
  if (SIZES[size].hasTouch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await wait(420);
}

const inside = (t, start) => t !== null && t >= start - 0.03 && t < start + SEC;
// In a practice loop a note is played `times` times, one pass (len events) apart; a press passes if it is inside ANY playing.
// Without a loop this is exactly `inside`.
export const insideAny = (t, start, loop = null) => {
  if (!loop) return inside(t, start);
  const [, len, times] = loop;
  for (let k = 0; k < times; k++) if (inside(t, start + k * len * SEC)) return true;
  return false;
};

// The same note once more: a note played twice goes to its second time.
async function pressAgain(page, size, at) {
  await quiet(page);
  await pressAt(page, size, at);
  return heardNow(page);
}

async function pressAll(page, size, where, targets) {
  const out = [];
  for (const t of targets) {
    await quiet(page);
    const at = await bringUp(page, where, t);
    if (!at) { out.push({ ...t, ok: false, why: 'not on the screen' }); continue; }
    await pressAt(page, size, at);
    const got = await heardNow(page);
    const then = t.kind === 'twice' ? await pressAgain(page, size, at) : null;
    const ok = then ? got.sources > 0 && inside(got.at, t.start) && inside(then.at, t.then) : t.kind === 'after' ? got.sources === 0 && /not found/i.test(got.said)
      : t.kind === 'missed' ? got.sources > 0 && got.at !== null && Math.abs(got.at - t.start) <= SEC + 0.03
        : got.sources > 0 && inside(got.at, t.start);
    out.push({ kind: t.kind, event: t.event, want: t.start ?? null, got: got.at, ...(then ? { thenWant: t.then, thenGot: then.at } : {}), sources: got.sources, said: got.said, ok, under: at.under, x: at.x, y: at.y });
  }
  await quiet(page);
  return out;
}

const tell = (log, name, rows) => {
  const by = {};
  for (const r of rows) { const k = r.kind ?? 'lost'; (by[k] ??= [0, 0])[1] += 1; if (r.ok) by[k][0] += 1; }
  log(`  ${name.padEnd(28)} ${Object.entries(by).map(([k, [a, b]]) => `${k} ${a}/${b}`).join('   ')}`);
  for (const r of rows.filter((q) => !q.ok)) log(`      wrong: ${JSON.stringify(r)}`);
};

// --- the whole check, one page kind -----------------------------------------
export async function pressCheck(page, { kind, read, truthHeads, shots, log, counts = { timed: 14, missed: 4, after: 6, twice: 8 }, events = 150, again = 0, loop = null }) {
  if (shots) mkdirSync(shots, { recursive: true });
  const take = takeFromTruth(truthHeads, { events, again, loop });
  const targetsOf = (firstPage) => {
    const onPage = truthHeads.map((h, i) => ({ h, i })).filter(({ h }) => h.p === firstPage && h.sure);
    const row = ({ h, i }, kindOf) => ({ kind: kindOf, event: h.event, p: h.p, x: read.placed[i][0], y: read.placed[i][1], start: take.when.get(h.event), then: take.second.get(h.event) });
    const spread = (xs, n) => Array.from({ length: Math.min(n, xs.length) }, (_, k) => xs[Math.floor(((k + 0.5) * xs.length) / Math.min(n, xs.length))]);
    const timed = onPage.filter(({ h }) => take.when.has(h.event) && !take.lost.has(h.event) && !take.second.has(h.event));
    const twice = onPage.filter(({ h }) => take.second.has(h.event) && !take.lost.has(h.event));
    const missed = onPage.filter(({ h }) => take.lost.has(h.event));
    const after = onPage.filter(({ h }) => !take.when.has(h.event));
    return [...spread(timed, counts.timed).map((r) => row(r, 'timed')), ...spread(missed, counts.missed).map((r) => row(r, 'missed')), ...spread(after, counts.after).map((r) => row(r, 'after')), ...spread(twice, counts.twice).map((r) => row(r, 'twice'))];
  };
  const results = {};
  const id = await saveAsScore(page, read);
  for (const size of Object.keys(SIZES)) {
    await page.setViewport(SIZES[size]);
    await page.reload({ waitUntil: 'load' });
    await wait(1500);
    const opened = await openTake(page, { id, heard: take.heard, all: take.all });
    log(`${kind}, ${size}: ${opened.rings} rings, ${opened.guesses} marked as guesses${opened.doubled ? `, ${opened.doubled} RINGS TOO MANY` : ''}`);
    results[`${size}-rings`] = { ok: opened.doubled === 0, ...opened, failed: ['two rings on a head'] };
    const targets = targetsOf(0);
    const review = await pressAll(page, size, 'review', targets);
    tell(log, 'score view', review);
    results[`${size}-review`] = review;
    if (shots) {
      await page.evaluate(() => document.querySelector('#score-stage')?.scrollIntoView());
      const t = targets.find((q) => q.kind === 'timed');
      const at = await bringUp(page, 'review', t);
      await pressAt(page, size, at);
      await page.screenshot({ path: join(shots, `${kind}-${size}-review-played.png`) });
      await quiet(page);
      const none = targets.find((q) => q.kind === 'after');
      if (none) { await pressAt(page, size, await bringUp(page, 'review', none)); await page.screenshot({ path: join(shots, `${kind}-${size}-review-none.png`) }); }
      await quiet(page);
    }
    results[`${size}-review-keys`] = await keysCheck(page, 'review', log, loop);
    results[`${size}-review-safe`] = await reviewGestures(page, size, targets, headsOf(read.layout), log);

    await page.evaluate(async () => { const s = await import('/src/ui/score.js'); await s.readCurrentScore(); });
    await wait(1800);
    const whole = await page.evaluate(() => [...document.querySelectorAll('#reader-sheet canvas')].filter((n) => n.getBoundingClientRect().width > 0).map((n) => { const b = n.getBoundingClientRect(); return { w: b.width, h: b.height, left: b.left, top: b.top }; }));
    log(`  the reader shows ${JSON.stringify(whole)}`);
    const { shown, first } = await toTheNotes(page, targets);
    if (first) log(`  the notes of the take are on screenful ${first + 1}`);
    // THE AIM IS THE APP'S OWN (screenOf), so it is checked against the picture: is there a notehead's ink where it points?
    const ink = await readerInk(page, shown);
    log(`  ink under the aim            ${ink.dark}/${ink.of}`);
    results[`${size}-reader-aim`] = { ...ink, ok: ink.of > 0 && ink.dark >= 0.8 * ink.of };
    const reader = await pressAll2(page, size, shown);
    tell(log, 'full-screen reader', reader);
    results[`${size}-reader`] = reader;
    if (shots) {
      const t = shown.find((q) => q.kind === 'timed');
      if (t) { await pressAt(page, size, t); await page.screenshot({ path: join(shots, `${kind}-${size}-reader-played.png`) }); }
      await quiet(page);
      const none = shown.find((q) => q.kind === 'after' && q.middle);
      if (none) { await pressAt(page, size, none); await page.screenshot({ path: join(shots, `${kind}-${size}-reader-none.png`) }); }
      await quiet(page);
    }
    results[`${size}-reader-keys`] = await keysCheck(page, 'reader', log, loop);
    results[`${size}-reader-safe`] = await readerGestures(page, size, shown, log, first, loop);
  }
  // A PRESS BEFORE THE TIMES ARE IN (a long part on a slow phone): it says so, and is kept.
  await page.setViewport(SIZES.phone);
  await page.reload({ waitUntil: 'load' });
  await wait(1500);
  await openTake(page, { id, heard: take.heard, all: take.all, slow: 6000 });
  const soon = { ok: true };
  {
    const t = targetsOf(0).find((q) => q.kind === 'timed');
    await quiet(page);
    await pressAt(page, 'phone', await bringUp(page, 'review', t));
    const now = await heardNow(page);
    for (let i = 0; i < 100 && (await heardNow(page)).at === null; i++) await wait(100);
    const then = await heardNow(page);
    Object.assign(soon, { said: now.said, playedAtOnce: now.sources, then: then.at, want: t.start });
    soon.ok = /finding/i.test(now.said) && now.sources === 0 && then.sources > 0 && inside(then.at, t.start);
    await quiet(page);
  }
  log(`  ${'a press before the times'.padEnd(28)} ${soon.ok ? 'ok' : 'FAILED'} ${JSON.stringify(soon)}`);
  results['early-review'] = soon;
  // A TAKE THAT IS NOT ON THE PAGE, which is most of them today: nothing plays, every press says so, and the reader's own
  // taps do what they always did.
  await page.setViewport(SIZES.phone);
  await page.reload({ waitUntil: 'load' });
  await wait(1500);
  let seed = 7; const roll = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed >>> 16; };
  const wrong = take.heard.map((n) => ({ ...n, midi: 36 + (roll() % 37) }));
  const opened = await openTake(page, { id, heard: wrong, all: wrong });
  const targets = targetsOf(0).slice(0, 6).map((t) => ({ ...t, kind: 'after' }));
  const review = await pressAll(page, 'phone', 'review', targets);
  log(`${kind}, a take that is not on the page: ${opened.rings} rings`);
  tell(log, 'score view', review);
  results['refused-review'] = review;
  await page.evaluate(async () => { const s = await import('/src/ui/score.js'); await s.readCurrentScore(); });
  await wait(1800);
  const spots = (await readerTargets(page, targetsOf(0))).map((t) => ({ ...t, kind: 'after' }));
  const mid = spots.find((t) => t.middle); const edge = spots.find((t) => t.x > SIZES.phone.width * 0.7 && t.y > SIZES.phone.height / 3);
  const out = { ok: opened.rings === 0 };
  if (mid) {
    await barsAway(page, 'phone'); await quiet(page);
    await pressAt(page, 'phone', mid);
    const got = await heardNow(page);
    out.middle = { sources: got.sources, said: got.said, bars: (await readerState(page)).bare === false };
    out.ok &&= got.sources === 0 && /not found/i.test(got.said) && out.middle.bars;
    await barsAway(page, 'phone');
  }
  if (edge && read.layout.length > 1) {
    await quiet(page);
    const was = (await readerState(page)).page;
    await pressAt(page, 'phone', edge);
    out.edge = { from: was, to: (await readerState(page)).page, sources: (await heardNow(page)).sources };
    out.ok &&= out.edge.to !== was && out.edge.sources === 0;
  }
  log(`  ${'reader'.padEnd(28)} ${out.ok ? 'ok' : 'FAILED'} ${JSON.stringify(out)}`);
  await page.evaluate(async () => { const r = await import('/src/ui/reader.js'); r.close(); });
  results['refused-reader'] = out;
  return results;
}

// Where the targets are in the reader: asked of its own page-to-screen mapping (paperPairing), at the READ head nearest
// the printed place, because a page cut into bands has no box the whole page fits in.
async function readerTargets(page, targets) {
  return page.evaluate(async (targets) => {
    const { paperPairing } = await import('/src/ui/reader.js');
    const P = paperPairing();
    const third = innerWidth / 3;
    return targets.map((t) => {
      const spot = P.screenOf(t.p, t.x, t.y);
      return spot ? { ...t, u: t.u ?? t.x, v: t.v ?? t.y, x: spot.x, y: spot.y, middle: spot.x > third && spot.x < innerWidth - third && spot.y > innerHeight / 3 } : null;
    }).filter(Boolean);
  }, targets);
}

// The screenful with most of the take on it: a movement that starts half way down a page is not on the first.
async function toTheNotes(page, targets) {
  const count = await page.evaluate(() => Number(/of (\d+)/.exec(document.querySelector('#reader-count')?.textContent ?? '')?.[1] ?? 1));
  let best = { shown: await readerTargets(page, targets), first: 0 };
  const plays = (shown) => shown.filter((t) => t.kind === 'timed').length;
  for (let k = 1; k < count && plays(best.shown) === 0; k++) {
    await page.evaluate(async (k) => (await import('/src/ui/reader.js')).showPage(k), k);
    await wait(450);
    best = { shown: await readerTargets(page, targets), first: k };
  }
  return best;
}

async function readerInk(page, targets) {
  return page.evaluate((targets) => {
    let dark = 0; let of = 0;
    for (const t of targets) {
      const canvas = [...document.querySelectorAll('#reader-sheet canvas')].find((n) => {
        const b = n.getBoundingClientRect();
        return b.width > 0 && t.x >= b.left && t.x <= b.right && t.y >= b.top && t.y <= b.bottom;
      });
      if (!canvas) continue;
      const b = canvas.getBoundingClientRect();
      const px = (t.x - b.left) / b.width * canvas.width; const py = (t.y - b.top) / b.height * canvas.height;
      const d = canvas.getContext('2d').getImageData(Math.round(px) - 1, Math.round(py) - 1, 3, 3).data;
      let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      of += 1; if (sum / 27 < 130) dark += 1;
    }
    return { dark, of };
  }, targets);
}

async function pressAll2(page, size, targets) {
  const out = [];
  for (const t of targets) {
    await quiet(page);
    const before = await readerState(page);
    await pressAt(page, size, t);
    const got = await heardNow(page);
    const after = await readerState(page);
    const then = t.kind === 'twice' ? await pressAgain(page, size, t) : null;
    let ok; let kind = t.kind;
    if (then) ok = got.sources > 0 && inside(got.at, t.start) && inside(then.at, t.then) && after.page === before.page;
    else if (t.kind === 'after') {
      // in the turn zones a note with no place turns the page (or brings the bars up), as it always did
      if (t.middle) ok = got.sources === 0 && /not found/i.test(got.said);
      else { kind = 'after-zone'; ok = got.sources === 0; }
    } else if (t.kind === 'missed') ok = got.sources > 0 && got.at !== null && Math.abs(got.at - t.start) <= SEC + 0.03;
    else ok = got.sources > 0 && inside(got.at, t.start) && after.page === before.page;
    out.push({ kind, event: t.event, want: t.start ?? null, got: got.at, ...(then ? { thenWant: t.then, thenGot: then.at } : {}), sources: got.sources, said: got.said, ok, x: t.x, y: t.y, page: [before.page, after.page] });
    await restore(page, size, before);
  }
  await quiet(page);
  return out;
}
const readerState = (page) => page.evaluate(() => ({
  page: document.querySelector('#reader-count')?.textContent ?? '', bare: document.querySelector('#reader')?.classList.contains('bare') ?? null,
}));
// Back to the page and the bars the press found. The bars are put away the way a player does it: a tap on blank paper.
async function restore(page, size, before) {
  await page.evaluate(async (was) => {
    const r = await import('/src/ui/reader.js');
    if ((document.querySelector('#reader-count')?.textContent ?? '') !== was) await r.showPage(Number(/p\. (\d+)/.exec(was)?.[1] ?? 1) - 1);
  }, before.page);
  await barsAway(page, size);
}
const blankAt = (page, zone) => page.evaluate(async (zone) => {
  const { paperPairing } = await import('/src/ui/reader.js');
  const { screen } = paperPairing();
  const near = (x, y) => screen.some((s) => s && Math.hypot(s.x - x, s.y - y) < 30);
  const xs = zone === 'right' ? [innerWidth - 14, innerWidth - 40, innerWidth - 80] : zone === 'left' ? [14, 40, 80] : [innerWidth * 0.5, innerWidth * 0.4, innerWidth * 0.6];
  for (const x of xs) for (let y = innerHeight - 12; y > innerHeight * 0.36; y -= 5) if (!near(x, y)) return { x, y };
  return null;
}, zone);
async function barsAway(page, size) {
  if ((await readerState(page)).bare) return;
  const at = await blankAt(page, 'middle');
  if (at) await pressAt(page, size, at);
}

async function keysCheck(page, where, log, loop = null) {
  await quiet(page);
  const got = await page.evaluate((where) => {
    const button = where === 'review' ? document.querySelector('#score-stage .note-keys') : document.querySelector('#reader > .note-keys');
    if (!button || button.hidden) return { found: false };
    button.focus();
    return { found: true, focused: document.activeElement === button, label: button.getAttribute('aria-label') };
  }, where);
  const before = await readerState(page);
  if (got.found) {
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    got.after = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    await page.keyboard.press('Enter');
    await wait(420);
    const heard = await heardNow(page);
    // What the button said it was standing on: the press has to go there.
    const clock = /(\d+):(\d+\.\d)/.exec(got.after ?? '');
    got.sources = heard.sources; got.at = heard.at; got.want = clock ? Number(clock[1]) * 60 + Number(clock[2]) : null;
    got.turned = (await readerState(page)).page !== before.page;
    await page.evaluate(() => document.activeElement?.blur());
  }
  await quiet(page);
  got.ok = !!got.found && got.sources > 0 && got.want !== null && (loop ? Array.from({ length: loop[2] }, (_, k) => got.want + k * loop[1] * SEC).some((w) => Math.abs(got.at - w) < 0.15) : Math.abs(got.at - got.want) < 0.15) && !got.turned;
  log(`  ${`keyboard (${where})`.padEnd(28)} ${got.ok ? 'ok' : 'FAILED'} ${JSON.stringify(got)}`);
  return got;
}

async function touchPath(page, points, { second = null } = {}) {
  const client = await page.createCDPSession();
  const at = (p, q) => [{ x: p.x, y: p.y, id: 1 }, ...(q ? [{ x: q.x, y: q.y, id: 2 }] : [])];
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(points[0], second?.[0]) });
  for (let i = 1; i < points.length; i++) {
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(points[i], second?.[i]) });
    await wait(16);
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await client.detach();
  await wait(350);
}
const line = (a, b, n = 8) => Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }));

async function reviewGestures(page, size, targets, layoutHeads, log) {
  const out = {};
  const t = targets.find((q) => q.kind === 'timed');
  await quiet(page);
  const at = await bringUp(page, 'review', t);
  if (SIZES[size].hasTouch) {
    const y0 = await page.evaluate(() => scrollY);
    await touchPath(page, line(at, { x: at.x, y: at.y - 180 }));
    out.scrolled = Math.abs((await page.evaluate(() => scrollY)) - y0);
    const got = await heardNow(page);
    out.scrollPlays = got.sources;
    out.ok = out.scrolled > 60 && got.sources === 0;
  } else {
    await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + 60, at.y + 40, { steps: 6 }); await page.mouse.up();
    await wait(350);
    out.dragPlays = (await heardNow(page)).sources;
    const at2 = await bringUp(page, 'review', t);
    await page.mouse.move(at2.x, at2.y);
    await wait(60);
    out.cursor = await page.evaluate(() => document.querySelector('#score-stage .scan-page:not([hidden])').style.cursor);
    out.ok = out.dragPlays === 0 && out.cursor === 'pointer';
  }
  await quiet(page);
  // blank paper is blank paper (a place with no head read near it: the reader finds some in a title)
  const far = (q) => layoutHeads.every((h) => h.page !== 0 || Math.abs(h.x - q.x) > 0.1 || Math.abs(h.y - q.y) > 0.07);
  const empty = [0.99, 0.97, 0.01, 0.03].flatMap((y) => [0.02, 0.5, 0.98, 0.25, 0.75].map((x) => ({ p: 0, x, y }))).find(far);
  if (empty) {
    await pressAt(page, size, await bringUp(page, 'review', empty));
    const got = await heardNow(page);
    out.blank = got.sources; out.blankSaid = got.said;
    out.ok &&= got.sources === 0 && !got.said;
    await quiet(page);
  } else out.blank = 'no blank place on this page';
  log(`  ${'score view, other gestures'.padEnd(28)} ${out.ok ? 'ok' : 'FAILED'} ${JSON.stringify(out)}`);
  return out;
}

async function readerGestures(page, size, shown, log, first = 0, loop = null) {
  const out = { ok: true };
  const need = (name, yes, detail) => { out[name] = detail ?? yes; if (!yes) { out.ok = false; (out.failed ??= []).push(name); } };
  const pages = await page.evaluate(() => Number(/of (\d+)/.exec(document.querySelector('#reader-count')?.textContent ?? '')?.[1] ?? 1));
  const home = async () => {
    await page.evaluate(async (k) => { const r = await import('/src/ui/reader.js'); document.querySelector('#reader-reset-zoom')?.click(); await r.showPage(k); }, first);
    await wait(450); await barsAway(page, size); await quiet(page);
  };
  const pageNow = async () => (await readerState(page)).page;
  const silent = async () => { const got = await heardNow(page); return got.sources === 0 && !got.said; };
  const note = shown.find((q) => q.kind === 'timed' && q.middle) ?? shown.find((q) => q.kind === 'timed');
  await home();
  // blank paper in the right third still turns, and the left third turns back
  const right = await blankAt(page, 'right');
  if (pages > first + 1 && right) {
    const was = await pageNow();
    await pressAt(page, size, right);
    need('turns forward', (await pageNow()) !== was, `${was} -> ${await pageNow()}`);
    const left = await blankAt(page, 'left');
    await pressAt(page, size, left);
    need('and back', (await pageNow()) === was, await pageNow());
    need('turning is silent', await silent());
  }
  // RANDOM TAPS, not aimed at the blanks (the aimed checks either side of this one look only where there is no note). Each
  // has one right answer, worked out here from where the notes that play are and from the room they are ALLOWED: 12 px in
  // the middle, 5 px (0.9 of a staff space where that is more) in the turn zone. Nearer plays; anything else turns, or
  // brings the bars up. The shares are printed: they are what the notes cost.
  const spots = await page.evaluate(async () => {
    const { paperPairing } = await import('/src/ui/reader.js');
    const c = [...document.querySelectorAll('#reader-sheet canvas')].find((n) => n.getBoundingClientRect().width > 0);
    const b = c.getBoundingClientRect();
    let seed = 11; const roll = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) / 65536; };
    const y0 = Math.max(b.top, innerHeight / 3) + 4; const y1 = Math.min(b.bottom, innerHeight) - 8;
    const at = (x0, x1) => ({ x: x0 + roll() * (x1 - x0), y: y0 + roll() * (y1 - y0) });
    const P = paperPairing();
    const there = P.screen.flatMap((s, i) => (s ? [{ x: s.x, y: s.y, plays: !!P.clicks?.[i] }] : []));
    const off = (t, plays) => Math.min(Infinity, ...there.filter((s) => s.plays === plays).map((s) => Math.hypot(s.x - t.x, s.y - t.y)));
    const near = (t) => ({ ...t, off: off(t, true), offNone: off(t, false) });
    return { right: Array.from({ length: 24 }, () => near(at(innerWidth * 2 / 3 + 2, Math.min(innerWidth, b.right) - 2))),
      middle: Array.from({ length: 24 }, () => near(at(innerWidth / 3 + 2, innerWidth * 2 / 3 - 2))) };
  });
  // Desktop paper is large enough for the staff-space rule to apply: the room is not known here to the pixel, so a tap
  // within the slack either side of it may go either way.
  const room = SIZES[size].hasTouch ? { right: [4.5, 5.5], middle: [11.5, 12.5] } : { right: [4.5, 12], middle: [11.5, 14] };
  // A nearer note with no time takes the press from one that has one, and says so.
  const wants = (zone, { off, offNone }) => (off > room[zone][1] ? 'other' : off < room[zone][0] && off < offNone ? 'played' : 'either');
  const tally = { turned: 0, played: 0, neither: 0, wrong: 0 };
  for (const at of pages > first + 1 ? spots.right : []) {
    await home();
    const was = await pageNow();
    await pressAt(page, size, at);
    const got = await heardNow(page);
    const did = (await pageNow()) !== was ? 'turned' : got.sources ? 'played' : 'neither';
    tally[did] += 1;
    const want = wants('right', at);
    if (did === 'neither' || (want !== 'either' && (want === 'played') !== (did === 'played'))) tally.wrong += 1;
  }
  if (pages > first + 1) need('random taps in the right zone', tally.wrong === 0, tally);
  const mids = { bars: 0, played: 0, neither: 0, wrong: 0, alsoSaid: 0 };
  for (const at of spots.middle) {
    await home();
    await pressAt(page, size, at);
    const got = await heardNow(page);
    const did = (await readerState(page)).bare === false ? 'bars' : got.sources ? 'played' : 'neither';
    mids[did] += 1;
    const want = wants('middle', at);
    if (did === 'neither' || (want !== 'either' && (want === 'played') !== (did === 'played'))) mids.wrong += 1;
    if (got.said) mids.alsoSaid += 1;
  }
  need('random taps in the middle', mids.wrong === 0 && mids.bars > 0, mids);
  // THE LIGHT: the ring that is lit is drawn, and moves with the sound
  if (note) {
    await home();
    const inked = () => page.evaluate(() => {
      const c = document.querySelector('#reader-ink');
      if (!c) return null;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let h = 0; for (let i = 3; i < d.length; i += 4) h = (Math.imul(h, 31) + d[i] + d[i - 1] + d[i - 2]) | 0;
      return h;
    });
    await page.evaluate(async (t) => { (await import('/src/ui/report.js')).playTakeFrom(t); }, note.start);
    await wait(350);
    const one = await inked();
    await wait(900);
    const two = await inked();
    need('the lit note moves on the page', one !== null && one !== two, { one, two });
    await quiet(page);
  }
  // the bars still come up from a blank place in the middle, and go away again
  await home();
  const mid = await blankAt(page, 'middle');
  if (mid) {
    await pressAt(page, size, mid);
    need('bars come up', (await readerState(page)).bare === false);
    await pressAt(page, size, mid);
    need('and go away', (await readerState(page)).bare === true);
  }
  await home();
  if (SIZES[size].hasTouch && note) {
    const was = await pageNow();
    await touchPath(page, line(note, { x: note.x - 140, y: note.y + 4 }));
    if (pages > first + 1) need('a swipe that starts on a note turns', (await pageNow()) !== was, `${was} -> ${await pageNow()}`);
    need('a swipe is silent', await silent());
    await home();
    await touchPath(page, line(note, { x: note.x - 70, y: note.y }), { second: line({ x: note.x + 60, y: note.y }, { x: note.x + 160, y: note.y }) });
    const z = await page.evaluate(async () => (await import('/src/ui/reader.js')).readerState().zoom);
    need('a pinch still zooms', z > 1.2, z);
    need('a pinch is silent', await silent());
    const there = (await readerTargets(page, [{ ...note, x: note.u, y: note.v }]))[0];
    if (there && there.x > 10 && there.x < SIZES[size].width - 10 && there.y > 10 && there.y < SIZES[size].height - 10) {
      await quiet(page);
      await pressAt(page, size, there);
      const got = await heardNow(page);
      need('a press on the magnified page', got.sources > 0 && insideAny(got.at, note.start, loop), `${got.at} want ${note.start}`);
    }
    await home();
  }
  // a pen in hand writes
  if (note) {
    await page.evaluate(() => document.querySelector('#reader-annotate')?.click());
    await wait(300);
    need('a tool is in hand', await page.evaluate(() => document.querySelector('#reader').classList.contains('drawing')));
    await pressAt(page, size, note);
    need('with a tool in hand a press is silent', await silent());
    await page.evaluate(() => document.querySelector('#reader-done')?.click());
    await home();
  }
  await page.evaluate(async () => { const r = await import('/src/ui/reader.js'); r.close(); });
  log(`  ${'reader, other gestures'.padEnd(28)} ${out.ok ? 'ok' : 'FAILED'} ${JSON.stringify(out)}`);
  return out;
}
