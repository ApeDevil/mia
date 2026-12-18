// SPDX-License-Identifier: GPL-3.0-or-later
export const CLIP_COMMANDS = Object.freeze({clip: 'clip', phrase: 'phrase', audioClip: 'audioClip'});

export const EDITOR_SURFACES = Object.freeze({
  notes: {surface: 'detail', area: 'notes', name: 'Notes'},
  triggers: {surface: 'detail', area: 'notes', name: 'Triggers'},
  rhythm: {surface: 'beats', area: 'beats', name: 'Beat Maker rhythm'},
  sung: {surface: 'detail', area: 'voice', name: 'Sung phrase'},
  spoken: {surface: 'detail', area: 'voice', name: 'Spoken phrase'},
  audio: {surface: 'detail', area: 'audio', name: 'Audio Clip'},
});

const pinned = (project, clip) => (project.patterns || []).find(item => item.id === clip.pattern && item.revision === clip.pattern_revision);

function vocalPhrase(project, id) {
  for (const track of project.vocal_tracks || []) {
    const phrase = (track.phrases || []).find(item => item.id === id);
    if (phrase) return {track, phrase};
  }
  return null;
}

export function clipEditor(project, target, {writable = false, placedRhythm = () => null} = {}) {
  if (!project || project.schema_version !== 2 || !target || !CLIP_COMMANDS[target.command]) return null;
  if (target.command === 'audioClip') {
    const clip = (project.audio_clips || []).find(item => item.id === target.value);
    return clip ? {kind: 'audio', ...EDITOR_SURFACES.audio, id: clip.id, track: clip.track} : null;
  }
  if (target.command === 'phrase') {
    const found = vocalPhrase(project, target.value);
    if (!found) return null;
    const kind = found.phrase.delivery === 'spoken' ? 'spoken' : 'sung';
    return {kind, ...EDITOR_SURFACES[kind], id: found.phrase.id, track: found.track.id};
  }
  const clip = (project.clips || []).find(item => item.id === target.value);
  const source = clip && pinned(project, clip);
  if (!source) return null;
  if (writable && placedRhythm(project, clip.id)) return {kind: 'rhythm', ...EDITOR_SURFACES.rhythm, id: clip.id, track: clip.track};
  const kind = source.events.length && source.events.every(event => event.kind === 'trigger') ? 'triggers' : 'notes';
  const sharedBy = (project.clips || []).filter(item => item.pattern === clip.pattern).length;
  return {kind, ...EDITOR_SURFACES[kind], id: clip.id, track: clip.track, pattern: clip.pattern, playing: clip.pattern_revision, sharedBy};
}

export function editorSubject(editor, viewedRevision = null) {
  if (!editor) return '';
  const parts = [editor.name];
  if (editor.pattern != null) {
    if (editor.sharedBy > 1) parts.push(`shared by ${editor.sharedBy} Clips`);
    if (viewedRevision != null && viewedRevision !== editor.playing) parts.push(`viewing r${viewedRevision}, the Clip plays r${editor.playing}`);
  }
  return parts.join(' · ');
}

export function clipTarget(element) {
  const block = element?.closest?.('.music-block[data-command]');
  return block && CLIP_COMMANDS[block.dataset.command] ? {command: block.dataset.command, value: block.dataset.value} : null;
}

export function clipSelector(target) {
  return target ? `.music-block[data-command="${target.command}"][data-value="${target.value.replace(/["\\]/g, '\\$&')}"]` : null;
}

export function selectedClip(selection) {
  if (!selection) return null;
  if (['clip', 'pattern', 'event'].includes(selection.context) && selection.clip) return {command: 'clip', value: selection.clip};
  if (selection.context === 'phrase' && selection.phrase) return {command: 'phrase', value: selection.phrase};
  if (selection.context === 'audioClip' && selection.audioClip) return {command: 'audioClip', value: selection.audioClip};
  return null;
}
