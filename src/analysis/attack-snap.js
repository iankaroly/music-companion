// WHERE A PLACED NOTE'S ATTACK IS, when the note came out of near silence at its own pitch.
//
// WHY. gap-path.js places a note on 186 ms frames, at the frame where the evidence for its pitch RISES. A note that
// grows out of the one before it (a slur, a ringing string) rises as it takes over the window, and that is where it
// begins. A DETACHED note is different: the frame holds next to nothing else, so its evidence is up as soon as the
// frame's leading edge has reached into it, up to half a frame before the attack. MEASURED (URMP, 12 instruments,
// hand-corrected labels): notes the path re-placed sit a median 34 ms before the label, the segmenter's own stamps of
// the same notes 2 ms; twelve looked at one by one (spectrogram and waveform) showed the attack on the label and the
// path's time in the silence before it. One take then carries two clocks, the stamps' and the path's.
//
// HOW. Around the placed time the energy at the note's own f0, 2 f0 and 3 f0 is traced on windows two periods long, the
// trace and the foot rule of src/audio/own-rise.js (most recent foot under half of the loudest since, then a tenth of
// the way up). It is believed ONLY when that foot is near silence FOR THIS PITCH (`quiet` of the peak, 0.2 = -14 dB).
// Anything shallower is a note coming out of sound that was already there: the trace then ripples with vibrato, beats
// and the room, and an answer read off it is worse than the path's (MusicNet cello: feet above 0.25 cost 1-4 points of
// @50). THE EXCEPTION is a note REPEATING the pitch of the event before it: the path has no rise to start on there (its
// known weakness, 40.8 RIGHT0 on URMP's re-placed repeats), so any foot beats it. `repeat: false` leaves it out. It is no constant delay: the shift is read per note, is negative for some notes, and is absent for a slur.
//
// BOUNDS. Never further than half the path's frame from the placed time (the most that frame could be out), never
// behind the event before it, never past the one after it.
export const ATTACK_DEFAULTS = Object.freeze({
  quiet: 0.2,   // the foot must be under this share of the peak. 0.1-0.2 is a plateau on the design split, 0.25 starts to cost MusicNet
  repeat: true, // an event all of whose pitches were in the event before it needs only a foot under `depth`
  depth: 0.5,   // own-rise.js DEPTH
  frac: 0.1,    // own-rise.js FRAC
  hop: 0.002,
});
const EDGE = 5; // trace points (10 ms) of quiet a rise at the very start of the span needs before it
const MIN_AFTER = 0.02; // an event stays at least this long after the one before it

// The start of the sound of `midi` between `from` and `to` seconds, or null when it did not come out of near silence.
export function quietAttack(samples, sampleRate, midi, from, to, options = {}) {
  const o = { ...ATTACK_DEFAULTS, ...options };
  const f0 = 440 * 2 ** ((midi - 69) / 12);
  const W = Math.max(16, Math.round((2 * sampleRate) / f0));
  const half = W >> 1;
  const partials = Math.min(3, Math.floor(sampleRate / 2 / f0));
  if (!(to > from) || partials < 1) return null;
  const tables = [];
  for (let h = 1; h <= partials; h++) {
    const w = (2 * Math.PI * h * f0) / sampleRate;
    const c = new Float64Array(W); const s = new Float64Array(W);
    for (let i = 0; i < W; i++) {
      const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (W - 1));
      c[i] = hann * Math.cos(w * i); s[i] = hann * Math.sin(w * i);
    }
    tables.push([c, s]);
  }
  const step = Math.max(1, Math.round(o.hop * sampleRate));
  const raw = []; const at = [];
  for (let m = Math.round(from * sampleRate); m <= to * sampleRate; m += step) {
    const a = m - half;
    if (a < 0 || a + W > samples.length) continue;
    let power = 0;
    for (const [c, s] of tables) {
      let re = 0; let im = 0;
      for (let i = 0; i < W; i++) { const v = samples[a + i]; re += v * c[i]; im += v * s[i]; }
      power += re * re + im * im;
    }
    raw.push(Math.sqrt(power)); at.push(m / sampleRate);
  }
  const n = raw.length;
  if (n < 8) return null;
  const v = raw.map((x, i) => (i > 0 && i < n - 1 ? (raw[i - 1] + x + raw[i + 1]) / 3 : x));
  let top = v[n - 1]; let peak = n - 1; let low = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (v[i] > top) { top = v[i]; peak = i; }
    if (v[i] <= o.depth * top) { low = i; break; }
  }
  if (low < 0 || !(top > 0)) return null;
  while (low > 0 && v[low - 1] <= v[low]) low--;
  if (v[low] >= o.quiet * v[peak]) return null;
  const level = v[low] + o.frac * (v[peak] - v[low]);
  let i = low;
  while (i < peak && v[i] < level) i++;
  // Already rising where the span began: the foot is outside it and this is only its edge.
  if (low === 0 && i < EDGE) return null;
  return at[i];
}

// events: [{ time, midis: [..], placed }] in score order; `placed` = this time came off the frames and may be moved, and
// `time` may be null. `reach` (s) = half the frame it came off; nothing is looked for before `begin` (s). Returns the new time of each event that has one, else null.
export function snapAttacks({ samples, sampleRate, events, reach, begin = 0, options = {} }) {
  const out = new Array(events.length).fill(null);
  const o = { ...ATTACK_DEFAULTS, ...options };
  let before = -Infinity; // the time, as it now stands, of the last event before this one
  for (let k = 0; k < events.length; k++) {
    const e = events[k];
    if (!Number.isFinite(e.time)) continue;
    if (e.placed) {
      let after = Infinity;
      for (let j = k + 1; j < events.length; j++) if (Number.isFinite(events[j].time) && events[j].time > e.time) { after = events[j].time; break; }
      const from = Math.max(begin, e.time - reach, before + MIN_AFTER);
      const to = Math.min(e.time + reach, after, samples.length / sampleRate);
      const again = o.repeat && e.midis.every((m) => events[k - 1]?.midis.includes(m)); // not one string of a chord held on
      for (const midi of e.midis) { // a chord begins with the first of its strings
        const t = quietAttack(samples, sampleRate, midi, from, to, again ? { ...o, quiet: o.depth } : o);
        if (t !== null && (out[k] === null || t < out[k])) out[k] = t;
      }
    }
    before = out[k] ?? e.time;
  }
  return out;
}
