const test = require('node:test');
const assert = require('node:assert/strict');
const Life = require('../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_lifecycle.js');
const Details = require('../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js');
const ref=id=>({reference:'../uploads/u/archive/'+id+'#/data'});
const entry=(id,type,more={})=>({entry_id:id,data:{m_def:type,lab_id:id,...more}});
const substrate=entry('sub',Life.SUBSTRATE);
const first=entry('m1_A',Life.STACK,{substrate:ref('sub'),datetime:'2025-01-01',parent_sample:ref('sub')});
const current=entry('m2_A',Life.STACK,{substrate:ref('sub'),datetime:'2025-02-01',parent_sample:ref('m1_A')});
const sibling=entry('m2_B',Life.STACK,{substrate:ref('other')});
const exp=entry('exp',Life.EXP,{lab_id:'m2',datetime:'2025-02-01',samples:[ref('m2_A'),ref('m2_B')],
    growth_run_logfiles:ref('growth'),characterization:{afm:[ref('ambiguous')],
        xrd:[{...ref('xrd-a'),sample_id:'m2_A'},{...ref('xrd-b'),sample_id:'m2_B'}]}});
const life={...Life.build([substrate,first,current,sibling],[exp],[],[]),experiments:[exp],cuts:[]};
test('sample dossier includes physical substrate and predecessors, never siblings',()=>{
    const stages=Details.lineage(life,'m2_A');
    assert.deepEqual(stages.map(x=>x.id),['m2_A','m1_A','sub']);
    assert.equal(stages[2].scope,'Original substrate');
    const matches=Details.matchMeasurement(life,'m2_A',stages,{samples:[ref('sub'),ref('m2_B')],datetime:'2024-12-01'});
    assert.deepEqual(matches,[{stage:'sub',scope:'Original substrate'}]);
});
test('legacy substrate link is labeled unverified, not treated as physical ancestry',()=>{
    const unknown=entry('old',Life.STACK,{substrate:ref('sub')});
    const l=Life.build([substrate,unknown],[],[],[]);
    const stages=Details.lineage(l,'old');
    assert.equal(stages[1].physical,false);
    assert.match(Details.matchMeasurement(l,'old',stages,{samples:[ref('sub')]} )[0].scope,/not verified/);
});
test('run-wide characterization does not become individual sample data, explicit XRD sample ID is respected',()=>{
    const links=Details.experimentLinks(life,'m2_A',Details.lineage(life,'m2_A'));
    assert.ok(links.some(x=>x.id==='growth'&&x.stage==='m2_A'));
    assert.ok(links.some(x=>x.id==='xrd-a'&&x.stage==='m2_A'));
    assert.ok(!links.some(x=>x.id==='xrd-b'));
    assert.equal(links.find(x=>x.id==='ambiguous').stage,null);
    assert.match(links.find(x=>x.id==='ambiguous').scope,/unverified/);
    const dedup=Details.uniqueLinks([...links,{id:'ambiguous',method:'AFM',stage:'m2_A',scope:'Current sample'}]);
    assert.equal(dedup.find(x=>x.id==='ambiguous').stage,'m2_A');
});
test('reverse reference metadata pagination follows cursor; errors are not empty results',async()=>{
    const requests=[];
    const fetcher=async (url,opts)=>{
        requests.push(JSON.parse(opts.body));
        return {ok:true,json:async()=>({data:[{entry_id:'e'+requests.length}],pagination:requests.length===1?{next_page_after_value:'next'}:{}})};
    };
    const result=await Details.pages('/api','/entries/query',{'entry_references.target_entry_id':{any:['sub']}},{include:['entry_id']},fetcher);
    assert.equal(result.length,2);assert.equal(requests[1].pagination.page_after_value,'next');
    await assert.rejects(Details.pages('/api','/entries/query',{}, {},async()=>({ok:false,status:422})),/422/);
});
test('laser reflectance is centre A, never the individual measurement of an off-centre position',()=>{
    const lr = {laser_reflectance_intensity:{value:'/hdf5#/lr/value',time:'/hdf5#/lr/time'}};
    const a=Details.experimentLinks(life,'m2_A',Details.lineage(life,'m2_A')).find(x=>x.method==='Growth');
    const b=Details.experimentLinks(life,'m2_B',Details.lineage(life,'m2_B')).find(x=>x.method==='Growth');
    assert.equal(a.centerStage,'m2_A');
    assert.equal(Details.reflectometryLink(a,lr).stage,'m2_A');
    assert.equal(Details.reflectometryLink(b,lr).stage,null);
    assert.match(Details.reflectometryLink(b,lr).scope,/not this sample/);
    assert.equal(Details.positionOf('m2',first),null);
    assert.equal(Details.positionOf('m2',sibling),'B');
    assert.equal(Details.reflectometryLink(a,{}),null);
    assert.equal(Details.reflectometryLink(b,ref('lr')).id,'lr');
});
test('run dropdown groups direct outputs once and cut descendants by nearest growth, excludes general stacks',()=>{
    const exp1=entry('exp1',Life.EXP,{lab_id:'m1',samples:[ref('m1_A')]});
    const cut=entry('m2_A_cut',Life.STACK,{parent_sample:ref('m2_A')});
    const general=entry('general',Life.STACK);
    const samples=[sibling,substrate,first,current,cut,general];
    const experiments=[exp,exp1];
    const l={...Life.build(samples,experiments,[],[]),samples,experiments};
    assert.deepEqual(Details.growthGroups(l,Life.STACK),[
        {run:'m1',samples:[{id:'m1_A',name:'m1_A'}]},
        {run:'m2',samples:[{id:'m2_A',name:'m2_A'},{id:'m2_A_cut',name:'m2_A_cut'},{id:'m2_B',name:'m2_B'}]}
    ]);
});
test('layer details decode actual dashboard film archive fields and preserve nominal doping units',()=>{
    const film=entry('film','pdi_nomad_plugin.mbe.materials.ThinFilmMbe',{
        geometry:{height:20e-9},components:[{pure_substance:{molecular_formula:'BaSnO3'}}],
        description:'Nominal dopant: La\nNominal doping value: 1e19 cm^-3\nGrowth notes: test',
        dopants:[{element:'La',doping_level:1e25,atomic_fraction:0.01,mass_fraction:0.02}]
    });
    const data=Details.layerSummary(ref('film'),film);
    assert.equal(data.material,'BaSnO3');
    assert.equal(data.thickness,'20 nm');
    assert.equal(data.nominal,'La · 1e19 cm^-3');
    assert.equal(data.stored,'La · 1e+19 cm⁻³ · 1 at.% · 2 wt.%');
    const missing=Details.layerSummary(ref('film'),entry('film','Film'));
    assert.equal(missing.thickness,'Not specified');
    assert.equal(missing.nominal,'');
    assert.equal(Details.layerSummary(ref('unavailable')).missing,true);
});
test('layers are loaded in a compact batch on demand and remain in stack order',async()=>{
    const calls=[];
    const get=async(base,ids,fields)=>{
        calls.push({ids,fields});
        if(ids[0]==='stack') return [entry('stack',Life.STACK,{layers:[ref('old'),ref('new'),ref('missing')]})];
        return [entry('new','Film',{geometry:{height:2e-9}}),entry('old','Film',{geometry:{height:10e-9}})];
    };
    const rows=await Details.loadLayers('/api','stack',get);
    assert.deepEqual(rows.map(r=>r.name),['old','new','missing']);
    assert.deepEqual(rows.map(r=>r.thickness),['10 nm','2 nm',undefined]);
    assert.equal(rows[2].missing,true);
    assert.equal(calls.length,2);
    assert.deepEqual(calls[1].ids,['old','new','missing']);
    assert.deepEqual(calls[1].fields.geometry,{height:'*'});
});
test('sample catalog uses two persistent dropdowns instead of the general stack table',()=>{
    const html=require('node:fs').readFileSync(require('node:path').join(__dirname,
        '../../src/pdi_nomad_plugin/mbe/pdi_lab/templates/samples.html'),'utf8');
    assert.match(html,/<select id="runSelect"/);
    assert.match(html,/<select id="sampleSelect"/);
    assert.doesNotMatch(html,/General Thin Film Stacks|<table|catalog'\).hidden/);
    const inline=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
    assert.doesNotThrow(()=>new (require('node:vm').Script)(inline));
});

test('layer table renders four shared headings and one linked row per layer',()=>{
    const node=(tag,text,cls)=>({
        tag,textContent:text,cls,children:[],
        append(...items){this.children.push(...items);}
    });
    const layers=[
        {name:'m8001_A_lyr_1',material:'SnO2',thickness:'20 nm',nominal:'',entry:{entry_id:'a',upload_id:'u'}},
        {name:'m8001_A_lyr_2',material:'BaSnO3',thickness:'50 nm',nominal:'La · 1E19 cm^-3'},
        {name:'missing',missing:true}
    ];
    const wrapper=Details.renderLayerTable(layers,node,()=>node('a','Open NOMAD entry'));
    const [head,body]=wrapper.children[0].children;
    assert.deepEqual(head.children[0].children.map(x=>x.textContent),
        ['Layer ID','Material','Nominal thickness','Nominal doping']);
    assert.equal(body.children.length,3);
    assert.equal(body.children[0].children[0].children[0].textContent,'m8001_A_lyr_1');
    assert.equal(body.children[0].children[3].textContent,'Not specified');
    assert.equal(body.children[1].children[3].textContent,'La · 1E19 cm^-3');
    assert.equal(body.children[2].children[1].colSpan,3);
});
test('dossier panels can collapse, close completely and reopen without duplicates',async()=>{
    const node=(tag,text,cls)=>({
        tag,textContent:text,cls,children:[],
        setAttribute(k,v){this[k]=v;},
        append(...items){for(const item of items){item.parent=this;this.children.push(item);}},
        remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);}
    });
    const active=new Map(), content=node('div');
    let renders=0;
    const open=method=>Details.openDossierPanel(active,content,node,method,async()=>{renders++;});
    open('Overview');open('Growth');
    const original=active.get('Overview');
    original.open=false;
    open('Overview');
    assert.equal(original.open,true);
    assert.equal(content.children.length,2);
    const close=original.children[0].children[0];
    assert.equal(close['aria-label'],'Close Overview');
    let prevented=false,stopped=false;
    close.onclick({preventDefault(){prevented=true;},stopPropagation(){stopped=true;}});
    assert.ok(prevented&&stopped);
    assert.equal(active.has('Overview'),false);
    assert.equal(content.children.length,1);
    assert.equal(active.has('Growth'),true);
    open('Overview');
    assert.notEqual(active.get('Overview'),original);
    assert.equal(content.children.length,2);
    assert.equal(renders,3);
    await Promise.resolve();
});
test('lazy catalog reads only run IDs initially, follows exact cuts and stops at newer growth outputs',async()=>{
    const old=entry('old',Life.STACK,{lab_id:'m1_A',substrate:ref('sub')});
    const oldB=entry('oldB',Life.STACK,{lab_id:'m1_B',substrate:ref('other')});
    const child=entry('child',Life.STACK,{lab_id:'m1_A_cut'});
    const newer=entry('newer',Life.STACK,{lab_id:'m2_A',datetime:'2025-02-01',parent_sample:ref('child'),substrate:ref('sub')});
    const unrelated=entry('unrelated',Life.STACK);
    const sub=entry('sub',Life.SUBSTRATE), other=entry('other',Life.SUBSTRATE);
    const holder=entry('holder',Life.HOLDER,{positions:[{name:'A',substrate:ref('sub')},{name:'B',substrate:ref('other')}]});
    const cut=entry('cut',Life.CUT,{datetime:'2025-01-02',parent_sample:ref('old'),children_samples:[ref('child')]});
    const e1=entry('e1',Life.EXP,{lab_id:'m1',datetime:'2025-01-01',samples:[ref('old'),ref('oldB')],substrate_holder:ref('holder')});
    const e2=entry('e2',Life.EXP,{lab_id:'m2',datetime:'2025-02-01',samples:[ref('newer')]});
    const data=[old,oldB,child,newer,unrelated,sub,other,holder,cut,e1,e2];
    const byId=new Map(data.map(e=>[e.entry_id,e]));
    const allRefs=e=>JSON.stringify(e.data);
    const requests=[];
    const api={...Life,query:async(base,schema,fields)=>{
        requests.push({kind:'initial',schema,fields});
        return [e1,e2].map(e=>({...e,data:{m_def:Life.EXP,lab_id:e.data.lab_id}}));
    }};
    const getArchives=async(base,ids,fields)=>{
        requests.push({kind:'archive',ids,fields});
        return ids.map(id=>byId.get(id)).filter(Boolean);
    };
    const getPages=async(base,path,query,required)=>{
        requests.push({kind:'index',path,query,required});
        const [target,types]=query.and;
        return data.filter(e=>types.entry_type.any.includes(e.data.m_def.split('.').pop())&&
            target['entry_references.target_entry_id'].any.some(id=>allRefs(e).includes('/archive/'+id+'#')))
            .map(e=>({entry_id:e.entry_id,entry_type:e.data.m_def.split('.').pop()}));
    };
    const catalog=Details.createCatalog('/api',api,getArchives,getPages);
    assert.deepEqual(await catalog.runs(),[{run:'m1',experimentIds:['e1']},{run:'m2',experimentIds:['e2']}]);
    assert.deepEqual(requests,[{kind:'initial',schema:Life.EXP,fields:{m_def:'*',lab_id:'*'}}]);
    assert.deepEqual(await catalog.runSamples('m1'),[
        {id:'old',name:'m1_A'}, {id:'child',name:'m1_A_cut'}, {id:'oldB',name:'m1_B'}
    ]);
    const graph=await catalog.sampleLife('newer');
    assert.deepEqual(Details.lineage(graph,'newer').map(s=>s.id),['newer','child','old','sub']);
    assert.equal(graph.historyApplies('newer','sub','2024-12-31'),true);
    assert.equal(graph.historyApplies('newer','old','2025-02-03'),false);
    assert.ok(!requests.some(r=>r.kind==='archive'&&r.ids.includes('unrelated')));
    assert.ok(!requests.some(r=>r.kind==='archive'&&r.ids.includes('other')));
    assert.ok(!requests.some(r=>r.kind==='archive'&&('geometry' in r.fields||'figures' in r.fields)));
    const count=requests.length;
    assert.equal(await catalog.sampleLife('newer'),graph);
    await catalog.runSamples('m1');
    assert.equal(requests.length,count);
    let loaded=0;
    await catalog.panel('layers:newer',async()=>++loaded);
    await catalog.panel('layers:newer',async()=>++loaded);
    assert.equal(loaded,1);
    // Refresh uses a new catalog and cannot reuse stale promises.
    await Details.createCatalog('/api',api,getArchives,getPages).runs();
    assert.equal(requests.filter(r=>r.kind==='initial').length,2);
});
test('process history requests only reverse references to the selected lineage',async()=>{
    const calls=[];
    const oldTreatment=entry('oldClean','Cleaning',{samples:[ref('m1_A')],datetime:'2025-01-15'});
    const lateTreatment=entry('lateClean','Cleaning',{samples:[ref('m1_A')],datetime:'2025-03-01'});
    const siblingTreatment=entry('siblingClean','Cleaning',{samples:[ref('m2_B')],datetime:'2025-01-15'});
    const datasets=[oldTreatment,lateTreatment,siblingTreatment];
    const getPages=async(base,path,query)=>{
        calls.push(query);
        const [schema,targets]=query.and;
        if(!schema['section_defs.definition_qualified_name'].endsWith('.Cleaning'))return [];
        return datasets.filter(e=>targets['entry_references.target_entry_id'].any.some(id=>
            JSON.stringify(e.data.samples).includes('/archive/'+id+'#'))).map(e=>({entry_id:e.entry_id}));
    };
    const getArchives=async(base,ids)=>datasets.filter(e=>ids.includes(e.entry_id));
    const rows=await Details.history('/api',life,'m2_A',Life,getPages,getArchives);
    assert.deepEqual(rows.map(e=>e.entry_id),['oldClean','exp']);
    for(const q of calls)assert.deepEqual(q.and[1]['entry_references.target_entry_id'].any,['m2_A','m1_A','sub']);
});

test('XRD pairs linear and log by scan axis and angular and reciprocal maps',()=>{
    const f=(label,x,y,type='scatter',scale)=>({label,figure:{data:[{type}],layout:{width:800,height:700,xaxis:{title:{text:x}},yaxis:{title:{text:y},type:scale}}}});
    const a=f('Intensity over omega (linear scale)','$\\omega$','Intensity','scatter','linear');
    const b=f('Intensity over omega (log scale)','$\\omega$','Intensity','scatter','log');
    const c=f('Intensity over 2theta (linear scale)','2θ','Intensity','scatter','linear');
    const d=f('Intensity over 2theta (logarithmic scale)','2θ','Intensity','scatter','log');
    const e=f('RSM','ω','2θ','heatmap');
    const g=f('RSM','$q_x$','$q_z$','scatter');
    const h=f('Other plot','a','b');
    assert.deepEqual(Details.xrdFigureRows([b,c,g,a,d,e,h]),[[a,b],[c,d],[e,g],[h]]);
    assert.equal(Details.xrdLayout(a.figure.layout).width,undefined);
    assert.equal(Details.xrdLayout(a.figure.layout).height,460);
    assert.equal(a.figure.layout.width,800);
});
test('AFM uses a browser image preview without treating FLT as an image',()=>{
    const base='/nomad-oasis/api/v1', entry={upload_id:'u'};
    assert.equal(Details.rawImageUrl(base,entry,'AFM/sub image.FLT'),base+'/uploads/u/raw/AFM/sub%20image.FLT?compress=false');
    for(const file of ['../foo.flt','/foo.flt','a/../b','a/./b']) assert.equal(Details.rawImageUrl(base,entry,file),null);
    assert.equal(Details.afmPreviewFile({image:'scan.FLT',crop_image:'scan.png'}),'scan.png');
    assert.equal(Details.afmPreviewFile({image:'scan.FLT'}),null);
    assert.equal(Details.afmPreviewFile({image:'scan.jpg'}),'scan.jpg');
});
test('FLT previews fetch the authorized file and use physical AFM axes without mixing datasets',async()=>{
    const blob=new Blob(['SPMLab']);
    const preview={name:'Height',x:[0.5],y:[0.5],z:[[12]],xy_unit:'µm',z_unit:'nm',resolution:[1,1],stride:1};
    const calls=[];
    const result=await Details.loadFltPreview('/nomad-oasis/api/v1',{upload_id:'u'},'scan.FLT',async(url,options)=>{
        calls.push({url,options});
        return calls.length===1?{ok:true,blob:async()=>blob}:{ok:true,json:async()=>preview};
    });
    assert.equal(result,preview);
    assert.equal(calls[0].url,'/nomad-oasis/api/v1/uploads/u/raw/scan.FLT?compress=false');
    assert.equal(calls[1].url,'/nomad-oasis/dashboards/pdi-lab/afm-preview');
    assert.equal(calls[1].options.body,blob);
    const plot=Details.afmPlot(preview);
    assert.equal(plot.data[0].z,preview.z);
    assert.equal(plot.data[0].colorbar.title.text,'Height (nm)');
    assert.equal(plot.layout.yaxis.scaleanchor,'x');
    await assert.rejects(Details.loadFltPreview('/nomad-oasis/api/v1',{upload_id:'u'},'scan.FLT',async()=>({ok:false,status:403})),/403/);
});

test('actual angular and Q-vector RSM labels pair, but one-dimensional coupled scans do not',()=>{
    const f=(label,x,y,type='scatter')=>({label,figure:{data:[{type}],layout:{xaxis:{title:{text:x}},yaxis:{title:{text:y}}}}});
    const a=f('RSM 2θ-ω','ω (°)','2θ (°)');
    const b=f('RSM Q-vectors','$q_{\\parallel}$ (Å⁻¹)','$q_{\\perp}$ (Å⁻¹)');
    const c=f('Intensity over 2θ-ω (linear scale)','2θ-ω','Intensity');
    const d=f('Intensity over 2θ-ω (log scale)','2θ-ω','Intensity');
    assert.deepEqual(Details.xrdFigureRows([a,b,c,d]),[[a,b],[c,d]]);
    assert.equal(Details.rsmKind(c),'');
});

test('compact maps constrain the domain and put colorbars directly beside the plot',()=>{
    const original={width:1400,height:400,xaxis:{range:[61,62],scaleanchor:'y'},
        yaxis:{range:[67,70]},coloraxis:{colorscale:'Viridis',colorbar:{x:1.5}}};
    const layout=Details.compactMapLayout(original);
    assert.deepEqual(layout.xaxis.range,[61,62]);
    assert.deepEqual(layout.yaxis.range,[67,70]);
    assert.equal(layout.xaxis.constrain,'domain');
    assert.equal(layout.xaxis.constraintoward,'right');
    assert.equal(layout.xaxis.scaleanchor,undefined);
    assert.equal(layout.yaxis.scaleanchor,'x');
    assert.equal(layout.yaxis.constrain,'domain');
    assert.equal(layout.coloraxis.colorbar.x,1.025);
    assert.equal(original.coloraxis.colorbar.x,1.5);
    const traces=[{type:'scatter',marker:{showscale:true,colorbar:{x:2,title:{text:'Log intensity'}}}}];
    const compact=Details.compactMapTraces(traces);
    assert.equal(compact[0].marker.colorbar.x,1.025);
    assert.equal(compact[0].marker.colorbar.title.text,'Log intensity');
    assert.equal(traces[0].marker.colorbar.x,2);
    const plot=Details.afmPlot({scan_size:[1,1],xy_unit:'µm',z_unit:'nm',flattening:'first-order-line'});
    assert.deepEqual(plot.layout.xaxis.range,[0,1]);
    assert.deepEqual(plot.layout.yaxis.range,[0,1]);
    assert.equal(plot.data[0].colorbar.title.text,'Relative height (nm)');
    assert.equal(plot.data[0].colorbar.x,1.025);
});
