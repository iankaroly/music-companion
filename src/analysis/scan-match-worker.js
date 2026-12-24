// A heavy take against its pages, judged and placed off the main thread (ui/pair-soon.js). One question, one answer.
import { matchTake } from './scan-match.js';

self.onmessage = ({ data }) => {
  self.postMessage({ begun: true });
  try {
    self.postMessage({ found: matchTake(data.heads, data.played, data.options) });
  } catch (err) {
    self.postMessage({ error: String(err?.message ?? err) });
  }
};
