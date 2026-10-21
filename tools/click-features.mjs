// LABEL-FREE FEATURES FOR EVERY SCORE NOTE, for a model that says "this click is probably wrong".
//
// Everything here is computed from what the app itself has at run time: the time-free score, the heard
// notes, the readings that produced them, the pairing, and the click times. No label time, no truth file
// and no instrument name reaches this module except the profile id the app selected. The harness joins the
// outcome columns (y_*) to these rows AFTER the prediction, in `compare`'s neighbourhood, so a leak is
// structurally impossible; `--leakcheck` also compares these features with true vs randomised labels.
//
// Columns (CSV, empty cell = not defined for this note):
//   id_*   identifiers: recording, instrument, group, split, profile, note index, label row
//   f_*    features. Units are in the name (_s seconds, _ms, _db, _beats, _n counts).
//   y_*    outcomes (from the labels, never an input): signed click error ms, <=50/100/250 flags,
//          the harness's cause category, the error of the raw heard time.
// Train on split=design rows ONLY.
//
// HONEST LIMIT on `f_pair_*`: align-score.js does not expose a per-pair cost or a DP margin (and this task does
// not change src/). `f_pair_cost` is the substitution cost of the verdict the aligner paid; `f_pair_ambig`,
// `f_alt_gap_s` and the skip/extras counts are PROXIES for the margin: how many equally good candidates the
// pairing had, and how many sounds/notes it skipped to get there.

const median = (xs) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const clampN = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const COST = { match: 0, octave: 0.5, near: 0.6, wrong: 1.4, unpriced: 0.7 };

// ---------------------------------------------------------------------------
// per heard note: what the readings under it looked like. `readings` is the analyzer's output in time order.
// ---------------------------------------------------------------------------
export function heardTracks(readings, heard) {
  const times = readings.map((r) => r.time);
  const lowerBound = (t) => { let lo = 0; let hi = times.length; while (lo < hi) { const m = (lo + hi) >> 1; if (times[m] < t) lo = m + 1; else hi = m; } return lo; };
  const between = (a, b) => { const out = []; for (let k = lowerBound(a); k < readings.length && times[k] <= b; k++) out.push(readings[k]); return out; };
  return heard.map((n) => {
    const inside = between(n.start, n.end);
    const voiced = inside.filter((r) => r.frequency !== null);
    const conf = voiced.length ? voiced.reduce((a, r) => a + r.confidence, 0) / voiced.length : NaN;
    const rmsIn = median(voiced.map((r) => r.rms));
    // sharpest energy jump the analyzer's attack detector saw within 100 ms of this note's stamp
    let rise = 0; let riseAt = NaN;
    for (const r of between(n.start - 0.1, n.start + 0.1)) {
      if (r.attack && r.attack.rise > rise) { rise = r.attack.rise; riseAt = r.attack.at - n.start; }
    }
    const before = median(between(n.start - 0.15, n.start - 0.03).map((r) => r.rms));
    const after = median(between(n.start + 0.03, n.start + 0.13).map((r) => r.rms));
    const eriseDb = Number.isFinite(before) && Number.isFinite(after) && before > 0 && after > 0 ? clampN(20 * Math.log10(after / before), -30, 40) : NaN;
    return {
      conf,
      rmsDb: rmsIn > 0 ? 20 * Math.log10(rmsIn) : NaN,
      riseLog: rise > 0 ? Math.log10(rise) : 0,
      attackOffMs: Number.isFinite(riseAt) ? riseAt * 1000 : NaN,
      eriseDb,
      voicedShare: inside.length ? voiced.length / inside.length : NaN,
    };
  });
}

// Theil-Sen line through {x, t}
function theilSen(pts) {
  const slopes = [];
  for (let a = 0; a < pts.length; a++) for (let b = a + 1; b < pts.length; b++) {
    const dx = pts[b].x - pts[a].x;
    if (Math.abs(dx) > 1e-9) slopes.push((pts[b].t - pts[a].t) / dx);
  }
  if (!slopes.length) return null;
  const slope = median(slopes);
  const icpt = median(pts.map((p) => p.t - slope * p.x));
  const res = pts.map((p) => p.t - (icpt + slope * p.x));
  return { slope, icpt, scale: 1.4826 * median(res.map(Math.abs)) };
}

// ---------------------------------------------------------------------------
// the features. Inputs are exactly what `predict` has:
//   score     [{ midi, onsetBeats, durBeats }]  (no times)
//   heard     [{ start, end, midi, cents, trk }]
//   pairing   { idx[i]: heard index paired with score note i or null, verdict[i] }
//   direct[i] the time the bridge vouches for (null = no sound of its own)
//   click[i], estimated[i]  what the app clicks to
// ---------------------------------------------------------------------------
export function featuresFor({ score, heard, pairIdx, verdict, direct, click, estimated, offset, profile }) {
  const n = score.length;
  const order = score.map((_, i) => i).sort((a, b) => score[a].onsetBeats - score[b].onsetBeats || a - b);
  const rankOf = new Array(n);
  order.forEach((i, r) => { rankOf[i] = r; });
  const own = score.map((_, i) => direct[i] !== null && direct[i] !== undefined);
  const trusted = score.map((_, i) => own[i] && !estimated[i]);
  const anchors = []; for (let i = 0; i < n; i++) if (own[i]) anchors.push(i);

  // chord groups
  const atBeat = new Map();
  for (let i = 0; i < n; i++) { const k = Math.round(score[i].onsetBeats * 1e6); if (!atBeat.has(k)) atBeat.set(k, []); atBeat.get(k).push(i); }
  const distinct = [...atBeat.keys()].sort((a, b) => a - b).map((k) => k / 1e6);

  // local beat line from the 16 nearest heard times, never counting the note itself
  const lineAt = (i) => {
    const x = score[i].onsetBeats;
    const near = anchors.filter((j) => j !== i).sort((a, b) => Math.abs(score[a].onsetBeats - x) - Math.abs(score[b].onsetBeats - x)).slice(0, 16);
    if (near.length < 3) return null;
    const fit = theilSen(near.map((j) => ({ x: score[j].onsetBeats, t: direct[j] })));
    return fit ? { ...fit, pred: fit.icpt + fit.slope * x } : null;
  };
  const lines = score.map((_, i) => lineAt(i));
  const globalSpb = median(lines.filter(Boolean).map((l) => l.slope).filter((s) => s > 0));

  // unmatched / estimated runs in reading (beat) order
  const runLen = (flag) => {
    const out = new Array(n).fill(0);
    let k = 0;
    while (k < n) {
      if (!flag(order[k])) { k++; continue; }
      let e = k; while (e + 1 < n && flag(order[e + 1])) e++;
      for (let q = k; q <= e; q++) out[order[q]] = e - k + 1;
      k = e + 1;
    }
    return out;
  };
  const noOwnRun = runLen((i) => !own[i]);
  const estRun = runLen((i) => estimated[i] || !own[i]);

  // nearest trusted anchors either side in reading order (a different beat), and what they say about the span
  const trustedOrder = order.filter((i) => trusted[i]);
  const ownRate = own.filter(Boolean).length / Math.max(1, n);
  const rows = [];
  const spbOf = (i) => (lines[i]?.slope > 0 ? lines[i].slope : globalSpb);
  const gapBeats = (i) => {
    const x = score[i].onsetBeats;
    let lo = 0; let hi = distinct.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (distinct[m] <= x + 1e-9) lo = m; else hi = m - 1; }
    const g = [];
    if (lo > 0) g.push(x - distinct[lo - 1]);
    if (lo + 1 < distinct.length) g.push(distinct[lo + 1] - x);
    return g.length ? Math.min(...g) : NaN;
  };
  const heardStarts = heard.map((h) => h.start);

  for (let i = 0; i < n; i++) {
    const x = score[i].onsetBeats;
    const r = rankOf[i];
    // nearest trusted anchor strictly left / right in reading order at another beat
    let L = -1; let R = -1;
    for (let q = r - 1; q >= 0; q--) { const j = order[q]; if (trusted[j] && j !== i && score[j].onsetBeats < x - 1e-9) { L = j; break; } }
    for (let q = r + 1; q < n; q++) { const j = order[q]; if (trusted[j] && j !== i && score[j].onsetBeats > x + 1e-9) { R = j; break; } }
    const distBeats = trusted[i] ? 0 : Math.min(L >= 0 ? x - score[L].onsetBeats : Infinity, R >= 0 ? score[R].onsetBeats - x : Infinity);
    const spanBeats = L >= 0 && R >= 0 ? score[R].onsetBeats - score[L].onsetBeats : NaN;
    const spanS = L >= 0 && R >= 0 ? direct[R] - direct[L] : NaN;

    const line = lines[i];
    const t = own[i] ? direct[i] : click[i];
    const lineDev = line && Number.isFinite(t) ? (t - line.pred) * 1000 : NaN;
    const scaleMs = line ? line.scale * 1000 : NaN;
    const spb = spbOf(i);

    const j = pairIdx[i];
    const h = j !== null && j !== undefined ? heard[j] : null;
    const trk = h?.trk;
    const ioi = gapBeats(i) * spb;
    // same-pitch candidates the pairing had near this one
    let ambig = NaN; let altGap = NaN; let extrasBefore = NaN; let skipBefore = NaN; let durRatio = NaN; let gapBefore = NaN;
    if (h) {
      ambig = 0; altGap = Infinity;
      for (let q = 0; q < heard.length; q++) {
        if (q === j || heard[q].midi !== h.midi) continue;
        altGap = Math.min(altGap, Math.abs(heard[q].start - h.start));
        if (Math.abs(q - j) <= 6) ambig++;
      }
      if (!Number.isFinite(altGap)) altGap = 60;
      altGap = Math.min(altGap, 60);
      // pairs either side in reading order
      let prev = -1; for (let q = r - 1; q >= 0; q--) { const p = order[q]; if (pairIdx[p] !== null && pairIdx[p] !== undefined && pairIdx[p] < j) { prev = p; break; } }
      if (prev >= 0) { extrasBefore = j - pairIdx[prev] - 1; skipBefore = r - rankOf[prev] - 1; }
      if (j > 0) gapBefore = h.start - heard[j - 1].end;
      const expect = score[i].durBeats * spb;
      durRatio = expect > 0 ? (h.end - h.start) / expect : NaN;
    }
    // how many heard sounds start inside this note's slot (a split reads > 1, a merge reads 0)
    let nWindow = NaN;
    if (Number.isFinite(click[i]) && Number.isFinite(ioi)) {
      nWindow = 0;
      for (const s of heardStarts) if (s >= click[i] - ioi / 2 && s < click[i] + ioi / 2) nWindow++;
    }
    // monotonicity of the clicks in reading order
    let monoViol = 0;
    for (let q = r - 1; q >= 0; q--) { const p = order[q]; if (score[p].onsetBeats < x - 1e-9) { if (Number.isFinite(click[p]) && Number.isFinite(click[i])) monoViol = Math.max(0, (click[p] - click[i]) * 1000); break; } }
    // heard density around the note, in reading order
    let near = 0; let nearOwn = 0;
    for (let q = Math.max(0, r - 10); q <= Math.min(n - 1, r + 10); q++) { near++; if (own[order[q]]) nearOwn++; }
    const group = atBeat.get(Math.round(x * 1e6));

    rows.push({
      f_beat: x,
      f_midi: score[i].midi,
      f_dur_beats: score[i].durBeats,
      f_pos_frac: r / Math.max(1, n - 1),
      f_chord_n: group.length,
      f_chord_rank: group.filter((q) => score[q].midi < score[i].midi).length,
      f_has_own: own[i] ? 1 : 0,
      f_estimated: estimated[i] ? 1 : 0,
      f_demoted: own[i] && estimated[i] ? 1 : 0,
      f_verdict: verdict[i] ?? '',
      f_pitch_dist: h ? h.midi - score[i].midi : NaN,
      f_cents_abs: h ? Math.abs(h.cents ?? 0) : NaN,
      f_pair_cost: verdict[i] ? (COST[verdict[i]] ?? NaN) : NaN,
      f_pair_ambig_n: ambig,
      f_alt_gap_s: altGap,
      f_extras_before_n: extrasBefore,
      f_skip_before_n: skipBefore,
      f_heard_dur_s: h ? h.end - h.start : NaN,
      f_dur_ratio: durRatio,
      f_gap_before_s: gapBefore,
      f_conf: trk?.conf ?? NaN,
      f_rms_db: trk?.rmsDb ?? NaN,
      f_attack_rise_log: trk ? trk.riseLog : NaN,
      f_attack_off_ms: trk?.attackOffMs ?? NaN,
      f_energy_rise_db: trk?.eriseDb ?? NaN,
      f_voiced_share: trk?.voicedShare ?? NaN,
      f_line_dev_ms: lineDev,
      f_line_abs_dev_ms: Math.abs(lineDev),
      f_line_scale_ms: scaleMs,
      f_line_z: Number.isFinite(lineDev) && Number.isFinite(scaleMs) ? Math.abs(lineDev) / Math.max(40, scaleMs) : NaN,
      f_spb_s: spb,
      f_tempo_ratio: Number.isFinite(spb) && globalSpb > 0 ? spb / globalSpb : NaN,
      f_click_minus_direct_ms: own[i] && Number.isFinite(click[i]) ? (click[i] - direct[i]) * 1000 : NaN,
      f_ioi_s: ioi,
      f_n_heard_in_slot: nWindow,
      f_mono_viol_ms: monoViol,
      f_no_own_run_n: noOwnRun[i],
      f_est_run_n: estRun[i],
      f_anchor_dist_beats: distBeats,
      f_anchor_dist_ioi: Number.isFinite(distBeats) && Number.isFinite(ioi) && gapBeats(i) > 0 ? distBeats / gapBeats(i) : NaN,
      f_anchor_span_beats: spanBeats,
      f_anchor_span_s: spanS,
      f_edge: L < 0 || R < 0 ? 1 : 0,
      f_local_own_share: nearOwn / Math.max(1, near),
      f_rec_own_share: ownRate,
      f_rec_heard_per_score: heard.length / Math.max(1, n),
      f_pitch_offset: offset ?? 0,
      f_t_click_s: Number.isFinite(click[i]) ? click[i] : NaN,
      f_profile: profile,
    });
  }
  return rows;
}

export const featureColumns = (rows) => {
  const set = new Set();
  for (const r of rows) for (const k of Object.keys(r)) set.add(k);
  const ids = ['id_rec', 'id_instrument', 'id_group', 'id_split', 'id_note', 'id_row'];
  const f = [...set].filter((k) => k.startsWith('f_'));
  const y = [...set].filter((k) => k.startsWith('y_'));
  return [...ids.filter((k) => set.has(k)), ...f, ...y];
};

export function toCsv(rows) {
  const cols = featureColumns(rows);
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v * 1e6) / 1e6) : '';
    return String(v);
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n') + '\n';
}
