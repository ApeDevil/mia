// SPDX-License-Identifier: GPL-3.0-or-later
// The unified Studio interaction model (issue 144), without a browser: Studio routes with the open tool, legacy views,
// and which Track a tool opened from the Arrangement works on. Run:
//   node .studio/tests/browser/verify-studio-model.mjs
import {STUDIO_TOOLS, STUDIO_VIEWS, readStudioRoute, selectedTrack, studioRouteParams, toolForSelection} from '../../mia-ui/studio-model.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const read = query => readStudioRoute(new URLSearchParams(query));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const write = state => new URLSearchParams(studioRouteParams(state)).toString();

try {
  check('Studio keeps its five views until they are retired', same(STUDIO_VIEWS, ['Arrangement', 'Editor', 'Keyboard', 'Mixer', 'Review']));
  check('the Arrangement has three tools', same(STUDIO_TOOLS, ['keyboard', 'microphone', 'beats']));
  check('no view opens the Arrangement', same(read(''), {view: 'Arrangement', project: null, tool: null}));
  check('an unknown view opens the Arrangement', read('view=Piano&project=P').view === 'Arrangement');
  for (const view of ['Editor', 'Keyboard', 'Mixer', 'Review'])
    check(`the legacy view ${view} stays reachable`, same(read(`view=${view}&project=P`), {view, project: 'P', tool: null}));
  check('a tool opens in the Arrangement', same(read('view=Arrangement&project=P&tool=beats'), {view: 'Arrangement', project: 'P', tool: 'beats'}));
  check('a tool without a view opens in the Arrangement', read('project=P&tool=microphone').tool === 'microphone');
  check('a tool belongs only to the Arrangement', read('view=Mixer&project=P&tool=keyboard').tool === null);
  check('an unknown tool is ignored', read('view=Arrangement&tool=drums').tool === null);
  check('the address names view, project and open tool', write({view: 'Arrangement', project: 'P', tool: 'keyboard'}) === 'view=Arrangement&project=P&tool=keyboard');
  check('without an open tool the address keeps its old form', write({view: 'Arrangement', project: 'P', tool: null}) === 'view=Arrangement&project=P');
  check('other views never carry a tool', write({view: 'Review', project: 'P', tool: 'keyboard'}) === 'view=Review&project=P');
  for (const query of ['view=Arrangement&project=P&tool=keyboard', 'view=Editor&project=P', 'view=Arrangement&project=P'])
    check(`reading and writing ${query} is a round trip`, write(read(query)) === query);

  const project = {id: 'P', tracks: [{id: 'lead'}, {id: 'kit'}], audio_tracks: [{id: 'vox'}],
    clips: [{id: 'c1', track: 'lead'}, {id: 'r1', track: 'kit'}], audio_clips: [{id: 'a1', track: 'vox'}]};
  const selection = fields => ({project: 'P', clip: null, audioClip: null, track: null, section: null, context: 'track', ...fields});
  check('a selected Clip names its Track', selectedTrack(project, selection({context: 'clip', clip: 'c1'})) === 'lead');
  check('a selected Audio Clip names its Audio Track', selectedTrack(project, selection({context: 'audioClip', audioClip: 'a1'})) === 'vox');
  check('a selected Track header names itself', selectedTrack(project, selection({track: 'kit'})) === 'kit');
  check('a Section names no Track', selectedTrack(project, selection({context: 'section', section: 0})) === null);
  check('nothing selected names no Track', selectedTrack(project, selection({})) === null);
  check('a selection of another project names no Track', selectedTrack(project, {...selection({context: 'clip', clip: 'c1'}), project: 'Q'}) === null);
  check('a removed Clip names no Track', selectedTrack(project, selection({context: 'clip', clip: 'gone'})) === null);
  const rhythmic = (p, id) => id === 'r1' ? {start: 0} : null;
  check('the Beat Maker opens a selected placed rhythm', same(toolForSelection(project, selection({context: 'clip', clip: 'r1'}), 'beats', rhythmic), {tool: 'beats', track: 'kit', rhythm: 'r1'}));
  check('the Beat Maker on another Clip works on its Track', same(toolForSelection(project, selection({context: 'clip', clip: 'c1'}), 'beats', rhythmic), {tool: 'beats', track: 'lead', rhythm: null}));
  check('LYNXtone never opens a rhythm', toolForSelection(project, selection({context: 'clip', clip: 'r1'}), 'keyboard', rhythmic).rhythm === null);
  check('Voice works on the selected Audio Track', toolForSelection(project, selection({context: 'audioClip', audioClip: 'a1'}), 'microphone').track === 'vox');
  check('without a selection a tool opens as before', same(toolForSelection(project, selection({}), 'keyboard'), {tool: 'keyboard', track: null, rhythm: null}));

  console.log(JSON.stringify({ok: true, checks: results.length}, null, 1));
} catch (error) {
  console.log(JSON.stringify({ok: false, error: error.message, results}, null, 1));
  process.exitCode = 1;
}
