// A clarinet's, trumpet's, sax's or horn's own part: the page prints one pitch and the microphone hears another (wave 9 transpose,
// src/analysis/transposition.js). The pairing, the names, the cents and who is never asked. A MusicXML file's own <transpose>: tests/notation-transpose.test.js.
import { afterEach, describe, it, expect } from 'vitest';
import { transposeFor, tunerTransposition, scanPairingFor, setReadAtConcert, partUndone, STRICT } from '../src/analysis/transposition.js';
import { pairingOptions } from '../src/analysis/aligner-option.js';
import { setInstrument } from '../src/analysis/instruments.js';
import { matchTake } from '../src/analysis/scan-match.js';
import { pairNotes } from '../src/ui/scan-view.js';
import { syncTake } from '../src/analysis/scan-sync.js';
import { scanClicks } from '../src/analysis/scan-clicks.js';
import { scanVerdicts, sayVerdict } from '../src/analysis/note-verdict.js';
import { pitchOf } from '../src/analysis/scan-notes.js';
import { NO_KEY } from '../src/analysis/scan-key.js';
import { clearPageVerdicts, publishPageVerdicts, shownName, writtenName } from '../src/ui/page-verdicts.js';
import { partLine, scanShortLines } from '../src/ui/scan-summary.js';

const rng = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
function line(n, seed) {
  const r = rng(seed); const out = []; let at = 4;
  for (let i = 0; i < n; i++) { at += (r() < 0.5 ? -1 : 1) * (r() < 0.6 ? 1 : r() < 0.7 ? 2 : 4); at = Math.max(-3, Math.min(11, at)); out.push(at); }
  return out;
}
const sound = (step, clef = 'treble') => pitchOf(step, clef, NO_KEY).midi;
const page = (steps, clef = 'treble') => steps.map((step, i) => {
  const staff = Math.floor(i / 20);
  return { page: 0, staff, x: (i % 20) / 20, y: 0.05 * staff, space: 0.005, step, clef, key: null, midi: sound(step, clef), matchMidi: sound(step, clef) };
});
const play = (midis, cents = 0) => midis.map((midi, i) => ({ midi, start: 1 + i * 0.5, end: 1 + i * 0.5 + 0.48, cents, name: `n${midi}` }));
const PIECE = line(120, 5); const OTHER = line(120, 4242);
const written = PIECE.map((s) => sound(s));
const asked = (who) => ({ ...pairingOptions('path+scraps'), transpose: transposeFor(who) });
const store = (o = {}) => ({ getItem: (k) => o[k] ?? null, setItem: (k, v) => { o[k] = String(v); }, removeItem: (k) => { delete o[k]; } });

afterEach(() => { clearPageVerdicts(); setInstrument('strings'); });

describe('who is asked', () => {
  it('strings, voice and keys with nothing set: nobody; winds and brass: the common four, by a wider margin; a set instrument: that one', () => {
    for (const family of ['strings', 'voice', 'keys', null]) expect(transposeFor({ family })).toBe(null);
    const winds = transposeFor({ family: 'winds' });
    expect(winds.set).toBe(null);
    expect(winds.common.map((p) => p.name)).toEqual(['B flat', 'A', 'F', 'E flat']);
    expect(winds.strict).toEqual({ ...STRICT });
    const alto = transposeFor({ family: 'winds', set: 9 });
    expect(alto.set).toEqual({ id: 'eflat', name: 'E flat', by: [9, 21, -3] });
    expect([alto.common.map((p) => p.id), alto.strict]).toEqual([['bflat', 'a', 'f'], { ...STRICT }]);
    expect(transposeFor({ family: 'strings', set: 9 }).common).toBe(null);
  });

  it("the tuner's own setting is read, and a broken or foreign one is none", () => {
    expect(tunerTransposition(store({ tunerSettings: '["2","equal","0"]' }))).toBe(2);
    for (const bad of ['["0","equal","0"]', '["5"]', 'x{', 'null']) expect(tunerTransposition(store({ tunerSettings: bad }))).toBe(0);
    expect(tunerTransposition({ getItem() { throw new Error('no storage'); } })).toBe(0);
  });
});

describe('the pairing of a transposed part', () => {
  it('B flat, A, F and E flat parts are placed with the instrument set and with the family alone, each sound on its own head', () => {
    for (const [by, name] of [[2, 'B flat'], [14, 'B flat'], [3, 'A'], [7, 'F'], [9, 'E flat'], [21, 'E flat']]) {
      const take = play(written.map((m) => m - by));
      expect(pairNotes(page(PIECE), take, pairingOptions('path+scraps')).placed).toBe(false);
      for (const who of [{ family: 'winds', set: { 14: 2, 21: 9 }[by] ?? by }, { family: 'winds' }]) {
        const found = pairNotes(page(PIECE), take, asked(who));
        expect([by, found.placed, found.octaveShift, found.part?.name]).toEqual([by, true, by, name]);
        expect(found.marks.every((m) => m.headIndex === m.index && m.verdict === 'match' && m.note === take[m.index])).toBe(true);
      }
    }
  });

  it('at concert pitch nothing changes: the same answer as without it, and no part is named', () => {
    const take = play(written);
    const plain = pairNotes(page(PIECE), take, pairingOptions('path+scraps'));
    for (const who of [{ family: 'brass' }, { family: 'winds', set: 2 }, { family: 'winds', set: 7 }]) expect(pairNotes(page(PIECE), take, asked(who))).toEqual(plain);
    const low = play(written.map((m) => m - 12));
    expect(pairNotes(page(PIECE), low, asked({ family: 'brass' }))).toEqual(pairNotes(page(PIECE), low, pairingOptions('path+scraps')));
  });

  it('refuses a take moved by an interval no offered instrument has, and another piece at every one that is', () => {
    for (const by of [1, 4, 5, 6, 8, 10, 11, -1, -2, -4, -6, -7, -8]) {
      for (const who of [{ family: 'winds' }, { family: 'winds', set: 2 }]) expect([by, pairNotes(page(PIECE), play(written.map((m) => m - by)), asked(who)).placed]).toEqual([by, false]);
    }
    for (const by of [0, 2, 3, 7, 9]) for (const who of [{ family: 'brass' }, { family: 'winds', set: 9 }]) {
      expect(pairNotes(page(PIECE), play(OTHER.map((s) => sound(s) - by)), asked(who)).placed).toBe(false);
    }
  });

  it('a doubler: another instrument of the family is still found with one set, and a family that has none of them is not asked', () => {
    for (const [by, name] of [[7, 'F'], [9, 'E flat'], [3, 'A']]) {
      const found = pairNotes(page(PIECE), play(written.map((m) => m - by)), asked({ family: 'winds', set: 2 }));
      expect([by, found.placed, found.octaveShift, found.part?.name]).toEqual([by, true, by, name]);
    }
    expect(pairNotes(page(PIECE), play(written.map((m) => m - 7)), asked({ family: 'strings', set: 2 })).placed).toBe(false);
  });

  it('an octave of an instrument that has none there is not offered: no A clarinet sounds an octave lower still', () => {
    for (const by of [15, 27, -9, 19]) {
      for (const who of [{ family: 'winds' }, { family: 'winds', set: 3 }]) expect([by, pairNotes(page(PIECE), play(written.map((m) => m - by)), asked(who)).placed]).toEqual([by, false]);
    }
  });

  it('a horn in F on a bass-clef page is an F part, not a page in tenor clef', () => {
    for (const by of [7, -5]) {
      const found = pairNotes(page(PIECE, 'bass'), play(PIECE.map((s) => sound(s, 'bass') - by)), asked({ family: 'brass', set: 7 }));
      expect([found.placed, found.octaveShift, found.marks.every((m) => m.verdict === 'match')]).toEqual([true, by, true]);
    }
  });

  it('music that is its own reverse is believed outright at the printed pitch only, never at a moved one', () => {
    const up = Array.from({ length: 15 }, (_, i) => i - 3); const scale = [...up, ...up.slice(0, -1).reverse()]; const midis = scale.map((s) => sound(s));
    const plain = pairNotes(page(scale), play(midis), pairingOptions('path+scraps'));
    expect(plain.placed).toBe(true);
    expect(pairNotes(page(scale), play(midis), asked({ family: 'winds', set: 2 }))).toEqual(plain);
    for (const by of [2, 14]) for (const who of [{ family: 'winds' }, { family: 'winds', set: 2 }]) expect([by, pairNotes(page(scale), play(midis.map((m) => m - by)), asked(who)).placed]).toEqual([by, false]);
  });

  it('a part nobody set has to win by the wider margin', () => {
    // a few notes: enough to be believed where the player said what they play, not where the app is guessing
    const few = play(written.slice(30, 46).map((m) => m - 2));
    expect(matchTake(page(PIECE), few, asked({ family: 'winds', set: 2 })).accepted).toBe(true);
    expect(matchTake(page(PIECE), few, asked({ family: 'winds' })).accepted).toBe(false);
  });

  it('a bass or a guitar, an octave below the page, is found by the octaves there always were, with the right cents', () => {
    const heads = page(PIECE, 'bass'); const take = play(PIECE.map((s) => sound(s, 'bass') - 12), 9)
      .map((n, i) => ({ ...n, start: 1 + i * 2, end: 1 + i * 2 + 1.95 })); // long: a low note needs its time to be read to the cent
    const pairing = pairNotes(heads, take, pairingOptions('path+scraps'));
    expect([pairing.placed, pairing.octaveShift, pairing.part]).toEqual([true, 12, undefined]);
    const v = verdictsOf(heads, take, pairing, 'strings');
    expect([v.get(20).kind, Math.round(v.get(20).cents)]).toEqual(['sharp', 9]);
  });
});

const hz = (m, c = 0) => 440 * 2 ** ((m - 69 + c / 100) / 12);
const readingsFor = (notes) => notes.flatMap((n) => Array.from({ length: Math.round((n.end - n.start) * 100) + 1 }, (_, i) => ({ time: n.start + i / 100, frequency: hz(n.midi, n.cents), confidence: 0.95, rms: 0.1 })));
function verdictsOf(heads, take, pairing, family) {
  const bridge = syncTake({ heads, played: take, pairing }); const clicks = scanClicks({ heads, bridge, pairing });
  return scanVerdicts({ heads, marks: pairing.marks, clicks, played: take, readings: readingsFor(take), family, octaveShift: pairing.octaveShift });
}

describe('what the page says of it', () => {
  it('cents are of the sounding pitch, names are the written ones, and a wrong note is named as the page would print it', () => {
    const heads = page(PIECE); const take = play(written.map((m) => m - 2), 12);
    take[20] = { ...take[20], midi: take[20].midi + 5 };
    const pairing = pairNotes(heads, take, asked({ family: 'winds', set: 2 }));
    const v = verdictsOf(heads, take, pairing, 'winds');
    expect([v.get(40).kind, Math.round(v.get(40).cents), v.get(40).printed]).toEqual(['sharp', 12, writtenName(written[40])]);
    expect(v.get(40).played).toBe(v.get(40).printed);
    expect(sayVerdict(v.get(20))).toBe(`${writtenName(written[20])} · played ${writtenName(written[20] + 5)}`);
  });

  it('low brass is judged by the pitch that sounds: a written note above the gate that sounds below it stays grey', () => {
    const heads = page(PIECE); const take = play(written.map((m) => m - 14));
    const pairing = pairNotes(heads, take, asked({ family: 'brass', set: 2 }));
    const v = verdictsOf(heads, take, pairing, 'brass');
    const low = [...v].filter(([i]) => take[i].midi < 48 && written[i] >= 48);
    expect(low.length).toBeGreaterThan(0);
    expect(low.every(([, x]) => x.kind === 'grey' && x.why === 'low brass cannot be read to the cent')).toBe(true);
  });

  it('a part read as moved is as low as it SOUNDS: the same sounds on a page printed as they sound get the same verdicts', () => {
    const steps = PIECE.map((s) => s - 1); const low = steps.map((s) => sound(s)); // printed from G3 or higher, sounding below a violin
    const down = Math.min(...low) - 56; const heads = page(steps).map((h) => ({ ...h, midi: h.midi - down, matchMidi: h.matchMidi - down }));
    const take = low.map((m, i) => ({ midi: m - down - 2, cents: 8, start: 1 + i * 0.25, end: 1 + i * 0.25 + 0.2 }));
    const own = pairNotes(heads, take, asked({ family: 'strings', set: 2 }));
    expect([own.placed, own.octaveShift]).toEqual([true, 2]);
    const asSounds = heads.map((h) => ({ ...h, midi: h.midi - 2, matchMidi: h.matchMidi - 2 }));
    const kinds = (hs, p) => [...verdictsOf(hs, take, p, 'strings').values()].map((v) => v.kind);
    expect(kinds(heads, own)).toEqual(kinds(asSounds, pairNotes(asSounds, take, pairingOptions('path+scraps'))));
  });

  it('the review beside the page uses its names while it is there, and its own after', () => {
    const note = { midi: 60, name: 'C4', start: 1, end: 2 };
    const verdict = { kind: 'good', sound: note };
    expect([shownName(note), writtenName(60)]).toEqual(['C4', 'C4']);
    publishPageVerdicts([verdict], { written: 2 });
    expect([shownName(note), writtenName(60)]).toEqual(['D4', 'D4']);
    clearPageVerdicts();
    expect([shownName(note), writtenName(60)]).toEqual(['C4', 'C4']);
  });

  it('says which part it was read as, in one plain line, and no octave', () => {
    expect(partLine({ id: 'bflat', name: 'B flat' })).toBe('Read as a part in B flat.');
    expect(scanShortLines({ played: 3 }).join(' ')).toBe('3 notes placed on the page.');
  });
});

describe('the undo', () => {
  it('one answer for the review and the reader; undone for one score only, and undone again', () => {
    setInstrument('winds');
    const kept = store({ 'scan-transpose': 'on' });
    expect(scanPairingFor(7, kept).transpose.common).toHaveLength(4);
    setReadAtConcert(7, true, kept);
    expect(scanPairingFor(7, kept)).toEqual(pairingOptions());
    expect(scanPairingFor(8, kept).transpose).toBeTruthy();
    expect([partUndone(7, kept), partUndone(8, kept)]).toEqual([true, false]);
    setInstrument('strings');
    expect(partUndone(7, kept)).toBe(false); // nothing to take back: no line, no button
    setInstrument('winds');
    setReadAtConcert(7, false, kept);
    expect(scanPairingFor(7, kept).transpose).toBeTruthy();
    expect(scanPairingFor(7, store({ 'scan-transpose': 'off' }))).toEqual(pairingOptions());
    setInstrument('strings');
    expect(scanPairingFor(7, kept)).toEqual(pairingOptions());
  });
});
