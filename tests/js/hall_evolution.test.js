
const test=require('node:test');
const assert=require('node:assert/strict');

const {HallSummary:H}=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'
);

function series(time,temperature,extra={}){
    return {
        time,temperature,
        current:50,
        kind:'vdp',
        stageIds:['sample1'],
        temperatureCorrected:false,
        calculated:{
            rs:{value:15000,u:100,ci:[14800,15200]},
            hall:{value:-6,u:0.1,ci:[-6.2,-5.8]},
            density:{value:1e14,u:1e12},
            mobility:{value:4,u:0.1}
        },
        software:{
            rs:{value:15100,u:120}
        },
        files:[{}],
        ...extra
    };
}

test('Time evolution requires distinct timestamps',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(1000,296)
    ]);

    assert.equal(a.available,false);
});

test('Elapsed time is expressed in hours',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(3601000,296)
    ]);

    assert.equal(a.available,true);

    assert.deepEqual(
        a.traces[0].points.map(p=>p.x),
        [0,1]
    );
});

test('Sheet resistance and uncertainty convert to kOhm',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(3601000,296)
    ]);

    const p=a.traces[0].points[0];

    assert.equal(p.y,15);
    assert.equal(p.lo,0.1);
    assert.equal(p.hi,0.1);
});

test('Temperature evolution uses measured temperatures',()=>{
    const a=H.evolutionData([
        series(1000,100),
        series(1000,200)
    ],{x:'temperature'});

    assert.equal(a.available,true);

    assert.deepEqual(
        a.traces[0].points.map(p=>p.x),
        [100,200]
    );
});

test('Assumed temperature excluded from temperature evolution',()=>{
    const a=H.evolutionData([
        series(1000,100),
        series(2000,296,{
            temperatureCorrected:true
        })
    ],{x:'temperature'});

    assert.equal(a.available,false);
});

test('Inverse temperature is expressed as 1000/T',()=>{
    const a=H.evolutionData([
        series(1000,100),
        series(1000,200)
    ],{x:'inverse'});

    assert.deepEqual(
        a.traces[0].points.map(p=>p.x),
        [5,10]
    );
});

test('Logarithmic elapsed time excludes zero',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(3601000,296),
        series(7201000,296)
    ],{xscale:'log'});

    assert.deepEqual(
        a.traces[0].points.map(p=>p.x),
        [1,2]
    );

    assert.ok(a.warnings.length);
});

test('Negative Hall coefficient is not silently rectified',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(3601000,296)
    ],{y:'hall',yscale:'log'});

    assert.equal(a.traces.length,0);
});

test('Explicit Hall magnitude supports logarithmic scaling',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(3601000,296)
    ],{y:'hallabs',yscale:'log'});

    assert.equal(a.available,true);
    assert.equal(a.traces[0].points[0].y,6);
});

test('Confidence intervals produce asymmetric error bars',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(3601000,296)
    ],{uncertainty:'confidence'});

    const p=a.traces[0].points[0];

    assert.equal(p.lo,0.2);
    assert.equal(p.hi,0.2);
});

test('Unavailable confidence intervals remain missing',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(3601000,296)
    ],{
        y:'mobility',
        uncertainty:'confidence'
    });

    assert.equal(a.traces[0].points[0].lo,null);
});

test('Software and recalculated data remain separate traces',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(3601000,296)
    ],{source:'both'});

    assert.equal(a.traces.length,2);

    assert.equal(
        a.traces[0].points[0].y,15
    );

    assert.equal(
        a.traces[1].points[0].y,15.1
    );
});

test('Different sample stages are not connected',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(2000,296,{
            stageIds:['sample2']
        })
    ],{x:'date'});

    assert.equal(a.traces.length,2);
});

test('Different measurement currents remain separate',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(2000,296,{current:10})
    ],{x:'date'});

    assert.equal(a.traces.length,2);
});

test('Time evolution separates different temperatures',()=>{
    const a=H.evolutionData([
        series(1000,100),
        series(2000,200)
    ],{x:'date'});

    assert.equal(a.traces.length,2);
});

test('Provisional sweep results do not enter evolution',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(2000,296,{provisional:true})
    ],{x:'date'});

    assert.equal(a.available,false);
});

test('Unresolved carrier density does not enter evolution',()=>{
    const a=H.evolutionData([
        series(1000,296),
        series(2000,296,{
            carrierType:'Unresolved'
        })
    ],{x:'date',y:'density'});

    assert.equal(a.available,false);
});

test('Graph builder stays unavailable for one series',()=>{
    assert.equal(
        H.evolutionOptions([series(1000,296)]).length,
        0
    );
});

test('Graph builder becomes available for repeated measurements',()=>{
    assert.ok(
        H.evolutionOptions([
            series(1000,296),
            series(3601000,296)
        ]).length>0
    );
});
