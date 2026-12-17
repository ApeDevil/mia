// SPDX-License-Identifier: GPL-3.0-or-later
// Editing Clips in place (issue 150), without a browser: which editor a Clip opens, what its heading says, and which
// Clip a selection returns to. Run:
//   node .studio/tests/browser/verify-clip-editing.mjs
import {EDITOR_SURFACES, clipEditor, clipSelector, editorSubject, selectedClip} from '../../mia-ui/clip-editing.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const note = {kind: 'note', beat: 0, duration: 1, key: 60, velocity: 90};
const hit = {kind: 'trigger', beat: 0, duration: .1, key: 36, velocity: 90};
const project = {id: 'P', schema_version: 2,
  patterns: [{id: 'lead', revision: 1, events: [note]}, {id: 'lead', revision: 2, events: [note, note]}, {id: 'kit', revision: 1, events: [hit]},
    {id: 'ring', revision: 1, events: [hit], description: 'rhythm'}, {id: 'mixed', revision: 1, events: [note, hit]}, {id: 'empty', revision: 1, events: []}],
  clips: [{id: 'a', pattern: 'lead', pattern_revision: 1, track: 'T1'}, {id: 'b', pattern: 'lead', pattern_revision: 2, track: 'T1'},
    {id: 'k', pattern: 'kit', pattern_revision: 1, track: 'T2'}, {id: 'r', pattern: 'ring', pattern_revision: 1, track: 'T2'},
    {id: 'm', pattern: 'mixed', pattern_revision: 1, track: 'T3'}, {id: 'e', pattern: 'empty', pattern_revision: 1, track: 'T3'}],
  audio_clips: [{id: 'v', track: 'A1'}],
  vocal_tracks: [{id: 'V1', phrases: [{id: 's', delivery: 'sung'}, {id: 'w', delivery: 'spoken'}]}]};
const placed = (p, id) => id === 'r' ? {start: 0} : null;
const open = (command, value, options) => clipEditor(project, {command, value}, options);

try {
  check('every editor names its surface and area', Object.values(EDITOR_SURFACES).every(e => ['detail', 'beats'].includes(e.surface) && e.area && e.name));
  check('a note Pattern opens as notes in the detail editor', open('clip', 'a').kind === 'notes' && open('clip', 'a').surface === 'detail');
  check('a Pattern of only triggers opens as triggers', open('clip', 'k').kind === 'triggers');
  check('a Pattern with notes and triggers opens as notes', open('clip', 'm').kind === 'notes');
  check('an empty Pattern opens as notes', open('clip', 'e').kind === 'notes');
  check('a placed rhythm opens in the Beat Maker when the song is writable', open('clip', 'r', {writable: true, placedRhythm: placed}).surface === 'beats');
  check('a placed rhythm of a protected song shows its triggers instead', open('clip', 'r', {writable: false, placedRhythm: placed}).kind === 'triggers');
  check('a sung phrase opens the sung phrase editor', open('phrase', 's').kind === 'sung' && open('phrase', 's').area === 'voice');
  check('a spoken phrase opens the spoken phrase editor', open('phrase', 'w').kind === 'spoken');
  check('an Audio Clip opens the Audio Clip editor', open('audioClip', 'v').kind === 'audio' && open('audioClip', 'v').track === 'A1');
  check('an unknown Clip opens nothing', open('clip', 'x') === null && open('phrase', 'x') === null && open('audioClip', 'x') === null);
  check('a section or legacy song opens nothing', open('section', '0') === null && clipEditor({...project, schema_version: 1}, {command: 'clip', value: 'a'}) === null);
  check('a shared Pattern counts every Clip of it', open('clip', 'a').sharedBy === 2 && open('clip', 'k').sharedBy === 1);
  check('the heading names the material', editorSubject(open('clip', 'k')) === 'Triggers' && editorSubject(open('audioClip', 'v')) === 'Audio Clip');
  check('the heading names the sharing', editorSubject(open('clip', 'a'), 1) === 'Notes · shared by 2 Clips');
  check('the heading says when the viewed revision is not the one the Clip plays',
    editorSubject(open('clip', 'a'), 2) === 'Notes · shared by 2 Clips · viewing r2, the Clip plays r1', editorSubject(open('clip', 'a'), 2));
  check('nothing to edit gives no heading', editorSubject(null) === '');
  check('a selected Clip, its Pattern or one of its events return to the Clip',
    ['clip', 'pattern', 'event'].every(context => JSON.stringify(selectedClip({context, clip: 'a'})) === '{"command":"clip","value":"a"}'));
  check('a selected phrase or Audio Clip returns to it', selectedClip({context: 'phrase', phrase: 's'}).command === 'phrase' && selectedClip({context: 'audioClip', audioClip: 'v'}).value === 'v');
  check('a Track, a Section or nothing returns to no Clip', [{context: 'track', track: 'T1'}, {context: 'section', section: 0}, {context: 'pattern', clip: null}, null].every(s => selectedClip(s) === null));
  check('the Clip selector is exact and quoted', clipSelector({command: 'clip', value: 'a"b'}) === '.music-block[data-command="clip"][data-value="a\\"b"]' && clipSelector(null) === null);
} finally {
  const failed = results.filter(r => !r.ok);
  console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results}, null, 1));
  if (failed.length) process.exitCode = 1;
}
