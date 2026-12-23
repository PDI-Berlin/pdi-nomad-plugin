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

        if(/flow_rate/i.test(p)||/_MF_MV$/i.test(raw)||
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

    function standardFlowFactor(unit,channel=null){
        const u=String(unit||'').trim().toLowerCase();

        if(u==='sccm')return 1;
        if(u==='slm')return 1000;

        // Legacy EPIC MFC values are already recorded in sccm.
        if(/^MFC[12]_MF_MV$/i.test(channel?.name||'') &&
            u==='meter ** 3 / second')return 1;

        return null;
    }

    function unitOf(channel){
        const unit=sourceUnitOf(channel);

        if(quantity(channel)==='Temperature'&&temperatureScale(unit))
            return '°C';

        if(quantity(channel)==='Pressure'&&pressureFactor(unit)!==null)
            return 'mbar';

        if(isPlasmaPower(channel)&&plasmaPowerFactor(unit)!==null)
            return 'W';

        if(quantity(channel)==='Gas flow'&&standardFlowFactor(unit,channel)!==null)
            return 'sccm';

        return unit;
    }

    function plotValues(row){
        const q=quantity(row.channel);

        if(q==='Gas flow'){
            const factor=standardFlowFactor(
                sourceUnitOf(row.channel),row.channel
            );

            if(factor!==null)
                return row.y.map(v=>
                    Number.isFinite(v)?v*factor:null
                );
        }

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

            return (forward?'Forward power':'Backward power')+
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

    function isPreferredPressure(channel){
        const fields=[
            channel.name,
            channel.label,
            channel.source,
            channel.series?.longName
        ];

        return fields.some(value=>{
            const normalized=String(value||'')
                .toLowerCase()
                .replace(/[^a-z0-9]/g,'');

            return /gc(?:infi(?:con)?|atmion)/.test(normalized);
        });
    }


    function temperatureMenuItems(items,paths,defaults){
        const usedPaths=new Set(paths);

        const hotlip=c=>/(?:[_ -]?HL|[_ -]?hot[_ -]?lip)_PID_MV$/i
            .test(c.name||'');

        const key=c=>{
            const m=String(c.name||'').match(/^(.+)_PID_MV$/i);
            return m
                ?m[1].replace(/(?:[_ -]?HL|[_ -]?hot[_ -]?lip)$/i,'').toLowerCase()
                :c.path;
        };

        const usedKeys=new Set(items.filter(c=>
            defaults.has(c.path)||usedPaths.has(c.path)
        ).map(key));

        const isUsed=c=>usedKeys.has(key(c));

        const order=new Map();
        items.forEach(c=>{
            if(!order.has(key(c)))order.set(key(c),order.size);
        });

        const sorted=[...items].sort((a,b)=>
            order.get(key(a))-order.get(key(b))||
            Number(hotlip(a))-Number(hotlip(b))
        );

        return {items:sorted,isUsed};
    }

    function defaultGrowthChannels(channels,cellTemperaturePaths=[]){
        const usedCells=new Set(cellTemperaturePaths);

        return channels.filter(channel=>{
            if(!channel.series)return false;

            const q=quantity(channel);

            if(isPlasmaPower(channel))return true;

            if(q==='Gas flow')return true;

            if(q==='Shutters'){
                const name=String(channel.name||'')
                    .toLowerCase()
                    .replace(/[^a-z0-9]/g,'')
                    .replace(/(?:shutter|sh)(?:status|mv)?$/,'');

                return ![
                    'mfc1','mfc2','ln2','ln2phase'
                ].includes(name);
            }

            if(q==='Pressure')
                return isPreferredPressure(channel);

            if(q==='Temperature'){
                if(/(?:[_ -]?HL|[_ -]?hot[_ -]?lip)_PID_MV$/i.test(
                    channel.name||''
                ))return false;

                if(channel.category==='Substrate temperature and power')
                    return true;

                if(/^(Sub|Substrate)(?:_Heater)?_PID_MV$/i.test(
                    channel.name||''
                ))
                    return true;

                return usedCells.has(channel.path);
            }

            return false;
        });
    }

    const ELEMENT_SYMBOLS=new Set((
        'H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca '+
        'Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr '+
        'Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba '+
        'La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta '+
        'W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U '+
        'Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt '+
        'Ds Rg Cn Nh Fl Mc Lv Ts Og'
    ).split(' '));

    function formulaElements(value){
        const compact=String(value??'').trim()
            .replace(/[₀-₉]/g,c=>
                String('₀₁₂₃₄₅₆₇₈₉'.indexOf(c))
            )
            .replace(/\s+/g,'');

        if(!compact||
            !/^[A-Za-z0-9.()[\]{},:+\-·]+$/.test(compact))
            return [];

        const chunks=compact.match(/[A-Za-z]+/g)||[];

        function parse(relaxed){
            const result=[];

            for(const chunk of chunks){
                for(let i=0;i<chunk.length;){
                    const c=chunk[i];

                    if(/[xyz]/.test(c)){
                        i++;
                        continue;
                    }

                    if(!relaxed&&!/[A-Z]/.test(c))
                        return null;

                    const one=c.toUpperCase();
                    const next=chunk[i+1];

                    const two=next&&/[a-z]/.test(next)
                        ?one+next.toLowerCase()
                        :'';

                    if(two&&ELEMENT_SYMBOLS.has(two)){
                        result.push(two);
                        i+=2;
                    }else if(ELEMENT_SYMBOLS.has(one)){
                        result.push(one);
                        i++;
                    }else{
                        return null;
                    }
                }
            }

            return [...new Set(result)];
        }

        return parse(false)??
            (/[0-9]/.test(compact)?parse(true):null)??
            [];
    }

    function growthRunKey(value){
        return String(value||'').match(
            /(?:^|[^a-z0-9])(m\d{4,})(?=[^0-9]|$)/i
        )?.[1]?.toLowerCase()||'';
    }

    function layerMaterialElements(entry,layers){
        const elements=new Set();

        const run=growthRunKey(entry.data?.lab_id)||
            growthRunKey(entry.data?.name);

        const matching=run?layers.filter(layer=>{
            const data=layer.entry?.data||{};

            return (
                growthRunKey(data.lab_id)||
                growthRunKey(layer.name)
            )===run;
        }):[];

        const relevant=matching.length?matching:layers;

        function add(value){
            for(const symbol of formulaElements(value))
                elements.add(symbol);
        }

        for(const layer of relevant){
            const data=layer.entry?.data||layer.data||{};

            for(const component of data.components||[]){
                add(
                    component.pure_substance?.molecular_formula||
                    component.pure_substance?.name||
                    component.name
                );
            }

            add(layer.material);

            for(const dopant of data.dopants||[])
                add(dopant.element);

            const nominal=String(data.description||'')
                .match(/^Nominal dopant:[ \t]*(.+)$/mi)?.[1];

            add(nominal);
        }

        return elements;
    }

    function primaryCellElement(value){
        const name=String(value??'').trim();

        const aliases={
            bar:'Ba',
            ger:'Ge',
            indi:'In',
            lan:'La',
            alu:'Al'
        };

        const alias=name.match(
            /^(bar|ger|indi|lan|alu)(?=$|[0-9]|O(?:[0-9x.]|$))/i
        );

        if(alias)return aliases[alias[1].toLowerCase()];

        return formulaElements(name)
            .find(symbol=>symbol!=='O')||null;
    }

    function mainHeaterStem(channelName){
        const match=String(channelName||'')
            .match(/^(.+)_PID_MV$/i);

        if(!match)return null;

        return match[1]
            .replace(/(?:[_ -]?HL|[_ -]?hot[_ -]?lip)$/i,'')
            ||null;
    }

    function layerCellTemperaturePaths(entry,layers,channels,spec){
        const elements=layerMaterialElements(entry,layers||[]);
        const paths=new Set();

        const available=new Set(
            channels.filter(channel=>
                channel.series&&quantity(channel)==='Temperature'
            ).map(channel=>channel.path)
        );

        for(const step of entry.data?.steps||[]){
            for(const source of step.sources||[]){
                const candidates=[
                    source.vapor_source?.temperature?.value,
                    source.vapor_source_hot_lip?.temperature?.value
                ].map(value=>
                    parseReference(value,entry.upload_id)
                ).filter(ref=>
                    ref&&ref.path.endsWith('/value')&&
                    (!spec||ref.file===spec.file)
                ).map(ref=>ref.path.slice(0,-6));

                const primary=String(source.name||'').match(
                    /primary species:\s*([^)]+)/i
                )?.[1]?.trim();

                const identity=
                    primaryCellElement(primary)||
                    primaryCellElement(source.epic_loop)||
                    candidates.map(path=>
                        primaryCellElement(
                            mainHeaterStem(path.split('/').at(-1))
                        )
                    ).find(Boolean);

                if(identity&&elements.has(identity)){
                    for(const path of candidates){
                        if(available.has(path))paths.add(path);
                    }
                }
            }
        }

        // Match elemental and oxide cells, including hot lips,
        // against the complete layer material composition.
        for(const channel of channels){
            if(!available.has(channel.path))continue;

            const identity=primaryCellElement(
                mainHeaterStem(channel.name)
            );

            if(identity&&elements.has(identity))
                paths.add(channel.path);
        }

        return [...paths];
    }

    function sharedAxisUnit(rows){
        const units=[...new Set(
            rows.map(row=>unitOf(row.channel)||'')
        )];

        if(units.length===1)
            return units[0]||'unit not recorded';

        return units.length
            ?'recorded units differ'
            :'unit not recorded';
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
            quantity(row.channel)==='Gas flow'
        );

        const plasmaRows=series.filter(row=>
            isPlasmaPower(row.channel)
        );

        const flowUnit=sharedAxisUnit(gasRows);
        const powerUnit=sharedAxisUnit(plasmaRows);

        const combine=Boolean(gasRows.length&&plasmaRows.length);

        const mixed=new Set([
            ...gasRows,
            ...plasmaRows
        ]);

        for(const row of series){
            const q=quantity(row.channel);
            const u=unitOf(row.channel);

            if(mixed.has(row)){
                const id='gas-plasma';

                if(!groups.has(id))
                    groups.set(id,{
                        q:gasRows.length?'Gas flow':'Plasma power',
                        u:gasRows.length?flowUnit:powerUnit,
                        powerUnit,
                        rows:[],
                        dualAxis:combine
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

        const legendSpace=ordered.map(([,g])=>{
            if(g.dualAxis){
                const powers=g.rows.filter(row=>
                    isPlasmaPower(row.channel)
                ).length;

                return 18*Math.max(
                    powers,g.rows.length-powers
                )+12;
            }

            return 22*Math.max(
                1,Math.ceil(g.rows.length/3)
            )+10;
        });

        const gaps=legendSpace.slice(1).map(h=>60+h);
        const totalGaps=gaps.reduce((a,b)=>a+b,0);

        const margin={
            l:90,
            r:combine?90:25,
            t:Math.max(80,(legendSpace[0]||0)+24),
            b:55
        };

        const totalTracks=tracks.reduce((a,b)=>a+b,0)||235;

        const height=Math.max(
            470,
            totalTracks+
                totalGaps+
                margin.t+margin.b
        );

        const usable=height-margin.t-margin.b;

        const trackSpace=usable-totalGaps;

        const layout={
            autosize:true,
            height,
            margin,
            dragmode:'zoom',
            hovermode:'closest',
            showlegend:true,
            uirevision:key
        };

        const data=[];

        const colors=[
            '#1f77b4','#ff7f0e','#2ca02c','#d62728',
            '#9467bd','#8c564b','#e377c2','#17becf',
            '#bcbd22','#7f7f7f','#393b79','#637939',
            '#ad494a','#8c6d31','#843c39','#3182bd',
            '#756bb1','#31a354','#e6550d','#636363'
        ];

        let legendCount=0;

        function addPlotLegend(top,side='left',vertical=false){
            const n=++legendCount;
            const key=n===1?'legend':'legend'+n;

            layout[key]={
                orientation:vertical?'v':'h',
                x:side==='right'?1:0,
                xanchor:side==='right'?'right':'left',
                y:top+6/usable,
                yanchor:'bottom',
                traceorder:'normal',
                font:{size:10},
                bgcolor:'rgba(255,255,255,0)'
            };

            return key;
        }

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
                fixedrange:false,
                autorange:true,
                uirevision:id,
                ...(g.q==='Pressure'?{
                    type:'log',
                    nticks:8,
                    exponentformat:'power',
                    showexponent:'all'
                }:{})
            };

            const leftLegend=addPlotLegend(
                top,'left',Boolean(g.dualAxis)
            );

            const rightLegend=g.dualAxis
                ?addPlotLegend(top,'right',true)
                :null;

            const rightAxis=g.dualAxis
                ?'y'+(ordered.length+1)
                :null;

            if(rightAxis){
                layout['yaxis'+(ordered.length+1)]={
                    title:'Plasma power ('+g.powerUnit+')',
                    overlaying:axis,
                    anchor:xaxis,
                    side:'right',
                    showgrid:false,
                    automargin:true,
                    fixedrange:false,
                    autorange:true,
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
                    autorange:false,
                    zeroline:false
                });
            }

            g.rows.forEach((row,j)=>{
                const shutter=g.q==='Shutters';

                data.push({
                    type:row.x.length>20000?'scattergl':'scatter',
                    mode:'lines',
                    name:gasPlasmaLabel(row.channel)||row.channel.name,
                    legend:rightLegend&&isPlasmaPower(row.channel)
                        ?rightLegend:leftLegend,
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
                        color:colors[j%colors.length],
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

            top=bottom-(gaps[i]||0)/usable;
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

    function addRheedGrowthOverlay(model,makeTraces){
        const target=model.data.find(trace=>{
            const axis=trace.yaxis||'y';
            const title=model.layout[
                'yaxis'+axis.slice(1)
            ]?.title;

            return /^Temperature/i.test(
                typeof title==='string'?title:title?.text||''
            );
        });

        if(!target)return model;

        let n=90;
        while(model.layout['yaxis'+n])n++;

        const traces=makeTraces('y'+n);
        if(!traces.length)return model;

        model.layout['yaxis'+n]={
            overlaying:target.yaxis||'y',
            anchor:target.xaxis||'x',
            range:[0,1],
            autorange:false,
            visible:false,
            fixedrange:true
        };

        model.data.push(...traces.map(trace=>({
            ...trace,
            xaxis:target.xaxis||'x',
            yaxis:'y'+n,
            showlegend:false
        })));

        return model;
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
                max-height:none;
                overflow:visible;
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
                    max-height:none;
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

    async function show(base,entry,card,cache,plotLibrary,options={}){
        const doc=root.document;
        installStyles(doc);

        function node(tag,text,cls){
            const n=doc.createElement(tag);
            if(text!==undefined)n.textContent=text;
            if(cls)n.className=cls;
            return n;
        }

        const section=node('section',undefined,'pdi-growth-channels');
        const status=node('p','Loading HDF5 channel list…');
        const toolbar=node('div',undefined,'pdi-growth-plot-toolbar');
        const layout=node('div',undefined,'pdi-growth-layout');
        const picker=node('div',undefined,'pdi-growth-picker');
        const extraControls=node(
            'div',undefined,'pdi-growth-extra-controls'
        );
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

            picker.replaceChildren(extraControls);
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

                const cellTemperaturePaths=
                    options.cellTemperaturePaths||
                    layerCellTemperaturePaths(
                        entry,options.layers||[],channels,spec
                    );

                const defaults=new Set(
                    defaultGrowthChannels(
                        channels,
                        cellTemperaturePaths
                    ).map(channel=>channel.path)
                );

                const plot=node(
                    'div',undefined,'pdi-growth-primary-plot'
                );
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
                        section._pdiRheedIntegration?.afterDraw(plot,null);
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
                            section._pdiRheedIntegration?.afterDraw(plot,null);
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

                        const integration=section._pdiRheedIntegration;
                        let mapping=null;

                        try{
                            mapping=integration?.decorate(model)||null;
                        }catch(error){
                            console.warn('RHEED overlay:',error);
                        }

                        await plotly.react(
                            plot,model.data,model.layout,model.config
                        );

                        if(current!==drawToken||
                            token!==generation)return;

                        try{
                            integration?.afterDraw(plot,mapping);
                        }catch(error){
                            console.warn('RHEED preview:',error);
                        }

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

                section._pdiGrowthRedraw=draw;

                clear.onclick=()=>{
                    for(const box of checkboxes)box.checked=false;
                    selected.clear();
                    void draw();
                };

                for(const [heading,group] of groups){
                    const details=node('details');

                    // Open temperature groups initially; keep others compact.
                    details.open=group.quantity==='Temperature'||
                        group.items.some(channel=>
                            defaults.has(channel.path)
                        );

                    details.append(node(
                        'summary',
                        heading+' ('+group.items.length+')'
                    ));

                    let usedSection=details;
                    let standbySection=details;

                    const menu=group.quantity==='Temperature'
                        ?temperatureMenuItems(
                            group.items,cellTemperaturePaths,defaults
                        )
                        :{items:group.items,isUsed:c=>defaults.has(c.path)};

                    if(group.quantity==='Temperature'){
                        const count=menu.items.filter(menu.isUsed).length;

                        const nested=node('div');
                        nested.style.paddingLeft='10px';

                        usedSection=node('details');
                        usedSection.open=true;
                        usedSection.append(node(
                            'summary','Used cells ('+count+')'
                        ));

                        standbySection=node('details');
                        standbySection.open=false;
                        standbySection.append(node(
                            'summary',
                            'Standby cells ('+
                            (group.items.length-count)+')'
                        ));

                        nested.append(usedSection,standbySection);
                        details.append(nested);
                    }

                    for(const channel of menu.items){
                        const parent=menu.isUsed(channel)
                            ?usedSection:standbySection;
                        if(!channel.series){
                            const a=node('a',channel.name+' ↗');
                            a.href=viewerUrl(base,spec,channel.path);
                            a.target='_blank';
                            a.rel='noopener';
                            a.title='Open original data in H5Web';

                            const row=node('div');
                            row.style.padding='3px 4px';
                            row.append(a);
                            parent.append(row);
                            continue;
                        }

                        const label=node('label');
                        label.title=channel.label;

                        const box=node('input');
                        box.type='checkbox';

                        box.checked=defaults.has(channel.path);

                        if(box.checked)
                            selected.set(channel.path,channel);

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

                        parent.append(label);
                    }

                    picker.insertBefore(details,extraControls);
                }

                status.textContent=
                    channels.length+' channels · '+
                    ((performance.now()-started)/1000).toFixed(2)+' s';

                if(selected.size)void draw();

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

        const hasQuantity=q=>channels.some(c=>
            c.series&&quantity(c)===q
        );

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

            if(/^temperatures?$/i.test(label))
                return !hasQuantity('Temperature')&&
                    !covered(r=>/temperature/i.test(r.property));

            // Keep this archived figure for the optional menu.
            if(/^gas flows?$/i.test(label))
                return true;

            if(/^shutters?$/i.test(label))
                return !hasQuantity('Shutters')&&
                    !allShuttersAvailable;

            if(/^(laser )?reflectometry$/i.test(label))
                return !covered(r=>
                    /reflectance|intensity/i.test(r.property)
                );

            if(/^(pressures?|vacuum|bep)$/i.test(label))
                return !hasQuantity('Pressure')&&!covered(r=>
                    /pressure|bep/i.test(r.property)
                );

            return true;
        });
    }

    return {
        parseReference,references,files,addRheedGrowthOverlay,
        rawCategory,semanticCategory,
        buildCatalog,grouped,quantity,physicalGroups,defaultGrowthChannels,temperatureMenuItems,layerCellTemperaturePaths,plotModel,archiveShutters,remainingFigures,show
    };
});
