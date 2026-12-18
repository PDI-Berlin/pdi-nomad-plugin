/*
 * Shared native MBE lifecycle operations.
 * Extracted from the existing New MBE Experiment dashboard.
 * No schema, parser or normalizer changes.
 */
(function(root,factory){
    const api=factory();

    if(typeof module!=='undefined'&&module.exports)
        module.exports=api;

    if(root)root.NomadMbeLifecycleWrite=api;

})(typeof window!=='undefined'?window:null,function(){
    'use strict';

const HOLDER_STATE_TAGS = Object.freeze([
    'empty',
    'filled',
    'fresh',
    'grown',
    'ungrown',
    'cancelled'
]);

function holderWorkflowStatus(data) {
    if (!data || typeof data !== 'object') {
        return 'unknown';
    }

    if (data.tags != null && !Array.isArray(data.tags)) {
        return 'unknown';
    }

    const tags = data.tags || [];

    const empty = tags.includes('empty');
    const filled = tags.includes('filled');
    const fresh = tags.includes('fresh');
    const grown = tags.includes('grown');
    const legacy = tags.includes('ungrown');
    const cancelled = tags.includes('cancelled');

    // Do not interpret invalid physical holder states
    // as available holders.
    if (
        legacy ||
        cancelled ||
        (fresh && !filled) ||
        (empty && (filled || grown)) ||
        (grown && !filled)
    ) {
        return 'unknown';
    }

    if (grown) return 'grown';
    if (filled) return 'filled';

    // Both explicitly empty and untagged holders are empty.
    return 'empty';
}

async function holderLifecycleCapabilities(fetcher, base) {
    const url = base.replace(/\/api\/v1\/?$/, '') +
        '/dashboards/new-mbe-experiment/api/holder-lifecycle/capabilities';

    const response = await fetcher(url);

    if (!response.ok) {
        throw new Error('Holder lifecycle capability check failed.');
    }

    const result = await response.json();

    if (typeof result.empty_event !== 'boolean') {
        throw new Error('Invalid holder lifecycle capability response.');
    }

    return result;
}

function holderLoadingAction(physicalData, loadingData) {
    const state = holderWorkflowStatus(physicalData);
    const tags = Array.isArray(loadingData?.tags)
        ? loadingData.tags : [];

    if (tags.includes('cancelled')) return null;

    if (state === 'filled' &&
        (tags.includes('fresh') || tags.includes('filled')) &&
        !tags.includes('grown')) {
        return 'cancel';
    }

    if (state === 'grown' &&
        tags.includes('grown')) {
        return 'empty';
    }

    return null;
}

function holderReleaseVerified(physicalData, loadingData, action) {
    if (holderWorkflowStatus(physicalData) !== 'empty') {
        return false;
    }

    const tags = Array.isArray(loadingData?.tags)
        ? loadingData.tags : [];

    if (action === 'cancel') {
        return tags.includes('cancelled') &&
            !tags.includes('fresh') &&
            !tags.includes('grown');
    }

    if (action === 'empty') {
        return tags.includes('grown') &&
            !tags.includes('fresh') &&
            !tags.includes('cancelled');
    }

    return false;
}

async function endHolderLoading(options) {
    const {
        writer,
        physicalRef,
        loadingRef,
        action,
        findEmptyEvents,
        timestamp,
        wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    } = options;

    const physicalId = entryIdFromReference(physicalRef);
    const loadingId = entryIdFromReference(loadingRef);

    if (!physicalId || !loadingId) {
        throw new Error('Missing holder or loading reference.');
    }

    if (!['cancel', 'empty'].includes(action)) {
        throw new Error('Invalid holder empty action.');
    }

    const normalizeRef = value => {
        if (typeof value === 'object' && value) value = value.reference;
        return String(value || '').replace(/#data$/, '#/data');
    };

    const sameRef = (left, right) =>
        normalizeRef(left) === normalizeRef(right);

    const verifyEvent = async entryId => {
        const archive = await writer.getArchive(entryId);

        if (
            archive.data.m_def !==
                'pdi_nomad_plugin.mbe.processes.EmptySubstrateHolderPDI' ||
            !sameRef(archive.data.filled_substrate_holder, loadingRef) ||
            !sameRef(archive.data.empty_substrate_holder, physicalRef)
        ) {
            throw new Error('Empty event does not match the selected loading.');
        }
    };

    const before = await writer.getArchive(loadingId);
    const physical = await writer.getArchive(physicalId);

    if (
        before.data.m_def !==
            'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI' ||
        physical.data.m_def !==
            'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI' ||
        !sameRef(before.data.substrate_holder, physicalRef)
    ) {
        throw new Error('Holder loading identity mismatch.');
    }

    // Only historical sample and insert references are compared.
    // Normalizer-generated metadata may legitimately change.
    const positions = data => JSON.stringify(
        (data.positions || []).map(position => ({
            name: position.name,
            substrate: normalizeRef(position.substrate),
            insert: normalizeRef(position.insert_reduction)
        })).sort((left, right) =>
            String(left.name).localeCompare(String(right.name))
        )
    );

    const originalPositions = positions(before.data);

    // Reuse a manually generated Empty event, if present.
    const existing = [...new Set(
        await findEmptyEvents(loadingRef)
    )];

    if (existing.length > 1) {
        throw new Error(
            'Multiple Empty events found for the same loading. Inspect NOMAD.'
        );
    }

    let eventId;

    if (existing.length === 1) {
        eventId = existing[0];
        await verifyEvent(eventId);
    } else {
        if (holderLoadingAction(physical.data, before.data) !== action) {
            throw new Error(
                'Holder state changed. Reload before emptying.'
            );
        }

        const event = await writer.ensureEmpty(
            loadingRef,
            physicalRef,
            timestamp
        );

        eventId = event.entryId;
        await verifyEvent(eventId);
    }

    // The plugin, not the dashboard, derives the final tags.
    for (let attempt = 0; attempt < 30; attempt++) {
        const [holderAfter, loadingAfter] = await Promise.all([
            writer.getArchive(physicalId),
            writer.getArchive(loadingId)
        ]);

        if (positions(loadingAfter.data) !== originalPositions) {
            throw new Error(
                'Historical loading positions changed during emptying.'
            );
        }

        if (holderReleaseVerified(
            holderAfter.data,
            loadingAfter.data,
            action
        )) {
            return {
                eventId,
                physical: holderAfter,
                loading: loadingAfter
            };
        }

        await wait(1000);
    }

    throw new Error(
        'Empty event exists, but holder/loading status is not verified. ' +
        'Check the normalizer and reload NOMAD. Do not create another event.'
    );
}

function filledPhysicalReference(data) {
    return referenceValue(data && data.substrate_holder);
}

function referenceValue(value) {
    if (!value) return '';
    if (typeof value === 'string') return value;
    return value.reference || '';
}

function entryIdFromReference(reference) {
    if (!reference) return null;
    if (typeof reference === 'object') {
        reference = reference.reference || '';
    }
    const match = String(reference).match(/\/archive\/([^/#?]+)(?:#|$)/);
    return match ? match[1] : null;
}

    function createClient(deps){
        const {
            fetch,
            nomadApiBase,
            PdiSampleLifecycle
        }=deps;

        for(const name of [
            'fetch',
            'nomadApiBase'
        ]){
            if(typeof deps[name]!=='function')
                throw Error('Missing lifecycle dependency: '+name);
        }

        if(!PdiSampleLifecycle)
            throw Error('Sample lifecycle model missing');

        const getCapabilities = deps.getHolderCapabilities ||
            (typeof window !== 'undefined'
                ? () => holderLifecycleCapabilities(fetch, nomadApiBase())
                : async () => ({empty_event: false}));

        const eventWait = deps.wait ||
            (ms => new Promise(resolve => setTimeout(resolve, ms)));

async function captureProcessingHistory(filled, writer) {
    const archive = await writer.getArchive(filled.entryId);
    if (archive.data.m_def !==
        'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI') {
        throw new Error('Expected original FilledSubstrateHolderPDI.');
    }

    const result = new Map();

    for (const position of archive.data.positions || []) {
        if (!position.substrate) continue;

        const id = entryIdFromReference(
            referenceValue(position.substrate)
        );
        if (!id) {
            throw new Error('Substrate reference cannot be resolved.');
        }

        if (result.has(id)) {
            throw new Error('Duplicate substrate in Filled Holder: ' + id);
        }

        const substrate = await writer.getArchive(id);

        if (![PdiSampleLifecycle.SUBSTRATE, PdiSampleLifecycle.STACK].includes(substrate.data.m_def)) {
            throw new Error('Expected original SubstrateMbe: ' + id);
        }

        const tags = Array.isArray(substrate.data.tags)
            ? [...substrate.data.tags] : [];

        result.set(id, {
            id: id,
            schema: substrate.data.m_def,
            processed: substrate.data.processed === true ||
                tags.includes('processed'),
            tags: tags
        });
    }

    return [...result.values()];
}

async function preserveProcessingHistory(records, writer) {
    for (const record of records) {
        const current = await writer.getArchive(record.id);

        if (current.data.m_def !== record.schema) {
            throw new Error('Substrate schema mismatch: ' + record.id);
        }

        if (current.data.grown !== true) {
            throw new Error(
                'Original normalizer has not confirmed grown=true: ' +
                record.id
            );
        }

        const currentTags = Array.isArray(current.data.tags)
            ? current.data.tags : [];

        // Preserve existing custom tags, but remove the redundant
        // grown text tag. Grown is represented by its Boolean quantity.
        const expectedTags = [...new Set(
            [...record.tags, ...currentTags].filter(
                tag => typeof tag === 'string' &&
                       tag.trim() !== '' &&
                       (record.schema === PdiSampleLifecycle.STACK || tag !== 'grown')
            )
        )];

        const normalizeTags = tags =>
            JSON.stringify([...new Set(tags)].sort());

        const changes = [];

        // Never reset an already processed substrate to false.
        if (record.processed && current.data.processed !== true) {
            changes.push({
                path: 'data/processed',
                action: 'upsert',
                new_value: true
            });
        }

        if (normalizeTags(currentTags) !==
            normalizeTags(expectedTags)) {
            changes.push({
                path: 'data/tags',
                action: 'upsert',
                new_value: expectedTags
            });
        }

        if (changes.length) {
            const response = await fetch(
                nomadApiBase() + '/entries/' +
                encodeURIComponent(record.id) + '/edit',
                {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({changes})
                }
            );

            if (!response.ok) {
                throw new Error(
                    'Substrate status update failed: ' +
                    record.id + ' HTTP ' + response.status
                );
            }
        }

        let verified = false;

        for (let attempt = 0; attempt < 10; attempt++) {
            const after = await writer.getArchive(record.id);
            const tags = Array.isArray(after.data.tags)
                ? after.data.tags : [];

            verified =
                after.data.grown === true &&
                (!record.processed || after.data.processed === true) &&
                normalizeTags(tags) === normalizeTags(expectedTags);

            if (verified) break;

            await new Promise(resolve => setTimeout(resolve, 500));
        }

        if (!verified) {
            throw new Error(
                'Substrate status not verified: ' + record.id
            );
        }
    }
}

async function markFilledHolderGrownInNomad(filled, writer, physicalHolder) {
    if (!filled || !filled.entryId || !physicalHolder) {
        throw new Error('Missing filled or physical holder reference.');
    }

    const before = await writer.getArchive(filled.entryId);
    if (before.data.m_def !==
        'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI') {
        throw new Error('Unexpected Filled Holder schema.');
    }

    if (entryIdFromReference(filledPhysicalReference(before.data)) !==
        physicalHolder.entryId) {
        throw new Error('Filled Holder physical reference mismatch.');
    }

    if (before.metadata && before.metadata.published === true) {
        throw new Error('Filled Holder archive is published/read-only.');
    }

    const reserved = new Set(HOLDER_STATE_TAGS);
    const existing = Array.isArray(before.data.tags)
        ? before.data.tags : [];

    if (existing.includes('cancelled')) {
        throw new Error(
            'Cancelled holder loading cannot be used for growth.'
        );
    }

    if ((await getCapabilities()).empty_event) {
        // The native Experiment normalizer owns loading tags.
        for (let attempt = 0; attempt < 30; attempt++) {
            const after = await writer.getArchive(filled.entryId);
            const tags = after.data.tags || [];

            if (
                after.data.m_def ===
                    'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI' &&
                entryIdFromReference(
                    filledPhysicalReference(after.data)
                ) === physicalHolder.entryId &&
                after.data.lab_id === before.data.lab_id &&
                after.data.name === before.data.name &&
                tags.includes('grown') &&
                !tags.includes('fresh') &&
                !tags.includes('cancelled')
            ) {
                return;
            }

            await eventWait(1000);
        }

        throw new Error(
            'Native Growth event exists, but loading tags are not verified.'
        );
    }

    const target = [
        ...new Set([
            ...existing.filter(t => !reserved.has(t)),
            'filled',
            'grown'
        ])
    ];

    const normalized = tags => JSON.stringify([...tags].sort());

    if (normalized(existing) === normalized(target)) return;

    const response = await fetch(
        nomadApiBase() + '/entries/' +
        encodeURIComponent(filled.entryId) + '/edit',
        {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                changes: [{
                    path: 'data/tags',
                    action: 'upsert',
                    new_value: target
                }]
            })
        }
    );

    if (!response.ok) {
        throw new Error(
            'Filled Holder tag update failed: HTTP ' + response.status
        );
    }

    for (let attempt = 0; attempt < 10; attempt++) {
        const after = await writer.getArchive(filled.entryId);
        const tags = Array.isArray(after.data.tags)
            ? after.data.tags : [];

        if (normalized(tags) === normalized(target) &&
            after.data.lab_id === before.data.lab_id &&
            after.data.name === before.data.name) {
            return;
        }

        await new Promise(resolve => setTimeout(resolve, 500));
    }

    throw new Error(
        'Filled Holder tags not verified. Inspect NOMAD before retrying.'
    );
}

async function setPhysicalHolderWorkflowStatus(holder, nextStatus, writer) {
    if (!holder || !holder.entryId || !holder.archiveData) {
        throw new Error('Select a physical substrate holder first.');
    }

    const allowed = {
        unknown: ['empty', 'filled'],
        empty: ['filled'],
        filled: ['grown', 'empty'],
        grown: ['empty']
    };

    const before = await writer.getArchive(holder.entryId);

    if (before.data.m_def !==
        'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI') {
        throw new Error('Selected entry is not a physical SubstrateHolderPDI.');
    }

    if (before.metadata && before.metadata.published === true) {
        throw new Error('Published physical holder is read-only.');
    }

    const currentStatus = holderWorkflowStatus(before.data);

    if (currentStatus === nextStatus) {
        holder.archiveData = before.data;
        holder.workflowStatus = currentStatus;
        return before;
    }

    if ((await getCapabilities()).empty_event) {
        if (nextStatus === 'empty') {
            throw new Error(
                'Use the native Empty event instead of editing holder tags.'
            );
        }

        // Fill/Growth normalizers update physical holder tags.
        // Never race against them by writing tags from the dashboard.
        for (let attempt = 0; attempt < 30; attempt++) {
            const after = await writer.getArchive(holder.entryId);

            if (
                after.data.m_def ===
                    'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI' &&
                holderWorkflowStatus(after.data) === nextStatus
            ) {
                holder.archiveData = after.data;
                holder.workflowStatus = nextStatus;
                return after;
            }

            await eventWait(1000);
        }

        throw new Error(
            'Native holder state is not verified. Check NOMAD processing.'
        );
    }

    if (!(allowed[currentStatus] || []).includes(nextStatus)) {
        throw new Error(
            'Invalid holder transition: ' +
            currentStatus + ' -> ' + nextStatus
        );
    }

    const snapshot = tags => JSON.stringify(
        [...new Set(
            (Array.isArray(tags) ? tags : [])
                .filter(tag => typeof tag === 'string')
        )].sort()
    );

    if (snapshot(before.data.tags) !==
        snapshot(holder.archiveData.tags)) {
        throw new Error(
            'Physical holder tags changed in NOMAD. Reload before updating.'
        );
    }

    const states = new Set(HOLDER_STATE_TAGS);
    const preserved = (Array.isArray(before.data.tags)
        ? before.data.tags : [])
        .filter(tag => !states.has(tag));

    const workflowTags = nextStatus === 'empty'
        ? ['empty']
        : nextStatus === 'grown'
            ? ['filled', 'grown']
            : ['filled'];

    const nextTags = [...new Set([...preserved, ...workflowTags])];

    const response = await fetch(
        nomadApiBase() + '/entries/' +
        encodeURIComponent(holder.entryId) + '/edit',
        {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                changes: [{
                    path: 'data/tags',
                    action: 'upsert',
                    new_value: nextTags
                }]
            })
        }
    );

    if (!response.ok) {
        throw new Error(
            'Physical holder tag update failed: HTTP ' +
            response.status
        );
    }

    // Verify the persisted status, not just the HTTP response.
    let verified = null;
    for (let attempt = 0; attempt < 10; attempt++) {
        const after = await writer.getArchive(holder.entryId);
        if (snapshot(after.data.tags) === snapshot(nextTags)) {
            verified = after;
            break;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
    }

    if (!verified) {
        throw new Error(
            'Tag update was accepted but could not be verified. ' +
            'Reload NOMAD before retrying.'
        );
    }

    holder.archiveData = verified.data;
    holder.workflowStatus = nextStatus;

    return verified;
}
        return {
            captureProcessingHistory,
            preserveProcessingHistory,
            markFilledHolderGrownInNomad,
            setPhysicalHolderWorkflowStatus
        };
    }

    return {
        createClient,
        holderWorkflowStatus,
        holderLifecycleCapabilities,
        holderLoadingAction,
        holderReleaseVerified,
        endHolderLoading,
        HOLDER_STATE_TAGS
    };
});
