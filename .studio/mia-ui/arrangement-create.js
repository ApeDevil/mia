// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, icon} from '/ui.js';
import {beatAt, clamp, snapBeat} from '/musical-edit.js';
import {timeMap} from '/musical-time.js';
import {percussionTracks, placedRhythm} from '/beat-maker-model.js';

export const CREATE_TOOLS = Object.freeze([
  Object.freeze({id: 'microphone', label: 'Voice', glyph: 'microphone', does: 'Record with the microphone'}),
  Object.freeze({id: 'keyboard', label: 'LYNXtone', glyph: 'lynx', does: 'Play and capture notes'}),
  Object.freeze({id: 'beats', label: 'Beat Maker', glyph: 'beats', does: 'Draw a rhythm in circles'}),
]);

const round = value => Math.round(value * 1000) / 1000;
const writable = detail => Boolean(detail && !detail.protected && detail.project.schema_version === 2);

export function creationTargets(project, trackId, melodyTargets) {
  const audio = (project.audio_tracks || []).find(track => track.id === trackId);
  const {tracks, instruments} = melodyTargets(project);
  const pitched = tracks.find(track => track.id === trackId && !track.reason);
  const playable = instruments.filter(instrument => !instrument.reason);
  const ownInstrument = (project.tracks || []).find(track => track.id === trackId)?.instrument;
  const instrument = playable.find(item => item.id === ownInstrument) || playable[0];
  const percussion = percussionTracks(project).find(track => track.id === trackId);
  return {
    beats: percussion ? {value: `track:${percussion.id}`, label: `Track ${percussion.name}`} : {value: '', label: 'new percussion Tracks'},
    microphone: audio ? {value: audio.id, label: `Audio Track ${audio.name}`} : {value: '', label: 'a new Audio Track'},
    keyboard: pitched ? {value: `track:${pitched.id}`, label: `Track ${pitched.name}`}
      : instrument ? {value: `instrument:${instrument.id}`, label: `a new Track playing ${instrument.name}`}
      : {value: '', label: 'a new Track', missing: 'Adding the notes needs a project Instrument; capturing works now.'},
  };
}

export function stepBeat(project, beat, direction, {bar = false} = {}) {
  if (!bar) return clamp(Math.round(beat) + direction, 0, project.beats);
  const map = timeMap(project), here = map.barOf(beat);
  if (direction > 0) return clamp(here.start + here.length, 0, project.beats);
  return clamp(here.offset > 1e-9 ? here.start : map.barOf(Math.max(0, here.start - 1e-6)).start, 0, project.beats);
}

export function createArrangementCreator({currentDetail, snap, begin, loadTargets = () => import('/melody-plan.js')}) {
  const last = new Map();
  let menu = null, offer = null, returnFocus = null, downOnLane = null;

  const beatOf = detail => clamp(last.get(detail.project.id) ?? 0, 0, detail.project.beats);
  const where = (project, beat) => `bar ${timeMap(project).label(beat)}`;
  const trackName = (project, id) => [...project.tracks || [], ...project.vocal_tracks || [], ...project.audio_tracks || []].find(track => track.id === id)?.name;
  const describe = (project, id, beat) => `Add music ${id ? `on ${trackName(project, id) || id}` : 'on a new Track'} at ${where(project, beat)}`;

  function controlMarkup(detail, trackId) {
    const p = detail.project, beat = beatOf(detail);
    return `<button type="button" class="lane-create" data-doc="studio.create" data-action="arrangement-create" data-track="${escape(trackId)}" data-beat="${beat}"
      style="--at:${100 * beat / Math.max(p.beats, 1e-9)}%" aria-label="${escape(describe(p, trackId, beat))}" title="${escape(describe(p, trackId, beat))}">${icon('add')}</button>`;
  }
  function rowMarkup(detail, empty) {
    if (!writable(detail)) return '';
    return `<div class="arrange-row lane-row create-row${empty ? ' empty-arrangement' : ''}">
      <button type="button" class="track-head create-head" data-doc="studio.create" data-action="arrangement-create" data-shortcut="track.add" data-track="" data-beat="${beatOf(detail)}" aria-label="${escape(describe(detail.project, '', beatOf(detail)))}">
        <i class="stripe" aria-hidden="true"></i>${icon('add')}<span class="name"><strong>Add</strong><small>Voice · LYNXtone · Beat Maker</small></span></button>
      <div class="track-lane create-lane" data-create-lane>${empty ? '<span class="create-hint" aria-hidden="true">Choose where the music starts</span>' : ''}${controlMarkup(detail, '')}</div></div>`;
  }

  function place(control, detail, beat) {
    const p = detail.project, value = round(clamp(beat, 0, p.beats));
    control.dataset.beat = value;
    if (control.classList.contains('lane-create')) control.style.setProperty('--at', `${100 * value / Math.max(p.beats, 1e-9)}%`);
    const text = describe(p, control.dataset.track, value);
    control.setAttribute('aria-label', text);
    control.title = text;
    return value;
  }
  function pointerBeat(lane, event, detail) {
    const p = detail.project, raw = clamp(beatAt(lane, event.clientX, p.beats), 0, p.beats);
    if (event.altKey) return raw;
    const unit = snap() === 'bar' ? 'bar' : Number(snap()) || 1;
    return clamp(snapBeat(raw, unit, p), 0, p.beats);
  }
  const creationLane = target => target?.closest?.('.track-lane')?.querySelector(':scope > .lane-create') ? target.closest('.track-lane') : null;

  document.addEventListener('pointermove', event => {
    const lane = creationLane(event.target), detail = currentDetail();
    if (!lane || !writable(detail) || event.target.closest('.music-block') || menu) return;
    place(lane.querySelector(':scope > .lane-create'), detail, pointerBeat(lane, event, detail));
  }, {passive: true});
  document.addEventListener('pointerdown', event => { downOnLane = creationLane(event.target) === event.target ? event.target : null; }, true);

  async function open(control) {
    const detail = currentDetail();
    if (!writable(detail) || !control) return;
    close({restore: false});
    const p = detail.project, beat = Number(control.dataset.beat) || 0, trackId = control.dataset.track || '';
    last.set(p.id, beat);
    const targets = creationTargets(p, trackId, (await loadTargets()).melodyTargets);
    close({restore: false});
    returnFocus = control;
    menu = document.createElement('div');
    menu.className = 'create-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', describe(p, trackId, beat));
    menu.innerHTML = `<p class="create-menu-where" aria-hidden="true">${icon('pin')}<span>${escape(where(p, beat))}${trackId ? ` · ${escape(trackName(p, trackId) || trackId)}` : ''}</span></p>
      ${CREATE_TOOLS.map(tool => `<button type="button" role="menuitem" data-create-tool="${tool.id}">${icon(tool.glyph)}
        <span><strong>${escape(tool.label)}</strong><small>${escape(tool.does)} · on ${escape(targets[tool.id].label)}</small>${targets[tool.id].missing ? `<small class="create-missing">${escape(targets[tool.id].missing)}</small>` : ''}</span><span class="menu-keycap" data-keycap="tool.${tool.id}" hidden></span></button>`).join('')}`;
    offer = {beat, targets, project: p.id};
    document.body.append(menu);
    const box = control.getBoundingClientRect(), size = menu.getBoundingClientRect();
    menu.style.left = `${clamp(box.left, 8, Math.max(8, innerWidth - size.width - 8))}px`;
    menu.style.top = `${box.bottom + size.height + 6 > innerHeight ? Math.max(8, box.top - size.height - 6) : box.bottom + 6}px`;
    menu.querySelector('[role=menuitem]').focus();
  }
  function close({restore = true} = {}) {
    if (!menu) return;
    menu.remove();
    menu = null;
    if (restore && returnFocus?.isConnected) returnFocus.focus({preventScroll: true});
  }
  async function choose(item) {
    const {beat, targets, project} = offer, tool = item.dataset.createTool;
    close({restore: false});
    if (currentDetail()?.project.id !== project) return;
    await begin({tool, beat, target: targets[tool]});
  }

  document.addEventListener('click', event => {
    if (!menu) return;
    const item = event.target.closest('[data-create-tool]');
    if (item && menu.contains(item)) { event.stopPropagation(); void choose(item); return; }
    if (!menu.contains(event.target) && !event.target.closest('[data-action=arrangement-create]')) close({restore: false});
  }, true);
  document.addEventListener('keydown', event => {
    if (!menu || !menu.contains(event.target)) return;
    const items = [...menu.querySelectorAll('[role=menuitem]')], index = items.indexOf(event.target);
    const moves = {ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1};
    if (event.key in moves) { event.preventDefault(); items[(moves[event.key] + items.length) % items.length].focus(); }
    else if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); close(); }
    else return;
    event.stopPropagation();
  }, true);

  return {
    controlMarkup: (detail, trackId) => writable(detail) ? controlMarkup(detail, trackId) : '',
    // A Clip the Beat Maker placed opens there again, with the other Parts placed with it.
    async editRhythm(clipId) {
      const detail = currentDetail();
      const placed = writable(detail) && placedRhythm(detail.project, clipId);
      if (placed) await begin({tool: 'beats', beat: placed.start, target: {value: '', label: ''}, edit: clipId});
    },
    rhythmMarkup(detail, clipId) {
      if (!writable(detail)) return '';
      const placed = placedRhythm(detail.project, clipId);
      return placed ? `<button type="button" data-doc="beats.edit" data-action="beat-edit" data-value="${escape(clipId)}">${icon('beats')}<span class="label-text">Edit in Beat Maker</span></button>` : '';
    },
    rowMarkup,
    open,
    close,
    onLaneClick(event) {
      const lane = creationLane(event.target);
      if (!lane || event.target !== lane || downOnLane !== lane || !writable(currentDetail())) return false;
      const control = lane.querySelector(':scope > .lane-create');
      place(control, currentDetail(), pointerBeat(lane, event, currentDetail()));
      void open(control);
      return true;
    },
    onKey(event) {
      const control = event.target.closest?.('.lane-create');
      const detail = currentDetail();
      if (!control || !writable(detail) || event.ctrlKey || event.metaKey || event.altKey) return false;
      const beat = Number(control.dataset.beat) || 0, p = detail.project;
      const next = {ArrowLeft: () => stepBeat(p, beat, -1, {bar: event.shiftKey}), ArrowRight: () => stepBeat(p, beat, 1, {bar: event.shiftKey}),
        Home: () => 0, End: () => p.beats}[event.key];
      if (!next) return false;
      event.preventDefault();
      last.set(p.id, place(control, detail, next()));
      return true;
    },
    get menuOpen() { return Boolean(menu); },
    get control() { return returnFocus; },
  };
}
