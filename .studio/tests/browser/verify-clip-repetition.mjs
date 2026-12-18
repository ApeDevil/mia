// SPDX-License-Identifier: GPL-3.0-or-later
// Repeating and trimming placed material (issue 214, program 207) without a browser: a repeat places copies one
// selection length apart at their own Tracks and spacing, keeps what fits of a shorter last repetition by a shorter
// window of the same Pattern revision, grows the song with one Section and stays within one batch; trims land on the
// grid inside the Pattern and never inside a sounding note; the end may pass the song end in one edit. Run:
//   node .studio/tests/browser/verify-clip-repetition.mjs
import {allowedCut, boundaryEdit, fewerEdit, fullWindow, repeatEdit, repeatTarget, repeatText, repetitionRun, selectionSpan,
  spanText, steppedBoundary, trimmedEnd, trimmedStart} from '../../mia-ui/clip-repetition.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

const parts = ['kick', 'snare', 'hat', 'bass'];
const hold = {id: 'e-hold', kind: 'note', beat: 1, duration: 2, key: 40, velocity: 90};
const song = {id: 'P', revision: 3, beats: 4, tempo: 96, meter: '4/4', sample_rate: 48000, tracks: parts.map(id => ({id})),
  patterns: parts.map(id => ({id, revision: 1, duration: 4, events: id === 'bass' ? [hold] : [{id: `e-${id}`, kind: 'trigger', beat: 0, duration: .25, key: 36, velocity: 100}]})),
  clips: parts.map(id => ({id: `c-${id}`, track: id, pattern: id, pattern_revision: 1, start: 0, source_start: 0, duration: 4})),
  vocal_tracks: [{id: 'voice', phrases: [{id: 'ph', start: 0, duration: 2}]}], audio_tracks: [{id: 'rec'}],
  audio_clips: [{id: 'a1', track: 'rec', anchor: 'time', start_seconds: 0, source_rate: 48000, source_start: 0, source_end: 48000}]};
const four = parts.map(id => ({kind: 'clip', item: song.clips.find(clip => clip.id === `c-${id}`), track: id}));
const bass = song.clips[3];

try {
  check('a selection spans from its earliest start to its latest end', JSON.stringify(selectionSpan(four)) === '{"origin":0,"span":4,"end":4}');
  const target = repeatTarget(song, four, 31.6, 'bar', 36);
  check('the repeat handle lands on the grid, never before the selection end and never past the Timeline', target === 32
    && repeatTarget(song, four, 1, 'bar', 36) === 4 && repeatTarget(song, four, 50, 'bar', 36) === 36, target);

  const eight = repeatEdit(song, four, 32, {name: 'Extension'});
  const copies = eight.args.steps.slice(1);
  check('eight bars of a four-part bar is one edit of 28 linked copies after one Section', eight.operation === 'composition_apply'
    && eight.args.steps[0].action === 'section_append' && eight.args.steps[0].args.duration === 28 && copies.length === 28
    && copies.every(step => step.action === 'clip_duplicate') && eight.whole === 7 && eight.partial === 0 && eight.songEnd === 32,
  JSON.stringify(eight.args.steps[0]));
  check('every copy keeps its Track and lands one bar after the last, in Timeline order', copies.map(step => `${step.args.clip_id}@${step.args.changes.start}/${step.args.changes.track}`).slice(0, 5).join()
    === 'c-kick@4/kick,c-snare@4/snare,c-hat@4/hat,c-bass@4/bass,c-kick@8/kick', copies.slice(0, 5).map(step => step.args.changes.start));
  check('the copies are reported in the order the Core returns them', eight.first === 1 && eight.kinds.length === 28 && eight.kinds.every(kind => kind === 'clip'));
  check('the readout names the repetitions, the bars, the seconds at 96 BPM and the song end',
    repeatText(song, eight) === 'Repeat: 8 times · 8 bars · 20.0 s · song end bar 2.1 → 9.1', repeatText(song, eight));

  const staggered = repeatEdit(song, [{kind: 'clip', item: {...bass, start: 0}, track: 'bass'}], 10);
  check('a shorter last repetition keeps a shorter window of the same Pattern revision, never cutting the held note',
    staggered.whole === 1 && staggered.partial === 1 && staggered.args.steps.at(-1).action === 'clip_place'
      && JSON.stringify(staggered.args.steps.at(-1).args) === '{"pattern":"bass","pattern_revision":1,"track":"bass","start":8,"source_start":0,"duration":1}'
      && staggered.reach === 9, JSON.stringify(staggered.args.steps));
  const nothing = repeatEdit(song, four, 4);
  check('a drag that ends at the selection end places nothing', nothing === null && repeatText(song, nothing) === 'Repeat: drag past the end');
  const group = repeatEdit({...song, beats: 64}, [four[0], {kind: 'phrase', item: song.vocal_tracks[0].phrases[0], track: 'voice'}], 5);
  check('a shorter last repetition leaves out a member that does not fit whole when it cannot be trimmed',
    group.operation === 'clip_place' && group.copies === 1 && group.extendBy === 0, JSON.stringify(group));
  const mixed = repeatEdit({...song, beats: 64}, [{kind: 'audio', item: {...song.audio_clips[0], start: 0, duration: 1.6}, track: 'rec'},
    {kind: 'phrase', item: song.vocal_tracks[0].phrases[0], track: 'voice'}], 4);
  check('Audio Clips keep their time anchor and phrases their Track when repeated',
    JSON.stringify(mixed.args.steps.map(step => [step.action, step.args.start ?? step.args.start_seconds])) === '[["audio_clip_duplicate",1.25],["vocal_phrase_duplicate",2]]',
    JSON.stringify(mixed.args.steps));
  const many = repeatEdit(song, four, 72);
  check('a repeat that would exceed one batch is refused before any request', many.refused && /at most 63 copies/.test(many.refused), many.refused);

  check('a boundary may fall anywhere except strictly inside a sounding event', allowedCut(song.patterns[3], 2) === 1
    && allowedCut(song.patterns[3], 2.6) === 3 && allowedCut(song.patterns[3], 2.6, -1) === 1 && allowedCut(song.patterns[3], 3.5) === 3.5);
  const end = trimmedEnd(song, bass, 2.2, 1, 12);
  check('the boundary handle snaps and moves out of a held note', end.duration === 1 && end.adjusted && end.start === 0, JSON.stringify(end));
  const restored = trimmedEnd(song, {...bass, duration: 1}, 9, 1, 12);
  check('the boundary handle restores the Pattern up to its own end and no further', restored.duration === 4, JSON.stringify(restored));
  const start = trimmedStart(song, bass, 1.4, .5);
  check('the left trim moves start and source start together, keeps the end and leaves a held note whole', JSON.stringify(start) === '{"start":1,"source_start":1,"duration":3,"adjusted":true}', JSON.stringify(start));
  const back = trimmedStart(song, {...bass, start: 9, source_start: 1, duration: 3}, 2, 1);
  check('the left trim never reaches before the Pattern start', back.start === 8 && back.source_start === 0 && back.duration === 4, JSON.stringify(back));
  check('the keys move a boundary one Snap step, past a held note in the direction of travel',
    steppedBoundary(song, bass, 'end', -1, 1).duration === 3 && steppedBoundary(song, {...bass, duration: 3}, 'end', -1, 1).duration === 1
      && steppedBoundary(song, bass, 'start', 1, 1).start === 1 && steppedBoundary(song, {...bass, start: 1, source_start: 1, duration: 3}, 'start', 1, 1).start === 3);

  const longer = boundaryEdit({...song, clips: [{...bass, start: 2, duration: 2}]}, {...bass, start: 2, duration: 2}, {start: 2, source_start: 0, duration: 4});
  check('an end past the song end is one edit with the Section that makes room', longer.operation === 'composition_apply'
    && longer.args.steps[0].action === 'section_append' && longer.args.steps[0].args.duration === 4
    && JSON.stringify(longer.args.steps[1]) === '{"action":"clip_resize","args":{"clip_id":"c-bass","changes":{"duration":4}}}', JSON.stringify(longer));
  const shorter = boundaryEdit(song, bass, {start: 0, source_start: 0, duration: 1});
  check('a trim inside the song is the resize alone, naming only what changed', shorter.operation === 'clip_resize' && JSON.stringify(shorter.args.changes) === '{"duration":1}');
  check('an unchanged window sends nothing', boundaryEdit(song, bass, {start: 0, source_start: 0, duration: 4}) === null);
  check('the whole Pattern is offered back only to a trimmed Clip that can start at its Pattern start',
    fullWindow(song, bass) === null && JSON.stringify(fullWindow(song, {...bass, start: 3, source_start: 1, duration: 1})) === '{"start":2,"source_start":0,"duration":4}');

  const run = {...song, clips: [bass, {...bass, id: 'r2', start: 4}, {...bass, id: 'r3', start: 8}, {...bass, id: 'other', start: 12, duration: 3}]};
  check('a run is the copies of the same window that follow end to start', repetitionRun(run, bass).map(clip => clip.id).join() === 'c-bass,r2,r3');
  const fewer = fewerEdit(run, bass);
  check('one repetition fewer removes the last copy of the run only', fewer.operation === 'clip_remove' && fewer.args.clip_id === 'r3' && fewer.left === 2
    && fewerEdit(song, bass) === null);
  check('lengths read in bars on bar lines and in beats otherwise, with seconds', spanText(song, 0, 8) === '2 bars · 5.0 s' && spanText(song, 0, 1.5) === '1.5 beats · 0.9 s', spanText(song, 0, 1.5));
} catch (error) {
  console.log(JSON.stringify({results, error: error.message}, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({passed: results.length, results: results.map(item => item.name)}, null, 2));
