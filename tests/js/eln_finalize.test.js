const test=require('node:test');
const assert=require('node:assert/strict');

const root='../../src/pdi_nomad_plugin/mbe/';

const adapter=require(
    root+'pdi_lab/static/eln_finalize.js'
);

const model=require(
    root+'new_mbe_experiment/static/mbe_drafts.js'
);

function fixture(){
    const ref=id=>'../uploads/test/archive/'+id+'#data';

    const holder={
        holder_ref:ref('filled'),
        physical_holder_ref:ref('physical'),
        physical_holder_label:'Holder 1',
        target_upload_id:'test',
        holder_occupancy_verified:true,
        positions:[
            {
                position:'A',
                usage:'substrate',
                substrate_ref:ref('sampleA')
            },
            {
                position:'B',
                usage:'substrate',
                substrate_ref:ref('sampleB')
            }
        ]
    };

    const document={
        ...structuredClone(holder),
        growth_run_id:'m84414',
        grower:'Test grower',
        experiment_date_raw:'2026-12-11',
        growth_start:{
            utc:'2026-12-11T10:00:00Z'
        },
        layers:[
            {
                id:'layer-1',
                status:'completed',
                composition:'BSO',
                nominal_thickness_nm:25,
                doping:{
                    species_raw:'La',
                    expected_concentration_cm3:1e20
                }
            },
            {
                id:'layer-2',
                status:'completed',
                composition:'LaInO3',
                nominal_thickness_nm:10
            }
        ]
    };

    return {document,holder};
}

test('Native plan for two samples and two layers',()=>{
    const {document,holder}=fixture();
    const before=JSON.stringify(document);
    const plan=adapter.build(document,holder,model);

    assert.equal(plan.upload_id,'test');
    assert.equal(plan.experiment.lab_id,'m84414');

    assert.equal(
        plan.filename,
        'm84414_mbe_exp.archive.json'
    );

    assert.equal(plan.post_normalization_plan.length,2);

    const a=plan.post_normalization_plan[0];
    const b=plan.post_normalization_plan[1];

    assert.equal(a.stack_id,'m84414_A');
    assert.equal(b.stack_id,'m84414_B');

    assert.equal(
        a.mandatory_layer_1,
        'm84414_A_lyr_1'
    );

    assert.equal(
        a.extra_layer_archives[0].thin_film.lab_id,
        'm84414_A_lyr_2'
    );

    assert.equal(plan.nominal_layers[0].composition,'BaSnO3');
    assert.equal(plan.nominal_layers[0].dopantValue,'100000000000000000000');
    assert.equal(plan.nominal_layers[0].dopantUnit,'cm^-3');

    assert.equal(plan.excluded_layers.length,0);

    assert.deepEqual(
        plan.layer_ids,['layer-1','layer-2']
    );

    assert.equal(JSON.stringify(document),before);

    assert.deepEqual(
        adapter.build(document,holder,model),
        plan
    );
});

test('Do not populate normalizer-owned quantities',()=>{
    const {document,holder}=fixture();
    const {experiment}=adapter.build(document,holder,model);

    for(const key of [
        'samples','start_time','end_time','datetime'
    ]){
        assert.equal(experiment[key],undefined);
    }
});

for(const status of [
    undefined,'planned','growing','completed',
    'aborted','historical_unknown'
]){
    test('Accept layer regardless of legacy status: '+status,()=>{
        const {document,holder}=fixture();

        if(status===undefined)
            delete document.layers[0].status;
        else
            document.layers[0].status=status;

        const plan=adapter.build(document,holder,model);

        assert.equal(plan.nominal_layers.length,2);
        assert.equal(plan.excluded_layers.length,0);
    });
}

test('Reject missing thickness',()=>{
    const {document,holder}=fixture();
    document.layers[0].nominal_thickness_nm=null;

    assert.throws(
        ()=>adapter.build(document,holder,model),
        /Layer thickness/
    );
});

test('Reject unknown stoichiometry',()=>{
    const {document,holder}=fixture();
    document.layers[0].composition='AlOx';

    assert.throws(
        ()=>adapter.build(document,holder,model)
    );
});

test('Reject changed holder occupancy',()=>{
    const {document,holder}=fixture();
    document.positions.pop();

    assert.throws(
        ()=>adapter.build(document,holder,model),
        /assignments changed/
    );
});

test('Reject unsaved preparation',()=>{
    const {document,holder}=fixture();
    document.substrate_preparation=[{process_ref:null}];

    assert.throws(
        ()=>adapter.build(document,holder,model),
        /Unsaved surface treatment/
    );
});

test('Reject concentration without dopant',()=>{
    const {document,holder}=fixture();
    document.layers[0].doping.species_raw=null;

    assert.throws(
        ()=>adapter.build(document,holder,model),
        /Dopant species missing/
    );
});

function finalizationFixture(){
    const {document,holder}=fixture();

    document.state='running';
    document.revision=7;

    const plan=adapter.build(document,holder,model);

    const time='2026-12-11T12:00:00Z';

    const ref=id=>'../uploads/test/archive/'+id+'#data';

    const outputs=['A','B'].map(p=>({
        stack_id:'m84414_'+p,
        stack_ref:ref('stack'+p),
        layer_refs:[
            ref('layer1'+p),
            ref('layer2'+p)
        ]
    }));

    return {document,plan,time,ref,outputs};
}

test('Freeze finalization plan without modifying input',()=>{
    const {document,plan,time}=finalizationFixture();

    const next=adapter.begin(document,plan,time);

    assert.equal(next.state,'finalizing');
    assert.equal(next.revision,8);
    assert.equal(next.finalization.stage,'prepared');
    assert.equal(document.state,'running');

    assert.deepEqual(next.finalization.plan,plan);

    plan.nominal_layers[0].thicknessNm=999;

    assert.equal(
        next.finalization.plan.nominal_layers[0].thicknessNm,
        25
    );
});

test('Reject premature completion',()=>{
    const {document,plan,time}=finalizationFixture();

    const next=adapter.begin(document,plan,time);

    assert.throws(
        ()=>adapter.complete(next,time),
        /incomplete/
    );
});

test('Reject skipped finalization stage',()=>{
    const {document,plan,time}=finalizationFixture();

    const next=adapter.begin(document,plan,time);

    assert.throws(
        ()=>adapter.advance(next,'layers_verified',{}),
        /transition/
    );
});

test('Reject experiment in wrong upload',()=>{
    const {document,plan,time}=finalizationFixture();

    const next=adapter.begin(document,plan,time);

    assert.throws(
        ()=>adapter.advance(next,'experiment_created',{
            experiment_ref:'../uploads/wrong/archive/exp#data'
        }),
        /upload mismatch/
    );
});

test('Reject incomplete physical layer references',()=>{
    const {document,plan,time,ref,outputs}=
        finalizationFixture();

    let next=adapter.begin(document,plan,time);

    next=adapter.advance(next,'experiment_created',{
        experiment_ref:ref('experiment')
    });

    outputs[0].layer_refs.pop();

    assert.throws(
        ()=>adapter.advance(next,'layers_verified',{outputs}),
        /Incomplete layer outputs/
    );
});

test('Complete native finalization and map layer references',()=>{
    const {document,plan,time,ref,outputs}=
        finalizationFixture();

    let next=adapter.begin(document,plan,time);

    next=adapter.advance(next,'experiment_created',{
        experiment_ref:ref('experiment')
    });

    next=adapter.advance(next,'layers_verified',{outputs});

    next=adapter.advance(next,'lifecycle_verified',{
        lifecycle_verified:true
    });

    next=adapter.complete(next,time);

    assert.equal(next.state,'closed_nomad');
    assert.equal(next.experiment_ref,ref('experiment'));

    assert.deepEqual(
        next.layers[0].physical_layer_refs,
        [ref('layer1A'),ref('layer1B')]
    );

    assert.deepEqual(
        next.layers[1].physical_layer_refs,
        [ref('layer2A'),ref('layer2B')]
    );

    assert.equal(next.revision,12);
});

test('Preserve pre-growth processing history across revisions',()=>{
    const {document,plan,time,ref}=finalizationFixture();

    const history=[
        {
            entryId:'sampleA',
            processed:true,
            tags:['processed','cleaned']
        },
        {
            entryId:'sampleB',
            processed:false,
            tags:[]
        }
    ];

    let next=adapter.begin(
        document,plan,time,history
    );

    const expected=structuredClone(history);

    history[0].tags.push('grown');
    history[0].processed=false;

    next=adapter.advance(next,'experiment_created',{
        experiment_ref:ref('experiment')
    });

    next=JSON.parse(JSON.stringify(next));

    assert.deepEqual(
        next.finalization.processing_history,
        expected
    );
});


test('Accept layer with thickness only',()=>{
    const {document,holder}=fixture();

    document.layers=[
        {id:'layer-1',nominal_thickness_nm:25}
    ];

    const plan=adapter.build(document,holder,model);

    assert.equal(plan.nominal_layers.length,1);
    assert.equal(plan.nominal_layers[0].thicknessNm,25);
    assert.equal(plan.nominal_layers[0].composition,'');
    assert.equal(plan.nominal_layers[0].dopant,'');
});

test('Identify exact layer with missing thickness',()=>{
    const {document,holder}=fixture();

    document.layers.push({id:'layer-3'});

    assert.throws(
        ()=>adapter.build(document,holder,model),
        /Layer 3: Layer thickness/
    );
});

test('Accept mixed known and unspecified compositions',()=>{
    const {document,holder}=fixture();

    delete document.layers[1].composition;

    const plan=adapter.build(document,holder,model);

    assert.equal(plan.nominal_layers.length,2);
    assert.equal(plan.nominal_layers[0].composition,'BaSnO3');
    assert.equal(plan.nominal_layers[1].composition,'');
});

test('Native film without composition retains geometry',()=>{
    const film=model.filmData(
        {
            m_def:'pdi_nomad_plugin.mbe.materials.ThinFilmMbe',
            name:'test_lyr_1',
            lab_id:'test_lyr_1'
        },
        {
            m_def:'nomad_material_processing.general.SquareCuboid',
            width:0.01,
            height:0.0005
        },
        {
            thicknessNm:25
        }
    );

    assert.equal(film.components,undefined);
    assert.equal(film.geometry.width,0.01);
    assert.ok(Math.abs(film.geometry.height-25e-9)<1e-18);
});
