// One staff of a page as a level picture, and where the staves are.
//
// A port to plain arrays of finder.py, lines.py and the half of bends.py it uses, from Sheet Music Scanner
// (github.com/gregology/sheet-music-scanner-model, MIT, Copyright (c) 2026 Greg Clarke — the full notice is in
// docs/strip-reader.md). The network's picture must be made the way it was trained on: 160 px tall, the staff in the
// middle, 160/14 px to a staff space, 2 spaces kept beyond each end, 1600 px wide and padded with the paper's colour.
//
// No canvas and no OpenCV: it runs in a worker on iOS 15, which has no OffscreenCanvas. A grey picture is
// { data: Uint8Array, w, h }. A staff is five lines, top to bottom, each a list of [x, y] in pixels of that picture.

export const HEIGHT = 160;
export const WIDTH = 1600;
export const PX = HEIGHT / 14;   // pixels to a staff space
export const MARGIN = 2;         // staff spaces kept beyond each end
export const SIDE = 768;         // the staff finder's picture
export const LONG = 1024;
export const TRACE_STEP = 4;    // and the columns of it its marks are looked up in: every fourth, from the fourth
export const STEP_PX = 8;        // one step of the reader's output, in pixels of the line picture
const POINTS = 17;
const PEAK = 0.4;
const SLICE = 48;

const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  const half = s.length >> 1;
  return s.length ? (s.length % 2 ? s[half] : (s[half - 1] + s[half]) / 2) : 0;
};

// numpy.interp: clamped at both ends. `xs` ascending.
export function interp(at, xs, ys) {
  const n = xs.length;
  if (at <= xs[0]) return ys[0];
  if (at >= xs[n - 1]) return ys[n - 1];
  let lo = 0; let hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] <= at) lo = mid; else hi = mid; }
  return ys[lo] + (ys[hi] - ys[lo]) * ((at - xs[lo]) / (xs[hi] - xs[lo]));
}

/** A grey picture from RGBA pixels, by the BT.601 weights. */
export function greyOf(rgba, w, h) {
  const data = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < data.length; i++, j += 4) data[i] = Math.round(rgba[j] * 0.299 + rgba[j + 1] * 0.587 + rgba[j + 2] * 0.114);
  return { data, w, h };
}

// A picture made smaller by area averaging (cv2.INTER_AREA), or larger by bilinear.
export function resize(src, w, h) {
  const out = new Uint8Array(w * h);
  const sx = src.w / w; const sy = src.h / h;
  if (sx < 1 || sy < 1) {
    for (let y = 0; y < h; y++) {
      const fy = Math.max(0, Math.min(src.h - 1, (y + 0.5) * sy - 0.5)); const y0 = Math.floor(fy); const y1 = Math.min(src.h - 1, y0 + 1); const b = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.max(0, Math.min(src.w - 1, (x + 0.5) * sx - 0.5)); const x0 = Math.floor(fx); const x1 = Math.min(src.w - 1, x0 + 1); const a = fx - x0;
        const top = src.data[y0 * src.w + x0] * (1 - a) + src.data[y0 * src.w + x1] * a;
        const low = src.data[y1 * src.w + x0] * (1 - a) + src.data[y1 * src.w + x1] * a;
        out[y * w + x] = Math.round(top * (1 - b) + low * b);
      }
    }
    return { data: out, w, h };
  }
  // rows first into a float strip, then columns
  const cells = (n, scale, size) => Array.from({ length: n }, (_, i) => {
    const from = i * scale; const to = Math.min(size, (i + 1) * scale);
    const first = Math.floor(from); const weights = [];
    for (let k = first; k < to; k++) weights.push(Math.min(k + 1, to) - Math.max(k, from));
    const sum = weights.reduce((a, b) => a + b, 0);
    return { first, weights: weights.map((v) => v / sum) };
  });
  const xs = cells(w, sx, src.w); const ys = cells(h, sy, src.h);
  const acc = new Float32Array(w);
  for (let y = 0; y < h; y++) {
    acc.fill(0);
    const row = ys[y];
    for (let k = 0; k < row.weights.length; k++) {
      const base = (row.first + k) * src.w; const wy = row.weights[k];
      for (let x = 0; x < w; x++) {
        const c = xs[x]; let v = 0;
        for (let q = 0; q < c.weights.length; q++) v += src.data[base + c.first + q] * c.weights[q];
        acc[x] += v * wy;
      }
    }
    for (let x = 0; x < w; x++) out[y * w + x] = Math.round(acc[x]);
  }
  return { data: out, w, h };
}

/** The staff's middle line, one staff space as a step down the page, and how far along the staff each point is. */
export function staffPath(lines) {
  const top = lines[0]; const bottom = lines[lines.length - 1];
  const middle = top.map((p, i) => [(p[0] + bottom[i][0]) / 2, (p[1] + bottom[i][1]) / 2]);
  const down = top.map((p, i) => [(bottom[i][0] - p[0]) / 4, (bottom[i][1] - p[1]) / 4]);
  const space = down.map((d) => Math.hypot(d[0], d[1]));
  const along = [0];
  for (let i = 1; i < middle.length; i++) {
    const step = Math.hypot(middle[i][0] - middle[i - 1][0], middle[i][1] - middle[i - 1][1]);
    along.push(along[i - 1] + step / ((space[i] + space[i - 1]) / 2));
  }
  return { middle, down, along, space };
}

/** How much a line too long for the picture is squeezed, 1 for nearly every line. */
export function squeezeOf(along) {
  return Math.min(1, WIDTH / Math.round((along[along.length - 1] + 2 * MARGIN) * PX));
}

/** The level picture of one staff: { data (HEIGHT x WIDTH), columns }. */
export function straighten(photo, lines) {
  const { middle, down, along, space } = staffPath(lines);
  const last = along.length - 1;
  let columns = Math.max(1, Math.round((along[last] + 2 * MARGIN) * PX));
  const cx = new Float64Array(columns); const cy = new Float64Array(columns);
  const dx = new Float64Array(columns); const dy = new Float64Array(columns);
  const follow = (values, k, at) => {
    if (at < 0) return values[0][k] + at * ((values[1][k] - values[0][k]) / Math.max(along[1], 1e-9));
    if (at > along[last]) return values[last][k] + (at - along[last]) * ((values[last][k] - values[last - 1][k]) / Math.max(along[last] - along[last - 1], 1e-9));
    let lo = 0; let hi = last;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (along[mid] <= at) lo = mid; else hi = mid; }
    const span = along[hi] - along[lo];
    return values[lo][k] + (values[hi][k] - values[lo][k]) * (span > 0 ? (at - along[lo]) / span : 0);
  };
  for (let c = 0; c < columns; c++) {
    const at = c / PX - MARGIN;
    cx[c] = follow(middle, 0, at); cy[c] = follow(middle, 1, at);
    dx[c] = follow(down, 0, at); dy[c] = follow(down, 1, at);
  }
  const lowRow = (0.5 - HEIGHT / 2) / PX; const highRow = (HEIGHT - 0.5 - HEIGHT / 2) / PX;
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (let c = 0; c < columns; c++) for (const r of [lowRow, highRow]) {
    const x = cx[c] + r * dx[c]; const y = cy[c] + r * dy[c];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  x0 = Math.max(Math.floor(x0) - 2, 0); y0 = Math.max(Math.floor(y0) - 2, 0);
  x1 = Math.min(Math.ceil(x1) + 3, photo.w); y1 = Math.min(Math.ceil(y1) + 3, photo.h);
  const picture = new Uint8Array(HEIGHT * WIDTH);
  if (!(x1 > x0 && y1 > y0)) { picture.fill(255); return { data: picture, columns: 0 }; }
  const hist = new Uint32Array(256); let count = 0;
  for (let y = y0; y < y1; y += 4) for (let x = x0; x < x1; x += 4) { hist[photo.data[y * photo.w + x]] += 1; count += 1; }
  const paper = percentile(hist, count, 0.8);
  let patch = photo; let ox = 0; let oy = 0; let scale = 1;
  const shrink = median(space) / PX;
  if (shrink > 1.3) {
    const pw = x1 - x0; const ph = y1 - y0;
    const cut = new Uint8Array(pw * ph);
    for (let y = 0; y < ph; y++) cut.set(photo.data.subarray((y0 + y) * photo.w + x0, (y0 + y) * photo.w + x1), y * pw);
    scale = 1 / shrink;
    patch = resize({ data: cut, w: pw, h: ph }, Math.max(1, Math.round(pw * scale)), Math.max(1, Math.round(ph * scale)));
    ox = x0; oy = y0;
  }
  const at = (x, y) => (x < 0 || y < 0 || x >= patch.w || y >= patch.h ? paper : patch.data[y * patch.w + x]);
  let line = new Uint8Array(HEIGHT * columns);
  for (let r = 0; r < HEIGHT; r++) {
    const row = (r + 0.5 - HEIGHT / 2) / PX;
    for (let c = 0; c < columns; c++) {
      const fx = (cx[c] + row * dx[c] - ox + 0.5) * scale - 0.5; const fy = (cy[c] + row * dy[c] - oy + 0.5) * scale - 0.5;
      const ix = Math.floor(fx); const iy = Math.floor(fy); const a = fx - ix; const b = fy - iy;
      line[r * columns + c] = Math.round((at(ix, iy) * (1 - a) + at(ix + 1, iy) * a) * (1 - b) + (at(ix, iy + 1) * (1 - a) + at(ix + 1, iy + 1) * a) * b);
    }
  }
  if (columns > WIDTH) {
    line = resize({ data: line, w: columns, h: HEIGHT }, WIDTH, HEIGHT).data;
    columns = WIDTH;
  }
  picture.fill(paper);
  for (let r = 0; r < HEIGHT; r++) picture.set(line.subarray(r * columns, (r + 1) * columns), r * WIDTH);
  return { data: picture, columns };
}

// int(numpy.percentile(values, 100 * p)) off a histogram
function percentile(hist, count, p) {
  const rank = p * (count - 1);
  const pick = (k) => { let n = 0; for (let v = 0; v < 256; v++) { n += hist[v]; if (n > k) return v; } return 255; };
  const lo = pick(Math.floor(rank)); const hi = pick(Math.ceil(rank));
  return Math.floor(lo + (hi - lo) * (rank - Math.floor(rank)));
}

// Staff lines kept, notes taken away: a 31 px wide morphological opening of the ink, row by row.
function opened(picture) {
  const R = 15; const out = new Float32Array(HEIGHT * WIDTH);
  const ink = new Float32Array(WIDTH); const low = new Float32Array(WIDTH);
  const slide = (from, to, better) => { // sliding extreme over +-R, the outside ignored
    const queue = new Int32Array(WIDTH); let head = 0; let tail = 0;
    for (let x = 0; x < WIDTH + R; x++) {
      if (x < WIDTH) { while (tail > head && !better(from[queue[tail - 1]], from[x])) tail -= 1; queue[tail++] = x; }
      const c = x - R;
      if (c >= 0) { while (queue[head] < c - R) head += 1; to[c] = from[queue[head]]; }
    }
  };
  for (let r = 0; r < HEIGHT; r++) {
    for (let x = 0; x < WIDTH; x++) ink[x] = 255 - picture[r * WIDTH + x];
    slide(ink, low, (a, b) => a < b);
    slide(low, out.subarray(r * WIDTH, (r + 1) * WIDTH), (a, b) => a > b);
  }
  return out;
}

const range = (from, to, step) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
const SIZES = range(0.88, 1.12, 0.01);

/** Where the staff really runs in a line picture, slice by slice: { centres, shifts (spaces), sizes (share) }. */
export function followStaff(picture, columns, tries) {
  const flat = opened(picture);
  const mid = HEIGHT / 2 - 0.5;
  const centres = []; const profiles = [];
  for (let left = 0; left < columns - SLICE; left += SLICE) {
    const p = new Float64Array(HEIGHT); let most = 0;
    for (let r = 0; r < HEIGHT; r++) {
      let sum = 0; for (let x = left; x < left + SLICE; x++) sum += flat[r * WIDTH + x];
      p[r] = sum / SLICE; if (p[r] > most) most = p[r];
    }
    if (most >= 20) { centres.push(left + SLICE / 2); profiles.push(p); }
  }
  if (!centres.length) return { centres: [], shifts: [], sizes: [] };
  const look = (p, at) => {
    if (at <= 0) return p[0]; if (at >= HEIGHT - 1) return p[HEIGHT - 1];
    const i = Math.floor(at); return p[i] + (p[i + 1] - p[i]) * (at - i);
  };
  const score = (p, shift, size) => {
    const c = mid + shift * PX; let low = Infinity; let between = 0;
    for (let k = -2; k <= 2; k++) { const v = look(p, c + size * k * PX); if (v < low) low = v; }
    for (let k = 0; k < 4; k++) between += look(p, c + size * (k - 1.5) * PX);
    return low - between / 4;
  };
  const n = tries.length;
  let total = tries.map((t) => score(profiles[0], t, 1));
  const back = [];
  for (let s = 1; s < profiles.length; s++) {
    const next = new Array(n); const ptr = new Int32Array(n);
    for (let j = 0; j < n; j++) {
      let best = -Infinity; let arg = 0;
      for (let i = 0; i < n; i++) {
        const step = Math.abs(tries[i] - tries[j]);
        if (step > 0.3 + 1e-9) continue;
        const v = total[i] - 40 * step; if (v > best) { best = v; arg = i; }
      }
      next[j] = best + score(profiles[s], tries[j], 1); ptr[j] = arg;
    }
    back.push(ptr); total = next;
  }
  let at = total.indexOf(Math.max(...total)); const path = [at];
  for (let s = back.length - 1; s >= 0; s--) { at = back[s][at]; path.push(at); }
  path.reverse();
  const shifts = path.map((i) => tries[i]);
  const sizes = profiles.map((p, s) => {
    let best = -Infinity; let size = 1;
    for (const t of tries) { if (Math.abs(t - shifts[s]) > 0.15) continue; for (const z of SIZES) { const v = score(p, t, z); if (v > best) { best = v; size = z; } } }
    return size;
  });
  return { centres, shifts, sizes, strength: profiles.map((p, s) => score(p, shifts[s], sizes[s])) };
}

/** The staff's lines moved to where the photo shows them: widely first, then to a hundredth of a space. */
export function refine(photo, lines) {
  let out = lines;
  for (const tries of [range(-2, 2, 0.05), range(-0.3, 0.3, 0.01)]) {
    const { data, columns } = straighten(photo, out);
    const { centres, shifts, sizes } = followStaff(data, columns, tries);
    if (centres.length < 3) break;
    const { middle, down, along } = staffPath(out);
    const squeeze = squeezeOf(along);
    const moved = middle.map((m, i) => {
      const x = (along[i] + MARGIN) * PX * squeeze;
      const shift = interp(x, centres, shifts); const size = interp(x, centres, sizes);
      return { c: [m[0] + shift * down[i][0], m[1] + shift * down[i][1]], size, d: down[i] };
    });
    out = [0, 1, 2, 3, 4].map((k) => moved.map(({ c, size, d }) => [c[0] + (k - 2) * size * d[0], c[1] + (k - 2) * size * d[1]]));
  }
  return out;
}

/** The staff finder's picture of a page, as the network takes it (paper near +1), and the scale it was shrunk by. */
export function finderPicture(photo) {
  const scale = Math.min(SIDE / photo.w, LONG / photo.h);
  const small = resize(photo, Math.max(1, Math.round(photo.w * scale)), Math.max(1, Math.round(photo.h * scale)));
  const seen = [];
  for (let y = 0; y < small.h; y += 4) for (let x = 0; x < small.w; x += 4) seen.push(small.data[y * small.w + x]);
  const pad = Math.floor(median(seen));
  const input = new Float32Array(LONG * SIDE).fill(pad / 127.5 - 1);
  for (let y = 0; y < Math.min(LONG, small.h); y++) for (let x = 0; x < Math.min(SIDE, small.w); x++) input[y * SIDE + x] = small.data[y * small.w + x] / 127.5 - 1;
  return { input, scale };
}

// THE FINDER IN BANDS (memory). The staff finder is fully convolutional, and its activations at the whole 1024 x 768 picture
// are about 0.5 GB of WASM heap. Run in bands of FINDER_BAND rows with FINDER_MARGIN rows of context on both sides (320
// rows at once instead of 1024) its marks come out bit for bit the same: checked in onnxruntime on a vector page and a soft
// photograph at 128/96 (identical), and NOT identical at margins of 64 (receptive field), so the margin stays at 96.
// Needs the finder with a free height (tools/strip-reader-models.py); the static one fails on a band and runs whole.
export const FINDER_BAND = 128;
export const FINDER_MARGIN = 96;

/**
 * `run(rows, from, to)` gets the picture's rows from..to (rows x SIDE floats, row-major) and answers a 3 x (to - from) x SIDE
 * array (planes of the marks). Returns the 3 x LONG x SIDE marks of the whole picture, `traceStaves`' input.
 */
export async function inBands(input, run, rowsAll = LONG, width = SIDE, band = FINDER_BAND, margin = FINDER_MARGIN) {
  const out = new Float32Array(3 * rowsAll * width);
  for (let y = 0; y < rowsAll; y += band) {
    const y1 = Math.min(rowsAll, y + band);
    const from = Math.max(0, y - margin);
    const to = Math.min(rowsAll, y1 + margin);
    const got = await run(input.subarray(from * width, to * width), from, to);
    const h = to - from;
    for (let c = 0; c < 3; c++) out.set(got.subarray((c * h + (y - from)) * width, (c * h + (y1 - from)) * width), (c * rowsAll + y) * width);
  }
  return out;
}

/** The error of a finder that wants another input shape (fixed height), as opposed to memory or anything else. */
export const isShapeError = (err) => /dimension|shape|rank/i.test(String(err?.message ?? err));

/** The marks of the whole picture in bands; only a shape complaint falls back to the whole picture at once (about 3x the memory), any other error goes on up. */
export async function marksOf(input, runBand, runWhole) {
  try { return await inBands(input, runBand); } catch (err) {
    if (!isShapeError(err)) throw err;
    return runWhole();
  }
}

/** Each staff the finder's marks show, as five lines of points in the page's own pixels, top to bottom. `out` = 3 x LONG x SIDE. */
export function traceStaves(out, scale, step = TRACE_STEP) {
  const size = LONG * SIDE;
  const sig = (v) => 1 / (1 + Math.exp(-v));
  const staves = [];
  for (let x = step; x < SIDE - step; x += step) {
    const col = new Float64Array(LONG);
    for (let y = 0; y < LONG; y++) col[y] = sig(out[size + y * SIDE + x]);
    for (let y = 1; y < LONG - 1; y++) {
      const b = col[y];
      if (!(b >= PEAK && b >= col[y - 1] && b > col[y + 1] && out[y * SIDE + x] > 0)) continue;
      const a = col[y - 1]; const c = col[y + 1]; const curve = a - 2 * b + c;
      const fine = curve < 0 ? y + (0.5 * (a - c)) / curve : y;
      const gap = Math.exp(out[2 * size + y * SIDE + x]);
      let best = null; let distance = 0.6 * gap;
      for (const staff of staves) {
        const [lx, ly, lg] = staff[staff.length - 1];
        if (!(x - lx > 0 && x - lx <= Math.max(8 * lg, 3 * step))) continue;
        const four = staff[staff.length - 4];
        const slope = four ? (ly - four[1]) / (lx - four[0]) : 0;
        const off = Math.abs(fine - (ly + slope * (x - lx)));
        if (off < distance) { best = staff; distance = off; }
      }
      if (best) best.push([x, fine, gap]); else staves.push([[x, fine, gap]]);
    }
  }
  const found = [];
  for (const staff of staves) {
    const xs = staff.map((p) => p[0]);
    const last = xs[xs.length - 1];
    if (last - xs[0] < 12 * median(staff.map((p) => p[2]))) continue;
    const ys = staff.map((_, i) => median(staff.slice(Math.max(0, i - 2), i + 3).map((p) => p[1])));
    const gaps = staff.map((_, i) => median(staff.slice(Math.max(0, i - 4), i + 5).map((p) => p[2])));
    const at = Array.from({ length: POINTS }, (_, i) => xs[0] + ((last - xs[0]) * i) / (POINTS - 1));
    const y = at.map((v) => interp(v, xs, ys)); const g = at.map((v) => interp(v, xs, gaps));
    const pts = at.map((v, i) => {
      const i0 = Math.max(0, i - 1); const i1 = Math.min(POINTS - 1, i + 1);
      const slope = (y[i1] - y[i0]) / (at[i1] - at[i0]);
      const len = Math.sqrt(1 + slope * slope);
      return { x: v, y: y[i], g: g[i], n: [-slope / len, 1 / len] };
    });
    found.push([0, 1, 2, 3, 4].map((k) => pts.map((p) => [(p.x + (k - 2) * p.g * p.n[0]) / scale, (p.y + (k - 2) * p.g * p.n[1]) / scale])));
  }
  const mean = (lines) => lines[2].reduce((s, p) => s + p[1], 0) / lines[2].length;
  return found.sort((a, b) => mean(a) - mean(b));
}

/**
 * A staff the app's own reader found (scan-read.js: five lines sampled at `strips` places across the page, as fractions
 * of its height), as five lines of points in `photo`'s pixels. The app's lines run the whole width of the page, so the
 * ends are found in the ink: the slices of the strip where five dark lines with light between them really are.
 */
export function appStaff(photo, staff, strips) {
  const n = staff.lines[0].length;
  const whole = staff.lines.map((line) => line.map((y, s) => [((s + 0.5) / strips) * photo.w, y * photo.h]));
  // nearly a full page width can be longer than the picture: look at it in two halves
  const halves = [[0, Math.ceil(n / 2) + 1], [Math.floor(n / 2) - 1, n]];
  let from = Infinity; let to = -Infinity;
  for (const [a, b] of halves) {
    const part = whole.map((line) => line.slice(a, b));
    const { data, columns } = straighten(photo, part);
    const { centres, strength } = followStaff(data, columns, range(-0.6, 0.6, 0.05));
    if (!centres.length) continue;
    const { along, middle } = staffPath(part);
    const squeeze = squeezeOf(along);
    const strong = median(strength.filter((v) => v > 0)) * 0.35;
    centres.forEach((c, i) => {
      if (!(strength[i] > Math.max(4, strong))) return;
      const spread = (px) => interp(px / squeeze / PX - MARGIN, along, middle.map((m) => m[0]));
      const l = spread(c - SLICE / 2); const r = spread(c + SLICE / 2);
      if (l < from) from = l; if (r > to) to = r;
    });
  }
  // the first slice is mostly clef, which is no staff line: the app's own left end says how much further it goes
  const edge = staff.edge == null ? null : staff.edge * photo.w;
  if (edge !== null && edge < from && from - edge < 12 * staff.space * photo.h) from = edge;
  if (!(to - from > 0.2 * photo.w)) { from = whole[0][0][0]; to = whole[0][n - 1][0]; }
  const at = Array.from({ length: POINTS }, (_, i) => from + ((to - from) * i) / (POINTS - 1));
  return whole.map((line) => { const xs = line.map((p) => p[0]); const ys = line.map((p) => p[1]); return at.map((x) => [x, interp(x, xs, ys)]); });
}

/** Where a step of the reader's output and a place on the staff fall on the page, in pixels of the page. */
export function placeOf(lines, step, place) {
  const { middle, down, along } = staffPath(lines);
  const at = ((step + 0.5) * STEP_PX) / squeezeOf(along) / PX - MARGIN;
  const pick = (values, k) => interp(at, along, values.map((v) => v[k]));
  const dx = pick(down, 0); const dy = pick(down, 1);
  const off = (4 - place) / 2;
  return { x: pick(middle, 0) + off * dx, y: pick(middle, 1) + off * dy, space: Math.hypot(dx, dy) };
}

/**
 * THE TALLEST STROKE AT A LINE'S OPENING, in a level picture from `straighten`: of the columns from the picture's left
 * end to `reach` staff spaces past the staff's start, the longest unbroken run of ink up and down, as { top, bottom } in
 * staff spaces above the staff's middle (the top line is at 2, the bottom line at -2), or null. Staff lines are ink, so
 * a stroke that crosses them runs on; a gap of one pixel is closed, and two neighbouring columns are read as one, for a
 * blurred or slightly slanted stroke. Ink is what is darker than half way from the paper (the picture's middle value)
 * to its darkest hundredth. `squeeze` as squeezeOf gives it, for a line squeezed to fit the picture.
 * What it is for: a C clef stands on two upright bars as tall as the clef, four spaces, and a tenor clef's run from the
 * second line to a space above the top line (strip-merge.js, openingsHold). Nothing else at a line's opening is that tall
 * there: a barline stops at the top line, a sharp is under three spaces, a stem ends near the middle line.
 */
export function openingStroke(data, squeeze = 1, reach = 2) {
  const ink = inkLevel(data);
  if (ink === null) return null; // no ink to speak of
  const columns = Math.min(WIDTH - 1, Math.round((MARGIN + reach) * PX * squeeze));
  let best = null;
  for (let c = 0; c < columns; c++) {
    let start = -1; let gap = 0;
    for (let r = 0; r <= HEIGHT; r++) {
      const dark2 = r < HEIGHT && Math.min(data[r * WIDTH + c], data[r * WIDTH + c + 1]) < ink;
      if (dark2) { if (start < 0) start = r; gap = 0; continue; }
      if (start < 0) continue;
      gap += 1;
      if (gap > 1 || r === HEIGHT) {
        const end = r - gap + 1; // first row after the run
        if (!best || end - start > best.rows) best = { rows: end - start, start, end };
        start = -1; gap = 0;
      }
    }
  }
  if (!best) return null;
  const round = (v) => Math.round(v * 100) / 100;
  return { top: round((HEIGHT / 2 - best.start) / PX), bottom: round((HEIGHT / 2 - best.end) / PX) };
}

// ink is what is darker than half way from the paper (the picture's middle value) to its darkest hundredth; null: no ink
function inkLevel(data) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 7) hist[data[i]] += 1;
  const count = Math.ceil(data.length / 7);
  let dark = -1; let paper = 255;
  for (let v = 0, seen = 0; v < 256; v++) {
    seen += hist[v];
    if (dark < 0 && seen > 0.01 * count) dark = v;
    if (seen > 0.5 * count) { paper = v; break; }
  }
  return paper - dark > 40 ? (paper + Math.max(dark, 0)) / 2 : null;
}

/**
 * THE MARKS OF A KEY SIGNATURE, WHERE THEY STAND UP AND DOWN, in a level picture from `straighten`, between columns
 * `from` and `to`. The reader says `key-3b` and not where the flats stand; where they stand is fixed by the clef (a
 * flat B sits on the middle line under a treble clef, on the second line under a bass clef, in the second space under
 * an alto clef), so the signature is a witness to the clef that is printed two to four spaces further in than the clef
 * itself, past where a page cut through the clef has lost it (strip-merge.js, signatureSays).
 * The staff lines are taken out (a row near where a line should be, inked across most of the window, keeps only the
 * pixels with ink just above and below it: a stroke that crosses the line), and the rest is cut into upright pieces
 * where they do not touch (see below). Each piece: { x, top, bottom, wide }, `x` its middle in staff spaces from the
 * picture's left end (along the staff, squeeze undone), `top`/`bottom` its ink's extent and `wide` the middle of its
 * widest rows, in staff spaces above the staff's middle (the top line at 2), as openingStroke. [] where nothing is.
 */
const SIG_ONE = 1.05; const SIG_WIDE = 1.6; const SIG_TALL = 6;
export function signatureMarks(data, squeeze = 1, from = 0, to = WIDTH) {
  const ink = inkLevel(data);
  if (ink === null) return [];
  const c0 = Math.max(0, Math.floor(from)); const c1 = Math.min(WIDTH, Math.ceil(to));
  if (c1 - c0 < 3) return [];
  const dark = (r, c) => data[r * WIDTH + c] < ink;
  // the staff's rows: near each of the five lines, the rows inked across more than half the window
  const staffRow = new Uint8Array(HEIGHT);
  for (let k = -2; k <= 2; k++) {
    const y = HEIGHT / 2 - 0.5 + k * PX;
    for (let r = Math.max(0, Math.round(y) - 3); r <= Math.min(HEIGHT - 1, Math.round(y) + 3); r++) {
      let n = 0; for (let c = c0; c < c1; c++) if (dark(r, c)) n += 1;
      if (n > 0.5 * (c1 - c0)) staffRow[r] = 1;
    }
  }
  const inked = (r, c) => {
    if (!dark(r, c)) return false;
    if (!staffRow[r]) return true;
    let up = r; while (up > 0 && staffRow[up]) up -= 1;
    let dn = r; while (dn < HEIGHT - 1 && staffRow[dn]) dn += 1;
    return dark(up, c) && dark(dn, c);
  };
  // the ink in pieces that touch (eight ways round), then pieces that stand over one another for at least half the
  // narrower one's width taken as one mark (a sharp or a flat the staff lines' removal cut in two): kerned flats, whose
  // bowl reaches under the next one's stem, overlap less than that and stay apart
  const W = c1 - c0; const label = new Int32Array(HEIGHT * W).fill(-1);
  const boxes = [];
  for (let r = 0; r < HEIGHT; r++) for (let c = 0; c < W; c++) {
    if (label[r * W + c] >= 0 || !inked(r, c0 + c)) continue;
    const id = boxes.length; const box = { l: c, r: c, t: r, b: r, px: [] };
    const stack = [r * W + c]; label[r * W + c] = id;
    while (stack.length) {
      const at = stack.pop(); const y = Math.floor(at / W); const x = at - y * W;
      box.px.push(at); box.l = Math.min(box.l, x); box.r = Math.max(box.r, x); box.t = Math.min(box.t, y); box.b = Math.max(box.b, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy; const xx = x + dx;
        if (yy < 0 || yy >= HEIGHT || xx < 0 || xx >= W || label[yy * W + xx] >= 0 || !inked(yy, c0 + xx)) continue;
        label[yy * W + xx] = id; stack.push(yy * W + xx);
      }
    }
    boxes.push(box);
  }
  boxes.sort((a, b) => a.l - b.l);
  const marks = [];
  for (const box of boxes) {
    const same = marks.find((m) => Math.min(m.r, box.r) - Math.max(m.l, box.l) + 1 >= 0.5 * Math.min(m.r - m.l + 1, box.r - box.l + 1));
    if (same) { same.l = Math.min(same.l, box.l); same.r = Math.max(same.r, box.r); same.t = Math.min(same.t, box.t); same.b = Math.max(same.b, box.b); for (const q of box.px) same.px.push(q); } // a loop: a spread of a big piece's pixels overflows the argument limit
    else marks.push({ ...box, px: [...box.px] });
  }
  const round = (v) => Math.round(v * 100) / 100;
  const up = (r) => round((HEIGHT / 2 - 0.5 - r) / PX);
  // ACCIDENTALS THAT TOUCH. Sharps in a signature are set close and staggered, and two or three of them can touch and
  // come out as one piece (looked at on LilyPond's seven sharps: pieces 2.1 spaces wide, 4.2 tall). A piece wider than
  // SIG_WIDE spaces and no taller than SIG_TALL is cut into as many equal pieces as accidentals fit across it (one is
  // SIG_ONE wide), each read off the middle half of its columns. A clef that comes out this way only adds pieces that
  // must then fall at the places of a whole signature to say anything (strip-merge.js, signatureSays).
  const one = SIG_ONE * PX * squeeze;
  const parts = [];
  for (const m of marks.sort((a, b) => a.l - b.l)) {
    const wide = m.r - m.l + 1; const tall = (m.b - m.t + 1) / PX;
    const k = wide > SIG_WIDE * PX * squeeze && tall <= SIG_TALL ? Math.max(1, Math.round(wide / one)) : 1;
    if (k === 1) { parts.push({ ...m, split: false }); continue; }
    for (let q = 0; q < k; q++) {
      const l = m.l + (q * wide) / k; const r = m.l + ((q + 1) * wide) / k - 1;
      const cl = l + (r - l) / 4; const cr = r - (r - l) / 4;
      const px = m.px.filter((at) => { const x = at % W; return x >= cl && x <= cr; });
      if (!px.length) continue;
      const ys = px.map((at) => Math.floor(at / W));
      parts.push({ l: Math.round(l), r: Math.round(r), t: Math.min(...ys), b: Math.max(...ys), px, split: true });
    }
  }
  const pieces = parts.map((m) => {
    const width = new Uint16Array(HEIGHT);
    for (const at of m.px) width[Math.floor(at / W)] += 1;
    let most = 0; for (let r = m.t; r <= m.b; r++) most = Math.max(most, width[r]);
    let sum = 0; let n = 0; for (let r = m.t; r <= m.b; r++) if (width[r] >= 0.8 * most) { sum += r; n += 1; }
    return { x: round(((c0 + (m.l + m.r) / 2) / squeeze) / PX), top: up(m.t), bottom: up(m.b), wide: up(sum / n), w: round((m.r - m.l + 1) / squeeze / PX), ...(m.split ? { split: true } : {}) };
  });
  return pieces;
}
