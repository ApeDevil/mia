// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, preference} from '/ui.js';
import {circleMarkup, paintCircleFrame} from '/rhythm-surface.js';
import {hiddenPicture, paintRowFrame, rowPicture, shapeMarkup, timePicture} from '/rhythm-pictures.js';
import {DRUMS, STEP_RANGE, TEMPO, cycleOfBeat, rhythmOf, timingOfBeat} from '/lesson-beat.js';
import {createLessonBeatPlayer} from '/lesson-beat-player.js';
import {RHYTHM_SURFACE} from '/academy-rhythm-model.js';
import {createLessonStrand, loopButton} from '/academy-loop.js';
import {RHYTHM_LESSONS} from '/academy-rhythm-lessons.js';
import {KEPT_BEATS} from '/kept-beats.js';
import {KEPT_SOUNDS} from '/kept-sounds.js';

const TARGET_ROUNDS = 2;
const CIRCLES = Object.freeze(['ring', 'shape']);
const RANGES = Object.freeze({
  tempo: {label: 'Tempo', read: beat => beat.tempo, limits: () => [TEMPO.min, TEMPO.max], format: n => `${n} BPM`},
  steps: {label: 'Steps', read: (beat, i) => beat.parts[i].steps, limits: () => [STEP_RANGE.min, STEP_RANGE.max], format: String},
  spread: {label: 'Strokes', read: (beat, i) => beat.parts[i].spread, limits: (beat, i) => [1, beat.parts[i].steps], format: String},
  turn: {label: 'Turn', read: (beat, i) => beat.parts[i].turn, limits: (beat, i) => [0, beat.parts[i].steps - 1], format: n => `${n} step${n === 1 ? '' : 's'}`},
});
export const ringsOfBeat = beat => rhythmOf(beat).rings.map((ring, i) => ({ring, kind: {id: beat.parts[i].sound, label: beat.parts[i].name}}));

function createRhythmHands(loop) {
  const player = createLessonBeatPlayer({gain: preference('keyboard-gain', 0.5)});
  let owner = null, playing = null, timer = 0, frame = 0, painted = null, cursor = null;

  function quiet() {
    clearTimeout(timer); timer = 0;
    cancelAnimationFrame(frame); frame = 0;
    player.stop();
    owner = null; playing = null;
  }
  const shownBeat = () => playing?.beat || loop.run.beat;
  const locked = () => (loop.run.kind === 'match' && loop.run.solved) || owner === 'sequence';
  const editsStrokes = i => Boolean(loop.step.controls?.includes('strokes') && shownBeat().parts[i]?.edit && !locked());
  const editableParts = () => loop.run.beat.parts.flatMap((part, i) => (part.edit ? [i] : []));

  function paintFrame() {
    const host = loop.container?.querySelector('[data-as-pictures]');
    if (!host || !loop.run || loop.run.complete) return;
    const scope = host.querySelector(owner === 'target' ? '[data-as-target-pictures]' : '.as-own'), running = player.playing;
    const beat = owner === 'target' ? loop.target.beat : shownBeat(), {fraction} = player.phase(), steps = beat.parts.map(part => part.steps);
    const circle = scope?.querySelector('[data-beat-circle]'), row = scope?.querySelector('[data-rp-row]');
    const focusSteps = steps[Math.max(0, beat.parts.findIndex(part => part.edit))];
    if (circle) painted = paintCircleFrame(circle, {cycle: cycleOfBeat(beat), steps, fraction, playing: running, focusSteps}, painted);
    if (row) paintRowFrame(row, {steps, fraction, playing: running});
  }
  function animate() {
    cancelAnimationFrame(frame);
    const tick = () => {
      paintFrame();
      frame = player.playing && loop.container ? requestAnimationFrame(tick) : 0;
    };
    tick();
  }
  async function start(beat, who, options) {
    owner = who;
    const started = await player.play(beat, options);
    if (started) animate();
    return started;
  }
  const afterRounds = (rounds, action) => { timer = setTimeout(action, rounds * player.cycleSeconds * 1000); };

  function playAll(plays, onEnd) {
    quiet();
    const next = async index => {
      if (!loop.run) return;
      if (index >= plays.length) { quiet(); loop.paintPictures(); loop.paintPlaying(); loop.paintTools(); onEnd?.(); return; }
      const play = plays.at(index);
      playing = {label: play.label, beat: play.beat};
      loop.paintPictures(); loop.paintPlaying();
      if (await start(play.beat, 'sequence', {times: play.rounds})) afterRounds(play.rounds, () => next(index + 1));
    };
    void next(0);
  }
  async function hearTarget() {
    quiet();
    const pending = start(loop.target.beat, 'target', {times: TARGET_ROUNDS});
    loop.paintPictures(); loop.paintTools();
    if (await pending) afterRounds(TARGET_ROUNDS, () => { quiet(); loop.paintPictures(); loop.paintTools(); });
  }
  function toggleOwn() {
    if (owner === 'own') { quiet(); loop.paintPictures(); loop.paintTools(); return; }
    quiet();
    void start(loop.run.beat, 'own');
    loop.paintTools();
  }

  function pictureMarkup(kind, beat, {labels = [], own = true} = {}) {
    const rings = ringsOfBeat(beat), cycle = cycleOfBeat(beat);
    if (kind === 'row') return rowPicture({cycle, rings, labels});
    if (kind === 'time') return timePicture({timing: timingOfBeat(beat), rings});
    return `<figure class="sp-figure rp-circle" data-rp="${kind}">${circleMarkup({cycle, rings, focus: own ? cursor : null, selectable: false, editable: own ? editsStrokes : () => false,
      centre: kind === 'shape' ? shapeMarkup(rings) : ''})}</figure>`;
  }
  function picturesMarkup() {
    const step = loop.step, target = loop.target, beat = shownBeat();
    const held = cursor && beat.parts[cursor.ring];
    if (!held?.edit || cursor.step >= held.steps) cursor = {ring: Math.max(0, beat.parts.findIndex(part => part.edit)), step: 0};
    const own = step.pictures.map(kind => `<div class="as-picture" data-as-picture="${kind}">${pictureMarkup(kind, beat, {labels: step.labels})}</div>`).join('');
    const besideRing = step.pictures.filter(kind => !CIRCLES.includes(kind));
    const compare = target ? `<div class="as-compare" data-as-target-pictures><p class="quiet">Target</p>${loop.seen === 'shown'
      ? besideRing.map(kind => `<div class="as-picture">${pictureMarkup(kind, target.beat, {own: false})}</div>`).join('') : hiddenPicture()}</div>` : '';
    return `<div class="as-own">${target ? '<p class="quiet">Yours</p>' : ''}${own}</div>${compare}`;
  }
  function painting() { painted = null; paintFrame(); }

  const rangeLabel = (key, i) => (i !== null && editableParts().length > 1 ? `${loop.run.beat.parts[i].name}: ${RANGES[key].label.toLowerCase()}` : RANGES[key].label);
  function rangeMarkup(key, i = null) {
    const range = RANGES[key], beat = loop.run.beat, value = range.read(beat, i), [min, max] = range.limits(beat, i), text = range.format(value);
    return `<label class="as-control"><span class="as-control-name">${escape(rangeLabel(key, i))}</span>
      <input type="range" min="${min}" max="${max}" step="1" value="${value}" data-as-control="${key}"${i === null ? '' : ` data-part="${i}"`}${locked() ? ' disabled' : ''} aria-valuetext="${escape(text)}">
      <output>${escape(text)}</output></label>`;
  }
  function choicesMarkup(i) {
    const {steps} = loop.run.beat.parts[i];
    return `<div class="as-choice" role="group" aria-label="${escape(rangeLabel('steps', i))}"><span class="as-control-name">${escape(rangeLabel('steps', i))}</span>
      ${loop.step.choices.map(n => `<button type="button" data-as="steps" data-part="${i}" data-value="${n}" aria-pressed="${n === steps}"${locked() ? ' disabled' : ''}>${n}</button>`).join('')}</div>`;
  }
  function mutesMarkup() {
    return `<div class="as-choice" role="group" aria-label="Mute"><span class="as-control-name">Mute</span>
      ${loop.run.beat.parts.map((part, i) => `<button type="button" data-as="mute" data-part="${i}" aria-pressed="${part.muted}">${escape(part.name)}</button>`).join('')}</div>`;
  }
  const playableKept = () => KEPT_SOUNDS.itemsOf(KEPT_SOUNDS.read(preference(KEPT_SOUNDS.preference, null))).filter(sound => sound.sketch.source === 'tone');
  function soundsMarkup() {
    const kept = playableKept();
    if (!kept.length) return '';
    return editableParts().map(i => {
      const part = loop.run.beat.parts[i], drum = DRUMS[part.sound].label;
      const chosen = part.sketch && kept.find(sound => JSON.stringify(sound.sketch) === JSON.stringify(part.sketch));
      return `<label class="as-control as-sound"><span class="as-control-name">${escape(drum)}</span><select data-as-control="sound" data-part="${i}"><option value="">${escape(drum)}</option>
        ${kept.map(sound => `<option value="${escape(sound.id)}"${sound === chosen ? ' selected' : ''}>${escape(sound.name)}</option>`).join('')}</select></label>`;
    }).join('');
  }
  const CONTROL_MARKUP = {
    strokes: () => '', mute: mutesMarkup, sound: soundsMarkup, tempo: () => rangeMarkup('tempo'),
    steps: () => editableParts().map(i => (loop.step.choices ? choicesMarkup(i) : rangeMarkup('steps', i))).join(''),
    spread: () => editableParts().map(i => rangeMarkup('spread', i)).join(''),
    turn: () => editableParts().map(i => rangeMarkup('turn', i)).join(''),
  };
  const controlsMarkup = () => loop.step.controls.map(key => CONTROL_MARKUP[key]()).join('');
  function toolsMarkup() {
    if (!loop.step.controls) return '';
    const on = owner === 'own';
    return loopButton(on ? 'stop' : 'play', on ? 'Stop' : 'Play', 'loop', {pressed: on, cls: loop.run.kind !== 'match' && !on ? 'primary' : ''});
  }
  function syncRanges(moved) {
    const beat = loop.run.beat;
    for (const input of loop.container.querySelectorAll('input[data-as-control]')) {
      const range = RANGES[input.dataset.asControl], i = input.dataset.part === undefined ? null : Number(input.dataset.part);
      const value = range.read(beat, i), text = range.format(value);
      [input.min, input.max] = range.limits(beat, i);
      if (input !== moved) input.value = value;
      input.setAttribute('aria-valuetext', text);
      input.parentElement.querySelector('output').textContent = text;
    }
  }
  function changed() { if (owner === 'own') void player.change(loop.run.beat); }
  function set(key, value) {
    if (locked()) return false;
    const wasDone = loop.run.stepDone, before = loop.run.beat;
    loop.apply({type: 'set', key, value});
    if (loop.run.beat === before) return false;
    changed();
    loop.paintPictures();
    if (loop.run.stepDone !== wasDone) { loop.paintTools(); loop.paintFeedback(); }
    return true;
  }
  function focusStep() { loop.container.querySelector(`.rp-circle .beat-step[data-ring="${cursor.ring}"][data-step="${cursor.step}"]`)?.focus({preventScroll: true}); }
  function strike(ring, step) {
    if (!editsStrokes(ring)) return;
    cursor = {ring, step};
    if (!set('strokes', {part: ring, step})) return;
    const part = loop.run.beat.parts[ring];
    if (owner !== 'own' && part.cells[step] !== 'rest') void player.tap(part);
    focusStep();
  }

  function onStepClick(event) {
    const node = event.target.closest('.as-own .beat-step');
    if (node && loop.run) strike(Number(node.dataset.ring), Number(node.dataset.step));
  }
  function onInput(event) {
    const input = event.target.closest('[data-as-control]');
    if (!input || !loop.run) return;
    const key = input.dataset.asControl, part = Number(input.dataset.part);
    if (key === 'sound') {
      const kept = playableKept().find(sound => sound.id === input.value);
      set('sound', {part, sketch: kept?.sketch || null, name: kept?.name || ''});
      return;
    }
    set(key, key === 'tempo' ? Number(input.value) : {part, value: Number(input.value)});
    syncRanges(input);
  }
  const NEIGHBOURS = {
    ArrowRight: (at, parts) => ({...at, step: (at.step + 1) % parts[at.ring].steps}),
    ArrowLeft: (at, parts) => ({...at, step: (at.step - 1 + parts[at.ring].steps) % parts[at.ring].steps}),
    ArrowUp: (at, parts) => ringBeside(at, parts, 1),
    ArrowDown: (at, parts) => ringBeside(at, parts, -1),
  };
  function ringBeside(at, parts, by) {
    const open = editableParts(), ring = open[open.indexOf(at.ring) + by] ?? at.ring;
    return {ring, step: Math.round(at.step / parts[at.ring].steps * parts[ring].steps) % parts[ring].steps};
  }
  function onKeyDown(event) {
    const node = event.target.closest?.('.rp-circle .beat-step[role=button]');
    if (!node || event.ctrlKey || event.altKey || event.metaKey) return;
    const at = {ring: Number(node.dataset.ring), step: Number(node.dataset.step)}, strikes = event.key === 'Enter' || event.key === ' ';
    if (!strikes && !NEIGHBOURS[event.key]) return;
    event.preventDefault(); event.stopPropagation();
    if (strikes) { strike(at.ring, at.step); return; }
    cursor = NEIGHBOURS[event.key](at, loop.run.beat.parts);
    loop.paintPictures(); focusStep();
  }
  function onAction(action, target) {
    if (action === 'loop') { toggleOwn(); return; }
    const part = Number(target.dataset.part);
    if (action === 'steps' || action === 'mute') {
      set(action, {part, value: Number(target.dataset.value)});
      const controls = loop.container.querySelector('[data-as-controls]'), chosen = target.dataset.value ? `[data-value="${target.dataset.value}"]` : '';
      controls.innerHTML = controlsMarkup();
      controls.querySelector(`[data-as="${action}"][data-part="${part}"]${chosen}`)?.focus({preventScroll: true});
    }
  }

  return {
    quiet, playAll, hearTarget, picturesMarkup, toolsMarkup, controlsMarkup, onAction, changed,
    painted: painting,
    playingLabel: () => playing?.label || '',
    listeners: {input: onInput, click: onStepClick, keydown: onKeyDown},
    dispose: () => player.dispose(),
    probe: {
      player: () => ({...player.report(), owner, label: playing?.label || null, cycle: player.cycleSeconds, fraction: player.phase().fraction}),
      analyser: () => player.analyser,
    },
  };
}

export const createRhythmLessons = host => createLessonStrand({...host, strand: 'rhythm', surface: RHYTHM_SURFACE, lessons: RHYTHM_LESSONS,
  collection: KEPT_BEATS, cardNote: 'ring and row', createHands: createRhythmHands});
