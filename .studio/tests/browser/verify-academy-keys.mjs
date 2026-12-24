// SPDX-License-Identifier: GPL-3.0-or-later
import {SCALES, changeShape, controlOf, describe, frequencyRatio, partsOf, shapeOf, shapeReached, soundingOf} from '../../mia-ui/pitch-shape.js';
import {SHAPE_PICTURE_MARKUP, phrasePicture, shapeLadder, shapeWaves} from '../../mia-ui/pitch-shape-pictures.js';
import {PHRASE_LIMITS, finishedPhrase, phraseOf, phraseSeconds, recordLift, recordPress, startRecording} from '../../mia-ui/lesson-phrase.js';
import {KEPT_PHRASES} from '../../mia-ui/kept-phrases.js';
import {LESSONS} from '../../mia-ui/academy-lessons.js';
import {validateLesson} from '../../mia-ui/academy-model.js';

const results = [];
const check = (name, ok, detail = '') => results.push({name, ok: Boolean(ok), detail: ok ? '' : JSON.stringify(detail)});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const throws = (run, pattern) => { try { run(); return false; } catch (error) { return pattern.test(error.message); } };
const tones = value => partsOf(shapeOf(value));
const count = (markup, pattern) => (markup.match(pattern) || []).length;

check('the major and minor scales are the ones Mia plays', same(SCALES.major, [0, 2, 4, 5, 7, 9, 11]) && same(SCALES.minor, [0, 2, 3, 5, 7, 8, 10]));
check('a note is a step of the scale', same(tones({kind: 'note', degree: 5}), [[7]]) && same(tones({kind: 'note', degree: 8}), [[12]]));
check('a fifth is seven half steps, one by one or together', same(tones({kind: 'interval', size: 7}).flat().sort((a, b) => a - b), [0, 7]) && tones({kind: 'interval', size: 7, way: 'together'}).length === 1);
check('stacked thirds give major, minor, minor, major, major, minor, diminished', same([1, 2, 3, 4, 5, 6, 7].map(degree => { const [[a, b, c]] = tones({kind: 'triad', degree, top: 19}); return `${b - a}+${c - b}`; }),
  ['4+3', '3+4', '3+4', '4+3', '4+3', '3+4', '3+3']));
check('lowering the third of a triad moves one note by one half step', same(tones({kind: 'triad', third: 4}), [[0, 4, 7]]) && same(tones({kind: 'triad', third: 3}), [[0, 3, 7]]));
check('turning a triad keeps its notes and puts another one lowest', [0, 1, 2].every(turn => { const [chord] = tones({kind: 'triad', turn, top: 24}); return same([...new Set(chord.map(tone => tone % 12))].sort((a, b) => a - b), [0, 4, 7]) && chord[0] % 12 === [0, 4, 7][turn]; }));
const row = moves => tones({kind: 'row', moves, top: 19}), distance = chords => chords.slice(1).reduce((sum, chord, i) => sum + chord.reduce((n, tone, voice) => n + Math.abs(tone - chords[i][voice]), 0), 0);
check('a row whose notes move little travels less than one whose notes move far', distance(row('near')) < distance(row('far')));
check('an octave swings twice as fast', frequencyRatio(12) === 2);
check('a shape that does not fit its ladder is refused', throws(() => shapeOf({kind: 'triad', degree: 7}), /too short/) && throws(() => shapeOf({kind: 'colour'}), /pitch shape is one of/) && throws(() => shapeOf({kind: 'note', degree: 9}), /degree is one of/));
const note = shapeOf({kind: 'note'});
check('an unknown value leaves a shape as it was', changeShape(note, 'degree', 99) === note && changeShape(note, 'home', 1) === note);
check('a goal names only what matters', shapeReached({degree: 3}, changeShape(changeShape(note, 'degree', 3), 'velocity', 110)));

const lessons = LESSONS.map(validateLesson);
check('eleven keyboard lessons, each a second version', lessons.length === 11 && lessons.every(lesson => lesson.version === 2));
for (const lesson of lessons) {
  const kinds = lesson.steps.map(step => step.kind);
  check(`${lesson.id}: hear, guess, move, name, play, make`, kinds[0] === 'listen' && kinds.at(-1) === 'make' && ['predict', 'move', 'name'].every(kind => kinds.includes(kind)) && kinds.some(kind => ['imitate', 'by-ear'].includes(kind)), kinds);
  for (const step of lesson.steps.filter(({picture}) => picture)) {
    const {shape, kinds: drawn} = step.picture;
    check(`${lesson.id}/${step.id}: its pictures are drawn`, drawn.every(kind => { const markup = SHAPE_PICTURE_MARKUP[kind](shape, {labels: (step.terms || []).map(({term}) => term)}); return markup.includes(`data-ps="${kind}"`) && !/NaN|undefined|Infinity/.test(markup); }));
  }
  for (const step of lesson.steps.filter(({kind}) => kind === 'move')) {
    const combinations = step.controls.reduce((list, key) => list.flatMap(shape => controlOf(shape, key).values.map(value => [shape, key, value])).map(([shape, key, value]) => changeShape(shape, key, value)), [step.picture.shape]);
    check(`${lesson.id}/${step.id}: every position of its controls can be drawn, said and heard`, combinations.every(shape => describe(shape) && shapeLadder(shape).includes('ps-note') && soundingOf(shape).every(sound => sound.beats > 0 && sound.tones.length)), combinations.length);
    check(`${lesson.id}/${step.id}: the goal can be reached`, !step.goal || combinations.some(shape => shapeReached(step.goal, shape)));
  }
}

const major = shapeLadder(shapeOf({kind: 'scale'}));
check('a ladder has a rung for every half step and marks home at both ends', count(major, /class="ps-rung/g) === 13 && count(major, /class="ps-rung in home"/g) === 2);
check('the major scale shows two half steps', count(major, /class="ps-step half"/g) === 2 && count(major, /class="ps-step"/g) === 5);
const words = shapeLadder(shapeOf({kind: 'scale'}), {labels: ['fourth', 'sixth', 'seventh', 'major']});
const heights = [...words.matchAll(/class="sp-term" x="[^"]+" y="([^"]+)"/g)].map(match => Number(match[1])).sort((a, b) => a - b);
check('words on the picture never cover each other', heights.length === 3 && heights.slice(1).every((height, i) => height - heights[i] >= 15), heights);
check('letters follow the home note', shapeLadder(shapeOf({kind: 'scale', names: true}), {root: 7}).includes('>7 F♯<'));
check('two notes give two waves', count(shapeWaves(shapeOf({kind: 'interval', size: 12})), /class="sp-trace"/g) === 2);

let recording = startRecording();
recording = recordLift(recordPress(recording, {key: 60, at: 100, velocity: 100}), {key: 60, at: 100.5});
recording = recordLift(recordPress(recording, {key: 64, at: 130, velocity: 100}), {key: 64, at: 130.25});
const phrase = finishedPhrase(recording);
check('a phrase starts with its first note and a long pause is shortened', phrase.notes[0].at === 0 && Math.abs(phrase.notes[1].at - (0.5 + PHRASE_LIMITS.pause)) < 1e-9 && Math.abs(phraseSeconds(phrase) - 2.75) < 1e-9, phrase);
check('a note still held is not part of the phrase yet', finishedPhrase(recordPress(recording, {key: 67, at: 131, velocity: 100})).notes.length === 2);
check('lifting a key that was not pressed changes nothing', recordLift(recording, {key: 1, at: 140}) === recording);
let full = startRecording();
for (let i = 0; i < PHRASE_LIMITS.notes + 5; i++) full = recordLift(recordPress(full, {key: 60, at: i / 10, velocity: 90}), {key: 60, at: i / 10 + .08});
check('a phrase has a limit', finishedPhrase(full).notes.length === PHRASE_LIMITS.notes);
check('an empty or impossible phrase is refused', throws(() => phraseOf({notes: []}), /1 to 64/) && throws(() => phraseOf({notes: [{key: 200, at: 0, seconds: 1}]}), /out of/));
check('a phrase is drawn note by note', count(phrasePicture(phrase), /class="ps-note"/g) === 2 && !/NaN/.test(phrasePicture(phrase)));

let kept = KEPT_PHRASES.keep(KEPT_PHRASES.read(null), {name: 'Mine', phrase, lesson: {id: 'sound-and-keys', title: 'Sound and keys'}, step: 'your-phrase'}, '2026-01-05');
kept = KEPT_PHRASES.read(JSON.parse(JSON.stringify(kept)));
check('a kept phrase survives storage with the lesson it came from', KEPT_PHRASES.itemsOf(kept)[0].origin.lesson === 'sound-and-keys' && same(KEPT_PHRASES.itemsOf(kept)[0].phrase, phrase));
check('a phrase can be removed', KEPT_PHRASES.itemsOf(KEPT_PHRASES.remove(kept, KEPT_PHRASES.itemsOf(kept)[0].id)).length === 0);

const failed = results.filter(result => !result.ok);
for (const {name, detail} of failed) console.log(`FAIL ${name} ${detail}`);
console.log(`${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
