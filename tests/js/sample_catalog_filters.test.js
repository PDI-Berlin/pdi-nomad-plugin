const test=require('node:test');
const assert=require('node:assert/strict');

const D=require(
 '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'
);

function fixture(grower1='GH'){
 const ref=id=>'../uploads/u/archive/'+id+'#data';

 const api={
  EXP:'example.Experiment',
  STACK:'example.Stack',
  CUT:'example.Cut'
 };

 const entry=(id,data)=>({entry_id:id,data});

 const experiment=(id,run,grower,date,outputs)=>entry(id,{
  m_def:api.EXP,
  lab_id:run,
  description:'Grower: '+grower+'\nELN experiment date: '+date,
  samples:outputs.map(ref)
 });

 const stack=(id,films)=>entry(id,{
  m_def:api.STACK,name:id,
  layers:films.map(ref)
 });

 const film=(id,formula)=>entry(id,{
  m_def:'example.Film',
  components:[{pure_substance:{molecular_formula:formula}}]
 });

 const experiments=[
  experiment('e1','m84414',grower1,'2026-12-11',['s1','s2']),
  experiment('e2','m84414','PK','2026-12-11',['s3']),
  experiment('e3','m84415','GH','2025-01-01',['s4'])
 ];

 const all=[
  ...experiments,
  stack('s1',['f1','f2']),
  stack('s2',['f3']),
  stack('s3',['f2']),
  stack('s4',['f3']),
  film('f1','SnO'),
  film('f2','BaSnO3'),
  film('f3','SnO2')
 ];

 api.query=async()=>experiments;

 let reads=0;
 const catalog=D.createCatalog(
  '/api/v1',api,
  async(base,ids)=>{
   reads++;
   return all.filter(e=>ids.includes(e.entry_id));
  },
  async()=>[]
 );

 return {catalog,reads:()=>reads};
}

test('No filters require no extra archive requests',async()=>{
 const f=fixture();
 assert.equal((await f.catalog.filterRuns()).length,2);
 assert.equal(f.reads(),0);
});

test('SnO matches exact material, not SnO2',async()=>{
 const f=fixture();
 const rows=await f.catalog.filterRuns({material:'SnO'});
 assert.equal(rows.length,1);
 assert.deepEqual(rows[0].outputIds,['s1']);
});

test('Material filter handles heterostructures and subscripts',async()=>{
 const f=fixture();
 const rows=await f.catalog.filterRuns({material:'BaSnO₃'});
 assert.deepEqual(rows[0].outputIds,['s1','s3']);
});

test('Material and grower match the same experiment',async()=>{
 const f=fixture();
 const rows=await f.catalog.filterRuns({
  material:'BaSnO3',grower:'gh'
 });
 assert.deepEqual(rows[0].outputIds,['s1']);
});

test('Growth date range is inclusive',async()=>{
 const f=fixture();
 const rows=await f.catalog.filterRuns({
  from:'2026-12-11',to:'2026-12-11'
 });
 assert.equal(rows.length,1);
 assert.equal(rows[0].run,'m84414');
});

test('Filtered sample list excludes nonmatching outputs',async()=>{
 const f=fixture();
 const rows=await f.catalog.filterRuns({material:'SnO'});
 const samples=await f.catalog.runSamples(
  rows[0].run,rows[0].outputIds
 );
 assert.deepEqual(samples.map(s=>s.id),['s1']);
});

test('Changing filters reuses cached metadata',async()=>{
 const f=fixture();
 await f.catalog.filterRuns({material:'SnO'});
 const count=f.reads();
 await f.catalog.filterRuns({material:'BaSnO3'});
 assert.equal(f.reads(),count);
});

test('Nominal and stored doping use scientific notation',()=>{
 const row=D.layerSummary({},{
  entry_id:'film1',
  data:{
   m_def:'example.Film',
   name:'BaSnO3',
   description:
    'Nominal dopant: La\n'+
    'Nominal doping value: 10000000000000000000 cm^-3',
   dopants:[{element:'La',doping_level:1e25}]
  }
 });

 assert.match(row.nominal,/La · 1E19/);
 assert.match(row.stored,/La · 1E19 cm⁻³/);
});

test('Dropdown includes all known materials and growers',async()=>{
 const f=fixture();
 const options=await f.catalog.filterOptions();

 assert.deepEqual(options.materials.sort(),['BaSnO3','SnO','SnO2']);
 assert.deepEqual(options.growers.sort(),['GH','PK']);
});

test('Material AND requires all materials in the same stack',async()=>{
 const f=fixture();
 const rows=await f.catalog.filterRuns({
  materials:['SnO','BaSnO3'],materialMode:'and'
 });

 assert.deepEqual(rows[0].outputIds,['s1']);
});

test('Material OR accepts either material',async()=>{
 const f=fixture();
 const rows=await f.catalog.filterRuns({
  materials:['SnO','BaSnO3'],materialMode:'or'
 });

 assert.deepEqual(rows[0].outputIds,['s1','s3']);
});

test('Grower OR accepts different experiment authors',async()=>{
 const f=fixture();
 const rows=await f.catalog.filterRuns({
  growers:['GH','PK'],growerMode:'or'
 });

 assert.deepEqual(rows[0].outputIds,['s1','s2','s3']);
});

test('Grower AND requires co-growers in the same experiment',async()=>{
 const f=fixture('GH; PK');
 const rows=await f.catalog.filterRuns({
  growers:['GH','PK'],growerMode:'and'
 });

 assert.deepEqual(rows[0].outputIds,['s1','s2']);
});

test('Comparison includes only matching experiment references',async()=>{
 const f=fixture();

 const rows=await f.catalog.filterRuns({
  materials:['BaSnO3'],
  growers:['GH']
 });

 assert.deepEqual(rows[0].experimentIds,['e1']);
 assert.deepEqual(rows[0].outputIds,['s1']);
});
