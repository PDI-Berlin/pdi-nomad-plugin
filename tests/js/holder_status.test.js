const test = require('node:test');
const assert = require('node:assert/strict');

const {
    holderWorkflowStatus,
    HOLDER_STATE_TAGS
} = require(
    '../../src/pdi_nomad_plugin/mbe/new_mbe_experiment/static/mbe_lifecycle_write.js'
);

test('Untagged physical holders are empty', () => {
    assert.equal(holderWorkflowStatus({}), 'empty');
    assert.equal(holderWorkflowStatus({tags: []}), 'empty');
    assert.equal(
        holderWorkflowStatus({tags: ['custom']}),
        'empty'
    );
});

test('Physical holder state follows native plugin tags', () => {
    assert.equal(
        holderWorkflowStatus({tags: ['empty']}),
        'empty'
    );
    assert.equal(
        holderWorkflowStatus({tags: ['filled']}),
        'filled'
    );
    assert.equal(
        holderWorkflowStatus({tags: ['filled', 'grown']}),
        'grown'
    );
});

test('Conflicting or missing holder data is not available', () => {
    for (const tags of [
        ['empty', 'filled'],
        ['grown'],
        ['ungrown'],
        ['fresh'],
        ['cancelled']
    ]) {
        assert.equal(
            holderWorkflowStatus({tags}),
            'unknown'
        );
    }
    assert.equal(holderWorkflowStatus(null), 'unknown');
    assert.equal(
        holderWorkflowStatus({tags: 'empty'}),
        'unknown'
    );
});

test('All physical and loading lifecycle tags are reserved', () => {
    for (const tag of [
        'empty', 'filled', 'fresh',
        'grown', 'ungrown', 'cancelled'
    ]) {
        assert.ok(HOLDER_STATE_TAGS.includes(tag));
    }
});

const {
    holderLoadingAction,
    holderReleaseVerified
} = require(
    '../../src/pdi_nomad_plugin/mbe/new_mbe_experiment/static/mbe_lifecycle_write.js'
);

test('Fresh loading offers cancellation', () => {
    assert.equal(
        holderLoadingAction(
            {tags: ['filled']},
            {tags: ['fresh']}
        ),
        'cancel'
    );
});

test('Grown loading offers emptying', () => {
    assert.equal(
        holderLoadingAction(
            {tags: ['filled', 'grown']},
            {tags: ['grown']}
        ),
        'empty'
    );
});

test('Cancellation requires empty holder and cancelled loading', () => {
    assert.equal(
        holderReleaseVerified(
            {tags: []},
            {tags: ['cancelled']},
            'cancel'
        ),
        true
    );

    assert.equal(
        holderReleaseVerified(
            {tags: ['empty']},
            {tags: ['fresh']},
            'cancel'
        ),
        false
    );
});

test('Emptying after growth preserves grown loading status', () => {
    assert.equal(
        holderReleaseVerified(
            {tags: ['empty']},
            {tags: ['grown']},
            'empty'
        ),
        true
    );
});

test('Historical cancelled loading is not actionable', () => {
    assert.equal(
        holderLoadingAction(
            {tags: ['filled']},
            {tags: ['cancelled']}
        ),
        null
    );
});
