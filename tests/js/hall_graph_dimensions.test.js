
const test=require('node:test');
const assert=require('node:assert/strict');

const {
    hallGraphQuantity:quantity,
    hallThicknessParameters:convert,
    HallSummary:H
}=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'
);

test('Resistance graph switches to resistivity',()=>{
    assert.equal(quantity('rs',true),'resistivity');
    assert.equal(quantity('resistivity',false),'rs');
});

test('Carrier density switches between sheet and bulk',()=>{
    assert.equal(quantity('density',true),'density3d');
    assert.equal(quantity('density3d',false),'density');
});

test('Conductance switches to conductivity',()=>{
    assert.equal(quantity('conductance',true),'conductivity');
    assert.equal(quantity('conductivity',false),'conductance');
});

test('Signed Hall coefficient switches dimensions',()=>{
    assert.equal(quantity('hall',true),'hall3d');
    assert.equal(quantity('hall3d',false),'hall');
});

test('Absolute Hall coefficient switches dimensions',()=>{
    assert.equal(quantity('hallabs',true),'hall3dabs');
    assert.equal(quantity('hall3dabs',false),'hallabs');
});

test('Mobility graph remains unchanged',()=>{
    assert.equal(quantity('mobility',true),'mobility');
    assert.equal(quantity('mobility',false),'mobility');
});

test('Repeated dimension selection is idempotent',()=>{
    assert.equal(quantity('resistivity',true),'resistivity');
    assert.equal(quantity('rs',false),'rs');
    assert.equal(quantity('density3d',true),'density3d');
});

function exampleSeries(d=30){
    return [40,120].map((temperature,i)=>({
        temperature,
        temperatureCorrected:false,
        current:50,
        kind:'vdp',
        stageIds:['sample'],
        time:1000+i*3600000,
        files:[{name:'example.dat'}],
        calculated:convert({
            rs:{
                value:500+i*100,
                u:5,
                ci:[490+i*100,510+i*100]
            },
            density:{
                value:5e13+i*1e13,
                u:1e12
            },
            hall:{
                value:-12.5-i,
                u:0.1
            }
        },d)
    }));
}

function near(a,b){
    assert.ok(
        Math.abs(a-b)<=1e-10*Math.max(Math.abs(b),1e-30),
        `${a} differs from ${b}`
    );
}

test('3D graph uses actual resistivity and scaled error bars',()=>{
    const result=H.evolutionData(exampleSeries(),{
        x:'temperature',
        y:'resistivity',
        source:'calculated',
        uncertainty:'standard'
    });

    assert.equal(result.available,true);

    const points=result.traces.flatMap(t=>t.points);

    near(points[0].y,500*30e-7);
    near(points[0].hi,5*30e-7);
    near(points[0].lo,5*30e-7);
});

test('3D concentration graph contains volume density',()=>{
    const result=H.evolutionData(exampleSeries(),{
        x:'temperature',
        y:'density3d',
        source:'calculated'
    });

    assert.equal(result.available,true);

    const points=result.traces.flatMap(t=>t.points);

    near(points[0].y,5e13/(30e-7));
});

test('Absolute 3D Hall graph preserves magnitude',()=>{
    const result=H.evolutionData(exampleSeries(),{
        x:'temperature',
        y:'hall3dabs',
        source:'calculated'
    });

    assert.equal(result.available,true);

    const points=result.traces.flatMap(t=>t.points);

    near(points[0].y,12.5*30e-9);
});

test('3D quantities unavailable without conducting thickness',()=>{
    const result=H.evolutionData(exampleSeries(null),{
        x:'temperature',
        y:'resistivity',
        source:'calculated'
    });

    assert.equal(result.available,false);
});
