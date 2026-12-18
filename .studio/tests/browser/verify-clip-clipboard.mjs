// SPDX-License-Identifier: GPL-3.0-or-later
// Copying, pasting and varying placements (issue 213, program 207) without a browser: the clipboard snapshot keeps
// Tracks, offsets, placements and groups; a paste is one edit of duplicates (or re-created placements after a Cut) with
// the Section that makes room; refusals send nothing; Update all and Make independent name their exact edits. Run:
//   node .studio/tests/browser/verify-clip-clipboard.mjs
import {MAX_ITEMS, afterPaste, copyOf, createdKeys, duplicateEdit, independentEdit, linkState, pasteEdit, pastedGroups, removeEdit, updateAllEdit}
  from '../../mia-ui/clip-clipboard.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

const tracks = ['kick', 'snare', 'hat', 'bass'].map(id => ({id}));
const melody = {notes: [{id: 'n1', beat: 0, duration: 1, pitch: 60, syllable: 's1'}], syllables: [{id: 's1', text: 'la'}]};
const song = {id: 'P', revision: 3, beats: 4, tempo: 96, meter: '4/4', sample_rate: 48000, tracks,
  patterns: [...tracks.map(({id}) => ({id, revision: 1, duration: 4, events: []})), {id: 'kick', revision: 2, duration: 4, events: []}],
  clips: tracks.map(({id}) => ({id: `c-${id}`, track: id, pattern: id, pattern_revision: 1, start: 0, source_start: 0, duration: 1})),
  vocal_tracks: [{id: 'voice', phrases: [{id: 'ph', start: 1, duration: 2, language: 'en', melody, retained_take: 'abc'}]}],
  audio_tracks: [{id: 'rec'}], audio_clips: [{id: 'a1', track: 'rec', asset: 'sample-x', sha256: 'f', source_rate: 48000, source_start: 0, source_end: 48000, start: 2}]};
const member = (kind, id) => {
  if (kind === 'clip') { const item = song.clips.find(clip => clip.id === id); return {kind, item, track: item.track}; }
  if (kind === 'audio') { const item = song.audio_clips[0]; return {kind, item: {...item, duration: 1}, track: item.track}; }
  return {kind, item: song.vocal_tracks[0].phrases[0], track: 'voice'};
};
const four = tracks.map(({id}) => member('clip', `c-${id}`));

try {
  const groups = {g1: {members: ['clip:c-kick', 'clip:c-snare']}, g2: {members: ['clip:c-hat', 'clip:other']}};
  const board = copyOf(song, [...four, member('phrase', 'ph'), member('audio', 'a1')], groups);
  check('copy keeps every member on its own Track at its distance from the earliest, with its length',
    board.items.map(item => `${item.kind}:${item.track}+${item.offset}/${item.duration}`).join() === 'clip:kick+0/1,clip:snare+0/1,clip:hat+0/1,clip:bass+0/1,phrase:voice+1/2,audio:rec+2/1'
      && board.origin === 0 && board.span === 3 && board.project === 'P', JSON.stringify(board.items.map(item => [item.kind, item.offset])));
  check('copy keeps only groups with two or more copied members, as positions',
    JSON.stringify(board.groups) === '[[0,1]]', JSON.stringify(board.groups));
  check('a copied phrase leaves its identity and selected take behind',
    !('id' in board.items[4].placement) && !('retained_take' in board.items[4].placement) && !('start' in board.items[4].placement) && board.items[4].placement.melody.notes[0].id === 'n1');
  check('a copied Audio Clip keeps its source, checksum and region, not its position', (({start, id, track, ...rest}) => !start && !id && !track && rest.sha256 === 'f')(board.items[5].placement));

  const paste = pasteEdit(song, board, 2, {name: 'Extension'});
  const steps = paste.args.steps;
  check('a paste past the end is one composition_apply: the Section first, then one duplicate per member on its Track',
    paste.operation === 'composition_apply' && steps[0].action === 'section_append' && steps[0].args.duration === 4 && paste.songEnd === 8 && paste.first === 1
      && steps.slice(1).map(step => step.action).join() === 'clip_duplicate,clip_duplicate,clip_duplicate,clip_duplicate,vocal_phrase_duplicate,audio_clip_duplicate',
    JSON.stringify(steps.map(step => step.action)));
  check('every duplicate lands at the paste point plus its offset and keeps its Track',
    steps[1].args.clip_id === 'c-kick' && steps[1].args.changes.start === 2 && steps[1].args.changes.track === 'kick'
      && steps[5].args.start === 3 && steps[5].args.phrase_id === 'ph' && steps[5].args.track_id === 'voice' && steps[6].args.start === 4, JSON.stringify(steps.slice(1)));
  const one = pasteEdit(song, copyOf(song, [four[0]]), 2);
  check('one copy inside the song is the single operation, so its Undo is one entry too',
    one.operation === 'clip_duplicate' && one.args.clip_id === 'c-kick' && one.args.changes.start === 2 && one.extendBy === 0, JSON.stringify(one));

  const cut = {...song, clips: song.clips.slice(1), vocal_tracks: [{id: 'voice', phrases: [{id: 'other', start: 3, duration: 1}]}], audio_clips: []};
  const recreated = pasteEdit(cut, copyOf(song, [four[0], member('phrase', 'ph'), member('audio', 'a1')]), 0);
  check('after a Cut the paste re-creates each placement from what Copy kept',
    recreated.args.steps.map(step => step.action).join() === 'clip_place,vocal_phrase_add,audio_clip_add'
      && recreated.args.steps[0].args.pattern === 'kick' && recreated.args.steps[0].args.pattern_revision === 1 && recreated.args.steps[0].args.track === 'kick'
      && recreated.args.steps[1].args.phrase.start === 1 && recreated.args.steps[1].args.track_id === 'voice'
      && recreated.args.steps[2].args.sha256 === 'f' && recreated.args.steps[2].args.start === 2 && recreated.recreated.join() === 'true,true,true',
    JSON.stringify(recreated.args.steps));
  const keys = createdKeys(recreated, {changed: [{id: 'new-c'}, {id: 'new-ph'}, {id: 'new-a'}]});
  check('the created keys follow the clipboard order', keys.join() === 'clip:new-c,phrase:new-ph,audio:new-a', keys.join());
  const repointed = afterPaste(copyOf(song, [four[0], member('phrase', 'ph'), member('audio', 'a1')]), recreated, keys);
  check('after a re-creating paste, later pastes duplicate the copies so identities stay unique',
    repointed.items.map(item => item.source).join() === 'new-c,new-ph,new-a', repointed.items.map(item => item.source).join());
  check('copies of a copied group form a new group', JSON.stringify(pastedGroups(board, ['clip:x', 'clip:y', 'clip:z'], () => 'gN')) === '{"gN":{"members":["clip:x","clip:y"]}}');
  check('no copied group, no presentation edit', pastedGroups(copyOf(song, [four[2]], groups), ['clip:x'], () => 'gN') === null);

  const timed = {...song, audio_clips: [{...song.audio_clips[0], anchor: 'time', start: undefined, start_seconds: 1.25}]};
  const timedPaste = pasteEdit(timed, copyOf(timed, [{kind: 'audio', item: {...timed.audio_clips[0], start: 2, duration: 1}, track: 'rec'}]), 1);
  check('a time-anchored Audio Clip pastes at the elapsed time of its musical position', timedPaste.args.start_seconds === 0.625 && !('start' in timedPaste.args), JSON.stringify(timedPaste.args));

  check('pasting nothing is refused', pasteEdit(song, null, 0).refused === 'Copy or cut Clips first');
  check('a paste into another song is refused before any request', /another song/.test(pasteEdit({...song, id: 'Q'}, board, 0).refused));
  check('a paste whose Track left the song is refused whole', /Track/.test(pasteEdit({...song, tracks: tracks.slice(1)}, board, 0).refused));
  check('a paste whose Pattern revision left the song is refused whole', /Pattern revision/.test(pasteEdit({...song, patterns: song.patterns.slice(1)}, board, 0).refused));
  const many = Array.from({length: MAX_ITEMS + 1}, (_, index) => ({kind: 'clip', item: {...song.clips[0], id: `x${index}`, start: index / 64}, track: 'kick'}));
  check('more than one batch of copies is refused', /at most 63/.test(pasteEdit(song, copyOf(song, many), 0).refused));

  const duplicate = duplicateEdit(song, four, groups);
  check('Ctrl+D places the copy where the selection ends', duplicate.args.steps.map(step => step.args.changes.start).join() === '1,1,1,1' && duplicate.operation === 'composition_apply' && !duplicate.extendBy,
    JSON.stringify(duplicate.args));

  const removal = removeEdit([...four.slice(0, 2), member('phrase', 'ph'), member('audio', 'a1')]);
  check('Delete and Cut remove every kind in one composition_apply',
    removal.operation === 'composition_apply' && removal.args.steps.map(step => step.action).join() === 'clip_remove,clip_remove,vocal_phrase_remove,audio_clip_remove'
      && removal.args.steps[2].args.track_id === 'voice' && removal.args.steps[2].args.phrase_id === 'ph', JSON.stringify(removal.args.steps));
  check('removing one item is its single operation', removeEdit([four[0]]).operation === 'clip_remove');

  const linked = {...song, clips: [...song.clips, {id: 'c-kick-2', track: 'kick', pattern: 'kick', pattern_revision: 2, start: 2, source_start: 0, duration: 1}]};
  const state = linkState(linked, linked.clips[0]);
  check('the link state counts the other placements of the Pattern and those not on its newest revision',
    state.others === 1 && state.latest === 2 && state.behind === 1 && state.total === 2, JSON.stringify(state));
  const update = updateAllEdit(linked, linked.clips[0]);
  check('Update all moves only the linked Clips behind the newest revision, in one clip_update_many',
    update.operation === 'clip_update_many' && update.args.clip_ids.join() === 'c-kick' && update.args.pattern_revision === 2 && update.count === 1, JSON.stringify(update));
  check('nothing behind, nothing to update', updateAllEdit(linked, linked.clips[4]) !== null && updateAllEdit(song, song.clips[1]) === null);
  const independent = independentEdit([member('clip', 'c-kick'), member('clip', 'c-snare'), member('audio', 'a1')]);
  check('Make independent sends clip_unique for the Pattern Clips only, in one edit',
    independent.operation === 'composition_apply' && independent.args.steps.map(step => `${step.action}:${step.args.clip_id}`).join() === 'clip_unique:c-kick,clip_unique:c-snare' && independent.count === 2,
    JSON.stringify(independent));
  check('Make independent of one Clip is the single clip_unique', independentEdit([member('clip', 'c-kick')]).operation === 'clip_unique');
  check('no Pattern Clip, nothing to make independent', independentEdit([member('audio', 'a1')]) === null);
} finally {
  const failed = results.filter(item => !item.ok);
  console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results}, null, 2));
  if (failed.length) process.exitCode = 1;
}
