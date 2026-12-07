// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, token as designToken} from "/ui.js";
import {createAcousticEvidence} from "/acoustic-evidence.js";
import {createTakeRecorder, hasUnkeptTake} from "/take-recorder.js";
import {createMelodyPanel} from "/melody-notes.js";
import {createAudioEditor, dropDraft, hasUnsavedEdits, moveDraft} from "/audio-editor.js";

// A page reload or close would lose an unkept take or unsaved edits: ask first. Switching workspace keeps them.
let guarded=false;
const guardUnload=()=>{
  if(guarded)return;
  guarded=true;
  window.addEventListener('beforeunload',event=>{if(hasUnkeptTake()||hasUnsavedEdits()){event.preventDefault();event.returnValue='';}});
};
const EDITOR_SECONDS=60;

const number=(name,label,value)=>`<label>${label} <input required name="${name}" type="number" step="1" min="0" value="${value}"></label>`;
const text=(name,label)=>`<label>${label} <input required name="${name}"></label>`;
const commands=['trim','reverse','gain','fade-in','fade-out','resample','channels','repeat','pitch-shift','time-stretch'];
const defaults={trim:{start:0,end:1},reverse:{},gain:{db:-3},'fade-in':{frames:240},
  'fade-out':{frames:240},resample:{rate:48000},channels:{channels:2},repeat:{count:2,crossfade_frames:0},'pitch-shift':{semitones:3},'time-stretch':{speed:.8}};

export async function mountSampleLab(root, {op, token, projects, project, assetId, chooseProject, audition, auditionURL, openStudio, chart, transport}) {
  guardUnload();
  root.innerHTML=`<label>Project <select name="owner"><option value="">Select a project</option>${projects.map(p=>
    `<option value="${escape(p.id)}" ${p.id===project?'selected':''}>${escape(p.title||p.id)}</option>`).join('')}</select></label>
    <p role="status" class="muted" data-message></p><section class="surface" data-take-recorder hidden></section>
    <section class="surface audio-editor" data-audio-editor hidden></section>
    <section class="surface melody-panel" data-melody-panel hidden></section><div data-sample-body></div>`;
  const message=root.querySelector('[data-message]'), body=root.querySelector('[data-sample-body]');
  const owner=root.querySelector('[name=owner]');
  const upload=async(blob,filename,rights,name)=>{
    const response=await fetch('/api/audio-import?'+new URLSearchParams({project:owner.value}),{
      method:'POST',headers:{'Content-Type':'application/octet-stream','X-Mia-Token':(await token).token,
        'X-Mia-Audio-Metadata':encodeURIComponent(JSON.stringify({filename,rights,...(name?{name}:{})}))},body:blob});
    const data=await response.json();
    if(!response.ok)throw Error(data.error);
    return data.result;
  };
  // Melody to notes (#30): page-local sources only; the analyzer loads when Transcribe is chosen.
  const decodeAudio=async(query,rate)=>{
      const response=await fetch('/audio?'+new URLSearchParams(query));
      if(!response.ok)throw Error('The selected audio could not be read.');
      const decoded=await new OfflineAudioContext(1,1,rate).decodeAudioData(await response.arrayBuffer());
      const samples=new Float32Array(decoded.length);
      for(let c=0;c<decoded.numberOfChannels;c++){const data=decoded.getChannelData(c);for(let i=0;i<data.length;i++)samples[i]+=data[i]/decoded.numberOfChannels;}
      return {samples,sampleRate:decoded.sampleRate};
  };
  const melody=createMelodyPanel(root.querySelector("[data-melody-panel]"),{op,audition:auditionURL,openStudio});
  // The Audio Editor (#33) edits the unkept take or a short mono Recording; its edited sequence is a page-local
  // source for listening, Melody to notes and, when saved, a named Sample made by the Core `sequence` recipe step.
  let currentTake=null;
  const editorTake=take=>({key:take.key,kind:'take',label:'Microphone take (not kept yet)',samples:take.samples,sampleRate:take.sampleRate});
  const editorChanged=current=>{
    if(current?.source.kind==='take')recorder.setEdited(current.edited?{text:`${current.slices} ${current.slices===1?'slice':'slices'} · ${current.seconds.toFixed(3)} s`}:null);
    else recorder.setEdited(null);
    if(!current?.edited){melody.setSource('edit',null);return;}
    const {source}=current, describe=`${current.slices} ${current.slices===1?'slice':'slices'}, ${current.seconds.toFixed(3)} s, edge fades ${(current.fadeFrames/source.sampleRate*1000).toFixed(1)} ms`;
    melody.setSource('edit',{key:`edit:${source.key}:${current.key}`,label:`Edited sequence of ${source.kind==='take'?'the take':source.label} (${current.slices} ${current.slices===1?'slice':'slices'})`,
      seconds:current.seconds,load:async()=>({samples:current.assembled().slice(),sampleRate:source.sampleRate}),
      provenance:{text:source.kind==='take'?`an Audio Editor sequence of a microphone take that was not kept (${describe})`
        :`an Audio Editor sequence of Recording ${source.label} (${source.asset.id}, sha256 ${source.asset.sha256.slice(0,12)}; ${describe})`}});
  };
  // Reproduces the edited sequence in Core as a named Sample and checks it against the page-local preview.
  const saveSequence=async({name,state,asset:target=state.source.asset})=>{
    const step=state.step(), preview=state.assembled();
    const result=await op('audio_transform',{project_id:owner.value,asset_id:target.id,expected:target.sha256,
      recipe:{start:0,end:target.frames,steps:[step]},name});
    const saved=await decodeAudio({project:owner.value,audio_asset:result.id},target.sample_rate);
    let difference=saved.samples.length===preview.length?0:Infinity;
    for(let i=0;i<preview.length&&difference<Infinity;i++)difference=Math.max(difference,Math.abs(saved.samples[i]-preview[i]));
    if(root.isConnected)await handlers.load(result.id);
    const verdict=difference<=3e-7?'It matches the edited preview within the PCM 24-bit encoding':`Warning: it differs from the edited preview by up to ${difference.toFixed(7)}`;
    return {result,difference,text:`Saved Sample ${result.name} (${result.frames} frames). ${verdict}. The source stays unchanged.`};
  };
  const editor=createAudioEditor(root.querySelector('[data-audio-editor]'),{transport,onChange:editorChanged,
    save:async({name,state})=>{
      if(busy)throw Error('Wait for the current Sample Lab action to finish.');
      let text='';
      await send(async()=>{text=(await saveSequence({name,state})).text;return text;});
      if(!text)throw Error(message.textContent||'The Sample was not saved.');
      return text;
    }});
  const openRecordingInEditor=async(record,owned=owner.value)=>{
    const decoded=await decodeAudio({project:owned,audio_asset:record.id},record.sample_rate);
    editor.setSource({key:`asset:${owned}:${record.id}:${record.sha256}`,kind:'recording',label:record.name,name:record.name,
      samples:decoded.samples,sampleRate:decoded.sampleRate,asset:record,project:owned});
  };
  const takeSource=take=>{
    const previous=currentTake;
    currentTake=take;
    if(!take){
      melody.setSource('take',null);
      if(previous){dropDraft(previous.key);if(editor.source?.key===previous.key)editor.setSource(null);}
      return;
    }
    melody.setSource('take',{key:`take:${take.key}`,label:'Microphone take as recorded (not kept yet)',
      seconds:take.frames/take.sampleRate,load:async()=>({samples:take.samples.slice(),sampleRate:take.sampleRate}),
      provenance:{text:`a microphone take that was not kept (${(take.frames/take.sampleRate).toFixed(3)} s)`}});
    if(previous!==take&&(!editor.source||editor.source.kind==='take'))editor.setSource(editorTake(take));
  };
  const recordingSource=()=>{
    if(!asset?.rights.use||!selection){melody.setSource('recording',null);return;}
    const [first,last]=selection, current=asset, query=args();
    melody.setSource('recording',{key:`recording:${current.id}:${current.sha256}:${first}:${last}`,
      label:`Recording ${current.name}, frames ${first}–${last}`,seconds:(last-first)/current.sample_rate,
      load:async()=>{
        const cut=await op('audio_transform',{...query,recipe:{start:first,end:last,steps:[]}});
        return decodeAudio(cut.audio,current.sample_rate);
      },
      provenance:{text:`Recording ${current.name} (${current.id}, sha256 ${current.sha256.slice(0,12)}, frames ${first}–${last})`}});
  };
  // A take stays in the page until it is kept; keeping uses the same import, bounds and provenance as a file.
  const recorder=createTakeRecorder(root.querySelector('[data-take-recorder]'),{
    onTake:takeSource,onEdit:take=>editor.setSource(editorTake(take)),
    keep:async({blob,filename,name,rights,take,sequenceName})=>{
      if(busy)throw Error('Wait for the current Sample Lab action to finish.');
      const edits=editor.source?.key===take.key?editor.state():null;
      const kept=await upload(blob,filename,rights,name);
      const assetKey=`asset:${owner.value}:${kept.id}:${kept.sha256}`;
      // The take's edits continue on the kept Recording, whose audio is the take in the PCM24 working encoding.
      moveDraft(take.key,assetKey);
      let failure=null;
      await send(async()=>{
        await openRecordingInEditor(kept);
        if(edits?.edited&&sequenceName){
          try{return 'Take kept as a private project Recording. '+(await saveSequence({name:sequenceName,state:editor.state(),asset:kept})).text;}
          catch(error){failure=error;}
        }
        await handlers.load(kept.id);
        // Without a saved sequence, Sample Lab selects the editor's selected region of the take.
        const region=edits?.region;
        if(!failure&&asset&&region&&region[0]<region[1]&&region[1]<=asset.frames){selection=region;await draw();}
        if(failure)return `Take kept as a private project Recording, but the edited sequence was not saved: ${failure.message} The edits remain in the Audio Editor.`;
        return 'Take kept as a private project Recording. Its original stays unchanged; edit it in the Audio Editor or select a region and use the Recipe to make named derivatives.';
      });
      if(!failure&&edits?.edited&&sequenceName)editor.markSaved();
    },
  });
  let asset, wave, measured, recipe=[], selection, file, busy=false, gesture, segments, selectedSlice, selectedMarker;
  let candidates=[], previewGeneration=0;
  let repeats=2;
  const acoustic=createAcousticEvidence({op});
  const preview=async(spec,label)=>{
    const generation=++previewGeneration;
    const result=await op('audio_transform',{...args(),recipe:spec});
    if(!root.isConnected||generation!==previewGeneration)return false;
    audition(label,result.audio);
    return true;
  };
  const segmentEdit=async(action,changes)=>{
    segments=await op('audio_segments_edit',{...args(),revision:segments.revision,action,changes});
  };
  const recipeForSelection=(steps=[])=>({start:selection[0],end:selection[1],steps});

  const args=()=>({project_id:owner.value,asset_id:asset.id,expected:asset.sha256});
  const send=async(task)=>{
    if(busy)return;
    busy=true;
    const controls=[owner,...body.querySelectorAll('input:not(:disabled), select:not(:disabled), button:not(:disabled)')]
      .filter(control=>control.dataset.sample!=='cancel-preview');
    for(const control of controls)control.disabled=true;
    message.textContent='Working…';
    try{message.textContent=await task()||'';}catch(error){message.textContent=error.message;}
    finally{busy=false;for(const control of controls)control.disabled=false;}
  };
  const handlers={
    async load(id) {
      asset=id?await op('audio_list',{project_id:owner.value}).then(rows=>rows.find(a=>a.id===id)):null;
      wave=null; measured=null; recipe=[]; selection=asset?[0,asset.frames]:null;
      segments=null; selectedSlice=null; selectedMarker=null; candidates=[];
      if(asset?.rights.use)[wave,segments]=await Promise.all([op('audio_waveform',args()),op('audio_segments',args())]);
      await draw();
    },
    async import(values,form) {
      const chosen=file||form.elements.file.files[0];
      if(!chosen)throw Error('Choose or drop a local recording.');
      const {creator,source,acquired,method,evidence,license,recording_rights,composition_rights,attribution}=values;
      const rights={creator,source,acquired,method,evidence,license,recording_rights,composition_rights,attribution};
      for(const field of ['use','modify','commercial','redistribute'])rights[field]=values[field]==='on';
      const result=await upload(chosen,chosen.name,rights);
      file=null;
      await handlers.load(result.id);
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
      candidates=measured.candidate_frames.slice(0,32).filter(frame=>!segments.markers.some(marker=>marker.frame===frame));
      await draw();
    },
    async marker(values) {
      let frame=Number(values.frame);
      if(values.snap==='candidate'){
        if(!candidates.length)throw Error('Generate transient candidates before using candidate snap.');
        frame=candidates.reduce((nearest,next)=>Math.abs(next-frame)<Math.abs(nearest-frame)?next:nearest);
      }
      const existing=values.id||null;
      await segmentEdit(existing?'marker_edit':'marker_add',{...(existing?{id:existing}:{}),frame,name:values.name});
      selectedMarker=existing||segments.markers.at(-1).id;
      await draw();
    },
    async slice(values) {
      await segmentEdit('slice_save',{name:values.name,start:Number(values.first),end:Number(values.last),
        ...(values.predecessor?{predecessor:values.predecessor}:{})});
      selectedSlice=segments.slices.at(-1);
      selection=[selectedSlice.start,selectedSlice.end];
      await draw();
      return 'Retained slice saved.';
    },
    async tempo(values) {
      await segmentEdit('confirm_tempo',{tempo:values.tempo?Number(values.tempo):null});
      await draw();
    },
    async loop(values) {
      const interval=[Number(values.first),Number(values.last)], count=Number(values.repeats);
      const played=await preview({start:interval[0],end:interval[1],steps:[{op:'repeat',count}]},'Repeated selection');
      if(!played)return 'Preview cancelled.';
      selection=interval;
      repeats=count;
      await draw();
    },
    async step(values) {
      const step={...defaults[values.operation]};
      for(const key of Object.keys(step))step[key]=Number(values[key]);
      recipe.push({op:values.operation,...step});
      await draw();
    },
    async transform(values) {
      const spec=recipeForSelection(recipe);
      if(values.name){
        const result=await op('audio_transform',{...args(),recipe:spec,name:values.name});
        await handlers.load(result.id);
        return 'Saved a new immutable sample.';
      }
      if(!await preview(spec,'Processed selection'))return 'Preview cancelled.';
    },
    async place(values) {
      const detail=await op('composition_inspect',{project_id:owner.value});
      const direction=values.track?{track:values.track}:{new_track:asset.name};
      await op('audio_clip_add',{project_id:owner.value,revision:detail.revision,...direction,asset:asset.id,
        sha256:asset.sha256,source_rate:asset.sample_rate,source_start:selection[0],source_end:selection[1],start:Number(values.beat),repeats:Number(values.repeats)});
      if(root.isConnected)await openStudio();
    },
    async instrument(values) {
      const detail=await op('composition_inspect',{project_id:owner.value});
      const pitch=values.mode==='native'?{mode:'native'}:{mode:'chromatic',root_key:Number(values.root_key),tune_cents:Number(values.tune_cents)};
      let target=args();
      if(selectedSlice&&selection[0]===selectedSlice.start&&selection[1]===selectedSlice.end){
        const sample=await op('audio_slice_sample',{...target,slice_id:selectedSlice.id});
        target={project_id:owner.value,asset_id:sample.id,expected:sample.sha256};
      }
      await op('audio_instrument_create',{...target,revision:detail.revision,sample_pitch:pitch,name:values.name,
        ...(values.track_id?{track_id:values.track_id}:{})});
      await draw();
      return values.track_id?'Instrument created and assigned.':'Instrument created. Assign it to an instrumental track in Studio.';
    },
    async replaceClip(values) {
      const detail=await op('composition_inspect',{project_id:owner.value});
      await op('audio_clip_edit',{project_id:owner.value,revision:detail.revision,clip_id:values.clip,
        changes:{asset:asset.id,sha256:asset.sha256,source_rate:asset.sample_rate,
          source_start:selection[0],source_end:selection[1]}});
      return 'Audio Clip source replaced with the pinned selection.';
    },
    async replace(values) {
      const detail=await op('composition_inspect',{project_id:owner.value});
      const [instrument_id, track_id]=values.destination.split(':');
      await op('audio_instrument_replace',{...args(),revision:detail.revision,instrument_id,
        ...(track_id?{scope:'track',track_id}:{scope:'shared'})});
      return 'Sample dependency updated. Earlier production revisions retain their source.';
    },
    transcribe(values,form){return acoustic.transcribe({owner:owner.value,values,form}).then(async m=>{await draw();return m;});},
    'transcribe-decide'(values){return acoustic.decide({owner:owner.value,values}).then(async m=>{await draw();return m;});},
  };
  async function draw() {
    if(editor.source?.kind==='recording'&&editor.source.project!==owner.value)editor.setSource(null);
    if(!owner.value){recorder.setProject(null);melody.setProject(null);body.innerHTML='<p class="empty">Select a project to work with recorded audio.</p>';return;}
    const [rows,detail]=await Promise.all([op('audio_list',{project_id:owner.value}),op('composition_inspect',{project_id:owner.value})]);
    if(!root.isConnected)return;
    const protectedProject=detail.protected;
    // Melody to notes first: a new project clears its sources, which the take and the editor then offer again.
    melody.setProject({id:owner.value,editable:!protectedProject&&detail.project.schema_version===2,reason:'This project cannot be edited: you can transcribe and listen, but not add notes.'});
    recorder.setProject({id:owner.value,editable:!protectedProject,reason:'This reference project is protected: choose another project to record a take.'});
    if(currentTake)takeSource(currentTake);
    editorChanged(editor.state());
    recordingSource();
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
      ${wave?waveMarkup(wave,selection,candidates,segments.markers):''}
      ${ready?form('region',number('start','Start frame',selection[0])+number('end','End frame',selection[1]),'Zoom to region'):''}
      ${ready?`<div class="tools"><button type="button" data-sample="play">Audition source</button>
        <button type="button" data-sample="selection">Audition selection</button>
        <button type="button" data-sample="fit">Fit complete recording</button>
        ${asset.channels===1&&asset.frames<=EDITOR_SECONDS*asset.sample_rate?'<button type="button" data-sample="edit-audio">Edit in Audio Editor</button>':''}
        <span>Selected ${selection[0]}–${selection[1]} frames · ${((selection[1]-selection[0])/asset.sample_rate).toFixed(3)} s</span></div>`:''}
      ${ready?form('analyze',`<input type="hidden" name="start" value="${selection[0]}"><input type="hidden" name="end" value="${selection[1]}">
         <label>Transient sensitivity <input type="number" name="sensitivity" min=".01" max=".95" step=".01" value=".12"></label>`,'Measure first 8 seconds of region'):''}
      ${measured?`<p>Peak ${measured.peak.map(x=>x.toFixed(3)).join(' / ')} · RMS ${measured.rms.map(x=>x.toFixed(3)).join(' / ')} · spectral centroid ${measured.centroid?.toFixed(0)??'unavailable'} Hz</p>
        <p>Transient candidates (frames) ${measured.candidate_frames.slice(0,32).join(', ')||'none'}.</p>${chart({profile:measured},'spectrogram')}${chart({profile:measured},'spectrum')}`:''}</section>`);
    if(ready)body.insertAdjacentHTML('beforeend',acoustic.section({detail,asset,selection,owner:owner.value,writable}));
    if(ready)body.insertAdjacentHTML('beforeend',segmentMarkup({segments,selectedSlice,selectedMarker,candidates,
      selection,asset,form,repeats,protectedProject,rows}));
    if(allowed&&!protectedProject)body.insertAdjacentHTML('beforeend',`<section class="surface"><h2>Recipe</h2>
      <ol>${recipe.map((step,i)=>`<li>${escape(JSON.stringify(step))} <button type="button" data-sample="remove-step" data-index="${i}">Remove step</button></li>`).join('')}</ol>
      ${form('step',`<label>Operation <select name="operation">${commands.map(c=>`<option>${c}</option>`).join('')}</select></label><span data-step-parameters></span>`,'Add step')}
      ${form('transform','<label>Sample name <input name="name" maxlength="120" placeholder="Leave empty to audition"></label>', 'Run recipe')}
      <button type="button" data-sample="cancel-preview">Cancel preview</button></section>`);
    if(!writable&&ready)body.insertAdjacentHTML('beforeend','<p>Use an editable v2 project to place audio in Studio.</p>');
    const sampleInstruments=detail.project.instruments.filter(item=>item.engine==='sfizz'&&item.sample_pitch&&item.assets.length===1);
    const trackChoices=detail.project.tracks.map(t=>`<option value="${escape(t.id)}">${escape(t.name)}</option>`).join('');
    const destinations=sampleInstruments.flatMap(item=>[
      [item.id,`All tracks using ${item.name||item.id}`],
      ...detail.project.tracks.filter(t=>t.instrument===item.id).map(t=>[`${item.id}:${t.id}`,`Variation for ${t.name}`]),
    ]);
    if(writable&&ready)body.insertAdjacentHTML('beforeend',`<section class="surface"><h2>Use in Studio</h2>
      ${form('place',`<label>Audio track <select name="track"><option value="">New audio track</option>${(detail.project.audio_tracks||[]).map(t=>`<option value="${escape(t.id)}">${escape(t.name)}</option>`).join('')}</select></label>
      <label>Start beat <input name="beat" type="number" min="0" step="any" value="0" required></label>
      <label>Production repeats <input name="repeats" type="number" min="1" max="16" value="1" required></label>`,'Place region')}
      ${(detail.project.audio_clips||[]).length?form('replaceClip',`<label>Audio Clip to replace <select name="clip" required><option value="">Choose a Clip</option>
        ${detail.project.audio_clips.map(c=>`<option value="${escape(c.id)}">${escape(detail.project.audio_tracks.find(t=>t.id===c.track)?.name||c.id)} · beat ${c.start}</option>`).join('')}</select></label>`,'Replace Clip source') : ''}
      ${form('instrument',`<label>Instrument name <input name="name" maxlength="120" value="${escape(selectedSlice?.name||asset.name)}" required></label>
      <label>Assign to <select name="track_id"><option value="">Create without assignment</option>${trackChoices}</select></label><label>Pitch mapping <select name="mode"><option value="native">Native pitch</option><option value="chromatic">Chromatic</option></select></label><label>Root MIDI key <input name="root_key" type="number" min="0" max="127" value="60" required></label><label>Tune in cents <input name="tune_cents" type="number" step="any" min="-100" max="100" value="0" required></label>`,'Create one-sample Instrument')}
      ${destinations.length?form('replace',`<label>Instrument replacement scope <select name="destination" required><option value="">Choose destination</option>
         ${destinations.map(([id,label])=>`<option value="${escape(id)}">${escape(label)}</option>`).join('')}</select></label>`,'Apply sample replacement'):''}</section>`);
    stepInputs('trim');
  }
  function stepInputs(command) {
    const area=root.querySelector('[data-step-parameters]');
    if(area)area.innerHTML=Object.entries(defaults[command]).map(([key,value])=>
      `<label>${key.replaceAll('_',' ')} <input required name="${key}" value="${value}" type="number" step="${['db','semitones','speed'].includes(key)?'any':'1'}"></label>`).join('');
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
    const values=Object.fromEntries(new FormData(event.target));
    send(()=>handlers[action](values,event.target));
  });
  root.addEventListener('click',event=>{
    const command=event.target.closest('[data-sample]');
    if(command?.dataset.sample==='cancel-preview'){
      previewGeneration++;
      message.textContent='Preview cancelled.';
      return;
    }
    if(busy)return;
    const marker=segments?.markers.find(item=>item.id===command?.dataset.value);
    const slice=segments?.slices.find(item=>item.id===command?.dataset.value);
    if(command?.dataset.sample==='choose-marker')send(async()=>{selectedMarker=marker.id;await draw();});
    if(command?.dataset.sample==='visit-marker')send(async()=>{
      const half=Math.max(1,Math.floor((wave.end-wave.start)/2));
      await handlers.region({start:Math.max(0,marker.frame-half),end:Math.min(asset.frames,marker.frame+half)});
    });
    if(command?.dataset.sample==='remove-marker')send(async()=>{
      await segmentEdit('marker_remove',{id:marker.id});selectedMarker=null;await draw();
    });
    if(command?.dataset.sample==='accept')send(async()=>{
      const frame=Number(command.dataset.value);
      await segmentEdit('marker_add',{frame,name:'Transient'});
      candidates=candidates.filter(item=>item!==frame);
      selectedMarker=segments.markers.at(-1).id;
      await draw();
    });
    if(command?.dataset.sample==='reject')send(async()=>{
      candidates=candidates.filter(item=>item!==Number(command.dataset.value));await draw();
    });
    if(command?.dataset.sample==='open-derived')send(()=>handlers.load(command.dataset.value));
    if(command?.dataset.sample==='play-slice')send(()=>preview({start:slice.start,end:slice.end},slice.name));
    if(command?.dataset.sample==='choose-slice')send(async()=>{
      selectedSlice=slice;selection=[slice.start,slice.end];await draw();
    });
    if(command?.dataset.sample==='marker-slice')send(()=>{
      const index=Number(command.dataset.value);
      const points=[...new Set([0,...segments.markers.map(m=>m.frame),asset.frames])].sort((a,b)=>a-b);
      return handlers.slice({name:`Slice ${points[index]}–${points[index+1]}`,first:points[index],last:points[index+1]});
    });
    if(command?.dataset.sample==='play')audition(asset.name,{project:owner.value,audio_asset:asset.id});
    if(command?.dataset.sample==='selection')send(async()=>{
      await preview(recipeForSelection(),'Source selection');
    });
    if(command?.dataset.sample==='acoustic')send(async()=>{
      const done=await acoustic.analyse({owner:owner.value,asset,selection,progress:text=>{message.textContent=text;}});
      await draw();return done;
    });
    if(command?.dataset.sample==='transcribe-preview')send(async()=>{
      await acoustic.preview(owner.value,command.dataset.value);await draw();return 'Rendering preview in a detached copy…';
    });
    if(command?.dataset.sample==='transcribe-refresh')send(async()=>{await acoustic.refresh(owner.value);await draw();});
    if(command?.dataset.sample==='fit')send(()=>handlers.region({start:0,end:asset.frames}));
    if(command?.dataset.sample==='edit-audio')send(async()=>{await openRecordingInEditor(asset);root.querySelector('[data-audio-editor]').scrollIntoView({block:'nearest'});});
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

function waveMarkup(wave, selection, candidates, markers) {
  const x=frame=>(frame-wave.start)*600/(wave.end-wave.start);
  return wave.channels.map((channel,index)=>`<figure><figcaption>Channel ${index+1}</figcaption>
    <svg class="chart" data-wave viewBox="0 0 600 78" role="img" aria-label="Peak envelopes from frame ${wave.start} to ${wave.end}">
    <rect data-wave-selection x="${x(selection[0])}" width="${x(selection[1])-x(selection[0])}" y="0" height="78" class="wave-selection"/>
    <path d="M0 39H600" stroke="currentColor" opacity=".3"/>
    <path d="${channel.map(([min,max],i)=>`M${x(wave.edges[i])} ${39-37*min}V${39-37*max}`).join('')}" class="wave-trace" stroke-width="2"/>
    <path d="${candidates.filter(m=>m>=wave.start&&m<wave.end).map(m=>`M${x(m)} 3V15`).join('')}" class="wave-candidate" stroke-width="1.5"><title>Machine transient candidates (estimates)</title></path>
    <path d="${markers.filter(m=>m.frame>=wave.start&&m.frame<=wave.end).map(m=>`M${x(m.frame)} 0V78`).join('')}" class="wave-marker" stroke-width="2"><title>Authored markers</title></path>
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
      ctx.strokeStyle=designToken("audio-ink");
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

function segmentMarkup({segments,selectedSlice,selectedMarker,candidates,selection,asset,form,repeats,protectedProject,rows}) {
  const marker=segments.markers.find(item=>item.id===selectedMarker);
  const markerName=marker?.name||'';
  const derived=selectedSlice&&rows.find(item=>item.name===selectedSlice.name&&item.source_asset===asset.id&&
    item.recipe?.start===selectedSlice.start&&item.recipe.end===selectedSlice.end&&item.recipe.steps.length===0);
  const frames=[...new Set([0,...segments.markers.map(m=>m.frame),asset.frames])].sort((a,b)=>a-b);
  const button=(label,action,value='')=>`<button type="button" data-sample="${action}" data-value="${escape(String(value))}">${escape(label)}</button>`;
  const duration=(start,end)=>((end-start)/asset.sample_rate).toFixed(3);
  return `<section class="surface"><h2>Markers and slices</h2>
    <div class="tools">${segments.markers.map(m=>button((m.name||'Marker')+' · '+m.frame,'choose-marker',m.id)).join('')}</div>
    ${marker?`<p>Selected marker at frame ${marker.frame}</p><div class="tools">${button('Go to marker','visit-marker',marker.id)}
      ${protectedProject?'':button('Remove marker','remove-marker',marker.id)}</div>`:''}
    ${protectedProject?'':form('marker',number('frame','Marker frame',marker?.frame??selection[0])+
      `<label>Marker name <input name="name" maxlength="120" value="${escape(markerName)}"></label>
       <label>Snap <select name="snap"><option value="">Exact frame</option><option value="candidate">Nearest candidate</option></select></label>
       ${marker?`<label><input type="checkbox" name="id" value="${escape(marker.id)}"> Move selected marker</label>`:''}`,
       'Save marker')}
    ${protectedProject?'':candidates.map(frame=>`<div class="tools"><span>Candidate at frame ${frame}</span>${button('Accept candidate','accept',frame)}${button('Reject candidate','reject',frame)}</div>`).join('')}
    <div class="tools">${segments.slices.map(region=>button(region.name+' · '+duration(region.start,region.end)+' s','choose-slice',region.id)).join('')}</div>
    ${selectedSlice?`<p>${escape(selectedSlice.name)} · frames ${selectedSlice.start}–${selectedSlice.end} · ${duration(selectedSlice.start,selectedSlice.end)} s</p>
      <details><summary>Slice provenance</summary><p>${escape(asset.id)} · ${escape(asset.sha256)}${selectedSlice.predecessor?' · Parent '+escape(selectedSlice.predecessor):''}</p></details>
      ${button('Audition slice','play-slice',selectedSlice.id)}${derived?button('Open derived Sample','open-derived',derived.id):''}`:''}
    ${protectedProject?'':form('slice',`<label>Slice name <input name="name" maxlength="120" required></label>`+
      number('first','Slice first frame',selection[0])+number('last','Slice end frame',selection[1])+
      (selectedSlice?`<label><input type="checkbox" name="predecessor" value="${escape(selectedSlice.id)}"> Variation of selected slice</label>`:''),'Retain slice')}
    ${!protectedProject&&segments.markers.length?`<details><summary>Extract between markers</summary><div class="tools">
      ${frames.slice(0,-1).map((frame,i)=>button(`Retain ${frame}–${frames[i+1]}`,'marker-slice',i)).join('')}</div></details>`:''}
    </section>
    <section class="surface"><h2>Loop audition</h2>
      ${asset.rights.modify?form('loop',number('first','Loop first frame',selection[0])+number('last','Loop end frame',selection[1])+
        `<label>Audition repeats <input name="repeats" type="number" min="2" max="16" required value="${repeats}"></label>`,'Audition loop'):''}
      ${protectedProject?'':form('tempo',`<label>Confirmed source BPM <input name="tempo" type="number" min="20" max="400" step="any" value="${segments.confirmed_tempo??''}"></label>`,'Save source tempo')}
      ${segments.confirmed_tempo?`<p>Confirmed ${segments.confirmed_tempo} BPM · ${((selection[1]-selection[0])/asset.sample_rate*segments.confirmed_tempo/60).toFixed(3)} beats in the selected region</p>`:''}
    </section>`;
}
