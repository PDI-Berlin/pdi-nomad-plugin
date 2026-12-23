const test = require('node:test');
const assert = require('node:assert/strict');

const nomad = require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/eln_nomad.js'
);

function fixture(pages) {
    const calls = [];

    const client = nomad.client('/api/v1', async (url, options) => {
        calls.push({
            url,
            body: JSON.parse(options.body)
        });

        const page = pages[calls.length - 1];

        if (!page) throw Error('Unexpected request');

        return {
            ok: page.status === undefined || page.status === 200,
            status: page.status || 200,
            json: async () => page
        };
    });

    return {client, calls};
}

const entry = (lab_id, name = lab_id) => ({
    archive: {data: {lab_id, name}}
});

test('Unused Growth Run ID is accepted', async () => {
    const {client} = fixture([
        {data: [entry('m12344')]}
    ]);

    assert.equal(await client.checkGrowthRun('m12345'), true);
});

test('Existing lab_id is rejected', async () => {
    const {client} = fixture([
        {data: [entry('m12345')]}
    ]);

    await assert.rejects(
        client.checkGrowthRun('m12345'),
        /already exists/
    );
});

test('Existing experiment name is rejected', async () => {
    const {client} = fixture([
        {data: [entry('other', 'm12345')]}
    ]);

    await assert.rejects(
        client.checkGrowthRun('m12345'),
        /already exists/
    );
});

test('Growth Run comparison is case insensitive', async () => {
    const {client} = fixture([
        {data: [entry('M12345')]}
    ]);

    await assert.rejects(
        client.checkGrowthRun('m12345'),
        /already exists/
    );
});

test('Invalid Growth Run ID is rejected without API call', async () => {
    const {client, calls} = fixture([]);

    await assert.rejects(
        client.checkGrowthRun('abc123'),
        /Invalid Growth Run/
    );

    assert.equal(calls.length, 0);
});

test('Collision on subsequent page is detected', async () => {
    const {client, calls} = fixture([
        {
            data: [entry('m12344')],
            pagination: {next_page_after_value: 'next'}
        },
        {data: [entry('m12345')]}
    ]);

    await assert.rejects(
        client.checkGrowthRun('m12345'),
        /already exists/
    );

    assert.equal(
        calls[1].body.pagination.page_after_value,
        'next'
    );
});

test('Repeated pagination cursor blocks validation', async () => {
    const page = {
        data: [],
        pagination: {next_page_after_value: 'same'}
    };

    const {client} = fixture([page, page]);

    await assert.rejects(
        client.checkGrowthRun('m12345'),
        /pagination failed/
    );
});

test('HTTP error blocks validation', async () => {
    const {client} = fixture([{status: 403}]);

    await assert.rejects(
        client.checkGrowthRun('m12345'),
        /403/
    );
});

test('Missing archive data blocks validation', async () => {
    const {client} = fixture([
        {data: [{archive: {}}]}
    ]);

    await assert.rejects(
        client.checkGrowthRun('m12345'),
        /could not be verified/
    );
});

test('Malformed search response blocks validation', async () => {
    const {client} = fixture([{}]);

    await assert.rejects(
        client.checkGrowthRun('m12345'),
        /Invalid Growth Run search response/
    );
});

test('Missing counter shows the server message', async () => {
    const client = nomad.client('/api/v1', async () => ({
        ok: false,
        status: 409,
        json: async () => ({
            detail: 'No Growth Run counter for m8 yet. ' +
                'Enter the first Growth Run ID by hand once.'
        })
    }));

    const holder = {
        holder_ref: '../uploads/u1/archive/e1#data',
        holder_occupancy_verified: true,
        target_upload_id: 'u1',
        holder_entry_id: 'e1'
    };

    await assert.rejects(
        client.allocateGrowthRun(holder, 'm8'),
        /No Growth Run counter for m8/
    );
});
