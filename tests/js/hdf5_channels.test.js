const test=require('node:test');
const assert=require('node:assert/strict');

const H=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/hdf5_channels.js'
);

const file='m90000/config.h5';

const entry={
    upload_id:'u1',
    data:{
        hdf5_file:file,
        steps:[{
            sources:[{
                name:'New Hf effusion cell',
                epic_loop:'NEW_CELL',
                vapor_source:{
                    temperature:{
                        value:'/uploads/u1/raw/'+file+
                            '#/NEW_CELL_PID_MV/value',
                        time:'/uploads/u1/raw/'+file+
                            '#/NEW_CELL_PID_MV/time'
                    }
                }
            }]
        }]
    }
};

const spec={uploadId:'u1',file};

const meta={
    kind:'group',
    children:[
        {kind:'group',name:'NEW_CELL_PID_MV'},
        {kind:'group',name:'Unknown_sensor_42'},
        {kind:'group',name:'Future_material_PID_MV'},
        {kind:'dataset',name:'Messages'}
    ]
};

test('HDF5 filename comes directly from growth archive',()=>{
    assert.deepEqual(H.files(entry),[spec]);
});

test('New cell identity is taken from source configuration',()=>{
    const rows=H.buildCatalog(entry,spec,meta);
    assert.equal(rows[0].category,'Cell temperatures');
    assert.match(rows[0].label,/New Hf effusion cell/);
});

test('Unknown channels are never discarded',()=>{
    const rows=H.buildCatalog(entry,spec,meta);
    assert.equal(rows.length,meta.children.length);
    assert.equal(rows[1].category,'Other log channels');
});

test('Unconfigured PID data does not receive invented units',()=>{
    const rows=H.buildCatalog(entry,spec,meta);
    assert.equal(rows[2].category,'Raw PID measurements');
    assert.equal(rows[2].configured,false);
});

test('Grouping retains every channel',()=>{
    const rows=H.buildCatalog(entry,spec,meta);
    const groups=H.grouped(rows);

    assert.equal(
        groups.reduce((n,g)=>n+g[1].length,0),
        rows.length
    );
});

test('Cross-upload and unsafe references are rejected',()=>{
    assert.equal(
        H.parseReference(
            '/uploads/another/raw/'+file+'#/x/value','u1'
        ),null
    );

    assert.equal(
        H.parseReference(
            '/uploads/u1/raw/../secret.h5#/x/value','u1'
        ),null
    );
});
