// SPDX-License-Identifier: GPL-3.0-or-later
import {DOCS, TARGETS, AREAS, docEntry} from '/docs-catalog.js';
import {escape, icon} from '/ui.js';

const POINTER_EVENTS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'dragstart'];
const VALUE_EVENTS = ['input', 'change', 'submit', 'beforeinput'];
const KEY_EVENTS = ['keydown', 'keyup', 'keypress'];
const USABLE = 'button, a[href], summary, [role=tab], [role=button]';

const destinationDoc = destination => {
  const id = `destination.${String(destination || '').toLowerCase()}`;
  return DOCS[id] ? id : 'docs-mode';
};

export function documentedTarget(element, destination) {
  const marked = element?.closest?.('[data-doc]');
  if (marked?.dataset.doc === '@destination') return {id: destinationDoc(destination), element: marked};
  if (marked && DOCS[marked.dataset.doc]) return {id: marked.dataset.doc, element: marked};
  const area = element?.closest?.('[data-doc-area]');
  if (area && DOCS[area.dataset.docArea]) return {id: area.dataset.docArea, element: area};
  return {id: destinationDoc(destination), element: null};
}

const isDocsShortcut = event => event.type === 'keydown' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'd';

const disabledAt = (x, y) => [...document.querySelectorAll(':disabled')].filter(element => {
  const box = element.getBoundingClientRect();
  return box.width && box.height && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}).sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width)[0];

export function markDocumented(root) {
  for (const [selector, id] of TARGETS) for (const element of root.querySelectorAll(selector)) {
    if (!element.dataset.doc) element.dataset.doc = id;
  }
  for (const [selector, id] of AREAS) for (const element of root.querySelectorAll(selector)) {
    if (!element.dataset.docArea) element.dataset.docArea = id;
  }
}

function sheetMarkup(id, canGoBack, usable) {
  const entry = docEntry(id);
  const related = entry.see.filter(other => DOCS[other]);
  return `<header class="docs-sheet-head">
      ${canGoBack ? `<button type="button" class="icon-only" data-docs-back aria-label="Back" title="Back">${icon('undo')}</button>` : ''}
      <h2 id="docs-sheet-title" tabindex="-1">${escape(entry.title)}</h2>
      <button type="button" class="icon-only" data-docs-close aria-label="Close documentation" title="Close (Esc)">${icon('close')}</button>
    </header>
    <div class="docs-sheet-body" data-docs-entry="${escape(id)}">${entry.text.map(line => `<p>${escape(line)}</p>`).join('')}</div>
    ${related.length ? `<nav class="docs-related" aria-label="Related"><h3>Related</h3>${related.map(other =>
      `<button type="button" data-docs-see="${escape(other)}">${escape(DOCS[other].title)}</button>`).join('')}</nav>` : ''}
    ${usable ? `<footer class="docs-sheet-foot"><button type="button" data-docs-use>${icon('apply')}<span>Use it now</span></button></footer>` : ''}`;
}

export function createDocsMode({toggle, sheet, destination = () => ''}) {
  const root = document.documentElement;
  let on = false, history = [], current = null, bypass = false, observer = null, pending = 0;
  const inside = target => target instanceof Node && (sheet.contains(target) || toggle.contains(target));

  const show = () => {
    const usable = current?.element && current.element.isConnected && current.element.matches(USABLE) && !current.element.matches(':disabled');
    sheet.innerHTML = sheetMarkup(current.id, history.length > 0, usable);
    sheet.hidden = false;
    sheet.querySelector('#docs-sheet-title').focus({preventScroll: true});
  };
  const open = (target, {remember = true} = {}) => {
    if (remember && current && !sheet.hidden && current.id !== target.id) history.push(current);
    current = target;
    document.querySelectorAll('[data-doc-open]').forEach(element => element.removeAttribute('data-doc-open'));
    target.element?.setAttribute('data-doc-open', '');
    show();
  };
  const close = () => {
    const returnTo = current?.element;
    sheet.hidden = true; sheet.innerHTML = ''; history = [];
    document.querySelectorAll('[data-doc-open]').forEach(element => element.removeAttribute('data-doc-open'));
    current = null;
    if (returnTo?.isConnected && on) returnTo.focus?.({preventScroll: true});
  };

  const refresh = () => { pending = 0; markDocumented(document); };
  const set = value => {
    on = Boolean(value);
    root.dataset.docs = on ? 'on' : 'off';
    toggle.setAttribute('aria-pressed', String(on));
    toggle.title = toggle.ariaLabel = on ? 'Leave Docs mode (Ctrl+D)' : 'Docs mode: explain what you click (Ctrl+D)';
    if (on) {
      refresh();
      observer = new MutationObserver(() => { pending ||= requestAnimationFrame(refresh); });
      observer.observe(document.body, {childList: true, subtree: true});
    } else {
      observer?.disconnect(); observer = null;
      if (pending) cancelAnimationFrame(pending); pending = 0;
      close();
    }
  };

  const guard = event => {
    if (!on || bypass || inside(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'click') open(documentedTarget(disabledAt(event.clientX, event.clientY) || event.target, destination()));
  };
  const guardValue = event => {
    if (!on || bypass || inside(event.target)) return;
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  };
  const guardKey = event => {
    if (!on || bypass) return;
    if (event.key === 'Escape' && event.type === 'keydown') {
      event.preventDefault(); event.stopImmediatePropagation();
      if (!sheet.hidden) close(); else { set(false); toggle.focus(); }
      return;
    }
    if (inside(event.target)) { event.stopImmediatePropagation(); return; }
    if (event.key === 'Tab') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'keydown' && (event.key === 'Enter' || event.key === ' ') && !event.repeat) {
      open(documentedTarget(document.activeElement, destination()));
    }
  };
  const toggleShortcut = event => {
    if (!isDocsShortcut(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) set(!on);
  };
  window.addEventListener('keydown', toggleShortcut, true);
  for (const type of POINTER_EVENTS) window.addEventListener(type, guard, true);
  for (const type of VALUE_EVENTS) window.addEventListener(type, guardValue, true);
  for (const type of KEY_EVENTS) window.addEventListener(type, guardKey, true);

  sheet.addEventListener('click', event => {
    const control = event.target.closest('button');
    if (!control) return;
    if (control.matches('[data-docs-close]')) close();
    else if (control.matches('[data-docs-back]')) { const previous = history.pop(); if (previous) open(previous, {remember: false}); }
    else if (control.matches('[data-docs-see]')) open({id: control.dataset.docsSee, element: null});
    else if (control.matches('[data-docs-use]')) {
      const element = current?.element;
      close();
      if (!element?.isConnected) return;
      bypass = true;
      try { element.click(); } finally { bypass = false; }
    }
  });
  toggle.innerHTML = icon('docs') + '<span class="label-text">Docs</span>';
  toggle.addEventListener('click', () => set(!on));
  set(false);
  return {set, isOn: () => on, open: id => open({id, element: null}), close, entry: docEntry};
}
