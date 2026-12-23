// SPDX-License-Identifier: GPL-3.0-or-later
import {LAYER_NAMES, bassNote, changePiece, chordNotes, heardLayers, hertz, notesOf, pieceOf, soundingOf, tuneDifference, validatePiece} from '../../mia-ui/lesson-piece.js';
import {PIECE_SURFACE, startPieceLesson, stepPiece, validatePieceLesson} from '../../mia-ui/academy-piece-model.js';
import {currentStep, currentTarget} from '../../mia-ui/academy-loop-model.js';
import {PIECE_LESSONS} from '../../mia-ui/academy-piece-lessons.js';
import {SOUND_LESSONS} from '../../mia-ui/academy-sound-lessons.js';
import {RHYTHM_LESSONS} from '../../mia-ui/academy-rhythm-lessons.js';
import {LESSONS} from '../../mia-ui/academy-lessons.js';
import {LESSON_PATH, STAGES, firstUnfinished, lessonAfter, placeOf} from '../../mia-ui/academy-path.js';
import {KEPT_PIECES} from '../../mia-ui/kept-pieces.js';
import {PIECE_PICTURE_MARKUP, ladderPicture} from '../../mia-ui/piece-pictures.js';

const results = [];
const check = (name, ok, detail = '') => results.push({name, ok: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.stringify(detail)});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const throws = (fn, pattern) => { try { fn(); return false; } catch (error) { return pattern.test(error.message); } };

const every = [...PIECE_LESSONS, ...SOUND_LESSONS, ...RHYTHM_LESSONS, ...LESSONS];
const order = LESSON_PATH.map(place => place.id);
check('every lesson stands on the path exactly once', same([...order].sort(), every.map(l => l.id).sort()), order);
check('every lesson comes after the lessons it needs', every.every(l => (l.requires || []).every(need => order.indexOf(need) >= 0 && order.indexOf(need) < order.indexOf(l.id))),
  every.filter(l => (l.requires || []).some(need => order.indexOf(need) >= order.indexOf(l.id))).map(l => l.id));
check('lessons are numbered stage by stage from 1.1', order[0] === 'inside-a-piece' && placeOf('inside-a-piece').number === '1.1' && placeOf('pulse-and-tempo').number === '2.1'
  && LESSON_PATH.every(p => STAGES[Number(p.number.split('.')[0]) - 1].id === p.stage));
check('each lesson names the next one and the last names none', LESSON_PATH.every((p, i) => (lessonAfter(p.id)?.id ?? null) === (order[i + 1] ?? null)));
check('the next lesson is the first unfinished one', firstUnfinished(id => ['inside-a-piece', 'sound-is-movement'].includes(id)).id === 'high-low-loud-soft' && firstUnfinished(() => true) === null);
check('every stage has lessons or planned titles, and stages without lessons come last', STAGES.every(s => s.lessons.length + s.planned.length > 0)
  && STAGES.map(s => s.lessons.length > 0).lastIndexOf(true) < STAGES.findIndex(s => s.lessons.length === 0));

const piece = pieceOf(null, {tempo: 120, bars: 2, layers: ['tune', 'chords', 'bass', 'beat'], chords: [1, 4], tune: [0, null, null, null, 7, 4, null, 0]});
check('home is middle C and an octave doubles its speed', Math.abs(hertz(60) - 261.63) < 0.01 && Math.abs(hertz(72) / hertz(60) - 2) < 1e-9);
check('chords are stacks of thirds in the scale', same(chordNotes(1), [48, 52, 55]) && same(chordNotes(4), [53, 57, 60]) && same(chordNotes(6), [57, 60, 64]) && same(chordNotes(5), [55, 59, 62]));
check('the bass plays the root of each chord unless told otherwise', same(piece.bass, [1, 4]) && bassNote(4) === 41);
check('a tune note lasts until the next one, two beats at most', same(notesOf(piece).tune.map(n => n.beats), [2, 1, 2, 1]));
check('the bass strikes with the kick', same(notesOf(piece).bass.map(n => n.at), notesOf(piece).beat.filter(n => n.drum === 'kick').map(n => n.at)));
check('two bars at 120 last four seconds and events come in order', soundingOf(piece).timing.cycle.seconds === 4 && soundingOf(piece).timing.events.every((e, i, all) => i === 0 || e.seconds >= all[i - 1].seconds));
check('a silent layer is not heard', soundingOf(changePiece(piece, 'layers', {layer: 'beat'})).timing.events.every(e => !e.rings) && heardLayers(changePiece(piece, 'layers', {layer: 'beat'})).length === 3);
check('switching a layer twice brings it back', same(changePiece(changePiece(piece, 'layers', {layer: 'bass'}), 'layers', {layer: 'bass'}), piece));
check('one place holds one note: another replaces it and the same takes it away', changePiece(piece, 'tune', {column: 0, note: 4}).tune[0] === 4 && changePiece(piece, 'tune', {column: 0, note: 0}).tune[0] === null);
check('a fixed column and a note off the ladder stay as they are', changePiece(pieceOf(piece, {open: [1]}), 'tune', {column: 0, note: 4}).tune[0] === 0 && changePiece(piece, 'tune', {column: 1, note: 1}) === piece);
check('fewer rungs move each note to the nearest', same(changePiece(pieceOf(null, {rungs: 'twelve', tune: [0, 3, 6, 11, 10, 5, 1, 12]}), 'rungs', {rungs: 'seven'}).tune, [0, 2, 5, 11, 9, 5, 0, 12]));
check('a bass on the root follows its chord and any other stays', same(changePiece(piece, 'chords', {bar: 0, degree: 6}).bass, [6, 4]) && same(changePiece(pieceOf(piece, {bass: [5, 4]}), 'chords', {bar: 0, degree: 6}).bass, [5, 4]));
check('an unfitting piece is refused', throws(() => pieceOf(null, {tune: [0]}), /8 fitting/) && throws(() => pieceOf(null, {layers: ['choir']}), /Layers are/) && throws(() => pieceOf(null, {tempo: 500}), /Tempo takes/)
  && throws(() => pieceOf(null, {muted: ['bass']}), /silent/) && throws(() => pieceOf(null, {rungs: 'five', tune: [5, null, null, null, null, null, null, null]}), /tune/));
check('a piece survives being stored', same(validatePiece(JSON.parse(JSON.stringify(piece))), piece));
check('a wrong note is said by height', same(tuneDifference(pieceOf(null, {tune: [4, 4, null, 4, null, null, null, null]}), pieceOf(null, {tune: [2, 7, 0, null, null, null, null, null]})).map(d => d.words), ['is too low', 'is too high', 'should be silent', 'is missing']));

const lessons = PIECE_LESSONS.map(validatePieceLesson);
check('seven lessons validate, each through all six kinds of step', lessons.length === 7 && lessons.every(l => same(l.steps.map(s => s.kind), ['hear', 'predict', 'move', 'name', 'match', 'make'])));
check('no lesson claims a next lesson in its text', every.every(l => !/Next:/.test(l.texts?.complete || '')));

function reach({goal, controls}, state) {
  const events = [], set = (key, value) => events.push({type: 'set', key, value}), now = state.piece;
  if (goal.key === 'layers') for (const layer of now.layers) if (!goal.only.includes(layer)) set('layers', {layer});
  if (goal.does === 'uses') goal.notes.forEach((note, i) => { const column = now.tune.lastIndexOf(null) - i; set('tune', {column, note}); });
  if (goal.does === 'home') {
    const open = now.open.slice(0, goal.least);
    open.forEach((column, i) => set('tune', {column, note: i === open.length - 1 ? 0 : 4}));
  }
  if (goal.key === 'rungs') set('rungs', {rungs: goal.rungs});
  if (goal.key === 'bass') now.chords.forEach((degree, bar) => set('bass', {bar, degree}));
  if (goal.key === 'chords') set('chords', {bar: now.chords.length - 1, degree: goal.last});
  for (const key of controls) if (!events.some(e => e.key === key)) set(key, key === 'layers' ? {layer: now.layers[0]} : {column: 0, note: 0});
  return events;
}
function solve(state) {
  const target = currentTarget(state).piece, own = state.piece, events = [], set = (key, value) => events.push({type: 'set', key, value});
  for (const layer of own.layers) if (own.muted.includes(layer) !== target.muted.includes(layer)) set('layers', {layer});
  target.tune.forEach((note, column) => { if (note !== own.tune[column]) set('tune', {column, note: note ?? own.tune[column]}); });
  for (const key of ['chords', 'bass']) target[key].forEach((degree, bar) => { if (degree !== own[key][bar]) set(key, {bar, degree}); });
  return events.filter(e => currentStep(state).controls.includes(e.key));
}
for (const lesson of lessons) {
  let state = startPieceLesson(lesson), kept = 0;
  const send = event => { const result = stepPiece(state, event); state = result.state; kept += result.effects.filter(e => e.type === 'keep').length; return result.effects; };
  const at = step => `${lesson.id}/${step.id}`;
  while (!state.complete) {
    const step = currentStep(state);
    if (step.kind === 'hear') send({type: 'played'});
    if (step.kind === 'predict') { send({type: 'answer', answer: step.answer}); check(`${at(step)}: the answer is right`, state.right); }
    if (step.kind === 'move') {
      check(`${at(step)}: the goal is not reached at the start`, !PIECE_SURFACE.reached(step.goal, state.piece));
      for (const event of reach(step, state)) send(event);
      check(`${at(step)}: the goal can be reached`, state.stepDone, state.piece);
    }
    if (step.kind === 'match') {
      step.targets.forEach((target, i) => {
        const first = send({type: 'check'})[0].text, second = send({type: 'check'})[0].text;
        check(`${at(step)}: target ${i + 1} says how much is off, then where`, /^Not yet: /.test(first) && /^Not yet: /.test(second) && first !== second, [first, second]);
        for (const event of solve(state)) send(event);
        send({type: 'check'});
        check(`${at(step)}: target ${i + 1} can be matched`, state.solved);
        if (!state.stepDone) send({type: 'next'});
      });
      check(`${at(step)}: targets are seen, then seen after a check, then heard only`, same(step.targets.map(t => t.see), ['shown', 'after', 'hidden']));
    }
    if (step.kind === 'make') send({type: 'keep'});
    for (const picture of step.pictures) check(`${at(step)}: the ${picture} picture has no broken number`, !/NaN|undefined|Infinity/.test(PIECE_PICTURE_MARKUP[picture](step.start)));
    const before = state.index;
    send({type: 'continue'});
    if (!state.complete && state.index === before) { check(`${at(step)}: the step can be finished`, false); break; }
  }
  check(`${lesson.id}: the lesson ends and one piece is kept`, state.complete && kept === 1);
}

const open = ladderPicture(pieceOf(null, {tune: [0, null, null, null, null, null, null, null], open: [1]}), {editable: true, cursor: {column: 1, note: 0}});
check('only open places are buttons, and one of them takes the focus', (open.match(/role="button"/g) || []).length === 8 && (open.match(/tabindex="0"/g) || []).length === 1);
const collection = KEPT_PIECES.keep(KEPT_PIECES.read(null), {name: 'A', piece, lesson: {id: 'home', title: 'Home'}, step: 's'}, '2026-12-23');
check('a kept piece is read back unchanged', same(KEPT_PIECES.read(JSON.parse(JSON.stringify(collection))).pieces[0].piece, piece));
check('layers have a fixed order from tune to beat', same(LAYER_NAMES, ['tune', 'chords', 'bass', 'beat']));

const failed = results.filter(r => !r.ok);
console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results: failed}, null, 2));
process.exit(failed.length ? 1 : 0);
