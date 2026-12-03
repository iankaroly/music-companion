// RUN ANY BROWSER CHECK UNDER A CHOSEN NOTATION ALIGNER, without editing the check:
//
//   ALIGNER=jumps+attack node --import ./tools/with-aligner.mjs tools/click-fix-check.mjs
//
// Every page the check opens through puppeteer-core gets localStorage 'aligner' = $ALIGNER before any of the app's own
// scripts run (aligner-option.js loadAligner reads it), so the review, the reader and the fix ask the click route the
// lead may make the default (~/data/sync-bench/wave3/exam/RULE.md) instead of whatever the default is today. A name the
// app does not know is refused here rather than run as 'old' under another name. Without ALIGNER nothing is changed.
// A check that sets the key itself (tuning-display-check.mjs, ALIGNERS=...) still wins where it does.
import puppeteer from 'puppeteer-core';

const choice = process.env.ALIGNER;
if (choice) {
  const { ALIGNERS } = await import('../src/analysis/aligner-option.js');
  if (!Object.hasOwn(ALIGNERS, choice)) throw new Error(`with-aligner: '${choice}' is not one of ${Object.keys(ALIGNERS).join(', ')}`);
  const launch = puppeteer.launch.bind(puppeteer);
  puppeteer.launch = async (...args) => {
    const browser = await launch(...args);
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async (...rest) => {
      const page = await newPage(...rest);
      await page.evaluateOnNewDocument((v) => { try { localStorage.setItem('aligner', v); } catch { /* a page with no storage */ } }, choice);
      return page;
    };
    return browser;
  };
  console.log(`with-aligner: every page opens with aligner '${choice}'`);
}
