const test=require('node:test');
const assert=require('node:assert/strict');

const H=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/hdf5_channels.js'
);

function row(name,property='',unit=''){
    return {
        channel:{
            name,property,
            path:'/'+name,
            series:{unit}
        },
        x:[0,1,2],
        y:[1,2,3]
    };
}

test('All EPIC temperatures share one Celsius axis',()=>{
    const plot=H.plotModel([
        row('Indi_PID_MV'),
        row('SnO2_PID_MV','','°C'),
        row('Sb2O3_PID_MV'),
        row('Sub_PID_MV')
    ],'test');

    assert.ok(plot.data.every(t=>t.yaxis==='y'));
    assert.equal(plot.layout.yaxis.title,'Temperature (°C)');
    assert.equal(plot.layout.yaxis2,undefined);
});

test('All pressure channels share one logarithmic mbar axis',()=>{
    const plot=H.plotModel([
        row('MC_PG_MV'),
        row('MIG_PG_MV','','mbar')
    ],'test');

    assert.ok(plot.data.every(t=>t.yaxis==='y'));
    assert.equal(plot.layout.yaxis.type,'log');
    assert.equal(plot.layout.yaxis.title,'Pressure (mbar)');
});

test('Gas flows and plasma powers share selection and time axis',()=>{
    const rows=[
        row('MFC1_MF_MV','flow_rate','meter ** 3 / second'),
        row('MFC2_MF_MV','flow_rate','meter ** 3 / second'),
        row('MFC1_Forward_MV','forward_power','W'),
        row('MFC1_Reflect_MV','reflected_power','W')
    ];

    const groups=H.physicalGroups(rows.map(r=>r.channel));

    assert.equal(groups.length,1);
    assert.equal(groups[0][0],'Gas flow / plasma power');
    assert.equal(groups[0][1].items.length,4);

    const plot=H.plotModel(rows,'test');

    assert.ok(plot.data.every(t=>t.xaxis==='x'));
    assert.equal(plot.layout.yaxis2.side,'right');
    assert.equal(plot.layout.yaxis2.overlaying,'y');
});

test('Clock axes remain synchronized and wheel zoom is disabled',()=>{
    const start=Date.parse('2026-09-03T07:33:06.343Z');

    const plot=H.plotModel([
        row('SnO2_PID_MV'),
        row('MC_PG_MV')
    ],'test',{
        fileStart:start,
        archiveStart:start
    });

    assert.equal(plot.data[0].x[0],'2026-09-03 09:33:06.343');
    assert.equal(plot.layout.xaxis.type,'date');
    assert.equal(plot.layout.xaxis2.matches,'x');
    assert.equal(plot.layout.xaxis2.showticklabels,true);
    assert.equal(plot.config.scrollZoom,false);
});
