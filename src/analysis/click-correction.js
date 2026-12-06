// Two-tap correction of a click that landed wrong: tap the note, tap the right place in the recording.
//
// The pair (note, second) becomes a PIN. Pins are handed back to clicksFromAlignment (scan-sync.js), which
// treats a pinned note as heard there, never demotes it, and re-solves every note estimated near it: those
// are placed between the pin and their other trusted neighbour, so one correction moves the whole run it sits
// in. Nothing here touches the audio or any score file; a pin is a fact about THIS take, kept in memory with
// an undo stack for as long as the review is open.

export class Pins {
  constructor() {
    this.map = new Map();    // scoreNoteId -> seconds
    this.history = [];       // [{ id, before }] newest last; before = previous seconds or undefined
  }

  get size() { return this.map.size; }
  get canUndo() { return this.history.length > 0; }
  has(id) { return this.map.has(id); }

  // `seconds` is clamped to the take. Returns false for something that is not a time.
  set(id, seconds, duration = Infinity) {
    if (id == null || !Number.isFinite(seconds)) return false;
    const t = Math.min(Math.max(0, seconds), Number.isFinite(duration) ? duration : seconds);
    this.history.push({ id, before: this.map.get(id) });
    this.map.set(id, t);
    return true;
  }

  // One step back: the note returns to the time it had before (or to the machine's estimate).
  undo() {
    const last = this.history.pop();
    if (!last) return null;
    if (last.before === undefined) this.map.delete(last.id); else this.map.set(last.id, last.before);
    return last.id;
  }

  clear() { this.map.clear(); this.history.length = 0; }
}

// The take's loudness, as `buckets` peak values in 0..1 for drawing as a timeline. Pure.
export function peaksOf(samples, buckets) {
  const out = new Float32Array(Math.max(1, buckets));
  if (!samples?.length) return out;
  const per = samples.length / out.length;
  let top = 0;
  for (let b = 0; b < out.length; b++) {
    let m = 0;
    const from = Math.floor(b * per); const to = Math.min(samples.length, Math.max(from + 1, Math.floor((b + 1) * per)));
    for (let i = from; i < to; i++) { const v = Math.abs(samples[i]); if (v > m) m = v; }
    out[b] = m;
    if (m > top) top = m;
  }
  if (top > 0) for (let b = 0; b < out.length; b++) out[b] /= top;
  return out;
}

// The outline is kept at a fixed rate so the strip can draw any part of a take at any scale.
export const PEAKS_PER_SECOND = 50;
export const outlineOf = (samples, sampleRate) => peaksOf(samples, Math.max(1, Math.ceil((samples?.length ?? 0) / sampleRate * PEAKS_PER_SECOND)));
