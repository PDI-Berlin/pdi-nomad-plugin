const test = require('node:test');
const assert = require('node:assert/strict');

const moduleUnderTest = require(
 '../..'+
 '/src/pdi_nomad_plugin/mbe/pdi_lab/static/eln_native_client.js'
);

function fixture(response){
 const calls=[];
 const dependencies={};

 const fetch=async(url)=>{
  calls.push(url);
  return response||{
   ok:true,
   json:async()=>({entry_id:'native-entry-123'})
  };
 };

 const nativeWriter={
  createClient(options){
   dependencies.writer=options;
   return {type:'writer'};
  }
 };

 const lifecycleWriter={
  createClient(options){
   dependencies.lifecycle=options;
   return {type:'lifecycle'};
  }
 };

 const sampleLifecycle={load:async()=>({})};

 const client=moduleUnderTest.createClient({
  fetch,
  apiBase:'/nomad-oasis/api/v1/',
  nativeWriter,
  lifecycleWriter,
  sampleLifecycle
 });

 return {
  client,calls,dependencies,fetch,sampleLifecycle
 };
}

test('Native client uses configured NOMAD API base',()=>{
 const f=fixture();

 assert.equal(
  f.dependencies.writer.apiBase,
  '/nomad-oasis/api/v1'
 );

 assert.equal(
  f.dependencies.lifecycle.nomadApiBase(),
  '/nomad-oasis/api/v1'
 );
});

test('Native client shares fetch and lifecycle dependencies',()=>{
 const f=fixture();

 assert.equal(f.dependencies.writer.fetch,f.fetch);
 assert.equal(f.dependencies.lifecycle.fetch,f.fetch);

 assert.equal(
  f.dependencies.lifecycle.PdiSampleLifecycle,
  f.sampleLifecycle
 );

 assert.equal(f.client.writer.type,'writer');
 assert.equal(f.client.lifecycle.type,'lifecycle');
});

test('Entry ID uses original server endpoint',async()=>{
 const f=fixture();

 const id=await f.client.entryIdForFile(
  'upload-123',
  'm12345_mbe_exp.archive.json'
 );

 assert.equal(id,'native-entry-123');

 assert.equal(
  f.calls[0],
  'api/entry-id?upload_id=upload-123'+
  '&filename=m12345_mbe_exp.archive.json'
 );
});

test('Entry ID query parameters are safely encoded',async()=>{
 const f=fixture();

 await f.client.entryIdForFile(
  'upload+a',
  'folder/a b.archive.json'
 );

 const query=new URLSearchParams(
  f.calls[0].split('?')[1]
 );

 assert.equal(query.get('upload_id'),'upload+a');

 assert.equal(
  query.get('filename'),
  'folder/a b.archive.json'
 );
});

test('Entry ID rejects HTTP errors',async()=>{
 const f=fixture({ok:false,status:403});

 await assert.rejects(
  f.client.entryIdForFile('upload','file'),
  /403/
 );
});

test('Entry ID rejects missing server result',async()=>{
 const f=fixture({
  ok:true,
  json:async()=>({})
 });

 await assert.rejects(
  f.client.entryIdForFile('upload','file'),
  /entry ID is missing/
 );
});

test('Entry ID rejects missing input without request',async()=>{
 const f=fixture();

 await assert.rejects(
  f.client.entryIdForFile('','file'),
  /required/
 );

 assert.equal(f.calls.length,0);
});

test('Native client rejects missing dependencies',()=>{
 assert.throws(
  ()=>moduleUnderTest.createClient({}),
  /Missing native ELN dependencies/
 );
});
