const test = require('node:test');
const assert = require('node:assert/strict');

const Writer = require(
    '../../src/pdi_nomad_plugin/mbe/new_mbe_experiment/static/mbe_nomad_write.js'
);

const FILLED =
    'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI';

const PHYSICAL =
    'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI';

const EMPTY =
    'pdi_nomad_plugin.mbe.processes.EmptySubstrateHolderPDI';

const physicalRef = Writer.ref('u1', 'physical1');
const filledRef = Writer.ref('u1', 'filled1');

function fixture() {
    const archives = new Map([
        ['physical1', {
            data: {
                m_def: PHYSICAL,
                tags: ['filled']
            }
        }],
        ['filled1', {
            data: {
                m_def: FILLED,
                datetime: '2026-12-18T12:00:00Z',
                substrate_holder: physicalRef,
                tags: ['fresh'],
                positions: [{
                    name: 'A',
                    substrate: {
                        reference: Writer.ref('u1', 'substrate1')
                    }
                }]
            }
        }]
    ]);

    const writes = [];

    const client = Writer.createClient({
        apiBase: '/api/v1',

        entryIdForFile: async (uid, filename) => {
            assert.equal(uid, 'u1');
            assert.equal(
                filename,
                'holder_empty_filled1.archive.json'
            );
            return 'empty1';
        },

        wait: async () => {},

        fetch: async (url, options = {}) => {
            const match = url.match(
                /\/entries\/([^/]+)\/archive$/
            );

            if (match) {
                const archive = archives.get(match[1]);

                if (!archive) {
                    return {ok: false, status: 404};
                }

                return {
                    ok: true,
                    json: async () => ({
                        data: {archive}
                    })
                };
            }

            assert.equal(options.method, 'PUT');
            assert.match(url, /overwrite_if_exists=false/);

            const file = options.body.get('file');
            const archive = JSON.parse(await file.text());

            writes.push(archive);

            // Simulate the new schema normalizer.
            archives.set('empty1', {
                data: {
                    ...archive.data,
                    empty_substrate_holder: {
                        reference: physicalRef
                    }
                }
            });

            return {ok: true};
        }
    });

    return {client, archives, writes};
}

test('Empty creates native event and preserves original loading', async () => {
    const f = fixture();

    const before = JSON.stringify(
        f.archives.get('filled1')
    );

    const result = await f.client.ensureEmpty(
        filledRef,
        physicalRef,
        '2026-12-18T13:00:00Z'
    );

    assert.equal(result.entryId, 'empty1');
    assert.equal(result.reused, false);
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].data.m_def, EMPTY);

    assert.equal(
        f.writes[0].data.filled_substrate_holder.reference,
        filledRef
    );

    assert.equal(
        JSON.stringify(f.archives.get('filled1')),
        before
    );
});

test('Retry reuses existing Empty event', async () => {
    const f = fixture();

    await f.client.ensureEmpty(
        filledRef,
        physicalRef,
        '2026-12-18T13:00:00Z'
    );

    const result = await f.client.ensureEmpty(
        filledRef,
        physicalRef,
        '2026-12-18T13:01:00Z'
    );

    assert.equal(result.reused, true);
    assert.equal(f.writes.length, 1);
});

test('Loading belonging to another holder cannot be emptied', async () => {
    const f = fixture();

    await assert.rejects(
        f.client.ensureEmpty(
            filledRef,
            Writer.ref('u1', 'other-holder'),
            '2026-12-18T13:00:00Z'
        ),
        /another holder/
    );

    assert.equal(f.writes.length, 0);
});

test('Empty event cannot precede original loading', async () => {
    const f = fixture();

    await assert.rejects(
        f.client.ensureEmpty(
            filledRef,
            physicalRef,
            '2026-12-18T11:00:00Z'
        ),
        /precedes loading/
    );

    assert.equal(f.writes.length, 0);
});

test('Published loading cannot receive a new Empty event', async () => {
    const f = fixture();

    f.archives.get('filled1').metadata = {
        published: true
    };

    await assert.rejects(
        f.client.ensureEmpty(
            filledRef,
            physicalRef,
            '2026-12-18T13:00:00Z'
        ),
        /read-only/
    );

    assert.equal(f.writes.length, 0);
});
