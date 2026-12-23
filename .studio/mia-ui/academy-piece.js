// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, preference} from '/ui.js';
import {hiddenPicture} from '/rhythm-pictures.js';
import {PIECE_PICTURE_MARKUP, ladderPicture, paintPieceFrame} from '/piece-pictures.js';
import {CHORD_CHOICES, HOME, LAYERS, RUNGS, TEMPO, isOpen, sketchOfNote} from '/lesson-piece.js';
import {createPiecePlayer} from '/lesson-piece-player.js';
import {createLessonPlayback} from '/lesson-playback.js';
import {PIECE_SURFACE} from '/academy-piece-model.js';
import {createLessonStrand, loopButton} from '/academy-loop.js';
import {PIECE_LESSONS} from '/academy-piece-lessons.js';
import {KEPT_PIECES} from '/kept-pieces.js';

const TAP_LENGTH = 0.25;

function createPieceHands(loop) {
  const player = createPiecePlayer({gain: preference('keyboard-gain', 0.5)});
  const playback = createLessonPlayback({loop, player, material: 'piece', paintFrame});
  const {quiet, playAll, hearTarget, toggleOwn, locked, changed, shown} = playback;
  let cursor = null;

  const editsTune = () => Boolean(loop.step.controls?.includes('tune') && !locked());
  function paintFrame() {
    const host = loop.container?.querySelector('[data-as-pictures]');
    const scope = host?.querySelector(playback.owner === 'target' ? '[data-as-target-pictures]' : '.as-own');
    if (scope) paintPieceFrame(scope, {fraction: player.phase().fraction, playing: player.playing});
  }
  function steadyCursor(piece) {
    const {notes} = RUNGS[piece.rungs], column = cursor && isOpen(piece, cursor.column) && cursor.column < piece.tune.length ? cursor.column : piece.tune.findIndex((_, at) => isOpen(piece, at));
    cursor = {column, note: notes.includes(cursor?.note) ? cursor.note : piece.tune[column] ?? 0};
  }
  function picturesMarkup() {
    const step = loop.step, target = loop.target, piece = shown();
    steadyCursor(piece);
    const own = step.pictures.map(kind => `<div class="as-picture" data-as-picture="${kind}">${kind === 'ladder'
      ? ladderPicture(piece, {editable: editsTune(), cursor, labels: step.labels}) : PIECE_PICTURE_MARKUP[kind](piece)}</div>`).join('');
    const compare = target ? `<div class="as-compare" data-as-target-pictures><p class="quiet">Target</p>${loop.seen === 'shown'
      ? `<div class="as-picture">${PIECE_PICTURE_MARKUP[step.pictures[0]](target.piece)}</div>` : hiddenPicture()}</div>` : '';
    return `<div class="as-own">${target ? '<p class="quiet">Yours</p>' : ''}${own}</div>${compare}`;
  }

  const scroller = () => loop.container.querySelector('.as-own .pp-figure');
  function repaint() {
    const across = scroller()?.scrollLeft || 0;
    loop.paintPictures();
    if (across) scroller().scrollLeft = across;
  }

  const choiceRow = (label, options) => `<div class="as-choice" role="group" aria-label="${escape(label)}"><span class="as-control-name">${escape(label)}</span>${options}</div>`;
  const choice = (action, value, label, pressed) => `<button type="button" data-as="${action}" data-value="${value}" aria-pressed="${pressed}"${locked() ? ' disabled' : ''}>${escape(label)}</button>`;
  const perBar = (action, label, chosen) => loop.run.piece.chords.map((_, bar) =>
    choiceRow(`${label}, bar ${bar + 1}`, CHORD_CHOICES.map(degree => choice(action, `${bar}:${degree}`, String(degree), chosen[bar] === degree)).join(''))).join('');
  const CONTROL_MARKUP = {
    tune: () => '',
    layers: () => { const {layers, muted} = loop.run.piece; return choiceRow('Layers', layers.map(layer => choice('layers', layer, LAYERS[layer].label, !muted.includes(layer))).join('')); },
    rungs: () => choiceRow('Ladder', Object.entries(RUNGS).filter(([id]) => id !== 'three').map(([id, set]) => choice('rungs', id, set.label, loop.run.piece.rungs === id)).join('')),
    chords: () => perBar('chords', 'Chord', loop.run.piece.chords),
    bass: () => perBar('bass', 'Bass', loop.run.piece.bass),
    tempo: () => { const {tempo} = loop.run.piece; return `<label class="as-control"><span class="as-control-name">Tempo</span><input type="range" min="${TEMPO.min}" max="${TEMPO.max}" step="1" value="${tempo}" data-as-control="tempo"${locked() ? ' disabled' : ''} aria-valuetext="${tempo} BPM"><output>${tempo} BPM</output></label>`; },
  };
  const controlsMarkup = () => loop.step.controls.map(key => CONTROL_MARKUP[key]()).join('');
  function toolsMarkup() {
    if (!loop.step.controls) return '';
    const on = playback.owner === 'own';
    return loopButton(on ? 'stop' : 'play', on ? 'Stop' : 'Play', 'loop', {pressed: on, cls: loop.run.kind !== 'match' && !on ? 'primary' : ''});
  }

  function set(key, value) {
    if (locked()) return false;
    const wasDone = loop.run.stepDone, before = loop.run.piece;
    loop.apply({type: 'set', key, value});
    if (loop.run.piece === before) return false;
    changed();
    repaint();
    if (loop.run.stepDone !== wasDone) { loop.paintTools(); loop.paintFeedback(); }
    return true;
  }
  const focusCell = () => loop.container.querySelector(`.as-own .pp-cell[data-column="${cursor.column}"][data-note="${cursor.note}"]`)?.focus({preventScroll: true});
  function place(column, note) {
    cursor = {column, note};
    if (!set('tune', {column, note})) return;
    if (playback.owner !== 'own' && loop.run.piece.tune[column] !== null) void player.tap({...sketchOfNote({layer: 'tune', midi: HOME + note}), length: TAP_LENGTH, hold: false});
    focusCell();
  }
  function onCellClick(event) {
    const cell = event.target.closest('.as-own .pp-cell[role=button]');
    if (cell && loop.run) place(Number(cell.dataset.column), Number(cell.dataset.note));
  }
  const MOVES = {ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1]};
  function onKeyDown(event) {
    const cell = event.target.closest?.('.pp-cell[role=button]');
    if (!cell || event.ctrlKey || event.altKey || event.metaKey) return;
    const at = {column: Number(cell.dataset.column), note: Number(cell.dataset.note)}, places = event.key === 'Enter' || event.key === ' ';
    if (!places && !MOVES[event.key]) return;
    event.preventDefault(); event.stopPropagation();
    if (places) { place(at.column, at.note); return; }
    const {piece} = loop.run, {notes} = RUNGS[piece.rungs], [across, up] = MOVES[event.key], columns = piece.tune.flatMap((_, i) => (isOpen(piece, i) ? [i] : []));
    cursor = {column: columns[columns.indexOf(at.column) + across] ?? at.column, note: notes[notes.indexOf(at.note) + up] ?? at.note};
    repaint(); focusCell();
  }
  function onInput(event) {
    const input = event.target.closest('[data-as-control="tempo"]');
    if (!input || !loop.run) return;
    set('tempo', Number(input.value));
    input.setAttribute('aria-valuetext', `${input.value} BPM`);
    input.parentElement.querySelector('output').textContent = `${input.value} BPM`;
  }
  const VALUES = {
    layers: value => ({layer: value}), rungs: value => ({rungs: value}),
    chords: value => { const [bar, degree] = value.split(':').map(Number); return {bar, degree}; },
  };
  VALUES.bass = VALUES.chords;
  function onAction(action, target) {
    if (action === 'loop') { toggleOwn(); return; }
    if (!VALUES[action]) return;
    const {value} = target.dataset;
    set(action, VALUES[action](value));
    const controls = loop.container.querySelector('[data-as-controls]');
    controls.innerHTML = controlsMarkup();
    controls.querySelector(`[data-as="${action}"][data-value="${value}"]`)?.focus({preventScroll: true});
  }

  return {
    quiet, playAll, hearTarget, picturesMarkup, toolsMarkup, controlsMarkup, onAction, changed,
    painted: paintFrame,
    playingLabel: () => playback.label,
    listeners: {input: onInput, click: onCellClick, keydown: onKeyDown},
    dispose: () => player.dispose(),
    probe: {
      player: () => ({...player.report(), owner: playback.owner, label: playback.label || null, cycle: player.cycleSeconds, fraction: player.phase().fraction}),
      analyser: () => player.analyser,
    },
  };
}

export const createPieceLessons = host => createLessonStrand({...host, strand: 'piece', surface: PIECE_SURFACE, lessons: PIECE_LESSONS,
  collection: KEPT_PIECES, cardNote: 'layers and notes', createHands: createPieceHands});
