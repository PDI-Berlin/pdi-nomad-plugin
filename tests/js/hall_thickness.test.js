
const test=require('node:test');
const assert=require('node:assert/strict');

const {
    hallThicknessParameters:convert,
    hallThicknessOptions:options
}=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'
);

function near(a,b,tol=1e-10){
    assert.ok(
        Math.abs(a-b)<=tol*Math.max(Math.abs(b),1e-30),
        `${a} differs from ${b}`
    );
}

const input={
    rs:{value:500,u:5,ci:[490,510]},
    density:{value:5e13,u:1e12,ci:[4.8e13,5.2e13]},
    mobility:{value:249.66,u:3},
    hall:{value:-12.483,u:0.1,ci:[-12.7,-12.2]}
};

test('2D mode preserves original sheet parameters',()=>{
    const r=convert(input);

    assert.equal(r.rs,input.rs);
    assert.equal(r.density,input.density);
    assert.equal(r.mobility,input.mobility);
    assert.equal(r.resistivity,undefined);

    near(r.conductance.value,0.002);
});

test('30 nm correct conversion to resistivity',()=>{
    const r=convert(input,30);

    near(r.resistivity.value,0.0015);
    near(r.resistivity.u,0.000015);
    near(r.conductivity.value,1/0.0015);
});

test('30 nm correct volume carrier concentration',()=>{
    const r=convert(input,30);

    near(r.density3d.value,5e13/3e-6);
    near(r.density3d.u,1e12/3e-6);
});

test('Hall mobility is independent of thickness',()=>{
    for(const d of [1,10,30,100,1000]){
        const r=convert(input,d);
        assert.equal(r.mobility.value,249.66);
    }
});

test('3D Hall coefficient preserves sign and SI units',()=>{
    const r=convert(input,30);
    near(r.hall3d.value,-12.483*30e-9);
});

test('Thickness uncertainty propagates in quadrature',()=>{
    const r=convert(input,30,2);

    near(
        r.resistivity.u,
        0.0015*Math.hypot(5/500,2/30)
    );

    near(
        r.density3d.u,
        (5e13/3e-6)*Math.hypot(1e12/5e13,2/30)
    );
});

test('Confidence intervals scale at fixed thickness',()=>{
    const r=convert(input,30);

    near(r.resistivity.ci[0],490*3e-6);
    near(r.resistivity.ci[1],510*3e-6);

    near(r.conductivity.ci[0],1/(510*3e-6));
    near(r.conductivity.ci[1],1/(490*3e-6));
});

test('Invalid thickness never produces 3D quantities',()=>{
    for(const d of [null,0,-1,NaN,Infinity]){
        const r=convert(input,d);
        assert.equal(r.resistivity,undefined);
        assert.equal(r.density3d,undefined);
    }
});

test('Missing measurement uncertainty is not zero',()=>{
    const r=convert({
        rs:{value:500,u:null}
    },30,2);

    assert.equal(r.resistivity.u,null);
    near(r.resistivity.thicknessU,0.0001);
});

test('Unbounded density interval remains unbounded',()=>{
    const r=convert({
        density:{value:5e13,ci:[1e13,Infinity]}
    },30);

    assert.equal(r.density3d.ci[1],Infinity);
});

test('Conversion never alters source parameters',()=>{
    const before=JSON.stringify(input);

    convert(input,30,2);

    assert.equal(JSON.stringify(input),before);
});

test('Nominal layer heights convert metres to nanometres',()=>{
    const r=options([
        {
            name:'BaSnO3',
            entry:{
                entry_id:'bso',
                data:{geometry:{height:30e-9}}
            }
        },
        {
            name:'LaInO3',
            entry:{
                entry_id:'lio',
                data:{geometry:{height:10e-9}}
            }
        }
    ]);

    assert.equal(r.length,3);
    near(r[0].nm,30);
    near(r[1].nm,10);
    near(r[2].nm,40);
    assert.equal(r[2].key,'total');
});

test('Unknown layer thickness prevents false total thickness',()=>{
    const r=options([
        {
            name:'BaSnO3',
            entry:{data:{geometry:{height:30e-9}}}
        },
        {name:'Unknown layer'}
    ]);

    assert.equal(r.length,1);
    assert.equal(r.some(o=>o.key==='total'),false);
});
