
const test=require('node:test');
const assert=require('node:assert/strict');

const {Hall}=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'
);

const near=(a,b,t=1e-6)=>
    assert.ok(Math.abs(a-b)<t,`${a} != ${b}`);

test('Symmetric VdP',()=>{
    const r=Hall.vdp(100,100);
    near(r.f,1);
    near(r.rs,Math.PI*100/Math.log(2));
});

test('Asymmetric VdP and reciprocity',()=>{
    near(Hall.vdp(3151.35,3450.35).rs,14949.999199,1e-4);
    near(Hall.vdp(10,100).rs,Hall.vdp(100,10).rs);
    assert.ok(Hall.vdp(10,100).f<1);
    assert.equal(Hall.vdp(-1,2),null);
});

test('VdP analytical uncertainty',()=>{
    const r=Hall.vdp(100,100,1,1);
    near(r.u,Math.PI/Math.log(2)/Math.sqrt(2));

    const h=.001;
    const a=3151.35,b=3450.35;
    const d=Hall.vdp(a,b);
    near(d.da,
        (Hall.vdp(a+h,b).rs-Hall.vdp(a-h,b).rs)/(2*h),
        1e-5);
    near(d.db,
        (Hall.vdp(a,b+h).rs-Hall.vdp(a,b-h).rs)/(2*h),
        1e-5);
});

test('Student t critical values',()=>{
    near(Hall.tcrit(1),12.7062047,1e-5);
    near(Hall.tcrit(10),2.22813885,1e-5);
});

test('OLS and absolute WLS',()=>{
    const p=[-1,0,1].map(b=>({b,y:2+3*b,u:1}));
    const f=Hall.fit(p);
    near(f.slope,3);
    near(f.intercept,2);
    near(f.r2,1);
    near(f.se,0);
    near(Hall.fit(p,true).se,Math.sqrt(.5));
});

test('Degenerate fit',()=>{
    assert.equal(Hall.fit([{b:1,y:2},{b:1,y:3}]),null);
    assert.ok(Number.isNaN(
        Hall.fit([{b:0,y:2},{b:1,y:3}]).se
    ));
});

test('Density confidence interval crossing zero',()=>{
    const r=Hall.transport(
        {slope:1,se:1,ci:[-1,3]},null
    );
    assert.equal(r.ci[1],Infinity);
    assert.equal(r.mu,null);
});
