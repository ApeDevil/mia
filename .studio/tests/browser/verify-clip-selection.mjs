// SPDX-License-Identifier: GPL-3.0-or-later
// Selecting several pieces of material and moving groups (issue 212, program 207) without a browser: material keys in
// Timeline order, Ctrl toggles with groups, Shift ranges across Tracks, marquee hits, group and ungroup edits, and the
// one exact-revision edit that moves a selection by one distance on its own Tracks. Run:
//   node .studio/tests/browser/verify-clip-selection.mjs
import {describe, expand, groupEdit, groupOf, isOneGroup, marqueeHits, materialOf, range, rectangle, toggle, ungroupEdit}
  from '../../mia-ui/clip-selection.js';
import {selectionDelta, selectionMoveEdit} from '../../mia-ui/clip-movement.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

const tracks = ['kick', 'snare', 'hat', 'bass'].map(id => ({id}));
const song = {id: 'P', beats: 4, tempo: 96, meter: '4/4', sample_rate: 48000, tracks,
  clips: tracks.map(({id}) => ({id: `c-${id}`, track: id, pattern: id, pattern_revision: 1, start: 0, source_start: 0, duration: 4})),
  vocal_tracks: [{id: 'voice', phrases: [{id: 'ph', start: 1, duration: 2}]}],
  audio_tracks: [{id: 'rec'}], audio_clips: [{id: 'a1', track: 'rec', anchor: 'beat', start: 2}]};
const audioSpan = clip => ({start: clip.start, duration: 1});

try {
  const material = materialOf(song, audioSpan);
  check('material lists Clips, phrases and Audio Clips in Timeline order with their rows',
    material.map(item => `${item.key}@${item.row}`).join() === 'clip:c-kick@0,clip:c-snare@1,clip:c-hat@2,clip:c-bass@3,phrase:ph@4,audio:a1@5',
    material.map(item => `${item.key}@${item.row}`).join());

  const all = tracks.map(({id}) => `clip:c-${id}`);
  const groups = {g1: {members: ['clip:c-kick', 'clip:c-snare']}};
  const present = new Set(material.map(item => item.key));
  check('a grouped item brings its group', expand(['clip:c-snare'], groups, present).sort().join() === 'clip:c-kick,clip:c-snare');
  check('an absent member is not selected', expand(['clip:c-kick'], {g: {members: ['clip:c-kick', 'clip:gone']}}, present).join() === 'clip:c-kick');
  check('Ctrl adds an item', toggle(['clip:c-hat'], 'clip:c-bass', {}, present).join() === 'clip:c-hat,clip:c-bass');
  check('Ctrl on a selected item takes it out', toggle(['clip:c-hat', 'clip:c-bass'], 'clip:c-bass', {}, present).join() === 'clip:c-hat');
  check('Ctrl on a grouped item adds and removes its whole group',
    toggle(['clip:c-hat'], 'clip:c-kick', groups, present).length === 3 && toggle(['clip:c-hat', ...groups.g1.members], 'clip:c-snare', groups, present).join() === 'clip:c-hat');

  check('Shift selects every row between, within the time span', range(material, 'clip:c-kick', 'clip:c-bass').join() === all.join());
  check('Shift across a vocal row keeps only material overlapping the span',
    range(material, 'clip:c-bass', 'audio:a1').join() === 'clip:c-bass,phrase:ph,audio:a1', range(material, 'clip:c-bass', 'audio:a1').join());
  const short = materialOf({...song, clips: [{...song.clips[0], duration: 1}, {...song.clips[1], start: 2, duration: 1}]}, audioSpan);
  check('Shift spans the time from the earlier start to the later end', range(short, 'clip:c-kick', 'clip:c-snare').join() === 'clip:c-kick,clip:c-snare');
  check('Shift without an anchor selects the item alone', range(material, 'clip:none', 'clip:c-hat').join() === 'clip:c-hat');

  const boxes = [{key: 'a', left: 0, top: 0, right: 10, bottom: 10}, {key: 'b', left: 0, top: 20, right: 10, bottom: 30}, {key: 'c', left: 50, top: 0, right: 60, bottom: 10}];
  check('a rectangle hits what it touches, drawn in any direction', marqueeHits(boxes, rectangle(12, 25, 5, 5)).join() === 'a,b');
  check('a rectangle in empty space hits nothing', !marqueeHits(boxes, rectangle(20, 0, 40, 40)).length);

  check('the selection is named in words', describe(['clip:a', 'clip:b', 'phrase:c']) === '2 Clips and 1 vocal phrase' && describe(['audio:x']) === '1 Audio Clip');
  check('Group needs two items and writes one new group', groupEdit(['clip:a'], 'g') === null && groupEdit(all, 'g2').g2.members.length === 4);
  check('Ungroup dissolves every group a selected item belongs to', JSON.stringify(ungroupEdit(['clip:c-snare', 'clip:c-hat'], groups)) === '{"g1":null}'
    && ungroupEdit(['clip:c-hat'], groups) === null);
  check('a selection that is exactly one group is recognized', isOneGroup(['clip:c-snare', 'clip:c-kick'], groups, present) && !isOneGroup(all, groups, present));
  check('a member is found in its group', groupOf(groups, 'clip:c-kick') === 'g1' && groupOf(groups, 'clip:c-hat') === null);

  const members = song.clips.map(item => ({kind: 'clip', item, track: item.track}));
  check('a selection moves by one distance limited by its earliest member', selectionDelta(members, -3, 36) === 0);
  check('and by its latest member at the Timeline end', selectionDelta([{item: {start: 2, duration: 4}}, {item: {start: 0, duration: 1}}], 40, 36) === 30);
  const moved = selectionMoveEdit(song, members, 8);
  check('moving past the end appends the Section first, then every move, as one composition_apply',
    moved.operation === 'composition_apply' && moved.args.steps[0].action === 'section_append' && moved.args.steps[0].args.duration === 8
    && moved.args.steps.slice(1).every((step, i) => step.action === 'clip_move' && step.args.clip_id === song.clips[i].id && step.args.changes.start === 8)
    && moved.extendBy === 8 && moved.songEnd === 12, JSON.stringify(moved));
  const inside = selectionMoveEdit({...song, beats: 16}, members, 4);
  check('a move inside the song is only the moves', inside.args.steps.length === 4 && inside.extendBy === 0 && inside.songEnd === 16);
  const mixed = selectionMoveEdit({...song, beats: 16}, [{kind: 'phrase', item: {id: 'ph', start: 1, duration: 2}, track: 'voice'},
    {kind: 'audio', item: {id: 'a1', anchor: 'beat', start: 2, duration: 1}, track: 'rec'}], 2);
  check('phrases and Audio Clips move with their own operations on their own Tracks',
    mixed.args.steps.map(step => step.action).join() === 'vocal_phrase_edit,audio_clip_edit' && mixed.args.steps[0].args.track_id === 'voice'
    && mixed.args.steps[0].args.changes.start === 3 && mixed.args.steps[1].args.changes.start === 4, JSON.stringify(mixed));
  check('no distance, no edit', selectionMoveEdit(song, members, 0) === null);
} catch (error) {
  console.log(JSON.stringify({ok: false, error: error.message, results}, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({ok: true, checks: results.length}, null, 2));
