// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker: a circular rhythm editor in the creative dock. Each concentric Ring divides the same cycle of
// bars into equal steps; one playhead turns over all of them. The rhythm is page-local: auditioning it writes nothing.
// The model is beat-maker-model.js, the sound and the transport deck beat-maker-audio.js.
import {escape, icon} from '/ui.js';
import {timeMap} from '/musical-time.js';
import {fetchDecoded, pageContext} from '/page-audio.js';
import {BEAT_LIMITS, PRESETS, STROKES, countMarks, countOf, cycleOf, describeRing, phaseAt, resize, ring, stepAt, strike, timingOf, TRIGGER_KEYS} from '/beat-maker-model.js';
import {createBeatPlayer} from '/beat-maker-audio.js';

const STROKE_LABELS = Object.freeze({hit: 'Hit', accent: 'Accent', hold: 'Hold', rest: 'Rest'});
const PERCUSSIVE = Object.freeze(['impulse', 'attack-decay']);
const RADIUS = Object.freeze({outer: 132, gap: 30, marks: 150});
const CELL_TEXT = Object.freeze({hit: 'hit', accent: 'accented hit', hold: 'held', rest: 'rest'});
const polar = (r, fraction) => [r * Math.sin(2 * Math.PI * fraction), -r * Math.cos(2 * Math.PI * fraction)];
const fixed = value => Number(value.toFixed(2));

// op: Core operations. transport: the shared transport. anchor(): the dock's insertion point (the loop's origin).
export function createBeatMaker({op, transport, anchor = () => 0}) {
  let detail = null, host = null, value = PRESETS.straight.make(), stroke = 'hit', message = '';
  let player = null, frame = 0, painted = null, cursor = {ring: 0, step: 0};
  let library = null, libraryError = '';
  const sounds = new Map();            // Sound Object id → {state, name, buffer, handle, error}
  const choices = new Map();           // ring id → Sound Object id ('' = the click)

  const map = () => timeMap(detail.project);
  const timing = () => timingOf(value, map(), anchor());
  const cycle = () => cycleOf(map(), anchor(), value.bars);
  const ringSound = index => {
    const chosen = choices.get(value.rings[index]?.id);
    const entry = chosen && sounds.get(chosen);
    return entry?.buffer ? {buffer: entry.buffer, gain: 1} : null;
  };

  // ---- Sound ------------------------------------------------------------------------------------------------
  async function loadLibrary() {
    if (library || libraryError) return;
    try {
      const items = await op('library', {kind: 'sound-object', measure: false, definition: 'legacy'});
      library = items.filter(item => PERCUSSIVE.includes(item.morphology)).map(item => ({id: item.id, name: item.name || item.id, morphology: item.morphology}));
    } catch (error) { libraryError = `The percussion sounds could not be listed: ${error.message}`; }
    paint();
  }
  async function useSound(ringId, soundId) {
    choices.set(ringId, soundId);
    if (soundId && !sounds.get(soundId)?.buffer) {
      const name = library?.find(item => item.id === soundId)?.name || soundId;
      sounds.set(soundId, {state: 'loading', name});
      message = `Preparing ${name}…`;
      paint();
      try {
        const entity = await op('sound', {sound_id: soundId});
        const preview = entity.preview;
        if (!preview?.key) throw new Error('it has no rendered preview');
        const handle = await fetchDecoded('/audio?' + new URLSearchParams({preview: preview.key}), {sha256: preview.sha256, label: name, limit: 32 * 2 ** 20});
        sounds.set(soundId, {state: 'ready', name, buffer: handle.buffer, handle, sha256: preview.sha256});
        message = `${name} plays on this Ring.`;
      } catch (error) {
        sounds.set(soundId, {state: 'error', name, error: error.message});
        choices.set(ringId, '');
        message = `${name} could not be prepared (${error.message}); the Ring plays the click.`;
      }
    } else message = soundId ? `${sounds.get(soundId).name} plays on this Ring.` : 'The Ring plays the click.';
    releaseUnused();
    player?.edited();
    paint();
  }
  function releaseUnused() {
    const used = new Set(value.rings.map(r => choices.get(r.id)).filter(Boolean));
    for (const [id, entry] of sounds) if (!used.has(id) && entry.handle) { entry.handle.release(); sounds.delete(id); }
  }

  // ---- Playback ---------------------------------------------------------------------------------------------
  function ensurePlayer() {
    if (player && !player.closed) return player;
    player = createBeatPlayer({context: pageContext, timing, sounds: ringSound, map, onState: state => {
      if (state === 'closed') { player = null; stopFrames(); paintTransport(); return; }
      if (state === 'playing') startFrames(); else stopFrames();
      paintTransport();
    }});
    transport.loadDeck(player.deck, {kind: 'Audition', name: 'Beat Maker loop', identity: `${value.bars} bar${value.bars === 1 ? '' : 's'}`});
    return player;
  }
  function play() {
    if (!detail) return;
    if (!value.rings.some(r => !r.muted && r.cells.some(c => c === 'hit' || c === 'accent'))) { message = 'Every Ring is silent: strike a step first.'; paint(); return; }
    ensurePlayer().play();
    transport.refresh();
  }
  function stop() { player?.stop(); transport.refresh(); paintFrame(); }
  const playing = () => Boolean(player?.playing());

  function startFrames() { cancelAnimationFrame(frame); frame = requestAnimationFrame(step); }
  function stopFrames() { cancelAnimationFrame(frame); frame = 0; paintFrame(); }
  function step() {
    frame = 0;
    if (!playing() || !host?.isConnected) return;
    paintFrame();
    frame = requestAnimationFrame(step);
  }
  // Per frame only the playhead's angle changes; the sounding steps and the count change when a step does.
  function paintFrame() {
    const svg = host?.querySelector('[data-beat-circle]');
    if (!svg || !detail) return;
    const fraction = player ? player.phase().fraction : 0;
    svg.querySelector('[data-beat-playhead]')?.setAttribute('transform', `rotate(${fixed(360 * fraction)})`);
    const now = value.rings.map(r => playing() ? stepAt(r.steps, fraction) : -1);
    const key = now.join(',');
    if (key === painted) return;
    painted = key;
    svg.querySelectorAll('.beat-step.now').forEach(node => node.classList.remove('now'));
    now.forEach((s, i) => { if (s >= 0) svg.querySelector(`.beat-step[data-ring="${i}"][data-step="${s}"]`)?.classList.add('now'); });
    const c = cycle(), count = Math.min(c.counts - 1, Math.floor(fraction * c.counts + 1e-9));
    const center = host.querySelector('[data-beat-count]');
    if (center) {
      const focus = value.rings[cursor.ring] || value.rings[0];
      const sub = focus && playing() ? countOf(focus.steps, c, stepAt(focus.steps, fraction)) : null;
      center.innerHTML = playing() ? `<tspan class="beat-count-main" x="0" dy="0">${escape(String((count % c.countsPerBar) + 1))}</tspan><tspan class="beat-count-sub" x="0" dy="22">${escape(sub && !sub.onCount && sub.scheme === 'subdivision' ? sub.label : c.bars > 1 ? `bar ${Math.floor(count / c.countsPerBar) + 1}` : ' ')}</tspan>` : '';
    }
  }

  // ---- Editing ----------------------------------------------------------------------------------------------
  function changed(text = '') {
    if (text) message = text;
    player?.edited();
    paint();
  }
  function setRing(index, next) { value = {...value, rings: value.rings.map((r, i) => i === index ? next : r)}; }
  function applyStroke(ringIndex, stepIndex, chosen = stroke) {
    const current = value.rings[ringIndex];
    if (!current) return;
    const {ring: next, refused} = strike(current, stepIndex, chosen);
    cursor = {ring: ringIndex, step: stepIndex};
    if (refused) { message = refused; paint(); return; }
    setRing(ringIndex, next);
    changed(`Ring ${ringIndex + 1}, step ${stepIndex + 1}: ${CELL_TEXT[next.cells[stepIndex]]}.`);
  }
  function addRing() {
    if (value.rings.length >= BEAT_LIMITS.rings) return;
    const used = new Set(value.rings.map(r => r.id));
    let n = 1; while (used.has(`r${n}`)) n++;
    value = {...value, rings: [...value.rings, ring({id: `r${n}`, steps: 4, hits: [0], key: TRIGGER_KEYS[value.rings.length % TRIGGER_KEYS.length]})]};
    changed(`Ring ${value.rings.length} added with 4 steps.`);
  }
  function removeRing(index) {
    if (value.rings.length <= 1) return;
    const [gone] = value.rings.splice(index, 1);
    value = {...value, rings: [...value.rings]};
    choices.delete(gone.id);
    releaseUnused();
    cursor = {ring: Math.min(cursor.ring, value.rings.length - 1), step: 0};
    changed(`Ring ${index + 1} removed.`);
  }
  function loadPreset(id) {
    const preset = PRESETS[id];
    if (!preset) return;
    const kept = value.rings.map(r => choices.get(r.id));
    value = {...preset.make(), bars: value.bars};
    choices.clear();
    value.rings.forEach((r, i) => { if (kept[i]) choices.set(r.id, kept[i]); });
    releaseUnused();
    cursor = {ring: 0, step: 0};
    changed(`${preset.label} loaded.`);
  }

  // ---- Painting ---------------------------------------------------------------------------------------------
  function circleMarkup() {
    const c = cycle();
    const marks = countMarks(c).map(m => {
      const [x1, y1] = polar(RADIUS.marks - (m.bar ? 8 : 4), m.fraction), [x2, y2] = polar(RADIUS.marks, m.fraction), [tx, ty] = polar(RADIUS.marks + 9, m.fraction);
      return `<line class="beat-mark${m.bar ? ' bar' : ''}" x1="${fixed(x1)}" y1="${fixed(y1)}" x2="${fixed(x2)}" y2="${fixed(y2)}"/><text class="beat-mark-label" x="${fixed(tx)}" y="${fixed(ty)}">${escape(m.label)}</text>`;
    }).join('');
    const rings = value.rings.map((r, i) => {
      const radius = RADIUS.outer - i * RADIUS.gap, size = Math.max(3.5, Math.min(9, Math.PI * radius / r.steps * 0.55));
      const holds = [];
      r.cells.forEach((cell, s) => {
        if (cell !== 'hold') return;
        const [x1, y1] = polar(radius, (s - 1) / r.steps), [x2, y2] = polar(radius, s / r.steps);
        holds.push(`<path class="beat-hold" d="M${fixed(x1)} ${fixed(y1)} A${radius} ${radius} 0 0 1 ${fixed(x2)} ${fixed(y2)}"/>`);
      });
      const steps = r.cells.map((cell, s) => {
        const [x, y] = polar(radius, s / r.steps), count = countOf(r.steps, c, s);
        const label = `Ring ${i + 1}, step ${s + 1} of ${r.steps}, count ${count.label}: ${CELL_TEXT[cell]}`;
        const focus = cursor.ring === i && cursor.step === s;
        return `<g class="beat-step" data-cell="${cell}" data-ring="${i}" data-step="${s}" role="button" tabindex="${focus ? 0 : -1}" aria-pressed="${cell !== 'rest'}" aria-label="${escape(label)}">
          <title>${escape(label)}</title><circle class="beat-hit-area" cx="${fixed(x)}" cy="${fixed(y)}" r="${fixed(Math.max(size + 4, 11))}"/>
          <circle class="beat-dot${count.onCount ? ' on-count' : ''}" cx="${fixed(x)}" cy="${fixed(y)}" r="${fixed(cell === 'hold' ? size * 0.55 : size)}"/></g>`;
      }).join('');
      return `<g class="beat-ring${r.muted ? ' muted' : ''}" data-ring-index="${i}" role="group" aria-label="${escape(`Ring ${i + 1}: ${describeRing(r)}${r.muted ? ', muted' : ''}`)}">
        <circle class="beat-track" r="${radius}"/>${holds.join('')}${steps}</g>`;
    }).join('');
    return `<svg class="beat-circle" data-beat-circle viewBox="-172 -172 344 344" role="group" aria-label="${escape(`Beat circle: ${c.bars} bar${c.bars === 1 ? '' : 's'} of ${c.signature}`)}">
      <g aria-hidden="true">${marks}</g>${rings}
      <line class="beat-playhead" data-beat-playhead x1="0" y1="-30" x2="0" y2="${-RADIUS.marks}" aria-hidden="true"/>
      <text class="beat-count" data-beat-count aria-hidden="true" x="0" y="-4"></text></svg>`;
  }
  function soundOptions(r) {
    const chosen = choices.get(r.id) || '';
    const rows = (library || []).map(item => `<option value="${escape(item.id)}" ${item.id === chosen ? 'selected' : ''}>${escape(item.name)}</option>`).join('');
    const state = chosen ? sounds.get(chosen)?.state : '';
    return `<select name="beat-sound" data-ring="${value.rings.indexOf(r)}" aria-label="${escape(`Sound of Ring ${value.rings.indexOf(r) + 1}`)}" ${state === 'loading' ? 'aria-busy="true"' : ''}>
      <option value="" ${chosen ? '' : 'selected'}>Click</option>${rows ? `<optgroup label="Percussion Sound Objects">${rows}</optgroup>` : ''}</select>`;
  }
  function ringsMarkup() {
    return `<ol class="beat-rings">${value.rings.map((r, i) => `<li class="beat-ring-row${cursor.ring === i ? ' current' : ''}" data-ring-row="${i}">
        <span class="beat-ring-name"><i class="beat-swatch" style="--ring:${i}" aria-hidden="true"></i>Ring ${i + 1}</span>
        <span class="beat-steps" role="group" aria-label="${escape(`Steps of Ring ${i + 1}`)}">
          <button type="button" class="icon-only" data-beat="steps" data-ring="${i}" data-value="-1" aria-label="${escape(`Fewer steps on Ring ${i + 1}`)}" ${r.steps <= BEAT_LIMITS.minSteps ? 'disabled' : ''}>−</button>
          <input type="number" name="beat-steps" data-ring="${i}" min="${BEAT_LIMITS.minSteps}" max="${BEAT_LIMITS.maxSteps}" step="1" value="${r.steps}" aria-label="${escape(`Steps on Ring ${i + 1}`)}">
          <button type="button" class="icon-only" data-beat="steps" data-ring="${i}" data-value="1" aria-label="${escape(`More steps on Ring ${i + 1}`)}" ${r.steps >= BEAT_LIMITS.maxSteps ? 'disabled' : ''}>+</button></span>
        ${soundOptions(r)}
        <button type="button" class="icon-only" data-beat="mute" data-ring="${i}" aria-pressed="${r.muted}" aria-label="${escape(`${r.muted ? 'Unmute' : 'Mute'} Ring ${i + 1}`)}" title="${r.muted ? 'Unmute' : 'Mute'}">${icon(r.muted ? 'silence' : 'volume')}</button>
        <button type="button" class="icon-only" data-beat="remove" data-ring="${i}" aria-label="${escape(`Remove Ring ${i + 1}`)}" title="Remove" ${value.rings.length <= 1 ? 'disabled' : ''}>${icon('delete')}</button></li>`).join('')}</ol>
      <button type="button" data-beat="add-ring" ${value.rings.length >= BEAT_LIMITS.rings ? 'disabled' : ''}>${icon('add')}<span class="label-text">Ring</span></button>
      ${libraryError ? `<p class="muted">${escape(libraryError)}</p>` : ''}`;
  }
  function transportMarkup() {
    const c = cycle(), on = playing();
    return `<button type="button" class="${on ? '' : 'primary'}" data-beat="${on ? 'stop' : 'play'}" aria-label="${on ? 'Stop the loop' : 'Play the loop'}">${icon(on ? 'stop' : 'play')}<span class="label-text">${on ? 'Stop' : 'Play'}</span></button>
      <output class="beat-where" data-beat-where title="Tempo, meter and bar of the loop's start, from the composition's Tempo Map">♩ ${escape(String(Math.round(c.tempo * 100) / 100))} · ${escape(c.signature)} · bar ${escape(c.label)}</output>`;
  }
  function paintTransport() {
    const bar = host?.querySelector('[data-beat-transport]');
    if (!bar || !detail) return;
    const focused = bar.contains(document.activeElement);
    bar.innerHTML = transportMarkup();
    if (focused) bar.querySelector('[data-beat=play], [data-beat=stop]')?.focus({preventScroll: true});
  }
  function paint() {
    if (!host || !detail) return;
    const active = document.activeElement, keep = host.contains(active) ? {beat: active.dataset.beat, ring: active.dataset.ring, step: active.dataset.step, name: active.name, value: active.dataset.value} : null;
    host.innerHTML = `<div class="beat-maker" data-beat-maker>
      <div class="beat-toolbar" role="toolbar" aria-label="Beat Maker">
        <span class="beat-transport" data-beat-transport>${transportMarkup()}</span>
        <span class="toolbar-divider"></span>
        <label class="beat-bars">${icon('loop')}<span class="label-text">Bars</span><select name="beat-bars" aria-label="Bars in the loop">${Array.from({length: BEAT_LIMITS.maxBars}, (_, i) => `<option ${i + 1 === value.bars ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></label>
        <span class="workspace-tabs beat-strokes" role="group" aria-label="Stroke">${STROKES.map(s => `<button type="button" data-beat="stroke" data-value="${s}" aria-pressed="${s === stroke}">${escape(STROKE_LABELS[s])}</button>`).join('')}</span>
        <span class="beat-presets" role="group" aria-label="Start from">${Object.entries(PRESETS).map(([id, p]) => `<button type="button" data-beat="preset" data-value="${id}">${escape(p.label)}</button>`).join('')}</span>
      </div>
      <div class="beat-body">${circleMarkup()}<div class="beat-side">${ringsMarkup()}</div></div>
      <p class="dock-message muted" role="status" data-beat-message>${escape(message)}</p></div>`;
    painted = null;
    paintFrame();
    if (keep) {
      const target = keep.step !== undefined ? host.querySelector(`.beat-step[data-ring="${keep.ring}"][data-step="${keep.step}"]`)
        : keep.name ? host.querySelector(`[name="${keep.name}"]${keep.ring !== undefined ? `[data-ring="${keep.ring}"]` : ''}`)
        : host.querySelector(`[data-beat="${keep.beat}"]${keep.ring !== undefined ? `[data-ring="${keep.ring}"]` : ''}${keep.value !== undefined ? `[data-value="${keep.value}"]` : ''}:not([disabled])`)
          || host.querySelector('[data-beat=play], [data-beat=stop]');
      target?.focus({preventScroll: true});
    }
  }

  // ---- Events -----------------------------------------------------------------------------------------------
  function onClick(event) {
    const node = event.target.closest('.beat-step');
    if (node && host.contains(node)) {
      const chosen = event.shiftKey ? 'hold' : event.altKey ? 'accent' : stroke;
      applyStroke(Number(node.dataset.ring), Number(node.dataset.step), chosen);
      return;
    }
    const target = event.target.closest('[data-beat]');
    if (!target || !host.contains(target)) return;
    const action = target.dataset.beat, index = Number(target.dataset.ring);
    if (action === 'play') play();
    else if (action === 'stop') stop();
    else if (action === 'stroke') { stroke = target.dataset.value; message = `Clicking a step applies ${STROKE_LABELS[stroke]}.`; paint(); }
    else if (action === 'preset') loadPreset(target.dataset.value);
    else if (action === 'add-ring') addRing();
    else if (action === 'remove') removeRing(index);
    else if (action === 'mute') { setRing(index, {...value.rings[index], muted: !value.rings[index].muted}); changed(`Ring ${index + 1} ${value.rings[index].muted ? 'muted' : 'sounds again'}.`); }
    else if (action === 'steps') { setRing(index, resize(value.rings[index], value.rings[index].steps + Number(target.dataset.value))); changed(`Ring ${index + 1} has ${value.rings[index].steps} steps.`); }
  }
  function onChange(event) {
    const target = event.target, index = Number(target.dataset.ring);
    if (target.name === 'beat-steps') { setRing(index, resize(value.rings[index], target.value)); changed(`Ring ${index + 1} has ${value.rings[index].steps} steps.`); }
    else if (target.name === 'beat-sound') void useSound(value.rings[index].id, target.value);
    else if (target.name === 'beat-bars') { value = {...value, bars: Number(target.value)}; changed(`The loop is ${value.bars} bar${value.bars === 1 ? '' : 's'} long.`); }
  }
  function onKey(event) {
    const node = event.target.closest?.('.beat-step');
    if (!node || !host.contains(node) || event.ctrlKey || event.metaKey) return;
    const i = Number(node.dataset.ring), s = Number(node.dataset.step), r = value.rings[i];
    const move = (ringIndex, stepIndex) => {
      cursor = {ring: ringIndex, step: stepIndex};
      host.querySelectorAll('.beat-step[tabindex="0"]').forEach(n => n.setAttribute('tabindex', '-1'));
      const next = host.querySelector(`.beat-step[data-ring="${ringIndex}"][data-step="${stepIndex}"]`);
      next?.setAttribute('tabindex', '0');
      next?.focus({preventScroll: true});
    };
    const across = direction => {
      const j = i + direction;
      if (j < 0 || j >= value.rings.length) return;
      move(j, Math.min(value.rings[j].steps - 1, Math.round(s / r.steps * value.rings[j].steps)));
    };
    const keys = {
      ArrowRight: () => move(i, (s + 1) % r.steps), ArrowLeft: () => move(i, (s - 1 + r.steps) % r.steps),
      ArrowUp: () => across(-1), ArrowDown: () => across(1), Home: () => move(i, 0), End: () => move(i, r.steps - 1),
      Enter: () => applyStroke(i, s), ' ': () => applyStroke(i, s), Delete: () => { if (r.cells[s] !== 'rest') applyStroke(i, s, r.cells[s]); },
      Backspace: () => { if (r.cells[s] !== 'rest') applyStroke(i, s, r.cells[s]); },
    };
    const action = keys[event.key];
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  }

  return {
    async mount(next, nextDetail) {
      if (host !== next) {
        host?.removeEventListener('click', onClick); host?.removeEventListener('change', onChange); host?.removeEventListener('keydown', onKey);
        host = next;
        host.addEventListener('click', onClick); host.addEventListener('change', onChange); host.addEventListener('keydown', onKey);
      }
      detail = nextDetail;
      paint();
      void loadLibrary();
    },
    setDetail(next) { detail = next; player?.edited(); paint(); },
    anchorChanged() { if (!host) return; player?.edited(); paintTransport(); const svg = host.querySelector('[data-beat-circle]'); if (svg) { svg.outerHTML = circleMarkup(); painted = null; paintFrame(); } },
    // Leaving the tool stops the loop and frees the transport and the decoded sounds; the rhythm stays in this page.
    unmount() {
      if (player) { transport.release(); player = null; }
      stopFrames();
      for (const entry of sounds.values()) entry.handle?.release();
      sounds.clear();
      choices.clear();
      if (host) { host.removeEventListener('click', onClick); host.removeEventListener('change', onChange); host.removeEventListener('keydown', onKey); host.innerHTML = ''; }
      host = null;
    },
    probe: Object.freeze({
      rhythm: () => JSON.parse(JSON.stringify(value)),
      timing: () => detail ? timing() : null,
      player: () => player?.report() ?? null,
      playing,
      origin: () => player?.origin ?? null,
      context: () => player?.context ?? null,
      output: () => player?.output ?? null,
      sounds: () => [...sounds].map(([id, entry]) => ({id, state: entry.state, name: entry.name, sha256: entry.sha256 || null})),
      choices: () => Object.fromEntries(choices),
      phase: () => player ? player.phase() : phaseAt({cycle: {seconds: 0}}, 0, 0),
    }),
  };
}
