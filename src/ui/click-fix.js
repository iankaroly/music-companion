// The two-tap fix for a note whose place in the recording the app is not sure of.
//
// Tap 1 is the note on the page (score-view.js hands it here). Tap 2 is the right place on this strip, which
// is the take drawn as a loudness outline with the app's guess marked on it. The pair goes back to the review
// as a pin and the alignment is solved again around it (analysis/click-correction.js). Everything runs on the
// device; nothing here knows what an instrument is.
//
// THE STRIP SCROLLS, AT A FIXED SCALE. A whole three-minute take squeezed into a phone's width is half a second
// to the pixel, and a finger cannot say where a quaver starts to half a second. So the strip is PX_PER_SECOND
// pixels to the second (more for a take too short to fill it), opens centred on the app's guess, and is slid
// sideways with a thumb like any other overflowing row. A tap is a click, which a scroll is not, so scrolling
// never sets anything. Only the part on screen is drawn: a ten-minute take is a track 42000px wide and no
// canvas can be that.
//
// KEYBOARD AND SCREEN READER: the strip is a slider (arrows move a tenth of a second, shift a second, Enter or
// Space sets the place). A finger sets the place by tapping it. The sentence above is a live region, so the
// result of a tap is said as well as shown.

import { PEAKS_PER_SECOND } from '../analysis/click-correction.js';
import { palette } from './theme.js';

export const PX_PER_SECOND = 70;

export function formatClock(t) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

// A PRESS ON ANOTHER NOTE takes back the QUESTION the strip asks (it names the note it was opened on, and stayed open over
// the next presses saying so: wave 3 ui-check, notation-old-390-dark-press9.png), and leaves an ANSWER alone: the strip
// that says a fix was made keeps Undo within reach (wave 3 codefix review: closing it too lost Undo on the next press).
export function closeQuestionOf(fix) {
  if (fix?.asking) fix.hide();
}

export function createClickFix(host) {
  const root = document.createElement('div');
  root.id = 'click-fix';
  root.hidden = true;
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Fix where a note is in the recording');
  root.innerHTML = `
    <p class="click-fix-say" role="status" aria-live="polite"></p>
    <div class="click-fix-line" tabindex="0" role="slider" aria-label="Place in the recording">
      <div class="click-fix-track">
        <canvas aria-hidden="true"></canvas>
        <span class="click-fix-guess" aria-hidden="true"></span>
        <span class="click-fix-set" aria-hidden="true"></span>
      </div>
    </div>
    <div class="click-fix-row">
      <button type="button" class="ctl click-fix-undo">Undo</button>
      <button type="button" class="ctl click-fix-close">Done</button>
    </div>`;
  host.after(root);

  const say = root.querySelector('.click-fix-say');
  const line = root.querySelector('.click-fix-line');
  const track = root.querySelector('.click-fix-track');
  const canvas = root.querySelector('canvas');
  const guess = root.querySelector('.click-fix-guess');
  const setMark = root.querySelector('.click-fix-set');
  const undoBtn = root.querySelector('.click-fix-undo');
  const closeBtn = root.querySelector('.click-fix-close');

  let ask = null;            // the question being asked: { label, estimate, duration, peaks, onSet }
  let cursor = 0;            // where the keyboard is
  let pps = PX_PER_SECOND;   // pixels per second of the track as laid out now
  let handlers = { onUndo: null, canUndo: () => false };
  let frame = 0;

  const xOf = (t) => t * pps;
  const tOf = (x) => Math.min(ask.duration, Math.max(0, x / pps));

  function layout() {
    // a short take still fills the strip: the scale stretches rather than leaving a blank tail
    pps = Math.max(PX_PER_SECOND, line.clientWidth / Math.max(0.1, ask.duration));
    track.style.width = `${Math.ceil(ask.duration * pps)}px`;
    guess.style.left = `${xOf(Number.isFinite(ask.estimate) ? ask.estimate : 0)}px`;
    guess.hidden = !Number.isFinite(ask.estimate);
    setMark.style.left = `${xOf(cursor)}px`;
  }

  // Only what is on screen: the canvas is as wide as the strip and is slid along the track by its scroll.
  function draw() {
    frame = 0;
    if (!ask || root.hidden) return;
    const w = Math.max(1, Math.round(line.clientWidth));
    const h = Math.max(1, Math.round(line.clientHeight));
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr; canvas.height = h * dpr;
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    }
    const left = line.scrollLeft;
    canvas.style.left = `${left}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const colours = palette();
    const peaks = ask.peaks;
    // one 2px bar per 3px column: the loudest of the outline buckets under it
    ctx.fillStyle = colours.muted || '#888';
    for (let x = 0; x < w; x += 3) {
      const t0 = (left + x) / pps; const t1 = (left + x + 3) / pps;
      if (t0 > ask.duration) break;
      let m = 0;
      for (let b = Math.floor(t0 * PEAKS_PER_SECOND); b <= Math.floor(t1 * PEAKS_PER_SECOND) && b < peaks.length; b++) if (peaks[b] > m) m = peaks[b];
      const bh = Math.max(2, m * (h - 18));
      ctx.fillRect(x, (h - 12 - bh) / 2, 2, bh);
    }
    // a tick every second, a number every five: the scale a finger is choosing on
    ctx.font = '10px system-ui, sans-serif';
    ctx.textBaseline = 'bottom';
    const first = Math.floor(left / pps); const last = Math.ceil((left + w) / pps);
    for (let sec = first; sec <= last; sec++) {
      const x = sec * pps - left;
      ctx.globalAlpha = 0.5;
      ctx.fillRect(x, h - (sec % 5 === 0 ? 11 : 5), 1, sec % 5 === 0 ? 5 : 3);
      ctx.globalAlpha = 0.85;
      if (sec % 5 === 0 && sec >= 0) ctx.fillText(formatClock(sec).replace(/\.0$/, ''), x + 3, h - 1);
    }
    ctx.globalAlpha = 1;
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(draw); };

  function refreshUndo() { undoBtn.disabled = !handlers.canUndo(); }
  function describe(t) {
    line.setAttribute('aria-valuenow', String(Math.round(t * 10) / 10));
    line.setAttribute('aria-valuetext', formatClock(t));
  }
  function reveal(t) {
    const x = xOf(t);
    if (x < line.scrollLeft + 24 || x > line.scrollLeft + line.clientWidth - 24) {
      line.scrollLeft = Math.max(0, x - line.clientWidth / 2);
    }
  }

  function commit(t) {
    if (!ask) return;
    const done = ask;
    ask = null;
    done.onSet(t);
  }

  // A click, not a pointerup: a scroll ends in a pointerup too and must set nothing.
  line.addEventListener('click', (e) => {
    // a tap on the review's page opens the full-screen reader (score-tab.js); a tap here is not asking for that
    e.stopPropagation();
    if (!ask) return;
    const box = line.getBoundingClientRect();
    // the track starts inside the border
    commit(tOf(e.clientX - box.left - line.clientLeft + line.scrollLeft));
  });
  line.addEventListener('scroll', schedule, { passive: true });
  line.addEventListener('keydown', (e) => {
    if (!ask) return;
    const step = e.shiftKey ? 1 : 0.1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') cursor = Math.min(ask.duration, cursor + step);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') cursor = Math.max(0, cursor - step);
    else if (e.key === 'Home') cursor = 0;
    else if (e.key === 'End') cursor = ask.duration;
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); commit(cursor); return; }
    else return;
    e.preventDefault();
    setMark.hidden = false;
    setMark.style.left = `${xOf(cursor)}px`;
    reveal(cursor);
    describe(cursor);
  });
  undoBtn.addEventListener('click', () => handlers.onUndo?.());
  closeBtn.addEventListener('click', () => api.hide());
  window.addEventListener('resize', () => { if (ask && !root.hidden) { layout(); schedule(); } });

  const api = {
    root,
    get open() { return !root.hidden; },
    get asking() { return !!ask; },
    // Wire the undo stack the review owns.
    bind({ onUndo, canUndo }) { handlers = { onUndo, canUndo }; refreshUndo(); },
    // Tap 2 is awaited. `peaks` is the take's outline (click-correction.js: peaksOf at PEAKS_PER_SECOND);
    // `estimate` is the app's guess in seconds.
    ask({ label, estimate, duration, peaks, onSet }) {
      ask = { label, estimate, duration, peaks, onSet };
      root.hidden = false;
      root.dataset.state = 'asking';
      say.textContent = `${label}: the app is not sure where this note is. Tap the right place on the recording`
        + ' (slide it sideways to find it); the dashed line is the app’s guess.';
      cursor = Number.isFinite(estimate) ? estimate : 0;
      line.setAttribute('aria-valuemin', '0');
      line.setAttribute('aria-valuemax', String(Math.round(duration * 10) / 10));
      describe(cursor);
      setMark.hidden = true;
      refreshUndo();
      layout();
      line.scrollLeft = Math.max(0, xOf(cursor) - line.clientWidth / 2);
      draw();
    },
    // The correction has been applied; say so, and keep Undo within reach.
    done(message) {
      ask = null;
      root.hidden = false;
      root.dataset.state = 'done';
      say.textContent = message;
      refreshUndo();
    },
    refresh() { refreshUndo(); },
    hide() { ask = null; root.hidden = true; root.dataset.state = ''; },
    destroy() { root.remove(); },
  };
  return api;
}
