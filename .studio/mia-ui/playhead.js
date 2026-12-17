// SPDX-License-Identifier: GPL-3.0-or-later
// The Arrangement playhead (Mia 0.15): one visible representation of the transport position, seeking from the
// ruler, varispeed scrubbing by dragging, and optional Follow Playhead scrolling. The transport stays the only
// clock; this module converts its audible seconds to beats through the open composition's Tempo Map, and only
// when the audible render's timing is verified to match (see the `playback_timing` Core operation).
import {$, preference, remember} from '/ui.js';
import {timeMap} from '/musical-time.js';

const ARRANGED = ['Arrangement', 'Stem monitor', 'Song'];
const MOVE = 3;            // pixels before a press on the ruler becomes a scrub instead of a click
const MARGIN = .08;        // fraction of the visible timeline kept ahead of the playhead when following

// claim(event): true when another ruler gesture owns the press (the insertion point's flag, a selection edge, Shift-drag).
export function createPlayhead({transport, op, notice, detail, cue, cueable = () => false, live = () => false, claim = () => false, onTiming = () => {}}) {
  const timing = new Map();          // `${project}|${source}|${revision}` -> playback_timing result, or 'pending'
  let followOn = preference('follow-playhead', true), suspended = false, wasActive = false, lastContext = null;
  let gesture = null, shown = '';

  // ---- Alignment of the audible source with the open arrangement.
  function alignment(context, current) {
    if (!current) return {status: 'closed'};
    if (!context) return {status: live() ? 'cue-song' : current.current_candidate ? 'cue' : cueable() ? 'cue-outdated' : 'none'};
    if (!ARRANGED.includes(context.kind)) return {status: 'audition'};
    if (context.project !== current.project.id) return {status: 'other'};
    if (!context.source) return {status: 'unverified', reason: 'This audio does not name the composition it was rendered from.'};
    if (context.source === current.revision) return {status: 'exact', revision: current.project.revision, live: context.kind === 'Song'};
    const key = `${context.project}|${context.source}|${current.revision}`;
    const known = timing.get(key);
    if (known === 'pending') return {status: 'pending'};
    if (known) return known;
    timing.set(key, 'pending');
    op('playback_timing', {project_id: context.project, source: context.source})
      .then(result => timing.set(key, result))
      .catch(error => timing.set(key, {status: 'unverified', reason: error.message}))
      .finally(() => { transport.refresh(); onTiming(); });
    return {status: 'pending'};
  }
  const aligned = value => value.status === 'exact' || value.status === 'compatible';

  const STATUS = {
    exact: value => [value.live ? 'Live · this revision' : 'Current render', 'good'],
    compatible: value => [`Outdated r${value.revision} · same timing`, 'warning'],
    differs: value => [`Render r${value.revision} has different timing`, 'warning'],
    unverified: () => ['Render timing unverified · playhead hidden', 'warning'],
    pending: () => ['Checking render timing…', ''],
    'cue-song': () => ['Press Play or click the ruler to hear the song', ''],
    cue: () => ['Click the ruler to cue the current render', ''],
    'cue-outdated': () => ['No current render · click the ruler to cue the newest one', 'warning'],
    none: () => ['No current render to follow', ''],
    audition: () => ['Audition playing · not on the arrangement', ''],
    other: () => ['Another project is playing', ''],
  };
  function status(value, tail) {
    const node = $('playhead-status');
    if (!node) return;
    const [text, tone] = tail && aligned(value) ? ['In the render tail, after the last beat', ''] : (STATUS[value.status]?.(value) || ['', '']);
    const key = text + tone + (value.reason || '');
    if (key === shown && node.textContent) return;
    shown = key;
    node.textContent = text;
    node.className = `badge playhead-status ${tone}`.trim();
    node.title = value.reason || text;
    node.toggleAttribute('data-quiet', tone !== 'warning');
    node.hidden = !text;
  }

  // ---- Per-frame update, called by the transport's draw loop (and once after every Studio redraw).
  function follow(context, seconds) {
    const line = $('arrangement-playhead'), handle = $('playhead-handle'), current = detail();
    if (context !== lastContext) { lastContext = context; suspended = false; }
    if (!line || !current) return;
    const value = alignment(context, current), p = current.project;
    const beats = aligned(value) ? timeMap(p).beats(seconds) : NaN;
    const visible = Number.isFinite(beats) && beats <= p.beats + 1e-9;
    status(value, aligned(value) && !visible);
    line.hidden = !visible;
    if (handle) handle.hidden = !visible;
    const ruler = $('arrangement-ruler');
    ruler?.classList.toggle('seekable', aligned(value) || value.status.startsWith('cue'));
    const hint = aligned(value) ? 'Click to seek; drag to scrub the audio' :
      value.status === 'cue-song' ? 'Click to place the song here' : value.status.startsWith('cue') ? 'Click to cue a render here' : STATUS[value.status]?.(value)?.[0] || 'Seek';
    if (ruler && ruler.title !== hint) ruler.title = hint;
    if (!visible) return;
    const at = (100 * beats / p.beats) + '%';
    line.style.left = at;
    if (handle) {
      handle.style.left = at;
      handle.setAttribute('aria-valuenow', beats.toFixed(2));
      handle.setAttribute('aria-valuetext', `${clock(seconds)} · beat ${beats.toFixed(1)}`);
    }
    line.classList.toggle('outdated', value.status === 'compatible');
    handle?.classList.toggle('outdated', value.status === 'compatible');
    const playing = transport.active();
    if (playing && !wasActive) suspended = false;      // pressing Play follows again after a manual scroll
    wasActive = playing;
    if (followOn && !suspended && (playing || transport.scrubbing())) reveal(beats, p.beats, !playing);
  }

  // Page-turn the viewport when the playhead leaves it; while scrubbing keep it just inside the edge.
  function reveal(beats, total, nudge) {
    const scroll = $('arrangement-scroll'), ruler = $('arrangement-ruler');
    if (!scroll || !ruler) return;
    const head = ruler.getBoundingClientRect().left - scroll.getBoundingClientRect().left + scroll.scrollLeft;
    const x = head + ruler.clientWidth * beats / total, width = scroll.clientWidth - head;
    const left = scroll.scrollLeft + head, right = scroll.scrollLeft + scroll.clientWidth;
    if (width <= 0 || (x >= left && x <= right - width * MARGIN)) return;
    const target = nudge ? (x > right - width * MARGIN ? x - scroll.clientWidth + width * MARGIN : x - head - width * MARGIN)
      : x - head - width * MARGIN;
    scroll.scrollLeft = Math.max(0, target);
  }

  // ---- Pointer gestures on the ruler and its handle. Clip and Event editing never starts here.
  const secondsAt = (event, ruler, p) => {
    const box = ruler.getBoundingClientRect();
    const beat = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * p.beats;
    return timeMap(p).seconds(beat);
  };
  function finish(commit) {
    const current = gesture;
    if (!current) return;
    gesture = null;
    try { current.ruler.releasePointerCapture?.(current.pointer); } catch { /* already released */ }
    if (current.scrubbing) transport.endScrub(commit);
    suspended = false;
  }
  document.addEventListener('pointerdown', event => {
    const ruler = event.target.closest('#arrangement-ruler'), current = detail();
    if (!ruler || !current || event.button !== 0 || claim(event)) return;
    const value = alignment(transport.context(), current);
    const seconds = secondsAt(event, ruler, current.project);
    event.preventDefault();
    if (!aligned(value)) {
      if (['cue-song', 'cue', 'cue-outdated', 'none'].includes(value.status)) {
        if (!cue(seconds)) notice('Render the project to seek in the arrangement. The transport still plays other audio.');
      } else if (value.status !== 'pending') notice(value.reason || STATUS[value.status]?.(value)?.[0] || 'This audio cannot be placed on the arrangement.');
      return;
    }
    finish(false);
    gesture = {pointer: event.pointerId, x: event.clientX, ruler, scrubbing: false, project: current.project, seconds};
    ruler.setPointerCapture?.(event.pointerId);
  });
  document.addEventListener('pointermove', event => {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    if (!gesture.scrubbing) {
      if (Math.abs(event.clientX - gesture.x) < MOVE) return;
      gesture.scrubbing = transport.beginScrub();
      if (!gesture.scrubbing) return;
    }
    transport.scrubTo(secondsAt(event, gesture.ruler, gesture.project));
  });
  document.addEventListener('pointerup', event => {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    if (!gesture.scrubbing) transport.jump(secondsAt(event, gesture.ruler, gesture.project));
    finish(true);
  });
  // Lost pointers, Escape, leaving the page or the view: stop the sound and return to where the gesture began.
  document.addEventListener('pointercancel', event => { if (gesture?.pointer === event.pointerId) finish(false); });
  document.addEventListener('lostpointercapture', event => { if (gesture?.pointer === event.pointerId) finish(false); }, true);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && gesture) { finish(false); event.preventDefault(); return; }
    const handle = event.target.closest?.('#playhead-handle'), current = detail();
    if (!handle || !current || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const map = timeMap(current.project), beat = map.beats(transport.time());
    const step = event.shiftKey ? 4 : 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? current.project.beats :
      Math.max(0, Math.min(current.project.beats, beat + (event.key === 'ArrowLeft' ? -step : step)));
    transport.jump(map.seconds(next));
  });
  window.addEventListener('blur', () => { finish(false); transport.cancelScrub(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { finish(false); transport.cancelScrub(); } });

  // Manual scrolling of the arrangement suspends following until the next seek, scrub or Play.
  const manual = event => { if (event.target.closest?.('#arrangement-scroll')) suspended = true; };
  document.addEventListener('wheel', manual, {passive: true, capture: true});
  document.addEventListener('touchmove', manual, {passive: true, capture: true});
  document.addEventListener('pointerdown', event => { if (event.target.id === 'arrangement-scroll') suspended = true; }, true);
  document.addEventListener('keydown', event => {
    if (['PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight'].includes(event.key) && event.target.id === 'arrangement-scroll') suspended = true;
  }, true);

  function toggleFollow() {
    followOn = !followOn;
    remember('follow-playhead', followOn);
    suspended = false;
    const button = $('follow-playhead');
    if (button) button.setAttribute('aria-pressed', String(followOn));
    transport.refresh();
  }
  const markup = {
    handle: beats => `<i id="playhead-handle" class="playhead-handle" role="slider" tabindex="0" hidden aria-label="Playhead"
      aria-valuemin="0" aria-valuemax="${Number(beats) || 0}" aria-valuenow="0"></i>`,
    tools: () => `<button type="button" class="follow-toggle" id="follow-playhead" data-action="follow-playhead"
      aria-pressed="${followOn}" title="Follow playhead: scroll the arrangement with playback">Follow</button>
      <span id="playhead-status" class="badge playhead-status" role="status" hidden></span>`,
  };
  return {follow, toggleFollow, markup, alignment: () => alignment(transport.context(), detail()),
    timing(current, source) { return alignment({kind: 'Arrangement', project: current.project.id, source}, current); },
    beat(current) {
      const value = alignment(transport.context(), current);
      return aligned(value) ? timeMap(current.project).beats(transport.time()) : undefined;
    },
    following: () => followOn && !suspended, cancel: () => { finish(false); transport.cancelScrub(); }};
}

const clock = seconds => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;
