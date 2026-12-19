// SPDX-License-Identifier: GPL-3.0-or-later
// The Studio Tools row without a browser: its tabs, groups, the shown, held and maximized tab. Run:
//   node .studio/tests/browser/verify-tool-row.mjs
import {PANEL_TABS, STUDIO_TOOLS, TAB_SEPARATOR, TOOL_AREAS, TOOL_TABS, heldTool, maximizedTool, shownTool} from '../../mia-ui/studio-model.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const closed = {open: false, collapsed: false, tool: 'keyboard'};
const none = {editor: false, sample: false, mixer: false, mixerExpanded: false, maximized: null};
const at = (dock, panels = {}, focused = null) => ({dock: {...closed, ...dock}, panels: {...none, ...panels}, focused});

try {
  check('seven tabs in the order LYNXtone, Voice, Beat Maker, Bass | Clip Editor, Sample Lab | Mixer',
    same(TOOL_TABS.map(tab => tab.label), ['LYNXtone', 'Voice', 'Beat Maker', 'Bass', 'Clip Editor', 'Sample Lab', 'Mixer']));
  check('three groups, no nested categories', same([...new Set(TOOL_TABS.map(tab => tab.group))], ['play', 'edit', 'mix']));
  check('every tab names its panel area', TOOL_TABS.every(tab => tab.area) && STUDIO_TOOLS.every(id => TOOL_TABS.find(tab => tab.id === id).area === TOOL_AREAS[id]));
  check('every tab has a separator', TOOL_TABS.every(tab => TAB_SEPARATOR[tab.id]) && same(PANEL_TABS, ['editor', 'sample', 'mixer']));
  check('nothing open shows no tab', shownTool(at({})) === null && heldTool(at({})) === null);
  check('an open tool shows its tab', shownTool(at({open: true, tool: 'beats'})) === 'beats');
  check('a collapsed tool shows nothing but holds its tab', shownTool(at({open: true, collapsed: true, tool: 'microphone'})) === null
    && heldTool(at({open: true, collapsed: true, tool: 'microphone'})) === 'microphone');
  check('a panel shows its tab', shownTool(at({}, {sample: true})) === 'sample' && shownTool(at({}, {editor: true})) === 'editor');
  check('a panel over a collapsed tool shows the panel', shownTool(at({open: true, collapsed: true}, {mixer: true})) === 'mixer');
  check('a focused tool is maximized', maximizedTool(at({open: true, tool: 'keyboard'}, {}, 'keyboard')) === 'keyboard'
    && maximizedTool(at({open: true, tool: 'beats'}, {}, 'keyboard')) === null);
  check('the expanded Mixer is maximized', maximizedTool(at({}, {mixer: true, mixerExpanded: true})) === 'mixer');
  check('the Clip Editor and Sample Lab keep their own maximized state', maximizedTool(at({}, {sample: true, maximized: 'sample'})) === 'sample'
    && maximizedTool(at({}, {editor: true, maximized: 'sample'})) === null);
  check('a collapsed panel is never maximized', maximizedTool(at({open: true, collapsed: true}, {}, 'keyboard')) === null);
  console.log(JSON.stringify({ok: true, checks: results.length}));
} catch (error) {
  console.log(JSON.stringify({ok: false, error: error.message, results}, null, 2));
  process.exitCode = 1;
}
