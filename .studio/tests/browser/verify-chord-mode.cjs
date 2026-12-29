// SPDX-License-Identifier: GPL-3.0-or-later
// LYNXtone chords in a browser, against a running Mia and a disposable workspace:
//   MIA_UI_URL=http://127.0.0.1:8791/ MIA_THEME=dark MIA_VIEWPORT=1440x900 MIA_SCREENSHOTS=DIR node verify-chord-mode.cjs
// It creates the project "Chords <time>".
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const [width, height] = (process.env.MIA_VIEWPORT || '1440x900').split('x').map(Number);
const theme = process.env.MIA_THEME || 'dark';
const screenshots = process.env.MIA_SCREENSHOTS;
let passed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(detail)}`}`);
  if (!ok) throw new Error(name);
  passed++;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  const browser = await chromium.launch({args: ['--autoplay-policy=no-user-gesture-required']});
  try {
    const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 2, colorScheme: theme});
    await context.addInitScript(value => localStorage.setItem('mia:theme', JSON.stringify(value)), theme);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const call = (operation, args = {}) => page.evaluate(async ([operation, args]) => {
      const {token} = await fetch('/api/session').then(r => r.json());
      const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token}, body: JSON.stringify({operation, arguments: args})});
      const body = await response.json();
      if (!response.ok) throw new Error(`${operation}: ${body.error}`);
      return body.result;
    }, [operation, args]);
    const probe = name => page.evaluate(name => globalThis.miaKeyboardProbe[name](), name);
    const panel = '#keyboard-panel';
    const held = async () => (await probe('held')).map(note => note.key).sort((a, b) => a - b);
    const switches = () => page.locator(`${panel} [data-kb=chords]`).evaluateAll(nodes => Object.fromEntries(nodes.map(n => [n.dataset.value, n.getAttribute('aria-pressed')])));
    const lit = () => page.locator(`${panel} .kb-key.tone`).evaluateAll(nodes => Object.fromEntries(nodes.map(n => [n.dataset.kbKey, n.querySelector('.kb-tone').textContent]).sort()));
    const label = id => page.locator(`${panel} [data-kb-key=${id}] .kb-note`).textContent();
    const chord = async () => await page.locator(`${panel} [data-kb-chord]`).count() ? page.locator(`${panel} [data-kb-chord]`).textContent() : '';
    const code = async id => (await probe('actions'))[id].code;
    const down = async id => page.keyboard.down(await code(id)), up = async id => page.keyboard.up(await code(id));
    const flip = hand => page.click(`${panel} [data-kb=chords][data-value=${hand}]`);
    const shot = async name => {
      if (!screenshots) return;
      fs.mkdirSync(screenshots, {recursive: true});
      await page.screenshot({path: path.join(screenshots, `chords-${width}x${height}-${theme}-${name}.png`)});
    };

    await page.goto(appURL);
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    const project = (await call('create', {title: `Chords ${new Date().toISOString().slice(11, 19)}`, kind: 'composition', schema_version: 2})).project;
    await page.goto(`${appURL}#studio?view=Keyboard&project=${project}`);
    await page.waitForSelector(`${panel} [data-kb-diagram]`);
    if (await page.locator(`${panel} [data-kb=side][data-value=sound]`).isVisible()) await page.click(`${panel} [data-kb=side][data-value=sound]`);
    await page.check(`${panel} input[name=scale][value=natural-minor]`);

    check('keys play single notes until chords are switched on', same(await switches(), {both: 'false', left: 'false', right: 'false'}) && await label('Li2') === 'C3');
    await page.click(`${panel} [data-kb=toggle]`);
    await down('Li2');
    check('a key plays one note and lights no other key', same(await held(), [48]) && same(await lit(), {}));
    await up('Li2');

    await flip('both');
    check('the main switch turns both hands to chords', same(await switches(), {both: 'true', left: 'true', right: 'true'}));
    check('each key names the chord it plays', await label('Li2') === 'Cm' && await label('Lm2') === 'E♭' && await label('Ri2') === 'Cm', [await label('Li2'), await label('Lm2')]);
    await down('Li2');
    check('one key sounds the three notes of C minor', same(await held(), [48, 51, 55]) && await chord() === 'Cm', [await held(), await chord()]);
    check('the other notes of the chord light up and name themselves', same(await lit(), {Lm2: 'E♭3', Lr2: 'G3'}), await lit());
    await page.waitForTimeout(200);
    check('three voices sound', await probe('sounding') === 3, await probe('sounding'));
    await shot('both-cm');
    await down('Ri2');
    check('both hands hold their own chord', same(await held(), [48, 51, 55, 60, 63, 67]));
    await up('Li2');
    check('releasing one chord keeps the other', same(await held(), [60, 63, 67]) && same(await lit(), {Rm2: 'E♭4', Rr2: 'G4'}), [await held(), await lit()]);
    await up('Ri2');
    await page.waitForTimeout(400);
    check('releasing the key ends every note and light', same(await held(), []) && same(await lit(), {}) && await probe('sounding') === 0);

    await down('Rp2');
    check('a chord note beyond the hand lights its key an octave away under its real name', same(await held(), [70, 74, 77]) && same(Object.values(await lit()).sort(), ['D5', 'F5']), [await held(), await lit()]);
    await up('Rp2');

    await flip('right');
    check('the right switch leaves the left hand on chords, and the main switch shows a mix', same(await switches(), {both: 'mixed', left: 'true', right: 'false'}));
    check('the right hand is back to single notes', await label('Ri2') === 'C4' && await label('Li2') === 'Cm');
    await down('Li2'); await down('Rm1');
    check('the left chord sounds under a right-hand melody note', same(await held(), [48, 51, 55, 65]) && await chord() === 'Cm', [await held(), await chord()]);
    await shot('left-chord-right-melody');
    await flip('left');
    check('a held chord keeps its notes when its hand changes to notes', same(await held(), [48, 51, 55, 65]));
    await up('Li2'); await up('Rm1');
    check('and still ends completely', same(await held(), []));
    await flip('right');
    check('the right hand alone can play chords', same(await switches(), {both: 'mixed', left: 'false', right: 'true'}));
    await flip('both');
    check('the main switch completes a mix', same(await switches(), {both: 'true', left: 'true', right: 'true'}));

    await page.keyboard.press('Escape');
    await page.click(`${panel} [data-kb=sustain-latch]`);
    await page.locator(`${panel} [data-kb-key=Li2]`).click();
    check('a sustained chord stays lit while it sounds', same(await held(), []) && (await probe('sustained')).length === 3 && Object.keys(await lit()).length === 3, await lit());
    await page.click(`${panel} [data-kb=panic]`);
    check('All notes off ends it', (await probe('sustained')).length === 0 && same(await lit(), {}));

    await page.click(`${panel} [data-kb=capture-start]`);
    await page.waitForSelector(`${panel} [data-kb-recording]`);
    await down('Li2'); await page.waitForTimeout(120); await up('Li2');
    await page.click(`${panel} [data-kb=capture-stop]`);
    check('a capture keeps the chord as three notes', same((await probe('capture')).notes.map(n => n.key).sort((a, b) => a - b), [48, 51, 55]), await probe('capture'));

    const outside = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('no horizontal page overflow', outside <= 1, outside);
    await page.reload();
    await page.waitForSelector(`${panel} [data-kb-diagram]`);
    check('the choice is kept in this browser', same(await switches(), {both: 'true', left: 'true', right: 'true'}));
    await flip('both');
    check('the main switch returns both hands to single notes', same(await switches(), {both: 'false', left: 'false', right: 'false'}) && await label('Li2') === 'C3');
    check('no page errors', !errors.length, errors);
  } finally {
    await browser.close();
  }
  console.log(`${passed} checks passed`);
}

main().catch(error => { console.error(error.message); process.exit(1); });
