const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').resolve(__dirname,'../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'),'utf8');
const start=source.indexOf('    const RheedTimeline=(()=>{');
const end=source.indexOf('    async function addRheedGrowthTimeline',start);
assert.ok(start>=0&&end>start);
const T=vm.runInNewContext(source.slice(start,end)+'\nRheedTimeline',{URL});
const e={entry_id:'one'};
const time='2026-07-23T12:00:00.123+02:00';
test('timezone explicit, not browser-dependent',()=>{
 assert.equal(T.absolute(time),Date.parse('2026-07-23T10:00:00.123Z'));
 assert.equal(T.absolute('2026-07-23T12:00:00'),null);
});
test('video duration from number of frames and interval',()=>{
 const r=T.event({result_type:'video',start_time:time,frame_interval_s:0.5,number_of_frames:11},e,0);
 assert.equal(r.end-r.start,5000);
 assert.equal(T.event({result_type:'video',start_time:time},e,0).end,null);
});
test('image variants group by same exact timestamp',()=>{
 const a=T.event({images:'a.tif',datetime:time},e,0),b=T.event({images:'b.tif',datetime:time},e,1);
 assert.equal(T.groups([a,b]).length,1);
 assert.equal(T.groups([a,b])[0].events.length,2);
});
test('UTC axis maps without offset',()=>{
 const a=T.axis([{x:['2026-07-23T09:00:00Z','2026-07-23T11:00:00Z']}],'off');
 assert.equal(a.map(T.absolute(time)),T.absolute(time));
});
test('offset axis preserves displayed local clock',()=>{
 const a=T.axis([{x:['2026-07-23T11:00:00+02:00','2026-07-23T13:00:00+02:00']}],'off');
 assert.equal(a.map(T.absolute(time)),T.wall(time));
});
test('naive axis requires explicit confirmation',()=>{
 const d=[{x:['2026-07-23T11:00:00','2026-07-23T13:00:00']}];
 assert.equal(T.axis(d,'off'),null);
 assert.equal(T.axis(d,'berlin').map(T.absolute(time)),T.wall(time));
});
test('winter Berlin timezone',()=>{
 const d=[{x:['2026-12-09T10:00:00','2026-12-09T15:00:00']}];
 assert.equal(T.axis(d,'berlin').map(Date.parse('2026-12-09T11:00:00Z')),T.wall('2026-12-09T12:00:00'));
});
test('ambiguous DST hour not overlaid',()=>{
 const d=[{x:['2026-10-25T01:00:00','2026-10-25T04:00:00']}];
 assert.ok(Number.isNaN(T.axis(d,'berlin').map(Date.parse('2026-10-25T00:30:00Z'))));
});
test('mixed timezone plot not guessed',()=>{
 assert.equal(T.axis([{x:['2026-07-23T11:00:00','2026-07-23T13:00:00+02:00']}],'berlin'),null);
});
test('out-of-range flags excluded, video clipped',()=>{
 const a=T.event({images:'a',datetime:'2026-07-23T09:00:00Z'},e,1);
 const b=T.event({result_type:'video',start_time:'2026-07-23T09:00:00Z',end_time:'2026-07-23T11:00:00Z'},e,2);
 const traces=T.traces(T.groups([a,b]),{lo:Date.parse('2026-07-23T10:00:00Z'),hi:Date.parse('2026-07-23T12:00:00Z'),map:t=>t});
 assert.equal(traces.length,1);
 assert.equal(traces[0].x[0],'2026-07-23T10:00:00.000');
 assert.equal(traces[0].customdata[1][1],'one:2');
});
test('explicit CSV duration retained in notes wins over frame-derived interval',()=>{
 const r=T.event({result_type:'video',start_time:time,end_time:'2026-07-23T12:00:01.123+02:00',notes:'duration_s=125.25',frame_interval_s:.5,number_of_frames:11},e,0);
 assert.equal(r.end-r.start,125250);
 assert.equal(r.durationSource,'CSV duration');
 assert.equal(T.durationFromNotes('duration_s=1 duration_s=2'),null);
});
test('never links a raw video, placeholder or unsafe URL',()=>{
 for(const bad of ['recording.dst','file:///c:/recording.dst','javascript:alert(1)','https://example.invalid/rheed/recording.dst','https://user:pass@storage.example.org/v.dst'])
   assert.equal(T.externalVideoUrl(bad),null);
 assert.equal(T.externalVideoUrl('https://storage.example.org/v.dst'),'https://storage.example.org/v.dst');
});

test('thumbnail layout excludes videos, crowded and clipped positions',()=>{
 const groups=[{start:0},{start:40},{start:50},{start:115},{start:200,video:true},{start:250}];
 const out=T.thumbnailSlots(groups,x=>x,0,260);
 assert.equal(JSON.stringify(out.map(p=>p.x)),JSON.stringify([0,115,250]));
});

test('EPIC local clock regression',()=>{
 for(const [utc,local] of [
  ['2026-12-09T13:09:14.114Z','2026-12-09T14:09:14.114'],
  ['2026-07-23T12:09:14.114Z','2026-07-23T14:09:14.114']
 ]){
  const day=utc.slice(0,10),d=Date.parse(utc);
  for(const z of ['', '+00:00']){
   const x=[{x:[day+'T10:00:00'+z,day+'T16:00:00'+z]}];
   assert.equal(T.axis(x,'epic').map(d),T.wall(local));
  }
  assert.equal(T.localAxis(d,d+1000).map(d),T.wall(local));
 }
});

test('HDF5 recording CSV produces an exact video interval',()=>{
 const start2=source.indexOf('    function rheedH5Rows(');
 const end2=source.indexOf('    function rheedStage(',start2);
 const parse=vm.runInNewContext(source.slice(start2,end2)+'\nrheedH5Rows',{RheedTimeline:T});
 const csv='record_type,recording_status,recording_id,m8_id,file_name,video_start_time,video_end_time,number_of_frames,file_path\n'+
 'recording,complete,id,m84412_A,"test,video.h5",2026-12-09T12:23:46.101067+00:00,2026-12-09T13:04:34.685760+00:00,3077,https://example.invalid/rheed/test.h5';
 const v=parse(csv);
 assert.equal(v.length,1);
 assert.equal(v[0].name,'test,video.h5');
 const ev=T.event(v[0],{entry_id:'one'},0);
 assert.equal(ev.end-ev.start,2448584);
 assert.equal(ev.videoLink,null);
});

test('video rail clips to visible range and omits image events',()=>{
 const groups=[{video:true,start:10,end:90},
               {video:true,start:120,end:150},
               {video:false,start:40,end:null}];
 const slots=T.videoSlots(groups,t=>t,25,75);
 assert.equal(slots.length,1);
 assert.equal(slots[0].left,25);
 assert.equal(slots[0].width,50);
});
