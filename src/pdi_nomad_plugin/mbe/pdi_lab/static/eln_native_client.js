(function(root,factory){
    const api=factory();

    if(typeof module!=='undefined'&&module.exports)
        module.exports=api;

    if(root)root.ELNNativeClient=api;

})(typeof window!=='undefined'?window:null,function(){
    'use strict';

    function createClient({
        fetch,
        apiBase,
        nativeWriter,
        lifecycleWriter,
        sampleLifecycle
    }){
        if(typeof fetch!=='function'||
           typeof apiBase!=='string'||
           !apiBase.trim()||
           !nativeWriter||
           !lifecycleWriter||
           !sampleLifecycle){
            throw Error('Missing native ELN dependencies');
        }

        const base=apiBase.replace(/\/+$/,'');

        async function entryIdForFile(uploadId,filename){
            if(!uploadId||!filename){
                throw Error('Upload ID and filename required');
            }

            const params=new URLSearchParams({
                upload_id:uploadId,
                filename
            });

            const response=await fetch(
                'api/entry-id?'+params.toString()
            );

            if(!response.ok){
                throw Error(
                    'Could not calculate NOMAD entry ID: HTTP '+
                    response.status
                );
            }

            const result=await response.json();

            if(typeof result.entry_id!=='string'||
               !result.entry_id.trim()){
                throw Error('NOMAD entry ID is missing');
            }

            return result.entry_id;
        }

        const writer=nativeWriter.createClient({
            apiBase:base,
            fetch,
            entryIdForFile
        });

        const lifecycle=lifecycleWriter.createClient({
            fetch,
            nomadApiBase:()=>base,
            PdiSampleLifecycle:sampleLifecycle
        });

        return {writer,lifecycle,entryIdForFile};
    }

    return {createClient};
});
