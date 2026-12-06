// How loud this recording is, and how loud its room is, so that the absolute
// numbers in the segmenter follow the take instead of assuming a microphone.
//
// THE PROBLEM, MEASURED (npm run sync:click -- --gain <dB>): `rmsFloor` in
// notes.js is 0.005, a number, and a close-miked cello sits 20-30 dB above it.
// A phone across the room, a quiet player or a low-gain interface does not, and
// CLICK@100 went to 0.0% on every design recording at -30 dB and 51% at -20 dB
// on 2217: not "a little worse", the notes were never heard. The attack detector
// had the same trap (ATTACK_QUIETEST) and so did the re-attack rule
// (REATTACK_TOP). All three were written for the level the first recordings
// happened to have.
//
// WHAT THIS TRACKS
//   level   the loudest recent window, decaying slowly (LEVEL_TAU seconds) so a
//           long soft passage does not read as a silent recording
//   noise   the quietest recent window: follows quiet down at once and back up
//           slowly (NOISE_RISE per second), the same shape as the analyzer's
//           `roomIs`. The room, near enough
//   scale   how far under a normal level (LEVEL_REF) the take runs, 1 for a
//           normal or loud one. EVERY absolute threshold is multiplied by it, so
//           for a take at or above LEVEL_REF nothing changes at all, and a take
//           20 dB down gets thresholds 20 dB down.
//   present is there a SIGNAL over the room at all? A recording of nothing but
//           room noise has a level only a few percent over its own minimum (the
//           rms of a 4096-sample window of steady noise wobbles about 1%), where
//           any music has notes starting and stopping. This is what keeps a
//           lowered floor from turning hiss into notes.
//
// LEVEL_REF is not tuned to one recording: it is -20 dBFS rms, what a normally
// recorded instrument reads as its loud windows (the twelve MusicNet cello
// recordings run 0.13-0.30 at their 99th percentile, a phone take of a voice
// roughly the same once the gain control is set).
export const LEVEL_REF = 0.1;
export const SCALE_MIN = 0.01;        // -40 dB under LEVEL_REF: the small absolute minimum underneath
const LEVEL_TAU = 20;                 // seconds for a held peak to forget itself
const NOISE_RISE = 0.12;              // fraction per second the noise estimate may creep upward
export const PRESENT_RATIO = 2.0;     // level over noise needed to call a recording music (6 dB)
export const NOISE_MARGIN = 1.5;        // a voiced window must clear this many noises...
export const NOISE_CAP = 0.2;         // ...but never more than this share of the running level

export class LevelTracker {
  constructor() {
    this.level = 0;
    this.noise = 0;
    this.seen = 0;
    this.last = null;
  }

  // One window's rms at time `t` (seconds). Returns the state the segmenter reads.
  push(rms, t) {
    const dt = this.last === null ? 0 : Math.max(0, Math.min(1, t - this.last));
    this.last = t;
    this.seen += dt;
    if (this.seen === 0 && this.noise === 0) { this.level = rms; this.noise = rms; return this.state(); }
    this.level = Math.max(rms, this.level * Math.exp(-dt / LEVEL_TAU));
    this.noise = Math.min(rms, this.noise * (1 + NOISE_RISE * dt));
    return this.state();
  }

  state() {
    const scale = Math.max(SCALE_MIN, Math.min(1, this.level / LEVEL_REF));
    return { level: this.level, noise: this.noise, scale, present: this.level > 0 && this.level >= PRESENT_RATIO * this.noise };
  }
}

// The floor a window must clear to count as voiced. `base` is the number the
// segmenter used to hard-code (0.005). Never above `base`, so a normal or loud
// take behaves exactly as it did; below it only when there is a signal to
// follow, and never under the room.
export function adaptiveFloor(base, state) {
  if (!state || !Number.isFinite(state.scale)) return base;
  if (!state.present) return base;
  const guard = Math.min(NOISE_MARGIN * state.noise, NOISE_CAP * state.level);
  return Math.min(base, Math.max(base * state.scale, guard));
}
