const test = require('node:test');
const assert = require('node:assert/strict');
const {build, SUBSTRATE, STACK, refId, query} = require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_lifecycle.js');
const ref = id => ({reference: '../uploads/u/archive/' + id + '#data'});
const sample = (id, m_def, fields = {}) => ({entry_id:id, data:{m_def, lab_id:id, ...fields}});
const geom = {width:0.01, length:0.01, height:0.00075};
test('five holder positions map to independent growth outputs, not a shared wafer or a name prefix', () => {
    const samples = [], positions = [], outputs = [];
    for (const pos of ['A','B','C','D','E']) {
        samples.push(sample('input'+pos, SUBSTRATE, {geometry:geom}),
            sample('growth'+pos, STACK, {lab_id:'M84315_'+pos, substrate:ref('input'+pos)}));
        positions.push({name:pos, substrate:ref('input'+pos)});
        outputs.push(ref('growth'+pos));
    }
    samples.push(sample('unrelated', STACK, {lab_id:'M84315_F', geometry:geom}));
    const lifecycle = build(samples,
        [{data:{lab_id:'M84315', datetime:'2026-01-02', substrate_holder:ref('h'), samples:outputs}}],
        [{entry_id:'h',data:{positions}}], []);
    for (const pos of ['A','B','C','D','E']) {
        assert.deepEqual([...lifecycle.ancestry('growth'+pos)], ['growth'+pos,'input'+pos]);
        assert.equal(lifecycle.available(lifecycle.byId.get('input'+pos)),false);
        assert.equal(lifecycle.available(lifecycle.byId.get('growth'+pos)),true);
        assert.equal(lifecycle.isStartingStack('growth'+pos),false);
        assert.deepEqual(lifecycle.growthRunsFor('growth'+pos), ['M84315']);
        assert.deepEqual(lifecycle.rootFields(lifecycle.byId.get('growth'+pos)).geometry,geom);
    }
    assert.equal(lifecycle.isStartingStack('unrelated'),true);
    assert.deepEqual(lifecycle.growthRunsFor('unrelated'), []);
    assert.equal(lifecycle.sampleCategory(lifecycle.byId.get('unrelated')), STACK);
    assert.equal(lifecycle.sampleCategory(lifecycle.byId.get('inputA')), SUBSTRATE);
    assert.equal(lifecycle.sampleCategory(lifecycle.byId.get('growthA')), 'growth_sample');
});
test('cut, grow, overgrow, cut again: only physical leaves selectable', () => {
    const samples = [
        sample('wafer',SUBSTRATE,{geometry:{width:.02,length:.02}}),
        sample('child',SUBSTRATE,{geometry:geom,parent_sample:ref('wafer')}),
        sample('first',STACK,{lab_id:'G1_A',substrate:ref('child'),grown:true}),
        sample('second',STACK,{lab_id:'G2_A',substrate:ref('child')}),
        sample('cut1',STACK,{geometry:{width:.005,length:.005},parent_sample:ref('second')}),
        sample('cut2',STACK,{parent_sample:ref('second')})
    ];
    const lifecycle = build(samples,[
        {data:{lab_id:'G1',datetime:'2026-01-03',substrate_holder:ref('h1'),samples:[ref('first')]}},
        {data:{lab_id:'G2',datetime:'2026-01-05',substrate_holder:ref('h2'),samples:[ref('second')]}}
    ],[
        {entry_id:'h1',data:{positions:[{name:'A',substrate:ref('child')}]}},
        {entry_id:'h2',data:{positions:[{name:'A',substrate:ref('first')}]}}
    ],[
        {data:{datetime:'2026-01-02',parent_sample:ref('wafer'),children_samples:[ref('child')]}},
        {data:{datetime:'2026-01-06',parent_sample:ref('second'),children_samples:[ref('cut1'),ref('cut2')]}}
    ]);
    assert.deepEqual(samples.filter(lifecycle.available).map(x=>x.entry_id),['cut1','cut2']);
    assert.deepEqual([...lifecycle.ancestry('cut1')],['cut1','second','first','child','wafer']);
    assert.equal(lifecycle.isStartingStack('cut1'),false);
    assert.deepEqual(lifecycle.growthRunsFor('cut1'), ['G2', 'G1']);
    assert.equal(lifecycle.sampleCategory(lifecycle.byId.get('cut1')), 'growth_sample');
    assert.equal(lifecycle.historyApplies('cut1','first','2026-01-04'),true);
    assert.equal(lifecycle.historyApplies('cut1','first','2026-01-06'),false);
    assert.equal(lifecycle.historyApplies('cut1','cut2','2026-01-04'),false);
    assert.equal(lifecycle.rootFields(lifecycle.byId.get('cut2')).geometry,null);
});
test('legacy tags and cut parent without generated child remain unavailable; grown stack alone remains usable', () => {
    const samples = [sample('old',SUBSTRATE,{tags:['grown']}),sample('cut',SUBSTRATE),
        sample('stack',STACK,{grown:true})];
    const lifecycle = build(samples,[],[],[{data:{parent_sample:ref('cut')}}]);
    assert.deepEqual(samples.filter(lifecycle.available).map(x=>x.entry_id),['stack']);
    assert.equal(refId(ref('abc')),'abc');
    assert.equal(refId('not a ref'),null);
});
test('pagination follows next cursor and rejects incomplete response', async () => {
    const old = global.fetch;
    let requests = [];
    global.fetch = async (_, req) => {
        requests.push(JSON.parse(req.body));
        const first = requests.length === 1;
        return {ok:true,json:async()=>({
            data:[{entry_id:first?'a':'b',archive:{data:{m_def:STACK},metadata:{upload_id:'u'}}}],
            pagination:first?{next_page_after_value:'next'}:{}
        })};
    };
    try {
        const rows = await query('/api/v1',STACK);
        assert.deepEqual(rows.map(x=>x.entry_id),['a','b']);
        assert.equal(requests[1].pagination.page_after_value,'next');
        global.fetch = async()=>({ok:true,json:async()=>({data:[{entry_id:'bad',archive:{}}]})});
        await assert.rejects(query('/api/v1',STACK),/Missing sample provenance/);
    } finally {global.fetch=old;}
});
test('direct parent link and legacy growth provenance agree without double counting', () => {
    const samples = [
        sample('first', STACK, {lab_id:'G1_A', geometry:geom}),
        sample('second', STACK, {lab_id:'G2_B', parent_sample:ref('first')})
    ];
    const experiments = [
        {data:{lab_id:'G1',samples:[ref('first')]}},
        {data:{lab_id:'G2',substrate_holder:ref('h'),samples:[ref('second')]}}
    ];
    const holders = [
        {entry_id:'h',data:{positions:[{name:'B',substrate:ref('first')}]}}
    ];
    const lifecycle = build(samples, experiments, holders, []);
    assert.deepEqual([...lifecycle.parents.get('second')], ['first']);
    assert.deepEqual(lifecycle.growthRunsFor('second'), ['G2','G1']);
    assert.equal(lifecycle.available(samples[0]), false);
    assert.equal(lifecycle.available(samples[1]), true);
    assert.deepEqual(lifecycle.rootFields(samples[1]).geometry, geom);
    // The explicit parent also works if the old holder is not loaded.
    const partial = build(samples, experiments, [], []);
    assert.deepEqual(partial.growthRunsFor('second'), ['G2','G1']);
    assert.equal(partial.available(samples[0]), false);
});
test('Sample Database navigation loads the actual dashboard route', () => {
    const fs = require('node:fs');
    const vm = require('node:vm');
    const frame = {
        dataset:{app:'sample_database'},
        classList:{toggle() {}},
        addEventListener() {},
        src:'about:blank'
    };
    const location = new URL('https://example.test/nomad-oasis/dashboards/pdi-lab/#sample_database');
    const window = {location, addEventListener() {}};
    window.self = window.top = window.parent = window;
    const element = {addEventListener() {}, classList:{add() {},remove() {}}, style:{setProperty() {}}};
    const document = {
        querySelectorAll(selector) { return selector === '.app-frame' ? [frame] : []; },
        getElementById() { return element; },
        documentElement:element,
        addEventListener() {}
    };
    const script = fs.readFileSync(
        require('node:path').join(__dirname,
            '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/app.js'), 'utf8');
    vm.runInNewContext(script,{window,document,URL});
    assert.equal(frame.src, 'https://example.test/nomad-oasis/dashboards/pdi-lab/samples?pdi_lab=1');
});
test('Processing extracts only extended charge IDs and inherits them through sample ancestry', () => {
    const fs = require('node:fs');
    const vm = require('node:vm');
    const source = fs.readFileSync(require('node:path').join(__dirname,
        '../../src/pdi_nomad_plugin/mbe/processing/static/app.js'), 'utf8');
    const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
    const base = sample('base', SUBSTRATE, {charge_id:'3202-0285-24_P99309'});
    const grown = sample('grown', STACK, {lab_id:'m8002_A', substrate:ref('base')});
    const child = sample('child', STACK, {parent_sample:ref('grown')});
    const context = vm.createContext({
        sampleLifecycle:build([base, grown, child], [], [], []),
        PdiSampleLifecycle:{refId}
    });
    vm.runInContext(section('function extendedChargeId(', 'async function loadSubstrates('), context);
    for (const entry of [base, grown, child]) {
        assert.deepEqual(Array.from(context.processingExtendedChargeIds(entry)), ['P99309']);
    }
    assert.equal(context.extendedChargeId('0228-0025-25_B3320'), 'B3320');
    assert.equal(context.extendedChargeId('0228_0025_25_Mn2276'), 'Mn2276');
    assert.equal(context.extendedChargeId('Mn-2276'), 'Mn2276');
    assert.equal(context.extendedChargeId('0228/0025/25'), '');
    assert.equal(context.extendedChargeId('0228_0025_25'), '');
    assert.equal(context.extendedChargeId(''), '');
});

test('Charge dropdown contains only unique extended IDs, respects filters and preselects incoming sample', () => {
    const fs = require('node:fs');
    const vm = require('node:vm');
    const source = fs.readFileSync(require('node:path').join(__dirname,
        '../../src/pdi_nomad_plugin/mbe/processing/static/app.js'), 'utf8');
    const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
    const select = {options:[], value:'', replaceChildren(...options) { this.options = options; }};
    const values = Object.fromEntries(['sampleTypeFilter', 'materialFilter',
        'sampleSizeFilter', 'orientationFilter', 'statusFilter'].map(id => [id, {value:''}]));
    values.sampleTypeFilter.value = SUBSTRATE;
    const rows = [
        {entryId:'s1', labId:'full_sample_1', extendedChargeIds:['B3320'], sampleCategory:SUBSTRATE},
        {entryId:'s2', extendedChargeIds:['b3320'], sampleCategory:SUBSTRATE},
        {entryId:'s3', extendedChargeIds:['B33201','Mn2276'], sampleCategory:SUBSTRATE},
        {entryId:'old', extendedChargeIds:['OLD123'], historical:true, sampleCategory:SUBSTRATE},
        {entryId:'g1', labId:'m8002_A', extendedChargeIds:['P99309'], sampleCategory:'growth_sample'},
        {entryId:'g2', labId:'m8002_B', extendedChargeIds:[], sampleCategory:'growth_sample'}
    ];
    const context = vm.createContext({
        document:{getElementById:id => id === 'chargeIdFilter' ? select : values[id]},
        Option:function(label, value) { this.label = label; this.value = value; },
        processingCutUnavailable:s => s.historical,
        renderSubstrates() {},
        substrates:rows
    });
    vm.runInContext(section('function matchesExtendedCharge(', 'function renderSubstrates(') +
        section('function selectIncomingSubstrate(', 'function configurePdiLabReturnButton('), context);
    context.populateChargeIds();
    assert.deepEqual(Array.from(select.options, o => o.value), ['', 'B3320', 'B33201', 'Mn2276']);
    select.value = 'B3320';
    assert.deepEqual(Array.from(context.filteredSubstrates(), r => r.entryId), ['s1', 's2']);
    assert.equal(context.selectIncomingSubstrate('g1'), true);
    assert.equal(select.value, 'P99309');
    assert.equal(rows[4].selected, true);
    assert.deepEqual(Array.from(select.options, o => o.value), ['', 'P99309']);
    assert.equal(context.selectIncomingSubstrate('g2'), true);
    assert.equal(select.value, '');
});

test('Dashboard writes growth parent to new stack only and verifies inherited layers', async () => {
    const {createClient, ref: archiveRef} = require(
        '../../src/pdi_nomad_plugin/mbe/new_mbe_experiment/static/mbe_nomad_write.js');
    const layer = {name:'old_layer', reference:archiveRef('old_upload','layer')};
    const parent = {data:{m_def:STACK, lab_id:'m8001_A', layers:[layer]}};
    const output = {data:{m_def:STACK, lab_id:'m8002_A', layers:[
        {...layer}, {name:'new_layer', reference:archiveRef('u','new_layer')}
    ]}};
    const originalParent = JSON.stringify(parent);
    const writes = [];
    const client = createClient({
        apiBase:'https://example.test/api/v1',
        wait:async () => {},
        fetch:async (url, options) => {
            if (options?.method === 'POST') {
                assert.ok(url.endsWith('/entries/output/edit'));
                const {changes} = JSON.parse(options.body);
                writes.push(...changes);
                output.data.parent_sample = changes[0].new_value;
                return {ok:true};
            }
            assert.ok(url.endsWith('/entries/output/archive'));
            return {ok:true, json:async () => ({data:{archive:structuredClone(output)}})};
        }
    });
    const input = {uploadId:'old_upload', entryId:'old_stack'};
    await client.ensureGrowthParent('output', input, parent);
    await client.ensureGrowthParent('output', input, parent);
    assert.deepEqual(writes, [{path:'data/parent_sample', action:'upsert',
        new_value:{name:'m8001_A', reference:archiveRef('old_upload','old_stack')}}]);
    assert.equal(JSON.stringify(parent), originalParent);
    await assert.rejects(client.ensureGrowthParent('output', {...input, entryId:'other'}, parent),
        /Existing growth parent differs/);
    output.data.layers.shift();
    await assert.rejects(client.ensureGrowthParent('output', input, parent), /Inherited layer references differ/);
    await client.ensureGrowthParent('output', input, {data:{m_def:SUBSTRATE}});
    assert.equal(writes.length, 1);
});

test('Compact lifecycle queries preserve graph, geometry and availability fields', async () => {
    const {load, EXP, HOLDER, CUT} = require(
        '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_lifecycle.js');
    const oldFetch = global.fetch;
    const requests = [];
    const input = sample('input', SUBSTRATE, {geometry:geom, charge_id:'P99309', tags:['processed']});
    const stack = sample('output', STACK, {lab_id:'G1_A', substrate:ref('input')});
    const fixtures = {
        [SUBSTRATE]:[input],
        [STACK]:[stack],
        [EXP]:[sample('run',EXP,{lab_id:'G1',samples:[ref('output')],substrate_holder:ref('holder')})],
        [HOLDER]:[sample('holder',HOLDER,{positions:[{name:'A',substrate:ref('input')}]})],
        [CUT]:[]
    };
    global.fetch = async (_, req) => {
        const body = JSON.parse(req.body);
        requests.push(body);
        const schema = body.query['section_defs.definition_qualified_name'];
        assert.notEqual(body.required.data, '*');
        return {ok:true,json:async()=>({data:fixtures[schema].map(row => ({
            entry_id:row.entry_id, archive:{metadata:{upload_id:'u',mainfile:'sample.yaml'},
                data:Object.fromEntries(Object.entries(row.data).filter(([k])=>k in body.required.data))}
        })),pagination:{}})};
    };
    try {
        const result = await load('/api/v1');
        assert.equal(requests.length,5);
        assert.equal(requests[0].required.data.layers,undefined);
        assert.equal(requests[1].required.data.layers,undefined);
        assert.equal(result.available(result.byId.get('input')),false);
        assert.deepEqual(result.rootFields(result.byId.get('output')).geometry,geom);
        assert.equal(result.rootFields(result.byId.get('output')).charge_id,'P99309');
        assert.equal(result.byId.get('input').mainfile,'sample.yaml');
    } finally { global.fetch = oldFetch; }
});

test('Indexed processing history deduplicates multi-sample references and excludes later parent treatments', () => {
    const {indexTreatments,treatmentsForSample} = require(
        '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_lifecycle.js');
    const samples = [sample('parent',SUBSTRATE),sample('child',STACK,{
        parent_sample:ref('parent'),datetime:'2026-01-03'})];
    const life = build(samples,[],[],[]);
    const before = {entryId:'before',type:'cleaning',data:{datetime:'2026-01-01',samples:[ref('parent'),ref('child'),ref('parent')]}};
    const after = {entryId:'after',type:'annealing',data:{datetime:'2026-01-04',samples:[ref('parent')]}};
    const cut = {entryId:'cut',type:'sample_cut',data:{datetime:'2026-01-03',parent_sample:ref('parent'),children_samples:[ref('child')]}};
    const index = indexTreatments([before,after,cut]);
    assert.deepEqual(index.get('parent'),[before,after,cut]);
    assert.deepEqual(treatmentsForSample(index,life,'child',t=>t.data.datetime),[before,cut]);
    assert.equal(treatmentsForSample(index,life,'other',t=>t.data.datetime).length,0);
});

test('Recent entries requests only fifty metadata rows and searches on server', async () => {
    const fs = require('node:fs'), vm = require('node:vm');
    const source = fs.readFileSync(require('node:path').join(__dirname,
        '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/inventory.js'),'utf8');
    const requests = [];
    const elem = {value:'',disabled:false,replaceChildren(){},add(){}};
    const controls = {entryType:{...elem,value:'SubstrateMbe'},entrySearch:{...elem,value:'P99309'}};
    const context = vm.createContext({
        el:id=>controls[id] || elem, show(){}, Option:function(){}, renderRecent(){},
        post:async (path,payload)=>{
            requests.push({path,payload});
            return {data:[{entry_id:'e'+requests.length}],pagination:requests.length===1
                ? {total:75,next_page_after_value:'next'}:{total:75}};
        }
    });
    vm.runInContext('let recent = [];\n' + source.slice(source.indexOf('const recentPageSize'),source.indexOf('function materialOf')),context);
    await context.loadRecent();
    await context.loadRecent(false);
    assert.equal(requests.length,2);
    assert.equal(requests[0].payload.pagination.page_size,50);
    assert.equal(requests[0].payload.pagination.order,'desc');
    assert.equal(requests[0].payload.query.and[0].entry_type,'SubstrateMbe');
    assert.equal(requests[0].payload.query.and[1].or[0].entry_name,'P99309');
    assert.equal(requests[1].payload.pagination.page_after_value,'next');
    assert.equal(requests[0].path,'/entries/query');
    assert.deepEqual(Array.from(requests[0].payload.required.include), [
        'entry_id', 'upload_id', 'entry_name', 'entry_type',
        'entry_create_time', 'upload_create_time'
    ]);
    await context.loadRecent(false);
    assert.equal(requests.length,2);
});

test('Entry links use the installed NOMAD GUI version and retain legacy routes',()=>{
    const {entryUrl}=require('../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_lifecycle.js');
    assert.equal(entryUrl('/nomad-oasis/api/v1','u','e',2),
        '/nomad-oasis/gui/v2/projects/u/entries/e');
    assert.equal(entryUrl('/nomad-oasis/api/v1','u','e',1),
        '/nomad-oasis/gui/user/uploads/upload/id/u/entry/id/e');
    assert.equal(entryUrl('/api/v1/','u','e',2),'/gui/v2/projects/u/entries/e');
    assert.equal(entryUrl('/api/v1','u','a/b',2),'/gui/v2/projects/u/entries/a%2Fb');
    assert.equal(entryUrl('/api/v1','','e',2),'');
});

test('Inventory Overview renders version-correct links for substrates, stacks and recent entries',()=>{
    const fs = require('node:fs'), vm = require('node:vm');
    const Life = require('../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_lifecycle.js');
    const source = fs.readFileSync(require('node:path').join(__dirname,
        '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/inventory.js'),'utf8');
    function node() {
        return {children:[],dataset:{},open:true,
            appendChild(x){this.children.push(x);},
            append(...items){this.children.push(...items);},
            replaceChildren(){this.children=[];},
            addEventListener(event,fn){this[event]=fn;}
        };
    }
    for (const guiVersion of [1,2]) {
        const list = node(), details = node(), rows = node(), card = node();
        details.querySelector = ()=>list;
        card.querySelector = ()=>details;
        const context = vm.createContext({
            window:{NOMAD_API_BASE:'/nomad-oasis/api/v1',NOMAD_GUI_VERSION:guiVersion},
            PdiSampleLifecycle:Life,
            document:{getElementById:id=>id==='recentRows'?rows:node(),
                createElement:tag=>tag==='div'?card:node()}
        });
        vm.runInContext(source.slice(0,source.indexOf('async function refresh()')),context);
        const expected = id=>guiVersion===2
            ? '/nomad-oasis/gui/v2/projects/u/entries/'+id
            : '/nomad-oasis/gui/user/uploads/upload/id/u/entry/id/'+id;
        for (const id of ['substrate','stack']) {
            context.renderMaterial('Material',[{id,uploadId:'u',name:id,size:'10×10'}]);
            delete details.dataset.loaded;
            details.toggle();
            assert.ok(list.innerHTML.includes('href="'+expected(id)+'"'));
            assert.ok(list.innerHTML.includes('target="_blank"'));
        }
        vm.runInContext("recent = [{id:'recent',upload:'u',name:'recent'}]; renderRecent()",context);
        assert.equal(rows.children[0].children[1].children[0].href,expected('recent'));
        assert.equal(rows.children[0].children[1].children[0].target,'_blank');
    }
});

test('Inventory uses a narrower provenance projection and batches inherited process schemas', async () => {
    const Life = require('../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_lifecycle.js');
    const old = global.fetch, requests = [];
    global.fetch = async (_, req) => {
        const body = JSON.parse(req.body);
        requests.push(body);
        const schema = body.query['section_defs.definition_qualified_name'];
        const row = {entry_id:'one', archive:{data:{m_def:'derived',samples:[ref('s')]},metadata:{upload_id:'u'}}};
        return {ok:true,json:async()=>({data:typeof schema === 'object' ? [row,row] : [],pagination:{}})};
    };
    try {
        await Life.load('/api/v1',{profile:'inventory'});
        for (const request of requests.slice(0,2)) {
            const field = request.required.data;
            for (const key of ['geometry','components','lab_id','parent_sample','processed','grown','tags'])
                assert.ok(key in field, key);
            for (const key of ['charge_id','crystal_id','crystal_properties','supplier_id','layers'])
                assert.equal(field[key],undefined,key);
        }
        const result = await Life.query('/api/v1',['base','derived'],Life.fields(['samples']),false);
        assert.equal(result.length,1);
        assert.deepEqual(requests.at(-1).query['section_defs.definition_qualified_name'],{any:['base','derived']});
        assert.deepEqual(requests.at(-1).required.data,{m_def:'*',samples:'*'});
    } finally { global.fetch = old; }
});

test('Processing reads compact recipes and treatment references concurrently and reuses cuts', async () => {
    const fs = require('node:fs'), vm = require('node:vm');
    const Life = require('../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_lifecycle.js');
    const source = fs.readFileSync(require('node:path').join(__dirname,
        '../../src/pdi_nomad_plugin/mbe/processing/static/app.js'),'utf8');
    const section = (start,end) => source.slice(source.indexOf(start),source.indexOf(end));
    const requests = [], pending = [];
    const cut = sample('cut',Life.CUT,{parent_sample:ref('s'),children_samples:[ref('child')]});
    const context = vm.createContext({
        nomadApiBase:()=>'/api/v1',
        recipeSchemas:{
            cleaning:{schema:'recipe1',processSchema:'process1'},
            annealing:{schema:'recipe2',processSchema:'process2'},
            sample_cut:{processSchema:Life.CUT,kind:'sample_cut'}
        },
        PdiSampleLifecycle:{...Life,query:(base,schema,fields)=>{
            requests.push({schema,fields});
            return new Promise(resolve=>pending.push(()=>resolve([{
                entry_id:schema,upload_id:'u',entry_name:schema,
                data:{lab_id:schema,samples:[ref('s')]}
            }])));
        }},
        sampleLifecycle:{cuts:[cut],...Life.build([sample('s',SUBSTRATE)],[],[],[cut])},
        treatmentHistoryState:[],treatmentHistoryIndex:new Map(),historyBySample:new Map()
    });
    vm.runInContext(section('function treatmentDate(','function renderHistoryDetails(')+
        section('async function loadRecipes(','async function loadUploads('),context);
    const recipes = context.loadRecipes();
    const history = context.loadTreatmentHistoryEntries();
    assert.deepEqual(requests.map(r=>r.schema),['recipe1','recipe2','process1','process2']);
    for (const {schema,fields} of requests) {
        assert.equal(fields.steps,undefined);
        assert.equal(fields.instruments,undefined);
        assert.equal(fields.recipe,undefined);
        if (schema.startsWith('process')) assert.equal(fields.samples,'*');
    }
    pending.forEach(resolve=>resolve());
    assert.equal((await recipes).length,2);
    context.replaceTreatmentHistory(await history);
    const first = context.treatmentHistoryForSubstrate({entryId:'s'});
    assert.equal(first.length,3);
    assert.equal(context.treatmentHistoryForSubstrate({entryId:'s'}),first);
    context.replaceTreatmentHistory([]);
    assert.equal(context.treatmentHistoryForSubstrate({entryId:'s'}).length,1);
});

test('Processing renders at most 100 sample rows, preserves off-page selection and clamps pages', () => {
    const fs = require('node:fs'), vm = require('node:vm');
    const source = fs.readFileSync(require('node:path').join(__dirname,
        '../../src/pdi_nomad_plugin/mbe/processing/static/app.js'),'utf8');
    function node() {
        return {children:[], appendChild(x){this.children.push(x);},
            addEventListener(){},set innerHTML(value){this.children=[];}};
    }
    const ids = ['substrateResults','samplePagination','samplePrevious','sampleNext','samplePageLabel','substrateStatus'];
    const elements = Object.fromEntries(ids.map(id=>[id,node()]));
    const all = Array.from({length:251},(_,i)=>({entryId:String(i),labId:String(i),selected:i===150}));
    let filtered = all;
    const context = vm.createContext({
        document:{getElementById:id=>elements[id],createElement:()=>node()},
        substrates:all,filteredSubstrates:()=>filtered,populateChargeIds(){},
        treatmentHistoryForSubstrate:()=>[],processingCutHistoryByEntry:new Map(),
        processingCutUnavailable:()=>false,processingCutShortId:s=>s.labId,substrateStatus:()=> 'unprocessed'
    });
    vm.runInContext(source.slice(source.indexOf('const samplePageSize'),source.indexOf('// NOMAD Geometry subclasses')),context);
    context.renderSubstrates();
    assert.equal(elements.substrateResults.children.length,100);
    assert.equal(elements.samplePageLabel.textContent,'1–100 of 251');
    vm.runInContext('samplePage=samplePageForIndex(150); renderSubstrates()',context);
    assert.equal(elements.samplePageLabel.textContent,'101–200 of 251');
    assert.equal(elements.substrateResults.children[50].children[0].checked,true);
    vm.runInContext('samplePage=2; renderSubstrates()',context);
    assert.equal(elements.substrateResults.children.length,51);
    assert.equal(elements.sampleNext.disabled,true);
    filtered = all.slice(0,5);
    context.resetSamplePage();
    assert.equal(elements.substrateResults.children.length,5);
    assert.equal(elements.samplePagination.hidden,true);
    assert.equal(all[150].selected,true);
});
