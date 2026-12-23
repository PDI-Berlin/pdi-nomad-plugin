/* Add-only repair using existing PDI intake fields and NOMAD archives. */

(function(root,factory){
    const api=factory(root);
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
    if(root&&root.document)root.PdiBatchRepair=api;
})(typeof window!=='undefined'?window:null,function(root){
    'use strict';

    const BATCH='pdi_nomad_plugin.mbe.materials.SubstrateBatchMbe';


    const identity=ref=>{
        const v=typeof ref==='object'?ref?.reference:ref;
        const m=String(v||'').match(
            /(?:^|\/)uploads\/([^/]+)\/archive\/([^/#]+)#\/?data$/
        );
        return m?[m[1],m[2]]:null;
    };

    const formula=data=>(data?.components||[])
        .map(c=>c?.pure_substance?.molecular_formula)
        .find(Boolean);

    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

    const present=v=>v!==undefined&&v!==null&&v!==''&&
        (!Array.isArray(v)||v.length>0)&&
        (typeof v!=='object'||Array.isArray(v)||Object.keys(v).length>0);

    const copy=v=>JSON.parse(JSON.stringify(v));

    const canonical=v=>v&&typeof v==='object'&&!Array.isArray(v)
        ?Object.fromEntries(
            Object.keys(v).sort().map(k=>[k,canonical(v[k])])
        )
        :Array.isArray(v)?v.map(canonical):v;

    const valueKey=v=>JSON.stringify(canonical(v));
    const at=(obj,path)=>path.reduce((v,k)=>v?.[k],obj);

    function put(obj,path,value){
        for(const k of path.slice(0,-1)){
            if(!obj[k]||typeof obj[k]!=='object')obj[k]={};
            obj=obj[k];
        }
        obj[path[path.length-1]]=copy(value);
    }

    const PROPERTY_PATHS=[
        ['supplier'],
        ['supplier_id'],
        ['charge_id'],
        ['crystal_id'],
        ['polishing'],
        ['delivery_date'],
        ['crystal_properties','surface_orientation','hkl_reciprocal'],
        ['crystal_properties','miscut','cartesian_miscut','reference_orientation'],
        ['crystal_properties','bravais_lattices'],
        ['electronic_properties','conductivity_type'],
        ['electronic_properties','carrier_density'],
        ['electronic_properties','carrier_density_deviation'],
        ['electronic_properties','electrical_resistivity'],
        ['dopants']
    ];

    function prefillProperties(batch,children){
        const result=copy(batch);
        const suggested=[],conflicts=[];

        function consensus(label,values,apply){
            const known=values.filter(present);

            if(!known.length)return;

            if(new Set(known.map(valueKey)).size===1){
                apply(known[0]);

                suggested.push(
                    label+' ('+known.length+'/'+children.length+' children)'
                );
            }else{
                conflicts.push(label);
            }
        }

        for(const path of PROPERTY_PATHS){
            if(!present(at(result,path))){
                consensus(
                    path.join('.'),
                    children.map(c=>at(c,path)),
                    v=>put(result,path,v)
                );
            }
        }

        const existing=formula(batch);

        if(existing){
            result.components=[
                {pure_substance:{molecular_formula:existing}}
            ];
        }else{
            consensus(
                'chemical formula',
                children.map(formula),
                v=>{
                    result.components=[
                        {pure_substance:{molecular_formula:v}}
                    ];
                }
            );
        }

        const geometryKeys=[
            'width','length','radius','height','central_angle'
        ];

        const dims=c=>geometryKeys.some(
            k=>present(c?.geometry?.[k])
        );

        if(!dims(result)){
            consensus(
                'geometry',
                children.filter(dims).map(c=>c.geometry),
                v=>{result.geometry=copy(v);}
            );
        }else{
            for(const k of geometryKeys){
                if(!present(result.geometry[k])){
                    const relevant=children.filter(
                        c=>c.geometry?.m_def===result.geometry.m_def
                    );

                    consensus(
                        'geometry.'+k,
                        relevant.map(c=>c.geometry[k]),
                        v=>{result.geometry[k]=v;}
                    );
                }
            }
        }

        return {result,suggested,conflicts};
    }

    const INPUT_GROUPS={
        material:'material',
        other_material:'material',
        supplier:'supplier',
        supplier_id:'supplier',
        charge:'charge',
        extended_charge:'charge',
        letter:'crystal_id',
        crystal_id:'crystal_id',
        repairCrystalIdInput:'crystal_id',
        h_index:'orientation',
        k_index:'orientation',
        l_index:'orientation',
        offcut_angle:'offcut',
        u_index:'offcut',
        v_index:'offcut',
        w_index:'offcut',
        geometry_shape:'geometry',
        width_mm:'geometry',
        length_mm:'geometry',
        radius_mm:'geometry',
        sector_angle_deg:'geometry',
        thickness_mm:'geometry',
        polishing:'polishing',
        delivery_date:'delivery_date',
        notes:'notes',
        phys_bravais:'bravais',
        phys_conductivity:'electronic',
        phys_carrier_density:'electronic',
        phys_carrier_deviation:'electronic',
        phys_resistivity:'electronic'
    };

    const editedGroups = new Set();
    let crystalAuto = false;
    let storedCrystalId = null;

    function syncCrystalId(){
        const input = el('repairCrystalIdInput');
        const hint = el('repairCrystalHint');
        const button = el('repairUseCalculatedId');

        if(!input || !hint)return;

        const calculated = el('crystal_id').value.trim();

        if(crystalAuto && !input.readOnly){
            input.value = calculated;
        }

        const requested = input.value.trim();

        if(storedCrystalId && requested && requested !== storedCrystalId){
            hint.textContent =
                'Correction: ' + storedCrystalId + ' → ' + requested +
                '. Existing Lab IDs will be retained.';

        }else if(storedCrystalId){
            hint.textContent =
                'Existing Crystal ID: ' + storedCrystalId +
                '. Lab IDs will not be changed.';

        }else{
            hint.textContent = 'Supply Crystal ID for missing metadata.';
        }

        if(button){
            const different = calculated && calculated !== requested;

            button.style.display = different ? '' : 'none';

            button.textContent = calculated
                ? 'Use calculated ID: ' + calculated
                : 'Use calculated ID';
        }
    }


    function markChangedField(target){
        const group = INPUT_GROUPS[target.id] ||
            (target.closest?.('#pdiDopantRows') ? 'dopants' : null);

        if(group)editedGroups.add(group);

        if(target.id === 'repairCrystalIdInput'){
            crystalAuto = false;
            syncCrystalId();
        }

        if([
            'material','other_material','h_index',
            'k_index','l_index','letter'
        ].includes(target.id)){
            root.updatePreview();
            syncCrystalId();
        }
    }

    function automaticFields(p, edited = new Set()){
        const fields = [];

        const any = (...v) => v.some(present);
        const all = (...v) => v.every(present);

        const triplet = v => {
            const parts = String(v || '').trim().split(/\\s+/);
            return parts.length === 3 &&
                parts.every(x => /^[+-]?\\d+$/.test(x)) &&
                parts.some(x => Number(x) !== 0);
        };

        const positive = v =>
            typeof v === 'number' && Number.isFinite(v) && v > 0;

        if(present(p.material)){
            fields.push('material');
        }

        if(any(p.supplier,p.supplier_id)){
            fields.push('supplier');
        }

        if(any(p.charge,p.extended_charge)){
            fields.push('charge');
        }

        if(present(p.crystal_id)){
            fields.push('crystal_id');
        }

        if(
            triplet(p.orientation) ||
            (edited.has('orientation') && present(p.orientation))
        ){
            fields.push('orientation');
        }

        if(
            present(p.offcut_angle) &&
            (Number(p.offcut_angle) === 0 ||
                triplet(p.offcut_direction) ||
                edited.has('offcut'))
        ){
            fields.push('offcut');
        }

        const geometryReady =
            p.geometry_shape === 'rectangle'
                ? [p.width_mm,p.length_mm,p.thickness_mm].every(positive)
                : [p.radius_mm,p.thickness_mm].every(positive) &&
                    (p.geometry_shape !== 'circular_sector' ||
                        positive(p.sector_angle_deg));

        if(
            geometryReady ||
            (edited.has('geometry') && any(
                p.width_mm,p.length_mm,p.radius_mm,p.thickness_mm
            ))
        ){
            fields.push('geometry');
        }

        if(present(p.polishing)){
            fields.push('polishing');
        }

        if(present(p.delivery_date)){
            fields.push('delivery_date');
        }

        if(present(String(p.notes || '').trim())){
            fields.push('notes');
        }

        const subsections = p.subsections || {};

        if(present(subsections.crystal_properties?.bravais_lattices)){
            fields.push('bravais');
        }

        if(present(subsections.electronic_properties)){
            fields.push('electronic');
        }

        if(present(subsections.dopants)){
            fields.push('dopants');
        }

        return fields;
    }



    let originalForm = null;

    function formPayload(includeSubsections = true){
        const p = root.buildPayload(includeSubsections);

        p.crystal_id = el('repairCrystalIdInput').value.trim();

        return p;
    }

    function captureOriginalForm(){
        const p = formPayload(false);

        try{
            p.subsections = root.pdiIntakeReadSubsections();
        }catch(error){
            p.subsections = {};
        }

        return copy(p);
    }

    function metadataValues(p){
        const cp = p.subsections?.crystal_properties || {};
        const ep = p.subsections?.electronic_properties || {};

        const groupValue = (group,value) => ({group,value});

        const geometry = p.geometry_shape === 'rectangle'
            ? {
                width:p.width_mm,
                length:p.length_mm,
                height:p.thickness_mm
            }
            : {
                radius:p.radius_mm,
                height:p.thickness_mm,
                central_angle:p.geometry_shape==='circular_sector'
                    ? p.sector_angle_deg : null
            };

        const size = Object.values(geometry).some(present)
            ? {shape:p.geometry_shape,...geometry}
            : null;

        const offcut = present(p.offcut_angle) ||
            present(p.offcut_direction?.trim())
            ? {
                angle:p.offcut_angle,
                direction:p.offcut_direction
            }
            : null;

        return {
            supplier:groupValue('supplier',p.supplier?.trim()),
            supplier_id:groupValue('supplier',p.supplier_id?.trim()),

            charge_id:groupValue(
                'charge',
                [p.charge,p.extended_charge]
                    .map(v=>String(v||'').trim())
                    .filter(Boolean).join('_')
            ),

            crystal_id:groupValue('crystal_id',p.crystal_id),

            components:groupValue(
                'material',
                p.material
                    ? [p.material,p.material_preset||'']
                    : null
            ),

            'crystal_properties.surface_orientation.hkl_reciprocal':
                groupValue('orientation',p.orientation?.trim()),

            'crystal_properties.miscut.cartesian_miscut.reference_orientation':
                groupValue('offcut',offcut),

            geometry:groupValue('geometry',size),

            polishing:groupValue('polishing',p.polishing),

            delivery_date:groupValue('delivery_date',p.delivery_date),

            description:groupValue('notes',p.notes?.trim()),

            'crystal_properties.bravais_lattices':
                groupValue('bravais',cp.bravais_lattices),

            'electronic_properties.conductivity_type':
                groupValue('electronic',ep.conductivity_type),

            'electronic_properties.carrier_density':
                groupValue('electronic',ep.carrier_density),

            'electronic_properties.carrier_density_deviation':
                groupValue('electronic',ep.carrier_density_deviation),

            'electronic_properties.electrical_resistivity':
                groupValue('electronic',ep.electrical_resistivity),

            dopants:groupValue('dopants',p.subsections?.dopants)
        };
    }

    function correctionSelection(current, baseline, fields, mode){
        const before = metadataValues(baseline || {});
        const after = metadataValues(current);
        const selected = new Set(fields);

        const correction_fields = [];
        const clear_fields = [];

        for(const [path,item] of Object.entries(after)){
            const old = before[path]?.value;

            const value = item.value;

            const changed = valueKey(old??null)!==valueKey(value??null);

            if(changed && present(old) && !present(value)){
                if(path==='components'){
                    throw Error('Supply a valid replacement chemical formula.');
                }

                clear_fields.push(path);
                continue;
            }

            if(!present(value))continue;

            if(changed || mode==='sync'){
                if(selected.has(item.group)){
                    correction_fields.push(path);

                }else if(changed){
                    throw Error('Complete the edited property: '+item.group);
                }
            }
        }

        return {
            correction_fields,
            clear_fields,
            correction_scope:mode==='matching'?'matching':'all'
        };
    }

    function contains(actual,expected){
        if(expected===null||typeof expected!=='object'){
            if(typeof expected==='number'){
                return typeof actual==='number'&&
                    Math.abs(actual-expected)<=
                    Math.max(1e-14,Math.abs(expected)*1e-9);
            }

            if(
                typeof actual==='string'&&
                typeof expected==='string'&&
                /^\d{4}-\d{2}-\d{2}T/.test(expected)&&
                /^\d{4}-\d{2}-\d{2}T/.test(actual)
            ){
                return Date.parse(actual)===Date.parse(expected);
            }

            return actual===expected;
        }

        if(Array.isArray(expected)){
            return Array.isArray(actual)&&
                actual.length===expected.length&&
                expected.every((v,i)=>contains(actual[i],v));
        }

        return actual&&typeof actual==='object'&&
            Object.entries(expected).every(
                ([k,v])=>k==='m_def'||contains(actual[k],v)
            );
    }


    function verifyMetadata(data,expected){
        const fields = {...(expected.fields||{})};

        const composition = fields.elemental_composition;

        delete fields.elemental_composition;

        if(composition){
            if(!Array.isArray(data.elemental_composition))return false;

            if(!composition.every(row=>
                data.elemental_composition.some(actual=>
                    actual.element===row.element && contains(actual,row)
                )
            ))return false;
        }

        if(expected.protected_name &&
            data.name!==expected.protected_name)return false;

        if(expected.geometry_type &&
            data.geometry?.m_def!==expected.geometry_type)return false;

        if((expected.cleared_fields||[]).some(path=>
            present(at(data,path.split('.')))
        ))return false;

        return contains(data,fields);
    }

    function verified(data,expected){
        return data?.m_def===expected.schema&&
            data.lab_id===expected.lab_id&&
            (!expected.formula||formula(data)===expected.formula)&&
            (!expected.parent||same(
                identity(data.parent_sample),expected.parent
            ))&&
            (!expected.children||(
                data.trigger_create_substrate!==true&&
                same(
                    (data.substrates||[]).map(identity),
                    expected.children
                )
            ))&&
            (!expected.dopants||(
                Array.isArray(data.dopants)&&
                data.dopants.length===expected.dopants.length&&
                expected.dopants.every(d=>data.dopants.some(
                    a=>a.element===d.element&&contains(a,d)
                ))
            ))&&
            verifyMetadata(data,expected);
    }

    const el=id=>root.document.getElementById(id);
    const apiBase=()=>root.nomadApiBase().replace(/\/$/,'');
    const sleep=ms=>new Promise(resolve=>root.setTimeout(resolve,ms));

    async function json(url,options={}){
        const r=await root.fetch(url,{
            cache:'no-store',...options
        });

        if(!r.ok){
            const err=await r.json().catch(()=>({}));

            throw Error(
                typeof err.detail==='string'
                    ?err.detail:'HTTP '+r.status
            );
        }

        return r.json();
    }

    async function archive(id){
        const r=await json(
            apiBase()+'/entries/'+encodeURIComponent(id)+'/archive'
        );

        const a=r.data?.archive||r.archive;

        if(!a?.data)throw Error('Archive unavailable: '+id);

        return a;
    }

    async function makePlan(body){
        return json('api/batch-repair/preview',{
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify(body)
        });
    }

    async function applyPlan(plan,status,onProgress=()=>{}){
        const entries=plan.entries.filter(e=>e.content!==null);
        const done=[];

        for(const row of entries){
            try{
                onProgress(
                    done.length,
                    entries.length,
                    'Saving '+(done.length+1)+' / '+entries.length+'…'
                );
                status.textContent=
                    'Saving '+(done.length+1)+' / '+entries.length+
                    ': '+row.lab_id;

                const parts=row.mainfile.split('/');
                const filename=parts.pop();
                const path=parts.map(encodeURIComponent).join('/');

                const form=new FormData();

                form.append(
                    'file',
                    new Blob([row.content],{
                        type:'application/octet-stream'
                    }),
                    filename
                );

                const params=new URLSearchParams({
                    overwrite_if_exists:'true',
                    entry_hash:row.entry_hash,
                    wait_for_processing:'true',
                    trigger_processing:'true',
                    auto_decompress:'false'
                });

                await json(
                    apiBase()+'/uploads/'+
                    encodeURIComponent(row.upload_id)+
                    '/raw/'+path+'?'+params,
                    {method:'PUT',body:form}
                );

                status.textContent=
                    'Verifying '+(done.length+1)+' / '+entries.length+
                    ': '+row.lab_id;

                onProgress(
                    done.length,
                    entries.length,
                    'Verifying '+(done.length+1)+' / '+entries.length+'…'
                );

                let ok=false;

                for(let attempt=0;attempt<25;attempt++){
                    const a=await archive(row.entry_id).catch(()=>null);

                    if(
                        a&&
                        (!a.metadata?.upload_id||
                            a.metadata.upload_id===row.upload_id)&&
                        verified(a.data,row.expected)
                    ){
                        ok=true;
                        break;
                    }

                    await sleep(1000);
                }

                if(!ok){
                    throw Error('Processed archive could not be verified.');
                }

                done.push(row.lab_id);

                onProgress(
                    done.length,
                    entries.length,
                    done.length+' / '+entries.length+' verified'
                );

            }catch(error){
                throw Error(
                    'Verified '+done.length+' / '+entries.length+
                    ' writes. Stopped at '+row.lab_id+': '+error.message+
                    '. Inspect NOMAD before retrying. Completed: '+
                    done.join(', ')
                );
            }
        }

        return done.length;
    }

    let reports=[],selected=null,plan=null;
    let busy=false,version=0,loading=false,loadedBatch=null;

    async function loadLifecycle(){
        if(root.PdiSampleLifecycle?.auditBatchParents){
            return root.PdiSampleLifecycle;
        }

        await new Promise((resolve,reject)=>{
            const s=root.document.createElement('script');
            const base=apiBase().replace(/\/api\/v1$/,'');

            s.src=base+
                '/dashboards/pdi-lab/static/sample_lifecycle.js?v=batch-repair-1';

            s.onload=resolve;
            s.onerror=()=>reject(Error('Batch audit script unavailable.'));

            root.document.head.appendChild(s);
        });

        if(!root.PdiSampleLifecycle?.auditBatchParents){
            throw Error('Install the Batch reference audit patch first.');
        }

        return root.PdiSampleLifecycle;
    }

    async function audit(){
        const L=await loadLifecycle();

        const [batches,children,cuts]=await Promise.all([
            L.query(apiBase(),L.BATCH,L.fields([
                'name','lab_id','number_of_substrates',
                'substrates','components'
            ])),
            L.query(apiBase(),L.SUBSTRATE,L.fields([
                'name','lab_id','parent_sample','components'
            ])),
            L.query(apiBase(),L.CUT,L.fields(['children_samples']))
        ]);

        return L.auditBatchParents(batches,children,cuts)
            .sort((a,b)=>a.name.localeCompare(
                b.name,undefined,{numeric:true}
            ));
    }

    function showReports(preferred){
        const select=el('repairBatchSelect');
        const all=el('repairAllBatches').checked;

        select.replaceChildren(
            new Option('Select substrate batch…','')
        );

        for(const report of reports){
            const count=report.rows.filter(
                r=>r.sample&&!formula(r.sample.data)
            ).length;

            if(
                !all&&!count&&formula(report.batch.data)&&
                report.batchId!==preferred
            )continue;

            const label=report.name+' · '+report.listed+
                ' children · '+count+' unspecified'+
                (report.complete?'':' · review membership');

            select.add(new Option(label,report.batchId));
        }

        if(preferred&&[...select.options].some(o=>o.value===preferred)){
            select.value=preferred;
        }
    }

    let repairPreviewing=false;

    function repairReady(){
        return Boolean(
            selected?.complete &&
            loadedBatch===selected.batchId &&
            originalForm
        );
    }

    function syncRepairButtons(){
        const unavailable=
            !repairReady()||busy||loading||repairPreviewing;

        el('saveButton').disabled=unavailable;

        const previewButton=root.document.querySelector(
            'button[onclick="previewArchive()"]'
        );

        if(previewButton){
            previewButton.disabled=unavailable;
        }
    }

    function resetRepairProgress(){
        const progress=el('repairWriteProgress');

        if(progress){
            progress.style.display='none';
            progress.removeAttribute('value');
        }
    }

    function setRepairProgress(done,total,message){
        const button=el('saveButton');
        button.textContent=message;

        const progress=el('repairWriteProgress');

        if(progress){
            progress.style.display='block';

            if(Number.isFinite(total)&&total>0){
                progress.max=total;
                progress.value=done;
            }else{
                progress.removeAttribute('value');
            }
        }
    }

    async function showOriginalUpload(report){
        const field=el('repairOriginalUpload');
        if(!field)return;

        const uid=report?.batch?.upload_id;

        field.value=uid||'Select a batch first';
        field.title=uid||'';

        if(!uid)return;

        try{
            const response=await json(
                apiBase()+'/uploads/'+encodeURIComponent(uid)
            );

            if(selected!==report)return;

            const upload=response.data||response;
            const name=upload.upload_name;

            field.value=name
                ?name+' ('+uid+')'
                :uid;

        }catch(error){
            // The original upload identity is still shown.
            // Write permissions are checked during plan creation.
            if(selected===report){
                field.value=uid;
            }
        }
    }

    function invalidate(){
        plan=null;
        ++version;

        syncRepairButtons();

        if(repairReady()&&!busy&&!loading){
            el('saveStatus').textContent=
                'Unsaved changes. Click Save changes to validate and save.';
        }
    }

    async function selectBatch(){
        // Parent reference repair requires explicit consent
        // for every selected batch.
        el('repairLinkParents').checked=false;

        loadedBatch=null;
        originalForm=null;
        invalidate();

        resetRepairProgress();
        el('saveButton').textContent='Save changes to batch & all children';
        clearProtectedIdentity();
        editedGroups.clear();
        crystalAuto = false;
        storedCrystalId = null;

        const token=version;

        selected=reports.find(
            r=>r.batchId===el('repairBatchSelect').value
        )||null;

        void showOriginalUpload(selected);

        el('childPreview').replaceChildren();
        el('archiveJson').textContent='No repair preview yet.';

        if(!selected){
            el('saveStatus').textContent='Select a batch.';
            return;
        }

        const report=selected;

        el('batchPreview').textContent=report.name;

        for(const r of report.rows){
            const item=root.document.createElement('div');
            item.className='preview-item';

            item.textContent=r.name+' · '+
                (formula(r.sample?.data)||'formula missing')+
                ' · '+r.state;

            el('childPreview').appendChild(item);
        }

        if(!report.complete){
            el('saveStatus').textContent=
                'Incomplete or conflicting membership. No write permitted.';
            return;
        }

        try{
            loading=true;

            el('repairBatchSelect').disabled=true;
            el('repairAllBatches').disabled=true;

            el('saveStatus').textContent=
                'Loading existing batch properties…';

            const a=await archive(report.batchId);

            if(token!==version)return;

            if(a.data.m_def!==BATCH){
                throw Error('Wrong batch archive.');
            }

            const children=[];

            for(let offset=0;offset<report.rows.length;offset+=6){
                if(token!==version)return;

                const page=await Promise.all(
                    report.rows.slice(offset,offset+6)
                        .map(r=>archive(r.childId))
                );

                if(token!==version)return;

                for(const child of page){
                    if(
                        child.data.m_def!==
                        'pdi_nomad_plugin.mbe.materials.SubstrateMbe'
                    ){
                        throw Error('Unexpected child archive schema.');
                    }

                    children.push(child.data);
                }

                el('saveStatus').textContent=
                    'Loading existing child properties: '+
                    children.length+'/'+report.listed;
            }

            const {result,suggested,conflicts}=
                prefillProperties(a.data,children);

            root.resetForm();

            for(const id of ['radius_mm','sector_angle_deg']){
                el(id).value='';
            }

            root.pdiIntakeApplyRepairData(result);

            if(!result.crystal_properties?.bravais_lattices){
                el('phys_bravais').value='';
            }

            if(!result.electronic_properties?.conductivity_type){
                el('phys_conductivity').value='';
            }

            const hkl=result.crystal_properties
                ?.surface_orientation?.hkl_reciprocal;

            const direction=result.crystal_properties
                ?.miscut?.cartesian_miscut
                ?.reference_orientation?.hkl_reciprocal;

            for(const [ids,values] of [
                [['h_index','k_index','l_index'],hkl],
                [['u_index','v_index','w_index'],direction]
            ]){
                for(const [i,key] of [
                    'h_index','k_index','l_index'
                ].entries()){
                    if(Number.isInteger(values?.[key])){
                        el(ids[i]).value=values[key];
                    }
                }
            }

            const crystalInput = el('repairCrystalIdInput');

            storedCrystalId = a.data.crystal_id || null;
            crystalInput.value = result.crystal_id || '';
            crystalInput.readOnly = false;

            crystalAuto = !result.crystal_id;

            syncCrystalId();
            el('delivery_date').value=String(
                result.delivery_date||''
            ).slice(0,10);

            el('notes').value=result.description||'';
            el('count').value=report.listed;
            el('count').disabled=true;

            el('batchPreview').textContent=report.name;

            const image=a.data.substrate_image||a.data.image;

            el('repairSourceInfo').textContent=
                'Existing batch values loaded. '+
                (suggested.length
                    ?'Suggested from agreeing child values: '+
                        suggested.join('; ')+'. ':'')+
                (conflicts.length
                    ?'Different child values, left blank: '+
                        conflicts.join('; ')+'. ':'')+
                (image?'Existing image: '+image+'. ':'')+
                (a.data.information_sheet
                    ?'Existing information sheet: '+
                        a.data.information_sheet+'. ':'');

            originalForm = captureOriginalForm();

            showProtectedIdentity(a,report);

            loadedBatch=report.batchId;
            invalidate();

            el('saveStatus').textContent=
                'Existing values loaded. Edit the fields and click Save changes.';

        }catch(e){
            if(token===version)el('saveStatus').textContent=e.message;
        }finally{
            loading=false;

            el('repairBatchSelect').disabled=false;
            el('repairAllBatches').disabled=false;

            syncRepairButtons();
        }
    }

    function bodyFor(report){
        if(!report?.complete ||
            loadedBatch!==report.batchId ||
            !originalForm){
            throw Error('Load the complete, verified batch first.');
        }

        const properties = formPayload(true);

        const fields = automaticFields(properties,editedGroups);

        const changes = correctionSelection(
            properties,
            originalForm,
            fields,
            'all'
        );

        const link_parents = el('repairLinkParents').checked;

        if(!fields.length && !link_parents && !changes.clear_fields.length){
            throw Error('Complete properties or select parent references.');
        }

        return {
            upload_id:report.batch.upload_id,
            batch_entry_id:report.batchId,
            child_ids:report.rows.map(r=>r.childId),
            fields,
            link_parents,
            properties,
            ...changes
        };
    }


    function formatProperty(path,value){
        if(value===null||value===undefined)return '(empty)';

        if(path==='components'&&Array.isArray(value)){
            return value.map(c=>
                c?.pure_substance?.molecular_formula || JSON.stringify(c)
            ).join(' + ');
        }

        if(path==='geometry'&&typeof value==='object'){
            const dimensions = ['width','length','radius','height']
                .filter(key=>typeof value[key]==='number')
                .map(key=>key+'='+Number(
                    (value[key]*1000).toPrecision(8)
                )+' mm');

            if(value.central_angle!=null){
                dimensions.push('angle='+value.central_angle+'°');
            }

            return [
                String(value.m_def||'Geometry').split('.').pop(),
                ...dimensions
            ].join(', ');
        }

        return typeof value==='object'
            ? JSON.stringify(value)
            : String(value);
    }

    function displayPlan(p){
        const total = p.entries.reduce(
            (n,e)=>n+(e.metadata_corrections||[]).length,0
        );

        el('archiveJson').textContent = p.entries.map(e=>{
            const lines = [e.lab_id];

            for(const change of e.metadata_corrections||[]){
                lines.push(
                    '  '+change.field+': '+
                    formatProperty(change.field,change.old)+
                    ' → '+
                    formatProperty(change.field,change.new)
                );

                if(change.raw_old!==undefined){
                    lines.push(
                        '    Original raw value: '+
                        formatProperty(change.field,change.raw_old)
                    );
                }
            }

            if(e.added.length){
                lines.push('  Add: '+e.added.join(', '));
            }

            if(e.kept.length){
                lines.push('  Kept: '+e.kept.join(', '));
            }

            if(!e.content){
                lines.push('  No write required');
            }

            return lines.join('\n');
        }).join('\n\n');

        el('saveStatus').textContent =
            p.writes+' existing entries will be updated. '+
            total+' explicit metadata changes. '+
            'Original archive identities retained.';

        syncRepairButtons();
    }


    async function preview(){
        if(busy||loading||repairPreviewing)return;

        const status=el('saveStatus');

        if(!repairReady()){
            status.textContent='Select and fully load a batch first.';
            return;
        }

        invalidate();

        const token=version;

        repairPreviewing=true;
        syncRepairButtons();

        status.textContent='Preparing read-only repair preview…';

        try{
            const p=await makePlan(bodyFor(selected));

            if(token!==version)return;

            plan=p;
            displayPlan(p);

        }catch(e){
            if(token===version){
                status.textContent='Preview failed: '+e.message;
            }
        }finally{
            repairPreviewing=false;
            syncRepairButtons();
        }
    }

    function confirmRepairChanges(message){
        return new Promise(resolve=>{
            const doc=root.document;
            const box=doc.createElement('div');

            box.id='repairInlineConfirm';
            box.style.cssText=
                'margin:10px 0;padding:12px;border:1px solid #1976d2;'+
                'border-radius:5px;background:#eef5fd;';

            const heading=doc.createElement('strong');
            heading.textContent='Confirm metadata correction';

            const text=doc.createElement('p');
            text.textContent=message;
            text.style.margin='8px 0';

            const buttons=doc.createElement('div');

            buttons.style.cssText=
                'display:flex;gap:8px;flex-wrap:wrap;';

            const yes=doc.createElement('button');
            yes.type='button';
            yes.className='primary';
            yes.textContent='Confirm and update';

            const no=doc.createElement('button');
            no.type='button';
            no.className='secondary';
            no.textContent='Cancel';

            function finish(accepted){
                yes.disabled=true;
                no.disabled=true;
                box.remove();
                resolve(accepted);
            }

            yes.onclick=()=>finish(true);
            no.onclick=()=>finish(false);

            buttons.append(yes,no);

            box.append(heading,text,buttons);

            el('saveStatus').insertAdjacentElement(
                'afterend',box
            );

            box.scrollIntoView({
                behavior:'smooth',
                block:'nearest'
            });
        });
    }

    async function save(){
        if(busy)return;

        const button=el('saveButton');
        const status=el('saveStatus');

        if(loading||repairPreviewing||!repairReady()){
            status.textContent=
                'Please wait until the selected batch is fully loaded.';
            return;
        }

        busy=true;
        syncRepairButtons();

        button.setAttribute('aria-busy','true');

        setRepairProgress(0,null,'Preparing changes…');

        status.textContent=
            'Checking requested changes. Please wait…';

        const controls=[...root.document.querySelectorAll(
            'input,select,textarea'
        )];

        const disabled=controls.map(c=>c.disabled);
        controls.forEach(c=>c.disabled=true);

        let writeAttempted=false;
        let finalLabel='Save changes to batch & all children';

        try{
            const body=bodyFor(selected);

            // Automatically create a verified plan if the user
            // has not manually clicked Preview changes.
            let current=plan;

            if(!current){
                current=await makePlan(body);
                plan=current;
                displayPlan(current);
            }

            if(!current.writes){
                status.textContent=
                    'No changes required. Nothing was written to NOMAD.';
                return;
            }

            const correctionCount=current.entries.reduce(
                (n,e)=>n+(e.metadata_corrections||[]).length,0
            );

            button.textContent='Confirm changes…';

            status.textContent=
                'Prepared '+current.writes+
                ' updates. Review and confirm the changes.';

            // Allow pending preview/status changes to be rendered.
            await sleep(0);

            if(!await confirmRepairChanges(
                'Update '+current.writes+' existing entries? '+
                correctionCount+' explicit metadata corrections. '+
                'Edited properties will be applied to the batch and all directly referenced children. '+
                'Different existing values of edited properties will also be corrected. '+
                'Existing archive identities and references are protected.'
            )){
                status.textContent=
                    'Cancelled. No changes were written to NOMAD.';
                return;
            }

            setRepairProgress(0,null,'Rechecking batch…');

            status.textContent=
                'Rechecking batch membership and current entry hashes. Please wait…';

            const freshAudit=await audit();

            const r=freshAudit.find(
                x=>x.batchId===body.batch_entry_id
            );

            if(
                !r?.complete||
                !same(r.rows.map(x=>x.childId),body.child_ids)
            ){
                throw Error(
                    'Batch membership changed. Reload the page.'
                );
            }

            const fresh=await makePlan(body);

            if(fresh.fingerprint!==current.fingerprint){
                throw Error(
                    'Entries or input changed. Review the new preview before saving.'
                );
            }

            writeAttempted=true;

            const n=await applyPlan(
                fresh,
                status,
                setRepairProgress
            );

            setRepairProgress(n,n,'Saved');

            status.textContent=
                'Success: '+n+' / '+fresh.writes+
                ' existing entries updated and verified. Refresh Inventory.';

            finalLabel='Saved';
            plan=null;

            // Prevent repeat submission using the old form snapshot.
            loadedBatch=null;

        }catch(e){
            status.textContent='Repair stopped: '+e.message;
            plan=null;

            if(writeAttempted){
                // Some archives may already have been written.
                // Require a fresh read before another save attempt.
                loadedBatch=null;
                finalLabel='Reload batch to continue';

                status.textContent+=
                    ' Inspect NOMAD and reload the batch before retrying.';
            }
        }finally{
            busy=false;

            controls.forEach(
                (c,i)=>c.disabled=disabled[i]
            );

            button.removeAttribute('aria-busy');
            button.textContent=finalLabel;

            if(!writeAttempted){
                resetRepairProgress();
            }

            syncRepairButtons();
        }
    }

    async function linkNewBatch(options){
        const batch=options.entries.find(
            e=>e.mainfile===options.batchFile
        );

        const children=options.entries.filter(
            e=>e.mainfile!==options.batchFile
        );

        if(!batch||children.length!==options.count){
            throw Error(
                'Generated batch/child entry IDs could not be verified.'
            );
        }

        const plan=await makePlan({
            upload_id:options.uploadId,
            batch_entry_id:batch.entry_id,
            child_ids:children.map(e=>e.entry_id),
            fields:[],
            link_parents:true,
            properties:null
        });

        return applyPlan(plan,options.statusElement);
    }


    const IDENTITY_FIELDS = [
        ['LabId','Historical Lab ID'],
        ['Name','Existing name'],
        ['EntryId','NOMAD Entry ID'],
        ['UploadId','Upload ID'],
        ['File','Original archive filename'],
        ['Children','Number of existing children'],
        ['Parent','Existing parent reference']
    ];

    function clearProtectedIdentity(){
        for(const [key] of IDENTITY_FIELDS){
            const field = el('repairProtected'+key);
            if(field)field.value='';
        }
    }

    function showProtectedIdentity(archive,report){
        const values = {
            LabId:archive.data.lab_id,
            Name:archive.data.name,
            EntryId:report.batchId,
            UploadId:report.batch.upload_id,
            File:archive.metadata?.mainfile||report.batch.mainfile,
            Children:report.listed,
            Parent:archive.data.parent_sample?.reference
        };

        for(const [key] of IDENTITY_FIELDS){
            const field = el('repairProtected'+key);

            if(field){
                field.value = values[key]??'—';
                field.title = field.value;
            }
        }
    }

    async function init(){
        const params=new URLSearchParams(root.location.search);

        if(params.get('repair')!=='1')return;

        root.document.querySelector('h1').textContent=
            'Redefine substrate properties';

        const cards=root.document.querySelectorAll('.layout > .card');

        if(cards.length>=3){
            cards[0].hidden=true;
            cards[0].style.display='none';

            cards[0].parentElement.style.gridTemplateColumns=
                'repeat(auto-fit,minmax(320px,1fr))';

            cards[2].querySelector('h2').textContent=
                'Batch repair preview';
        }

        const intro=root.document.querySelector('.page > p');

        if(intro){
            intro.textContent=
                'Add missing information to an existing batch and its verified children.';
        }

        const checkinParents=el('checkinLinkParentsWrap');

        if(checkinParents){
            checkinParents.style.display='none';
        }

        const target=el('targetUpload');

        target.hidden=true;
        target.disabled=true;

        const label=root.document.querySelector(
            'label[for="targetUpload"]'
        );

        if(label){
            label.hidden = true;
            label.style.display = 'none';
        }

        target.style.display = 'none';

        el('uploadStatus').hidden=true;

        const panel=root.document.createElement('div');

        panel.innerHTML=
            '<label for="repairBatchSelect">Existing substrate batch</label>'+
            '<select id="repairBatchSelect" disabled></select>'+
            '<label><input id="repairAllBatches" type="checkbox"> Show all batches</label>'+
            '<label for="repairOriginalUpload">Original upload (read-only)</label>'+
            '<input id="repairOriginalUpload" type="text" disabled value="Select a batch first">'+
            '<p id="repairSourceInfo" class="small" role="status"></p>'+
            '<label style="display:block">'+
            '<input type="checkbox" id="repairLinkParents"> '+
            'Add parent batch reference to children</label>'+
            '<p class="small">Complete the properties on the left. '+
            'Edited properties can be corrected. Clearing an existing field removes it after confirmation. Original archive identities are protected.</p>';

        target.parentElement.insertBefore(panel,target);



        const locked = root.document.createElement('fieldset');

        locked.style.cssText =
            'margin:10px 0;padding:8px;border:1px solid #cbd5e1;'+
            'background:#f5f6f8;border-radius:6px;';

        const legend = root.document.createElement('legend');

        legend.textContent = 'Protected identity and references';

        locked.appendChild(legend);

        locked.disabled = true;

        for(const [key,title] of IDENTITY_FIELDS){
            const label = root.document.createElement('label');
            const input = root.document.createElement('input');

            input.id = 'repairProtected'+key;
            input.disabled = true;
            input.readOnly = true;

            input.style.cssText =
                'background:#e8ebef;color:#606873;'+
                'font-size:12px;padding:4px 6px;cursor:not-allowed;';

            label.textContent = title;
            label.htmlFor = input.id;

            label.style.cssText =
                'font-size:11px;margin:4px 0 2px;color:#667085;';

            locked.append(label,input);
        }

        panel.appendChild(locked);

        const count = el('count');
        count.disabled = true;
        count.style.background = '#e8ebef';
        count.style.color = '#606873';

        const dopantRows = el('pdiDopantRows');

        if(dopantRows && root.MutationObserver){
            new root.MutationObserver(()=>{
                if(!busy && !loading && loadedBatch)invalidate();
            }).observe(dopantRows,{childList:true,subtree:true});
        }


        const crystalLabel = root.document.querySelector(
            'label[for="crystal_id"]'
        );

        if(crystalLabel){
            crystalLabel.textContent = 'Crystal ID';
            crystalLabel.htmlFor = 'repairCrystalIdInput';
        }

        const automaticId = el('crystal_id_display');
        automaticId.style.display = 'none';

        const crystalInput = root.document.createElement('input');
        crystalInput.id = 'repairCrystalIdInput';
        crystalInput.readOnly = true;

        automaticId.insertAdjacentElement('afterend',crystalInput);

        const crystalHint = root.document.createElement('p');
        crystalHint.id = 'repairCrystalHint';
        crystalHint.className = 'small';

        crystalInput.insertAdjacentElement('afterend',crystalHint);

        const calculatedButton = root.document.createElement('button');

        calculatedButton.id = 'repairUseCalculatedId';
        calculatedButton.type = 'button';
        calculatedButton.className = 'secondary';
        calculatedButton.style.display = 'none';
        calculatedButton.style.fontSize = '12px';
        calculatedButton.style.padding = '4px 8px';

        calculatedButton.addEventListener('click',()=>{
            if(busy || loading || !loadedBatch)return;

            const value = el('crystal_id').value.trim();

            if(!value)return;

            crystalAuto = false;
            crystalInput.value = value;

            editedGroups.add('crystal_id');

            syncCrystalId();
            invalidate();
        });

        crystalHint.insertAdjacentElement(
            'afterend', calculatedButton
        );

        for(const input of panel.querySelectorAll('input[type=checkbox]')){
            input.style.width='auto';
        }

        el('saveButton').textContent='Save changes to batch & all children';
        el('saveButton').disabled=true;

        el('saveButton').onclick=function(event){
            event.preventDefault();

            if(busy)return;

            el('saveStatus').textContent=
                'Save requested. Checking batch properties…';

            save().catch(error=>{
                busy=false;

                const button=el('saveButton');

                button.removeAttribute('aria-busy');

                button.textContent=
                    'Save changes to batch & all children';

                el('saveStatus').textContent=
                    'Save failed: '+error.message;

                syncRepairButtons();
            });
        };


        const progress=root.document.createElement('progress');

        progress.id='repairWriteProgress';
        progress.setAttribute('aria-label','Batch correction progress');
        progress.style.width='100%';
        progress.style.height='10px';
        progress.style.display='none';
        progress.style.margin='8px 0';

        const status=el('saveStatus');
        status.setAttribute('role','status');
        status.setAttribute('aria-live','polite');
        status.insertAdjacentElement('beforebegin',progress);
        el('count').disabled=true;

        const previewButton=root.document.querySelector(
            'button[onclick="previewArchive()"]'
        );

        if(previewButton)previewButton.textContent='Preview changes';

        el('saveStatus').textContent=
            'Checking visible batches and their children…';

        el('repairBatchSelect').addEventListener('change',selectBatch);

        el('repairAllBatches').addEventListener('change',()=>{
            const old=el('repairBatchSelect').value;

            showReports(old);

            if(el('repairBatchSelect').value!==old){
                selectBatch();
            }
        });

        for(const event of ['input','change']){
            root.document.addEventListener(event,e=>{
                if(
                    !busy&&!loading&&
                    e.target.id!=='repairBatchSelect'&&
                    e.target.id!=='repairAllBatches'
                ){
                    markChangedField(e.target);
                    invalidate();
                }
            });
        }

        try{
            reports=await audit();

            showReports(params.get('batch'));

            el('repairBatchSelect').disabled=false;

            el('saveStatus').textContent=
                'Select a batch. All directly referenced children are included.';

            if(el('repairBatchSelect').value){
                await selectBatch();
            }

        }catch(e){
            el('saveStatus').textContent=
                'Batch lookup failed: '+e.message;
        }
    }

    if(root?.document){
        root.document.addEventListener('DOMContentLoaded',init);
    }

    return {
        preview,
        save,
        linkNewBatch,
        verified,
        identity,
        prefillProperties,
        automaticFields,
        correctionSelection
    };
});
