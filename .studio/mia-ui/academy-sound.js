// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, preference} from '/ui.js';
import {SCALES, formatValue, positionOf, soundingSeconds, valueAt} from '/sound-sketch-model.js';
import {createSketchVoice} from '/sound-sketch-voice.js';
import {picture} from '/sound-pictures.js';
import {SOUND_SURFACE} from '/academy-sound-model.js';
import {createLessonStrand, loopButton} from '/academy-loop.js';
import {SOUND_LESSONS} from '/academy-sound-lessons.js';
import {KEPT_SOUNDS} from '/kept-sounds.js';

const SLIDER_STEPS = 1000;
const TIMING = Object.freeze({strikeGap: 0.3, restrike: 180, targetDrone: 1500, airPixelsPerSecond: 60, airWindowPixels: 640});

function createSoundHands(loop) {
  const voice = createSketchVoice({gain: preference('keyboard-gain', 0.5)});
  let sounding = null, playing = null, timers = [], frame = 0, restrikeAt = 0, restrikeTimer = 0;

  const later = (ms, action) => { const id = setTimeout(() => { timers = timers.filter(t => t !== id); action(); }, ms); timers.push(id); return id; };
  function quiet() {
    for (const id of timers) clearTimeout(id);
    timers = []; clearTimeout(restrikeTimer); restrikeTimer = 0;
    cancelAnimationFrame(frame); frame = 0;
    voice.silence();
    sounding = null; playing = null;
  }
  const shownSketch = () => playing?.sketch || loop.run.sketch;

  function animateAir() {
    cancelAnimationFrame(frame);
    const started = performance.now();
    const tick = now => {
      if (!loop.container || !loop.run || !voice.droning) { frame = 0; return; }
      const host = loop.container.querySelector('[data-as-picture="air"]');
      const sketch = shownSketch();
      if (!host || sketch.source !== 'clicks' || sounding === 'target' || loop.seen === 'hidden') { frame = 0; return; }
      const phase = ((now - started) / 1000) * TIMING.airPixelsPerSecond * sketch.rate / TIMING.airWindowPixels;
      host.innerHTML = picture('air', sketch, {phase, labels: loop.step.labels});
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }
  function droneOn(sketch, owner) {
    voice.startDrone(sketch); sounding = owner;
    if (sketch.source === 'clicks') animateAir();
  }
  function droneOff() { voice.stopDrone(); sounding = null; }

  function playAll(plays, onEnd) {
    quiet();
    const next = index => {
      if (!loop.run) return;
      if (index >= plays.length) { voice.stopDrone(); playing = null; loop.paintPictures(); loop.paintPlaying(); onEnd?.(); return; }
      const play = plays.at(index);
      playing = {index, sketch: play.sketch, label: play.label};
      loop.paintPictures(); loop.paintPlaying();
      if (play.mode === 'drone') { droneOn(play.sketch, 'sequence'); later(play.seconds * 1000, () => next(index + 1)); }
      else { voice.stopDrone(); voice.strike(play.sketch); later((play.gap ?? soundingSeconds(play.sketch) + TIMING.strikeGap) * 1000, () => next(index + 1)); }
    };
    next(0);
  }
  function strikeNow(sketch) {
    const now = performance.now();
    clearTimeout(restrikeTimer);
    if (now - restrikeAt >= TIMING.restrike) { restrikeAt = now; voice.strike(sketch); return; }
    restrikeTimer = setTimeout(() => { restrikeAt = performance.now(); if (loop.run) voice.strike(loop.run.sketch); }, TIMING.restrike - (now - restrikeAt));
  }
  function hearTarget() {
    const target = loop.target;
    if (!target) return;
    quiet();
    if (loop.step.mode === 'strike') { voice.strike(target.sketch); return; }
    droneOn(target.sketch, 'target'); loop.paintTools();
    later(TIMING.targetDrone, () => { droneOff(); loop.paintTools(); });
  }

  function pictureOptions(kind) {
    const target = loop.target, helped = target && (target.see === 'shown' || loop.run.solved);
    return {labels: loop.step.labels, hidden: loop.seen === 'hidden',
      target: kind === 'ladder' ? (helped ? target.sketch : null) : kind === 'roles' ? (helped ? target.role : null) : null};
  }
  function picturesMarkup() {
    const step = loop.step, target = loop.target, sketch = shownSketch();
    const own = step.pictures.map(kind => `<div class="as-picture" data-as-picture="${kind}">${picture(kind, sketch, pictureOptions(kind))}</div>`).join('');
    const compare = target && !target.role && (target.see === 'shown' || loop.run.solved)
      ? `<div class="as-compare" data-as-target-pictures><p class="quiet">Target</p>${step.pictures.filter(kind => kind !== 'ladder').map(kind => `<div class="as-picture">${picture(kind, target.sketch, {})}</div>`).join('')}</div>` : '';
    return `<div class="as-own">${target ? '<p class="quiet">Yours</p>' : ''}${own}</div>${compare}`;
  }
  function controlMarkup(key) {
    const {run} = loop, locked = run.kind === 'match' && run.solved;
    if (key === 'hold') return `<label class="as-control as-switch"><input type="checkbox" data-as-control="hold"${run.sketch.hold ? ' checked' : ''}${locked ? ' disabled' : ''}><span>Hold</span></label>`;
    return `<label class="as-control"><span class="as-control-name">${escape(SCALES[key].label)}</span>
      <input type="range" min="0" max="${SLIDER_STEPS}" step="1" value="${Math.round(positionOf(key, run.sketch[key]) * SLIDER_STEPS)}" data-as-control="${key}"${locked ? ' disabled' : ''} aria-valuetext="${escape(formatValue(key, run.sketch[key]))}">
      <output data-as-value="${key}">${escape(formatValue(key, run.sketch[key]))}</output></label>`;
  }
  function toolsMarkup() {
    if (loop.step.mode === 'drone') return loopButton(sounding === 'own' ? 'stop' : 'play', sounding === 'own' ? 'Sound off' : 'Sound on', 'sound', {pressed: sounding === 'own', cls: loop.run.kind === 'move' && !sounding ? 'primary' : ''});
    return loop.step.mode === 'strike' ? loopButton('play', 'Play', 'play') : '';
  }
  const updateOwnDrone = () => { if (loop.step.mode === 'drone' && sounding === 'own') voice.updateDrone(loop.run.sketch); };

  function onInput(event) {
    const input = event.target.closest('[data-as-control]');
    if (!input || !loop.run) return;
    const key = input.dataset.asControl, wasDone = loop.run.stepDone;
    loop.apply({type: 'set', key, value: key === 'hold' ? input.checked : valueAt(key, Number(input.value) / SLIDER_STEPS)});
    const {sketch} = loop.run;
    if (key !== 'hold') {
      const text = formatValue(key, sketch[key]);
      input.setAttribute('aria-valuetext', text);
      const output = loop.container.querySelector(`[data-as-value="${key}"]`);
      if (output) output.textContent = text;
    }
    updateOwnDrone();
    if (loop.step.mode === 'strike') strikeNow(sketch);
    loop.paintPictures();
    if (loop.run.stepDone !== wasDone) { loop.paintTools(); loop.paintFeedback(); }
  }
  function onAction(action) {
    if (action === 'sound') { if (sounding === 'own') droneOff(); else { quiet(); droneOn(loop.run.sketch, 'own'); } loop.paintTools(); return; }
    if (action === 'play') { quiet(); voice.strike(loop.run.sketch); }
  }

  return {
    quiet, playAll, hearTarget, picturesMarkup, toolsMarkup, onAction,
    controlsMarkup: () => loop.step.controls.map(controlMarkup).join(''),
    playingLabel: () => playing?.label || '',
    changed: updateOwnDrone,
    listeners: {input: onInput},
    dispose: () => voice.dispose(),
    probe: {
      voice: () => ({droning: voice.droning, sounding: voice.sounding, owner: sounding, playing: playing ? playing.label : null, ...voice.stats}),
      analyser: () => voice.analyser,
    },
  };
}

export const createSoundLessons = host => createLessonStrand({...host, strand: 'sound', surface: SOUND_SURFACE, lessons: SOUND_LESSONS,
  collection: KEPT_SOUNDS, cardNote: 'sliders and pictures', createHands: createSoundHands});
