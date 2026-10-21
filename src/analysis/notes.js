import { midiToName } from './note-utils.js';
import { adaptiveFloor } from '../audio/level.js';

// How much of the pitch window the new note has to fill before the estimator
// changes its mind, past the half it would need if it were averaging. Swept
// against a synthesised slur — see slurredAt.
const SLUR_LATE = 0.2;

// THE RE-ATTACK RULE'S THRESHOLDS (see `watchEnergy`), chosen on the DESIGN set
// of `tools/repeat-check.mjs` and then read, untouched, on its HELD-OUT set.
//   REATTACK_DIP      the sound must fall below this share of its recent peak
//   REATTACK_RISE     …and climb back by at least this factor over the floor
//   REATTACK_RECOVER  …to at least this share of the peak it fell from
//   REATTACK_MIN      a note must be this old before it can be split (seconds)
//   REATTACK_COMMIT   how long after the rise to wait for the pitch to say
//                     "same pitch" (seconds): the pitch window is 93ms and
//                     YIN only changes its mind once the new sound fills it
//   REATTACK_TOP      the peak must be at least this loud to count at all
const REATTACK_DIP = 0.5;
const REATTACK_RISE = 2;
const REATTACK_RECOVER = 0.6;
const REATTACK_MIN = 0.06;
const REATTACK_COMMIT = 0.04;
//   REATTACK_QUICK    …and the climb must be QUICK: from the first quarter of
//                     the way up to the confirmation, this many seconds at
//                     most. A re-attack is an edge (3-10ms). The loudness of a
//                     vibrato is a swell (30ms and more), and it was splitting
//                     held notes before this was added.
const REATTACK_TOP = 0.003;
const REATTACK_QUICK = 0.012;
const REATTACK_LONGEST_DIP = 0.35;

// The earlier of two stamps, either of which may be absent. A note opens at the
// EARLIER of its loudness step and the rise of its own pitch rather than only
// where there is no step: on real audio `attackIn` fires on block ripple, so a
// note "with no step" almost never exists and the own-pitch rise would never
// get to act (measured on MusicNet, see the handover). Each stamp is already
// bounded by the previous note's end and by the believed frame.
function earliest(a, b) {
  return a === null ? b : b === null ? a : Math.min(a, b);
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Turns the Analyzer's per-hop readings into discrete notes.
//
// Splitting rules:
// - Silence/low confidence for `silenceFrames` consecutive frames closes the note.
// - A pitch jump must be sustained for `holdFrames` consecutive agreeing frames
//   to split — a single deviating frame is an octave glitch and is discarded.
// - A note's pitch is the median over its frames, so vibrato averages to
//   the perceived center instead of reading as bad intonation.
//
// How long the jump must be held is what tells a new note from a wide vibrato,
// and it is the difference between the app hearing a sung phrase and hearing
// forty-seven notes. A vibrato excursion RETURNS — at 6 Hz it is past any
// sensible threshold for a few tens of milliseconds and then comes back — while
// a real change of note stays where it went. Two frames (23 ms) cannot tell
// those apart on a voice, and the failure compounds: the moment one vibrato
// peak splits the note, the new note's median IS that peak, so the opposite
// peak is now a whole tone away and splits again, and again.
export class NoteSegmenter {
  constructor(options = {}) {
    const {
      minDuration = 0.04,       // seconds; short enough for fast semiquaver runs
      splitSemitones = 0.6,     // sustained deviation that starts a new note
      confidenceFloor = 0.6,
      rmsFloor = 0.005,
      adaptive = true,          // let rmsFloor follow the take's level (level.js)
      silenceFrames = 2,
      holdFrames = 2,           // how long that deviation must last to count
      reattack = true,          // open a new note on a same-pitch dip and rise
      ownRise = true,           // back-date a note to the rise of its own pitch (see ownRiseFor)
      broadRise = true,         // …and to the foot of the broadband rise, which needs no pitch
      swingTolerance = 0.4,     // how much of a note's own wobble widens its threshold
      a4 = 440,               // reference pitch for note naming and cents
    } = options;
    Object.assign(this, {
      minDuration, splitSemitones, confidenceFloor, rmsFloor, adaptive, silenceFrames,
      holdFrames, swingTolerance, a4, reattack, ownRise, broadRise,
    });
    this.reading = null;   // the reading being pushed: it carries the lookback into the audio
    this.current = null;   // { frames: [{time, midiFloat}], attack }
    // The energy rises the analyzer has reported lately, and how far back one
    // may be and still belong to a note opening now. See attackFor.
    this.rises = [];
    this.splitFrom = null;
    this.windowSeconds = options.windowSeconds ?? 0.1;
    // Where the last note stopped, so a back-dated start cannot reach behind it.
    this.lastEnd = null;
    this.pending = null;   // frames of a possible pitch change, not yet committed
    this.silentRun = 0;
    // The loudness tracker behind the re-attack rule, and the rises it has
    // found that are still waiting for the pitch to confirm them.
    this.energy = { hist: [], top: 0, state: 'armed', floor: 0, dip: [], dipAt: 0 };
    this.reRises = [];
    this.period = 0.004;
    this.levelScale = 1;
  }

  // WHERE THE SOUND DIPPED AND CAME BACK, which is a new note at the SAME pitch.
  //
  // Nothing else can find it. A repeated note has no change of pitch to split
  // on, and the segmenter only closes a note on silence for `silenceFrames`
  // hops (46ms) — so a dip of 4 to 30ms between two notes of one pitch is
  // shorter than the ear's own window and the whole repeated run came back as
  // ONE note. MEASURED, `node tools/repeat-check.mjs --baseline`: 24 repeated
  // notes heard as 1 at 125ms and 250ms with every gap from 3% to 25%, and
  // as 24 only at 500ms with a 25% gap, where the silence outlasts the hop.
  // On the 188-note recognised page 24 notes are the same pitch as the one
  // before, and those 24 are the notes that came back unmarked.
  //
  // IT DOES NOT USE `reading.attack`. That was the first thing tried and it
  // does not fire once per onset: for 24 notes it reports 130 distinct times
  // at 125ms (`repeat-check --attacks`), because 1.4ms blocks of a low note are
  // a fraction of a period and their loudness ripples with the waveform, not
  // with the playing. What this uses is the same block energy, but PEAK-HELD
  // over one period of the pitch being heard, so the ripple cannot look like a
  // dip, and read as a dip-then-rise against the note's own recent peak.
  //
  // It does not invent an attack: a true slur has no dip, so there is nothing
  // here to find and it stays one note. And a dip is only believed once the
  // pitch afterwards is still within `splitSemitones` of the note before it —
  // a different pitch is the pitch rule's to split, and it already does.
  watchEnergy(blocks) {
    const e = this.energy;
    const dt = blocks.length > 1 ? blocks[1].at - blocks[0].at : 0.0014;
    const hold = Math.max(1, Math.min(14, Math.ceil((1.5 * this.period) / dt) + 1));
    const decay = Math.exp(-dt / 0.4);
    for (const b of blocks) {
      e.hist.push(b.rms);
      if (e.hist.length > 16) e.hist.shift();
      let s = 0;
      for (let k = Math.max(0, e.hist.length - hold); k < e.hist.length; k++) s = Math.max(s, e.hist[k]);
      if (e.state === 'armed') {
        e.top = Math.max(s, e.top * decay);
        if (e.top >= REATTACK_TOP * (this.adaptive ? this.levelScale : 1) && s < REATTACK_DIP * e.top) {
          e.state = 'dip';
          e.floor = s;
          e.dip = [{ at: b.at, s }];
          e.dipAt = b.at;
        }
        continue;
      }
      e.dip.push({ at: b.at, s });
      if (s < e.floor) e.floor = s;
      if (s >= REATTACK_RECOVER * e.top && s >= REATTACK_RISE * e.floor) {
        // The onset is where the FINAL climb out of the floor began: walk back
        // from here to the last block still at or under a quarter of the way
        // up. Looking forward from the lowest block instead put the onset on
        // the dip's own noise whenever the plateau was ragged (a partial dip),
        // which made a quick rise look slow and threw it away.
        const bar = e.floor + 0.25 * (s - e.floor);
        let k = e.dip.length - 1;
        while (k > 0 && e.dip[k].s > bar) k--;
        const at = e.dip[Math.min(k + 1, e.dip.length - 1)].at;
        if (b.at - at <= REATTACK_QUICK) this.reRises.push({ at, found: b.at });
        e.state = 'armed';
        e.top = Math.max(s, e.top);
      } else if (s >= 0.85 * e.top) {
        e.state = 'armed';
      } else if (b.at - e.dipAt > REATTACK_LONGEST_DIP) {
        e.state = 'armed';
        e.top = s;
      }
    }
  }

  // A rise the energy found becomes a split here, once the pitch has said it
  // is the same pitch. Returns true when it opened the new note with this very
  // frame, so the caller does not add the frame a second time.
  settleReattack(frame, out) {
    const r = this.reRises[0];
    if (frame.time < r.at + REATTACK_COMMIT) return false;
    this.reRises.shift();
    const cur = this.current;
    // The age of the note is measured from where the loudness step put it, NOT
    // from a start back-dated into the audio by its own pitch (`base`, not
    // `attack`): the back-dated start is up to a window earlier, and with it the
    // wobble in a bowed note's own attack was old enough to be split in two
    // (sync-truth, old config: the first note of a scale came back as a 46 ms
    // note and a long one, a wrong head, at every tempo).
    const start = cur.base ?? cur.frames[0].time;
    if (r.at - start < REATTACK_MIN) return false;
    const old = cur.frames.filter((f) => f.time < r.at);
    if (!old.length || old.at(-1).time - start < this.minDuration) return false;
    const fresh = cur.frames.filter((f) => f.time >= r.at);
    const centre = median(old.map((f) => f.midiFloat));
    if ([...fresh, frame].some((f) => Math.abs(f.midiFloat - centre) > this.splitSemitones)) return false;

    const rest = this.reRises;
    cur.frames = old;
    const note = this.closeCurrent();
    if (note) out.push(note);
    this.reRises = rest;
    const attack = this.lastEnd !== null ? Math.max(r.at, this.lastEnd) : r.at;
    if (fresh.length) {
      this.current = { frames: fresh, attack, base: attack };
      return false;
    }
    this.current = { frames: [frame], attack, base: attack };
    return true;
  }

  // THE ATTACK A NOTE OPENED ON, chosen from the rises the analyzer has
  // reported lately.
  //
  // A note is opened on the first frame whose PITCH is believable, and by then
  // the sound has been going for a window and a hop or two: measured on
  // synthesised scales (`npm run audio:fast`), every note came back 16-31ms
  // late with a spread of ±20-30ms. The analyzer now reports where the sound
  // itself stepped up, to a millisecond or two, and this picks the one that
  // belongs to the note being opened: the most recent rise that is not older
  // than the ear could account for, and never in the future.
  //
  // A note with no rise behind it keeps the time it was heard at. That is not a
  // failure to find one — it is a note that has no attack: a slur, a bow change
  // under one, a note growing out of the note before it. Inventing an onset for
  // those would move them EARLIER than they were played.
  attackFor(time) {
    const reach = this.windowSeconds + 0.05;
    let best = null;
    for (const rise of this.rises) {
      if (rise.at > time || rise.at < time - reach) continue;
      if (!best || rise.at > best.at) best = rise;
    }
    if (best === null) return null;
    // …AND NEVER BEFORE THE NOTE BEFORE IT ENDED. Back-dating moves a start
    // earlier and leaves the previous note's end where it was, so without this
    // two notes can overlap — and everything that asks "what is sounding now"
    // (the light on the page, the tile that highlights, the clip a press plays)
    // would have two answers for the same instant.
    return this.lastEnd !== null ? Math.max(best.at, this.lastEnd) : best.at;
  }

  // WHERE THE NOTE'S OWN PITCH BEGAN TO RISE, for a note with no step in
  // loudness to be found. The first believed frame is a long way behind a bowed
  // note (the last note is still ringing and the pitch tracker stays on it), and
  // the reading carries a way back into the audio: the energy at this note's
  // own fundamental and harmonics, walked backwards to the foot of its rise.
  // See src/audio/own-rise.js for what counts as the foot and for when there is
  // none (null: the note grew out of energy that was already there, so no
  // attack is invented). Never before the previous note's end, never later than
  // the frame the note was believed at.
  ownRiseFor(midiFloat, time, notBefore = this.lastEnd) {
    const probe = this.reading?.ownRise;
    if (!this.ownRise || typeof probe !== 'function') return null;
    const f0 = this.a4 * 2 ** ((midiFloat - 69) / 12);
    const pitched = probe(f0, notBefore);
    const broad = this.broadRise && typeof this.reading.broadRise === 'function' ? this.reading.broadRise(time, notBefore) : null;
    // the earlier of the two cues, each only if it is before the believed frame
    const usable = (v) => (v === null || v === undefined || !(v < time) ? null : v);
    const at = earliest(usable(pitched), usable(broad));
    if (at === null) return null;
    return notBefore !== null ? Math.max(at, notBefore) : at;
  }

  // WHERE A SLURRED NOTE BEGAN, when there was no attack to find one by.
  //
  // A note played out of the one before it — a slur, a bow change under one,
  // most of what a flute or a cello does — has no step in loudness at all, so
  // the energy onset has nothing to offer and the note used to keep the time it
  // was first BELIEVED at. MEASURED, `npm run audio:fast -- --gap 0`: a legato
  // scale came back 5-11ms late in the middle and 20-45ms late at the ninth
  // decile, against 0-5ms and 19ms for the same scale articulated.
  //
  // What a slurred boundary has instead is a RAMP. The pitch window is 93ms
  // long and stamped at its middle, so across a boundary the reported pitch
  // slides from the old note to the new one over a frame or two — and the
  // moment it passes half way is the boundary itself, to a few milliseconds
  // rather than to the 23ms the hop can offer. Straight-line interpolation
  // between the last frame that was still the old note and the first that was
  // the new one, and no extrapolation: an answer outside those two frames is
  // not evidence, it is arithmetic on noise, so it is clamped between them.
  slurredAt(from, to, oldPitch) {
    if (!from || !to) return null;
    const span = to.time - from.time;
    if (!(span > 0)) return null;
    const rise = to.midiFloat - from.midiFloat;
    if (!(Math.abs(rise) > 0.05)) return null;
    const half = (oldPitch + to.midiFloat) / 2;
    const share = (half - from.midiFloat) / rise;
    if (!Number.isFinite(share)) return null;
    // …AND THE WINDOW'S OWN BIAS, taken off.
    //
    // The ramp is not a ramp. YIN does not average two pitches, it LOCKS onto
    // one of them, and it switches when the new note fills enough of the window
    // — comfortably more than half of it. So the crossing this interpolation
    // finds is itself late by that surplus, and the surplus is a property of
    // the estimator rather than of the instrument. MEASURED, `npm run
    // audio:fast -- --gap 0` (a true slur: one tone, phase running through the
    // change of pitch), median lag at 2 to 12 notes a second:
    //
    //   no interpolation      33  33  24  29  29  ms
    //   interpolated          22  17  17  19  15  ms
    //   …and this correction   see the table in the handover
    //
    // Bounded hard by the evidence at both ends: never earlier than the last
    // frame that was still the old note, and never before the previous note
    // ended. A correction that has to be clamped is a correction that has run
    // out of evidence, and the clamp is the answer rather than the arithmetic.
    const at = from.time + Math.max(0, Math.min(1, share)) * span;
    const early = at - this.windowSeconds * SLUR_LATE;
    const bounded = Math.max(from.time, early);
    return this.lastEnd !== null ? Math.max(bounded, this.lastEnd) : bounded;
  }

  push(reading) {
    const out = [];
    this.reading = reading;
    // Every rise the analyzer has seen lately, oldest first, trimmed to what
    // could still belong to a note being opened now.
    if (reading.attack) {
      this.rises.push(reading.attack);
      const keep = reading.time - (this.windowSeconds + 0.2);
      while (this.rises.length && this.rises[0].at < keep) this.rises.shift();
    }
    if (this.reattack && reading.energy?.length) this.watchEnergy(reading.energy);
    // The floor follows the take's own level and room (level.js): at or above a
    // normal level it is exactly `rmsFloor`; on a quiet take it is lower, never
    // under the room, and never on a recording that is only room.
    this.levelScale = reading.scale ?? 1;
    const floor = this.adaptive && reading.scale !== undefined
      ? adaptiveFloor(this.rmsFloor, reading)
      : this.rmsFloor;
    const voiced =
      reading.frequency !== null &&
      reading.confidence >= this.confidenceFloor &&
      reading.rms >= floor;

    if (!voiced) {
      this.pending = null;
      this.silentRun++;
      if (this.silentRun >= this.silenceFrames && this.current) {
        const note = this.closeCurrent();
        if (note) out.push(note);
      }
      return out;
    }

    this.silentRun = 0;
    const midiFloat = 69 + 12 * Math.log2(reading.frequency / this.a4);
    const frame = { time: reading.time, midiFloat };
    this.period = 1 / reading.frequency;

    // A dip-and-rise at the same pitch, once the pitch has confirmed it.
    this.reRises = this.reRises.filter((r) => r.found > reading.time - 0.4);
    if (this.current && !this.pending && this.reRises.length) {
      if (this.settleReattack(frame, out)) return out;
    }

    if (!this.current) {
      const stepped = this.attackFor(frame.time);
      this.current = { frames: [frame], attack: earliest(stepped, this.ownRiseFor(midiFloat, frame.time)), base: stepped };
      return out;
    }

    const values = this.current.frames.map((f) => f.midiFloat);
    const center = median(values);
    // The last frame that still belonged to the note being played, kept so a
    // slurred boundary can be interpolated between it and the first frame of
    // the next one. See `slurredAt`.
    const lastOfCurrent = this.current.frames.at(-1);
    if (Math.abs(midiFloat - center) > this.splitThreshold(values)) {
      // agreeing with the candidate, not merely with being far from the centre:
      // a wobble that wanders is not a note, it is a wobble
      if (this.pending && Math.abs(midiFloat - this.pending[0].midiFloat) <= this.splitSemitones) {
        this.pending.push(frame);
        if (this.pending.length >= this.holdFrames) {
          const first = this.pending[0];
          // THE OWN-PITCH RISE FIRST, because it can end the old note sooner. The
          // old note's last frame is as late as the new note's first: the tracker
          // stays on the pitch that is ringing until the new one fills its window,
          // so "the previous note's end" is itself 100ms behind the sound. The
          // note before is therefore allowed to give up the time the new note's
          // own pitch was already rising in, but never so much that it is left
          // shorter than `minDuration` (it would vanish).
          const oldStart = this.current.attack ?? this.current.frames[0].time;
          const own = this.ownRiseFor(median(this.pending.map((f) => f.midiFloat)), first.time, oldStart + this.minDuration);
          const note = this.closeCurrent(own);
          if (note) out.push(note);
          // A SPLIT gets its attack the same way, from the first frame of the
          // new note rather than from the moment the split was confirmed — a
          // split is only believed after `holdFrames` frames, so the note began
          // before the code knew about it. Where a run is slurred there is no
          // rise to find and the frame's own time stands, which is right: those
          // notes have no attack.
          const stepped = this.attackFor(first.time);
          const heard = stepped ?? this.slurredAt(this.splitFrom, first, center);
          this.current = { frames: this.pending, attack: earliest(heard, own), base: heard };
          this.pending = null;
        }
      } else {
        this.pending = [frame];
        // Where the note being played was last itself. The boundary of a slur
        // lies between this and the first frame of the next note, and nowhere
        // else.
        this.splitFrom = lastOfCurrent;
      }
    } else {
      // Came back. A swing that returns is part of this note and its frames go
      // in, or the median leans toward whichever side of the vibrato happened
      // not to trip the threshold. An octave slip is not a swing and is still
      // thrown away — that is what this branch was always for.
      if (this.pending) {
        for (const p of this.pending) {
          if (Math.abs(p.midiFloat - center) < 2) this.current.frames.push(p);
        }
        this.pending = null;
      }
      this.current.frames.push(frame);
    }
    return out;
  }

  // How far a frame must sit from the note's centre before it is even a
  // candidate for a new note.
  //
  // A fixed distance is wrong for a note that is visibly wobbling, and the way
  // it was wrong was not the obvious one. The centre is the median of the note
  // SO FAR, and a note that began halfway up a vibrato swing has not yet seen
  // both sides of it — so its median sits off true centre, by as much as a
  // third of a semitone, until a full period has gone by. At 6 Hz a period is
  // 14 frames and the median settles before it can do any harm. At 4 Hz it is
  // 21, and the opposite swing arrives while the centre is still leaning: the
  // note splits on a wobble that never actually crossed the threshold from
  // where the note really was. One sung note came back as nineteen.
  //
  // So a note's own swing widens its threshold. Measured from the note, so it
  // costs nothing on a steady tone and grows only for a player who vibrates.
  // Capped, because the tolerance must never reach a semitone — a singer with
  // a wide vibrato still sings semitone steps, and a threshold that swallowed
  // one would trade this bug for a worse one.
  //
  // This is a DEFAULT and not a voice-only profile because a voice was never
  // the only instrument affected, only the loudest about it. Measured on the
  // defaults as they stood: a held note with ±50 cent vibrato — ordinary on a
  // cello, and this app was written by a cellist — came back as twenty-four
  // notes, and a two-note semitone step under the same vibrato as ten. Every
  // intonation number the app has ever shown for a vibrated note was computed
  // over fragments of it.
  //
  // 0.4 was chosen by sweep, not by taste. Below 0.35 a semitone step sung
  // with a wide vibrato still fragments; at 0.6 the tolerance grows far enough
  // to swallow that step and report one note where there were two. The whole
  // safe band is 0.35 to 0.5 and this sits in the middle of it.
  splitThreshold(values) {
    if (!this.swingTolerance) return this.splitSemitones;
    const swing = (Math.max(...values) - Math.min(...values)) / 2;
    return this.splitSemitones + Math.min(swing, this.swingTolerance);
  }

  flush() {
    this.pending = null;
    const note = this.closeCurrent();
    return note ? [note] : [];
  }

  closeCurrent(limit = null) {
    if (!this.current) return null;
    const { frames, attack } = this.current;
    this.current = null;
    this.reRises = [];

    // Where the sound started, where there was an attack to find; where it was
    // first believed, where there was not. See attackFor.
    const start = attack ?? frames[0].time;
    // `limit`: the note after it began sooner than this note's last frame, see
    // the split in `push`. Only ever shortens, and never below the start.
    const end = limit !== null && limit < frames.at(-1).time ? Math.max(limit, start) : frames.at(-1).time;
    this.lastEnd = end;
    if (end - start < this.minDuration) return null;

    const centerMidi = median(frames.map((f) => f.midiFloat));
    const midi = Math.round(centerMidi);
    return {
      start,
      end,
      midi,
      name: midiToName(midi),
      cents: (centerMidi - midi) * 100,
    };
  }
}
