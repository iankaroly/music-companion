// WHAT A HAND DOES WHILE A HEAVY PAIRING IS IN THE WORKER (ui/pair-soon.js), in the app itself: each must end with the rings there.
//   node tools/long/wait-check.mjs [--root <worktree>] [--only a4,hide,...] [--pairing path+scraps+long] [--take ...] [--score ...] [--port 5296]
// The take is opened from the library, as a person opens it. a4: judged against another A meanwhile. saved: the take given again
// (it was kept). hide: the page hidden, the answer in, the page shown. hand: a page turned and a note pressed meanwhile.
// throws / hangs: the worker fails or never begins. reader: a take begun from the reader; closed: the reader closed while the
// review waits. Headless; its own server, stopped at the end.
import { createRequire } from 'node:module'; import { readFileSync, readdirSync, rmSync } from 'node:fs'; import { dirname, join, resolve } from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url'; import { tmpdir } from 'node:os';
const argv = process.argv; const flag = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const ROOT = resolve(flag('root', join(dirname(fileURLToPath(import.meta.url)), '../..'))); const PAIRING = flag('pairing', ''); const TAKE = flag('take', 'bv-emil-telmanyi_bwv1003_mov2'); const SCORE = flag('score', 'bwv1003_mov2'); const PORT = Number(flag('port', 5296));
const GEN = join(process.env.HOME, 'data/sync-bench/wave9/generalise/data'); const CACHE = join(GEN, 'cache');
const cached = (p, k) => { for (const d of readdirSync(CACHE).filter((x) => x.startsWith(p))) try { return JSON.parse(readFileSync(join(CACHE, d, `${k}.json`), 'utf8')); } catch { /* the other cache */ } throw new Error(`no ${k}`); };
const reading = cached('read-', `${SCORE}-mscore-vector`); const heard = cached('heard-', TAKE); const item = JSON.parse(readFileSync(join(GEN, 'items.json'), 'utf8')).items.find((x) => x.id === TAKE); const { wav } = JSON.parse(readFileSync(item.bench, 'utf8'));
const need = createRequire(join(ROOT, 'package.json')); const load = (m) => import(pathToFileURL(need.resolve(m)).href); const vite = await load('vite').catch(() => import('vite')); const puppeteer = (await load('puppeteer-core').catch(() => import('puppeteer-core'))).default;
const cacheDir = join(tmpdir(), `long-page-${process.pid}`); const server = await vite.createServer({ root: ROOT, configFile: join(ROOT, 'vite.config.js'), logLevel: 'error', cacheDir, server: { port: PORT, strictPort: true, fs: { strict: false }, hmr: false, watch: null } }); await server.listen();
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_SHELL ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell`, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'], protocolTimeout: 1200000 });
let bad = 0;
try {
  const page = await browser.newPage(); await page.setViewport({ width: 820, height: 1180 }); page.on('pageerror', (e) => { bad++; console.log('page error:', String(e).slice(0, 300)); });
  await page.evaluateOnNewDocument((p) => {
    try { if (p) localStorage.setItem('pairing', p); } catch { /* about:blank */ }
    // where the time goes: which worker was asked when, and how long it took
    const W = window.Worker; window.__work = []; window.__broken = null;
    window.Worker = class extends W { constructor(u, o) { const pair = String(u).includes('scan-match-worker'); super(pair && window.__broken ? `data:text/javascript,${window.__broken === 'throws' ? 'throw new Error("no worker")' : ''}` : u, o); const w = { ended: false, url: String(u).split('/').pop().split('?')[0] }; this.__w = w; this.addEventListener('message', ({ data }) => { if (!data?.begun) w.ms ??= Math.round(performance.now() - w.at); }); } terminate() { if (this.__w) this.__w.ended = true; return super.terminate(); } postMessage(...a) { if (this.__w && this.__w.at === undefined) { this.__w.at = performance.now(); window.__work.push(this.__w); } return super.postMessage(...a); } };
  }, PAIRING);
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'load' }); await new Promise((r) => setTimeout(r, 2000));
  await page.evaluate(async ({ b64, reading, wavUrl, notes, readings, name }) => {
    document.querySelector('#welcome')?.remove(); document.querySelector('#welcome-card')?.remove();
    const { savePagesScore, saveScoreLayout } = await import('/src/store/db.js'); const { Recorder } = await import('/src/audio/recording.js'); const { selectScore } = await import('/src/ui/score.js');
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); const id = await savePagesScore({ name, source: 'pdf', pageCount: reading.layout.length, data: bytes.buffer }); await saveScoreLayout(id, reading.layout, { crops: reading.crops }); await selectScore(id);
    const wav = await (await fetch(wavUrl)).arrayBuffer(); const v = new DataView(wav); let p = 12; let sr = 44100; let ch = 1; let samples = null;
    while (p + 8 <= wav.byteLength) { const tag = v.getUint32(p); const size = v.getUint32(p + 4, true); if (tag === 0x666d7420) { ch = v.getUint16(p + 10, true); sr = v.getUint32(p + 12, true); } else if (tag === 0x64617461) { const n = Math.floor(Math.min(size, wav.byteLength - p - 8) / 2 / ch); samples = new Float32Array(n); for (let i = 0; i < n; i++) samples[i] = v.getInt16(p + 8 + i * 2 * ch, true) / 32768; break; } p += 8 + size + (size % 2); }
    const rec = new Recorder(sr); rec.push(samples); window.__rec = rec; window.__notes = notes; window.__readings = readings.map(([time, frequency, confidence]) => ({ time, frequency, confidence, rms: 0.05 }));
    window.__gaps = []; window.__long = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ entryTypes: ['longtask'] });
    let was = performance.now(); setInterval(() => { const now = performance.now(); if (now - was > 60) window.__gaps.push([Math.round(was), Math.round(now - was)]); was = now; }, 10);
  }, { b64: readFileSync(join(GEN, 'pages', `${SCORE}/mscore.pdf`)).toString('base64'), reading: { layout: reading.layout, crops: reading.crops }, wavUrl: `/@fs${wav}`, notes: heard.notes.filter((n) => Number.isFinite(n.midi)).map((n) => ({ ...n, frequency: 440 * 2 ** ((n.midi - 69) / 12) })), readings: heard.readings, name: SCORE });


  await page.evaluate(async () => {
    const { saveRecording } = await import('/src/store/db.js'); const { currentScoreId } = await import('/src/ui/score.js'); const rec = window.__rec;
    await saveRecording({ date: Date.now(), duration: rec.duration, sampleRate: rec.sampleRate, audio: rec.extract(0, rec.duration), notes: window.__notes, readings: window.__readings, a4: 440, scoreId: currentScoreId(), name: 'Long take' });
  });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const LONG = PAIRING.includes('+long'); const LIMIT = Number(flag('limit', LONG ? 90 : 45)) * 1000;
  const state = () => page.evaluate(() => { const at = document.querySelector('#score-stage'); return {
    rings: at.querySelectorAll('.scan-note').length, page: at.querySelector('.scan-pager-at')?.textContent ?? null, says: at.querySelector('.score-scan-gap')?.textContent ?? null,
    pairing: window.__work.filter((w) => w.url.includes('scan-match') || w.url.startsWith('javascript')).map((w) => (w.ms !== undefined ? 'answered' : w.ended ? 'stopped' : 'running')), tall: at.offsetHeight,
  }; });
  const until = async (is, ms = LIMIT) => { const t = Date.now(); let s; do { await wait(150); s = await state(); } while (!is(s) && Date.now() - t < ms); return s; };
  const click = (sel) => page.evaluate((q) => document.querySelector(q).click(), sel);
  const say = (name, ok, what) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${what}`); };
  const waiting = (s) => !!s.says?.startsWith('Finding the notes'); const done = (s) => s.rings > 0 && !s.says;
  const open = async (broken = null) => {
    await page.reload({ waitUntil: 'load' }); await wait(1500);
    await page.evaluate((b) => { window.__broken = b; document.querySelector('#welcome')?.remove(); document.querySelector('#welcome-card')?.remove(); document.querySelector('.tab-btn[data-tab="library"]').click(); }, broken); await wait(800);
    await page.evaluate(() => [...document.querySelectorAll('#library button')].find((x) => /Long take/.test(x.textContent + (x.getAttribute('aria-label') ?? ''))).click());
    const s = await until((x) => waiting(x) || done(x) || /did not work/.test(x.says ?? ''), 20000); if (!waiting(s) && broken !== 'throws') say('open', false, `the page did not wait: ${JSON.stringify(s)}`); return s;
  };
  const reader = () => page.evaluate(async () => {
    const { currentScoreId } = await import('/src/ui/score.js'); const { openReader } = await import('/src/ui/reader.js'); const { listScores } = await import('/src/store/db.js');
    const row = (await listScores()).find((r) => r.id === currentScoreId()); await openReader(row, { take: { notes: window.__given, readings: [], a4: 440, scanOptions: null, tuning: null } });
  });
  const given = () => page.evaluate(async () => { const { listRecordings, loadRecording } = await import('/src/store/db.js'); window.__given = (await loadRecording((await listRecordings()).find((r) => r.name === 'Long take').id)).notes; });
  const SCENES = {
    a4: async () => {
      await open(); await page.evaluate(() => { const i = document.querySelector('#report-a4'); i.value = '442'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); });
      const s = await until(done); say('a4', done(s), `A4 changed while it waited: ${JSON.stringify(s)}`);
    },
    saved: async () => {
      await open(); await given(); await page.evaluate(async () => { const { annotateTake } = await import('/src/ui/score.js'); await annotateTake(window.__given, { a4: 440, recordingId: 1 }); });
      const s = await until(done); say('saved', done(s), `the take given again while it waited: ${JSON.stringify(s)}`);
    },
    hide: async () => {
      await open(); await click('#library-take-score'); await until((s) => !s.pairing.includes('running')); await wait(1500); const hidden = await state(); await click('#library-take-score');
      const s = await until(done, 15000); say('hide', done(s), `hidden, answered (${hidden.pairing}), shown again: ${JSON.stringify(s)}`);
    },
    hand: async () => {
      await open(); await click('.scan-turn[aria-label="Next page"]'); await click('.scan-turn[aria-label="Next page"]'); await wait(600); const before = await state();
      const pressed = await page.evaluate(() => { const box = document.querySelector('#score-stage .scan-page:not([hidden])'); const r = box.getBoundingClientRect(); // a press where the third page has a note: the page is searched for one that answers
        for (let y = 0.2; y < 0.8; y += 0.01) for (let x = 0.2; x < 0.8; x += 0.02) { box.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + x * r.width, clientY: r.top + y * r.height })); if (box.querySelector('.note-say')) return box.querySelector('.note-say').textContent; } return null; });
      const s = await until(done); const lit = await page.waitForFunction(() => document.querySelector('#score-stage .pressed') && document.querySelector('#score-stage .scan-pager-at').textContent, { timeout: LIMIT }).then((h) => h.jsonValue()).catch(() => null);
      say('hand', done(s) && s.page === before.page && !before.page.startsWith('1 ') && lit === before.page, `turned to ${before.page}, pressed ("${pressed}"): ${JSON.stringify(s)}, the press answered on ${lit}`);
    },
    throws: async () => {
      await open('throws'); if (!LONG) { const s = await until(done); say('throws', done(s), JSON.stringify(s)); return; }
      const s = await until((x) => /did not work/.test(x.says ?? '')); await page.evaluate(() => { window.__broken = null; document.querySelector('#score-stage .score-scan-gap button')?.click(); }); const then = await until(done); say('throws', /did not work/.test(s.says ?? '') && done(then), `says "${s.says}", tried again: ${JSON.stringify(then)}`);
    },
    hangs: async () => { await open('hangs'); const s = await until((x) => done(x) || /did not work/.test(x.says ?? '')); say('hangs', LONG ? /did not work/.test(s.says ?? '') : done(s), JSON.stringify(s)); },
    reader: async () => {
      await open(); await given(); await reader(); await wait(1200); const were = (await state()).pairing; await page.evaluate(async () => { (await import('/src/ui/score.js')).clearSheet(); }); // main.js clearTake, the first thing a new take does
      await wait(2500); const now = (await state()).pairing; await page.evaluate(async () => { (await import('/src/ui/reader.js')).close(); }); await wait(500); const after = (await state()).pairing;
      say('reader', were.includes('running') && !now.includes('running') && now.length === were.length && !after.includes('running'), `a take begun from the reader: workers ${were} -> ${now}; closed: ${after}`);
    },
    closed: async () => {
      await open(); await given(); await reader(); await wait(800); await page.evaluate(async () => { (await import('/src/ui/reader.js')).close(); });
      const s = await until(done); say('closed', done(s), `the reader closed, the review still waiting: ${JSON.stringify(s)}`);
    },
  };
  for (const name of flag('only', Object.keys(SCENES).join(',')).split(',')) await SCENES[name]().catch((e) => say(name, false, String(e).slice(0, 300)));
} catch (e) { bad++; console.log('FAILED', String(e).slice(0, 700)); } finally { await browser.close(); await server.close(); rmSync(cacheDir, { recursive: true, force: true }); }
console.log(bad ? `${bad} FAIL` : 'ALL PASS'); process.exit(bad ? 1 : 0);
