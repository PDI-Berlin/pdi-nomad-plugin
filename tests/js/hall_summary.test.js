
const test=require('node:test');
const assert=require('node:assert/strict');

const {HallSummary:H}=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'
);

const near=(a,b,t=1e-6)=>
    assert.ok(Math.abs(a-b)<t,`${a} != ${b}`);

function fixture(b,temp=296,current=50){
    return {
        name:`test_${b}.dat`,
        kind:'vdp',
        current,temperature:temp,
        points:[
            {b:-b,y:2+6*b,u:0.1},
            {b:0,y:2,u:0.1},
            {b:b,y:2-6*b,u:0.1}
        ]
    };
}

test('Student t 95 percent critical values',()=>{
    near(H.t95(1),12.7062047,1e-5);
    near(H.t95(2),4.3026527,1e-5);
    near(H.t95(6),2.4469118,1e-5);
    near(H.t95(20),2.0859634,1e-5);
});

test('Room temperature grouping preserves original readings',()=>{
    const a=fixture(0.2,2654.97);
    const b=fixture(0.3,296.6);
    const c=fixture(0.4,1289.07);

    assert.equal(H.groups([a,b,c]).length,3);

    const g=H.groups([a,b,c],true);

    assert.equal(g.length,1);
    assert.equal(g[0].files.length,3);
    assert.equal(g[0].temperature,296);
    assert.equal(a.temperature,2654.97);
});

test('Different currents are not pooled',()=>{
    const g=H.groups([
        fixture(0.2,296,50),
        fixture(0.3,296,100)
    ],true);

    assert.equal(g.length,2);
});

test('Seven files produce seven independent odd points',()=>{
    const files=Array.from({length:7},(_,i)=>
        fixture((i+2)/10)
    );

    const p=H.oddPoints(files);

    assert.equal(p.length,7);
    near(p[0].y,-1.2);
    near(p[0].offset,2);
    near(p[0].u,Math.sqrt(2)*0.05);

    const fit=H.originFit(p);

    assert.equal(fit.n,7);
    assert.equal(fit.df,6);
    near(fit.slope,-6);
    near(fit.intercept,0);
    near(fit.se,0);
});

test('Origin fit uncertainty and confidence interval',()=>{
    const p=[
        {b:1,y:2},
        {b:2,y:5},
        {b:3,y:6}
    ];

    const f=H.originFit(p);

    near(f.slope,30/14);
    assert.equal(f.df,2);

    const expected=Math.sqrt(
        p.reduce((s,v)=>
            s+(v.y-f.slope*v.b)**2,0
        )/2/14
    );

    near(f.se,expected);
    near(f.ci[1]-f.slope,4.3026527*expected,1e-6);
});

test('Sheet resistance repeatability and SEM',()=>{
    const s=H.statistics([14900,15000,15100]);

    near(s.value,15000);
    near(s.sd,100);
    near(s.u,100/Math.sqrt(3));
});

test('Single sheet resistance has unknown repeatability',()=>{
    const s=H.statistics([15000]);

    assert.equal(s.u,null);
    assert.equal(s.ci,null);
});

test('Density and mobility use correct units',()=>{
    const f={
        slope:-6,se:0.1,
        ci:[-6.25,-5.75]
    };

    const s={value:15000,u:20};
    const t=H.transport(f,s);

    near(t.n/1e14,1.0402515124);
    near(t.mu,4);
    near(t.umu,4*Math.hypot(0.1/6,20/15000));
    assert.equal(t.type,'n-type');
});

test('Unresolved Hall sign and unbounded density',()=>{
    const t=H.transport({
        slope:-0.1,se:1,ci:[-2,2]
    },null);

    assert.equal(t.type,'Unresolved');
    assert.equal(t.densityCI[1],Infinity);
});

test('Incomplete field pairs do not enter origin fit',()=>{
    const a=fixture(0.2);
    a.points=a.points.filter(p=>p.b>=0);

    assert.equal(H.oddPoints([a]).length,0);
    assert.equal(H.originFit([]),null);
});
