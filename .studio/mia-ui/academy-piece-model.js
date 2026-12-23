// SPDX-License-Identifier: GPL-3.0-or-later
import {fail, startLesson, stepLesson, validateLesson} from './academy-loop-model.js';
import {CHORD_CHOICES, LAYERS, PIECE_CONTROLS, RUNGS, barsApart, beatOfColumn, changePiece, heardLayers, isHome, lastNote, pieceOf, sameList, tempoDifference, tuneDifference} from './lesson-piece.js';

export const PIECE_LESSON_FORMAT = 'mia-piece-lesson/1';
export const PIECE_PICTURES = Object.freeze(['lanes', 'ladder', 'pull', 'keys', 'heights']);
const PLAY_ROUNDS = 4;

const GOALS = Object.freeze({
  layers: {check: goal => Array.isArray(goal.only) && goal.only.every(name => LAYERS[name]), reached: (goal, piece) => sameList([...heardLayers(piece)].sort(), [...goal.only].sort())},
  uses: {check: goal => goal.notes?.length > 0, reached: (goal, piece) => goal.notes.every(note => piece.tune.includes(note))},
  home: {check: goal => Number.isInteger(goal.from) && Number.isInteger(goal.least),
    reached: (goal, piece) => { const added = piece.tune.slice(goal.from).filter(note => note !== null); return added.length >= goal.least && isHome(lastNote(piece)); }},
  rungs: {check: goal => Boolean(RUNGS[goal.rungs]), reached: (goal, piece) => piece.rungs === goal.rungs},
  bass: {check: goal => goal.follows === 'chords', reached: (goal, piece) => sameList(piece.bass, piece.chords)},
  chords: {check: goal => CHORD_CHOICES.includes(goal.last), reached: (goal, piece) => piece.chords.at(-1) === goal.last},
});
const kindOfGoal = goal => GOALS[goal.does || goal.key];

function playOf(play, where) {
  const rounds = play.rounds ?? 1;
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > PLAY_ROUNDS) fail(where, `goes round 1 to ${PLAY_ROUNDS} times`);
  return {rounds};
}
function stepOf(raw, {controls, start}, where) {
  for (const layer of ['tune', 'chords', 'bass']) if (controls.includes(layer) && !start.layers.includes(layer)) fail(where, `changes the ${layer}, which the piece does not have`);
  return {};
}
function goalOf(goal, {controls}, where) {
  const kind = kindOfGoal(goal);
  if (!kind || !controls.includes(goal.key)) fail(where, 'the goal names one of its controls');
  if (!kind.check(goal)) fail(where, 'the goal is incomplete');
  return Object.freeze({...goal});
}
const reached = (goal, piece) => kindOfGoal(goal).reached(goal, piece);
const targetOf = (target, {controls}) => ({judged: controls.filter(key => key !== 'rungs')});

const inWords = list => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
const placeWords = (piece, column) => { const {bar, beat, half} = beatOfColumn(piece, column); return `${half ? 'after ' : ''}beat ${beat}${piece.bars > 1 ? ` of bar ${bar}` : ''}`; };
const barWords = bars => `bar${bars.length === 1 ? '' : 's'} ${inWords(bars.map(bar => bar + 1))}`;
const JUDGES = Object.freeze({
  layers: (wanted, own, tries) => {
    const due = heardLayers(wanted), heard = heardLayers(own), missing = due.filter(name => !heard.includes(name)), extra = heard.filter(name => !due.includes(name));
    if (!missing.length && !extra.length) return '';
    if (tries < 2) return missing.length && extra.length ? 'one layer should play and another should not' : missing.length ? 'a layer is missing' : 'one layer too many';
    return [missing.length ? `add the ${inWords(missing)}` : '', extra.length ? `take out the ${inWords(extra)}` : ''].filter(Boolean).join(', ');
  },
  tune: (wanted, own, tries) => {
    const off = tuneDifference(wanted, own);
    if (!off.length) return '';
    return tries < 2 ? `${off.length} ${off.length === 1 ? 'note is' : 'notes are'} different` : `the note on ${placeWords(wanted, off[0].column)} ${off[0].words}`;
  },
  chords: (wanted, own, tries) => { const off = barsApart(wanted.chords, own.chords); return !off.length ? '' : tries < 2 ? `${off.length} ${off.length === 1 ? 'chord is' : 'chords are'} different` : `listen again to ${barWords(off)}`; },
  bass: (wanted, own, tries) => { const off = barsApart(wanted.bass, own.bass); return !off.length ? '' : tries < 2 ? `the bass is different in ${off.length} ${off.length === 1 ? 'bar' : 'bars'}` : `listen again to the bass in ${barWords(off)}`; },
  tempo: (wanted, own) => { const tempo = tempoDifference(wanted.tempo, own.tempo); return tempo.close ? '' : `the piece is ${tempo.words}`; },
});
function compare(target, piece, tries) {
  const words = target.judged.map(key => JUDGES[key](target.piece, piece, tries)).filter(Boolean);
  return {ok: words.length === 0, text: `Not yet: ${words.join('. ')}.`, differences: words};
}

export const PIECE_SURFACE = Object.freeze({
  noun: 'Piece', thing: 'piece', format: PIECE_LESSON_FORMAT, material: 'piece', pictures: PIECE_PICTURES, controls: PIECE_CONTROLS,
  materialOf: pieceOf, playOf, stepOf, goalOf, targetOf, compare, change: changePiece, reached, show: (piece, target) => target.piece,
  nameOf: (state, step) => step.names[state.kept.length] || step.names.at(-1) || 'Piece',
});
export const validatePieceLesson = value => validateLesson(PIECE_SURFACE, value);
export const startPieceLesson = (lesson, options) => startLesson(PIECE_SURFACE, lesson, options);
export const stepPiece = (state, event) => stepLesson(PIECE_SURFACE, state, event);
