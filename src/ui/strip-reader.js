// The page reader's door to the strip reader (analysis/strip-worker.js). Nothing here runs unless the option is on.
import { loadReader } from '../analysis/reader-option.js';
import { loadClefKey } from '../analysis/clefkey-option.js';
import { greyOf } from '../analysis/strip-image.js';
import { mergeStrips } from '../analysis/strip-merge.js';

// What the strips are cut from. The line picture has 11.4 px to a staff space; 2200 px across gives a page of ten
// systems about 13, and more is thrown away again.
export const STRIP_WIDE = 2200;

// The worker's memory never shrinks (about 450 MB after the staff finder has run, 60 with the line reader alone,
// docs/strip-reader.md), so it is put down when the pages stop coming.
const IDLE_MS = 15000;

// A WORKER THAT SAYS NOTHING. One the browser put down for memory raises no error, and readPages would wait for it for
// ever. It speaks after every file it loads, after the staves and after every line; the longest of those took 6 s on a
// laptop (the finder without SIMD) and nothing has been measured on a phone, so this is generous rather than measured.
const SILENT_MS = 120000;

// WHEN THE STRIP READER CANNOT RUN the page stays exactly as the app read it ('shapes'), and nothing is asked again for a
// while: the model files are missing or could not be fetched (first open offline, a failed request), the worker will not
// start, it ran out of memory, or the device has little of it. Offline and failed fetches are tried again after RETRY_MS
// (the connection may be back); the others hold for the session. `stripsState()` says which, for the status line.
const RETRY_MS = 5 * 60 * 1000;
const LOW_MEMORY_GB = 2; // navigator.deviceMemory (Chrome and Android only; iOS Safari does not say, and is not guessed)

// Two workers, because the memory of each is given back when it is terminated and not before (an ORT worker holds
// about 0.3 GB while it lives, measured in footprint). Only one lives at a time: the staff FINDER is put down as soon as
// a page's staves are found, the line READER when the page is read; a page costs two model loads for it (about 1 s on a
// laptop) and the peak over the app's own reader stays at one worker, not two. releaseStrips() (paper.js readPages, at
// the end of the import) and IDLE_MS are the backstops. docs/strip-reader.md.
const workers = { find: null, read: null };
let idle = null;
let silence = null;
let broken = false;
let brokenWhy = null;
let retryAt = 0;
let ticket = 0;
const waiting = new Map();

function stopWorker(kind) {
  workers[kind]?.terminate?.();
  workers[kind] = null;
}

function giveUp(why, retry = false) {
  broken = true;
  brokenWhy = why;
  retryAt = retry ? Date.now() + RETRY_MS : 0;
  clearTimeout(silence);
  for (const w of waiting.values()) w.reject(new Error(why));
  waiting.clear();
  stopWorker('find');
  stopWorker('read');
}

// from the last word heard, not from the start: pages wait for each other, and a long page is not a dead worker
function listen() {
  clearTimeout(silence);
  if (waiting.size) silence = setTimeout(() => giveUp(`nothing heard for ${SILENT_MS / 1000} s`), SILENT_MS);
}

function stripWorker(kind) {
  if (workers[kind] || broken) return workers[kind];
  try {
    const w = new Worker(new URL('../analysis/strip-worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      const { id, error, busy, ...rest } = e.data ?? {};
      const pending = waiting.get(id);
      if (pending && !busy) waiting.delete(id);
      listen();
      if (!pending || busy) return;
      if (error) pending.reject(new Error(error)); else pending.resolve(rest);
    };
    w.onerror = (err) => giveUp(String(err?.message ?? 'worker failed'));
    workers[kind] = w;
  } catch {
    broken = true;
    brokenWhy = 'no worker';
  }
  return workers[kind];
}

function ask(kind, message) {
  const w = stripWorker(kind);
  if (!w) return Promise.reject(new Error('no worker'));
  const id = ++ticket;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    listen();
    w.postMessage({ id, stage: kind, ...message });
  });
}

/** Give the memory back: both workers down (the import is done, or a test is over). */
export function releaseStrips() {
  clearTimeout(idle);
  if (waiting.size) return;
  stopWorker('find');
  stopWorker('read');
}

export function lowMemory(nav = globalThis.navigator) {
  const gb = nav?.deviceMemory;
  return typeof gb === 'number' && gb <= LOW_MEMORY_GB;
}

/** 'on', 'off' (shapes chosen) or 'fallback' with the reason the strip reader is not being used. */
export function stripsState() {
  if (loadReader() === 'shapes') return { state: 'off' };
  if (lowMemory()) return { state: 'fallback', why: 'low memory' };
  if (broken && !(retryAt && Date.now() >= retryAt)) return { state: 'fallback', why: brokenWhy ?? 'unavailable' };
  return { state: 'on' };
}

export function stripsWanted() {
  if (stripsState().state !== 'on') return null;
  if (broken) { broken = false; brokenWhy = null; retryAt = 0; } // the retry time has come
  return { staves: loadReader().split(':')[1] ?? 'both' };
}

/** For tests: forget a session's failures. */
export function forgetFallback() {
  broken = false; brokenWhy = null; retryAt = 0;
  clearTimeout(silence); clearTimeout(idle);
  stopWorker('find'); stopWorker('read');
  waiting.clear();
}

/**
 * The page as the app read it (or null), with the strip reader's names on it. `sheet` is a canvas holding the page,
 * larger than the app's reader needs. Where the strip reader cannot run — no model files, no worker, an old browser, a worker gone quiet —
 * the app's own reading comes back untouched.
 */
export function nameStrips(page, sheet, wanted) {
  // One page at a time: the workers are module-wide and the `finally` below puts them down, which would take them from
  // a page still waiting on them (score A then score B started without awaiting).
  const run = queue.then(() => nameOne(page, sheet, wanted));
  queue = run.catch(() => {});
  return run;
}
let queue = Promise.resolve();

async function nameOne(page, sheet, wanted) {
  if (lowMemory()) return page;
  if (broken) return page;
  clearTimeout(idle);
  try {
    const image = sheet.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sheet.width, sheet.height);
    const photo = greyOf(image.data, sheet.width, sheet.height);
    const base = new URL(`${import.meta.env?.BASE_URL ?? '/'}strip-reader/`, globalThis.location.href).href;
    let found = [];
    let msFind = 0;
    if (wanted.staves !== 'app') {
      ({ found, ms: msFind } = await ask('find', { base, photo }));
      stopWorker('find'); // its heap goes back before the line reader works
    }
    const { lines, ms } = await ask('read', { base, photo, page, found, staves: wanted.staves });
    const merged = mergeStrips(page, lines, photo.w, photo.h, { clefkey: loadClefKey() });
    if (merged?.names) merged.names.ms = { find: msFind, read: ms };
    return merged;
  } catch (err) {
    console.warn('strip reader:', err?.message ?? err);
    const said = String(err?.message ?? err);
    // Missing files are not going to appear: stop asking for the rest of the session. A fetch that failed (offline,
    // dropped) is asked again later. A worker out of memory will be again: for the session.
    if (/fetch|network|load failed|offline/i.test(said)) giveUp(said, true);
    else if (/^no /.test(said)) giveUp(said);
    else if (/memory|alloc|abort|wasm/i.test(said)) giveUp(said);
    return page;
  } finally {
    clearTimeout(idle);
    stopWorker('find'); // also when the finder failed or the page was skipped
    stopWorker('read');
    idle = setTimeout(() => {
      if (waiting.size) return;
      stopWorker('read');
    }, IDLE_MS);
  }
}
