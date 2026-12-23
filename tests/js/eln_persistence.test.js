const test=require('node:test');
const assert=require('node:assert/strict');

const nomad=require(
 '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/eln_nomad.js'
);

function fixture(){
 const files=new Map();
 const calls=[];
 const faults={
  loseResponse:false,
  rejectWrite:false,
  corruptReadback:false
 };

 const holder={
  holder_ref:'../uploads/upload1/archive/holder1#data',
  holder_occupancy_verified:true
 };

 const document={
  format_version:'1.0',
  growth_run_id:'m12345',
  holder_ref:holder.holder_ref,
  revision:1,
  state:'finalizing',
  finalization:{stage:'prepared'}
 };

 const clone=x=>JSON.parse(JSON.stringify(x));

 function response(status,data){
  return {
   status,
   ok:status>=200&&status<300,
   json:async()=>clone(data)
  };
 }

 async function fetcher(url,options={}){
  const u=new URL(url,'https://mock.invalid');
  const method=options.method||'GET';

  calls.push({url,method,options});

  if(u.pathname==='/dashboards/pdi-lab/api/eln/save'&&
     method==='POST'){

   if(faults.rejectWrite)
    return response(403,{});

   const body=JSON.parse(options.body);

   assert.equal(body.upload_id,'upload1');
   assert.equal(body.holder_entry_id,'holder1');

   const name='pdi_eln__'+body.growth_run_id+'.json';
   const latest=files.get(name)||null;

   if(JSON.stringify(latest)!==JSON.stringify(body.expected))
    return response(409,{});

   const envelope={
    kind:'pdi-eln-draft',
    run:body.growth_run_id,
    holder_ref:holder.holder_ref,
    save_index:(latest?.save_index||0)+1,
    saved_at:new Date().toISOString(),
    document:clone(body.document)
   };

   files.set(name,clone(envelope));

   if(faults.corruptReadback)
    files.get(name).document.revision+=100;

   if(faults.loseResponse){
    faults.loseResponse=false;
    throw Error('Connection interrupted after write');
   }

   return response(200,envelope);
  }

  const prefix='/api/v1/uploads/upload1/raw/';

  if(!u.pathname.startsWith(prefix))
   throw Error('Unexpected request: '+url);

  if(method==='GET'){
   const name=decodeURIComponent(
    u.pathname.slice(prefix.length)
   );

   if(!files.has(name))
    return response(404,{});

   return response(200,files.get(name));
  }

  if(method==='PUT'){
   const name=u.searchParams.get('file_name');

   assert.equal(
    u.searchParams.get('overwrite_if_exists'),
    'false'
   );

   assert.equal(
    u.searchParams.get('trigger_processing'),
    'false'
   );

   if(faults.rejectWrite)
    return response(403,{});

   if(files.has(name))
    return response(409,{});

   const envelope=JSON.parse(options.body);

   if(faults.corruptReadback)
    envelope.document.revision+=100;

   files.set(name,envelope);

   if(faults.loseResponse){
    faults.loseResponse=false;
    throw Error('Connection interrupted after write');
   }

   return response(200,{});
  }

  throw Error('Unexpected method: '+method);
 }

 const client=nomad.client('/api/v1',fetcher);

 const writes=()=>calls.filter(
  c=>['PUT','POST'].includes(c.method)
 ).length;

 return {
  client,holder,document,files,calls,
  faults,writes,clone
 };
}

test('First checkpoint creates one verified revision',async()=>{
 const f=fixture();

 const p=f.client.createFinalizationPersistence(
  f.holder,null
 );

 const result=await p.persist(f.document);

 assert.deepEqual(result,f.document);
 assert.equal(p.getEnvelope().save_index,1);
 assert.equal(f.files.size,1);
 assert.equal(f.writes(),1);
});

test('Successive checkpoints increment save index',async()=>{
 const f=fixture();

 const p=f.client.createFinalizationPersistence(
  f.holder,null
 );

 await p.persist(f.document);

 const next=f.clone(f.document);
 next.revision++;
 next.finalization.stage='experiment_created';

 await p.persist(next);

 assert.equal(p.getEnvelope().save_index,2);
 assert.equal(f.files.size,1);

 assert.deepEqual(
  p.getEnvelope().document,next
 );
});

test('Identical checkpoint does not create another file',async()=>{
 const f=fixture();

 const p=f.client.createFinalizationPersistence(
  f.holder,null
 );

 await p.persist(f.document);
 await p.persist(f.document);

 assert.equal(f.files.size,1);
 assert.equal(f.writes(),1);
});

test('Lost HTTP response recovers committed checkpoint',async()=>{
 const f=fixture();

 f.faults.loseResponse=true;

 const p=f.client.createFinalizationPersistence(
  f.holder,null
 );

 const result=await p.persist(f.document);

 assert.deepEqual(result,f.document);
 assert.equal(p.getEnvelope().save_index,1);
 assert.equal(f.files.size,1);
 assert.equal(f.writes(),1);
});

test('Rejected write is not reported as successful',async()=>{
 const f=fixture();

 f.faults.rejectWrite=true;

 const p=f.client.createFinalizationPersistence(
  f.holder,null
 );

 await assert.rejects(
  p.persist(f.document),
  /403/
 );

 assert.equal(p.getEnvelope(),null);
 assert.equal(f.files.size,0);
});

test('Corrupted readback is rejected',async()=>{
 const f=fixture();

 f.faults.corruptReadback=true;

 const p=f.client.createFinalizationPersistence(
  f.holder,null
 );

 await assert.rejects(
  p.persist(f.document),
  /readback content mismatch/
 );

 assert.equal(p.getEnvelope(),null);
});

test('Conflicting writer cannot overwrite checkpoint',async()=>{
 const f=fixture();

 const a=f.client.createFinalizationPersistence(
  f.holder,null
 );

 const b=f.client.createFinalizationPersistence(
  f.holder,null
 );

 await a.persist(f.document);

 const different=f.clone(f.document);
 different.revision=99;

 await assert.rejects(
  b.persist(different),
  /another writer/
 );

 assert.equal(f.files.size,1);
 assert.equal(f.writes(),1);
 assert.equal(b.getEnvelope(),null);
});

test('Wrong holder identity prevents writing',async()=>{
 const f=fixture();

 const p=f.client.createFinalizationPersistence(
  f.holder,null
 );

 const wrong=f.clone(f.document);

 wrong.holder_ref=
  '../uploads/upload1/archive/other-holder#data';

 await assert.rejects(
  p.persist(wrong),
  /holder identity/
 );

 assert.equal(f.writes(),0);
});

test('Unverified holder prevents writing',async()=>{
 const f=fixture();

 f.holder.holder_occupancy_verified=false;

 const p=f.client.createFinalizationPersistence(
  f.holder,null
 );

 await assert.rejects(
  p.persist(f.document),
  /Verified holder required/
 );

 assert.equal(f.writes(),0);
});

test('Saved checkpoint can be resumed by new client',async()=>{
 const f=fixture();

 const a=f.client.createFinalizationPersistence(
  f.holder,null
 );

 await a.persist(f.document);

 const latest=await f.client.loadDraft(
  f.document.growth_run_id,f.holder
 );

 const b=f.client.createFinalizationPersistence(
  f.holder,latest
 );

 const next=f.clone(latest.document);
 next.revision++;
 next.finalization.stage='experiment_created';

 await b.persist(next);

 assert.equal(b.getEnvelope().save_index,2);
 assert.equal(f.files.size,1);
});

test('Callback receives verified persisted envelope',async()=>{
 const f=fixture();

 const events=[];

 const p=f.client.createFinalizationPersistence(
  f.holder,null,
  envelope=>events.push(f.clone(envelope))
 );

 await p.persist(f.document);

 assert.equal(events.length,1);

 assert.deepEqual(
  events[0],p.getEnvelope()
 );
});

test('Returned document cannot mutate saved envelope',async()=>{
 const f=fixture();

 const p=f.client.createFinalizationPersistence(
  f.holder,null
 );

 const result=await p.persist(f.document);

 result.revision=999;

 assert.equal(
  p.getEnvelope().document.revision,1
 );
});

function claimPlan(f,run='m12345'){
 return {
  growth_run_id:run,
  upload_id:'upload1',
  holder_ref:f.holder.holder_ref,
  physical_holder_ref:
   '../uploads/upload1/archive/physical1#data'
 };
}

test('Holder claim creates one persistent reservation',async()=>{
 const f=fixture();

 const claim=await f.client.claimHolder(
  claimPlan(f)
 );

 assert.equal(claim.growth_run_id,'m12345');
 assert.equal(claim.kind,'pdi-eln-holder-claim');
 assert.equal(f.files.size,1);
 assert.equal(f.writes(),1);
});

test('Same growth run can reuse holder claim',async()=>{
 const f=fixture();

 const first=await f.client.claimHolder(
  claimPlan(f)
 );

 const second=await f.client.claimHolder(
  claimPlan(f)
 );

 assert.deepEqual(first,second);
 assert.equal(f.writes(),1);
});

test('Different growth run cannot reuse holder claim',async()=>{
 const f=fixture();

 await f.client.claimHolder(claimPlan(f));

 await assert.rejects(
  f.client.claimHolder(claimPlan(f,'m99999')),
  /already reserved/
 );

 assert.equal(f.files.size,1);
 assert.equal(f.writes(),1);
});

test('Holder claim recovers lost HTTP response',async()=>{
 const f=fixture();

 f.faults.loseResponse=true;

 const result=await f.client.claimHolder(
  claimPlan(f)
 );

 assert.equal(result.growth_run_id,'m12345');
 assert.equal(f.files.size,1);
});

test('Rejected holder claim blocks finalization',async()=>{
 const f=fixture();

 f.faults.rejectWrite=true;

 await assert.rejects(
  f.client.claimHolder(claimPlan(f)),
  /403/
 );

 assert.equal(f.files.size,0);
});

test('Concurrent growth runs cannot both claim holder',async()=>{
 const f=fixture();

 const results=await Promise.allSettled([
  f.client.claimHolder(claimPlan(f,'m12345')),
  f.client.claimHolder(claimPlan(f,'m99999'))
 ]);

 assert.equal(
  results.filter(r=>r.status==='fulfilled').length,
  1
 );

 assert.equal(
  results.filter(r=>r.status==='rejected').length,
  1
 );

 assert.equal(f.files.size,1);
});

test('Holder claim rejects mismatched target upload',async()=>{
 const f=fixture();

 const plan=claimPlan(f);
 plan.upload_id='different-upload';

 await assert.rejects(
  f.client.claimHolder(plan),
  /Invalid holder claim identity/
 );

 assert.equal(f.writes(),0);
});
