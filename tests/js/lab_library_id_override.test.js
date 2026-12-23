const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(
    path.join(__dirname,
        '../../src/pdi_nomad_plugin/mbe/lab_library/static/app.js'
    ),
    'utf8'
);

function extract(name) {
    const start = source.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);

    const end = source.indexOf('\n}', start);
    assert.ok(end >= 0, name);

    return source.slice(start, end + 2);
}

function fixture() {
    const controls = {
        overrideIdEnabled: {checked:false},
        overrideIdValue: {value:''}
    };

    const context = vm.createContext({
        currentType:'holder',
        editorMode:'duplicate',
        editorItem:null,
        currentItems:[],
        automaticGeneratedId:()=> 'H1_20',
        geometryNumber:value=>value == null ? null : Number(value),
        document:{
            getElementById:id=>controls[id]
        }
    });

    vm.runInContext([
        'canOverrideLibraryId',
        'validateLibraryId',
        'insertFamilyCode',
        'generatedId',
        'inferHolderSizeMm',
        'normalizeLabId',
        'allIdsForCurrentType',
        'assertUniqueGeneratedId'
    ].map(extract).join('\n'),context);

    return {context,controls};
}

test('Holder keeps generated ID unless override is enabled',()=>{
    const {context,controls}=fixture();

    assert.equal(context.generatedId(),'H1_20');

    controls.overrideIdEnabled.checked=true;
    controls.overrideIdValue.value='H_XPS_1';

    assert.equal(context.generatedId(),'H_XPS_1');
});

test('Inserts accept custom XPS and PBN IDs',()=>{
    const {context,controls}=fixture();

    context.currentType='insert';
    controls.overrideIdEnabled.checked=true;

    for(const id of ['XPS_Custom_1','PBN_Custom_2']){
        controls.overrideIdValue.value=id;
        assert.equal(context.generatedId(),id);
    }
});

test('Editing preserves existing archive identity',()=>{
    const {context,controls}=fixture();

    context.editorMode='edit';
    context.editorItem={data:{lab_id:'H_XPS_1'}};

    controls.overrideIdEnabled.checked=true;
    controls.overrideIdValue.value='Different_ID';

    assert.equal(context.generatedId(),'H_XPS_1');
});

test('Other and PBN are valid insert families',()=>{
    const {context}=fixture();

    assert.equal(context.insertFamilyCode('CUSTOM',''),'OTHER');
    assert.equal(context.insertFamilyCode('CUSTOM','leed'),'LEED');
    assert.equal(context.insertFamilyCode('PBN',''),'PBN');
});

test('Custom IDs reject unsafe characters and duplicate names',()=>{
    const {context}=fixture();

    assert.throws(
        ()=>context.validateLibraryId('../holder'),
        /Enter a valid ID/
    );

    context.currentItems=[{data:{lab_id:'H_XPS_1'}}];

    assert.throws(
        ()=>context.assertUniqueGeneratedId('h_xps_1'),
        /already exists/
    );
});

test('Custom holder ID preserves actual archived slot size',()=>{
    const {context}=fixture();

    assert.equal(context.inferHolderSizeMm({
        lab_id:'H_XPS_1',
        positions:[{
            slot_geometry:{width:0.02,length:0.02}
        }]
    }),20);
});

test('Legacy holder size is available from conventional ID',()=>{
    const {context}=fixture();

    assert.equal(
        context.inferHolderSizeMm({lab_id:'H7_10'}),
        10
    );
});
