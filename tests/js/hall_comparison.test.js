
const test=require('node:test');
const assert=require('node:assert/strict');

const {HallSummary:H}=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'
);

const near=(a,b,t=1e-8)=>
    assert.ok(Math.abs(a-b)<t,`${a} != ${b}`);

function fixture(rs,hall,n,mu){
    return {
        software:{
            rs:{value:rs,u:2},
            hall:{value:hall,u:0.1},
            density:{value:n,u:null},
            mobility:{value:mu,u:null}
        }
    };
}

test('Software mean, SD and SEM are calculated separately',()=>{
    const files=[
        fixture(14900,-5.7,1e14,3.8),
        fixture(15000,-5.8,1.1e14,3.9),
        fixture(15100,-5.9,1.2e14,4.0)
    ];

    const a=H.softwareStatistics(files);

    near(a.rs.value,15000);
    near(a.rs.sd,100);
    near(a.rs.u,100/Math.sqrt(3));
    near(a.hall.value,-5.8);
    near(a.hall.sd,0.1);

    assert.equal(a.rs.n,3);
    assert.deepEqual(a.rs.reportedUncertainties,[2,2,2]);
});

test('Software statistics ignore missing values',()=>{
    const a=H.softwareStatistics([
        {software:{rs:{value:15000,u:2}}},
        {software:{rs:null}},
        {}
    ]);

    assert.equal(a.rs.n,1);
    assert.equal(a.rs.u,null);
    assert.equal(a.rs.totalFiles,3);
    assert.equal(a.hall.value,undefined);
});

test('Comparison uses independently recalculated parameters',()=>{
    const rows=H.comparison(
        {slope:-6,se:0.1},
        {value:14900,u:10},
        {n:1e14,un:1e12,mu:4,umu:0.1},
        [fixture(15000,-5.8,1.1e14,3.9)]
    );

    const rs=rows.find(r=>r.key==='rs');
    const hall=rows.find(r=>r.key==='hall');

    near(rs.calculated.value,14900);
    near(rs.software.value,15000);
    near(rs.deviation,-100/150);
    near(hall.deviation,100*(-6+5.8)/5.8);
});

test('Comparison handles absent sweep software results',()=>{
    const rows=H.comparison(
        {slope:-6,se:0.1},
        null,
        {n:1e14,un:1e12},
        [{software:{}}]
    );

    assert.equal(rows.length,4);
    assert.ok(rows.every(r=>r.deviation===null));
});

test('Electrical measurement tabs separate formats',()=>{
    const files=[
        {kind:'vdp'},
        {kind:'vdp'},
        {kind:'sweep'},
        {kind:'iv'},
        {kind:'cv'},
        {kind:'unknown'},
        {error:'unavailable'}
    ];

    const tabs=H.measurementTabs(files);

    assert.equal(tabs.vdp.length,2);
    assert.equal(tabs.sweep.length,1);
    assert.equal(tabs.iv.length,1);
    assert.equal(tabs.cv.length,1);
    assert.equal(tabs.unknown.length,2);
});

test('Measurements of different physical stages are not pooled',()=>{
    const fixture={
        kind:'vdp',
        current:50,
        temperature:296,
        points:[{b:0.2,y:-1.2}]
    };

    const g=H.groups([
        {...fixture,name:'a.dat',stageIds:['A']},
        {...fixture,name:'b.dat',stageIds:['B']},
        {...fixture,name:'c.dat',stageIds:['A']}
    ],true);

    assert.equal(g.length,2);
    assert.equal(g[0].files.length,2);
});

test('Sweep filenames from different entries remain distinct',()=>{
    const fixture={
        kind:'sweep',
        current:50,
        temperature:296,
        name:'sweep.dat',
        points:[{b:0.2,y:-1.2}]
    };

    const g=H.groups([
        {...fixture,entryId:'entry1'},
        {...fixture,entryId:'entry2'}
    ]);

    assert.equal(g.length,2);
});

test('Stage reference ordering does not split a series',()=>{
    const fixture={
        kind:'vdp',
        current:50,
        temperature:296,
        points:[{b:0.2,y:-1.2}]
    };

    const g=H.groups([
        {...fixture,name:'a.dat',stageIds:['A','B']},
        {...fixture,name:'b.dat',stageIds:['B','A']}
    ]);

    assert.equal(g.length,1);
});
