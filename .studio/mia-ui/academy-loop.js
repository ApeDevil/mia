// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, icon, preference, remember} from '/ui.js';
import {recordComplete, recordStep, resumeIndex} from '/academy-model.js';
import {currentStep, currentTarget, picturesSeen, startLesson, stepLesson, validateLesson} from '/academy-loop-model.js';

export const loopButton = (glyph, label, action, {cls = '', disabled = false, value = '', pressed = null} = {}) =>
  `<button type="button" class="${cls}" data-as="${action}"${value ? ` data-value="${escape(value)}"` : ''}${disabled ? ' disabled' : ''}${pressed === null ? '' : ` aria-pressed="${pressed}"`}>${icon(glyph)}<span class="label-text">${escape(label)}</span></button>`;

export function createLessonStrand({strand, surface, lessons, collection, cardNote, createHands, readProgress, writeProgress, day, redraw, titleOf}) {
  const entries = lessons.map(raw => { try { return {lesson: validateLesson(surface, raw)}; } catch (error) { return {id: raw?.id || '?', title: raw?.title || 'Lesson', error: error.message}; } });
  let container = null, lesson = null, run = null, feedback = {tone: 'info', text: ''};
  const keptItems = () => collection.itemsOf(collection.read(preference(collection.preference, null)));

  const loop = {
    get container() { return container; },
    get run() { return run; },
    get step() { return run && currentStep(run); },
    get target() { return run && currentTarget(run); },
    get seen() { return picturesSeen(run); },
    apply, dispatch, paintStep, paintPictures, paintPlaying, paintTools, paintFeedback,
  };
  const hands = createHands(loop);

  function apply(event) {
    const before = run.index;
    const result = stepLesson(surface, run, event);
    run = result.state;
    for (const effect of result.effects) {
      if (effect.type === 'feedback') feedback = {tone: effect.tone, text: effect.text};
      if (effect.type === 'record') writeProgress(recordStep(readProgress(), lesson, effect.index, effect.result, day()));
      if (effect.type === 'complete') writeProgress(recordComplete(readProgress(), lesson, day()));
      if (effect.type === 'keep') {
        try { remember(collection.preference, collection.keep(collection.read(preference(collection.preference, null)), effect.entry, day())); }
        catch (error) { feedback = {tone: 'miss', text: error.message}; }
      }
    }
    return run.index !== before || run.complete;
  }
  function dispatch(event) {
    const moved = apply(event);
    if (moved) { hands.quiet(); if (!run.complete) feedback = {tone: 'info', text: ''}; draw(); container?.querySelector('[data-as-step] h2')?.focus({preventScroll: true}); return; }
    paintStep();
  }

  function open(id, {restart = false} = {}) {
    const entry = entries.find(e => e.lesson?.id === id);
    if (!entry) return;
    hands.quiet();
    lesson = entry.lesson;
    run = startLesson(surface, lesson, {index: restart ? 0 : resumeIndex(readProgress(), lesson)});
    feedback = {tone: 'info', text: run.index ? `Continuing at step ${run.index + 1} of ${lesson.steps.length}.` : ''};
    redraw();
  }
  function leave() { hands.quiet(); lesson = null; run = null; feedback = {tone: 'info', text: ''}; redraw(); }

  function card(entry) {
    if (entry.error) return `<article class="surface ac-lesson" data-as-lesson="${escape(entry.id)}"><h3>${escape(entry.title)}</h3><p class="take-warning">This lesson cannot be used: ${escape(entry.error)}</p></article>`;
    const l = entry.lesson, record = readProgress().lessons[l.id], current = record?.version === l.version ? record : null;
    const state = current?.completed ? `Completed ${current.completed}` : current?.reached ? `At step ${current.reached + 1} of ${l.steps.length}` : 'Not started';
    const start = (label, action, cls = 'primary') => `<button type="button" class="${cls}" data-ac="${strand}-${action}" data-value="${escape(l.id)}">${icon(action === 'restart' ? 'restart' : 'play')}<span class="label-text">${label}</span></button>`;
    const action = current?.completed ? start('Start again', 'restart') : current?.reached ? `${start('Continue', 'start')}${start('Start again', 'restart', '')}` : start('Start', 'start');
    return `<article class="surface ac-lesson" data-as-lesson="${escape(l.id)}"><h3>${escape(l.title)}</h3><p>${escape(l.summary)}</p>
      <p class="quiet"><span class="badge ${current?.completed ? 'good' : ''}" data-as-lesson-state>${escape(state)}</span> ${l.steps.length} steps · ${escape(cardNote)} · no project needed</p>
      ${l.requires.length ? `<p class="quiet">After ${l.requires.map(id => escape(titleOf(id) || id)).join(', ')}</p>` : ''}
      <div class="tools">${action}</div></article>`;
  }

  function toolsMarkup() {
    const last = run.index + 1 >= lesson.steps.length;
    let tools = '';
    if (run.kind === 'hear') tools += loopButton('play', run.heard ? 'Listen again' : 'Listen', 'listen', {cls: run.heard ? '' : 'primary'});
    if (run.kind === 'predict' && run.chosen !== null) tools += loopButton('play', 'Listen again', 'listen');
    tools += hands.toolsMarkup();
    if (run.kind === 'match') {
      tools += loopButton('compare', 'Hear target', 'target', {cls: run.tries ? '' : 'primary'});
      if (!run.solved) tools += loopButton('apply', 'Check', 'check') + loopButton('preview', 'Show me', 'reveal');
      else if (!run.stepDone) tools += loopButton('end', `Next ${surface.thing}`, 'next', {cls: 'primary'});
    }
    tools += loopButton('end', last ? 'Finish lesson' : 'Continue', 'continue', {cls: run.stepDone ? 'primary' : '', disabled: !run.stepDone});
    if (!run.stepDone) tools += loopButton('end', 'Skip this step', 'skip');
    return tools + loopButton('close', 'Leave lesson', 'leave');
  }
  function bodyMarkup() {
    const step = currentStep(run);
    if (run.kind === 'predict') {
      const options = step.options.map(o => {
        const state = run.chosen === null ? '' : o.id === step.answer ? ' good' : o.id === run.chosen ? ' miss' : '';
        return `<button type="button" class="ac-option${state}" data-as="answer" data-value="${escape(o.id)}"${run.chosen === null ? '' : ' disabled'}>${escape(o.label)}</button>`;
      }).join('');
      return `<div class="tools ac-options" data-as-options>${options}</div>${run.chosen === null ? '' : `<p class="ac-explain" data-as-reveal>${escape(lesson.texts[step.reveal])}</p>`}`;
    }
    if (run.kind === 'name') return `<dl class="as-terms" data-as-terms>${step.terms.map(t => `<div><dt>${escape(t.term)}</dt><dd>${escape(lesson.texts[t.text])}</dd></div>`).join('')}</dl>`;
    if (run.kind === 'match') return `<p class="ac-prompt" data-as-target>Target ${run.target + 1} of ${step.targets.length}: <strong>${escape(currentTarget(run).name)}</strong></p>`;
    if (run.kind === 'make') return `<div class="tools as-keep" data-as-keep><label>Name <input type="text" maxlength="40" data-as-keep-name value="${escape(surface.nameOf(run, step))}"></label>
      ${loopButton('keep', `Keep this ${surface.thing}`, 'keep', {cls: 'primary'})}<span class="quiet" data-as-kept>${run.kept.length ? `Kept: ${escape(run.kept.join(', '))}` : ''}</span></div>`;
    return '';
  }
  function completeView() {
    const kept = keptItems().filter(item => item.origin.lesson === lesson.id);
    return `<section class="surface ac-step" data-as-step="complete" aria-label="Lesson complete"><p class="eyebrow">${escape(lesson.title)}</p><h2 tabindex="-1">Lesson complete</h2>
      <p class="ac-explain" data-as-complete-text>${escape(lesson.texts.complete || '')}</p>
      ${kept.length ? `<p data-as-complete-kept>Kept from this lesson: ${kept.map(item => escape(item.name)).join(', ')}. They are in the Lab, under From lessons.</p>` : ''}
      <div class="tools">${loopButton('close', 'Back to lessons', 'leave', {cls: 'primary'})}</div></section>`;
  }
  function view() {
    if (run.complete) return completeView();
    const step = currentStep(run), total = lesson.steps.length;
    return `<section class="surface ac-step as-step" data-as-step="${escape(step.id)}" data-as-kind="${escape(step.kind)}" aria-label="Lesson step">
      <p class="eyebrow">${escape(lesson.title)} · Step ${run.index + 1} of ${total}</p>
      <ol class="ac-steps" aria-hidden="true">${lesson.steps.map((_, i) => `<li class="${i < run.index ? 'done' : i === run.index ? 'current' : ''}"></li>`).join('')}</ol>
      <h2 tabindex="-1">${escape(step.title)}</h2>
      <p class="ac-explain" data-as-explain>${escape(lesson.texts[step.explain])}</p>
      <div data-as-body>${bodyMarkup()}</div>
      <p class="as-playing quiet" data-as-playing></p>
      <div class="as-pictures" data-as-pictures>${hands.picturesMarkup()}</div>
      ${step.controls ? `<div class="as-controls" data-as-controls>${hands.controlsMarkup()}</div>` : ''}
      <div class="tools" data-as-tools>${toolsMarkup()}</div>
      <p role="status" aria-live="polite" class="ac-feedback ${escape(feedback.tone)}" data-as-feedback>${escape(feedback.text)}</p></section>`;
  }
  const part = name => container?.querySelector(`[data-as-${name}]`);
  const showing = () => Boolean(run && !run.complete);
  function paintPictures() { const host = part('pictures'); if (host && showing()) { host.innerHTML = hands.picturesMarkup(); hands.painted?.(); } }
  function paintPlaying() { const host = part('playing'); if (host) host.textContent = hands.playingLabel() ? `Playing: ${hands.playingLabel()}` : ''; }
  function paintTools() { const host = part('tools'); if (host && showing()) host.innerHTML = toolsMarkup(); }
  function paintFeedback() { const host = part('feedback'); if (host) { host.className = `ac-feedback ${feedback.tone}`; host.textContent = feedback.text; } }
  function paintStep() {
    if (!container || !showing()) return;
    const body = part('body'), controls = part('controls');
    if (body) body.innerHTML = bodyMarkup();
    if (controls) controls.innerHTML = hands.controlsMarkup();
    paintPictures(); paintTools(); paintFeedback();
  }
  function draw() { if (container && run) { container.innerHTML = view(); hands.painted?.(); paintPlaying(); } }

  function onClick(event) {
    const target = event.target.closest('[data-as]');
    if (!target || !run) return;
    const action = target.dataset.as, step = currentStep(run);
    if (action === 'leave') { leave(); return; }
    if (action === 'listen') { hands.playAll(step.play, () => { if (run?.kind === 'hear') dispatch({type: 'played'}); }); paintTools(); return; }
    if (action === 'answer') { dispatch({type: 'answer', answer: target.dataset.value}); hands.playAll(step.play); return; }
    if (action === 'target') { hands.hearTarget(); return; }
    if (action === 'check' || action === 'reveal') { hands.quiet(); dispatch({type: action}); return; }
    if (action === 'next') { hands.quiet(); feedback = {tone: 'info', text: ''}; dispatch({type: 'next'}); return; }
    if (action === 'keep') { dispatch({type: 'keep', name: container.querySelector('[data-as-keep-name]')?.value}); return; }
    if (action === 'continue' || action === 'skip') { dispatch({type: action}); return; }
    hands.onAction(action, target);
  }
  const onHidden = () => { if (document.hidden && run) { hands.quiet(); paintTools(); paintPlaying(); } };
  const listeners = [['click', onClick], ...Object.entries(hands.listeners || {})];

  return {
    strand,
    get active() { return Boolean(run); },
    cards: () => entries.map(card).join(''),
    titleOf: id => entries.find(e => e.lesson?.id === id)?.lesson.title || null,
    open, leave,
    mount(element) {
      if (container === element) { draw(); return; }
      if (container) this.unmount();
      container = element;
      for (const [type, listener] of listeners) container.addEventListener(type, listener);
      document.addEventListener('visibilitychange', onHidden);
      draw();
    },
    unmount() {
      if (!container) return;
      hands.quiet();
      for (const [type, listener] of listeners) container.removeEventListener(type, listener);
      document.removeEventListener('visibilitychange', onHidden);
      container = null;
    },
    dispose() { this.unmount(); hands.dispose(); },
    probe: Object.freeze({
      lessons: () => entries.map(e => (e.lesson ? {id: e.lesson.id, version: e.lesson.version, steps: e.lesson.steps.length} : {id: e.id, error: e.error})),
      run: () => run && {lesson: lesson.id, index: run.index, step: run.step, kind: run.kind, stepDone: run.stepDone, complete: run.complete, [surface.material]: structuredClone(run[surface.material]),
        heard: run.heard ?? null, chosen: run.chosen ?? null, right: run.right ?? null, touched: run.touched ?? null, reached: run.reached ?? null, target: run.target ?? null,
        tries: run.tries ?? null, solved: run.solved ?? null, revealed: run.revealed ?? null, firstTries: run.firstTries, kept: run.kept ?? null, seen: picturesSeen(run)},
      target: () => { const target = run && currentTarget(run); return target ? structuredClone(target) : null; },
      goto: id => {
        const index = lesson?.steps.findIndex(s => s.id === id) ?? -1;
        if (!run || index < 0) return;
        hands.quiet(); run = startLesson(surface, lesson, {index}); feedback = {tone: 'info', text: ''}; draw();
      },
      set: (key, value) => { apply({type: 'set', key, value}); hands.changed(key); paintStep(); },
      kept: () => collection.read(preference(collection.preference, null)),
      ...hands.probe,
    }),
  };
}
