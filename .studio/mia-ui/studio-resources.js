// SPDX-License-Identifier: GPL-3.0-or-later
import {audioReach, timeMap} from './musical-time.js';

export const RESOURCE_SECTIONS = Object.freeze([
  Object.freeze({kind: 'instrument', label: 'Instruments', glyph: 'instrument', destination: 'an instrumental Track'}),
  Object.freeze({kind: 'sample', label: 'Samples', glyph: 'sample', destination: 'an Audio Track'}),
  Object.freeze({kind: 'pattern', label: 'Patterns', glyph: 'pattern', destination: 'an instrumental Track'}),
]);

export const SHARED_RESOURCES = Object.freeze([
  Object.freeze({kind: 'sound-object', label: 'Sounds', glyph: 'waves'}),
  Object.freeze({kind: 'instrument', label: 'Instruments', glyph: 'instrument'}),
  Object.freeze({kind: 'sample', label: 'Samples', glyph: 'sample'}),
  Object.freeze({kind: 'voice', label: 'Voices', glyph: 'sung'}),
]);

const ENGINES = Object.freeze({graph: 'Graph Instrument', sfizz: 'Sample instrument', faust: 'Faust Instrument', surge: 'Surge Instrument'});
const exact = value => Math.round(value * 1e6) / 1e6;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function latestPatterns(project) {
  const latest = new Map();
  for (const pattern of project.patterns || [])
    if (!latest.has(pattern.id) || latest.get(pattern.id).revision < pattern.revision) latest.set(pattern.id, pattern);
  return [...latest.values()];
}

function instrumentName(project, instrument) {
  if (instrument.name) return instrument.name;
  const players = (project.tracks || []).filter(track => track.instrument === instrument.id).map(track => track.name).filter(Boolean);
  return players.length ? `${players.join(', ')} Instrument` : `${ENGINES[instrument.engine] || 'Instrument'} ${instrument.id.slice(0, 6)}`;
}

export function resourceItems(project, samples = []) {
  const tracks = project.tracks || [];
  const instruments = (project.instruments || []).map(instrument => {
    const users = tracks.filter(track => track.instrument === instrument.id).length;
    return {kind: 'instrument', id: instrument.id, name: instrumentName(project, instrument),
      facts: `${ENGINES[instrument.engine] || instrument.engine} · ${users ? `on ${plural(users, 'Track')}` : 'on no Track'}`};
  });
  const audio = samples.filter(row => row.sha256 && row.sample_rate && row.frames).map(row => ({
    kind: 'sample', id: row.id, name: row.name || row.id,
    facts: `${row.origin_kind === 'recording' ? 'Recording' : 'Sample'} · ${(row.frames / row.sample_rate).toFixed(1)} s`}));
  const patterns = latestPatterns(project).map(pattern => {
    const placed = (project.clips || []).filter(clip => clip.pattern === pattern.id).length;
    return {kind: 'pattern', id: pattern.id, name: pattern.name || pattern.id,
      facts: `${exact(pattern.duration)} beats · r${pattern.revision} · ${plural(placed, 'placement')}`};
  });
  return {instrument: instruments, sample: audio, pattern: patterns};
}

const trackKind = (project, id) => (project.tracks || []).some(track => track.id === id) ? 'instrumental'
  : (project.audio_tracks || []).some(track => track.id === id) ? 'audio' : null;
const trackName = (project, id) => [...(project.tracks || []), ...(project.audio_tracks || [])].find(track => track.id === id)?.name || id;

export function acceptsDrop(kind, project, track) {
  const lane = trackKind(project, track);
  return kind === 'sample' ? lane === 'audio' : lane === 'instrumental';
}

export function resourcePlacement(kind, id, project, {track = null, beat = 0, samples = []} = {}) {
  const lane = track ? trackKind(project, track) : null;
  if (kind === 'instrument') {
    const instrument = (project.instruments || []).find(item => item.id === id);
    if (!instrument) return {refused: 'That Instrument is no longer in the song.'};
    const name = instrumentName(project, instrument);
    if (lane !== 'instrumental')
      return {operation: 'instrument_track_create', args: {instrument_id: id, changes: {name: name.slice(0, 80)}},
        label: `New Track with ${name}`};
    if (project.tracks.find(item => item.id === track).instrument === id)
      return {refused: `${trackName(project, track)} already plays ${name}.`};
    return {operation: 'instrument_track_assign', args: {instrument_id: id, track_id: track},
      label: `${name} on ${trackName(project, track)}`};
  }
  if (kind === 'pattern') {
    const pattern = latestPatterns(project).find(item => item.id === id);
    if (!pattern) return {refused: 'That Pattern is no longer in the song.'};
    if (lane !== 'instrumental') return {refused: `Select an instrumental Track to place ${pattern.name || pattern.id} on, or drag it onto one.`};
    if (pattern.duration > project.beats + 1e-9) return {refused: `${pattern.name || pattern.id} is longer than the song.`};
    const start = exact(Math.min(Math.max(0, beat), project.beats - pattern.duration));
    return {operation: 'clip_place', args: {pattern: pattern.id, pattern_revision: pattern.revision, track, start},
      label: `${pattern.name || pattern.id} on ${trackName(project, track)} at bar ${timeMap(project).label(start)}`};
  }
  if (kind === 'sample') {
    const row = samples.find(item => item.id === id);
    if (!row) return {refused: 'That Sample is no longer in the project.'};
    const start = exact(Math.min(Math.max(0, beat), project.beats));
    const map = timeMap(project);
    const reach = audioReach(project, start, row.frames / row.sample_rate);
    const direction = lane === 'audio' ? {track} : {new_track: (row.name || 'Sample').slice(0, 100)};
    const steps = reach.extendBy ? [{action: 'section_append', args: {name: (row.name || 'Sample').slice(0, 100), duration: reach.extendBy}}] : [];
    steps.push({action: 'audio_clip_add', args: {...direction, asset: row.id, sha256: row.sha256, source_rate: row.sample_rate,
      source_start: 0, source_end: row.frames, start, repeats: 1}});
    return {operation: 'composition_apply', args: {steps}, extendBy: reach.extendBy,
      label: `${row.name || row.id} on ${lane === 'audio' ? trackName(project, track) : 'a new Audio Track'} at bar ${map.label(start)}`};
  }
  return {refused: 'Mia cannot place this resource.'};
}

export function placeTarget(project, {track = null, beat = 0}) {
  const lane = track ? trackKind(project, track) : null;
  const where = `bar ${timeMap(project).label(Math.max(0, Math.min(beat, project.beats)))}`;
  return lane ? `${where} on ${trackName(project, track)}` : `${where}; no Track selected`;
}

export function resourcesMarkup(project, items, {escape, icon, track = null, beat = 0, editable = true, samplesLoaded = true, patternForm = ''}) {
  const lane = track ? trackKind(project, track) : null;
  const placeTitle = (kind, item) => {
    if (kind === 'instrument') return lane === 'instrumental' ? `Use ${item.name} on ${trackName(project, track)}` : `Add a new Track that plays ${item.name}`;
    if (kind === 'sample') return `Add ${item.name} at ${placeTarget(project, {track: lane === 'audio' ? track : null, beat}).replace('; no Track selected', '')}${lane === 'audio' ? '' : ' on a new Audio Track'}`;
    return lane === 'instrumental' ? `Place ${item.name} at ${placeTarget(project, {track, beat})}` : `Select an instrumental Track to place ${item.name}`;
  };
  const row = (section, item) => `<li class="resource-item" data-resource="${section.kind}" data-value="${escape(item.id)}"${editable ? ' data-draggable' : ''}>
      <span class="resource-glyph" aria-hidden="true">${icon(section.glyph)}</span>
      ${section.kind === 'pattern' ? `<button type="button" class="resource-name" data-command="pattern" data-value="${escape(item.id)}" title="Inspect ${escape(item.name)} in the Clip Editor">${escape(item.name)}</button>`
        : `<span class="resource-name">${escape(item.name)}</span>`}
      <small class="resource-facts">${escape(item.facts)}</small>
      ${editable ? `<button type="button" class="icon-button resource-place" data-action="resource-place" data-kind="${section.kind}" data-value="${escape(item.id)}" title="${escape(placeTitle(section.kind, item))}" aria-label="${escape(placeTitle(section.kind, item))}" ${section.kind === 'pattern' && lane !== 'instrumental' ? 'aria-disabled="true"' : ''}>${icon('add')}</button>` : ''}</li>`;
  const empty = {instrument: 'No Instruments in this song yet.', sample: samplesLoaded ? 'No recordings or Samples in this project yet.' : 'Reading the recordings…', pattern: 'No Patterns yet.'};
  const sections = RESOURCE_SECTIONS.map(section => `<details class="resource-section" data-resource-section="${section.kind}" open>
      <summary>${icon(section.glyph)}<span>${section.label}</span><span class="badge">${items[section.kind].length}</span></summary>
      <ul class="resource-list" aria-label="${section.label}">${items[section.kind].map(item => row(section, item)).join('') || `<li class="quiet">${empty[section.kind]}</li>`}</ul>
      ${section.kind === 'pattern' ? patternForm : ''}</details>`).join('');
  const shared = `<details class="resource-section" data-resource-section="shared">
      <summary>${icon('library')}<span>Shared</span></summary>
      <p class="quiet">Reusable resources live in the Library; promote one there to use it across projects.</p>
      <div class="resource-shared">${SHARED_RESOURCES.map(entry => `<button type="button" data-action="resource-kind" data-value="${entry.kind}" title="Open ${entry.label} in the Library">${icon(entry.glyph)}<span class="label-text">${entry.label}</span></button>`).join('')}</div></details>`;
  const hint = editable ? `<p class="resource-target quiet" id="resource-target">Drag onto a Track, or use the buttons: they place at ${escape(placeTarget(project, {track, beat}))}.</p>`
    : '<p class="resource-target quiet" id="resource-target">This song is read-only: browse its resources here.</p>';
  return hint + sections + shared;
}
