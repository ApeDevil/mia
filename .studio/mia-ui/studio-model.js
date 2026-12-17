// SPDX-License-Identifier: GPL-3.0-or-later
export const STUDIO_TOOLS = Object.freeze(['keyboard', 'microphone', 'beats']);
export const RETIRED_VIEWS = Object.freeze({Editor: 'editor', Keyboard: 'keyboard', Mixer: 'mixer', Review: 'review'});
export const TOOL_AREAS = Object.freeze({keyboard: 'lynxtone', microphone: 'voice', beats: 'beats'});

export function readStudioRoute(params) {
  const retired = RETIRED_VIEWS[params.get('view')] || null;
  const asked = retired === 'keyboard' ? 'keyboard' : !retired && params.get('tool');
  return {view: 'Arrangement', project: params.get('project') || null, tool: STUDIO_TOOLS.includes(asked) ? asked : null, arrival: retired};
}

export function studioRouteParams({project = null, tool = null}) {
  return {view: 'Arrangement', ...(project ? {project} : {}), ...(STUDIO_TOOLS.includes(tool) ? {tool} : {})};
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
