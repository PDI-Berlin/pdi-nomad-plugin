/* Read-only sample dossier. Only explicit references establish identity. */
(function(root, factory) {
    const api = factory(root);
    if (typeof module !== 'undefined') module.exports = api;
    if (root) root.PdiSampleDetails = api;
})(typeof window !== 'undefined' ? window : null, function(root) {
    'use strict';
    const METHODS = ['Overview','Layer structure','Process history','MBE Experiment','Growth','RHEED','Reflectometry','AFM','XRD','Hall','XPS','Light microscopy'];
    const labels = {sample_cut:'Cutting',cleaning:'Cleaning',annealing:'Annealing',backside_coating:'Back coating'};
    const processTypes = {
        cleaning:'nomad_material_processing.general.Cleaning',
        annealing:'nomad_material_processing.general.Annealing',
        backside_coating:'pdi_nomad_plugin.general.schema.BackSideCoatingPDI'
    };
    const refId = r => typeof r === 'object' && r ? refId(r.reference) :
        typeof r === 'string' ? r.match(/\/archive\/([^/#?]+)/)?.[1] || null : null;
    const nameOf = e => e?.data?.lab_id || e?.data?.name || e?.entry_name || e?.entry_id || 'Unknown';
    const dateOf = d => d.datetime || d.starting_time || d.start_time || d.ending_time || '';
    // Group under the run that produced the sample, not all ancestral runs.
    function growthGroups(life, stackType) {
        const direct = new Map(), groups = new Map();
        for (const exp of life.experiments || []) {
            const run = exp.data.lab_id;
            if (!run) continue;
            for (const output of exp.data.samples || []) {
                const id = refId(output);
                if (!id) continue;
                if (!direct.has(id)) direct.set(id,new Set());
                direct.get(id).add(run);
            }
        }
        const compare = (a,b) => a.localeCompare(b,undefined,{numeric:true});
        for (const entry of life.samples || []) {
            if (entry.data.m_def !== stackType) continue;
            const id = entry.entry_id;
            const runs = new Set(), seen = new Set(), pending = [id];
            while (pending.length) {
                const next = pending.pop();
                if (seen.has(next)) continue;
                seen.add(next);
                if (direct.has(next)) {
                    for (const run of direct.get(next)) runs.add(run);
                } else pending.push(...(life.parents.get(next) || []));
            }
            for (const run of runs) {
                if (!groups.has(run)) groups.set(run,[]);
                groups.get(run).push({id,name:nameOf(entry)});
            }
        }
        return [...groups].sort(([a],[b])=>compare(a,b)).map(([run,samples])=>({
            run,samples:samples.sort((a,b)=>compare(a.name,b.name))
        }));
    }
    const formatNumber = n => {
        const rounded = Number(n.toPrecision(8));
        return Math.abs(rounded)>=1e6 || (rounded!==0 && Math.abs(rounded)<1e-3)
            ? rounded.toExponential() : String(rounded);
    };
    const finite = n => typeof n === 'number' && Number.isFinite(n);

    const formatDopingNumber=n=>
        formatNumber(n).replace(/e\+?/i,'E');

    function formatNominalDoping(value){
        if(!value)return value;

        return value.replace(
            /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(?=\s|$)/,
            (text)=>{
                const n=Number(text);
                return Number.isFinite(n)
                    ?formatDopingNumber(n):text;
            }
        );
    }

    function layerSummary(link, entry) {
        const name = entry ? nameOf(entry) : link.name || link.lab_id || refId(link) || 'Layer';
        if (!entry || !entry.data?.m_def) return {name,missing:true};
        const d = entry.data;
        const material = [...new Set((d.components || []).map(c=>
            c.pure_substance?.molecular_formula || c.pure_substance?.name || c.name).filter(Boolean))].join(' + ');
        const height = d.geometry?.height;
        const thickness = finite(height) && height >= 0 ? formatNumber(height*1e9)+' nm' : 'Not specified';
        // The dashboard stores nominal doping as labelled description lines.
        // Legacy/manual entries can also use the original Dopant subsection.
        const description = String(d.description || '');
        const nominalElement = description.match(/^Nominal dopant:[ \t]*(.+)$/mi)?.[1]?.trim();
        const nominalValue = description.match(/^Nominal doping value:[ \t]*(.+)$/mi)?.[1]?.trim();
        const nominal = [
            nominalElement,formatNominalDoping(nominalValue)
        ].filter(Boolean).join(' · ');
        const stored = (d.dopants || []).map(dopant=>{
            const values = [];
            if (finite(dopant.doping_level)) values.push(formatDopingNumber(dopant.doping_level/1e6)+' cm⁻³');
            if (finite(dopant.atomic_fraction)) values.push(formatNumber(dopant.atomic_fraction*100)+' at.%');
            if (finite(dopant.mass_fraction)) values.push(formatNumber(dopant.mass_fraction*100)+' wt.%');
            return [dopant.element,...values].filter(Boolean).join(' · ');
        }).filter(Boolean).join('; ');
        return {name,material:material || 'Not specified',thickness,nominal,stored,missing:false};
    }
    async function loadLayers(base,id,getArchives=archives) {
        const [stack] = await getArchives(base,[id],{m_def:'*',layers:'*'});
        if (!stack) throw Error('Stack not accessible');
        const layers = stack.data.layers || [];
        const ids = [...new Set(layers.map(refId).filter(Boolean))];
        const entries = new Map();
        for(let i=0;i<ids.length;i+=100) {
            for(const e of await getArchives(base,ids.slice(i,i+100),{
                m_def:'*',name:'*',lab_id:'*',geometry:{height:'*'},
                components:{name:'*',pure_substance:{name:'*',molecular_formula:'*'}},
                description:'*',dopants:'*'
            })) entries.set(e.entry_id,e);
        }
        return layers.map(link=>{
            const entry = entries.get(refId(link));
            return {...layerSummary(link,entry),entry};
        });
    }
    function lineage(life, id) {
        const physical = [...life.ancestry(id)];
        const all = new Set(physical);
        // The substrate field is an explicit material-origin link, not proof
        // of a physical cut/growth transition. Do not import siblings.
        for (const a of physical) {
            const substrate = refId(life.byId.get(a)?.data.substrate);
            if (substrate) all.add(substrate);
        }
        return [...all].map(a => ({id:a, entry:life.byId.get(a), physical:physical.includes(a),
            scope:a===id?'Current sample':life.byId.get(a)?.data.m_def?.endsWith('.SubstrateMbe')?'Original substrate':'Historical sample'}));
    }
    function methodOf(value) {
        const s = String(value || '').toLowerCase();
        if (/afm|atomic.?force/.test(s)) return 'AFM';
        if (/xrd|x.?ray.?diffraction/.test(s)) return 'XRD';
        if (/rheed/.test(s)) return 'RHEED';
        if (/reflectan|reflectometr/.test(s)) return 'Reflectometry';
        if (/pyrometr/.test(s)) return 'Pyrometry';
        if (/hall/.test(s)) return 'Hall';
        if (/xps|photoelectron/.test(s)) return 'XPS';
        if (/light.?microscop/.test(s)) return 'Light microscopy';
        return null;
    }
    function relation(life, selected, stage, date) {
        if (stage.id === selected) return stage.scope;
        return stage.scope + (stage.physical && life.historyApplies(selected,stage.id,date) ?
            '' : ' · timing not verified');
    }
    function matchMeasurement(life, selected, stages, data) {
        const ids = new Set((data.samples || []).map(refId).filter(Boolean));
        return stages.filter(s => ids.has(s.id)).map(s => ({
            stage:s.id, scope:relation(life, selected, s, dateOf(data))
        }));
    }
    function positionOf(run, sample) {
        const name = nameOf(sample);
        return ['A','B','C','D','E'].find(p => name === run+'_'+p) || null;
    }
    function experimentLinks(life, id, stages) {
        const stageIds = new Set(stages.map(s=>s.id));
        const links = [];
        for (const exp of life.experiments || []) {
            const outputs = (exp.data.samples || []).map(refId).filter(Boolean);
            const matching = outputs.filter(a=>stageIds.has(a));
            if (!matching.length) continue;
            const run = exp.data.lab_id || nameOf(exp);
            const growth = refId(exp.data.growth_run_logfiles);
            const holder = refId(exp.data.substrate_holder);
            const holderData = life.byHolder?.get(holder);
            const holderName = holderData?.lab_id || holderData?.name || exp.data.substrate_holder?.lab_id || exp.data.substrate_holder?.name;
            const positions = matching.map(stage => ({stage,position:positionOf(run,life.byId.get(stage))}));
            const context = {holder,holderName,positions};
            const runScope = 'Run '+run+(holderName?' · Holder '+holderName:'')+' · shared run data';
            const center = outputs.filter(a=>positionOf(run,life.byId.get(a))==='A');
            const centerStage = center.length===1 ? center[0] : null;
            if (growth) links.push({id:growth,method:'Growth',scope:runScope,run,stage:matching.includes(id)?id:matching[0],
                ...context,centerStage,centerInLineage:stageIds.has(centerStage)});
            else links.push({id:exp.entry_id,method:'Growth',scope:'Experiment '+run+' · no linked logfile',run,stage:matching.includes(id)?id:matching[0],manual:true});
            for (const [key, refs] of Object.entries(exp.data.characterization || {})) {
                const method = {afm:'AFM',hall:'Hall',xrd:'XRD',light_microscopy:'Light microscopy'}[key];
                if (!method || !Array.isArray(refs)) continue;
                for (const r of refs) {
                    const target = refId(r);
                    if (!target) continue;
                    const sampleId = r.sample_id;
                    const named = sampleId && outputs.filter(a=>nameOf(life.byId.get(a))===sampleId);
                    if (sampleId && named.length!==1) continue;
                    const assigned = sampleId ? named[0] : null;
                    if (assigned && !stageIds.has(assigned)) continue;
                    links.push({id:target,method,stage:assigned,run,scope:assigned?
                        relation(life,id,stages.find(s=>s.id===assigned), dateOf(exp.data)):
                        'Run '+run+' · sample assignment unverified'});
                }
            }
        }
        return links;
    }
    function reflectometryLink(growth, measurement) {
        const target = refId(measurement);
        if (!target && !measurement.laser_reflectance_intensity?.value) return null;
        return {...growth,id:target||growth.id,method:'Reflectometry',
            stage:growth.centerInLineage?growth.centerStage:null,inline:!target,
            scope:'Run '+growth.run+' · centre A'+(growth.centerInLineage?
                ' · sample lineage':' · run context only, not this sample')};
    }
    // RHEED timeline, read-only. No schema or parser changes.
    const RheedTimeline=(()=>{
        const iso=t=>new Date(t).toISOString();
        function absolute(value){
            if(typeof value!=='string'||!/[zZ]|[+-]\d\d:\d\d$/.test(value))return null;
            const t=Date.parse(value);
            return Number.isFinite(t)?t:null;
        }
        function externalVideoUrl(value){
            if(typeof value!=='string'||/\s/.test(value))return null;
            try {
                const u=new URL(value);
                if(!['http:','https:'].includes(u.protocol)||!u.hostname||
                    u.username||u.password||u.hostname==='example.invalid')return null;
                return u.href;
            }catch{return null;}
        }
        function durationFromNotes(notes){
            const values=[...String(notes||'').matchAll(/(?:^|[^\w])(?:video_)?duration_s\s*=\s*(\d+(?:\.\d+)?)(?![\w.])/g)].map(m=>Number(m[1]));
            return values.length&&values.every(v=>Number.isFinite(v)&&Math.abs(v-values[0])<=.001)?values[0]:null;
        }
        function event(r,entry,index){
            const video=r.result_type==='video'||/\.dst$/i.test(r.name||'');
            const image=r.result_type==='image'||!!r.images;
            if(!video&&!image)return null;
            const start=absolute(video?(r.start_time||r.datetime):r.datetime);
            if(start===null)return null;
            const duration=video?durationFromNotes(r.notes):null;
            let end=video?(duration!==null?start+duration*1000:absolute(r.end_time)):null;
            if(video&&end===null){
                const step=Number(r.frame_interval_s), n=Number(r.number_of_frames);
                if(step>0&&Number.isInteger(n)&&n>0)end=start+(n-1)*step*1000;
            }
            if(end!==null&&(!Number.isFinite(end)||end<start||end>8640000000000000))end=null;
            return {key:entry.entry_id+':'+index,entry,index,video,start,end,
                name:r.name||r.images||'RHEED',sample:r.sample?.sample_id||'',videoLink:externalVideoUrl(r.video_link),durationSource:duration!==null?'CSV duration':null};
        }
        function wall(value){
            if(typeof value!=='string')return null;
            const m=value.match(/^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d)?)(\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/i);
            if(!m)return null;
            const n=Date.parse(m[1]+'T'+m[2]+(m[3]||'')+'Z');
            return Number.isFinite(n)?n:null;
        }
        function berlin(t){
            const fmt=new Intl.DateTimeFormat('sv-SE',{
                timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',
                day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',
                fractionalSecondDigits:3,hourCycle:'h23'
            });
            return wall(fmt.format(t).replace(',','.'));
        }
        function localLabel(t){
            return new Intl.DateTimeFormat('sv-SE',{
                timeZone:'Europe/Berlin',year:'numeric',
                month:'2-digit',day:'2-digit',hour:'2-digit',
                minute:'2-digit',second:'2-digit',
                timeZoneName:'shortOffset'
            }).format(t)+' (Berlin)';
        }
        function localAxis(lo,hi){
            const a=berlin(lo),b=berlin(hi);
            if(a-lo!==b-hi||hi-lo>86400000||
                berlin(lo-3600000)===a||berlin(lo+3600000)===a||
                berlin(hi-3600000)===b||berlin(hi+3600000)===b)
                return {lo,hi,map:t=>t,label:'Timestamp (UTC)'};
            return {lo:a,hi:b,map:berlin,
                label:'Timestamp (Europe/Berlin)'};
        }
        function axis(traces,mode){
            let lo=Infinity,hi=-Infinity,offset=null,naive=false,aware=false;
            for(const trace of traces){
                if(trace.meta==='pdi-rheed'||(trace.xaxis&&trace.xaxis!=='x'))continue;
                for(const x of (Array.isArray(trace.x)?trace.x:[])){
                    const w=wall(x);
                    if(w===null)continue;
                    const a=mode==='epic'?null:absolute(x);
                    if(a===null)naive=true;
                    else{
                        aware=true;
                        const off=w-a;
                        if(offset!==null&&off!==offset)return null;
                        offset=off;
                    }
                    lo=Math.min(lo,w);hi=Math.max(hi,w);
                }
            }
            if(!(hi>lo)||aware&&naive)return null;
            if(aware)return {lo,hi,map:t=>t+offset};
            if(mode==='utc')return {lo,hi,map:t=>t};
            if(mode==='berlin'||mode==='epic')return {lo,hi,map:t=>{
                const w=berlin(t);
                // Ambiguous autumn clock hour cannot be located uniquely.
                if(berlin(t-3600000)===w||berlin(t+3600000)===w)return NaN;
                return w;
            }};
            return null;
        }
        function groups(events){
            const g=new Map();
            for(const e of events){
                const key=e.video?e.key:'image:'+e.start;
                if(!g.has(key))g.set(key,{key,start:e.start,end:e.end,video:e.video,events:[]});
                g.get(key).events.push(e);
            }
            return [...g.values()].sort((a,b)=>a.start-b.start);
        }
        function thumbnailSlots(groups,pixel,left,right,spacing=70){
            const out=[];
            let last=-Infinity;
            const candidates=groups.filter(g=>!g.video)
                .map(g=>({g,x:pixel(g.start)}))
                .filter(p=>Number.isFinite(p.x)&&p.x>=left&&p.x<=right)
                .sort((a,b)=>a.x-b.x);
            for(const p of candidates){
                if(p.x-last<spacing)continue;
                out.push(p);last=p.x;
                if(out.length>=24)break;
            }
            return out;
        }
        function videoSlots(groups,pixel,min,max){
            const result=[];
            for(const g of groups.filter(g=>g.video)){
                const a=pixel(g.start),b=g.end===null?a:pixel(g.end);
                if(!Number.isFinite(a)||!Number.isFinite(b))continue;
                const left=Math.max(min,Math.min(a,b)-(a===b?3:0));
                const right=Math.min(max,Math.max(a,b)+(a===b?3:0));
                if(right<=left)continue;
                result.push({g,left,width:right-left});
            }
            return result;
        }
        function traces(groups,axis,yaxis='y'){
            const out=[], x=[],y=[],customdata=[],hovertext=[];
            for(const g of groups){
                const a=axis.map(g.start), b=g.end===null?null:axis.map(g.end);
                if(!Number.isFinite(a)||b!==null&&!Number.isFinite(b))continue;
                if(g.video&&b!==null&&b>a){
                    const left=Math.max(a,axis.lo),right=Math.min(b,axis.hi);
                    if(right<left)continue;
                    out.push({type:'scatter',mode:'lines+markers',name:'RHEED video',
                        meta:'pdi-rheed',showlegend:false,yaxis,
                        x:[left,(left+right)/2,right].map(t=>iso(t).slice(0,-1)),
                        y:[0.78,0.78,0.78],line:{color:'#20583d',width:5},
                        marker:{size:7,color:'#20583d'},
                        customdata:[g.key,g.key,g.key].map(k=>['pdi-rheed',k]),
                        text:g.events[0].name+' · '+((g.end-g.start)/1000).toFixed(3).replace(/\.?0+$/,'')+' s',hovertemplate:'%{text}<extra>RHEED video</extra>'});
                }else if(a>=axis.lo&&a<=axis.hi){
                    x.push(iso(a).slice(0,-1));y.push(0.94);
                    customdata.push(['pdi-rheed',g.key]);
                    hovertext.push(g.video?(g.end===null?'Video start (duration unknown)':'Video · 0 s'):
                        g.events.length+' RHEED image(s) · '+localLabel(g.start));
                }
            }
            if(x.length)out.push({type:'scatter',mode:'markers',name:'RHEED acquisitions',
                meta:'pdi-rheed',showlegend:false,yaxis,x,y,customdata,hovertext,
                marker:{symbol:'triangle-down',size:11,color:'#854ca5',line:{color:'#fff',width:1}},
                hovertemplate:'%{hovertext}<extra>RHEED</extra>'});
            return out;
        }
        return {videoSlots,localLabel,localAxis,absolute,event,wall,berlin,axis,groups,traces,externalVideoUrl,durationFromNotes,thumbnailSlots};
    })();

    async function addRheedGrowthTimeline(card,item,life,catalog,visibleLinks,base,archives,datasetData,plotLibrary,node){
        let exp=(life.experiments||[]).filter(e=>e.entry_id===item.id||
            refId(e.data?.growth_run_logfiles)===item.id);
        if(!exp.length&&item.run)exp=(life.experiments||[]).filter(e=>e.data?.lab_id===item.run);
        if(exp.length!==1)return;
        const experiment=exp[0], outputs=new Set((experiment.data.samples||[]).map(refId).filter(Boolean));
        const links=visibleLinks.filter(x=>x.method==='RHEED'&&x.rheedResults&&
            outputs.has(x.stage)&&(item.stageIds||[]).includes(x.stage));
        if(!links.length)return;
        const growth=card.querySelector('.pdi-growth-channels');
        const footer=growth?.querySelector(
            '.pdi-growth-extra-controls'
        );

        const section=node(
            footer?'details':'section',
            null,footer?undefined:'dossier-dataset'
        );

        section.style.minWidth='0';
        section.append(node(
            footer?'summary':'h3','RHEED acquisition timeline'
        ));

        const status=node('p','Loading timestamps…');
        section.append(status);
        (footer||card).append(section);
        const events=[],issues=[];
        const recordingIds=new Set();
        for(const link of links){
            if(link.rheedExperiment&&link.rheedExperiment!==experiment.entry_id)continue;
            for(const r of link.rheedVideos||[]){
                if(recordingIds.has(r.recording_id))continue;
                const ev=RheedTimeline.event(r,{entry_id:link.id},'h5:'+r.recording_id);
                if(ev){
                    recordingIds.add(r.recording_id);
                    events.push({...ev,key:'h5:'+r.recording_id,durationSource:'HDF5',
                        numberOfFrames:r.number_of_frames,exposureMin:r.exposure_min_us,
                        exposureMax:r.exposure_max_us});
                }
            }
        }
        for(const entryId of new Set(links.filter(l=>!l.rheedVideoOnly).map(l=>l.id))){
            try{
                const [e]=await datasetData(entryId+':rheed-timeline-meta',()=>archives(base,[entryId],{
                    name:'*',data_file:'*',mbe_experiment_ref:'*',
                    results:{name:'*',result_type:'*',datetime:'*',start_time:'*',
                        end_time:'*',notes:'*',frame_interval_s:'*',number_of_frames:'*',images:'*',video_link:'*',
                        sample:{sample_id:'*',sample_reference:'*'}}
                }));
                if(!e)throw Error('Entry inaccessible');
                // The MBE reference must match if present; never match siblings.
                const linked=refId(e.data.mbe_experiment_ref);
                if(linked&&linked!==experiment.entry_id){
                    issues.push('No matching explicit MBE reference for '+nameOf(e));
                    continue;
                }
                (e.data.results||[]).forEach((r,index)=>{
                    const stage=rheedStage(life,catalog.stages,r);
                    if(!stage||!links.some(l=>l.id===entryId&&l.stage===stage.id))return;
                    if(!linked){
                        const owners=new Set((life.experiments||[])
                            .filter(x=>(x.data?.samples||[])
                                .some(ref=>refId(ref)===stage.id))
                            .map(x=>x.entry_id));
                        if(owners.size!==1||
                           !owners.has(experiment.entry_id))return;
                    }
                    const ev=RheedTimeline.event(r,e,index);
                    if(ev)events.push(ev);
                    else issues.push('No usable timestamp: '+(r.name||index));
                });
            }catch(error){issues.push(error.message);}
        }
        if(!section.isConnected)return;
        let windowStart=null,windowEnd=null;
        try{
            const [e]=await datasetData(experiment.entry_id+':rheed-growth-time',()=>archives(base,[experiment.entry_id],{start_time:'*',end_time:'*'}));
            windowStart=RheedTimeline.absolute(e?.data?.start_time);
            windowEnd=RheedTimeline.absolute(e?.data?.end_time);
            if(windowStart!==null&&windowEnd!==null&&windowEnd<=windowStart){windowStart=null;windowEnd=null;}
        }catch(error){issues.push('Growth interval unavailable: '+error.message);}
        const within=events.filter(e=>(windowStart===null||(e.end??e.start)>=windowStart)&&
            (windowEnd===null||e.start<=windowEnd));
        const groups=RheedTimeline.groups(events);
        const byKey=new Map(groups.map(g=>[g.key,g]));
        status.textContent=events.length+' acquisition records · '+groups.length+' time markers · '+
            (windowStart!==null&&windowEnd!==null?
                (events.length-within.length)+' outside growth interval, included in timeline. ':
                'Growth interval incomplete; timeline extent is based on available timestamps. ')+
            'Local time: Europe/Berlin. Archive timestamps unchanged.';
        for(const issue of issues)section.append(node('p',issue));
        if(!groups.length)return;
        const oldPlots=[...card.querySelectorAll('.js-plotly-plot')].filter(g=>!section.contains(g));
        const plotly=await plotLibrary();
        const controls=node('div');controls.style.display='flex';controls.style.flexWrap='wrap';controls.style.gap='8px';
        controls.append(node('span','MBE plot time basis:'));
        const mode=node('select');
        for(const [v,label] of [['epic','EPIC local clock (Europe/Berlin)'],['off','Use explicit offsets only'],['utc','UTC'],['berlin','Europe/Berlin (instrument local)']]){
            const opt=node('option',label);opt.value=v;mode.append(opt);
        }
        controls.append(mode);
        const thumbToggle=node('input');thumbToggle.type='checkbox';thumbToggle.checked=true;
        const thumbLabel=node('label');thumbLabel.append(thumbToggle,node('span',' RHEED thumbnails'));
        controls.append(thumbLabel);

        if(footer){
            controls.style.flexDirection='column';
            mode.style.maxWidth='100%';
        }

        const overlayToggle=node('input');
        overlayToggle.type='checkbox';
        overlayToggle.checked=true;

        const overlayLabel=node('label');
        overlayLabel.append(
            overlayToggle,node('span',' RHEED markers')
        );

        controls.prepend(overlayLabel);

        const offsetInput=node('input');
        offsetInput.type='number';
        offsetInput.value='0';
        offsetInput.min='-1440';
        offsetInput.max='1440';
        offsetInput.step='any';
        offsetInput.style.width='75px';

        const offsetLabel=node('label');
        offsetLabel.append(
            node('span','Offset (min)'),offsetInput
        );
        controls.append(offsetLabel);

        const timelineToggle=node('input');
        timelineToggle.type='checkbox';
        timelineToggle.checked=!footer;

        const timelineLabel=node('label');
        timelineLabel.append(
            timelineToggle,node('span',' Separate timeline plot')
        );

        controls.append(timelineLabel);
        section.append(controls);
        section.append(node('p','Purple flags: images / unknown-duration video start. Dark-green bars: recorded video interval. Click to inspect.'));
        const timelinePanel=node('section',null,'dossier-dataset');
        timelinePanel.style.display=timelineToggle.checked?'':'none';
        const graph=node('div');
        graph.style.width='100%';
        graph.style.height='185px';
        timelinePanel.append(graph);
        (footer?card:section).append(timelinePanel);
        function dataCanvas(trace,maxWidth){
            const z=trace?.z;
            if(!Array.isArray(z)||!Array.isArray(z[0])||!z[0].length)return null;
            const h=z.length,w=z[0].length;
            if(h*w>4000000||!z.every(row=>Array.isArray(row)&&row.length===w))return null;
            const rgb=Array.isArray(z[0][0]);
            let min=Infinity,max=-Infinity;
            if(!rgb)for(const row of z)for(const p of row)if(Number.isFinite(p)){min=Math.min(min,p);max=Math.max(max,p);}
            const canvas=node('canvas');canvas.width=w;canvas.height=h;
            canvas.style.maxWidth=maxWidth;canvas.style.width='100%';canvas.style.height='auto';
            const ctx=canvas.getContext('2d');if(!ctx)return null;
            const img=ctx.createImageData(w,h);
            for(let j=0;j<h;j++)for(let i=0;i<w;i++){
                const v=z[j][i],k=4*(j*w+i);
                if(rgb){img.data[k]=v?.[0]??0;img.data[k+1]=v?.[1]??0;img.data[k+2]=v?.[2]??0;}
                else{
                    const n=Number.isFinite(v)?(max>min?255*(v-min)/(max-min):128):0;
                    img.data[k]=img.data[k+1]=img.data[k+2]=n;
                }
                img.data[k+3]=255;
            }
            ctx.putImageData(img,0,0);return canvas;
        }
        const dialog=node('dialog');
        Object.assign(dialog.style,{maxWidth:'min(94vw,1100px)',maxHeight:'90vh',overflow:'auto',padding:'16px',border:'1px solid #aaa',borderRadius:'8px'});
        card.append(dialog);
        let selection=0;
        async function openGroup(key){
            const group=byKey.get(key);if(!group)return;
            const serial=++selection;
            dialog.replaceChildren();
            const close=node('button','Close');close.onclick=()=>dialog.close();dialog.append(close);
            dialog.append(node('h3',RheedTimeline.localLabel(group.start)));
            if(!dialog.open)dialog.showModal();
            const body=node('div');dialog.append(body);
            const thumbnails=node('div');Object.assign(thumbnails.style,{display:'flex',flexWrap:'wrap',gap:'8px'});body.append(thumbnails);
            const big=node('div');body.append(big);
            for(const ev of group.events){
                if(serial!==selection||!dialog.open)return;
                if(ev.video){
                    if(ev.numberOfFrames)big.append(node('p','Frames: '+ev.numberOfFrames));
                    if(ev.exposureMin&&ev.exposureMax)
                        big.append(node('p','Exposure: '+ev.exposureMin+' – '+ev.exposureMax+' µs'));
                    big.append(node('p',ev.name),node('p',ev.end===null?'End time unknown':RheedTimeline.localLabel(ev.end)));
                    if(ev.end!==null)big.append(node('p','Duration: '+((ev.end-ev.start)/1000).toFixed(3)+' s'+(ev.durationSource?' · '+ev.durationSource:'')));
                    if(ev.videoLink){
                        const a=node('a','Open external video ↗');a.href=ev.videoLink;
                        a.target='_blank';a.rel='noopener noreferrer';big.append(a);
                    }else big.append(node('p','External video link pending (placeholder). No video stored in NOMAD.'));
                    continue;
                }
                try{
                    const [e]=await datasetData(ev.entry.entry_id+':rheed',()=>archives(base,[ev.entry.entry_id],{m_def:'*',name:'*',lab_id:'*',results:'*'}));
                    if(serial!==selection||!dialog.open)return;
                    const r=e?.data?.results?.[ev.index];
                    if(!r||RheedTimeline.absolute(r.datetime)!==ev.start||!r.images)throw Error('Result changed; refresh NOMAD.');
                    const stage=rheedStage(life,catalog.stages,r);
                    if(!stage||!links.some(l=>l.id===ev.entry.entry_id&&l.stage===stage.id))throw Error('Sample changed; refresh NOMAD.');
                    const trace=r.figures?.[0]?.figure?.data?.[0];
                    const pick=node('button');pick.style.maxWidth='155px';pick.title=ev.name;
                    const small=dataCanvas(trace,'145px');if(small)pick.append(small);
                    pick.append(node('span',String(ev.name).split('/').pop()));
                    pick.style.overflowWrap='anywhere';thumbnails.append(pick);
                    const show=()=>{
                        big.replaceChildren(node('h4',ev.name));
                        const preview=dataCanvas(trace,'920px');
                        if(preview)big.append(preview,node('p','Archive preview; scalar intensity displayed with per-image grayscale contrast.'));
                        else big.append(node('p','No supported preview.'));
                        const url=rawImageUrl(base,e,r.images);
                        if(url){const a=node('a','Open original');a.href=url;a.target='_blank';a.rel='noopener';big.append(a);}
                    };
                    pick.onclick=show;if(!big.childNodes.length)show();
                }catch(error){big.append(node('p',ev.name+': '+error.message));}
            }
        }
        const railPaints=new Map(), railStates=new Map(), previews=new Map();
        async function previewFor(g){
            if(previews.has(g.key))return previews.get(g.key);
            const work=(async()=>{
                const items=[...g.events].sort((a,b)=>
                    Number(/andre_col\.(?:tif|tiff)$/i.test(b.name))-
                    Number(/andre_col\.(?:tif|tiff)$/i.test(a.name)));
                for(const ev of items){
                    try{
                        const [e]=await datasetData(ev.entry.entry_id+':rheed',()=>archives(base,[ev.entry.entry_id],{m_def:'*',name:'*',lab_id:'*',results:'*'}));
                        const r=e?.data?.results?.[ev.index];
                        if(!r||!r.images||RheedTimeline.absolute(r.datetime)!==ev.start)continue;
                        const stage=rheedStage(life,catalog.stages,r);
                        if(!stage||!links.some(l=>l.id===ev.entry.entry_id&&l.stage===stage.id))continue;
                        const candidates=(r.figures||[])
                            .flatMap(f=>f.figure?.data||[])
                            .filter(t=>t.z||t.source);

                        for(const trace of candidates){
                            const t={...trace,showscale:false};
                            const original=/(?:^|[_-])original\\.tiff?$/i
                                .test(String(r.images||ev.name));

                            if(Array.isArray(t.z?.[0])){
                                const dy=Math.max(1,Math.ceil(t.z.length/160));
                                const dx=Math.max(1,Math.ceil(t.z[0].length/200));

                                t.z=t.z.filter((_,i)=>i%dy===0)
                                    .map(row=>row.filter((_,i)=>i%dx===0));

                                delete t.x;
                                delete t.y;

                                if(original){
                                    t.z=t.z.map(row=>row.map(v=>
                                        Array.isArray(v)
                                        ?0.2126*v[0]+0.7152*v[1]+0.0722*v[2]
                                        :v));
                                    t.type='heatmap';
                                    t.colorscale=[[0,'#000000'],[1,'#ffffff']];
                                    t.autocolorscale=false;
                                    t.reversescale=false;
                                }else if(t.type==='image'&&
                                    !Array.isArray(t.z[0][0])){
                                    t.type='heatmap';
                                }
                            }

                            const host=node('div');
                            Object.assign(host.style,{
                                position:'fixed',left:'-10000px',top:'0',
                                width:'100px',height:'64px'
                            });
                            card.append(host);

                            try{
                                await plotly.newPlot(host,[t],{
                                    width:100,height:64,
                                    margin:{l:0,r:0,b:0,t:0},
                                    showlegend:false,
                                    xaxis:{visible:false},
                                    yaxis:{visible:false,autorange:'reversed',
                                        scaleanchor:'x',scaleratio:1}
                                },{staticPlot:true,displayModeBar:false});

                                return await plotly.toImage(host,{
                                    format:'png',width:100,height:64
                                });
                            }finally{
                                plotly.purge(host);
                                host.remove();
                            }
                        }
                    }catch(error){}
                }
                return null;
            })();
            previews.set(g.key,work);return work;
        }
        function thumbnailRail(gd,a){
            let st=railStates.get(gd);
            if(!st){
                const rail=node('div');
                Object.assign(rail.style,{position:'relative',width:'100%',height:'58px',
                    display:'none',overflow:'hidden',boxSizing:'border-box'});
                rail.className='rheed-thumbnail-rail';
                gd.before(rail);
                st={rail,a:null,version:0};
                railStates.set(gd,st);
                const paint=()=>{
                    const version=++st.version;
                    const x=gd._fullLayout?.xaxis;
                    rail.replaceChildren();
                    if(!st.a||!gd.isConnected||!x||
                       typeof x.d2p!=='function'||!Number.isFinite(x._length)){
                        rail.style.display='none';return;
                    }
                    const pixel=t=>{
                        const mapped=st.a.map(t);
                        if(!Number.isFinite(mapped))return NaN;
                        return x._offset+x.d2p(new Date(mapped).toISOString().slice(0,-1));
                    };
                    const slots=thumbToggle.checked?
                        RheedTimeline.thumbnailSlots(groups,pixel,x._offset,x._offset+x._length):[];
                    const vids=RheedTimeline.videoSlots(groups,pixel,x._offset,x._offset+x._length);
                    const top=slots.length?58:0;
                    const ends=[];
                    for(const v of vids.sort((a,b)=>a.left-b.left)){
                        let lane=ends.findIndex(end=>end<=v.left);
                        if(lane<0)lane=ends.length;
                        ends[lane]=v.left+v.width;
                        const bar=node('button');
                        bar.type='button';
                        bar.title='RHEED video · '+RheedTimeline.localLabel(v.g.start)+
                            (v.g.end===null?' (duration unknown)':' – '+RheedTimeline.localLabel(v.g.end));
                        bar.setAttribute('aria-label',bar.title);
                        Object.assign(bar.style,{
                            position:'absolute',left:v.left+'px',width:v.width+'px',
                            top:(top+4+lane*15)+'px',height:'9px',minWidth:'0',
                            padding:'0',border:'none',borderRadius:'3px',
                            background:'#20583d',cursor:'pointer'
                        });
                        bar.onclick=()=>openGroup(v.g.key).catch(error=>{status.textContent=error.message;});
                        rail.append(bar);
                    }
                    rail.style.height=(top+(ends.length?ends.length*15+4:0))+'px';
                    rail.style.display=slots.length||vids.length?'block':'none';
                    for(const {g,x:px} of slots){
                        const b=node('button','▾');
                        b.type='button';
                        b.title=RheedTimeline.localLabel(g.start)+' · '+g.events.length+' image(s)';
                        b.setAttribute('aria-label','Open RHEED image at '+b.title);
                        Object.assign(b.style,{
                            position:'absolute',left:px+'px',
                            transform:'translateX(-50%)',
                            width:'62px',height:'55px',padding:'2px',
                            border:'1px solid #9876ae',borderRadius:'4px',
                            background:'#fff',display:'flex',
                            alignItems:'center',justifyContent:'center'
                        });
                        b.onclick=()=>openGroup(g.key).catch(error=>{status.textContent=error.message;});
                        rail.append(b);
                        previewFor(g).then(src=>{
                            if(version!==st.version||!b.isConnected)return;
                            if(!src){
                                b.textContent='No preview';
                                return;
                            }
                            const img=node('img');img.src=src;img.alt='';
                            Object.assign(img.style,{
                                maxWidth:'56px',maxHeight:'49px',
                                objectFit:'contain'
                            });
                            b.replaceChildren(img);
                        });
                    }
                };
                railPaints.set(gd,paint);
            }

            const paint=railPaints.get(gd);

            if(typeof gd.removeListener==='function'){
                gd.removeListener('plotly_relayout',paint);
                gd.removeListener('plotly_afterplot',paint);
                gd.on('plotly_relayout',paint);
                gd.on('plotly_afterplot',paint);
            }else if(!st.bound){
                gd.on('plotly_relayout',paint);
                gd.on('plotly_afterplot',paint);
            }

            st.bound=true;
            st.a=a;
            paint();
        }

        const clicked=ev=>{
            const cd=ev.points?.[0]?.customdata;
            if(Array.isArray(cd)&&cd[0]==='pdi-rheed')openGroup(cd[1]).catch(error=>{status.textContent=error.message;});
        };
        let lo=Math.min(windowStart??Infinity,...groups.map(g=>g.start)),
            hi=Math.max(windowEnd??-Infinity,...groups.map(g=>g.end??g.start));
        if(hi<=lo){lo-=1000;hi+=1000;}
        const utc=RheedTimeline.localAxis(lo,hi);
        let standaloneTask=null;

        async function renderStandalone(){
            timelinePanel.style.display=
                timelineToggle.checked?'':'none';

            if(!timelineToggle.checked)return;

            if(!standaloneTask){
                standaloneTask=(async()=>{
                    await plotly.newPlot(graph,RheedTimeline.traces(groups.filter(g=>!g.video),utc),{
            height:185,margin:{l:30,r:20,t:12,b:55},showlegend:false,
            xaxis:{type:'date',title:utc.label,range:[new Date(utc.lo).toISOString().slice(0,-1),new Date(utc.hi).toISOString().slice(0,-1)]},
            yaxis:{visible:false,range:[0,1],fixedrange:true}
        },{responsive:true,displaylogo:false,scrollZoom:false});
                    graph.on('plotly_click',clicked);
                    thumbnailRail(graph,utc);
                })().catch(error=>{
                    standaloneTask=null;
                    throw error;
                });
            }

            await standaloneTask;

            if(timelineToggle.checked){
                await plotly.Plots.resize(graph);
                thumbnailRail(graph,utc);
            }
        }

        timelineToggle.onchange=()=>{
            renderStandalone().catch(error=>{
                status.textContent=error.message;
            });
        };

        if(timelineToggle.checked)await renderStandalone();
        // Keep a keyboard-accessible event list without forcing image downloads.
        const list=node('details');list.append(node('summary','Acquisition list ('+groups.length+')'));
        for(const g of groups){
            const b=node('button',RheedTimeline.localLabel(g.start)+' · '+(g.video?'Video':g.events.length+' image(s)'));
            b.style.display='block';b.onclick=()=>openGroup(g.key).catch(error=>{status.textContent=error.message;});list.append(b);
        }
        section.append(list);
        function overlayAxis(data){
            const a=RheedTimeline.axis(data,mode.value);
            if(!a)return null;

            const minutes=Math.max(-1440,Math.min(
                1440,Number(offsetInput.value)||0
            ));

            if(!minutes)return a;

            return {
                ...a,
                map:t=>{
                    const value=a.map(t);
                    return Number.isFinite(value)
                        ?value+minutes*60000:value;
                }
            };
        }

        function decorate(model){
            if(!overlayToggle.checked)return null;

            const a=overlayAxis(model.data);
            if(!a)return null;

            root.PdiHdf5Channels.addRheedGrowthOverlay(
                model,yaxis=>RheedTimeline.traces(
                    groups.filter(g=>!g.video),a,yaxis
                )
            );

            return a;
        }

        function afterDraw(gd,a){
            if(!a){
                const st=railStates.get(gd);

                if(st){
                    st.a=null;
                    st.rail.style.display='none';

                    if(!gd._fullLayout)st.bound=false;
                }

                if(!gd._fullLayout)
                    gd._pdiRheedTimelineClick=false;

                return;
            }

            if(typeof gd.removeListener==='function'){
                gd.removeListener('plotly_click',clicked);
                gd.on('plotly_click',clicked);
            }else if(!gd._pdiRheedTimelineClick){
                gd.on('plotly_click',clicked);
            }

            gd._pdiRheedTimelineClick=true;
            thumbnailRail(gd,a);
        }

        if(growth){
            growth._pdiRheedIntegration={
                decorate,afterDraw
            };
        }

        let queue=Promise.resolve();
        function overlay(){
            if(typeof growth?._pdiGrowthRedraw==='function'){
                void growth._pdiGrowthRedraw();
                return;
            }
            queue=queue.then(async()=>{
                if(!section.isConnected)return;
                let count=0;
                for(const gd of oldPlots){
                    if(!gd.isConnected||gd._fullLayout?.xaxis?.type!=='date')continue;
                    const existing=(gd.data||[]).map((t,i)=>t.meta==='pdi-rheed'?i:-1).filter(i=>i>=0);
                    if(existing.length)await plotly.deleteTraces(gd,existing);
                    const a=overlayToggle.checked
                        ?overlayAxis(gd.data||[]):null;
                    if(!a){thumbnailRail(gd,null);continue;}
                    let n=gd._pdiRheedAxis||90;
                    if(!gd._pdiRheedAxis)while(gd.layout?.['yaxis'+n])n++;
                    const t=RheedTimeline.traces(groups.filter(g=>!g.video),a,'y'+n);
                    if(t.length){
                        const axisKey='yaxis'+n;
                        await plotly.relayout(gd,{[axisKey]:{overlaying:'y',anchor:'x',range:[0,1],visible:false,fixedrange:true}});
                        gd._pdiRheedAxis=n;
                        await plotly.addTraces(gd,t);count++;
                        if(!gd._pdiRheedTimelineClick){gd.on('plotly_click',clicked);gd._pdiRheedTimelineClick=true;}
                    }
                    thumbnailRail(gd,a);
                }
                controls.title=count+' growth plots annotated';
            }).catch(error=>{status.textContent+=' · Overlay: '+error.message;});
        }
        mode.onchange=overlay;
        overlayToggle.onchange=overlay;

        offsetInput.onchange=()=>{
            if(!offsetInput.checkValidity())
                offsetInput.value='0';

            overlay();
        };

        thumbToggle.onchange=()=>{
            for(const paint of railPaints.values())paint();
        };

        overlay();
    }

    function rheedH5Rows(text){
        const records=[];
        let row=[],value='',quoted=false;
        text=text.replace(/^\uFEFF/,'');
        for(let i=0;i<text.length;i++){
            const c=text[i];
            if(c==='"'){
                if(quoted&&text[i+1]==='"'){value+='"';i++;}
                else quoted=!quoted;
            }else if(!quoted&&(c===','||c==='\n')){
                row.push(value);value='';
                if(c==='\n'){records.push(row);row=[];}
            }else if(c!=='\r'||quoted)value+=c;
        }
        if(quoted)throw Error('Incomplete RHEED CSV');
        if(value||row.length){row.push(value);records.push(row);}
        const header=records.shift()||[];
        return records.filter(r=>r.length===header.length)
            .map(r=>Object.fromEntries(header.map((k,i)=>[k,r[i]])))
            .filter(r=>r.record_type==='recording'&&/\.h5$/i.test(r.file_name||'')&&
                r.recording_status==='complete'&&r.recording_id&&r.m8_id)
            .map(r=>{
                const start=RheedTimeline.absolute(r.video_start_time),
                    end=RheedTimeline.absolute(r.video_end_time),n=Number(r.number_of_frames);
                if(start===null||end===null||end<=start||!Number.isInteger(n)||n<=0)return null;
                return {recording_id:r.recording_id,name:r.file_name,result_type:'video',
                    datetime:r.video_start_time,start_time:r.video_start_time,end_time:r.video_end_time,
                    number_of_frames:n,video_link:r.file_path,sample:{sample_id:r.m8_id},
                    exposure_min_us:r.exposure_min_us,exposure_max_us:r.exposure_max_us};
            }).filter(Boolean);
    }
    async function readRheedH5Rows(base,e,fetcher=root.fetch.bind(root)){
        const file=e.data.data_file||e.mainfile?.replace(/RHEED_meta\.archive\.json$/i,'RHEED_meta.csv');
        if(!/RHEED_meta\.csv$/i.test(file||''))return [];
        const url=rawImageUrl(base,e,file);
        if(!url)return [];
        const raw=await fetcher(url,{credentials:'same-origin'});
        if(!raw.ok)throw Error('RHEED metadata HTTP '+raw.status);
        const blob=await raw.blob();
        if(blob.size>2000000)throw Error('RHEED CSV exceeds metadata size limit');
        return rheedH5Rows(await blob.text());
    }
    function rheedStage(life,stages,r){
        const sample=r?.sample;
        if(!sample)return null;

        if(sample.sample_reference){
            const id=refId(sample.sample_reference);
            return stages.find(s=>s.physical&&s.id===id)||null;
        }

        const raw=String(sample.sample_id||'').trim();
        if(!raw)return null;

        const sid=/^m\d+$/i.test(raw)?raw+'_A':raw;
        const matches=[...life.byId].filter(
            ([,e])=>nameOf(e)===sid
        );

        if(matches.length!==1)return null;

        return stages.find(
            s=>s.physical&&s.id===matches[0][0]
        )||null;
    }

    function uniqueLinks(links) {
        const map = new Map();
        for (const x of links) {
            const key = x.method+':'+x.id+
                (x.rheedResults?':'+x.stage:'');
            const previous = map.get(key);
            if (!previous || (!previous.stage && x.stage)) map.set(key,{...x,stageIds:x.stage?[x.stage]:[]});
            else if (previous.stage && x.stage && !previous.stageIds.includes(x.stage)) {
                previous.stageIds.push(x.stage);
                previous.scope+=' / '+x.scope;
            }
        }
        return [...map.values()];
    }
    async function pages(base,path,query,required,fetcher=root.fetch.bind(root)) {
        let cursor, result=[];
        const seen=new Set();
        for (let p=0;p<1000;p++) {
            const response=await fetcher(base+path,{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({owner:'visible',query,required,pagination:{page_size:100,...(cursor?{page_after_value:cursor}:{})}})});
            if (!response.ok) throw Error(path+' HTTP '+response.status);
            const body=await response.json();
            if (!Array.isArray(body.data)) throw Error('Incomplete NOMAD response');
            result.push(...body.data);
            cursor=body.pagination?.next_page_after_value;
            if (!cursor) return result;
            if (seen.has(cursor)) throw Error('Pagination stalled');
            seen.add(cursor);
        }
        throw Error('Pagination incomplete');
    }
    const metadata={entry_name:'*',upload_id:'*',mainfile:'*'};
    async function archives(base,ids,data) {
        if (!ids.length) return [];
        const rows=await pages(base,'/entries/archive/query',{entry_id:{any:ids}},{metadata,data});
        return rows.map(r=>({entry_id:r.entry_id,upload_id:r.upload_id||r.archive?.metadata?.upload_id,
            entry_name:r.archive?.metadata?.entry_name, mainfile:r.archive?.metadata?.mainfile,data:r.archive?.data||{}}));
    }
    const sampleIdentityFields={m_def:'*',name:'*',lab_id:'*',datetime:'*',parent_sample:'*',substrate:'*'};
    const experimentFields={m_def:'*',lab_id:'*',datetime:'*',samples:'*',
        growth_run_logfiles:{reference:'*'},substrate_holder:{reference:'*',name:'*',lab_id:'*'},
        characterization:{afm:{reference:'*'},hall:{reference:'*'},
            xrd:{reference:'*',sample_id:'*'},light_microscopy:{reference:'*'}}};
    const cutFields={m_def:'*',name:'*',lab_id:'*',datetime:'*',parent_sample:'*',children_samples:'*'};
    const idsOf=refs=>[...new Set((refs||[]).map(refId).filter(Boolean))];
    const uniqueIds=ids=>[...new Set(ids.filter(Boolean))];
    const shortType=schema=>schema.split('.').pop();
    function memo(cache,key,load,limit=Infinity) {
        if(cache.has(key)) return cache.get(key);
        const request=Promise.resolve().then(load).catch(error=>{
            if(cache.get(key)===request) cache.delete(key);
            throw error;
        });
        cache.set(key,request);
        while(cache.size>limit) cache.delete(cache.keys().next().value);
        return request;
    }
    function createCatalog(base, api=root.PdiSampleLifecycle, getArchives=archives, getPages=pages) {
        // Cache only within this page/refresh generation; never hide newly uploaded data after Refresh.
        const cache=new Map(), panels=new Map(), datasets=new Map();
        function reader(fields) {
            const entries=new Map();
            return async ids=>{
                ids=uniqueIds(ids);
                const missing=ids.filter(id=>!entries.has(id));
                for(let offset=0;offset<missing.length;offset+=100) {
                    const chunk=missing.slice(offset,offset+100);
                    const batch=Promise.resolve().then(()=>getArchives(base,chunk,fields))
                        .then(rows=>new Map(rows.map(e=>[e.entry_id,e])));
                    for(const id of chunk) {
                        const promise=batch.then(rows=>rows.get(id)).catch(error=>{
                            entries.delete(id);throw error;
                        });
                        entries.set(id,promise);
                    }
                }
                return (await Promise.all(ids.map(id=>entries.get(id)))).filter(Boolean);
            };
        }
        const readSamples=reader(sampleIdentityFields), readExperiments=reader(experimentFields);
        const readCuts=reader(cutFields), readHolders=reader({m_def:'*',positions:'*',lab_id:'*',name:'*'});
        async function related(ids,types) {
            ids=uniqueIds(ids).sort();
            if(!ids.length)return [];
            const names=types.map(shortType).sort();
            const key='related:'+JSON.stringify([ids,names]);
            return memo(cache,key,async()=>{
                const result=[];
                for(let i=0;i<ids.length;i+=100) {
                    result.push(...await getPages(base,'/entries/query',{and:[
                        {'entry_references.target_entry_id':{any:ids.slice(i,i+100)}},
                        {entry_type:{any:names}}
                    ]},{include:['entry_id','entry_type']}));
                }
                return [...new Map(result.map(e=>[e.entry_id,e])).values()];
            });
        }
        const ofType=(rows,schema)=>rows.filter(e=>e.entry_type===shortType(schema)).map(e=>e.entry_id);
        const runs=()=>memo(cache,'runs',async()=>{
            // Only run IDs and experiment identities, not substrate/holder archives.
            const rows=await api.query(base,api.EXP,{m_def:'*',lab_id:'*'});
            const groups=new Map();
            for(const e of rows) if(e.data.lab_id) {
                if(!groups.has(e.data.lab_id)) groups.set(e.data.lab_id,[]);
                groups.get(e.data.lab_id).push(e.entry_id);
            }
            return [...groups].sort(([a],[b])=>a.localeCompare(b,undefined,{numeric:true}))
                .map(([run,experimentIds])=>({run,experimentIds}));
        });

        const readFilterExperiments=reader({
            m_def:'*',lab_id:'*',datetime:'*',
            description:'*',samples:'*'
        });
        const readFilterStacks=reader({
            m_def:'*',layers:'*'
        });
        const readFilterFilms=reader({
            m_def:'*',
            components:{
                name:'*',
                pure_substance:{name:'*',molecular_formula:'*'}
            }
        });

        const normalizeMaterial=value=>String(value||'')
            .trim().replace(/\s+/g,'')
            .replace(/[₀-₉]/g,c=>'₀₁₂₃₄₅₆₇₈₉'.indexOf(c));

        async function readBatches(read,ids){
            const result=[];
            ids=uniqueIds(ids);
            for(let i=0;i<ids.length;i+=300) {
                const batches=[];
                for(let j=i;j<Math.min(i+300,ids.length);j+=100)
                    batches.push(read(ids.slice(j,j+100)));

                const rows=await Promise.all(batches);
                result.push(...rows.flat());
            }
            return result;
        }


        const selection=(value,normalize)=>uniqueIds(
            (Array.isArray(value)?value:[value]).map(normalize)
        );

        const growerNames=d=>(
            String(d.description||'').match(
                /^Grower:[ \t]*([^\r\n]+)/mi
            )?.[1]||''
        ).split(';').map(v=>v.trim()).filter(Boolean);

        const matches=(available,selected,mode)=>
            !selected.length||(mode==='and'
                ?selected.every(v=>available.has(v))
                :selected.some(v=>available.has(v)));

        async function stackMaterials(experiments){
            const stacks=await readBatches(
                readFilterStacks,
                experiments.flatMap(e=>idsOf(e.data.samples))
            );

            const films=await readBatches(
                readFilterFilms,
                stacks.flatMap(e=>idsOf(e.data.layers))
            );

            const materialsByFilm=new Map(films.map(e=>[
                e.entry_id,
                (e.data.components||[]).map(c=>
                    normalizeMaterial(
                        c.pure_substance?.molecular_formula||
                        c.pure_substance?.name||c.name
                    )
                ).filter(Boolean)
            ]));

            return new Map(stacks.map(e=>[
                e.entry_id,
                new Set(idsOf(e.data.layers).flatMap(
                    id=>materialsByFilm.get(id)||[]
                ))
            ]));
        }

        const filterExperiments=async groups=>readBatches(
            readFilterExperiments,
            groups.flatMap(g=>g.experimentIds)
        );

        const filterGrowerOptions=()=>memo(
            cache,'filter-growers',async()=>{
                const experiments=await filterExperiments(
                    await runs()
                );

                const growers=new Map();

                for(const e of experiments)
                    for(const name of growerNames(e.data))
                        growers.set(name.toLowerCase(),name);

                return {
                    growers:[...growers.values()].sort(
                        (a,b)=>a.localeCompare(b)
                    )
                };
            }
        );

        const filterMaterialOptions=()=>memo(
            cache,'filter-materials',async()=>{
                const experiments=await filterExperiments(
                    await runs()
                );

                const materials=await stackMaterials(experiments);

                return {
                    materials:uniqueIds(
                        [...materials.values()].flatMap(
                            v=>[...v]
                        )
                    ).sort((a,b)=>a.localeCompare(b))
                };
            }
        );

        const filterOptions=async(kind)=>{
            if(kind==='grower')
                return filterGrowerOptions();

            if(kind==='material')
                return filterMaterialOptions();

            // Preserve the original combined interface.
            const [materials,growers]=await Promise.all([
                filterMaterialOptions(),
                filterGrowerOptions()
            ]);

            return {...materials,...growers};
        };

        async function filterRuns(filters={}){
            const groups=await runs();
            const materials=selection(
                filters.materials??filters.material,
                normalizeMaterial
            );
            const growers=selection(
                filters.growers??filters.grower,
                v=>String(v||'').trim().toLowerCase()
            );
            const from=filters.from||'',to=filters.to||'';

            if(from&&to&&from>to)
                throw Error('Start date must not follow end date');

            if(!materials.length&&!growers.length&&!from&&!to)
                return groups;

            const experiments=await filterExperiments(groups);

            const candidates=experiments.filter(e=>{
                const d=e.data;
                const authors=new Set(
                    growerNames(d).map(v=>v.toLowerCase())
                );
                const date=(
                    String(d.description||'').match(
                        /^ELN experiment date:[ \t]*(\d{4}-\d{2}-\d{2})/mi
                    )?.[1]||String(d.datetime||'').slice(0,10)
                );

                if(!matches(authors,growers,filters.growerMode))
                    return false;
                if((from||to)&&!/^\d{4}-\d{2}-\d{2}$/.test(date))
                    return false;
                if(from&&date<from)return false;
                if(to&&date>to)return false;
                return true;
            });

            const byStack=materials.length
                ?await stackMaterials(candidates):null;

            const matched=new Map(candidates.map(e=>[
                e.entry_id,
                idsOf(e.data.samples).filter(id=>
                    !byStack||matches(
                        byStack.get(id)||new Set(),
                        materials,filters.materialMode
                    )
                )
            ]));

            return groups.flatMap(g=>{
                const outputIds=uniqueIds(
                    g.experimentIds.flatMap(id=>matched.get(id)||[])
                );
                return outputIds.length?[{
                    ...g,outputIds,
                    experimentIds:g.experimentIds.filter(
                        id=>matched.get(id)?.length
                    )
                }]:[];
            });
        }

        const runSamples=(run,outputIds=null)=>memo(
            cache,'run:'+run+':'+JSON.stringify(outputIds),async()=>{

            const group=(await runs()).find(g=>g.run===run);
            if(!group)return [];
            const experiments=await readExperiments(group.experimentIds);
            const direct=new Set(
                outputIds??experiments.flatMap(e=>idsOf(e.data.samples))
            );
            const known=new Map(), seen=new Set(), pending=[...direct];
            // Find cut/parent descendants of this run, stopping at subsequent direct growth outputs.
            while(pending.length) {
                const frontier=uniqueIds(pending.splice(0)).filter(id=>!seen.has(id));
                if(!frontier.length)break;
                for(const id of frontier)seen.add(id);
                const [samples,refs]=await Promise.all([
                    readSamples(frontier),related(frontier,[api.STACK,api.CUT])
                ]);
                for(const e of samples)if(e.data.m_def===api.STACK)known.set(e.entry_id,e);
                const [possible,cuts]=await Promise.all([
                    readSamples(ofType(refs,api.STACK)),readCuts(ofType(refs,api.CUT))
                ]);
                const parents=new Set(frontier);
                const children=uniqueIds([
                    ...possible.filter(e=>parents.has(refId(e.data.parent_sample))).map(e=>e.entry_id),
                    ...cuts.filter(e=>parents.has(refId(e.data.parent_sample))).flatMap(e=>idsOf(e.data.children_samples))
                ]).filter(id=>!seen.has(id));
                if(!children.length)continue;
                const producers=await readExperiments(ofType(await related(children,[api.EXP]),api.EXP));
                const otherOutputs=new Set(producers.flatMap(e=>idsOf(e.data.samples)));
                pending.push(...children.filter(id=>direct.has(id)||!otherOutputs.has(id)));
            }
            return [...known.values()].map(e=>({id:e.entry_id,name:nameOf(e)}))
                .sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
        });
        const sampleLife=id=>memo(cache,'life:'+id,async()=>{
            const samples=new Map(), experiments=new Map(), cuts=new Map(), holders=new Map();
            const seen=new Set(), pending=[id];
            const add=(map,rows)=>rows.forEach(e=>map.set(e.entry_id,e));
            while(pending.length) {
                const frontier=uniqueIds(pending.splice(0)).filter(key=>!seen.has(key));
                if(!frontier.length)break;
                for(const key of frontier)seen.add(key);
                const targets=new Set(frontier);
                const [entries,refs]=await Promise.all([
                    readSamples(frontier),related(frontier,[api.EXP,api.CUT])
                ]);
                add(samples,entries);
                const [ex,cs]=await Promise.all([
                    readExperiments(ofType(refs,api.EXP)),readCuts(ofType(refs,api.CUT))
                ]);
                const producers=ex.filter(e=>idsOf(e.data.samples).some(key=>targets.has(key)));
                const relevantCuts=cs.filter(e=>targets.has(refId(e.data.parent_sample))||
                    idsOf(e.data.children_samples).some(key=>targets.has(key)));
                add(experiments,producers);add(cuts,relevantCuts);
                // Only minimal identities of siblings are needed to identify the centre A.
                // Their provenance and measurements are never traversed.
                const [holderRows,context]=await Promise.all([
                    readHolders(producers.map(e=>refId(e.data.substrate_holder))),
                    readSamples([...producers.flatMap(e=>idsOf(e.data.samples)),
                        ...entries.map(e=>refId(e.data.substrate))])
                ]);
                add(holders,holderRows);add(samples,context);
                const graph=api.build([...samples.values()],[...experiments.values()],
                    [...holders.values()],[...cuts.values()]);
                // Expand only physical parents of the selected chain.
                pending.push(...[...graph.ancestry(id)].filter(key=>!seen.has(key)));
            }
            if(!samples.has(id))throw Error('Selected sample archive unavailable');
            return {samples:[...samples.values()],experiments:[...experiments.values()],
                cuts:[...cuts.values()],detailsLoaded:true,
                ...api.build([...samples.values()],[...experiments.values()],[...holders.values()],[...cuts.values()])};
        });
        return {runs,filterOptions,filterRuns,runSamples,sampleLife,
            panel:(key,load)=>memo(panels,key,load,48),
            dataset:(key,load)=>memo(datasets,key,load,12)};
    }
    async function discover(base,life,id) {
        const stages=lineage(life,id), issues=[];
        const selectedIds=new Set(stages.map(s=>s.id));
        const experiments=(life.experiments||[]).filter(e=>(e.data.samples||[]).some(r=>selectedIds.has(refId(r))));
        let details=life.detailsLoaded?experiments:[];
        try {
            if(!life.detailsLoaded)details=await archives(base,experiments.map(e=>e.entry_id),experimentFields);
        } catch(e) { issues.push('Experiment details unavailable: '+e.message); }
        const expanded=new Map(details.map(e=>[e.entry_id,e]));
        const links=experimentLinks({...life,experiments:experiments.map(e=>expanded.get(e.entry_id)||e)},id,stages);
        // Find existing measurement references and run data concurrently.
        const growthLinks=links.filter(x=>x.method==='Growth'&&!x.manual);
        await Promise.all([
            (async()=>{
                try {
                    const entries=await pages(base,'/entries/query',{'entry_references.target_entry_id':{any:stages.map(s=>s.id)}},
                        {include:['entry_id','entry_type','entry_name','upload_id']});
                    const candidates=entries.filter(e=>
                        methodOf(e.entry_type) ||
                        /(?:^|[_\s-])hall(?:[_\s.-]|$)/i.test(e.entry_name||''));
                    for (let i=0;i<candidates.length;i+=100) {
                        const chunk=candidates.slice(i,i+100);
                        const info=await archives(base,chunk.map(e=>e.entry_id),{m_def:'*',samples:'*',datetime:'*',start_time:'*',name:'*'});
                        for (const e of info) {
                            const metadata=chunk.find(x=>x.entry_id===e.entry_id);
                            const method=methodOf(e.data.m_def)||
                                methodOf(metadata?.entry_type)||
                                (/(?:^|[_\s-])hall(?:[_\s.-]|$)/i.test(metadata?.entry_name||'')?'Hall':null);
                            if (!method) continue;
                            for (const match of matchMeasurement(life,id,stages,e.data))
                                links.push({id:e.entry_id,method,...match});
                        }
                    }
                } catch(e) { issues.push('Measurement discovery incomplete: '+e.message); }
            })(),
            (async()=>{
                try {
                    const data=await archives(base,uniqueIds(growthLinks.map(x=>x.id)),{m_def:'*',shutters:{name:'*'},steps:{in_situ_characterization:{
                        rheed:{reference:'*'},laser_reflectance:{reference:'*',laser_reflectance_intensity:{value:'*',time:'*'}},pyrometry:{method:'*'}}}});
                    const byId=new Map(data.map(e=>[e.entry_id,e]));
                    for (const growth of growthLinks) {
                        const e=byId.get(growth.id);
                        if (!e) { issues.push('Growth logfile unavailable: '+growth.run); continue; }
                        if ((e.data.shutters||[]).length) links.push({...growth,method:'Shutters'});
                        for (const step of e.data.steps||[]) {
                            const c=step.in_situ_characterization||{};
                            for (const [field,method] of [['rheed','RHEED'],['laser_reflectance','Reflectometry']]) {
                                for (const r of c[field]||[]) {
                                    const target=refId(r);
                                    if (method==='Reflectometry') {
                                        const lr=reflectometryLink(growth,r);
                                        if(lr) links.push(lr);
                                    } else if (target) links.push({...growth,id:target,method});
                                }
                            }
                            if ((c.pyrometry||[]).length) links.push({...growth,method:'Pyrometry'});
                        }
                    }
                } catch(e) { issues.push('In-situ index incomplete: '+e.message); }
            })()
        ]);
        try {
            const entries=await pages(
                base,'/entries/query',
                {entry_type:'RHEEDMeasurement'},
                {include:['entry_id']}
            );

            for(let i=0;i<entries.length;i+=100){
                const rows=await archives(
                    base,entries.slice(i,i+100).map(e=>e.entry_id),
                    {
                        m_def:'*',data_file:'*',mbe_experiment_ref:'*',
                        results:{
                            sample:{
                                sample_id:'*',
                                sample_reference:'*'
                            },
                            datetime:'*'
                        }
                    }
                );

                for(const e of rows){
                    for(let j=links.length-1;j>=0;j--){
                        if(links[j].method==='RHEED'&&
                           links[j].id===e.entry_id)
                            links.splice(j,1);
                    }

                    const imageStages=new Set((e.data.results||[]).map(r=>rheedStage(life,stages,r)?.id));
                    if([...imageStages].some(Boolean)||!(e.data.results||[]).length){
                        try{
                            const byStage=new Map();
                            for(const v of await readRheedH5Rows(base,e)){
                                const stage=rheedStage(life,stages,v);
                                if(!stage)continue;
                                if(!byStage.has(stage.id))byStage.set(stage.id,[]);
                                byStage.get(stage.id).push(v);
                            }
                            for(const [sid,videos] of byStage){
                                const stage=stages.find(x=>x.id===sid);
                                links.push({id:e.entry_id,method:'RHEED',stage:sid,
                                    scope:relation(life,id,stage,dateOf(videos[0])),
                                    rheedResults:true,rheedVideos:videos,
                                    rheedVideoOnly:!imageStages.has(sid),
                                    rheedExperiment:refId(e.data.mbe_experiment_ref)});
                            }
                        }catch(error){issues.push('RHEED video metadata: '+error.message);}
                    }
                    for(const r of e.data.results||[]){
                        const stage=rheedStage(life,stages,r);
                        if(!stage)continue;

                        links.push({
                            id:e.entry_id,
                            method:'RHEED',
                            stage:stage.id,
                            scope:relation(
                                life,id,stage,dateOf(r)
                            ),
                            rheedResults:true
                        });
                    }
                }
            }
        }catch(e){
            issues.push('RHEED discovery incomplete: '+e.message);
        }

        return {stages,links:uniqueLinks(links),issues};
    }
    async function history(base,life,id,api=root.PdiSampleLifecycle,getPages=pages,getArchives=archives) {
        const cuts=(life.cuts||[]).map(e=>({...e,type:'sample_cut'}));
        const ids=lineage(life,id).map(s=>s.id);
        const rest=await Promise.all(Object.entries(processTypes).map(async ([type,schema])=>{
            const candidates=await getPages(base,'/entries/query',{and:[
                {'section_defs.definition_qualified_name':schema},
                {'entry_references.target_entry_id':{any:ids}}
            ]},{include:['entry_id']});
            const rows=await getArchives(base,uniqueIds(candidates.map(e=>e.entry_id)),api.treatmentFields);
            return rows.map(e=>({...e,type}));
        }));
        const index=api.indexTreatments([...cuts,...rest.flat()]);
        const rows=api.treatmentsForSample(index,life,id,e=>dateOf(e.data));
        const output=rows.map(e=>({...e,label:labels[e.type]}));
        const seen=new Set(rows.map(e=>e.entry_id));
        for(const stage of lineage(life,id).filter(s=>!s.physical)) {
            for(const e of index.get(stage.id)||[]) if(!seen.has(e.entry_id)) {
                seen.add(e.entry_id);output.push({...e,label:labels[e.type]+' · substrate reference (timing unverified)'});
            }
        }
        const stages=new Set(lineage(life,id).map(s=>s.id));
        for(const exp of life.experiments||[]) {
            if((exp.data.samples||[]).some(r=>stages.has(refId(r)))) {
                output.push({...exp,label:'MBE growth experiment'});
            }
        }
        return output.sort((a,b)=>dateOf(a.data).localeCompare(dateOf(b.data)));
    }
    function renderLayerTable(layers,node,linkFor) {
        const wrapper=node('div',null,'layer-table-wrap');
        const table=node('table',null,'layer-table');
        const head=node('thead'), headings=node('tr'), body=node('tbody');
        for(const label of ['Layer ID','Material','Nominal thickness','Nominal doping']) {
            const th=node('th',label);
            th.scope='col';
            headings.append(th);
        }
        head.append(headings);
        for(const layer of layers) {
            const row=node('tr'), name=node('td');
            if(layer.entry?.upload_id && layer.entry?.entry_id) {
                const link=linkFor(layer.entry);
                link.textContent=layer.name;
                name.append(link);
            } else name.textContent=layer.name;
            row.append(name);
            if(layer.missing) {
                const unavailable=node('td','Layer archive unavailable');
                unavailable.colSpan=3;
                row.append(unavailable);
            } else {
                const doping=node('td',layer.nominal || 'Not specified');
                if(layer.stored) doping.append(node('div','Stored: '+layer.stored,'layer-stored'));
                row.append(node('td',layer.material),node('td',layer.thickness),doping);
            }
            body.append(row);
        }
        table.append(head,body);
        wrapper.append(table);
        return wrapper;
    }
    function closeDossierPanel(active,method) {
        const details=active.get(method);
        if(!details) return;
        active.delete(method);
        if(root?.Plotly) for(const plot of details.querySelectorAll('.dossier-plot')) {
            if(plot._fullLayout) root.Plotly.purge(plot);
        }
        details.remove();
    }
    function openDossierPanel(active,content,node,method,renderPanel) {
        if(active.has(method)){active.get(method).open=true;return;}
        const details=node('details',null,'dossier-panel');details.open=true;
        const heading=node('summary',method);
        const close=node('button','×','dossier-close');
        close.type='button';
        close.title='Close '+method;
        close.setAttribute('aria-label','Close '+method);
        close.onclick=event=>{
            event.preventDefault();
            event.stopPropagation();
            closeDossierPanel(active,method);
        };
        heading.append(close);
        const panel=node('div',null,'dossier-panel-body');
        details.append(heading,panel);content.append(details);active.set(method,details);
        const loadingText=node('p','Loading…');panel.append(loadingText);
        renderPanel(method,panel).catch(e=>panel.append(node('p','Could not load '+method+': '+e.message))).finally(()=>loadingText.remove());
    }
    function rsmKind(f) {
        const l=f.figure?.layout||{};
        const title=v=>typeof v==='string'?v:v?.text||'';
        const clean=v=>String(v||'').toLowerCase().replace(/<[^>]*>/g,'')
            .replace(/ω/g,'omega').replace(/θ/g,'theta').replace(/\\/g,'')
            .replace(/[{}_ $]/g,'').replace(/\s+/g,'');
        const x=clean(title(l.xaxis?.title)), y=clean(title(l.yaxis?.title));
        const label=clean(f.label+' '+title(l.title));
        const map=f.figure?.data?.some(t=>['heatmap','heatmapgl','contour','histogram2d','histogram2dcontour'].includes(t.type));
        const rsm=/rsm|reciprocalspacemap/.test(label);
        const qaxis=v=>/^q(?:[xyz]|parallel|par|perp|∥|⊥|\|\||parallelto)/.test(v);
        if((rsm||map)&&/q-?vectors?/.test(label)||qaxis(x)&&qaxis(y))return 'reciprocal';
        const angularAxes=/omega/.test(x)&&/2theta|theta2/.test(y)||/omega/.test(y)&&/2theta|theta2/.test(x);
        if(angularAxes||(rsm||map)&&/omega/.test(label)&&/2theta|theta2/.test(label))return 'angular';
        return '';
    }
    // Pair only figures from the same measurement, never from adjacent entries.
    function xrdFigureRows(figures) {
        const axisText=axis=>typeof axis?.title==='string'?axis.title:axis?.title?.text||'';
        const clean=value=>String(value||'').toLowerCase().replace(/<[^>]*>/g,'')
            .replace(/ω/g,'omega').replace(/θ/g,'theta').replace(/\\/g,'')
            .replace(/[{}_ $]/g,'').replace(/\s+/g,'');
        const scalePattern=/\(?\b(?:linear|logarithmic|log)\s*(?:scale)?\b\)?/gi;
        const rows=[], pending=[];
        for(const f of figures||[]) {
            if(!Array.isArray(f.figure?.data))continue;
            const l=f.figure.layout||{}, title=typeof l.title==='string'?l.title:l.title?.text||'';
            const label=f.label||title, xAxis=clean(axisText(l.xaxis));
            const map=f.figure.data.some(t=>['heatmap','heatmapgl','contour','histogram2d','histogram2dcontour'].includes(t.type));
            const rsm=rsmKind(f);
            let kind='', key='', side=0;
            if(rsm) {
                kind='rsm';key='map';side=rsm==='angular'?0:1;
            } else if(!map) {
                const scale=/\blog(?:arithmic)?\b/i.test(label+' '+title)||l.yaxis?.type==='log' ? 'log':
                    /\blinear\b/i.test(label+' '+title)||l.yaxis?.type==='linear'?'linear':'';
                if(scale) {
                    kind='scan';key=clean(label.replace(scalePattern,''))+'|'+xAxis;
                    side=scale==='log'?1:0;
                }
            }
            const match=kind&&pending.find(p=>p.kind===kind&&p.key===key&&p.side!==side);
            if(match) {
                match.row.splice(side===0?0:1,0,f);
                pending.splice(pending.indexOf(match),1);
            } else {
                const row=[f];rows.push(row);
                if(kind)pending.push({kind,key,side,row});
            }
        }
        return rows;
    }
    function xrdLayout(original={}) {
        const layout={...original,autosize:true,height:Math.max(330,Math.min(460,original.height||420))};
        delete layout.width;
        return layout;
    }
    // Keep an equal physical scale, but shrink the axis domain instead of
    // extending the measured range. Anchor it to the adjacent colorbar.
    function compactMapLayout(original={}) {
        const layout=xrdLayout(original);
        const x={...layout.xaxis,domain:[0,1],constrain:'domain',constraintoward:'right',
            automargin:true,showgrid:false,zeroline:false};
        const y={...layout.yaxis,domain:[0,1],constrain:'domain',constraintoward:'middle',
            scaleanchor:'x',scaleratio:1,automargin:true,showgrid:false,zeroline:false};
        delete x.scaleanchor;delete x.scaleratio;
        layout.xaxis=x;layout.yaxis=y;
        layout.margin={l:70,r:97,t:50,b:60};
        layout.height=460;
        for(const key of Object.keys(layout)) {
            if(/^coloraxis\d*$/.test(key))layout[key]={...layout[key],colorbar:compactColorbar(layout[key].colorbar)};
        }
        return layout;
    }
    function compactColorbar(original={}) {
        return {...original,xref:'paper',x:1.025,xanchor:'left',xpad:2,
            yref:'paper',y:0.5,yanchor:'middle',len:0.9,lenmode:'fraction',
            thickness:18,thicknessmode:'pixels'};
    }
    function compactMapTraces(traces) {
        return traces.map(t=>{
            const result={...t};
            if(t.colorbar||(!t.coloraxis&&['heatmap','heatmapgl','contour','histogram2d','histogram2dcontour'].includes(t.type)))
                result.colorbar=compactColorbar(t.colorbar);
            if(t.marker&&(t.marker.colorbar||t.marker.showscale))
                result.marker={...t.marker,colorbar:compactColorbar(t.marker.colorbar)};
            return result;
        });
    }
    function rawImageUrl(base,entry,file) {
        if(typeof file!=='string'||!entry.upload_id||file.includes('\\')||
            file.split('/').some(part=>!part||part==='.'||part==='..'))return null;
        return base+'/uploads/'+encodeURIComponent(entry.upload_id)+'/raw/'+
            file.split('/').map(encodeURIComponent).join('/')+'?compress=false';
    }
    function afmPreviewFile(result) {
        const files=[result.image,result.crop_image].filter(file=>typeof file==='string'&&file);
        return files.find(file=>/\.(?:png|jpe?g|webp|gif|bmp)$/i.test(file))||null;
    }
    async function loadFltPreview(base,entry,file,fetcher=root.fetch.bind(root)) {
        const url=rawImageUrl(base,entry,file);
        if(!url)throw Error('Invalid FLT reference');
        const raw=await fetcher(url,{credentials:'same-origin'});
        if(!raw.ok)throw Error('Raw file HTTP '+raw.status);
        const blob=await raw.blob();
        if(blob.size>20*1024*1024)throw Error('FLT exceeds preview size limit');
        const response=await fetcher(base.replace(/\/api\/v1\/?$/,'')+'/dashboards/pdi-lab/afm-preview',{
            method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/octet-stream'},body:blob});
        if(!response.ok) {
            const error=await response.json().catch(()=>({}));
            throw Error(error.detail||'Preview HTTP '+response.status);
        }
        return response.json();
    }
    function afmPlot(preview) {
        const unit=preview.xy_unit?' ('+preview.xy_unit+')':'';
        const ztitle=preview.flattening?'Relative height':preview.name;
        const layout=compactMapLayout({
            xaxis:{title:'X'+unit,range:preview.scan_size?[0,preview.scan_size[0]]:undefined},
            yaxis:{title:'Y'+unit,range:preview.scan_size?[0,preview.scan_size[1]]:undefined}
        });
        layout.margin={l:65,r:100,t:20,b:55};
        return {
            data:compactMapTraces([{type:'heatmap',x:preview.x,y:preview.y,z:preview.z,colorscale:[
                    [0.00000,'#000000'],
                    [0.03125,'#000000'],
                    [0.06250,'#000000'],
                    [0.09375,'#000000'],
                    [0.12500,'#090000'],
                    [0.15625,'#130000'],
                    [0.18750,'#1b0000'],
                    [0.21875,'#220000'],
                    [0.25000,'#2b0000'],
                    [0.28125,'#350100'],
                    [0.31250,'#3f0000'],
                    [0.34375,'#480000'],
                    [0.37500,'#520000'],
                    [0.40625,'#5b0502'],
                    [0.43750,'#641300'],
                    [0.46875,'#6b2101'],
                    [0.50000,'#752f00'],
                    [0.53125,'#7f3e00'],
                    [0.56250,'#874a00'],
                    [0.59375,'#915901'],
                    [0.62500,'#9b6702'],
                    [0.65625,'#a27407'],
                    [0.68750,'#ad821f'],
                    [0.71875,'#b59139'],
                    [0.75000,'#bd9e52'],
                    [0.78125,'#c5ab69'],
                    [0.81250,'#d2bc87'],
                    [0.84375,'#dbcba0'],
                    [0.87500,'#e4d8b5'],
                    [0.90625,'#ece5cc'],
                    [0.93750,'#f5f2e9'],
                    [0.96875,'#fefefc'],
                    [1.00000,'#ffffff']
                ],
                colorbar:{title:{text:ztitle+(preview.z_unit?' ('+preview.z_unit+')':'')}}}]),
            layout
        };
    }

    const Hall = (() => {
        const q = 1.602176634e-19;
        const mean = a => a.reduce((s,v)=>s+v,0)/a.length;

        function vdp(a,b,ua,ub,cov=0) {
            if(!Number.isFinite(a)||!Number.isFinite(b)||a<=0||b<=0)
                return null;

            let lo=0, hi=Math.PI*Math.max(a,b)/Math.log(2);

            for(let i=0;i<100;i++){
                const m=(lo+hi)/2;
                if(Math.exp(-Math.PI*a/m)+Math.exp(-Math.PI*b/m)>1)
                    hi=m;
                else lo=m;
            }

            const rs=(lo+hi)/2;
            const f=rs*Math.log(2)/(Math.PI*(a+b)/2);
            const x=Math.exp(-Math.PI*a/rs);
            const y=Math.exp(-Math.PI*b/rs);
            const d=a*x+b*y;
            const da=rs*x/d, db=rs*y/d;

            const variance=da*da*ua*ua+db*db*ub*ub+2*da*db*cov;

            return {
                a,b,rs,f,
                g:Math.PI*f/Math.log(2),
                da,db,
                u:Number.isFinite(variance)&&variance>=0
                    ?Math.sqrt(variance):null
            };
        }

        function tcrit(df,confidence=.95){
            if(df<1)return NaN;

            function integral(end){
                const n=1024,h=end/n;
                let s=0;
                for(let i=0;i<=n;i++){
                    const w=i===0||i===n?1:i%2?4:2;
                    s+=w*Math.pow(Math.cos(i*h),df-1);
                }
                return s*h/3;
            }

            const norm=integral(Math.PI/2);
            let lo=0,hi=Math.PI/2;

            for(let i=0;i<45;i++){
                const m=(lo+hi)/2;
                if(integral(m)/norm<confidence)lo=m;
                else hi=m;
            }

            return Math.sqrt(df)*Math.tan((lo+hi)/2);
        }

        function fit(points,weighted=false,confidence=.95){
            const n=points.length,df=n-2;

            if(n<2||points.some(p=>
                !Number.isFinite(p.b)||
                !Number.isFinite(p.y)||
                (weighted&&!(p.u>0&&Number.isFinite(p.u)))
            ))return null;

            const w=points.map(p=>weighted?1/p.u**2:1);
            const sw=w.reduce((a,b)=>a+b,0);
            const mx=points.reduce((s,p,i)=>s+w[i]*p.b,0)/sw;
            const my=points.reduce((s,p,i)=>s+w[i]*p.y,0)/sw;

            const xx=points.reduce(
                (s,p,i)=>s+w[i]*(p.b-mx)**2,0
            );

            if(!(xx>0))return null;

            const slope=points.reduce(
                (s,p,i)=>s+w[i]*(p.b-mx)*(p.y-my),0
            )/xx;

            const intercept=my-slope*mx;
            const residuals=points.map(p=>p.y-intercept-slope*p.b);

            const rss=residuals.reduce((s,r,i)=>s+w[i]*r*r,0);
            const tss=points.reduce((s,p,i)=>s+w[i]*(p.y-my)**2,0);

            const variance=weighted?1:df>0?rss/df:NaN;
            const se=Math.sqrt(variance/xx);
            const ie=Math.sqrt(variance*(1/sw+mx*mx/xx));
            const cov=-variance*mx/xx;

            const critical=weighted
                ?({0.9:1.644853627,0.95:1.959963985,0.99:2.575829304}[confidence])
                :tcrit(df,confidence);

            const r2=tss>0?1-rss/tss:null;

            return {
                n,df,slope,intercept,se,ie,cov,critical,
                ci:[slope-critical*se,slope+critical*se],
                interceptCI:[intercept-critical*ie,intercept+critical*ie],
                r2,
                adjustedR2:r2!==null&&df>0
                    ?1-(1-r2)*(n-1)/df:null,
                rmse:Math.sqrt(mean(residuals.map(r=>r*r))),
                chi2:weighted?rss:null,
                reduced:weighted&&df>0?rss/df:null,
                residuals
            };
        }

        function transport(f,sheet){
            if(!f||!Number.isFinite(f.slope)||f.slope===0)
                return null;

            const n=1/(q*Math.abs(f.slope))/1e4;
            const mu=sheet?Math.abs(f.slope)/sheet.rs*1e4:null;

            const ci=f.ci.every(Number.isFinite)?[
                1/(q*Math.max(...f.ci.map(Math.abs)))/1e4,
                f.ci[0]*f.ci[1]<=0
                    ?Infinity
                    :1/(q*Math.min(...f.ci.map(Math.abs)))/1e4
            ]:null;

            return {
                n,mu,ci,
                un:n*f.se/Math.abs(f.slope),
                umu:sheet&&sheet.u!=null
                    ?mu*Math.hypot(f.se/f.slope,sheet.u/sheet.rs)
                    :null
            };
        }

        return {vdp,tcrit,fit,transport};
    })();


    // Read-only Hall analysis of original measurement files.
    const HallFiles = (() => {
        const number = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[Ee][+-]?\\d+)?';
        const mean = a => a.reduce((s,v)=>s+v,0)/a.length;
        const uncertainty = a => a.every(v=>Number.isFinite(v)&&v>=0)
            ? Math.hypot(...a)/a.length : null;

        function scalar(text,pattern) {
            const m=text.match(new RegExp(pattern+'\\s*('+number+')','im'));
            return m?Number(m[1]):null;
        }

        function reported(text,pattern,scale=1) {
            const m=text.match(new RegExp(
                pattern+'\\s*('+number+')(?:\\s*(?:\\+/-|±)\\s*('+number+'))?',
                'im'
            ));
            return m?{
                value:Number(m[1])*scale,
                u:m[2]===undefined?null:Number(m[2])*scale
            }:null;
        }


        function contactGeometry(rows) {
            const names=[...new Set(
                rows.flatMap(r=>
                    r.config.replace(/\s/g,'').split('')
                )
            )];

            if(names.length!==4)return null;

            const zero=new Set(
                rows.filter(r=>Math.abs(r.b)<1e-10)
                    .map(r=>r.config)
            );

            function permutations(a){
                if(!a.length)return [[]];
                return a.flatMap((v,i)=>
                    permutations(a.filter((_,j)=>i!==j))
                        .map(rest=>[v,...rest])
                );
            }

            const candidates=[];

            for(const permutation of permutations(names)){
                const map=Object.fromEntries(
                    [...'BFGH'].map((c,i)=>[c,permutation[i]])
                );

                const convert=c=>
                    c.replace(/[BFGH]/g,x=>map[x]);

                const a=['GH FB','BF HG'].map(convert);
                const b=['BH FG','GF HB'].map(convert);
                const x=convert('GB FH');
                const y=convert('HF BG');

                const na=a.filter(c=>zero.has(c)).length;
                const nb=b.filter(c=>zero.has(c)).length;

                if(!na||!nb)continue;

                const fields=[...new Set(rows.map(r=>r.b))];

                const pairs=fields.filter(field=>
                    rows.some(r=>r.b===field&&r.config===x)&&
                    rows.some(r=>r.b===field&&r.config===y)
                ).length;

                candidates.push({
                    a,b,x,y,pairs,score:na+nb
                });
            }

            if(!candidates.length)return null;

            candidates.sort((a,b)=>
                b.pairs-a.pairs||b.score-a.score
            );

            const best=candidates[0];

            const equal=candidates.filter(c=>
                c.pairs===best.pairs&&
                c.score===best.score
            );

            const polarity=new Set(
                equal.map(c=>c.x+'|'+c.y)
            );

            return {
                ...best,
                hallValid:
                    best.pairs>0&&polarity.size===1
            };
        }

        function parse(text,name='measurement.dat') {
            const lines=text.replace(/\r/g,'').split('\n');
            const sweep=/Bsweepdata/i.test(text);
            const vdp=/VdP geometry/i.test(text);
            const d={
                name,text,
                kind:sweep?'sweep':vdp?'vdp':'unknown',
                current:scalar(text,'^current:'),
                temperature:scalar(text,'^T\\s*='),
                contacts:[],rows:[],points:[],warnings:[],
                software:{
                    rs:reported(text,'^sheet resistance:',
                        /sheet resistance:.*kOhm/i.test(text)?1000:1),
                    hall:reported(text,'^Hall resistance:',
                        /^Hall resistance:.*mOhm/im.test(text)
                            ?1e-3:1),
                    density:reported(text,
                        '^2D density\\s*\\[m\\^-2\\]:\\s*(?:\\([^)]*\\))?',1e-4),
                    mobility:reported(text,
                        '^mobility\\s*\\[m\\^2/Vs\\]:',1e4)
                }
            };

            let contacts=false,table=false;
            for(let i=0;i<lines.length;i++) {
                const line=lines[i].trim();

                if(/contact resistances/i.test(line)){
                    contacts=true;
                    continue;
                }

                if(contacts){
                    const m=line.match(new RegExp(
                        '^([A-Za-z0-9]+):\\s*('+number+')$'
                    ));
                    if(m){
                        d.contacts.push({name:m[1],r:Number(m[2])});
                        continue;
                    }
                    if(line)contacts=false;
                }

                if(sweep&&/^B\s*\(T\)/i.test(line)){
                    table=true;
                    continue;
                }

                if(vdp&&/^I\s+U\s+R/i.test(line)){
                    table=true;
                    continue;
                }

                if(!table||!line)continue;

                const a=line.split(/\s+/);

                if(sweep&&a.length>=6&&
                    a.slice(0,6).every(v=>new RegExp('^'+number+'$').test(v))){
                    const [b,temp,r1,u1,r2,u2]=a.map(Number);
                    d.rows.push({b,temp,r1,u1,r2,u2,line:i+1,extra:a.slice(6)});
                    d.points.push({
                        b,y:(r1+r2)/2,
                        u:Math.hypot(u1,u2)/2,
                        temp,line:i+1
                    });
                }else if(vdp&&a.length===5&&
                    /^[A-Za-z]{2}$/.test(a[0])&&
                    /^[A-Za-z]{2}$/.test(a[1])&&
                    a.slice(2).every(v=>new RegExp('^'+number+'$').test(v))){
                    d.rows.push({
                        config:a[0]+' '+a[1],
                        r:Number(a[2]),u:Number(a[3]),
                        b:Number(a[4]),line:i+1
                    });
                }
            }

            if(vdp){
                const group=names=>d.rows.filter(r=>
                    Math.abs(r.b)<1e-10&&names.includes(r.config));

                const geometry=contactGeometry(d.rows);
                d.contactGeometry=geometry;

                const a=geometry?group(geometry.a):[];
                const b=geometry?group(geometry.b):[];

                if(a.length&&b.length){
                    d.ra=mean(a.map(r=>r.r));
                    d.rb=mean(b.map(r=>r.r));
                    d.ua=uncertainty(a.map(r=>r.u));
                    d.ub=uncertainty(b.map(r=>r.u));
                    d.sheet=Hall.vdp(d.ra,d.rb);
                    d.reciprocity={
                        a:a.map(r=>r.r),
                        b:b.map(r=>r.r)
                    };
                }else{
                    d.warnings.push(
                        'Unsupported or incomplete VdP contact configuration.'
                    );
                }

                for(const field of [...new Set(d.rows.map(r=>r.b))]){
                    if(!geometry||!geometry.hallValid)
                        continue;

                    const x=d.rows.filter(r=>
                        r.b===field&&r.config===geometry.x
                    );
                    const y=d.rows.filter(r=>
                        r.b===field&&r.config===geometry.y
                    );
                    if(!x.length||!y.length)continue;
                    const ux=uncertainty(x.map(r=>r.u));
                    const uy=uncertainty(y.map(r=>r.u));
                    d.points.push({
                        b:field,
                        y:(mean(y.map(r=>r.r))-mean(x.map(r=>r.r)))/2,
                        u:ux!==null&&uy!==null?Math.hypot(ux,uy)/2:null,
                        temp:d.temperature
                    });
                }
            }

            if(vdp&&d.contactGeometry&&
                !d.contactGeometry.hallValid)
                d.warnings.push(
                    'Ambiguous or incomplete Hall contact geometry.'
                );

            if(d.kind==='unknown')
                d.warnings.push('Unrecognized measurement format.');

            if(!d.points.length)
                d.warnings.push('No supported Hall configurations found.');

            if(d.temperature!==null&&
                (d.temperature<0||d.temperature>500))
                d.warnings.push(
                    'Check reported PT100 temperature: '+d.temperature+' K.'
                );

            if(sweep&&d.points.some(p=>Math.abs(p.b)>20))
                d.warnings.push(
                    'Unusually large magnetic field. Check raw rows and fit range.'
                );

            return d;
        }


        function resolveTemperature(path,tags=[],header=null){
            const parts=String(path||'')
                .replace(/\\/g,'/').split('/');

            const filename=parts.pop()||'';
            const folder=parts.join('/');

            const valid=v=>Number.isFinite(v)&&v>0;

            const numeric=v=>{
                const n=Number(String(v).replace(',','.'));
                return valid(n)?n:null;
            };

            const unique=values=>[
                ...new Set(values.filter(valid))
            ];

            const warnings=[];

            const specific=[];
            const global=[];
            const legacy=[];

            for(const tag of Array.isArray(tags)?tags:[]){
                if(typeof tag!=='string')continue;

                let m=tag.trim().match(
                    /^HallTemperature:(.+)=\s*(\d+(?:[.,]\d+)?)\s*K$/i
                );

                if(m){
                    if(m[1]===filename)
                        specific.push(numeric(m[2]));
                    continue;
                }

                m=tag.trim().match(
                    /^T\s*=\s*(\d+(?:[.,]\d+)?)\s*K$/i
                );

                if(m){
                    global.push(numeric(m[1]));
                    continue;
                }

                m=tag.trim().match(
                    /^Temperature:\s*(\d+(?:[.,]\d+)?)\s*K$/i
                );

                if(m)
                    legacy.push(numeric(m[1]));
            }

            function fromName(name){
                const values=[];

                const pattern=
                    /(?:^|[^a-z0-9.,+-])(\d+(?:[.,]\d+)?)\s*K(?=$|[^a-z0-9])/gi;

                for(const m of name.matchAll(pattern))
                    values.push(numeric(m[1]));

                return unique(values);
            }

            const candidates=[
                ['File-specific tag',unique(specific)],
                ['Global temperature tag',unique(global)],
                ['Legacy temperature tag',unique(legacy)],
                ['Filename',fromName(filename)],
                ['Folder name',fromName(folder)]
            ];

            for(const [source,values] of candidates){
                if(values.length>1){
                    warnings.push(
                        'Conflicting temperatures in '+source+': '+
                        values.join(', ')+' K'
                    );

                    return {
                        temperature:null,
                        temperatureSource:'Conflicting '+source,
                        temperatureProtected:true,
                        warnings
                    };
                }

                if(values.length===1){
                    const temperature=values[0];

                    if(valid(header)&&header!==temperature)
                        warnings.push(
                            'PT100 header differs from selected '+
                            'temperature: '+header+' K vs '+temperature+' K.'
                        );

                    return {
                        temperature,
                        temperatureSource:source,
                        temperatureProtected:true,
                        warnings
                    };
                }
            }

            // Preserve the instrument reading as a fallback,
            // but do not accept clearly invalid header values.
            const usableHeader=valid(header)&&header<=500;

            return {
                temperature:usableHeader?header:null,
                temperatureSource:usableHeader
                    ?'PT100 header':'Unknown',
                temperatureProtected:false,
                warnings
            };
        }

        function applyTemperature(d,tags=[]){
            const headerTemperature=d.temperature;

            const resolved=resolveTemperature(
                d.name,tags,headerTemperature
            );

            return {
                ...d,
                headerTemperature,
                temperature:resolved.temperature,
                temperatureSource:resolved.temperatureSource,
                temperatureProtected:resolved.temperatureProtected,
                warnings:[
                    ...(d.warnings||[]),
                    ...resolved.warnings
                ],
                points:d.points.map(p=>({
                    ...p,
                    temp:resolved.temperature
                }))
            };
        }

        function temperatureFor(d,roomTemperature=false){
            const assumed=Boolean(
                roomTemperature&&
                d.kind==='vdp'&&
                !d.temperatureProtected
            );

            return {
                temperature:assumed?296:d.temperature,
                assumed,
                source:assumed
                    ?'Assumed room temperature'
                    :d.temperatureSource||'PT100 header'
            };
        }

        function rawPaths(entry) {
            const parent=(entry.mainfile||'').split('/').slice(0,-1).join('/');
            return [...new Set((entry.data.results||[])
                .map(r=>r.name)
                .filter(n=>typeof n==='string'&&
                    /^[^/\\]+\.dat$/i.test(n))
                .map(n=>parent?parent+'/'+n:n))];
        }

        async function load(base,entry,fetcher=root.fetch.bind(root)){
            const paths=rawPaths(entry);
            const files=[];
            for(const path of paths){
                const url=rawImageUrl(base,entry,path);
                try{
                    if(!url)throw Error('Invalid raw file path');
                    const response=await fetcher(url,{
                        credentials:'same-origin'
                    });
                    if(!response.ok)
                        throw Error('HTTP '+response.status);

                    const bytes=await response.arrayBuffer();
                    if(bytes.byteLength>10*1024*1024)
                        throw Error('File exceeds 10 MB limit');

                    const text=new TextDecoder('windows-1252').decode(bytes);
                    files.push({
                        ...applyTemperature(
                            parse(text,path),
                            entry.data.tags
                        ),
                        url
                    });
                }catch(error){
                    files.push({
                        name:path,url,error:error.message,
                        points:[],contacts:[],rows:[]
                    });
                }
            }
            return files;
        }

        function groups(files){
            const result=new Map();
            for(const d of files){
                if(d.error||!d.points.length)continue;
                // Unknown conditions must never silently pool.
                const key=d.kind==='sweep'||
                    d.current===null||d.temperature===null
                    ?d.name
                    :JSON.stringify([d.kind,d.current,d.temperature]);
                if(!result.has(key))result.set(key,[]);
                result.get(key).push(d);
            }
            return [...result.values()];
        }

        return {
            parse,rawPaths,load,groups,
            resolveTemperature,
            applyTemperature,
            temperatureFor
        };
    })();


    const HallSummary = (() => {
        const Q = 1.602176634e-19;
        const mean = a => a.reduce((s,v)=>s+v,0)/a.length;

        // Student-t quantile, two-sided 95% confidence.
        // Integrate in angular coordinates to avoid infinite limits.
        function t95(df){
            if(!Number.isInteger(df)||df<1)return NaN;

            function integral(limit){
                const n=1024;
                const h=limit/n;
                const f=x=>Math.pow(Math.cos(x),df-1);
                let sum=f(0)+f(limit);

                for(let i=1;i<n;i++)
                    sum+=(i%2?4:2)*f(i*h);

                return sum*h/3;
            }

            const total=integral(Math.PI/2);
            let lo=0,hi=Math.PI/2;

            for(let i=0;i<55;i++){
                const m=(lo+hi)/2;

                if(integral(m)/total<0.95)
                    lo=m;
                else
                    hi=m;
            }

            return Math.sqrt(df)*Math.tan((lo+hi)/2);
        }

        function statistics(values){
            const a=values.filter(Number.isFinite);
            const n=a.length;

            if(!n)return null;

            const value=mean(a);
            const sd=n>1
                ?Math.sqrt(a.reduce(
                    (s,v)=>s+(v-value)**2,0
                )/(n-1))
                :null;

            const u=sd===null?null:sd/Math.sqrt(n);
            const half=u===null?null:t95(n-1)*u;

            return {
                value,n,sd,u,
                ci:half===null?null:[
                    value-half,value+half
                ]
            };
        }

        function originFit(points){
            const p=points.filter(v=>
                Number.isFinite(v.b)&&
                Number.isFinite(v.y)&&v.b!==0
            );

            const n=p.length;
            const df=n-1;

            if(df<1)return null;

            const xx=p.reduce((s,v)=>s+v.b*v.b,0);
            if(!(xx>0))return null;

            const slope=p.reduce(
                (s,v)=>s+v.b*v.y,0
            )/xx;

            const residuals=p.map(v=>v.y-slope*v.b);
            const sse=residuals.reduce((s,v)=>s+v*v,0);
            const sst=p.reduce((s,v)=>s+v.y*v.y,0);

            const residualSD=Math.sqrt(sse/df);
            const se=residualSD/Math.sqrt(xx);
            const critical=t95(df);

            return {
                slope,se,n,df,critical,
                intercept:0,
                residuals,
                residualSD,
                rmse:Math.sqrt(sse/n),
                r2:sst>0?1-sse/sst:null,
                ci:[
                    slope-critical*se,
                    slope+critical*se
                ],
                points:p
            };
        }

        // Explicit room-temperature assumption for this series.

        function rawDirectory(file){
            const path=String(file.name||'')
                .replace(/\\/g,'/');

            return path.split('/').slice(0,-1).join('/');
        }

        function measurementTimestamp(text){
            if(typeof text!=='string')return null;

            const months=[
                'jan','feb','mar','apr','may','jun',
                'jul','aug','sep','oct','nov','dec'
            ];

            // Instrument-local timestamps.
            // UTC is used only as a neutral numerical encoding,
            // not as a claim about the instrument's time zone.
            const pattern=/^\s*(\d{1,2})-([A-Za-z]{3})-(\d{2}|\d{4})\s*,?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?\s*$/im;

            const m=text.match(pattern);

            if(!m)return null;

            const day=Number(m[1]);
            const month=months.indexOf(m[2].toLowerCase());

            let year=Number(m[3]);

            if(year<100)year+=2000;

            let hour=Number(m[4]);
            const minute=Number(m[5]);
            const second=Number(m[6]||0);
            const meridiem=m[7]?.toUpperCase();

            if(month<0||day<1||day>31||
                minute>59||second>59)return null;

            if(meridiem){
                if(hour<1||hour>12)return null;
                hour=hour%12+(meridiem==='PM'?12:0);
            }else if(hour>23){
                return null;
            }

            const value=Date.UTC(
                year,month,day,hour,minute,second
            );

            const date=new Date(value);

            if(date.getUTCFullYear()!==year||
                date.getUTCMonth()!==month||
                date.getUTCDate()!==day)return null;

            return value;
        }

        function seriesTime(files){
            const times=files.map(d=>
                measurementTimestamp(d.text)
            ).filter(Number.isFinite);

            if(!times.length)return {
                start:null,end:null,time:null,
                known:0,total:files.length
            };

            const start=Math.min(...times);
            const end=Math.max(...times);

            return {
                start,end,
                time:start+(end-start)/2,
                known:times.length,
                total:files.length
            };
        }

        function groups(files,roomTemperature=false){
            const result=new Map();

            for(const d of files){
                if(d.error||!d.points.length)continue;

                const effective=HallFiles.temperatureFor(
                    d,roomTemperature
                );

                const temperature=effective.temperature;

                const key=d.kind==='sweep'||
                    d.current===null||temperature===null
                    ?JSON.stringify([d.entryId||'',d.name])
                    :JSON.stringify([
                        d.kind,d.current,temperature,
                        effective.assumed,
                        [...(d.stageIds||[])].sort(),
                        d.uploadId||'',
                        d.entryId||'',
                        rawDirectory(d)
                    ]);

                if(!result.has(key)){
                    result.set(key,{
                        kind:d.kind,
                        current:d.current,
                        temperature,
                        entryId:d.entryId||null,
                        uploadId:d.uploadId||null,
                        directory:rawDirectory(d),
                        stageIds:[...(d.stageIds||[])].sort(),
                        temperatureCorrected:effective.assumed,
                        temperatureSource:effective.source,
                        files:[]
                    });
                }

                result.get(key).files.push(d);
            }

            return [...result.values()].map(g=>({
                ...g,
                ...seriesTime(g.files)
            }));
        }

        function oddPoints(files){
            const result=[];

            for(const d of files){
                if(d.kind!=='vdp')continue;

                const positive=d.points.filter(p=>p.b>0);
                const negative=d.points.filter(p=>p.b<0);

                for(const p of positive){
                    const m=negative.find(v=>
                        Math.abs(v.b+p.b)<1e-8
                    );

                    if(!m)continue;

                    const y=(p.y-m.y)/2;

                    const u=Number.isFinite(p.u)&&
                        Number.isFinite(m.u)
                        ?Math.hypot(p.u,m.u)/2:null;

                    result.push({
                        b:p.b,y,u,
                        offset:(p.y+m.y)/2,
                        file:d.name
                    });
                }
            }

            return result;
        }

        function transport(fit,sheet){
            if(!fit||!Number.isFinite(fit.slope)||
                fit.slope===0)return null;

            const m=fit.slope;
            const a=Math.abs(m);

            const n=1e-4/(Q*a);
            const un=n*fit.se/a;

            const crossesZero=
                fit.ci[0]<=0&&fit.ci[1]>=0;

            const absLimits=fit.ci.map(Math.abs);

            const densityCI=[
                1e-4/(Q*Math.max(...absLimits)),
                crossesZero?Infinity:
                    1e-4/(Q*Math.min(...absLimits))
            ];

            let mu=null,umu=null;

            if(sheet&&sheet.value>0){
                mu=1e4*a/sheet.value;

                if(Number.isFinite(sheet.u)){
                    umu=mu*Math.hypot(
                        fit.se/a,
                        sheet.u/sheet.value
                    );
                }
            }

            return {
                n,un,mu,umu,densityCI,
                type:crossesZero?'Unresolved':
                    m<0?'n-type':'p-type'
            };
        }

        function softwareStatistics(files){
            const result={};

            for(const key of ['rs','hall','density','mobility']){
                const values=files
                    .map(d=>d.software?.[key]?.value)
                    .filter(Number.isFinite);

                const reportedUncertainties=files
                    .map(d=>d.software?.[key]?.u)
                    .filter(v=>Number.isFinite(v)&&v>=0);

                result[key]={
                    ...statistics(values),
                    reportedUncertainties,
                    totalFiles:files.length
                };
            }

            return result;
        }

        function comparison(fit,sheet,tr,files){
            const software=softwareStatistics(files);

            const calculated={
                rs:{value:sheet?.value,u:sheet?.u},
                hall:{value:fit?.slope,u:fit?.se},
                density:{value:tr?.n,u:tr?.un},
                mobility:{value:tr?.mu,u:tr?.umu}
            };

            return Object.keys(calculated).map(key=>{
                const a=calculated[key];
                const b=software[key];

                const deviation=
                    Number.isFinite(a.value)&&
                    Number.isFinite(b.value)&&
                    b.value!==0
                    ?100*(a.value-b.value)/Math.abs(b.value)
                    :null;

                return {
                    key,calculated:a,
                    software:b,deviation
                };
            });
        }



        function analyzeSeries(g){
            const sheet=statistics(
                g.files
                    .filter(d=>d.sheet)
                    .map(d=>d.sheet.rs)
            );

            const raw=g.files.flatMap(d=>
                d.points.map(p=>({...p,file:d.name}))
            );

            const odd=g.kind==='vdp';

            const fitPoints=odd
                ?oddPoints(g.files)
                :raw;

            const fit=odd
                ?originFit(fitPoints)
                :Hall.fit(fitPoints,false,0.95);

            const tr=transport(fit,sheet);

            const software=softwareStatistics(g.files);

            const calculated={
                rs:{
                    value:sheet?.value,
                    u:sheet?.u,
                    ci:sheet?.ci
                },
                hall:{
                    value:fit?.slope,
                    u:fit?.se,
                    ci:fit?.ci
                },
                density:{
                    value:tr?.n,
                    u:tr?.un,
                    ci:tr?.densityCI
                },
                mobility:{
                    value:tr?.mu,
                    u:tr?.umu,
                    ci:null
                }
            };

            return {
                ...g,
                raw,odd,fitPoints,fit,sheet,tr,
                calculated,software,
                carrierType:tr?.type||null,
                provisional:g.kind==='sweep'&&
                    raw.some(p=>Math.abs(p.b)>20)
            };
        }

        function seriesResults(files,roomTemperature=false){
            return groups(files,roomTemperature)
                .map(analyzeSeries);
        }

        function evolutionAvailable(series){
            const valid=series.filter(g=>
                Object.values(g.calculated||{}).some(p=>
                    Number.isFinite(p.value)
                )
            );

            const times=new Set(
                valid.map(g=>g.time).filter(Number.isFinite)
            );

            const temperatures=new Set(
                valid
                    .filter(g=>!g.temperatureCorrected)
                    .map(g=>g.temperature)
                    .filter(v=>Number.isFinite(v)&&v>0)
            );

            return {
                time:times.size>=2,
                temperature:temperatures.size>=2,
                available:times.size>=2||temperatures.size>=2
            };
        }


        function evolutionData(series,options={}){
            const {
                x='time',
                y='rs',
                xscale='linear',
                yscale='linear',
                source='calculated',
                uncertainty='standard'
            }=options;

            const usable=series.filter(g=>!g.provisional);

            const cohorts=new Map();

            // Do not mix different physical samples,
            // measurement methods or currents.
            for(const g of usable){
                const key=JSON.stringify([
                    [...(g.stageIds||[])].sort(),
                    g.kind,
                    g.current,
                    x==='time'||x==='date'
                        ?g.temperature:null
                ]);

                if(!cohorts.has(key))
                    cohorts.set(key,[]);

                cohorts.get(key).push(g);
            }

            const traces=[];
            const warnings=new Set();

            if(series.some(g=>g.provisional))
                warnings.add(
                    'Provisional sweep results are excluded.'
                );

            const sources=source==='both'
                ?['calculated','software']
                :[source];

            const scale=y==='rs'?1000:1;

            for(const [key,items] of cohorts){
                const times=items
                    .map(g=>g.time)
                    .filter(Number.isFinite);

                const t0=times.length
                    ?Math.min(...times):null;

                for(const src of sources){
                    const points=[];

                    for(const g of items){
                        const a=g[src]?.[
                            y==='hallabs'?'hall':
                            y==='hall3dabs'?'hall3d':y
                        ];

                        if(!Number.isFinite(a?.value))
                            continue;

                        if(src==='calculated'&&
                            g.carrierType==='Unresolved'&&
                            ['density','mobility','density3d'].includes(y)){
                            warnings.add(
                                'Unresolved carrier parameters excluded.'
                            );
                            continue;
                        }

                        let xv=null;

                        if(x==='time'&&
                            Number.isFinite(g.time)&&
                            Number.isFinite(t0)){
                            xv=(g.time-t0)/3600000;
                        }

                        if(x==='date'&&Number.isFinite(g.time))
                            xv=g.time;

                        if((x==='temperature'||x==='inverse')&&
                            !g.temperatureCorrected&&
                            Number.isFinite(g.temperature)&&
                            g.temperature>0){
                            xv=x==='inverse'
                                ?1000/g.temperature
                                :g.temperature;
                        }

                        if(!Number.isFinite(xv))continue;

                        let value=a.value;

                        if(y==='hallabs'||y==='hall3dabs')
                            value=Math.abs(value);

                        const yv=value/scale;

                        if(xscale==='log'&&xv<=0){
                            warnings.add(
                                'Non-positive X values omitted on log axis.'
                            );
                            continue;
                        }

                        if(yscale==='log'&&yv<=0){
                            warnings.add(
                                'Non-positive Y values omitted on log axis.'
                            );
                            continue;
                        }

                        let lo=null,hi=null;

                        if(uncertainty==='standard'&&
                            Number.isFinite(a.u)&&a.u>=0){
                            lo=a.u/scale;
                            hi=a.u/scale;
                        }

                        if(uncertainty==='confidence'&&
                            Array.isArray(a.ci)&&
                            a.ci.length===2&&
                            a.ci.every(Number.isFinite)){

                            let bounds=[...a.ci];

                            if(y==='hallabs'||y==='hall3dabs'){
                                const crosses=
                                    bounds[0]<=0&&bounds[1]>=0;

                                const abs=bounds.map(Math.abs);

                                bounds=[
                                    crosses?0:Math.min(...abs),
                                    Math.max(...abs)
                                ];
                            }

                            lo=(value-bounds[0])/scale;
                            hi=(bounds[1]-value)/scale;

                            if(lo<0||hi<0)
                                lo=hi=null;
                        }

                        if(yscale==='log'&&
                            Number.isFinite(lo)&&
                            yv-lo<=0){
                            lo=hi=null;

                            warnings.add(
                                'Error intervals crossing zero '+
                                'cannot be displayed on a log axis.'
                            );
                        }

                        if(uncertainty!=='none'&&
                            (!Number.isFinite(lo)||
                             !Number.isFinite(hi))){
                            warnings.add(
                                'Some uncertainties are unavailable.'
                            );
                        }

                        points.push({
                            x:xv,
                            y:yv,
                            lo,hi,
                            time:g.time,
                            temperature:g.temperature,
                            temperatureCorrected:
                                g.temperatureCorrected,
                            current:g.current,
                            directory:g.directory,
                            entryId:g.entryId,
                            stageIds:g.stageIds,
                            files:g.files?.length||0
                        });
                    }

                    points.sort((a,b)=>a.x-b.x);

                    if(!points.length)continue;

                    traces.push({
                        key,
                        source:src,
                        points,
                        current:items[0].current,
                        stageIds:items[0].stageIds||[],
                        temperature:
                            x==='time'||x==='date'
                                ?items[0].temperature:null
                    });
                }
            }

            const distinct=new Set(
                traces.flatMap(t=>t.points.map(p=>p.x))
            );

            return {
                traces,
                warnings:[...warnings],
                distinct:distinct.size,
                available:distinct.size>=2
            };
        }

        function evolutionOptions(series){
            const result=[];

            for(const x of [
                'time','date','temperature','inverse'
            ]){
                for(const y of [
                    'rs','hall','hallabs','density','mobility',
                    'conductance','resistivity','density3d',
                    'conductivity','hall3d','hall3dabs'
                ]){
                    for(const source of [
                        'calculated','software'
                    ]){
                        const d=evolutionData(series,{
                            x,y,source,
                            uncertainty:'none'
                        });

                        if(d.available)
                            result.push({x,y,source});
                    }
                }
            }

            return result;
        }

        function measurementTabs(files){
            const result={
                vdp:[],sweep:[],iv:[],cv:[],unknown:[]
            };

            for(const d of files){
                const key=d.kind;

                if(Object.hasOwn(result,key))
                    result[key].push(d);
                else
                    result.unknown.push(d);
            }

            return result;
        }

        return {
            t95,statistics,originFit,
            groups,oddPoints,transport,
            softwareStatistics,comparison,measurementTabs,
            rawDirectory,measurementTimestamp,seriesTime,
            seriesResults,evolutionAvailable,
            analyzeSeries,evolutionData,evolutionOptions
        };
    })();



    function hallGraphQuantity(key,is3d){
        const pairs=[
            ['rs','resistivity'],
            ['density','density3d'],
            ['conductance','conductivity'],
            ['hall','hall3d'],
            ['hallabs','hall3dabs']
        ];

        for(const [sheet,bulk] of pairs){
            if(key===sheet||key===bulk)
                return is3d?bulk:sheet;
        }

        return key;
    }


    function hallDisplayScale(key){
        return {
            density3d:1e20,
            resistivity:1e-6
        }[key]||1;
    }

    function hallScaleTraces(traces,scale){
        return traces.map(trace=>{
            const result={
                ...trace,
                y:trace.y.map(v=>
                    Number.isFinite(v)?v/scale:v
                )
            };

            if(trace.error_y){
                result.error_y={...trace.error_y};

                for(const key of ['array','arrayminus']){
                    if(Array.isArray(trace.error_y[key]))
                        result.error_y[key]=
                            trace.error_y[key].map(v=>
                                Number.isFinite(v)?v/scale:v
                            );
                }
            }

            return result;
        });
    }

    function createEvolutionBuilder(host,node,plotLibrary){
        const H=HallSummary;

        let series=[];
        let is3d=false;
        let thicknessNm=null;
        let configurations=[];
        let nextId=1;
        let generation=0;

        const xLabels={
            time:'Elapsed time (h)',
            date:'Measurement date',
            temperature:'Temperature (K)',
            inverse:'1000/T (K⁻¹)'
        };

        const yLabels={
            rs:'Sheet resistance (kΩ/□)',
            hall:'Hall coefficient (Ω/T)',
            hallabs:'|Hall coefficient| (Ω/T)',
            density:'Carrier concentration (cm⁻²)',
            mobility:'Mobility (cm²/Vs)',
            conductance:'Sheet conductance (S/□)',
            resistivity:'Resistivity (10⁻⁶ Ω cm)',
            density3d:'Carrier concentration (10²⁰ cm⁻³)',
            conductivity:'Conductivity (S/cm)',
            hall3d:'Hall coefficient (m³/C)',
            hall3dabs:'|Hall coefficient| (m³/C)'
        };

        const sourceLabels={
            calculated:'Recalculated',
            software:'File average',
            both:'Both'
        };

        const uncertaintyLabels={
            standard:'Standard uncertainty (1σ)',
            confidence:'95% confidence interval',
            none:'No error bars'
        };

        const colors=[
            '#2869a6','#b94c43','#38865b',
            '#8663ad','#b98631','#368a91'
        ];

        function button(label,callback){
            const b=node('button',label);
            b.type='button';
            b.onclick=callback;
            return b;
        }

        function select(host,label,options,value,change){
            const wrap=node('label');

            wrap.style.cssText=
                'display:flex;flex-direction:column;'+
                'gap:4px;min-width:0;font-size:12px;';

            wrap.append(node('span',label));

            const control=node('select');

            control.style.cssText=
                'width:100%;min-width:0;';

            for(const [key,title] of Object.entries(options)){
                const o=node('option',title);
                o.value=key;
                control.append(o);
            }

            control.value=value;
            control.onchange=()=>change(control.value);

            wrap.append(control);
            host.append(wrap);

            return control;
        }

        function purge(container){
            if(!root.Plotly)return;

            for(const target of
                container.querySelectorAll('.dossier-plot')){
                if(target._fullLayout)
                    root.Plotly.purge(target);
            }
        }

        function dateText(v){
            return Number.isFinite(v)
                ?new Date(v).toISOString()
                    .slice(0,16).replace('T',' ')
                :'Unknown';
        }

        function render(){
            const token=++generation;

            purge(host);
            host.replaceChildren();

            const activeYLabels=Object.fromEntries(
                Object.entries(yLabels).filter(
                    ([key])=>hallGraphQuantity(key,is3d)===key
                )
            );

            const available=H.evolutionOptions(series)
                .filter(option=>
                    Object.hasOwn(activeYLabels,option.y)
                );

            host.hidden=!available.length;

            if(!available.length)return;

            host.style.cssText=
                'margin-top:24px;padding-top:16px;'+
                'border-top:1px solid rgba(120,100,150,.25);';

            const header=node('div');

            header.style.cssText=
                'display:flex;justify-content:space-between;'+
                'align-items:center;gap:12px;flex-wrap:wrap;';

            header.append(node('h3','Transport evolution'));

            header.append(button('+ Create graph',()=>{
                const first=available[0];

                configurations.push({
                    id:nextId++,
                    x:first.x,
                    y:first.y,
                    source:first.source,
                    xscale:'linear',
                    yscale:'linear',
                    uncertainty:'standard',
                    connect:false
                });

                render();
            }));

            host.append(header);

            const dimensionInfo=node('p',
                is3d
                    ?'3D transport · Conducting thickness: '+
                        Number(thicknessNm.toPrecision(6))+
                        ' nm. Only series assigned to this '+
                        'thickness contribute to 3D quantities.'
                    :'2D transport / sheet quantities'
            );

            dimensionInfo.style.cssText=
                'font-size:12px;font-weight:600;';

            host.append(dimensionInfo);

            host.append(node('p',
                series.length+
                ' independent measurement series. '+
                'Each point represents one complete series.'
            ));

            const grid=node('div');

            grid.style.cssText=
                'display:grid;'+
                'grid-template-columns:'+
                'repeat(auto-fit,minmax(min(100%,420px),1fr));'+
                'gap:16px;align-items:start;';

            // Never use more than two graph columns.
            const rows=[];

            for(let i=0;i<configurations.length;i+=2){
                const row=node('div');

                row.style.cssText=
                    'display:grid;'+
                    'grid-template-columns:'+
                    'repeat(auto-fit,minmax(min(100%,420px),1fr));'+
                    'gap:16px;margin-top:16px;';

                host.append(row);
                rows.push(row);
            }

            configurations.forEach((cfg,index)=>{
                const card=node('div');

                card.style.cssText=
                    'border:1px solid rgba(120,100,150,.25);'+
                    'border-radius:8px;padding:12px;'+
                    'min-width:0;';

                rows[Math.floor(index/2)].append(card);

                const heading=node('div');

                heading.style.cssText=
                    'display:flex;justify-content:space-between;'+
                    'align-items:center;gap:8px;';

                heading.append(node('strong',
                    'Graph '+cfg.id
                ));

                heading.append(button('Remove',()=>{
                    configurations=configurations.filter(
                        g=>g.id!==cfg.id
                    );

                    render();
                }));

                card.append(heading);

                const controls=node('div');

                controls.style.cssText=
                    'display:grid;'+
                    'grid-template-columns:repeat(2,minmax(0,1fr));'+
                    'gap:10px;margin:12px 0;';

                card.append(controls);

                const target=node('div',null,'dossier-plot');

                target.style.cssText=
                    'width:100%;min-width:0;';

                const status=node('div');

                status.style.cssText=
                    'font-size:11px;opacity:.85;'+
                    'overflow-wrap:anywhere;';

                card.append(target,status);

                let revision=0;

                async function drawGraph(){
                    const rev=++revision;

                    status.replaceChildren();

                    const data=H.evolutionData(series,cfg);

                    if(!data.available){
                        purge(card);
                        target.replaceChildren();

                        status.append(node('p',
                            'Fewer than two distinct valid X values '+
                            'for this selection.'
                        ));

                        for(const warning of data.warnings)
                            status.append(node('p',warning));

                        return;
                    }

                    const traces=[];

                    data.traces.forEach((group,i)=>{
                        const color=colors[i%colors.length];

                        const name=[
                            sourceLabels[group.source],
                            group.current+' µA',
                            Number.isFinite(group.temperature)
                                ?group.temperature+' K':null,
                            'Group '+(i+1)
                        ].filter(Boolean).join(' · ');

                        // Missing uncertainty is not zero.
                        // Draw separate traces for points with
                        // and without known error intervals.
                        const known=group.points.filter(p=>
                            Number.isFinite(p.lo)&&
                            Number.isFinite(p.hi)
                        );

                        const unknown=group.points.filter(p=>
                            !Number.isFinite(p.lo)||
                            !Number.isFinite(p.hi)
                        );

                        const traceFor=(points,withErrors,legend)=>{
                            const trace={
                                type:'scatter',
                                mode:'markers',
                                name,
                                legendgroup:'group-'+i,
                                showlegend:legend,
                                x:points.map(p=>
                                    cfg.x==='date'
                                    ?new Date(p.x).toISOString()
                                        .slice(0,19)
                                    :p.x
                                ),
                                y:points.map(p=>p.y),
                                marker:{
                                    color,size:8,
                                    symbol:
                                        group.source==='software'
                                        ?'diamond-open':'circle'
                                },
                                customdata:points.map(p=>[
                                    dateText(p.time),
                                    Number.isFinite(p.temperature)
                                        ?p.temperature+' K'
                                        :'Unknown',
                                    p.temperatureCorrected
                                        ?'Assumed temperature'
                                        :'Recorded temperature',
                                    p.current,
                                    p.directory||'(root)',
                                    p.entryId||'',
                                    p.files,
                                    p.lo,
                                    p.hi
                                ]),
                                hovertemplate:
                                    '%{x}<br>'+
                                    '%{y:.6g}<br>'+
                                    'Date: %{customdata[0]}<br>'+
                                    'T: %{customdata[1]}<br>'+
                                    '%{customdata[2]}<br>'+
                                    'I: %{customdata[3]} µA<br>'+
                                    'Folder: %{customdata[4]}<br>'+
                                    'Entry: %{customdata[5]}<br>'+
                                    'Files: %{customdata[6]}'+
                                    '<extra>%{fullData.name}</extra>'
                            };

                            if(withErrors){
                                trace.error_y={
                                    type:'data',
                                    symmetric:false,
                                    array:points.map(p=>p.hi),
                                    arrayminus:points.map(p=>p.lo),
                                    visible:true,
                                    color,
                                    thickness:1.2,
                                    width:4
                                };
                            }

                            return trace;
                        };

                        if(known.length)
                            traces.push(
                                traceFor(known,true,true)
                            );

                        if(unknown.length)
                            traces.push(
                                traceFor(
                                    unknown,false,!known.length
                                )
                            );

                        if(cfg.connect&&group.points.length>1){
                            traces.push({
                                type:'scatter',
                                mode:'lines',
                                name,
                                legendgroup:'group-'+i,
                                showlegend:false,
                                hoverinfo:'skip',
                                x:group.points.map(p=>
                                    cfg.x==='date'
                                    ?new Date(p.x).toISOString()
                                        .slice(0,19)
                                    :p.x
                                ),
                                y:group.points.map(p=>p.y),
                                line:{
                                    color,width:1.3,
                                    dash:group.source==='software'
                                        ?'dot':'solid'
                                }
                            });
                        }
                    });

                    const lib=await plotLibrary();

                    if(token!==generation||
                        rev!==revision||
                        !target.isConnected)return;

                    const layout={
                        title:{
                            text:yLabels[cfg.y]+' vs. '+
                                xLabels[cfg.x],
                            font:{size:14}
                        },
                        autosize:true,
                        height:365,
                        margin:{l:70,r:20,t:50,b:100},
                        xaxis:{
                            title:xLabels[cfg.x],
                            type:cfg.x==='date'
                                ?'date':cfg.xscale,
                            automargin:true
                        },
                        yaxis:{
                            title:yLabels[cfg.y],
                            type:cfg.yscale,
                            automargin:true
                        },
                        legend:{
                            orientation:'h',
                            y:-0.28,
                            font:{size:10}
                        },
                        hovermode:'closest'
                    };

                    const config={
                        responsive:true,
                        displaylogo:false,
                        toImageButtonOptions:{
                            format:'svg',
                            filename:'transport_graph_'+cfg.id
                        }
                    };

                    const displayTraces=hallScaleTraces(
                        traces,hallDisplayScale(cfg.y)
                    );

                    if(target._fullLayout&&lib.react)
                        await lib.react(
                            target,displayTraces,layout,config
                        );
                    else
                        await lib.newPlot(
                            target,displayTraces,layout,config
                        );

                    if(rev!==revision)return;

                    for(const warning of data.warnings)
                        status.append(node('p',warning));

                    if(cfg.x==='time')
                        status.append(node('p',
                            'Elapsed time starts at the first '+
                            'measurement in each compatible group.'
                        ));
                }

                function redraw(){
                    drawGraph().catch(error=>
                        status.append(node('p',
                            'Graph error: '+error.message
                        ))
                    );
                }

                function change(key,value){
                    cfg[key]=value;
                    redraw();
                }

                select(
                    controls,'X-axis',xLabels,cfg.x,
                    value=>{
                        cfg.x=value;

                        if(value==='date')
                            cfg.xscale='linear';

                        xscale.value=cfg.xscale;
                        xscale.disabled=value==='date';

                        redraw();
                    }
                );

                select(
                    controls,'Y-axis',activeYLabels,cfg.y,
                    value=>change('y',value)
                );

                const scaleLabels={
                    linear:'Linear',
                    log:'Logarithmic'
                };

                const xscale=select(
                    controls,'X scale',scaleLabels,
                    cfg.xscale,
                    value=>change('xscale',value)
                );

                xscale.disabled=cfg.x==='date';

                select(
                    controls,'Y scale',scaleLabels,
                    cfg.yscale,
                    value=>change('yscale',value)
                );

                select(
                    controls,'Data source',sourceLabels,
                    cfg.source,
                    value=>change('source',value)
                );

                select(
                    controls,'Error bars',uncertaintyLabels,
                    cfg.uncertainty,
                    value=>change('uncertainty',value)
                );

                const label=node('label');
                const checkbox=node('input');

                checkbox.type='checkbox';
                checkbox.checked=cfg.connect;

                checkbox.onchange=()=>
                    change('connect',checkbox.checked);

                label.append(
                    checkbox,
                    node('span',' Connect compatible points')
                );

                controls.append(label);

                redraw();
            });
        }

        return function update(next,dNm=null){
            series=next;

            thicknessNm=
                Number.isFinite(dNm)&&dNm>0
                    ?dNm:null;

            is3d=thicknessNm!==null;

            configurations=configurations.map(cfg=>({
                ...cfg,
                y:hallGraphQuantity(cfg.y,is3d)
            }));

            render();
        };
    }


    function hallThicknessParameters(parameters,dNm=null,uNm=null){
        const result={...parameters};

        const validThickness=
            Number.isFinite(dNm)&&dNm>0;

        const validThicknessUncertainty=
            Number.isFinite(uNm)&&uNm>=0;

        function convert(key,transform,derivative,thicknessPower=0){
            const a=parameters?.[key];

            if(!Number.isFinite(a?.value))
                return null;

            const value=transform(a.value);

            if(!Number.isFinite(value))
                return null;

            const measurementU=
                Number.isFinite(a.u)&&a.u>=0
                    ?Math.abs(derivative(a.value))*a.u
                    :null;

            const thicknessU=
                thicknessPower!==0&&
                validThickness&&
                validThicknessUncertainty
                    ?Math.abs(
                        thicknessPower*value*uNm/dNm
                    )
                    :null;

            const u=measurementU===null
                ?null
                :Math.hypot(
                    measurementU,thicknessU??0
                );

            let ci=null;

            // Intervals are conditional on fixed thickness.
            // Never silently convert a standard uncertainty
            // of thickness into an exact confidence interval.
            if(Array.isArray(a.ci)&&a.ci.length===2){
                const bounds=a.ci.map(transform);

                if(bounds.every(v=>!Number.isNaN(v)))
                    ci=[
                        Math.min(...bounds),
                        Math.max(...bounds)
                    ];
            }

            return {
                value,u,ci,
                measurementU,
                thicknessU,
                thicknessNm:validThickness?dNm:null
            };
        }

        if(parameters?.rs?.value>0){
            result.conductance=convert(
                'rs',v=>1/v,
                v=>-1/(v*v)
            );

            if(parameters.rs.ci?.[0]<=0&&
                result.conductance)
                result.conductance.ci=null;
        }

        if(!validThickness)
            return result;

        const dCm=dNm*1e-7;
        const dM=dNm*1e-9;

        if(parameters?.rs?.value>0){
            result.resistivity=convert(
                'rs',v=>v*dCm,
                ()=>dCm,1
            );

            result.conductivity=convert(
                'rs',v=>1/(v*dCm),
                v=>-1/(v*v*dCm),-1
            );

            if(parameters.rs.ci?.[0]<=0&&
                result.conductivity)
                result.conductivity.ci=null;
        }

        if(parameters?.density?.value>0){
            result.density3d=convert(
                'density',v=>v/dCm,
                ()=>1/dCm,-1
            );
        }

        result.hall3d=convert(
            'hall',v=>v*dM,
            ()=>dM,1
        );

        return result;
    }

    function hallThicknessOptions(layers){
        const options=[];
        const seen=new Set();

        let complete=layers.length>0;
        let total=0;

        for(const [index,layer] of layers.entries()){
            // NOMAD archive geometry.height is stored
            // in SI units (metres).
            const height=
                layer.entry?.data?.geometry?.height;

            const nm=Number.isFinite(height)
                ?height*1e9:null;

            if(!Number.isFinite(nm)||nm<=0){
                complete=false;
                continue;
            }

            const name=layer.name||
                layer.entry?.data?.name||
                'Layer '+(index+1);

            options.push({
                key:'layer:'+index,
                name,nm,
                label:
                    name+' · '+
                    Number(nm.toPrecision(6))+
                    ' nm (nominal)'
            });

            const id=layer.entry?.entry_id;

            if(id&&seen.has(id))
                complete=false;

            if(id)seen.add(id);

            total+=nm;
        }

        if(complete&&options.length>1){
            options.push({
                key:'total',
                name:'Total film stack',
                nm:total,
                label:'Total film stack · '+
                    Number(total.toPrecision(6))+
                    ' nm (nominal)'
            });
        }

        return options;
    }

    async function renderHall(card,files,node,plotLibrary,thicknessContext={}){
        const H=HallSummary;

        const fmt=v=>Number.isFinite(v)
            ?(
                v!==0&&
                (Math.abs(v)>=1e5||Math.abs(v)<1e-3)
                    ?v.toExponential(4)
                    :Number(v.toPrecision(5)).toString()
            )
            :v===Infinity?'Unbounded':'Not available';

        function estimate(v,u){
            if(!Number.isFinite(v))return 'Not available';

            if(!Number.isFinite(u))
                return fmt(v)+' ± n/a';

            if(u===0)return fmt(v)+' ± 0';

            const digits=Math.floor(Math.log10(Math.abs(u)))-1;
            const step=Math.pow(10,digits);

            const vv=Math.round(v/step)*step;
            const uu=Math.round(u/step)*step;

            const exponent=Math.floor(Math.log10(Math.abs(v)||1));

            if(exponent>=5||exponent<=-3){
                const scale=Math.pow(10,exponent);
                const decimals=Math.max(
                    0,Math.min(12,exponent-digits)
                );

                return '('+
                    (vv/scale).toFixed(decimals)+' ± '+
                    (uu/scale).toFixed(decimals)+
                    ') × 10^'+exponent;
            }

            const decimals=Math.max(0,Math.min(12,-digits));

            return vv.toFixed(decimals)+' ± '+
                uu.toFixed(decimals);
        }

        const ci=a=>Array.isArray(a)
            ?a.map(fmt).join(' … '):'Not available';

        function table(host,headers,rows){
            const wrap=node('div',null,'layer-table-wrap');
            const t=node('table',null,'layer-table');
            const head=node('thead');
            const hr=node('tr');
            const body=node('tbody');

            headers.forEach(h=>hr.append(node('th',h)));
            head.append(hr);

            for(const values of rows){
                const r=node('tr');
                values.forEach(v=>
                    r.append(node('td',String(v??'—')))
                );
                body.append(r);
            }

            t.append(head,body);
            wrap.append(t);
            host.append(wrap);
        }

        function details(host,title){
            const d=node('details');
            d.style.marginTop='8px';
            d.append(node('summary',title));
            host.append(d);
            return d;
        }

        function metric(host,label,value,unit){
            const item=node('div');

            item.style.cssText=
                'padding:13px 15px;'+
                'border-bottom:1px solid rgba(120,100,150,.16)';

            const title=node('div',label);
            title.style.cssText=
                'font-size:12px;opacity:.8;margin-bottom:5px';

            const val=node('div',value);
            val.style.cssText=
                'font-size:21px;font-weight:700;'+
                'line-height:1.35;overflow-wrap:anywhere';

            const u=node('div',unit);
            u.style.cssText='font-size:12px;opacity:.8';

            item.append(title,val,u);
            host.append(item);
        }

        async function plot(host,traces,x,y,title,height=390){
            const target=node('div',null,'dossier-plot');

            target.style.cssText=
                'width:100%;min-width:0;';

            host.append(target);

            const lib=await plotLibrary();

            if(!target.isConnected)return;

            await lib.newPlot(target,traces,{
                title:{text:title,font:{size:16}},
                xaxis:{
                    title:x,
                    automargin:true,
                    zeroline:true,
                    zerolinecolor:'#999'
                },
                yaxis:{
                    title:y,
                    automargin:true,
                    zeroline:true,
                    zerolinecolor:'#999'
                },
                autosize:true,height,
                margin:{l:70,r:20,t:45,b:95},
                legend:{
                    orientation:'h',
                    x:0.5,xanchor:'center',
                    y:-0.24,yanchor:'top',
                    font:{size:11}
                },
                hovermode:'closest'
            },{
                responsive:true,
                displaylogo:false
            });

            const sweepTrace=traces.find(
                t=>t.name==='Sweep data'
            );

            if(sweepTrace&&sweepFilters.has(sweepTrace.meta)){
                const f=sweepFilters.get(sweepTrace.meta);
                const selected=new Set();

                const button=node('button','Exclude selected points');
                button.disabled=true;
                const extra=node('details');
                extra.append(node('summary','Advanced point exclusion'));
                extra.append(button);
                host.append(extra);

                function select(event){
                    selected.clear();

                    for(const p of event?.points||[]){
                        if(p.data.name==='Sweep data'&&
                            Number.isInteger(p.customdata))
                            selected.add(p.customdata);
                    }

                    button.disabled=!selected.size;
                    button.textContent=
                        'Exclude selected points ('+
                        selected.size+')';
                }

                target.on('plotly_click',select);
                target.on('plotly_selected',select);
                target.on('plotly_deselect',()=>select(null));

                button.onclick=()=>{
                    for(const line of selected)
                        f.excluded.add(line);

                    redrawSweep();
                };
            }

            return target;
        }

        if(!files.length){
            card.append(node('p','No Hall DAT files found.'));
            return;
        }

        const available=files.filter(d=>!d.error);
        const sweepFilters=new Map();

        function sweepKey(d){
            return JSON.stringify([
                d.uploadId,d.entryId,d.name
            ]);
        }

        function filteredFiles(){
            return available.map(d=>{
                const f=sweepFilters.get(sweepKey(d));
                if(!f)return d;
                return {...d,points:d.points.filter(p=>
                    p.b>=f.min&&p.b<=f.max&&
                    !f.excluded.has(p.line)
                )};
            });
        }

        function redrawSweep(){
            for(const f of sweepFilters.values())
                f.refresh();

            return draw().catch(e=>
                output.append(node('p',e.message))
            );
        }

        for(const d of available.filter(
            d=>d.kind==='sweep'
        )){
            const key=sweepKey(d);
            const f={
                min:-Infinity,
                max:Infinity,
                excluded:new Set()
            };
            sweepFilters.set(key,f);

            const panel=details(card,
                'Fit interval: '+d.name
            );

            const controls=node('div');
            controls.style.cssText=
                'display:flex;flex-wrap:wrap;'+
                'gap:10px;margin:12px 0';

            const low=node('input');
            const high=node('input');

            for(const input of [low,high]){
                input.type='number';
                input.step='any';
                input.style.width='110px';
            }

            low.placeholder='No minimum';
            high.placeholder='No maximum';

            const l=node('label','B min (T): ');
            const h=node('label','B max (T): ');
            l.append(low);
            h.append(high);

            const apply=node('button','Apply fit range');
            const reset=node('button','Reset all exclusions');

            const status=node('p');
            const rows=details(panel,'Inspect measurement points');
            const list=node('div');
            rows.append(list);

            panel.open=true;
            f.panel=panel;
            panel.insertBefore(controls,rows);
            panel.insertBefore(status,rows);
            controls.append(l,h,apply,reset);

            f.refresh=()=>{
                const valid=p=>
                    p.b>=f.min&&p.b<=f.max&&
                    !f.excluded.has(p.line);

                const n=d.points.filter(valid).length;
                status.textContent=
                    n+' / '+d.points.length+
                    ' points included in analysis';

                list.replaceChildren();
                list.style.cssText=
                    'max-height:350px;overflow:auto';

                for(const p of d.points){
                    const row=node('label');
                    row.style.cssText=
                        'display:flex;gap:12px;padding:4px';

                    const check=node('input');
                    check.type='checkbox';
                    check.checked=valid(p);
                    check.disabled=
                        p.b<f.min||p.b>f.max;

                    check.onchange=()=>{
                        if(check.checked)
                            f.excluded.delete(p.line);
                        else
                            f.excluded.add(p.line);
                        redrawSweep();
                    };

                    row.append(check,node('span',
                        'Line '+p.line+
                        ' | B = '+fmt(p.b)+' T'+
                        ' | R = '+fmt(p.y)+' Ω'+
                        (valid(p)?'':' | Excluded')
                    ));

                    list.append(row);
                }
            };

            apply.onclick=()=>{
                const a=low.value===''?
                    -Infinity:Number(low.value);
                const b=high.value===''?
                    Infinity:Number(high.value);

                if(low.validity.badInput||
                    high.validity.badInput||
                    a>=b||Number.isNaN(a)||Number.isNaN(b)){
                    status.textContent='Invalid field range';
                    return;
                }

                f.min=a;
                f.max=b;
                redrawSweep();
            };

            reset.onclick=()=>{
                f.min=-Infinity;
                f.max=Infinity;
                f.excluded.clear();
                low.value='';
                high.value='';
                redrawSweep();
            };

            f.refresh();
        }

        card.append(node('h4','Hall transport'));


        // Never assume a temperature globally.
        const rt={checked:false};


        const nominalOptions=hallThicknessOptions(
            thicknessContext.layers||[]
        );

        const thicknessSettings=details(
            card,'Transport dimensionality / conducting thickness'
        );

        thicknessSettings.open=true;

        const thicknessMode=node('select');

        thicknessMode.setAttribute(
            'aria-label','Conducting thickness'
        );

        const addThicknessOption=(value,label)=>{
            const o=node('option',label);
            o.value=value;
            thicknessMode.append(o);
        };

        addThicknessOption('2d','2D transport / 2DEG');

        for(const option of nominalOptions)
            addThicknessOption(option.key,option.label);

        addThicknessOption(
            'custom','Custom conducting thickness'
        );

        const modeLabel=node('label','Transport model: ');
        modeLabel.append(thicknessMode);
        thicknessSettings.append(modeLabel);

        thicknessMode.value='2d';

        const thicknessRow=node('div');

        thicknessRow.style.cssText=
            'display:flex;flex-wrap:wrap;'+
            'gap:12px;margin:12px 0;';

        const thicknessInput=node('input');
        thicknessInput.type='number';
        thicknessInput.min='0';
        thicknessInput.step='any';
        thicknessInput.placeholder='Thickness in nm';
        thicknessInput.setAttribute(
            'aria-label','Effective thickness (nm)'
        );

        const uncertaintyInput=node('input');
        uncertaintyInput.type='number';
        uncertaintyInput.min='0';
        uncertaintyInput.step='any';
        uncertaintyInput.placeholder='Unknown';
        uncertaintyInput.setAttribute(
            'aria-label','Thickness standard uncertainty (nm)'
        );

        const dLabel=node('label','Thickness (nm): ');
        dLabel.append(thicknessInput);

        const uLabel=node(
            'label','Standard uncertainty (nm): '
        );
        uLabel.append(uncertaintyInput);

        thicknessRow.append(dLabel,uLabel);

        thicknessSettings.append(thicknessRow);

        const thicknessMessage=node('p');

        thicknessSettings.append(thicknessMessage);

        const thicknessApply=node('button','Apply thickness');
        thicknessApply.type='button';

        thicknessSettings.append(thicknessApply);

        thicknessSettings.append(node('p',
            'Nominal thickness is only a suggestion. '+
            'Select the electrically active thickness. '+
            'The original sheet quantities are preserved. '+
            'Thickness uncertainty is shared by all '+
            'temperature points; confidence intervals '+
            'are conditional on the selected thickness.'
        ));

        if(thicknessContext.error){
            thicknessSettings.append(node('p',
                'Nominal layers unavailable: '+
                thicknessContext.error+
                '. Custom thickness remains available.'
            ));
        }

        let appliedThickness=null;
        let appliedThicknessU=null;

        function syncThicknessControls(){
            const mode=thicknessMode.value;

            thicknessRow.hidden=mode==='2d';

            dLabel.hidden=mode==='2d';
            uLabel.hidden=mode==='2d';

            thicknessInput.disabled=mode!=='custom';

            const nominal=nominalOptions.find(
                o=>o.key===mode
            );

            if(nominal){
                thicknessInput.value=String(nominal.nm);
            }else if(mode==='2d'){
                thicknessInput.value='';
            }

            thicknessApply.disabled=false;
        }

        function applyThickness(){
            const mode=thicknessMode.value;

            if(mode==='2d'){
                appliedThickness=null;
                appliedThicknessU=null;

                thicknessMessage.textContent=
                    '2D transport: no conducting thickness assumed.';

                return true;
            }

            const nominal=nominalOptions.find(
                o=>o.key===mode
            );

            const d=nominal
                ?nominal.nm:Number(thicknessInput.value);

            const u=uncertaintyInput.value.trim()===''
                ?null:Number(uncertaintyInput.value);

            if(!Number.isFinite(d)||d<=0){
                thicknessMessage.textContent=
                    'Enter a finite thickness greater than zero.';
                return false;
            }

            if(u!==null&&
                (!Number.isFinite(u)||u<0||u>=d)){
                thicknessMessage.textContent=
                    'Thickness uncertainty must be non-negative '+
                    'and smaller than the thickness.';
                return false;
            }

            appliedThickness=d;
            appliedThicknessU=u;

            thicknessMessage.textContent=
                'Applied conducting thickness: '+
                fmt(d)+' nm'+
                (u===null
                    ?' (thickness uncertainty not specified)'
                    :' ± '+fmt(u)+' nm')+
                '. Applies only to the current physical sample.';

            return true;
        }

        thicknessMode.onchange=()=>{
            uncertaintyInput.value='';
            syncThicknessControls();
        };

        syncThicknessControls();
        applyThickness();

        thicknessApply.onclick=()=>{
            if(applyThickness()){
                draw().catch(error=>
                    thicknessMessage.textContent=
                        'Analysis error: '+error.message
                );
            }
        };

        const temperatureInfo=node('div');
        card.append(temperatureInfo);

        const temperatureGroups=new Map();

        for(const d of available){
            const key=Number.isFinite(d.temperature)
                ?d.temperature:null;

            if(!temperatureGroups.has(key))
                temperatureGroups.set(key,[]);

            temperatureGroups.get(key).push(d);
        }

        const temperatures=[...temperatureGroups.keys()]
            .sort((a,b)=>(a??Infinity)-(b??Infinity));

        temperatureInfo.append(node('h4',
            'Temperature overview'
        ));

        table(
            temperatureInfo,
            [
                'Temperature',
                'Files',
                'Analyzable files',
                'Hall points',
                'Temperature source'
            ],
            temperatures.map(temp=>{
                const ds=temperatureGroups.get(temp);

                return [
                    temp===null?'Unknown':temp+' K',
                    ds.length,
                    ds.filter(d=>d.points.length>0).length,
                    ds.reduce((n,d)=>n+d.points.length,0),
                    [...new Set(ds.map(d=>
                        d.temperatureSource||'Unknown'
                    ))].join(', ')
                ];
            })
        );

        const seriesControls=node('div');
        seriesControls.style.cssText=
            'margin:12px 0;';

        const output=node('div');

        const evolutionHost=node('div');

        card.append(
            seriesControls,output,evolutionHost
        );

        const updateEvolution=createEvolutionBuilder(
            evolutionHost,node,plotLibrary
        );

        let selectedSeries=null;
        let generation=0;

        async function draw(){
            const token=++generation;

            if(root.Plotly){
                for(const target of output.querySelectorAll('.dossier-plot')){
                    if(target._fullLayout)root.Plotly.purge(target);
                }
            }

            for(const f of sweepFilters.values())
                card.insertBefore(f.panel,output);

            output.replaceChildren();

            const groups=H.seriesResults(
                filteredFiles(),false
            ).sort((a,b)=>
                (a.temperature??Infinity)-
                (b.temperature??Infinity)
            ).map(group=>{
                const stages=group.stageIds||[];

                const applies=
                    stages.length===1&&
                    stages[0]===thicknessContext.sampleId;

                const d=applies?appliedThickness:null;
                const u=applies?appliedThicknessU:null;

                return {
                    ...group,
                    thicknessNm:d,
                    thicknessUNm:u,
                    calculated:hallThicknessParameters(
                        group.calculated||{},d,u
                    ),
                    software:hallThicknessParameters(
                        group.software||{},d,u
                    )
                };
            });

            if(!groups.length){
                output.append(node('p',
                    'No analyzable Hall measurement series found. '+
                    'Check the temperature overview and raw file warnings.'
                ));
                updateEvolution([]);
                return;
            }

            updateEvolution(
                groups,appliedThickness
            );

            function seriesKey(group){
                return JSON.stringify([
                    group.entryId,
                    group.directory,
                    group.stageIds,
                    group.current,
                    group.temperature,
                    group.files.map(d=>d.name)
                ]);
            }

            seriesControls.replaceChildren();

            if(!groups.some(g=>
                seriesKey(g)===selectedSeries)){
                selectedSeries=groups.length
                    ?seriesKey(groups[0]):null;
            }

            if(groups.length>1){
                const label=node('label',
                    'Measurement series: '
                );

                const select=node('select');

                select.style.cssText=
                    'max-width:100%;margin-left:8px;';

                for(const group of groups){
                    const date=Number.isFinite(group.time)
                        ?new Date(group.time)
                            .toISOString()
                            .slice(0,16)
                            .replace('T',' ')
                        :'Unknown date';

                    const option=node('option',
                        date+' · '+
                        fmt(group.temperature)+' K · '+
                        fmt(group.current)+' µA · '+
                        group.files.length+' files · '+
                        (group.directory||group.entryId||'')
                    );

                    option.value=seriesKey(group);
                    select.append(option);
                }

                select.value=selectedSeries;

                select.onchange=()=>{
                    selectedSeries=select.value;
                    draw().catch(error=>
                        output.append(node('p',error.message))
                    );
                };

                label.append(select);
                seriesControls.append(label);
            }

            for(const group of groups){
                if(token!==generation)return;

                if(seriesKey(group)!==selectedSeries)
                    continue;

                const section=node('section');
                section.style.marginTop='12px';

                output.append(section);

                const g=group.files;

                const raw=group.raw;

                if(group.kind==='sweep'){
                    const f=sweepFilters.get(sweepKey(g[0]));
                    if(f)section.append(f.panel);
                }

                const meta=node('p',
                    fmt(group.temperature)+' K · '+
                    fmt(group.current)+' µA · '+
                    g.length+' file(s) · '+
                    raw.length+' raw Hall points'
                );

                meta.style.cssText=
                    'font-size:12px;opacity:.8;margin:5px 0 12px';

                section.append(meta);

                const derivedKeys=[
                    ['conductance',
                        'Sheet conductance','S/□'],
                    ['resistivity',
                        'Resistivity','Ω cm'],
                    ['density3d',
                        'Volume carrier density','cm⁻³'],
                    ['conductivity',
                        'Conductivity','S/cm'],
                    ['hall3d',
                        '3D Hall coefficient','m³/C']
                ];

                const derivedRows=[];

                for(const [key,label,unit] of derivedKeys){
                    const a=group.calculated?.[key];
                    const b=group.software?.[key];

                    if(key==='density3d'&&
                        group.carrierType==='Unresolved'){
                        // Do not display an unresolved
                        // calculated carrier density as certain.
                        if(!Number.isFinite(b?.value))
                            continue;
                    }

                    if(!Number.isFinite(a?.value)&&
                        !Number.isFinite(b?.value))
                        continue;

                    const unresolved=
                        key==='density3d'&&
                        group.carrierType==='Unresolved';

                    derivedRows.push([
                        label+' ('+unit+')',
                        unresolved
                            ?'Unresolved'
                            :estimate(a?.value,a?.u),
                        estimate(b?.value,b?.u),
                        unresolved
                            ?'Unresolved'
                            :ci(a?.ci),
                        ci(b?.ci)
                    ]);
                }

                if(derivedRows.length){
                    const derivedBox=details(
                        section,
                        'Additional transport parameters'
                    );

                    derivedBox.open=false;

                    if(Number.isFinite(group.thicknessNm)){
                        derivedBox.append(node('p',
                            'Effective conducting thickness: '+
                            fmt(group.thicknessNm)+' nm'
                        ));
                    }

                    table(derivedBox,[
                        'Parameter',
                        'Calculated',
                        'Measurement software',
                        'Calculated 95% CI',
                        'Software 95% CI'
                    ],derivedRows);
                }



                const timeLabel=v=>
                    Number.isFinite(v)
                    ?new Date(v).toISOString()
                        .slice(0,16).replace('T',' ')
                    :'Unknown';

                const provenance=node('p',
                    'Measurement interval: '+
                    timeLabel(group.start)+' — '+
                    timeLabel(group.end)+
                    ' · Instrument-local time'+
                    ' · Raw folder: '+
                    (group.directory||'(root)')+
                    ' · Timestamps: '+
                    group.known+'/'+group.total
                );

                provenance.style.cssText=
                    'font-size:11px;opacity:.75;'+
                    'overflow-wrap:anywhere;';

                section.append(provenance);

                if(group.temperatureCorrected)
                    section.append(node('p',
                        'Temperature assumed: 296 K '+
                        '(not a measured temperature).'
                    ));
                else
                    section.append(node('p',
                        'Temperature source: '+
                        [...new Set(group.files.map(d=>
                            d.temperatureSource||'PT100 header'
                        ))].join(', ')
                    ));

                const layout=node('div');
                layout.style.cssText=
                    'display:flex;flex-wrap:wrap;'+
                    'align-items:stretch;gap:16px';

                const graph=node('div');
                graph.style.cssText=
                    'flex:2.5 1 420px;min-width:0';

                const results=node('div');
                results.style.cssText=
                    'flex:1 1 235px;min-width:0;'+
                    'border:1px solid rgba(120,100,150,.22);'+
                    'border-radius:8px;overflow:hidden';

                layout.append(graph,results);
                section.append(layout);


                const {
                    sheet,fit,fitPoints,odd,tr
                }=group;


                const bulk=
                    Number.isFinite(group.thicknessNm)&&
                    group.thicknessNm>0;

                const calc=group.calculated||{};

                const scaledEstimate=(a,scale=1)=>
                    estimate(
                        Number.isFinite(a?.value)
                            ?a.value/scale:null,
                        Number.isFinite(a?.u)
                            ?a.u/scale:null
                    );

                if(bulk){
                    metric(results,'Resistivity',
                        scaledEstimate(calc.resistivity,1e-6),
                        '10⁻⁶ Ω cm');

                    metric(results,'Hall coefficient (3D)',
                        scaledEstimate(calc.hall3d,1e-8),
                        '10⁻⁸ m³/C');

                    metric(results,'Carrier concentration',
                        tr?.type==='Unresolved'
                            ?'Unresolved'
                            :scaledEstimate(calc.density3d,1e20),
                        '10²⁰ cm⁻³');

                }else{
                    metric(results,'Sheet resistance',
                        estimate(
                            sheet?sheet.value/1000:null,
                            Number.isFinite(sheet?.u)
                                ?sheet.u/1000:null
                        ),'kΩ/□');

                    metric(results,'Hall coefficient (2D)',
                        estimate(fit?.slope,fit?.se),'Ω/T');

                    metric(results,'Carrier concentration',
                        tr?.type==='Unresolved'
                            ?'Unresolved'
                            :estimate(tr?.n,tr?.un),'cm⁻²');
                }

                metric(results,'Mobility',
                    estimate(tr?.mu,tr?.umu),'cm²/(V s)');

                metric(results,'Carrier type',
                    tr?.type||'Not available',
                    'Based on Hall sign convention');

                const foot=node('p',
                    '± standard uncertainty (1σ). '+
                    'Fit confidence level: 95%.'
                );

                foot.style.cssText=
                    'font-size:11px;padding:8px 15px;opacity:.8';

                results.append(foot);

                const traces=[];

                if(odd){
                    // All independent positive-field pairs.
                    // Negative points are display-only mirrors.
                    const display=fitPoints.flatMap(p=>[
                        {...p},
                        {...p,b:-p.b,y:-p.y}
                    ]).sort((a,b)=>a.b-b.b);

                    traces.push({
                        x:display.map(p=>p.b),
                        y:display.map(p=>p.y),
                        text:display.map(p=>p.file.split('/').pop()),
                        mode:'markers',
                        name:'Antisymmetrized data',
                        marker:{color:'#2869a6',size:7},
                        error_y:{
                            type:'data',
                            array:display.map(p=>p.u),
                            visible:display.every(p=>
                                Number.isFinite(p.u)
                            ),
                            color:'#2869a6',
                            thickness:1
                        }
                    });

                    // Raw points remain visible for offset diagnostics.
                    traces.push({
                        x:raw.map(p=>p.b),
                        y:raw.map(p=>p.y),
                        text:raw.map(p=>p.file.split('/').pop()),
                        mode:'markers',
                        name:'Original Hall data',
                        marker:{
                            color:'#777',
                            size:6,
                            symbol:'circle-open'
                        }
                    });
                }else{
                    traces.push({
                        x:raw.map(p=>p.b),
                        y:raw.map(p=>p.y),
                        mode:'markers',
                        name:'Sweep data',
                        meta:sweepKey(group.files[0]),
                        customdata:raw.map(p=>{
                            const matches=group.files[0].points
                                .filter(q=>q.b===p.b&&q.y===p.y);

                            const exact=matches.find(
                                q=>q.line===p.line
                            );

                            return exact?exact.line:
                                matches.length===1?
                                    matches[0].line:null;
                        }),
                        marker:{color:'#2869a6',size:5}
                    });
                }

                if(fit){
                    const bmax=Math.max(
                        ...raw.map(p=>Math.abs(p.b))
                    );

                    const xmin=odd?-bmax:Math.min(...fitPoints.map(p=>p.b));
                    const xmax=odd?bmax:Math.max(...fitPoints.map(p=>p.b));

                    const x=odd?[xmin,xmax]:
                        Array.from({length:101},(_,i)=>
                            xmin+(xmax-xmin)*i/100
                        );

                    const n=fitPoints.length;
                    const bm=fitPoints.reduce((a,p)=>a+p.b,0)/n;
                    const sxx=fitPoints.reduce(
                        (a,p)=>a+(p.b-bm)**2,0
                    );

                    const half=(fit.ci[1]-fit.ci[0])/2;

                    const ciWidth=b=>half*Math.sqrt(
                        sxx/n+(b-bm)**2
                    );
                    const intercept=odd?0:fit.intercept;

                    traces.push({
                        x,
                        y:x.map(b=>intercept+fit.slope*b),
                        mode:'lines',
                        name:'Linear fit',
                        line:{color:'#2869a6',width:2.5}
                    });

                    for(let i=0;i<2;i++){
                        traces.push({
                            x,
                            y:x.map(b=>odd
                            ?intercept+fit.ci[i]*b
                            :intercept+fit.slope*b+
                                (i===0?-1:1)*ciWidth(b)
                        ),
                            mode:'lines',
                            name:odd?'95% slope limits':
                                '95% confidence limits',
                            legendgroup:'slope-limits',
                            showlegend:i===0,
                            line:{
                                color:'#b94c43',
                                dash:'dash',
                                width:1.5
                            }
                        });
                    }
                }

                const hallPlotTraces=bulk
                    ?hallScaleTraces(
                        traces,
                        1e-6/(group.thicknessNm*1e-7)
                    )
                    :traces;

                await plot(
                    graph,hallPlotTraces,
                    'Magnetic field (T)',
                    bulk
                        ?'Hall resistivity (10⁻⁶ Ω cm)'
                        :'Hall resistance (Ω)',
                    bulk?'Hall resistivity':'Hall resistance'
                );

                if(bulk)
                    graph.append(node('p',
                        'Hall resistance converted using '+
                        fmt(group.thicknessNm)+' nm. '+
                        'Fit limits and point errors are '+
                        'conditional on this thickness.'
                    ));

                if(token!==generation)return;

                if(!fit){
                    section.append(node('p',
                        'Insufficient independent field pairs '+
                        'for statistical Hall analysis.'
                    ));
                }

                if(tr?.type==='Unresolved'){
                    section.append(node('p',
                        'The 95% slope interval crosses zero. '+
                        'Carrier type and density are not resolved.'
                    ));
                }

                if(group.kind==='sweep'&&
                    raw.some(p=>Math.abs(p.b)>20)){
                    section.append(node('p',
                        'Warning: unusually large sweep field. '+
                        'The displayed fit is provisional; '+
                        'inspect the original measurement.'
                    ));
                }

                const stats=details(section,'Fit statistics and residuals');

                if(fit){
                    table(stats,['Parameter','Value'],[
                        ['Model',odd?
                            'Antisymmetrized origin fit':
                            'Linear fit with free intercept'],
                        ['Independent fit points',fit.n],
                        ['Degrees of freedom',fit.df],
                        ['Slope (Ω/T)',fmt(fit.slope)],
                        ['Slope standard error',fmt(fit.se)],
                        ['95% slope interval',ci(fit.ci)],
                        ['Intercept (Ω)',fmt(fit.intercept)],
                        [odd?'Uncentered R²':'R²',fmt(fit.r2)],
                        ['RMSE (Ω)',fmt(fit.rmse)],
                        ['Residual standard error',
                            fmt(fit.residualSD)],
                        ['Density standard uncertainty',
                            fmt(tr?.un)],
                        ['95% density interval',
                            ci(tr?.densityCI)],
                        ['Mobility standard uncertainty',
                            fmt(tr?.umu)]
                    ]);

                    stats.append(node('p',odd?
                        'Only independent positive-field pairs '+
                        'enter the fit. Mirrored points do not '+
                        'increase the degrees of freedom.':
                        'Pointwise 95% confidence interval of the fitted mean. '+
                        'Includes intercept and slope covariance. '+
                        'Assumes independent, homoscedastic residuals.'
                    ));

                    stats.append(node('p',
                        'Error bars represent propagated reported SD. '+
                        'The fit uncertainty is estimated from residuals.'
                    ));

                    const residualHost=node('div');
                    stats.append(residualHost);

                    let drawn=false;

                    stats.addEventListener('toggle',async()=>{
                        if(!stats.open||drawn)return;
                        drawn=true;

                        await plot(residualHost,[{
                            x:fitPoints.map(p=>p.b),
                            y:fit.residuals,
                            mode:'markers',
                            name:'Residuals',
                            marker:{color:'#2869a6'}
                        }],
                        'Magnetic field (T)',
                        'Residual (Ω)',
                        'Fit residuals',300);
                    });
                }

                const vdp=details(section,
                    'Van der Pauw analysis and uncertainty');

                if(sheet){
                    table(vdp,['Statistic','Value'],[
                        ['Number of measurements',sheet.n],
                        ['Mean sheet resistance (Ω/□)',
                            fmt(sheet.value)],
                        ['Standard deviation (Ω/□)',
                            fmt(sheet.sd)],
                        ['Standard error (Ω/□)',
                            fmt(sheet.u)],
                        ['95% confidence interval (Ω/□)',
                            ci(sheet.ci)]
                    ]);

                    table(vdp,[
                        'File','RA (Ω)','RB (Ω)',
                        'Form factor','Rs (Ω/□)'
                    ],g.filter(d=>d.sheet).map(d=>[
                        d.name.split('/').pop(),
                        fmt(d.ra),fmt(d.rb),
                        fmt(d.sheet.f),fmt(d.sheet.rs)
                    ]));

                    vdp.append(node('p',
                        'Sheet uncertainty is estimated from '+
                        'between-file repeatability. '+
                        'Mobility propagation assumes independent '+
                        'sheet resistance and Hall slope. '+
                        'Systematic uncertainties are not included.'
                    ));
                }


                const comparison=node('div');
                comparison.style.marginTop='18px';

                comparison.append(node('h4',
                    'Comparison of transport parameters'
                ));

                section.append(comparison);

                const labels=bulk?{
                    rs:'Resistivity (10⁻⁶ Ω cm)',
                    hall:'Hall coefficient (10⁻⁸ m³/C)',
                    density:'Carrier concentration (10²⁰ cm⁻³)',
                    mobility:'Mobility (cm²/Vs)'
                }:{
                    rs:'Sheet resistance (kΩ/□)',
                    hall:'Hall coefficient (Ω/T)',
                    density:'Carrier concentration (10¹⁴ cm⁻²)',
                    mobility:'Mobility (cm²/Vs)'
                };

                const scales=bulk?{
                    rs:1e-6,
                    hall:1e-8,
                    density:1e20,
                    mobility:1
                }:{
                    rs:1000,
                    hall:1,
                    density:1e14,
                    mobility:1
                };

                const originalRows=H.comparison(
                    fit,sheet,tr,g
                );

                const rows=originalRows.map(row=>{
                    if(!bulk||row.key==='mobility')
                        return row;

                    const map={
                        rs:'resistivity',
                        hall:'hall3d',
                        density:'density3d'
                    };

                    const factors={
                        rs:group.thicknessNm*1e-7,
                        hall:group.thicknessNm*1e-9,
                        density:1/(group.thicknessNm*1e-7)
                    };

                    const key=map[row.key];
                    const factor=factors[row.key];

                    const calculated={
                        ...group.calculated?.[key]
                    };

                    const software={
                        ...row.software,
                        ...group.software?.[key]
                    };

                    if(Number.isFinite(row.software.sd))
                        software.sd=
                            row.software.sd*Math.abs(factor);
                    else
                        software.sd=null;

                    // SEM at fixed thickness, separate from
                    // combined measurement/thickness uncertainty.
                    software.sem=
                        Number.isFinite(row.software.u)
                            ?row.software.u*Math.abs(factor)
                            :null;

                    if(row.key==='density'&&
                        tr?.type==='Unresolved'){
                        calculated.value=null;
                        calculated.u=null;
                        calculated.ci=null;
                    }

                    return {
                        ...row,
                        calculated,
                        software,
                        deviation:Number.isFinite(
                            calculated.value
                        )&&Number.isFinite(
                            software.value
                        )&&software.value!==0
                            ?100*(calculated.value-software.value)/
                                Math.abs(software.value)
                            :null
                    };
                });

                function scaled(value,scale){
                    return Number.isFinite(value)
                        ?value/scale:null;
                }

                table(comparison,[
                    'Parameter',
                    'Recalculated',
                    'File average',
                    'Deviation'
                ],rows.map(r=>{
                    const scale=scales[r.key];

                    return [
                        labels[r.key],
                        estimate(
                            scaled(r.calculated.value,scale),
                            scaled(r.calculated.u,scale)
                        ),
                        estimate(
                            scaled(r.software.value,scale),
                            scaled(r.software.u,scale)
                        ),
                        Number.isFinite(r.deviation)
                            ?(r.deviation>0?'+':'')+
                                r.deviation.toFixed(2)+' %'
                            :'—'
                    ];
                }));

                const comparisonTable=
                    comparison.querySelector('tbody');

                if(comparisonTable){
                    for(const row of comparisonTable.rows){
                        if(row.cells[1])
                            row.cells[1].style.fontWeight='700';
                    }
                }

                const explanation=node('p',
                    'Both columns report standard uncertainties (1σ). '+
                    'File averages use the standard error of the mean. '+
                    (bulk
                        ?'Thickness uncertainty is propagated separately; '+
                         'confidence intervals and SEM are conditional '+
                         'on fixed thickness.'
                        :'')
                );

                explanation.style.cssText=
                    'font-size:11px;opacity:.8';

                comparison.append(explanation);

                const softwareDetails=details(
                    comparison,
                    'Software statistics and individual results'
                );

                table(softwareDetails,[
                    'Parameter','N','Mean','SD','SEM','95% CI'
                ],rows.map(r=>{
                    const scale=scales[r.key];
                    const a=r.software;

                    return [
                        labels[r.key],
                        (a.n||0)+' / '+a.totalFiles,
                        fmt(scaled(a.value,scale)),
                        fmt(scaled(a.sd,scale)),
                        fmt(scaled(
                            bulk&&r.key!=='mobility'
                                ?a.sem:a.u,scale
                        )),
                        a.ci?ci(a.ci.map(v=>v/scale)):'—'
                    ];
                }));

                softwareDetails.append(node('p',
                    'Original instrument results (sheet quantities)'
                ));

                table(softwareDetails,[
                    'File','Rs (Ω/□)','Hall (Ω/T)',
                    'Density (cm⁻²)','Mobility (cm²/Vs)'
                ],g.map(d=>[
                    d.name.split('/').pop(),
                    estimate(d.software.rs?.value,d.software.rs?.u),
                    estimate(d.software.hall?.value,d.software.hall?.u),
                    fmt(d.software.density?.value),
                    fmt(d.software.mobility?.value)
                ]));

                softwareDetails.append(node('p',
                    'Original instrument uncertainties are retained '+
                    'but are not combined with the between-file SEM. '+
                    'Both estimates originate from related measurements. '+
                    'Their deviation is descriptive, not an independent '+
                    'statistical significance test.'
                ));

            }
        }

        const rawDetails=details(card,
            'Raw measurement files ('+files.length+')');

        for(const d of files){
            const item=details(rawDetails,
                d.name.split('/').pop());

            if(d.url){
                const link=node('a','Open original DAT file');
                link.href=d.url;
                link.target='_blank';
                link.rel='noopener';
                item.append(link);
            }

            if(d.error){
                item.append(node('p',d.error));
                continue;
            }

            table(item,['Metadata','Value'],[
                ['Measurement type',d.kind],
                ['Current (µA)',fmt(d.current)],
                ['Recorded PT100 temperature (K)',
                    fmt(d.headerTemperature??d.temperature)],
                ['Resolved temperature (K)',
                    fmt(d.temperature)],
                ['Temperature source',
                    d.temperatureSource||'PT100 header'],
                ['Hall points',d.points.length]
            ]);

            if(d.contacts.length){
                table(item,['Contact','Resistance (Ω)'],
                    d.contacts.map(c=>[c.name,fmt(c.r)]));
            }

            for(const warning of d.warnings)
                item.append(node('p',warning));

            const raw=details(item,'Original file content');
            raw.append(node('pre',d.text));
        }

        rt.onchange=()=>draw().catch(error=>
            output.append(node('p',
                'Hall analysis error: '+error.message
            ))
        );

        await draw();
    }


    async function renderElectricalTabs(
        card,files,node,plotLibrary,thicknessContext={}
    ){
        const groups=HallSummary.measurementTabs(files);

        const tabs=[
            ['vdp','Van der Pauw'],
            ['sweep','Hall sweep'],
            ['iv','2-terminal'],
            ['cv','C–V']
        ];

        if(groups.unknown.length)
            tabs.push(['unknown','Unclassified']);

        const navigation=node('div');

        navigation.style.cssText=
            'display:flex;flex-wrap:wrap;gap:4px;'+
            'border-bottom:1px solid rgba(120,100,150,.25);'+
            'margin-bottom:16px';

        navigation.setAttribute('role','tablist');

        const content=node('div');
        const buttons=new Map();
        const panels=new Map();

        card.append(navigation,content);

        let generation=0;

        async function activate(key){
            const token=++generation;

            for(const [name,button] of buttons){
                const active=name===key;

                button.setAttribute(
                    'aria-selected',String(active)
                );

                button.style.fontWeight=
                    active?'700':'400';

                button.style.borderBottom=
                    active
                    ?'3px solid #7860a5'
                    :'3px solid transparent';
            }

            for(const [name,panel] of panels)
                panel.hidden=name!==key;

            let panel=panels.get(key);

            if(!panel){
                panel=node('div');
                panel.setAttribute('role','tabpanel');
                content.append(panel);
                panels.set(key,panel);

                const selected=groups[key];

                if(!selected.length){
                    panel.append(node('p',
                        'No linked measurements available.'
                    ));
                    return;
                }

                if(key==='vdp'||key==='sweep'){
                    try{
                        await renderHall(
                            panel,selected,node,plotLibrary,
                            thicknessContext
                        );
                    }catch(error){
                        panel.append(node('p',
                            'Could not render measurements: '+
                            error.message
                        ));
                    }
                }else{
                    panel.append(node('p',
                        'Dedicated analysis is not implemented '+
                        'for this measurement type yet.'
                    ));

                    for(const d of selected){
                        const item=node('details');
                        item.append(node('summary',d.name));

                        if(d.url){
                            const a=node('a','Open raw file');
                            a.href=d.url;
                            a.target='_blank';
                            a.rel='noopener';
                            item.append(a);
                        }

                        if(d.error)
                            item.append(node('p',d.error));

                        if(d.text)
                            item.append(node('pre',d.text));

                        panel.append(item);
                    }
                }
            }

            if(token!==generation||panel.hidden)return;

            if(root.Plotly){
                for(const target of
                    panel.querySelectorAll('.dossier-plot')){
                    if(target._fullLayout)
                        root.Plotly.Plots.resize(target);
                }
            }
        }

        for(const [key,label] of tabs){
            const count=groups[key].length;

            const button=node('button',
                label+' ('+count+')'
            );

            button.type='button';
            button.setAttribute('role','tab');

            button.style.cssText=
                'padding:10px 14px;cursor:pointer;'+
                'border-radius:4px 4px 0 0;';

            button.onclick=()=>activate(key).catch(error=>
                content.append(node('p',error.message))
            );

            buttons.set(key,button);
            navigation.append(button);
        }

        const first=tabs.find(([key])=>
            groups[key].length>0
        );

        await activate(first?first[0]:'vdp');
    }

    function nativeLRSpec(e,measurement){
        const intensity=measurement?.laser_reflectance_intensity;

        if(!intensity?.value&&!intensity?.time)return null;

        function parse(ref){
            if(typeof ref!=='string'){
                throw Error('Missing native HDF5 reference');
            }

            const m=ref.match(
                /^\/uploads\/([-_A-Za-z0-9]+)\/raw\/(.+)#(\/.+)$/
            );

            if(!m){
                throw Error('Unsupported native HDF5 reference');
            }

            const [,uploadId,file,path]=m;

            if(
                uploadId!==e.upload_id||
                file.includes('\\')||
                file.split('/').includes('..')||
                path.split('/').includes('..')
            ){
                throw Error('Invalid HDF5 reference identity');
            }

            return {uploadId,file,path};
        }

        const value=parse(intensity.value);
        const time=parse(intensity.time);

        if(
            value.uploadId!==time.uploadId||
            value.file!==time.file||
            !value.path.endsWith('/value')
        ){
            throw Error('Inconsistent LR HDF5 references');
        }

        const group=value.path.slice(0,-'/value'.length);

        if(!group||time.path!==group+'/time'){
            throw Error('Inconsistent LR time axis');
        }

        return {
            uploadId:value.uploadId,
            file:value.file,
            path:group
        };
    }


    async function showAbsoluteNativeLR(endpoint,spec,target){
        async function read(name){
            const url=new URL(endpoint+'/data',root.location.origin);
            url.searchParams.set('upload_id',spec.uploadId);
            url.searchParams.set('source','raw');
            url.searchParams.set('file',spec.file);
            url.searchParams.set('path',spec.path+'/'+name);
            url.searchParams.set('format','json');

            const r=await root.fetch(url.href,{credentials:'same-origin'});
            if(!r.ok)throw Error('LR data: HTTP '+r.status);
            return r.json();
        }

        const [timestamps,values]=await Promise.all([
            read('timestamp'),read('value')
        ]);

        if(!Array.isArray(timestamps)||!Array.isArray(values)||
            !timestamps.length||timestamps.length!==values.length)
            throw Error('Invalid LR timestamp/value arrays');

        const x=timestamps.map(value=>{
            const m=String(value).trim().match(
                /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/
            );
            if(!m)throw Error('Invalid EPIC timestamp');
            return m[1]+' '+m[2]+'.'+
                (m[3]||'').padEnd(3,'0').slice(0,3);
        });

        if(!root.Plotly)throw Error('Plotly unavailable');

        target.textContent='';

        await root.Plotly.newPlot(target,[{
            type:'scattergl',
            mode:'lines',
            name:'Laser reflectometry',
            x,
            y:values.map(v=>Number.isFinite(v)?v:null),
            connectgaps:false,
            line:{color:'#244d9b',width:1.5},
            hovertemplate:'%{x|%d.%m.%Y %H:%M:%S.%L}<br>LR: %{y:.6g}<extra></extra>'
        }],{
            height:420,
            autosize:true,
            dragmode:'zoom',
            margin:{l:70,r:20,t:20,b:80},
            xaxis:{
                type:'date',
                title:'Date and time (Berlin)',
                tickformat:'%d.%m.%Y<br>%H:%M:%S'
            },
            yaxis:{title:'LR intensity',fixedrange:false}
        },{responsive:true,displaylogo:false});
    }

    function showNativeLR(base,e,inline,card,node){
        const records=inline?
            (e.data.steps||[]).flatMap(
                step=>step.in_situ_characterization
                    ?.laser_reflectance||[]
            ):[e.data];

        let count=0;
        let failed=false;

        for(const measurement of records){
            try{
                const spec=nativeLRSpec(e,measurement);

                if(!spec)continue;

                const api=new URL(base,root.location.href);

                if(
                    api.origin!==root.location.origin||
                    !/\/api\/v1\/?$/.test(api.pathname)
                ){
                    throw Error('Invalid NOMAD API base');
                }

                const endpoint=api.pathname.replace(
                    /\/api\/v1\/?$/,
                    '/h5grove'
                );

                const url=new URL(
                    'static/h5web_lr/index.html',
                    root.document.baseURI
                );

                url.searchParams.set(
                    'upload_id',spec.uploadId
                );

                url.searchParams.set('file',spec.file);
                url.searchParams.set('path',spec.path);
                url.searchParams.set('api',endpoint);

                const labels=['Laser reflectometry'];

                if(Number.isFinite(measurement.wavelength)){
                    labels.push(
                        Number(
                            (measurement.wavelength*1e9).toPrecision(8)
                        )+' nm'
                    );
                }

                if(Number.isFinite(measurement.incidence_angle)){
                    labels.push(
                        measurement.incidence_angle+'°'
                    );
                }

                card.append(node('p',labels.join(' · ')));

                const frame=node('iframe');

                frame.title=labels.join(' · ');
                frame.src=url.href;
                frame.loading='lazy';

                frame.style.width='100%';
                frame.style.height='520px';
                frame.style.border='0';

                const chart=node('div','Loading reflectometry...');
                const raw=node('details');
                raw.append(node('summary','Raw HDF5 viewer (elapsed seconds)'),frame);
                card.append(chart,raw);

                showAbsoluteNativeLR(endpoint,spec,chart).catch(error=>{
                    chart.textContent='LR plot: '+error.message;
                    raw.open=true;
                });
                count++;

            }catch(error){
                failed=true;

                card.append(node(
                    'p',
                    'Laser reflectometry unavailable: '+
                    error.message
                ));
            }
        }

        if(!count&&!failed){
            card.append(node(
                'p','No laser reflectometry data available.'
            ));
        }
    }

    async function epicRawFigures(base,e,method){
        const path=e.data.data_file;
        if(!path||!rawImageUrl(base,e,path))return [];
        const dir=path.slice(0,path.lastIndexOf('/')+1);

        async function read(file){
            const url=rawImageUrl(base,e,dir+file);
            if(!url)throw Error('Invalid raw file path');
            const r=await root.fetch(url,{credentials:'same-origin'});
            if(!r.ok)throw Error(file+': HTTP '+r.status);
            const t=await r.text();
            if(t.length>20000000)throw Error('File too large');
            return t;
        }

        function parse(text){
            const x=[],y=[];
            for(const line of text.split(/\r?\n/)){
                const m=line.match(
                    /^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}:\d{2}:\d{2}(?:\.\d+)?),\s*([^,]+)/
                );
                if(!m||!m[5].trim())continue;
                const value=Number(m[5]);
                if(!Number.isFinite(value))continue;
                x.push(m[3]+'-'+m[2]+'-'+m[1]+' '+m[4]);
                y.push(value);
            }
            return {x,y};
        }

        function figure(label,traces,unit){
            return {
                label,
                figure:{
                    data:traces,
                    layout:{
                        xaxis:{title:'Timestamp',type:'date'},
                        yaxis:{title:unit,automargin:true},
                        hovermode:'closest',
                        showlegend:true
                    }
                }
            };
        }


        const url=base.replace(/\/$/,'')+'/uploads/'+
            encodeURIComponent(e.upload_id)+'/rawdir/'+
            dir.replace(/\/$/,'').split('/').map(encodeURIComponent).join('/');

        const names=new Set();
        let cursor=null;
        for(let i=0;i<20;i++){
            const q=new URLSearchParams({page_size:'100'});
            if(cursor)q.set('page_after_value',cursor);
            const r=await root.fetch(url+'?'+q,{credentials:'same-origin'});
            if(!r.ok)throw Error('Raw directory HTTP '+r.status);
            const j=await r.json();
            const d=j.data||j;
            const dm=d.directory_metadata||d;
            if(!Array.isArray(dm.content))
                throw Error('Unsupported directory response');
            for(const f of dm.content){
                if(f.is_file!==false&&typeof f.name==='string')
                    names.add(f.name);
            }
            const pg=j.pagination||d.pagination||dm.pagination||{};
            const next=pg.next_page_after_value;
            if(!next)break;
            if(next===cursor)throw Error('Directory pagination stalled');
            cursor=next;
        }


        const cells=[],hot=[],pressures=[];

        for(const file of [...names].sort()){
            const temperature=
                /^[A-Za-z0-9_ -]+\.PID\.MV\.txt$/i.test(file);

            const pressure=
                /^[A-Za-z0-9_ -]+\.PG\.(MV|P)\.txt$/i.test(file);

            if(!temperature&&!pressure)continue;

            const name=temperature
                ?file.replace(/\.PID\.MV\.txt$/i,'')
                :file.replace(/\.txt$/i,'');

            if(temperature&&
                /^(Sub|Pyro|MC|MC_Heater|QMB)$/i.test(name))
                continue;

            const d=parse(await read(file));
            if(!d.x.length)continue;

            if(pressure){
                const y=d.y.map(v=>v>0?v:null);
                if(y.some(v=>v!==null)){
                    pressures.push({
                        x:d.x,y,name,
                        type:'scatter',
                        mode:'lines',
                        connectgaps:false
                    });
                }
                continue;
            }

            const isHotLip=/HL$/i.test(name);

            const trace={
                ...d,name,
                type:'scatter',
                mode:'lines',
                line:{
                    dash:isHotLip?'dash':'solid'
                }
            };

            (isHotLip?hot:cells).push(trace);
        }

        const result=[];

        if(cells.length||hot.length){
            result.push(figure(
                'Cell and Hot-Lip temperatures',
                [...cells,...hot],
                'Temperature (°C)'
            ));
        }

        if(pressures.length){
            const f=figure(
                'Pressure sensors',
                pressures,
                'Pressure (mbar)'
            );

            const decades=Array.from({length:14},(_,i)=>i-10);

            Object.assign(f.figure.layout.yaxis,{
                type:'log',
                range:[-10,3],
                autorange:false,
                tickmode:'array',
                tickvals:decades.map(n=>Math.pow(10,n)),
                ticktext:decades.map(n=>'10<sup>'+n+'</sup>'),
                showgrid:true,
                fixedrange:false
            });
            result.push(f);
        }

        return result;
    }

    function mount({life,id,base,host,cache}) {
        const doc=host.ownerDocument, selected=life.byId.get(id), active=new Map(), alive=()=>layout.isConnected&&host.dataset.sample===id;
        host.dataset.sample=id;
        host.replaceChildren();
        const node=(tag,text,cls)=>{const e=doc.createElement(tag);if(text!=null)e.textContent=text;if(cls)e.className=cls;return e;};
        const heading=node('h2',nameOf(selected));host.append(heading);
        const status=node('p','Discovering linked measurements…');status.setAttribute('role','status');host.append(status);
        const layout=node('div',null,'dossier-layout'), menu=node('aside',null,'dossier-menu'), content=node('div',null,'dossier-content');
        layout.append(menu,content);host.append(layout);
        const scope=node('select');for (const [v,t] of [['all','Full sample history'],['current','Current sample only'],['substrate','Original substrate only']]){const o=node('option',t);o.value=v;scope.append(o);}
        scope.setAttribute('aria-label','Data scope');menu.append(scope);
        let catalog={stages:lineage(life,id),links:[],issues:[]}, loading=true;
        const panelData=(key,load)=>cache?cache.panel(key,load):load();
        const datasetData=(key,load)=>cache?cache.dataset(key,load):load();
        const urlFor=e=>root.PdiSampleLifecycle.entryUrl(base,e.upload_id,e.entry_id,root.NOMAD_GUI_VERSION);
        const linkFor=e=>{if(!e.upload_id||!e.entry_id)return node('span','Entry link unavailable');const a=node('a','Open NOMAD entry ↗');a.href=urlFor(e);a.target='_blank';a.rel='noopener';return a;};
        const scoped=()=>catalog.links.filter(x=>scope.value==='all'||(scope.value==='current'?x.stageIds.includes(id):catalog.stages.some(s=>x.stageIds.includes(s.id)&&s.scope==='Original substrate')));
        const summary=method=>['Overview','Layer structure','Process history','MBE Experiment'].includes(method);
        async function plotLibrary() {
            if(root.Plotly) return root.Plotly;
            if(!root.pdiPlotlyPromise) root.pdiPlotlyPromise=new Promise((resolve,reject)=>{
                const script=doc.createElement('script');script.src='static/plotly.min.js';script.onload=()=>root.Plotly?resolve(root.Plotly):reject(Error('Plotly unavailable'));script.onerror=()=>reject(Error('Plotly unavailable'));doc.head.append(script);
            }).catch(e=>{delete root.pdiPlotlyPromise;throw e;});
            return root.pdiPlotlyPromise;
        }
        async function showFigures(card,figures,method) {
            const mbe=['Growth','Shutters','Pyrometry','Reflectometry'].includes(method);

            if(mbe){
                for(const f of figures||[]){
                    const section=node('section');
                    section.style.marginBottom='8px';
                    section.style.minWidth='0';
                    card.append(section);

                    section.append(node('h4',f.label||'Figure'));

                    try{
                        const source=typeof f.figure==='string'
                            ?JSON.parse(f.figure):f.figure;

                        if(!Array.isArray(source?.data))
                            throw Error('Invalid Plotly figure');

                        const spec=JSON.parse(JSON.stringify(source));
                        const shutter=/shutter/i.test(f.label||'');
                        const height=shutter
                            ?Math.max(420,150+24*spec.data.length)
                            :/pressure/i.test(f.label||'')?520:340;

                        const layout={
                            ...spec.layout,
                            autosize:true,
                            height,
                            margin:{
                                ...spec.layout?.margin,
                                l:75,r:20,t:24,b:65,
                                autoexpand:true
                            }
                        };
                        delete layout.width;

                        const config={
                            ...spec.config,
                            responsive:true,
                            displayModeBar:true,
                            displaylogo:false,
                            staticPlot:false
                        };

                        const target=node('div',null,'dossier-plot');
                        target.style.width='100%';
                        target.style.height=height+'px';
                        target.style.minHeight=height+'px';
                        target.style.maxHeight='none';
                        target.style.background='white';

                        section.append(target);

                        const plotly=await plotLibrary();
                        if(!target.isConnected)return;

                        await plotly.newPlot(
                            target,spec.data,layout,config
                        );

                        if(spec.frames?.length)
                            await plotly.addFrames(target,spec.frames);

                    }catch(error){
                        section.append(node('p',
                            'Could not render figure: '+error.message
                        ));
                    }
                }
                return;
            }

            const xrd=method==='XRD';
            const rows=xrd?xrdFigureRows(figures):(figures||[]).filter(f=>Array.isArray(f.figure?.data)).map(f=>[f]);
            for(const row of rows) {
                const group=xrd?node('div',null,'dossier-xrd-row'+(row.length===2?' dossier-xrd-pair':'')):card;
                if(xrd)card.append(group);
                for(const f of row) {
                    const cell=xrd?node('div',null,'dossier-xrd-cell'):group;
                    if(xrd)group.append(cell);
                    cell.append(node('h4',f.label||'Figure'));
                    const map=xrd&&!!rsmKind(f);
                    const target=node('div',null,'dossier-plot'+(map?' dossier-map-plot':''));cell.append(target);
                    const plotly=await plotLibrary();
                    if(target.isConnected) await plotly.newPlot(target,map?compactMapTraces(f.figure.data):f.figure.data,map?compactMapLayout(f.figure.layout):xrd?xrdLayout(f.figure.layout):f.figure.layout||{}, {responsive:true,displaylogo:false,scrollZoom:false});
                }
            }
        }
        async function showAfmImage(card,e,result) {
            const file=afmPreviewFile(result);
            const files=[...new Set([result.image,result.crop_image].filter(Boolean))];
            for(const original of files) {
                const url=rawImageUrl(base,e,original);
                if(!url)continue;
                const a=node('a','Open image file: '+original+' ↗');a.href=url;a.target='_blank';a.rel='noopener';
                const line=node('p');line.append(a);card.append(line);
            }
            const flt=files.filter(f=>typeof f==='string'&&/\.flt$/i.test(f));
            for(const raw of flt) {
                const status=node('p','Loading AFM topography…');card.append(status);
                try {
                    const preview=await datasetData('flt:'+e.upload_id+':'+raw,()=>loadFltPreview(base,e,raw));
                    if(!card.isConnected)return;
                    status.textContent=preview.name+' · '+preview.resolution.join(' × ')+' pixels · '+(preview.stride>1?'Subsampled preview (step '+preview.stride+')':'Full resolution')+
                        (preview.flattening==='first-order-line'?' · First-order line flatten (preview only)':'');
                    const plot=afmPlot(preview), target=node('div',null,'dossier-plot dossier-map-plot');
                    card.append(target);
                    const plotly=await plotLibrary();
                    if(target.isConnected)await plotly.newPlot(target,plot.data,plot.layout,{responsive:true,displaylogo:false,scrollZoom:false});
                }catch(error){status.textContent='Could not display FLT: '+error.message;}
            }
            if(!file) {
                if(!flt.length&&files.length)card.append(node('p','No browser-compatible image linked. Use the original file link.'));
                return;
            }
            const url=rawImageUrl(base,e,file);
            if(!url){card.append(node('p','Invalid AFM image reference.'));return;}
            const img=node('img');img.loading='lazy';img.alt='AFM surface image';img.src=url;
            img.onerror=()=>{img.replaceWith(node('p','Could not display the linked AFM image. Check the original file link.'));};
            card.append(img);
        }
        async function renderPanel(method,panel) {
            if(method==='Overview') {
                for(const stage of catalog.stages) {
                    const p=node('div',stage.scope+' · '+nameOf(stage.entry),'dossier-dataset');
                    if(stage.entry)p.append(node('br'),linkFor(stage.entry));panel.append(p);
                }return;
            }
            if(method==='Layer structure') {
                const layers=await panelData('layers:'+id,()=>loadLayers(base,id));
                if(layers.length) panel.append(renderLayerTable(layers,node,linkFor));
                else panel.append(node('p','No layer references available.'));
                return;
            }
            if(method==='MBE Experiment') {
                const stageIds=new Set(catalog.stages.map(s=>s.id));
                const experiments=new Map();

                for(const exp of life.experiments||[]){
                    if(!exp.entry_id)continue;
                    const outputs=(exp.data?.samples||[]).map(refId);
                    if(!outputs.some(id=>stageIds.has(id)))continue;
                    experiments.set(exp.entry_id,exp);
                }

                const entries=[...experiments.values()].sort((a,b)=>
                    String(dateOf(b.data)||'').localeCompare(
                        String(dateOf(a.data)||'')
                    )
                );

                if(!entries.length){
                    panel.append(node('p','No linked MBE experiment found.'));
                    return;
                }

                panel.append(node('p',
                    'Read-only MBE documentation across the sample history.'
                ));

                const chooser=node('select');
                chooser.setAttribute('aria-label','MBE experiment');

                for(const exp of entries){
                    const option=node('option',
                        (exp.data.lab_id||nameOf(exp))+
                        ' · '+(dateOf(exp.data)||'Undated')
                    );
                    option.value=exp.entry_id;
                    chooser.append(option);
                }

                const nativeLink=node('div');
                const frame=node('iframe');
                frame.title='MBE Experiment — Read-only';
                frame.style.cssText=
                    'width:100%;height:80vh;min-height:600px;border:0;';

                function showExperiment(){
                    const exp=experiments.get(chooser.value);
                    if(!exp)return;
                    nativeLink.replaceChildren(linkFor(exp));
                    frame.src='eln?'+new URLSearchParams({
                        experiment:exp.entry_id
                    }).toString();
                }

                chooser.onchange=showExperiment;

                panel.append(chooser,nativeLink,frame);
                showExperiment();
                return;
            }

            if(method==='Process history') {
                panel.append(node('p','Full verified process history (independent of measurement scope).'));
                const rows=await panelData('history:'+id,()=>history(base,life,id));
                for(const e of rows){const p=node('div',e.label+' · '+nameOf(e)+' · '+(dateOf(e.data)||'Undated'),'dossier-dataset');p.append(node('br'),linkFor(e));panel.append(p);}
                if(!rows.length) panel.append(node('p','No verified processing steps found.'));
                return;
            }
            const links=scoped().filter(x=>x.method===method);

            if(method==='Hall'){
                const card=node('article',null,'dossier-dataset');
                panel.append(card);

                card.append(node('h3',
                    'Electrical characterization'
                ));

                const files=[];
                const errors=[];
                const byEntry=new Map();

                // Preserve all explicit physical stage references.
                for(const item of links){
                    if(!byEntry.has(item.id))
                        byEntry.set(item.id,[]);

                    byEntry.get(item.id).push(item);
                }

                const sources=node('details');

                sources.append(node('summary',
                    'Linked NOMAD measurement entries'
                ));

                for(const [entryId,entryLinks] of byEntry){
                    if(!panel.isConnected)return;

                    try{
                        const fields={
                            m_def:'*',
                            name:'*',
                            lab_id:'*',
                            datetime:'*',
                            tags:'*',
                            results:{name:'*'}
                        };

                        const [e]=await datasetData(
                            entryId+':hall',
                            ()=>archives(base,[entryId],fields)
                        );

                        if(!e)
                            throw Error('Entry inaccessible');

                        const source=node('div');
                        source.append(
                            node('span',nameOf(e)+' · '),
                            linkFor(e)
                        );

                        sources.append(source);

                        const loaded=await datasetData(
                            'hall-raw:'+e.entry_id,
                            ()=>HallFiles.load(base,e)
                        );

                        const stageIds=[...new Set(
                            entryLinks
                                .map(item=>item.stage)
                                .filter(Boolean)
                        )].sort();

                        for(const d of loaded){
                            files.push({
                                ...d,
                                entryId:e.entry_id,
                                uploadId:e.upload_id,
                                sourceEntry:nameOf(e),
                                stageIds
                            });
                        }

                        if(!loaded.length)
                            errors.push(
                                nameOf(e)+': no DAT files found'
                            );

                    }catch(error){
                        errors.push(entryId+': '+error.message);
                    }
                }

                if(!panel.isConnected)return;

                if(errors.length){
                    const warnings=node('details');
                    warnings.append(node('summary',
                        'Data loading warnings ('+
                        errors.length+')'
                    ));

                    for(const error of errors)
                        warnings.append(node('p',error));

                    card.append(warnings);
                }

                const thicknessContext={
                    sampleId:id,
                    layers:[],
                    error:null
                };

                try{
                    thicknessContext.layers=await panelData(
                        'layers:'+id,
                        ()=>loadLayers(base,id)
                    );
                }catch(error){
                    thicknessContext.error=error.message;
                }

                if(!panel.isConnected)return;

                await renderElectricalTabs(
                    card,files,node,plotLibrary,
                    thicknessContext
                );

                card.append(sources);
                return;
            }

            for(const item of links) {
                if(!panel.isConnected)return;
                const card=node('article',null,'dossier-dataset');panel.append(card);
                card.append(node('p',item.scope+(item.stageIds.length?' · '+item.stageIds.map(a=>nameOf(life.byId.get(a))).join(', '):''),'dossier-scope'));
                try {
                    if(method==='RHEED'&&item.rheedResults){
                        for(const v of item.rheedVideos||[]){
                            const start=RheedTimeline.absolute(v.start_time),
                                end=RheedTimeline.absolute(v.end_time);
                            card.append(node('h3',v.name),
                                node('p',RheedTimeline.localLabel(start)+' – '+RheedTimeline.localLabel(end)),
                                node('p','Duration: '+((end-start)/1000).toFixed(3)+' s · '+v.number_of_frames+' frames'));
                            const url=RheedTimeline.externalVideoUrl(v.video_link);
                            if(url){
                                const a=node('a','Open external video ↗');a.href=url;
                                a.target='_blank';a.rel='noopener noreferrer';card.append(a);
                            }else card.append(node('p','External video link pending. No video stored in NOMAD.'));
                        }
                        if(item.rheedVideoOnly)continue;
                        const [e]=await datasetData(
                            item.id+':rheed',
                            ()=>archives(base,[item.id],{
                                m_def:'*',name:'*',lab_id:'*',
                                results:'*'
                            })
                        );

                        if(!e)throw Error('Entry inaccessible');
                        card.append(node('h3',nameOf(e)),linkFor(e));

                        const rows=(e.data.results||[])
                            .filter(r=>rheedStage(
                                life,catalog.stages,r
                            )?.id===item.stage)
                            .sort((a,b)=>String(a.datetime||'')
                                .localeCompare(String(b.datetime||'')));

                        const grid=node('div');
                        Object.assign(grid.style,{
                            display:'grid',
                            gridTemplateColumns:
                                'repeat(auto-fit,minmax(min(100%,360px),1fr))',
                            gap:'12px'
                        });
                        card.append(grid);

                        const plotly=await plotLibrary();

                        for(const r of rows){
                            if(!panel.isConnected)return;

                            const cell=node('div',null,'dossier-dataset');
                            cell.style.minWidth='0';
                            cell.style.overflowWrap='anywhere';
                            grid.append(cell);

                            const file=r.images||'';
                            cell.append(node('h4',
                                file.split('/').pop()||r.name||'RHEED'
                            ));
                            cell.append(node('p',r.datetime||'Undated'));

                            cell.style.overflow='hidden';
                            cell.style.boxSizing='border-box';

                            for(const f of r.figures||[]){
                                if(!Array.isArray(f.figure?.data))continue;

                                const target=node('div');
                                Object.assign(target.style,{
                                    width:'100%',
                                    maxWidth:'100%',
                                    minWidth:'0',
                                    overflow:'hidden'
                                });
                                cell.append(target);

                                try {
                                    const original=/(?:^|[_-])original\.tiff?$/i
                                        .test(file.split('/').pop()) &&
                                        !/andre\.col/i.test(file);

                                    const traces=f.figure.data.map(t=>{
                                        if(original && Array.isArray(t.z?.[0])){
                                            const z=t.z.map(row=>row.map(pixel=>{
                                                if(!Array.isArray(pixel))
                                                    return pixel;
                                                return 0.2126*pixel[0]+
                                                    0.7152*pixel[1]+
                                                    0.0722*pixel[2];
                                            }));

                                            return {
                                                type:'heatmap',
                                                z,
                                                colorscale:[[0,'#000000'],[1,'#ffffff']],
                                                autocolorscale:false,
                                                reversescale:false,
                                                showscale:false,
                                                zsmooth:false
                                            };
                                        }

                                        if(t.type==='image' &&
                                           Array.isArray(t.z?.[0]) &&
                                           !Array.isArray(t.z[0][0])){
                                            return {
                                                ...t,
                                                type:'heatmap',
                                                showscale:false,
                                                zsmooth:false
                                            };
                                        }

                                        if(t.type==='heatmap')
                                            return {...t,showscale:false};

                                        return t;
                                    });

                                    const z=traces.find(t=>t.z)?.z;
                                    const ny=z?.length||1;
                                    const nx=z?.[0]?.length||1;

                                    const width=()=>Math.max(100,
                                        Math.floor(target.clientWidth||
                                            cell.clientWidth-24));

                                    const height=w=>Math.max(120,
                                        Math.min(420,(w-12)*ny/nx+12));

                                    let w=width();

                                    const layout={
                                        autosize:false,
                                        width:w,
                                        height:height(w),
                                        margin:{l:6,r:6,t:6,b:6},
                                        showlegend:false,
                                        xaxis:{
                                            visible:false,
                                            constrain:'domain'
                                        },
                                        yaxis:{
                                            visible:false,
                                            autorange:'reversed',
                                            scaleanchor:'x',
                                            scaleratio:1,
                                            constrain:'domain'
                                        }
                                    };

                                    await plotly.newPlot(
                                        target,traces,layout,
                                        {responsive:false,displaylogo:false}
                                    );



                                    if(typeof ResizeObserver!=='undefined'){
                                        const observer=new ResizeObserver(()=>{
                                            if(!target.isConnected){
                                                observer.disconnect();
                                                return;
                                            }
                                            const next=width();
                                            if(Math.abs(w-next)<2)return;
                                            w=next;
                                            plotly.relayout(target,{
                                                width:w,height:height(w)
                                            }).catch(()=>{});
                                        });
                                        observer.observe(cell);
                                    }
                                }catch(error){
                                    target.remove();
                                    cell.append(node('p',
                                        'Preview unavailable: '+error.message));
                                }
                            }

                            const url=rawImageUrl(base,e,file);
                            if(url){
                                const a=node('a','Original image');
                                a.href=url;
                                a.target='_blank';
                                a.rel='noopener';
                                cell.append(a);
                            }

                            const meta=node('details');
                            meta.append(node('summary','Metadata'));
                            meta.append(node('pre',JSON.stringify({
                                sample:r.sample,
                                substrate_holder:r.substrate_holder,
                                measurement_settings:r.measurement_settings,
                                notes:r.notes
                            },null,2)));
                            cell.append(meta);
                        }

                        if(!rows.length)
                            card.append(node('p','No matching results.'));
                        continue;
                    }
                    const fields={m_def:'*',name:'*',lab_id:'*',datetime:'*',figures:'*',data_file:'*'};
                    if(method==='Growth'&&!item.manual){
                        fields.hdf5_file='*';
                        fields.steps='*';
                        fields.shutters={
                            name:'*',
                            shutter_status:{
                                time:'*',
                                value:'*'
                            }
                        };
                    }
                    if(method==='Hall')fields.results={name:'*'};
                    if(method==='AFM')fields.results={image:'*',crop_image:'*',roughness:'*',scale:'*',surface_features:'*'};
                    if(method==='Reflectometry'){
                        const lrFields={
                            name:'*',
                            wavelength:'*',
                            incidence_angle:'*',
                            laser_reflectance_intensity:{
                                value:'*',
                                time:'*'
                            }
                        };

                        if(item.inline){
                            fields.steps={
                                in_situ_characterization:{
                                    laser_reflectance:lrFields
                                }
                            };
                        }else{
                            Object.assign(fields,lrFields);
                        }
                    }

                    const [e]=await datasetData(
                        item.id+':'+(
                            method==='Growth'?'growth-hdf5':
                            method==='Reflectometry'?'reflectometry':
                            method==='AFM'?'afm':
                            method==='Hall'?'hall':'figures'
                        ),
                        ()=>archives(base,[item.id],fields)
                    );
                    if(!e)throw Error('Entry inaccessible');
                    card.append(node('h3',nameOf(e)),linkFor(e));
                    if(method==='AFM')for(const r of e.data.results||[]) {
                        const file=r.image||r.crop_image;
                        if(file)await showAfmImage(card,e,r);
                        const parts=[];if(r.roughness!=null)parts.push('RMS roughness: '+r.roughness+' pm');if(r.scale!=null)parts.push('Scale: '+r.scale+' nm');if(r.surface_features)parts.push(r.surface_features);
                        if(parts.length)card.append(node('p',parts.join(' · ')));
                    }
                    let figures=e.data.figures||[];
                    if(method==='Shutters')figures=figures.filter(f=>/shutter/i.test(f.label||''));
                    if(method==='Pyrometry')figures=figures.filter(f=>/temperat/i.test(f.label||''));
                    if(method==='Reflectometry'&&item.inline)figures=figures.filter(f=>/reflect|laser/i.test(f.label||''));
                    let growthCatalogReady=false;

                    if(method==='Growth'&&!item.manual){
                        try{
                            let growthLayers=[];

                            try{
                                growthLayers=await panelData(
                                    'layers:'+id,
                                    ()=>loadLayers(base,id)
                                );
                            }catch(error){
                                console.warn(
                                    'Growth layer context unavailable',
                                    error
                                );
                            }

                            const catalog=await root.PdiHdf5Channels.show(
                                base,e,card,datasetData,plotLibrary,
                                {layers:growthLayers}
                            );

                            growthCatalogReady=Boolean(catalog?.ready);

                            figures=root.PdiHdf5Channels.remainingFigures(
                                figures,e,catalog
                            );
                        }catch(error){
                            card.append(node('p',
                                'HDF5 channels unavailable: '+error.message
                            ));
                        }
                    }
                    if(method==='Growth'&&growthCatalogReady){
                        const footer=card.querySelector(
                            '.pdi-growth-extra-controls'
                        );

                        const legacyGas=(e.data.figures||[]).filter(f=>
                            /^gas flows?$/i.test(
                                String(f.label||'').trim()
                            )
                        );

                        if(footer&&legacyGas.length){
                            figures=figures.filter(f=>
                                !legacyGas.includes(f)
                            );

                            const options=node('details');
                            options.append(node(
                                'summary','Cell flux / Gas flows'
                            ));

                            const box=node('input');
                            box.type='checkbox';
                            box.checked=false;

                            const label=node('label');
                            label.append(box,node(
                                'span','Show archived plot'
                            ));
                            options.append(label);
                            footer.append(options);

                            const panel=node(
                                'section',null,'dossier-dataset'
                            );
                            panel.style.display='none';
                            card.append(panel);

                            let built=false;

                            box.onchange=async()=>{
                                panel.style.display=box.checked
                                    ?'':'none';

                                if(!box.checked)return;

                                try{
                                    if(!built){
                                        built=true;
                                        await showFigures(
                                            panel,legacyGas,'Growth'
                                        );
                                    }else{
                                        const plotly=await plotLibrary();

                                        for(const gd of panel.querySelectorAll(
                                            '.js-plotly-plot'
                                        )){
                                            await plotly.Plots.resize(gd);
                                        }
                                    }
                                }catch(error){
                                    built=false;
                                    panel.replaceChildren(node(
                                        'p',error.message
                                    ));
                                }
                            };
                        }
                    }

                    const useH5Web=
                        method==='Reflectometry'&&!figures.length;

                    if(useH5Web){
                        showNativeLR(
                            base,e,item.inline,card,node
                        );
                    }else{
                        await showFigures(card,figures,method);
                    }

                    if(!growthCatalogReady&&!useH5Web&&!figures.length&&!(method==='AFM'&&(e.data.results||[]).some(r=>r.image||r.crop_image)))card.append(node('p','No ready-to-display figure in this archive. Open the original NOMAD entry for raw/HDF5 or plugin-specific data.'));
                    if(method==='Growth'){
                        try{
                            await addRheedGrowthTimeline(card,item,life,catalog,scoped(),base,
                                archives,datasetData,plotLibrary,node);
                        }catch(error){
                            card.append(node('p','RHEED timeline: '+error.message));
                        }
                    }
                }catch(e){card.append(node('p','Could not load data: '+e.message));}
            }
        }
        function open(method) {
            openDossierPanel(active,content,node,method,renderPanel);
        }
        function renderMenu() {
            for(const b of [...menu.querySelectorAll('button')])b.remove();
            const data=scoped();
            for(const method of METHODS){
                const count=data.filter(x=>x.method===method).length, b=node('button',method+(summary(method)?'':' · '+(loading?'…':count)));
                b.disabled=!summary(method)&&(loading||!count);
                b.title=!summary(method)&&!count?(loading?'Checking references':'No confirmed dataset in this scope; check discovery status'):method;
                b.onclick=()=>open(method);menu.append(b);
            }
        }
        scope.onchange=()=>{for(const method of active.keys())if(!summary(method))closeDossierPanel(active,method);renderMenu();};
        renderMenu();open('Overview');
        panelData('discover:'+id,()=>discover(base,life,id)).then(data=>{if(!alive())return;catalog=data;loading=false;status.textContent=data.issues.length?data.issues.join(' · '):'Linked data discovered. Select one or more methods.';renderMenu();}).catch(e=>{if(alive()){loading=false;status.textContent=e.message;renderMenu();}});
    }
    return {nativeLRSpec,Hall,HallFiles,HallSummary,hallDisplayScale,hallScaleTraces,hallGraphQuantity,hallThicknessParameters,hallThicknessOptions,growthGroups,layerSummary,loadLayers,renderLayerTable,openDossierPanel,closeDossierPanel,positionOf,reflectometryLink,lineage,relation,matchMeasurement,experimentLinks,uniqueLinks,methodOf,pages,discover,history,createCatalog,xrdFigureRows,xrdLayout,rsmKind,compactMapLayout,compactMapTraces,rawImageUrl,afmPreviewFile,loadFltPreview,afmPlot,mount};
});
