const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(
    path.resolve(
        __dirname,
        '../../src/pdi_nomad_plugin/mbe/pdi_lab/templates/samples.html'
    ),
    'utf8'
);

const start = html.indexOf('let refreshAfterLoad=false;');
const end = html.indexOf(
    'async function load(resetCatalog=true)',
    start
);

assert.ok(start >= 0 && end > start);

function setup(){
    let calls=0;
    const button={disabled:false};
    const parent={};
    const origin='https://test.nomad.local';

    const ctx=vm.createContext({
        el:()=>button,
        window:{
            parent,
            location:{origin}
        },
        load:reset=>{
            assert.equal(reset,true);
            calls++;
            button.disabled=true;
        }
    });

    vm.runInContext(html.slice(start,end),ctx);

    const resume={
        origin,
        source:parent,
        data:{type:'pdi-lab:resume'}
    };

    return {
        ctx,button,resume,
        calls:()=>calls
    };
}

test('Sample Database refreshes on resume',()=>{
    const t=setup();

    t.ctx.onSampleDatabaseMessage(t.resume);

    assert.equal(t.calls(),1);
});

test('Repeated resume events queue only one refresh',()=>{
    const t=setup();

    t.button.disabled=true;

    t.ctx.onSampleDatabaseMessage(t.resume);
    t.ctx.onSampleDatabaseMessage(t.resume);

    assert.equal(t.calls(),0);

    t.button.disabled=false;
    t.ctx.finishQueuedCatalogRefresh();

    assert.equal(t.calls(),1);
});

test('Messages from unrelated frames are ignored',()=>{
    const t=setup();

    t.ctx.onSampleDatabaseMessage({
        ...t.resume,
        origin:'https://other.invalid'
    });

    t.ctx.onSampleDatabaseMessage({
        ...t.resume,
        source:{}
    });

    assert.equal(t.calls(),0);
});
