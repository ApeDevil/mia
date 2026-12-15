// SPDX-License-Identifier: GPL-3.0-or-later
export const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
export const $ = id => document.getElementById(id);

// Original line icons on one 24-unit grid. Text labels carry the same meaning.
const paths = {
  home:'M3 10l9-7 9 7v10H3z M9 20v-6h6v6',
  folder:'M3 6h7l2 2h9v12H3z M3 9h18',
  arrangement:'M4 5h16M4 12h16M4 19h16 M7 3v4m9 3v4m-5 3v4',
  library:'M4 4v16m5-16v16m5-16v16m1-16 5 15',
  lab:'M9 3h6m-5 0v7l-6 10h16l-6-10V3 M7 15h10',
  master:'M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-2.9-5.5 2.9 1-6.2L3 9.6l6.2-.9z',
  menu:'M4 6h16M4 12h16M4 18h16', panels:'M3 5h18v14H3z M9 5v14', inspect:'M3 5h18v14H3z M15 5v14m3-10v1m0 3v1',
  play:'M8 5l12 7-12 7z', pause:'M9 5v14m6-14v14', stop:'M6 6h12v12H6z',
  restart:'M5 5v14m13-14L8 12l10 7z', volume:'M3 9h4l5-4v14l-5-4H3z M16 9a4 4 0 010 6m2-8a7 7 0 010 10',
  waves:'M2 12h3l2-6 3 12 3-14 3 16 2-8h4', voice:'M9 6a3 3 0 016 0v6a3 3 0 01-6 0z M6 11v1a6 6 0 0012 0v-1m-6 7v3',
  pattern:'M3 5h18v14H3z M6 14h3m2-4h3m2 3h3', rhythm:'M4 6h4v4H4z m6 0h4v4h-4z m6 0h4v4h-4z M4 14h4v4H4z m6 0h4v4h-4z m6 0h4v4h-4z',
  instrument:'M3 5h18v14H3z M7 5v8m5-8v8m5-8v8M9 13v6m6-6v6',
  clip:'M5 5h11l3 3v11H5z M16 5v4h3', export:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  undo:'M9 5l-5 5 5 5m-5-5h10a5 5 0 015 5v3', redo:'M15 5l5 5-5 5m5-5H10a5 5 0 00-5 5v3',
  link:'M10 8l2-2a4 4 0 016 6l-2 2m-2 2-2 2a4 4 0 01-6-6l2-2m1 5 6-6',
  // Entity, state and action glyphs shared with the design reference.
  trigger:'M4 7h3v3H4zm6 0h3v3h-3zm6 0h3v3h-3zM4 14h3v3H4zm12 0h3v3h-3z',
  beats:'M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0 M8 12a4 4 0 1 0 8 0a4 4 0 1 0 -8 0 M12 3v9',
  sung:'M9 18V6l10-2v12 M4 18a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0 M14 16a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0',
  spoken:'M4 5h16v10H10l-5 4v-4H4z M8 9h8M8 12h5',
  audio:'M2 12h2l2-5 3 10 3-13 3 15 3-9 2 4h2',
  graph:'M2.5 12a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0 M10 4h5v5h-5z M19 15.5l2.5 2.5-2.5 2.5-2.5-2.5z M7.5 12h3l2-3M15 6.5h4v9',
  recording:'M4 12a8 8 0 1 0 16 0a8 8 0 1 0 -16 0 M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0',
  slice:'M3 6a3 3 0 1 0 6 0a3 3 0 1 0 -6 0 M3 18a3 3 0 1 0 6 0a3 3 0 1 0 -6 0 M8.5 7.5L20 18M8.5 16.5L20 6',
  branch:'M4 5a2 2 0 1 0 4 0a2 2 0 1 0 -4 0 M4 19a2 2 0 1 0 4 0a2 2 0 1 0 -4 0 M16 9a2 2 0 1 0 4 0a2 2 0 1 0 -4 0 M6 7v10m0-4c0-3 3-4 6-4h4',
  observe:'M5 11a6 6 0 1 0 12 0a6 6 0 1 0 -12 0 M20 20l-4.5-4.5',
  pin:'M12 21s-6-6-6-11a6 6 0 0112 0c0 5-6 11-6 11z M10 10a2 2 0 1 0 4 0a2 2 0 1 0 -4 0',
  decision:'M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z M9 12l2 2 4-4',
  clock:'M4 12a8 8 0 1 0 16 0a8 8 0 1 0 -16 0 M12 8v4l3 2',
  warn:'M12 4l9 16H3z M12 10v4m0 3v.5',
  error:'M8 3h8l5 5v8l-5 5H8l-5-5V8z M12 8v5m0 3v.5',
  check:'M5 12l4 4 10-10',
  lock:'M5 11h14v9h-14z M8 11V8a4 4 0 018 0v3',
  record:'M6 12a6 6 0 1 0 12 0a6 6 0 1 0 -12 0',
  add:'M12 5v14M5 12h14', expression:'M3 15c2.5 0 3-8 6-8s3 10 6 10 3.5-6 6-6',
  duplicate:'M8 8h12v12h-12z M16 8V4H4v12h4',
  split:'M12 3v18M4 7h5v10H4m16-10h-5v10h5',
  delete:'M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13',
  edit:'M4 20h4L19 9l-4-4L4 16z',
  preview:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0',
  render:'M4 18h16M7 15V9m4 6V5m4 10v-7m4 7v-4',
  compare:'M12 3v18M5 7h4v10H5zM15 9h4v6h-4z',
  apply:'M5 12l4 4 10-10M5 20h14',
  keys:'M2 7h20v10h-20z M6 11h1m3 0h1m3 0h1m3 0h1M7 14h10',
  sun:'M12 4V2m0 20v-2M4 12H2m20 0h-2M6.3 6.3 4.9 4.9m14.2 14.2-1.4-1.4M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4M8 12a4 4 0 108 0 4 4 0 00-8 0',
  moon:'M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z',
  structure:'M4 5h6v4H4z M12 5h8v4h-8z M4 15h16',
  phrase:'M9 18V6l10-2v12 M4 18a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0 M14 16a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0',
  end:'M19 5v14M5 5l10 7-10 7z', 'zoom-in':'M10 4a6 6 0 100 12 6 6 0 000-12zm10 16-5.5-5.5M7 10h6m-3-3v6', 'zoom-out':'M10 4a6 6 0 100 12 6 6 0 000-12zm10 16-5.5-5.5M7 10h6',
  loop:'M17 3l3 3-3 3 M4 11V9a3 3 0 013-3h13 M7 21l-3-3 3-3 M20 13v2a3 3 0 01-3 3H4',
  mixer:'M5 4v16m7-16v16m7-16v16M3 8h4m3 8h4m3-7h4',
  // Play a selected time range once (#43): brackets around the play triangle.
  'play-range':'M5 5H3v14h2 M19 5h2v14h-2 M9 8l7 4-7 4z', revision:'M4 12a8 8 0 118 8m-8-8V6m0 6h6m2-4v5l3 2',
  // Action glyphs (#41): one meaning each, used for the same action in every workspace.
  // Import brings material in (arrow into the tray); export takes a file out (arrow out of the tray);
  // send places material in Studio (arrow into the arrangement); keep writes a lasting copy (bookmark).
  import:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5', export:'M12 15V3M7 8l5-5 5 5M4 16v5h16v-5',
  send:'M3 12h11m-4-4 4 4-4 4 M17 4h4v16h-4', keep:'M6 3h12v18l-6-4-6 4z',
  shape:'M4 6h9m4 0h3M4 12h3m4 0h9M4 18h11m4 0h1 M15 4v4M9 10v4M17 16v4',
  sweep:'M3 8c1.5-3 3 3 4.5 0s3-3 4.5 0 3 3 4.5 0 3-3 4.5 0 M3 17c3-4 6 4 9 0s6-4 9 0',
  grid:'M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z',
  list:'M9 6h11M9 12h11M9 18h11 M4 6h1M4 12h1M4 18h1',
  atlas:'M4 4v16h16 M8 15a1 1 0 1 0 2 0a1 1 0 1 0 -2 0 M12 9a1 1 0 1 0 2 0a1 1 0 1 0 -2 0 M16 13a1 1 0 1 0 2 0a1 1 0 1 0 -2 0',
  matrix:'M3 4h18v16H3z M3 9h18M3 14h18M9 4v16M15 4v16',
  primitive:'M12 3l8 4.5v9L12 21l-8-4.5v-9z M12 12l8-4.5M12 12v9M12 12 4 7.5',
  sample:'M3 6h18v12H3z M6 12h1l1-3 2 6 2-8 2 7 1-2h3',
  // Musical keyboard (#50): silence every note (speaker struck through), calibrate a switch (crosshair), fit to width.
  silence:'M3 9h4l5-4v14l-5-4H3z M16 9l5 6m0-6-5 6', calibrate:'M12 3v4m0 10v4M3 12h4m10 0h4 M7 12a5 5 0 1 0 10 0a5 5 0 1 0 -10 0',
  fit:'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  // Academy (issue 108): a mortarboard over a page.
  academy:'M2 9l10-5 10 5-10 5z M6 11v5c2 2 10 2 12 0v-5 M22 9v6',
  // Creative dock (#65): collapse to its bar, expand it again, close it.
  docs:'M4 4h6a2 2 0 012 2v14a2 2 0 00-2-2H4z M20 4h-6a2 2 0 00-2 2v14a2 2 0 012-2h6z',
  collapse:'M6 9l6 6 6-6', 'expand-up':'M6 15l6-6 6 6', close:'M6 6l12 12M18 6 6 18',
};
export const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name] || paths.clip}"/></svg>`;
export const button = (label, action, value='', cls='') =>
  `<button type="button" class="${cls}" data-action="${action}" data-value="${escape(value)}">${label}</button>`;
// A primary or meaningful action: its glyph beside a visible label. The label stays text for assistive technology.
export const iconButton = (glyph, label, action, value='', cls='') =>
  button(`${icon(glyph)}<span class="label-text">${escape(label)}</span>`, action, value, cls);
// View tabs of a workspace: icon and label, the current one pressed. entries are [value, label, glyph].
export const viewTabs = (entries, current, action, label='Workspace views') =>
  `<div class="workspace-tabs" role="group" aria-label="${escape(label)}">${entries.map(([value,text,glyph])=>
    `<button type="button" aria-pressed="${value===current}" data-action="${action}" data-value="${escape(value)}" title="${escape(text)}">${glyph?icon(glyph):''}<span class="label-text">${escape(text)}</span></button>`).join('')}</div>`;
// The workspace bar (#41): the title at the upper left, its view tabs on the same row, then context controls and
// the workspace's own actions at the end. It wraps only when the width runs out; the title is never repeated.
export const workspaceBar = ({title, tabs='', context='', actions=''}) =>
  `<header class="workspace-bar"><h1>${escape(title)}</h1>${tabs}${context?`<div class="workspace-bar-context">${context}</div>`:''}${actions?`<div class="workspace-bar-actions">${actions}</div>`:''}</header>`;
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
