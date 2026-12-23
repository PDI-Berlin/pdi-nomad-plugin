const test=require('node:test');
const assert=require('node:assert/strict');

const writer=require(
 '../../src/pdi_nomad_plugin/mbe/new_mbe_experiment/static/mbe_nomad_write.js'
);

function fixture(){
 const uploadId='test-upload';
 const entryId='test-experiment';
 const filename='m84414_mbe_exp.archive.json';

 const holderRef=
  '../uploads/'+uploadId+'/archive/filled-holder#data';

 const timestamp='2026-12-11T12:00:00Z';

 const experiment={
  m_def:'pdi_nomad_plugin.mbe.processes.ExperimentMbePDI',
  name:'m84414',
  lab_id:'m84414',
  method:'Molecular Beam Epitaxy'
 };

 let raw=null;
 let writes=0;
 let loseResponse=false;
 let processedOverride={};

 const response=(status,data)=>({
  status,
  ok:status>=200&&status<300,
  json:async()=>structuredClone(data),
  text:async()=>JSON.stringify(data)
 });

 const fetch=async(url,options={})=>{
  if(options.method==='PUT'){
   writes++;

   assert.match(url,/overwrite_if_exists=false/);

   if(raw)return response(409,{error:'Exists'});

   const file=options.body.get('file');
   raw=JSON.parse(await file.text());

   if(loseResponse){
    loseResponse=false;
    throw Error('Simulated connection loss');
   }

   return response(200,{});
  }

  if(url.endsWith('/raw/'+filename)){
   return raw
    ?response(200,raw)
    :response(404,{});
  }

  if(url.endsWith('/entries/'+entryId+'/archive')){
   if(!raw)return response(404,{});

   return response(200,{
    data:{
     archive:{
      metadata:{entry_id:entryId,upload_id:uploadId},
      data:{
       ...raw.data,
       ...processedOverride
      }
     }
    }
   });
  }

  throw Error('Unexpected request: '+url);
 };

 const client=writer.createClient({
  fetch,
  apiBase:'https://mock.invalid/api/v1',
  entryIdForFile:async()=>entryId,
  wait:async()=>{}
 });

 return {
  experiment,
  uploadId,
  entryId,
  filename,
  holderRef,
  timestamp,
  get writes(){return writes;},
  get raw(){return raw;},
  set raw(value){raw=value;},
  set loseResponse(value){loseResponse=value;},
  set processedOverride(value){processedOverride=value;},

  ensure(){
   return client.ensureExperiment(
    uploadId,filename,experiment,holderRef,timestamp
   );
  }
 };
}

test('Create native experiment exactly once',async()=>{
 const f=fixture();
 const result=await f.ensure();

 assert.equal(f.writes,1);
 assert.equal(result.entryId,f.entryId);
 assert.equal(f.raw.data.datetime,f.timestamp);

 assert.equal(
  f.raw.data.substrate_holder.reference,
  f.holderRef
 );

 assert.equal(f.raw.data.start_time,undefined);
 assert.equal(f.raw.data.end_time,undefined);
 assert.equal(f.raw.data.samples,undefined);
});

test('Resume without creating duplicate experiment',async()=>{
 const f=fixture();

 const first=await f.ensure();
 const second=await f.ensure();

 assert.deepEqual(first,second);
 assert.equal(f.writes,1);
});

test('Recover after upload response was lost',async()=>{
 const f=fixture();
 f.loseResponse=true;

 const result=await f.ensure();

 assert.equal(result.entryId,f.entryId);
 assert.equal(f.writes,1);

 await f.ensure();

 assert.equal(f.writes,1);
});

test('Reject conflicting existing raw archive',async()=>{
 const f=fixture();

 await f.ensure();

 f.raw.data.description='Conflicting experiment';

 await assert.rejects(
  ()=>f.ensure(),
  /conflicts/
 );

 assert.equal(f.writes,1);
});

test('Reject incorrect processed holder reference',async()=>{
 const f=fixture();

 f.processedOverride={
  substrate_holder:{
   reference:'../uploads/test-upload/archive/wrong#data'
  }
 };

 await assert.rejects(
  ()=>f.ensure(),
  /identity mismatch/
 );
});

test('Reject manual physical growth start',async()=>{
 const f=fixture();

 f.experiment.start_time=f.timestamp;

 await assert.rejects(
  ()=>f.ensure(),
  /Invalid ELN experiment data/
 );

 assert.equal(f.writes,0);
});
