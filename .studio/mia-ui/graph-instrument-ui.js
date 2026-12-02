// SPDX-License-Identifier: GPL-3.0-or-later
import {button, escape, options} from "/ui.js";

export function graphInstrumentAsset(detail,instrument){
  if(instrument?.engine!=='sfizz'||instrument.assets.length!==1)return null;
  return detail.assets.find(asset=>asset.id===instrument.assets[0]&&asset.origin_kind==='graph-sound')||null;
}

export function instrumentControls(detail,trackId,choice,selection){
  if(detail.project.schema_version!==2||detail.protected)return '';
  const {instruments,tracks}=detail.project;
  const track=tracks.find(item=>item.id===trackId);
  const scope=selection.project===detail.project.id?selection:{};
  const instrument=instruments.find(item=>item.id===scope.instrument)||
    instruments.find(item=>item.id===track?.instrument)||instruments[0];
  const asset=graphInstrumentAsset(detail,instrument);
  const compatibleChoice=choice?.primitive==='graph'&&(!choice.project_id||choice.project_id===detail.project.id)?choice:null;
  const usage=tracks.filter(item=>item.instrument===instrument?.id);
  const field=(label,name,entries,current,required=false)=>`<label>${label} <select name="${name}" aria-label="${label}" ${required?'required':''}>${options(entries,current)}</select></label>`;
  const trackOptions=[['','Choose track'],...tracks.map(item=>[item.id,item.name])];
  const scopes=[['','Choose scope'],['shared','All tracks using this instrument'],...usage.map(item=>[item.id,'Independent variation for '+item.name])];
  const revisionOptions=scope.revisions?.instrument===instrument?.id?(scope.revisions?.items||[]):[];
  return `<details class="surface graph-instruments" ${scope.open?'open':''}><summary>Sample instruments</summary>
    <p class="quiet">Production r${detail.project.revision}</p>
    ${compatibleChoice?`<form class="tools" data-instrument-form="create">
      <strong>${escape(compatibleChoice.name)}</strong><small>Sound Object · graph ${escape((compatibleChoice.applied_graph_revision||compatibleChoice.graph_revision).slice(0,12))}</small>
      ${field('Sample playback','mode',[['chromatic','Chromatic'],['native','Native speed']],'chromatic')}
      <fieldset data-graph-tuning class="tools"><legend>Chromatic mapping</legend>
        <label>Root MIDI key <input name="root_key" type="number" min="0" max="127" step="1" required></label>
        <label>Tune (cents) <input name="tune_cents" type="number" min="-100" max="100" step="any" value="0" required></label>
      </fieldset><button>Create Instrument</button></form>`:button('Browse Sound Objects','graph-library')}
    ${!instrument?'':`<div class="tools">${field('Instrument','graph_instrument_picker',instruments.map(item=>
      [item.id,item.name||detail.assets.find(asset=>asset.id===item.assets[0]&&['graph-sound','recorded-sampler'].includes(asset.origin_kind))?.name||item.id]),instrument.id)}
      <small>${usage.length?escape(usage.map(item=>item.name).join(', ')):'Unassigned'}</small></div>
      <form class="tools" data-instrument-form="assign" data-instrument="${escape(instrument.id)}">
        ${field('Assign to track','track_id',trackOptions,track?.id||'',true)}<button>Assign Instrument</button></form>
      <form class="tools" data-instrument-form="track" data-instrument="${escape(instrument.id)}">
        <label>New track name <input name="name" maxlength="80" required></label><button>Create instrumental track</button></form>`}
    ${!asset?'':`<details class="graph-instrument-source"><summary>Instrument source</summary>
      <dl class="facts"><div><dt>Sound Object</dt><dd>${escape(asset.name)} · ${escape(asset.source)}</dd></div>
        <div><dt>Graph revision</dt><dd>${escape(asset.graph_revision)}</dd></div>
        <div><dt>Sample SHA-256</dt><dd>${escape(asset.sha256)}</dd></div>
        <div><dt>Instrument ID</dt><dd>${escape(instrument.id)}</dd></div>
        <div><dt>Playback</dt><dd>${escape(instrument.sample_pitch.mode)}${instrument.sample_pitch.mode==='chromatic'?' · root MIDI '+instrument.sample_pitch.root_key:''}</dd></div>
        <div><dt>Tracks</dt><dd>${usage.length?escape(usage.map(item=>item.name).join(', ')):'Unassigned'}</dd></div></dl>
      <div class="tools">${Object.hasOwn(asset,'sound_owner')?button('Inspect source Sound Object','graph-source-sound',instrument.id):''}
        ${asset.sound_owner?button('Open source graph in Lab','graph-source-open',instrument.id):''}
        ${button('Load source revisions','graph-source-revisions',instrument.id)}</div>
      ${revisionOptions.length?`<form class="tools" data-instrument-form="apply" data-instrument="${escape(instrument.id)}">
        ${field('Source graph revision','graph_revision',revisionOptions.map(rev=>[rev,rev.slice(0,12)]),revisionOptions.at(-1),true)}
        ${field('Apply scope','scope',scopes,'',true)}<button>Apply graph revision</button></form>`:''}
      ${compatibleChoice?`<form class="tools" data-instrument-form="replace" data-instrument="${escape(instrument.id)}">
        <strong>Selected sound · ${escape(compatibleChoice.name)}</strong>
        ${field('Replacement scope','scope',scopes,'',true)}<button>Replace sound</button></form>`:''}
    </details>`}
  </details>`;
}

export function instrumentRequest(form,values,sound){
  const instrument_id=form.dataset.instrument;
  const source={sound_id:sound?.resource_id,owner_id:sound?.project_id,graph_revision:sound?.applied_graph_revision};
  switch(form.dataset.instrumentForm){
    case 'create':{
      const sample_pitch=values.mode==='chromatic'
        ?{mode:'chromatic',root_key:Number(values.root_key),tune_cents:Number(values.tune_cents)}
        :{mode:'native'};
      return ['graph_instrument_create',{...source,sample_pitch}];
    }
    case 'assign':return ['instrument_track_assign',{instrument_id,track_id:values.track_id}];
    case 'track':return ['instrument_track_create',{instrument_id,changes:{name:values.name}}];
    default:{
      const scope=values.scope==='shared'?{scope:'shared'}:{scope:'track',track_id:values.scope};
      const candidate=form.dataset.instrumentForm==='apply'?{graph_revision:values.graph_revision}:source;
      return ['graph_instrument_replace',{instrument_id,...scope,...candidate}];
    }
  }
}
