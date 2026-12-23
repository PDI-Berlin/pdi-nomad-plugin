/* Read-only sample provenance. Entry references, never names or tags, identify
 * physical samples. A growth output is paired with its exact holder position. */
(function(root, factory) {
    const api = factory();
    if (typeof module !== 'undefined') module.exports = api;
    if (root) root.PdiSampleLifecycle = api;
})(typeof window !== 'undefined' ? window : null, function() {
    'use strict';
    const SUBSTRATE = 'pdi_nomad_plugin.mbe.materials.SubstrateMbe';
    const BATCH = 'pdi_nomad_plugin.mbe.materials.SubstrateBatchMbe';
    const STACK = 'pdi_nomad_plugin.mbe.materials.ThinFilmStackMbePDI';
    const EXP = 'pdi_nomad_plugin.mbe.processes.ExperimentMbePDI';
    const HOLDER = 'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI';
    const CUT = 'pdi_nomad_plugin.general.schema.SampleCutPDI';
    function entryUrl(base, uploadId, entryId, guiVersion) {
        if (!uploadId || !entryId) return '';
        const prefix = base.replace(/\/api\/v1\/?$/, '');
        const upload = encodeURIComponent(uploadId);
        const entry = encodeURIComponent(entryId);
        return Number(guiVersion) >= 2
            ? prefix + '/gui/v2/projects/' + upload + '/entries/' + entry
            : prefix + '/gui/user/uploads/upload/id/' + upload + '/entry/id/' + entry;
    }
    function refId(ref) {
        return typeof ref === 'object' && ref ? refId(ref.reference) :
            typeof ref === 'string' ? ref.match(/\/archive\/([^/#?]+)/)?.[1] || null : null;
    }
    const idOf = entry => entry.entry_id || entry.id;
    function build(samples, experiments, holders, cuts) {
        const byId = new Map(samples.map(s => [idOf(s), s]));
        const byHolder = new Map(holders.map(h => [idOf(h), h.data]));
        const parents = new Map(), consumed = new Set(), outputs = new Set();
        const cutChildren = new Set(), transitionTimes = new Map();
        const growthRuns = new Map();
        function link(child, parent, date) {
            if (!child || !parent || child === parent) return;
            if (!parents.has(child)) parents.set(child, new Set());
            parents.get(child).add(parent);
            const key = child + ':' + parent;
            const time = Date.parse(date);
            if (Number.isFinite(time)) transitionTimes.set(key, time);
            consumed.add(parent);
        }
        for (const s of samples) link(idOf(s), refId(s.data.parent_sample), s.data.datetime);
        for (const cut of cuts) {
            const parent = refId(cut.data.parent_sample);
            if (parent) consumed.add(parent);
            for (const child of cut.data.children_samples || []) {
                const id = refId(child);
                if (id) cutChildren.add(id);
                link(id, parent, cut.data.datetime);
            }
        }
        for (const e of experiments) {
            const data = e.data;
            const positions = byHolder.get(refId(data.substrate_holder))?.positions || [];
            for (const output of data.samples || []) {
                const id = refId(output);
                if (!id) continue;
                outputs.add(id);
                if (!growthRuns.has(id)) growthRuns.set(id, new Set());
                growthRuns.get(id).add(data.lab_id || idOf(e) || 'Unknown run ID');
                const name = byId.get(id)?.data.lab_id || output.lab_id || output.name;
                const matches = positions.filter(p => data.lab_id && p.name &&
                    name === data.lab_id + '_' + p.name);
                if (matches.length === 1) link(id, refId(matches[0].substrate), data.datetime);
            }
            // A recorded run with output samples consumes its inputs even if an
            // individual output cannot be paired (e.g. a legacy renamed stack).
            if ((data.samples || []).some(refId)) {
                for (const p of positions) {
                    const id = refId(p.substrate);
                    if (id) consumed.add(id);
                }
            }
        }
        function ancestry(id) {
            const seen = new Set(), pending = [id];
            while (pending.length) {
                const next = pending.pop();
                if (!next || seen.has(next)) continue;
                seen.add(next);
                pending.push(...(parents.get(next) || []));
            }
            return seen;
        }
        const growthDescendants = new Map();
        for (const output of outputs) {
            for (const ancestor of ancestry(output)) {
                if (ancestor === output) continue;
                if (!growthDescendants.has(ancestor)) growthDescendants.set(ancestor, new Set());
                growthDescendants.get(ancestor).add(output);
            }
        }
        function historyApplies(sample, ancestor, date) {
            const time = Date.parse(date);
            const seen = new Set();
            function visit(id) {
                if (id === ancestor) return true;
                if (seen.has(id)) return false;
                seen.add(id);
                for (const parent of parents.get(id) || []) {
                    const boundary = transitionTimes.get(id + ':' + parent);
                    // Unknown dates cannot prove whether a treatment was inherited.
                    if (Number.isFinite(time) && Number.isFinite(boundary) &&
                        time <= boundary && visit(parent)) return true;
                }
                return false;
            }
            return visit(sample);
        }
        function rootFields(entry) {
            // Material metadata is inherited from the underlying substrate,
            // but dimensions only from the physical stack itself (or a known
            // immediate growth parent for older stacks lacking geometry).
            const data = entry.data;
            if (data.m_def !== STACK) return data;
            const base = byId.get(refId(data.substrate))?.data || {};
            return {...base, ...data, geometry: geometry(idOf(entry))};
        }
        function geometry(id, seen = new Set()) {
            if (!id || seen.has(id)) return null;
            seen.add(id);
            const data = byId.get(id)?.data;
            if (!data) return null;
            if (data.geometry) return data.geometry;
            if (cutChildren.has(id)) return null;
            const links = [...(parents.get(id) || [])];
            if (links.length === 1) return geometry(links[0], seen);
            // No fallback to the wafer geometry for a known cut child.
            if (!links.length && !outputs.has(id) && data.m_def === STACK)
                return geometry(refId(data.substrate), seen);
            return null;
        }
        function available(entry) {
            return !consumed.has(idOf(entry)) &&
                (entry.data.m_def === STACK ||
                    (!entry.data.grown && !(entry.data.tags || []).includes('grown')));
        }
        function growthRunsFor(id) {
            return [...new Set([...ancestry(id)].flatMap(a => [...(growthRuns.get(a) || [])]))];
        }
        function sampleCategory(entry) {
            return entry.data.m_def === STACK && [...ancestry(idOf(entry))].some(id => outputs.has(id))
                ? 'growth_sample' : entry.data.m_def;
        }
        return {byId, byHolder, parents, consumed, outputs, growthDescendants, ancestry, historyApplies, rootFields, available, growthRunsFor, sampleCategory,
            isStartingStack: id => ![...ancestry(id)].some(x => outputs.has(x))};
    }
    // Batch membership is determined from archive references.
    function auditBatchParents(batches, samples, cuts) {
        const batchById = new Map(
            batches.filter(b => b.data?.m_def === BATCH)
                .map(b => [idOf(b), b])
        );

        const samplesById = new Map(
            samples.filter(s => s.data?.m_def === SUBSTRATE)
                .map(s => [idOf(s), s])
        );

        const owners = new Map();

        const cutChildren = new Set(cuts.flatMap(c =>
            (c.data?.children_samples || []).map(refId).filter(Boolean)
        ));

        const links = b => Array.isArray(b.data.substrates)
            ? b.data.substrates : [];

        const name = s => String(
            s.data?.lab_id || s.data?.name || idOf(s)
        );

        for (const [batchId,b] of batchById) {
            for (const r of links(b)) {
                const childId = refId(r);
                if (!childId) continue;

                if (!owners.has(childId))
                    owners.set(childId,new Set());

                owners.get(childId).add(batchId);
            }
        }

        const reverse = new Map();

        for (const [childId,s] of samplesById) {
            const parent = refId(s.data.parent_sample);

            if (!batchById.has(parent)) continue;

            if (!reverse.has(parent)) reverse.set(parent,[]);
            reverse.get(parent).push(childId);
        }

        return [...batchById].map(([batchId,batch]) => {
            const rows = [], seen = new Set();

            for (const r of links(batch)) {
                const childId = refId(r);
                const sample = samplesById.get(childId);
                const parent = sample?.data.parent_sample;
                const parentId = refId(parent);

                let state, reason;

                if (!childId) {
                    state = 'conflict';
                    reason = 'Invalid child reference';
                } else if (seen.has(childId)) {
                    state = 'conflict';
                    reason = 'Duplicate child reference';
                } else if (!sample) {
                    state = 'unavailable';
                    reason = 'Child not visible or wrong schema';
                } else if (owners.get(childId).size !== 1) {
                    state = 'conflict';
                    reason = 'Child listed in multiple batches';
                } else if (cutChildren.has(childId)) {
                    state = 'conflict';
                    reason = 'Recorded cut child; preserve physical parent';
                } else if (parentId === batchId) {
                    state = 'linked';
                    reason = 'Correct parent entry ID';
                } else if (parent == null || parent === '') {
                    state = 'missing';
                    reason = 'No parent reference';
                } else {
                    state = 'conflict';
                    reason = 'Different or invalid existing parent';
                }

                if (childId) seen.add(childId);

                rows.push({
                    childId,
                    name: sample ? name(sample) :
                        (r?.name || childId || 'Unknown'),
                    state, reason, parentId, sample
                });
            }

            for (const childId of reverse.get(batchId) || []) {
                if (seen.has(childId)) continue;

                const sample = samplesById.get(childId);

                rows.push({
                    childId,
                    name:name(sample),
                    state:'conflict',
                    reason:'Parent points to batch, but child is not listed',
                    parentId:batchId,
                    sample
                });
            }

            const expected = batch.data.number_of_substrates;

            return {
                batch, batchId, name:name(batch), rows, expected,
                listed:seen.size,
                complete:Number.isInteger(expected) &&
                    expected > 0 &&
                    seen.size === expected &&
                    rows.length === seen.size &&
                    rows.every(r =>
                        r.state === 'linked' || r.state === 'missing')
            };
        });
    }

    async function query(base, schema, fields = '*', exact = true, onProgress) {
        const checked = new Set();
        const rows = [], seen = new Set(), cursors = new Set();
        let cursor;
        for (let page = 0; page < 1000; page++) {
            const pagination = {page_size: 200};
            if (cursor) pagination.page_after_value = cursor;
            const response = await fetch(base + '/entries/archive/query', {
                method: 'POST', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({owner: 'visible',
                    query: {'section_defs.definition_qualified_name': Array.isArray(schema) ? {any:schema} : schema},
                    pagination, required: {metadata: {entry_name: '*', upload_id: '*', mainfile: '*'}, data: fields}})
            });
            if (!response.ok) throw new Error('Sample provenance query failed: ' + schema + ' HTTP ' + response.status);
            const result = await response.json();
            for (const row of result.data || []) {
                const archive = row.archive || {}, metadata = archive.metadata || {};
                const id = row.entry_id || metadata.entry_id;
                if (id) checked.add(id);
                if (!id || seen.has(id)) continue;
                if (!archive.data?.m_def) throw new Error('Missing sample provenance archive or schema: ' + id);
                if (exact && !(Array.isArray(schema) ? schema.includes(archive.data.m_def) : archive.data.m_def === schema)) continue;
                seen.add(id);
                rows.push({entry_id: id, upload_id: row.upload_id || metadata.upload_id,
                    entry_name: metadata.entry_name, mainfile: metadata.mainfile, data: archive.data});
            }
            cursor = result.pagination?.next_page_after_value;
            const total = result.pagination?.total;
            onProgress?.({
                loaded: rows.length,
                checked: checked.size,
                total: Number.isSafeInteger(total) && total >= 0
                    ? total : null,
                done: !cursor
            });
            if (!cursor) return rows;
            if (cursors.has(cursor)) throw new Error('Sample provenance pagination stalled');
            cursors.add(cursor);
        }
        throw new Error('Sample provenance pagination incomplete');
    }
    const fields = names => Object.fromEntries(['m_def', ...names].map(n => [n, '*']));
    const sampleFields = fields([
        'lab_id', 'name', 'datetime', 'parent_sample', 'geometry', 'components',
        'material', 'chemical_formula', 'crystal_properties', 'crystal_id',
        'charge_id', 'supplier_id', 'as_delivered', 'fresh', 'processed', 'grown', 'tags'
    ]);
    const treatmentFields = fields([
        'samples', 'parent_sample', 'children_samples', 'datetime', 'starting_time',
        'start_time', 'ending_time', 'recipe', 'name', 'lab_id'
    ]);
    function indexTreatments(treatments) {
        const bySample = new Map();
        for (const treatment of treatments) {
            const data = treatment.data || {};
            const links = treatment.type === 'sample_cut'
                ? [data.parent_sample, ...(data.children_samples || [])]
                : data.samples || [];
            for (const id of new Set(links.map(refId).filter(Boolean))) {
                if (!bySample.has(id)) bySample.set(id, []);
                bySample.get(id).push(treatment);
            }
        }
        return bySample;
    }
    function treatmentsForSample(index, lifecycle, id, dateOf) {
        const found = new Set();
        for (const source of lifecycle?.ancestry(id) || [id]) {
            for (const treatment of index.get(source) || []) {
                if (!lifecycle || lifecycle.historyApplies(id, source, dateOf(treatment)))
                    found.add(treatment);
            }
        }
        return [...found];
    }
    // Inventory has no orientation, supplier or charge filters. Keep only the
    // fields needed for availability, material, sizes and reference matching.
    const inventoryFields = fields([
        'lab_id', 'name', 'datetime', 'parent_sample', 'geometry', 'components',
        'material', 'chemical_formula', 'processed', 'grown', 'tags'
    ]);
    async function load(base, {
        profile = 'processing', onSubstrateProgress
    } = {}) {
        const projection = profile === 'inventory' ? inventoryFields : sampleFields;
        const [subs, stacks, experiments, holders, cuts] = await Promise.all([
            query(base, SUBSTRATE, projection, true, onSubstrateProgress),
            query(base, STACK, {...projection, substrate:'*'}),
            query(base, EXP, fields(['lab_id', 'datetime', 'samples', 'substrate_holder'])),
            query(base, HOLDER, fields(['positions', 'lab_id', 'name'])),
            query(base, CUT, fields(['name', 'lab_id', 'datetime', 'parent_sample', 'children_samples', 'number_of_samples']))
        ]);
        const samples = [...subs, ...stacks];
        return {samples, cuts, experiments, ...build(samples, experiments, holders, cuts)};
    }
    return {SUBSTRATE, BATCH, auditBatchParents, STACK, EXP, HOLDER, CUT, entryUrl, refId, build, load, query, fields, treatmentFields, indexTreatments, treatmentsForSample};
});
