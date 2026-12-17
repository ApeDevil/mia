// SPDX-License-Identifier: GPL-3.0-or-later

export const INSPECTOR_VIEWS = ['selection', 'review', 'keyboard'];

export function inspectorView(stored, keyboard = false) {
  return INSPECTOR_VIEWS.includes(stored) && (stored !== 'keyboard' || keyboard) ? stored : 'selection';
}

const SELECTING = new Set(['clip', 'audioClip', 'phrase', 'track', 'section', 'event', 'pattern', 'tempoPoint', 'meterPoint']);
export const selects = command => SELECTING.has(command);

export function renderState(detail, jobs = []) {
  const p = detail.project;
  const own = jobs.filter(job => job.project === p.id && !job.audition);
  const running = own.find(job => job.state === 'running');
  if (running) return state('running', 'Rendering', 'warning', 'Rendering', `Rendering r${running.revision}`, {job: running.id});
  const queued = own.find(job => job.state === 'queued');
  if (queued) return state('queued', 'Render queued', '', 'Queued', queued.position ? `Queued at position ${queued.position}` : 'Queued', {job: queued.id});
  const current = detail.current_candidate;
  const latest = own.find(job => job.revision === p.revision && job.state !== 'cancelled');
  if (latest?.state === 'failed' && !current)
    return state('failed', 'Render failed', 'error', 'Failed', `The render of r${p.revision} failed`, {job: latest.id, error: latest.error || 'The render failed without a reason.'});
  if (current) return state('current', 'Current render', 'good', '', current.run ? `Job run ${current.run}` : 'Project render folder');
  if (detail.rendered_revision != null || detail.newest_render)
    return state('stale', `Render r${detail.newest_render?.revision ?? detail.rendered_revision} · outdated`, 'warning', 'Outdated',
      'The newest render was made from an earlier revision');
  return state('absent', 'Not rendered', '', '', 'This project has no render yet');
}
function state(name, label, tone, short, title, extra = {}) {
  return {state: name, label, tone, short, title, ...extra};
}

export function transportCue(detail) {
  const current = detail?.current_candidate, newest = detail?.newest_render;
  const chosen = current || newest;
  if (!chosen) return null;
  return {project: detail.project.id, name: chosen.name, run: chosen.run || null, revision: chosen.revision, source: chosen.source,
          kind: current ? 'Current render' : 'Outdated render', current: Boolean(current)};
}

export function levelRow({cue, alignment, drawing}) {
  if (!cue) return {status: 'absent', text: 'Not rendered · render the project to see its level here'};
  if (!alignment || alignment.status === 'pending') return {status: 'pending', text: 'Checking the render timing…'};
  if (alignment.status === 'differs') return {status: 'differs', tone: 'warning', text: `Render r${cue.revision} has different timing · not drawn`};
  if (alignment.status === 'unverified') return {status: 'unverified', tone: 'warning', text: `Render timing unverified · not drawn${alignment.reason ? ': ' + alignment.reason : ''}`};
  if (!['exact', 'compatible'].includes(alignment.status)) return {status: 'unverified', tone: 'warning', text: 'Render timing unknown · not drawn'};
  const label = alignment.status === 'exact' ? `Current render r${cue.revision}` : `Outdated r${cue.revision} · same timing`;
  if (!drawing || drawing.state === 'loading') return {status: 'loading', label, text: 'Measuring the render level…'};
  if (drawing.state === 'error') return {status: 'error', tone: 'error', label, text: drawing.error};
  return {status: 'drawn', label, historical: alignment.status !== 'exact', columns: drawing.columns};
}

export function beatLevels(channels, rate, secondsAt, beats, columns) {
  const frames = channels[0]?.length || 0;
  const out = new Float32Array(columns);
  if (!frames || !(beats > 0)) return out;
  for (let i = 0; i < columns; i++) {
    const from = Math.max(0, Math.floor(secondsAt(i * beats / columns) * rate));
    const to = Math.min(frames, Math.max(from + 1, Math.floor(secondsAt((i + 1) * beats / columns) * rate)));
    let peak = 0;
    for (const data of channels) for (let f = from; f < to; f++) { const v = Math.abs(data[f]); if (v > peak) peak = v; }
    out[i] = Math.min(1, peak);
  }
  return out;
}

const LEVEL_FLOOR_DB = -48;

export function levelHeight(peak) {
  if (!(peak > 0)) return 0;
  return Math.max(0, Math.min(1, 1 - 20 * Math.log10(Math.min(peak, 1)) / LEVEL_FLOOR_DB));
}

export function levelPath(columns, height) {
  if (!columns.length) return '';
  const mid = height / 2, top = [], bottom = [];
  Array.from(columns, levelHeight).forEach((v, i) => { top.push(`${i},${(mid - v * mid).toFixed(1)}`); bottom.push(`${i},${(mid + v * mid).toFixed(1)}`); });
  return `M${top.join('L')}L${columns.length},${mid}L${bottom.reverse().join('L')}Z`;
}
