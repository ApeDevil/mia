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
  const audio = v2 ? (project.audio_clips || []).length : 0;
  const vocal = v2 ? (project.vocal_tracks || []).filter(track => (track.phrases || []).length).length : 0;
  const events = tracks.reduce((n, track) => n + track.events.length, 0);
  return {beats: project?.beats || 0, v2, tracks, audio, vocal, events, empty: events === 0};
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

// What the transport can say about playing this revision live. sounds: Map track id → {state: 'ready' | 'preparing'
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
  const extra = [song.audio ? `${song.audio} Audio Clip${song.audio === 1 ? '' : 's'}` : '', song.vocal ? `${song.vocal} vocal Track${song.vocal === 1 ? '' : 's'}` : '']
    .filter(Boolean);
  const renderOnly = extra.length ? `${extra.join(' and ')} play only in a render` : '';
  if (!withEvents.length) {
    if (extra.length) return {state: 'unsupported', text: `Nothing here plays live: ${renderOnly}.`, playable, silent, preparing};
    return {state: 'empty', text: 'The song is empty: add a Track to hear it.', playable, silent, preparing};
  }
  if (preparing) return {state: 'preparing', text: `Preparing ${preparing} Instrument${preparing === 1 ? '' : 's'} for live playback…`, playable, silent, preparing};
  const missing = silent.map(item => `${item.name} (${item.reason})`);
  if (!playable.size) return {state: 'unsupported', text: `Nothing here plays live: ${[...missing, renderOnly].filter(Boolean).join('; ')}. Render to hear the song.`, playable, silent, preparing};
  if (missing.length || renderOnly) {
    const parts = [missing.length ? `silent live: ${missing.join('; ')}` : '', renderOnly].filter(Boolean);
    return {state: 'partial', text: `Live, ${playable.size} of ${withEvents.length} Track${withEvents.length === 1 ? '' : 's'}; ${parts.join('; ')}. Render to hear everything.`, playable, silent, preparing};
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
