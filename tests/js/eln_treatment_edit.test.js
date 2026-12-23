const test=require('node:test');
const assert=require('node:assert/strict');

const M=require(
 '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/eln_model.js'
);

function fixture(){
 const d=M.blank('m12345');

 d.grower='GH';
 d.holder_occupancy_verified=true;
 d.holder_ref='../uploads/u/archive/h#data';

 d.positions=[{
  position:'A',
  usage:'substrate',
  substrate_id:'sample1',
  substrate_ref:'../uploads/u/archive/s#data'
 }];

 const recipe={
  name:'Annealing 1',
  reference:'../uploads/u/archive/r#data',
  snapshot:{description:'',steps:[]}
 };

 const params={
  gas_flows:[
   {gas:'O2',controller:'MFC1',flow_sccm:0.33},
   {gas:null,controller:'MFC2',flow_sccm:null}
  ],
  comment:'Original comment',
  power_W:null
 };

 return {d,recipe,params};
}

test('Treatment edit preserves event identity',()=>{
 const f=fixture();

 const original=M.saveTreatmentDraft(
  f.d,f.recipe,f.params
 );

 const event=original.substrate_preparation[0];

 const updated=M.updateTreatmentDraft(
  original,event.id,
  {...f.recipe,name:'Annealing 2'},
  {...f.params,comment:'Updated comment'}
 );

 const result=updated.substrate_preparation[0];

 assert.equal(updated.substrate_preparation.length,1);
 assert.equal(result.id,event.id);
 assert.deepEqual(result.timestamp,event.timestamp);
 assert.deepEqual(result.targets,event.targets);
 assert.equal(result.recipe.name,'Annealing 2');
 assert.equal(result.parameters.comment,'Updated comment');
 assert.equal(result.process_ref,null);
 assert.equal(updated.revision,original.revision+1);

 assert.equal(
  original.substrate_preparation[0].parameters.comment,
  'Original comment'
 );
});

test('Local treatment can be deleted',()=>{
 const f=fixture();

 const original=M.saveTreatmentDraft(
  f.d,f.recipe,f.params
 );

 const result=M.removeTreatmentDraft(
  original,original.substrate_preparation[0].id
 );

 assert.equal(result.substrate_preparation.length,0);
 assert.equal(original.substrate_preparation.length,1);
 assert.equal(result.revision,original.revision+1);
});

test('Native treatment cannot be edited or deleted',()=>{
 const f=fixture();

 let d=M.saveTreatmentDraft(f.d,f.recipe,f.params);
 const id=d.substrate_preparation[0].id;

 d=M.markTreatmentSaved(
  d,id,'../uploads/u/archive/process#data'
 );

 assert.throws(
  ()=>M.updateTreatmentDraft(d,id,f.recipe,f.params),
  /cannot be edited/
 );

 assert.throws(
  ()=>M.removeTreatmentDraft(d,id),
  /cannot be deleted/
 );
});

test('Finalizing treatment cannot be edited or deleted',()=>{
 const f=fixture();

 const d=M.saveTreatmentDraft(f.d,f.recipe,f.params);
 const id=d.substrate_preparation[0].id;

 d.state='finalizing';

 assert.throws(
  ()=>M.updateTreatmentDraft(d,id,f.recipe,f.params),
  /read-only/
 );

 assert.throws(
  ()=>M.removeTreatmentDraft(d,id),
  /read-only/
 );
});
