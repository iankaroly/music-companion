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

// dirty footprint of the biggest renderer, twice a second (RSS keeps pages the allocator freed): what a phone counts
let peakFoot = 0; const footTimeline = [];
const footSample = setInterval(() => {
  try {
    const all = execSync('ps -A -o pid=,ppid=,rss=').toString().trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
    const mine = new Set([pid]);
    for (let grew = true; grew;) { grew = false; for (const [p, pp] of all) if (!mine.has(p) && mine.has(pp)) { mine.add(p); grew = true; } }
    const big = all.filter(([p]) => mine.has(p)).sort((a, b) => b[2] - a[2])[0];
    const mb = Number((execSync(`footprint ${big[0]} 2>/dev/null | grep -i "Footprint:" | head -1`).toString().match(/Footprint:\s*([\d.]+)\s*(\w+)/) ?? []).slice(1).reduce((n, u) => (u === 'GB' ? n * 1024 : n)));
    if (mb) { peakFoot = Math.max(peakFoot, mb); footTimeline.push([Date.now(), mb]); }
  } catch { /* ignore */ }
}, 500);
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
const stub = argv.includes('--stub-worker');
const workerThrottled = inline ? 'main-thread' : 'no';
const cdp = await page.createCDPSession();
await cdp.send('Network.enable');
const sizes = new Map();
cdp.on('Network.responseReceived', (e) => { if (e.response.url.includes('/strip-reader/')) sizes.set(e.requestId, e.response.url); });
cdp.on('Network.loadingFinished', (e) => { if (sizes.has(e.requestId)) net.push({ url: sizes.get(e.requestId).split('/strip-reader/')[1], bytes: e.encodedDataLength }); });
page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => { if (/strip reader/.test(m.text())) errors.push(m.text()); });
await page.evaluateOnNewDocument((r, inline, stub) => {
  localStorage.setItem('page-reader', r);
  window.__strip = [];
  const W = window.Worker;
  const note = (e) => { if (e.data && !e.data.busy && e.data.ms) window.__strip.push({ stage: e.data.found ? 'find' : 'read', ms: e.data.ms, at: Date.now() }); };
  let current = null; let n = 0;
  if (inline) window.postMessage = (m) => { note({ data: m }); current?.onmessage?.({ data: m }); }; // replies of the inline worker
  window.Worker = class extends W {
    constructor(url, opts) {
      if (stub && /strip-worker/.test(String(url))) { // answers at once with nothing: the page-side cost of the strip path alone
        super('data:text/javascript,', opts); const me = this;
        me.postMessage = (m) => setTimeout(() => me.onmessage?.({ data: { id: m.id, ...(m.stage === 'find' ? { found: [], ms: 1 } : { lines: [], ms: 1 }) } }), 5);
        me.terminate = () => {}; return;
      }
      if (!inline || !/strip-worker/.test(String(url))) { super(url, opts); this.addEventListener('message', note); return; }
      super('data:text/javascript,', opts); // a harmless real worker object; the work happens below
      const me = this;
      let alive = true;
      // one module instance per worker, as a real worker has its own globals
      const ready = import(`${String(url)}${String(url).includes('?') ? '&' : '?'}inline=${++n}`).then(() => { const f = window.onmessage; window.onmessage = null; return f; });
      me.postMessage = async (m) => { const f = await ready; if (!alive) return; current = me; setTimeout(() => f({ data: m }), 0); };
      me.terminate = () => { alive = false; };
    }
  };
}, reader, inline, stub);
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
const marks = [];
for (const n of ['costa', 'costb']) { runs.push(await runOnce(n)); marks.push(Date.now()); }
// the import is over: does the memory go back? (the reader worker is put down with the import, the idle timer is 15 s)
await new Promise((r) => setTimeout(r, 20000));
const shot = flag('shot', null);
if (shot) await page.screenshot({ path: shot });
const split = execSync('ps -A -o pid=,ppid=,rss=,command=').toString().trim().split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], mb: Math.round(m[3] / 1024), cmd: m[4].replace(/^.*chrome-headless-shell\S*\s*/, '').slice(0, 60) }));
const mine = new Set([pid]); for (let g = true; g;) { g = false; for (const q of split) if (!mine.has(q.pid) && mine.has(q.ppid)) { mine.add(q.pid); g = true; } }
// the renderer's dirty footprint (what iOS counts; RSS keeps pages the allocator freed but did not hand back)
const feet = (q) => { try { return execSync(`footprint ${q.pid} 2>/dev/null | grep -i "Footprint:" | head -1`).toString().trim(); } catch { return ''; } };
const processes = split.filter((q) => mine.has(q.pid) && q.mb > 20).map((q) => `${q.mb} MB rss ${q.mb > 500 ? feet(q) : ''} ${q.cmd}`);
clearInterval(sample); clearInterval(footSample);
// peak resident memory before the first page finished, between pages one and two, and after (does a page release?)
const ends = runs.at(-1).worker.filter((w) => w.stage === 'read').map((w) => w.at);
const peakIn = (a, b) => Math.round(Math.max(0, ...timeline.filter(([t]) => t >= a && t < b).map(([, r]) => r)) / 1024);
const memory = { idleMB: Math.round(timeline[0]?.[1] / 1024), untilPage1MB: peakIn(0, ends[0] ?? 1e15), page1to2MB: peakIn(ends[0] ?? 0, ends[1] ?? 1e15), afterMB: peakIn(ends[1] ?? 0, 1e15), endMB: Math.round(timeline.at(-1)[1] / 1024), import1PeakMB: peakIn(0, marks[0]), import2PeakMB: peakIn(marks[0], marks[1]), settledMB: Math.round(timeline.at(-1)[1] / 1024) };
const footIn = (a, b) => Math.round(Math.max(0, ...footTimeline.filter(([t]) => t >= a && t < b).map(([, m]) => m)));
memory.footprintPeakMB = Math.round(peakFoot); memory.footprintImport1MB = footIn(0, marks[0]); memory.footprintImport2MB = footIn(marks[0], marks[1]); memory.footprintSettledMB = Math.round(footTimeline.at(-1)?.[1] ?? 0);
const t0 = footTimeline[0]?.[0] ?? 0;
const events = runs.at(-1).worker.map((w) => `${w.stage}@${((w.at - t0) / 1000).toFixed(1)}s`);
const footCurve = footTimeline.filter((_, i) => i % 2 === 0).map(([t, m]) => `${((t - t0) / 1000).toFixed(0)}:${Math.round(m)}`).join(' ');
const fetched = net.reduce((s, n) => s + n.bytes, 0);
console.log(JSON.stringify({ reader, rate, fetchedMB: +(fetched / 1e6).toFixed(2), files: net, peakRssMB: Math.round(peak / 1024), memory, events, footCurve, processes, workerThrottled, runs, errors }, null, 1));
await browser.close();
