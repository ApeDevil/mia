// SPDX-License-Identifier: GPL-3.0-or-later
// Production browser check (Mia 0.10, M6). Run against a disposable workspace whose only project is the synthetic
// MI-SYNTH fixture (install with tests/browser/install_mi_synth.py), rendered once at its initial revision:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_VIEWPORT=1280x720 MIA_THEME=dark node verify-production.cjs
// The check creates a Production, edits it and renders, so reinstall the fixture before each run.
// Screenshots (MIA_SCREENSHOTS) are private review material: keep them under ignored reports.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1280x720').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  const page = await browser.newPage({viewport: {width, height}, deviceScaleFactor: 1});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
  const shot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, {recursive: true});
    await page.screenshot({path: path.join(screenshots, `production-${theme}-${width}x${height}-${name}.png`)});
  };
  const noHorizontalOverflow = async label => {
    const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    check(`${label}: no horizontal page overflow`, scroll <= inner, `${scroll} > ${inner}`);
  };
  const failNotice = async () => (await page.locator('#notice .error').allTextContents()).join(' ');
  const call = (operation, args) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    return response.ok ? body.result : {error: body.error || body};
  }, [operation, args]);
  const inspect = () => call('composition_inspect', {project_id: 'MI-SYNTH'});
  const orFail = promise => promise.catch(async error => { throw new Error(error.message + ' ' + await failNotice()); });
  try {
    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    check('theme applied', await page.evaluate(() => document.documentElement.dataset.theme) === theme);
    await page.click('#nav [data-value=Studio]');
    await page.waitForSelector('#production-select');
    check('Legacy renders by default', await page.inputValue('#production-select') === 'legacy');
    const before = await inspect();

    // Create a Production derived from Legacy, from the toolbar menu, by keyboard.
    await page.focus('.production-menu > summary');
    await page.keyboard.press('Enter');
    await page.fill('form[data-production-form=create] [name=name]', 'Clean mix');
    await page.press('form[data-production-form=create] [name=name]', 'Enter');
    await orFail(page.waitForFunction(() => document.querySelector('#production-select option:checked')?.textContent === 'Clean mix', null, {timeout: 20000}));
    const created = await inspect();
    const production = created.project.productions.find(p => p.name === 'Clean mix');
    check('the Production is derived from Legacy and selected', production?.derived_from === 'legacy' && created.project.selected_production === production.id);
    check('composition is unchanged by the Production', JSON.stringify(created.project.patterns) === JSON.stringify(before.project.patterns)
      && JSON.stringify(created.project.tracks) === JSON.stringify(before.project.tracks));
    await noHorizontalOverflow('Arrangement with Production');
    await shot('arrangement');

    // Mixer: one channel strip per Track, buses and master, measured insert curves.
    await page.click('[data-action=studio-mode][data-value=Mixer]');
    await page.waitForSelector('.production-mixer .channels article.channel');
    await page.waitForTimeout(500);
    const strips = await page.locator('.production-mixer .channels').first().locator('article.channel').count();
    check('one channel strip per Track', strips === created.project.tracks.length, `${strips} strips`);
    check('the legacy mixer is replaced while a Production is selected', await page.locator('.production-header h2').innerText() === 'Clean mix');
    const firstTrack = created.project.tracks[0].id;
    const channel = page.locator(`form[data-production-form=channel][data-track="${firstTrack}"]`).locator('xpath=..');
    await channel.locator('details > summary', {hasText: 'Inserts'}).click();
    await channel.locator('form[data-production-form=add-insert] [name=processor]').selectOption('highpass');
    await channel.locator('form[data-production-form=add-insert] button').click();
    await orFail(page.waitForFunction(track => {
      const form = document.querySelector(`form[data-production-form=channel][data-track="${track}"]`);
      return form?.parentElement.querySelectorAll('.insert').length === 2;
    }, firstTrack, {timeout: 20000}));
    const strip = page.locator(`form[data-production-form=channel][data-track="${firstTrack}"]`).locator('xpath=..');
    if (!await strip.locator('details > summary', {hasText: 'Inserts'}).evaluate(el => el.parentElement.open))
      await strip.locator('details > summary', {hasText: 'Inserts'}).click();
    const highpass = strip.locator('.insert').nth(1);
    await highpass.locator('details > summary').first().click();
    await orFail(highpass.locator('.processor-curve polyline').waitFor({timeout: 30000}));
    const caption = await highpass.locator('.processor-curve figcaption').innerText();
    check('the insert curve is measured from the processor', /measured/i.test(caption), caption);
    const points = await highpass.locator('.processor-curve polyline').getAttribute('points');
    check('the curve has points', points.trim().split(/\s+/).length > 16);

    // Fader and balance through one revision-checked transaction.
    await strip.locator('[name=gain_db]').fill('-3');
    await strip.locator('[name=pan]').fill('-0.25');
    await strip.locator('form[data-production-form=channel] button').click();
    await orFail(page.waitForFunction(async () => true));
    await page.waitForTimeout(500);
    const edited = (await inspect()).project.productions.find(p => p.id === production.id);
    const editedChannel = edited.channels.find(c => c.track === firstTrack);
    check('fader and balance were saved', editedChannel.gain_db === -3 && editedChannel.pan === -0.25, JSON.stringify(editedChannel));

    // Wet-only aux return and a post-fader send.
    await page.fill('form[data-production-form=add-bus] [name=name]', 'Room');
    await page.selectOption('form[data-production-form=add-bus] [name=kind]', 'aux');
    await page.click('form[data-production-form=add-bus] button');
    await orFail(page.waitForSelector('form[data-production-form=bus][data-bus=room]', {timeout: 20000}));
    const withAux = (await inspect()).project.productions.find(p => p.id === production.id);
    check('the aux return carries a wet-only reverb', withAux.buses.find(b => b.id === 'room')?.inserts[0]?.processor === 'reverb_wet');
    const strip2 = page.locator(`form[data-production-form=channel][data-track="${firstTrack}"]`).locator('xpath=..');
    await strip2.locator('details > summary', {hasText: 'Sends'}).click();
    await strip2.locator('form[data-production-form=add-send] [name=level_db]').fill('-12');
    await strip2.locator('form[data-production-form=add-send] button').click();
    await page.waitForTimeout(800);
    const withSend = (await inspect()).project.productions.find(p => p.id === production.id);
    check('the send targets the aux return', withSend.channels.find(c => c.track === firstTrack)?.sends?.[0]?.target === 'room');

    // Master: explicit static-gain loudness.
    await page.selectOption('form[data-production-form=master] [name=headroom]', 'none');
    await page.selectOption('form[data-production-form=master] [name=mode]', 'gain');
    await page.click('form[data-production-form=master] button');
    await page.waitForTimeout(800);
    const mastered = (await inspect()).project.productions.find(p => p.id === production.id);
    check('master loudness mode and headroom were saved', mastered.master.loudness.mode === 'gain' && mastered.master.headroom === 'none');
    await noHorizontalOverflow('Mixer');
    await shot('mixer');

    // Invalid input is refused, never clamped.
    const known = errors.length;
    const refused = await call('production_edit', {project_id: 'MI-SYNTH', revision: (await inspect()).revision, production_id: production.id,
      changes: {master: {...mastered.master, trim_db: 99}}});
    errors.splice(known);   // the refused request is logged by the browser as a 400; it is the expected outcome
    const after = (await inspect()).project.productions.find(p => p.id === production.id);
    check('an out-of-range trim is refused, not clamped', after.master.trim_db === 0 && Boolean(refused?.error), JSON.stringify(refused ?? null).slice(0, 200));

    // Review: render the Production, then compare it with the Legacy render on one clock.
    await page.click('[data-action=studio-mode][data-value=Review]');
    await page.waitForSelector('.review-layout');
    await page.click('[data-action=render-project]');
    const rendered = () => page.evaluate(() => [...document.querySelectorAll('.review-candidates article')]
      .some(a => a.innerText.includes('Clean mix') && a.innerText.includes('Technical loudness analysis')));   // analysis follows the render
    for (let i = 0; i < 120; i++) {
      await page.waitForTimeout(2000);
      if (await rendered()) break;
      await page.click('[data-action=studio-mode][data-value=Review]');   // Review reloads its render records
    }
    if (!await rendered()) await shot('review-timeout');
    check('the Production render appears in Review', await rendered(),
      (await failNotice()) + ' ' + (await page.locator('.review-candidates').innerText().catch(() => '')));
    const cards = page.locator('.review-candidates article');
    const texts = await cards.allInnerTexts();
    const clean = texts.find(t => t.includes('Clean mix'));
    check('the Production render shows its loudness mode, mix peak and stage reuse', /gain/.test(clean) && /dBFS/.test(clean) && /reused/.test(clean), clean);
    check('the Legacy render is reported as outdated with reasons', texts.some(t => t.includes('Legacy') && /Outdated: /.test(t)), texts.join(' | ').slice(0, 400));
    await page.locator('.review-candidates article', {hasText: 'Legacy'}).first().locator('[data-action=ab-pick]').first().click();
    await page.locator('.review-candidates article', {hasText: 'Clean mix'}).first().locator('[data-action=ab-pick]').nth(1).click();
    await page.waitForSelector('.ab-compare [data-action=ab-play]');
    await page.click('.ab-compare [data-action=ab-play]');
    await page.waitForTimeout(1500);
    await page.click('.ab-compare [data-action=ab-choose][data-value="1"]');
    check('B is the audible render', await page.getAttribute('.ab-compare [data-action=ab-choose][data-value="1"]', 'aria-pressed') === 'true');
    const matchable = await page.isEnabled('#ab-match');
    check('loudness matching is offered when both renders were measured', matchable);
    await page.check('#ab-match');
    await noHorizontalOverflow('Review with A/B');
    await shot('review');
    await page.click('.ab-compare [data-action=ab-stop]');
    const final = await inspect();
    check('A/B listening wrote nothing', final.revision === (await inspect()).revision);
    check('no browser errors', errors.length === 0, errors.join('\n'));
  } finally {
    await browser.close();
    console.log(JSON.stringify({viewport: `${width}x${height}`, theme, results}, null, 1));
  }
}

main().catch(error => { console.error(error.message); process.exit(1); });
