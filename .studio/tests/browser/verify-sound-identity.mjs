// SPDX-License-Identifier: GPL-3.0-or-later
// Run: node .studio/tests/browser/verify-sound-identity.mjs
import {readFileSync} from 'node:fs';
import {CLICK_KIND, FALLBACK_KIND, SOUND_KINDS, soundKind, trackSoundKind} from '../../mia-ui/sound-identity.js';
import {GLYPHS} from '../../mia-ui/glyphs.js';
import {divisionOf, ring, swapDivision} from '../../mia-ui/beat-maker-model.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};

try {
  const wanted = ['kick', 'snare', 'tom', 'hat', 'cymbal', 'clap', 'snap', 'drop', 'shaker', 'click'];
  check('every named kind exists in order', JSON.stringify(SOUND_KINDS.map(kind => kind.id)) === JSON.stringify(wanted));
  for (const kind of [...SOUND_KINDS, FALLBACK_KIND]) check(`glyph ${kind.glyph} is registered`, Boolean(GLYPHS[kind.glyph]));
  check('glyphs differ', new Set([...SOUND_KINDS, FALLBACK_KIND].map(kind => GLYPHS[kind.glyph].stroke)).size === SOUND_KINDS.length + 1);
  check('the click kind is the metronome', CLICK_KIND.id === 'click');

  const names = {
    'Kick 808': 'kick', 'Bass Drum': 'kick', 'Low Punch': 'kick', 'Soft Thud': 'kick',
    'Snare Cloud': 'snare', 'Rimshot': 'snare', 'Floor Tom': 'tom', 'Hollow Mallet': 'tom',
    'Closed Hi-Hat': 'hat', 'Open hihat': 'hat', 'Ride Cymbal': 'cymbal', 'Crash': 'cymbal',
    'Hand Clap': 'clap', 'Paper Snap': 'snap', 'Finger snap': 'snap', 'Copper Drop': 'drop', 'Water drip': 'drop',
    'Egg Shaker': 'shaker', 'Brush Scatter': 'shaker', 'Focus Click': 'click', 'Felt Tick': 'click', 'Glass Switch': 'click',
    'Wooden Ping': 'percussion', '': 'percussion',
  };
  for (const [name, id] of Object.entries(names)) check(`name ${name || '(none)'} → ${id}`, soundKind({name}).id === id, soundKind({name}).id);
  check('id words count', soundKind({id: 'graph-paper-snap', name: 'Untitled'}).id === 'snap');
  check('a word inside another word does not count', soundKind({name: 'Tomorrow Chord'}).id === 'percussion' && soundKind({name: 'Hatchet'}).id === 'percussion');
  check('tags place an unnamed sound', soundKind({name: 'Tin Strike', tags: ['impulse', 'metal']}).id === 'cymbal'
    && soundKind({name: 'Nameless', tags: ['sine', 'transient', 'pitch-envelope']}).id === 'kick'
    && soundKind({name: 'Nameless', tags: ['noise', 'high-pass', 'percussion']}).id === 'hat'
    && soundKind({name: 'Nameless', tags: ['noise', 'low-pass']}).id === 'shaker');
  check('a name wins over tags', soundKind({name: 'Paper Snap', tags: ['noise', 'high-pass']}).id === 'snap');
  check('an unknown sound falls back', soundKind({name: 'Lantern', tags: ['sine']}) === FALLBACK_KIND);

  const project = {instruments: [{id: 'i1', name: 'Snare Cloud sampler'}], tracks: [{id: 't1', name: 'Beat', instrument: 'i1'}, {id: 't2', name: 'Kick', instrument: 'none'}, {id: 't3', name: 'Lead'}]};
  check('a Track is known by its Instrument', trackSoundKind(project, project.tracks[0])?.id === 'snare');
  check('a Track is known by its name', trackSoundKind(project, project.tracks[1])?.id === 'kick');
  check('an unknown Track has no sound kind', trackSoundKind(project, project.tracks[2]) === null);

  const division = {4: 'straight', 8: 'straight', 16: 'straight', 3: 'triplet', 6: 'triplet', 12: 'triplet', 24: 'triplet', 5: 'straight'};
  for (const [steps, kind] of Object.entries(division)) check(`4/4: ${steps} steps are ${kind}`, divisionOf(Number(steps), 4) === kind);
  check('3/4: 3 and 6 steps are straight, 9 triplet', divisionOf(3, 3) === 'straight' && divisionOf(6, 3) === 'straight' && divisionOf(9, 3) === 'triplet');
  const eighths = ring({id: 'r', steps: 8, hits: [0, 2, 4, 6], accents: [], key: 42});
  const triplets = swapDivision(eighths, 4);
  check('8 eighths become 12 triplets', !triplets.refused && triplets.ring.steps === 12);
  check('shared steps keep their strokes', ['hit', 'rest', 'rest', 'hit', 'rest', 'rest', 'hit', 'rest', 'rest', 'hit', 'rest', 'rest'].join() === triplets.ring.cells.join(), triplets.ring.cells.join());
  const back = swapDivision(triplets.ring, 4);
  check('12 triplets return to 8 eighths', !back.refused && back.ring.steps === 8 && back.ring.cells.join() === eighths.cells.join());
  check('24 triplets become 16', swapDivision(ring({id: 'r', steps: 24, key: 42}), 4).ring.steps === 16);
  check('5 steps cannot switch', Boolean(swapDivision(ring({id: 'r', steps: 5, key: 42}), 4).refused));
  check('16 straight steps would need 24', swapDivision(ring({id: 'r', steps: 16, key: 42}), 4).ring.steps === 24);

  const source = readFileSync(new URL('../../mia-ui/sound-identity.js', import.meta.url), 'utf8');
  check('the module makes no request and imports nothing', !/\bimport\b|fetch\(|XMLHttpRequest/.test(source));
  console.log(JSON.stringify({ok: true, checks: results.length}, null, 1));
} catch (error) {
  console.log(JSON.stringify({ok: false, error: error.message, passed: results.filter(r => r.ok).length}, null, 1));
  process.exitCode = 1;
}
