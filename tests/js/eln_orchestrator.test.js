const test=require('node:test');
const assert=require('node:assert/strict');

const root='../../src/pdi_nomad_plugin/mbe/pdi_lab/static/';

const orchestrator=require(root+'eln_orchestrator.js');
const adapter=require(root+'eln_finalize.js');

const ref=id=>'../uploads/test/archive/'+id+'#data';

function fixture(){
    const calls=[];
    let saved=null;
    let failAt=null;
    const nativeTreatments=new Map();

    const document={
        state:'running',
        revision:1,
        growth_run_id:'m84414',
        holder_ref:ref('filled'),
        experiment_ref:null,
        layers:[{
            id:'layer-1',
            physical_layer_refs:[]
        }]
    };

    const plan={
        format:'pdi-eln-finalization-plan-v1',
        growth_run_id:'m84414',
        upload_id:'test',
        holder_ref:ref('filled'),
        physical_holder_ref:ref('physical'),
        filename:'m84414_mbe_exp.archive.json',
        experiment:{lab_id:'m84414'},
        layer_ids:['layer-1'],
        post_normalization_plan:[
            {stack_id:'m84414_A'}
        ]
    };

    const holder={
        holder_occupancy_verified:true,
        holder_ref:ref('filled'),
        physical_holder_ref:ref('physical')
    };

    function record(name){
        calls.push(name);

        if(failAt===name)
            throw Error('Simulated failure: '+name);
    }

    const client=orchestrator.createClient({
        adapter,
        now:()=> '2026-12-11T12:00:00Z',

        async persist(d){
            record('save:'+(
                d.state==='closed_nomad'
                ?d.state:d.finalization.stage
            ));

            saved=structuredClone(d);
            return structuredClone(saved);
        },

        async claimHolder(plan){
            if(failAt==='claim')
                throw Error('Simulated failure: claim');

            assert.equal(
                plan.holder_ref,
                holder.holder_ref
            );
        },

        async saveTreatment(document,event){
            assert.equal(document.state,'finalizing');
            assert.equal(
                document.finalization.stage,
                'treatments_pending'
            );

            record('treatment:'+event.id);

            if(!nativeTreatments.has(event.id)){
                nativeTreatments.set(
                    event.id,
                    {reference:ref('process-'+event.id)}
                );
            }

            return nativeTreatments.get(event.id);
        },

        writer:{
            async getArchive(){
                return {
                    data:{
                        m_def:
                          'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI',
                        tags:['filled']
                    }
                };
            },

            async ensureExperiment(){
                record('experiment');
                return {reference:ref('experiment')};
            },

            async addExtraLayers(){
                record('layers');

                return [{
                    stack_id:'m84414_A',
                    stack_ref:ref('stack'),
                    layer_refs:[ref('film')]
                }];
            }
        },

        lifecycle:{
            async captureProcessingHistory(){
                record('capture');

                return [{
                    id:'substrate',
                    processed:true,
                    tags:['processed']
                }];
            },

            async preserveProcessingHistory(){
                record('preserve');
            },

            async markFilledHolderGrownInNomad(){
                record('filled');
            },

            async setPhysicalHolderWorkflowStatus(){
                record('physical');
            }
        }
    });

    return {
        client,document,plan,holder,calls,nativeTreatments,

        get saved(){return saved;},

        set failAt(value){failAt=value;},

        run(d=document){
            return client.run(d,plan,holder);
        }
    };
}

test('Complete all stages in correct order',async()=>{
    const f=fixture();
    const result=await f.run();

    assert.equal(result.state,'closed_nomad');
    assert.equal(result.experiment_ref,ref('experiment'));

    assert.deepEqual(
        result.layers[0].physical_layer_refs,
        [ref('film')]
    );

    assert.deepEqual(f.calls,[
        'capture',
        'save:prepared',
        'experiment',
        'save:experiment_created',
        'layers',
        'save:layers_verified',
        'preserve',
        'filled',
        'physical',
        'save:lifecycle_verified',
        'save:closed_nomad'
    ]);
});

test('Do not create experiment before checkpoint',async()=>{
    const f=fixture();
    f.failAt='save:prepared';

    await assert.rejects(()=>f.run(),/Simulated failure/);

    assert.ok(!f.calls.includes('experiment'));
});

test('Resume after layer operation failed',async()=>{
    const f=fixture();
    f.failAt='layers';

    await assert.rejects(()=>f.run(),/Simulated failure/);

    assert.equal(
        f.saved.finalization.stage,
        'experiment_created'
    );

    f.failAt=null;
    const result=await f.run(f.saved);

    assert.equal(result.state,'closed_nomad');

    assert.equal(
        f.calls.filter(x=>x==='experiment').length,1
    );

    assert.equal(
        f.calls.filter(x=>x==='capture').length,1
    );
});

test('Resume after partial lifecycle update',async()=>{
    const f=fixture();
    f.failAt='physical';

    await assert.rejects(()=>f.run(),/Simulated failure/);

    assert.equal(
        f.saved.finalization.stage,'layers_verified'
    );

    f.failAt=null;

    const result=await f.run(f.saved);

    assert.equal(result.state,'closed_nomad');

    assert.equal(
        f.calls.filter(x=>x==='layers').length,1
    );

    assert.equal(
        f.calls.filter(x=>x==='capture').length,1
    );
});

test('Resume after final checkpoint failed',async()=>{
    const f=fixture();
    f.failAt='save:closed_nomad';

    await assert.rejects(()=>f.run(),/Simulated failure/);

    assert.equal(
        f.saved.finalization.stage,
        'lifecycle_verified'
    );

    f.failAt=null;
    const result=await f.run(f.saved);

    assert.equal(result.state,'closed_nomad');

    assert.equal(
        f.calls.filter(x=>x==='physical').length,1
    );
});

test('Closed experiment does not trigger further writes',async()=>{
    const f=fixture();

    const result=await f.run();
    const count=f.calls.length;

    await f.run(result);

    assert.equal(f.calls.length,count);
});

test('Reject parallel finalization in same client',async()=>{
    const f=fixture();

    const first=f.run();

    await assert.rejects(
        ()=>f.run(),
        /already running/
    );

    await first;
});


test('Claim failure prevents native writes',async()=>{
    const f=fixture();

    f.failAt='claim';

    await assert.rejects(
        f.run(),
        /Simulated failure: claim/
    );

    assert.equal(f.saved.state,'finalizing');

    assert.equal(
        f.saved.finalization.stage,
        'prepared'
    );

    assert.deepEqual(f.calls,[
        'capture',
        'save:prepared'
    ]);

    assert.equal(
        f.calls.includes('experiment'),false
    );

    assert.equal(
        f.calls.includes('layers'),false
    );
});

test('Prepared finalization resumes after claim failure',async()=>{
    const f=fixture();

    f.failAt='claim';

    await assert.rejects(
        f.run(),
        /Simulated failure: claim/
    );

    f.failAt=null;

    const result=await f.run(f.saved);

    assert.equal(result.state,'closed_nomad');

    assert.equal(
        f.calls.filter(x=>x==='experiment').length,
        1
    );

    assert.equal(
        f.calls.filter(x=>x==='capture').length,
        1
    );
});

test('Resume verifies claim before creating layers',async()=>{
    const f=fixture();

    f.failAt='layers';

    await assert.rejects(
        f.run(),
        /Simulated failure: layers/
    );

    assert.equal(
        f.saved.finalization.stage,
        'experiment_created'
    );

    const before=[...f.calls];

    f.failAt='claim';

    await assert.rejects(
        f.run(f.saved),
        /Simulated failure: claim/
    );

    assert.deepEqual(f.calls,before);

    assert.equal(
        f.saved.finalization.stage,
        'experiment_created'
    );
});


function addPendingTreatments(f){
    f.document.substrate_preparation=['t1','t2'].map(id=>({
        id,
        holder_ref:f.holder.holder_ref,
        status:'documented_local',
        process_ref:null
    }));
}

test('Pending treatments finalized before experiment',async()=>{
    const f=fixture();
    addPendingTreatments(f);

    const result=await f.run();

    assert.equal(result.state,'closed_nomad');
    assert.equal(f.nativeTreatments.size,2);

    assert.deepEqual(
        result.substrate_preparation.map(e=>e.process_ref),
        [ref('process-t1'),ref('process-t2')]
    );

    assert.deepEqual(f.calls.slice(0,8),[
        'save:treatments_pending',
        'treatment:t1',
        'save:treatments_pending',
        'treatment:t2',
        'save:treatments_pending',
        'capture',
        'save:prepared',
        'experiment'
    ]);
});

test('Failed initial checkpoint prevents treatment writes',async()=>{
    const f=fixture();
    addPendingTreatments(f);

    f.failAt='save:treatments_pending';

    await assert.rejects(f.run(),/Simulated failure/);

    assert.equal(f.nativeTreatments.size,0);
    assert.ok(!f.calls.includes('experiment'));
});

test('Failed holder claim prevents treatment writes',async()=>{
    const f=fixture();
    addPendingTreatments(f);

    f.failAt='claim';

    await assert.rejects(f.run(),/Simulated failure/);

    assert.equal(f.saved.finalization.stage,'treatments_pending');
    assert.equal(f.nativeTreatments.size,0);
    assert.ok(!f.calls.includes('experiment'));
});

test('Resume after second treatment failed',async()=>{
    const f=fixture();
    addPendingTreatments(f);

    f.failAt='treatment:t2';

    await assert.rejects(f.run(),/Simulated failure/);

    assert.equal(f.saved.finalization.stage,'treatments_pending');
    assert.equal(
        f.saved.substrate_preparation[0].process_ref,
        ref('process-t1')
    );
    assert.equal(
        f.saved.substrate_preparation[1].process_ref,
        null
    );

    assert.ok(!f.calls.includes('experiment'));
    assert.ok(!f.calls.includes('capture'));

    f.failAt=null;

    const result=await f.run(f.saved);

    assert.equal(result.state,'closed_nomad');
    assert.equal(f.nativeTreatments.size,2);
    assert.equal(
        f.calls.filter(x=>x==='treatment:t1').length,1
    );
});

test('Resume after treatment writes but history capture failed',async()=>{
    const f=fixture();
    addPendingTreatments(f);

    f.failAt='capture';

    await assert.rejects(f.run(),/Simulated failure/);

    assert.equal(f.saved.finalization.stage,'treatments_pending');

    assert.ok(
        f.saved.substrate_preparation.every(e=>e.process_ref)
    );

    f.failAt=null;

    const result=await f.run(f.saved);

    assert.equal(result.state,'closed_nomad');
    assert.equal(
        f.calls.filter(x=>x.startsWith('treatment:')).length,2
    );
});

