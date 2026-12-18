const test=require('node:test');
const assert=require('node:assert/strict');

const create=require(
 '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/pdi_write_feedback.js'
);

test('Repeated clicks execute only one write',async()=>{
 const feedback=create(globalThis);
 let calls=0;

 const task=async()=>{
  calls++;
  return 'saved';
 };

 const first=feedback.run('save','Saving',task);
 const second=feedback.run('save','Saving',task);

 assert.equal(first,second);
 assert.equal(await first,'saved');
 assert.equal(calls,1);
});

test('Failed write can be retried',async()=>{
 const feedback=create(globalThis);

 await assert.rejects(
  feedback.run('save','Saving',async()=>{
   throw Error('Upload failed');
  }),
  /Upload failed/
 );

 const result=await feedback.run(
  'save','Saving',async()=>'saved'
 );

 assert.equal(result,'saved');
});

test('Different operations remain independent',async()=>{
 const feedback=create(globalThis);

 const result=await Promise.all([
  feedback.run('holder','Saving holder',async()=>1),
  feedback.run('library','Saving library',async()=>2)
 ]);

 assert.deepEqual(result,[1,2]);
});
