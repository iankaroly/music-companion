// WAVE 8 STAGE 0: WHY A NOTE IS GREY, per note, measured beside the app's own verdict (counting only; nothing here is used by
// the app). The functions repeat what note-verdict.js notationVerdicts / scanVerdicts do on the way to judgeNote, with the
// app's defaults (tuning 'cents+near2' on notation, 'cents' on scans, playing 'first'), and keep every intermediate that
// decides the colour: the press, the sound it goes to, the features of that sound, the floor in ms, the stretch, and the
// second opinion's own reading (note-pitch.js noteCents) with its +-. The caller checks that judgeNote's answer here equals the
// app's verdict for every note (`same`), so a diagnostic that drifted from the app is seen.
import {
  soundFeatures, stretchOf, columnsOf, floorMs, isLowPart, trustedName, pressSound, judgeNote, GATE, CENTS, NEAR_S, centsFrom,
} from '../src/analysis/note-verdict.js';
import { noteCents } from '../src/analysis/note-pitch.js';

const r1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);
const ms = (t) => (Number.isFinite(t) ? Math.round(t * 1000) : null);
const pairOf = (press, intended) => {
  if (!press?.sure) return null;
  const { sound } = press;
  return { start: sound.start, dur: 1000 * (sound.end - sound.start), verdict: sound.midi === intended ? 'match' : 'other' };
};
function nextStartOf(k, beats, presses) {
  const at = presses[k]?.sound?.start;
  if (!Number.isFinite(at)) return null;
  for (let j = k + 1; j < beats.length; j++) {
    const s = presses[j]?.sound?.start;
    if (beats[j] > beats[k] + 1e-6 && Number.isFinite(s) && s > at + 0.02) return s;
  }
  return null;
}
// the second opinion's reading, whatever the gate would have asked of it (null where there is no sound at the printed pitch)
function second(samples, sr, sound, midi, nextStart, a4, whole) {
  if (!samples || !sound || sound.midi !== midi) return null;
  const r = noteCents(samples, sr, { start: sound.start, end: sound.end, nextStart, midi, a4, engineCents: centsFrom(sound, midi), whole });
  if (!r || !Number.isFinite(r.cents)) return { cents: null };
  return { cents: r1(r.cents), pm: Number.isFinite(r.plusMinus) ? Math.round(r.plusMinus * 1000) / 1000 : null, periods: r1(r.heardPeriods), whole: r1(r.wholeCents), partials: r1(r.partialsCents) };
}
const kindOf = (v) => v?.kind ?? 'none';
// THE COUNTERFACTUAL (sizing only, never the app): the note judged as if its place were sure, on the sound its pairing gave it
// (a guess, a press outside that sound, a near-judged guess with the second opinion barred), gate and second opinion unchanged.
// `cf` = { kind, code, cents, pm } of that judgement; the counter reads `pm` again for a wider second-opinion limit.
const cfMeasure = (sec) => (sec && Number.isFinite(sec.cents) ? (route) => {
  const pm = sec.pm * (route === 'rhythm' ? CENTS.rhythmWiden : 1);
  return pm <= CENTS.limit ? { cents: sec.cents, plusMinus: pm } : null;
} : null);
const cfOut = (v, sec) => ({ kind: kindOf(v), why: v?.why ?? null, src: v?.source ?? null, cents: r1(v?.cents), pm: sec?.pm ?? null, secCents: sec?.cents ?? null });
const soundOf = (s) => (s ? { s: ms(s.start), e: ms(s.end), midi: s.midi, c: r1(s.cents), chord: s.chord ? 1 : 0 } : null);
const featOf = (f) => (f ? { iqr: r1(f.iqr), second: r1(100 * f.second), over: r1(100 * f.over), n: f.n } : null);

// THE GATE IN ORDER (judgeNote), as one code per note, finer than the app's words:
//   coloured: ok | ok2 (second opinion)
//   grey:     name | place (guess; 'near' if the guess sits within NEAR_S of its paired sound's start) | lowbrass | short | alone
//             | unsteady | length-long | length-short | length-none (no stretch: tempo unknown)
//   pitch:    wrong | near | octave
//   none:     nomark (scan: the pairing gave the head nothing) | noclick | est-out (a guess outside its sound) | solid-out
function codeOf(v, press, click, pairedOf) {
  const k = kindOf(v);
  if (k === 'good' || k === 'sharp' || k === 'flat') return v.source === 'note-cents' ? 'ok2' : 'ok';
  if (k === 'wrong' || k === 'near' || k === 'octave') return k;
  if (k === 'none') {
    if (!click || !Number.isFinite(click.start)) return 'noclick';
    return click.estimated ? 'est-out' : 'solid-out';
  }
  return v.why;
}

/** Notation: per score note id, the diagnostic, exactly along notationVerdicts. */
export function notationDiag({ attempts, clicks, heard, readings, a4, family, tuning, samples, sr, goodWithin = 8 }) {
  const rows = (attempts ?? []).filter((a) => a?.score && (a.pass ?? 0) === 0 && Number.isFinite(a.score.onsetBeats))
    .map((a, k) => ({ a, k })).sort((x, y) => x.a.score.onsetBeats - y.a.score.onsetBeats || x.k - y.k).map((x) => x.a);
  const features = soundFeatures(heard, readings, a4);
  const lowPart = isLowPart(rows.map((a) => a.score.midi), family);
  const presses = rows.map((a) => pressSound(clicks?.get?.(a.scoreNoteId), heard, { paired: a.played ?? null }));
  const near = Number.isFinite(tuning?.near) ? tuning.near : null;
  const nearSecond = tuning?.nearSecond !== false;
  const judged = near !== null ? presses.map((p, k) => {
    const at = clicks?.get?.(rows[k].scoreNoteId)?.start; const printed = rows[k].score.midi;
    return p && !p.sure && p.sound?.midi === printed && Number.isFinite(at) && Number.isFinite(p.sound.start) && Math.abs(at - p.sound.start) <= near
      ? { ...p, sure: true, guessed: true, ...(nearSecond ? {} : { noSecond: true }) } : p;
  }) : presses;
  const stretch = stretchOf(rows.map((a, k) => ({ beats: a.score.onsetBeats, pair: pairOf(presses[k], a.score.midi), own: pairOf(judged[k], a.score.midi) })));
  const cfPress = rows.map((a, k) => (a.played && a.played.midi === a.score.midi && Number.isFinite(a.played.start) ? { sound: a.played, sure: true } : null));
  const cfStretch = stretchOf(rows.map((a, k) => ({ beats: a.score.onsetBeats, pair: pairOf(presses[k], a.score.midi), own: pairOf(cfPress[k], a.score.midi) })));
  const beats = rows.map((a) => a.score.onsetBeats);
  const out = new Map();
  rows.forEach((a, k) => {
    const press = judged[k]; const printed = a.score.midi; const click = clicks?.get?.(a.scoreNoteId) ?? null;
    const nextStart = nextStartOf(k, beats, presses);
    const sec = press?.sound ? second(samples, sr, press.sound, printed, nextStart, a4, false) : null;
    // judgeNote again with the second opinion handed in as read here (CENTS.limit, rhythm widening): must equal the app's
    const measure = sec && Number.isFinite(sec.cents) ? (route) => {
      const pm = sec.pm * (route === 'rhythm' ? CENTS.rhythmWiden : 1);
      return pm <= CENTS.limit ? { cents: sec.cents, plusMinus: pm } : null;
    } : null;
    const v = judgeNote({ printed, press, feature: press ? features.get(press.sound) : null, stretch: stretch[k], a4, family, lowPart, goodWithin, measure: tuning?.cents ? measure : null });
    const f = press ? features.get(press.sound) : null;
    const paired = a.played ?? null;
    let code = codeOf(v, press, click);
    if (code === 'its place in the recording is a guess') code = 'place';
    let cf = null;
    if (!['good', 'sharp', 'flat'].includes(kindOf(v)) && cfPress[k]) {
      const cs = second(samples, sr, cfPress[k].sound, printed, nextStart, a4, false);
      const cv = judgeNote({ printed, press: cfPress[k], feature: features.get(cfPress[k].sound), stretch: cfStretch[k], a4, family, lowPart, goodWithin, measure: tuning?.cents ? cfMeasure(cs) : null });
      cf = cfOut(cv, cs);
    }
    out.set(a.scoreNoteId, {
      cf, kind: kindOf(v), code, why: v?.why ?? null, cents: r1(v?.cents), src: v?.source ?? null,
      click: click ? { t: ms(click.start), est: click.estimated ? 1 : 0 } : null,
      sure0: presses[k] ? (presses[k].sure ? 1 : 0) : null, nearJudged: press?.guessed ? 1 : 0,
      sound: soundOf(press?.sound), paired: soundOf(paired),
      feat: featOf(f), floor: Math.round(floorMs(printed, { a4, low: lowPart })), lowPart: lowPart ? 1 : 0,
      stretch: r1(stretch[k] !== null && Number.isFinite(stretch[k]) ? stretch[k] * 100 : null), sec,
    });
  });
  return out;
}

/** Scanned page: per detected head index, the diagnostic, exactly along scanVerdicts (playing 'first', no a2). */
export function scanDiag({ heads, marks, clicks, played, readings, a4 = 440, family, octaveShift = 0, tuning, samples, sr, goodWithin = 8 }) {
  const byHead = new Map();
  for (const m of marks ?? []) { if (!Number.isInteger(m?.headIndex)) continue; if (!byHead.has(m.headIndex)) byHead.set(m.headIndex, []); byHead.get(m.headIndex).push(m); }
  const features = soundFeatures(played, readings, a4);
  const shift = Number.isFinite(octaveShift) ? octaveShift : 0;
  const sureName = (i) => trustedName(heads[i]) && !(byHead.get(i) ?? []).some((m) => m.estimated);
  const lowPart = isLowPart(heads.filter((h, i) => sureName(i)).map((h) => h.midi), family);
  const pairedOf = heads.map((h, i) => {
    const all = byHead.get(i); const click = clicks?.[i];
    if (!all) return null;
    const at = click?.start;
    return all.find((m) => m.note && Number.isFinite(at) && at >= m.note.start - 1e-3 && at < m.note.end)?.note ?? all[0].note ?? null;
  });
  const presses = heads.map((h, i) => {
    const all = byHead.get(i); const click = clicks?.[i];
    if (!all || !click) return null;
    return pressSound(click, played, { paired: pairedOf[i] });
  });
  const cols = columnsOf(heads);
  const stretch = stretchOf(heads.map((h, i) => ({ beats: cols[i], pair: Number.isFinite(h?.midi) ? pairOf(presses[i], h.midi - shift) : null, own: Number.isFinite(h?.midi) ? pairOf(presses[i], h.midi - shift) : null })));
  const cfPress = heads.map((h, i) => (sureName(i) && Number.isFinite(h?.midi) && pairedOf[i] && pairedOf[i].midi === h.midi - shift ? { sound: pairedOf[i], sure: true } : null));
  const cfStretch = stretchOf(heads.map((h, i) => ({ beats: cols[i], pair: Number.isFinite(h?.midi) ? pairOf(presses[i], h.midi - shift) : null, own: Number.isFinite(h?.midi) ? pairOf(cfPress[i], h.midi - shift) : null })));
  const out = new Map();
  heads.forEach((h, i) => {
    const all = byHead.get(i); const click = clicks?.[i] ?? null;
    const printed = Number.isFinite(h?.midi) ? h.midi : null; const intended = printed === null ? null : printed - shift;
    const nameOk = sureName(i);
    const base = {
      name: { from: h?.nameFrom ?? null, conf: Number.isFinite(h?.nameConfidence) ? Math.round(h.nameConfidence * 1000) / 1000 : null, midi: printed, match: h?.matchMidi ?? null, sure: nameOk ? 1 : 0, markEst: (all ?? []).some((m) => m.estimated) ? 1 : 0 },
      marks: all ? all.length : 0,
      click: click ? { t: ms(click.start), est: click.estimated ? 1 : 0, toward: ms(click.toward), times: (click.times ?? [click]).map((t) => [ms(t.start), t.estimated ? 1 : 0]) } : null,
      paired: soundOf(pairedOf[i]),
    };
    if (!all) { out.set(i, { ...base, kind: 'unringed', code: 'nomark' }); return; }
    const press = presses[i];
    const nextStart = nextStartOf(i, cols, presses);
    const sec = press?.sound && nameOk && intended !== null ? second(samples, sr, press.sound, intended, nextStart, a4, true) : null;
    const measure = sec && Number.isFinite(sec.cents) ? (route) => {
      const pm = sec.pm * (route === 'rhythm' ? CENTS.rhythmWiden : 1);
      return pm <= CENTS.limit ? { cents: sec.cents, plusMinus: pm, ...(Number.isFinite(sec.whole) && Number.isFinite(sec.partials) ? { witnesses: [sec.whole, sec.partials] } : {}) } : null;
    } : null;
    const v = judgeNote({ printed, intended, nameSure: nameOk, press, feature: press ? features.get(press.sound) : null, stretch: stretch[i], a4, family, lowPart, nearMiss: true, goodWithin, measure: tuning?.cents ? measure : null });
    let code = codeOf(v, press, click);
    if (code === 'its place in the recording is a guess') code = 'place';
    const f = press ? features.get(press.sound) : null;
    let cf = null;
    if (!['good', 'sharp', 'flat'].includes(kindOf(v)) && cfPress[i]) {
      const cs = second(samples, sr, cfPress[i].sound, intended, nextStart ?? nextStartOf(i, cols, presses.map((p, j) => (j === i ? cfPress[i] : p))), a4, true);
      const m = cs && Number.isFinite(cs.cents) ? (route) => {
        const pm = cs.pm * (route === 'rhythm' ? CENTS.rhythmWiden : 1);
        return pm <= CENTS.limit ? { cents: cs.cents, plusMinus: pm, ...(Number.isFinite(cs.whole) && Number.isFinite(cs.partials) ? { witnesses: [cs.whole, cs.partials] } : {}) } : null;
      } : null;
      const cv = judgeNote({ printed, intended, nameSure: true, press: cfPress[i], feature: features.get(cfPress[i].sound), stretch: cfStretch[i], a4, family, lowPart, nearMiss: true, goodWithin, measure: tuning?.cents ? m : null });
      cf = cfOut(cv, cs);
    }
    out.set(i, {
      ...base, cf, kind: kindOf(v), code, why: v?.why ?? null, cents: r1(v?.cents), src: v?.source ?? null, sure0: press ? (press.sure ? 1 : 0) : null,
      sound: soundOf(press?.sound), feat: featOf(f), floor: intended === null ? null : Math.round(floorMs(intended, { a4, low: lowPart })), lowPart: lowPart ? 1 : 0,
      stretch: r1(Number.isFinite(stretch[i]) ? stretch[i] * 100 : null), sec,
    });
  });
  return out;
}
export const WORDS = {
  'the name on the page is a guess': 'name', 'its place in the recording is a guess': 'place', 'low brass cannot be read to the cent': 'lowbrass',
  'too short to read': 'short', 'another note sounded with it': 'alone', 'its pitch was not steady enough to read': 'unsteady',
  'heard longer or shorter than written': 'length',
};
export { GATE, NEAR_S };
