// svg2pdf.mjs out.pdf page1.svg ... : each SVG on its own A4 page of one vector PDF (headless shell, nothing on screen)
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import puppeteer from 'puppeteer-core';
const [out, ...svgs] = process.argv.slice(2);
const SHELL = process.env.CHROME_SHELL ?? `${homedir()}/.cache/puppeteer/chrome-headless-shell/mac_arm-150.0.7871.115/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const b = await puppeteer.launch({ executablePath: SHELL, headless: true, args: ['--no-sandbox'] });
try {
  const p = await b.newPage();
  await p.setContent(`<style>@page{size:210mm 297mm;margin:0}body{margin:0}div{width:210mm;height:297mm;overflow:hidden;break-after:page}div:last-child{break-after:auto}svg{width:210mm;height:297mm;display:block}</style>${svgs.map((f) => `<div>${readFileSync(f, 'utf8').replace(/<\?xml[^>]*\?>/, '').replace(/<!DOCTYPE[^>]*>/, '')}</div>`).join('')}`);
  writeFileSync(out, await p.pdf({ width: '210mm', height: '297mm', printBackground: true, preferCSSPageSize: true }));
} finally { await b.close(); }
