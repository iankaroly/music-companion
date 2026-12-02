// WHEN EACH NOTE OF A PAGE IS, without holding up the hand.
//
// Working it out fits a line round every head. MEASURED on this laptop with the whole part played: 519 ms for 530 heads,
// 1.1 s for 1125, and several times that on a phone, which is a page that does not scroll or turn. So it is done in a
// worker, where there is one; and the review and the reader, which each pair the same take with the same page, share the
// one answer.

import { clicksOfPack, packClicks } from '../analysis/scan-clicks.js';

let last = { key: null, answer: null };

const here = (pack) => new Promise((resolve) => { setTimeout(() => resolve(clicksOfPack(pack)), 60); });

function inWorker(pack) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../analysis/scan-clicks-worker.js', import.meta.url), { type: 'module' });
    const done = (how, what) => { worker.terminate(); how(what); };
    worker.onmessage = ({ data }) => (data?.clicks ? done(resolve, data.clicks) : done(reject, new Error(data?.error)));
    worker.onerror = (err) => done(reject, new Error(String(err?.message ?? 'worker failed')));
    worker.postMessage(pack);
  });
}

/** @returns {Promise<Array<{start:number, estimated:boolean}|null>>} one per head, as scanClicks */
export function clicksSoon({ heads, bridge, pairing }) {
  const pack = packClicks({ heads, bridge, pairing });
  if (!pack.spans.length) return Promise.resolve(pack.heads.map(() => null));
  const key = JSON.stringify(pack);
  if (last.key !== key) {
    last = {
      key,
      answer: typeof Worker === 'function' ? inWorker(pack).catch(() => here(pack)) : here(pack),
    };
  }
  return last.answer;
}
