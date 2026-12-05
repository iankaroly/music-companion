// The page reader's door to the strip reader (analysis/strip-worker.js). Nothing here runs unless the option is on.
import { loadReader } from '../analysis/reader-option.js';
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

let worker = null;
let idle = null;
let silence = null;
let broken = false;
let brokenWhy = null;
let retryAt = 0;
let ticket = 0;
const waiting = new Map();

function giveUp(why, retry = false) {
  broken = true;
  brokenWhy = why;
  retryAt = retry ? Date.now() + RETRY_MS : 0;
  clearTimeout(silence);
  for (const w of waiting.values()) w.reject(new Error(why));
  waiting.clear();
  worker?.terminate?.();
  worker = null;
}

// from the last word heard, not from the start: pages wait for each other, and a long page is not a dead worker
function listen() {
  clearTimeout(silence);
  if (waiting.size) silence = setTimeout(() => giveUp(`nothing heard for ${SILENT_MS / 1000} s`), SILENT_MS);
}

function stripWorker() {
  if (worker || broken) return worker;
  try {
    worker = new Worker(new URL('../analysis/strip-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const { id, error, busy, ...rest } = e.data ?? {};
      const w = waiting.get(id);
      if (w && !busy) waiting.delete(id);
      listen();
      if (!w || busy) return;
      if (error) w.reject(new Error(error)); else w.resolve(rest);
    };
    worker.onerror = (err) => giveUp(String(err?.message ?? 'worker failed'));
  } catch {
    broken = true;
    brokenWhy = 'no worker';
  }
  return worker;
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
  worker?.terminate?.(); worker = null;
  waiting.clear();
}

/**
 * The page as the app read it (or null), with the strip reader's names on it. `sheet` is a canvas holding the page,
 * larger than the app's reader needs. Where the strip reader cannot run — no model files, no worker, an old browser, a worker gone quiet —
 * the app's own reading comes back untouched.
 */
export async function nameStrips(page, sheet, wanted) {
  if (lowMemory()) return page;
  const w = stripWorker();
  if (!w) return page;
  clearTimeout(idle);
  try {
    const image = sheet.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sheet.width, sheet.height);
    const photo = greyOf(image.data, sheet.width, sheet.height);
    const id = ++ticket;
    const base = new URL(`${import.meta.env?.BASE_URL ?? '/'}strip-reader/`, globalThis.location.href).href;
    const { lines, ms } = await new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      listen();
      w.postMessage({ id, base, photo, page, staves: wanted.staves });
    });
    const merged = mergeStrips(page, lines, photo.w, photo.h);
    if (merged?.names) merged.names.ms = ms;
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
    idle = setTimeout(() => {
      if (waiting.size) return;
      worker?.terminate?.();
      worker = null;
    }, IDLE_MS);
  }
}
