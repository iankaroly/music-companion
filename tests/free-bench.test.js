import { describe, it, expect } from 'vitest';
import { occurrencesOf, scoreItem, summarize, excerpt, head, realFast, problemsOf, lengthBin, strayBin } from '../tools/free-bench-score.mjs';
import { predictInput, randomTruth, takeJob, wrongWavFor, workOf } from '../tools/free-bench.mjs';
import { profileFor } from '../tools/click-accuracy.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrambleRhythm, removeRhythm, makeMistakes, planEdits, renderEdits, mapper, speedMap, warp, rng } from '../tools/bench-data/musicnet-stress.mjs';

// n notes a beat apart, played half a second apart
const score = (n) => Array.from({ length: n }, (_, i) => ({ id: `n${i}`, midi: 60 + i, onsetBeats: i, durBeats: 1 }));
const played = (n, spb = 0.5) => Array.from({ length: n }, (_, i) => ({ scoreId: `n${i}`, start: 1 + i * spb, end: 1 + (i + 1) * spb, occurrence: 0 }));
const at = (...ts) => ts.map((t) => (t === null ? null : { start: t }));
const rights = (rows) => rows.map((r) => r.right);

describe('the right-note window', () => {
  it('runs from 30 ms before the start to the next start, not including it', () => {
    const scoreNotes = score(4); const truth = played(4);
    const go = (t) => scoreItem({ scoreNotes, truth, clicks: at(1, t, 2, 2.5) })[1].right;
    expect(go(1.4701)).toBe(true);
    expect(go(1.469)).toBe(false);
    expect(go(1.999)).toBe(true);
    expect(go(2)).toBe(false);
  });
  it('a click inside 100 ms that is past the next note is close but not right', () => {
    const scoreNotes = score(3); const truth = played(3, 0.06);
    const row = scoreItem({ scoreNotes, truth, clicks: at(1, 1.13, 1.12) })[1];
    expect(row.right).toBe(false);
    expect(Math.abs(row.err)).toBeLessThan(0.1);
  });
  it('the notes of a chord do not end each other', () => {
    const scoreNotes = [{ id: 'a', midi: 48, onsetBeats: 0, durBeats: 1 }, { id: 'b', midi: 55, onsetBeats: 0, durBeats: 1 }, { id: 'c', midi: 60, onsetBeats: 1, durBeats: 1 }];
    const truth = [{ scoreId: 'a', start: 1, end: 2, occurrence: 0 }, { scoreId: 'b', start: 1.05, end: 2, occurrence: 0 }, { scoreId: 'c', start: 2, end: 3, occurrence: 0 }];
    expect(rights(scoreItem({ scoreNotes, truth, clicks: at(1.5, 1.5, 2) }))).toEqual([true, true, true]);
  });
  it('the last note ends at its own end', () => {
    const scoreNotes = score(2); const truth = played(2);
    expect(scoreItem({ scoreNotes, truth, clicks: at(1, 1.99) })[1].right).toBe(true);
    expect(scoreItem({ scoreNotes, truth, clicks: at(1, 2.01) })[1].right).toBe(false);
  });
  it('no click is wrong and has no error', () => {
    const rows = scoreItem({ scoreNotes: score(2), truth: played(2), clicks: at(null, 1.5) });
    expect(rows[0]).toMatchObject({ right: false, err: null, click: null });
    expect(summarize(rows)).toMatchObject({ right: 50, w100: 50, none: 50 });
  });
  it('`early` is the near miss the 30 ms edge makes', () => {
    const rows = scoreItem({ scoreNotes: score(2), truth: played(2), clicks: at(0.95, 1.2) });
    expect(summarize(rows)).toMatchObject({ right: 0, early: 50 }); // 50 ms early counts, 300 ms early does not
  });
});

describe('repeats and skips', () => {
  // n1 and n2 played twice, n3 never
  const scoreNotes = score(5);
  const truth = [
    { scoreId: 'n0', start: 1, end: 1.5, occurrence: 0 }, { scoreId: 'n1', start: 1.5, end: 2, occurrence: 0 }, { scoreId: 'n2', start: 2, end: 2.5, occurrence: 0 },
    { scoreId: 'n1', start: 2.5, end: 3, occurrence: 1 }, { scoreId: 'n2', start: 3, end: 3.5, occurrence: 1 }, { scoreId: 'n4', start: 3.5, end: 4, occurrence: 0 },
  ];
  it('any playing is right, `first` wants the first one, the error is to the nearest', () => {
    const rows = scoreItem({ scoreNotes, truth, clicks: at(1, 2.52, 2, null, 3.5) });
    expect(rows[1].right).toBe(true);
    expect(rows[1].first).toBe(false);
    expect(rows[1].err).toBeCloseTo(0.02, 6);
  });
  it('a note never played leaves the denominator and is counted as refused or not', () => {
    const silent = summarize(scoreItem({ scoreNotes, truth, clicks: at(1, 1.5, 2, null, 3.5) }));
    expect(silent).toMatchObject({ notes: 4, right: 100, skipped: 1, refused: 100 });
    const guessed = summarize(scoreItem({ scoreNotes, truth, clicks: at(1, 1.5, 2, 3.2, 3.5) }));
    expect(guessed).toMatchObject({ notes: 4, right: 100, skipped: 1, refused: 0 });
  });
  it('occurrence recall: one time per note cannot reach both, a list can', () => {
    const one = summarize(scoreItem({ scoreNotes, truth, clicks: at(1, 1.5, 2, null, 3.5) }));
    expect(one.occurrences).toBe(6);
    expect(one.occ).toBeCloseTo(100 * 4 / 6, 6);
    const both = summarize(scoreItem({ scoreNotes, truth, clicks: [{ start: 1 }, { start: 1.5, times: [1.5, 2.5] }, { start: 2, times: [2, 3] }, null, { start: 3.5 }] }));
    expect(both.occ).toBe(100);
  });
  it('the next note start is the next one PLAYED: the second n1 ends the first n2', () => {
    const { occ } = occurrencesOf(scoreNotes, truth);
    expect(occ.map((o) => o.next)).toEqual([1.5, 2, 2.5, 3, 3.5, 4]);
    expect(occ.map((o) => o.stray)).toContain('jump'); // n2 -> n1
  });
  it('one note restarted at once is two playings, each ending the other', () => {
    const t = [{ scoreId: 'n0', start: 1, end: 1.2, occurrence: 0 }, { scoreId: 'n0', start: 1.2, end: 1.6, occurrence: 1 }];
    expect(occurrencesOf(score(1), t).occ.map((o) => o.next)).toEqual([1.2, 1.6]);
  });
});

describe('bins', () => {
  it('length in ms', () => expect([10, 60, 99, 100, 150, 300, 301].map(lengthBin)).toEqual(['<60', '60-100', '60-100', '100-150', '150-300', '150-300', '>300']));
  it('stray', () => expect([0, 0.1, 0.3, 0.7, 1.5, 'jump', 'n/a'].map(strayBin)).toEqual(['<10%', '10-25%', '25-50%', '50-100%', '>100%', 'jump', 'n/a']));
  it('one held note in an even passage strays by what it was held', () => {
    const truth = played(20).map((t, i) => (i > 10 ? { ...t, start: t.start + 0.5, end: t.end + 0.5 } : t));
    const { byNote } = occurrencesOf(score(20), truth);
    expect(byNote.get('n10')[0].stray).toBeCloseTo(1, 6);
    expect(byNote.get('n5')[0].stray).toBeCloseTo(0, 6);
    expect(byNote.get('n19')[0].stray).toBe('jump');
  });
});

describe('manifests', () => {
  const good = { id: 'x', set: 's', split: 'design', instrument: 'cello', wav: '/x.wav', a4: 440, scoreNotes: score(3), truth: played(3), labelQuality: 'human', license: 'x', licenseUse: 'ok' };
  it('a good one has no problems', () => expect(problemsOf(good, 10)).toEqual([]));
  it('names what is wrong', () => {
    const say = (change, sec) => problemsOf({ ...good, ...change }, sec).join(' ');
    expect(say({ scoreNotes: score(3).map((n) => ({ ...n, start: 1 })) })).toMatch(/field other than/);
    expect(say({ truth: [...played(3), { scoreId: 'zz', start: 1, end: 2, occurrence: 0 }] })).toMatch(/name no score note/);
    expect(say({ truth: [...played(3), played(3)[0]] })).toMatch(/repeat a scoreId/);
    expect(say({}, 1.2)).toMatch(/after the audio ends/);
    expect(say({ split: 'train' })).toMatch(/split is train/);
  });
  it('the sealed fresh split is a split', () => expect(problemsOf({ ...good, split: 'fresh' }, 10)).toEqual([]));
  it('an excerpt keeps what was played in it and what was skipped inside it', () => {
    const truth = played(10).filter((t) => t.scoreId !== 'n2'); // n2 skipped; starts 1, 1.5, ...
    const cut = excerpt({ ...good, scoreNotes: score(10), truth }, 4); // keeps starts < 3.5
    expect(cut.scoreNotes.map((n) => n.id)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4']);
    expect(cut.truth.every((t) => t.start < 3.5)).toBe(true);
  });
});

describe('the sealed fresh split on the command line', () => {
  const run = (args, bench) => { try { execFileSync(process.execPath, ['tools/free-bench.mjs', '--bench', bench, ...args], { stdio: 'pipe' }); return { code: 0, err: '' }; } catch (e) { return { code: e.status, err: String(e.stderr) }; } };
  const bench = mkdtempSync(join(tmpdir(), 'fb-fresh-'));
  mkdirSync(join(bench, 'fresh', 's'), { recursive: true });
  writeFileSync(join(bench, 'fresh', 's', 'x.json'), JSON.stringify({ id: 'x', set: 's', split: 'fresh', instrument: 'voice', wav: join(bench, 'none.wav'), a4: 440, scoreNotes: score(3), truth: played(3), labelQuality: 'human', license: 'x', licenseUse: 'ok' }));
  it('refuses --items (totals only)', () => { const r = run(['--split', 'fresh', '--items', '--control', 'oracle'], bench); expect(r.code).toBe(2); expect(r.err).toMatch(/sealed/); });
  it('is never part of --split all', () => { const r = run(['--split', 'all', '--control', 'oracle'], bench); expect(r.code).toBe(2); expect(r.err).toMatch(/no items selected/); });
  it('is read by --split fresh', () => { const r = run(['--split', 'fresh', '--control', 'oracle'], bench); expect(r.err).toMatch(/REFUSED .*x\.json: no file/); rmSync(bench, { recursive: true, force: true }); });
});

describe('instrument profile of a manifest', () => {
  it('a family name picks that family, so a singer gets the voice profile', () => {
    expect(profileFor('voice')).toBe('voice');
    expect(profileFor('winds')).toBe('winds');
  });
  it('example words still pick their family', () => {
    expect(profileFor('violin')).toBe('strings');
    expect(profileFor('sax')).toBe('winds');
    expect(profileFor('tuba')).toBe('brass');
  });
});

describe('stress generators', () => {
  it('scrambling and removing the rhythm keep the order and the chords', () => {
    const notes = [...score(30), { id: 'c', midi: 40, onsetBeats: 7, durBeats: 1 }];
    for (const out of [scrambleRhythm(notes, 0.7, rng('a')), removeRhythm(notes)]) {
      for (let i = 1; i < 30; i++) expect(out[i].onsetBeats).toBeGreaterThan(out[i - 1].onsetBeats);
      expect(out[30].onsetBeats).toBe(out[7].onsetBeats);
    }
    expect(scrambleRhythm(notes, 0.7, rng('a'))).toEqual(scrambleRhythm(notes, 0.7, rng('a')));
  });
  it.each(['repeat', 'restart', 'skip', 'silence', 'mix'])('%s: the audio under every truth row is the audio of that note', (kind) => {
    const sr = 1000; const N = 240; const seconds = N * 0.5 + 2;
    // the sample value says which moment of the source it is
    const input = Float32Array.from({ length: seconds * sr }, (_, i) => i / (seconds * sr));
    const truth = played(N);
    const events = truth.map((t, i) => ({ beat: i, t: t.start }));
    const { list, log } = planEdits(kind, events, seconds, rng(kind));
    expect(log.length).toBeGreaterThan(2);
    const r = renderEdits(input, sr, list, truth, rng(kind));
    const src = new Map(truth.map((t) => [t.scoreId, t.start]));
    for (const t of r.truth) expect(Math.abs(r.audio[Math.round((t.start + 0.02) * sr)] * seconds - (src.get(t.scoreId) + 0.02))).toBeLessThan(0.003);
    const times = new Map();
    for (const t of r.truth) times.set(t.scoreId, (times.get(t.scoreId) ?? 0) + 1);
    const twice = [...times.values()].some((c) => c > 1); const skipped = times.size < N;
    expect({ twice, skipped }).toEqual({ twice: ['repeat', 'restart', 'mix'].includes(kind), skipped: ['skip', 'mix'].includes(kind) });
  });
  it('the fixed speed map and the warp map agree where the speed is constant', () => {
    const sr = 8000; const x = Float32Array.from({ length: sr * 6 }, (_, i) => Math.sin(i / 9));
    const w = warp(x, () => 1.5);
    const f = mapper(w.from, w.to, sr); const g = speedMap(1.5, sr);
    for (const t of [1, 2, 3, 4, 5]) expect(Math.abs(f(t) - g(t))).toBeLessThan(0.06);
  });
});

describe('labels that cannot be trusted', () => {
  const scoreNotes = score(5);
  it('a suspect row ends the window before it and leaves the denominator, whatever the click did', () => {
    const truth = played(5).map((t, i) => (i === 2 ? { ...t, suspect: true } : t)); // starts 1, 1.5, 2, 2.5, 3
    const rows = scoreItem({ scoreNotes, truth, clicks: at(1, 2.1, 9, 2.5, 3) });
    expect(rows[1].right).toBe(false); // 2.1 is past the suspect note's start
    const s = summarize(rows);
    expect(s).toMatchObject({ notes: 4, right: 75, suspect: 1 });
    expect(s.withSuspect).toMatchObject({ notes: 5, right: 60 });
    expect(summarize(scoreItem({ scoreNotes, truth, clicks: at(1, 2.1, 2, 2.5, 3) }))).toMatchObject({ notes: 4, right: 75, suspect: 1 });
  });
  it('a note with one suspect playing of two is left out, and is not `unplayed`', () => {
    const truth = [...played(5), { scoreId: 'n0', start: 4, end: 4.5, occurrence: 1, suspect: true }];
    expect(summarize(scoreItem({ scoreNotes, truth, clicks: at(1, 1.5, 2, 2.5, 3) }))).toMatchObject({ notes: 4, right: 100, suspect: 1, skipped: 0, occurrences: 4, occ: 100 });
  });
  it('an unlabelled note is neither played nor skipped', () => {
    const truth = played(5).slice(0, 3);
    const s = summarize(scoreItem({ scoreNotes, truth, clicks: at(1, 1.5, 2, 2.5, null), unlabelled: ['n3'] }));
    expect(s).toMatchObject({ notes: 3, unlabelled: 1, skipped: 1, refused: 100 });
  });
  it('something played that is not in the score ends the window before it', () => {
    const go = (extras) => scoreItem({ scoreNotes: score(2), truth: played(2), clicks: at(1.3, 1.5), extras })[0].right;
    expect(go([])).toBe(true);
    expect(go([{ start: 1.2, end: 1.4 }])).toBe(false);
  });
  it('RIGHTc moves every label by the offset: a late click is right, an early one is not', () => {
    const rows = scoreItem({ scoreNotes: score(3), truth: played(3), clicks: at(1.02, 1.5, 2.53), labelOffset: 0.04 }); // ends at 1.5, 2, 2.5
    expect(rows.map((r) => [r.right, r.rightC])).toEqual([[true, true], [true, false], [false, true]]);
    expect(summarize(rows).signedMedianCMs).toBeCloseTo(summarize(rows).signedMedianMs - 40, 6);
  });
  it('RIGHT0 does not move when every click is delayed by the same amount; RIGHT does', () => {
    const go = (d) => summarize(scoreItem({ scoreNotes: score(9), truth: played(9), clicks: played(9).map((t, i) => ({ start: t.start + d + (i % 3 - 1) * 0.04 })) }));
    expect([go(-0.02).right0, go(0).right0, go(0.05).right0]).toEqual([go(0).right0, go(0).right0, go(0).right0]);
    expect(go(0).w50Z).toBe(go(0.05).w50Z);
    expect(go(0.05).right).toBeGreaterThan(go(0).right);
  });
  it('a set whose labels are good to 100 ms reports nothing tighter', () => {
    const s = summarize(scoreItem({ scoreNotes: score(3), truth: played(3), clicks: at(1, 1.5, 2) }), { floorMs: 100 });
    expect([s.right, s.rightC, s.first, s.w50, s.w50C, s.early, s.occ, s.byLength['>300'].right]).toEqual(Array(8).fill(null));
    expect([s.w100, s.w250, s.byLength['>300'].w100]).toEqual([100, 100, 100]);
  });
  it('real fast counts single, unsuspect notes under the limit and says when there are too few', () => {
    const truth = played(12, 0.09); const notes = score(12);
    const r = realFast(scoreItem({ scoreNotes: notes, truth, clicks: truth.map((t) => ({ start: t.start })) }));
    expect(r.find((x) => x.ms === 80)).toMatchObject({ n: 0 });
    expect(r.find((x) => x.ms === 100)).toMatchObject({ n: 12, w100: 100, enough: false });
  });
});

describe('what the prediction is given', () => {
  const item = { id: 'x', set: 's', split: 'design', instrument: 'cello', wav: '/x.wav', a4: 443, scoreNotes: score(30), truth: played(30), edits: [1], audit: {} };
  it('the score of a partial take is whole; only the truth is cut', () => {
    const cut = head(item, 4); // starts 1, 1.5, ... keeps < 3.5; 3.5 is in the last half second
    expect(cut.scoreNotes).toHaveLength(30);
    expect(cut.truth).toHaveLength(5);
    expect(cut.unlabelled).toEqual(['n5']);
  });
  it('no truth, no audit, no edit log, no tuning measured with labels', () => {
    expect(Object.keys(predictInput(item, 'app')).sort()).toEqual(['a4', 'id', 'instrument', 'scoreNotes']);
    expect(predictInput(item, 'app').a4).toBe(440);
    expect(predictInput(item, 'manifest').a4).toBe(443);
  });
  it('random truth changes every time and leaves the prediction input alone; the EXCERPT KNOWN cut does not', () => {
    const other = randomTruth(item, 1);
    expect(other.truth.filter((t, i) => t.start === item.truth[i].start)).toHaveLength(0);
    expect(predictInput(head(other, 8), 'app')).toEqual(predictInput(head(item, 8), 'app'));
    expect(predictInput(excerpt(head(other, 8), 8), 'app')).not.toEqual(predictInput(excerpt(head(item, 8), 8), 'app'));
  });
  it('the wrong recording is never another take of the same piece, and there may be none', () => {
    const items = [['a1', 'A', 's'], ['a2', 'A', 's'], ['b1', 'B', 't'], ['c1', 'C', 's']].map(([wav, work, set]) => ({ wav, work, set }));
    expect(items.map((_, k) => wrongWavFor(items, k))).toEqual(['c1', 'c1', 'c1', 'a1']);
    expect(wrongWavFor(items.slice(0, 2), 0)).toBe(undefined);
    expect(workOf({ source: 'musicnet-1', piece: 'p' })).toBe('musicnet-1');
  });
});

describe('mistakes', () => {
  const notes = [...score(400), { id: 'c', midi: 40, onsetBeats: 7, durBeats: 1 }];
  it('wrong notes keep their place, extra ones leave the score, missed ones come in with no truth', () => {
    const m = makeMistakes(notes, { wrong: 0.1, extra: 0.1, missed: 0.1 }, rng('m'));
    const by = new Map(m.notes.map((n) => [n.id, n]));
    for (const id of m.wrong) { const d = Math.abs(by.get(id).midi - notes.find((n) => n.id === id).midi); expect(d).toBeGreaterThan(0); expect(d).toBeLessThan(3); }
    for (const id of m.dropped) expect(by.has(id)).toBe(false);
    for (const id of m.missed) expect(by.get(id).onsetBeats % 1).toBe(0.5);
    for (const k of ['wrong', 'dropped', 'missed']) expect(m[k].length).toBeGreaterThan(15);
    expect(m.notes).toHaveLength(notes.length - m.dropped.length + m.missed.length);
    for (let i = 1; i < m.notes.length; i++) expect(m.notes[i].onsetBeats).toBeGreaterThanOrEqual(m.notes[i - 1].onsetBeats);
    for (const k of ['n7', 'c']) expect(by.get(k)).toEqual(notes.find((n) => n.id === k)); // a chord is left alone
    expect(new Set(m.notes.map((n) => n.id)).size).toBe(m.notes.length);
  });
});

describe('jobs that share a recording', () => {
  const run = (cache) => {
    const jobs = ['a', 'a', 'b', 'a'].map((wav) => ({ wav, mode: 'real', cache }));
    const todo = [0, 1, 2, 3]; const opened = new Set(); const filled = new Set();
    return { todo, filled, take: () => takeJob(todo, jobs, opened, filled) };
  };
  it('wait for the first of them, and other recordings go ahead', () => {
    const q = run('/c');
    expect([q.take(), q.take(), q.take()]).toEqual([0, 2, undefined]);
    q.filled.add('a');
    expect([q.take(), q.take(), q.take()]).toEqual([1, 3, undefined]);
    expect(q.todo).toEqual([]);
  });
  it('do not wait when nothing is kept', () => {
    const q = run(null);
    expect([q.take(), q.take(), q.take(), q.take()]).toEqual([0, 1, 2, 3]);
  });
});
