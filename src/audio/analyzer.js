import { RingBuffer } from './ring-buffer.js';
import { yin } from './yin.js';
import { detectTwoPitches } from './dual-pitch.js';
import { LevelTracker } from './level.js';
import { SampleHistory, ownPitchRise, broadbandRise } from './own-rise.js';

// Consumes arbitrary-size audio chunks, emits a pitch reading every hopSize
// samples once windowSize samples have accumulated. Pure logic — the same
// path runs on mic input and on synthesized demo audio.
// What counts as the start of a sound: a block this much louder than the block
// before it, and loud enough not to be the room. Both are deliberately blunt —
// this is not trying to name the attack of a note, only to say which
// millisecond it began at, and everything downstream of it can already tell a
// note from a noise.
// …AND THE FLOOR FOLLOWS THE ROOM, rather than being a number.
//
// A fixed floor of 0.01 is right for a cello a foot from the microphone and
// wrong for everything else: a flute across a room, a phone in a case, anything
// recorded quietly has every real attack under it, and one note in six kept the
// late time because of it. MEASURED, `npm run audio:fast`, ninth decile of the
// onset error: 18-28ms with the fixed floor, and the notes that made it up were
// the quiet ones.
//
// So the floor is the quietest thing heard lately, times a margin — with an
// absolute minimum underneath so that silence itself cannot make every hiss an
// attack.
const PAIR_SAME_CENTS = 80;       // two probes name "the same pair" within this
const PAIR_GRACE = 1;             // probes a confirmed pair may miss before it is dropped
const CHANGE_CENTS = 60;          // the two halves of a window this far apart: a note change
const cents =(a, b) => Math.abs(1200 * Math.log2(a / b));
const ATTACK_QUIETEST = 0.0015;   // the floor's own floor
const ATTACK_OVER = 3;            // …and how far over the room a sound must be
const ATTACK_JUMP = 2.2;

export class Analyzer {
  constructor(sampleRate, options = {}) {
    const { windowSize = 4096, hopSize = 1024, dual = false, fastWindow = 2048, yinOptions = {}, pairHold = 2 } = options;
    this.sampleRate = sampleRate;
    this.windowSize = windowSize;
    this.hopSize = hopSize;
    this.dual = dual;
    this.fastWindow = Math.min(fastWindow, windowSize);
    this.yinOptions = yinOptions;
    this.hopIndex = 0;
    this.cachedPair = null;
    this.lastPair = null;
    this.pairRun = 0;
    this.pairMisses = 0;
    this.heldPair = null;
    this.pairHold = pairHold;
    this.ring = new RingBuffer(windowSize);
    // Raw audio kept for a second, so a note that has just been believed can be
    // traced back to where its own pitch began to rise. See own-rise.js.
    this.history = new SampleHistory(Math.ceil(sampleRate * 1.0));
    this.totalSamples = 0;
    this.sinceLastHop = 0;
    // The tail of the energy trace, kept across hops so a rise that straddles
    // the join between two of them is still one rise. See `attackIn`.
    this.wasLoud = 0;
    // The quietest block heard lately — the room, near enough — which is what
    // an attack has to stand out from. It follows quiet down at once and back
    // up very slowly, so a loud passage does not raise it.
    this.roomIs = 1;
    // How loud the take runs and how loud its room is: the segmenter's absolute
    // thresholds follow it (see level.js).
    this.levels = new LevelTracker();
    this.levelState = null;
  }

  push(chunk) {
    const readings = [];
    let offset = 0;
    while (offset < chunk.length) {
      const take = Math.min(this.hopSize - this.sinceLastHop, chunk.length - offset);
      this.ring.write(chunk.subarray(offset, offset + take));
      this.history.write(chunk.subarray(offset, offset + take));
      this.totalSamples += take;
      this.sinceLastHop += take;
      offset += take;

      if (this.sinceLastHop === this.hopSize) {
        this.sinceLastHop = 0;
        if (this.totalSamples >= this.windowSize) {
          readings.push(this.analyze());
        }
      }
    }
    return readings;
  }

  // WHERE THE SOUND STARTED, which is not where the PITCH became certain.
  //
  // A note is opened by the segmenter on the first frame whose pitch it
  // believes, and believing a pitch takes a window: 4096 samples of it, plus
  // however many hops the attack takes to settle. MEASURED, `npm run
  // audio:fast`, scales synthesised with a 4ms attack: every note came back
  // 16-31ms LATE, with a spread of ±20-30ms around that — a quarter of a note
  // at semiquavers-at-180, and exactly what "the highlight is a bit behind"
  // is made of.
  //
  // Energy does not need a window. The attack of a note is a step in loudness
  // and it can be found to a millisecond or two, so each hop is walked in small
  // blocks and the sharpest RISE in it is reported alongside the pitch. The
  // segmenter then opens its note THERE rather than where it happened to become
  // sure — see `attackFor` in notes.js.
  //
  // What this deliberately does NOT do is invent an attack. A slurred note, a
  // bow change under a slur, a note that grows out of the one before it: none
  // of them has a step in loudness, and `rise` comes back null. A note with no
  // attack keeps the time it was heard at, which is the honest answer.
  attackIn(window) {
    const from = Math.max(0, window.length - this.hopSize);
    const BLOCK = Math.max(16, Math.round(this.sampleRate / 700));   // ~1.4ms
    let best = null;
    let before = this.wasLoud;
    // The loudness of every block this hop covered, kept for the segmenter's
    // re-attack rule (see `reattackAt` in notes.js): `at` is the block's START
    // in seconds, the same clock `attack.at` uses.
    const blocks = [];
    this.blocks = blocks;
    for (let at = from; at < window.length; at += BLOCK) {
      const end = Math.min(window.length, at + BLOCK);
      let sum = 0;
      for (let i = at; i < end; i++) sum += window[i] * window[i];
      const loud = Math.sqrt(sum / Math.max(1, end - at));
      // Only WHOLE blocks: a hop is not a multiple of the block, so each hop
      // ends in a stub of a few samples whose loudness ripples with the
      // waveform. It is a dip every hop to anything that reads this.
      if (end - at === BLOCK) blocks.push({ at: (this.totalSamples - (window.length - at)) / this.sampleRate, rms: loud });
      // AGAINST THE BLOCK BEFORE IT, and the FIRST one that jumps.
      //
      // Both halves were got wrong first and each cost the same thing — the
      // note came back late again. Measured against a slowly-adapting floor
      // instead, every block of a loud note beats a quiet floor, so the biggest
      // ratio in the hop is wherever the note is loudest and not where it
      // began: median lag went from 0ms back to 8-27ms. And taking the biggest
      // jump rather than the first takes the peak of the attack rather than its
      // start.
      this.roomIs = loud < this.roomIs ? loud : this.roomIs * 0.999 + loud * 0.001;
      // ATTACK_QUIETEST is a number for a normal level; a take that runs 20 dB down
      // gets it 20 dB down (level.js), or none of its attacks clear it.
      const quietest = ATTACK_QUIETEST * (this.levelState?.scale ?? 1);
      const floor = Math.max(quietest, this.roomIs * ATTACK_OVER);
      if (!best && loud > floor && loud > before * ATTACK_JUMP) {
        best = { rise: loud / Math.max(1e-4, before), at: (this.totalSamples - (window.length - at)) / this.sampleRate };
      }
      before = loud;
    }
    this.wasLoud = before;
    return best;
  }

  // Does the pitch of the first half of the window differ from the second's?
  // Null in either half (silence, noise, a note not yet started) is not
  // evidence of a change — `pairHold` is what deals with those.
  changesWithin(window) {
    const half = Math.min(this.fastWindow, window.length >> 1);
    const a = yin(window.subarray(0, half), this.sampleRate, this.yinOptions);
    const b = yin(window.subarray(window.length - half), this.sampleRate, this.yinOptions);
    if (a.frequency === null || b.frequency === null) return false;
    return cents(a.frequency, b.frequency) > CHANGE_CENTS;
  }

  // Every reading carries `ownRise(frequency, notBefore)`: where, in seconds, the
  // energy at that pitch began to rise, looking back from the moment this
  // reading was made. Lazy and not enumerable: it costs nothing unless a note
  // is being opened, and a reading still serialises as plain data.
  analyze() {
    const reading = this.measure();
    this.levelState = this.levels.push(reading.rms, reading.time);
    reading.level = this.levelState.level;
    reading.noise = this.levelState.noise;
    reading.scale = this.levelState.scale;
    reading.present = this.levelState.present;
    const now = this.totalSamples;
    const sr = this.sampleRate;
    const history = this.history;
    const windowSeconds = this.windowSize / sr;
    Object.defineProperty(reading, 'ownRise', {
      value: (frequency, notBefore = null) => {
        const at = ownPitchRise(history, sr, frequency, now, notBefore === null ? null : Math.round(notBefore * sr));
        return at === null ? null : at / sr;
      },
      enumerable: false,
    });
    // The pitch-free twin: where the broadband energy began to rise towards the
    // believed time `stamp` (seconds). See broadbandRise in own-rise.js.
    Object.defineProperty(reading, 'broadRise', {
      value: (stamp, notBefore = null) => {
        const at = broadbandRise(history, sr, Math.round(stamp * sr), notBefore === null ? null : Math.round(notBefore * sr), { windowSeconds });
        return at === null ? null : at / sr;
      },
      enumerable: false,
    });
    return reading;
  }

  measure() {
    const window = this.ring.latest(this.windowSize);
    const attack = this.attackIn(window);
    const energy = this.blocks;
    let sumSq = 0;
    for (let i = 0; i < window.length; i++) sumSq += window[i] * window[i];
    const rms = Math.sqrt(sumSq / window.length);
    // WHEN THIS READING IS OF, which is the middle of the window and not the
    // end of it.
    //
    // `totalSamples` is every sample fed in so far, so stamping a reading with
    // it says "this pitch was true at the instant the window closed" — and the
    // window is 4096 samples, 85 ms at 48 kHz. The pitch the window reports is
    // an average over all of it, so the honest instant is its middle, and
    // stamping the end put every note's onset about 40 ms late. Everything
    // downstream inherits that: where a mark sits on the page, when the light
    // comes on, which side of the beat a note is called. It is half a
    // semiquaver at 120, which is what "I need the playing to sync perfectly
    // with the score" is made of at speed.
    //
    // Durations do not move — start and end shift together — so nothing about
    // how long a note was called changes.
    const time = (this.totalSamples - this.windowSize / 2) / this.sampleRate;

    if (this.dual) {
      // Double stops need the full window (a third's common fundamental has
      // a very long period); fast runs need a short one (a long window
      // smears across note boundaries). So: probe for a pair on the full
      // window every other hop, and when no second string is sounding,
      // track the primary from the freshest short sub-window instead.
      if (this.hopIndex++ % 2 === 0) {
        this.cachedPair = detectTwoPitches(window, this.sampleRate, this.yinOptions);
        // A SECOND VOICE HAS TO HOLD before it replaces the single reading.
        // The window is half note and half silence for the hop or two at each
        // end of a note, and a half-gone note is a different spectrum — one
        // probe in a row that finds a "pair" there (60 then 72/79 for two
        // hops) turned the end of a note into a second note and, worse, moved
        // the PRIMARY an octave up. A real double stop is still there on the
        // next probe, in the same two places.
        //
        // AND THE WINDOW HAS TO BE ONE NOTE. Between two notes the window
        // holds both, a spectrum that happens to sit on a 2:3 pair often
        // enough (a weak-fundamental A4 into B-flat4 read 81/88 for four
        // hops running, which persistence alone cannot rule out because the
        // window takes eight hops to clear). A double stop is the same in
        // both halves of the window; a note change is not.
        if (this.cachedPair?.secondary && this.changesWithin(window)) {
          this.cachedPair = { primary: this.cachedPair.primary, secondary: null };
        }
        const p = this.cachedPair;
        const last = this.lastPair;
        const same = p?.secondary && last?.secondary &&
          cents(p.primary.frequency, last.primary.frequency) < PAIR_SAME_CENTS &&
          cents(p.secondary.frequency, last.secondary.frequency) < PAIR_SAME_CENTS;
        if (p?.secondary) {
          this.pairRun = same ? this.pairRun + 1 : 1;
          this.lastPair = p;
          this.pairMisses = 0;
          this.heldPair = this.pairRun >= this.pairHold ? p : null;
        } else if (this.heldPair && this.pairMisses < PAIR_GRACE) {
          // a confirmed pair survives ONE probe that lost it (the probe finds
          // a double stop on some windows and not the next at a note's edge)
          this.pairMisses++;
        } else {
          this.pairRun = 0;
          this.lastPair = p;
          this.heldPair = null;
        }
      }
      const pair = this.heldPair;
      if (pair?.secondary) {
        return {
          frequency: pair.primary.frequency,
          confidence: pair.primary.confidence,
          rms,
          time,
          attack,
          energy,
          secondary: pair.secondary,
        };
      }
      const fast = yin(window.subarray(this.windowSize - this.fastWindow), this.sampleRate, this.yinOptions);
      // …AND A READING OF THE NEWEST fastWindow IS OF THE MIDDLE OF THAT, not
      // of the middle of the full window it was cut from. `time` above is the
      // centre of all windowSize samples; the fast pitch is an average over only
      // the newest fastWindow of them, so it describes an instant
      // (windowSize - fastWindow) / 2 samples LATER — 23ms at 4096/2048 and
      // 44.1kHz. Stamped at the full window's centre every fast reading was
      // that much early, and `attackFor` (which refuses a rise "in the future")
      // then rejected the note's real attack, since the rise is newer than the
      // early stamp, and fell back to the previous note's leftovers clamped to
      // its end. Dual mode only: the non-dual path and the pair reading above
      // use the whole window and are stamped at its middle, which is right.
      const fastTime = (this.totalSamples - this.fastWindow / 2) / this.sampleRate;
      return {
        frequency: fast.frequency, confidence: fast.confidence, rms, time: fastTime, attack, energy, secondary: null,
      };
    }
    const { frequency, confidence } = yin(window, this.sampleRate, this.yinOptions);
    return { frequency, confidence, rms, time, attack, energy, secondary: null };
  }
}
