// SPDX-License-Identifier: GPL-3.0-or-later
// Moving material along its Track and the empty bars after the song end (issue 211, program 207) without a browser:
// the Timeline's visible end, snapping, nudging, the position text and the one exact-revision edit a move sends. Run:
//   node .studio/tests/browser/verify-clip-movement.mjs
import {EMPTY_BARS, edgeScroll, moveEdit, movePlace, movedStart, nudgedStart, snapTo, timelineEnd} from '../../mia-ui/clip-movement.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const song = (beats, extra = {}) => ({id: 'P', beats, tempo: 96, meter: '4/4', sample_rate: 48000, ...extra});
const clip = {id: 'c', pattern: 'p', pattern_revision: 1, track: 't', start: 0, duration: 4};

try {
  const one = song(4);
  check('a one-bar song shows eight empty bars after its end', timelineEnd(one) === 4 + 4 * EMPTY_BARS, timelineEnd(one));
  check('a long song shows at least a quarter of its length after its end', timelineEnd(song(400)) === 500, timelineEnd(song(400)));
  check('the visible end of a song that stops mid-bar lies on a bar line', timelineEnd(song(6)) % 4 === 0 && timelineEnd(song(6)) > 6 + 4 * 7, timelineEnd(song(6)));
  const waltz = song(12, {meter: '3/4'});
  check('the empty bars follow the Meter Map', timelineEnd(waltz) === 12 + 3 * EMPTY_BARS, timelineEnd(waltz));
  check('showing the empty bars does not change the song', one.beats === 4);

  check('bar snap goes to the nearest bar line', snapTo(one, 5.9, 'bar') === 4 && snapTo(one, 6.1, 'bar') === 8);
  check('a beat grid rounds to the grid', snapTo(one, 2.3, 1) === 2 && snapTo(one, 2.3, .25) === 2.25);
  check('Snap off keeps the exact beat', snapTo(one, 2.3, 0) === 2.3);

  check('a move lands on the grid', movedStart(one, clip, 9.2, 'bar') === 8, movedStart(one, clip, 9.2, 'bar'));
  check('a move never starts before the song start', movedStart(one, clip, -3, 1) === 0);
  check('a move into the empty bars stops where the Timeline ends', movedStart(one, clip, 500, 1) === timelineEnd(one) - 4);
  check('a move bounded by the song end stays inside it', movedStart(one, clip, 9, 1, one.beats) === 0);

  check('a nudge is one bar with bar snap', nudgedStart(one, {start: 8, duration: 4}, 1, 'bar') === 12 && nudgedStart(one, {start: 8, duration: 4}, -1, 'bar') === 4);
  check('a nudge from between bar lines reaches the adjacent line', nudgedStart(one, {start: 9, duration: 4}, -1, 'bar') === 8 && nudgedStart(one, {start: 9, duration: 4}, 1, 'bar') === 12);
  check('with Snap off a nudge steps by beats', nudgedStart(one, {start: 2, duration: 1}, 1, 0) === 3 && nudgedStart(one, {start: 2.5, duration: 1}, 1, 0) === 3,
    nudgedStart(one, {start: 2.5, duration: 1}, 1, 0));
  check('a nudge goes to the next grid step', nudgedStart(one, {start: 2.3, duration: 1}, 1, .5) === 2.5 && nudgedStart(one, {start: 2.5, duration: 1}, -1, .5) === 2);
  check('a nudge stops at the start and at the Timeline end', nudgedStart(one, clip, -1, 1) === 0
    && nudgedStart(one, {start: timelineEnd(one) - 4, duration: 4}, 1, 1) === timelineEnd(one) - 4);

  const inside = movePlace(song(32), 8, 4);
  check('the position names the bar and beat', inside.text === 'bar 3.1' && inside.reach.extendBy === 0, inside.text);
  const beyond = movePlace(one, 24, 4);
  check('the position past the end says how the song end changes', beyond.text === 'bar 7.1 · song end bar 2.1 → 8.1' && beyond.reach.songEnd === 28, beyond.text);

  const four = song(16);
  check('no edit when the start does not change', moveEdit(four, 'clip', {...clip, start: 4}, 4, {duration: 4}) === null);
  const plain = moveEdit(four, 'clip', clip, 8, {duration: 4, name: 'Beat'});
  check('a move inside the song is one clip_move on the same Track',
    plain.operation === 'clip_move' && JSON.stringify(plain.args) === '{"clip_id":"c","changes":{"start":8}}' && plain.extendBy === 0, JSON.stringify(plain));
  const grow = moveEdit(four, 'clip', clip, 26, {duration: 4, name: 'Beat'});
  check('a move past the end appends a Section to the end of that bar and moves in one composition_apply',
    grow.operation === 'composition_apply' && grow.extendBy === 16 && grow.songEnd === 32
    && JSON.stringify(grow.args.steps) === '[{"action":"section_append","args":{"name":"Beat","duration":16}},{"action":"clip_move","args":{"clip_id":"c","changes":{"start":26}}}]',
    JSON.stringify(grow));
  check('a move that ends exactly at the song end does not extend', moveEdit(four, 'clip', clip, 12, {duration: 4}).operation === 'clip_move');
  const audio = moveEdit(four, 'audio', {id: 'a', track: 'v', start: 0, duration: 2}, 4, {duration: 2});
  check('an Audio Clip moves with audio_clip_edit', audio.operation === 'audio_clip_edit' && JSON.stringify(audio.args) === '{"clip_id":"a","changes":{"start":4}}');
  const timed = moveEdit(four, 'audio', {id: 'a', track: 'v', anchor: 'time', start: 0, duration: 2}, 4, {duration: 2});
  check('a time-anchored Audio Clip moves by its start in seconds', JSON.stringify(timed.args.changes) === '{"start_seconds":2.5}', JSON.stringify(timed.args));
  const phrase = moveEdit(four, 'phrase', {id: 'ph', start: 0, duration: 4}, 20, {duration: 4, track: 'vt'});
  check('a vocal phrase past the end grows the song in the same edit',
    phrase.operation === 'composition_apply' && phrase.args.steps[1].action === 'vocal_phrase_edit'
    && JSON.stringify(phrase.args.steps[1].args) === '{"track_id":"vt","phrase_id":"ph","changes":{"start":20}}' && phrase.args.steps[0].args.name === 'Extension');

  check('the edge scroll is still away from the edges', edgeScroll(500, 100, 900) === 0);
  check('the edge scroll moves right near the right edge, faster at it', edgeScroll(880, 100, 900) > 0 && edgeScroll(899, 100, 900) > edgeScroll(870, 100, 900));
  check('the edge scroll moves left near the left edge and past it', edgeScroll(110, 100, 900) < 0 && edgeScroll(20, 100, 900) === -24);
} catch (error) {
  console.log(JSON.stringify({ok: false, error: error.message, results}, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({ok: true, checks: results.length, results: results.map(item => item.name)}, null, 2));
