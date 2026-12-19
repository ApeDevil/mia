// SPDX-License-Identifier: GPL-3.0-or-later
// Studio panel proportions without a browser: tool shares, clamping, separator keys and side areas folding. Run:
//   node .studio/tests/browser/verify-studio-layout.mjs
import {LAYOUT, TOOL_SHARES, arrangementShare, normalizeLayout, shareOf, sideAreas, stepValue, toolHeight, withFocus, withReset, withShare}
  from '../../mia-ui/studio-layout.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fresh = normalizeLayout(null);

try {
  check('the arrangement starts with 35% beside LYNXtone, 50% beside Voice and 40% beside the Beat Maker and the Bass loop',
    same(TOOL_SHARES, {keyboard: 0.35, microphone: 0.5, beats: 0.4, bass: 0.4}));
  check('the arrangement alone has the whole centre', arrangementShare(fresh, null, {open: false}) === 1);
  check('a collapsed tool leaves the arrangement the whole centre', arrangementShare(fresh, 'keyboard', {collapsed: true}) === 1);
  for (const [tool, share] of Object.entries(TOOL_SHARES)) check(`${tool} opens at its default`, arrangementShare(fresh, tool) === share);
  const focused = withFocus(fresh, 'beats', true);
  check('a focused tool leaves the arrangement nothing', arrangementShare(focused, 'beats') === 0);
  check('focus belongs to one tool', arrangementShare(focused, 'keyboard') === TOOL_SHARES.keyboard);
  check('focusing again shows the arrangement', withFocus(focused, 'beats', false).focused === null);

  const resized = withShare(fresh, 'microphone', 0.704);
  check('a proportion is kept per tool, to the hundredth', arrangementShare(resized, 'microphone') === 0.7 && arrangementShare(resized, 'keyboard') === TOOL_SHARES.keyboard);
  check('a proportion is clamped to its range', withShare(fresh, 'keyboard', 0).shares.keyboard === LAYOUT.share.min && withShare(fresh, 'keyboard', 2).shares.keyboard === LAYOUT.share.max);
  check('reset returns a tool to its default and ends its focus', same(withReset(withFocus(resized, 'microphone', true), 'microphone'), fresh));
  check('stored layouts are checked', same(normalizeLayout({shares: {keyboard: 0.5, beats: 7, other: 0.3, microphone: 'x'}, focused: 'piano'}), {shares: {keyboard: 0.5}, focused: null}));
  check('a stored layout survives a reload', same(normalizeLayout(JSON.parse(JSON.stringify(withFocus(resized, 'keyboard', true)))), withFocus(resized, 'keyboard', true)));

  check('the tool takes its share of the height', same(toolHeight(0.4, 600), {tool: 360, arrangement: 240}));
  check('the arrangement keeps its minimum', same(toolHeight(0.1, 500), {tool: 500 - LAYOUT.arrangementMin, arrangement: LAYOUT.arrangementMin}));
  check('the tool keeps its minimum', same(toolHeight(0.9, 600), {tool: LAYOUT.toolMin, arrangement: 600 - LAYOUT.toolMin}));
  check('without room for both, the tool keeps its minimum and the arrangement the rest', same(toolHeight(0.5, 200), {tool: LAYOUT.toolMin, arrangement: 40}));
  check('in less than the tool minimum the tool takes all and scrolls', same(toolHeight(0.5, 100), {tool: 100, arrangement: 0}));
  check('focus gives the tool the whole height', same(toolHeight(0, 512.6), {tool: 512, arrangement: 0}));
  check('a closed tool takes nothing', same(toolHeight(1, 512), {tool: 0, arrangement: 512}));
  check('every split fills the height exactly', [0.1, 0.33, 0.55, 0.9].every(s => [150, 333, 700, 1100].every(h => { const r = toolHeight(s, h); return r.tool + r.arrangement === h && r.tool >= 0 && r.arrangement >= 0; })));
  check('a dragged height becomes a share', shareOf(360, 600) === 0.4 && shareOf(0, 600) === LAYOUT.share.max && shareOf(600, 600) === LAYOUT.share.min);

  const range = {min: 0.1, max: 0.9, step: 0.05, page: 0.2};
  check('ArrowDown moves the line down: more arrangement', Math.abs(stepValue(0.4, 'ArrowDown', range) - 0.45) < 1e-9);
  check('ArrowUp moves it up: more tool', Math.abs(stepValue(0.4, 'ArrowUp', range) - 0.35) < 1e-9);
  check('Page keys take larger steps', Math.abs(stepValue(0.4, 'PageUp', range) - 0.2) < 1e-9 && Math.abs(stepValue(0.4, 'PageDown', range) - 0.6) < 1e-9);
  check('Home and End go to the limits', stepValue(0.4, 'Home', range) === 0.1 && stepValue(0.4, 'End', range) === 0.9);
  check('steps stop at the limits', stepValue(0.88, 'ArrowDown', range) === 0.9 && stepValue(0.12, 'PageUp', range) === 0.1);
  check('other keys are not the separator\u2019s', stepValue(0.4, 'Enter', range) === null && stepValue(0.4, ' ', range) === null);
  const inspector = {min: 190, max: 480, step: 16, page: 64, reverse: true};
  check('ArrowLeft widens a panel right of its line', stepValue(298, 'ArrowLeft', inspector) === 314 && stepValue(298, 'ArrowRight', inspector) === 282);

  const both = {inspector: true, resources: true}, widths = {inspector: 298, resources: 240};
  check('a wide window shows both side areas', same(sideAreas(1920, both, widths), {resources: true, inspector: true, squeezed: []}));
  check('Resources fold first', same(sideAreas(1000, both, widths), {resources: false, inspector: true, squeezed: ['resources']}));
  check('then the inspector', same(sideAreas(600, both, widths), {resources: false, inspector: false, squeezed: ['resources', 'inspector']}));
  check('the area opened last stays and the other folds', same(sideAreas(1000, both, widths, 'resources'), {resources: true, inspector: false, squeezed: ['inspector']}));
  check('an area opened on purpose stays even when narrow', sideAreas(500, both, widths, 'inspector').inspector === true);
  check('areas that are closed are not counted as folded', same(sideAreas(600, {inspector: false, resources: false}, widths), {resources: false, inspector: false, squeezed: []}));
  check('the widest side areas fit beside the centre at 1920', sideAreas(1920, both, {inspector: 480, resources: 480}).squeezed.length === 0);
  check('the widest side areas fold Resources at 1366', same(sideAreas(1366, both, {inspector: 480, resources: 480}).squeezed, ['resources']));

  console.log(JSON.stringify({ok: true, checks: results.length}, null, 1));
} catch (error) {
  console.log(JSON.stringify({ok: false, error: error.message, results}, null, 1));
  process.exitCode = 1;
}
