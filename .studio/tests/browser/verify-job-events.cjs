// SPDX-License-Identifier: GPL-3.0-or-later
// Job states and the job event stream in the UI (#83): a render that waits says queued with its position, a queued
// render can be cancelled from Production activity, and the page follows job state from GET /api/events instead
// of reading `jobs` on a timer. Needs a running Mia with the synthetic MI-SYNTH project (install_mi_synth.py).
//   MIA_UI_URL=http://127.0.0.1:8791/ node verify-job-events.cjs
const {chromium} = require('playwright');

const appURL = process.env.MIA_UI_URL || 'http://127.0.0.1:8791/';
const project = process.env.MIA_PROJECT_ID || 'MI-SYNTH';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width: 1280, height: 800}, deviceScaleFactor: 1});
  const errors = [], reads = [], streams = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('request', request => {
    if (request.url().endsWith('/api/events')) streams.push(Date.now());
    const body = request.postData();
    if (body && request.url().endsWith('/api/operation') && JSON.parse(body).operation === 'jobs') reads.push(Date.now());
  });
  const call = (operation, args) => page.evaluate(async ([operation, args]) => {
    const {token} = await fetch('/api/session').then(r => r.json());
    const response = await fetch('/api/operation', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Mia-Token': token},
      body: JSON.stringify({operation, arguments: args})});
    const body = await response.json();
    return response.ok ? body.result : {error: body.error};
  }, [operation, args]);
  const activity = () => page.evaluate(() => document.getElementById('jobs')?.textContent || '');
  try {
    await page.goto(appURL + '#projects');
    await page.waitForFunction(() => Boolean(document.getElementById('app-version')?.textContent));
    await page.waitForTimeout(500);
    check('the page opens one job event stream', streams.length === 1, `${streams.length} streams`);
    // Two different requests: the render takes the render lock, the passage waits for it.
    const first = await call('render', {project_id: project});
    for (let i = 0; i < 200 && (await call('job', {job: first.id})).state === 'queued'; i++) await page.waitForTimeout(50);
    check('a render with nothing before it runs', (await call('job', {job: first.id})).state === 'running');
    const second = await call('production_audition', {project_id: project, start: 0, end: 4});
    const third = await call('production_audition', {project_id: project, start: 4, end: 8});
    check('the waiting jobs are queued with their positions', second.state === 'queued' && third.state === 'queued'
      && second.position === 1 && third.position === 2, JSON.stringify([first.state, second.state, second.position, third.state, third.position]));
    const loaded = reads.length;
    await page.waitForFunction(() => /queued · position 2/.test(document.getElementById('jobs')?.textContent || ''), null, {timeout: 15000});
    check('Production activity shows the queue without reading jobs', reads.length === loaded, `${reads.length - loaded} reads`);
    const summary = await page.locator('.production-activity summary').innerText();
    check('the activity summary counts queued renders', /queued/.test(summary), summary);
    await page.locator('.production-activity summary').click();
    const cancel = page.locator(`[data-action=cancel-job][data-value="${third.id}"]`);
    check('a queued render offers Cancel', await cancel.count() === 1);
    await cancel.click();
    await page.waitForFunction(id => (window.__jobs = document.getElementById('jobs')?.textContent || '').includes('cancelled'), third.id, {timeout: 15000});
    const after = await call('job', {job: third.id});
    check('the cancelled render never started', after.state === 'cancelled', JSON.stringify(after).slice(0, 200));
    // The render and the passage finish; the page learns it from the stream alone.
    const settled = reads.length;
    await page.waitForFunction(() => {
      const text = document.getElementById('jobs')?.textContent || '';
      return !/running|queued/.test(text);
    }, null, {timeout: 300000});
    const final = await call('jobs', {});
    const state = id => final.find(job => job.id === id)?.state;
    check('the render and the queued passage finished in order', ['passed', 'review'].includes(state(first.id)) && state(second.id) === 'passed',
      JSON.stringify([state(first.id), state(second.id)]));
    check('no timer read jobs while they ran', reads.length - settled <= 1, `${reads.length - settled} reads`);
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
  }
}

main().then(() => {
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail && !r.ok ? ' — ' + r.detail : ''}`);
  console.log(`${results.filter(r => r.ok).length}/${results.length} checks passed`);
}, error => {
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}`);
  console.error(error.message);
  process.exit(1);
});
