// WHAT A LONG PIECE COSTS: time and memory of the scanned page's pairing (scan-match.js) at 1, 4, 10 times the old cap and more.
//   node --expose-gc tools/long/sizes.mjs [--root <worktree>] [--opts '{"long":true}'] [--only 1x,4x]
// A long take against a long book is made of dev movements laid end to end (tools/gen data: pages as the app read them, takes as it
// heard them). Memory is the worker thread's own growth: resident size sampled every 10 ms while it works, over what it was before.
import { readFileSync, readdirSync } from 'node:fs'; import { performance } from 'node:perf_hooks'; import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url'; import { dirname, join, resolve } from 'node:path';
const argv = process.argv; const flag = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const ROOT = resolve(flag('root', join(dirname(fileURLToPath(import.meta.url)), '../..')));
const CACHE = join(process.env.HOME, 'data/sync-bench/wave9/generalise/data/cache'); const dirs = (p) => readdirSync(CACHE).filter((d) => d.startsWith(p)).map((d) => join(CACHE, d));
const json = (p, k) => { for (const d of dirs(p)) try { return JSON.parse(readFileSync(join(d, `${k}.json`), 'utf8')); } catch { /* the other cache */ } throw new Error(`no ${k}`); };
const T = 'bv-emil-telmanyi_'; const B = ['1005_mov2', '1003_mov2', '1006_mov1', '1005_mov4', '1002_mov4', '1001_mov4', '1002_mov1', '1004_mov1', '1002_mov7', '1006_mov7', '1002_mov6', '1004_mov3', '1006_mov4', '1006_mov5'].map((x) => `bwv${x}`);
const SIZES = { small: [['bwv1002_mov1'], ['bwv1002_mov1']], '0.9x': [['bwv1003_mov2'], ['bwv1003_mov2']], '1.3x': [['bwv1005_mov2'], ['bwv1005_mov2']], '4x': [B.slice(0, 3), B.slice(0, 2)], '10x': [B, B.slice(0, 3)], 'book-9min': [[...B, ...B], ['bwv1003_mov2']], '20x': [[...B, ...B], B.slice(0, 3)] };
const piece = ([book, takes]) => {
  const heads = []; const played = []; let page = 0; let at = 0; let sec = 0;
  for (const b of book) { const { layout } = json('read-', `${b}-mscore-vector`); heads.push({ layout, page }); page += layout.length; }
  for (const t of takes) { const h = json('heard-', T + t); let end = 0; for (const n of h.notes) if (Number.isFinite(n.midi)) { played.push({ ...n, start: n.start + at, end: n.end + at }); end = Math.max(end, n.end); } at += end + 1; sec += end; }
  return { heads, played, pages: page, minutes: sec / 60 };
};
if (!isMainThread) {
  const { headsOf } = await import(`${ROOT}/src/ui/scan-view.js`); const { matchTake } = await import(`${ROOT}/src/analysis/scan-match.js`); const { pairingOptions } = await import(`${ROOT}/src/analysis/aligner-option.js`);
  const p = piece(SIZES[workerData.size]); const heads = p.heads.flatMap(({ layout, page }) => headsOf(layout).map((h) => ({ ...h, page: h.page + page })));
  const n = p.played.filter((x) => !x.chord).length; const opts = { ...pairingOptions(), ...workerData.opts };
  globalThis.gc?.(); parentPort.postMessage('go'); await new Promise((r) => parentPort.once('message', r));
  const c = process.cpuUsage(); const t = performance.now(); const m = matchTake(heads, p.played, opts); const ms = performance.now() - t; const cpu = process.cpuUsage(c);
  parentPort.postMessage({ pages: p.pages, minutes: p.minutes, S: heads.length, n, ms, cpu: (cpu.user + cpu.system) / 1000, got: m && { accepted: m.accepted, bits: m.bits, need: m.need, passes: m.segs.length, marks: m.segs.reduce((a, s) => a + s.marks.length, 0) } });
} else for (const size of flag('only') ? flag('only').split(',') : Object.keys(SIZES)) {
  await new Promise((done, fail) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { size, opts: JSON.parse(flag('opts', '{}')) }, argv: argv.slice(2), resourceLimits: { maxOldGenerationSizeMb: 4000 } }); let rest = 0; let peak = 0; let timer;
    w.on('error', fail); w.on('message', (m) => {
      if (m === 'go') { rest = process.memoryUsage().rss; timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 10); w.postMessage('go'); return; }
      clearInterval(timer); console.log(`${size.padEnd(12)} ${String(m.pages).padStart(3)} pages ${m.minutes.toFixed(1).padStart(5)} min  heads ${m.S} sounds ${m.n} cells ${(m.S * m.n * 6 / 1e6).toFixed(0)}M  ${(m.ms / 1000).toFixed(1)} s, cpu ${(m.cpu / 1000).toFixed(1)} s, ${(m.cpu / 1000 / m.minutes).toFixed(2)} s a minute of audio, +${((peak - rest) / 1e6).toFixed(0)} MB  ${JSON.stringify(m.got)}`); done();
    });
  });
}
