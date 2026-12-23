const test = require('node:test');
const assert = require('node:assert/strict');

const Lifecycle = require(
    '../../src/pdi_nomad_plugin/mbe/new_mbe_experiment/static/mbe_lifecycle_write.js'
);

const PHYSICAL =
    'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI';

const FILLED =
    'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI';

const ref = '../uploads/u1/archive/holder1#/data';

function client() {
    return Lifecycle.createClient({
        fetch: async () => {
            throw new Error('Direct tag writing is forbidden');
        },
        nomadApiBase: () => '/api/v1',
        PdiSampleLifecycle: {},
        getHolderCapabilities: async () => ({
            empty_event: true
        }),
        wait: async () => {}
    });
}

test('Native Fill verifies normalizer result without writing tags', async () => {
    let calls = 0;

    const writer = {
        getArchive: async () => ({
            data: {
                m_def: PHYSICAL,
                tags: calls++ === 0
                    ? ['empty'] : ['filled']
            }
        })
    };

    const holder = {
        entryId: 'holder1',
        archiveData: {tags: ['empty']}
    };

    await client().setPhysicalHolderWorkflowStatus(
        holder, 'filled', writer
    );

    assert.equal(holder.workflowStatus, 'filled');
    assert.deepEqual(holder.archiveData.tags, ['filled']);
});

test('Native Growth verifies loading status without writing tags', async () => {
    let calls = 0;

    const writer = {
        getArchive: async () => ({
            data: {
                m_def: FILLED,
                substrate_holder: ref,
                lab_id: 'H1',
                name: 'H1',
                tags: calls++ === 0
                    ? ['fresh'] : ['grown']
            }
        })
    };

    await client().markFilledHolderGrownInNomad(
        {entryId: 'loading1'},
        writer,
        {entryId: 'holder1'}
    );

    assert.equal(calls, 2);
});

test('Event mode refuses tag-only Empty Holder', async () => {
    const writer = {
        getArchive: async () => ({
            data: {
                m_def: PHYSICAL,
                tags: ['filled']
            }
        })
    };

    await assert.rejects(
        client().setPhysicalHolderWorkflowStatus(
            {
                entryId: 'holder1',
                archiveData: {tags: ['filled']}
            },
            'empty',
            writer
        ),
        /native Empty event/
    );
});

test('Capability URL points to the installed dashboard', async () => {
    const result = await Lifecycle.holderLifecycleCapabilities(
        async url => {
            assert.equal(
                url,
                '/nomad-oasis/dashboards/new-mbe-experiment/api/holder-lifecycle/capabilities'
            );
            return {
                ok: true,
                json: async () => ({empty_event: true})
            };
        },
        '/nomad-oasis/api/v1'
    );

    assert.equal(result.empty_event, true);
});
