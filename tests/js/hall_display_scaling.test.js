
const test=require('node:test');
const assert=require('node:assert/strict');

const {
    hallDisplayScale:scale,
    hallScaleTraces:traces
}=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'
);

function near(a,b){
    assert.ok(
        Math.abs(a-b)<1e-9*Math.max(1,Math.abs(b))
    );
}

test('Volume density axis uses 10^20 cm^-3',()=>{
    assert.equal(scale('density3d'),1e20);

    const r=traces([{
        y:[3.739e20],
        error_y:{array:[0.079e20]}
    }],scale('density3d'));

    near(r[0].y[0],3.739);
    near(r[0].error_y.array[0],0.079);
});

test('Resistivity axis uses micro-ohm cm',()=>{
    const r=traces([{
        y:[1.07e-4],
        error_y:{
            array:[2.1e-6],
            arrayminus:[1.9e-6]
        }
    }],scale('resistivity'));

    near(r[0].y[0],107);
    near(r[0].error_y.array[0],2.1);
    near(r[0].error_y.arrayminus[0],1.9);
});

test('50 nm Hall resistivity conversion',()=>{
    const r=traces([{
        y:[-0.25,0,0.25],
        error_y:{array:[0.005,0.005,0.005]}
    }],1e-6/(50*1e-7));

    near(r[0].y[0],-1.25);
    near(r[0].y[2],1.25);
    near(r[0].error_y.array[0],0.025);
});

test('Display scaling does not modify original traces',()=>{
    const a=[{
        y:[1e20],
        error_y:{array:[1e18]}
    }];

    const before=JSON.stringify(a);

    traces(a,1e20);

    assert.equal(JSON.stringify(a),before);
});

test('2D quantities and mobility retain existing scale',()=>{
    for(const key of ['rs','density','hall','mobility'])
        assert.equal(scale(key),1);
});

test('Fit lines and missing values retain their meaning',()=>{
    const r=traces([{
        x:[-1,0,1],
        y:[-1e-6,null,1e-6],
        mode:'lines'
    }],1e-6);

    assert.deepEqual(r[0].y,[-1,null,1]);
    assert.deepEqual(r[0].x,[-1,0,1]);
    assert.equal(r[0].mode,'lines');
});
