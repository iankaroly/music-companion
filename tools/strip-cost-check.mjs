// WHAT THE STRIP READER COSTS A PHONE, measured in the real app in headless Chrome with the CPU slowed (default 4x),
// on the main thread AND the worker. It imports a PDF twice (cold: model download + load; warm: worker still up), and
// reports bytes fetched from /strip-reader/, the worker's own ms (load / staves / read), wall time of the page read,
// and the peak resident memory of the browser's processes (sampled with ps, 100 ms).
//
//   PORT=5199 node tools/strip-cost-check.mjs <pdf> [--reader strips|shapes] [--throttle 4] [--cache] [--shot f.png]
//
// --cache: a second run in the same browser profile (what the Cache API / HTTP cache gives a repeat open).
import { readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const SHELL = process.env.CHROME_SHELL
  ?? `${process.env.HOME}/.cache/puppeteer/chrome-headless-shell/mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const PORT = process.env.PORT ?? '5199';
const argv = process.argv.slice(2);
const flag = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const pdf = argv.find((a) => a.endsWith('.pdf'));
const reader = flag('reader', 'strips');
const rate = Number(flag('throttle', 4));
const bytes = (await readFile(pdf)).toString('base64');

const browser = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox'] });
const pid = browser.process().pid;
let peak = 0; const timeline = [];
const sample = setInterval(() => {
  try {
    const kb = execSync(`ps -o rss= -g ${pid} 2>/dev/null || true`).toString().split('\n').reduce((s, l) => s + (Number(l) || 0), 0);
    // children by ppid tree
    const all = execSync('ps -A -o pid=,ppid=,rss=').toString().trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
    const mine = new Set([pid]);
    for (let grew = true; grew;) { grew = false; for (const [p, pp] of all) if (!mine.has(p) && mine.has(pp)) { mine.add(p); grew = true; } }
    const tot = all.filter(([p]) => mine.has(p)).reduce((s, [, , r]) => s + r, 0);
    peak = Math.max(peak, tot, kb); timeline.push([Date.now(), tot]);
  } catch { /* ignore */ }
}, 100);

const net = []; const errors = [];
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
const throttleOf = async (target) => {
  try { const c = await target.createCDPSession(); await c.send('Emulation.setCPUThrottlingRate', { rate }); } catch { /* gone */ }
};
await throttleOf(page.target());
// CDP cannot slow a worker ("only supported for pages"), so the strip worker's own code is run on the page's main thread,
// which CDP can slow: the same module, the same messages (--no-inline keeps the real worker, unthrottled).
const inline = !argv.includes('--no-inline');
const workerThrottled = inline ? 'main-thread' : 'no';
const cdp = await page.createCDPSession();
await cdp.send('Network.enable');
const sizes = new Map();
cdp.on('Network.responseReceived', (e) => { if (e.response.url.includes('/strip-reader/')) sizes.set(e.requestId, e.response.url); });
cdp.on('Network.loadingFinished', (e) => { if (sizes.has(e.requestId)) net.push({ url: sizes.get(e.requestId).split('/strip-reader/')[1], bytes: e.encodedDataLength }); });
page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => { if (/strip reader/.test(m.text())) errors.push(m.text()); });
await page.evaluateOnNewDocument((r, inline) => {
  localStorage.setItem('page-reader', r);
  window.__strip = [];
  const W = window.Worker;
  const note = (e) => { if (e.data && !e.data.busy && e.data.ms) window.__strip.push({ ...e.data.ms, at: Date.now() }); };
  window.Worker = class extends W {
    constructor(url, opts) {
      if (!inline || !/strip-worker/.test(String(url))) { super(url, opts); this.addEventListener('message', note); return; }
      super('data:text/javascript,', opts); // a harmless real worker object; the work happens below
      const me = this;
      const ready = import(String(url)).then(() => {
        const mine = window.onmessage; window.onmessage = null;
        window.postMessage = (m) => { note({ data: m }); me.onmessage?.({ data: m }); };
        return mine;
      });
      me.postMessage = async (m) => { const f = await ready; setTimeout(() => f({ data: m }), 0); };
      me.terminate = () => {};
    }
  };
}, reader, inline);
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
await new Promise((r) => setTimeout(r, 1500));

const runOnce = (name) => page.evaluate(async ({ b64, name }) => {
  const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const file = new File([data], `${name}.pdf`, { type: 'application/pdf' });
  const input = document.querySelector('#score-pdf');
  const bag = new DataTransfer(); bag.items.add(file); input.files = bag.files;
  const t0 = performance.now();
  input.dispatchEvent(new Event('change', { bubbles: true }));
  const { listScores } = await import('/src/store/db.js');
  let imported = null;
  for (let i = 0; i < 1200 && !imported; i++) { await new Promise((r) => setTimeout(r, 100)); imported = (await listScores()).find((r) => r.name?.startsWith(name)); }
  const S = await import('/src/ui/score.js');
  const t1 = performance.now();
  const layout = await S.measurePages(imported.id);
  const t2 = performance.now();
  const pages = (layout ?? []).filter(Boolean);
  return { importMs: Math.round(t1 - t0), readMs: Math.round(t2 - t1), pages: pages.length, staves: pages.reduce((n, p) => n + (p.staves?.length ?? 0), 0), worker: window.__strip.slice() };
}, { b64: bytes, name });

const runs = [];
for (const n of ['costa', 'costb']) runs.push(await runOnce(n));
const shot = flag('shot', null);
if (shot) await page.screenshot({ path: shot });
clearInterval(sample);
// peak resident memory before the first page finished, between pages one and two, and after (does a page release?)
const ends = (runs.at(-1).worker.map((w) => w.at)).filter(Boolean);
const peakIn = (a, b) => Math.round(Math.max(0, ...timeline.filter(([t]) => t >= a && t < b).map(([, r]) => r)) / 1024);
const memory = { idleMB: Math.round(timeline[0]?.[1] / 1024), untilPage1MB: peakIn(0, ends[0] ?? 1e15), page1to2MB: peakIn(ends[0] ?? 0, ends[1] ?? 1e15), afterMB: peakIn(ends[1] ?? 0, 1e15), endMB: Math.round(timeline.at(-1)[1] / 1024) };
const fetched = net.reduce((s, n) => s + n.bytes, 0);
console.log(JSON.stringify({ reader, rate, fetchedMB: +(fetched / 1e6).toFixed(2), files: net, peakRssMB: Math.round(peak / 1024), memory, workerThrottled, runs, errors }, null, 1));
await browser.close();
