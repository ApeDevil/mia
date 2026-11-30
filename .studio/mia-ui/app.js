import {createCompositionEditor} from "/composition.js";
// SPDX-License-Identifier: GPL-3.0-or-later
const $ = id => document.getElementById(id);
const view = $('view'), inspector = $('inspector'), player = $('player');
player.volume = 0.18;
const tabs = ['Overview','Projects','Library','Atlas','Matrix','Lab','Experiments','Studio','Masters'];
const state = {tab:'Overview', project:null, selected:null, query:'', morphology:'', kind:'sound-object',
  sort:'name', band:'', x:'centroid', y:'attack', zoom:1, dx:0, dy:0, profile:'Electronic', last:null};
const session = fetch('/api/session').then(r=>r.json());
session.then(({version})=>{ $('app-version').textContent=version; }).catch(()=>{});
const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hz = n=>Number(n).toLocaleString('en',{maximumFractionDigits:1});
const audioURL = args => '/audio?'+new URLSearchParams(args);
const previewURL = take => audioURL({preview:take.key});
const button = (label, action, value='') => `<button type="button" data-action="${action}" data-value="${escape(value)}">${label}</button>`;
const options = (entries,current) => entries.map(([id,label])=>`<option value="${escape(id)}" ${id===current?'selected':''}>${escape(label)}</option>`).join('');
const metrics = p => `<div class="metrics"><span>Centroid</span><strong>${hz(p.centroid)} Hz</strong><span>Attack</span><strong>${Math.round(p.attack*1000)} ms</strong><span>Duration</span><strong>${p.duration.toFixed(2)} s</strong><span>RMS</span><strong>${(20*Math.log10(p.rms)).toFixed(1)} dBFS</strong><span>Persistence</span><strong>${Math.round(100*p.persistence)}%</strong></div>`;
const title = (name,intro) => `<div class="hero"><h1>${name}</h1><p class="intro">${intro}</p></div><div id="notice" role="status"></div>`;
const json = value=>`<pre>${escape(JSON.stringify(value,null,2))}</pre>`;
const chart = (take, kind='waveform') => {
  if (kind==='spectrogram') {
    const grid=take.profile.spectrogram_db;
    if(!grid)return '';
    return `<svg class="chart" viewBox="0 0 320 72" role="img" aria-label="Spectrogram, linear frequency and time">${grid.map((row,y)=>row.map((v,x)=>
      `<rect x="${x*320/row.length}" y="${69-y*3}" width="${320/row.length+.15}" height="3" fill="hsl(${200+(v+65)*2} 56% ${10+(v+65)*.8}%)"/>`).join('')).join('')}</svg>`;
  }
  if (kind==='spectrum') {
    const points=take.profile.spectrum.map((v,i)=>`${i*3.35},${58-Math.max(0,55+10*Math.log10(Math.max(v,1e-12)))}`).join(' ');
    return `<svg class="chart" viewBox="0 0 320 60" role="img" aria-label="Log frequency power, 20 Hz to 20 kHz"><polyline points="${points}" fill="none" stroke="#eebd81" stroke-width="2"/></svg>`;
  }
  return `<svg class="chart" viewBox="0 0 320 48" role="img" aria-label="Peak envelope waveform"><path d="M0 24H320" stroke="#323a40"/><path d="${take.profile.waveform.map(([a,b],i)=>`M${i*2.5} ${24-a*70}V${24-b*70}`).join('')}" stroke="#a8e4bf" stroke-width="1.7"/></svg>`;
};
async function op(operation, arguments_={}) {
  const {token}=await session;
  const response=await fetch('/api/operation',{method:'POST',headers:{'Content-Type':'application/json','X-Mia-Token':token},
    body:JSON.stringify({operation,arguments:arguments_})});
  const data=await response.json();
  if(!response.ok) throw Error(data.error);
  return data.result;
}
function notice(text,error=false) {
  const box=$('notice')||view;
  const message=document.createElement('p'); message.className=error?'error':'muted';
  message.textContent=text; box.replaceChildren(message);
}
function audition(name,url,take=null) {
  player.pause(); player.src=url; state.playback=take;
  $('playing').textContent=name; drawMonitor(); player.play().catch(e=>notice(e.message,true));
}
function drawMonitor() {
  const c=$('monitor'), ctx=c.getContext('2d'); ctx.clearRect(0,0,c.width,c.height);
  if(!state.playback) return;
  ctx.strokeStyle='#a8e4bf'; ctx.beginPath();
  state.playback.profile.waveform.forEach(([a,b],i)=>{
    const x=i*c.width/128;ctx.moveTo(x,18-a*45);ctx.lineTo(x,18-b*45);
  });
  ctx.stroke();
  if(player.duration){ctx.fillStyle='#eebd81';ctx.fillRect(c.width*player.currentTime/player.duration,0,2,c.height);}
}
player.addEventListener('timeupdate',drawMonitor);
$('stop').onclick=()=>{player.pause();if(player.src) player.currentTime=0;drawMonitor();};
function showInspector() {
  const s=state.selected;
  if(!s){inspector.innerHTML='<p class="label">Inspector</p><p class="muted">Select a sound or library resource.</p>';return;}
  if(!s.preview){inspector.innerHTML=`<p class="label">Resource</p><h2>${escape(s.name)}</h2>${json(s)}`;return;}
  const take=s.preview;
  inspector.innerHTML=`<p class="label">Sound object · ${escape(s.primitive)}</p><h2>${escape(s.name)}</h2>
  ${chart(take)}${metrics(take.profile)}<small>POWER SPECTRUM · 20 HZ–20 KHZ</small>${chart(take,'spectrum')}
  <div class="tools">${button('Audition','audition-selected')}${button('Open Lab','nav','Lab')}</div>
  <p class="muted">${escape(s.morphology)} · ${escape(s.rights)}${s.parent?' · derived from '+escape(s.parent):''}</p>
  <details><summary>Definition and provenance</summary><p>${escape(s.id)} · ${escape(take.engine)}</p><pre>${escape(take.source)}</pre>
  <p>Audio SHA-256</p><pre>${take.sha256}</pre></details>`;
}
async function select(id) {
  const found=state.items?.find(s=>s.id===id);
  state.selected=found && !found.preview ? found : await op('sound',{sound_id:id});
  showInspector();
  for(const el of view.querySelectorAll('[data-sound]')) el.classList.toggle('selected',el.dataset.sound===id);
  for(const el of view.querySelectorAll('.point')) el.setAttribute('fill',el.dataset.value===id?'#eebd81':'#a8e4bf');
}
async function loadLibrary() {
  state.items=await op('library',{query:state.query,morphology:state.morphology,kind:state.tab==='Library'?state.kind:'sound-object',sort:state.sort,band:state.band===''?null:Number(state.band)});
  fillLibrary();
}
function libraryControls() {
  return `<div class="tools"><label>Search <input id="query" type="search" value="${escape(state.query)}" placeholder="Name, tag, source"></label>
  <label>Morphology <select id="morphology">${options([['','All'],...['impulse','attack-decay','sustained','pulsating','swelling','evolving'].map(x=>[x,x])],state.morphology)}</select></label>
  ${state.tab==='Library'?`<label>Type <select id="kind">${options([['sound-object','Sound objects'],['primitive','Primitives'],['sample','Samples'],['instrument','Instruments'],['voice','Voices']],state.kind)}</select></label>`:''}
  <label>Energy band <select id="band">${options([['','All'],...['20–60','60–250','250–500','500–2k','2–4k','4–8k','8–20k'].map((x,i)=>[String(i),x+' Hz'])],state.band)}</select></label>
  <label>Sort <select id="sort">${options([['name','Name'],['centroid','Spectral centroid']],state.sort)}</select></label></div>`;
}
function soundCard(s) {
  if(s.entity_type==='voice'){
    const range=s.validated_pitch_midi?.join('–');
    return `<article class="card"><small>${escape(s.engine)} · ${escape(s.delivery.join(', '))} · ${escape(s.languages.join(', '))}</small>
      <h3>${escape(s.name)}</h3><p>${s.available?'Available':escape(s.availability_note)}</p>
      ${s.model_revision?`<p>Model ${escape(s.model_revision)}${range?` · tested MIDI bounds ${escape(range)}`:''}</p>`:''}
      <p>${escape(s.installation)}</p><p><a href="${escape(s.source)}" rel="noopener noreferrer">${escape(s.license)}</a>
      ${s.attribution?`<br>${escape(s.attribution)}`:''}</p>
      ${s.rights?`<p>${escape(s.rights.commercial_use)}</p>`:''}
      ${s.available?button('Audition','voice-audition',s.id):''}</article>`;
  }
  return `<article class="card ${s.id===state.selected?.id?'selected':''}" data-sound="${escape(s.id)}"><small>${escape(s.morphology||s.category||s.engine||s.kind||'Resource')}</small>
  <h3>${escape(s.name)}</h3>${s.preview?chart(s.preview)+`<small>${hz(s.preview.profile.centroid)} Hz centroid</small><br>`:''}
  ${button('Inspect','select',s.id)}${s.preview?button('Play','play',s.id):''}</article>`;
}
const dimensions = {centroid:'Centroid · Hz',bandwidth:'Bandwidth · Hz',rolloff:'85% rolloff · Hz',
  attack:'Attack · s',persistence:'Persistence · ratio',duration:'Duration · s',flatness:'Spectral flatness'};
function atlas(items) {
  const log = k=>['centroid','bandwidth','rolloff'].includes(k);
  const valid = (s,k)=>Number.isFinite(s.preview.profile[k])&&(!log(k)||s.preview.profile[k]>0);
  const shown = items.filter(s=>valid(s,state.x)&&valid(s,state.y));
  function bounds(key) {
    if(log(key))return [Math.log10(20),Math.log10(20000)];
    return [0,Math.max(.001,...shown.map(s=>s.preview.profile[key]))];
  }
  function fraction(key,v) {const [a,b]=bounds(key); return ((log(key)?Math.log10(v):v)-a)/(b-a);}
  function axis(key) {
    const [a,b]=bounds(key);
    return Array.from({length:6},(_,i)=>{const v=a+(b-a)*i/5;return log(key)?10**v:v;});
  }
  const posX = f=>60+(f-.5)*550*state.zoom+275+state.dx;
  const posY = f=>345-(f-.5)*285*state.zoom-142.5+state.dy;
  const gridX=axis(state.x).map(v=>{const x=posX(fraction(state.x,v));return x<60||x>610?'':`<path d="M${x} 60V345"/><text stroke="none" x="${x}" y="360" text-anchor="middle">${hz(v)}</text>`;}).join('');
  const gridY=axis(state.y).map(v=>{const y=posY(fraction(state.y,v));return y<60||y>345?'':`<path d="M60 ${y}H610"/><text stroke="none" x="54" y="${y+4}" text-anchor="end">${Number(v.toPrecision(3))}</text>`;}).join('');
  const dots=shown.map(s=>{const x=posX(fraction(state.x,s.preview.profile[state.x])), y=posY(fraction(state.y,s.preview.profile[state.y]));
    return x<60||x>610||y<60||y>345?'':`<circle class="point" tabindex="0" role="button" aria-label="${escape(s.name)}" data-action="select" data-value="${s.id}" fill="${s.id===state.selected?.id?'#eebd81':'#a8e4bf'}" cx="${x}" cy="${y}" r="6"><title>${escape(s.name)} · ${hz(s.preview.profile[state.x])}, ${hz(s.preview.profile[state.y])}</title></circle>`;}).join('');
  const selected=shown.find(s=>s.id===state.selected?.id);
  const neighbors=selected?shown.filter(s=>s!==selected).sort((a,b)=>dist(a)-dist(b)).slice(0,4):[];
  function dist(s){return [state.x,state.y].reduce((sum,k)=>sum+(fraction(k,s.preview.profile[k])-fraction(k,selected.preview.profile[k]))**2,0);}
  return `<div class="tools"><label>X <select id="axis-x">${options(Object.entries(dimensions),state.x)}</select></label>
  <label>Y <select id="axis-y">${options(Object.entries(dimensions),state.y)}</select></label>${button('Zoom +','zoom','1.3')}${button('Zoom −','zoom','0.77')}${button('Reset view','reset')}${button('←','pan','-35')}${button('→','pan','35')}${button('↑','pan-y','-25')}${button('↓','pan-y','25')}</div>
  <div class="surface atlas"><svg id="atlas" viewBox="0 0 640 388" aria-label="Measured sound atlas"><g stroke="#30373b" fill="#9ca9a6" font-size="10" stroke-width=".6">${gridX}${gridY}</g>
  <text x="60" y="43" fill="#a3a6aa" font-size="12">${dimensions[state.y]}</text>
  <text x="337" y="382" text-anchor="middle" fill="#a3a6aa" font-size="12">${dimensions[state.x]}${log(state.x)?' · log':''}</text>${dots}</svg></div>
  <p class="muted">${shown.length} classified points · ${items.length-shown.length} unavailable for selected axes</p>
  ${neighbors.length?`<div class="tools"><span>Nearby</span>${neighbors.map(s=>button(escape(s.name),'select',s.id)).join('')}</div>`:''}`;
}
function matrix(items) {
  const groups=['impulse','attack-decay','sustained','pulsating','swelling','evolving'];
  const labels=['20–60','60–250','250–500','500–2k','2–4k','4–8k','8–20k'];
  return `<p class="muted">Authored morphology × bands containing at least 20% of measured power. A sound can appear in several cells.</p>
  <div class="matrix"><table><thead><tr><th>Morphology</th>${labels.map(x=>`<th>${x} Hz</th>`).join('')}</tr></thead><tbody>
  ${groups.map(g=>`<tr><th>${g}</th>${labels.map((_,i)=>`<td>${items.filter(s=>s.morphology===g&&s.preview.profile.band_energy[i]>=.2).map(s=>button(escape(s.name),'select',s.id)).join('')||'·'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function fillLibrary() {
  const target=$('library-content');if(!target)return;
  const items=state.items||[];
  target.innerHTML=state.tab==='Atlas'?atlas(items):state.tab==='Matrix'?matrix(items):
    items.length?`<div class="grid">${items.map(soundCard).join('')}</div>`:'<p>No resources match these filters.</p>';
}
function lab() {
  const s=state.selected;
  if(!s?.preview)return '<p>Select a sound in the Library or Atlas first.</p>';
  const take=state.last?.id===s.id?state.last.preview:s.preview;
  const rows=Object.entries(s.parameter_schema).map(([key,r])=>{
    const value=take.parameters[key], log=r.scale==='log';
    const range=log?Math.log(value):value;
    return `<div class="param"><label for="parameter-${key}" title="${escape(r.description)}">${escape(key)} <small>${escape(r.unit)}</small></label>
    <input type="range" aria-label="${key} slider" data-param="${key}" data-log="${log}" min="${log?Math.log(r.min):r.min}" max="${log?Math.log(r.max):r.max}" step="any" value="${range}">
    <input id="parameter-${key}" name="${key}" type="number" min="${r.min}" max="${r.max}" step="${r.type==='integer'?1:'any'}" value="${value}"></div>`;
  }).join('');
  return `<p class="label">${escape(s.primitive)} → low-pass → envelope and gain → audio</p><h2>${escape(s.name)}</h2>
  <div class="grid"><article class="surface"><h3>Source</h3>${chart(s.preview)}${metrics(s.preview.profile)}${button('Play A','audition-selected')}</article>
  <article class="surface"><h3>Current preview</h3>${chart(take)}${chart(take,'spectrum')}${metrics(take.profile)}${button('Play B','play-lab')}</article></div>
  <form id="parameters">${rows}<button>Render preview</button></form>
  <form id="variant" class="tools"><label>Variant name <input name="name" required maxlength="100"></label><button>Save new variant</button></form>
  <details><summary>Rendered Faust source</summary><pre>${escape(take.source)}</pre></details>`;
}
function experimentCards(records) {
  return records.length?records.map(r=>`<section class="surface"><h2>${escape(r.source.name)} · ${escape(r.parameter)}</h2>
    <p class="muted">${escape(r.id)} · source ${escape(r.source.revision.slice(0,12))}</p><div class="grid">
    ${r.variants.map((v,i)=>`<article class="card"><h3>${escape(v.changes[r.parameter])}</h3>${chart(v.preview)}${chart(v.preview,'spectrogram')}${metrics(v.preview.profile)}${button('Compare audio','experiment-play',r.id+':'+i)}</article>`).join('')}</div></section>`).join(''):'<p>No sweeps recorded yet.</p>';
}
function timeline(p) {
  const section = s=>`<span class="section" style="left:${100*s.start/p.beats}%;width:${100*(s.end-s.start)/p.beats}%">${escape(s.name)}</span>`;
  return `<div class="timeline"><div class="row"><strong>Sections</strong><div class="lane">${p.sections.map(section).join('')}</div></div>
  ${p.tracks.map(t=>`<div class="row"><strong title="${escape(t.instrument)}">${escape(t.name)}</strong><div class="lane">${t.notes.map(n=>`<span class="note" title="MIDI ${n.pitch} · beat ${n.beat}" style="left:${100*n.beat/p.beats}%;width:${100*n.duration/p.beats}%;top:${28-(n.pitch%24)}px"></span>`).join('')}</div></div>`).join('')}</div>`;
}
const composition = createCompositionEditor({escape,op,notice,redraw:()=>navigate('Studio')});
function projectBody(detail, studioView) {
  const p=detail.project;
  return `<p class="label">${escape(p.id)} · Revision ${p.revision} · ${escape(p.project_type)}</p><h2>${escape(p.title)}</h2>
  <p>${p.tempo} BPM · ${escape(p.key)} · ${p.beats} quarter-note beats · ${p.tracks.length} tracks</p>
  ${studioView?(p.schema_version===2?"":timeline(p)):`<p>${escape(detail.description.split('\n').filter(Boolean).slice(0,3).join(' ').slice(0,700))}</p>`}
  <div class="tools">${detail.candidate?button(detail.render_stale?'Play stale candidate':'Play master candidate','project-play','Masters|'+detail.candidate):''}
  ${detail.rendered_revision?`<span>Rendered revision ${detail.rendered_revision}${detail.render_stale?' · stale':''}</span>`:''}
  ${studioView?(detail.renderable?button('Render isolated job','render-project'):'<button disabled>Render isolated job</button>'):button('Open Studio','nav','Studio')}</div>
  <details><summary>Audio, sessions and review</summary><div class="tools">${detail.audio.map(f=>button(escape(f.name),'project-play',f.group+'|'+f.name)).join('')}</div>
  <p>${detail.sessions.length?'Native sessions: '+detail.sessions.map(escape).join(', '):'No exported native session.'}</p>
  ${detail.sessions.length?`<pre>.studio/tools/open-ardour ${escape(p.id)}</pre>`:''}
  <p>${detail.review?`<a href="/review?project=${encodeURIComponent(p.id)}" target="_blank" rel="noopener">Open technical listening report</a>`:'No review yet.'}</p><p>Human acceptance: ${detail.acceptance.length?'recorded':'pending'}</p></details>
  <details><summary>Musical sources, tracks and used assets</summary>${json({sections:p.sections,instruments:p.instruments,tracks:p.tracks.map(t=>({name:t.name,notes:detail.execution_tracks.find(track=>track.id===t.id)?.notes?.length||0,instrument:t.instrument})),assets:detail.assets.filter(a=>p.instruments.some(i=>i.assets.includes(a.id))),experiments:detail.experiments})}</details>
  ${studioView?composition.render(detail):''}
  ${studioView&&p.schema_version===1&&!detail.protected?`<form id="add-sound" class="surface"><h3>Add sampler track</h3>
    <p class="muted">Select a sound in the Library or Atlas. Supply MIDI note events in quarter-note beats.</p>
    <p>${escape(state.selected?.name||'No sound selected')}</p><label>Note events<textarea name="notes">[{"beat":0,"duration":1,"pitch":60,"velocity":75}]</textarea></label>
    <p><label>Playback <select id="sampler-mode" name="sampler_mode">
      <option value="native">Native speed</option><option value="chromatic">Chromatic</option>
    </select></label></p>
    <fieldset id="sampler-tuning" hidden disabled>
      <legend>Chromatic reference</legend>
      <label>Root MIDI key <input type="number" name="root_key" min="0" max="127" step="1" required></label>
      <label>Tune (cents) <input type="number" name="tune_cents" min="-100" max="100" step="any" value="0" required></label>
      <p class="muted">Enter a known root key. Positive cents raise playback pitch.</p>
    </fieldset>
    <button ${state.selected?.preview?'':'disabled'}>Add selected sound</button></form>`:''}`;
}
function jobCards(jobs) {
 return jobs.length?jobs.map(j=>`<article class="card"><small>${escape(j.state)}${state.detail?.project.id===j.project && state.detail.revision!==j.source?' · stale revision':''}</small><h3>${escape(j.project)} · r${j.revision}</h3>
   <p>${escape(j.error||j.id)}</p>${j.analysis?`<p>${escape(j.analysis.loudness.input_i)} LUFS · ${escape(j.analysis.loudness.input_tp)} dBTP</p>`:''}
   ${j.candidate?button('Audition job','play-job',j.id):''}</article>`).join(''):'<p class="muted">No Mia production jobs yet.</p>';
}
async function navigate(tab) {
  state.tab=tab; if(tab!=='Studio')showInspector(); const turn=state.turn=(state.turn||0)+1;
  $('nav').innerHTML=tabs.map(t=>`<button type="button" data-action="nav" data-value="${t}" aria-current="${tab===t}">${t}</button>`).join('');
  const subtitles={Overview:'Where sound becomes music.',Projects:'The authoritative projects and their production history.',
    Library:'Browse reusable sound, synthesis definitions and recorded material.',Atlas:'Explore sound by measured spectral and temporal coordinates.',
    Matrix:'Compare authored shapes against measured energy bands.',Lab:'Shape a sound, render through Faust, and compare it with the source.',
    Experiments:'Compare controlled changes against a preserved source revision.',Studio:'Arrange and render from the authoritative project timeline.',
    Masters:'Finished recordings with explicit human acceptance.'};
  view.innerHTML=title(tab==='Overview'?'The architecture<br>of sound':tab,subtitles[tab]);
  const area=document.createElement('div');view.append(area);
  try {
    if(['Library','Atlas','Matrix'].includes(tab)){
      area.innerHTML=libraryControls()+'<div id="library-content"><p>Loading measured profiles…</p></div>';
      await loadLibrary();
    } else if(tab==='Lab')area.innerHTML=lab();
    else if(tab==='Experiments'){
      state.experiments=await op('experiments'); if(turn!==state.turn)return;
      area.innerHTML=`<form id="sweep" class="tools"><span>${escape(state.selected?.name||'Select a source sound')}</span>
        <label>Parameter <select name="parameter">${options(Object.keys(state.selected?.parameter_schema||{}).map(k=>[k,k]),'cutoff')}</select></label>
        <label>Values <input name="values" value="700,1600,4200" required></label><button ${state.selected?.preview?'':'disabled'}>Run sweep</button></form>`+experimentCards(state.experiments);
    } else if(tab==='Projects'||tab==='Studio'){
      const [projects, profiles]=await Promise.all([op('projects'),op('profiles')]);
      if(turn!==state.turn)return;
      state.project=projects.some(project=>project.id===state.project)?state.project:projects[0]?.id;
      state.detail=state.project?await op('project',{project_id:state.project}):null;
      if(turn!==state.turn)return;
      const studioView=tab==='Studio';
      area.innerHTML=`<div class="tools"><label>Project <select id="project">${options(projects.map(p=>[p.id,p.id+' · '+p.title]),state.project)}</select></label>
      ${studioView?`<label>Profile <select id="profile">${options(Object.keys(profiles).map(k=>[k,k]),state.profile)}</select></label>`:''}</div>
      ${studioView?`<div class="tools">${profiles[state.profile].map(t=>button(t,'nav',t)).join('')}</div>`:''}
      ${state.detail?projectBody(state.detail,studioView):'<p>No projects yet. Create a draft in Projects to begin.</p>'}${studioView?'<div id="jobs" class="grid"></div>':
      '<form id="create" class="tools"><label>ID <input name="id" required placeholder="MP-003"></label><label>Title <input name="title" required></label><label>Kind <select name="kind"><option>composition</option><option>soundscape</option><option>experimental</option><option>sound-design</option><option>soundtrack</option></select></label><button>Create draft</button></form>'}`;
      if(studioView) {
        const panel=composition.inspector(state.detail);
        if(panel)inspector.innerHTML=panel;
        else showInspector();
        await updateJobs();
      }
    } else if(tab==='Masters'){
      const masters=await op('masters');if(turn!==state.turn)return;
      area.innerHTML=masters.length?masters.map(m=>`<article class="card"><h2>${escape(m.title)}</h2><p>${escape(m.project)} · r${m.revision} · ${m.intact?'Verified copy':'Integrity check required'}</p><pre>${escape(m.path)}</pre>${m.intact?button('Play accepted master','play-master',m.path.split('/').at(-1)):''}</article>`).join(''):
        '<article class="surface"><h2>No accepted masters yet</h2><p>Open Projects to audition a master candidate.</p></article>';
    } else {
      const [projects,sweeps,coverage,jobs,recent]=await Promise.all([op('projects'),op('experiments'),op('coverage'),op('jobs'),op('recent_sounds')]);
      if(turn!==state.turn)return;state.jobs=jobs;
      area.innerHTML=`<div class="grid"><article class="surface"><p class="label">Projects</p>
      ${projects.length?projects.map(p=>`<h3>${escape(p.title)}</h3>${button('Open project','open-project',p.id)}`).join(''):'<p>Create your first draft in Projects.</p>'}</article>
      <article class="surface"><p class="label">Sound Library</p><h2>${coverage.count} sound objects</h2><p>${Object.keys(coverage.generators).length} synthesis primitives · Faust / DawDreamer</p>${button('Explore Atlas','nav','Atlas')}${recent.map(s=>button(escape(s.name),'select',s.id)).join('')}</article>
      <article class="surface"><p class="label">Experiments</p><h2>${sweeps.length} saved sweeps</h2>${sweeps.slice(0,3).map(s=>`<p>${escape(s.source.name)} · ${escape(s.parameter)}</p>`).join('')}${button('Compare sweeps','nav','Experiments')}</article></div>
      <h2 style="margin-top:20px">Production jobs</h2><div class="grid">${jobCards(jobs)}</div>`;
    }
  } catch(e){if(turn===state.turn)notice(e.message,true);}
}
async function updateJobs() {
  const jobs=await op('jobs');state.jobs=jobs;
  if($('jobs'))$('jobs').innerHTML=jobCards(jobs.filter(j=>j.project===state.project));
}
const formValues = form => Object.fromEntries(new FormData(form));
function changes(){return Object.fromEntries(Object.entries(formValues($('parameters'))).map(([k,v])=>[k,Number(v)]));}
const actions = {
  composition:(_,button)=>composition.command(button,state.detail),
  nav:navigate, select:async id=>{await select(id);if(state.tab==='Atlas')fillLibrary();},
  play:async id=>{await select(id);actions['audition-selected']();},
  'voice-audition':async id=>{const result=await op('voice_audition',{voice_id:id});audition(result.name,audioURL(result.audio));},
  'audition-selected':()=>audition(state.selected.name,previewURL(state.selected.preview),state.selected.preview),
  'play-lab':()=>{const s=state.selected;const take=state.last?.id===s.id?state.last.preview:s.preview;audition(s.name+' · preview',previewURL(take),take);},
  zoom:value=>{state.zoom=Math.max(.6,Math.min(8,state.zoom*Number(value)));fillLibrary();},
  pan:value=>{state.dx+=Number(value);fillLibrary();},'pan-y':value=>{state.dy+=Number(value);fillLibrary();},
  reset:()=>{state.zoom=1;state.dx=state.dy=0;fillLibrary();},
  'experiment-play':value=>{const [id,i]=value.split(':');const exp=state.experiments.find(e=>e.id===id);const v=exp.variants[i];audition(exp.source.name+' · '+v.changes[exp.parameter],v.audio?audioURL(v.audio):previewURL(v.preview),v.preview);},
  'open-project':id=>{state.project=id;return navigate('Projects');},
  'project-play':value=>{const [group,name]=value.split('|');audition(name,audioURL({project:state.project,group,name}));},
  'render-project':async()=>{await op('render',{project_id:state.project});await updateJobs();},
  'play-master':id=>audition(id,audioURL({master:id})),
  'play-job':id=>{const job=state.jobs.find(j=>j.id===id);audition(job.candidate,audioURL({run:id,project:job.project}));}
};
document.addEventListener('click',async e=>{
  const el=e.target.closest('[data-action]');if(!el)return;
  try{await actions[el.dataset.action](el.dataset.value,el);}catch(err){notice(err.message,true);}
});
document.addEventListener('keydown',e=>{if(e.target.matches('.point')&&(e.key==='Enter'||e.key===' ')){e.preventDefault();e.target.dispatchEvent(new MouseEvent('click',{bubbles:true}));}});
document.addEventListener('change',async e=>{
  if(['compose-snap','compose-pattern-revision'].includes(e.target.id)){await composition.change(e.target);return;}
  if(e.target.id==='sampler-mode'){
    const tuning=$('sampler-tuning');
    tuning.hidden=tuning.disabled=e.target.value!=='chromatic';
    return;
  }
  const keys={morphology:'morphology',kind:'kind',sort:'sort',band:'band','axis-x':'x','axis-y':'y',project:'project',profile:'profile'};
  const key=keys[e.target.id];if(!key)return;state[key]=e.target.value;
  try{if(['x','y'].includes(key))fillLibrary();else if(['project','profile'].includes(key))await navigate(state.tab);else await loadLibrary();}
  catch(err){notice(err.message,true);}
});
let search;
document.addEventListener('input',e=>{
  if(e.target.id==='query'){state.query=e.target.value;clearTimeout(search);search=setTimeout(()=>loadLibrary().catch(err=>notice(err.message,true)),170);}
  if(e.target.dataset.param){const el=e.target,v=el.dataset.log==='true'?Math.exp(Number(el.value)):Number(el.value);
    const target=$('parameter-'+el.dataset.param);target.value=target.step==='1'?Math.round(v):Number(v.toPrecision(5));}
});
document.addEventListener('submit',async e=>{
  e.preventDefault();const form=e.target, formId=form.getAttribute('id'), values=formValues(form), s=state.selected;
  const submit=form.querySelector('button');if(submit)submit.disabled=true;
  try{
    if(form.dataset.composeForm) await composition.submit(form,state.detail);
    if(formId==='parameters'){const preview=await op('preview',{sound_id:s.id,changes:changes()});state.last={id:s.id,preview};await navigate('Lab');}
    if(formId==='variant'){state.selected=await op('variant',{sound_id:s.id,name:values.name,changes:changes(),revision:s.revision});showInspector();await navigate('Lab');notice('Variant saved.');}
    if(formId==='sweep'){await op('sweep',{sound_id:s.id,parameter:values.parameter,values:values.values.split(',').map(Number)});await navigate('Experiments');}
    if(formId==='create'){const result=await op('create',values);state.project=result.project;await navigate('Projects');}
    if(formId==='add-sound'){
      const samplePitch=values.sampler_mode==='chromatic'
        ? {mode:'chromatic',root_key:Number(values.root_key),tune_cents:Number(values.tune_cents)}
        : {mode:'native'};
      await op('add_sound',{project_id:state.project,revision:state.detail.revision,sound_id:s.id,
        notes:JSON.parse(values.notes),sample_pitch:samplePitch});
      await navigate('Studio');
    }
  }catch(err){notice(err.message,true);}finally{if(submit)submit.disabled=false;}
});
setInterval(()=>{if(state.tab==='Studio'&&state.jobs?.some(j=>j.state==='running'))updateJobs().catch(()=>{});},2500);
showInspector();navigate('Overview');
