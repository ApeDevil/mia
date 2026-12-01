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
  panels:'M3 5h18v14H3z M9 5v14', inspect:'M3 5h18v14H3z M15 5v14m3-10v1m0 3v1',
  play:'M8 5l12 7-12 7z', pause:'M9 5v14m6-14v14', stop:'M6 6h12v12H6z',
  restart:'M5 5v14m13-14L8 12l10 7z', volume:'M3 9h4l5-4v14l-5-4H3z M16 9a4 4 0 010 6m2-8a7 7 0 010 10',
  waves:'M2 12h3l2-6 3 12 3-14 3 16 2-8h4', voice:'M9 6a3 3 0 016 0v6a3 3 0 01-6 0z M6 11v1a6 6 0 0012 0v-1m-6 7v3',
  pattern:'M3 5h18v14H3z M6 14h3m2-4h3m2 3h3', rhythm:'M4 6h4v4H4z m6 0h4v4h-4z m6 0h4v4h-4z M4 14h4v4H4z m6 0h4v4h-4z m6 0h4v4h-4z',
  instrument:'M3 5h18v14H3z M7 5v8m5-8v8m5-8v8M9 13v6m6-6v6',
  clip:'M5 5h11l3 3v11H5z M16 5v4h3', export:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  undo:'M9 5l-5 5 5 5m-5-5h10a5 5 0 015 5v3', redo:'M15 5l5 5-5 5m5-5H10a5 5 0 00-5 5v3',
  link:'M10 8l2-2a4 4 0 016 6l-2 2m-2 2-2 2a4 4 0 01-6-6l2-2m1 5 6-6',
  mixer:'M5 4v16m7-16v16m7-16v16M3 8h4m3 8h4m3-7h4', revision:'M4 12a8 8 0 118 8m-8-8V6m0 6h6m2-4v5l3 2',
};
export const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name] || paths.clip}"/></svg>`;
export const button = (label, action, value='', cls='') =>
  `<button type="button" class="${cls}" data-action="${action}" data-value="${escape(value)}">${label}</button>`;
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
