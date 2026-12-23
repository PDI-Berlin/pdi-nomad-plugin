(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.ELNModel=api;})(typeof globalThis==='undefined'?this:globalThis,function(){
'use strict';
const VERSION='1.0', clone=x=>JSON.parse(JSON.stringify(x));
const id=()=>globalThis.crypto?.randomUUID?.() || ('local-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2));
const now=()=>new Date().toISOString();
const editable=d=>d.format_version===VERSION&&['draft','running'].includes(d.state);
const lists=['positions','layers','growth_log','bep','qms','substrate_preparation'];
function blank(run=''){
 return {format_version:VERSION,growth_run_id:run,experiment_ref:null,revision:0,state:'draft',grower:null,holder_label:null,holder_ref:null,positions:[],substrate_parameters:{rotation_rpm:null,angle_deg:null},layers:[],growth_log:[],bep:[],qms:[],substrate_preparation:[]};
}
function load(input){
 const d=clone(input);
 if(!d||typeof d!=='object'||Array.isArray(d)||typeof d.growth_run_id!=='string'||!d.format_version)throw Error('Ungültiges ELN-Dokument');
 if(!Number.isSafeInteger(d.revision)||d.revision<0)throw Error('Ungültige Revision');
 for(const k of lists){
  if(d[k]===undefined&&d.format_version===VERSION)d[k]=[];
  if(d[k]!==undefined&&!Array.isArray(d[k]))throw Error('Ungültiges Modul: '+k);
  if(['layers','growth_log','bep','qms','substrate_preparation'].includes(k)&&Array.isArray(d[k])){
    const ids=d[k].map(r=>r?.id);
    if(ids.some(x=>typeof x!=='string'||!x)||new Set(ids).size!==ids.length)throw Error('Fehlende oder doppelte IDs in '+k);
  }
 }
 return d;
}
function edit(d){
 if(!editable(d))throw Error('Schreibgeschützt');
 const n=clone(d);n.revision++;return n;
}
function upsert(d,key,patch){
 if(!['layers','bep','qms'].includes(key))throw Error('Ungültiges Modul');
 const n=edit(d), p=clone(patch);
 p.id ||= id();
 const index=n[key].findIndex(x=>x.id===p.id);
 if(index<0)n[key].push(p);
 else n[key][index]={...n[key][index],...p};
 return n;
}
function addLayer(d){
 return upsert(d,'layers',{id:id(),status:'planned',composition:'',planned_duration_s:null,nominal_thickness_nm:null,temperature_C:{T_ET:null,T_pyro:null,T_IR:null},doping:{species_raw:null,cell_temperature_C:null,expected_concentration_cm3:null},gas_flows:[],power_W:null,rotation_rpm:null,angle_deg:null,comment:'',bep_refs:[],physical_layer_refs:[]});
}
function removeLayer(d,lid){
 const layer=d.layers.find(l=>l.id===lid);if(!layer)throw Error('Layer not found');
 if((layer.physical_layer_refs||[]).length)throw Error('This layer has physical NOMAD references and cannot be deleted here');
 if([...d.growth_log,...d.qms].some(row=>row.layer_id===lid))throw Error('This layer has linked log entries; deletion would leave dangling references');
 const n=edit(d);n.layers=n.layers.filter(l=>l.id!==lid);return n;
}
// Fixed elemental palette. The chamber inventory is not assumed; any element
// outside the common MBE palette has a deterministic periodic-table color.
const elementSymbols='H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og'.split(' ');
const elementPalette={O:[255,255,255],Ar:[164,180,215],Ba:[35,139,115],Sn:[76,159,83],La:[153,62,135],In:[105,84,181],Al:[68,118,168],Ga:[79,169,102],Sr:[230,125,72],Ti:[113,118,184],Mg:[110,200,94],Fe:[185,86,67],Ge:[203,146,45],Si:[201,162,94],Sc:[102,174,166],Nd:[196,116,188],Lu:[112,135,210],Gd:[201,121,99],Dy:[155,175,75],Zn:[184,167,84],Sb:[182,80,64]};
function elementColor(symbol){
 if(Object.hasOwn(elementPalette,symbol))return [...elementPalette[symbol]];
 const i=elementSymbols.indexOf(symbol);if(i<0)return null;
 const h=(i*137.508)%360,c=0.56,x=c*(1-Math.abs(h/60%2-1)),m=0.20;
 return (h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x]).map(v=>Math.round((v+m)*255));
}
function compositionElements(input){
 let formula=String(input??'').trim().replace(/[₀-₉]/g,ch=>String('₀₁₂₃₄₅₆₇₈₉'.indexOf(ch))).replace(/\s+/g,'');
 const aliases={AlOx:'AlO','AlOₓ':'AlO',BSO:'BaSnO3',LIO:'LaInO3',STO:'SrTiO3',LAO:'LaAlO3',GSO:'GdScO3',DSO:'DyScO3',NGO:'NdGaO3'};
 if(Object.hasOwn(aliases,formula))formula=aliases[formula];
 if(!formula||formula.length>256)return null;
 let pos=0;
 function count(){const match=/^(?:\d+(?:\.\d+)?|\.\d+)/.exec(formula.slice(pos));if(!match)return 1;pos+=match[0].length;return Number(match[0]);}
 function group(depth){
  if(depth>8)return null;
  const result={};
  while(pos<formula.length&&formula[pos]!==')'){
   let part;
   if(formula[pos]==='('){pos++;part=group(depth+1);if(!part||formula[pos]!==')')return null;pos++;}
   else{const match=/^[A-Z][a-z]?/.exec(formula.slice(pos));if(!match||!elementColor(match[0]))return null;pos+=match[0].length;part={[match[0]]:1};}
   const n=count();if(!Number.isFinite(n)||n<=0)return null;
   for(const [key,value] of Object.entries(part))result[key]=(result[key]||0)+value*n;
  }
  return Object.keys(result).length?result:null;
 }
 const result=group(0);return result&&pos===formula.length&&Object.values(result).every(Number.isFinite)?result:null;
}
function compositionColor(input,dopant=null){
 const counts=compositionElements(input);if(!counts)return null;
 const entries=Object.entries(counts).filter(([symbol])=>symbol!=='O').sort(([a],[b])=>a.localeCompare(b));
 const total=entries.reduce((n,[,v])=>n+v,0);
 if(!Number.isFinite(total)||total<0)return null;
 if(total===0)return counts.O?[255,255,255]:null;
 const rgb=[0,0,0];
 for(const [symbol,n] of entries)elementColor(symbol).forEach((v,i)=>{rgb[i]+=v*n/total;});
 // Oxygen is white at 30% opacity per oxygen/cation ratio.
 const alpha=1-Math.pow(0.7,(counts.O||0)/total);
 const host=rgb.map(v=>v*(1-alpha)+255*alpha);
 // Visual dopant tint only: 75% host + 25% dopant, independent of concentration.
 const tint=dopant?compositionColor(dopant):null;
 return host.map((v,i)=>Math.round(tint?v*0.75+tint[i]*0.25:v));
}
function durationParts(total){
 if(total==null)return {minutes:null,seconds:null};
 if(typeof total!=='number'||!Number.isFinite(total)||total<0)throw Error('Invalid duration');
 const minutes=Math.floor(total/60);
 return {minutes,seconds:total-minutes*60};
}
function durationSeconds(minutes,seconds){
 if(minutes==null&&seconds==null)return null;
 const m=minutes??0,s=seconds??0;
 if(!Number.isSafeInteger(m)||m<0||typeof s!=='number'||!Number.isFinite(s)||s<0)throw Error('Enter non-negative whole minutes and non-negative seconds');
 const total=m*60+s;
 if(!Number.isFinite(total)||total>Number.MAX_SAFE_INTEGER)throw Error('Duration out of range');
 return total;
}
function layerState(d,lid,status){
 const valid=['planned','growing','completed','aborted','historical_unknown'];
 if(!valid.includes(status))throw Error('Ungültiger Layerstatus');
 const l=d.layers.find(x=>x.id===lid);if(!l)throw Error('Layer nicht gefunden');
 const p={id:lid,status};if(status==='growing'&&l.status!=='growing'&&!l.started_at)p.started_at=now();
 if(['completed','aborted'].includes(status)&&!l.ended_at)p.ended_at=now();
 return upsert(d,'layers',p);
}
function addComment(d,text,author,lid=null,eventTime=null){
 if(!String(text||'').trim()||!String(author||'').trim())throw Error('Autor und Text erforderlich');
 if(lid&&!d.layers.some(l=>l.id===lid))throw Error('Layer nicht gefunden');
 const n=edit(d), created=now();
 const t=eventTime||created;
 if(!Number.isFinite(Date.parse(t))||!/(Z|[+-]\d\d:\d\d)$/.test(t))throw Error('Zeitpunkt benötigt ISO-Zeitzone');
 n.growth_log.push({id:id(),comment:text.trim(),author:author.trim(),created_at:created,event_time:{utc:new Date(t).toISOString()},layer_id:lid});return n;
}
function addBep(d,phase){
 if(!['before','after'].includes(phase))throw Error('phase');
 return upsert(d,'bep',{id:id(),phase,element:'',cell_temperature_C:null,bep_mbar:null,selected_by_grower:false,selection_reason:'',timestamp:{utc:now()},archive_measurement_ref:null});
}
function setBepRef(d,lid,bid,checked){
 const l=d.layers.find(x=>x.id===lid),b=d.bep.find(x=>x.id===bid);
 if(!l||!b)throw Error('Referenz fehlt');
 if(checked&&!b.selected_by_grower)throw Error('BEP zuerst als akzeptiert markieren');
 const refs=new Set(l.bep_refs||[]);if(checked)refs.add(bid);else refs.delete(bid);
 return upsert(d,'layers',{id:lid,bep_refs:[...refs]});
}
function reopenLocal(d){
 if(['finalizing','closed_nomad'].includes(d.state))
  throw Error('Native finalization cannot be reopened as a local draft');
 if(d.format_version!==VERSION)throw Error('Unbekannte Version');
 if(editable(d))return d;
 const n=clone(d);n.state='draft';n.revision++;return n;
}
function treatmentTargets(d){
 if(!d.holder_ref||d.holder_occupancy_verified!==true)throw Error('Load and verify the filled holder before recording preparation');
 const rows=(d.positions||[]).filter(p=>p.usage==='substrate');
 const targets=rows.map(p=>{
  if(!p.substrate_ref||!p.substrate_id)throw Error('Unresolved substrate at '+p.position);
  return {position:p.position,substrate_id:p.substrate_id,reference:p.substrate_ref};
 });
 if(!targets.length)throw Error('No real substrates on this holder');
 if(new Set(targets.map(p=>p.reference)).size!==targets.length)throw Error('The same substrate is assigned more than once');
 return targets;
}
// Lab Library writes a standalone note line: "Atmosphere: O2; Gas flow: 0.33 sccm".
function recipeAtmosphere(text){
 const entries=new Map();
 for(const line of String(text??'').split(/\r?\n/)){
  const match=/^\s*(?:Atmosphere: (O2|Ar|Vacuum)(?:; Gas flow: (\+?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?) sccm)?|Gas flow: (\+?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?) sccm)\s*$/.exec(line);
  if(!match)continue;
  const atmosphere=match[1]??null,raw=match[2]??match[3];
  const flow=raw===undefined?null:Number(raw);
  if(flow!==null&&(!Number.isFinite(flow)||flow<0))continue;
  const value={atmosphere,gas_flows:atmosphere==='Vacuum'&&flow===null?[]:
   [{gas:atmosphere==='O2'||atmosphere==='Ar'?atmosphere:null,controller:null,flow_sccm:flow}]};
  entries.set(JSON.stringify(value),value);
 }
 return entries.size===1?{...entries.values().next().value,atmosphere_conflict:false}:
  {atmosphere:null,gas_flows:null,atmosphere_conflict:entries.size>1};
}
// Read only verified original fields; never turn recipe targets into measured values.
function recipeNominal(snapshot){
 const description=typeof snapshot?.description==='string'?snapshot.description:'';
 const power=[...new Set([...description.matchAll(/^\s*Plasma power:\s*(\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)\s*W\s*$/gmi)].map(m=>Number(m[1])).filter(Number.isFinite))];
 const number=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
 return {location:snapshot?.location||snapshot?.instruments?.[0]?.name||null,
  steps:(Array.isArray(snapshot?.steps)?snapshot.steps:[]).map(step=>({
   name:step.name??null,starting_temperature_C:number(step.starting_temperature),ending_temperature_C:number(step.ending_temperature),
   duration_s:number(step.duration),comment:step.comment??null,...recipeAtmosphere(step.comment)
  })),power_W:power.length===1?power[0]:null,
  ...recipeAtmosphere(description),description_raw:description};
}
function treatmentParameters(parameters){
 const clean=clone(parameters);
 for(const key of ['temperature_C','duration_s','flow_sccm','power_W']){
  if(clean[key]!=null&&(typeof clean[key]!=='number'||!Number.isFinite(clean[key])||(key!=='temperature_C'&&clean[key]<0)))throw Error('Invalid '+key);
 }
 if(clean.gas_flows!==undefined){
  if(!Array.isArray(clean.gas_flows)||clean.gas_flows.length!==2)throw Error('Expected two optional gas flow rows');
  clean.gas_flows=clean.gas_flows.map(row=>{
   if(!row||typeof row!=='object'||Array.isArray(row))throw Error('Invalid gas flow row');
   const gas=row.gas||null,controller=row.controller||null,flow=row.flow_sccm===''?null:row.flow_sccm??null;
   if(gas!==null&&!['O2','Ar','18O'].includes(gas))throw Error('Invalid gas');
   if(controller!==null&&!['MFC1','MFC2'].includes(controller))throw Error('Invalid controller');
   if(flow!==null&&(typeof flow!=='number'||!Number.isFinite(flow)||flow<0))throw Error('Invalid gas flow');
   return {...row,gas,controller,flow_sccm:flow};
  });
 }
 return clean;
}
function recordTreatment(d,recipe,parameters={}){
 if(!recipe?.reference||!recipe?.snapshot||!recipe?.name)throw Error('Select an existing surface treatment recipe');
 const targets=treatmentTargets(d);
 const n=edit(d);
 n.substrate_preparation ||= [];
 const clean=treatmentParameters(parameters);
 const recordedRecipe=clone(recipe);
 const structured=clean.gas_flows!==undefined;
 n.substrate_preparation.push({id:id(),recipe:recordedRecipe,holder_ref:d.holder_ref,targets,parameters:clean,
  ...(structured?{treatment_format_version:1,recipe_parameters:recipeNominal(recordedRecipe.snapshot)}:{}),author:d.grower,
  timestamp:{utc:now()},status:'documented_local',process_ref:null});
 return n;
}
// New ELN treatment drafts contain supplementary controller settings, not recipe overrides.
function saveTreatmentDraft(d,recipe,parameters={}){
 if(!Array.isArray(parameters.gas_flows)||parameters.gas_flows.length!==2)throw Error('Two MFC rows required');
 if(Object.keys(parameters).some(k=>!['gas_flows','comment','power_W'].includes(k)))throw Error('Recipe parameters cannot be overridden; select a new recipe');
 const gas_flows=parameters.gas_flows.map((row,i)=>{
  if(row?.controller!=='MFC'+(i+1))throw Error('MFC row identity mismatch');
  return {gas:row.gas??null,controller:row.controller,flow_sccm:row.flow_sccm??null};
 });
 const n=recordTreatment(d,recipe,{gas_flows,comment:parameters.comment??'',power_W:parameters.power_W??null});
 n.substrate_preparation.at(-1).treatment_format_version=3;
 return n;
}
function updateTreatmentDraft(d,eventId,recipe,parameters={}){
 if(!editable(d))throw Error('ELN is read-only');

 const old=d.substrate_preparation?.find(e=>e.id===eventId);

 if(!old)throw Error('Unknown surface treatment');

 if(old.process_ref||old.status!=='documented_local')
  throw Error('Native surface treatments cannot be edited');

 if(old.treatment_format_version!==3)
  throw Error('Historical treatment format cannot be edited');

 const n=saveTreatmentDraft(d,recipe,parameters);
 const updated=n.substrate_preparation.pop();

 const index=n.substrate_preparation.findIndex(e=>e.id===eventId);

 n.substrate_preparation[index]={
  ...clone(old),
  recipe:updated.recipe,
  parameters:updated.parameters,
  recipe_parameters:updated.recipe_parameters,
  treatment_format_version:updated.treatment_format_version,
  updated_at:now()
 };

 return n;
}

function removeTreatmentDraft(d,eventId){
 if(!editable(d))throw Error('ELN is read-only');

 const event=d.substrate_preparation?.find(e=>e.id===eventId);

 if(!event)throw Error('Unknown surface treatment');

 if(event.process_ref||event.status!=='documented_local')
  throw Error('Native surface treatments cannot be deleted');

 const n=edit(d);

 n.substrate_preparation=n.substrate_preparation.filter(
  e=>e.id!==eventId
 );

 return n;
}

function markTreatmentSaved(d,eventId,reference){
 const n=edit(d),event=n.substrate_preparation?.find(x=>x.id===eventId);
 if(!event||!reference)throw Error('Unknown treatment or process reference');
 if(event.process_ref&&event.process_ref!==reference)throw Error('Existing treatment process differs');
 event.process_ref=reference;event.status='saved_nomad';return n;
}
function reviewFinish(d){
 if(!editable(d))throw Error('Schreibgeschützt');
 // Snapshot includes unknown fields: even a change without a revision bump
 // invalidates confirmation. No changes are made during review.
 return Object.freeze({snapshot:JSON.stringify(d),run:d.growth_run_id,revision:d.revision,
  layers:Object.freeze(d.layers.map(l=>Object.freeze({composition:l.composition||'—',status:l.status})))});
}
function finish(d){
 reviewFinish(d);
 const n=edit(d);n.state='closed_local';n.closed_at=now();return n;
}
function finishReviewed(d,review,acknowledged){
 if(acknowledged!==true||!review||review.snapshot!==JSON.stringify(d))throw Error('Bestätigung fehlt oder Entwurf wurde verändert. Bitte erneut prüfen.');
 return finish(d);
}
return {VERSION,blank,load,editable,upsert,addLayer,removeLayer,elementColor,compositionElements,compositionColor,durationParts,durationSeconds,layerState,addComment,addBep,setBepRef,reopenLocal,treatmentTargets,recipeNominal,treatmentParameters,recordTreatment,saveTreatmentDraft,updateTreatmentDraft,removeTreatmentDraft,markTreatmentSaved,reviewFinish,finishReviewed,finish,clone};
});
