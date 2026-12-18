// SPDX-License-Identifier: GPL-3.0-or-later
// The Timeline's context menu: right-click, the Menu key or Shift+F10 on a Clip offers what its keys do (cut, copy,
// paste, duplicate, repeat, trim, delete, group, linked reuse); on empty Track space it offers Paste here. Each entry runs the same
// command as its key or inspector button.
import {escape, icon} from '/ui.js';
import {clamp} from '/musical-edit.js';
import {snapTo, timelineEnd} from '/clip-movement.js';
import {describe} from '/clip-selection.js';
import {updateAllEdit} from '/clip-clipboard.js';

const PLACED = '.arrangement-scroll .music-block:is([data-command=clip],[data-command=audioClip],[data-command=phrase])';

export function createClipMenu({composition, currentDetail, notice}) {
  let menu = null, returnFocus = null, offer = null;

  function entries(detail, here) {
    const keys = composition.selectedKeys(detail), has = keys.length > 0;
    const editable = !detail.protected && detail.project.schema_version === 2;
    const {clip} = composition.state(detail);
    const list = [];
    if (has) list.push(['clipboard_cut', 'cut', 'Cut', 'Ctrl+X', editable], ['clipboard_copy', 'copy', 'Copy', 'Ctrl+C', true]);
    list.push(['clipboard_paste', 'paste', here == null ? 'Paste at the insertion point' : 'Paste here', 'Ctrl+V', editable && composition.canPaste(detail)]);
    if (!has) return list;
    list.push(['selection_duplicate', 'duplicate', 'Duplicate', 'Ctrl+D', editable], ['clip_repeat', 'loop', 'Repeat once more', 'Alt+Shift+→', editable]);
    if (composition.canRepeatFewer(detail)) list.push(['clip_repeat_fewer', 'minus', 'One repetition fewer', 'Alt+Shift+←', editable]);
    if (composition.canRestoreFull(detail)) list.push(['clip_full_length', 'pattern', 'Restore the whole Pattern', '', editable]);
    list.push(['selection_remove', 'delete', 'Delete', 'Delete', editable]);
    if (composition.canGroup(detail)) list.push(['group', 'group', 'Group', 'Ctrl+G', editable]);
    if (composition.canUngroup(detail)) list.push(['ungroup', 'split', 'Ungroup', 'Ctrl+Shift+G', editable]);
    const linked = composition.independentMembers(detail, keys).length;
    if (linked) list.push(['selection_independent', 'branch', linked > 1 ? `Make ${linked} independent` : 'Make independent', '', editable]);
    const update = keys.length === 1 && composition.selection.context === 'clip' && clip && updateAllEdit(detail.project, clip);
    if (update && !update.refused && update.count > 1) list.push(['clip_update_all', 'revision', `Update all ${update.count} linked to r${update.revision}`, '', editable]);
    return list;
  }

  function open(detail, anchor, {x, y, here = null}) {
    close({restore: false});
    returnFocus = anchor;
    offer = {project: detail.project.id, revision: detail.revision, here};
    const keys = composition.selectedKeys(detail);
    menu = document.createElement('div');
    menu.className = 'create-menu clip-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', keys.length ? `${describe(keys)}: actions` : 'Track: paste');
    menu.innerHTML = entries(detail, here).map(([command, glyph, label, keycap, enabled]) =>
      `<button type="button" role="menuitem" data-menu-command="${command}" ${enabled ? '' : 'aria-disabled="true"'}>${icon(glyph)}
        <span><strong>${escape(label)}</strong></span>${keycap ? `<kbd class="menu-keycap">${escape(keycap)}</kbd>` : ''}</button>`).join('');
    document.body.append(menu);
    const size = menu.getBoundingClientRect();
    menu.style.left = `${clamp(x, 8, Math.max(8, innerWidth - size.width - 8))}px`;
    menu.style.top = `${clamp(y, 8, Math.max(8, innerHeight - size.height - 8))}px`;
    (menu.querySelector('[role=menuitem]:not([aria-disabled])') || menu.querySelector('[role=menuitem]')).focus();
  }

  function close({restore = true} = {}) {
    if (!menu) return;
    menu.remove();
    menu = null;
    if (restore && returnFocus?.isConnected) returnFocus.focus({preventScroll: true});
  }

  async function choose(item) {
    if (item.getAttribute('aria-disabled') === 'true') return;
    const command = item.dataset.menuCommand, {project, revision, here} = offer;
    close();
    const detail = currentDetail();
    if (detail?.project.id !== project || detail.revision !== revision) { notice('The song changed while the menu was open. Nothing was changed.', true); return; }
    try {
      if (command === 'clipboard_paste' && here != null) await composition.paste(detail, here);
      else await composition.command({dataset: {command}}, detail);
    } catch (error) { notice(error.message, true); }
  }

  // A Clip that is not selected is selected first, as a click would; the menu then acts on the selection.
  async function fromBlock(block, point) {
    const detail = currentDetail();
    if (!detail) return;
    if (block.getAttribute('aria-pressed') !== 'true' && block.dataset.selected !== 'true') {
      await composition.command({dataset: {command: block.dataset.command, value: block.dataset.value}}, detail);
      block = document.querySelector(`${PLACED}[data-command="${block.dataset.command}"][data-value="${CSS.escape(block.dataset.value)}"]`) || block;
    }
    const box = block.getBoundingClientRect();
    open(currentDetail(), block, point || {x: box.left + 8, y: box.bottom + 4});
  }

  function fromLane(row, event) {
    const detail = currentDetail(), lane = row.querySelector('.track-lane[data-track]');
    if (!detail || !lane) return;
    const p = detail.project, box = lane.getBoundingClientRect();
    const raw = (event.clientX - box.left) * p.beats / box.width;
    const here = clamp(snapTo(p, raw, composition.selection.snap === 'bar' ? 'bar' : Number(composition.selection.snap)), 0, timelineEnd(p));
    open(detail, document.getElementById('arrangement-scroll'), {x: event.clientX, y: event.clientY, here});
  }

  document.addEventListener('contextmenu', event => {
    if (!currentDetail() || currentDetail().project.schema_version !== 2) return;
    const block = event.target.closest?.(PLACED);
    const row = !block && event.target.closest?.('#arrangement-scroll .lane-row');
    if (!block && !(row && (event.target.matches('.track-lane[data-track]') || event.target.closest('.lane-beyond')))) return;
    event.preventDefault();
    if (block) void fromBlock(block, {x: event.clientX, y: event.clientY});
    else fromLane(row, event);
  });
  document.addEventListener('keydown', event => {
    if (menu && menu.contains(event.target)) {
      const items = [...menu.querySelectorAll('[role=menuitem]')], index = items.indexOf(event.target);
      const moves = {ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1};
      if (event.key in moves) { event.preventDefault(); items[(moves[event.key] + items.length) % items.length].focus(); }
      else if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); close(); }
      else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void choose(event.target); }
      else return;
      event.stopPropagation();
      return;
    }
    const block = event.target.closest?.(PLACED);
    if (!block || !(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
    event.preventDefault();
    void fromBlock(block);
  }, true);
  document.addEventListener('click', event => {
    if (!menu) return;
    const item = event.target.closest('[data-menu-command]');
    if (item && menu.contains(item)) { event.stopPropagation(); void choose(item); return; }
    if (!menu.contains(event.target)) close({restore: false});
  }, true);
  document.addEventListener('pointerdown', event => { if (menu && !menu.contains(event.target)) close({restore: false}); }, true);

  return {close, open: () => Boolean(menu)};
}
