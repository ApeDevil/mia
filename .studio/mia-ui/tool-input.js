// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, icon, preference, remember} from '/ui.js';
import {DEFAULT_SETTINGS, FALLBACK_SCALES} from '/keyboard-model.js';
import {LYNX_V4} from '/lynx-v4-layout.js';
import {bindLayout, editable, keyDiagram} from '/keyboard-surface.js';

export const INPUT_DEVICES = Object.freeze([Object.freeze({id: 'lynxtone', name: 'LYNXtone', glyph: 'lynx', layout: LYNX_V4})]);

export function keyboardBinding(layout) {
  const calibrations = preference('keyboard-calibration', {}) || {};
  return bindLayout(layout, DEFAULT_SETTINGS, FALLBACK_SCALES, calibrations[layout.id] || {});
}

const MODIFIER_CODES = new Set(['MetaLeft', 'MetaRight', 'OSLeft', 'OSRight']);

export function inputKey(event, codeToKey, assigned) {
  if (event.code === 'Escape') return {kind: 'escape'};
  if (editable(event.target)) return {kind: 'pass'};
  if (event.ctrlKey || event.metaKey || event.altKey) return {kind: MODIFIER_CODES.has(event.code) ? 'meta' : 'pass'};
  const id = codeToKey.get(event.code);
  const action = id && assigned.get(id);
  return action ? {kind: 'key', id, action, repeat: event.repeat} : {kind: 'pass'};
}

export function createToolInput({tool, keys, press, lift = () => {}, controls = () => '', onControl = () => {}, status = () => ''}) {
  const device = INPUT_DEVICES[0];
  const openKey = `input-open:${tool}`;
  let host = null, listening = false, open = preference(openKey, true) !== false, note = '';
  let binding = keyboardBinding(device.layout), assigned = new Map();
  const held = new Map();

  function assign() { assigned = keys(device.layout); }
  function keyLabels(key) {
    const action = assigned.get(key.id);
    return action ? [action.label, action.detail || ''] : ['', ''];
  }
  function keyName(key) {
    const action = assigned.get(key.id);
    return action ? `${action.name} (${key.label})` : `${key.label}: not used here`;
  }
  function keyClasses(key) {
    const action = assigned.get(key.id);
    return action ? [action.tone || '', [...held.values()].includes(key.id) ? 'held' : ''].filter(Boolean) : [];
  }
  function diagram() {
    return keyDiagram({layout: device.layout, mapped: {actions: new Map([...assigned.keys()].map(id => [id, {type: 'input'}]))}, bound: binding.bound, labels: keyLabels, name: keyName, classes: keyClasses,
      label: `${device.name} Input`});
  }
  function headerMarkup() {
    const state = listening ? 'Keys on' : 'Keys off';
    return `<div class="tool-input-bar" role="group" aria-label="Input">
      <button type="button" class="tool-input-fold" data-input="fold" aria-expanded="${open}" title="${open ? 'Hide' : 'Show'} the Input">${icon(open ? 'collapse' : 'add')}<span class="label-text">Input</span></button>
      <span class="tool-input-device" data-input-device="${device.id}">${icon(device.glyph)}<span class="label-text">${escape(device.name)}</span></span>
      <button type="button" data-input="listen" aria-pressed="${listening}" title="${listening ? 'Esc leaves; text fields and shortcuts keep working' : 'Play this tool from the keyboard'}">${icon('keys')}<span class="label-text">${state}</span></button>
      ${controls()}
      <p class="tool-input-status ui-note" data-input-status role="status" aria-live="polite">${escape(status() || note || '')}</p></div>`;
  }
  function paint() {
    if (!host) return;
    assign();
    host.innerHTML = `<section class="tool-input" data-tool-input="${escape(tool)}" data-input-open="${open}" aria-label="Input: ${escape(device.name)}">${headerMarkup()}
      ${open ? `<div class="tool-input-surface" data-input-surface>${diagram()}</div>` : ''}</section>`;
  }
  function paintKeys() {
    const surface = host?.querySelector('[data-input-surface]');
    if (!surface) return;
    surface.querySelectorAll('[data-kb-key]').forEach(node => node.classList.toggle('held', [...held.values()].includes(node.dataset.kbKey)));
  }
  function paintStatus() {
    const line = host?.querySelector('[data-input-status]');
    if (line) line.textContent = status() || note || '';
  }
  function say(text) { note = text; paintStatus(); }

  function startListening() {
    if (listening) return;
    listening = true;
    binding = keyboardBinding(device.layout);
    document.body.classList.add('musical-keys');
    note = `Keys on: the ${device.name} plays this tool. Esc leaves.`;
    paint();
  }
  function stopListening(text = 'Keys off.') {
    releaseAll();
    if (!listening) return;
    listening = false;
    document.body.classList.remove('musical-keys');
    note = text;
    paint();
  }
  function releaseAll() {
    for (const source of [...held.keys()]) liftSource(source, performance.now());
  }
  function pressKey(source, id, action, at) {
    if (held.has(source)) return;
    held.set(source, id);
    paintKeys();
    press(action, at, source);
  }
  function liftSource(source, at) {
    const id = held.get(source);
    if (id === undefined) return;
    held.delete(source);
    paintKeys();
    lift(assigned.get(id), at, source);
  }

  function onKeyDown(event) {
    if (!listening || !host?.isConnected) return;
    const key = inputKey(event, binding.codeToKey, assigned);
    if (key.kind === 'escape') { event.preventDefault(); event.stopImmediatePropagation(); stopListening('Keys off: Esc left the Input.'); return; }
    if (key.kind === 'meta') { releaseAll(); return; }
    if (key.kind !== 'key') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!key.repeat) pressKey(`k:${event.code}`, key.id, key.action, event.timeStamp || performance.now());
  }
  function onKeyUp(event) {
    const source = `k:${event.code}`;
    if (!held.has(source)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    liftSource(source, event.timeStamp || performance.now());
  }
  function onPointerDown(event) {
    const node = event.target.closest('[data-kb-key]');
    if (!node || !host?.contains(node)) return;
    const action = assigned.get(node.dataset.kbKey);
    if (!action) return;
    event.preventDefault();
    pressKey(`p:${event.pointerId}`, node.dataset.kbKey, action, event.timeStamp || performance.now());
  }
  function onPointerUp(event) { liftSource(`p:${event.pointerId}`, event.timeStamp || performance.now()); }
  function onClick(event) {
    const button = event.target.closest('[data-input]');
    if (!button || !host?.contains(button)) return;
    if (button.dataset.input === 'fold') { open = !open; remember(openKey, open); if (!open) releaseAll(); paint(); host.querySelector('[data-input=fold]')?.focus({preventScroll: true}); return; }
    if (button.dataset.input === 'listen') { if (listening) stopListening(); else startListening(); host.querySelector('[data-input=listen]')?.focus({preventScroll: true}); return; }
    onControl(button.dataset.input, button);
  }
  const onBlur = () => { if (held.size) { releaseAll(); say('Focus left the page: every key was released.'); } };
  const onVisibility = () => { if (document.hidden) onBlur(); };
  const WINDOW = [['keydown', onKeyDown, true], ['keyup', onKeyUp, true], ['pointerup', onPointerUp, false], ['pointercancel', onPointerUp, false], ['blur', onBlur, false]];
  const HOST = [['pointerdown', onPointerDown], ['click', onClick]];

  return {
    mount(next) {
      if (host === next) { paint(); return; }
      if (host) for (const [name, fn] of HOST) host.removeEventListener(name, fn);
      else { for (const [name, fn, capture] of WINDOW) window.addEventListener(name, fn, capture); document.addEventListener('visibilitychange', onVisibility); }
      host = next;
      for (const [name, fn] of HOST) host.addEventListener(name, fn);
      paint();
    },
    unmount() {
      stopListening('');
      if (!host) return;
      for (const [name, fn] of HOST) host.removeEventListener(name, fn);
      for (const [name, fn, capture] of WINDOW) window.removeEventListener(name, fn, capture);
      document.removeEventListener('visibilitychange', onVisibility);
      host.innerHTML = '';
      host = null;
    },
    repaint: paint,
    say,
    paintStatus,
    probe: Object.freeze({
      device: () => device.id,
      listening: () => listening,
      open: () => open,
      assigned: () => Object.fromEntries([...assigned].map(([id, action]) => [id, {...action}])),
      codes: () => Object.fromEntries([...binding.codeToKey].filter(([, id]) => assigned.has(id))),
      held: () => [...held.values()],
    }),
  };
}
