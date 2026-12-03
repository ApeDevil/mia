// SPDX-License-Identifier: GPL-3.0-or-later
import {button, escape, icon, json, notesHTML, options, familyClass, tagClass} from '/ui.js';

const labelType=value=>escape((value||'Project').replaceAll('-',' '));
export const duration = seconds => Number.isFinite(seconds) ? `${Math.floor(seconds/60)}:${String(Math.floor(seconds%60)).padStart(2,'0')}` : '—';
const stateLabel = render => render.revision == null ? 'No render' : render.current ? 'Current render' : render.source_known ? 'Earlier render' : 'Alignment unverified';
const revisionLabel = render => render.revision == null ? 'Render revision unknown' : `Rendered r${render.revision}`;
const playCandidate = project => project.candidate?button(icon('play')+' Audition','catalog-play',project.id):'';
const projectActions = project => `<div class="record-actions">${button('Open Studio','open-studio',project.id,'primary')}
  ${button('Details','open-project',project.id)}${playCandidate(project)}</div>`;
const facts = project => `<div class="project-facts"><span>${project.tempo} BPM</span><span>${escape(project.key)}</span>
  <span>${duration(project.render.duration??project.musical_duration)}</span><span>${project.instrumental} instrumental · ${project.vocal} vocal</span></div>`;

export function projectDirectory(projects, filter, order, format, active) {
  const match=filter.trim().toLocaleLowerCase();
  const shown=projects.filter(p=>[p.title,p.type,p.id].some(value=>value.toLocaleLowerCase().includes(match)));
  shown.sort(order==='recent'?(a,b)=>b.revision-a.revision||a.title.localeCompare(b.title):(a,b)=>a.title.localeCompare(b.title));
  if(!shown.length)return '<p class="empty">No projects match your search.</p>';
  return `<div class="project-directory ${format==='list'?'directory-list':''}">
    ${shown.map(p=>`<article class="project-tile ${p.id===active?'selected':''}">
      <div class="project-tile-head"><div class="project-icon">${icon(p.vocal?'voice':'arrangement')}</div>
      <span class="badge ${p.render.current?'good':''}">${stateLabel(p.render)}</span></div>
      <div><p class="quiet project-kind">${escape(p.id)} · ${labelType(p.type)}</p><h2>${escape(p.title)}</h2></div>
      ${facts(p)}<p class="quiet">Creative r${p.revision} · ${revisionLabel(p.render)}${p.render.validation?' · '+p.render.validation:''}</p>
      ${projectActions(p)}</article>`).join('')}</div>`;
}

export function home(projects, recently, jobs, summary, playRows) {
  const byId=new Map(projects.map(p=>[p.id,p]));
  const recent=[...new Set([...recently,...projects.map(p=>p.id)])].map(id=>byId.get(id)).filter(Boolean);
  const primary=recent[0];
  return `<div class="home-grid">
    <section class="continue-panel"><div class="section-heading"><span class="eyebrow">Continue working</span>${icon('arrangement')}</div>
    ${primary?`<h2>${escape(primary.title)}</h2><p class="quiet">${labelType(primary.type)} · Creative r${primary.revision} · ${stateLabel(primary.render)}</p>${facts(primary)}${projectActions(primary)}`
    : `<h2>Create a project</h2><p>Start with an empty composition or sound study.</p>${button('Open Projects','nav','Projects','primary')}`}</section>
    <section class="surface home-library"><div class="section-heading"><h2>Sound Library</h2>${icon('waves')}</div><p><strong class="catalog-number">${summary.count}</strong> sound objects</p>
    <p class="quiet">${summary.generator_count} synthesis primitives</p><div class="tools">${button('Browse sounds','nav','Library')}${button('Explore Atlas','nav','Atlas')}</div></section>
    <section class="surface"><div class="section-heading"><h2>Recent projects</h2>${button('All projects','nav','Projects')}</div>
    <div class="record-list">${recent.slice(0,5).map(p=>`<div class="record"><div>${icon(p.vocal?'voice':'folder')}<span><strong>${escape(p.title)}</strong><small>${escape(p.id)} · r${p.revision}</small></span></div>${projectActions(p)}</div>`).join('')||'<p class="empty">No projects yet.</p>'}</div></section>
    <section class="surface"><div class="section-heading"><h2>Production activity</h2>${icon('revision')}</div><div id="jobs">${playRows(jobs.slice(0,5),projects)}</div></section>
    </div>`;
}

export function projectDetails(detail, className='') {
  const p=detail.project;
  return `<section class="surface ${className}"><div class="section-heading"><div><p class="eyebrow">${escape(p.id)} · ${labelType(p.project_type)}</p><h2>${escape(p.title)}</h2></div>
    <span class="badge">${detail.acceptance.length?'Acceptance recorded':'Pending artistic acceptance'}</span></div>
    <div class="project-facts"><span>${p.tempo} BPM</span><span>${escape(p.key)}</span><span>${p.tracks.length} instrumental · ${p.vocal_tracks?.length||0} vocal${p.audio_tracks?.length?' · '+p.audio_tracks.length+' audio':''}</span><span>Creative r${p.revision}</span></div>
    <div class="notes">${notesHTML(detail.description)||'<p class="quiet">No project notes.</p>'}</div>
    <div class="tools">${button('Open Studio','open-studio',p.id,'primary')}${button('Open Review','studio-mode','Review')}
    ${detail.candidate?button('Audition candidate','project-play','Masters|'+detail.candidate):''}</div>
    <details><summary>Sources, sessions and technical provenance</summary>${json({instruments:p.instruments,assets:detail.assets.filter(a=>p.instruments.some(i=>i.assets.includes(a.id))||(p.audio_clips||[]).some(c=>c.asset===a.id)),sessions:detail.sessions,experiments:detail.experiments})}</details></section>`;
}

function mixForm(track, inheritedBus) {
  const numeric=(name,label,min,max,step,value)=>`<label>${label}<input required name="${name}" type="number" value="${value}" min="${min}" max="${max}" step="${step}"></label>`;
  return `<form class="mix-form" data-track-mix="${escape(track.id)}">
    ${numeric('gain_db','Gain (dB)',-80,12,'any',track.gain_db)}
    ${numeric('pan','Pan',-1,1,'any',track.pan)}
    ${inheritedBus?`<p class="quiet">Ensemble → ${escape(inheritedBus)}</p>`:
      `<label>Bus <select name="bus">${options([['classical','Classical'],['electronic','Electronic']],track.bus)}</select></label>`}
    <details><summary>Effects</summary>
      ${numeric('highpass','High-pass (Hz)',10,10000,'any',track.effects.highpass)}
      ${numeric('lowpass','Low-pass (Hz)',50,20000,'any',track.effects.lowpass)}
      ${numeric('reverb','Reverb',0,1,'any',track.effects.reverb)}
      ${numeric('room','Room',0,1,'any',track.effects.room)}
    </details><button>Apply mix</button></form>`;
}

export function mixer(detail, review) {
  const p=detail.project, tracks=[...p.tracks,...(p.vocal_tracks||[]),...(p.audio_tracks||[])];
  const render=review.renders.find(r=>r.run==null)||review.renders.find(r=>r.current);
  const stem=id=>render?.audio.find(file=>file.group==='Stems'&&file.name===id+'.wav');
  const channel=(track,bus=false)=>{
    const file=stem(track.id);
    const group=(p.vocal_ensembles||[]).find(item=>item.parts.some(part=>part.track===track.id));
    const kind=bus?'':track.voice?'vocal':track.instrument?'instrumental':'audio';
    const tag=bus?'':tagClass(detail.presentation?.tracks?.[track.id]?.color);
    return `<article class="channel ${familyClass(kind)} ${tag}"><div class="section-heading">${icon(bus?'mixer':{vocal:'sung',instrumental:'instrument',audio:'audio'}[kind])}
      <span class="badge">${bus?'Bus':track.voice?'Vocal':track.instrument?'Instrumental':'Audio'}</span></div>
      <h3>${escape(track.name)}</h3><p class="quiet">${escape(track.bus||'Master sum')}</p>
      ${bus?'':p.schema_version===2&&!detail.protected?mixForm(track,group?.bus):`<dl class="facts"><div><dt>Production gain</dt><dd>${track.gain_db} dB</dd></div><div><dt>Pan</dt><dd>${track.pan}</dd></div></dl>
        <details><summary>Production effects</summary>${json(track.effects)}</details>`}
      ${file?button(icon('play')+' Audition stem','render-media',JSON.stringify({run:render.run,file,revision:render.revision})):''}</article>`;
  };
  return `<section class="workspace-section"><h2>Production mix</h2><p class="quiet">Saved settings. Render again to hear production changes.</p>
    <div class="channels">${tracks.map(t=>channel(t)).join('')}
    ${[...new Set([...tracks.map(t=>t.bus),...(p.vocal_ensembles||[]).map(group=>group.bus)])].map(bus=>channel({id:'bus-'+bus,name:bus},true)).join('')}</div>
    ${!tracks.length?'<p class="empty">Add musical tracks to see their mix settings.</p>':''}</section>`;
}

const abFile = r => r.audio.find(f=>f.group==='Masters'&&f.name.endsWith('.flac'))||r.audio.find(f=>f.group==='Masters'&&f.name.endsWith('.mp3'));
const abLabel = (r, performed) => `${r.run||'Project candidate'} · ${r.production?.name||'Legacy'}${performed?' · '+performed:''}`;

export function abMarkup(ab) {
  const slot=(i,name)=>ab.slots[i]?`<span class="badge">${name}</span> ${escape(ab.slots[i].label)}${Number.isFinite(ab.slots[i].lufs)?` · ${ab.slots[i].lufs.toFixed(1)} LUFS`:''}`:`<span class="badge">${name}</span> <span class="quiet">Choose a render below</span>`;
  const ready=ab.slots[0]&&ab.slots[1];
  return `<section class="surface ab-compare"><div class="section-heading"><h2>${icon('compare')} A/B comparison</h2><span class="badge">Temporary listening</span></div>
    <p>${slot(0,'A')}</p><p>${slot(1,'B')}</p>
    ${ready?`<div class="tools">${button(icon('play')+' Play both','ab-play')}${button(icon('stop')+' Stop','ab-stop')}
      <button type="button" data-action="ab-choose" data-value="0" aria-pressed="${ab.active===0}">Hear A</button>
      <button type="button" data-action="ab-choose" data-value="1" aria-pressed="${ab.active===1}">Hear B</button>
      <label><input type="checkbox" id="ab-match" ${ab.match?'checked':''} ${ab.matchable===false?'disabled':''}> Match loudness</label></div>
      <p class="quiet">Both renders play on one clock; switching changes only which one you hear. Matching lowers the louder render to the quieter one's measured integrated loudness and never boosts, so it cannot clip. Nothing is saved.${ab.matchable===false?' Loudness was not measured for both renders, so matching is unavailable.':''}</p>`:''}</section>`;
}

export function reviewMarkup(detail, production, jobs, jobRows, realization='', ab=null) {
  const p=detail.project;
  const renderCards=production.renders.map(r=>{
    const reportQuery=new URLSearchParams({project:p.id,...(r.run?{archive:r.run}:{})});
    const candidate=r.audio.find(f=>f.group==='Masters'&&f.name.endsWith('.mp3'));
    const media=f=>button(icon('play')+' '+escape(f.name),'render-media',JSON.stringify({run:r.run,file:f,revision:r.revision,source:r.source_revision,composition:r.composition}));
    const performed=r.performance?(r.performance==='neutral'?'Neutral performance':(p.performances||[]).find(item=>item.id===r.performance)?.name||'Removed Performance'):null;
    return `<article class="surface"><div class="section-heading"><h3>${escape(r.run||'Project candidate')}</h3>
      <span class="badge ${r.current?'good':''}">${stateLabel(r)}</span></div>
      <p class="quiet">${revisionLabel(r)}${performed?' · '+escape(performed):''} · ${icon('structure')} ${escape(r.production?.name||'Legacy')} · ${duration(r.duration)} · ${r.validation||'Validation evidence unavailable'}</p>
      ${!r.current&&r.outdated?.length?`<p class="quiet">Outdated: ${r.outdated.map(escape).join(', ')}${r.production_current?' · still current as an alternative render':''}</p>`:''}
      <dl class="facts production-facts">${r.loudness_mode?`<div><dt>Loudness</dt><dd>${escape(r.loudness_mode)}</dd></div>`:''}
        ${r.measured_headroom?`<div><dt>Mix peak</dt><dd class="${r.measured_headroom.clipping?'warning':''}">${r.measured_headroom.peak_dbfs.toFixed(1)} dBFS${r.measured_headroom.clipping?' (clips)':''}</dd></div>`:''}
        ${r.stage_reuse?`<div><dt>Stages</dt><dd>${r.stage_reuse.reused} reused · ${r.stage_reuse.computed} computed${r.stage_reuse.corrupt?` · ${r.stage_reuse.corrupt} recomputed after a failed check`:''}</dd></div>`:''}</dl>
      <div class="tools">${candidate?button(icon('play')+' Audition candidate','render-media',JSON.stringify({run:r.run,file:candidate,revision:r.revision,source:r.source_revision,composition:r.composition}),'primary'):''}
      ${r.audio.some(file=>file.group==='Stems'&&!file.name.startsWith('bus-'))?button('Monitor stems','run-monitor',r.run||'base'):''}
      ${abFile(r)?button(icon('compare')+' Use as A','ab-pick',JSON.stringify({slot:0,run:r.run,file:abFile(r),label:abLabel(r,performed),lufs:Number(r.loudness?.input_i)}))+
        button('Use as B','ab-pick',JSON.stringify({slot:1,run:r.run,file:abFile(r),label:abLabel(r,performed),lufs:Number(r.loudness?.input_i)})):''}
      ${r.report?`<a href="/review?${reportQuery}" target="_blank" rel="noopener">Production report ${icon('export')}</a>`:''}</div>
      <details><summary>Stems and audio files</summary><div class="record-list">${r.audio.map(media).join('')||'<p>No indexed audio files.</p>'}</div></details>
      ${r.loudness?`<details><summary>Technical loudness analysis</summary>${json(r.loudness)}</details>`:''}</article>`;
  }).join('');
  return `<div class="review-layout"><section class="surface review-state"><div><h2>Production review</h2>
    <p class="quiet">Creative r${p.revision} · ${detail.acceptance.length?'Acceptance recorded':'Pending artistic acceptance'}</p></div>
    ${detail.renderable?button('Render candidate','render-project','','primary'):''}</section>
    ${ab?abMarkup(ab):''}
    <section><h2>Render candidates</h2><div class="review-candidates">${renderCards||'<p class="empty">There are no recorded render candidates.</p>'}</div></section>
    ${realization}
    <section class="surface"><h2>Production activity</h2><div id="jobs">${jobRows(jobs,[{id:p.id,title:p.title}])}</div></section>
    <section class="surface"><h2>Retained vocal takes</h2>
      ${production.retained.length?production.retained.map(t=>`<details class="take-record"><summary>${escape(t.track)} · ${escape(t.voice)}
        <small>${t.choices.length} compatible ${t.choices.length===1?'take':'takes'}${t.historical&&t.historical.length?` · ${t.historical.length} retained for another intent`:''}</small></summary>
        ${t.take&&!detail.protected?`<div class="record-actions">${button('Stop using the selected take','unchoose-take',JSON.stringify({phrase:t.phrase}))}</div>`:''}
        ${t.choices.map((take,index)=>`<div class="record"><div>${icon('voice')}<span><strong>Take ${index+1}</strong>
          <small>${escape(take.slice(0,12))}${take===t.take?' · selected for production':''}</small></span></div>
          <div class="record-actions">${button('Audition take','retained-play',JSON.stringify({phrase:t.phrase,take,intent:t.intent}))}
          ${button('Take details','take-details',JSON.stringify({phrase:t.phrase,take}))}
          ${take!==t.take&&!detail.protected?button('Use in production','choose-take',JSON.stringify({phrase:t.phrase,take})):''}</div></div>
          <div data-take-info="${escape(take)}"></div>`).join('')}</details>`).join(''):'<p class="quiet">No compatible retained performances.</p>'}</section>
    <section class="surface"><h2>Sessions and access</h2>${detail.sessions.length?detail.sessions.map(session=>`<p>${escape(session)}</p>`).join('')+'<code>.studio/tools/open-ardour '+escape(p.id)+'</code>':'<p class="quiet">No exported session.</p>'}</section>
    </div>`;
}

export const projectSelect = (projects, active) =>
  `<label class="project-select"><span class="sr-only">Active project</span><select id="project" aria-label="Active project">${options(projects.map(p=>[p.id,p.title]),active)}</select></label>`;
