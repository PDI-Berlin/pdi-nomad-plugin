(function(){
'use strict';
const M=window.ELNModel, $=id=>document.getElementById(id);
const live=!!window.ELNNomad;
const historicalParams=new URLSearchParams(window.location.search);
const historicalView=historicalParams.has('experiment');
let d=M.blank(''), selected=null, view=false, dirty=false, busy=false;
const expanded=new Map([['holder',true],['bep',false],['growth_log',false],['qms',false],['layers',true]]);
let commentDrafts=[],activeHolder=null,savedEnvelope=null;
const pendingComments=()=>commentDrafts.some(c=>c.text.trim());
const el=(tag,txt,cls)=>{const n=document.createElement(tag);if(txt!==undefined&&txt!==null)n.textContent=String(txt);if(cls)n.className=cls;return n};
const permitted=()=>!historicalView&&!busy&&!view&&M.editable(d)&&!!activeHolder&&d.holder_ref===activeHolder.holder_ref;
const say=(msg,error=false)=>{$('status').textContent=msg;$('status').className=error?'danger':''};
function action(f,renderAll=true){if(historicalView)return;try{d=f(d);dirty=true;say('Lokal bearbeitet · noch nicht nach NOMAD gespeichert');if(renderAll)render();else refreshStack();}catch(e){say(e.message,true);}}
function button(text,fn,disabled=false,cls=''){let b=el('button',text,cls);b.disabled=disabled;b.onclick=fn;return b;}
function field(label,value,onChange,type='text',opts=null){let wrapper=el('label',label,'field');let inp=el(opts?'select':type==='textarea'?'textarea':'input');if(opts){for(const [v,t] of opts){const o=el('option',t);o.value=v;inp.append(o);}}else if(type!=='textarea'){inp.type=type;if(type==='number')inp.step='any'}inp.value=value??'';inp.disabled=!permitted();inp.onchange=()=>{const v=type==='number'?(inp.value===''?null:Number(inp.value)):inp.value;if(typeof v==='number'&&!Number.isFinite(v)){say('Ungültige Zahl',true);return;}onChange(v);};wrapper.append(inp);return wrapper;}
function check(checked,fn,disabled=false){const i=el('input');i.type='checkbox';i.checked=!!checked;i.disabled=disabled||!permitted();i.onchange=()=>fn(i.checked);return i;}
function shortMaterial(value){
 const raw=String(value||'').trim(),formula=raw.replace(/\s+/g,'');
 const aliases={SrTiO3:'STO',GdScO3:'GSO',DyScO3:'DSO',NdGaO3:'NGO',LaAlO3:'LAO',
  MgO:'MgO',BaSnO3:'BSO',LaInO3:'LIO',Al2O3:'Al₂O₃'};
 if(Object.hasOwn(aliases,formula))return aliases[formula];
 const elements=[...new Set(formula.match(/[A-Z][a-z]?/g)||[])].sort().join(',');
 if(elements==='La,Lu,Nd,O,Sc')return 'NLLSO';
 return formula.length<=9?(formula||'Sample'):formula.slice(0,7)+'…';
}
function holderPanel(p){
 const dl=el('dl',null,'meta holder-meta');
 for(const [k,v] of [['Growth Run ID',d.growth_run_id],['Grower',d.grower],['Date',d.experiment_date_raw],['Holder',d.holder_label],['Experiment reference',d.experiment_ref?'present':'not resolved'],['Revision',d.revision],['State',d.state]])dl.append(el('dt',k),el('dd',v??'—'));
 p.append(dl);
 const layout=el('div',null,'holder-layout'),visual=el('div',null,'holder-visual'),g=el('div',null,'holder');
 for(const pos of ['','E','','D','A','B','','C','']){
  if(!pos){g.append(el('div'));continue;}
  const r=(d.positions||[]).find(x=>x.position===pos);
  const box=el('div',null,'pos'+(r?.usage==='substrate'?' filled':r?.usage?.endsWith('_dummy')?' dummy':''));
  box.append(el('b',pos));
  if(r){
   const label=r.usage==='substrate'?shortMaterial(r.substance):r.usage==='si_dummy'?'Si':r.usage==='sapphire_dummy'?'Al₂O₃':'—';
   box.append(el('span',label));
   box.title=[r.substrate_id,r.substance,r.usage].filter(Boolean).join(' · ');
  }
  g.append(box);
 }
 const imageUrl=window.ELNNomad?.imageUrl?.(d.holder_image);
 if(imageUrl){
  const photo=el('img',null,'holder-photo');photo.alt='Original holder image';photo.loading='lazy';
  photo.onerror=()=>{photo.hidden=true;};photo.src=imageUrl;
  visual.append(photo);
 }
 visual.append(g,el('p','Holder positions · schematic','subtle'));
 const wrap=el('div',null,'tablewrap'),t=el('table',null,'holder-table'),h=el('tr');
 for(const k of ['Position','Substrate ID','Material','Orientation','Size','Insert','Usage'])h.append(el('th',k));t.append(h);
 for(const pos of ['A','B','C','D','E']){
  const r=(d.positions||[]).find(x=>x.position===pos),row=el('tr');
  const fresh=activeHolder?.positions?.find(p=>p.position===pos&&p.substrate_ref===r?.substrate_ref);
  const orientation=r?.orientation??fresh?.orientation;
  for(const v of [pos,r?r.substrate_id||'—':'—',r?.substance,orientation,r?.size,r?.insert,r?.usage||'Unassigned'])row.append(el('td',v??'—'));
  t.append(row);
 }
 wrap.append(t);layout.append(visual,wrap);p.append(layout);
}
let preparationOpen=true;
const blankPreparation=()=>({editingId:null,recipe:null,rows:null,catalogPromise:null,selected:'',visibleFlows:0,params:{power_W:null,gas_flows:[{gas:null,controller:'MFC1',flow_sccm:null},{gas:null,controller:'MFC2',flow_sccm:null}],comment:''}});
let prepState=blankPreparation();
const pendingPreparation=()=>!!prepState.editingId||!!prepState.selected||!!prepState.recipe||Object.entries(prepState.params).some(([k,v])=>k==='gas_flows'?v.some(row=>row.gas!=null||row.flow_sccm!=null):v!=null&&v!=='');

const durationMinutes=seconds=>seconds==null?null:seconds/60;
function recipeAtmosphereText(n){
 if(n.atmosphere_conflict)return 'Conflicting atmosphere notes; see original text';
 const rows=n.gas_flows||[];
 return [n.atmosphere==='Vacuum'?'Vacuum':null,...rows.map(f=>[f.gas,f.flow_sccm==null?null:f.flow_sccm+' sccm',f.controller].filter(Boolean).join(' · '))].filter(Boolean).join('; ');
}
function visibleRecipeNote(raw,nominal,includePower=false){
 // Hide only metadata already decoded and displayed; keep all real comments and conflicting notes.
 return String(raw??'').split(/\r?\n/).filter(line=>{
  const parsed=M.recipeNominal({description:line});
  if(!nominal.atmosphere_conflict&&nominal.gas_flows!==null&&parsed.gas_flows!==null&&
     parsed.atmosphere===nominal.atmosphere&&JSON.stringify(parsed.gas_flows)===JSON.stringify(nominal.gas_flows))return false;
  if(includePower&&nominal.power_W!=null&&parsed.power_W===nominal.power_W)return false;
  return true;
 }).join('\n').trim();
}
function recipeView(container,recipe,nominal=M.recipeNominal(recipe.snapshot)){
 container.replaceChildren();
 if(nominal.steps.length){
  const table=el('table'),head=el('tr');
  for(const name of ['Step','Start (°C)','End (°C)','Duration (min)','Atmosphere / gas flow','RF power (W)','Comment'])head.append(el('th',name));
  table.append(head);
  nominal.steps.forEach((step,i)=>{
   const row=el('tr');
   for(const v of [step.name?String(i+1)+' · '+step.name:i+1,step.starting_temperature_C,step.ending_temperature_C,durationMinutes(step.duration_s),recipeAtmosphereText(step)||null,nominal.power_W,visibleRecipeNote(step.comment,step)||null])row.append(el('td',v??'—'));
   table.append(row);
  });container.append(table);
 }
 if(!nominal.steps.length&&nominal.power_W!=null){
  const table=el('table'),head=el('tr'),row=el('tr');
  head.append(el('th','RF power (W)'));row.append(el('td',nominal.power_W));
  table.append(head,row);container.append(table);
 }
 const gas=recipeAtmosphereText(nominal);
 if(gas&&(!nominal.steps.length||!nominal.steps.every(step=>recipeAtmosphereText(step)===gas)))container.append(el('p','Recipe atmosphere: '+gas));
 const description=visibleRecipeNote(nominal.description_raw,nominal,true);
 if(description)container.append(el('p',description,'recipe-preview'));
}
function preparationPanel(p){
 const section=el('details',null,'preparation-card');section.open=preparationOpen;
 section.ontoggle=()=>{preparationOpen=section.open;};
 section.append(el('summary','Surface treatment · Annealing'));
 const body=el('div',null,'accordion-body');
 let targets=[];
 try{targets=M.treatmentTargets(d);}catch(e){body.append(el('p',e.message,'subtle'));}
 if(targets.length){
  const summary=el('p','Positions: '+targets.map(t=>t.position).join(', ')+' · dummies excluded','subtle');
  summary.title=targets.map(t=>t.position+' · '+t.substrate_id).join('\n');body.append(summary);
 }
 if(permitted()&&targets.length&&window.ELNNomad?.listAnnealingRecipes){
  const state=prepState;

  if(state.editingId){
   body.append(el('p',
    'Editing existing surface treatment. Save to NOMAD applies the changes.',
    'subtle'
   ));
  }
  const list=el('select'),o=el('option','Select GC / MC annealing recipe');o.value='';list.append(o);
  const info=el('p',state.recipe?'Location: '+state.recipe.chamber:'Loading recipes…','subtle');
  function populate(){
   list.replaceChildren(o);
   for(const r of state.rows||[]){
    const opt=el('option',r.chamber+' · '+r.label);opt.value=r.entry_id;list.append(opt);
   }
   list.value=state.selected;list.disabled=!state.rows?.length;
   if(!state.recipe)info.textContent=state.rows.length+' GC / MC recipes';
  }
  async function loadRecipes(){
   list.disabled=true;
   try{
    if(!state.rows){
     state.catalogPromise ||= window.ELNNomad.listAnnealingRecipes();
     state.rows=await state.catalogPromise;
    }
    if(state!==prepState)return;
    populate();
   }catch(e){if(state!==prepState)return;state.catalogPromise=null;info.textContent=e.message;retry.hidden=false;}
  }
  const retry=button('Retry recipes',()=>{retry.hidden=true;loadRecipes();});retry.hidden=true;
  const params=state.params;
  const additional=el('details');additional.open=true;
  additional.append(el('summary','Additional information (optional)'));
  const flowList=el('div',null,'surface-gas-flows');
  function renderFlows(){
   flowList.replaceChildren();
   for(const row of params.gas_flows){
    const gasFields=el('div',null,'fields surface-gas-row');
    gasFields.append(el('strong',row.controller),
     field('Gas',row.gas,v=>{row.gas=v||null;},'select',[['','—'],['O2','O₂'],['Ar','Ar'],['18O','¹⁸O']]),
     field('sccm',row.flow_sccm,v=>{row.flow_sccm=v;},'number'));
    flowList.append(gasFields);
   }
  }
  renderFlows();
  additional.append(flowList);
  additional.append(field('Comment',params.comment,v=>{params.comment=v;},'textarea'));
  const preview=el('div');
  const recipeDetails=el('details');recipeDetails.open=true;recipeDetails.hidden=!state.recipe;
  recipeDetails.append(el('summary','Recipe details · read-only'),preview);
  if(state.recipe)recipeView(preview,state.recipe);
  additional.hidden=!state.recipe;
  list.onchange=async()=>{
   state.recipe=null;state.selected=list.value;preview.replaceChildren();recipeDetails.hidden=true;additional.hidden=true;
   const id=list.value;if(!id)return;
   try{
    const r=await window.ELNNomad.readAnnealingRecipe(id);
    if(list.value!==id||state.selected!==id||state!==prepState)return;
    state.recipe=r;recipeView(preview,r);recipeDetails.hidden=false;additional.hidden=false;renderFlows();info.textContent='Location: '+r.chamber;
   }catch(e){info.textContent=e.message;}
  };
  body.append(list,info,retry,recipeDetails,additional,
   button(state.editingId?'Cancel edit':'Clear',()=>{
     prepState=blankPreparation();
     render();
    }));
  loadRecipes();
 }
 for(const r of d.substrate_preparation||[]){
  const box=el('div',null,'card');
  box.append(el('b',r.recipe?.name||'Surface treatment'),el('p',r.timestamp?.utc||'—'),
   el('p',(r.targets||[]).map(t=>t.position+' · '+t.substrate_id).join(', ')),
   el('p',r.parameters?.comment||''),el('p',r.process_ref?'NOMAD process saved and verified':'ELN record · not saved as a native process yet','subtle'));
  if(r.recipe?.snapshot){
   const details=el('details'),content=el('div');
   details.append(el('summary',r.treatment_format_version>=2?'Recipe and additional information':'Recipe and historical values'),content);
   recipeView(content,r.recipe,r.recipe_parameters||M.recipeNominal(r.recipe.snapshot));
   for(const [key,label] of [['temperature_C','Actual T (°C)'],['duration_s','Actual duration (min)'],['power_W',r.treatment_format_version>=3?'Additional RF (W)':'Actual RF (W)']]){
    if(r.parameters?.[key]!=null)content.append(el('p',label+': '+(key==='duration_s'?durationMinutes(r.parameters[key]):r.parameters[key])));
   }
   if(!r.parameters?.gas_flows&&[r.parameters?.gas,r.parameters?.controller,r.parameters?.flow_sccm].some(v=>v!=null&&v!==''))content.append(el('p','Actual gas: '+[r.parameters?.gas,r.parameters?.controller,r.parameters?.flow_sccm==null?null:r.parameters.flow_sccm+' sccm'].filter(v=>v!=null&&v!=='').join(' · ')));
   for(const flow of r.parameters?.gas_flows||[])if(r.treatment_format_version>=2?(flow.gas!=null||flow.flow_sccm!=null):Object.values(flow).some(v=>v!=null&&v!==''))content.append(el('p',(r.treatment_format_version>=2?'Additional gas: ':'Actual gas: ')+[flow.gas,flow.controller,flow.flow_sccm==null?null:flow.flow_sccm+' sccm'].filter(v=>v!=null&&v!=='').join(' · ')));
   box.append(details);
  }
  if(permitted()&&!r.process_ref&&r.status==='documented_local'){
   const controls=el('div',null,'actions');

   if(r.treatment_format_version===3){
    controls.append(button('Edit',()=>{
     if(!permitted())return;

     if(pendingPreparation()&&
        !confirm('Discard current unsaved treatment inputs?'))return;

     const state=blankPreparation();

     state.editingId=r.id;
     state.recipe=M.clone(r.recipe);
     state.selected=r.recipe.entry_id||
      String(r.recipe.reference||'').split('/archive/')[1]?.split('#')[0]||'';

     state.params=M.clone(r.parameters);
     prepState=state;
     preparationOpen=true;

     render();
     say('Editing existing surface treatment.');
    }));
   }

   controls.append(button('Delete',()=>{
    if(!permitted())return;

    if(!confirm('Remove this surface treatment from the ELN?'))return;

    if(prepState.editingId===r.id)
     prepState=blankPreparation();

    action(doc=>M.removeTreatmentDraft(doc,r.id));
   }));

   box.append(controls);
  }

  body.append(box);
 }
 section.append(body);p.append(section);
}
let stackNode=null;
function refreshStack(){
 if(!stackNode)return;
 stackNode.replaceChildren();
 for(const [i,l] of (d.layers||[]).map((l,i)=>[i,l]).reverse()){
  const dopant=String(l.doping?.species_raw??'').trim();
  const composition=String(l.composition??'').trim()||'—';
  const displayComposition=dopant?dopant+':'+composition:composition;
  const box=button('Layer '+(i+1)+' · '+displayComposition,()=>{selected=l.id;render();},false,'stack-item layer-stack-button'+(selected===l.id?' active':''));
  const thickness=l.nominal_thickness_nm==null?'—':l.nominal_thickness_nm+' nm';
  const temperature=l.doping?.cell_temperature_C;
  const dopingLine=dopant?' · '+dopant+': '+(temperature==null?'—':temperature)+' °C':'';
  box.append(el('div',thickness+dopingLine,'stack-thickness'));
  const color=M.compositionColor(l.composition,dopant);
  if(color){
   box.style.backgroundColor='rgb('+color.join(',')+')';
   const linear=v=>{v/=255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;};
   const light=color.map(linear).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
   box.style.color=light>.179?'#111':'#fff';
  }
  box.style.width='100%';stackNode.append(box);
 }
 const materials=[...new Set((d.positions||[]).filter(p=>p.usage==='substrate').map(p=>shortMaterial(p.substance)).filter(Boolean))];
 const substrate=button('Substrate · '+(materials.join(', ')||'—'),()=>{selected=null;render()},false,'stack-item'+(selected===null?' active':''));
 substrate.style.width='100%';
 const treatments=(d.substrate_preparation||[]).map(r=>r.recipe?.name).filter(Boolean);
 if(treatments.length)substrate.append(el('div','Surface treatment: '+treatments.join(' · '),'subtle'));
 stackNode.append(substrate);
 const symbols=[...new Set((d.layers||[]).flatMap(l=>[...Object.keys(M.compositionElements(l.composition)||{}),...Object.keys(M.compositionElements(l.doping?.species_raw)||{})]))].sort();
 if(symbols.length){
  const legend=el('details',null,'element-colors');legend.append(el('summary','Element colors'));
  const chips=el('div',null,'element-color-chips');
  for(const symbol of symbols){const chip=el('span',symbol,'element-color-chip');chip.style.borderLeftColor='rgb('+M.elementColor(symbol).join(',')+')';chips.append(chip);}
  legend.append(chips);stackNode.append(legend);
 }
}
function scientificField(title,value,onChange,placeholder='1E18'){
 const label=el('label',title,'field'),input=el('input');
 const format=v=>typeof v==='number'&&Number.isFinite(v)?v.toExponential().replace('e+','E').replace('e','E'):v??'';
 input.type='text';input.placeholder=placeholder;input.value=format(value);input.disabled=!permitted();
 input.onchange=()=>{
  const text=input.value.trim().replace(/\s*([eE])\s*/,'$1');
  if(!text){input.value='';value=null;onChange(null);return;}
  const number=Number(text);
  if(!/^[+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)||!Number.isFinite(number)||number<0){
   input.value=format(value);say((title||'BEP')+' must be a non-negative number',true);return;
  }
  input.value=format(number);value=number;onChange(number);
 };
 label.append(input);return label;
}
function concentrationField(value,onChange){return scientificField('Expected concentration (cm⁻³)',value,onChange);}
function durationField(l){
 const wrap=el('div',null,'duration-field');wrap.append(el('span','Nominal time','subtle'));
 const row=el('div',null,'duration-inputs');
 let parts={minutes:null,seconds:null};
 try{parts=M.durationParts(l.planned_duration_s);}catch(e){wrap.append(el('p',e.message,'danger'));}
 const min=el('input'),sec=el('input');
 for(const [input,value,step,label] of [[min,parts.minutes,'1','min'],[sec,parts.seconds,'any','s']]){
  input.type='number';input.min='0';input.step=step;input.value=value??'';input.disabled=!permitted();
  const field=el('label',label,'field duration-unit');field.append(input);row.append(field);
 }
 const update=()=>{
  try{
   const total=M.durationSeconds(min.value===''?null:Number(min.value),sec.value===''?null:Number(sec.value));
   patchLayer({planned_duration_s:total});
   const p=M.durationParts(total);min.value=p.minutes??'';sec.value=p.seconds??'';
  }catch(e){say(e.message,true);}
 };
 min.onchange=sec.onchange=update;wrap.append(row);return wrap;
}
function choices(value,options){
 const vals=options.map(x=>x[0]);return value!=null&&value!==''&&!vals.includes(value)?[...options,[value,value+' (legacy)']]:options;
}
function patchLayer(p){action(v=>M.upsert(v,'layers',{id:selected,...p}),false)}
let layerDeleteSession=null;
function layerPanel(p){
 let bar=el('div',null,'row');bar.append(button('Substrate',()=>{selected=null;render()},false,selected===null?'active':''));for(const [i,l] of (d.layers||[]).entries())bar.append(button('Layer '+(i+1),()=>{selected=l.id;render()},false,l.id===selected?'active':''));bar.append(button('+ Add new layer',()=>{action(v=>M.addLayer(v));selected=d.layers.at(-1).id;render()},!permitted(),'primary'));p.append(bar);
 const l=(d.layers||[]).find(x=>x.id===selected);
 if(!l){
  p.append(el('h2','Substrate parameters'));

  const params=d.substrate_parameters||{};
  const grid=el('div',null,'fields layer-parameter-grid');

  function updateParameter(key,value){
   if(!permitted()||selected!==null)return;

   if(value!==null&&
      (typeof value!=='number'||!Number.isFinite(value))){
    say('Enter a valid numerical value.',true);
    return;
   }

   action(x=>({
    ...x,
    revision:x.revision+1,
    substrate_parameters:{
     rotation_rpm:null,
     angle_deg:null,
     ...(x.substrate_parameters||{}),
     [key]:value
    }
   }),false);
  }

  grid.append(
   field(
    'Rotation (rpm)',
    params.rotation_rpm,
    v=>updateParameter('rotation_rpm',v),
    'number'
   ),
   field(
    'Angle (°)',
    params.angle_deg,
    v=>updateParameter('angle_deg',v),
    'number'
   )
  );

  p.append(grid);
  p.append(el('h2','Substrate · Surface treatment'));
  preparationPanel(p);
  return;
 }
 const index=d.layers.findIndex(x=>x.id===l.id);
 const review=el('div',null,'row');
 review.style.gap='6px';
 const remove=button('Delete layer',()=>{
  if(!permitted()||selected!==l.id)return;
  const session={id:l.id,holder:d.holder_ref};
  layerDeleteSession=session;
  remove.disabled=true;
  const cancel=button('Cancel',()=>{
   if(layerDeleteSession!==session)return;
   layerDeleteSession=null;review.replaceChildren();remove.disabled=false;
  });
  const approve=button('Confirm deletion',()=>{
   if(layerDeleteSession!==session||!permitted()||selected!==session.id||d.holder_ref!==session.holder)return;
   layerDeleteSession=null;
   try{
    d=M.removeLayer(d,session.id);
    selected=d.layers[Math.min(index,d.layers.length-1)]?.id||null;
    dirty=true;say('Layer removed. Use Save to NOMAD to persist.');render();
   }catch(e){review.replaceChildren();remove.disabled=false;say(e.message,true);}
  },false,'delete-layer');
  review.replaceChildren(el('span','Delete Layer '+(index+1)+'?'),cancel,approve);
 },!permitted()||!!l.physical_layer_refs?.length,'delete-layer');
 if(l.physical_layer_refs?.length)remove.title='Cannot delete a layer linked to a physical NOMAD entry';
 bar.append(remove,review);
 p.append(el('h2','Layer parameters'));
 const grid=el('div',null,'fields layer-parameter-grid');
 const nested=(k,sub,v)=>patchLayer({[k]:{...(d.layers.find(x=>x.id===selected)[k]||{}),[sub]:v}});
 grid.append(field('Composition',l.composition,v=>patchLayer({composition:v})),durationField(l),field('Nominal thickness (nm)',l.nominal_thickness_nm,v=>patchLayer({nominal_thickness_nm:v}),'number'),field('T eurotherm (°C)',l.temperature_C?.T_ET,v=>nested('temperature_C','T_ET',v),'number'),field('T pyrometry (°C)',l.temperature_C?.T_pyro,v=>nested('temperature_C','T_pyro',v),'number'),field('T IR (°C)',l.temperature_C?.T_IR,v=>nested('temperature_C','T_IR',v),'number'),field('Dopant',l.doping?.species_raw,v=>nested('doping','species_raw',v)),field('Dopant cell T (°C)',l.doping?.cell_temperature_C,v=>nested('doping','cell_temperature_C',v),'number'),concentrationField(l.doping?.expected_concentration_cm3,v=>nested('doping','expected_concentration_cm3',v)),field('Rotation (rpm)',l.rotation_rpm,v=>patchLayer({rotation_rpm:v}),'number'),field('Angle (°)',l.angle_deg,v=>patchLayer({angle_deg:v}),'number'));p.append(grid);
 p.append(el('h3','Gas flow'));
 const controllers=['MFC1','MFC2'];
 // Preserve historical rows, but never invent a controller for an ambiguous row.
 function fixedFlows(source){
  const rows=M.clone(source||[]),used=new Set();
  const fixed=controllers.map(controller=>{
   const i=rows.findIndex((r,i)=>!used.has(i)&&r?.controller===controller);
   if(i>=0){used.add(i);return rows[i];}
   return {controller,gas:'',nominal_flow_sccm:null};
  });
  return [...fixed,...rows.filter((r,i)=>!used.has(i))];
 }
 const flows=fixedFlows(l.gas_flows);
 const update=(i,k,v,rerender=false)=>{
  const current=d.layers.find(x=>x.id===l.id);
  if(!permitted()||!current||selected!==l.id)return;
  const rows=fixedFlows(current.gas_flows);
  rows[i][k]=v;
  action(x=>M.upsert(x,'layers',{id:l.id,gas_flows:rows}),rerender);
 };
 const line=el('div',null,'row fixed-layer-gas');
 Object.assign(line.style,{gap:'6px',alignItems:'flex-end',justifyContent:'flex-start'});
 function compact(control,width){
  Object.assign(control.style,{flex:'0 0 '+width+'px',width:width+'px'});
  Object.assign(control.children[0].style,{width:'100%',minWidth:'0',height:'25px',padding:'2px',boxSizing:'border-box',fontSize:'11px'});
  return control;
 }
 for(const [i,controller] of controllers.entries()){
  const f=flows[i];
  line.append(compact(field(controller,f.gas,v=>update(i,'gas',v,true),'select',
   choices(f.gas,[['','—'],['O2','O₂'],['Ar','Ar'],['18O','¹⁸O'],['mixture','Mixture']])),50),
   compact(field('sccm',f.nominal_flow_sccm,v=>{
    if(v!==null&&v<0){say('Flow must be non-negative',true);return;}
    update(i,'nominal_flow_sccm',v);
   },'number'),50));
 }
 line.append(compact(field('RF power (W)',l.power_W,v=>patchLayer({power_W:v}),'number'),85));
 p.append(line);
 for(const [i,controller] of controllers.entries()){
  const f=flows[i];
  if(f.gas==='mixture'){
   const mix=el('div',null,'mixture');
   mix.append(el('span',controller+' mixture components · total flow','subtle'));
   for(const [g,title] of [['O2','O₂'],['Ar','Ar'],['18O','¹⁸O']]){
    const label=el('label',null,'row');
    label.append(check((f.mixture_components||[]).includes(g),checked=>{
     const current=fixedFlows(d.layers.find(x=>x.id===l.id).gas_flows)[i];
     const set=new Set(current.mixture_components||[]);
     if(checked)set.add(g);else set.delete(g);
     update(i,'mixture_components',[...set]);
    }),el('span',title));mix.append(label);
   }
   p.append(mix);
  }
  if(f.legacy_flow_field!=null)p.append(el('p',controller+' legacy flow (unverified): '+f.legacy_flow_field,'subtle'));
 }
 const legacy=flows.slice(2).filter(f=>f&&(f.gas||f.nominal_flow_sccm!=null||f.legacy_flow_field!=null||(f.mixture_components||[]).length));
 if(legacy.length){
  const notes=el('details');
  notes.append(el('summary','Historical gas entries (unchanged)'));
  for(const f of legacy)notes.append(el('div',JSON.stringify(f),'subtle'));
  p.append(notes);
 }
 p.append(field('Layer comment',l.comment,v=>patchLayer({comment:v}),'textarea'));
}
const BEP_CELLS = Object.freeze(['Al','Ba','Ge','GeO','In','La','Sb','Sn','SnO']);
function bepSourceField(b){
 const value=String(b.element||'');
 const other=b.source_selection==='other'||(value!==''&&!BEP_CELLS.includes(value));
 const wrap=el('div',null,'bep-source');
 const select=field('',other?'__other__':value,v=>{
  if(v==='__other__'){
   action(x=>M.upsert(x,'bep',{id:b.id,element:other?value:'',source_selection:'other'}));
  }else{
   action(x=>M.upsert(x,'bep',{id:b.id,element:v,source_selection:'cell'}));
  }
 },'select',[['','Select cell'],...BEP_CELLS.map(v=>[v,v]),['__other__','Other']]);
 wrap.append(select);
 if(other){
  const custom=field('',value,v=>action(x=>M.upsert(x,'bep',{id:b.id,element:v.trim(),source_selection:'other'}),false));
  const input=custom.children[0];input.placeholder='Element / compound';
  custom.style.marginTop='3px';wrap.append(custom);
 }
 return wrap;
}
function bepPanel(p,phase){
 p.append(el('h3',phase==='before'?'Before growth':'After growth'),el('p','Alle Messungen bleiben erhalten. Akzeptierte Werte können separat einzelnen Layern zugeordnet werden.'));
 let wrap=el('div',null,'tablewrap'), t=el('table'),h=el('tr');for(const k of ['Use','Element/source','Cell T (°C)','BEP (mbar)'])h.append(el('th',k));t.append(h);
 for(const b of (d.bep||[]).filter(x=>x.phase===phase)){const row=el('tr');let td=el('td');td.append(check(b.selected_by_grower,v=>action(x=>M.upsert(x,'bep',{id:b.id,selected_by_grower:v}),false)));row.append(td);for(const [k,type] of [['element','text'],['cell_temperature_C','number'],['bep_mbar','scientific']]){td=el('td');const update=v=>action(x=>M.upsert(x,'bep',{id:b.id,[k]:v}),false);td.append(k==='element'?bepSourceField(b):type==='scientific'?scientificField('',b[k],update,'1.4E-8'):field('',b[k],update,type));row.append(td);}t.append(row);}
 wrap.append(t);p.append(wrap,button('+ Add BEP ('+phase+')',()=>action(x=>M.addBep(x,phase)),!permitted(),'primary'));
}
function newComment(){
 if(!permitted())return;
 const draft={id:window.crypto?.randomUUID?.()||('local-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)),
  timestamp:new Date().toISOString(),author:d.grower||'',text:''};
 commentDrafts.push(draft);expanded.set('growth_log',true);if(logSection)logSection.open=true;render();
 const input=$('commentText');if(input){input.scrollIntoView?.({block:'center'});input.focus();}
}
function growthTimeLabel(utc){
 return Number.isFinite(Date.parse(utc))?new Intl.DateTimeFormat('de-DE',{dateStyle:'short',timeStyle:'medium',timeZone:'Europe/Berlin'}).format(new Date(utc)):'Unknown time';
}
function growthElapsed(utc){
 const start=Date.parse(d.growth_start?.utc),time=Date.parse(utc);
 if(!Number.isFinite(start)||!Number.isFinite(time))return '—';
 const ms=time-start,sec=Math.floor(Math.abs(ms)/1000);
 return (ms<0?'-':'+')+Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
}
function selectGrowthComment(item,checked){
 if(!permitted()||!Number.isFinite(Date.parse(item.utc)))return;
 if(!commentDrafts.some(c=>c.id===item.id)&&!(d.growth_log||[]).some(c=>c.id===item.id))return;
 action(x=>({...x,revision:x.revision+1,
  growth_start:checked?{utc:item.utc,author:item.author,comment_id:item.id}:null}));
}
function growthPanel(p){
 const heading=el('div',null,'growth-log-heading');
 Object.assign(heading.style,{display:'flex',gap:'8px',alignItems:'center',fontSize:'11px',fontWeight:'600',marginBottom:'4px'});
 const startLegend=el('span','Growth start');
 Object.assign(startLegend.style,{flex:'0 0 90px',textAlign:'center'});
 if(Number.isFinite(Date.parse(d.growth_start?.utc)))
  startLegend.title=growthTimeLabel(d.growth_start.utc);
 const timeLegend=el('span','Timestamp');
 timeLegend.style.flex='0 0 172px';
 const deltaLegend=el('span','Δt (min:s)');
 deltaLegend.style.flex='0 0 64px';
 heading.append(startLegend,timeLegend,deltaLegend,el('span','Comment'));
 p.append(heading);
 const rows=[
  ...(d.growth_log||[]).map(r=>({id:r.id,utc:r.event_time?.utc,author:r.author,text:r.comment,raw:r.event_time?.raw})),
  ...commentDrafts.map(draft=>({id:draft.id,utc:draft.timestamp,author:draft.author,text:draft.text,draft}))
 ];
 rows.sort((a,b)=>(Date.parse(a.utc)||0)-(Date.parse(b.utc)||0));
 const start=d.growth_start;
 const selectedStart=start?.comment_id||rows.find(c=>start?.utc&&c.utc===start.utc)?.id;
 for(const item of rows){
  const row=el('div',null,'comment-draft-row');
  const mark=el('label',null,'row');
  Object.assign(mark.style,{flex:'0 0 90px',justifyContent:'center',paddingTop:'5px'});
  const startCheck=check(item.id===selectedStart,checked=>selectGrowthComment(item,checked),!Number.isFinite(Date.parse(item.utc)));
  startCheck.title='Mark this comment as growth start';
  startCheck.setAttribute?.('aria-label','Mark this comment as growth start');
  mark.append(startCheck);
  const stamp=el('span',(item.raw&&!Number.isFinite(Date.parse(item.utc))?item.raw:growthTimeLabel(item.utc))+' · '+(item.author||'—'),'comment-timestamp');
  const elapsed=el('span',growthElapsed(item.utc),'comment-elapsed');
  Object.assign(elapsed.style,{flex:'0 0 64px',fontSize:'12px',paddingTop:'5px',fontVariantNumeric:'tabular-nums'});
  elapsed.title='Time relative to growth start (min:sec)';
  row.append(mark,stamp,elapsed);
  if(item.draft){
   const draft=item.draft,input=el('textarea');
   if(draft===commentDrafts.at(-1))input.id='commentText';
   input.placeholder='Comment';input.value=draft.text;input.disabled=!permitted();
   input.oninput=()=>{draft.text=input.value;};row.append(input);
   row.append(button('×',()=>{
    if(!permitted())return;
    if(d.growth_start?.comment_id===draft.id){
     d={...d,growth_start:null,revision:d.revision+1};dirty=true;
    }
    commentDrafts=commentDrafts.filter(c=>c!==draft);render();
   },!permitted(),'comment-remove'));
  }else{
   const comment=el('div',item.text||'—','comment');
   Object.assign(comment.style,{flex:'1',minWidth:'80px',padding:'5px 0'});
   row.append(comment);
  }
  p.append(row);
 }
 p.append(button('New comment',newComment,!permitted(),'primary'));
}
function qmsPanel(p){
 for(const q of (d.qms||[])){
  const box=el('div',null,'card');box.append(el('b',q.timestamp?.utc||q.timestamp?.raw||'Unknown time'));
  for(const c of q.channels||[])box.append(el('p',(c.species||'—')+' · '+(c.value_raw??'—')+' '+(c.unit||'')));
  p.append(box);
 }
 p.append(el('p','Historical values only. QMS entry and NOMAD integration follow later.'));
}
function accordion(p,key,title,build){
 const details=el('details',null,'eln-accordion');details.dataset.section=key;details.open=!!expanded.get(key);

 const summary=el('summary',title),body=el('div',null,'accordion-body');
 build(body);details.append(summary,body);p.append(details);return details;
}
let logSection=null;
function render(){
 layerDeleteSession=null;
 $('mode').textContent=view?'Edit view':'Read-only';$('mode').disabled=false;
 let p=$('panel');
 // Preserve the actual collapsed/open state even before a queued toggle event.
 for(const child of p.children)if(child.dataset?.section)expanded.set(child.dataset.section,child.open);
 p.replaceChildren();stackNode=null;
 if(!permitted()){
  const info=el('div',null,'card');info.append(el('p',!activeHolder&&!view?'Select a filled holder and enter Growth Run ID, grower and date.':'Read-only view.'));
  if(!view&&d.format_version===M.VERSION&&!M.editable(d))info.append(button('Open local working copy',()=>action(x=>M.reopenLocal(x))));
  p.append(info);
 }
 accordion(p,'holder','Sample holder · '+(d.holder_label||'—'),holderPanel);
 accordion(p,'bep','BEP measurements · before & after',body=>{
  const columns=el('div',null,'bep-columns');
  for(const phase of ['before','after']){const col=el('section',null,'bep-column');col.dataset.phase=phase;bepPanel(col,phase);columns.append(col);}
  body.append(columns);
 });
 logSection=accordion(p,'growth_log','Growth log · '+(d.growth_log||[]).length+' comments',growthPanel);
 accordion(p,'qms','QMS log',qmsPanel);
 accordion(p,'layers','Layer stack & editor',body=>{
  const layout=el('div',null,'layer-layout'),stack=el('div',null,'stack-column'),editor=el('div',null,'layer-editor');
  stack.append(el('h3','Layer stack'));stackNode=el('div');stack.append(stackNode);refreshStack();
  layerPanel(editor);layout.append(stack,editor);body.append(layout);
 });
 const canResume=
  !busy&&!!activeHolder&&
  d.holder_ref===activeHolder.holder_ref&&
  d.format_version===M.VERSION&&
  d.state==='finalizing'&&
  !!d.finalization;

 $('finish').disabled=!permitted()&&!canResume;
 const recovery=$('recoverNativeELN');
 if(recovery)recovery.disabled=busy;

 const allocateButton=$('allocateGrowthRun');
 if(allocateButton){
  if(d.state==='closed_nomad')
   allocateButton.disabled=busy;
  else if(busy||view||!M.editable(d))
   allocateButton.disabled=true;
 }


 $('finish').textContent=
  d.state==='finalizing'
   ?'Resume Finalization'
   :d.state==='closed_nomad'
    ?'Experiment Finalized'
    :'Finish Experiment';
 $('saveNomad').disabled=
  busy||!activeHolder||
  d.holder_ref!==activeHolder.holder_ref||
  d.format_version!==M.VERSION||
  ['finalizing','closed_nomad'].includes(d.state);
 $('saveNomadBottom').disabled=$('saveNomad').disabled;
}
// Two-stage confirmation; native modal disables the background. Every open
// creates a fresh review session. Cancel/Escape discards it without editing.
const finishDialog=$('finishDialog'), finishContent=$('finishContent');
let finishSession=null;
function resetFinish(){
 finishSession=null;finishContent.replaceChildren();
}
function cancelFinish(){
 resetFinish();
 if(finishDialog.open)finishDialog.close();
 $('finish').focus();
}
finishDialog.addEventListener('cancel',e=>{e.preventDefault();cancelFinish();});
finishDialog.addEventListener('close',()=>{if(!finishDialog.open)resetFinish();});
function renderNativeFinishPlan(plan,holder){
 const panel=el('div',null,'card');
 panel.append(
  el('h3','Native NOMAD finalization plan'),
  el('p','Target upload: '+(
   holder.target_upload_name||plan.upload_id
  )),
  el('p','Upload ID: '+plan.upload_id),
  el('p','Filled Holder: '+holder.holder_label),
  el('p','Experiment: '+plan.filename),
  el('p','Stacks: '+plan.post_normalization_plan.length),
  el('p','Physical layers: '+(
   plan.layer_ids.length*plan.post_normalization_plan.length
  ))
 );

 for(const stack of plan.post_normalization_plan){
  const section=el('div',null,'card');

  section.append(el('h3',stack.stack_id));

  const rows=[
   {
    name:stack.mandatory_layer_1,
    layer:stack.mandatory_layer_1_properties,
    source:'Normalizer + native writer'
   },
   ...stack.extra_layer_archives.map(extra=>({
    name:extra.thin_film.lab_id,
    layer:extra.nominal_properties_local_only,
    source:'Native writer'
   }))
  ];

  for(const row of rows){
   const layer=row.layer;

   const doping=layer.dopant
    ? ' · '+layer.dopant+
      (layer.dopantValue
       ? ' '+layer.dopantValue+' '+layer.dopantUnit
       : '')
    : '';

   section.append(
    el('p',row.name),
    el('p',layer.composition+' · '+
     layer.thicknessNm+' nm'+doping),
    el('p',row.source,'subtle')
   );
  }

  panel.append(section);
 }

 panel.append(el('p',
  'The ELN growth reference time does not set the physical growth start.',
  'subtle'
 ));

 return panel;
}

function finishStepOne(){
 if(!permitted()||finishDialog.open)return;
 if(pendingComments()||pendingPreparation()){say('Use Save to NOMAD before finishing.',true);return;}
 try{
  const review=M.reviewFinish(d);
  if(!activeHolder)
   throw Error('Load a verified Filled Holder first.');

  const plan=window.ELNFinalize.build(
    d,activeHolder,window.NomadMbeDrafts,
    {allowPendingTreatments:true}
   );

  finishSession={review,plan,step:1};
  const session=finishSession;
  const title=el('h2','Review native experiment plan');title.id='finishTitle';
  const info=el('div',null,'card');
  info.append(el('p','Growth Run: '+(review.run||'—')),el('p','Revision: '+review.revision),
   el('p','ELN data: '+(dirty?'Local changes not exported':'No pending local edits')),
   el('p','Layer overview:'));
  review.layers.forEach((l,i)=>info.append(el('div','Layer '+(i+1)+' · '+l.composition)));
  if(!review.layers.length)info.append(el('p','No growth layers documented.'));

  const treatments=d.substrate_preparation||[];

  info.append(el('p','Surface treatments: '+treatments.length));

  for(const event of treatments){
   info.append(el('div',
    (event.recipe?.name||'Surface treatment')+
    ' | '+(event.targets||[]).map(t=>t.position).join(', ')+
    ' | '+(event.process_ref
     ?'Native process already verified'
     :'Native process will be created')
   ));
  }
  const proceed=button('Continue',()=>{if(finishSession===session)finishStepTwo();},false,'primary');
  const cancel=button('Cancel',cancelFinish);
  const controls=el('div',null,'finish-controls');controls.append(cancel,proceed);
  finishContent.replaceChildren(el('p','Step 1 of 2 · Review','subtle'),title,
   el('p','Review the remaining documented layers before closing the ELN draft.'),info,
   renderNativeFinishPlan(plan,activeHolder),
   el('p','Preview only: no native entries will be created yet.'),
   controls);
  finishDialog.showModal();cancel.focus();
 }catch(e){resetFinish();say(e.message,true);}
}
async function runNativeFinalization(...args){
 return window.PdiWriteFeedback.run(
  'eln-finalize',
  'Finalizing MBE experiment in NOMAD',
  ()=>runNativeFinalizationImpl(...args),
  $('finish')
 );
}

async function runNativeFinalizationImpl(plan=null){
 if(busy||!activeHolder||
    d.holder_ref!==activeHolder.holder_ref)return;

 if(d.state!=='finalizing'&&!permitted())return;

 busy=true;

 try{
  render();

  const native=window.ELNNativeClient.createClient({
   fetch:window.fetch.bind(window),
   apiBase:window.NOMAD_API_BASE,
   nativeWriter:window.NomadMbeWriter,
   lifecycleWriter:window.NomadMbeLifecycleWrite,
   sampleLifecycle:window.PdiSampleLifecycle
  });

  // Reload the persisted state before starting or resuming.
  const latest=await window.ELNNomad.loadDraft(
   d.growth_run_id,activeHolder
  );

  if(JSON.stringify(latest)!==JSON.stringify(savedEnvelope)){
   throw Error(
    'The saved ELN revision has changed. Reload before continuing.'
   );
  }

  if(d.state!=='finalizing'){
   await window.ELNNomad.checkGrowthRun(d.growth_run_id);
   const available=await window.ELNNomad.listHolders();

   if(!available.some(
    holder=>holder.entry_id===activeHolder.holder_entry_id
   )){
    throw Error(
     'Filled Holder has already been assigned to an experiment.'
    );
   }

   const fresh=await window.ELNNomad.readHolder(
    activeHolder.holder_entry_id
   );

   const verifiedPlan=window.ELNFinalize.build(
     d,fresh,window.NomadMbeDrafts,
     {allowPendingTreatments:true}
    );

   if(JSON.stringify(verifiedPlan)!==JSON.stringify(plan)){
    throw Error(
     'Holder occupancy or finalization plan has changed.'
    );
   }

   activeHolder=fresh;

    await window.ELNNomad.reserveGrowthRun(
     d.growth_run_id,activeHolder
    );
  }

  const persistence=
   window.ELNNomad.createFinalizationPersistence(
    activeHolder,savedEnvelope,envelope=>{
     savedEnvelope=envelope;
     d=M.load(envelope.document);
     dirty=false;

     say(
      'Finalization: '+
      (d.finalization?.stage||d.state)
     );

     render();
    }
   );

  const orchestrator=window.ELNOrchestrator.createClient({
   adapter:window.ELNFinalize,
   writer:native.writer,
   lifecycle:native.lifecycle,
   persist:persistence.persist,
   claimHolder:window.ELNNomad.claimHolder,

    saveTreatment:(document,event,holder)=>
     window.ELNNomad.saveTreatment(
      document,event,holder,window.PdiSampleLifecycle
     )
  });

  d=await orchestrator.run(d,plan,activeHolder);

  dirty=false;
  view=true;

  say('Experiment finalized successfully in NOMAD.');

 }catch(error){
  say(
   'Finalization interrupted: '+error.message+
   '. Do not create another experiment for this run.',
   true
  );

 }finally{
  busy=false;
  render();
 }
}

function finishStepTwo(){
 if(!finishDialog.open||finishSession?.step!==1)return;
 finishSession.step=2;
 const session=finishSession;
 const title=el('h2','Confirm Experiment Finalization');title.id='finishTitle';
 const consent=el('input');consent.type='checkbox';consent.checked=false;
 const label=el('label',null,'finish-consent');
 label.append(consent,el('span','I confirm that the documented surface treatments were performed and that the growth layers correspond to the experiment.'));
 const submit=button('Confirm & Finish Experiment',()=>{
  if(!finishDialog.open||finishSession!==session||session.step!==2||!consent.checked||!permitted())return;
  submit.disabled=true;
  try{
   // Validate the reviewed snapshot without closing it locally.
   M.finishReviewed(d,session.review,consent.checked);
   cancelFinish();
   void runNativeFinalization(session.plan);
  }catch(e){cancelFinish();say(e.message,true);}
 },true,'finish-button');
 consent.onchange=()=>{submit.disabled=!consent.checked;};
 const cancel=button('Cancel',cancelFinish),controls=el('div',null,'finish-controls');
 controls.append(cancel,submit);
 finishContent.replaceChildren(el('p','Step 2 of 2 · Confirmation','subtle'),title,
  el('p','This creates pending native surface treatments, the NOMAD experiment and physical layers, updates sample and holder lifecycle states, and saves the finalized ELN with native references.'),label,controls);
 cancel.focus();
}

function openRecoveryDialog(){
 if(busy)return;

 const existing=document.getElementById('elnRecoveryDialog');

 if(existing)existing.remove();

 const dialog=el('dialog');
 dialog.id='elnRecoveryDialog';

 Object.assign(dialog.style,{
  width:'min(560px,90vw)',
  padding:'24px',
  border:'1px solid #888',
  borderRadius:'10px',
  background:'var(--panel, white)',
  color:'inherit'
 });

 const title=el('h2','Recover saved ELN');

 const description=el('p',
  'Select a Filled Holder and one of its saved Growth Runs.'
 );

 const holderInput=el('select');
 const runInput=el('select');

 const holderLabel=el('label','Filled Holder','field');
 holderLabel.append(holderInput);

 const runLabel=el('label','Growth Run ID','field');
 runLabel.append(runInput);

 for(const input of [holderInput,runInput]){
  input.style.width='100%';
  input.style.boxSizing='border-box';
  input.disabled=true;
 }

 const details=el('div');
 Object.assign(details.style,{
  marginTop:'14px',
  padding:'12px',
  border:'1px solid #aaa',
  borderRadius:'6px',
  lineHeight:'1.7'
 });

 const warning=el('p','Searching saved ELNs ...');
 warning.style.color='#b45309';

 const discard=el('input');
 discard.type='checkbox';

 const discardLabel=el('label');
 discardLabel.append(
  discard,
  document.createTextNode(' Discard unsaved local changes')
 );

 discardLabel.hidden=
  !(dirty||pendingComments()||pendingPreparation());

 const controls=el('div');

 Object.assign(controls.style,{
  display:'flex',
  justifyContent:'flex-end',
  gap:'12px',
  marginTop:'20px'
 });

 let available=[];
 let discoveryWarning='';

 function option(value,label){
  const o=el('option',label);
  o.value=value;
  return o;
 }

 function currentHolder(){
  return available.find(
   h=>h.entry_id===holderInput.value
  );
 }

 function currentRun(){
  return currentHolder()?.runs.find(
   r=>r.run===runInput.value
  );
 }

 function updateDetails(){
  const r=currentRun();

  details.replaceChildren();

  recover.disabled=!r;

  if(!r){
   details.hidden=true;
   return;
  }

  details.hidden=false;

  for(const [label,value] of [
   ['Status',r.state],
   ['Grower',r.grower||'—'],
   ['Experiment date',r.date||'—'],
   ['Layers',r.layers],
   ['Saved revision',r.save_index],
   ['Document revision',r.revision??'—'],
   ['Last saved',r.saved_at||'—']
  ]){
   const line=el('div');
   line.append(
    el('strong',label+': '),
    document.createTextNode(String(value))
   );
   details.append(line);
  }
 }

 function updateRuns(){
  const holder=currentHolder();

  runInput.replaceChildren(
   option('','Select Growth Run')
  );

  for(const r of holder?.runs||[]){
   runInput.append(option(
    r.run,
    r.run+' · '+r.state+' · Revision '+r.save_index
   ));
  }

  runInput.disabled=!holder?.runs.length;

  if(holder?.runs.length===1){
   runInput.value=holder.runs[0].run;
  }else if(holder?.runs.some(
   r=>r.run===d.growth_run_id
  )){
   runInput.value=d.growth_run_id;
  }

  updateDetails();
 }

 const cancel=button('Cancel',()=>{
  dialog.close();
 });

 const recover=button('Recover ELN',()=>{
  const holder=currentHolder();
  const run=currentRun();

  if(!holder||!run)return;

  if((dirty||pendingComments()||pendingPreparation())&&
     !discard.checked){
   warning.textContent=
    'Confirm that unsaved local changes may be discarded.';
   return;
  }

  dialog.close();

  void recoverNativeFinalization(
   run.run,holder.entry_id
  );
 },true);

 for(const b of [cancel,recover]){
  b.type='button';
 }

 holderInput.onchange=()=>{
  warning.textContent=discoveryWarning;
  updateRuns();
 };

 runInput.onchange=updateDetails;

 controls.append(cancel,recover);

 dialog.append(
  title,description,
  holderLabel,runLabel,
  details,discardLabel,warning,controls
 );

 details.hidden=true;

 dialog.addEventListener('close',()=>dialog.remove(),{
  once:true
 });

 document.body.append(dialog);
 dialog.showModal();

 void (async()=>{
  try{
   const result=await window.ELNNomad.discoverSavedELNs();

   if(!dialog.isConnected||!dialog.open)return;

   available=result.holders;

   holderInput.replaceChildren(
    option('','Select Filled Holder')
   );

   for(const h of available){
    holderInput.append(option(
     h.entry_id,
     h.label+' ('+h.runs.length+' ELN'+
     (h.runs.length===1?'':'s')+')'
    ));
   }

   holderInput.disabled=!available.length;

   discoveryWarning=result.warnings.length
    ?'Some ELNs could not be inspected: '+
      result.warnings.join('; ')
    :'';

   warning.textContent=discoveryWarning||
    (available.length?'':'No saved ELNs found.');

   if(available.length===1){
    holderInput.value=available[0].entry_id;
   }else if(available.some(
    h=>h.entry_id===activeHolder?.holder_entry_id
   )){
    holderInput.value=activeHolder.holder_entry_id;
   }

   updateRuns();

  }catch(error){
   if(dialog.isConnected){
    warning.textContent='Discovery failed: '+error.message;
   }
  }
 })();
}

let syncRecoveredBinding=null;

async function recoverNativeFinalization(run,holderId){
 if(busy)return;

 busy=true;

 try{
  render();

  const recovered=await window.ELNNomad.recoverFinalization(
   run.trim(),holderId.trim()
  );

  const next=M.load(recovered.envelope.document);

  d=next;
  activeHolder=recovered.holder;
  savedEnvelope=recovered.envelope;
  selected=d.layers?.[0]?.id||null;

  commentDrafts=[];
  prepState=blankPreparation();

  dirty=false;
  view=!M.editable(d);

  if(typeof syncRecoveredBinding!=='function')
   throw Error('ELN binding controller unavailable.');

  syncRecoveredBinding(activeHolder);

  say(
   d.state==='closed_nomad'
    ?'Finalized ELN recovered.'
    :d.state==='finalizing'
     ?'ELN recovered. Resume Finalization to continue.'
     :'Editable ELN recovered. Revision '+
       savedEnvelope.save_index+' loaded.'
  );

 }catch(error){
  say('Recovery failed: '+error.message,true);

 }finally{
  busy=false;
  render();
 }
}

const recoveryButton=button(
 'Recover ELN',
 openRecoveryDialog
);

recoveryButton.type='button';

recoveryButton.id='recoverNativeELN';

$('finish').insertAdjacentElement(
 'afterend',recoveryButton
);

$('finish').onclick=()=>{
 if(d.state==='finalizing'){
  void runNativeFinalization();
 }else{
  finishStepOne();
 }
};
$('open').onchange=async e=>{if(busy)return;const f=e.target.files[0];if(!f)return;if((dirty||pendingComments()||pendingPreparation())&&!confirm('Nicht exportierte lokale Änderungen verwerfen?')){e.target.value='';return;}try{d=M.load(JSON.parse(await f.text()));dirty=false;view=true;activeHolder=null;savedEnvelope=null;commentDrafts=[];prepState=blankPreparation();selected=d.layers?.[0]?.id||null;say('ELN-Dokument lokal geöffnet.');render();}catch(err){say(err.message,true);}e.target.value='';};
function materializeDraft(){
 let next=d;
 for(const c of commentDrafts){
  if(!c.text.trim()){
   if(d.growth_start?.comment_id===c.id)throw Error('Enter text for the growth-start comment before saving.');
   continue;
  }
  next=M.addComment(next,c.text,c.author,null,c.timestamp);
  next.growth_log.at(-1).id=c.id;
 }
 if(pendingPreparation()){
  if(!prepState.recipe)throw Error('Select a verified recipe before saving the surface treatment.');
  next=prepState.editingId
   ?M.updateTreatmentDraft(
     next,prepState.editingId,prepState.recipe,prepState.params
    )
   :M.saveTreatmentDraft(
     next,prepState.recipe,prepState.params
    );
 }
 return next;
}
$('export').onclick=()=>{try{const snapshot=materializeDraft(),blob=new Blob([JSON.stringify(snapshot,null,2)+'\n'],{type:'application/json'}),url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download=(d.growth_run_id||'eln').replace(/[^a-zA-Z0-9._-]/g,'_')+'_eln.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);say('JSON exportiert; keine NOMAD-Änderung.');}catch(e){say(e.message,true);}};
$('mode').onclick=()=>{view=!view;render()};window.addEventListener('beforeunload',event=>{if(dirty||pendingComments()||pendingPreparation()){event.preventDefault();event.returnValue='';}});
$('saveNomad').onclick=async()=>{
 if(['finalizing','closed_nomad'].includes(d.state)){
  say('Finalization revisions are managed by the native workflow.',true);
  return;
 }

 if(busy||!activeHolder||
    d.holder_ref!==activeHolder.holder_ref||
    d.format_version!==M.VERSION)return;

 if(!permitted()&&(pendingComments()||pendingPreparation())){
  say('Return to edit mode before saving new inputs.',true);
  return;
 }

 try{
  const next=materializeDraft();

  if(next!==d){
   d=next;
   dirty=true;
   commentDrafts=[];
   prepState=blankPreparation();
  }

 }catch(e){
  say(e.message,true);
  return;
 }

 busy=true;
 render();

 try{
  await window.ELNNomad.checkGrowthRun(d.growth_run_id);

  await window.ELNNomad.reserveGrowthRun(
   d.growth_run_id,activeHolder
  );

  savedEnvelope=await window.ELNNomad.saveDraft(
   d,activeHolder,savedEnvelope
  );

  dirty=false;

  say(
   'ELN revision '+savedEnvelope.save_index+
   ' saved and verified. Surface treatments remain editable until finalization.'
  );

 }catch(e){
  say('Save: '+e.message,true);
 }finally{
  busy=false;
  render();
 }
};
$('saveNomadBottom').onclick=()=>$('saveNomad').onclick();
const originalSaveNomad=$('saveNomad').onclick;

$('saveNomad').onclick=()=>window.PdiWriteFeedback.run(
 'eln-save',
 'Saving ELN to NOMAD',
 ()=>originalSaveNomad(),
 $('saveNomad')
);

function bindingPanel(){
 const p=$('binding');p.replaceChildren();
 if(!live){p.append(el('p','NOMAD configuration unavailable.'));return;}
 const run=el('input');run.placeholder='Growth Run ID (e.g. m84414)';
 const recentRuns=el('select');
 recentRuns.id='pdiRecentGrowthRuns';
 recentRuns.title='Recent Growth Run IDs';
 recentRuns.setAttribute('aria-label','Recent Growth Run IDs');
 recentRuns.style.width='auto';
 recentRuns.style.maxWidth='135px';
 recentRuns.disabled=true;

 const recentPlaceholder=el('option','Recent IDs');
 recentPlaceholder.value='';
 recentRuns.append(recentPlaceholder);

 const newRun=button('New',()=>void allocateNewRun());
 newRun.type='button';
 newRun.id='allocateGrowthRun';
 newRun.disabled=true;

 const runControls=el('div');
 runControls.style.display='flex';
 runControls.style.gap='6px';
 run.style.flex='1';
 run.style.minWidth='0';
 runControls.append(run,recentRuns,newRun);

 const registryStatus=el(
  'p','Checking Growth Run registry…','subtle'
 );
 const grower=el('input');grower.placeholder='Grower';
 const date=el('input');date.type='date';date.value=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format(new Date());
 const list=el('select');list.disabled=true;
 const status=el('p','Checking available filled holders…','subtle');
 const fields=el('div',null,'fields');
 for(const [name,input] of [['Filled holder',list],['Growth Run ID',runControls],['Grower',grower],['Date',date]]){
  const l=el('label',name,'field');l.append(input);fields.append(l);
 }
 const target=el('p','Target upload: —','subtle');
 p.append(fields,status,registryStatus,target);
 function showTarget(h){
  const id=h?.target_upload_id||/\/uploads\/([^/]+)\/archive\//.exec(h?.holder_ref||'')?.[1];
  target.textContent='Target upload: '+(id?(h.target_upload_name?h.target_upload_name+' · ':'')+id:'—');
 }
 let catalog=[],preview=null,loading=false,applying=false,pendingApply=false;
 const inputs=[list,run,grower,date];
 let registryReady=false;
 let autoAllocateNewRun=false;

 function updateNewRunButton(){
  if(d.state==='closed_nomad'){
   newRun.disabled=busy||loading||applying;
   return;
  }
  newRun.disabled=
   busy||loading||applying||view||
   !M.editable(d)||
   !registryReady||
   !list.value;
 }

 let recentRequest=0;

 recentRuns.onchange=()=>{
  const entryId=recentRuns.value;
  recentRuns.value='';

  if(!entryId)return;

  const dialog=el('dialog');
  dialog.style.cssText=
   'width:min(1200px,94vw);max-width:94vw;padding:16px;';

  const close=button('Close',()=>dialog.close());
  close.type='button';

  const frame=el('iframe');
  frame.title='MBE Experiment · Read-only';
  frame.style.cssText='width:100%;height:78vh;border:0;';
  frame.src='eln?'+new URLSearchParams({
   experiment:entryId
  }).toString();

  dialog.append(close,frame);
  document.body.append(dialog);

  dialog.addEventListener('close',()=>dialog.remove(),{
   once:true
  });

  dialog.showModal();
 };

 async function refreshRecentExperiments(){
  const requestId=++recentRequest;
  recentRuns.disabled=true;

  try{
   const entries=await window.ELNNomad.listRecentExperiments(20);

   if(requestId!==recentRequest)return;

   const placeholder=el(
    'option','Recent IDs ('+entries.length+')'
   );
   placeholder.value='';
   recentRuns.replaceChildren(placeholder);

   for(const entry of entries){
    const option=el('option',entry.run);
    option.value=entry.entry_id;
    recentRuns.append(option);
   }

   recentRuns.value='';
   recentRuns.disabled=!entries.length;
   recentRuns.title='Open experiment in read-only mode';

  }catch(error){
   if(requestId!==recentRequest)return;
   recentRuns.replaceChildren(
    el('option','Recent IDs unavailable')
   );
   recentRuns.title=error.message;
  }
 }

 async function refreshGrowthRuns(){
  void refreshRecentExperiments();
  registryReady=false;
  updateNewRunButton();

  try{
   const result=await window.ELNNomad.listGrowthRuns('m8');

   registryReady=result.initialized;

   registryStatus.textContent=result.initialized
    ?'MBE 8 · Next candidate: '+result.next_candidate
    :'MBE 8 · Counter not initialized.';

  }catch(e){
   registryStatus.textContent=
    'Growth Run registry unavailable: '+e.message;
  }finally{
   updateNewRunButton();
  }
 }

 async function allocateNewRun(){
  if(newRun.disabled||busy||loading||applying)return;

  if(d.state==='closed_nomad'){
   const previousGrower=d.grower||null;

   d=M.blank('');
   d.grower=previousGrower;
   d.experiment_date_raw=new Intl.DateTimeFormat(
    'sv-SE',{timeZone:'Europe/Berlin'}
   ).format(new Date());

   activeHolder=null;
   savedEnvelope=null;
   preview=null;
   selected=null;
   commentDrafts=[];
   prepState=blankPreparation();
   layerDeleteSession=null;
   resetFinish();

   dirty=false;
   view=false;
   pendingApply=false;

   catalog=[];
   syncFields();
   status.textContent='Select a new filled holder.';
   say('New ELN initialized. Previous experiment remains saved.');
   render();

   autoAllocateNewRun=true;

   await refreshCatalog();
   await refreshGrowthRuns();

   if(list.value&&registryReady&&!newRun.disabled){
    await allocateNewRun();
   }
   return;
  }

  const holderId=list.value;
  if(!holderId)return;

  const content=
   !!d.growth_start?.utc||
   Object.values(d.substrate_parameters||{}).some(v=>v!=null)||
   ['layers','bep','growth_log','qms',
    'substrate_preparation'].some(k=>d[k]?.length);

  if(dirty&&(content||savedEnvelope)||
     pendingComments()||pendingPreparation()){
   say('Save current ELN changes before allocating a run.',true);
   return;
  }

  busy=true;
  inputs.forEach(x=>x.disabled=true);
  updateNewRunButton();
  render();

  let allocated=null;

  try{
   const available=await window.ELNNomad.listHolders();

   if(!available.some(h=>h.entry_id===holderId))
    throw Error('Filled Holder is no longer available.');

   const verified=await window.ELNNomad.readHolder(holderId);

   if(idOf(preview)===holderId&&
      signature(preview)!==signature(verified))
    throw Error('Holder loadout changed. Select again.');

   allocated=await window.ELNNomad.allocateGrowthRun(
    verified,'m8'
   );

   run.value=allocated.growth_run_id;

  }catch(e){
   say('Growth Run allocation: '+e.message,true);
  }finally{
   busy=false;
   inputs.forEach(x=>x.disabled=false);
   fillOptions(holderId);
   updateNewRunButton();
   render();
  }

  if(allocated){
   autoAllocateNewRun=false;
   await applySelection();

   if(run.value===allocated.growth_run_id){
    say('Growth Run '+allocated.growth_run_id+
     ' reserved for selected Filled Holder.');
   }

   await refreshGrowthRuns();
  }
 }
 const idOf=h=>h?.holder_entry_id||null;
 function fillOptions(wanted){
  const blank=el('option','Select filled holder');blank.value='';
  list.replaceChildren(blank);
  for(const h of catalog){
   const o=el('option',h.label+' · '+h.entry_id);o.value=h.entry_id;list.append(o);
  }
  list.value=catalog.some(h=>h.entry_id===wanted)?wanted:'';
  list.disabled=loading||applying||!catalog.length;
  updateNewRunButton();
 }
 function syncFields(){
  fillOptions(idOf(activeHolder||preview));
  showTarget(activeHolder||preview);
  run.value=d.growth_run_id||'';grower.value=d.grower||'';
  if(d.experiment_date_raw)date.value=d.experiment_date_raw;
 }
 syncRecoveredBinding=holder=>{
  preview=holder;

  if(!catalog.some(h=>h.entry_id===holder.holder_entry_id)){
   catalog.push({
    entry_id:holder.holder_entry_id,
    label:holder.holder_label,
    upload_id:holder.target_upload_id
   });
  }

  syncFields();
 };

 function signature(h){
  return JSON.stringify([...(h.positions||[])].sort((a,b)=>a.position.localeCompare(b.position))
   .map(x=>[x.position,x.usage,x.substrate_ref,x.insert_ref||null]));
 }
 async function applySelection(){
  if(loading){pendingApply=true;return;}
  if(busy||applying)return;
  const c={id:list.value,run:run.value.trim(),grower:grower.value.trim(),date:date.value};
  const complete=/^m[0-9]+$/i.test(c.run)&&!!c.grower&&!!c.date&&!!c.id;
  const same=activeHolder&&idOf(activeHolder)===c.id&&d.growth_run_id===c.run;
  if(same&&complete){
   if(M.editable(d)&&!view){
    if(d.grower!==c.grower||d.experiment_date_raw!==c.date){
     d={...d,grower:c.grower,experiment_date_raw:c.date,revision:d.revision+1};dirty=true;render();
    }
   }else syncFields();
   return;
  }
  const content=!!d.growth_start?.utc||
   Object.values(d.substrate_parameters||{}).some(v=>v!=null)||['layers','bep','growth_log','qms','substrate_preparation'].some(k=>d[k]?.length);
  if((dirty&&(content||savedEnvelope)||pendingComments()||pendingPreparation())&&!confirm('Discard unsaved ELN changes and switch selection?')){
   syncFields();return;
  }
  const oldPreview=preview;
  applying=true;busy=true;inputs.forEach(x=>x.disabled=true);render();
  try{
   if(c.id&&!catalog.some(h=>h.entry_id===c.id))throw Error('Holder is no longer available.');
   if(c.id&&idOf(preview)!==c.id)preview=await window.ELNNomad.readHolder(c.id);
   if(!c.id)preview=null;
   let next=M.blank(c.run);
   Object.assign(next,preview||{},{grower:c.grower||null,experiment_date_raw:c.date});
   let saved=null;
   if(complete){
    const available=await window.ELNNomad.listHolders();
    if(!available.some(h=>h.entry_id===c.id))throw Error('Holder already assigned to an experiment.');
    const verified=await window.ELNNomad.readHolder(c.id);
    if(signature(verified)!==signature(preview))throw Error('Holder loadout changed. Select again.');
    preview=verified;Object.assign(next,verified);
    await window.ELNNomad.checkGrowthRun(c.run);
    saved=await window.ELNNomad.loadDraft(c.run,verified);
    if(saved){
     next=M.load(saved.document);
     if(signature(next)!==signature(verified))throw Error('Saved ELN loadout differs. Manual review required.');
    }
   }
   d=next;activeHolder=complete?preview:null;savedEnvelope=saved;selected=d.layers?.[0]?.id||null;
   commentDrafts=[];prepState=blankPreparation();dirty=complete&&!saved;view=false;
   syncFields();
   status.textContent=complete?(saved?'Saved ELN revision '+saved.save_index+' loaded.':'ELN ready · Save to NOMAD when ready.'):
    (preview?'Holder loaded. Enter Growth Run ID, grower and date.':'Select an available filled holder.');
   say(status.textContent);
  }catch(e){status.textContent=e.message;preview=activeHolder||oldPreview;syncFields();say(e.message,true);}
  finally{applying=false;busy=false;inputs.slice(1).forEach(x=>x.disabled=false);fillOptions(idOf(activeHolder||preview));render();}
 }
 async function refreshCatalog(){
  if(loading||busy||applying)return;
  loading=true;list.disabled=true;

  const started=Date.now();
  status.textContent='Loading holders from NOMAD...';

  const previous=idOf(activeHolder||preview);
  try{
   catalog=await window.ELNNomad.listHolders(message=>{
    status.textContent=message;
   });
   fillOptions(previous);
   if(previous&&!catalog.some(h=>h.entry_id===previous)){
    status.textContent='Selected holder is no longer unassigned. Current ELN data retained.';
    return;
   }
   status.textContent=
    catalog.length+' unassigned filled holder(s) · '+
    ((Date.now()-started)/1000).toFixed(1)+' s';

  }catch(e){catalog=[];fillOptions(null);status.textContent='Holder check failed: '+e.message;return;}
  finally{
   loading=false;
   list.disabled=!catalog.length;
   updateNewRunButton();
  }
  if(pendingApply||!previous&&!view&&list.value){pendingApply=false;await applySelection();}
 }
 list.onchange=async()=>{
  await applySelection();
  updateNewRunButton();

  if(autoAllocateNewRun&&list.value&&
     registryReady&&!newRun.disabled){
   await allocateNewRun();
  }
 };
 for(const input of [run,grower,date])input.onchange=applySelection;
 const refreshVisible=()=>{
  if(document.hidden)return;
  if(window.frameElement&&window.frameElement.getClientRects().length===0)return;
  refreshCatalog();
 };
 // Refresh on visibility changes, not on dropdown focus.
 document.addEventListener?.('visibilitychange',refreshVisible);
 // The PDI Lab keeps its iframes alive while navigating between apps.
 if(typeof MutationObserver!=='undefined'&&window.frameElement){
  new MutationObserver(refreshVisible).observe(window.frameElement,{attributes:true,attributeFilter:['class','style','hidden']});
 }
 refreshCatalog();
 refreshGrowthRuns();
}
async function openHistoricalELN(){
 view=true;

 document.title='MBE Experiment · Read-only';
 document.querySelector('h1').textContent='MBE Experiment';
 document.querySelector('.tools').style.display='none';
 document.querySelector('.finish-footer').style.display='none';

 const binding=$('binding');

 try{
  say('Loading experiment…');

  const result=await window.ELNNomad.readExperimentELN(
   historicalParams.get('experiment')
  );

  const data=result.experiment.data;

  binding.replaceChildren(
   el('h2',result.run||'MBE Experiment'),
   el('p','Read-only experiment documentation','subtle')
  );

  if(!result.envelope){
   binding.append(el('p',
    'Historical experiment without an ELN JSON document.'
   ));

   for(const key of ['name','lab_id','datetime','description']){
    if(typeof data[key]==='string'&&data[key])
     binding.append(el('p',key+': '+data[key]));
   }

   $('panel').replaceChildren();
   say('Native NOMAD experiment loaded.');
   return;
  }

  d=M.load(result.envelope.document);
  savedEnvelope=result.envelope;
  selected=d.layers?.[0]?.id||null;

  binding.append(
   el('p','Grower: '+(d.grower||'—')),
   el('p','Date: '+(d.experiment_date_raw||'—'))
  );

  for(const key of expanded.keys())expanded.set(key,true);

  render();
  say('Finalized ELN · Read-only');

 }catch(error){
  $('panel').replaceChildren();
  say('Could not load experiment: '+error.message,true);
 }
}

if(historicalView){
 void openHistoricalELN();
}else{
 bindingPanel();
 render();
}
})();
