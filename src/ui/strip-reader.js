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

let worker = null;
let idle = null;
let broken = false;
let ticket = 0;
const waiting = new Map();

function stripWorker() {
  if (worker || broken) return worker;
  try {
    worker = new Worker(new URL('../analysis/strip-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const { id, error, ...rest } = e.data ?? {};
      const w = waiting.get(id);
      if (!w) return;
      waiting.delete(id);
      if (error) w.reject(new Error(error)); else w.resolve(rest);
    };
    worker.onerror = (err) => {
      broken = true;
      for (const w of waiting.values()) w.reject(new Error(String(err?.message ?? 'worker failed')));
      waiting.clear();
      worker?.terminate?.();
      worker = null;
    };
  } catch {
    broken = true;
  }
  return worker;
}

export function stripsWanted() {
  const value = loadReader();
  return value === 'shapes' || broken ? null : { staves: value.split(':')[1] ?? 'both' };
}

/**
 * The page as the app read it (or null), with the strip reader's names on it. `sheet` is a canvas holding the page,
 * larger than the app's reader needs. Where the strip reader cannot run — no model files, no worker, an old browser —
 * the app's own reading comes back untouched.
 */
export async function nameStrips(page, sheet, wanted) {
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
      w.postMessage({ id, base, photo, page, staves: wanted.staves });
    });
    const merged = mergeStrips(page, lines, photo.w, photo.h);
    if (merged?.names) merged.names.ms = ms;
    return merged;
  } catch (err) {
    console.warn('strip reader:', err?.message ?? err);
    // Missing files are not going to appear: stop asking for the rest of the session.
    if (/^no /.test(String(err?.message))) broken = true;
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
