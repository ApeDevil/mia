// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, icon} from '/ui.js';

let serial = 0;

const flat = groups => groups.flatMap(group => group.options);

export function glyphSelectMarkup({name, ring = '', label, value = '', groups, busy = false, disabled = false}) {
  const id = `glyph-select-${++serial}`;
  const chosen = flat(groups).find(option => option.value === value) || flat(groups)[0];
  const optionMarkup = (option, index) => `<li role="option" id="${id}-${index}" class="glyph-option" data-value="${escape(option.value)}" data-kind="${escape(option.kind || '')}" aria-selected="${option.value === chosen?.value}"${option.disabled ? ' aria-disabled="true"' : ''}>
    ${icon(option.glyph)}<span class="glyph-option-name">${escape(option.label)}</span>${option.detail ? `<small>${escape(option.detail)}</small>` : ''}</li>`;
  let index = 0;
  const list = groups.filter(group => group.options.length).map(group => {
    const rows = group.options.map(option => optionMarkup(option, index++)).join('');
    return group.label ? `<li role="presentation" class="glyph-group"><span class="glyph-group-name" id="${id}-g${index}">${escape(group.label)}</span><ul role="group" aria-labelledby="${id}-g${index}">${rows}</ul></li>` : rows;
  }).join('');
  return `<div class="glyph-select" data-glyph-select="${escape(name)}" data-ring="${escape(String(ring))}" data-value="${escape(chosen?.value ?? '')}">
    <button type="button" class="glyph-select-button" aria-haspopup="listbox" aria-expanded="false" aria-controls="${id}" aria-label="${escape(`${label}: ${chosen?.label ?? ''}`)}"
      title="${escape(chosen?.detail ? `${chosen.label} · ${chosen.detail}` : chosen?.label ?? '')}" data-kind="${escape(chosen?.kind || '')}" ${busy ? 'aria-busy="true"' : ''} ${disabled ? 'disabled' : ''}>
      ${icon(chosen?.glyph || 'percussion')}<span class="glyph-select-name">${escape(chosen?.label ?? '')}</span>${icon('collapse')}</button>
    <ul class="glyph-select-list" id="${id}" role="listbox" aria-label="${escape(label)}" tabindex="-1" hidden>${list}</ul></div>`;
}

const options = select => [...select.querySelectorAll('[role=option]:not([aria-disabled=true])')];
const listOf = select => select.querySelector('[role=listbox]');
const buttonOf = select => select.querySelector('.glyph-select-button');

function activate(select, option) {
  const list = listOf(select);
  for (const node of list.querySelectorAll('.glyph-option.active')) node.classList.remove('active');
  if (!option) { list.removeAttribute('aria-activedescendant'); return; }
  option.classList.add('active');
  list.setAttribute('aria-activedescendant', option.id);
  if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
  else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight;
}

function close(select, {refocus = true} = {}) {
  const list = listOf(select);
  if (list.hidden) return;
  list.hidden = true;
  buttonOf(select).setAttribute('aria-expanded', 'false');
  select.classList.remove('open');
  if (refocus) buttonOf(select).focus({preventScroll: true});
}

function place(select) {
  const list = listOf(select), box = buttonOf(select).getBoundingClientRect(), view = select.ownerDocument.defaultView;
  const width = Math.max(box.width, 220), below = view.innerHeight - box.bottom - 8, above = box.top - 8;
  const upward = below < 200 && above > below;
  Object.assign(list.style, {left: `${Math.max(4, Math.min(box.left, view.innerWidth - width - 4))}px`, minWidth: `${width}px`,
    maxHeight: `${Math.max(120, Math.min(320, upward ? above : below))}px`,
    top: upward ? 'auto' : `${box.bottom + 2}px`, bottom: upward ? `${view.innerHeight - box.top + 2}px` : 'auto'});
}

function open(select, at = 'selected') {
  const list = listOf(select);
  for (const other of select.ownerDocument.querySelectorAll('.glyph-select.open')) if (other !== select) close(other, {refocus: false});
  list.hidden = false;
  place(select);
  buttonOf(select).setAttribute('aria-expanded', 'true');
  select.classList.add('open');
  const all = options(select);
  const chosen = all.find(option => option.getAttribute('aria-selected') === 'true');
  activate(select, at === 'last' ? all.at(-1) : at === 'first' ? all[0] : chosen || all[0]);
  list.focus({preventScroll: true});
}

export function attachGlyphSelects(host, onPick) {
  let typed = '', typedAt = 0;
  const pick = (select, option) => {
    if (!option || option.getAttribute('aria-disabled') === 'true') return;
    close(select);
    if (option.dataset.value !== select.dataset.value) onPick({name: select.dataset.glyphSelect, ring: select.dataset.ring, value: option.dataset.value});
  };
  const onClick = event => {
    const select = event.target.closest?.('.glyph-select');
    if (!select || !host.contains(select)) return;
    if (event.target.closest('.glyph-select-button')) { typed = ''; if (listOf(select).hidden) open(select); else close(select); return; }
    pick(select, event.target.closest('[role=option]'));
  };
  const onKey = event => {
    const select = event.target.closest?.('.glyph-select');
    if (!select || !host.contains(select) || event.ctrlKey || event.metaKey || event.altKey) return;
    const list = listOf(select), all = options(select);
    const handled = () => { event.preventDefault(); event.stopPropagation(); };
    if (list.hidden) {
      if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) return;
      handled();
      typed = '';
      open(select, event.key === 'ArrowUp' ? 'last' : 'selected');
      return;
    }
    const current = all.indexOf(list.querySelector('.glyph-option.active'));
    const moves = {ArrowDown: Math.min(all.length - 1, current + 1), ArrowUp: Math.max(0, current - 1), Home: 0, End: all.length - 1,
      PageDown: Math.min(all.length - 1, current + 5), PageUp: Math.max(0, current - 5)};
    if (event.key in moves) { handled(); activate(select, all[moves[event.key]]); return; }
    if (event.key === 'Enter' || event.key === ' ') { handled(); pick(select, all[current]); return; }
    if (event.key === 'Escape') { handled(); close(select); return; }
    if (event.key === 'Tab') { close(select, {refocus: false}); return; }
    if (event.key.length === 1) {
      handled();
      const now = performance.now();
      typed = now - typedAt > 700 ? event.key.toLowerCase() : typed + event.key.toLowerCase();
      typedAt = now;
      const rotated = [...all.slice(current + 1), ...all.slice(0, current + 1)];
      activate(select, rotated.find(option => option.textContent.trim().toLowerCase().startsWith(typed)) || all[current]);
    }
  };
  const onOutside = event => {
    for (const select of host.querySelectorAll('.glyph-select.open')) if (!select.contains(event.target)) close(select, {refocus: false});
  };
  const onFocusOut = event => {
    const select = event.target.closest?.('.glyph-select.open');
    if (select && !select.contains(event.relatedTarget) && event.relatedTarget) close(select, {refocus: false});
  };
  const onScroll = event => {
    for (const select of host.querySelectorAll('.glyph-select.open')) if (!listOf(select).contains(event.target)) place(select);
  };
  host.addEventListener('click', onClick);
  document.addEventListener('scroll', onScroll, true);
  host.addEventListener('keydown', onKey);
  host.addEventListener('focusout', onFocusOut);
  document.addEventListener('pointerdown', onOutside, true);
  return () => {
    host.removeEventListener('click', onClick);
    host.removeEventListener('keydown', onKey);
    host.removeEventListener('focusout', onFocusOut);
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('scroll', onScroll, true);
  };
}
