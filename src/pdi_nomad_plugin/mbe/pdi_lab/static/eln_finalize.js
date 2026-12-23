/*
 * Pure ELN -> native MBE finalization adapter.
 * No API calls, archive writes or normalizer changes.
 */
(function(root,factory){
    const api=factory();
    if(typeof module!=='undefined'&&module.exports)
        module.exports=api;
    if(root)root.ELNFinalize=api;
})(typeof window!=='undefined'?window:null,function(){
    'use strict';

    const aliases={
        BSO:'BaSnO3',
        LIO:'LaInO3',
        STO:'SrTiO3',
        LAO:'LaAlO3',
        GSO:'GdScO3',
        DSO:'DyScO3',
        NGO:'NdGaO3'
    };

    function reference(value){
        const m=/^\.\.\/uploads\/([^/]+)\/archive\/([^/#]+)#data$/
            .exec(String(value||''));

        if(!m)throw Error('Invalid NOMAD archive reference');

        return {
            uploadId:m[1],
            entryId:m[2],
            reference:value
        };
    }

    function positive(value,label){
        if(typeof value!=='number'||
           !Number.isFinite(value)||value<=0)
            throw Error(label+' must be a positive number');

        return value;
    }

    function build(document,holder,model,{allowPendingTreatments=false}={}){
        if(!document||!holder||!model)
            throw Error('ELN, verified holder and native model required');

        const run=String(document.growth_run_id||'').trim();

        if(!/^m[0-9]+$/i.test(run))
            throw Error('Invalid Growth Run ID');

        if(!String(document.grower||'').trim())
            throw Error('Grower missing');

        if(!document.experiment_date_raw)
            throw Error('Experiment date missing');

        if(holder.holder_occupancy_verified!==true)
            throw Error('Holder occupancy not verified');

        if(document.holder_ref!==holder.holder_ref)
            throw Error('ELN holder differs from verified holder');

        const filled=reference(holder.holder_ref);
        const physical=reference(holder.physical_holder_ref);

        if(holder.target_upload_id!==filled.uploadId)
            throw Error('Target upload mismatch');

        if(document.target_upload_id&&
           document.target_upload_id!==filled.uploadId)
            throw Error('ELN target upload mismatch');

        const signature=rows=>JSON.stringify(
            [...(rows||[])].sort(
                (a,b)=>a.position.localeCompare(b.position)
            ).map(p=>[
                p.position,p.usage,
                p.substrate_ref||null,
                p.insert_ref||null
            ])
        );

        if(signature(document.positions)!==
           signature(holder.positions))
            throw Error('Holder assignments changed');

        if(!allowPendingTreatments&&
           (document.substrate_preparation||[])
            .some(event=>!event.process_ref))
            throw Error('Unsaved surface treatment');

        const positions={};
        const used=new Set();

        for(const p of holder.positions||[]){
            if(!/^[A-E]$/.test(p.position))
                throw Error('Invalid holder position');

            if(Object.hasOwn(positions,p.position))
                throw Error('Duplicate holder position');

            const row={position_usage:p.usage};

            if(p.usage==='substrate'){
                const sample=reference(p.substrate_ref);

                if(used.has(sample.entryId))
                    throw Error('Duplicate substrate assignment');

                used.add(sample.entryId);
                row.substrate=sample;
            }

            positions[p.position]=row;
        }

        if(!used.size)
            throw Error('No occupied substrate position');

        const layers=[];
        const layerIds=[];
        const excluded=[];
        const seen=new Set();

        for(const layer of document.layers||[]){
            if(!layer.id||seen.has(layer.id))
                throw Error('Missing or duplicate ELN layer ID');

            seen.add(layer.id);

            const label='Layer '+(layers.length+1)+
                (layer.composition?' ('+layer.composition+')':'');

            if((layer.physical_layer_refs||[]).length)
                throw Error(
                    'Layer already has physical references'
                );

            const raw=String(layer.composition||'')
                .trim()
                .replace(/[₀-₉]/g,ch=>
                    String('₀₁₂₃₄₅₆₇₈₉'.indexOf(ch))
                )
                .replace(/\s+/g,'');

            let composition='';
            if(raw){
                try{
                    composition=model.checkFormula(
                        Object.hasOwn(aliases,raw)?aliases[raw]:raw
                    );
                }catch(error){
                    throw Error(label+': Composition: '+error.message);
                }
            }

            const thicknessNm=positive(
                layer.nominal_thickness_nm,
                label+': Layer thickness (nm)'
            );

            const doping=layer.doping||{};
            const dopant=String(doping.species_raw||'').trim();

            if(dopant&&
               !/^[A-Z][a-z]?$/.test(dopant))
                throw Error(label+': Use an elemental dopant symbol');

            if(dopant){
                try{model.checkFormula(dopant);}
                catch(error){
                    throw Error(label+': Dopant: '+error.message);
                }
            }

            const concentration=doping.expected_concentration_cm3;

            if(concentration!=null){
                if(!dopant)
                    throw Error(label+': Dopant species missing');

                positive(concentration,label+': Dopant concentration');
            }

            layers.push({
                number:layers.length+1,
                composition,
                thicknessNm,
                dopant,
                dopantValue:concentration==null
                    ?'':String(concentration),
                dopantUnit:concentration==null
                    ?'':'cm^-3',
                notes:String(layer.comment||'').trim()
            });

            layerIds.push(layer.id);
        }

        if(!layers.length)
            throw Error('No growth layers documented. Add at least one layer with a positive thickness (nm).');

        // Reuse the original draft builder.
        // Its temporary filled-holder section is discarded.
        const native=model.build({
            growthRunId:run,
            holder:{
                ...physical,
                id:holder.physical_holder_label
            },
            positions
        },layers,
        (uploadId,entryId)=>
            '../uploads/'+uploadId+'/archive/'+entryId+'#data',
        ()=>({}));

        const experiment=native.original_sections.mbe;

        // Manual ELN reference time is deliberately NOT mapped
        // to native start_time, end_time or datetime.
        experiment.description=
            'Grower: '+document.grower+'\n'+
            'ELN experiment date: '+document.experiment_date_raw;

        return {
            format:'pdi-eln-finalization-plan-v1',
            growth_run_id:run,
            upload_id:filled.uploadId,
            holder_ref:filled.reference,
            physical_holder_ref:physical.reference,
            filename:run+'_mbe_exp.archive.json',
            experiment,
            nominal_layers:layers,
            layer_ids:layerIds,
            excluded_layers:excluded,
            post_normalization_plan:
                native.post_normalization_plan
        };
    }

    function clone(value){
        return JSON.parse(JSON.stringify(value));
    }

    function begin(document,plan,timestamp,processingHistory=null){
        if(!['draft','running'].includes(document.state))
            throw Error('ELN cannot enter finalization');

        if(!plan||
           plan.format!=='pdi-eln-finalization-plan-v1')
            throw Error('Invalid finalization plan');

        if(plan.growth_run_id!==document.growth_run_id||
           plan.holder_ref!==document.holder_ref)
            throw Error('Finalization identity mismatch');

        if(document.experiment_ref)
            throw Error('Experiment already assigned');

        if(!Number.isFinite(Date.parse(timestamp)))
            throw Error('Invalid finalization timestamp');

        const n=clone(document);

        n.state='finalizing';
        n.revision++;

        n.finalization={
            version:1,
            started_at:timestamp,
            plan:clone(plan),
            stage:'prepared',
            processing_history:clone(processingHistory),
            experiment_ref:null,
            outputs:null
        };

        return n;
    }

    function beginTreatments(document,plan,timestamp){
        const n=begin(document,plan,timestamp,null);

        const events=n.substrate_preparation||[];
        const ids=new Set();

        for(const event of events){
            if(!event.id||ids.has(event.id))
                throw Error('Invalid or duplicate treatment ID');

            ids.add(event.id);

            if(event.holder_ref!==n.holder_ref)
                throw Error('Treatment holder mismatch');

            if(!event.process_ref&&
               event.status!=='documented_local')
                throw Error('Invalid pending treatment status');
        }

        n.finalization.stage='treatments_pending';

        return n;
    }

    function recordTreatmentResult(document,eventId,processRef){
        if(document.state!=='finalizing'||
           document.finalization?.stage!=='treatments_pending')
            throw Error('Treatment finalization not active');

        const ref=reference(processRef);

        if(ref.uploadId!==document.finalization.plan.upload_id)
            throw Error('Treatment upload mismatch');

        const n=clone(document);

        const event=n.substrate_preparation?.find(
            e=>e.id===eventId
        );

        if(!event)
            throw Error('Unknown treatment event');

        if(event.process_ref){
            if(event.process_ref!==processRef)
                throw Error('Treatment process reference conflict');

            return n;
        }

        if(event.status!=='documented_local')
            throw Error('Invalid pending treatment status');

        if(n.substrate_preparation.some(
            e=>e.id!==eventId&&e.process_ref===processRef
        ))
            throw Error('Duplicate treatment process reference');

        event.process_ref=processRef;
        event.status='saved_nomad';

        n.revision++;

        return n;
    }

    function prepareAfterTreatments(
        document,processingHistory,physicalSnapshot
    ){
        if(document.state!=='finalizing'||
           document.finalization?.stage!=='treatments_pending')
            throw Error('Treatment finalization not active');

        if((document.substrate_preparation||[])
            .some(e=>!e.process_ref))
            throw Error('Pending surface treatments remain');

        if(!Array.isArray(processingHistory)||
           !processingHistory.length)
            throw Error('Missing processing history');

        if(!physicalSnapshot||
           physicalSnapshot.reference!==
               document.finalization.plan.physical_holder_ref)
            throw Error('Physical holder snapshot mismatch');

        const n=clone(document);

        n.finalization.processing_history=clone(processingHistory);
        n.finalization.physical_holder_snapshot=clone(physicalSnapshot);
        n.finalization.stage='prepared';

        n.revision++;

        return n;
    }

    const stages=[
        'prepared',
        'experiment_created',
        'layers_verified',
        'lifecycle_verified'
    ];

    function advance(document,stage,evidence){
        if(document.state!=='finalizing'||
           !document.finalization)
            throw Error('ELN is not finalizing');

        const current=stages.indexOf(
            document.finalization.stage
        );

        const next=stages.indexOf(stage);

        if(current<0||next!==current+1)
            throw Error('Invalid finalization transition');

        const n=clone(document);
        const f=n.finalization;

        if(stage==='experiment_created'){
            const identity=reference(
                evidence?.experiment_ref
            );

            if(identity.uploadId!==f.plan.upload_id)
                throw Error('Experiment upload mismatch');

            f.experiment_ref=identity.reference;
        }

        if(stage==='layers_verified'){
            const outputs=evidence?.outputs;

            if(!Array.isArray(outputs)||
               outputs.length!==
               f.plan.post_normalization_plan.length)
                throw Error('Incomplete stack outputs');

            const seen=new Set();

            for(const expected of
                f.plan.post_normalization_plan){

                const output=outputs.find(
                    x=>x.stack_id===expected.stack_id
                );

                if(!output)
                    throw Error('Missing stack output');

                const stack=reference(output.stack_ref);

                if(stack.uploadId!==f.plan.upload_id||
                   seen.has(stack.entryId))
                    throw Error('Invalid stack output');

                seen.add(stack.entryId);

                if(!Array.isArray(output.layer_refs)||
                   output.layer_refs.length!==
                   f.plan.layer_ids.length)
                    throw Error('Incomplete layer outputs');

                for(const value of output.layer_refs){
                    const layer=reference(value);

                    if(layer.uploadId!==f.plan.upload_id||
                       seen.has(layer.entryId))
                        throw Error('Invalid layer output');

                    seen.add(layer.entryId);
                }
            }

            f.outputs=clone(outputs);
        }

        if(stage==='lifecycle_verified'){
            if(evidence?.lifecycle_verified!==true)
                throw Error('Lifecycle not verified');
        }

        f.stage=stage;
        n.revision++;

        return n;
    }

    function complete(document,timestamp){
        if(document.state!=='finalizing'||
           document.finalization?.stage!==
           'lifecycle_verified')
            throw Error('Finalization incomplete');

        if(!Number.isFinite(Date.parse(timestamp)))
            throw Error('Invalid completion timestamp');

        const n=clone(document);
        const f=n.finalization;

        n.experiment_ref=f.experiment_ref;

        for(let i=0;i<f.plan.layer_ids.length;i++){
            const layer=n.layers.find(
                x=>x.id===f.plan.layer_ids[i]
            );

            if(!layer)
                throw Error('ELN layer missing');

            layer.physical_layer_refs=f.outputs.map(
                output=>output.layer_refs[i]
            );
        }

        n.state='closed_nomad';
        n.closed_at=timestamp;
        n.revision++;

        f.completed_at=timestamp;

        return n;
    }

    return {
        build,begin,advance,complete,
        beginTreatments,
        recordTreatmentResult,
        prepareAfterTreatments
    };
});
