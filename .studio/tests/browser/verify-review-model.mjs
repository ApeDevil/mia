// SPDX-License-Identifier: GPL-3.0-or-later
// What the Arrangement says about rendering, what the transport offers and how the render level lines up, without a
// browser. Run:
//   node .studio/tests/browser/verify-review-model.mjs
import {beatLevels, inspectorView, levelHeight, levelPath, levelRow, renderState, selects, transportCue} from '../../mia-ui/review-model.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const near = (a, b) => Math.abs(a - b) < 1e-9;
const project = {id: 'P', revision: 7};
const detail = extra => ({project, current_candidate: null, rendered_revision: null, newest_render: null, ...extra});
const current = {name: 'P.mp3', run: 'mia-1', revision: 7, source: 'digest-7'};
const newest = {name: 'P.mp3', run: 'mia-0', revision: 6, source: 'digest-6'};

try {
  check('an unrendered project says Not rendered', renderState(detail()).state === 'absent' && renderState(detail()).label === 'Not rendered');
  check('a current render is current', renderState(detail({current_candidate: current})).state === 'current');
  const stale = renderState(detail({rendered_revision: 6, newest_render: newest}));
  check('an earlier render is outdated and names its revision', stale.state === 'stale' && stale.label === 'Render r6 · outdated' && stale.tone === 'warning', JSON.stringify(stale));
  const running = renderState(detail({current_candidate: current}), [{id: 'j', project: 'P', revision: 7, state: 'running'}]);
  check('a running render wins over the current one', running.state === 'running' && running.label === 'Rendering');
  check('a queued render names its position', renderState(detail(), [{id: 'j', project: 'P', revision: 7, state: 'queued', position: 2}]).title === 'Queued at position 2');
  const failed = renderState(detail({newest_render: newest}), [{id: 'j', project: 'P', revision: 7, state: 'failed', error: 'No space'}]);
  check('a failed render of this revision says so with the reason', failed.state === 'failed' && failed.error === 'No space' && failed.tone === 'error', JSON.stringify(failed));
  check('a failure of an earlier revision is not this revision\'s failure', renderState(detail({newest_render: newest}), [{id: 'j', project: 'P', revision: 6, state: 'failed'}]).state === 'stale');
  check('a cancelled render after a failure does not hide it', renderState(detail(), [{id: 'c', project: 'P', revision: 7, state: 'cancelled'}, {id: 'j', project: 'P', revision: 7, state: 'failed'}]).state === 'failed');
  check('a current render outlives an earlier failed attempt', renderState(detail({current_candidate: current}), [{id: 'j', project: 'P', revision: 7, state: 'failed'}]).state === 'current');
  check('other projects and passage auditions do not count', renderState(detail(), [{id: 'a', project: 'Q', revision: 7, state: 'running'}, {id: 'b', project: 'P', revision: 7, state: 'running', audition: true}]).state === 'absent');

  check('the transport offers nothing without a render', transportCue(detail()) === null);
  const cue = transportCue(detail({current_candidate: current, newest_render: newest}));
  check('the transport offers the current render first', cue.kind === 'Current render' && cue.run === 'mia-1' && cue.source === 'digest-7' && cue.current);
  const outdated = transportCue(detail({newest_render: newest}));
  check('otherwise it offers the newest render, named outdated', outdated.kind === 'Outdated render' && outdated.revision === 6 && !outdated.current);

  check('nothing is drawn without a render', levelRow({cue: null}).status === 'absent');
  check('the level waits for the timing check', levelRow({cue, alignment: {status: 'pending'}}).status === 'pending');
  check('different timing is not drawn', levelRow({cue: outdated, alignment: {status: 'differs', revision: 6}}).status === 'differs');
  check('unverified timing is not drawn and says why', /no source/.test(levelRow({cue: outdated, alignment: {status: 'unverified', reason: 'no source'}}).text));
  check('an unknown alignment is not drawn', levelRow({cue, alignment: {status: 'audition'}}).status === 'unverified');
  check('verified timing starts measuring', levelRow({cue, alignment: {status: 'exact'}}).status === 'loading');
  const drawn = levelRow({cue, alignment: {status: 'exact'}, drawing: {state: 'drawn', columns: [0, 1]}});
  check('the current render is drawn as current', drawn.status === 'drawn' && !drawn.historical && drawn.label === 'Current render r7');
  const kept = levelRow({cue: outdated, alignment: {status: 'compatible'}, drawing: {state: 'drawn', columns: [0]}});
  check('an outdated render with the same timing is drawn as historical', kept.status === 'drawn' && kept.historical && /Outdated r6/.test(kept.label));
  check('a measuring error is shown', levelRow({cue, alignment: {status: 'exact'}, drawing: {state: 'error', error: 'budget'}}).text === 'budget');

  const rate = 100, frames = 400, data = new Float32Array(frames);
  for (let f = 100; f < 200; f++) data[f] = f % 2 ? .5 : -.5;
  const columns = beatLevels([data], rate, beat => beat, 4, 4);
  check('levels are taken per beat through the time map', near(columns[0], 0) && near(columns[1], .5) && near(columns[2], 0) && near(columns[3], 0), Array.from(columns).join(' '));
  const slow = beatLevels([data], rate, beat => beat * 2, 2, 2);
  check('a slower tempo moves the level to the right beats', near(slow[0], .5) && near(slow[1], 0), Array.from(slow).join(' '));
  check('columns past the audio stay silent', beatLevels([data], rate, beat => beat, 8, 8).slice(4).every(v => v === 0));
  check('the loudest channel decides', beatLevels([new Float32Array(400), data], rate, beat => beat, 4, 4)[1] === .5);
  check('no audio gives no level', beatLevels([], rate, beat => beat, 4, 4).every(v => v === 0));
  check('the drawing spans -48 to 0 dBFS', levelHeight(1) === 1 && near(levelHeight(10 ** (-24 / 20)), .5) && levelHeight(10 ** (-60 / 20)) === 0 && levelHeight(0) === 0);
  check('the path covers every column', levelPath([0, 1], 32).startsWith('M0,16.0L1,0.0L2,16'));

  check('the inspector shows the selection by default', inspectorView(null) === 'selection' && inspectorView('x') === 'selection' && inspectorView('review') === 'review');
  check('the inspector shows the keyboard profile only while LYNXtone is open', inspectorView('keyboard', true) === 'keyboard' && inspectorView('keyboard', false) === 'selection' && inspectorView('keyboard') === 'selection');
  check('selecting in the song selects', ['clip', 'audioClip', 'phrase', 'track', 'section', 'tempoPoint'].every(selects) && !selects('jump_section') && !selects('zoom_in'));
} finally {
  const passed = results.filter(item => item.ok).length;
  console.log(JSON.stringify({passed, failed: results.length - passed, results}, null, 1));
}
