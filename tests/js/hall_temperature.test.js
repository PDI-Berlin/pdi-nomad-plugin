
const test=require('node:test');
const assert=require('node:assert/strict');

const {HallFiles:F,HallSummary:H}=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'
);

function resolve(path,tags=[],header=412){
    return F.resolveTemperature(path,tags,header);
}

function file(name,tags=[],header=412){
    return F.applyTemperature({
        name,
        kind:'vdp',
        current:50,
        temperature:header,
        entryId:'entry1',
        uploadId:'upload1',
        stageIds:['sample1'],
        points:[{b:0.2,y:-1.2}],
        warnings:[]
    },tags);
}

test('Compact global temperature tag overrides PT100',()=>{
    const r=resolve('sample/a.dat',['T=180K']);
    assert.equal(r.temperature,180);
    assert.equal(r.temperatureSource,'Global temperature tag');
});

test('File-specific tag takes priority over global tag',()=>{
    const r=resolve('sample/a.dat',[
        'T=180K',
        'HallTemperature:a.dat=60K'
    ]);

    assert.equal(r.temperature,60);
});

test('Mixed file-specific temperature tags remain separate',()=>{
    const tags=[
        'HallTemperature:a.dat=60K',
        'HallTemperature:b.dat=150K'
    ];

    assert.equal(resolve('sample/a.dat',tags).temperature,60);
    assert.equal(resolve('sample/b.dat',tags).temperature,150);
});

test('Legacy global temperature tags remain supported',()=>{
    assert.equal(
        resolve('sample/a.dat',['Temperature:180.0K']).temperature,
        180
    );
});

test('Global tag takes priority over filename',()=>{
    assert.equal(
        resolve('sample/a_150K.dat',['T=180K']).temperature,
        180
    );
});

test('Filename temperature overrides header',()=>{
    assert.equal(
        resolve('m83366_60K_50uA_200mT_cfg2.dat').temperature,
        60
    );
});

test('Decimal filename temperatures are recognized',()=>{
    assert.equal(resolve('a_4.2K.dat').temperature,4.2);
    assert.equal(resolve('a_4,2K.dat').temperature,4.2);
});

test('Folder temperature provides a fallback',()=>{
    assert.equal(
        resolve('m83366/150K/a.dat').temperature,
        150
    );
});

test('Filename temperature takes priority over folder',()=>{
    assert.equal(
        resolve('m83366/150K/a_60K.dat').temperature,
        60
    );
});

test('File-specific tags match the correct filename only',()=>{
    assert.equal(
        resolve('sample/b_150K.dat',[
            'HallTemperature:a.dat=60K'
        ]).temperature,
        150
    );
});

test('Conflicting file tags do not silently select a temperature',()=>{
    const r=resolve('a.dat',[
        'HallTemperature:a.dat=60K',
        'HallTemperature:a.dat=150K'
    ]);

    assert.equal(r.temperature,null);
    assert.equal(r.temperatureProtected,true);
    assert.ok(r.warnings.length);
});

test('Conflicting legacy global tags cannot silently pool data',()=>{
    const r=resolve('a.dat',[
        'Temperature:60K',
        'Temperature:150K'
    ]);

    assert.equal(r.temperature,null);
});

test('Original PT100 temperature remains available',()=>{
    const d=file('a_60K.dat');
    assert.equal(d.headerTemperature,412);
    assert.equal(d.temperature,60);
    assert.equal(d.points[0].temp,60);
});

test('Clearly invalid header temperature remains unknown',()=>{
    assert.equal(resolve('a.dat',[],999).temperature,null);
});

test('Room-temperature option does not override filename',()=>{
    const d=file('a_60K.dat');
    const g=H.groups([d],true);

    assert.equal(g[0].temperature,60);
    assert.equal(g[0].temperatureCorrected,false);
});

test('Room-temperature option does not override confirmed tag',()=>{
    const g=H.groups([file('a.dat',['T=180K'])],true);

    assert.equal(g[0].temperature,180);
    assert.equal(g[0].temperatureCorrected,false);
});

test('Room-temperature option still overrides unconfirmed header',()=>{
    const g=H.groups([file('a.dat')],true);

    assert.equal(g[0].temperature,296);
    assert.equal(g[0].temperatureCorrected,true);
});

test('Mixed temperatures in one entry create independent series',()=>{
    const tags=[
        'HallTemperature:a.dat=60K',
        'HallTemperature:b.dat=150K'
    ];

    const g=H.groups([
        file('a.dat',tags),
        file('b.dat',tags)
    ],true);

    assert.deepEqual(
        g.map(x=>x.temperature).sort((a,b)=>a-b),
        [60,150]
    );
});

test('Uniform global temperature combines all files in one series',()=>{
    const tags=['T=180K'];

    const g=H.groups([
        file('a.dat',tags,412),
        file('b.dat',tags,418)
    ]);

    assert.equal(g.length,1);
    assert.equal(g[0].temperature,180);
    assert.equal(g[0].files.length,2);
});

test('Confirmed and assumed 296 K remain distinct',()=>{
    const g=H.groups([
        file('a.dat',['T=296K']),
        file('b.dat')
    ],true);

    assert.equal(g.length,2);
});

test('Conflicting temperature remains unknown in RT mode',()=>{
    const g=H.groups([
        file('a.dat',['T=60K','T=150K'])
    ],true);

    assert.equal(g[0].temperature,null);
});

test('Temperature evolution uses resolved temperatures',()=>{
    const groups=H.groups([
        file('sample/a_60K.dat'),
        file('sample/b_150K.dat')
    ],true);

    const series=groups.map(g=>({
        ...g,
        calculated:{rs:{value:15000,u:10}}
    }));

    assert.equal(
        H.evolutionAvailable(series).temperature,
        true
    );

    const result=H.evolutionData(series,{
        x:'temperature',
        y:'rs',
        source:'calculated',
        uncertainty:'none'
    });

    assert.deepEqual(
        result.traces
            .flatMap(t=>t.points.map(p=>p.x))
            .sort((a,b)=>a-b),
        [60,150]
    );
});
