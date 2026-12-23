(function(root,factory){
    const api=factory();

    if(typeof module!=='undefined'&&module.exports)
        module.exports=api;

    if(root)root.ELNOrchestrator=api;

})(typeof window!=='undefined'?window:null,function(){
    'use strict';

    function identity(reference){
        const match=String(reference||'').match(
            /^\.\.\/uploads\/([^/]+)\/archive\/([^/#]+)#data$/
        );

        if(!match)
            throw Error('Invalid archive reference');

        return {
            uploadId:match[1],
            entryId:match[2],
            reference
        };
    }

    function clone(value){
        return JSON.parse(JSON.stringify(value));
    }

    function createClient({
        adapter,
        writer,
        lifecycle,
        persist,
        claimHolder,
        saveTreatment=null,
        now=()=>new Date().toISOString()
    }){
        if(!adapter||!writer||!lifecycle||
           typeof persist!=='function'||
           typeof claimHolder!=='function'){
            throw Error('Missing finalization dependencies');
        }

        let busy=false;

        async function checkpoint(document){
            const expected=clone(document);

            const saved=await persist(clone(expected));

            if(!saved||
               JSON.stringify(saved)!==JSON.stringify(expected)){
                throw Error(
                    'Finalization checkpoint not verified'
                );
            }

            return clone(saved);
        }

        async function run(document,plan,holder){
            if(busy)
                throw Error('Finalization already running');

            busy=true;

            try{
                let d=clone(document);

                if(d.state==='closed_nomad')
                    return d;

                if(d.state!=='finalizing'){
                    if(!plan||!holder||
                       !holder.holder_occupancy_verified){
                        throw Error(
                            'Verified holder and plan required'
                        );
                    }

                    if(holder.holder_ref!==plan.holder_ref||
                       holder.physical_holder_ref!==
                           plan.physical_holder_ref){
                        throw Error('Holder identity mismatch');
                    }

                    const filled=identity(plan.holder_ref);

                    const pending=(d.substrate_preparation||[])
                        .some(e=>!e.process_ref);

                    if(pending&&typeof saveTreatment!=='function')
                        throw Error('Native treatment writer unavailable');

                    const history=pending
                        ?null
                        :await lifecycle.captureProcessingHistory(
                            filled,writer
                        );

                    if(!pending&&(!Array.isArray(history)||!history.length)){
                        throw Error(
                            'Missing original processing history'
                        );
                    }

                    const physical=identity(
                        plan.physical_holder_ref
                    );

                    const archive=await writer.getArchive(
                        physical.entryId
                    );

                    if(archive.data.m_def!==
                        'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI'){
                        throw Error('Unexpected physical holder schema');
                    }

                    if(archive.metadata?.published===true){
                        throw Error('Physical holder is read-only');
                    }

                    const tags=archive.data.tags||[];

                    if(!tags.includes('filled')||
                       tags.includes('empty')||
                       tags.includes('grown')||
                       tags.includes('ungrown')){
                        throw Error(
                            'Physical holder is not in filled state'
                        );
                    }

                    d=pending
                        ?adapter.beginTreatments(d,plan,now())
                        :adapter.begin(d,plan,now(),history);

                    d.finalization.physical_holder_snapshot={
                        ...physical,
                        archiveData:{
                            tags:clone(tags)
                        }
                    };

                    d=await checkpoint(d);
                }

                const f=d.finalization;

                if(!f||!f.plan||
                   !f.physical_holder_snapshot||
                   (f.stage!=='treatments_pending'&&(
                       !Array.isArray(f.processing_history)||
                       !f.processing_history.length
                   ))){
                    throw Error(
                        'Incomplete persisted finalization state'
                    );
                }

                const frozen=f.plan;

                const filled=identity(
                    frozen.holder_ref
                );

                const physical=clone(
                    f.physical_holder_snapshot
                );

                if(physical.reference!==
                   frozen.physical_holder_ref){
                    throw Error(
                        'Physical holder snapshot mismatch'
                    );
                }

                // Verify the persistent holder reservation before
                // any native write, including resumed finalizations.
                await claimHolder(frozen);

                if(d.finalization.stage==='treatments_pending'){
                    if(typeof saveTreatment!=='function')
                        throw Error('Native treatment writer unavailable');

                    if(!holder||
                       holder.holder_occupancy_verified!==true||
                       holder.holder_ref!==frozen.holder_ref||
                       holder.physical_holder_ref!==frozen.physical_holder_ref)
                        throw Error('Treatment holder identity mismatch');

                    const pending=(d.substrate_preparation||[])
                        .filter(e=>!e.process_ref)
                        .map(e=>e.id);

                    for(const eventId of pending){
                        const event=d.substrate_preparation.find(
                            e=>e.id===eventId
                        );

                        const result=await saveTreatment(
                            clone(d),clone(event),holder
                        );

                        d=await checkpoint(
                            adapter.recordTreatmentResult(
                                d,eventId,result.reference
                            )
                        );
                    }

                    const history=
                        await lifecycle.captureProcessingHistory(
                            filled,writer
                        );

                    d=await checkpoint(
                        adapter.prepareAfterTreatments(
                            d,history,physical
                        )
                    );
                }

                if(d.finalization.stage==='prepared'){
                    const result=await writer.ensureExperiment(
                        frozen.upload_id,
                        frozen.filename,
                        frozen.experiment,
                        frozen.holder_ref,
                        f.started_at
                    );

                    d=await checkpoint(
                        adapter.advance(
                            d,'experiment_created',{
                                experiment_ref:result.reference
                            }
                        )
                    );
                }

                if(d.finalization.stage==='experiment_created'){
                    const experiment=identity(
                        d.finalization.experiment_ref
                    );

                    const outputs=await writer.addExtraLayers(
                        frozen.upload_id,
                        experiment.entryId,
                        frozen.post_normalization_plan
                    );

                    d=await checkpoint(
                        adapter.advance(
                            d,'layers_verified',{outputs}
                        )
                    );
                }

                if(d.finalization.stage==='layers_verified'){
                    await lifecycle.preserveProcessingHistory(
                        d.finalization.processing_history,
                        writer
                    );

                    await lifecycle.markFilledHolderGrownInNomad(
                        filled,writer,physical
                    );

                    await lifecycle.setPhysicalHolderWorkflowStatus(
                        physical,'grown',writer
                    );

                    d=await checkpoint(
                        adapter.advance(
                            d,'lifecycle_verified',{
                                lifecycle_verified:true
                            }
                        )
                    );
                }

                if(d.finalization.stage==='lifecycle_verified'){
                    d=await checkpoint(
                        adapter.complete(d,now())
                    );
                }

                if(d.state!=='closed_nomad')
                    throw Error('Unexpected finalization state');

                return d;

            }finally{
                busy=false;
            }
        }

        return {run};
    }

    return {createClient};
});
