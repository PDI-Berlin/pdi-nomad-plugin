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

const start = html.indexOf('function preferredRunSample(');
const end = html.indexOf('async function renderSamples(',start);

assert.ok(start >= 0 && end > start);

const ctx = vm.createContext({});

vm.runInContext(html.slice(start,end),ctx);

const samples = [
    {name:'m84360_B',id:'b'},
    {name:'m84360_A',id:'a'}
];

test('Sample A is selected automatically',()=>{
    assert.equal(
        ctx.preferredRunSample('m84360',samples),
        'a'
    );
});

test('Previously selected sample is retained during refresh',()=>{
    assert.equal(
        ctx.preferredRunSample('m84360',samples,'b'),
        'b'
    );
});

test('Missing sample A does not select an arbitrary sample',()=>{
    assert.equal(
        ctx.preferredRunSample(
            'm84360',
            [{name:'m84360_B',id:'b'}]
        ),
        ''
    );
});
