const test=require('node:test');
const assert=require('node:assert/strict');

const H=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/hdf5_channels.js'
);

function channel(name,property='',unit='',extra={}){
    return {
        name,
        property,
        path:'/'+name,
        series:{unit},
        ...extra
    };
}

test('Growth defaults select MFC, plasma, preferred pressure and substrate',()=>{
    const channels=[
        channel('MFC1_MF_MV','','sccm'),
        channel('MFC2_MF_MV','flow_rate','sccm'),
        channel('MFC1_Forward_MV','forward_power','W'),
        channel('MFC1_Reflect_MV','reflected_power','W'),
        channel('GC_Inficon_PG_MV','pressure','mbar'),
        channel('GC_Atmion_PG_MV','pressure','mbar'),
        channel('MC_PG_MV','pressure','mbar'),
        channel('Sub_PID_MV','temperature','C'),
        channel('Unused_PID_MV','temperature','C')
    ];

    const selected=H.defaultGrowthChannels(channels);

    assert.deepEqual(
        selected.map(c=>c.name),
        [
            'MFC1_MF_MV',
            'MFC2_MF_MV',
            'MFC1_Forward_MV',
            'MFC1_Reflect_MV',
            'GC_Inficon_PG_MV',
            'GC_Atmion_PG_MV',
            'Sub_PID_MV'
        ]
    );
});

test('Measured cell temperatures require an explicit used-cell path',()=>{
    const channels=[
        channel('Ba_PID_MV','temperature','C'),
        channel('SnO2_PID_MV','temperature','C'),
        channel('Unused_PID_MV','temperature','C')
    ];

    const selected=H.defaultGrowthChannels(
        channels,
        ['/Ba_PID_MV','/SnO2_PID_MV']
    );

    assert.deepEqual(
        selected.map(c=>c.name),
        ['Ba_PID_MV','SnO2_PID_MV']
    );
});

test('Preferred pressure can be identified from metadata',()=>{
    const selected=H.defaultGrowthChannels([
        channel('GC_PG_MV','pressure','mbar',{
            series:{unit:'mbar',longName:'GC Inficon'}
        })
    ]);

    assert.equal(selected.length,1);
});

test('Standard-volume flows and plasma share two axes',()=>{
    const rows=[
        channel('MFC1_MF_MV','flow_rate','sccm'),
        channel('MFC2_MF_MV','flow_rate','slm'),
        channel('MFC1_Forward_MV','forward_power','W'),
        channel('MFC1_Reflect_MV','reflected_power','W')
    ].map(channel=>({
        channel,
        x:[0,1],
        y:[1,2]
    }));

    const plot=H.plotModel(rows,'test');

    assert.match(plot.layout.yaxis.title,/sccm/);
    assert.equal(plot.layout.yaxis2.side,'right');
    assert.equal(plot.data[0].yaxis,'y');
    assert.equal(plot.data[1].yaxis,'y');
    assert.deepEqual(plot.data[1].y,[1000,2000]);
    assert.equal(plot.data[2].yaxis,'y2');
    assert.equal(plot.data[3].yaxis,'y2');
    assert.match(plot.data[3].name,/Backward power/);
});

test('Actual abbreviated GC pressure names are selected',()=>{
    const selected=H.defaultGrowthChannels([
        channel('GC_Infi_PG_MV','','mbar'),
        channel('GC_AtmioN_PG_MV','','mbar'),
        channel('MC_PG_MV','','mbar')
    ]);

    assert.deepEqual(selected.map(c=>c.name),[
        'GC_Infi_PG_MV',
        'GC_AtmioN_PG_MV'
    ]);
});

test('BaSnO3 defaults to base cells and substrate',()=>{
    const channels=[
        'Bar_PID_MV',
        'BarHL_PID_MV',
        'Sn_PID_MV',
        'SnOx_PID_MV',
        'SnHL_PID_MV',
        'SnOxHL_PID_MV',
        'AlOx_PID_MV',
        'La_PID_MV',
        'Sub_PID_MV'
    ].map(name=>channel(name,'temperature','C'));

    const entry={upload_id:'u1',data:{steps:[]}};

    const layers=[{
        material:'BaSnO3',
        entry:{
            data:{
                components:[{
                    pure_substance:{molecular_formula:'BaSnO3'}
                }]
            }
        }
    }];

    const cellPaths=H.layerCellTemperaturePaths(
        entry,layers,channels
    );

    const selected=H.defaultGrowthChannels(
        channels,cellPaths
    );

    assert.deepEqual(selected.map(c=>c.name),[
        'Bar_PID_MV',
        'Sn_PID_MV',
        'SnOx_PID_MV',
        'Sub_PID_MV'
    ]);
});

test('Four EPIC channels without recorded units share one dual-axis plot',()=>{
    const rows=[
        channel('MFC1_MF_MV'),
        channel('MFC2_MF_MV'),
        channel('MFC1_Forward_MV'),
        channel('MFC1_Reflect_MV')
    ].map(channel=>({
        channel,x:[0,1],y:[1,2]
    }));

    const plot=H.plotModel(rows,'test');

    assert.deepEqual(
        plot.data.map(trace=>trace.xaxis),
        ['x','x','x','x']
    );

    assert.deepEqual(
        plot.data.map(trace=>trace.yaxis),
        ['y','y','y2','y2']
    );

    assert.equal(plot.layout.yaxis2.side,'right');
    assert.equal(plot.layout.yaxis2.overlaying,'y');
    assert.equal(plot.layout.xaxis2,undefined);
});

test('Temperature and pressure do not split the gas plasma panel',()=>{
    const rows=[
        channel('Ba_PID_MV','temperature','C'),
        channel('GC_Infi_PG_MV','pressure','mbar'),
        channel('MFC1_MF_MV'),
        channel('MFC2_MF_MV'),
        channel('MFC1_Forward_MV'),
        channel('MFC1_Reflect_MV')
    ].map(channel=>({
        channel,x:[0,1],y:[1,2]
    }));

    const plot=H.plotModel(rows,'test');

    const gasPlasma=plot.data.filter(trace=>
        /gas flow|Forward power|Backward power/.test(trace.name)
    );

    assert.equal(gasPlasma.length,4);

    assert.equal(
        new Set(gasPlasma.map(trace=>trace.xaxis)).size,
        1
    );

    assert.equal(
        new Set(gasPlasma.map(trace=>trace.yaxis)).size,
        2
    );
});


test('Layer stack matches EPIC aliases and oxide hot lips',()=>{
    const used=[
        'Ger_PID_MV',
        'GerHL_PID_MV',
        'GerO2_PID_MV',
        'GerO2_HL_PID_MV',
        'Indi_PID_MV',
        'IndiHL_PID_MV',
        'Lan_PID_MV',
        'LanHL_PID_MV',
        'Alu_PID_MV',
        'AluHL_PID_MV',
        'Sub_PID_MV'
    ];

    const channels=[
        ...used,
        'Bar_PID_MV',
        'Sn_PID_MV',
        'SnOxHL_PID_MV',
        'Sb_PID_MV'
    ].map(name=>channel(name,'temperature','C'));

    const entry={upload_id:'u1',data:{steps:[]}};

    const layers=['GeO2','LaInO3','Al2O3'].map(formula=>({
        material:formula,
        entry:{
            data:{
                components:[{
                    pure_substance:{molecular_formula:formula}
                }]
            }
        }
    }));

    const paths=H.layerCellTemperaturePaths(
        entry,layers,channels
    );

    assert.deepEqual(
        H.defaultGrowthChannels(channels,paths).map(c=>c.name),
        ['Ger_PID_MV','GerO2_PID_MV','Indi_PID_MV',
         'Lan_PID_MV','Alu_PID_MV','Sub_PID_MV']
    );
});

test('Configured hot lip remains associated with its source',()=>{
    const channels=[
        channel('CUSTOM_PID_MV','temperature','C'),
        channel('CUSTOM_HL_PID_MV','temperature','C')
    ];

    const ref=name=>'/uploads/u1/raw/run.h5#/'+name+'/value';

    const entry={
        upload_id:'u1',
        data:{
            steps:[{
                sources:[{
                    name:'Cell (primary species: Ge)',
                    vapor_source:{
                        temperature:{value:ref('CUSTOM_PID_MV')}
                    },
                    vapor_source_hot_lip:{
                        temperature:{value:ref('CUSTOM_HL_PID_MV')}
                    }
                }]
            }]
        }
    };

    const layers=[{
        material:'GeO2',
        entry:{
            data:{
                components:[{
                    pure_substance:{molecular_formula:'GeO2'}
                }]
            }
        }
    }];

    assert.deepEqual(
        H.layerCellTemperaturePaths(entry,layers,channels),
        channels.map(c=>c.path)
    );
});

test('Each plot has its own legend and color palette',()=>{
    const rows=[
        channel('Bar_PID_MV','temperature','C'),
        channel('Sn_PID_MV','temperature','C'),
        channel('GC_Infi_PG_MV','pressure','mbar'),
        channel('GC_AtmioN_PG_MV','pressure','mbar'),
        channel('MFC1_MF_MV'),
        channel('MFC2_MF_MV'),
        channel('MFC1_Forward_MV'),
        channel('MFC1_Reflect_MV')
    ].map(channel=>({channel,x:[0,1],y:[1,2]}));

    const plot=H.plotModel(rows,'test');

    const [bar,sn,infi,atm,flow1,flow2,forward,backward]=plot.data;

    assert.equal(bar.legend,sn.legend);
    assert.equal(infi.legend,atm.legend);
    assert.notEqual(bar.legend,infi.legend);

    assert.equal(flow1.legend,flow2.legend);
    assert.equal(forward.legend,backward.legend);
    assert.notEqual(flow1.legend,forward.legend);

    assert.equal(plot.layout[flow1.legend].x,0);
    assert.equal(plot.layout[forward.legend].x,1);

    assert.equal(bar.line.color,infi.line.color);
    assert.equal(bar.line.color,flow1.line.color);

    assert.equal(
        new Set(
            [flow1,flow2,forward,backward].map(t=>t.line.color)
        ).size,4
    );

    assert.ok(
        plot.layout[bar.legend].y>
        plot.layout[infi.legend].y
    );

    assert.ok(
        plot.layout[infi.legend].y>
        plot.layout[flow1.legend].y
    );
});


test('Zoom synchronizes time but not physical Y-axis ranges',()=>{
    const rows=[
        channel('Bar_PID_MV','temperature','C'),
        channel('GC_Infi_PG_MV','pressure','mbar'),
        channel('MFC1_MF_MV'),
        channel('MFC1_Forward_MV')
    ].map(channel=>({channel,x:[0,1],y:[1,2]}));

    const plot=H.plotModel(rows,'test');

    for(const [key,axis] of Object.entries(plot.layout)){
        if(/^yaxis[0-9]*$/.test(key))
            assert.equal(axis.fixedrange,false);
    }

    assert.equal(plot.layout.yaxis2.type,'log');
    assert.equal(plot.layout.yaxis2.dtick,undefined);
    assert.equal(plot.layout.yaxis2.nticks,8);
    assert.equal(plot.layout.xaxis2.matches,'x');
    assert.notEqual(plot.layout.xaxis.fixedrange,true);
});

test('RHEED flags are attached to a separate temperature axis',()=>{
    const rows=[
        channel('Sub_PID_MV','temperature','C'),
        channel('GC_Infi_PG_MV','pressure','mbar')
    ].map(channel=>({channel,x:[0,1],y:[1,2]}));

    const plot=H.plotModel(rows,'test');
    const pressure={...plot.layout.yaxis2};

    H.addRheedGrowthOverlay(plot,yaxis=>[{
        type:'scatter',
        mode:'markers',
        meta:'pdi-rheed',
        x:[0.5],y:[0.95],yaxis
    }]);

    const marker=plot.data.at(-1);

    assert.equal(marker.meta,'pdi-rheed');
    assert.equal(marker.xaxis,'x');
    assert.equal(marker.yaxis,'y90');
    assert.equal(marker.showlegend,false);

    assert.equal(plot.layout.yaxis90.overlaying,'y');
    assert.equal(plot.layout.yaxis90.fixedrange,true);
    assert.deepEqual(plot.layout.yaxis2,pressure);
});

test('Redundant temperature pressure and shutter figures are removed',()=>{
    const figures=[
        {label:'Temperature'},
        {label:'Pressure'},
        {label:'Shutters'},
        {label:'Gas flows'},
        {label:'Custom analysis'}
    ];

    const catalog={
        ready:true,
        spec:{file:'run.h5'},
        channels:[
            channel('Sub_PID_MV','temperature','C'),
            channel('GC_Infi_PG_MV','pressure','mbar'),
            channel('Sn_Sh','','',{kind:'shutter'})
        ]
    };

    assert.deepEqual(
        H.remainingFigures(
            figures,{upload_id:'u1',data:{}},catalog
        ).map(f=>f.label),
        ['Gas flows','Custom analysis']
    );
});

test('Auxiliary shutters remain optional while growth shutters are selected',()=>{
    const channels=[
        ...[
            'MFC1_Sh',
            'MFC2_Sh',
            'LN2_Sh',
            'LN2Phase_Sh',
            'Sn_Sh',
            'Bar_Sh'
        ].map(name=>channel(name,'','',{kind:'shutter'})),
        channel('MFC1_MF_MV'),
        channel('MFC2_MF_MV')
    ];

    assert.deepEqual(
        H.defaultGrowthChannels(channels).map(c=>c.name),
        ['Sn_Sh','Bar_Sh','MFC1_MF_MV','MFC2_MF_MV']
    );
});

test('Legacy EPIC MFC values keep their original sccm scale',()=>{
    const plot=H.plotModel([{
        channel:channel('MFC1_MF_MV','flow_rate','meter ** 3 / second'),
        x:[0,1],
        y:[0.32,0.29]
    }],'legacy-mfc');

    assert.deepEqual(plot.data[0].y,[0.32,0.29]);
    assert.match(JSON.stringify(plot.layout.yaxis.title),/sccm/);
});
