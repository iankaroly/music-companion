// A LONG PIECE IN THE APP ITSELF: the review of BWV 1005 mov 2 (8 pages, 10 minutes), from the take's end to a press on a note.
//   node tools/long/page-check.mjs [--root <worktree>] [--pairing path+scraps+long] [--take bv-kinga-augustyn_bwv1005_mov2] [--score bwv1005_mov2] [--port 5296] [--library]
// --library: the page borrowed into another tab, as the library opens a take. Says how long the page stood still (the longest gap between timer ticks and the long tasks the browser reports), how soon the rings
// were there, what the renderer's memory did, and whether a press halfway plays halfway. Headless; its own server, stopped at the end.
import { execFileSync } from 'node:child_process'; import { createRequire } from 'node:module'; import { readFileSync, readdirSync, rmSync } from 'node:fs'; import { dirname, join, resolve } from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url'; import { tmpdir } from 'node:os';
const argv = process.argv; const flag = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const ROOT = resolve(flag('root', join(dirname(fileURLToPath(import.meta.url)), '../..'))); const PAIRING = flag('pairing', ''); const TAKE = flag('take', 'bv-kinga-augustyn_bwv1005_mov2'); const SCORE = flag('score', 'bwv1005_mov2'); const PORT = Number(flag('port', 5296));
const GEN = join(process.env.HOME, 'data/sync-bench/wave9/generalise/data'); const CACHE = join(GEN, 'cache');
const cached = (p, k) => { for (const d of readdirSync(CACHE).filter((x) => x.startsWith(p))) try { return JSON.parse(readFileSync(join(CACHE, d, `${k}.json`), 'utf8')); } catch { /* the other cache */ } throw new Error(`no ${k}`); };
const reading = cached('read-', `${SCORE}-mscore-vector`); const heard = cached('heard-', TAKE); const item = JSON.parse(readFileSync(join(GEN, 'items.json'), 'utf8')).items.find((x) => x.id === TAKE); const { wav } = JSON.parse(readFileSync(item.bench, 'utf8'));
const need = createRequire(join(ROOT, 'package.json')); const load = (m) => import(pathToFileURL(need.resolve(m)).href); const vite = await load('vite').catch(() => import('vite')); const puppeteer = (await load('puppeteer-core').catch(() => import('puppeteer-core'))).default;
const cacheDir = join(tmpdir(), `long-page-${process.pid}`); const server = await vite.createServer({ root: ROOT, configFile: join(ROOT, 'vite.config.js'), logLevel: 'error', cacheDir, server: { port: PORT, strictPort: true, fs: { strict: false }, hmr: false, watch: null } }); await server.listen();
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_SHELL ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell`, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'], protocolTimeout: 1200000 });
const rss = () => { try { const pid = browser.process().pid; const kids = execFileSync('ps', ['-axo', 'ppid=,pid=,rss=,command=']).toString().split('\n').map((l) => l.trim().split(/\s+/)); const mine = new Set([String(pid)]); for (let r = 0; r < 4; r++) for (const k of kids) if (mine.has(k[0])) mine.add(k[1]); return Math.max(...kids.filter((k) => mine.has(k[1]) && k.join(' ').includes('--type=renderer')).map((k) => Number(k[2]) / 1000)); } catch { return NaN; } };
let bad = 0;
try {
  const page = await browser.newPage(); await page.setViewport({ width: 820, height: 1180 }); page.on('pageerror', (e) => { bad++; console.log('page error:', String(e).slice(0, 300)); });
  await page.evaluateOnNewDocument((p) => {
    try { if (p) localStorage.setItem('pairing', p); } catch { /* about:blank */ }
    // where the time goes: which worker was asked when, and how long it took
    const W = window.Worker; window.__work = [];
    window.Worker = class extends W { constructor(u, o) { super(u, o); const w = { url: String(u).split('/').pop().split('?')[0] }; this.__w = w; this.addEventListener('message', ({ data }) => { if (!data?.begun) w.ms ??= Math.round(performance.now() - w.at); }); } postMessage(...a) { if (this.__w && this.__w.at === undefined) { this.__w.at = performance.now(); window.__work.push(this.__w); } return super.postMessage(...a); } };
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
  await new Promise((r) => setTimeout(r, 1500)); const rest = rss(); let peak = rest; const timer = setInterval(() => { peak = Math.max(peak, rss()); }, 250);
  await page.evaluate(async (library) => {
    const { annotateTake, renderScoreTab } = await import('/src/ui/score.js'); const { renderFreeReview } = await import('/src/ui/report.js'); const { onScoreTabShown } = await import('/src/ui/score-tab.js');
    renderFreeReview(document, window.__notes, window.__rec, { readings: window.__readings, a4: 440 }); await annotateTake(window.__notes, { readings: window.__readings, a4: 440, recording: window.__rec });
    await new Promise((r) => setTimeout(r, 1500)); window.__t0 = performance.now(); window.__gaps.length = 0; window.__long.length = 0;
    if (library) { const box = document.createElement('div'); box.style.cssText = 'position:relative;width:800px'; document.body.prepend(box); box.append(document.querySelector('#score-stage')); } else { document.querySelector('.tab-btn[data-tab="score"]')?.click(); onScoreTabShown(); }
    window.__drawn = renderScoreTab().then(() => { window.__shown = Math.round(performance.now() - window.__t0); });
  }, argv.includes('--library'));
  await new Promise((r) => setTimeout(r, 1200)); const early = await page.evaluate(() => ({ rings: document.querySelectorAll('#score-stage .scan-note').length, says: document.querySelector('#score-stage .score-scan-gap')?.textContent ?? null, canvas: document.querySelector('#score-stage .scan-page canvas')?.width ?? 0 }));
  const end = await page.evaluate(async (limit) => {
    const t = () => Math.round(performance.now() - window.__t0); let rings = null; let toned = null; let quiet = t();
    for (;;) { const all = [...document.querySelectorAll('#score-stage .scan-note')]; if (all.length && rings === null) rings = t(); if (all.length && all.every((n) => n.dataset.tone)) { toned = t(); break; } if (t() > limit || (rings === null && window.__shown && t() - quiet > 6000)) break; if (document.querySelector('#score-stage .score-scan-gap')) quiet = t(); await new Promise((r) => setTimeout(r, 100)); }
    await new Promise((r) => setTimeout(r, 1500)); const rel = (l) => l.map(([a, d]) => [Math.round(a - window.__t0), d]).sort((a, b) => b[1] - a[1]).slice(0, 6);
    return { shown: window.__shown, rings, toned, count: document.querySelectorAll('#score-stage .scan-note').length, says: document.querySelector('#score-stage .score-scan-gap')?.textContent ?? null, gaps: rel(window.__gaps), long: rel(window.__long), work: window.__work.map((w) => `${w.url} ${w.ms} ms`) };
  }, 600000);
  clearInterval(timer);
  console.log(`${ROOT.split('/').pop()} ${PAIRING || 'default pairing'}: ${TAKE} on ${SCORE}`); console.log(`  1.2 s in: ${JSON.stringify(early)}`); console.log(`  the page drawn after ${end.shown} ms, rings after ${end.rings} ms (${end.count}), judged after ${end.toned} ms${end.says ? `, says "${end.says}"` : ''}`);
  console.log(`  longest stand-stills [ms in, ms long]: ticks ${JSON.stringify(end.gaps)} long tasks ${JSON.stringify(end.long)}`); console.log(`  workers: ${end.work.join('; ') || 'none'}; renderer memory ${rest.toFixed(0)} -> ${peak.toFixed(0)} MB`);
} catch (e) { bad++; console.log('FAILED', String(e).slice(0, 500)); } finally { await browser.close(); await server.close(); rmSync(cacheDir, { recursive: true, force: true }); }
process.exit(bad ? 1 : 0);
