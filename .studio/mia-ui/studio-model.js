// SPDX-License-Identifier: GPL-3.0-or-later
export const STUDIO_TOOLS = Object.freeze(['keyboard', 'microphone', 'beats', 'bass']);
export const RETIRED_VIEWS = Object.freeze({Editor: 'editor', Keyboard: 'keyboard', Mixer: 'mixer', Review: 'review'});
export const TOOL_AREAS = Object.freeze({keyboard: 'lynxtone', microphone: 'voice', beats: 'beats', bass: 'lynxtone'});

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

export const TOOL_TABS = Object.freeze([
  Object.freeze({id: 'keyboard', label: 'LYNXtone', glyph: 'lynx', area: 'lynxtone', group: 'play'}),
  Object.freeze({id: 'microphone', label: 'Voice', glyph: 'microphone', area: 'voice', group: 'play'}),
  Object.freeze({id: 'beats', label: 'Beat Maker', glyph: 'beats', area: 'beats', group: 'play'}),
  Object.freeze({id: 'bass', label: 'Bass', glyph: 'waves', area: 'lynxtone', group: 'play'}),
  Object.freeze({id: 'editor', label: 'Clip Editor', glyph: 'notes', area: 'notes', group: 'edit'}),
  Object.freeze({id: 'sample', label: 'Sample Lab', glyph: 'audio', area: 'sample', group: 'edit'}),
  Object.freeze({id: 'mixer', label: 'Mixer', glyph: 'mixer', area: 'mixer', group: 'mix'}),
]);
export const PANEL_TABS = Object.freeze(['editor', 'sample', 'mixer']);
export const TAB_SEPARATOR = Object.freeze({keyboard: 'creative', microphone: 'creative', beats: 'creative', bass: 'creative', editor: 'editor', sample: 'sample', mixer: 'mixer'});

export function shownTool({dock, panels}) {
  if (dock.open && !dock.collapsed && STUDIO_TOOLS.includes(dock.tool)) return dock.tool;
  return PANEL_TABS.find(id => panels[id]) || null;
}

export function heldTool({dock, panels}) {
  return shownTool({dock, panels}) || (dock.open && STUDIO_TOOLS.includes(dock.tool) ? dock.tool : null);
}

export function maximizedTool({dock, panels, focused}) {
  const shown = shownTool({dock, panels});
  if (!shown) return null;
  if (STUDIO_TOOLS.includes(shown)) return focused === shown ? shown : null;
  if (shown === 'mixer') return panels.mixerExpanded ? shown : null;
  return panels.maximized === shown ? shown : null;
}
