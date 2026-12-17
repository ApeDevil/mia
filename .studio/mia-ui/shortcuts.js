// SPDX-License-Identifier: GPL-3.0-or-later
import {ACTION, ACTIONS, FIXED, SCOPES, allowedWhileMusical, ariaChord, bindingsWith, checkRemap, chordOf, conflicts, keycaps,
  overridesOf, resolve, scopeChain} from '/actions.js';
import {escape, icon, preference, remember} from '/ui.js';

const MAC = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform || '');
const STORE = 'shortcuts';
const TEXT = 'input:not([type=radio]):not([type=checkbox]),textarea,select,[contenteditable=""],[contenteditable=true]';
const ACTIVATES_ON_SPACE = 'button,a[href],summary,[role=button],[role=menuitem],[role=slider],[role=tab],.point,input[type=checkbox],input[type=radio]';
const MODAL = 'dialog[open],[aria-modal=true]';
const SCOPE_AT = [['capture', '[data-take-scroll]'], ['lab', '[data-lab-timeline]'], ['rhythm', '[data-beat-maker]'], ['arrangement', '.arrangement-scroll']];

let bindings = bindingsWith(preference(STORE, {}));
const handlers = new Map();
let inStudio = () => false;

export const keysOf = id => bindings.get(id) || [];
export const matches = (event, id) => keysOf(id).includes(chordOf(event));

const chordMarkup = chord => `<kbd class="keycap">${keycaps(chord, {mac: MAC}).map(part => `<kbd>${escape(part)}</kbd>`).join('')}</kbd>`;
export const keycapMarkup = id => keysOf(id).map(chordMarkup).join('<span class="keycap-or">or</span>');
export const keycapText = id => keysOf(id).map(chord => keycaps(chord, {mac: MAC}).join(MAC ? '' : '+')).join(' or ');

export function registerAction(id, handler) {
  if (!ACTION[id]) throw new RangeError(`Unknown action ${id}`);
  handlers.set(id, handler);
}

const shown = element => element && !element.disabled && element.getClientRects().length > 0 && !element.closest('[hidden],[inert]');
export const controlFor = id => [...document.querySelectorAll(`[data-shortcut~="${CSS.escape(id)}"]`)].find(shown) || null;

function available(id, event) {
  const handler = handlers.get(id);
  if (handler?.available) return Boolean(handler.available(event));
  return handler?.run ? true : Boolean(controlFor(id));
}

function scopesAt(target) {
  const inner = SCOPE_AT.find(([, selector]) => target?.closest?.(selector))?.[0];
  return scopeChain(inner || 'studio').filter(scope => scope !== 'studio' || inStudio());
}

const usableAt = event => item => item.owner !== 'shared' || available(item.id, event);
export const actionAt = event => {
  const chord = chordOf(event);
  return chord ? resolve(bindings, chord, scopesAt(event.target), usableAt(event)) : null;
};

export function shadowed(event, id) {
  const found = actionAt(event);
  return Boolean(found && found.id !== id && keysOf(id).includes(chordOf(event)));
}

function onKeyDown(event) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const target = event.target;
  if (target?.closest?.(TEXT) || document.querySelector(MODAL)) return;
  const chord = chordOf(event);
  const item = chord && actionAt(event);
  if (!item || item.owner !== 'shared') return;
  if (document.body.classList.contains('musical-keys') && !allowedWhileMusical(item, chord)) return;
  if (chord === 'Space' && target?.closest?.(ACTIVATES_ON_SPACE)) return;
  if (event.repeat && !item.repeat) { event.preventDefault(); return; }
  const handler = handlers.get(item.id);
  const done = handler?.run ? handler.run(event) : controlFor(item.id)?.click();
  if (done !== false) event.preventDefault();
}

function decorate(root = document) {
  for (const element of root.querySelectorAll('[data-shortcut]')) {
    const value = element.dataset.shortcut.split(/\s+/).flatMap(id => keysOf(id).map(chord => ariaChord(chord, {mac: MAC}))).join(' ');
    if (value) { if (element.getAttribute('aria-keyshortcuts') !== value) element.setAttribute('aria-keyshortcuts', value); }
    else element.removeAttribute('aria-keyshortcuts');
  }
  for (const element of root.querySelectorAll('[data-keycap]')) {
    const markup = keycapMarkup(element.dataset.keycap);
    if (element.innerHTML !== markup) element.innerHTML = markup;
    element.hidden = !markup;
  }
}

function setBindings(next) {
  bindings = next;
  remember(STORE, overridesOf(bindings));
  decorate();
  document.dispatchEvent(new CustomEvent('mia:shortcuts'));
}

function installHints() {
  const tip = document.createElement('div');
  tip.className = 'action-tip';
  tip.id = 'action-tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  let owner = null, timer = 0;
  const label = element => element.dataset.heldTitle || element.getAttribute('title') || element.getAttribute('aria-label') || ACTION[element.dataset.shortcut.split(/\s+/)[0]]?.name || '';
  function hide() {
    clearTimeout(timer);
    if (owner?.dataset.heldTitle !== undefined) { owner.setAttribute('title', owner.dataset.heldTitle); delete owner.dataset.heldTitle; }
    owner = null;
    tip.hidden = true;
  }
  function show(element) {
    const ids = element.dataset.shortcut.split(/\s+/).filter(id => keysOf(id).length);
    if (!ids.length || !element.isConnected) return;
    hide();
    owner = element;
    const text = label(element);
    if (element.hasAttribute('title')) { element.dataset.heldTitle = element.getAttribute('title'); element.removeAttribute('title'); }
    tip.innerHTML = `<span class="action-tip-name">${escape(text)}</span>${ids.map(keycapMarkup).join('')}`;
    tip.hidden = false;
    const box = element.getBoundingClientRect(), size = tip.getBoundingClientRect();
    const below = box.bottom + 6 + size.height <= innerHeight;
    tip.style.left = `${Math.max(6, Math.min(innerWidth - size.width - 6, box.left + box.width / 2 - size.width / 2))}px`;
    tip.style.top = `${below ? box.bottom + 6 : Math.max(6, box.top - size.height - 6)}px`;
  }
  document.addEventListener('pointerover', event => {
    const element = event.target.closest?.('[data-shortcut]');
    if (element === owner) return;
    clearTimeout(timer);
    if (owner && !owner.contains(document.activeElement)) hide();
    if (element) timer = setTimeout(() => show(element), 450);
  });
  document.addEventListener('pointerout', event => {
    const element = event.target.closest?.('[data-shortcut]');
    if (element && !element.contains(event.relatedTarget)) { clearTimeout(timer); if (owner === element && document.activeElement !== element) hide(); }
  });
  document.addEventListener('focusin', event => {
    const element = event.target.closest?.('[data-shortcut]');
    if (element?.matches(':focus-visible')) show(element); else if (owner) hide();
  });
  document.addEventListener('focusout', event => { if (owner && owner === event.target) hide(); });
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', event => { if (owner && event.key !== 'Tab' && event.key !== 'Shift') hide(); }, true);
  addEventListener('scroll', hide, true);
  addEventListener('blur', hide);
  document.addEventListener('mia:shortcuts', () => { if (owner) show(owner); });
}

let sheetReturn = null;
function rowMarkup(item) {
  const changed = keysOf(item.id).join(' ') !== item.keys.join(' ');
  const keys = keycapMarkup(item.id) || '<span class="quiet">No keys</span>';
  const search = [item.name, item.hint, item.when, SCOPES[item.scope].name, keycapText(item.id)].join(' ').toLowerCase();
  return `<li class="shortcut-row" data-shortcut-row="${item.id}" data-search="${escape(search)}">
    ${icon(item.glyph)}<span class="shortcut-what"><strong>${escape(item.name)}</strong>${item.hint ? `<small>${escape(item.hint)}</small>` : ''}${item.when ? `<small class="quiet">${escape(item.when)}</small>` : ''}</span>
    <span class="shortcut-keys" data-shortcut-keys>${keys}</span>
    <span class="shortcut-edit"><button type="button" data-remap="${item.id}" aria-label="${escape(`Change the keys for ${item.name}`)}">${icon('edit')}<span class="label-text">Change</span></button>
    <button type="button" data-reset="${item.id}" ${changed ? '' : 'disabled'} aria-label="${escape(`Reset ${item.name}`)}">${icon('restart')}<span class="label-text">Reset</span></button></span></li>`;
}
function fixedMarkup(entry) {
  const keys = entry.keys.map(key => `<kbd class="keycap"><kbd>${escape(MAC && key === 'Ctrl' ? '⌘' : key)}</kbd></kbd>`).join('');
  return `<li class="shortcut-row fixed" data-search="${escape([entry.text, ...entry.keys, SCOPES[entry.scope].name].join(' ').toLowerCase())}">
    <span class="shortcut-what"><span>${escape(entry.text)}</span></span><span class="shortcut-keys">${keys}</span><span class="shortcut-edit quiet">fixed</span></li>`;
}
function sheetBody() {
  const clashes = conflicts(bindings);
  const groups = Object.entries(SCOPES).map(([scope, {name}]) => {
    const rows = ACTIONS.filter(item => item.scope === scope).map(rowMarkup).join('') + FIXED.filter(entry => entry.scope === scope).map(fixedMarkup).join('');
    return rows ? `<section class="shortcut-group" data-scope="${scope}"><h3>${escape(name)}</h3><ul>${rows}</ul></section>` : '';
  }).join('');
  return `${clashes.length ? `<p class="shortcut-clash" role="alert">${icon('warn')}${clashes.map(clash => escape(`${clash.chord} is bound twice in ${SCOPES[clash.scope].name}: ${clash.ids.map(id => ACTION[id].name).join(', ')}. The first one acts.`)).join(' ')}</p>` : ''}${groups}`;
}

export function openReference() {
  if (document.getElementById('shortcut-sheet')) return;
  sheetReturn = document.activeElement;
  document.body.insertAdjacentHTML('beforeend', `<div class="shortcut-sheet" id="shortcut-sheet" role="dialog" aria-modal="true" aria-labelledby="shortcut-title" data-doc="shortcuts"><div class="shortcut-panel surface">
    <div class="section-heading"><h2 id="shortcut-title">${icon('keys')}Keyboard shortcuts</h2>
      <button type="button" class="icon-only" id="shortcut-close" aria-label="Close" title="Close (Esc)">${icon('close')}</button></div>
    <label class="shortcut-search">${icon('observe')}<input type="search" id="shortcut-search" placeholder="Search actions or keys" aria-label="Search shortcuts" autocomplete="off"></label>
    <p class="quiet shortcut-status" id="shortcut-status" role="status"></p>
    <div class="shortcut-groups" id="shortcut-groups">${sheetBody()}</div>
    <footer class="shortcut-foot"><p class="quiet">Letters follow the characters your layout types. While musical keys are on, keys without Ctrl or Alt only play notes and Space. Changes stay in this browser.</p>
      <button type="button" id="shortcut-reset-all">${icon('restart')}<span class="label-text">Reset all</span></button></footer></div></div>`);
  const sheet = document.getElementById('shortcut-sheet');
  const status = text => { document.getElementById('shortcut-status').textContent = text; };
  const redraw = (focus = document.activeElement?.dataset?.remap || document.activeElement?.dataset?.reset) => {
    document.getElementById('shortcut-groups').innerHTML = sheetBody();
    filter();
    (focus && sheet.querySelector(`[data-remap="${focus}"]`) || document.getElementById('shortcut-search')).focus();
  };
  const filter = () => {
    const words = document.getElementById('shortcut-search').value.toLowerCase().split(/\s+/).filter(Boolean);
    for (const row of sheet.querySelectorAll('.shortcut-row')) row.hidden = !words.every(word => row.dataset.search.includes(word));
    for (const group of sheet.querySelectorAll('.shortcut-group')) group.hidden = !group.querySelector('.shortcut-row:not([hidden])');
  };
  function listen(id) {
    const row = sheet.querySelector(`[data-shortcut-row="${id}"]`);
    const keys = row.querySelector('[data-shortcut-keys]');
    keys.innerHTML = `<input class="shortcut-capture" readonly aria-label="${escape(`Press the new keys for ${ACTION[id].name}; Esc cancels, Backspace removes them`)}" placeholder="Press keys…">`;
    const capture = keys.querySelector('input');
    capture.focus();
    status(`Press the new keys for ${ACTION[id].name}. Esc cancels; Backspace removes its keys.`);
    capture.addEventListener('blur', () => { if (capture.isConnected) redraw(null); });
    capture.addEventListener('keydown', event => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') { status('Unchanged.'); redraw(id); return; }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        setBindings(new Map(bindings).set(id, []));
        status(`${ACTION[id].name} has no keys now.`);
        redraw(id);
        return;
      }
      const chord = chordOf(event);
      if (!chord) return;
      const verdict = checkRemap(bindings, id, chord);
      if (!verdict.ok) { status(`${keycaps(verdict.chord || chord, {mac: MAC}).join('+')} not used: ${verdict.reason}.`); redraw(id); return; }
      setBindings(new Map(bindings).set(id, [verdict.chord]));
      const inner = verdict.shadows.map(other => `${ACTION[other].name} (${SCOPES[ACTION[other].scope].name})`).join(', ');
      status(`${ACTION[id].name}: ${keycaps(verdict.chord, {mac: MAC}).join('+')}.${inner ? ` Where they overlap, the innermost wins: ${inner}.` : ''}`);
      redraw(id);
    });
  }
  sheet.addEventListener('click', event => {
    if (event.target === sheet || event.target.closest('#shortcut-close')) return closeReference();
    const remap = event.target.closest('[data-remap]'), reset = event.target.closest('[data-reset]');
    if (remap) listen(remap.dataset.remap);
    if (reset) {
      const id = reset.dataset.reset;
      setBindings(new Map(bindings).set(id, bindingsWith({}).get(id)));
      status(`${ACTION[id].name} uses its original keys again.`);
      redraw();
    }
    if (event.target.closest('#shortcut-reset-all')) { setBindings(bindingsWith({})); status('Every action uses its original keys again.'); redraw(); }
  });
  sheet.addEventListener('input', event => { if (event.target.id === 'shortcut-search') filter(); });
  sheet.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeReference(); }
  });
  document.getElementById('shortcut-search').focus();
}

export function closeReference() {
  document.getElementById('shortcut-sheet')?.remove();
  sheetReturn?.focus?.();
  sheetReturn = null;
}

export function installShortcuts({studio}) {
  inStudio = studio;
  document.addEventListener('keydown', onKeyDown);
  registerAction('shortcuts.open', {run: () => openReference()});
  installHints();
  decorate();
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; decorate(); });
  }).observe(document.body, {childList: true, subtree: true});
}

export const shortcutProbe = () => ({bindings: Object.fromEntries(bindings), overrides: overridesOf(bindings), conflicts: conflicts(bindings)});
