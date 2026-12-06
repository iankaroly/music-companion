// WHEN EACH NOTE OF A PAGE IS, without holding up the hand.
//
// Working it out fits a line round every head. MEASURED on this laptop with the whole part played: 519 ms for 530 heads,
// 1.1 s for 1125, and several times that on a phone, which is a page that does not scroll or turn. So it is done in a
// worker, where there is one; and the review and the reader, which each pair the same take with the same page, share the
// one answer.

import { clicksOfPack, packClicks } from '../analysis/scan-clicks.js';

let last = { key: null, answer: null };

// A throw inside the timer has nowhere to go but the promise: without the catch it never settles, stays cached in `last`, and
// the page says 'Finding the notes…' for ever (wave 3 code review 2).
const here = (pack) => new Promise((resolve, reject) => {
  setTimeout(() => { try { resolve(clicksOfPack(pack)); } catch (err) { reject(err); } }, 60);
});

function inWorker(pack) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../analysis/scan-clicks-worker.js', import.meta.url), { type: 'module' });
    const done = (how, what) => { worker.terminate(); how(what); };
    worker.onmessage = ({ data }) => (data?.clicks ? done(resolve, data.clicks) : done(reject, new Error(data?.error)));
    worker.onerror = (err) => done(reject, new Error(String(err?.message ?? 'worker failed')));
    worker.postMessage(pack);
  });
}

// The take's audio is not written into the question's key (millions of numbers): which recording it is, is.
const recordings = new WeakMap();
let recordingsSeen = 0;
const recordingId = (samples) => {
  if (!recordings.has(samples)) { recordingsSeen += 1; recordings.set(samples, recordingsSeen); }
  return recordings.get(samples);
};
const keyOf = (pack) => JSON.stringify(pack.options
  ? { ...pack, options: { ...pack.options, audio: { id: recordingId(pack.options.audio.samples), rate: pack.options.audio.sampleRate } } }
  : pack);

/**
 * @param {object} [options] scanClickOptionsFor(...) (aligner-option.js) and `heard`, the take's notes; null = the old estimate
 * @returns {Promise<Array<{start:number, estimated:boolean}|null>>} one per head, as scanClicks
 */
export function clicksSoon({ heads, bridge, pairing, options = null }) {
  const pack = packClicks({ heads, bridge, pairing, options });
  // with nothing placed only the path with jumps, asked to judge the take itself, has anything to say
  const asks = pack.options?.aligner === 'jumps' && pack.options.refuse === 'jumps';
  if (!pack.spans.length && !asks) return Promise.resolve(pack.heads.map(() => null));
  const key = keyOf(pack);
  if (last.key !== key) {
    // the worker failing falls back to here; here failing rejects, and a rejected answer is not kept: the next ask works it
    // out again (a retry), it is not handed the same failure
    const answer = typeof Worker === 'function' ? inWorker(pack).catch(() => here(pack)) : here(pack);
    const asked = { key, answer };
    answer.catch(() => { if (last === asked) last = { key: null, answer: null }; });
    last = asked;
  }
  return last.answer;
}
