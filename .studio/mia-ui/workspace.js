// SPDX-License-Identifier: GPL-3.0-or-later
import {button, iconButton, escape, icon, json, notesHTML, options, familyClass, tagClass} from '/ui.js';

const labelType=value=>escape((value||'Project').replaceAll('-',' '));
export const duration = seconds => Number.isFinite(seconds) ? `${Math.floor(seconds/60)}:${String(Math.floor(seconds%60)).padStart(2,'0')}` : '—';
const stateLabel = render => render.revision == null ? 'No render' : render.current ? 'Current render' : render.source_known ? 'Earlier render' : 'Alignment unverified';
const revisionLabel = render => render.revision == null ? 'Render revision unknown' : `Rendered r${render.revision}`;
const playCandidate = project => project.candidate?iconButton('play','Audition','catalog-play',project.id):'';
const projectActions = project => `<div class="record-actions">${iconButton('arrangement','Open Studio','open-studio',project.id,'primary')}
  ${iconButton('inspect','Details','open-project',project.id)}${playCandidate(project)}</div>`;
const facts = project => `<div class="project-facts"><span>${project.tempo} BPM</span><span>${escape(project.key)}</span>
  <span>${duration(project.render.duration??project.musical_duration)}</span><span>${project.instrumental} instrumental · ${project.vocal} vocal</span></div>`;

export function projectDirectory(projects, filter, order, format, active) {
  const match=filter.trim().toLocaleLowerCase();
  const shown=projects.filter(p=>[p.title,p.type,p.id].some(value=>value.toLocaleLowerCase().includes(match)));
  shown.sort(order==='recent'?(a,b)=>b.revision-a.revision||a.title.localeCompare(b.title):(a,b)=>a.title.localeCompare(b.title));
  if(!shown.length)return '<p class="empty">No projects match your search.</p>';
  return `<div class="project-directory ${format==='list'?'directory-list':''}">
    ${shown.map(p=>`<article class="project-tile ${p.id===active?'selected':''}">
      <div class="project-tile-head"><div class="project-icon">${icon(p.vocal?'sung':'arrangement')}</div>
      <span class="badge ${p.render.current?'good':''}">${stateLabel(p.render)}</span></div>
      <div><p class="quiet project-kind">${escape(p.id)} · ${labelType(p.type)}</p><h2>${escape(p.title)}</h2></div>
      ${facts(p)}<p class="quiet">Creative r${p.revision} · ${revisionLabel(p.render)}${p.render.validation?' · '+p.render.validation:''}</p>
      ${projectActions(p)}</article>`).join('')}</div>`;
}

// The former Home's "continue working" shortcut, compacted into the Projects heading.
export function continueStrip(projects, recently) {
  const byId=new Map(projects.map(p=>[p.id,p]));
  const recent=recently.map(id=>byId.get(id)).find(Boolean);
  if(!recent)return '';
  return `<div class="continue-strip"><span class="quiet">Continue</span><strong title="${escape(recent.title)}">${escape(recent.title)}</strong>
    <small class="quiet">r${recent.revision}</small>${iconButton('arrangement','Open Studio','open-studio',recent.id)}</div>`;
}

export function projectDetails(detail, className='') {
  const p=detail.project;
  return `<section class="surface ${className}"><div class="section-heading"><div><p class="eyebrow">${escape(p.id)} · ${labelType(p.project_type)}</p><h2>${escape(p.title)}</h2></div>
    <span class="badge">${detail.acceptance.length?'Acceptance recorded':'Pending artistic acceptance'}</span></div>
    <div class="project-facts"><span>${p.tempo} BPM</span><span>${escape(p.key)}</span><span>${p.tracks.length} instrumental · ${p.vocal_tracks?.length||0} vocal${p.audio_tracks?.length?' · '+p.audio_tracks.length+' audio':''}</span><span>Creative r${p.revision}</span></div>
    <div class="notes">${notesHTML(detail.description)||'<p class="quiet">No project notes.</p>'}</div>
    <div class="tools">${iconButton('arrangement','Open Studio','open-studio',p.id,'primary')}${iconButton('review','Open Review','studio-mode','Review')}
    ${detail.candidate?iconButton('play','Audition candidate','project-play','Masters|'+detail.candidate):''}</div>
    <details><summary>Sources, sessions and technical provenance</summary>${json({instruments:p.instruments,assets:detail.assets.filter(a=>p.instruments.some(i=>i.assets.includes(a.id))||(p.audio_clips||[]).some(c=>c.asset===a.id)),sessions:detail.sessions,experiments:detail.experiments})}</details></section>`;
}

export function mixForm(track, inheritedBus) {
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

// Two decoded masters as aligned peak envelopes on one time axis (drawn from the audio being compared).
function waveCompare(ab) {
  const W=600, H=44, length=Math.max(ab.waves[0].seconds,ab.waves[1].seconds)||1;
  const shape=(wave,row)=>{const mid=row*H+H/2, n=wave.peaks.length, scale=wave.seconds/length*W/n;
    return 'M'+wave.peaks.map((v,i)=>`${(i*scale).toFixed(1)},${(mid-v*H/2).toFixed(1)}`).join('L')+'L'+wave.peaks.map((v,i)=>[i,v]).reverse().map(([i,v])=>`${(i*scale).toFixed(1)},${(mid+v*H/2).toFixed(1)}`).join('L')+'Z';};
  return `<figure class="wave-compare"><svg viewBox="0 0 ${W} ${2*H+4}" role="img" aria-label="Peak envelopes of A (top) and B (bottom) on one time axis">
    <path class="wave ${ab.active===0?'active':''}" d="${shape(ab.waves[0],0)}"/><path class="wave ${ab.active===1?'active':''}" transform="translate(0 4)" d="${shape(ab.waves[1],1)}"/></svg>
    <figcaption class="quiet">A above, B below; ${length.toFixed(1)} s. Envelopes are sample peaks of the decoded masters, before loudness matching.</figcaption></figure>`;
}

export function abMarkup(ab) {
  const slot=(i,name)=>ab.slots[i]?`<span class="badge">${name}</span> ${escape(ab.slots[i].label)}${Number.isFinite(ab.slots[i].lufs)?` · ${ab.slots[i].lufs.toFixed(1)} LUFS`:''}`:`<span class="badge">${name}</span> <span class="quiet">Choose a render below</span>`;
  const ready=ab.slots[0]&&ab.slots[1];
  return `<section class="surface ab-compare"><div class="section-heading"><h2>${icon('compare')} A/B comparison</h2><span class="badge">Temporary listening</span></div>
    <p>${slot(0,'A')}</p><p>${slot(1,'B')}</p>
    ${ready?`<div class="tools">${button(icon('play')+' Play both','ab-play')}${button(icon('stop')+' Stop','ab-stop')}
      <button type="button" data-action="ab-choose" data-value="0" aria-pressed="${ab.active===0}">Hear A</button>
      <button type="button" data-action="ab-choose" data-value="1" aria-pressed="${ab.active===1}">Hear B</button>
      <label data-doc="review.match-loudness"><input type="checkbox" id="ab-match" ${ab.match?'checked':''} ${ab.matchable===false?'disabled':''}> Match loudness</label></div>
      ${ab.waves?.every(Boolean)?waveCompare(ab):''}
      ${ab.matchable===false?'<p class="quiet">Loudness was not measured for both renders, so matching is unavailable.</p>':''}`:''}</section>`;
}

export function renderCandidates(detail, production) {
  const p=detail.project;
  const performanceName=r=>r.performance?(r.performance==='neutral'?'Neutral':(p.performances||[]).find(item=>item.id===r.performance)?.name||'Removed Performance'):'Neutral';
  const base=r=>`${r.production?.name||'Legacy'} · ${performanceName(r)}`;
  const seen=new Map();
  const named=production.renders.map(r=>{const key=base(r)+' r'+(r.revision??'?');const n=(seen.get(key)||0)+1;seen.set(key,n);return [r,n];});
  const label=(r,n)=>`${base(r)} · r${r.revision??'?'}${seen.get(base(r)+' r'+(r.revision??'?'))>1?' #'+n:''}`;
  const num=(value,digits=1)=>Number.isFinite(value)?value.toFixed(digits):'—';
  const order=named.slice().sort(([a],[b])=>(b.current-a.current)||(b.production_current-a.production_current)||((b.revision??-1)-(a.revision??-1)));
  return order.map(([r,n])=>{
    const reportQuery=new URLSearchParams({project:p.id,...(r.run?{archive:r.run}:{})});
    const candidate=r.audio.find(f=>f.group==='Masters'&&f.name.endsWith('.mp3'));
    const media=f=>button(icon('play')+' '+escape(f.name),'render-media',JSON.stringify({run:r.run,file:f,revision:r.revision,source:r.source_revision,composition:r.composition}));
    const m=r.master_measurement||{};
    const status=r.current?'<span class="badge good">Current</span>':r.production_current?`<span class="badge good" title="Current for its own Performance and Production">Current alternative</span>${r.outdated?.length?`<small class="quiet"> ${r.outdated.map(escape).join(', ')}</small>`:''}`
      :`<span class="badge historical">Outdated</span>${r.outdated?.length?`<small class="quiet"> ${r.outdated.map(escape).join(', ')}</small>`:''}`;
    const targets=(m.compliance||[]).length?m.compliance.map(row=>`<span class="badge ${row.met?'good':'warning'}" title="${escape(row.target)}">${row.met?'Met':'Missed'} ${row.target==='true_peak_dbtp'?'TP':'LUFS'}</span>`).join(' ')
      :m.feasibility==='not-requested'?'<span class="quiet">No target</span>':'<span class="quiet">—</span>';
    const name=label(r,n), lufs=Number(m.integrated_lufs??r.loudness?.input_i);
    const pick=slot=>abFile(r)?button(slot?'B':'A','ab-pick',JSON.stringify({slot,run:r.run,file:abFile(r),label:name,lufs})):'';
    const facts=`<dl class="facts">
          <div><dt>Render</dt><dd><code>${escape(r.run||'project render folder')}</code></dd></div>
          <div><dt>Revision</dt><dd>${revisionLabel(r)} · ${duration(r.duration)}</dd></div>
          <div><dt>Validation</dt><dd>${r.validation||'Evidence unavailable'}</dd></div>
          <div><dt>Loudness stage</dt><dd>${escape(r.loudness_mode||'—')}${m.feasibility&&m.feasibility!=='not-requested'?' · '+escape(m.feasibility):''}</dd></div>
          ${r.stage_reuse?`<div><dt>Realizations</dt><dd>${r.stage_reuse.reused} stages reused · ${r.stage_reuse.computed} computed${r.stage_reuse.corrupt?` · ${r.stage_reuse.corrupt} recomputed after a failed check`:''}</dd></div>`:''}
          ${r.charts&&r.charts!=='available'?`<div><dt>Charts</dt><dd>${r.charts==='pending'?'Being drawn; the audio and measurements are ready'
            :r.charts==='error'?'Could not be drawn; audio and measurements are not affected':'Not drawn for this render'}
            ${r.charts==='pending'?'':iconButton('render','Draw charts','draw-charts',r.run||'base')}</dd></div>`:''}
          ${r.measured_headroom?`<div><dt>Mix peak</dt><dd>${num(r.measured_headroom.peak_dbfs)} dBFS${r.measured_headroom.clipping?' (float over 0 dBFS)':''}</dd></div>`:''}</dl>
          ${r.report?`<a href="/review?${reportQuery}" target="_blank" rel="noopener">Production report ${icon('export')}</a>`:''}
          <div class="record-list">${r.audio.map(media).join('')||'<p>No indexed audio files.</p>'}</div>
          ${r.loudness?`<details><summary>Loudness normalization log</summary>${json(r.loudness)}</details>`:''}`;
    const play=candidate?button(icon('play')+'<span class="sr-only"> Play '+escape(name)+'</span>','render-media',JSON.stringify({run:r.run,file:candidate,revision:r.revision,source:r.source_revision,composition:r.composition})):'';
    const stems=r.audio.some(file=>file.group==='Stems'&&!file.name.startsWith('bus-'))?iconButton('mixer','Stems','run-monitor',r.run||'base'):'';
    return {render:r,name,status,targets,facts,play,pick,stems,measured:m,num,
      clipped:m.clipped?' <span class="badge warning">Clipped samples</span>':''};
  });
}

export function reviewMarkup(detail, production, jobs, jobRows, realization='', ab=null) {
  const p=detail.project;
  const rows=renderCandidates(detail,production).map(({render:r,name,status,targets,facts,play,pick,stems,measured:m,num,clipped})=>
    `<tr class="${r.current||r.production_current?'':'historical-row'}"><th scope="row"><span class="candidate-name">${escape(name)}</span>
        <details class="candidate-details"><summary>Details</summary>${facts}</details></th>
      <td>${status}</td><td class="num">${num(m.integrated_lufs)}</td><td class="num">${num(m.true_peak_dbtp)}</td><td class="num">${num(m.loudness_range_lu)}</td>
      <td class="num">${num(m.peak_to_loudness_ratio_db)}</td><td class="num">${num(m.correlation,2)}</td><td>${targets}${clipped}</td>
      <td class="row-actions">${play}
        ${pick(0)}${pick(1)}${stems}</td></tr>`).join('');
  const renderCards=rows?`<div class="table-scroll"><table class="review-table"><caption class="sr-only">Render candidates with delivery measurements</caption>
    <thead><tr><th scope="col">Candidate</th><th scope="col">Status</th><th scope="col" class="num">Integrated LUFS</th><th scope="col" class="num">True peak dBTP</th>
    <th scope="col" class="num">LRA LU</th><th scope="col" class="num">PLR dB</th><th scope="col" class="num">Correlation</th><th scope="col">Targets</th><th scope="col">Listen</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`:'';
  return `<div class="review-layout"><section class="surface review-state"><div><h2>Production review</h2>
    <p class="quiet">Creative r${p.revision} · ${acceptanceLabel(detail)}</p></div>
    ${detail.renderable?(detail.current_candidate?iconButton('render','Render again','render-project'):iconButton('render','Render candidate','render-project','','primary')):''}</section>
    ${ab?abMarkup(ab):''}
    <section class="surface"><h2>Render candidates</h2>${renderCards||'<p class="empty">There are no recorded render candidates.</p>'}</section>
    ${realization}
    <section class="surface"><h2>Production activity</h2><div id="jobs">${jobRows(jobs,[{id:p.id,title:p.title}])}</div></section>
    <section class="surface"><h2>Retained vocal takes</h2>${retainedTakes(detail,production)}</section>
    <section class="surface"><h2>Sessions and access</h2>${sessionsMarkup(detail)}</section>
    </div>`;
}

const acceptanceLabel=detail=>detail.acceptance.length?'Acceptance recorded':'Pending artistic acceptance';

function retainedTakes(detail, production) {
  return production.retained.length?production.retained.map(t=>`<details class="take-record"><summary>${escape(t.track)} · ${escape(t.voice)}
        <small>${t.choices.length} compatible ${t.choices.length===1?'take':'takes'}${t.historical&&t.historical.length?` · ${t.historical.length} retained for another intent`:''}</small></summary>
        ${t.take&&!detail.protected?`<div class="record-actions">${button('Stop using the selected take','unchoose-take',JSON.stringify({phrase:t.phrase}))}</div>`:''}
        ${t.choices.map((take,index)=>`<div class="record"><div>${icon('sung')}<span><strong>Take ${index+1}</strong>
          <small>${escape(take.slice(0,12))}${take===t.take?' · selected for production':''}</small></span></div>
          <div class="record-actions">${iconButton('play','Audition take','retained-play',JSON.stringify({phrase:t.phrase,take,intent:t.intent}))}
          ${button('Take details','take-details',JSON.stringify({phrase:t.phrase,take}))}
          ${take!==t.take&&!detail.protected?button('Use in production','choose-take',JSON.stringify({phrase:t.phrase,take})):''}</div></div>
          <div data-take-info="${escape(take)}"></div>`).join('')}</details>`).join(''):'<p class="quiet">No compatible retained performances.</p>';
}

function sessionsMarkup(detail) {
  return detail.sessions.length?detail.sessions.map(session=>`<p>${escape(session)}</p>`).join('')+'<code>.studio/tools/open-ardour '+escape(detail.project.id)+'</code>':'<p class="quiet">No exported session.</p>';
}

export function reviewInspector({detail, production, jobs, jobRows, understanding='', ab=null, state, open={}}) {
  const p=detail.project;
  const section=(key,title,body,extra='')=>`<details class="review-section" data-review-section="${key}" ${open[key]??key==='render'?'open':''}>
    <summary><span>${title}</span>${extra}</summary><div class="review-section-body">${body}</div></details>`;
  const entries=renderCandidates(detail,production);
  const shown=entries.find(entry=>entry.render.current)||entries[0];
  const numbers=entry=>{const m=entry.measured;return `<span class="num">${entry.num(m.integrated_lufs)} LUFS · ${entry.num(m.true_peak_dbtp)} dBTP</span>`;};
  const renderBody=`<p class="review-render-state"><span class="badge ${state.tone}" data-render-state="${state.state}" title="${escape(state.title)}">${escape(state.label)}</span>
      <small class="quiet">Creative r${p.revision} · ${acceptanceLabel(detail)}</small></p>
    ${state.error?`<p class="error">${escape(state.error)}</p>`:''}
    ${shown?`<div class="review-shown"><strong>${escape(shown.name)}</strong> ${shown.status}<p class="quiet">${numbers(shown)} ${shown.targets}${shown.clipped}</p>
      <div class="facts-compact">${shown.facts}</div></div>`:'<p class="empty">There are no recorded render candidates.</p>'}`;
  const list=entries.length?`<ul class="review-candidates">${entries.map(entry=>`<li class="${entry.render.current||entry.render.production_current?'':'historical-row'}">
      <div class="review-candidate-head"><span class="candidate-name">${escape(entry.name)}</span>${entry.status}</div>
      <div class="review-candidate-row"><small class="quiet">${numbers(entry)}</small><span class="row-actions">${entry.play}${entry.pick(0)}${entry.pick(1)}${entry.stems}</span></div>
      <details class="candidate-details"><summary>Details</summary>${entry.facts}</details></li>`).join('')}</ul>`:'<p class="empty">There are no recorded render candidates.</p>';
  const retainedCount=production.retained.reduce((n,t)=>n+t.choices.length,0);
  return `<div class="review-inspector" data-area="review">
    ${section('render','Render',renderBody)}
    ${ab&&(ab.slots[0]||ab.slots[1])?abMarkup(ab):''}
    ${section('renders','Renders',list,`<small class="quiet">${entries.length}</small>`)}
    ${section('activity','Production activity',`<div id="jobs">${jobRows(jobs,[{id:p.id,title:p.title}])}</div>`)}
    ${section('performances','Retained performances',retainedTakes(detail,production),`<small class="quiet">${retainedCount}</small>`)}
    ${section('analysis','Realization and evidence',understanding)}
    ${section('sessions','Sessions and access',sessionsMarkup(detail))}</div>`;
}

export const projectSelect = (projects, active) =>
  `<label class="project-select"><span class="sr-only">Active project</span><select id="project" aria-label="Active project">${options(projects.map(p=>[p.id,p.title]),active)}</select></label>`;
