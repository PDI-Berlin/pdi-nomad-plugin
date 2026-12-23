const test = require('node:test');
const assert = require('node:assert/strict');

const lifecycle = require(
    '../../src/pdi_nomad_plugin/mbe/new_mbe_experiment/static/mbe_lifecycle_write.js'
);

const SUBSTRATE = 'test.SubstrateMbe';
const STACK = 'test.ThinFilmStackMbePDI';

const PHYSICAL =
    'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI';

const FILLED =
    'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI';

const ref = id =>
    '../uploads/test-upload/archive/' + id + '#data';

function fixture() {
    const archives = {
        physical: {
            metadata: {published:false},
            data: {
                m_def:PHYSICAL,
                tags:['filled','custom-holder-tag']
            }
        },
        filled: {
            metadata:{published:false},
            data:{
                m_def:FILLED,
                name:'Filled holder',
                lab_id:'holder-01',
                tags:['filled','custom-filled-tag'],
                substrate_holder:{
                    reference:ref('physical')
                },
                positions:[
                    {
                        substrate:{
                            reference:ref('sampleA')
                        }
                    },
                    {
                        substrate:{
                            reference:ref('sampleB')
                        }
                    }
                ]
            }
        },
        sampleA:{
            data:{
                m_def:SUBSTRATE,
                processed:true,
                grown:false,
                tags:['processed','cleaned']
            }
        },
        sampleB:{
            data:{
                m_def:STACK,
                processed:false,
                grown:false,
                tags:['parent-stack']
            }
        }
    };

    const writes=[];

    const writer={
        async getArchive(id){
            if(!archives[id])
                throw Error('Missing archive: '+id);

            return structuredClone(archives[id]);
        }
    };

    const client=lifecycle.createClient({
        PdiSampleLifecycle:{SUBSTRATE,STACK},
        nomadApiBase:()=>'/api/v1',

        async fetch(url,options){
            assert.equal(options.method,'POST');

            const match=url.match(
                /\/entries\/([^/]+)\/edit$/
            );

            assert.ok(match);

            const id=decodeURIComponent(match[1]);
            const body=JSON.parse(options.body);

            writes.push({id,body});

            for(const change of body.changes){
                assert.equal(change.action,'upsert');

                const key=change.path.replace(
                    /^data\//,''
                );

                archives[id].data[key]=
                    structuredClone(change.new_value);
            }

            return {ok:true,status:200};
        }
    });

    return {
        archives,
        writes,
        writer,
        client,
        filled:{entryId:'filled'},
        physical:{
            entryId:'physical',
            archiveData:structuredClone(
                archives.physical.data
            )
        }
    };
}

test('Capture original substrate and parent stack history',async()=>{
    const f=fixture();

    const records=await f.client.captureProcessingHistory(
        f.filled,f.writer
    );

    assert.equal(records.length,2);
    assert.equal(records[0].id,'sampleA');
    assert.equal(records[0].processed,true);
    assert.equal(records[1].schema,STACK);
    assert.equal(f.writes.length,0);
});

test('Preserve processing history after native normalization',async()=>{
    const f=fixture();

    const records=await f.client.captureProcessingHistory(
        f.filled,f.writer
    );

    Object.assign(f.archives.sampleA.data,{
        grown:true,
        processed:false,
        tags:['grown','new-tag']
    });

    Object.assign(f.archives.sampleB.data,{
        grown:true,
        tags:['grown']
    });

    await f.client.preserveProcessingHistory(
        records,f.writer
    );

    const a=f.archives.sampleA.data;
    const b=f.archives.sampleB.data;

    assert.equal(a.processed,true);
    assert.equal(a.grown,true);

    assert.ok(a.tags.includes('cleaned'));
    assert.ok(a.tags.includes('processed'));
    assert.ok(a.tags.includes('new-tag'));
    assert.ok(!a.tags.includes('grown'));

    assert.ok(b.tags.includes('grown'));
    assert.ok(b.tags.includes('parent-stack'));

    const count=f.writes.length;

    await f.client.preserveProcessingHistory(
        records,f.writer
    );

    assert.equal(f.writes.length,count);
});

test('Do not replace missing native grown confirmation',async()=>{
    const f=fixture();

    const records=await f.client.captureProcessingHistory(
        f.filled,f.writer
    );

    await assert.rejects(
        ()=>f.client.preserveProcessingHistory(
            records,f.writer
        ),
        /grown=true/
    );

    assert.equal(f.writes.length,0);
});

test('Mark filled holder grown and preserve custom tags',async()=>{
    const f=fixture();

    await f.client.markFilledHolderGrownInNomad(
        f.filled,f.writer,f.physical
    );

    assert.deepEqual(
        f.archives.filled.data.tags.sort(),
        ['custom-filled-tag','filled','grown']
    );

    assert.equal(f.writes.length,1);

    await f.client.markFilledHolderGrownInNomad(
        f.filled,f.writer,f.physical
    );

    assert.equal(f.writes.length,1);
});

test('Reject incorrect physical holder reference',async()=>{
    const f=fixture();

    await assert.rejects(
        ()=>f.client.markFilledHolderGrownInNomad(
            f.filled,f.writer,{entryId:'wrong'}
        ),
        /reference mismatch/
    );

    assert.equal(f.writes.length,0);
});

test('Update physical holder without browser or GUI state',async()=>{
    const f=fixture();

    const result=await f.client.setPhysicalHolderWorkflowStatus(
        f.physical,'grown',f.writer
    );

    assert.deepEqual(
        result.data.tags.sort(),
        ['custom-holder-tag','filled','grown']
    );

    assert.equal(f.physical.workflowStatus,'grown');
    assert.equal(f.writes.length,1);

    const repeated=await f.client.setPhysicalHolderWorkflowStatus(
        f.physical,'grown',f.writer
    );

    assert.deepEqual(
        repeated.data.tags.sort(),
        result.data.tags.sort()
    );

    assert.equal(f.writes.length,1);
});

test('Reject concurrent physical holder tag changes',async()=>{
    const f=fixture();

    f.archives.physical.data.tags.push(
        'external-change'
    );

    await assert.rejects(
        ()=>f.client.setPhysicalHolderWorkflowStatus(
            f.physical,'grown',f.writer
        ),
        /tags changed/
    );

    assert.equal(f.writes.length,0);
});

test('Reject updates of published physical holders',async()=>{
    const f=fixture();

    f.archives.physical.metadata.published=true;

    await assert.rejects(
        ()=>f.client.setPhysicalHolderWorkflowStatus(
            f.physical,'grown',f.writer
        ),
        /read-only/
    );

    assert.equal(f.writes.length,0);
});
