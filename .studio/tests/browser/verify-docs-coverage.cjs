// SPDX-License-Identifier: GPL-3.0-or-later
// Docs mode coverage (issue 130): in every workspace view, how many visible controls, readouts and indicators are
// documented, and which are not. Read-only against a running Mia; it opens views and never clicks in Docs mode.
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1280x900 MIA_MIN_COVERAGE=0.8 node verify-docs-coverage.cjs
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x900').split('x').map(Number);
const minimum = Number(process.env.MIA_MIN_COVERAGE || 0.8);
const screenshots = process.env.MIA_SCREENSHOTS;
const VIEWS = [
  ['Projects', null], ['Studio', 'Arrangement'], ['Studio', 'Editor'], ['Studio', 'Keyboard'], ['Studio', 'Mixer'], ['Studio', 'Review'],
  ['Library', null], ['Lab', null], ['Construct', null], ['Sample', null], ['Academy', null], ['Masters', null],
];

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width, height}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const report = {};
  try {
    await page.goto(appURL);
    await page.waitForSelector('#project-search, .projects-empty');
    for (const [destination, mode] of VIEWS) {
      if (await page.evaluate(() => document.documentElement.dataset.docs === 'on')) await page.click('#docs-toggle');
      if (['Construct', 'Sample'].includes(destination)) {
        await page.click('#nav [data-value=Lab]');
        await page.waitForTimeout(600);
        await page.click(`[data-action=nav][data-value=${destination}], [data-value=${destination}][aria-pressed]`).catch(() => {});
      } else {
        await page.click(`#nav [data-value=${destination}]`);
      }
      await page.waitForTimeout(900);
      if (mode) { await page.evaluate(view => { const project = new URLSearchParams(location.hash.split('?')[1] || '').get('project'); location.hash = `#studio?view=${view}${project ? '&project=' + project : ''}`; }, mode); await page.waitForTimeout(900); }
      await page.click('#docs-toggle');
      await page.waitForTimeout(300);
      const found = await page.evaluate(() => {
        const candidates = [...document.querySelectorAll('.shell button, .shell select, .shell input:not([type=hidden]), .shell summary, .shell output, .shell .badge, .shell [role=status], .shell meter, .shell progress, .shell canvas')]
          .filter(node => node.getClientRects().length && !node.closest('#docs-sheet') && getComputedStyle(node).visibility !== 'hidden');
        const own = node => node.closest('[data-doc]');
        const area = node => node.closest('[data-doc-area]');
        const name = node => `${node.tagName.toLowerCase()}${node.id ? '#' + node.id : ''}${node.className && typeof node.className === 'string' ? '.' + node.className.trim().split(/\s+/).join('.') : ''} “${(node.getAttribute('aria-label') || node.title || node.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)}”`;
        return {
          total: candidates.length,
          marked: candidates.filter(own).length,
          area: candidates.filter(node => !own(node) && area(node)).length,
          missing: candidates.filter(node => !own(node) && !area(node)).map(name),
        };
      });
      const key = mode ? `${destination}/${mode}` : destination;
      report[key] = {...found, coverage: found.total ? (found.marked + found.area) / found.total : 1};
      if (screenshots) {
        fs.mkdirSync(screenshots, {recursive: true});
        await page.screenshot({path: path.join(screenshots, `docs-coverage-${key.replace('/', '-')}.png`)});
      }
    }
    await page.click('#docs-toggle');
  } finally {
    if (process.env.MIA_REPORT) fs.writeFileSync(process.env.MIA_REPORT, JSON.stringify({report, errors}, null, 2));
    for (const [key, value] of Object.entries(report)) {
      console.log(`${key.padEnd(18)} ${String(value.marked).padStart(3)} marked ${String(value.area).padStart(3)} by area ${String(value.missing.length).padStart(3)} undocumented of ${value.total} · ${(100 * value.coverage).toFixed(0)}%`);
      for (const item of value.missing.slice(0, Number(process.env.MIA_LIST || 0))) console.log(`    ${item}`);
    }
    await browser.close();
  }
  const low = Object.entries(report).filter(([, value]) => value.coverage < minimum).map(([key]) => key);
  if (low.length || errors.length) { console.error(`below ${minimum}: ${low.join(', ')} ${errors.join(' | ')}`); process.exit(1); }
}

main().catch(error => { console.error(error.message); process.exit(1); });
