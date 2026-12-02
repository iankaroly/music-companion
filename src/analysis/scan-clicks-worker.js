// The times of a page's notes, off the main thread (ui/scan-times.js). One question, one answer.
import { clicksOfPack } from './scan-clicks.js';

self.onmessage = (e) => {
  try {
    self.postMessage({ clicks: clicksOfPack(e.data) });
  } catch (err) {
    self.postMessage({ error: String(err?.message ?? err) });
  }
};
