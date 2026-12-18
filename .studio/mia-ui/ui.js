// SPDX-License-Identifier: GPL-3.0-or-later
import {icon} from '/glyphs.js';
export const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
export const $ = id => document.getElementById(id);
export {icon};
export const button = (label, action, value='', cls='') =>
  `<button type="button" class="${cls}" data-action="${action}" data-value="${escape(value)}">${label}</button>`;
// A primary or meaningful action: its glyph beside a visible label. The label stays text for assistive technology.
export const iconButton = (glyph, label, action, value='', cls='') =>
  button(`${icon(glyph)}<span class="label-text">${escape(label)}</span>`, action, value, cls);
// A compact tool for a familiar action: the glyph alone, its name both the accessible name and the tooltip.
export const iconOnly = (glyph, label, attributes = '') =>
  `<button type="button" class="icon-button" ${attributes} aria-label="${escape(label)}" title="${escape(label)}">${icon(glyph)}</button>`;
// View tabs of a workspace: icon and label, the current one pressed. entries are [value, label, glyph].
export const viewTabs = (entries, current, action, label='Workspace views') =>
  `<div class="workspace-tabs" role="group" aria-label="${escape(label)}">${entries.map(([value,text,glyph])=>
    `<button type="button" aria-pressed="${value===current}" data-action="${action}" data-value="${escape(value)}" title="${escape(text)}">${glyph?icon(glyph):''}<span class="label-text">${escape(text)}</span></button>`).join('')}</div>`;
// The workspace bar (#41): the title at the upper left, its view tabs on the same row, then context controls and
// the workspace's own actions at the end. It wraps only when the width runs out; the title is never repeated.
export const workspaceBar = ({title, tabs='', context='', actions=''}) =>
  `<header class="workspace-bar"><h1>${escape(title)}</h1>${tabs}${context?`<div class="workspace-bar-context">${context}</div>`:''}${actions?`<div class="workspace-bar-actions">${actions}</div>`:''}</header>`;
const SEPARATORS = Object.freeze({
  inspector: ['vertical', 'Inspector width', 'inspector'], resources: ['vertical', 'Resources width', 'resource-panel'],
  editor: ['horizontal', 'Clip Editor height', 'detail-dock'], mixer: ['horizontal', 'Mixer height', 'mixer-dock'], sample: ['horizontal', 'Sample Lab height', 'sample-dock'], creative: ['horizontal', 'Timeline and tool proportion', 'creative-dock']});
export const resizeHandle = key => {
  const [orientation, label, controls] = SEPARATORS[key];
  return `<div class="resize-handle" data-resize="${key}" role="separator" tabindex="0" aria-orientation="${orientation}" aria-label="${label}" aria-controls="${controls}" title="${label}: drag, or use the arrow keys; double-click to reset"></div>`;
};
export const option = (value,label,selected) =>
  `<option value="${escape(value)}" ${value===selected?'selected':''}>${escape(label)}</option>`;
export const options = (entries,current) => entries.map(([id,label])=>option(id,label,current)).join('');
export const json = value => `<pre>${escape(JSON.stringify(value,null,2))}</pre>`;

export function notesHTML(markdown) {
  function inline(text) {
    return escape(text).replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g,'<em>$1</em>').replace(/`([^`]+)`/g,'<code>$1</code>');
  }
  return (markdown || '').trim().split(/\n\s*\n/).filter(Boolean).map(block=>{
    if (/^#{1,6} /.test(block)) return `<h3>${inline(block.replace(/^#{1,6} /,''))}</h3>`;
    if (block.split('\n').every(line=>/^[-*] /.test(line)))
      return `<ul>${block.split('\n').map(line=>`<li>${inline(line.slice(2))}</li>`).join('')}</ul>`;
    return `<p>${inline(block.replace(/\n/g,' '))}</p>`;
  }).join('');
}
export function preference(key, fallback) {
  try { return JSON.parse(localStorage.getItem('mia:'+key)) ?? fallback; }
  catch { return fallback; }
}
export function remember(key, value) {
  try { localStorage.setItem('mia:'+key,JSON.stringify(value)); } catch {}
}

// Resolved design token for canvas drawing; components otherwise style through CSS classes.
export function token(name) {
  return getComputedStyle(document.documentElement).getPropertyValue('--'+name).trim();
}
// Appearance is a personal preference kept in this browser; theme.js applies it before the first paint.
export function theme() { return document.documentElement.dataset.theme==='light'?'light':'dark'; }
export function setTheme(value) {
  document.documentElement.dataset.theme=value==='light'?'light':'dark';
  remember('theme',theme());
  dispatchEvent(new CustomEvent('mia-theme',{detail:theme()}));
}
// What an entity is decides its family colour, wherever it appears.
export const FAMILY={pattern:'composition',rhythmic:'composition',instrumental:'composition',clip:'composition',event:'composition',
  sound:'sound',instrument:'sound',graph:'sound',vocal:'voice',voice:'voice',phrase:'voice',lyrics:'voice',
  audio:'audio',recording:'audio',sample:'audio',slice:'audio',proposal:'intent',decision:'intent',alternative:'intent',section:'structure',
  performance:'composition',directive:'composition'};
export const familyClass=kind=>FAMILY[kind]?'f-'+FAMILY[kind]:'';
export const tagClass=color=>color?'tag-'+String(color).replace(/[^a-z]/g,''):'';
