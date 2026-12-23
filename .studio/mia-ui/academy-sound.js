// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, icon, preference, remember} from '/ui.js';
import {recordComplete, recordStep, resumeIndex} from '/academy-model.js';
import {SCALES, formatValue, positionOf, soundingSeconds, valueAt} from '/sound-sketch-model.js';
import {createSketchVoice} from '/sound-sketch-voice.js';
import {picture} from '/sound-pictures.js';
import {currentSoundStep, currentTarget, picturesSeen, startSoundLesson, stepSound, suggestedName, validateSoundLesson} from '/academy-sound-model.js';
import {SOUND_LESSONS} from '/academy-sound-lessons.js';
import {KEPT_PREFERENCE, keepSound, readKept} from '/kept-sounds.js';

const SLIDER_STEPS = 1000;
const TIMING = Object.freeze({strikeGap: 0.3, restrike: 180, targetDrone: 1500, airPixelsPerSecond: 60, airWindowPixels: 640});
const button = (glyph, label, action, {cls = '', disabled = false, value = '', pressed = null} = {}) =>
  `<button type="button" class="${cls}" data-as="${action}"${value ? ` data-value="${escape(value)}"` : ''}${disabled ? ' disabled' : ''}${pressed === null ? '' : ` aria-pressed="${pressed}"`}>${icon(glyph)}<span class="label-text">${escape(label)}</span></button>`;

export function createSoundLessons({readProgress, writeProgress, day, redraw}) {
  const entries = SOUND_LESSONS.map(raw => { try { return {lesson: validateSoundLesson(raw)}; } catch (error) { return {id: raw?.id || '?', title: raw?.title || 'Lesson', error: error.message}; } });
  const voice = createSketchVoice({gain: preference('keyboard-gain', 0.5)});
  let container = null, lesson = null, run = null, feedback = {tone: 'info', text: ''};
  let sounding = null, playing = null, timers = [], frame = 0, restrikeAt = 0, restrikeTimer = 0;

  const later = (ms, action) => { const id = setTimeout(() => { timers = timers.filter(t => t !== id); action(); }, ms); timers.push(id); return id; };
  function quiet() {
    for (const id of timers) clearTimeout(id);
    timers = []; clearTimeout(restrikeTimer); restrikeTimer = 0;
    cancelAnimationFrame(frame); frame = 0;
    voice.silence();
    sounding = null; playing = null;
  }
  const shownSketch = () => playing?.sketch || run.sketch;

  function animateAir() {
    cancelAnimationFrame(frame);
    const started = performance.now();
    const tick = now => {
      if (!container || !run || !voice.droning) { frame = 0; return; }
      const host = container.querySelector('[data-as-picture="air"]');
      const sketch = shownSketch();
      if (!host || sketch.source !== 'clicks' || sounding === 'target' || picturesSeen(run) === 'hidden') { frame = 0; return; }
      const phase = ((now - started) / 1000) * TIMING.airPixelsPerSecond * sketch.rate / TIMING.airWindowPixels;
      host.innerHTML = picture('air', sketch, {phase, labels: currentSoundStep(run).labels});
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }
  function droneOn(sketch, owner) {
    voice.startDrone(sketch); sounding = owner;
    if (sketch.source === 'clicks') animateAir();
  }
  function droneOff() { voice.stopDrone(); sounding = null; }

  function playSequence(plays, onEnd) {
    quiet();
    const next = index => {
      if (!run) return;
      if (index >= plays.length) { voice.stopDrone(); playing = null; paintPictures(); paintPlaying(); onEnd?.(); return; }
      const play = plays.at(index);
      playing = {index, sketch: play.sketch, label: play.label};
      paintPictures(); paintPlaying();
      if (play.mode === 'drone') { droneOn(play.sketch, 'sequence'); later(play.seconds * 1000, () => next(index + 1)); }
      else { voice.stopDrone(); voice.strike(play.sketch); later((play.gap ?? soundingSeconds(play.sketch) + TIMING.strikeGap) * 1000, () => next(index + 1)); }
    };
    next(0);
  }
  function strikeNow(sketch) {
    const now = performance.now();
    clearTimeout(restrikeTimer);
    if (now - restrikeAt >= TIMING.restrike) { restrikeAt = now; voice.strike(sketch); return; }
    restrikeTimer = setTimeout(() => { restrikeAt = performance.now(); if (run) voice.strike(run.sketch); }, TIMING.restrike - (now - restrikeAt));
  }
  function hearTarget() {
    const target = currentTarget(run), step = currentSoundStep(run);
    if (!target) return;
    quiet();
    if (step.mode === 'strike') { voice.strike(target.sketch); return; }
    droneOn(target.sketch, 'target'); paintTools();
    later(TIMING.targetDrone, () => { droneOff(); paintTools(); });
  }

  function apply(event) {
    const before = run.index;
    const result = stepSound(run, event);
    run = result.state;
    for (const effect of result.effects) {
      if (effect.type === 'feedback') feedback = {tone: effect.tone, text: effect.text};
      if (effect.type === 'record') writeProgress(recordStep(readProgress(), lesson, effect.index, effect.result, day()));
      if (effect.type === 'complete') writeProgress(recordComplete(readProgress(), lesson, day()));
      if (effect.type === 'keep') {
        try { remember(KEPT_PREFERENCE, keepSound(readKept(preference(KEPT_PREFERENCE, null)), effect.entry, day())); }
        catch (error) { feedback = {tone: 'miss', text: error.message}; }
      }
    }
    return run.index !== before || run.complete;
  }
  function dispatch(event) {
    const moved = apply(event);
    if (moved) { quiet(); if (!run.complete) feedback = {tone: 'info', text: ''}; draw(); container?.querySelector('[data-as-step] h2')?.focus({preventScroll: true}); return; }
    paintStep();
  }

  function open(id, {restart = false} = {}) {
    const entry = entries.find(e => e.lesson?.id === id);
    if (!entry) return;
    quiet();
    lesson = entry.lesson;
    run = startSoundLesson(lesson, {index: restart ? 0 : resumeIndex(readProgress(), lesson)});
    feedback = {tone: 'info', text: run.index ? `Continuing at step ${run.index + 1} of ${lesson.steps.length}.` : ''};
    redraw();
  }
  function leave() { quiet(); lesson = null; run = null; feedback = {tone: 'info', text: ''}; redraw(); }

  function card(entry) {
    if (entry.error) return `<article class="surface ac-lesson" data-as-lesson="${escape(entry.id)}"><h3>${escape(entry.title)}</h3><p class="take-warning">This lesson cannot be used: ${escape(entry.error)}</p></article>`;
    const l = entry.lesson, record = readProgress().lessons[l.id], current = record?.version === l.version ? record : null;
    const state = current?.completed ? `Completed ${current.completed}` : current?.reached ? `At step ${current.reached + 1} of ${l.steps.length}` : 'Not started';
    const start = (label, action, cls = 'primary') => `<button type="button" class="${cls}" data-ac="${action}" data-value="${escape(l.id)}">${icon(action === 'sound-restart' ? 'restart' : 'play')}<span class="label-text">${label}</span></button>`;
    const action = current?.completed ? start('Start again', 'sound-restart') : current?.reached ? `${start('Continue', 'sound-start')}${start('Start again', 'sound-restart', '')}` : start('Start', 'sound-start');
    return `<article class="surface ac-lesson" data-as-lesson="${escape(l.id)}"><h3>${escape(l.title)}</h3><p>${escape(l.summary)}</p>
      <p class="quiet"><span class="badge ${current?.completed ? 'good' : ''}" data-as-lesson-state>${escape(state)}</span> ${l.steps.length} steps · sliders and pictures · no project needed</p>
      ${l.requires.length ? `<p class="quiet">After ${l.requires.map(id => escape(entries.find(e => e.lesson?.id === id)?.lesson.title || id)).join(', ')}</p>` : ''}
      <div class="tools">${action}</div></article>`;
  }

  const seen = () => picturesSeen(run);
  function pictureOptions(kind) {
    const step = currentSoundStep(run), target = currentTarget(run);
    const helped = target && (target.see === 'shown' || run.solved);
    return {labels: step.labels, hidden: seen() === 'hidden',
      target: kind === 'ladder' ? (helped ? target.sketch : null) : kind === 'roles' ? (helped ? target.role : null) : null};
  }
  function picturesMarkup() {
    const step = currentSoundStep(run), target = currentTarget(run), sketch = shownSketch();
    const own = step.pictures.map(kind => `<div class="as-picture" data-as-picture="${kind}">${picture(kind, sketch, pictureOptions(kind))}</div>`).join('');
    const compare = target && !target.role && (target.see === 'shown' || run.solved)
      ? `<div class="as-compare" data-as-target-pictures><p class="quiet">Target</p>${step.pictures.filter(kind => kind !== 'ladder').map(kind => `<div class="as-picture">${picture(kind, target.sketch, {})}</div>`).join('')}</div>` : '';
    return `<div class="as-own">${target ? '<p class="quiet">Yours</p>' : ''}${own}</div>${compare}`;
  }
  function controlMarkup(key) {
    const locked = run.kind === 'match' && run.solved;
    if (key === 'hold') return `<label class="as-control as-switch"><input type="checkbox" data-as-control="hold"${run.sketch.hold ? ' checked' : ''}${locked ? ' disabled' : ''}><span>Hold</span></label>`;
    return `<label class="as-control"><span class="as-control-name">${escape(SCALES[key].label)}</span>
      <input type="range" min="0" max="${SLIDER_STEPS}" step="1" value="${Math.round(positionOf(key, run.sketch[key]) * SLIDER_STEPS)}" data-as-control="${key}"${locked ? ' disabled' : ''} aria-valuetext="${escape(formatValue(key, run.sketch[key]))}">
      <output data-as-value="${key}">${escape(formatValue(key, run.sketch[key]))}</output></label>`;
  }
  function toolsMarkup() {
    const step = currentSoundStep(run), last = run.index + 1 >= lesson.steps.length;
    let tools = '';
    if (run.kind === 'hear') tools += button('play', run.heard ? 'Listen again' : 'Listen', 'listen', {cls: run.heard ? '' : 'primary'});
    if (run.kind === 'predict' && run.chosen !== null) tools += button('play', 'Listen again', 'listen');
    if (step.mode === 'drone') tools += button(sounding === 'own' ? 'stop' : 'play', sounding === 'own' ? 'Sound off' : 'Sound on', 'sound', {pressed: sounding === 'own', cls: run.kind === 'move' && !sounding ? 'primary' : ''});
    if (step.mode === 'strike') tools += button('play', 'Play', 'play');
    if (run.kind === 'match') {
      tools += button('compare', 'Hear target', 'target', {cls: run.tries ? '' : 'primary'});
      if (!run.solved) tools += button('apply', 'Check', 'check') + button('preview', 'Show me', 'reveal');
      else if (!run.stepDone) tools += button('end', 'Next sound', 'next', {cls: 'primary'});
    }
    tools += button('end', last ? 'Finish lesson' : 'Continue', 'continue', {cls: run.stepDone ? 'primary' : '', disabled: !run.stepDone});
    if (!run.stepDone) tools += button('end', 'Skip this step', 'skip');
    return tools + button('close', 'Leave lesson', 'leave');
  }
  function bodyMarkup() {
    const step = currentSoundStep(run);
    if (run.kind === 'predict') {
      const options = step.options.map(o => {
        const state = run.chosen === null ? '' : o.id === step.answer ? ' good' : o.id === run.chosen ? ' miss' : '';
        return `<button type="button" class="ac-option${state}" data-as="answer" data-value="${escape(o.id)}"${run.chosen === null ? '' : ' disabled'}>${escape(o.label)}</button>`;
      }).join('');
      return `<div class="tools ac-options" data-as-options>${options}</div>${run.chosen === null ? '' : `<p class="ac-explain" data-as-reveal>${escape(lesson.texts[step.reveal])}</p>`}`;
    }
    if (run.kind === 'name') return `<dl class="as-terms" data-as-terms>${step.terms.map(t => `<div><dt>${escape(t.term)}</dt><dd>${escape(lesson.texts[t.text])}</dd></div>`).join('')}</dl>`;
    if (run.kind === 'match') {
      const target = currentTarget(run);
      return `<p class="ac-prompt" data-as-target>Target ${run.target + 1} of ${step.targets.length}: <strong>${escape(target.name)}</strong></p>`;
    }
    if (run.kind === 'make') return `<div class="tools as-keep" data-as-keep><label>Name <input type="text" maxlength="40" data-as-keep-name value="${escape(suggestedName(run))}"></label>
      ${button('keep', 'Keep this sound', 'keep', {cls: 'primary'})}<span class="quiet" data-as-kept>${run.kept.length ? `Kept: ${escape(run.kept.join(', '))}` : ''}</span></div>`;
    return '';
  }
  function completeView() {
    const kept = readKept(preference(KEPT_PREFERENCE, null)).sounds.filter(sound => sound.origin.lesson === lesson.id);
    return `<section class="surface ac-step" data-as-step="complete" aria-label="Lesson complete"><p class="eyebrow">${escape(lesson.title)}</p><h2 tabindex="-1">Lesson complete</h2>
      <p class="ac-explain" data-as-complete-text>${escape(lesson.texts.complete || '')}</p>
      ${kept.length ? `<p data-as-complete-kept>Kept from this lesson: ${kept.map(sound => escape(sound.name)).join(', ')}. They are in the Lab, under From lessons.</p>` : ''}
      <div class="tools">${button('close', 'Back to lessons', 'leave', {cls: 'primary'})}</div></section>`;
  }
  function view() {
    if (run.complete) return completeView();
    const step = currentSoundStep(run), total = lesson.steps.length;
    return `<section class="surface ac-step as-step" data-as-step="${escape(step.id)}" data-as-kind="${escape(step.kind)}" aria-label="Lesson step">
      <p class="eyebrow">${escape(lesson.title)} · Step ${run.index + 1} of ${total}</p>
      <ol class="ac-steps" aria-hidden="true">${lesson.steps.map((_, i) => `<li class="${i < run.index ? 'done' : i === run.index ? 'current' : ''}"></li>`).join('')}</ol>
      <h2 tabindex="-1">${escape(step.title)}</h2>
      <p class="ac-explain" data-as-explain>${escape(lesson.texts[step.explain])}</p>
      <div data-as-body>${bodyMarkup()}</div>
      <p class="as-playing quiet" data-as-playing></p>
      <div class="as-pictures" data-as-pictures>${picturesMarkup()}</div>
      ${step.controls ? `<div class="as-controls" data-as-controls>${step.controls.map(controlMarkup).join('')}</div>` : ''}
      <div class="tools" data-as-tools>${toolsMarkup()}</div>
      <p role="status" aria-live="polite" class="ac-feedback ${escape(feedback.tone)}" data-as-feedback>${escape(feedback.text)}</p></section>`;
  }
  const part = name => container?.querySelector(`[data-as-${name}]`);
  function paintPictures() { const host = part('pictures'); if (host && run && !run.complete) host.innerHTML = picturesMarkup(); }
  function paintPlaying() { const host = part('playing'); if (host) host.textContent = playing ? `Playing: ${playing.label}` : ''; }
  function paintTools() { const host = part('tools'); if (host && run && !run.complete) host.innerHTML = toolsMarkup(); }
  function paintFeedback() { const host = part('feedback'); if (host) { host.className = `ac-feedback ${feedback.tone}`; host.textContent = feedback.text; } }
  function paintStep() {
    if (!container || !run || run.complete) return;
    const body = part('body'), controls = part('controls'), step = currentSoundStep(run);
    if (body) body.innerHTML = bodyMarkup();
    if (controls) controls.innerHTML = step.controls.map(controlMarkup).join('');
    paintPictures(); paintTools(); paintFeedback();
  }
  function draw() { if (container && run) { container.innerHTML = view(); paintPlaying(); } }

  function onInput(event) {
    const input = event.target.closest('[data-as-control]');
    if (!input || !run) return;
    const key = input.dataset.asControl, step = currentSoundStep(run);
    const wasDone = run.stepDone;
    apply({type: 'set', key, value: key === 'hold' ? input.checked : valueAt(key, Number(input.value) / SLIDER_STEPS)});
    if (key !== 'hold') {
      const text = formatValue(key, run.sketch[key]);
      input.setAttribute('aria-valuetext', text);
      const output = container.querySelector(`[data-as-value="${key}"]`);
      if (output) output.textContent = text;
    }
    if (step.mode === 'drone' && sounding === 'own') voice.updateDrone(run.sketch);
    if (step.mode === 'strike') strikeNow(run.sketch);
    paintPictures();
    if (run.stepDone !== wasDone) { paintTools(); paintFeedback(); }
  }
  function onClick(event) {
    const target = event.target.closest('[data-as]');
    if (!target || !run) return;
    const action = target.dataset.as, step = currentSoundStep(run);
    if (action === 'leave') { leave(); return; }
    if (action === 'listen') { playSequence(step.play, () => { if (run.kind === 'hear') dispatch({type: 'played'}); }); paintTools(); return; }
    if (action === 'answer') { dispatch({type: 'answer', answer: target.dataset.value}); playSequence(step.play); return; }
    if (action === 'sound') { if (sounding === 'own') droneOff(); else { quiet(); droneOn(run.sketch, 'own'); } paintTools(); return; }
    if (action === 'play') { quiet(); voice.strike(run.sketch); return; }
    if (action === 'target') { hearTarget(); return; }
    if (action === 'check' || action === 'reveal') { quiet(); dispatch({type: action}); return; }
    if (action === 'next') { quiet(); feedback = {tone: 'info', text: ''}; dispatch({type: 'next'}); return; }
    if (action === 'keep') { dispatch({type: 'keep', name: container.querySelector('[data-as-keep-name]')?.value}); return; }
    if (action === 'continue' || action === 'skip') dispatch({type: action});
  }
  const onHidden = () => { if (document.hidden && run) { quiet(); paintTools(); paintPlaying(); } };

  return {
    get active() { return Boolean(run); },
    cards: () => entries.map(card).join(''),
    open, leave,
    mount(element) {
      if (container === element) { draw(); return; }
      if (container) this.unmount();
      container = element;
      container.addEventListener('input', onInput);
      container.addEventListener('click', onClick);
      document.addEventListener('visibilitychange', onHidden);
      draw();
    },
    unmount() {
      if (!container) return;
      quiet();
      container.removeEventListener('input', onInput);
      container.removeEventListener('click', onClick);
      document.removeEventListener('visibilitychange', onHidden);
      container = null;
    },
    dispose() { this.unmount(); voice.dispose(); },
    probe: Object.freeze({
      lessons: () => entries.map(e => (e.lesson ? {id: e.lesson.id, version: e.lesson.version, steps: e.lesson.steps.length} : {id: e.id, error: e.error})),
      run: () => run && {lesson: lesson.id, index: run.index, step: run.step, kind: run.kind, stepDone: run.stepDone, complete: run.complete, sketch: {...run.sketch},
        heard: run.heard ?? null, chosen: run.chosen ?? null, right: run.right ?? null, touched: run.touched ?? null, target: run.target ?? null,
        tries: run.tries ?? null, solved: run.solved ?? null, revealed: run.revealed ?? null, firstTries: run.firstTries, kept: run.kept ?? null, seen: seen()},
      target: () => { const target = run && currentTarget(run); return target ? {name: target.name, role: target.role, keys: target.keys, sketch: {...target.sketch}} : null; },
      voice: () => ({droning: voice.droning, sounding: voice.sounding, owner: sounding, playing: playing ? playing.label : null, ...voice.stats}),
      analyser: () => voice.analyser,
      goto: id => { if (!run) return; const index = lesson.steps.findIndex(s => s.id === id); if (index < 0) return; quiet(); run = startSoundLesson(lesson, {index}); feedback = {tone: 'info', text: ''}; draw(); },
      set: (key, value) => { apply({type: 'set', key, value}); if (currentSoundStep(run).mode === 'drone' && sounding === 'own') voice.updateDrone(run.sketch); paintStep(); },
      kept: () => readKept(preference(KEPT_PREFERENCE, null)),
    }),
  };
}
