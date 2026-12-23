const test = require('node:test');
const assert = require('node:assert/strict');

const {
    captureFields,
    restoreFields,
    captureDopants,
    missingAttachments
} = require(
    '../../src/pdi_nomad_plugin/mbe/substrate_intake/static/intake_draft.js'
);

function input(value, extra = {}) {
    return {
        value,
        type: 'text',
        dataset: {},
        ...extra
    };
}

test('Incomplete inputs and reference origins survive draft restoration', () => {
    const fields = {
        supplier: input('CTC', {
            dataset: {pdiFieldOrigin: 'box'}
        }),
        phys_carrier_deviation: input('1.23456789012345e16', {
            dataset: {pdiFieldOrigin: 'reference'}
        }),
        h_index: input(''),
        checkinLinkParents: input('on', {
            type: 'checkbox',
            checked: true
        })
    };

    const doc = {getElementById: id => fields[id]};
    const ids = Object.keys(fields);

    const draft = captureFields(doc, ids);

    for (const node of Object.values(fields)) {
        node.value = '';
        node.dataset = {};
        node.checked = false;
    }

    restoreFields(doc, ids, draft);

    assert.equal(fields.supplier.value, 'CTC');
    assert.equal(fields.supplier.dataset.pdiFieldOrigin, 'box');
    assert.equal(fields.phys_carrier_deviation.value, '1.23456789012345e16');
    assert.equal(fields.phys_carrier_deviation.dataset.pdiFieldOrigin, 'reference');
    assert.equal(fields.h_index.value, '');
    assert.equal(fields.checkinLinkParents.checked, true);
});

test('Draft captures incomplete dopants and original YSZ concentration basis', () => {
    const row = {
        querySelectorAll: () => [
            input('Y', {dataset: {key: 'element'}}),
            input('', {dataset: {key: 'doping_level'}}),
            input('0.05', {dataset: {key: 'atomic_fraction'}})
        ],
        querySelector: selector =>
            selector === '.pdi-ysz-basis'
                ? input('ysz_oxide')
                : input('8')
    };

    const rows = captureDopants({
        querySelectorAll: () => [row]
    });

    assert.equal(rows[0].fields.element, 'Y');
    assert.equal(rows[0].fields.doping_level, '');
    assert.equal(rows[0].basis, 'ysz_oxide');
    assert.equal(rows[0].concentration, '8');
});

test('Missing original attachments are detected individually', () => {
    const expected = {
        boxPhoto: ['box.jpg'],
        informationSheet: ['certificate.pdf']
    };

    assert.deepEqual(
        missingAttachments(expected, {
            boxPhoto: ['box.jpg'],
            informationSheet: []
        }),
        ['certificate.pdf']
    );

    assert.deepEqual(
        missingAttachments(expected, expected),
        []
    );
});
