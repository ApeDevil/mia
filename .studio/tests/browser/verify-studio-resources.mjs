// SPDX-License-Identifier: GPL-3.0-or-later
// Studio Resources (issue 210, program 207) without a browser: which Instruments, Samples and Patterns the sidebar
// lists, which Tracks accept a drop, and the one exact-revision edit a drop or a place button sends. Run:
//   node .studio/tests/browser/verify-studio-resources.mjs
import {RESOURCE_SECTIONS, SHARED_RESOURCES, acceptsDrop, placeTarget, resourceItems, resourcePlacement, resourcesMarkup} from '../../mia-ui/studio-resources.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const icon = name => `<svg data-glyph="${name}"></svg>`;
const project = {id: 'P', beats: 32, tempo: 96, sample_rate: 48000, meter: '4/4',
  instruments: [{id: 'kit', name: 'Kit', engine: 'graph'}, {id: 'pad', engine: 'sfizz'}],
  tracks: [{id: 'drums', name: 'Drums', instrument: 'kit'}, {id: 'keys', name: 'Keys', instrument: 'pad'}],
  audio_tracks: [{id: 'vox', name: 'Vox'}],
  patterns: [{id: 'beat', name: 'Beat', revision: 1, duration: 4, events: []}, {id: 'beat', name: 'Beat', revision: 2, duration: 4, events: []},
    {id: 'long', name: 'Long', revision: 1, duration: 40, events: []}],
  clips: [{id: 'c1', pattern: 'beat', pattern_revision: 1, track: 'drums', start: 0, duration: 4}]};
const samples = [{id: 'take', name: 'Take 1', origin_kind: 'recording', sha256: 'a'.repeat(64), sample_rate: 48000, frames: 96000},
  {id: 'long-take', name: 'Long take', origin_kind: 'audio-recipe', sha256: 'b'.repeat(64), sample_rate: 48000, frames: 48000 * 30},
  {id: 'broken', name: 'No metadata'}];

try {
  check('three placeable sections in order, then the shared Library kinds',
    RESOURCE_SECTIONS.map(s => s.kind).join() === 'instrument,sample,pattern' && SHARED_RESOURCES.map(s => s.kind).join() === 'sound-object,instrument,sample,voice');
  const items = resourceItems(project, samples);
  check('Instruments name their engine and how many Tracks play them', items.instrument.map(i => `${i.name}|${i.facts}`).join() === 'Kit|Graph Instrument · on 1 Track,Keys Instrument|Sample instrument · on 1 Track', JSON.stringify(items.instrument));
  check('Samples list recordings and derived Samples with their length, not rows without audio facts',
    items.sample.map(i => `${i.id}|${i.facts}`).join() === 'take|Recording · 2.0 s,long-take|Sample · 30.0 s', JSON.stringify(items.sample));
  check('Patterns list each Pattern once at its newest revision with its placements',
    items.pattern.map(i => `${i.id}|${i.facts}`).join() === 'beat|4 beats · r2 · 1 placement,long|40 beats · r1 · 0 placements', JSON.stringify(items.pattern));

  check('Instruments and Patterns drop on instrumental Tracks only', acceptsDrop('instrument', project, 'drums') && acceptsDrop('pattern', project, 'keys') && !acceptsDrop('pattern', project, 'vox') && !acceptsDrop('instrument', project, 'vox'));
  check('Samples drop on Audio Tracks only', acceptsDrop('sample', project, 'vox') && !acceptsDrop('sample', project, 'drums') && !acceptsDrop('sample', project, 'nowhere'));

  const pattern = resourcePlacement('pattern', 'beat', project, {track: 'keys', beat: 8});
  check('a Pattern places its newest revision as one clip_place at the beat', pattern.operation === 'clip_place' && JSON.stringify(pattern.args) === JSON.stringify({pattern: 'beat', pattern_revision: 2, track: 'keys', start: 8}), JSON.stringify(pattern));
  check('a Pattern near the end is kept inside the song', resourcePlacement('pattern', 'beat', project, {track: 'keys', beat: 31}).args.start === 28);
  check('a Pattern needs an instrumental Track', /instrumental Track/.test(resourcePlacement('pattern', 'beat', project, {track: 'vox'}).refused) && /instrumental Track/.test(resourcePlacement('pattern', 'beat', project, {}).refused));
  check('a Pattern longer than the song is refused, not cut', /longer than the song/.test(resourcePlacement('pattern', 'long', project, {track: 'keys'}).refused));

  const assign = resourcePlacement('instrument', 'kit', project, {track: 'keys'});
  check('an Instrument on another instrumental Track assigns it there', assign.operation === 'instrument_track_assign' && assign.args.instrument_id === 'kit' && assign.args.track_id === 'keys' && assign.label === 'Kit on Keys', JSON.stringify(assign));
  check('an Instrument already on the Track is refused', /already plays Kit/.test(resourcePlacement('instrument', 'kit', project, {track: 'drums'}).refused));
  const create = resourcePlacement('instrument', 'pad', project, {});
  check('an Instrument without an instrumental Track makes a new Track', create.operation === 'instrument_track_create' && create.args.instrument_id === 'pad' && create.args.changes.name === 'Keys Instrument', JSON.stringify(create));

  const sample = resourcePlacement('sample', 'take', project, {track: 'vox', beat: 4, samples});
  const step = sample.args.steps.at(-1);
  check('a Sample adds one whole Audio Clip on the Audio Track', sample.operation === 'composition_apply' && sample.args.steps.length === 1 && step.action === 'audio_clip_add'
    && step.args.track === 'vox' && step.args.asset === 'take' && step.args.sha256 === 'a'.repeat(64) && step.args.source_start === 0 && step.args.source_end === 96000 && step.args.start === 4 && step.args.repeats === 1, JSON.stringify(sample));
  const fresh = resourcePlacement('sample', 'take', project, {beat: 0, samples}).args.steps.at(-1).args;
  check('a Sample without an Audio Track makes one named after it', fresh.new_track === 'Take 1' && !('track' in fresh), JSON.stringify(fresh));
  const extend = resourcePlacement('sample', 'long-take', project, {track: 'vox', beat: 24, samples});
  check('a Sample that passes the end appends a Section in the same edit', extend.args.steps[0].action === 'section_append' && extend.extendBy > 0 && extend.args.steps[1].action === 'audio_clip_add', JSON.stringify(extend));
  check('a missing Sample is refused', /no longer/.test(resourcePlacement('sample', 'gone', project, {samples}).refused));

  check('the place target names the bar and the Track', placeTarget(project, {track: 'keys', beat: 8}) === 'bar 3.1 on Keys' && placeTarget(project, {beat: 0}) === 'bar 1.1; no Track selected', placeTarget(project, {track: 'keys', beat: 8}));

  const html = resourcesMarkup(project, items, {escape, icon, track: 'vox', beat: 8});
  check('every item is a drag source with its own place button', (html.match(/data-draggable/g) || []).length === 6 && (html.match(/data-action="resource-place"/g) || []).length === 6);
  check('with an Audio Track selected, Pattern place buttons say why they are unavailable', (html.match(/aria-disabled="true"/g) || []).length === 2 && /Select an instrumental Track to place Beat/.test(html));
  check('Patterns open in the Clip Editor by name', /data-command="pattern" data-value="beat"/.test(html));
  check('the shared section opens each Library kind', SHARED_RESOURCES.every(s => html.includes(`data-action="resource-kind" data-value="${s.kind}"`)));
  const locked = resourcesMarkup(project, items, {escape, icon, editable: false});
  check('a read-only song lists resources without drag or place', !/data-draggable|resource-place/.test(locked) && /read-only/.test(locked));
  check('names are escaped', resourcesMarkup({...project, instruments: [{id: 'x', name: '<b>', engine: 'graph'}]}, resourceItems({...project, instruments: [{id: 'x', name: '<b>', engine: 'graph'}]}), {escape, icon}).includes('&lt;b&gt;'));
} catch (error) {
  console.error(error.message);
}
for (const result of results) console.log(`${result.ok ? 'ok  ' : 'FAIL'} ${result.name}${result.ok ? '' : ' ' + result.detail}`);
const failed = results.filter(result => !result.ok).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
process.exitCode = failed || results.length < 22 ? 1 : 0;
