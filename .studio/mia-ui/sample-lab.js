// SPDX-License-Identifier: GPL-3.0-or-later
import {escape} from "/ui.js";

const number=(name,label,value)=>`<label>${label} <input required name="${name}" type="number" step="1" min="0" value="${value}"></label>`;
const text=(name,label)=>`<label>${label} <input required name="${name}"></label>`;
const commands=['trim','reverse','gain','fade-in','fade-out','resample','channels','repeat'];
const defaults={trim:{start:0,end:1},reverse:{},gain:{db:-3},'fade-in':{frames:240},
  'fade-out':{frames:240},resample:{rate:48000},channels:{channels:2},repeat:{count:2,crossfade_frames:0}};

export async function mountSampleLab(root, {op, token, projects, project, assetId, chooseProject, audition, openStudio, chart}) {
  root.innerHTML=`<label>Project <select name="owner"><option value="">Select a project</option>${projects.map(p=>
    `<option value="${escape(p.id)}" ${p.id===project?'selected':''}>${escape(p.title||p.id)}</option>`).join('')}</select></label>
    <p role="status" class="muted" data-message></p><div data-sample-body></div>`;
  const message=root.querySelector('[data-message]'), body=root.querySelector('[data-sample-body]');
  const owner=root.querySelector('[name=owner]');
  let asset, wave, measured, recipe=[], selection, file, busy=false, gesture;
  const args=()=>({project_id:owner.value,asset_id:asset.id,expected:asset.sha256});
  const send=async(task)=>{
    if(busy)return;
    busy=true;
    message.textContent='Working…';
    try{message.textContent=await task()||'';}catch(error){message.textContent=error.message;}finally{busy=false;}
  };
  const handlers={
    async load(id) {
      asset=id?await op('audio_list',{project_id:owner.value}).then(rows=>rows.find(a=>a.id===id)):null;
      wave=null; measured=null; recipe=[]; selection=asset?[0,asset.frames]:null;
      if(asset?.rights.use)wave=await op('audio_waveform',args());
      await draw();
    },
    async import(values,form) {
      const upload=file||form.elements.file.files[0];
      if(!upload)throw Error('Choose or drop a local recording.');
      const {creator,source,acquired,method,evidence,license,recording_rights,composition_rights,attribution}=values;
      const rights={creator,source,acquired,method,evidence,license,recording_rights,composition_rights,attribution};
      for(const field of ['use','modify','commercial','redistribute'])rights[field]=values[field]==='on';
      const response=await fetch('/api/audio-import?'+new URLSearchParams({project:owner.value}),{
        method:'POST',headers:{'Content-Type':'application/octet-stream','X-Mia-Token':(await token).token,
          'X-Mia-Audio-Metadata':encodeURIComponent(JSON.stringify({filename:upload.name,rights}))},body:upload});
      const data=await response.json();
      if(!response.ok)throw Error(data.error);
      file=null;
      await handlers.load(data.result.id);
      return 'Original and working audio registered to this project.';
    },
    async region(values) {
      const start=Number(values.start), end=Number(values.end);
      wave=await op('audio_waveform',{...args(),start,end});
      selection=[start,end];measured=null;
      await draw();
    },
    async analyze(values) {
      const start=Number(values.start),end=Math.min(Number(values.end),start+asset.sample_rate*8);
      measured=await op('audio_measure',{...args(),start,end,sensitivity:Number(values.sensitivity)});
      await draw();
    },
    async step(values) {
      const step={...defaults[values.operation]};
      for(const key of Object.keys(step))step[key]=Number(values[key]);
      recipe.push({op:values.operation,...step});
      await draw();
    },
    async transform(values) {
      const request={...args(),recipe:{start:selection[0],end:selection[1],steps:recipe}};
      const result=await op('audio_transform',{...request,...(values.name?{name:values.name}:{})});
      if(values.name){await handlers.load(result.id);return 'Saved a new immutable sample.';}
      audition('Processed selection',result.audio);
    },
    async place(values) {
      const detail=await op('composition_inspect',{project_id:owner.value});
      const direction=values.track?{track:values.track}:{new_track:asset.name};
      await op('audio_clip_add',{project_id:owner.value,revision:detail.revision,...direction,asset:asset.id,
        sha256:asset.sha256,source_rate:asset.sample_rate,source_start:selection[0],source_end:selection[1],start:Number(values.beat)});
      await openStudio();
    },
    async instrument(values) {
      const detail=await op('composition_inspect',{project_id:owner.value});
      const pitch=values.mode==='native'?{mode:'native'}:{mode:'chromatic',root_key:Number(values.root_key),tune_cents:Number(values.tune_cents)};
      await op('audio_instrument_create',{...args(),revision:detail.revision,sample_pitch:pitch});
      return 'Instrument created. Assign it to an instrumental track in Studio.';
    },
    async replace(values) {
      const detail=await op('composition_inspect',{project_id:owner.value});
      const [instrument_id, track_id]=values.destination.split(':');
      await op('audio_instrument_replace',{...args(),revision:detail.revision,instrument_id,
        ...(track_id?{scope:'track',track_id}:{scope:'shared'})});
      return 'Sample dependency updated. Earlier production revisions retain their source.';
    },
  };
  async function draw() {
    if(!owner.value){body.innerHTML='<p class="empty">Select a project to work with recorded audio.</p>';return;}
    const rows=await op('audio_list',{project_id:owner.value});
    const detail=await op('composition_inspect',{project_id:owner.value});
    const protectedProject=detail.protected;
    const writable=!protectedProject&&detail.project.schema_version===2;
    const form=(action,content,label)=>`<form class="tools" data-sample-form="${action}">${content}<button>${label}</button></form>`;
    body.innerHTML=`<section class="surface"><h2>Recordings and samples</h2>
      <label>Registered audio <select name="asset"><option value="">Select audio</option>${rows.map(a=>
      `<option value="${escape(a.id)}" ${asset?.id===a.id?'selected':''}>${escape(a.name)} · ${a.category}</option>`).join('')}</select></label>
      ${protectedProject?'':`<details><summary>Import a local recording</summary>${form('import',
        `<label data-drop>Audio file or drop here <input name="file" type="file" accept=".wav,.flac,.mp3"></label>
         ${text('creator','Creator')}${text('source','Source')}
         <label>Acquired <input required name="acquired" type="date"></label>
         <label>Method <select name="method"><option value="original">Original</option><option value="authorized-local-file">Authorized local file</option><option value="authorized-local-render">Authorized local render</option></select></label>
         ${text('evidence','Rights evidence')}${text('license','License')}${text('recording_rights','Recording rights')}
         ${text('composition_rights','Composition rights')}<label>Attribution <input name="attribution"></label>
         ${['use','modify','commercial','redistribute'].map(name=>`<label><input type="checkbox" name="${name}"> Allow ${name}</label>`).join('')}`,'Register recording')}</details>`}</section>`;
    if(!asset)return;
    const ready=asset.rights.use;
    const allowed=ready&&asset.rights.modify;
    body.insertAdjacentHTML('beforeend',`<section class="surface"><h2>${escape(asset.name)}</h2>
      <p>${asset.frames} frames · ${asset.sample_rate} Hz · ${asset.channels===1?'mono':'stereo'} · ${escape(asset.license)}</p>
      <details><summary>Provenance and permissions</summary><dl>${Object.entries(asset.rights).map(([field,value])=>
        `<dt>${escape(field.replaceAll('_',' '))}</dt><dd>${escape(String(value))}</dd>`).join('')}</dl></details>
      ${wave?waveMarkup(wave,selection,measured?.candidate_frames||[]):''}
      ${ready?form('region',number('start','Start frame',selection[0])+number('end','End frame',selection[1]),'Zoom to region'):''}
      ${ready?`<div class="tools"><button type="button" data-sample="play">Audition source</button>
        <button type="button" data-sample="selection">Audition selection</button>
        <button type="button" data-sample="fit">Fit complete recording</button>
        <span>Selected ${selection[0]}–${selection[1]} frames · ${((selection[1]-selection[0])/asset.sample_rate).toFixed(3)} s</span></div>`:''}
      ${ready?form('analyze',`<input type="hidden" name="start" value="${selection[0]}"><input type="hidden" name="end" value="${selection[1]}">
         <label>Transient sensitivity <input type="number" name="sensitivity" min=".01" max=".95" step=".01" value=".12"></label>`,'Measure first 8 seconds of region'):''}
      ${measured?`<p>Peak ${measured.peak.map(x=>x.toFixed(3)).join(' / ')} · RMS ${measured.rms.map(x=>x.toFixed(3)).join(' / ')} · spectral centroid ${measured.centroid?.toFixed(0)??'unavailable'} Hz</p>
        <p>Transient candidates (frames) ${measured.candidate_frames.slice(0,32).join(', ')||'none'}.</p>${chart({profile:measured},'spectrogram')}${chart({profile:measured},'spectrum')}`:''}</section>`);
    if(allowed&&!protectedProject)body.insertAdjacentHTML('beforeend',`<section class="surface"><h2>Recipe</h2>
      <ol>${recipe.map((step,i)=>`<li>${escape(JSON.stringify(step))} <button type="button" data-sample="remove-step" data-index="${i}">Remove step</button></li>`).join('')}</ol>
      ${form('step',`<label>Operation <select name="operation">${commands.map(c=>`<option>${c}</option>`).join('')}</select></label><span data-step-parameters></span>`,'Add step')}
      ${form('transform','<label>Sample name <input name="name" maxlength="120" placeholder="Leave empty to audition"></label>','Run recipe')}</section>`);
    if(!writable&&ready)body.insertAdjacentHTML('beforeend','<p>Use an editable v2 project to place audio in Studio.</p>');
    const sampleInstruments=detail.project.instruments.filter(item=>item.engine==='sfizz'&&item.sample_pitch&&item.assets.length===1);
    const destinations=sampleInstruments.flatMap(item=>[
      [item.id,`All tracks using ${item.id}`],
      ...detail.project.tracks.filter(t=>t.instrument===item.id).map(t=>[`${item.id}:${t.id}`,`Variation for ${t.name}`]),
    ]);
    if(writable&&ready)body.insertAdjacentHTML('beforeend',`<section class="surface"><h2>Use in Studio</h2>
      ${form('place',`<label>Audio track <select name="track"><option value="">New audio track</option>${(detail.project.audio_tracks||[]).map(t=>`<option value="${escape(t.id)}">${escape(t.name)}</option>`).join('')}</select></label>
      <label>Start beat <input name="beat" type="number" min="0" step="any" value="0" required></label>`,'Place region')}
      ${form('instrument',`<label>Pitch mapping <select name="mode"><option value="native">Native pitch</option><option value="chromatic">Chromatic</option></select></label><label>Root MIDI key <input name="root_key" type="number" min="0" max="127" value="60" required></label><label>Tune in cents <input name="tune_cents" type="number" step="any" min="-100" max="100" value="0" required></label>`,'Create one-sample Instrument')}
      ${destinations.length?form('replace',`<label>Instrument replacement scope <select name="destination" required><option value="">Choose destination</option>
         ${destinations.map(([id,label])=>`<option value="${escape(id)}">${escape(label)}</option>`).join('')}</select></label>`,'Apply sample replacement'):''}</section>`);
    stepInputs('trim');
  }
  function stepInputs(command) {
    const area=root.querySelector('[data-step-parameters]');
    if(area)area.innerHTML=Object.entries(defaults[command]).map(([key,value])=>
      `<label>${key.replaceAll('_',' ')} <input required name="${key}" value="${value}" type="number" step="${key==='db'?'any':'1'}"></label>`).join('');
  }
  root.addEventListener('change',event=>{
    if(event.target===owner)send(async()=>{chooseProject(owner.value||null);asset=null;file=null;await draw();});
    if(event.target.name==='asset')send(()=>handlers.load(event.target.value));
    if(event.target.name==='operation')stepInputs(event.target.value);
  });
  root.addEventListener('submit',event=>{
    const action=event.target.dataset.sampleForm;
    if(!action)return;
    event.preventDefault();event.stopPropagation();
    send(()=>handlers[action](Object.fromEntries(new FormData(event.target)),event.target));
  });
  root.addEventListener('click',event=>{
    const command=event.target.closest('[data-sample]');
    if(command?.dataset.sample==='play')audition(asset.name,{project:owner.value,audio_asset:asset.id});
    if(command?.dataset.sample==='selection')send(async()=>{
      const result=await op('audio_transform',{...args(),recipe:{start:selection[0],end:selection[1]}});
      audition('Source selection',result.audio);
    });
    if(command?.dataset.sample==='fit')send(()=>handlers.region({start:0,end:asset.frames}));
    if(command?.dataset.sample==='remove-step')send(async()=>{recipe.splice(Number(command.dataset.index),1);await draw();});
  });
  root.addEventListener('dragover',event=>{if(event.target.closest('[data-drop]'))event.preventDefault();});
  root.addEventListener('drop',event=>{
    if(!event.target.closest('[data-drop]'))return;
    event.preventDefault();
    file=event.dataTransfer.files[0];
    if(file)message.textContent=`Selected ${file.name}`;
  });
  const frameAt=(svg,event)=>{
    const rect=svg.getBoundingClientRect();
    const relative=Math.min(1,Math.max(0,(event.clientX-rect.x)/rect.width));
    return Math.round(wave.start+relative*(wave.end-wave.start));
  };
  root.addEventListener('pointerdown',event=>{
    const svg=event.target.closest('[data-wave]');
    if(!svg||event.button!==0||busy)return;
    const frame=frameAt(svg,event);
    gesture={id:event.pointerId,start:frame,end:frame};
    svg.setPointerCapture(event.pointerId);
  });
  const highlight=(start,end)=>{
    for(const marker of root.querySelectorAll('[data-wave-selection]')){
      const x=frame=>(frame-wave.start)*600/(wave.end-wave.start);
      marker.setAttribute('x',x(start));
      marker.setAttribute('width',x(end)-x(start));
    }
  };
  root.addEventListener('pointermove',event=>{
    if(gesture?.id!==event.pointerId)return;
    gesture.end=frameAt(event.target.closest('[data-wave]'),event);
    highlight(Math.min(gesture.start,gesture.end),Math.max(gesture.start,gesture.end));
  });
  root.addEventListener('pointerup',event=>{
    if(gesture?.id!==event.pointerId)return;
    const frames=[gesture.start,frameAt(event.target.closest('[data-wave]'),event)].sort((a,b)=>a-b);
    gesture=null;
    if(frames[0]!==frames[1])send(async()=>{selection=frames;await draw();});
    else highlight(...selection);
  });
  root.addEventListener('pointercancel',()=>{gesture=null;if(selection)highlight(...selection);});
  await send(()=>assetId&&owner.value?handlers.load(assetId):draw());
}

function waveMarkup(wave, selection, markers) {
  const x=frame=>(frame-wave.start)*600/(wave.end-wave.start);
  return wave.channels.map((channel,index)=>`<figure><figcaption>Channel ${index+1}</figcaption>
    <svg class="chart" data-wave viewBox="0 0 600 78" role="img" aria-label="Peak envelopes from frame ${wave.start} to ${wave.end}">
    <rect data-wave-selection x="${x(selection[0])}" width="${x(selection[1])-x(selection[0])}" y="0" height="78" fill="#39685e" opacity=".5"/>
    <path d="M0 39H600" stroke="currentColor" opacity=".3"/>
    <path d="${channel.map(([min,max],i)=>`M${x(wave.edges[i])} ${39-37*min}V${39-37*max}`).join('')}" stroke="#a8e4bf" stroke-width="2"/>
    <path d="${markers.filter(m=>m>=wave.start&&m<wave.end).map(m=>`M${x(m)} 3V15`).join('')}" stroke="#eebd81" stroke-width="2"/>
    </svg></figure>`).join('');
}

const clipWaves=new Map();

export function drawClipWaveforms(root, project, operation) {
  const clips=new Map((project.audio_clips||[]).map(clip=>[clip.id,clip]));
  const targets=root.querySelectorAll('[data-audio-wave]');
  if(!targets.length)return;
  const waiting=[];
  let active=0, remaining=targets.length;
  const observer=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(!isIntersecting)continue;
      observer.unobserve(target);
      remaining--;
      waiting.push(target);
    }
    if(!remaining)observer.disconnect();
    drain();
  });
  for(const canvas of targets)observer.observe(canvas);
  function drain() {
    while(active<3&&waiting.length){
      const canvas=waiting.shift();
      if(!canvas.isConnected)continue;
      active++;
      render(canvas).finally(()=>{active--;drain();});
    }
  }
  async function render(canvas) {
    const clip=clips.get(canvas.dataset.audioWave);
    const key=[project.id,clip.sha256,clip.source_start,clip.source_end].join(':');
    try{
      if(!clipWaves.has(key)){
        if(clipWaves.size>=64)clipWaves.delete(clipWaves.keys().next().value);
        clipWaves.set(key,operation('audio_waveform',{project_id:project.id,asset_id:clip.asset,
          expected:clip.sha256,start:clip.source_start,end:clip.source_end,buckets:64}));
      }
      const {channels}=await clipWaves.get(key);
      if(!canvas.isConnected)return;
      const ctx=canvas.getContext('2d'), height=canvas.height/channels.length;
      ctx.strokeStyle='#a8e4bf';
      ctx.beginPath();
      channels.forEach((channel,c)=>{
        const middle=height*(c+.5);
        channel.forEach(([min,max],i)=>{
          const x=(i+.5)*canvas.width/channel.length;
          ctx.moveTo(x,middle-min*height/2);
          ctx.lineTo(x,middle-max*height/2);
        });
      });
      ctx.stroke();
    }catch(error){
      clipWaves.delete(key);
      if(canvas.isConnected)canvas.title=error.message;
    }
  }
  return ()=>observer.disconnect();
}
