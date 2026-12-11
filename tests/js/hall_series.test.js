
const test=require('node:test');
const assert=require('node:assert/strict');

const {HallSummary:H}=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'
);

function file(name,extra={}){
    return {
        name,
        kind:'vdp',
        current:50,
        temperature:296,
        entryId:'entry1',
        uploadId:'upload1',
        stageIds:['sample1'],
        points:[{b:0.2,y:-1.2}],
        ...extra
    };
}

test('Same raw folder and entry form one series',()=>{
    const g=H.groups([
        file('series1/a.dat'),
        file('series1/b.dat')
    ]);

    assert.equal(g.length,1);
    assert.equal(g[0].files.length,2);
});

test('Different raw directories never pool',()=>{
    const g=H.groups([
        file('series1/a.dat'),
        file('series2/b.dat')
    ]);

    assert.equal(g.length,2);
});

test('Different NOMAD entries never pool',()=>{
    const g=H.groups([
        file('series1/a.dat'),
        file('series1/b.dat',{entryId:'entry2'})
    ]);

    assert.equal(g.length,2);
});

test('Different uploads never pool',()=>{
    const g=H.groups([
        file('series1/a.dat'),
        file('series1/b.dat',{uploadId:'upload2'})
    ]);

    assert.equal(g.length,2);
});

test('Temperature-dependent series remain separate',()=>{
    const g=H.groups([
        file('series1/a.dat',{temperature:100}),
        file('series1/b.dat',{temperature:200})
    ]);

    assert.equal(g.length,2);
});

test('Different currents remain separate',()=>{
    const g=H.groups([
        file('series1/a.dat',{current:10}),
        file('series1/b.dat',{current:50})
    ]);

    assert.equal(g.length,2);
});

test('Windows and POSIX raw paths are normalized',()=>{
    assert.equal(
        H.rawDirectory({name:'series1\\a.dat'}),
        'series1'
    );

    assert.equal(
        H.rawDirectory({name:'series1/a.dat'}),
        'series1'
    );
});

test('VdP timestamp is read from the instrument header',()=>{
    assert.equal(
        H.measurementTimestamp(
            'Hall measurement\n16-Apr-26 ,  1:02 PM\nT = 296 K'
        ),
        Date.UTC(2026,3,16,13,2)
    );
});

test('Sweep timestamp is read from the instrument header',()=>{
    assert.equal(
        H.measurementTimestamp(
            'Bsweepdata\n06-May-26 8:30 PM\ncurrent: 50'
        ),
        Date.UTC(2026,4,6,20,30)
    );
});

test('AM and PM midnight and noon are handled correctly',()=>{
    assert.equal(
        H.measurementTimestamp('16-Apr-26 12:00 AM'),
        Date.UTC(2026,3,16,0,0)
    );

    assert.equal(
        H.measurementTimestamp('16-Apr-26 12:00 PM'),
        Date.UTC(2026,3,16,12,0)
    );
});

test('Invalid and absent timestamps are not invented',()=>{
    assert.equal(H.measurementTimestamp('no date'),null);

    assert.equal(
        H.measurementTimestamp('31-Feb-26 1:02 PM'),
        null
    );
});

test('Series time is midpoint of known measurement interval',()=>{
    const result=H.seriesTime([
        {text:'16-Apr-26 1:00 PM'},
        {text:'16-Apr-26 3:00 PM'},
        {text:'no date'}
    ]);

    assert.equal(result.start,Date.UTC(2026,3,16,13));
    assert.equal(result.end,Date.UTC(2026,3,16,15));
    assert.equal(result.time,Date.UTC(2026,3,16,14));
    assert.equal(result.known,2);
    assert.equal(result.total,3);
});

function result(time,temperature,corrected=false){
    return {
        time,temperature,
        temperatureCorrected:corrected,
        calculated:{rs:{value:15000,u:10}}
    };
}

test('One series cannot enable transport evolution',()=>{
    assert.equal(
        H.evolutionAvailable([result(1000,296)]).available,
        false
    );
});

test('Two distinct measurement times enable time evolution',()=>{
    const a=H.evolutionAvailable([
        result(1000,296),
        result(2000,296)
    ]);

    assert.equal(a.time,true);
    assert.equal(a.temperature,false);
});

test('Distinct measured temperatures enable temperature evolution',()=>{
    const a=H.evolutionAvailable([
        result(1000,100),
        result(1000,200)
    ]);

    assert.equal(a.time,false);
    assert.equal(a.temperature,true);
});

test('Corrected room temperature is not a measured temperature',()=>{
    const a=H.evolutionAvailable([
        result(1000,296,true),
        result(1000,100)
    ]);

    assert.equal(a.temperature,false);
});

test('Missing timestamps do not create time evolution',()=>{
    const a=H.evolutionAvailable([
        result(null,296),
        result(null,296)
    ]);

    assert.equal(a.available,false);
});
