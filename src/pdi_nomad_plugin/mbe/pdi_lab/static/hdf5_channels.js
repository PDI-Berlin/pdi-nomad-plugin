(function(root,factory){
    const api=factory(root);
    if(typeof module!=='undefined')module.exports=api;
    if(root)root.PdiHdf5Channels=api;
})(typeof window!=='undefined'?window:null,function(root){
    'use strict';

    function safeFile(file){
        return typeof file==='string' &&
            !!file &&
            !file.startsWith('/') &&
            !file.includes('\\') &&
            !file.split('/').some(s=>!s||s==='.'||s==='..');
    }

    function parseReference(ref,uploadId){
        if(typeof ref!=='string')return null;

        const m=ref.match(
            /^\/uploads\/([-_A-Za-z0-9]+)\/raw\/([^#]+)#(\/.+)$/
        );

        if(!m||m[1]!==uploadId||!safeFile(m[2]))
            return null;

        if(!safeFile(m[3].slice(1)))return null;

        return {
            uploadId:m[1],
            file:m[2],
            path:m[3]
        };
    }

    function semanticCategory(trail){
        const has=name=>trail.includes(name);

        if(has('in_situ_characterization'))
            return 'In-situ characterization';

        if(has('sample_parameters'))
            return 'Substrate temperature and power';

        if(has('environment'))
            return 'Vacuum and BEP';

        if(has('impinging_flux'))
            return 'Cell particle fluxes';

        if(has('gas_flow'))
            return 'Gas flows';

        if(has('forward_power')||has('reflected_power'))
            return 'Plasma power';

        if(has('sources')&&has('temperature'))
            return 'Cell temperatures';

        if(has('sources')&&has('power'))
            return 'Cell power';

        return 'Other configured channels';
    }

    function rawCategory(name){
        if(/_impinging_flux$/i.test(name))
            return 'Unassigned particle fluxes';

        if(/_PID_MV$/i.test(name))
            return 'Raw PID measurements';

        if(/_PID_wOP$/i.test(name))
            return 'Raw PID outputs';

        if(/_MF_MV$/i.test(name))
            return 'Raw gas flow channels';

        if(/_(Forward|Reflect)_MV$/i.test(name))
            return 'Raw forward / reflected channels';

        if(/_PG_/i.test(name))
            return 'Raw PG channels';

        if(/_(Rot|ZShift)_/i.test(name))
            return 'Rotation and position';

        return 'Other log channels';
    }

    function references(entry){
        const result=[];

        function walk(value,trail,source){
            if(typeof value==='string'){
                const ref=parseReference(value,entry.upload_id);

                if(!ref||!ref.path.endsWith('/value'))return;

                result.push({
                    ...ref,
                    path:ref.path.slice(0,-6),
                    category:semanticCategory(trail),
                    source:source?.name||source?.epic_loop||'',
                    property:trail
                        .filter(v=>typeof v==='string')
                        .filter(v=>v!=='value')
                        .at(-1)||''
                });
                return;
            }

            if(Array.isArray(value)){
                value.forEach((v,i)=>walk(
                    v,
                    [...trail,i],
                    trail.at(-1)==='sources'?v:source
                ));
                return;
            }

            if(value&&typeof value==='object'){
                for(const [key,v] of Object.entries(value))
                    walk(v,[...trail,key],source);
            }
        }

        walk(entry.data?.steps||[],['steps'],null);

        return result;
    }

    function files(entry){
        if(!/^[-_A-Za-z0-9]+$/.test(entry.upload_id||''))
            throw Error('Invalid upload identity');

        const result=new Set();

        if(safeFile(entry.data?.hdf5_file))
            result.add(entry.data.hdf5_file);

        for(const ref of references(entry))
            result.add(ref.file);

        return [...result].map(file=>({
            uploadId:entry.upload_id,file
        }));
    }

    function buildCatalog(entry,spec,meta){
        if(meta?.kind!=='group'||!Array.isArray(meta.children))
            throw Error('Invalid HDF5 root metadata');

        const configured=references(entry)
            .filter(r=>r.file===spec.file);

        return meta.children.map(child=>{
            if(!safeFile(child.name)||child.name.includes('/'))
                throw Error('Invalid HDF5 channel name');

            const path='/'+child.name;

            const matches=configured.filter(r=>r.path===path);

            const labels=[...new Set(matches.map(r=>
                [r.source,r.property.replaceAll('_',' ')]
                    .filter(Boolean).join(' · ')
            ).filter(Boolean))];

            return {
                name:child.name,
                path,
                kind:child.kind,
                category:matches[0]?.category||
                    rawCategory(child.name),
                label:labels.length
                    ?labels.join(' / ')+' — '+child.name
                    :child.name,
                configured:matches.length>0,
                source:matches[0]?.source||'',
                property:matches[0]?.property||'',
                series:child.series||null
            };
        });
    }

    const order=[
        'Cell temperatures',
        'Cell particle fluxes',
        'Cell power',
        'Substrate temperature and power',
        'Gas flows',
        'Plasma power',
        'Vacuum and BEP',
        'Rotation and position',
        'In-situ characterization',
        'Other configured channels',
        'Unassigned particle fluxes',
        'Raw PID measurements',
        'Raw PID outputs',
        'Raw gas flow channels',
        'Raw forward / reflected channels',
        'Raw PG channels',
        'Other log channels'
    ];

    function grouped(channels){
        const result=new Map();

        for(const c of channels){
            if(!result.has(c.category))
                result.set(c.category,[]);

            result.get(c.category).push(c);
        }

        return order.filter(k=>result.has(k)).map(k=>[
            k,
            result.get(k).sort((a,b)=>
                a.label.localeCompare(b.label,undefined,{numeric:true})
            )
        ]);
    }

    function endpoint(base){
        const api=new URL(base,root.location.href);

        if(api.origin!==root.location.origin||
            !/\/api\/v1\/?$/.test(api.pathname))
            throw Error('Invalid NOMAD API base');

        return api.pathname.replace(
            /\/api\/v1\/?$/,'/h5grove'
        );
    }

    async function readMetadata(base,spec){
        const url=new URL(
            'api/growth-hdf5/catalog',
            root.document.baseURI
        );

        url.searchParams.set('upload_id',spec.uploadId);
        url.searchParams.set('file',spec.file);

        const response=await root.fetch(url.href,{
            credentials:'same-origin'
        });

        if(!response.ok)
            throw Error('HDF5 catalog: HTTP '+response.status);

        return response.json();
    }

    function viewerUrl(base,spec,path){
        if(path!=='/'&&
            (!path.startsWith('/')||!safeFile(path.slice(1))))
            throw Error('Invalid HDF5 dataset path');

        const url=new URL(
            'static/h5web_lr/index.html',
            root.document.baseURI
        );

        url.searchParams.set('upload_id',spec.uploadId);
        url.searchParams.set('file',spec.file);
        url.searchParams.set('path',path);
        url.searchParams.set('api',endpoint(base));
        url.searchParams.set('view','growth');

        return url.href;
    }


    function isPlasmaPower(channel){
        return /^(forward|reflected|backward|reverse)_power$/i.test(
            channel.property||''
        )||/^MFC\d*_(Forward|Reflect|Reflected|Backward|Reverse)_MV$/i.test(
            channel.name||''
        );
    }

    function plasmaPowerFactor(unit){
        return {
            W:1,
            watt:1,
            mW:0.001,
            kW:1000
        }[unit]??null;
    }

    function quantity(channel){
        if(isPlasmaPower(channel))return 'Power';
        if(channel.kind==='shutter')return 'Shutters';
        const p=channel.property||'';
        const u=(channel.series?.unit||'').trim();
        const raw=channel.name;

        if(/temperature/i.test(p)||/_PID_MV$/i.test(raw)||
            /^(°C|K|degC|kelvin|celsius|degree_Celsius)$/i.test(u))
            return 'Temperature';

        if(/pressure|bep/i.test(p)||/_PG_MV$/i.test(raw)||
            /^(mbar|bar|Pa|hPa|kPa|Torr|pascal)$/i.test(u))
            return 'Pressure';

        if(/impinging_flux/i.test(p)||
            /impinging_flux$/i.test(raw))
            return 'Particle flux';

        if(/flow_rate/i.test(p)||
            /sccm|slm|meter \*\* 3 \/ second/i.test(u))
            return 'Gas flow';

        if(/power/i.test(p)||/_wOP$/i.test(raw)||
            /^(W|mW|kW|watt)$/i.test(u))
            return 'Power';

        if(/laser_reflectance/i.test(p)||
            /^(LR|LR_MV)$/i.test(raw))
            return 'Laser reflectometry';

        if(/intensity|reflectance/i.test(p))
            return 'Intensity';

        if(/_Rot_|_ZShift_/i.test(raw))
            return 'Rotation / position';

        if(/_PG_/i.test(raw))
            return 'Unspecified PG measurement';

        return 'Other channels';
    }

    const quantityOrder=[
        'Temperature',
        'Pressure',
        'Power',
        'Laser reflectometry',
        'Intensity',
        'Particle flux',
        'Gas flow',
        'Plasma power',
        'Rotation / position',
        'Controller output',
        'Unspecified PG measurement',
        'Shutters',
        'Other channels'
    ];

    function sourceUnitOf(channel){
        const recorded=channel.series?.unit?.trim();

        if(recorded)return recorded;

        if(quantity(channel)==='Temperature')return '°C';
        if(quantity(channel)==='Pressure')return 'mbar';
        if(/_wOP$/i.test(channel.name))return 'W';

        return '';
    }

    function temperatureScale(unit){
        const u=unit.toLowerCase().replace(/[ _]/g,'');

        if(['°c','celsius','degc','degreecelsius'].includes(u))
            return 'C';

        if(['k','kelvin'].includes(u))
            return 'K';

        if(['°f','fahrenheit','degf','degreefahrenheit'].includes(u))
            return 'F';

        return null;
    }

    function pressureFactor(unit){
        const factors={
            mbar:1,
            millibar:1,
            bar:1000,
            Pa:0.01,
            pascal:0.01,
            hPa:1,
            kPa:10,
            MPa:10000,
            Torr:1.333223684,
            torr:1.333223684,
            mTorr:0.001333223684
        };

        return factors[unit.trim()]??null;
    }

    function unitOf(channel){
        const unit=sourceUnitOf(channel);

        if(quantity(channel)==='Temperature'&&temperatureScale(unit))
            return '°C';

        if(quantity(channel)==='Pressure'&&pressureFactor(unit)!==null)
            return 'mbar';

        if(isPlasmaPower(channel)&&plasmaPowerFactor(unit)!==null)
            return 'W';

        return unit;
    }

    function plotValues(row){
        const q=quantity(row.channel);

        if(isPlasmaPower(row.channel)){
            const factor=plasmaPowerFactor(
                sourceUnitOf(row.channel)
            );

            if(factor!==null)
                return row.y.map(v=>
                    Number.isFinite(v)?v*factor:null
                );
        }

        if(q==='Pressure'){
            const factor=pressureFactor(
                sourceUnitOf(row.channel)
            )??1;

            return row.y.map(v=>
                Number.isFinite(v)&&v>0?v*factor:null
            );
        }

        if(q==='Temperature'){
            const scale=temperatureScale(
                sourceUnitOf(row.channel)
            );

            if(scale==='K')
                return row.y.map(v=>
                    Number.isFinite(v)?v-273.15:null
                );

            if(scale==='F')
                return row.y.map(v=>
                    Number.isFinite(v)?(v-32)*5/9:null
                );
        }

        return row.y;
    }

    function gasPlasmaLabel(channel){
        const name=channel.name||'';

        if(isPlasmaPower(channel)){
            const forward=/forward/i.test(
                name+' '+(channel.property||'')
            );

            const device=name.match(/^(.+?)_(Forward|Reflect|Reflected|Backward|Reverse)_MV$/i);

            return (forward?'Forward power':'Reflected power')+
                (device?' · '+device[1]:'');
        }

        if(quantity(channel)==='Gas flow'){
            const device=name.match(/^(.+)_MF_MV$/i);

            return device
                ?device[1]+' gas flow'
                :name;
        }

        return null;
    }

    function physicalGroups(channels){
        const groups=new Map();

        for(const channel of channels){
            const q=quantity(channel);
            const u=unitOf(channel);

            const mixed=
                q==='Gas flow'||isPlasmaPower(channel);

            const heading=mixed
                ?'Gas flow / plasma power'
                :q==='Laser reflectometry'&&!u
                    ?q
                    :q+' · '+(u||'unit not recorded');

            if(!groups.has(heading))
                groups.set(heading,{
                    quantity:mixed?'Gas flow':q,
                    items:[]
                });

            groups.get(heading).items.push(channel);
        }

        for(const [heading,group] of groups){
            if(heading==='Gas flow / plasma power'){
                const rank=c=>!isPlasmaPower(c)?0:
                    /forward/i.test(c.name+' '+c.property)?1:2;

                group.items.sort((a,b)=>
                    rank(a)-rank(b)||a.name.localeCompare(b.name)
                );
            }
        }

        return [...groups.entries()].sort((a,b)=>
            quantityOrder.indexOf(a[1].quantity)-
            quantityOrder.indexOf(b[1].quantity)||
            a[0].localeCompare(b[0])
        );
    }

    async function readValues(base,spec,path){
        const url=new URL(
            endpoint(base)+'/data',
            root.location.origin
        );

        url.searchParams.set('upload_id',spec.uploadId);
        url.searchParams.set('source','raw');
        url.searchParams.set('file',spec.file);
        url.searchParams.set('path',path);
        url.searchParams.set('format','json');

        const response=await root.fetch(url.href,{
            credentials:'same-origin'
        });

        if(!response.ok)
            throw Error('HDF5 data: HTTP '+response.status);

        const data=await response.json();

        if(!Array.isArray(data))
            throw Error('Expected HDF5 numeric array');

        return data;
    }

    function secondsFactor(unit){
        const u=String(unit||'').trim().toLowerCase();

        // The EPIC exporter stores elapsed time in seconds.
        if(!u||['s','second','seconds'].includes(u))return 1;
        if(['ms','millisecond','milliseconds'].includes(u))return .001;
        if(['min','minute','minutes'].includes(u))return 60;
        if(['h','hour','hours'].includes(u))return 3600;

        throw Error('Unsupported time unit: '+unit);
    }

    function archiveShutters(entry){
        return (entry.data?.shutters||[]).flatMap((shutter,i)=>{
            const data=shutter.shutter_status;

            if(!Array.isArray(data?.time)||
                !Array.isArray(data?.value)||
                !data.time.length||
                data.time.length!==data.value.length||
                !data.time.every(Number.isFinite)||
                !data.value.every(v=>v===0||v===1))
                return [];

            const name=shutter.name||'Shutter '+(i+1);

            return [{
                name,
                label:name,
                path:'archive:shutter:'+i,
                kind:'shutter',
                configured:true,
                source:'',
                property:'shutter_status',
                series:{
                    unit:'state',
                    timeUnit:'s',
                    count:data.time.length
                },
                archiveData:data
            }];
        });
    }

    async function readSeries(base,spec,channel){
        if(channel.kind==='shutter'){
            return {
                channel,
                x:channel.archiveData.time.slice(),
                y:channel.archiveData.value.slice()
            };
        }

        const info=channel.series;

        if(!info)throw Error('Channel has no matching time/value arrays');

        const [x,y]=await Promise.all([
            readValues(base,spec,info.timePath),
            readValues(base,spec,info.valuePath)
        ]);

        if(x.length!==y.length||x.length!==info.count)
            throw Error('Inconsistent time and value lengths');

        const factor=secondsFactor(info.timeUnit);

        return {
            channel,
            x:x.map(v=>Number.isFinite(v)?v*factor:null),
            y:y.map(v=>Number.isFinite(v)?v:null)
        };
    }

    const clockFormatter=new Intl.DateTimeFormat('en-GB',{
        timeZone:'Europe/Berlin',
        year:'numeric',
        month:'2-digit',
        day:'2-digit',
        hour:'2-digit',
        minute:'2-digit',
        second:'2-digit',
        hourCycle:'h23'
    });

    const offsets=new Map();

    function localClock(epoch){
        const hour=Math.floor(epoch/3600000);

        if(!offsets.has(hour)){
            const ms=hour*3600000;

            const parts=Object.fromEntries(
                clockFormatter.formatToParts(new Date(ms))
                    .map(p=>[p.type,p.value])
            );

            const wall=Date.UTC(
                Number(parts.year),
                Number(parts.month)-1,
                Number(parts.day),
                Number(parts.hour),
                Number(parts.minute),
                Number(parts.second)
            );

            offsets.set(hour,wall-ms);
        }

        return new Date(epoch+offsets.get(hour))
            .toISOString()
            .slice(0,-1)
            .replace('T',' ');
    }

    function clockValue(row,value,clock){
        if(!Number.isFinite(value))return null;

        const origin=row.channel.kind==='shutter'
            ?clock.archiveStart
            :clock.fileStart;

        return localClock(
            Math.round(origin+value*1000)
        );
    }

    function plotModel(series,key,clock=null){
        const groups=new Map();

        const gasRows=series.filter(row=>
            quantity(row.channel)==='Gas flow'&&
            unitOf(row.channel)
        );

        const plasmaRows=series.filter(row=>
            isPlasmaPower(row.channel)&&
            unitOf(row.channel)==='W'
        );

        const flowUnit=gasRows.length
            ?unitOf(gasRows[0].channel):'';

        const combine=Boolean(flowUnit&&plasmaRows.length);

        const mixed=new Set(combine?[
            ...gasRows.filter(row=>
                unitOf(row.channel)===flowUnit
            ),
            ...plasmaRows
        ]:[]);

        for(const row of series){
            const q=quantity(row.channel);
            const u=unitOf(row.channel);

            if(mixed.has(row)){
                const id='gas-plasma|'+flowUnit;

                if(!groups.has(id))
                    groups.set(id,{
                        q:'Gas flow',
                        u:flowUnit,
                        rows:[],
                        dualAxis:true
                    });

                groups.get(id).rows.push(row);
                continue;
            }

            const groupQuantity=isPlasmaPower(row.channel)
                ?'Plasma power':q;

            const id=groupQuantity+'|'+(u||row.channel.path);

            if(!groups.has(id))
                groups.set(id,{
                    q:groupQuantity,
                    u,
                    rows:[]
                });

            groups.get(id).rows.push(row);
        }

        const ordered=[...groups.entries()].sort((a,b)=>
            quantityOrder.indexOf(a[1].q)-
            quantityOrder.indexOf(b[1].q)
        );

        const tracks=ordered.map(([,g])=>
            g.q==='Shutters'
                ?Math.max(150,g.rows.length*30+55)
                :235
        );

        const gapPixels=60;

        const margin={
            l:90,
            r:combine?90:25,
            t:80,
            b:55
        };

        const totalTracks=tracks.reduce((a,b)=>a+b,0)||235;

        const height=Math.max(
            470,
            totalTracks+
                gapPixels*Math.max(0,ordered.length-1)+
                margin.t+margin.b
        );

        const usable=height-margin.t-margin.b;

        const trackSpace=
            usable-gapPixels*Math.max(0,ordered.length-1);

        const layout={
            autosize:true,
            height,
            margin,
            dragmode:'zoom',
            hovermode:'closest',
            showlegend:true,
            legend:{
                orientation:'h',
                y:1.02,
                yanchor:'bottom',
                font:{size:10}
            },
            uirevision:key
        };

        const data=[];

        let top=1;

        ordered.forEach(([id,g],i)=>{
            const n=i+1;

            const axis=n===1?'y':'y'+n;
            const xaxis=n===1?'x':'x'+n;

            const yKey=n===1?'yaxis':'yaxis'+n;
            const xKey=n===1?'xaxis':'xaxis'+n;

            const fraction=
                trackSpace*tracks[i]/totalTracks/usable;

            const bottom=Math.max(0,top-fraction);

            layout[xKey]={
                title:clock?'Clock time (Berlin)':'Time (s)',
                ...(clock?{
                    type:'date',
                    tickformat:'%H:%M:%S',
                    hoverformat:'%d.%m.%Y %H:%M:%S'
                }:{}),
                anchor:axis,
                domain:[0,1],
                showticklabels:true,
                automargin:true,
                ...(n>1?{matches:'x'}:{})
            };

            layout[yKey]={
                title:g.q==='Laser reflectometry'&&!g.u
                    ?g.q
                    :g.q+(g.u?' ('+g.u+')':' (unit not recorded)'),
                domain:[bottom,top],
                anchor:xaxis,
                automargin:true,
                uirevision:id,
                ...(g.q==='Pressure'?{
                    type:'log',
                    dtick:1,
                    exponentformat:'power',
                    showexponent:'all'
                }:{})
            };

            const rightAxis=g.dualAxis
                ?'y'+(ordered.length+1)
                :null;

            if(rightAxis){
                layout['yaxis'+(ordered.length+1)]={
                    title:'Plasma power (W)',
                    overlaying:axis,
                    anchor:xaxis,
                    side:'right',
                    showgrid:false,
                    automargin:true,
                    uirevision:'plasma-'+id
                };
            }

            if(g.q==='Shutters'){
                Object.assign(layout[yKey],{
                    title:'Shutter status',
                    tickmode:'array',
                    tickvals:g.rows.map((r,j)=>j+0.35),
                    ticktext:g.rows.map(r=>r.channel.name),
                    range:[-0.15,g.rows.length],
                    zeroline:false
                });
            }

            g.rows.forEach((row,j)=>{
                const shutter=g.q==='Shutters';

                data.push({
                    type:row.x.length>20000?'scattergl':'scatter',
                    mode:'lines',
                    name:gasPlasmaLabel(row.channel)||row.channel.name,
                    x:clock
                        ?row.x.map(v=>clockValue(row,v,clock))
                        :row.x,
                    y:shutter
                        ?row.y.map(v=>j+v*0.7)
                        :plotValues(row),
                    xaxis,
                    yaxis:rightAxis&&isPlasmaPower(row.channel)
                        ?rightAxis:axis,
                    connectgaps:false,
                    line:{
                        width:1.5,
                        ...(shutter?{shape:'hv'}:{})
                    },
                    ...(shutter?{
                        customdata:row.y,
                        hovertemplate:
                            (clock
                                ?'%{x|%H:%M:%S}<br>'
                                :'%{x:.2f} s<br>')+
                            '%{fullData.name}: %{customdata}'+
                            '<extra></extra>'
                    }:{})
                });
            });

            top=bottom-gapPixels/usable;
        });

        return {
            data,
            layout,
            config:{
                responsive:true,
                displaylogo:false,
                scrollZoom:false
            }
        };
    }

    function installStyles(doc){
        if(doc.getElementById('pdiGrowthPlotStyle'))return;

        const style=doc.createElement('style');
        style.id='pdiGrowthPlotStyle';

        style.textContent=`
            .pdi-growth-layout {
                display:grid;
                grid-template-columns:220px minmax(0,1fr);
                gap:12px;
                align-items:start;
            }
            .pdi-growth-picker {
                max-height:610px;
                overflow-y:auto;
                padding:6px;
                border:1px solid #ddd7e2;
                border-radius:7px;
                background:#faf9fb;
                font-size:11px;
            }
            .pdi-growth-picker details {
                margin:0 0 4px!important;
                padding:0!important;
                border:0!important;
                background:transparent!important;
            }
            .pdi-growth-picker summary {
                padding:5px 3px!important;
                font-size:11px!important;
                font-weight:650;
                cursor:pointer;
            }
            .pdi-growth-picker label {
                display:flex!important;
                gap:6px;
                align-items:center;
                margin:0!important;
                padding:3px 4px!important;
                font-size:11px!important;
                line-height:1.25;
                cursor:pointer;
                overflow-wrap:anywhere;
            }
            .pdi-growth-picker input[type=checkbox] {
                flex:0 0 13px;
                width:13px!important;
                height:13px!important;
                margin:0!important;
            }
            .pdi-growth-plot {
                min-width:0;
                width:100%;
            }
            .pdi-growth-plot-toolbar {
                display:flex;
                gap:8px;
                flex-wrap:wrap;
                align-items:center;
            }
            .pdi-growth-plot-toolbar button {
                font-size:11px!important;
                padding:5px 9px!important;
            }
            @media(max-width:700px) {
                .pdi-growth-layout {
                    grid-template-columns:1fr;
                }
                .pdi-growth-picker {
                    max-height:230px;
                }
            }
        `;

        doc.head.append(style);
    }

    function exportCSV(series,clock){
        const quote=v=>'"'+String(v??'').replaceAll('"','""')+'"';

        const lines=['channel,quantity,unit,clock_time_berlin,time_s,value'];

        for(const row of series){
            for(let i=0;i<row.x.length;i++){
                lines.push([
                    quote(row.channel.name),
                    quote(quantity(row.channel)),
                    quote(sourceUnitOf(row.channel)),
                    quote(clock?clockValue(row,row.x[i],clock):''),
                    row.x[i]??'',
                    row.y[i]??''
                ].join(','));
            }
        }

        const url=URL.createObjectURL(new Blob(
            [lines.join('\n')],
            {type:'text/csv;charset=utf-8'}
        ));

        const a=root.document.createElement('a');
        a.href=url;
        a.download='growth_selected_channels.csv';
        a.click();

        setTimeout(()=>URL.revokeObjectURL(url),1000);
    }

    async function show(base,entry,card,cache,plotLibrary){
        const doc=root.document;
        installStyles(doc);

        function node(tag,text,cls){
            const n=doc.createElement(tag);
            if(text!==undefined)n.textContent=text;
            if(cls)n.className=cls;
            return n;
        }

        const section=node('section');
        const status=node('p','Loading HDF5 channel list…');
        const toolbar=node('div',undefined,'pdi-growth-plot-toolbar');
        const layout=node('div',undefined,'pdi-growth-layout');
        const picker=node('div',undefined,'pdi-growth-picker');
        const right=node('div',undefined,'pdi-growth-plot');

        status.setAttribute('role','status');

        section.append(
            node('h3','Growth data channels'),
            status,toolbar,layout
        );

        layout.append(picker,right);
        card.append(section);

        const specs=files(entry);

        if(!specs.length){
            status.textContent='No HDF5 file referenced by this entry.';
            return;
        }

        let generation=0;
        let oldPlot=null;

        async function load(spec){
            const token=++generation;

            if(oldPlot&&root.Plotly)root.Plotly.purge(oldPlot);

            picker.replaceChildren();
            right.replaceChildren();
            toolbar.replaceChildren();

            status.textContent='Loading channel metadata…';

            try{
                const started=performance.now();

                const meta=await cache(
                    'hdf5-physical-meta:'+spec.uploadId+':'+spec.file,
                    ()=>readMetadata(base,spec)
                );

                if(token!==generation)return;

                const channels=[
                    ...buildCatalog(entry,spec,meta),
                    ...archiveShutters(entry)
                ];
                const groups=physicalGroups(channels);

                const fileStart=Date.parse(
                    meta.clockStart||entry.data?.datetime
                );

                const archiveStart=Date.parse(
                    entry.data?.datetime
                );

                if(!Number.isFinite(fileStart))
                    throw Error('Growth clock reference is missing');

                const clock={
                    fileStart,
                    archiveStart:Number.isFinite(archiveStart)
                        ?archiveStart:fileStart
                };
                const selected=new Map();

                const plot=node('div');
                oldPlot=plot;

                const notice=node('p','Select channels on the left.');
                right.append(notice,plot);

                const exportButton=node('button','Export selected CSV');
                exportButton.type='button';
                exportButton.disabled=true;

                const clear=node('button','Clear selection');
                clear.type='button';

                const browse=node('a','Browse HDF5 ↗');
                browse.href=viewerUrl(base,spec,'/');
                browse.target='_blank';
                browse.rel='noopener';

                toolbar.append(exportButton,clear,browse);

                let drawToken=0;
                let displayed=[];

                const checkboxes=[];

                exportButton.onclick=()=>exportCSV(displayed,clock);

                async function draw(){
                    const current=++drawToken;
                    const rows=[...selected.values()];

                    exportButton.disabled=true;

                    if(!rows.length){
                        displayed=[];
                        if(root.Plotly)root.Plotly.purge(plot);
                        notice.textContent='Select channels on the left.';
                        return;
                    }

                    notice.textContent=
                        'Loading '+rows.length+' selected channel(s)…';

                    try{
                        const results=await Promise.allSettled(
                            rows.map(channel=>cache(
                                'growth-series:'+spec.uploadId+':'+
                                spec.file+':'+channel.path+
                                (channel.kind==='shutter'
                                    ?':'+entry.entry_id:''),

                                ()=>readSeries(base,spec,channel)
                            ))
                        );

                        if(current!==drawToken||
                            token!==generation)return;

                        const valid=results.flatMap(
                            r=>r.status==='fulfilled'?[r.value]:[]
                        );

                        const errors=results.flatMap(
                            r=>r.status==='rejected'?[r.reason.message]:[]
                        );

                        if(!valid.length){
                            if(root.Plotly)root.Plotly.purge(plot);
                            displayed=[];
                            throw Error(errors.join('; '));
                        }

                        const plotly=await plotLibrary();

                        if(current!==drawToken||
                            token!==generation||
                            !plot.isConnected)return;

                        const model=plotModel(
                            valid,spec.uploadId+':'+spec.file,clock
                        );

                        await plotly.react(
                            plot,model.data,model.layout,model.config
                        );

                        if(current!==drawToken||
                            token!==generation)return;

                        displayed=valid;
                        exportButton.disabled=false;

                        notice.textContent=
                            valid.length+' channel(s) displayed'+
                            (errors.length?' · '+errors.join('; '):'');

                    }catch(error){
                        if(current===drawToken)
                            notice.textContent=
                                'Plot unavailable: '+error.message;
                    }
                }

                clear.onclick=()=>{
                    for(const box of checkboxes)box.checked=false;
                    selected.clear();
                    void draw();
                };

                for(const [heading,group] of groups){
                    const details=node('details');

                    // Open temperature groups initially; keep others compact.
                    details.open=group.quantity==='Temperature';

                    details.append(node(
                        'summary',
                        heading+' ('+group.items.length+')'
                    ));

                    for(const channel of group.items){
                        if(!channel.series){
                            const a=node('a',channel.name+' ↗');
                            a.href=viewerUrl(base,spec,channel.path);
                            a.target='_blank';
                            a.rel='noopener';
                            a.title='Open original data in H5Web';

                            const row=node('div');
                            row.style.padding='3px 4px';
                            row.append(a);
                            details.append(row);
                            continue;
                        }

                        const label=node('label');
                        label.title=channel.label;

                        const box=node('input');
                        box.type='checkbox';

                        checkboxes.push(box);

                        const source=channel.source
                            .replace(/^(SFC|DFC)\s+/,'')
                            .replace(/\s*\(primary species:.*\)$/,'');

                        const title=gasPlasmaLabel(channel)||(
                            source
                                ?source+' · '+channel.name
                                :channel.name
                        );

                        label.append(box,node('span',title));

                        box.onchange=()=>{
                            if(box.checked)
                                selected.set(channel.path,channel);
                            else
                                selected.delete(channel.path);

                            void draw();
                        };

                        details.append(label);
                    }

                    picker.append(details);
                }

                status.textContent=
                    channels.length+' channels · '+
                    ((performance.now()-started)/1000).toFixed(2)+' s';

                return {ready:true,spec,channels};

            }catch(error){
                status.textContent=
                    'HDF5 catalog unavailable: '+error.message;
            }
        }

        if(specs.length>1){
            const select=node('select');

            specs.forEach((spec,i)=>{
                const opt=node('option',spec.file);
                opt.value=String(i);
                select.append(opt);
            });

            select.onchange=()=>load(specs[Number(select.value)]);
            section.insertBefore(select,toolbar);
        }

        return load(specs[0]);
    }

    function remainingFigures(figures,entry,catalog){
        if(!catalog?.ready)return figures;

        const channels=catalog.channels||[];

        function covered(predicate){
            const expected=references(entry).filter(predicate);

            return expected.length>0&&expected.every(ref=>
                ref.file===catalog.spec.file&&
                channels.some(c=>c.path===ref.path&&c.series)
            );
        }

        const shutters=entry.data?.shutters||[];

        const allShuttersAvailable=
            shutters.length>0&&
            channels.filter(c=>c.kind==='shutter').length===
                shutters.length;

        return figures.filter(figure=>{
            const label=String(figure.label||'').trim();

            if(/^temperature$/i.test(label))
                return !covered(r=>/temperature/i.test(r.property));

            if(/^gas flows?$/i.test(label))
                return !covered(r=>
                    r.category==='Gas flows'||
                    r.category==='Cell particle fluxes'
                );

            if(/^shutters?$/i.test(label))
                return !allShuttersAvailable;

            if(/^(laser )?reflectometry$/i.test(label))
                return !covered(r=>
                    /reflectance|intensity/i.test(r.property)
                );

            if(/^(pressure|vacuum|bep)$/i.test(label))
                return !covered(r=>
                    /pressure|bep/i.test(r.property)
                );

            return true;
        });
    }

    return {
        parseReference,references,files,
        rawCategory,semanticCategory,
        buildCatalog,grouped,quantity,physicalGroups,plotModel,archiveShutters,remainingFigures,show
    };
});
