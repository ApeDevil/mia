// SPDX-License-Identifier: GPL-3.0-or-later
// The playable keyboard surface shared by Studio → Keyboard (#37, #50, #54) and the Academy (issue 108): binding the
// configured layout to the effective LYNXtone mapping, deciding what a key event means in musical mode, and drawing
// the layout diagram. It is one surface, not a second mapping: both callers use mapLayout(), the browser's binding and
// calibration, and the same diagram, and each adds only its own states (calibration, selection; or the Academy's
// demonstrated, expected and played keys) through the hooks below.
//
// Musical-mode safety is the same for every caller: Escape always leaves, text fields and other editable targets keep
// their keys, any key with Ctrl, Alt or Meta stays a shortcut (Meta releases held notes first, because a system
// shortcut can swallow later key-ups), and keys the mapping does not use keep their normal behaviour. Nothing here
// makes a request or stores anything.
import {escape} from '/ui.js';
import {binding, codeIndex, mapLayout, noteName} from '/keyboard-model.js';
import {tonalAxis, tonalAxisView} from '/tonal-axis.js';

// One diagram key unit in SVG user units.
export const UNIT = 44;
// Fields that type or step with keys keep their keys in musical mode. A radio or checkbox choice (the register, root
// and scale steps) does not: after choosing a root the next mapped key plays at once, and unmapped keys (the arrows)
// still move the choice.
export const editable = target => target?.closest?.('input:not([type=radio]):not([type=checkbox]),textarea,select,[contenteditable=""],[contenteditable=true]');
const META_CODES = new Set(['MetaLeft', 'MetaRight', 'OSLeft', 'OSRight']);

// The layout bound to this browser and mapped to notes: {mapped, bound, codeToKey}. One host code plays one switch: a
// switch the mapping uses wins a shared code over one it does not.
export function bindLayout(layout, settings, scales, calibration = {}) {
  const mapped = mapLayout(layout, settings, scales);
  const bound = binding(layout, calibration || {});
  return {mapped, bound, codeToKey: codeIndex(bound, new Set(mapped.actions.keys()))};
}

// What a keydown means while musical mode is on: {kind: 'escape'} (leave and release everything), 'pass' (not ours:
// the browser keeps it), 'meta' (a Meta shortcut: release held notes, keep the shortcut), or 'key' with the switch id
// and its action. `ignore(target)` lets a caller keep keys for its own editing surfaces.
export function musicalKey(event, {codeToKey, mapped}, {ignore = null} = {}) {
  if (event.code === 'Escape') return {kind: 'escape'};
  if (editable(event.target) || ignore?.(event.target)) return {kind: 'pass'};
  if (event.ctrlKey || event.metaKey || event.altKey) return {kind: META_CODES.has(event.code) ? 'meta' : 'pass'};
  const id = codeToKey.get(event.code);
  const action = id && mapped.actions.get(id);
  return action ? {kind: 'key', id, action, repeat: event.repeat} : {kind: 'pass'};
}

// The SVG diagram of a layout. Every key is a <g data-kb-key> (role button) carrying its action type, finger, home and
// tonic marks; callers add states with `classes(key, action)` (extra class names), `marks(key, box)` (extra SVG drawn
// over the key, for states that need a shape and not only a colour), `labels(key, action)` ([top, bottom] text) and
// `name(key, action)` (the accessible name). `handLabel(hand)` is the text under each hand.
export function keyDiagram({layout, mapped, bound = new Map(), zoom = 1, labels, name, classes = () => [], marks = () => '', handLabel = () => '', label = ''}) {
  const keys = layout.keys;
  const minX = Math.min(...keys.map(k => k.x)), minY = Math.min(...keys.map(k => k.y));
  const maxX = Math.max(...keys.map(k => k.x + k.w)), maxY = Math.max(...keys.map(k => k.y + k.h));
  const X = x => 8 + (x - minX) * UNIT, Y = y => 8 + (y - minY) * UNIT;
  const W = (maxX - minX) * UNIT + 16, H = (maxY - minY) * UNIT + 16;
  // Hand grouping: one panel behind each hand's finger switches and one behind its thumb switches.
  const modules = [];
  for (const hand of ['left', 'right']) for (const thumb of [false, true]) {
    const group = keys.filter(k => k.hand === hand && (k.finger === 'thumb') === thumb);
    if (!group.length || !keys.some(k => k.finger === 'thumb')) continue;
    const x0 = Math.min(...group.map(k => X(k.x))) - 4, y0 = Math.min(...group.map(k => Y(k.y))) - 4;
    const x1 = Math.max(...group.map(k => X(k.x + k.w))), y1 = Math.max(...group.map(k => Y(k.y + k.h)));
    modules.push(`<rect class="kb-module ${thumb ? 'thumb' : 'fingers'}" x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" rx="10"><title>${hand === 'left' ? 'Left' : 'Right'} ${thumb ? 'thumb' : 'finger'} switches</title></rect>`);
  }
  const body = keys.map(k => {
    const action = mapped.actions.get(k.id);
    const x = X(k.x), y = Y(k.y), w = k.w * UNIT - 4, h = k.h * UNIT - 4;
    const [top, bottom] = labels(k, action);
    const list = ['kb-key', action ? action.type : 'idle', k.role === 'home' ? 'home' : '', bound.has(k.id) ? '' : 'unbound',
      ...classes(k, action), action?.degree === 1 && !action.altered ? 'tonic' : ''].filter(Boolean).join(' ');
    const text = name(k, action);
    return `<g class="${list}" data-kb-key="${escape(k.id)}" data-finger="${escape(k.finger || '')}" transform="rotate(${k.r} ${x + w / 2} ${y + h / 2})"
        role="button" aria-label="${escape(text)}"><title>${escape(text)}</title>
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6"/>
        ${k.finger ? `<rect class="kb-finger" x="${x + 6}" y="${y + 3}" width="${w - 12}" height="3" rx="1.5"/>` : ''}
        ${k.role === 'home' ? `<path class="kb-home" d="M${x + w / 2 - 6} ${y + h - 6}h12"/>` : ''}
        <text class="kb-note" x="${x + w / 2}" y="${y + h / 2 - 1}">${escape(top)}</text>
        <text class="kb-code" x="${x + w / 2}" y="${y + h - 10}">${escape(bottom)}</text>${marks(k, {x, y, w, h})}</g>`;
  }).join('');
  const hands = ['left', 'right'].filter(hand => keys.some(k => k.hand === hand)).map(hand => {
    const xs = keys.filter(k => k.hand === hand && k.finger !== 'thumb').map(k => k.x);
    const xs2 = xs.length ? xs : keys.filter(k => k.hand === hand).map(k => k.x);
    return `<text class="kb-hand" x="${(X(Math.min(...xs2)) + X(Math.max(...xs2) + 1)) / 2}" y="${H + 8}">${hand === 'left' ? 'Left hand' : 'Right hand'}${handLabel(hand)}</text>`;
  }).join('');
  const size = zoom === 1 ? `width:100%;max-width:${Math.round(W * 1.15)}px` : `width:${Math.round(W * zoom * 1.15)}px;max-width:none`;
  return `<svg class="kb-diagram" data-kb-diagram data-kb-zoom="${zoom}" style="${size};aspect-ratio:${W} / ${H + 14}" viewBox="0 0 ${W} ${H + 14}" role="group"
      aria-label="${escape(label || layout.name)}: ${keys.length} switches">${modules.join('')}${body}${hands}</svg>`;
}

// The tonic of a hand's register: the key its degree 1 plays, and its name (the text under each LYNXtone hand).
export const registerTonic = (settings, hand) => 12 * (settings[hand] + 1) + settings.root;
export const handTonic = (settings, mapped, hand) => noteName(registerTonic(settings, hand), mapped.flats);

// The playable keys with the Tonal Axis (issue 128) directly above them, inside the one keyboard frame: every LYNXtone
// surface draws its keys through this, so the axis is part of the keyboard wherever it appears. `attrs` are the
// frame's own attributes (its data hook, tabindex and accessible name), `classes` its extra class names and `axisAttrs`
// an extra data hook for the axis host.
export const playableKeys = ({diagram, attrs, classes = '', axisAttrs = ''}) =>
  `<div class="kb-surface${classes ? ` ${classes}` : ''}" ${attrs}><div class="kb-axis" data-kb-axis ${axisAttrs}></div>${diagram}</div>`;

// The Tonal Axis of the effective mapping, one octave up from `hand`'s register tonic, with the notes `states` names
// ({demo, expect, match, miss, played}: lists of keys) drawn into `host`. It reads only the state it is given, so a
// key press repaints the axis and nothing else. Returns the axis model.
export function paintTonalAxis(host, {mapped, settings, hand, name, states = {}, cues = true, chord = () => '', label, legend = true}) {
  const axis = tonalAxis({steps: mapped.scale.steps, tonic: registerTonic(settings, hand), scaleName: mapped.scale.name, name, states, cues});
  if (host) host.innerHTML = tonalAxisView(axis, {chord: axis.focus.keys.length > 2 ? chord(axis.focus.keys) : '', label, legend});
  return axis;
}
