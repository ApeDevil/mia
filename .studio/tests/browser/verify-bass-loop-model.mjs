// SPDX-License-Identifier: GPL-3.0-or-later
// The Bass loop's model without a browser: the LYNXtone keys in the bass registers and their octave shift, snapping to
// the grid, replacing a note at the same onset, resizing, the loop's timing through the Tempo Map and the plan that
// places the loop as one Pattern and its Clips. Run:
//   node .studio/tests/browser/verify-bass-loop-model.mjs
import {timeMap} from '../../mia-ui/musical-time.js';
import {FALLBACK_SCALES} from '../../mia-ui/keyboard-model.js';
import {LYNX_V4} from '../../mia-ui/lynx-v4-layout.js';
import * as model from '../../mia-ui/bass-loop-model.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const near = (a, b, tolerance = 1e-9) => Math.abs(a - b) <= tolerance;
const project = (tempo = 120, extra = {}) => ({schema_version: 2, tempo, beats: 16, sections: [{id: 's1', name: 'A', start: 0, duration: 16}], ...extra});

try {
  const base = model.bassSettings({root: 0, scale: 'major', left: 5, right: 6});
  check('the bass registers hold the shared key and scale but not its registers', base.left === model.BASS_REGISTERS.left && base.right === model.BASS_REGISTERS.right
    && base.root === 0 && base.mapping === 'lynxtone', JSON.stringify(base));
  const up = model.bassSettings({}, 1), floor = model.bassSettings({}, -9), ceiling = model.bassSettings({}, 9);
  check('the octave shift moves both hands and stops at the bass range', up.left === base.left + 1 && up.right === base.right + 1
    && floor.left === model.BASS_LOW && ceiling.right === model.BASS_HIGH);

  const {keys} = model.bassKeys(LYNX_V4, base, FALLBACK_SCALES);
  const entries = [...keys.values()];
  const left = entries.filter(action => action.hand === 'left' && !action.altered).map(action => action.key);
  const right = entries.filter(action => action.hand === 'right' && !action.altered).map(action => action.key);
  check('the left hand starts on C2 and the right on C3', Math.min(...left) === 36 && Math.min(...right) === 48, JSON.stringify({left, right}));
  check('every key is a named note in the scale or a lowered neighbour', entries.length >= 16 && entries.every(action => /^[A-G][#b♯♭]?\d$/.test(action.name))
    && entries.filter(action => !action.altered).every(action => [0, 2, 4, 5, 7, 9, 11].includes(action.key % 12)), JSON.stringify(entries.slice(0, 4)));
  const raised = [...model.bassKeys(LYNX_V4, up, FALLBACK_SCALES).keys.entries()];
  check('an octave up raises every key by 12', raised.every(([id, action]) => action.key === keys.get(id).key + 12));

  check('a start snaps to the grid and the cycle end wraps to 0', model.snapStart(1.13, '1/16', 4) === 1.25 && model.snapStart(1.13, '1/8', 4) === 1
    && model.snapStart(3.95, '1/16', 4) === 0 && near(model.snapStart(1.13, 'off', 4), 1.13));
  check('a length snaps to the grid and never below one step', model.snapLength(0.6, '1/16') === 0.5 && model.snapLength(0.01, '1/8') === 0.5
    && model.snapLength(0.01, 'off') === model.BASS_LIMITS.minimum);

  let loop = model.freshLoop();
  let placed = model.placeNote(loop, {key: 36, velocity: 90, start: 0.98, length: 0.9}, 4);
  check('a held note is placed snapped, with an id', placed.note.onset === 1 && placed.note.duration === 1 && placed.note.id === 'n1' && placed.loop.notes.length === 1, JSON.stringify(placed.note));
  loop = placed.loop;
  loop = model.placeNote(loop, {key: 43, velocity: 300, start: 3.7, length: 2}, 4).loop;
  const tail = loop.notes.find(note => note.key === 43);
  check('a note never passes the loop end and its velocity stays in MIDI range', tail.onset === 3.75 && tail.duration === 0.25 && tail.velocity === 127, JSON.stringify(tail));
  const replaced = model.placeNote(loop, {key: 36, velocity: 60, start: 1.02, length: 0.5}, 4);
  check('a note on the same key and onset replaces the earlier one', replaced.loop.notes.filter(note => note.key === 36).length === 1
    && replaced.loop.notes.find(note => note.key === 36).velocity === 60);
  const chord = model.placeNote(loop, {key: 40, velocity: 80, start: 1, length: 1}, 4);
  check('another key on the same onset is kept beside it', chord.loop.notes.filter(note => note.onset === 1).length === 2);
  const full = {...model.freshLoop(), notes: Array.from({length: model.BASS_LIMITS.notes}, (_, i) => ({id: `n${i}`, key: 36, onset: 0, duration: 1, velocity: 80}))};
  check('a full loop refuses another note', model.placeNote(full, {key: 40, velocity: 80, start: 0, length: 1}, 4).refused);
  check('removing a note keeps the others', model.removeNote(loop, 'n1').notes.length === 1);

  const long = {...loop, bars: 2, notes: [...loop.notes, {id: 'n9', key: 38, velocity: 80, onset: 6, duration: 2}]};
  const short = model.resizeLoop(long, 1, 4);
  check('shrinking drops notes after the end and trims those that cross it', short.bars === 1 && short.notes.length === 2 && short.notes.every(note => note.onset + note.duration <= 4 + 1e-9));

  const map = timeMap(project(120));
  const timing = model.loopTiming(loop, map, 0);
  check('the loop timing gives seconds and gates through the Tempo Map', near(timing.cycle.seconds, 2) && near(timing.events[0].seconds, 0.5) && near(timing.events[0].gateSeconds, 0.5)
    && near(timing.events[1].seconds, 1.875), JSON.stringify(timing.events));
  const changing = timeMap(project(120, {time: {tempo: [{beat: 0, bpm: 120}, {beat: 2, bpm: 60}], meter: [{bar: 1, numerator: 4, denominator: 4}]}}));
  const slowed = model.loopTiming(loop, changing, 0);
  check('a tempo change inside the cycle moves the later notes', near(slowed.events[1].seconds, 1 + 1.75) && near(slowed.cycle.seconds, 3), JSON.stringify(slowed));

  const span = model.noteSpan(loop, 4), empty = model.noteSpan(model.freshLoop(), 4);
  check('the lane shows at least an octave around the notes', span.low < 36 && span.high > 43 && span.high - span.low >= 12 && empty.low === 36 && empty.high === 48);

  const plan = model.bassPlan({loop, beats: 4, anchor: 14, arrangement: 16, repeats: 2, songEnd: end => Math.ceil(end / 4) * 4, target: {instrument: 'saw'}});
  const actions = plan.steps.map(step => step.action);
  check('the plan extends the song, makes a Track, one Pattern and a Clip per repeat', JSON.stringify(actions) === JSON.stringify(['section_append', 'instrument_track_create', 'pattern_create', 'clip_place', 'clip_place'])
    && plan.extendBy === 8 && plan.songEnd === 24 && plan.first === 14 && plan.last === 22, JSON.stringify(plan));
  const pattern = plan.steps[2].args, clips = plan.steps.slice(3).map(step => step.args);
  check('the Pattern holds the notes and the Clips sit one cycle apart on the new Track', pattern.duration === 4 && pattern.events.length === 2 && pattern.events.every(event => event.kind === 'note')
    && clips[0].start === 14 && clips[1].start === 18 && JSON.stringify(clips[0].track) === JSON.stringify({$ref: [1, 'id']}), JSON.stringify({pattern, clips}));
  const onTrack = model.bassPlan({loop, beats: 4, anchor: 0, arrangement: 16, target: {track: 't1'}});
  check('on an existing Track inside the song the plan only adds the Pattern and Clip', JSON.stringify(onTrack.steps.map(step => step.action)) === JSON.stringify(['pattern_create', 'clip_place'])
    && onTrack.steps[1].args.track === 't1' && onTrack.extendBy === 0);
  let refused = 0;
  for (const args of [{loop: model.freshLoop(), beats: 4, anchor: 0, arrangement: 16, target: {track: 't1'}}, {loop, beats: 4, anchor: 0, arrangement: 16, repeats: 0, target: {track: 't1'}},
    {loop, beats: 4, anchor: 0, arrangement: 16, target: {}}]) { try { model.bassPlan(args); } catch (error) { if (error instanceof RangeError) refused++; } }
  check('an empty loop, zero repeats or no target is refused', refused === 3);
} finally {
  const failed = results.filter(result => !result.ok);
  console.log(JSON.stringify({checks: results.length, failed: failed.length, results: failed.length ? results : undefined}, null, 1));
  if (failed.length || !results.length) process.exitCode = 1;
}
