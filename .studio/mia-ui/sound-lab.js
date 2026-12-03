// SPDX-License-Identifier: GPL-3.0-or-later
import {escape, options, preference, remember, token} from "/ui.js";

const starter = () => ({
  duration:1, nodes:[{id:'oscillator',primitive:'sine',parameters:{}},{id:'output-gain',primitive:'gain',parameters:{}}],
  connections:[{source:{node:'oscillator'},target:{node:'output-gain',port:'input'}}],
  modulation:[], exposed:[], output:{node:'output-gain'},
});
const field = (label,name,value,extra='') => `<label>${escape(label)} <input name="${name}" value="${escape(value)}" ${extra}></label>`;
const action = (label,name,value='',extra='') => `<button type="button" data-graph-action="${name}" data-value="${escape(value)}" ${extra}>${escape(label)}</button>`;
const select = (label,name,entries,current) => `<label>${escape(label)} <select name="${name}" aria-label="${escape(label)}">${options(entries,current)}</select></label>`;
const width=960, height=520;

export function createSoundLab(op,notice,audition,chart,resourcesChanged,useInStudio) {
  let catalog, project='', graph=starter(), selected='oscillator', saved=null, positions={}, zoom=1;
  let previous=null, current=null, history=[], future=[], target, mode, projects, openGraphs=[];
  let previewStale=false, sweep=null, presets=[], savedSound=null;
  const primitive = node => catalog.nodes[node.primitive];
  const scopedLayout = () => `sound-graph-layout:${project}:${saved?.id||'draft'}`;
  const persistLayout = () => remember(scopedLayout(),{positions,zoom});
  const readLayout = () => {
    const display=preference(scopedLayout(),{});
    positions=Object.fromEntries(Object.entries(display.positions||{}).filter(([,point])=>
      Number.isFinite(point?.x)&&Number.isFinite(point?.y)));
    zoom=Number.isFinite(display.zoom)?Math.min(1.7,Math.max(.4,display.zoom)):1;
  };
  const draftDirty = () => history.length>0;
  const openDraft = (entry=null) => {
    saved=entry;
    graph=entry?structuredClone(entry.graph):starter();
    selected=graph.nodes[0]?.id;
    history=[];future=[];previous=null;current=null;previewStale=false;sweep=null;presets=[];savedSound=null;
    readLayout();
  };
  function edit(change){
    const snapshot=structuredClone(graph);
    change(snapshot);
    if(JSON.stringify(snapshot)===JSON.stringify(graph))return;
    history=[...history.slice(-39),graph];
    graph=snapshot;future=[];previewStale=Boolean(current);
  }
  function position(id){
    const index=graph.nodes.findIndex(node=>node.id===id);
    return positions[id]||{x:32+(index%4)*202,y:36+Math.floor(index/4)*53};
  }
  function setPosition(id,x,y){
    positions[id]={x:Math.min(width-156,Math.max(4,x)),y:Math.min(height-50,Math.max(4,y))};
    const element=target?.querySelector(`[data-graph-node="${CSS.escape(id)}"]`);
    if(element){
      element.style.left=positions[id].x+'px';
      element.style.top=positions[id].y+'px';
    }
    drawWires();
  }
  function drawWires(){
    const canvas=target?.querySelector('canvas');
    if(!canvas)return;
    const context=canvas.getContext('2d');
    context.clearRect(0,0,width,height);
    for(const wire of [...graph.connections,...graph.modulation]){
      const to=wire.target?.node||wire.node;
      const start=position(wire.source.node), end=position(to);
      const x=start.x+151, y=start.y+19, ex=end.x, ey=end.y+19;
      // Audio connections: thick solid; control (modulation): thin dashed. Shape and line carry the meaning, not hue.
      context.setLineDash(wire.target?[]:[5,4]);
      context.lineWidth=wire.target?2.5:1.25;
      context.strokeStyle=wire.target?token('sound-mark'):token('text-2');
      context.beginPath();
      context.moveTo(x,y);
      const bend=Math.max(32,Math.abs(ex-x)*.35);
      context.bezierCurveTo(x+bend,y,ex-bend,ey,ex,ey);
      context.stroke();
    }
  }
  function parameterFields(node,entries){
    return entries.map(([key,label])=>{
      const contract=primitive(node).parameters[key];
      const value=node.parameters[key]??contract.default;
      const semantics=contract.mapping==='log'?`min="${Math.log(contract.minimum)}" max="${Math.log(contract.maximum)}"`:`min="${contract.minimum}" max="${contract.maximum}"`;
      const slider=contract.data_type==='integer'?'':`<label class="sr-only" for="slider-${node.id}-${key}">${escape(label)} slider</label>
        <input id="slider-${node.id}-${key}" aria-label="${escape(label)} slider" type="range" ${semantics} step="any"
        value="${contract.mapping==='log'?Math.log(value):value}" data-graph-slider="${node.id}:${key}" data-log="${contract.mapping==='log'}">`;
      return `<div class="graph-parameter" title="${escape(contract.description)}">
        ${field(`${label} (${contract.unit})`, `value-${node.id}-${key}`, value,
        `type="number" step="${contract.data_type==='integer'?'1':'any'}" min="${contract.minimum}" max="${contract.maximum}" data-graph-param="${node.id}:${key}" required`)}
        ${slider}<div class="tools">${action('Default','reset-default',`${node.id}:${key}`)}
        ${saved?action('Source value','reset-source',`${node.id}:${key}`):''}</div></div>`;
    }).join('');
  }
  function wireList(){
    const audio=graph.connections.map((wire,i)=>`<li>${escape(wire.source.node)} → ${escape(wire.target.node+'.'+wire.target.port)} ${action('Remove','remove-wire',i)}</li>`);
    const control=graph.modulation.map((wire,i)=>`<li>${escape(wire.source.node)} ⇢ ${escape(wire.node+'.'+wire.parameter)} ${action('Remove','remove-modulation',i)}</li>`);
    return `<ul class="graph-connections">${audio.join('')}${control.join('')}</ul>`;
  }
  function construct(){
    const node=graph.nodes.find(node=>node.id===selected);
    const outputs=graph.nodes.map(node=>[node.id,`${node.id} · ${primitive(node).output_domain}`]);
    const audioNodes=graph.nodes.filter(node=>primitive(node).output_domain==='audio');
    const destinations=graph.nodes.flatMap(node=>[
      ...primitive(node).inputs.map(key=>[`audio:${node.id}:${key}`,`${node.id}.${key} · audio`]),
      ...Object.entries(primitive(node).parameters).filter(([,param])=>param.modulatable)
        .map(([key,param])=>[`control:${node.id}:${key}`,`${node.id}.${key} · ${param.unit}`]),
    ]);
    const graphNodes=graph.nodes.map(node=>{
      const {x,y}=position(node.id), kind=primitive(node).category;
      return `<button type="button" class="graph-node ${kind}" data-graph-node="${node.id}" aria-pressed="${selected===node.id}"
        style="left:${x}px;top:${y}px"><strong>${escape(primitive(node).label)}</strong><small>${escape(node.id)}${graph.output.node===node.id?' · Output':''}</small></button>`;
    }).join('');
    return `<div class="graph-workbench">
      <details class="surface" open><summary>Primitives</summary>
        <form data-graph-form="add">${select('Node type','primitive',Object.entries(catalog.nodes).map(([id,node])=>[id,node.label]))}
        <button>Add node</button></form>
        <details open><summary>Connections</summary>
          <form data-graph-form="connect">${select('From','source',outputs)}${select('To','destination',destinations)}
          ${field('Depth','depth',0,'type="number" step="any"')}${field('Offset','offset',0,'type="number" step="any"')}
          <button>Add connection</button></form>${wireList()}</details>
      </details>
      <section class="surface graph-center" aria-label="Graph canvas">
        <div class="tools">${action('Zoom in','zoom',1.25)}${action('Zoom out','zoom',.8)}${action('Fit graph','fit')}
        ${select('Audio output','output',audioNodes.map(node=>[node.id,node.id]),graph.output.node)}</div>
        <div class="graph-scroll" tabindex="0" aria-label="Scroll graph canvas">
          <div class="graph-space" style="width:${width*zoom}px;height:${height*zoom}px">
            <div class="graph-canvas" style="transform:scale(${zoom})">
              <canvas width="${width}" height="${height}" aria-hidden="true"></canvas>${graphNodes}
            </div>
          </div>
        </div>
      </section>
      <details class="surface" open><summary>Node inspector</summary>
        ${node?`<h3>${escape(node.id)}</h3>
        <div class="tools">${action('Duplicate node','duplicate',node.id)}${action('Remove node','remove',node.id)}</div>
        ${parameterFields(node,Object.entries(primitive(node).parameters).map(([key,contract])=>[key,contract.label]))}
        ${Object.keys(primitive(node).parameters).length?`<form data-graph-form="expose">
          ${select('Expose parameter','parameter',Object.keys(primitive(node).parameters).map(key=>[key,key]))}
          ${field('Shape label','label','','required maxlength="48"')}<button>Expose</button></form>`:''}
        ${graph.exposed.filter(entry=>entry.node===node.id).map(entry=>`<p>${escape(entry.label)} ${action('Remove exposure','unexpose',entry.id)}</p>`).join('')}`:''}
      </details>
      </div>`;
  }
  function previewPanel(){
    const profile=current?.profile;
    return `<section class="surface graph-preview"><h2>Preview</h2>
      <div class="tools">${action('Validate graph','validate')}${action('Render graph preview','render')}
        ${current?action('Audition current','audition','current'):''}${previous?action('Audition previous','audition','previous'):''}</div>
      ${current?`<p>${previewStale?'Preview of earlier edits. ':''}${current.state==='silent'?'Silent output.':`Peak ${current.peak.toFixed(3)} · ${current.duration.toFixed(2)} s`}</p>
      ${profile?`<div class="graph-charts">${chart(current)}${chart(current,'spectrum')}</div>`:''}
      <details><summary>Generated Faust source</summary><pre>${escape(current.source)}</pre></details>`:''}
      </section>`;
  }
  function resources(){
    if(!saved)return '';
    const exposed=saved.graph.exposed.map(parameter=>[parameter.id,parameter.label]);
    return `<details class="surface graph-resources"><summary>Reusable material and experiments</summary>
      <form class="tools" data-graph-form="sound">
        ${field('Sound ID','sound_id',saved.id+'-sound','required maxlength="48"')}
        ${field('Sound name','sound_name',saved.name,'required maxlength="80"')}
        ${select('Morphology','morphology',['impulse','attack-decay','sustained','pulsating','swelling','evolving'].map(name=>[name,name]),'sustained')}
        ${field('Creative purpose','purpose','','required maxlength="300"')}<button>Save Sound Object</button>
      </form>
      ${savedSound?action('Use Sound Object in Studio','use-in-studio'):''}
      ${exposed.length?`<form class="tools" data-graph-form="preset">
        ${field('Preset ID','preset_id',saved.id+'-preset','required maxlength="48"')}
        ${field('Preset name','preset_name',saved.name,'required maxlength="80"')}<button>Save current Shape as Preset</button>
      </form>
      <form class="tools" data-graph-form="sweep">${select('Sweep parameter','parameter',exposed)}
        ${field('From value','start',100,'required type="number" step="any"')}
        ${field('To value','end',300,'required type="number" step="any"')}
        ${field('Steps','count',3,'required type="number" min="2" max="6" step="1"')}
        ${select('Spacing','scale',[['linear','Linear'],['log','Logarithmic']],'linear')}<button>Run graph sweep</button>
      </form>`:''}
      ${exposed.length?action('Load compatible Presets','presets'):''}
      ${presets.length?`<form class="tools" data-graph-form="apply-preset">
        ${select('Compatible Preset','preset',presets.map(item=>[item.id,item.name]))}<button>Apply to draft</button>
      </form>`:''}
      ${sweep?`<div class="grid">${sweep.variants.map((row,index)=>`<article class="card">
        <h3>${escape(sweep.parameter)} · ${escape(row.assignment[sweep.parameter])}</h3>
        ${chart(row.preview)}${action('Audition result','sweep-play',index)}
        ${action('Use assignment in draft','sweep-use',index)}
      </article>`).join('')}</div>`:''}</details>`;
  }
  function draw(){
    if(!target?.isConnected)return;
    const openResources=target.querySelector(".graph-resources")?.open;
    const scroller=target.querySelector('.graph-scroll');
    const scroll=scroller?[scroller.scrollLeft,scroller.scrollTop]:[0,0];
    const editing=mode==='Construct';
    target.innerHTML=`<section class="surface graph-head">
      <div class="tools">${select('Graph project','owner',[['','Choose project'],...projects.map(p=>[p.id,p.title])],project)}
      ${project?select('Saved graphs','saved',[['','New graph'],...openGraphs.map(entry=>[entry.id,entry.name])],saved?.id||''):''}
      ${saved?select('Revision','revision',saved.history.map(revision=>[revision,revision.slice(0,12)]),saved.revision):''}
      <span class="quiet">${saved?escape(saved.revision.slice(0,12)):'Draft'}${draftDirty()?' · Unsaved edits':''}</span></div>
      <form class="tools" data-graph-form="save">
        ${field('Graph ID','graph_id',saved?.id||'sound-graph','required pattern="[a-z][a-z0-9\\-]{0,47}"'+(saved?' readonly':''))}
        ${field('Graph name','name',saved?.name||'Sound graph','required maxlength="80"')}
        <button ${project?'':'disabled'}>${saved?'Save revision':'Save graph'}</button>
        ${saved?action('Fork saved revision','fork'):''}
      </form>
      <div class="tools">
        ${field('Preview duration (s)','duration',graph.duration,'type="number" min=".125" max="8" step="any"')}
        ${action('Undo graph edit','undo','',history.length?'':'disabled')}
        ${action('Redo graph edit','redo','',future.length?'':'disabled')}
        ${action('Discard graph edits','reset','',draftDirty()?'':'disabled')}
      </div>
      </section>
      ${editing?construct():`<section class="surface graph-shape"><h2>Exposed parameters</h2>
      ${graph.exposed.length?graph.nodes.map(node=>parameterFields(node,graph.exposed.filter(entry=>entry.node===node.id)
      .map(entry=>[entry.parameter,entry.label]))).join(''):'<p>Expose a node parameter in Construct to shape it here.</p>'}
      </section>`}
      ${previewPanel()}${resources()}`;
    const resourcePanel=target.querySelector(".graph-resources");
    if(resourcePanel)resourcePanel.open=Boolean(openResources);
    const next=target.querySelector('.graph-scroll');
    if(next){next.scrollLeft=scroll[0];next.scrollTop=scroll[1];}
    drawWires();
  }
  function unique(base, list){
    let id=base;
    for(let i=2;list.includes(id);i++)id=`${base}-${i}`;
    return id;
  }
  async function loadProject(owner){
    const found=owner?await op('graph_list',{project_id:owner}):[];
    project=owner;openGraphs=found;
    openDraft();
  }
  async function run(task){
    const element=target;
    element.inert=true;
    try{await task();}
    catch(error){notice(error.message,true);}
    finally{element.inert=false;draw();}
  }
  function pick(id){selected=id;draw();}
  function nodeParameter(reference,value){
    const [id,key]=reference.split(':');
    if(!Number.isFinite(value))throw Error('Enter a finite parameter value.');
    const node=graph.nodes.find(n=>n.id===id);
    const rule=primitive(node).parameters[key];
    if(value<rule.minimum||value>rule.maximum||(rule.data_type==='integer'&&!Number.isInteger(value)))
      throw Error(`${rule.label} must be ${rule.minimum} to ${rule.maximum} ${rule.unit}.`);
    edit(next=>{next.nodes.find(n=>n.id===id).parameters[key]=value;});
  }
  const editingActions={
    undo:()=>{if(history.length){future.push(graph);graph=history.pop();previewStale=Boolean(current);}},
    redo:()=>{if(future.length){history.push(graph);graph=future.pop();previewStale=Boolean(current);}},
    reset:()=>openDraft(saved),
    duplicate:id=>newNode(graph.nodes.find(node=>node.id===id)),
    remove:id=>{edit(next=>{
      next.nodes=next.nodes.filter(node=>node.id!==id);
      next.connections=next.connections.filter(wire=>wire.source.node!==id&&wire.target.node!==id);
      next.modulation=next.modulation.filter(wire=>wire.source.node!==id&&wire.node!==id);
      next.exposed=next.exposed.filter(entry=>entry.node!==id);
      if(next.output.node===id)next.output={node:next.nodes.find(node=>primitive(node).output_domain==='audio')?.id||'output'};
    });selected=graph.nodes[0]?.id;},
    'remove-wire':value=>edit(next=>next.connections.splice(Number(value),1)),
    'remove-modulation':value=>edit(next=>next.modulation.splice(Number(value),1)),
    unexpose:id=>edit(next=>{next.exposed=next.exposed.filter(entry=>entry.id!==id);}),
    'reset-default':value=>{const [id,key]=value.split(':');nodeParameter(value,primitive(graph.nodes.find(node=>node.id===id)).parameters[key].default);},
    'reset-source':value=>{const [id,key]=value.split(':');const source=saved.graph.nodes.find(node=>node.id===id);
      if(!source)throw Error('This node has no saved source value.');nodeParameter(value,source.parameters[key]);},
    zoom:value=>{zoom=Math.min(1.7,Math.max(.4,zoom*Number(value)));persistLayout();},
    fit:()=>{const space=target.querySelector('.graph-scroll'); zoom=Math.min(1,Math.max(.4,(space.clientWidth-4)/width));
      space.scrollTop=space.scrollLeft=0;persistLayout();},
    validate:async()=>{notice('Validating graph…');const result=await op('graph_compile',{graph});notice(`Graph valid · ${result.revision.slice(0,12)}`);},
    render:async()=>{notice('Rendering graph preview…');const result=await op('graph_render',{graph});
      if(current?.key!==result.key)previous=current;
      current=result;previewStale=false;
      notice(result.state==='silent'?'Graph rendered silent output.':'Graph preview ready.');},
    audition:value=>{const take=value==='current'?current:previous;if(take)audition(value==='current'?'Graph preview':'Previous graph preview',take);},
    'sweep-play':value=>{const result=sweep.variants[Number(value)];audition('Graph sweep',{...result.preview,audio:result.audio});},
    'use-in-studio':()=>useInStudio(project,savedSound.id),
    presets:async()=>{presets=await op('graph_preset_list',{project_id:project,graph_id:saved.id,revision:saved.revision});
      notice(presets.length?'Compatible Presets loaded.':'No Presets for this exact revision.');},
    'sweep-use':value=>{const destination=graph.exposed.find(entry=>entry.id===sweep.parameter);
      if(!destination)throw Error('This draft no longer exposes the sweep destination.');
      nodeParameter(`${destination.node}:${destination.parameter}`,sweep.variants[Number(value)].assignment[sweep.parameter]);},
    fork:async()=>{
      if(draftDirty())throw Error('Save or discard edits before forking a revision.');
      const id=unique(saved.id.slice(0,37)+'-copy',openGraphs.map(entry=>entry.id));
      openDraft(await op('graph_fork',{project_id:project,graph_id:saved.id,revision:saved.revision,new_id:id,name:(saved.name+' copy').slice(0,80)}));
      openGraphs=await op('graph_list',{project_id:project});notice('Independent graph saved.');
    },
  };
  function newNode(source){
    if(graph.nodes.length>=32)throw Error('A graph allows at most 32 nodes.');
    const id=unique(source.id,graph.nodes.map(n=>n.id));
    edit(next=>next.nodes.push({...structuredClone(source),id}));
    selected=id;
  }
  function formConnect(values){
    const [domain,node,key]=(values.destination||'').split(':');
    const from=graph.nodes.find(n=>n.id===values.source);
    if(!from||!node||domain!==primitive(from).output_domain)
      throw Error('Choose a compatible source and destination. Audio connects to audio; control modulates a parameter.');
    if(domain==='audio'){
      if(graph.connections.some(wire=>wire.target.node===node&&wire.target.port===key))throw Error('That input already has a connection.');
      edit(next=>next.connections.push({source:{node:from.id},target:{node,port:key}}));
    }else{
      if(graph.modulation.some(wire=>wire.node===node&&wire.parameter===key))throw Error('That parameter already has modulation.');
      edit(next=>next.modulation.push({source:{node:from.id},node,parameter:key,depth:Number(values.depth),offset:Number(values.offset)}));
    }
  }
  function attach(root){
    root.addEventListener('click',event=>{
      const node=event.target.closest('[data-graph-node]');
      if(node&&node.getAttribute('aria-pressed')!=='true')pick(node.dataset.graphNode);
      const button=event.target.closest('[data-graph-action]');
      if(button)void run(()=>editingActions[button.dataset.graphAction](button.dataset.value));
    });
    root.addEventListener('change',event=>{
      event.stopPropagation();
      const input=event.target;
      if(!['owner','saved','revision','output','duration'].includes(input.name)&&
         !input.dataset.graphParam&&!input.dataset.graphSlider)return;
      void run(async()=>{
        if(input.name==='owner'||input.name==='saved'||input.name==='revision'){
          if(draftDirty())throw Error('Save or discard graph edits before changing the source.');
          if(input.name==='owner')await loadProject(input.value);
          else if(!input.value)openDraft();
          else if(input.name==='saved')openDraft(await op('graph_inspect',{project_id:project,graph_id:input.value}));
          else openDraft(await op('graph_inspect',{project_id:project,graph_id:saved.id,revision:input.value}));
        }else if(input.name==='output')edit(next=>{next.output={node:input.value};});
        else if(input.name==='duration')edit(next=>{next.duration=Number(input.value);});
        else if(input.dataset.graphParam)nodeParameter(input.dataset.graphParam,Number(input.value));
        else if(input.dataset.graphSlider){
          const position=Number(input.value);
          const value=input.dataset.log==='true'?Math.exp(position):position;
          const [identity,key]=input.dataset.graphSlider.split(':');
          const rule=primitive(graph.nodes.find(node=>node.id===identity)).parameters[key];
          nodeParameter(input.dataset.graphSlider,Math.min(rule.maximum,Math.max(rule.minimum,value)));
        }
      });
    });
    root.addEventListener('submit',event=>{
      event.preventDefault();event.stopPropagation();
      const form=event.target;
      const values=Object.fromEntries(new FormData(form));
      void run(async()=>{
        switch(form.dataset.graphForm){
          case 'add': newNode({id:values.primitive,primitive:values.primitive,parameters:{}});break;
          case 'connect': formConnect(values);break;
          case 'expose':{
            const id=unique(values.parameter,graph.exposed.map(entry=>entry.id));
            if(graph.exposed.some(entry=>entry.node===selected&&entry.parameter===values.parameter))throw Error('That parameter is already exposed.');
            edit(next=>next.exposed.push({id,label:values.label,node:selected,parameter:values.parameter}));break;
          }
          case 'sound':{
            if(draftDirty())throw Error('Save the graph revision before making a Sound Object.');
            savedSound=await op('graph_sound_save',{project_id:project,sound:{id:values.sound_id,name:values.sound_name,
              graph_id:saved.id,graph_revision:saved.revision,morphology:values.morphology,purpose:values.purpose}});
            resourcesChanged(project);
            notice('Project Sound Object saved. Find it in Library.');break;
          }
          case 'preset':{
            const assignments=Object.fromEntries(saved.graph.exposed.map(parameter=>{
              const node=graph.nodes.find(node=>node.id===parameter.node);
              if(!node)throw Error('Restore the exposed parameter before saving its assignment.');
              const contract=primitive(node).parameters[parameter.parameter];
              if(!contract)throw Error('The active graph no longer supports that parameter.');
              return [parameter.id,node.parameters[parameter.parameter]??contract.default];
            }));
            await op('graph_preset_save',{project_id:project,preset:{id:values.preset_id,name:values.preset_name,
              graph_id:saved.id,graph_revision:saved.revision,assignments}});
            notice('Project Preset saved.');break;
          }
          case 'apply-preset':{
            const preset=presets.find(item=>item.id===values.preset);
            if(!preset||preset.graph_revision!==saved.revision)throw Error('Choose a Preset for this exact revision.');
            edit(next=>{
              for(const [id,value] of Object.entries(preset.assignments)){
                const parameter=next.exposed.find(entry=>entry.id===id);
                const source=saved.graph.exposed.find(entry=>entry.id===id);
                if(!parameter||parameter.node!==source.node||parameter.parameter!==source.parameter)
                  throw Error('Restore the original exposure before applying this Preset.');
                next.nodes.find(node=>node.id===parameter.node).parameters[parameter.parameter]=value;
              }
            });
            notice('Preset applied to the draft.');break;
          }
          case 'sweep':
            notice('Rendering graph sweep…');
            sweep=await op('graph_sweep',{project_id:project,graph_id:saved.id,revision:saved.revision,
              parameter:values.parameter,start:Number(values.start),end:Number(values.end),
              count:Number(values.count),scale:values.scale});
            notice('Graph sweep retained.');break;
          case 'save':{
            const before=positions;
            const entry=await op('graph_save',{project_id:project,graph_id:values.graph_id,name:values.name,graph,edit_token:saved?.edit_token??null});
            saved=entry;graph=structuredClone(entry.graph);history=[];future=[];presets=[];
            positions=before;persistLayout();openGraphs=await op('graph_list',{project_id:project});
            notice(`Saved graph revision ${entry.revision.slice(0,12)}.`);break;
          }
        }
      });
    });
    let drag;
    root.addEventListener('pointerdown',event=>{
      const button=event.target.closest('[data-graph-node]');
      if(!button||event.button!==0)return;
      const id=button.dataset.graphNode;
      drag={id,pointer:event.pointerId,x:event.clientX,y:event.clientY,origin:position(id),moved:false};
      button.setPointerCapture(event.pointerId);
    });
    root.addEventListener('pointermove',event=>{
      if(!drag||drag.pointer!==event.pointerId)return;
      const dx=event.clientX-drag.x,dy=event.clientY-drag.y;
      if(Math.hypot(dx,dy)>3)drag.moved=true;
      if(drag.moved)setPosition(drag.id,drag.origin.x+dx/zoom,drag.origin.y+dy/zoom);
    });
    root.addEventListener('pointerup',event=>{
      if(!drag||drag.pointer!==event.pointerId)return;
      if(drag.moved)persistLayout();
      drag=null;
    });
    root.addEventListener('pointercancel',()=>{
      if(drag)setPosition(drag.id,drag.origin.x,drag.origin.y);
      drag=null;
    });
    root.addEventListener('keydown',event=>{
      const button=event.target.closest('[data-graph-node]');
      const moves={ArrowLeft:[-10,0],ArrowRight:[10,0],ArrowUp:[0,-10],ArrowDown:[0,10]};
      if(!button||!moves[event.key])return;
      event.preventDefault();event.stopPropagation();
      const id=button.dataset.graphNode,{x,y}=position(id),[dx,dy]=moves[event.key];
      setPosition(id,x+dx,y+dy);persistLayout();
    });
  }
  return {
    active:()=>Boolean(saved||history.length),
    async open(owner,id,revision){
      if(draftDirty())throw Error('Save or discard graph edits before opening another source.');
      const [entry,items]=await Promise.all([
        op('graph_inspect',{project_id:owner,graph_id:id,revision}),op('graph_list',{project_id:owner}),
      ]);
      project=owner;openGraphs=items;openDraft(entry);
    },
    async mount(root,view,activeProject){
      const [registry,owners]=await Promise.all([catalog||op('graph_registry'),op('projects')]);
      if(!root.isConnected)return;
      target=root;mode=view;catalog=registry;projects=owners;
      if(!project&&owners.some(owner=>owner.id===activeProject))await loadProject(activeProject);
      if(!root.isConnected)return;
      attach(root);draw();
    },
  };
}
