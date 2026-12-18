const test=require('node:test');
const assert=require('node:assert/strict');

const N=require(
 '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/eln_nomad.js'
);

function fixture(){
 const holder='../uploads/u/archive/holder#data';

 const envelope={
  kind:'pdi-eln-draft',
  run:'m84414',
  save_index:1,
  holder_ref:holder,
  document:{
   growth_run_id:'m84414',
   holder_ref:holder,
   state:'closed_nomad',
   experiment_ref:'../uploads/u/archive/experiment#data'
  }
 };

 const archive={
  metadata:{upload_id:'u',entry_id:'experiment'},
  data:{
   m_def:'pdi_nomad_plugin.mbe.processes.ExperimentMbePDI',
   lab_id:'m84414',
   substrate_holder:holder
  }
 };

 const f={envelope,archive,status:200,calls:[]};

 f.client=N.client('/api/v1',async(url,options={})=>{
  const method=options.method||'GET';
  f.calls.push({url,method});
  assert.equal(method,'GET');

  if(url.includes('/entries/experiment/archive'))
   return response(200,{data:{archive:f.archive}});

  if(url.includes('/raw/pdi_eln__m84414.json'))
   return response(f.status,f.envelope);

  throw Error('Unexpected request: '+url);
 });

 return f;
}

function response(status,data){
 return {status,ok:status===200,json:async()=>data};
}

test('Historical ELN loads without live holder lookup',async()=>{
 const f=fixture();
 const r=await f.client.readExperimentELN('experiment');
 assert.equal(r.run,'m84414');
 assert.equal(r.envelope.document.state,'closed_nomad');
 assert.equal(f.calls.length,2);
});

test('Historical native experiment without JSON',async()=>{
 const f=fixture();
 f.status=404;
 const r=await f.client.readExperimentELN('experiment');
 assert.equal(r.envelope,null);
});

test('Mismatched experiment reference rejected',async()=>{
 const f=fixture();
 f.envelope.document.experiment_ref=
  '../uploads/u/archive/other#data';

 await assert.rejects(
  f.client.readExperimentELN('experiment'),
  /identity mismatch/
 );
});

test('Forbidden raw document cannot be recovered',async()=>{
 const f=fixture();
 f.status=403;
 await assert.rejects(
  f.client.readExperimentELN('experiment'),/403/
 );
});

test('Recent experiments use visible scope and pagination',async()=>{
 let page=0;

 const client=N.client('/api/v1',async(url,options)=>{
  const body=JSON.parse(options.body);
  assert.equal(body.owner,'visible');
  assert.equal(body.pagination.order,'desc');

  page++;

  return response(200,{
   data:[{
    entry_id:'exp'+page,
    archive:{data:{lab_id:'m8441'+page}}
   }],
   pagination:page===1?{next_page_after_value:'next'}:{}
  });
 });

 const rows=await client.listRecentExperiments();

 assert.equal(rows.length,2);
 assert.equal(rows[0].run,'m84411');
 assert.equal(rows[1].entry_id,'exp2');
});
