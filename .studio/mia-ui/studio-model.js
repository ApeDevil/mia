// SPDX-License-Identifier: GPL-3.0-or-later
export const STUDIO_VIEWS = Object.freeze(['Arrangement', 'Editor', 'Keyboard', 'Mixer', 'Review']);
export const STUDIO_TOOLS = Object.freeze(['keyboard', 'microphone', 'beats']);
export const VIEW_AREAS = Object.freeze({Arrangement: 'arrangement', Editor: 'notes', Keyboard: 'lynxtone', Mixer: 'mixer', Review: 'review'});
export const TOOL_AREAS = Object.freeze({keyboard: 'lynxtone', microphone: 'voice', beats: 'beats'});

export function readStudioRoute(params) {
  const asked = params.get('view');
  const view = STUDIO_VIEWS.includes(asked) ? asked : 'Arrangement';
  const tool = view === 'Arrangement' && STUDIO_TOOLS.includes(params.get('tool')) ? params.get('tool') : null;
  return {view, project: params.get('project') || null, tool};
}

export function studioRouteParams({view = 'Arrangement', project = null, tool = null}) {
  return {view, ...(project ? {project} : {}), ...(view === 'Arrangement' && STUDIO_TOOLS.includes(tool) ? {tool} : {})};
}

export function selectedTrack(project, selection) {
  if (!project || !selection || selection.project !== project.id) return null;
  if (selection.context === 'clip') return project.clips?.find(clip => clip.id === selection.clip)?.track ?? null;
  if (selection.context === 'audioClip') return project.audio_clips?.find(clip => clip.id === selection.audioClip)?.track ?? null;
  if (selection.context === 'track') return selection.track ?? null;
  return null;
}

export function toolForSelection(project, selection, tool, placedRhythm = () => null) {
  const track = selectedTrack(project, selection);
  const rhythm = tool === 'beats' && track && selection.context === 'clip' && placedRhythm(project, selection.clip) ? selection.clip : null;
  return {tool, track, rhythm};
}
