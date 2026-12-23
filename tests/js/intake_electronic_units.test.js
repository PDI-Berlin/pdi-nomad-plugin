const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(
    path.resolve(
        __dirname,
        '../../src/pdi_nomad_plugin/mbe/substrate_intake/static/intake_reference.js'
    ),
    'utf8'
);

function form() {
    const nodes = new Map();

    function el(id) {
        if (!nodes.has(id)) {
            nodes.set(id, {
                value: '',
                dataset: {},
                options: [],
                children: [],
                addEventListener() {},
                replaceChildren() {
                    this.children = [];
                },
                querySelectorAll() {
                    return [];
                }
            });
        }
        return nodes.get(id);
    }

    const window = {};

    vm.runInNewContext(source, {
        window,
        document: {
            readyState: 'loading',
            getElementById: el,
            addEventListener() {}
        },
        updatePreview() {},
        updateGeometryFields() {},
        updateMaterialFields() {}
    });

    return {
        el,
        window,
        read() {
            return window.pdiIntakeReadSubsections()
                .electronic_properties;
        },
        load(properties) {
            window.pdiIntakeApplyRepairData({
                electronic_properties: properties
            });
        }
    };
}

test('Density and uncertainty use consistent dashboard units', () => {
    const f = form();

    f.el('phys_carrier_density').value = '1e18';
    f.el('phys_carrier_deviation').value = '2e16';

    const ep = f.read();

    assert.equal(ep.carrier_density, 1e18);
    assert.equal(ep.carrier_density_deviation, 2e22);
});

test('Resistivity converts ohm cm to native ohm m', () => {
    const f = form();

    f.el('phys_resistivity').value = '10';

    assert.equal(f.read().electrical_resistivity, 0.1);
});

test('Existing NOMAD data is converted for display', () => {
    const f = form();

    f.load({
        carrier_density: 1e18,
        carrier_density_deviation: 2e22,
        electrical_resistivity: 0.1
    });

    assert.equal(
        Number(f.el('phys_carrier_density').value),
        1e18
    );

    assert.equal(
        Number(f.el('phys_carrier_deviation').value),
        2e16
    );

    assert.equal(
        Number(f.el('phys_resistivity').value),
        10
    );
});

test('Unchanged reference values are preserved exactly', () => {
    const f = form();

    const original = {
        carrier_density: 1.23456789012345e18,
        carrier_density_deviation: 1.23456789012345e22,
        electrical_resistivity: 0.123456789012345
    };

    f.load(original);

    const ep = f.read();

    for (const [key, value] of Object.entries(original)) {
        assert.equal(ep[key], value);
    }
});

test('Edited reference values use the new conversion', () => {
    const f = form();

    f.load({electrical_resistivity: 0.1});

    const input = f.el('phys_resistivity');
    input.value = '20';
    input.dataset.pdiFieldOrigin = 'box';

    assert.equal(f.read().electrical_resistivity, 0.2);
});

test('Zero is preserved and empty values remain optional', () => {
    const f = form();

    assert.equal(f.read(), undefined);

    f.el('phys_resistivity').value = '0';

    assert.equal(f.read().electrical_resistivity, 0);
});

test('Negative and overflowing values are rejected', () => {
    const f = form();

    f.el('phys_resistivity').value = '-1';
    assert.throws(() => f.read(), /non-negative/);

    f.el('phys_resistivity').value = '';
    f.el('phys_carrier_deviation').value = '1e308';

    assert.throws(() => f.read(), /supported range/);
});

test('Draft reload retains the original native reference values', () => {
    const original = {
        carrier_density_deviation: 1.23456789012345e22,
        electrical_resistivity: 0.123456789012345
    };

    const first = form();
    first.load(original);

    const stored = JSON.parse(JSON.stringify(
        first.window.pdiIntakeCaptureElectronicDraft()
    ));

    const second = form();

    for (const id of ['phys_carrier_deviation', 'phys_resistivity']) {
        second.el(id).value = first.el(id).value;
        second.el(id).dataset.pdiFieldOrigin = 'reference';
    }

    second.window.pdiIntakeRestoreElectronicDraft(stored);

    const ep = second.read();

    assert.equal(ep.carrier_density_deviation, original.carrier_density_deviation);
    assert.equal(ep.electrical_resistivity, original.electrical_resistivity);
});
