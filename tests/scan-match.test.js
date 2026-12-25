import { describe, it, expect } from 'vitest';
import { matchTake, MATCH, ownLength, keepScraps } from '../src/analysis/scan-match.js';
import { pairNotes } from '../src/ui/scan-view.js';
import { syncTake, clickTimesOfPasses } from '../src/analysis/scan-sync.js';
import { loadPairing, savePairing } from '../src/analysis/aligner-option.js';
import { pitchOf } from '../src/analysis/scan-notes.js';
import { NO_KEY } from '../src/analysis/scan-key.js';

const rng = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
// a line of steps on a stave, moving the way written music does
function line(n, seed) {
  const r = rng(seed); const out = []; let at = 2;
  for (let i = 0; i < n; i++) {
    at += (r() < 0.5 ? -1 : 1) * (r() < 0.6 ? 1 : r() < 0.7 ? 2 : 4);
    at = Math.max(-5, Math.min(13, at));
    out.push(at);
  }
  return out;
}
const sound = (step, clef = 'bass') => pitchOf(step, clef, NO_KEY).midi;
const page = (steps, clef = () => 'bass') => steps.map((step, i) => {
  const staff = Math.floor(i / 20);
  return { page: 0, staff, x: (i % 20) / 20, y: 0.05 * staff, space: 0.005, step, clef: clef(staff), key: null, midi: sound(step, clef(staff)), matchMidi: sound(step, clef(staff)) };
});
const play = (midis, from = 0) => midis.map((midi, i) => ({ midi, start: from + i * 0.25, end: from + i * 0.25 + 0.2, cents: 0 }));

const A = line(60, 5); const B = line(60, 99); const OTHER = line(120, 4242);
const PIECE = [...A, ...B];

// what a photograph does to a page: two heads in five misread by a step or two, and circles that are not notes
function misread(heads, seed) {
  const r = rng(seed); const out = [];
  for (const h of heads) {
    if (r() < 0.1) out.push({ ...h, x: h.x + 0.02, step: h.step + 5, midi: sound(h.step + 5), matchMidi: sound(h.step + 5) });
    if (r() < 0.42) { const m = h.midi + (r() < 0.5 ? -2 : 3); out.push({ ...h, midi: m, matchMidi: m }); } else out.push(h);
  }
  return out;
}

describe('the refusal (scan-match)', () => {
  it('takes a right take on a badly read page that the agreement floor refuses', () => {
    const heads = misread(page(PIECE), 3);
    const r = rng(17);
    // a real segmenter: some notes come back in two pieces, some sounds are nothing that is printed
    const played = play(PIECE.flatMap((s) => (r() < 0.2 ? [sound(s), sound(s)] : r() < 0.15 ? [sound(s) + 4, sound(s)] : [sound(s)])));
    expect(pairNotes(heads, played).placed).toBe(false);
    const found = pairNotes(heads, played, { match: 'path' });
    expect(found.placed).toBe(true);
  });

  it('refuses another piece in the same key and range, whole or in part, and the same notes in another order', () => {
    const heads = page(PIECE);
    const other = OTHER.map((s) => sound(s));
    for (const wrong of [other, other.slice(20, 60), PIECE.map((s) => sound(s) + 1), PIECE.slice().sort((a, b) => a - b).map((s) => sound(s))]) {
      expect(pairNotes(heads, play(wrong), { match: 'path' }).placed).toBe(false);
    }
  });

  it('refuses the phrases of the music in a scrambled order', () => {
    const long = line(256, 31); const take = long.map((s) => sound(s));
    expect(matchTake(page(long), play(take)).accepted).toBe(true);
    const blocks = Array.from({ length: 16 }, (_, b) => take.slice(b * 16, b * 16 + 16));
    const scrambled = [11, 4, 15, 0, 7, 13, 2, 9, 5, 14, 1, 10, 6, 12, 3, 8].flatMap((b) => blocks[b]);
    const m = matchTake(page(long), play(scrambled));
    expect(m.accepted).toBe(false);
  });

  it('is about the music and not about the length: forty clean notes are enough, four are not', () => {
    const heads = page(PIECE);
    expect(matchTake(heads, play(PIECE.slice(30, 70).map((s) => sound(s)))).accepted).toBe(true);
    expect(matchTake(heads, play(PIECE.slice(30, 34).map((s) => sound(s)))).accepted).toBe(false);
  });

  it('takes a scale that is its own reverse, and refuses the scale of another key', () => {
    const up = Array.from({ length: 15 }, (_, i) => i - 3);
    const scale = [...up, ...up.slice(0, -1).reverse()];
    const take = scale.map((s) => sound(s));
    expect(pairNotes(page(scale), play(take), { match: 'path' }).placed).toBe(true);
    for (const by of [-1, 1, 6]) expect(pairNotes(page(scale), play(take.map((m) => m + by)), { match: 'path' }).placed).toBe(false);
  });

  it('reads a stave in the clef the sound says, and withholds the verdict there', () => {
    const heads = page(PIECE, (staff) => (staff === 2 ? 'treble' : 'bass'));
    const found = pairNotes(heads, play(PIECE.map((s) => sound(s))), { match: 'path' });
    expect(found.placed).toBe(true);
    const there = found.marks.filter((m) => m.staff === 2);
    expect(there.length).toBeGreaterThan(15);
    expect(there.every((m) => m.verdict === 'unpriced' && m.matchVerdict === 'match')).toBe(true);
    const midis = found.passes[0].midis;
    expect(midis[45 - found.passes[0].from]).toBe(sound(PIECE[45]));
  });

  it('refuses the same music in another key, though another clef would explain all of it', () => {
    const fifthUp = PIECE.map((s) => sound(s, 'tenor'));
    const m = matchTake(page(PIECE), play(fifthUp), { keyTest: false });
    expect(m.bits).toBeGreaterThan(m.need);
    expect(m.otherClef).toBeGreaterThan(0.9);
    expect(m.accepted).toBe(false);
  });

  it('refuses a take in another key by the page as read, where no clef is printed to overrule', () => {
    // the clef cut taken off: the key alone has to say it
    for (const by of [7, 9, -4, 8 + 12]) {
      const moved = play(PIECE.map((s) => sound(s) + by));
      const m = matchTake(page(PIECE), moved, { otherClef: 1 });
      expect(m.accepted).toBe(false);
      expect(m.key).toBe(-by);
    }
    const moved = play(PIECE.map((s) => sound(s) + 9));
    expect(matchTake(page(PIECE), moved, { otherClef: 1, keyTest: false }).accepted).toBe(true);
    expect(matchTake(page(PIECE), play(PIECE.map((s) => sound(s))), { otherClef: 1 }).accepted).toBe(true);
    // a fifth up read in tenor clef is a fifth up in the key, not in semitones: that one is the clef cut's (above)
  });

  it('finds a take played an octave from the page and says so', () => {
    const found = pairNotes(page(PIECE), play(PIECE.map((s) => sound(s) + 12)), { match: 'path' });
    expect(found.placed).toBe(true);
    expect(found.octaveShift).toBe(-12);
    expect(found.marks.every((m) => m.note.midi === sound(m.step) + 12)).toBe(true);
  });
});

describe('a section played twice (scan-match)', () => {
  const heads = page(PIECE);
  const midis = (steps) => steps.map((s) => sound(s));
  const played = play([...midis(A), ...midis(A), ...midis(B), ...midis(B)]); // |: A :|: B :|

  it('gives a head played twice both of its times', () => {
    const pairing = pairNotes(heads, played, { match: 'path' });
    expect(pairing.passes.map((p) => [p.from, p.to])).toEqual([[0, 59], [0, 119], [60, 119]]);
    const bridge = syncTake({ heads, played, pairing });
    expect(bridge.timesOf(10).map((t) => t.start)).toEqual([10 * 0.25, 70 * 0.25]);
    expect(bridge.timesOf(100).map((t) => t.start)).toEqual([160 * 0.25, 220 * 0.25]);
    const clicks = clickTimesOfPasses({ bridge, heads, pairing });
    expect(clicks[10].times.map((t) => t.start)).toEqual([10 * 0.25, 70 * 0.25]);
    expect(clicks[10]).toMatchObject({ start: 10 * 0.25, estimated: false });
  });

  it('places an unheard note in each time through', () => {
    const gone = played.filter((n, i) => i !== 10 && i !== 70);
    const pairing = pairNotes(heads, gone, { match: 'path' });
    const clicks = clickTimesOfPasses({ bridge: syncTake({ heads, played: gone, pairing }), heads, pairing });
    expect(clicks[10].times).toHaveLength(2);
    expect(clicks[10].times[0].start).toBeCloseTo(2.5, 1);
    expect(clicks[10].times[1].start).toBeCloseTo(17.5, 1);
  });

  it('changes nothing where nothing is played twice', () => {
    const once = play(midis(PIECE));
    expect(pairNotes(heads, once, { match: 'path' })).toEqual(pairNotes(heads, once, { match: 'path', repeats: false }));
  });

  it('follows a da capo, and a bar gone over again in the middle', () => {
    const dc = pairNotes(heads, play([...midis(PIECE), ...midis(A)]), { match: 'path' });
    expect(dc.passes.map((p) => [p.from, p.to])).toEqual([[0, 119], [0, 59]]);
    const again = pairNotes(heads, play([...midis(PIECE.slice(0, 50)), ...midis(PIECE.slice(20))]), { match: 'path' });
    expect(again.passes.map((p) => [p.from, p.to])).toEqual([[0, 49], [20, 119]]);
  });
});

describe('a phrase practised over and over (scan-match)', () => {
  const heads = page(PIECE);
  const loop = (from, len, times) => {
    const phrase = PIECE.slice(from, from + len).map((s) => sound(s));
    return play(Array.from({ length: times }, () => phrase).flat());
  };

  it('places a phrase of twelve notes played four times, each time through on its own heads', () => {
    const played = loop(30, 12, 4);
    expect(matchTake(heads, played, { back: null }).accepted).toBe(false); // a jump anywhere costs more than a pass earns
    const pairing = pairNotes(heads, played, { match: 'path' });
    expect(pairing.placed).toBe(true);
    expect(pairing.passes.map((p) => [p.from, p.to])).toEqual([[30, 41], [30, 41], [30, 41], [30, 41]]);
    expect(pairing.marks.every((m) => m.headIndex === 30 + (m.index % 12))).toBe(true);
  });

  it('does not let the loop be its own rival', () => {
    const played = loop(30, 16, 3);
    const apart = matchTake(heads, played); const together = matchTake(heads, played, { apart: false });
    expect(apart.rival).toBeLessThan(together.rival - 10);
    expect(apart.accepted).toBe(true);
  });

  it('places a few notes played again as notes played again, not as a pass of their own', () => {
    const wobble = play([...PIECE.slice(0, 50), ...PIECE.slice(46)].map((s) => sound(s)));
    expect(pairNotes(heads, wobble, { match: 'path' }).passes.map((p) => [p.from, p.to])).toEqual([[0, 119]]);
    expect(pairNotes(heads, wobble, { match: 'path', backPlaced: true }).passes).toHaveLength(2);
  });

  it('refuses the same loop on a page of other music', () => {
    for (const [from, len, times] of [[30, 12, 4], [70, 16, 3], [10, 8, 6]]) {
      expect(pairNotes(page(OTHER), loop(from, len, times), { match: 'path' }).placed).toBe(false);
    }
  });
});

describe('a practice loop, or a short take: one pass is judged (scan-match onePass)', () => {
  const heads = page(PIECE);
  // twelve notes four times through, three notes in ten heard as something else, a different three each time
  const noisy = (page_, from, len, times, seed = 11) => {
    const r = rng(seed); const phrase = PIECE.slice(from, from + len).map((s) => sound(s));
    return play(Array.from({ length: times }, () => phrase.map((m) => (r() < 0.3 ? m + (r() < 0.5 ? 3 : -2) : m))).flat());
  };

  it('finds a loop the whole-take refusal turns away, only when asked, and places it on the heads of its phrase', () => {
    const played = noisy(heads, 30, 12, 4);
    expect(matchTake(heads, played).accepted).toBe(false);
    const found = matchTake(heads, played, { loops: true });
    expect(found.accepted).toBe(true);
    expect(found.bits - found.own).toBeGreaterThanOrEqual(8);
    expect(found.bits - found.elsewhere).toBeGreaterThanOrEqual(6);
    const pairing = pairNotes(heads, played, { match: 'path+loops' });
    expect(pairing.placed).toBe(true);
    expect(pairing.marks.every((m) => m.headIndex >= 28 && m.headIndex <= 48)).toBe(true);
    expect(pairNotes(heads, played, { match: 'path' }).placed).toBe(false);
  });

  it('still refuses the same loop on a page of other music, and a loop moved by a semitone', () => {
    const played = noisy(heads, 30, 12, 4);
    expect(matchTake(page(OTHER), played, { loops: true }).accepted).toBe(false);
    expect(matchTake(heads, played.map((n) => ({ ...n, midi: n.midi + 1 })), { loops: true }).accepted).toBe(false);
  });

  it('changes nothing for a take the whole-take refusal already accepts', () => {
    const played = play(PIECE.map((s) => sound(s)));
    expect(matchTake(heads, played, { loops: true })).toEqual(matchTake(heads, played));
  });

  it('is a choice the stored value can hold, and the default pairing is still known', () => {
    const kept = {}; const storage = { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v; } };
    expect(savePairing('path+loops', storage)).toBe('path+loops');
    expect(loadPairing(storage)).toBe('path+loops');
  });
});

describe('the choice', () => {
  it('is off by default, and off means the old route exactly', () => {
    const heads = page(PIECE); const played = play(PIECE.slice(0, 50).map((s) => sound(s)));
    expect(pairNotes(heads, played, { match: 'old' })).toEqual(pairNotes(heads, played));
    expect(pairNotes(heads, played).passes).toBeUndefined();
    // a scanned page that never chose is paired by the path with scraps (wave 4 tempo flip; wave 3: the path); a stored 'old' stays 'old'
    expect(loadPairing({ getItem: () => null })).toBe('path+scraps+named');
    expect(loadPairing({ getItem: () => 'nonsense' })).toBe('path+scraps+named');
    expect(loadPairing({ getItem: () => { throw new Error('no'); } })).toBe('path+scraps+named');
    expect(loadPairing({ getItem: () => 'old' })).toBe('old');
    const kept = {}; const store = { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v; } };
    expect(savePairing('old', store)).toBe('old');
    expect(loadPairing(store)).toBe('old');
    expect(savePairing('path', store)).toBe('path');
    expect(loadPairing(store)).toBe('path');
    expect(savePairing('path+scraps', store)).toBe('path+scraps');
    expect(loadPairing(store)).toBe('path+scraps');
  });

  it('keeps the old answer where the path has nothing to ask', () => {
    const blind = page(PIECE).map(({ midi, matchMidi, step, ...h }) => ({ ...h, step: null, midi: null, matchMidi: null }));
    const played = play(PIECE.map((s) => sound(s)));
    expect(pairNotes(blind, played, { match: 'path' })).toEqual(pairNotes(blind, played));
  });
});

describe('a slow take hears more scraps (scan-match, option fragment)', () => {
  // each printed note played as one long sound and `scraps` short sounds after it at pitches the music does not have
  // there (a bow change, a ringing string, the change of note): at half speed a note carries twice the scraps
  function slow(steps, { note, scraps, seed }) {
    const r = rng(seed); const out = []; let t = 0;
    for (const s of steps) {
      out.push({ midi: sound(s), start: t, end: t + note * 0.8, cents: 0 }); t += note * 0.8;
      const k = Math.floor(scraps) + (r() < scraps % 1 ? 1 : 0);
      for (let j = 0; j < k; j++) {
        const len = 0.04 + 0.04 * r();
        out.push({ midi: sound(s) + [-19, -14, 9, 13, 17, 24, -7, 6][Math.floor(r() * 8)], start: t, end: t + len, cents: 0 });
        t += len;
      }
      t = Math.max(t, out.at(-1).end) + 0.01;
    }
    return out;
  }
  const marked = (m) => (m.accepted ? m.segs.reduce((n, g) => n + g.marks.length, 0) : 0);

  it('places a slow take with two scraps a note that the path refuses without it, in one pass', () => {
    const take = slow(PIECE, { note: 0.5, scraps: 2, seed: 11 });
    expect(matchTake(page(PIECE), take).accepted).toBe(false);
    const m = matchTake(page(PIECE), take, { fragment: 0.5 });
    expect(m.accepted).toBe(true);
    expect(m.segs.length).toBe(1);
    expect(marked(m)).toBe(PIECE.length);
    // every mark is a played note, none a scrap
    expect(m.segs[0].marks.every(({ off }) => off === 0)).toBe(true);
  });

  it('still refuses another piece played the same way, and changes nothing on a take with few scraps', () => {
    for (const scraps of [0.5, 2]) expect(matchTake(page(PIECE), slow(OTHER, { note: 0.5, scraps, seed: 11 }), { fragment: 0.5 }).accepted).toBe(false);
    const normal = slow(PIECE, { note: 0.25, scraps: 0.5, seed: 11 });
    const a = matchTake(page(PIECE), normal); const b = matchTake(page(PIECE), normal, { fragment: 0.5 });
    expect(a.accepted && b.accepted).toBe(true);
    expect(b.segs.map((g) => g.marks.map((k) => k.index))).toEqual(a.segs.map((g) => g.marks.map((k) => k.index)));
  });

  it('as a second opinion (fragmentPick) it answers a clean take exactly as without it, and still places the slow one', () => {
    const pick = { fragment: 0.5, fragmentPick: true };
    for (const take of [slow(PIECE, { note: 0.25, scraps: 0.5, seed: 11 }), slow(PIECE, { note: 0.25, scraps: 0, seed: 3 })]) {
      expect(matchTake(page(PIECE), take, pick)).toEqual(matchTake(page(PIECE), take));
    }
    const take = slow(PIECE, { note: 0.5, scraps: 2, seed: 11 });
    const m = matchTake(page(PIECE), take, pick);
    expect(m.accepted && m.scraps).toBe(true);
    expect(marked(m)).toBe(PIECE.length);
    for (const scraps of [0.5, 2]) expect(matchTake(page(PIECE), slow(OTHER, { note: 0.5, scraps, seed: 11 }), pick).accepted).toBe(false);
  });

  it("keeps the scraps path by the judge's margin ('margin'), not only by fewer passes", () => {
    const path = (accepted, bits, need, passes) => ({ accepted, bits, need, segs: Array(passes).fill({}) });
    // as many passes, a wider margin over the rivals (2219 photo x0.5): only 'margin' takes it
    expect(keepScraps(path(true, 300, 200, 6), path(true, 400, 200, 6), 'passes')).toBe(false);
    expect(keepScraps(path(true, 300, 200, 6), path(true, 400, 200, 6), 'margin')).toBe(true);
    // fewer passes but a narrower margin: only 'passes' takes it
    expect(keepScraps(path(true, 400, 200, 4), path(true, 300, 200, 2), 'passes')).toBe(true);
    expect(keepScraps(path(true, 400, 200, 4), path(true, 300, 200, 2), 'margin')).toBe(false);
    // a refused scraps path is never kept; a refused plain path always gives way to an accepted one
    for (const rule of ['passes', 'margin']) {
      expect(keepScraps(path(true, 300, 200, 6), path(false, 900, 200, 1), rule)).toBe(false);
      expect(keepScraps(path(false, 100, 200, 0), path(true, 250, 200, 3), rule)).toBe(true);
    }
    // the whole take: a clean one is answered as without it, the slow one is placed, another piece refused
    const pick = { fragment: 0.5, fragmentPick: 'margin' };
    const clean = slow(PIECE, { note: 0.25, scraps: 0, seed: 3 });
    expect(matchTake(page(PIECE), clean, pick)).toEqual(matchTake(page(PIECE), clean));
    const m = matchTake(page(PIECE), slow(PIECE, { note: 0.5, scraps: 2, seed: 11 }), pick);
    expect(m.accepted && m.scraps).toBe(true);
    expect(matchTake(page(PIECE), slow(OTHER, { note: 0.5, scraps: 2, seed: 11 }), pick).accepted).toBe(false);
  });

  it('places the scraps path with a dearer jump (fragmentJump): a misheard stretch of a slow take is not left by a jump back', () => {
    // three phrases played slowly with two scraps a note, and 20 notes in the middle misheard (another pitch, long sounds)
    const P = [...A, ...B, ...line(60, 7)];
    const r = rng(11); const take = []; let t = 0;
    P.forEach((s, i) => {
      take.push({ midi: sound(s) + (i >= 60 && i < 80 ? [5, -6, 7][i % 3] : 0), start: t, end: t + 0.4, cents: 0 }); t += 0.4;
      for (let j = 0; j < 2; j++) { const len = 0.04 + 0.04 * r(); take.push({ midi: sound(s) + [-19, -14, 9, 13, 17, 24, -7, 6][Math.floor(r() * 8)], start: t, end: t + len, cents: 0 }); t += len; }
      t = Math.max(t, take.at(-1).end) + 0.01;
    });
    const pick = { fragment: 0.5, fragmentPick: 'margin' };
    const before = matchTake(page(P), take, pick);
    const after = matchTake(page(P), take, { ...pick, fragmentJump: 25 });
    // the plain path refuses this take; the scraps path is kept either way
    expect(before.accepted && before.scraps && after.accepted && after.scraps).toBe(true);
    // at the old price it jumps back from past the stretch and plays heads again that were played once
    expect(before.segs.length).toBeGreaterThan(1);
    // at 25 bits it is the one pass the player played, and every head the player played right is on its own sound
    expect(after.segs.map((g) => [g.from, g.to])).toEqual([[0, P.length - 1]]);
    const onOwn = (m) => { const at = new Set(); for (const g of m.segs) for (const k of g.marks) if (k.off === 0 && (k.headIndex < 60 || k.headIndex >= 80)) at.add(k.headIndex); return at.size; };
    expect(onOwn(after)).toBeGreaterThanOrEqual(onOwn(before));
    expect(onOwn(after)).toBeGreaterThanOrEqual(158);
    // a head in two passes is a head the app says was played twice (two times to press): the jump back made 10 of them
    const twice = (m) => { const n = new Map(); for (const g of m.segs) for (let h = g.from; h <= g.to; h++) n.set(h, (n.get(h) ?? 0) + 1); return [...n.values()].filter((c) => c > 1).length; };
    expect(twice(before)).toBeGreaterThan(5);
    expect(twice(after)).toBe(0);
    // the judge is not touched: the same bits, need and margin
    expect([after.bits, after.need, after.rival]).toEqual([before.bits, before.need, before.rival]);
    // and a take the plain path places in one pass is answered exactly as without it
    const clean = slow(PIECE, { note: 0.25, scraps: 0, seed: 3 });
    expect(matchTake(page(PIECE), clean, { ...pick, fragmentJump: 25 })).toEqual(matchTake(page(PIECE), clean));
    expect(MATCH.fragmentJump).toBe(null);
  });

  it('is off by default, and the take\'s own note length follows the long notes, not the scraps', () => {
    expect(MATCH.fragment).toBe(null);
    const take = slow(PIECE, { note: 0.5, scraps: 2, seed: 11 });
    expect(ownLength(take)).toBeCloseTo(0.4, 5);
    expect(ownLength(slow(PIECE, { note: 1, scraps: 2, seed: 11 }))).toBeCloseTo(0.8, 5);
  });
});

describe("the pairing choice 'path+scraps' (tempo track)", () => {
  it('is stored and read back, hands pairNotes the path with `fragment`, and with `named` is the default', async () => {
    const { pairingOptions, PAIRINGS, DEFAULT_PAIRING } = await import('../src/analysis/aligner-option.js');
    const store = new Map(); const s = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    expect(DEFAULT_PAIRING).toBe('path+scraps+named');
    expect(loadPairing({ getItem: () => null })).toBe('path+scraps+named');
    expect(loadPairing({ getItem: () => 'path' })).toBe('path'); // a stored older choice is honoured
    expect(savePairing('path+scraps', s)).toBe('path+scraps');
    expect(loadPairing(s)).toBe('path+scraps');
    expect(pairingOptions('path+scraps')).toEqual({ match: 'path', fragment: 0.5, fragmentPick: 'margin', fragmentJump: 25 });
    expect(pairingOptions('path')).toEqual({ match: 'path' });
    expect(pairingOptions('old')).toEqual({ match: 'old' });
    expect(pairingOptions('nonsense')).toEqual({ match: 'path', fragment: 0.5, fragmentPick: 'margin', fragmentJump: 25, named: true }); // = the default
    expect(Object.isFrozen(PAIRINGS['path+scraps'])).toBe(true);
  });
});
