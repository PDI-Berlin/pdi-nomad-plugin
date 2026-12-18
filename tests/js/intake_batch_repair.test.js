const test=require('node:test');
const assert=require('node:assert/strict');

const R=require(
 '../../src/pdi_nomad_plugin/mbe/substrate_intake/static/intake_batch_repair.js'
);

test('Verify batch frozen and same references',()=>{
 const data={
  m_def:'pdi_nomad_plugin.mbe.materials.SubstrateBatchMbe',
  lab_id:'B',
  trigger_create_substrate:false,
  substrates:[
   {reference:'../uploads/u/archive/a#data'}
  ],
  components:[
   {pure_substance:{molecular_formula:'GdScO3'}}
  ]
 };

 const expected={
  schema:data.m_def,
  lab_id:'B',
  children:[['u','a']],
  formula:'GdScO3',
  fields:{}
 };

 assert.equal(R.verified(data,expected),true);
 assert.equal(
  R.verified({...data,trigger_create_substrate:true},expected),
  false
 );
 assert.equal(
  R.verified({...data,substrates:[]},expected),
  false
 );
});

test('Reject conflicting parent or Lab ID',()=>{
 const data={
  m_def:'pdi_nomad_plugin.mbe.materials.SubstrateMbe',
  lab_id:'A',
  parent_sample:{reference:'../uploads/u/archive/b#data'}
 };

 const expected={
  schema:data.m_def,
  lab_id:'A',
  parent:['u','b'],
  fields:{}
 };

 assert.equal(R.verified(data,expected),true);
 assert.equal(
  R.verified({...data,lab_id:'changed'},expected),
  false
 );
 assert.equal(
  R.verified(data,{...expected,parent:['u','other']}),
  false
 );
});

test('Prefill existing and agreeing child properties',()=>{
 const batch={
  supplier:'CTC',
  geometry:{m_def:'square',width:0.005}
 };

 const children=[
  {
   supplier:'other',
   supplier_id:'CTC',
   components:[{pure_substance:{molecular_formula:'GdScO3'}}],
   geometry:{m_def:'square',width:0.005,height:0.0005},
   polishing:'Single-side'
  },
  {
   supplier_id:'CTC',
   geometry:{m_def:'square',width:0.005,height:0.0005},
   polishing:'Double-side'
  }
 ];

 const {result,suggested,conflicts}=
  R.prefillProperties(batch,children);

 assert.equal(result.supplier,'CTC');
 assert.equal(result.supplier_id,'CTC');

 assert.equal(
  result.components[0].pure_substance.molecular_formula,
  'GdScO3'
 );

 assert.equal(result.geometry.width,0.005);
 assert.equal(result.geometry.height,0.0005);
 assert.equal(result.polishing,undefined);
 assert.ok(conflicts.includes('polishing'));
 assert.ok(suggested.some(x=>x.startsWith('chemical formula')));
});

test('Conflicting child formulas remain blank',()=>{
 const {result,conflicts}=R.prefillProperties({},[
  {components:[{pure_substance:{molecular_formula:'GdScO3'}}]},
  {components:[{pure_substance:{molecular_formula:'MgO'}}]}
 ]);

 assert.equal(result.components,undefined);
 assert.ok(conflicts.includes('chemical formula'));
});

test('Only explicitly edited metadata is corrected by default',()=>{
 const original={
  material:'GdScO3',
  charge:'OLD',
  extended_charge:'MN1234',
  supplier:'CTC',
  crystal_id:'GdScO3_110K',
  subsections:{}
 };

 const current={...original,charge:'0815-0815-04'};

 const result=R.correctionSelection(
  current,original,
  ['material','supplier','charge','crystal_id'],
  'matching'
 );

 assert.deepEqual(result.correction_fields,['charge_id']);
 assert.deepEqual(result.clear_fields,[]);
 assert.equal(result.correction_scope,'matching');
});

test('Synchronize mode explicitly includes completed properties',()=>{
 const original={
  material:'GdScO3',
  supplier:'CTC',
  subsections:{}
 };

 const result=R.correctionSelection(
  original,original,['material','supplier'],'sync'
 );

 assert.ok(result.correction_fields.includes('components'));
 assert.ok(result.correction_fields.includes('supplier'));
 assert.equal(result.correction_scope,'all');
});

test('Removing a stored dopant is an explicit clear operation',()=>{
 const original={
  subsections:{dopants:[{element:'La'}]}
 };

 const current={subsections:{}};

 const result=R.correctionSelection(
  current,original,[],'all'
 );

 assert.deepEqual(result.clear_fields,['dopants']);
});
