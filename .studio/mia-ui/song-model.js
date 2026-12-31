// SPDX-License-Identifier: GPL-3.0-or-later
// The song as the live transport plays it: which Events of the open revision sound when, and what the
// transport can say about it. Pure and import-free, so tests/browser/verify-song-model.mjs runs it in Node.

export const SONG_LIMITS = Object.freeze({lookahead: 0.25, interval: 0.04, lead: 0.025, events: 20000, instruments: 16});

// The placed Events of a v2 composition, per Track in arrangement order. Each Event is {id, clip, event, kind, beat,
// duration, key, velocity} in quarter-note beats of the arrangement; a Clip plays its Pattern revision's source window.
export function songOf(project) {
  const v2 = project?.schema_version === 2;
  const tracks = [];
  const patterns = new Map((project?.patterns || []).map(item => [`${item.id}:${item.revision}`, item]));
  for (const track of v2 ? project.tracks || [] : []) {
    const events = [];
    for (const clip of (project.clips || []).filter(item => item.track === track.id)) {
      const pattern = patterns.get(`${clip.pattern}:${clip.pattern_revision}`);
      if (!pattern) continue;
      const from = clip.source_start || 0, to = from + clip.duration;
      for (const event of pattern.events) {
        if (event.beat < from - 1e-9 || event.beat >= to - 1e-9) continue;
        events.push({id: `${clip.id}:${event.id}`, clip: clip.id, event: event.id, kind: event.kind, beat: clip.start + event.beat - from,
          duration: event.duration, key: event.key, velocity: event.velocity});
      }
    }
    events.sort((a, b) => a.beat - b.beat || a.key - b.key);
    tracks.push({id: track.id, name: track.name || track.id, instrument: track.instrument || null, events});
  }
  const recorded = (v2 ? project.audio_tracks || [] : [])
    .map(track => ({id: track.id, name: track.name || track.id, clips: (project.audio_clips || []).filter(clip => clip.track === track.id)}))
    .filter(track => track.clips.length);
  const vocal = v2 ? (project.vocal_tracks || []).filter(track => (track.phrases || []).length).length : 0;
  const events = tracks.reduce((n, track) => n + track.events.length, 0);
  return {beats: project?.beats || 0, v2, tracks, recorded, vocal, events, empty: events === 0 && !recorded.length};
}

// The Events in seconds through the Tempo Map (`seconds(beat)`), ordered by onset, of the Tracks in `playable`.
export function timeline(song, seconds, playable = null) {
  const out = [];
  for (const track of song.tracks) {
    if (playable && !playable.has(track.id)) continue;
    for (const event of track.events) {
      const at = seconds(event.beat);
      out.push({...event, track: track.id, at, end: seconds(event.beat + event.duration)});
    }
  }
  return out.sort((a, b) => a.at - b.at || a.key - b.key);
}

// Every Audio Clip of the Tracks in `playable` in song seconds, on the frames the render places it (AudioClip.placement
// in tools/audio_tracks.py): unstretched from `at` to `end`, repeating `length` seconds of the recording from `offset`,
// with its fades in seconds and its gain as an amplitude.
export function recordingPlacements(song, map, sampleRate, playable = null) {
  const out = [];
  for (const track of song.recorded) {
    if (playable && !playable.has(track.id)) continue;
    for (const clip of track.clips) {
      const region = clip.source_end - clip.source_start, repeats = clip.repeats ?? 1;
      const starts = clip.anchor === 'time' ? clip.start_seconds : map.seconds(clip.start);
      const at = Math.floor(starts * sampleRate + 0.5) / sampleRate;
      out.push({clip: clip.id, track: track.id, asset: clip.asset, sha256: clip.sha256, at,
        end: at + Math.ceil(region * repeats * sampleRate / clip.source_rate) / sampleRate,
        offset: clip.source_start / clip.source_rate, length: region / clip.source_rate, repeats,
        amplitude: 10 ** ((clip.gain_db ?? 0) / 20), fadeIn: (clip.fade_in ?? 0) / sampleRate, fadeOut: (clip.fade_out ?? 0) / sampleRate});
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// The placements that sound somewhere in [from, until), also those that began before `from`.
export const soundingBetween = (placements, from, until) => placements.filter(item => item.at < until - 1e-9 && item.end > from + 1e-9);

// The first index whose onset is at or after `seconds` (events ordered by onset).
export function indexAt(events, seconds) {
  let low = 0, high = events.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (events[middle].at < seconds - 1e-9) low = middle + 1; else high = middle;
  }
  return low;
}

// The Events whose onset lies in [from, until): each onset is scheduled exactly once across consecutive windows.
export function dueBetween(events, from, until) {
  const out = [];
  for (let i = indexAt(events, from); i < events.length && events[i].at < until - 1e-9; i++) out.push(events[i]);
  return out;
}

// What the transport can say about playing this revision live. sounds: Map track id (of Events or recordings) → {state: 'ready' | 'preparing'
// | 'unavailable', reason}. Returns {state, text, playable, silent, preparing}: state is 'empty' (nothing placed),
// 'legacy' (not a v2 composition), 'preparing', 'ready', 'partial' (some Tracks or material sound only in a render)
// or 'unsupported' (nothing here plays live).
export function songState(song, sounds = new Map()) {
  if (!song.v2) return {state: 'legacy', text: 'This older composition plays from its render.', playable: new Set(), silent: [], preparing: 0};
  const withEvents = song.tracks.filter(track => track.events.length);
  const playable = new Set(), silent = [];
  let preparing = 0;
  for (const track of withEvents) {
    const sound = sounds.get(track.id);
    if (!track.instrument) silent.push({track: track.id, name: track.name, reason: 'it has no Instrument'});
    else if (sound?.state === 'ready') playable.add(track.id);
    else if (sound?.state === 'unavailable') silent.push({track: track.id, name: track.name, reason: sound.reason || 'its Instrument cannot be played live'});
    else preparing++;
  }
  const instruments = preparing;
  for (const track of song.recorded) {
    const sound = sounds.get(track.id);
    if (sound?.state === 'ready') playable.add(track.id);
    else if (sound?.state === 'unavailable') silent.push({track: track.id, name: track.name, reason: sound.reason || 'its recording cannot be opened'});
    else preparing++;
  }
  const material = withEvents.length + song.recorded.length;
  const renderOnly = song.vocal ? `${song.vocal} vocal Track${song.vocal === 1 ? ' plays' : 's play'} only in a render` : '';
  if (!material) {
    if (renderOnly) return {state: 'unsupported', text: `Nothing here plays live: ${renderOnly}.`, playable, silent, preparing};
    return {state: 'empty', text: 'The song is empty: add a Track to hear it.', playable, silent, preparing};
  }
  const waiting = [instruments ? `${instruments} Instrument${instruments === 1 ? '' : 's'}` : '', preparing > instruments ? 'the recordings' : ''].filter(Boolean).join(' and ');
  if (preparing) return {state: 'preparing', text: `Preparing ${waiting} for live playback…`, playable, silent, preparing};
  const missing = silent.map(item => `${item.name} (${item.reason})`);
  if (!playable.size) return {state: 'unsupported', text: `Nothing here plays live: ${[...missing, renderOnly].filter(Boolean).join('; ')}. Render to hear the song.`, playable, silent, preparing};
  if (missing.length || renderOnly) {
    const parts = [missing.length ? `silent live: ${missing.join('; ')}` : '', renderOnly].filter(Boolean);
    return {state: 'partial', text: `Live, ${playable.size} of ${material} Track${material === 1 ? '' : 's'}; ${parts.join('; ')}. Render to hear everything.`, playable, silent, preparing};
  }
  return {state: 'ready', text: 'Live from this revision, no render needed; effects and mastering play in Monitor.', playable, silent, preparing};
}

// The musical position for the transport readout: {beat, bar, within, clock, tempo, meter}. `map` is musical-time.js timeMap.
export function positionOf(map, seconds) {
  const beat = Math.max(0, map.beats(Math.max(0, seconds)));
  const label = map.label(beat), dot = label.indexOf('.');
  return {beat, bar: Number(label.slice(0, dot)), within: label.slice(dot + 1).split('+')[0], clock: clockOf(seconds), tempo: map.tempoAt(beat), meter: map.meterText(beat)};
}

export function clockOf(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(value / 60), rest = value - minutes * 60;
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
}

// Tempo shown at the playhead: whole numbers without decimals, ramps to one decimal.
export const tempoText = bpm => `${Math.round(bpm * 10) / 10} BPM`;

// Which source the transport bar names. context: the transport's loaded source ({kind, ...}) or null.
export function sourceOf(context, {project, live}) {
  if (!context) return {id: 'idle', label: live ? 'Song · live' : 'Nothing queued', tone: ''};
  if (context.kind === 'Song') return {id: 'song', label: `Song · live · R${context.revision}`, tone: 'good'};
  if (context.kind === 'Arrangement' || context.kind === 'Stem monitor')
    return {id: 'monitor', label: `Monitor · rendered R${context.revision}${context.project === project ? '' : ' · another project'}`, tone: ''};
  if (context.name === 'Beat Maker loop') return {id: 'beats', label: 'Beat Maker preview · not the song', tone: 'warning'};
  return {id: 'audition', label: `${context.kind} · not the song`, tone: 'warning'};
}

// ---- Marks, ranges and looping (Live Transport 3) ------------------------------------------------------------------

// Where a mark lands, in beats: on the Snap grid ("bar" through the Meter Map, else a unit in quarter notes), on the
// nearest beat with Snap off, or exactly where it was asked with `exact`. `map` is musical-time.js timeMap.
export function markBeat(beat, {snap = '0', exact = false, map = null, total = Infinity} = {}) {
  const value = Math.max(0, Math.min(total, Number(beat) || 0));
  if (exact) return Math.round(value * 1e6) / 1e6;
  const grid = snap === 'bar' && map ? map.nearestBar(value) : (unit => Math.round(value / unit) * unit)(Number(snap) || 1);
  return Math.max(0, Math.min(total, Math.round(grid * 1e6) / 1e6));
}

// One grid step from `beat` for arrow keys: the Snap unit (a bar for "bar", a beat with Snap off), or a bar with `bar`.
export function stepBeat(beat, direction, {snap = '0', bar = false, map}) {
  const here = map.barOf(Math.max(0, beat));
  if (bar || snap === 'bar') {
    if (direction < 0) return here.offset > 1e-9 ? here.start : map.barOf(Math.max(0, here.start - 1e-6)).start;
    return here.start + here.length;
  }
  const unit = Number(snap) || 1;
  const next = direction < 0 ? Math.ceil(beat / unit - 1e-9) - 1 : Math.floor(beat / unit + 1e-9) + 1;
  return Math.max(0, Math.round(next * unit * 1e6) / 1e6);
}

// A selection of the timeline in beats, ordered and inside the song, or null when it is empty.
export function rangeOf(start, end, total) {
  const a = Math.max(0, Math.min(total, Math.min(Number(start), Number(end)))), b = Math.max(0, Math.min(total, Math.max(Number(start), Number(end))));
  return Number.isFinite(a) && Number.isFinite(b) && b - a > 1e-6 ? {start: a, end: b} : null;
}

// The bars `count` long from the bar holding `beat`, inside the song.
export function barsFrom(map, beat, count, total) {
  const start = map.barOf(Math.max(0, Math.min(beat, Math.max(0, total - 1e-6)))).start;
  let end = start;
  for (let i = 0; i < count && end < total - 1e-9; i++) end = map.barOf(end).start + map.barOf(end).length;
  return rangeOf(start, end, total);
}

// Bars `first` through `last` (numbers as the ruler shows them), inside the song, or null.
export function barSpan(map, first, last, total) {
  const lines = map.barLines(0, Math.max(0, total - 1e-6)).map(start => map.barOf(start));
  const from = lines.find(bar => bar.bar === Math.min(first, last)), to = lines.find(bar => bar.bar === Math.max(first, last));
  return from && to ? rangeOf(from.start, to.start + to.length, total) : null;
}

// "bars 5–8": the bars a range covers, its end exclusive.
export function rangeText(map, range) {
  if (!range) return '';
  const first = map.barOf(range.start).bar, last = map.barOf(Math.max(range.start, range.end - 1e-6)).bar;
  return first === last ? `bar ${first}` : `bars ${first}–${last}`;
}

// What Play covers: the whole song, or the selection, in seconds; Loop repeats it.
export function playRange(map, total, {mode = 'song', range = null, loop = false} = {}) {
  const chosen = mode === 'selection' && range ? range : {start: 0, end: total};
  return {from: map.seconds(chosen.start), to: map.seconds(chosen.end), loop: Boolean(loop), mode: chosen === range ? 'selection' : 'song'};
}

// Where playback starts: at the position, unless it is at or past the end of what Play covers, then at its start.
// A position before a selection plays into it.
export const startIn = (seconds, plan) => seconds < plan.to - 1e-6 ? Math.max(0, seconds) : plan.from;

// Playback unrolled: elapsed seconds since Play map to song seconds. The first leg runs from `start` to the end of the
// range; each further leg, when looping, repeats the range. Every leg's shift (elapsed minus song seconds) is computed
// from its index, never accumulated, so repetitions do not drift.
export function legShift(plan, start, leg) {
  return leg === 0 ? -start : plan.to - start + (leg - 1) * (plan.to - plan.from) - plan.from;
}
export function legAt(plan, start, elapsed) {
  const first = plan.to - start, length = plan.to - plan.from;
  if (elapsed < first || !plan.loop || !(length > 0)) return 0;
  return 1 + Math.floor((elapsed - first) / length + 1e-12);
}
export function songSeconds(plan, start, elapsed) {
  const e = Math.max(0, elapsed);
  if (!plan.loop && e >= plan.to - start) return plan.to;
  return e - legShift(plan, start, legAt(plan, start, e));
}
// When playback ends in elapsed seconds: never while looping.
export const playEnd = (plan, start) => plan.loop && plan.to - plan.from > 0 ? Infinity : plan.to - start;

// The song windows [from, until) that elapsed seconds [e1, e2) cover, each with its leg's shift. Consecutive calls with
// adjoining windows schedule every onset exactly once per leg; an onset at the range end belongs to what follows it.
export function windowsBetween(plan, start, e1, e2) {
  const out = [], end = Math.min(e2, playEnd(plan, start));
  let e = Math.max(0, e1);
  for (let guard = 0; e < end - 1e-12 && guard < 10000; guard++) {
    const leg = legAt(plan, start, e), shift = legShift(plan, start, leg);
    const legEnd = leg === 0 ? plan.to - start : plan.to + shift;
    const until = Math.min(end, legEnd);
    out.push({from: e - shift, until: until - shift, shift, leg});
    if (until <= e) break;
    e = until;
  }
  return out;
}
