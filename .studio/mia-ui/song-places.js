// SPDX-License-Identifier: GPL-3.0-or-later
// The song's places on the timeline, kept in this browser per project and never written to the score: the insertion
// point (the mark where the next part belongs), a selection of the timeline, and whether Play covers the song or the
// selection and loops it. The ruler shows the mark as a flag and the selection as a band; both move by pointer and
// keys on the Snap grid. The dock's drafts start at the same insertion point.
import {escape, preference, remember} from '/ui.js';
import {timeMap} from '/musical-time.js';
import {markBeat, rangeOf, rangeText, stepBeat} from '/song-model.js';

const STORE = 'song-places';
const KEEP = 60;
const MOVE = 3;

const blank = () => ({mark: null, range: null, mode: 'song', loop: false});

// detail(): the open Studio detail or null; snap(): the Arrangement's Snap value; shown(): whether the insertion point
// is shown before it is ever set (the dock is open); onChange(project, places, change) after every change.
export function createSongPlaces({detail, snap = () => '0', shown = () => false, onChange = () => {}}) {
  let all = preference(STORE, {}) || {};
  let gesture = null;

  const of = project => ({...blank(), ...(project && all[project] || {})});
  function set(project, changes, change = Object.keys(changes).join()) {
    if (!project) return blank();
    const next = {...of(project), ...changes, at: Date.now()};
    const kept = Object.entries({...all, [project]: next}).sort(([, a], [, b]) => (b.at || 0) - (a.at || 0)).slice(0, KEEP);
    all = Object.fromEntries(kept);
    remember(STORE, all);
    onChange(project, next, change);
    paint();
    return next;
  }
  const current = () => { const d = detail(); return d ? {d, p: d.project, map: timeMap(d.project), places: of(d.project.id)} : null; };
  const mark = project => of(project).mark;
  const label = (map, beat) => `bar ${map.label(beat)}`;

  // ---- Changes --------------------------------------------------------------------------------------------------
  function setMark(project, beat) {
    const d = detail(), total = d?.project.id === project ? d.project.beats : Infinity;
    return set(project, {mark: Math.max(0, Math.min(total, Math.round(Number(beat) * 1e6) / 1e6))}, 'mark');
  }
  // The insertion point at `beat` (the playhead's), on the Snap grid or exactly.
  function markAt(beat, {exact = false} = {}) {
    const c = current();
    if (!c || !Number.isFinite(beat)) return null;
    const value = markBeat(beat, {snap: snap(), exact, map: c.map, total: c.p.beats});
    setMark(c.p.id, value);
    return value;
  }
  function setRange(project, range, extra = {}) { return set(project, {range, ...extra}, 'range'); }
  function setMode(project, mode) { return set(project, {mode}, 'mode'); }
  function setLoop(project, loop) { return set(project, {loop: Boolean(loop)}, 'loop'); }

  // ---- Ruler and lane markup (composition.js asks while painting the arrangement) ------------------------------
  function rulerMarkup(d, percent) {
    const {mark: at, range} = of(d.project.id), map = timeMap(d.project), p = d.project;
    const flag = at == null ? '' : `<i id="song-mark-flag" class="song-mark-flag" role="slider" tabindex="0" aria-label="Insertion point"
      aria-valuemin="0" aria-valuemax="${p.beats}" aria-valuenow="${at}" aria-valuetext="${label(map, at)}"
      title="Insertion point · ${label(map, at)}: drag or use the arrow keys to move it (Shift: a bar)" style="left:${percent(Math.min(at, p.beats))}%"></i>`;
    const band = !range ? '' : `<i id="song-range-band" class="song-range-band" aria-hidden="true" style="left:${percent(range.start)}%;width:${percent(range.end - range.start)}%"></i>
      ${['start', 'end'].map(edge => `<i class="song-range-edge" data-range-edge="${edge}" role="slider" tabindex="0" aria-label="Selection ${edge}"
        aria-valuemin="0" aria-valuemax="${p.beats}" aria-valuenow="${range[edge]}" aria-valuetext="${label(map, range[edge])}"
        title="Selection ${edge} · ${escape(rangeText(map, range))}: drag or use the arrow keys (Shift: a bar)" style="left:${percent(range[edge])}%"></i>`).join('')}`;
    return band + flag;
  }
  function layerMarkup(d, percent) {
    const {mark: at, range, mode, loop} = of(d.project.id), p = d.project;
    const tint = range ? `<i id="song-range-tint" class="song-range-tint${mode === 'selection' ? ' active' : ''}${loop && mode === 'selection' ? ' looping' : ''}"
      style="left:${percent(range.start)}%;width:${percent(range.end - range.start)}%"></i>` : '';
    const line = at == null && !shown() ? '' : `<i id="insertion-marker" style="left:${percent(Math.min(at ?? 0, p.beats))}%"></i>`;
    return `<div class="insertion-layer" aria-hidden="true">${tint}${line}</div>`;
  }
  // Moves what is painted to the stored places, without repainting the arrangement.
  function paint() {
    const c = current(), ruler = document.getElementById('arrangement-ruler');
    if (!c || !ruler) return;
    const {mark: at, range, mode, loop} = c.places, total = Math.max(c.p.beats, 1e-9), pct = beat => `${100 * Math.min(beat, total) / total}%`;
    const flag = document.getElementById('song-mark-flag'), line = document.getElementById('insertion-marker');
    const band = document.getElementById('song-range-band'), tint = document.getElementById('song-range-tint');
    const needsMarkup = (at != null) !== Boolean(flag) || Boolean(range) !== Boolean(band) || (at != null && !line) || (range && !tint);
    if (needsMarkup) {
      for (const node of ruler.querySelectorAll('.song-mark-flag,.song-range-band,.song-range-edge')) node.remove();
      ruler.insertAdjacentHTML('beforeend', rulerMarkup(c.d, beat => 100 * Math.min(beat, total) / total));
      const layer = ruler.closest('.arrangement-grid')?.querySelector(':scope > .insertion-layer');
      const next = layerMarkup(c.d, beat => 100 * Math.min(beat, total) / total);
      if (layer) layer.outerHTML = next; else ruler.closest('.arrangement-grid')?.insertAdjacentHTML('beforeend', next);
      return;
    }
    if (flag) {
      flag.style.left = pct(at);
      flag.setAttribute('aria-valuenow', String(at));
      flag.setAttribute('aria-valuetext', label(c.map, at));
      flag.title = `Insertion point · ${label(c.map, at)}: drag or use the arrow keys to move it (Shift: a bar)`;
    }
    if (line) line.style.left = pct(at ?? 0);
    if (range) {
      band.style.left = tint.style.left = pct(range.start);
      band.style.width = tint.style.width = `${100 * (range.end - range.start) / total}%`;
      tint.classList.toggle('active', mode === 'selection');
      tint.classList.toggle('looping', mode === 'selection' && loop);
      for (const edge of ruler.querySelectorAll('.song-range-edge')) {
        const value = range[edge.dataset.rangeEdge];
        edge.style.left = pct(value);
        edge.setAttribute('aria-valuenow', String(value));
        edge.setAttribute('aria-valuetext', label(c.map, value));
      }
    }
  }

  // ---- Gestures ---------------------------------------------------------------------------------------------------
  const beatAt = (event, ruler, p) => {
    const box = ruler.getBoundingClientRect();
    return Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * p.beats;
  };
  const grid = (beat, c, exact) => markBeat(beat, {snap: snap(), exact, map: c.map, total: c.p.beats});
  // The ruler's own pointer gestures: dragging the flag or a selection edge, and Shift-dragging a new selection.
  // Returns true when the press belongs here (the playhead leaves it alone).
  function pointerDown(event) {
    const ruler = event.target.closest?.('#arrangement-ruler'), c = current();
    if (!ruler || !c || event.button !== 0) return false;
    const flag = event.target.closest('.song-mark-flag'), edge = event.target.closest('.song-range-edge');
    if (!flag && !edge && !event.shiftKey) return false;
    event.preventDefault();
    const range = c.places.range;
    gesture = {pointer: event.pointerId, ruler, x: event.clientX, moved: false, project: c.p.id,
      kind: flag ? 'mark' : edge ? 'edge' : 'select', edge: edge?.dataset.rangeEdge,
      anchor: edge ? range[edge.dataset.rangeEdge === 'start' ? 'end' : 'start'] : grid(beatAt(event, ruler, c.p), c, event.altKey)};
    ruler.setPointerCapture?.(event.pointerId);
    (flag || edge)?.focus({preventScroll: true});
    return true;
  }
  function pointerMove(event) {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    if (!gesture.moved && Math.abs(event.clientX - gesture.x) < MOVE) return;
    gesture.moved = true;
    const c = current();
    if (!c || c.p.id !== gesture.project) return;
    const beat = grid(beatAt(event, gesture.ruler, c.p), c, event.altKey);
    if (gesture.kind === 'mark') setMark(c.p.id, beat);
    else {
      const next = rangeOf(gesture.anchor, beat, c.p.beats);
      if (next) setRange(c.p.id, next);
    }
  }
  function pointerUp(event) {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    const done = gesture;
    gesture = null;
    try { done.ruler.releasePointerCapture?.(done.pointer); } catch { /* already released */ }
  }
  document.addEventListener('pointermove', pointerMove);
  document.addEventListener('pointerup', pointerUp);
  document.addEventListener('pointercancel', pointerUp);

  // Arrow keys on the flag or an edge: one Snap step (a beat with Snap off); Shift: a bar.
  function keyDown(event) {
    const flag = event.target.closest?.('.song-mark-flag'), edge = event.target.closest?.('.song-range-edge');
    if ((!flag && !edge) || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || event.ctrlKey || event.metaKey || event.altKey) return false;
    const c = current();
    if (!c) return false;
    event.preventDefault();
    event.stopPropagation();
    const from = flag ? c.places.mark : c.places.range[edge.dataset.rangeEdge];
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? c.p.beats
      : Math.min(c.p.beats, stepBeat(from, event.key === 'ArrowLeft' ? -1 : 1, {snap: snap(), bar: event.shiftKey, map: c.map}));
    if (flag) setMark(c.p.id, next);
    else {
      const other = c.places.range[edge.dataset.rangeEdge === 'start' ? 'end' : 'start'];
      const range = rangeOf(next, other, c.p.beats);
      if (range && (edge.dataset.rangeEdge === 'start' ? next < other : next > other)) setRange(c.p.id, range);
    }
    return true;
  }
  document.addEventListener('keydown', keyDown, true);

  return {of, set, mark, setMark, markAt, setRange, setMode, setLoop, rulerMarkup, layerMarkup, paint, pointerDown,
    gesture: () => gesture && {kind: gesture.kind, edge: gesture.edge ?? null}};
}
