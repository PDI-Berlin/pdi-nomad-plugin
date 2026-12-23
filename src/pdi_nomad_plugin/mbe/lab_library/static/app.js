let libraryTypes = {};
let currentType = 'processing_recipe';
let currentSubtype = 'annealing';
let currentItems = [];
let libraryLoadGeneration = 0;
let libraryCatalogReady = false;
let allProcessingCatalogs = {};
let usageCatalogs = {};
let editorMode = 'create';
let editorItem = null;

const SIZE_OPTIONS_MM = [5, 10];

function nomadApiBase() {
    if (window.NOMAD_API_BASE) {
        return String(window.NOMAD_API_BASE).replace(/\/$/, '');
    }
    return '/api/v1';
}

function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#039;');
}

function geometryNumber(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (value && typeof value === 'object' && typeof value.magnitude === 'number') {
        return Number(value.magnitude);
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function geometryXY(geometry) {
    if (!geometry || typeof geometry !== 'object') return null;
    const width = geometryNumber(geometry.width);
    let length = geometryNumber(geometry.length);
    if (!Number.isFinite(width)) return null;
    if (!Number.isFinite(length)) length = width;
    return {width, length};
}

function mm(value) {
    const n = geometryNumber(value);
    return Number.isFinite(n) ? n * 1000 : null;
}

function formatNumber(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3)));
}

function formatSquareSize(geometry) {
    const xy = geometryXY(geometry);
    if (!xy) return '—';
    const w = xy.width * 1000;
    const l = xy.length * 1000;
    return formatNumber(w) + ' × ' + formatNumber(l) + ' mm';
}

function tagsArray(value) {
    return String(value || '')
        .split(',')
        .map(function(tag) { return tag.trim(); })
        .filter(Boolean);
}

function safeFilenamePart(value) {
    const cleaned = String(value || '')
        .trim()
        .replace(/[^A-Za-z0-9._-]+/g, '_')
        .replace(/^_+|_+$/g, '');
    return cleaned || 'library_item';
}

function timestampPart() {
    return new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
}

function currentDefinition() {
    if (currentType !== 'processing_recipe') return libraryTypes[currentType];
    const parent = libraryTypes.processing_recipe || {};
    return (parent.schemas || {})[currentSubtype] || {};
}

function currentSchema() {
    return currentDefinition().schema;
}

function currentLabel() {
    if (currentType === 'processing_recipe') {
        return currentDefinition().label + ' Recipes';
    }
    return currentDefinition().label;
}

async function queryEntriesBySchema(
    schema, includeData = true
) {
    const rows = [];
    const seen = new Set();
    const cursors = new Set();

    let cursor = null;

    for (let page = 0; page < 1000; page++) {
        const pagination = {page_size: 1000};

        if (cursor !== null) {
            pagination.page_after_value = cursor;
        }

        const required = {
            metadata: {
                entry_name: '*',
                mainfile: '*',
                published: '*',
                entry_references: '*'
            }
        };

        if (includeData) {
            required.data = '*';
        }

        const response = await fetch(
            nomadApiBase() + '/entries/archive/query',
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    owner: 'visible',
                    query: {
                        'section_defs.definition_qualified_name': schema
                    },
                    pagination,
                    required
                })
            }
        );

        if (!response.ok) {
            throw new Error(
                'NOMAD query failed for ' + schema +
                ' (' + response.status + ')'
            );
        }

        const result = await response.json();

        if (!Array.isArray(result.data)) {
            throw new Error('Invalid NOMAD query response');
        }

        for (const entry of result.data) {
            if (!entry.entry_id) {
                throw new Error('Missing NOMAD entry ID');
            }

            if (seen.has(entry.entry_id)) continue;
            seen.add(entry.entry_id);

            const archive = entry.archive || {};
            const metadata = archive.metadata || {};

            rows.push({
                entryId: entry.entry_id,
                uploadId: entry.upload_id,
                entryName: metadata.entry_name || entry.entry_id,
                mainfile: metadata.mainfile || '',
                published: Boolean(metadata.published),
                entryReferences:
                    Array.isArray(metadata.entry_references)
                        ? metadata.entry_references
                        : [],
                data: archive.data || {}
            });
        }

        const next = result.pagination?.next_page_after_value;

        if (next === undefined || next === null || next === '') {
            return rows;
        }

        if (cursors.has(String(next))) {
            throw new Error('Library pagination stalled');
        }

        cursors.add(String(next));
        cursor = next;
    }

    throw new Error('Library pagination incomplete');
}


async function loadLibraryTypes() {
    const response = await fetch('library-types');
    if (!response.ok) throw new Error('Could not load library type definitions.');
    libraryTypes = await response.json();
    delete libraryTypes.sample_cut;
}


function definitionUsageSchemas() {
    const definition = currentDefinition() || {};
    return Array.isArray(definition.usage_schemas)
        ? definition.usage_schemas
        : [];
}

async function loadUsageCatalogs(schemas) {
    const pairs = await Promise.all(
        [...new Set(schemas)].map(async function(schema) {
            return [
                schema,
                await queryEntriesBySchema(schema, false)
            ];
        })
    );

    return Object.fromEntries(pairs);
}


function referenceHitsForEntry(item) {
    const targetEntryId = item && item.entryId;
    if (!targetEntryId) return [];

    const hits = [];
    definitionUsageSchemas().forEach(function(schema) {
        (usageCatalogs[schema] || []).forEach(function(source) {
            const refs = Array.isArray(source.entryReferences)
                ? source.entryReferences
                : [];
            refs.forEach(function(ref) {
                if (ref && ref.target_entry_id === targetEntryId) {
                    hits.push({
                        schema: schema,
                        sourceEntryId: source.entryId,
                        sourceEntryName: source.entryName,
                        sourceMainfile: source.mainfile,
                        sourcePath: ref.source_path || '',
                        sourceQuantity: ref.source_quantity || ''
                    });
                }
            });
        });
    });
    return hits;
}

function itemUsage(item) {
    const hits = referenceHitsForEntry(item);
    return {
        count: hits.length,
        hits: hits,
        locked: hits.length > 0
    };
}

function normalizeLabId(value) {
    return String(value || '').trim().toUpperCase();
}

function allIdsForCurrentType() {
    const values = currentType === 'processing_recipe'
        ? (allProcessingCatalogs[currentSubtype] || [])
        : currentItems;
    return values
        .map(function(item) {
            return normalizeLabId((item.data || {}).lab_id || item.entryName);
        })
        .filter(Boolean);
}

function assertUniqueGeneratedId(id) {
    const normalized = normalizeLabId(id);
    if (!normalized) throw new Error('Generated ID is empty.');

    const collision = allIdsForCurrentType().some(function(existing) {
        if (
            editorMode === 'edit' &&
            editorItem &&
            normalizeLabId((editorItem.data || {}).lab_id || editorItem.entryName) === existing
        ) {
            return false;
        }
        return existing === normalized;
    });

    if (collision) {
        throw new Error(
            'ID ' + id + ' already exists. Choose another ID before saving.'
        );
    }
}


function renderTypeTabs() {
    const box = document.getElementById('typeTabs');
    box.innerHTML = '';
    Object.entries(libraryTypes).forEach(function([key, def]) {
        if (key === 'sample_cut') return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'type-tab' + (key === currentType ? ' active' : '');
        button.textContent = def.label;
        button.addEventListener('click', function() {
            currentType = key;
            renderTypeTabs();
            renderSubtypeTabs();
            loadCurrentType();
        });
        box.appendChild(button);
    });
}

function renderSubtypeTabs() {
    const box = document.getElementById('subtypeTabs');
    if (currentType !== 'processing_recipe') {
        box.classList.add('hidden');
        box.innerHTML = '';
        return;
    }
    box.classList.remove('hidden');
    box.innerHTML = '';
    const defs = (libraryTypes.processing_recipe || {}).schemas || {};
    Object.entries(defs).forEach(function([key, def]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'subtype-tab' + (key === currentSubtype ? ' active' : '');
        button.textContent = def.label;
        button.addEventListener('click', function() {
            currentSubtype = key;
            renderSubtypeTabs();
            loadCurrentType();
        });
        box.appendChild(button);
    });
}

function itemTitle(item) {
    const data = item.data || {};
    return data.lab_id || data.name || item.entryName || item.entryId;
}

function itemSecondary(item) {
    const data = item.data || {};
    const bits = [];
    if (data.name && data.name !== itemTitle(item)) bits.push(data.name);

    const usage = itemUsage(item);
    if (usage.locked) {
        bits.push('Locked · referenced by ' + usage.count + ' NOMAD entr' +
            (usage.count === 1 ? 'y' : 'ies'));
    } else {
        bits.push(item.published ? 'Published' : 'Unused · editable');
    }
    return bits.join(' · ');
}

function scalarSummary(data) {
    const skip = new Set([
        'm_def', 'name', 'lab_id', 'datetime', 'samples', 'recipe',
        'starting_time', 'ending_time', 'location'
    ]);
    const bits = [];
    Object.entries(data || {}).forEach(function([key, value]) {
        if (skip.has(key)) return;
        if (value === null || value === undefined) return;
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
            bits.push(key.replaceAll('_', ' ') + ': ' + String(value));
        }
    });
    return bits.slice(0, 4).join(' · ');
}

function itemDetail(item) {
    const data = item.data || {};
    if (currentType === 'processing_recipe') return scalarSummary(data) || 'Recipe parameters stored in NOMAD';
    if (currentType === 'holder') {
        const positions = Array.isArray(data.positions) ? data.positions : [];
        const size = inferHolderSizeMm(data);
        return positions.length + ' position(s)' +
            (size ? ' · ' + formatNumber(size) + ' × ' + formatNumber(size) + ' mm' : '') +
            ' · physical holder definition';
    }
    if (currentType === 'insert') {
        return 'Insert definition (geometry unavailable until original-schema verification)';
    }
    return '';
}

function filteredItems() {
    const q = document.getElementById('librarySearch').value.trim().toLowerCase();
    if (!q) return currentItems;
    return currentItems.filter(function(item) {
        return JSON.stringify({entryName:item.entryName, data:item.data}).toLowerCase().includes(q);
    });
}

function createRowLabel() {
    if (currentType === 'processing_recipe') return '+ Create new ' + currentDefinition().label.toLowerCase() + ' recipe';
    if (currentType === 'holder') return '+ Create new holder';
    if (currentType === 'insert') return '+ Create new insert';
    return '+ Create new item';
}

function renderLibrary() {
    if (!libraryCatalogReady) return;
    const list = document.getElementById('libraryList');
    const status = document.getElementById('libraryStatus');
    const items = filteredItems();

    status.textContent = items.length + ' of ' + currentItems.length + ' ' + currentLabel().toLowerCase() + ' shown.';
    list.innerHTML = '';

    if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = 'No matching library items.';
        list.appendChild(empty);
    }

    items.forEach(function(item) {
        const row = document.createElement('div');
        row.className = 'library-row';

        const identity = document.createElement('div');
        identity.innerHTML =
            '<div class="item-title">' + escapeHtml(itemTitle(item)) + '</div>' +
            '<div class="item-subtitle">' + escapeHtml(itemSecondary(item)) + '</div>';

        const type = document.createElement('div');
        type.className = 'item-type';
        type.textContent = currentLabel();

        const detail = document.createElement('div');
        detail.className = 'item-details';
        detail.textContent = itemDetail(item);

        const actions = document.createElement('div');
        actions.className = 'item-actions';

        const view = document.createElement('button');
        view.type = 'button';
        view.textContent = 'View';
        view.addEventListener('click', function() { openView(item); });

        const usage = itemUsage(item);

        const edit = document.createElement('button');
        edit.type = 'button';
        edit.textContent = 'Edit';
        edit.disabled =
            usage.locked ||
            item.published ||
            !item.mainfile ||
            !item.uploadId;
        edit.title = usage.locked
            ? 'Locked because this item is referenced by NOMAD entries.'
            : (
                item.published
                    ? 'Published entries are read-only.'
                    : ''
            );
        edit.addEventListener('click', function() { openEditor('edit', item); });

        const duplicate = document.createElement('button');
        duplicate.type = 'button';
        duplicate.textContent = 'Duplicate';
        duplicate.addEventListener('click', function() { openEditor('duplicate', item); });

        actions.append(view, edit, duplicate);
        row.append(identity, type, detail, actions);
        list.appendChild(row);
    });

    const create = document.createElement('div');
    create.className = 'create-row';
    create.innerHTML = '<span class="create-plus">+</span><span>' + escapeHtml(createRowLabel().replace(/^\+\s*/, '')) + '</span>';
    create.addEventListener('click', function() { openEditor('create', null); });
    list.appendChild(create);
}


// Holder definitions describe physical geometry only. Operational state belongs
// to original FilledSubstrateHolder usage entries, not fabricated holder tags.
function isPhysicalHolderLibraryItem(item) {
    const data = item.data || {};
    const mDef = String(data.m_def || '');
    return !data.substrate_holder &&
        (!mDef ||
         mDef === 'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI' ||
         mDef === 'nomad_material_processing.vapor_deposition.general.SubstrateHolder');
}

function physicalHolderKey(item) {
    const data = item.data || {};
    return String(data.lab_id || data.name || item.entryName || item.entryId || '').trim();
}

function physicalHolderScore(item) {
    const positions = Array.isArray((item.data || {}).positions)
        ? item.data.positions : [];
    return positions.length + (itemUsage(item).locked ? 1000 : 0);
}

function canonicalPhysicalHolderItems(items) {
    const holders = new Map();
    (items || []).filter(isPhysicalHolderLibraryItem).forEach(function(item) {
        const key = physicalHolderKey(item);
        if (!key) return;
        const prior = holders.get(key);
        if (!prior || physicalHolderScore(item) > physicalHolderScore(prior)) {
            holders.set(key, item);
        }
    });
    return Array.from(holders.values());
}

async function assertHolderGeometryNotChanged(item) {
    if (!item || !item.entryId) {
        throw new Error('Cannot verify current holder definition.');
    }
    const response = await fetch(
        nomadApiBase() + '/entries/' + encodeURIComponent(item.entryId) + '/archive/query',
        {method: 'POST', headers: {'Content-Type': 'application/json'},
         body: JSON.stringify({required: '*'})}
    );
    if (!response.ok) throw new Error('Cannot verify holder before edit. Nothing saved.');
    const archive = await response.json();
    const latest = archive && archive.data && archive.data.archive && archive.data.archive.data;
    if (!latest || typeof latest !== 'object') {
        throw new Error('Cannot read latest holder before edit. Nothing saved.');
    }
    const original = item.data || {};
    const fields = ['lab_id', 'name', 'positions', 'number_of_positions',
                    'outer_diameter', 'thickness', 'holder_material'];
    for (const field of fields) {
        if (JSON.stringify(latest[field] ?? null) !== JSON.stringify(original[field] ?? null)) {
            throw new Error('Holder definition changed in NOMAD (' + field + '). Reload before editing.');
        }
    }
}

async function loadCurrentType() {
    const generation = ++libraryLoadGeneration;
    const type = currentType;
    const subtype = currentSubtype;
    const started = Date.now();

    const stillCurrent = () =>
        generation === libraryLoadGeneration &&
        type === currentType &&
        subtype === currentSubtype;

    const status = document.getElementById('libraryStatus');
    const list = document.getElementById('libraryList');

    libraryCatalogReady = false;
    currentItems = [];

    status.style.color = '';
    status.textContent =
        'Loading ' + currentLabel().toLowerCase() +
        ' from NOMAD...';

    list.innerHTML = '';

    try {
        const schema = currentSchema();
        const usageSchemas = definitionUsageSchemas();

        // Only the active library category and its own references.
        const [items, references] = await Promise.all([
            queryEntriesBySchema(schema),
            loadUsageCatalogs(usageSchemas)
        ]);

        // Never allow an older request to overwrite a newer tab.
        if (!stillCurrent()) return false;

        usageCatalogs = references;

        if (type === 'processing_recipe') {
            allProcessingCatalogs[subtype] = items;
        }

        // Preserve original physical holder deduplication
        // and reference-based holder scoring.
        currentItems = type === 'holder'
            ? canonicalPhysicalHolderItems(items)
            : items;

        currentItems = [...currentItems].sort(
            (a, b) => itemTitle(a).localeCompare(itemTitle(b))
        );

        libraryCatalogReady = true;

        renderLibrary();

        status.textContent +=
            ' · Loaded in ' +
            ((Date.now() - started) / 1000).toFixed(1) +
            ' s';

        return true;

    } catch (error) {
        if (!stillCurrent()) return false;

        libraryCatalogReady = false;
        currentItems = [];
        usageCatalogs = {};
        list.innerHTML = '';

        status.style.color = '#a31919';
        status.textContent = 'Error: ' + error.message;

        return false;
    }
}


function openModal() {
    const backdrop = document.getElementById('modalBackdrop');
    const list = document.getElementById('libraryList');

    if (!backdrop || !list) {
        throw new Error('Lab Library inline editor container missing.');
    }

    if (!document.getElementById('labLibraryInlineStyles')) {
        const style = document.createElement('style');
        style.id = 'labLibraryInlineStyles';
        style.textContent = `
            #modalBackdrop.lab-library-inline:not(.hidden) {
                position: static !important;
                inset: auto !important;
                display: block !important;
                width: 100% !important;
                height: auto !important;
                min-height: 0 !important;
                padding: 0 !important;
                margin: 20px 0 32px !important;
                background: transparent !important;
                backdrop-filter: none !important;
                overflow: visible !important;
                z-index: auto !important;
            }
            #modalBackdrop.lab-library-inline .modal {
                position: static !important;
                transform: none !important;
                display: block !important;
                width: 100% !important;
                max-width: none !important;
                height: auto !important;
                max-height: none !important;
                margin: 0 !important;
                overflow: visible !important;
                box-shadow: none !important;
            }
            #modalBackdrop.lab-library-inline .modal-body {
                height: auto !important;
                max-height: none !important;
                overflow: visible !important;
            }
        `;
        document.head.appendChild(style);
    }

    list.insertAdjacentElement('afterend', backdrop);
    backdrop.classList.add('lab-library-inline');

    const panel = backdrop.querySelector('.modal');
    if (panel) {
        panel.setAttribute('role', 'region');
        panel.removeAttribute('aria-modal');
    }

    ['typeTabs', 'subtypeTabs'].forEach(function(id) {
        const tabs = document.getElementById(id);
        if (tabs && !tabs.dataset.labLibraryCloseOnTabSwitch) {
            tabs.dataset.labLibraryCloseOnTabSwitch = '1';
            tabs.addEventListener('click', function() {
                closeModal();
            }, true);
        }
    });

    backdrop.classList.remove('hidden');
    backdrop.scrollIntoView({block: 'start', behavior: 'smooth'});
}

function closeModal() {
    document.getElementById('modalBackdrop').classList.add('hidden');
    document.getElementById('viewPanel').classList.add('hidden');
    document.getElementById('editorForm').classList.add('hidden');
    editorItem = null;

    if (libraryRefreshDeferred) {
        refreshLibraryData().catch(function(error) {
            console.error('Deferred Lab Library refresh failed:', error);
        });
    }
}

function viewRow(label, value) {
    return '<div class="view-label">' + escapeHtml(label) + '</div><div>' + escapeHtml(value) + '</div>';
}

function readonlyViewField(label, value) {
    const display =
        value === undefined || value === null || value === ''
            ? '—'
            : String(value);

    return `
        <div>
            <label>${escapeHtml(label)}</label>
            <input
                type="text"
                readonly
                value="${escapeHtml(display)}">
        </div>
    `;
}

function readonlyViewTextarea(label, value) {
    const display =
        value === undefined || value === null || value === ''
            ? ''
            : String(value);

    return `
        <div>
            <label>${escapeHtml(label)}</label>
            <textarea readonly>${escapeHtml(display)}</textarea>
        </div>
    `;
}

function yamlScalar(value) {
    if (value === null) return 'null';
    if (typeof value === 'number' || typeof value === 'boolean') {
        return String(value);
    }

    const text = String(value);

    if (
        text !== '' &&
        /^[A-Za-z0-9_.\/+\- ]+$/.test(text) &&
        !/^(true|false|null|yes|no)$/i.test(text)
    ) {
        return text;
    }

    return JSON.stringify(text);
}

function archiveToYaml(value, indent) {
    indent = indent || 0;
    const pad = ' '.repeat(indent);

    if (Array.isArray(value)) {
        if (!value.length) return pad + '[]';

        return value.map(function(item) {
            if (item !== null && typeof item === 'object') {
                return pad + '-\n' + archiveToYaml(item, indent + 2);
            }
            return pad + '- ' + yamlScalar(item);
        }).join('\n');
    }

    if (value !== null && typeof value === 'object') {
        const entries = Object.entries(value);

        if (!entries.length) return pad + '{}';

        return entries.map(function(pair) {
            const key = pair[0];
            const item = pair[1];

            if (item !== null && typeof item === 'object') {
                return pad + key + ':\n' +
                    archiveToYaml(item, indent + 2);
            }

            return pad + key + ': ' + yamlScalar(item);
        }).join('\n');
    }

    return pad + yamlScalar(value);
}

function cleaningReadonlyView(data) {
    const steps =
        Array.isArray(data.steps) && data.steps.length
            ? data.steps
            : [];

    const stepsHtml = steps.map(function(step, index) {
        const reagent = step.name || cleaningReagentName(step) || '—';

        const seconds = step.duration == null ? NaN : Number(step.duration);
        const unit = Number.isFinite(seconds) && seconds >= 3600 &&
            seconds % 3600 === 0 ? 'h' :
            Number.isFinite(seconds) && seconds >= 60 &&
            seconds % 60 === 0 ? 'min' : 's';
        const duration = Number.isFinite(seconds)
            ? formatNumber(seconds / {s: 1, min: 60, h: 3600}[unit])
            : '—';

        const temperature =
            step.temperature !== undefined && step.temperature !== null
                ? formatNumber(Number(step.temperature))
                : '—';


        return `
            <div class="cleaning-step-row">
                <div class="cleaning-step-heading">
                    <strong>Step ${index + 1}</strong>
                </div>

                <div class="cleaning-step-primary">
                    ${readonlyViewField('Reagent / medium', reagent)}
                    ${readonlyViewField('Duration (' + unit + ')', duration)}
                    ${readonlyViewField('Temperature (°C)', temperature)}
                </div>

                <div class="cleaning-step-secondary">
                    ${readonlyViewField('Agitation',
                        step.agitation === 'Sonication'
                            ? 'Ultrasonic bath' : (step.agitation || '—'))}
                    ${step.cleaning_reagents
                        ? readonlyViewTextarea(
                            'Cleaning reagent reference',
                            JSON.stringify(step.cleaning_reagents, null, 2)
                        ) : ''}
                    ${step.start_time
                        ? readonlyViewField('Start time', step.start_time)
                        : ''}
                    ${readonlyViewField('Comment', step.comment || '—')}
                </div>
            </div>
        `;
    }).join('');

    return `
        <div class="cleaning-layout">
            <div class="cleaning-left-column">
                <h3>Recipe</h3>

                ${readonlyViewField('Recipe name', data.name || '—')}
                ${readonlyViewField('Treatment type', data.method || '—')}
                ${readonlyViewTextarea('Description', data.description || '')}
            </div>

            <div class="cleaning-right-column">
                <div class="cleaning-steps-heading">
                    <h3>Cleaning steps</h3>
                </div>

                ${
                    stepsHtml ||
                    '<div class="muted">No process steps stored.</div>'
                }
            </div>
        </div>
    `;
}

function annealingReadonlyView(data) {
    const instrument = data.location || (
        Array.isArray(data.instruments) && data.instruments[0] && data.instruments[0].name
    ) || '—';
    const steps = Array.isArray(data.steps) ? data.steps : [];
    const stepsHtml = steps.map(function(step, index) {
        const starting = step.starting_temperature == null
            ? '—' : formatNumber(Number(step.starting_temperature));
        const ending = step.ending_temperature == null
            ? '—' : formatNumber(Number(step.ending_temperature));
        const duration = step.duration == null
            ? '—' : formatNumber(Number(step.duration) / 60);
        return `
            <div class="annealing-step-row">
                <div class="annealing-step-heading"><strong>Step ${index + 1}</strong></div>
                <div class="annealing-step-fields">
                    ${readonlyViewField('Starting temperature (°C)', starting)}
                    ${readonlyViewField('Ending temperature (°C)', ending)}
                    ${readonlyViewField('Duration (min)', duration)}
                </div>
                ${readonlyViewField('Comment', step.comment || '—')}
            </div>
        `;
    }).join('');
    return `
        <div class="annealing-layout">
            <div class="annealing-left-column">
                <h3>Recipe</h3>
                ${readonlyViewField('Recipe name', data.name || '—')}
                ${readonlyViewTextarea('Description', data.description || '')}
            </div>
            <div class="annealing-right-column">
                <h3>Conditions</h3>
                ${readonlyViewField('Instrument / location', instrument)}
                <div class="annealing-steps-heading"><h3>Process steps</h3></div>
                ${stepsHtml || '<div class="muted">No process steps stored.</div>'}
            </div>
        </div>
    `;
}

function etchingReadonlyView(data) {
    const definition = currentDefinition() || {};
    const scalarFields = (definition.field_specs || []).map(function(spec) {
        const value = data[spec.name];
        return readonlyViewField(
            friendlyFieldLabel(spec.name) +
                (spec.unit ? ' (' + spec.unit + ')' : ''),
            value === undefined ? '—' : value
        );
    }).join('');
    const sections = (definition.subsection_specs || []).map(function(spec) {
        const value = data[spec.name];
        if (value === undefined || value === null) return '';
        return readonlyViewTextarea(
            friendlyFieldLabel(spec.name),
            JSON.stringify(value, null, 2)
        );
    }).join('');
    return '<h3>Etching recipe</h3>' +
        readonlyViewField('Recipe name', data.name || '—') +
        readonlyViewTextarea('Description', data.description || '') +
        '<div class="field-grid">' + scalarFields + '</div>' + sections;
}

function openView(item) {
    if (!libraryCatalogReady) return;
    const data = item.data || {};

    document.getElementById('modalTitle').textContent =
        itemTitle(item);

    document.getElementById('modalSubtitle').textContent =
        currentLabel() + ' · ' + item.entryId;

    const panel = document.getElementById('viewPanel');

    document.getElementById('editorForm').classList.add('hidden');
    panel.classList.remove('hidden');

    const usage = itemUsage(item);

    let metadata = '';
    metadata += viewRow('ID', data.lab_id || '—');
    if (currentType === 'holder') {
        metadata += viewRow('Holder type', 'Physical holder geometry');
    }
    metadata += viewRow(
        'State',
        usage.locked
            ? 'Locked / referenced'
            : (
                item.published
                    ? 'Published / read-only'
                    : 'Unused / editable'
            )
    );
    metadata += viewRow(
        'References',
        usage.count ? String(usage.count) : '0'
    );
    metadata += viewRow(
        'Mainfile',
        item.mainfile || '—'
    );

    let formHtml = '';

    if (
        currentType === 'processing_recipe' &&
        currentSubtype === 'cleaning'
    ) {
        formHtml = cleaningReadonlyView(data);
    } else if (
        currentType === 'processing_recipe' &&
        currentSubtype === 'annealing'
    ) {
        formHtml = annealingReadonlyView(data);
    } else if (
        currentType === 'processing_recipe' &&
        currentSubtype === 'etching'
    ) {
        formHtml = etchingReadonlyView(data);
    } else {
        let summary = '';
        summary += viewRow('Type', currentLabel());
        summary += metadata;

        formHtml =
            '<div class="view-grid">' +
            summary +
            '</div>';
    }

    if (currentType === 'processing_recipe' &&
        ['cleaning', 'annealing'].includes(currentSubtype)) {
        formHtml += additionalRecipeReadonlyView(data);
    }

    const yamlText =
        'data:\n' + archiveToYaml(data, 2);

    panel.innerHTML = `
        <div style="display:flex; justify-content:flex-end; margin-bottom:12px;">
            <button
                type="button"
                id="toggleRawArchive">
                View YAML
            </button>
        </div>

        <div id="formattedArchiveView">
            ${formHtml}

            <h3>Entry information</h3>
            <div class="view-grid">
                ${metadata}
            </div>
        </div>

        <div id="rawArchiveView" class="hidden">
            <h3>YAML archive</h3>
            <div class="view-raw">${escapeHtml(yamlText)}</div>
        </div>
    `;

    const button =
        document.getElementById('toggleRawArchive');

    const formatted =
        document.getElementById('formattedArchiveView');

    const raw =
        document.getElementById('rawArchiveView');

    button.addEventListener('click', function() {
        const showingRaw =
            !raw.classList.contains('hidden');

        raw.classList.toggle('hidden', showingRaw);
        formatted.classList.toggle('hidden', !showingRaw);

        button.textContent =
            showingRaw
                ? 'View YAML'
                : 'Back to form';
    });

    openModal();
}

function fillSizeSelect(id, includeOther) {
    const select = document.getElementById(id);
    select.innerHTML = '';
    SIZE_OPTIONS_MM.forEach(function(size) {
        const option = document.createElement('option');
        option.value = String(size);
        option.textContent = size + ' × ' + size + ' mm';
        select.appendChild(option);
    });
    if (includeOther !== false) {
        const custom = document.createElement('option');
        custom.value = 'other';
        custom.textContent = 'Other…';
        select.appendChild(custom);
    }
}

function setSizeSelect(selectId, wrapId, customId, sizeMm) {
    const select = document.getElementById(selectId);
    const known = SIZE_OPTIONS_MM.some(function(value) { return Math.abs(value - sizeMm) < 1e-9; });
    if (known) {
        select.value = String(sizeMm);
        document.getElementById(wrapId).classList.add('hidden');
    } else {
        select.value = 'other';
        document.getElementById(wrapId).classList.remove('hidden');
        document.getElementById(customId).value = sizeMm ? formatNumber(sizeMm) : '';
    }
}

function selectedSquareSize(selectId, customId) {
    const selected = document.getElementById(selectId).value;
    if (selected !== 'other') return Number(selected);
    const value = Number(document.getElementById(customId).value);
    if (!Number.isFinite(value) || value <= 0) throw new Error('Custom size must be greater than zero.');
    return value;
}

function attachSizeToggle(selectId, wrapId) {
    document.getElementById(selectId).addEventListener('change', function(event) {
        document.getElementById(wrapId).classList.toggle('hidden', event.target.value !== 'other');
        updateGeneratedId();
    });
}

function inferHolderSizeMm(data) {
    const positions = Array.isArray(data.positions)
        ? data.positions : [];

    const sizes = positions.map(function(position) {
        const width = geometryNumber(
            position.slot_geometry?.width
        );

        const length = geometryNumber(
            position.slot_geometry?.length
        );

        if (
            Number.isFinite(width) && width > 0 &&
            Number.isFinite(length) && length > 0 &&
            Math.abs(width - length) < 1e-8
        ) {
            return width * 1000;
        }

        return null;
    }).filter(value => value !== null);

    if (
        sizes.length &&
        sizes.every(value =>
            Math.abs(value - sizes[0]) < 0.0001
        )
    ) {
        return sizes[0];
    }

    // Legacy fallback for old conventional holder IDs.
    const match = String(data.lab_id || '').match(
        /^[HM]\d+_(\d+(?:\.\d+)?)$/
    );

    return match ? Number(match[1]) : null;
}

function parseHolderId(id) {
    const match = String(id || '').match(/^([HM])(\d+)_(\d+(?:\.\d+)?)$/);
    return match ? {material:match[1], number:Number(match[2]), size:Number(match[3])} : null;
}

function parseInsertId(id) {
    const match = String(id || '').match(
        /^([A-Z][A-Z0-9]*?)([1-9]\d*)_(?:(\d+(?:\.\d+)?)(?:x(\d+(?:\.\d+)?))?|R(\d+(?:\.\d+)?)(?:_A(\d+(?:\.\d+)?))?)$/
    );
    return match ? {
        family: match[1],
        number: Number(match[2]),
        size: match[3] ? Number(match[3]) : null
    } : null;
}

function nextSequentialId(prefix, items) {
    let max = 0;
    const pattern = new RegExp('^' + prefix + '_(\\d+)$');
    items.forEach(function(item) {
        const match = String((item.data || {}).lab_id || '').match(pattern);
        if (match) max = Math.max(max, Number(match[1]));
    });
    return prefix + '_' + String(max + 1).padStart(3, '0');
}

function recipeNameIdPart(value) {
    return String(value || '')
        .trim()
        .replace(/\s+/g, '_')
        .replace(/[^A-Za-z0-9_-]/g, '')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '');
}

function nextNamedRecipeId(prefix, recipeName, items) {
    const namePart = recipeNameIdPart(recipeName);

    if (!namePart) {
        return prefix + '_01';
    }

    const base = prefix + '_' + namePart + '_';
    let max = 0;

    (items || []).forEach(function(item) {
        const id = String((item.data || {}).lab_id || '');
        if (!id.startsWith(base)) return;

        const suffix = id.slice(base.length);
        if (/^\d+$/.test(suffix)) {
            max = Math.max(max, Number(suffix));
        }
    });

    return base + String(max + 1).padStart(2, '0');
}

function annealingInstrumentCode(value) {
    const codes = {
        'Tube furnace – MBE lab': 'TF-MBE',
        'Tube furnace – 6th floor': 'TF-6',
        'MBE growth chamber': 'GC',
        'MBE 2nd transfer chamber': 'TC2'
    };
    return codes[String(value || '')] || 'INST';
}

function canOverrideLibraryId() {
    return editorMode !== 'edit' &&
        ['holder', 'insert'].includes(currentType);
}

function validateLibraryId(value) {
    const id = String(value || '').trim();

    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(id)) {
        throw new Error(
            'Enter a valid ID using letters, numbers, underscores, dots or hyphens.'
        );
    }

    return id;
}

function insertFamilyCode(value, custom) {
    if (value !== 'CUSTOM') return value;

    const family = String(custom || '')
        .trim().toUpperCase() || 'OTHER';

    if (!/^[A-Z][A-Z0-9]*$/.test(family)) {
        throw new Error(
            'Family code must start with a letter and contain only letters and numbers.'
        );
    }

    return family;
}

function generatedId() {
    if (
        ['holder', 'insert'].includes(currentType) &&
        editorMode === 'edit' &&
        editorItem?.data?.lab_id
    ) {
        return editorItem.data.lab_id;
    }

    if (
        canOverrideLibraryId() &&
        document.getElementById('overrideIdEnabled')?.checked
    ) {
        return validateLibraryId(
            document.getElementById('overrideIdValue').value
        );
    }

    return automaticGeneratedId();
}

function automaticGeneratedId() {
    if (
        currentType === 'processing_recipe' &&
        currentSubtype === 'cleaning'
    ) {
        return generatedCleaningRecipeId();
    }

    if (
        currentType === 'processing_recipe' &&
        currentSubtype === 'annealing'
    ) {
        return generatedAnnealingRecipeId();
    }

    if (currentType === 'processing_recipe') {
        const prefix = currentDefinition().id_prefix || 'RECIPE';

        if (currentSubtype === 'backside_coating') {
            if (editorMode === 'edit' && editorItem?.data?.lab_id) {
                return editorItem.data.lab_id;
            }

            const selected =
                document.getElementById('backsideMaterial')?.value || '';
            const material = selected === 'Other'
                ? document.getElementById('backsideCustomMaterial')?.value.trim()
                : selected;
            const thickness = Number(
                document.getElementById('backsideThickness')?.value
            );

            if (!material || !Number.isFinite(thickness) ||
                thickness <= 0) {
                return '—';
            }

            const thicknessPart = String(thickness).replace('.', 'p');
            const id = nextNamedRecipeId(
                'backcoat',
                material + '_' + thicknessPart + 'um',
                allProcessingCatalogs[currentSubtype] || []
            );

            const nameInput =
                document.getElementById('backsideRecipeName');
            if (nameInput) nameInput.value = id;

            return id;
        }

        if (currentSubtype === 'etching') {
            if (editorMode === 'edit' && editorItem &&
                (editorItem.data || {}).lab_id) {
                return editorItem.data.lab_id;
            }
            const nameInput = document.getElementById('etchingRecipeName');
            return nextNamedRecipeId(
                prefix,
                nameInput ? nameInput.value : '',
                allProcessingCatalogs[currentSubtype] || []
            );
        }

        if (editorMode === 'edit' && editorItem && (editorItem.data || {}).lab_id) {
            return editorItem.data.lab_id;
        }

        if (currentSubtype === 'cleaning') {
            const nameInput = document.getElementById('chemicalTreatmentName');
            return nextNamedRecipeId(
                prefix,
                nameInput ? nameInput.value : '',
                allProcessingCatalogs[currentSubtype] || []
            );
        }

        if (currentSubtype === 'annealing') {
            const nameInput = document.getElementById('annealingRecipeName');
            const instrumentInput = document.getElementById('annealingInstrument');

            const instrumentCode = annealingInstrumentCode(
                instrumentInput ? instrumentInput.value : ''
            );

            const recipeName = nameInput ? nameInput.value : '';

            return nextNamedRecipeId(
                prefix,
                instrumentCode + (recipeName ? '_' + recipeName : ''),
                allProcessingCatalogs[currentSubtype] || []
            );
        }

        return nextSequentialId(prefix, allProcessingCatalogs[currentSubtype] || []);
    }


    if (currentType === 'holder') {
        const material = document.getElementById('holderMaterial').value;
        const number = Number(document.getElementById('holderNumber').value || 1);
        const size = selectedSquareSize('holderSize', 'holderCustomSize');
        return material + String(number) + '_' + formatNumber(size);
    }

    if (currentType === 'insert') {
        // Existing archive identity is preserved while editing.
        if (editorMode === 'edit' && editorItem?.data?.lab_id) {
            return editorItem.data.lab_id;
        }

        const family = insertFamilyCode(
            document.getElementById('insertFamily').value,
            document.getElementById('insertFamilyCustom').value
        );

        const number = Number(document.getElementById('insertNumber').value);
        if (!Number.isInteger(number) || number < 1 || number > 999) {
            return '—';
        }

        const shape = document.getElementById(
            'insertInnerGeometryType'
        )?.value;
        const extras = document.getElementById(
            'insertInnerGeometryExtras'
        );

        function dimension(field) {
            const raw = extras?.querySelector('.insert-' + field)?.value;
            if (raw == null || String(raw).trim() === '') return NaN;
            const n = Number(raw);
            return Number.isFinite(n) && n > 0 ? n : NaN;
        }

        let geometry = '';

        if (shape === 'RectangleCuboid') {
            const width = dimension('width');
            const length = dimension('length');
            if (Number.isFinite(width) && Number.isFinite(length)) {
                geometry = formatNumber(width) + 'x' + formatNumber(length);
            }
        } else if (shape === 'SquareCuboid') {
            const side = selectedSquareSize(
                'insertInnerSize', 'insertInnerCustom'
            );
            if (Number.isFinite(side) && side > 0) {
                geometry = formatNumber(side) + 'x' + formatNumber(side);
            }
        } else if (shape === 'Cylinder' ||
                   shape === 'CylinderSector') {
            const radius = dimension('radius');
            const angle = dimension('angle');
            if (Number.isFinite(radius)) {
                geometry = 'R' + formatNumber(radius);
                if (shape === 'CylinderSector') {
                    geometry = Number.isFinite(angle) && angle <= 360
                        ? geometry + '_A' + formatNumber(angle)
                        : '';
                }
            }
        } else if (shape === 'keep' && editorItem?.data?.inner_geometry) {
            const old = editorItem.data.inner_geometry;
            const type = String(old.m_def || '').split('.').pop();
            if (type === 'RectangleCuboid' || type === 'SquareCuboid') {
                const width = Number(old.width) * 1000;
                const length = Number(old.length) * 1000;
                if (width > 0 && length > 0) {
                    geometry = formatNumber(width) + 'x' + formatNumber(length);
                }
            } else if (type === 'Cylinder' || type === 'CylinderSector') {
                const radius = Number(old.radius) * 1000;
                if (radius > 0) {
                    geometry = 'R' + formatNumber(radius);
                    if (type === 'CylinderSector') {
                        geometry += '_A' + formatNumber(old.central_angle);
                    }
                }
            }
        }

        return geometry ? family + String(number) + '_' + geometry : '—';
    }
    return '—';
}


function recipeIdNumber(value) {
    const number = Number(value);

    if (!Number.isFinite(number)) {
        return '';
    }

    return String(Number(number.toFixed(6)))
        .replace('.', 'p');
}


function cleaningReagentAbbreviation(name) {
    const value = String(name || '').trim();
    const known = {
        'Acetone': 'Ace',
        'Isopropanol': 'Iso-Prop',
        'n-Buthyl': 'nButh',
        'n-Butanol': 'nButh',
        'DI water': 'DI-H2O',
        'DI-H2O': 'DI-H2O',
        'VE-H2O': 'VE-H2O',
        'VE water': 'VE-H2O',
        'HF': 'HF',
        'NH4F': 'NH4F',
        'Kingswater': 'Kingswater',
        "King's water": 'Kingswater',
        'Nitrogen gun drying': 'N2-Dry',
        'N2 gun drying': 'N2-Dry',
        'N2-Dry': 'N2-Dry',
        'Isobutyl alcohol': 'iBuOH'
    };
    return known[value] || value
        .replace(/[^A-Za-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '');
}


function cleaningDurationId(values) {
    const durations = values
        .map(Number)
        .filter(Number.isFinite);

    if (!durations.length) {
        return '';
    }

    /*
     * If all steps are <= 60 min, keep the compact form:
     *
     * 10, 10, 10 -> 10_10_10min
     */
    if (durations.every(value => value <= 60)) {
        return (
            durations
                .map(recipeIdNumber)
                .join('_') +
            'min'
        );
    }

    /*
     * With mixed minutes/hours, put a unit on every value
     * to keep the ID unambiguous.
     *
     * 10, 90, 30 -> 10min_1p5h_30min
     */
    return durations.map(function(minutes) {
        if (minutes > 60) {
            return (
                recipeIdNumber(minutes / 60) +
                'h'
            );
        }

        return (
            recipeIdNumber(minutes) +
            'min'
        );
    }).join('_');
}


function cleaningTemperatureId(values) {
    const temperatures = values
        .map(Number)
        .filter(function(value) {
            return Number.isFinite(value) &&
                   value > 50;
        });

    if (!temperatures.length) {
        return '';
    }

    return (
        temperatures
            .map(recipeIdNumber)
            .join('_') +
        'C'
    );
}


function generatedCleaningRecipeId() {
    if (editorMode === 'edit' && editorItem &&
        (editorItem.data || {}).lab_id) {
        return editorItem.data.lab_id;
    }

    const rows = Array.from(
        document.querySelectorAll('#cleaningSteps .cleaning-step-row')
    );
    const parts = ['Clean'];

    rows.forEach(function(row) {
        const select = row.querySelector('.cleaning-reagent');
        if (!select) return;

        const reagent = select.value === '__custom__'
            ? (row.querySelector('.cleaning-reagent-custom')?.value || '').trim()
            : select.value;
        const medium = cleaningReagentAbbreviation(reagent);
        if (!medium) return;

        const stepParts = [medium];
        const durationInput = row.querySelector('.cleaning-duration');
        const unitInput = row.querySelector('.cleaning-duration-unit');

        if (durationInput && durationInput.value !== '') {
            const duration = Number(durationInput.value);
            if (Number.isFinite(duration) && duration > 0) {
                const unit = unitInput ? unitInput.value : 'min';
                if (['s', 'min', 'h'].includes(unit)) {
                    stepParts.push(recipeIdNumber(duration) + unit);
                }
            }
        }

        const temperatureInput = row.querySelector('.cleaning-temperature');
        if (temperatureInput && temperatureInput.value !== '') {
            const temperature = Number(temperatureInput.value);
            if (Number.isFinite(temperature) && temperature !== 23) {
                stepParts.push(recipeIdNumber(temperature) + 'C');
            }
        }

        const agitation = row.querySelector('.cleaning-agitation')?.value;
        if (agitation === 'Sonication') {
            stepParts.push('US');
        } else if (agitation === 'HP') {
            stepParts.push('HP');
        }

        const device = row.querySelector('.cleaning-device')?.value;
        if (device && !(device === 'US' && agitation === 'Sonication')) {
            stepParts.push(device);
        }

        parts.push(stepParts.join('_'));
    });

    return parts.join('_');
}


function annealingInstrumentAbbreviation(name) {
    const known = {
        'Tube furnace – MBE lab': 'TF',
        'Tube furnace – 6th floor': 'TF',
        'Oven Chemlab': 'OCL',
        'Rapid Thermal Annealing': 'RTA',
        'MBE growth chamber': 'MBE',
        'MBE 2nd transfer chamber': 'MBE2T'
    };

    return known[String(name || '').trim()] || 'Ann';
}


function annealingTemperatureId(values) {
    const temperatures = values
        .map(Number)
        .filter(Number.isFinite);

    if (!temperatures.length) {
        return '';
    }

    return (
        temperatures
            .map(recipeIdNumber)
            .join('_') +
        'C'
    );
}


function generatedAnnealingRecipeId() {
    const rows = Array.from(
        document.querySelectorAll('#annealingSteps .annealing-step-row')
    ).filter(row =>
        row.querySelector('.annealing-step-type')?.value === 'Holding'
    );

    const parts = ['Ann'];

    rows.forEach(function(row) {
        const temperature = row.querySelector(
            '.annealing-ending-temperature'
        )?.value.trim() || '';

        const duration = row.querySelector(
            '.annealing-duration'
        )?.value.trim() || '';

        if (temperature && Number.isFinite(Number(temperature))) {
            parts.push(recipeIdNumber(Number(temperature)) + 'C');
        }

        if (duration && Number.isFinite(Number(duration)) &&
            Number(duration) > 0) {
            parts.push(recipeIdNumber(Number(duration)) + 'min');
        }

        const stepAtmosphere = row.querySelector(
            '.annealing-step-atmosphere'
        )?.value || '';

        const globalAtmosphere = document.getElementById(
            'annealingAtmosphere'
        )?.value || '';

        const selected = stepAtmosphere || globalAtmosphere;
        const customInput = stepAtmosphere
            ? row.querySelector('.annealing-step-atmosphere-custom')
            : document.getElementById('annealingAtmosphereCustom');

        const atmosphere = selected === '__custom__'
            ? (customInput?.value.trim() || '')
            : selected === 'Vacuum' ? 'Vac' : selected;

        const gasId = atmosphere.replace(/[^A-Za-z0-9]+/g, '');
        if (gasId) parts.push(gasId);
    });

    return parts.join('_');
}

function updateGeneratedId() {
    const display = document.getElementById('generatedIdValue');

    const manual = canOverrideLibraryId() &&
        document.getElementById('overrideIdEnabled')?.checked;

    document.getElementById('generatedIdLabel').textContent =
        manual ? 'Final ID' : 'Generated ID';

    const suggestion = document.getElementById('overrideIdSuggestion');

    if (manual) {
        try {
            suggestion.textContent =
                'Suggested ID: ' + automaticGeneratedId();
        } catch (error) {
            suggestion.textContent = '';
        }
    }

    try {
        const id = generatedId();
        display.textContent = id;

        if (currentType === 'processing_recipe' &&
            currentSubtype === 'cleaning' &&
            editorMode !== 'edit' &&
            id.startsWith('Clean_')) {

            const input = document.getElementById('chemicalTreatmentName');

            if (input) {
                const previous = input.dataset.cleaningAutoName || '';

                if (!input.value.trim() ||
                    (previous && input.value === previous)) {
                    input.value = id;
                    input.dataset.cleaningAutoName = id;
                }
            }
        }
        if (currentType === 'processing_recipe' &&
            currentSubtype === 'annealing' &&
            editorMode !== 'edit' &&
            id.startsWith('Ann_')) {

            const input = document.getElementById('annealingRecipeName');

            if (input) {
                const previous = input.dataset.annealingAutoName || '';

                if (!input.value.trim() ||
                    (previous && input.value === previous)) {
                    input.value = id;
                    input.dataset.annealingAutoName = id;
                }
            }
        }
    } catch (_) {
        display.textContent = '—';
    }
}

function clearHolderPositions() {
    document.getElementById('holderPositions').innerHTML = '';
    renderHolderPreview();
}

function holderNominalSizeMm() {
    try {
        const value = selectedSquareSize(
            'holderSize',
            'holderCustomSize'
        );
        return Number.isFinite(value) ? value : 10;
    } catch (_) {
        return 10;
    }
}


function holderPositionSizeMm(position) {
    const geometry =
        position && position.slot_geometry
            ? position.slot_geometry
            : {};

    const width = Number(geometry.width);

    if (Number.isFinite(width) && width > 0) {
        return width * 1000;
    }

    return holderNominalSizeMm();
}


function holderPreviewEscape(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}


function installHolderGeometryUi() {
    const header =
        document.querySelector(
            '.holder-position-header'
        );

    if (header) {
        header.innerHTML =
            '<div>Name</div>' +
            '<div>Size (mm)</div>' +
            '<div>Rho (mm)</div>' +
            '<div>Theta (°)</div>' +
            '<div></div>';

        header.style.gridTemplateColumns =
            '1fr 0.85fr 0.85fr 0.85fr auto';
    }

    const sizeLabel =
        document.querySelector(
            'label[for="holderSize"]'
        );

    if (sizeLabel) {
        sizeLabel.textContent =
            'Slot size';
    }

    const customSizeLabel =
        document.querySelector(
            'label[for="holderCustomSize"]'
        );

    if (customSizeLabel) {
        customSizeLabel.textContent =
            'Custom size (mm)';
    }

    ensureHolderPreview();

    ['holderSize', 'holderCustomSize']
        .forEach(function(id) {
            const element =
                document.getElementById(id);

            if (
                !element ||
                element.dataset.holderPreviewHook === '1'
            ) {
                return;
            }

            element.dataset.holderPreviewHook =
                '1';

            function changed() {
                syncHolderPositionSizes();
                renderHolderPreview();
            }

            element.addEventListener(
                'change',
                changed
            );

            element.addEventListener(
                'input',
                changed
            );
        });
}


function ensureHolderPreview() {
    let wrap =
        document.getElementById(
            'holderGeometryPreview'
        );

    if (wrap) {
        return wrap;
    }

    const positions =
        document.getElementById(
            'holderPositions'
        );

    if (!positions) {
        return null;
    }

    wrap =
        document.createElement('div');

    wrap.id =
        'holderGeometryPreview';

    wrap.style.marginTop =
        '18px';

    wrap.style.marginBottom =
        '18px';

    wrap.innerHTML =
        '<h3 style="margin-bottom:8px;">Holder preview</h3>' +
        '<p class="small" style="margin-top:0;">' +
        'Live view from Size, Rho and Theta.' +
        '</p>' +
        '<div id="holderGeometryPreviewCanvas"></div>';

    positions.insertAdjacentElement(
        'afterend',
        wrap
    );

    return wrap;
}


function syncHolderPositionSizes() {
    const size =
        holderNominalSizeMm();

    document
        .querySelectorAll(
            '.holder-position-row .position-size'
        )
        .forEach(function(input) {
            input.value =
                String(size);
        });
}


function renderHolderPreview() {
    const wrap =
        ensureHolderPreview();

    if (!wrap) {
        return;
    }

    const canvas =
        document.getElementById(
            'holderGeometryPreviewCanvas'
        );

    if (!canvas) {
        return;
    }

    const rows =
        Array.from(
            document.querySelectorAll(
                '.holder-position-row'
            )
        );

    /*
     * Standard PDI MBE holder:
     * 3 inch diameter = 76.2 mm.
     */
    const holderRadius =
        38.1;

    const positions = [];

    rows.forEach(function(row) {
        const nameInput =
            row.querySelector(
                '.position-name'
            );

        const sizeInput =
            row.querySelector(
                '.position-size'
            );

        const rhoInput =
            row.querySelector(
                '.position-rho'
            );

        const thetaInput =
            row.querySelector(
                '.position-theta'
            );

        const name =
            nameInput
                ? nameInput.value.trim()
                : '';

        const size =
            sizeInput
                ? Number(sizeInput.value)
                : NaN;

        const rho =
            rhoInput
                ? Number(rhoInput.value)
                : NaN;

        const theta =
            thetaInput
                ? Number(thetaInput.value)
                : NaN;

        if (
            !Number.isFinite(size) ||
            !Number.isFinite(rho) ||
            !Number.isFinite(theta)
        ) {
            return;
        }

        const rad =
            theta *
            Math.PI /
            180;

        positions.push({
            name:
                name ||
                '?',

            size:
                size,

            rho:
                rho,

            theta:
                theta,

            x:
                rho *
                Math.cos(rad),

            y:
                -rho *
                Math.sin(rad)
        });
    });

    let extent =
        43;

    positions.forEach(
        function(position) {
            extent =
                Math.max(
                    extent,
                    Math.abs(position.x) +
                        position.size /
                        2 +
                        5,
                    Math.abs(position.y) +
                        position.size /
                        2 +
                        5
                );
        }
    );

    const viewSize =
        extent * 2;

    let svg =
        '<svg ' +
        'viewBox="' +
        (-extent) + ' ' +
        (-extent) + ' ' +
        viewSize + ' ' +
        viewSize + '" ' +
        'style="' +
        'width:100%;' +
        'max-width:420px;' +
        'aspect-ratio:1;' +
        'display:block;' +
        'margin:0 auto;' +
        'border:1px solid rgba(128,128,128,.35);' +
        'border-radius:8px;' +
        'background:transparent;' +
        '">';

    svg +=
        '<circle ' +
        'cx="0" cy="0" ' +
        'r="' + holderRadius + '" ' +
        'fill="none" ' +
        'stroke="currentColor" ' +
        'stroke-width="0.7" ' +
        'opacity="0.65" />';

    svg +=
        '<line ' +
        'x1="' + (-holderRadius) + '" ' +
        'y1="0" ' +
        'x2="' + holderRadius + '" ' +
        'y2="0" ' +
        'stroke="currentColor" ' +
        'stroke-width="0.25" ' +
        'opacity="0.25" />';

    svg +=
        '<line ' +
        'x1="0" ' +
        'y1="' + (-holderRadius) + '" ' +
        'x2="0" ' +
        'y2="' + holderRadius + '" ' +
        'stroke="currentColor" ' +
        'stroke-width="0.25" ' +
        'opacity="0.25" />';

    positions.forEach(
        function(position) {
            /*
             * SVG y points downwards.
             * Positive mathematical y therefore
             * becomes negative SVG y.
             */
            const x =
                position.x;

            const y =
                -position.y;

            const half =
                position.size /
                2;

            svg +=
                '<rect ' +
                'x="' + (x - half) + '" ' +
                'y="' + (y - half) + '" ' +
                'width="' + position.size + '" ' +
                'height="' + position.size + '" ' +
                'rx="0.7" ' +
                'fill="none" ' +
                'stroke="currentColor" ' +
                'stroke-width="0.8" />';

            svg +=
                '<text ' +
                'x="' + x + '" ' +
                'y="' + (y + 1.7) + '" ' +
                'text-anchor="middle" ' +
                'font-size="4.5" ' +
                'font-family="sans-serif" ' +
                'fill="currentColor">' +
                holderPreviewEscape(
                    position.name
                ) +
                '</text>';
        }
    );

    svg +=
        '<text ' +
        'x="0" ' +
        'y="' + (holderRadius + 4.5) + '" ' +
        'text-anchor="middle" ' +
        'font-size="3.6" ' +
        'font-family="sans-serif" ' +
        'fill="currentColor" ' +
        'opacity="0.65">' +
        '3-inch holder · 76.2 mm' +
        '</text>';

    svg +=
        '</svg>';

    canvas.innerHTML =
        svg;
}


function addHolderPosition(position) {
    position =
        position || {};

    const row =
        document.createElement(
            'div'
        );

    row.className =
        'holder-position-row';

    row.style.gridTemplateColumns =
        '1fr 0.85fr 0.85fr 0.85fr auto';

    function input(
        className,
        value,
        type,
        step
    ) {
        const element =
            document.createElement(
                'input'
            );

        element.className =
            className;

        element.type =
            type || 'number';

        if (step) {
            element.step =
                step;
        }

        element.value =
            value === undefined ||
            value === null
                ? ''
                : String(value);

        element.addEventListener(
            'input',
            renderHolderPreview
        );

        element.addEventListener(
            'change',
            renderHolderPreview
        );

        return element;
    }

    const nameInput =
        input(
            'position-name',
            position.name || '',
            'text'
        );

    const sizeInput =
        input(
            'position-size',
            holderPositionSizeMm(
                position
            ),
            'number',
            '0.1'
        );

    /*
     * Size is selected once for the holder
     * and shown per position for clarity.
     */
    sizeInput.readOnly =
        true;

    sizeInput.title =
        'Slot size is set by the holder Size field above.';

    const rhoInput =
        input(
            'position-rho',
            (function() {
                const x = geometryNumber(position.x_position) || 0;
                const y = geometryNumber(position.y_position) || 0;
                return formatNumber(Math.hypot(x, y) * 1000);
            })(),
            'number',
            '0.1'
        );

    rhoInput.min =
        '0';

    const thetaInput =
        input(
            'position-theta',
            (function() {
                const x = geometryNumber(position.x_position) || 0;
                const y = geometryNumber(position.y_position) || 0;
                return formatNumber((Math.atan2(-y, x) * 180 / Math.PI + 360) % 360);
            })(),
            'number',
            '0.1'
        );

    row.append(
        nameInput,
        sizeInput,
        rhoInput,
        thetaInput
    );

    const remove =
        document.createElement(
            'button'
        );

    remove.type =
        'button';

    remove.className =
        'remove-position';

    remove.textContent =
        '×';

    remove.title =
        'Remove position';

    remove.addEventListener(
        'click',
        function() {
            row.remove();
            renderHolderPreview();
        }
    );

    row.appendChild(
        remove
    );

    document
        .getElementById(
            'holderPositions'
        )
        .appendChild(
            row
        );

    installHolderGeometryUi();
    renderHolderPreview();
}


if (
    document.readyState ===
    'loading'
) {
    document.addEventListener(
        'DOMContentLoaded',
        function() {
            installHolderGeometryUi();
            renderHolderPreview();
        }
    );
} else {
    installHolderGeometryUi();
    renderHolderPreview();
}

function fieldValuesFromCatalog(field) {
    const values = [];
    (allProcessingCatalogs[currentSubtype] || []).forEach(function(item) {
        const value = (item.data || {})[field];
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
            if (!values.some(function(existing) { return String(existing) === String(value); })) {
                values.push(value);
            }
        }
    });
    return values;
}

function dynamicScalarFields() {
    const definition = currentDefinition() || {};
    if (Array.isArray(definition.fields)) {
        return definition.fields;
    }
    return [];
}

function friendlyFieldLabel(field) {
    const labels = {
        temperature: 'Temperature',
        duration: 'Duration',
        chemical_formula: 'Chemical formula',
        material: 'Material'
    };
    return labels[field] || field.replaceAll('_', ' ').replace(/\b\w/g, function(c) { return c.toUpperCase(); });
}


function cleaningReagentName(step) {
    const reagent = step && step.cleaning_reagents;
    // NOMAD 1.0.6 CleaningStep.cleaning_reagents: repeats=false.
    if (!reagent || typeof reagent !== 'object' || Array.isArray(reagent)) {
        return '';
    }
    return reagent.name || '';
}

const CLEANING_INSTRUMENTS = {
    HP: 'Hot Plate',
    US: 'Ultrasonic Bath'
};

function cleaningInstrumentCode(name) {
    return Object.keys(CLEANING_INSTRUMENTS).find(function(code) {
        return name === code || name === CLEANING_INSTRUMENTS[code];
    }) || '';
}

function cleaningReferenceFromRow(row) {
    const fields = [
        ['name', '.cleaning-ref-name'],
        ['lab_id', '.cleaning-ref-lab-id'],
        ['reference', '.cleaning-ref-reference']
    ];
    const result = {};
    fields.forEach(function([name, selector]) {
        const input = row.querySelector(selector);
        if (!input) throw new Error('Cleaning reference field missing: ' + name);
        const value = input.value.trim();
        if (value) result[name] = value;
    });
    return Object.keys(result).length ? result : null;
}

function clearCleaningReferenceFields(row) {
    row.querySelectorAll(
        '.cleaning-ref-name, .cleaning-ref-lab-id, .cleaning-ref-reference'
    ).forEach(function(input) {
        input.value = '';
    });
}

function cleaningStartParts(value) {
    const date = value ? new Date(value) : null;
    const pad = n => String(n).padStart(2, '0');
    if (!date || !Number.isFinite(date.getTime())) {
        return {date: '', hour: '00', minute: '00'};
    }
    return {
        date: [date.getFullYear(), pad(date.getMonth() + 1),
            pad(date.getDate())].join('-'),
        hour: pad(date.getHours()),
        minute: pad(date.getMinutes())
    };
}

function updateCleaningStartTime(row) {
    const date = row.querySelector('.cleaning-start-date').value;
    const hour = row.querySelector('.cleaning-start-hour').value;
    const minute = row.querySelector('.cleaning-start-minute').value;
    const hidden = row.querySelector('.cleaning-start-time');

    if (!date) {
        hidden.value = '';
        return;
    }

    const original = row.__recipeSourceStep?.start_time || '';
    const previous = cleaningStartParts(original);

    if (date === previous.date &&
        hour === previous.hour && minute === previous.minute) {
        hidden.value = original;
        return;
    }

    const value = new Date(`${date}T${hour}:${minute}:00`);
    if (!Number.isFinite(value.getTime()) ||
        cleaningStartParts(value.toISOString()).date !== date ||
        cleaningStartParts(value.toISOString()).hour !== hour ||
        cleaningStartParts(value.toISOString()).minute !== minute) {
        hidden.value = '';
        throw new Error('Invalid local start date/time.');
    }
    hidden.value = value.toISOString();
}

function cleaningStepHtml(step, index) {
    step = step || {};
    // An original CleaningStep can store the medium in `name` without a
    // CompositeSystemReference. Never create a fictitious reference.
    const reagent = String(step.name || cleaningReagentName(step) || '');
    const seconds = step.duration == null ? null : Number(step.duration);
    const durationUnit = seconds === null ? 'min' :
        seconds >= 3600 && seconds % 3600 === 0 ? 'h' :
        seconds >= 60 && seconds % 60 === 0 ? 'min' : 's';
    const durationValue = seconds === null ? '' :
        seconds / ({s: 1, min: 60, h: 3600}[durationUnit]);
    const blankStep = Object.keys(step).length === 0;
    const temperature = step.temperature != null ? step.temperature :
        (blankStep ? 23 : '');
    const comment = step.comment || '';
    const ref = step.cleaning_reagents &&
        typeof step.cleaning_reagents === 'object' &&
        !Array.isArray(step.cleaning_reagents)
            ? step.cleaning_reagents : {};

    const method =
        document.getElementById('chemicalTreatmentType')?.value ||
        'Solvent cleaning';
    const agitationValue = step.agitation ||
        (blankStep && method === 'Solvent cleaning' ? 'Sonication' : '');

    const common = ['DI-H2O', 'VE-H2O', 'N2 gun drying'];

    const reagents = method === 'Acid treatment'
        ? ['HF', 'Kingswater', 'NH4F', ...common]
        : ['Acetone', 'Isopropanol', 'n-Buthyl', ...common];

    const customReagent = Boolean(reagent) && !reagents.includes(reagent);

    const mediumOptions = reagents.map(function(name) {
        return `<option value="${escapeHtml(name)}" ${reagent === name ? 'selected' : ''}>${escapeHtml(name)}</option>`;
    }).join('');

    return `
        <div class="cleaning-step-row">
            <div class="cleaning-step-header">
                <strong>Step ${index + 1}</strong>
                <button type="button" class="cleaning-remove-step">Remove step</button>
            </div>

            <div class="cleaning-step-primary">
                <div>
                    <label>Reagent / medium *</label>
                    <select class="cleaning-reagent" required>
                        <option value="">Select...</option>
                        ${mediumOptions}
                        <option value="__custom__" ${customReagent ? 'selected' : ''}>Custom...</option>
                    </select>

                    <input
                        class="cleaning-reagent-custom ${customReagent ? '' : 'hidden'}"
                        type="text"
                        placeholder="Custom reagent"
                        value="${customReagent ? escapeHtml(reagent) : ''}">
                </div>

                <div>
                    <label>Duration *</label>
                    <input
                        class="cleaning-duration"
                        type="number"
                        required
                        step="0.1"
                        min="0"
                        value="${durationValue}">
                    <select class="cleaning-duration-unit">
                        <option value="s" ${durationUnit === 's' ? 'selected' : ''}>s</option>
                        <option value="min" ${durationUnit === 'min' ? 'selected' : ''}>min</option>
                        <option value="h" ${durationUnit === 'h' ? 'selected' : ''}>h</option>
                    </select>
                </div>

                <div>
                    <label>Temperature (°C)</label>
                    <input
                        class="cleaning-temperature"
                        type="number"
                        step="any"
                        value="${temperature}">
                </div>
            </div>

            <div class="cleaning-step-secondary">

                                <div>
                    <label>Agitation / equipment</label>
                    <select class="cleaning-agitation">
                        <option value="">None</option>
                        <option value="Sonication" ${agitationValue === 'Sonication' ? 'selected' : ''}>Ultrasonic bath (US)</option>
                        <option value="HP">Hot plate (HP)</option>
                        ${step.agitation === 'Magnetic Stirring'
                            ? '<option value="Magnetic Stirring" selected>Magnetic Stirring (existing)</option>'
                            : ''}
                    </select>
                </div>


                <div hidden class="cleaning-reagent-metadata">
                    <input class="cleaning-ref-name"
                        value="${escapeHtml(ref.name || '')}">
                    <input class="cleaning-ref-lab-id"
                        value="${escapeHtml(ref.lab_id || '')}">
                    <input class="cleaning-ref-reference"
                        value="${escapeHtml(ref.reference || '')}">
                </div>
                <input type="hidden" class="cleaning-start-time" value="">
                <div>
                    <label>Comment</label>
                    <input
                        class="cleaning-comment"
                        type="text"
                        value="${escapeHtml(comment)}">
                </div>
            </div>
        </div>
    `;
}

function restoreProcessingTemplateBlock() {
    const block = document.getElementById('processingTemplateBlock');
    const fields = document.getElementById('processingFields');
    const dynamic = document.getElementById('processingDynamicFields');

    if (block && fields && dynamic && block.parentElement !== fields) {
        fields.insertBefore(block, dynamic);
    }
}

function restoreTargetUploadFields() {
    const target = document.getElementById('targetUploadFields');
    const actions = document.querySelector('.modal-actions');
    if (target && actions && target.parentElement !== actions.parentElement) {
        actions.parentElement.insertBefore(target, actions);
    }
}

function renderCleaningFields(seedData) {
    restoreProcessingTemplateBlock();

    const container = document.getElementById('processingDynamicFields');

    if (container.dataset.cleaningIdHook !== '1') {
        container.dataset.cleaningIdHook = '1';

        container.addEventListener(
            'input',
            updateGeneratedId
        );

        container.addEventListener(
            'change',
            updateGeneratedId
        );

        const cleaningIdObserver =
            new MutationObserver(
                function() {
                    updateGeneratedId();
                }
            );

        cleaningIdObserver.observe(
            container,
            {
                childList: true,
                subtree: true
            }
        );
    }

    const method = String((seedData || {}).method || '');

    const storedInstruments = Array.isArray((seedData || {}).instruments)
        ? seedData.instruments : [];
    container.classList.add('cleaning-editor');

    container.innerHTML = `
        <div class="cleaning-left-column">
            <div>
                <label for="chemicalTreatmentType">Treatment type</label>
                <select id="chemicalTreatmentType">
                    <option value="Solvent cleaning" ${method === 'Solvent cleaning' || !method ? 'selected' : ''}>Solvent cleaning</option>
                    <option value="Acid treatment" ${method === 'Acid treatment' ? 'selected' : ''}>Acid / HF treatment</option>
                    ${method && !['Solvent cleaning', 'Acid treatment'].includes(method)
                        ? `<option value="${escapeHtml(method)}" selected>Existing: ${escapeHtml(method)}</option>`
                        : ''}
                </select>
            </div>

            <div>
                <label for="chemicalTreatmentName">Recipe name</label>
                <input
                    id="chemicalTreatmentName"
                    type="text"
                    required
                    placeholder="e.g. Iso-Ace-Prop_10_US"
                    value="${escapeHtml(
                        (seedData || {}).name &&
                        (seedData || {}).name !== (seedData || {}).lab_id
                            ? (seedData || {}).name
                            : ''
                    )}">
            </div>

            <div>
                <label for="chemicalTreatmentDescription">Description</label>
                <input
                    id="chemicalTreatmentDescription"
                    type="text"
                    value="${escapeHtml((seedData || {}).description || '')}">
            </div>
        </div>

        <div class="cleaning-right-column">
            <div class="cleaning-steps-heading">
                <h3>Cleaning steps</h3>
            </div>

            <textarea id="cleaningInstrumentReferences" hidden>${escapeHtml(
                JSON.stringify(storedInstruments)
            )}</textarea>
            <div id="cleaningSteps"></div>
            <button type="button" id="addCleaningStep">+ Add step</button>
        </div>
    `;

    const cleaningLeft = container.querySelector('.cleaning-left-column');

    const templateBlock = document.getElementById('processingTemplateBlock');
    if (cleaningLeft && templateBlock) {
        cleaningLeft.insertBefore(templateBlock, cleaningLeft.firstChild);
    }

    const targetUpload = document.getElementById('targetUploadFields');
    if (cleaningLeft && targetUpload) {
        cleaningLeft.appendChild(targetUpload);
    }

    const recipeNameInput = document.getElementById('chemicalTreatmentName');
    if (recipeNameInput) {
        recipeNameInput.addEventListener('input', function() {
            delete recipeNameInput.dataset.cleaningAutoName;
            updateGeneratedId();
        });
    }
    updateGeneratedId();

    const steps = Array.isArray(seedData.steps) && seedData.steps.length
        ? seedData.steps
        : [{}];

    const stepContainer = document.getElementById('cleaningSteps');

    function syncCleaningStepsFromDom() {
        const rows = Array.from(stepContainer.querySelectorAll('.cleaning-step-row'));

        rows.forEach(function(row, index) {
            const reagentSelect = row.querySelector('.cleaning-reagent');
            const reagentCustom = row.querySelector('.cleaning-reagent-custom');

            const reagent = reagentSelect.value === '__custom__'
                ? reagentCustom.value.trim()
                : reagentSelect.value;

            const durationRaw = row.querySelector('.cleaning-duration').value.trim();
            const temperatureRaw = row.querySelector('.cleaning-temperature').value.trim();
            const comment = row.querySelector('.cleaning-comment').value.trim();

            // Editing the visible controls must not erase other existing
            // NOMAD-defined step quantities or nested reagent properties.
            const step = JSON.parse(JSON.stringify(
                row.__recipeSourceStep || steps[index] || {}
            ));

            if (reagent) {
                // Reagent is free text in the original step's `name`.
                // Only existing, unchanged NOMAD references may survive.
                const previousReagent =
                    cleaningReagentName(step) || String(step.name || '');
                const currentRef = step.cleaning_reagents;
                if (previousReagent !== reagent || !currentRef ||
                    typeof currentRef !== 'object' || Array.isArray(currentRef) ||
                    typeof currentRef.reference !== 'string' ||
                    !currentRef.reference.trim()) {
                    delete step.cleaning_reagents;
                }
                step.name = reagent;
            }

            const reagentReference = cleaningReferenceFromRow(row);
            if (reagentReference) step.cleaning_reagents = reagentReference;
            else delete step.cleaning_reagents;

            if (durationRaw !== '') {
                const unit = row.querySelector('.cleaning-duration-unit').value;
                step.duration = Number(durationRaw) * ({s: 1, min: 60, h: 3600}[unit]);
            }

            if (temperatureRaw !== '') {
                step.temperature = Number(temperatureRaw);
            } else {
                delete step.temperature;
            }

            const startTime = row.querySelector('.cleaning-start-time').value.trim();
            if (startTime) step.start_time = startTime;
            else delete step.start_time;

            const agitation = row.querySelector(".cleaning-agitation").value;
            if (agitation === 'Sonication' ||
                agitation === 'Magnetic Stirring') step.agitation = agitation;
            else delete step.agitation;
            if (comment) step.comment = comment;
            else delete step.comment;

            steps[index] = step;
        });
    }

    function redraw() {
        stepContainer.innerHTML = steps.map(cleaningStepHtml).join('');
        Array.from(stepContainer.querySelectorAll('.cleaning-step-row'))
            .forEach(function(row, index) {
                row.__recipeSourceStep = JSON.parse(JSON.stringify(
                    steps[index] || {}
                ));
            });

        stepContainer.querySelectorAll('.cleaning-start-picker').forEach(function(picker) {
            const row = picker.closest('.cleaning-step-row');
            const date = picker.querySelector('.cleaning-start-date');

            date.addEventListener('keydown', function(event) {
                if (/^[a-zA-Z0-9]$/.test(event.key) ||
                    ['Backspace', 'Delete'].includes(event.key)) {
                    event.preventDefault();
                }
            });
            date.addEventListener('paste', event => event.preventDefault());
            date.addEventListener('drop', event => event.preventDefault());

            picker.querySelectorAll(
                '.cleaning-start-date, .cleaning-start-hour, .cleaning-start-minute'
            ).forEach(input => input.addEventListener('change', function() {
                updateCleaningStartTime(row);
            }));

            picker.querySelector('.cleaning-clear-start').addEventListener(
                'click', function() {
                    date.value = '';
                    updateCleaningStartTime(row);
                }
            );
        });

        stepContainer.querySelectorAll('.cleaning-reagent').forEach(function(select) {
            select.addEventListener('change', function() {
                const custom =
                    select.parentElement.querySelector('.cleaning-reagent-custom');
                custom.classList.toggle('hidden', select.value !== '__custom__');
                clearCleaningReferenceFields(
                    select.closest('.cleaning-step-row')
                );
                const row = select.closest('.cleaning-step-row');
                const temp = row.querySelector('.cleaning-temperature');
                const agitation = row.querySelector('.cleaning-agitation');
                if (select.value === 'N2 gun drying') {
                    temp.value = '';
                    agitation.value = '';
                } else if (select.value && select.value !== '__custom__'
                    && temp.value === '') {
                    temp.value = '23';
                }
            });
        });

        stepContainer.querySelectorAll('.cleaning-reagent-custom').forEach(function(input) {
            input.addEventListener('input', function() {
                clearCleaningReferenceFields(
                    input.closest('.cleaning-step-row')
                );
            });
        });

        stepContainer.querySelectorAll('.cleaning-remove-step').forEach(function(button, index) {
            button.disabled = steps.length === 1;

            button.addEventListener('click', function() {
                syncCleaningStepsFromDom();
                steps.splice(index, 1);
                redraw();
            });
        });
    }

    document.getElementById('chemicalTreatmentType').addEventListener('change', function() {
        syncCleaningStepsFromDom();

        const method = this.value;
        const shared = ['DI-H2O', 'VE-H2O', 'N2 gun drying'];
        const solvent = ['Acetone', 'Isopropanol', 'n-Butanol'];
        const acid = ['HF', 'Kingswater', 'NH4F'];
        const allowed = method === 'Acid treatment'
            ? [...acid, ...shared]
            : [...solvent, ...shared];
        const restricted = new Set([...solvent, ...acid]);

        steps.forEach(function(step) {
            const medium = String(
                cleaningReagentName(step) || step.name || ''
            );

            if (restricted.has(medium) && !allowed.includes(medium)) {
                step.name = '';
                delete step.cleaning_reagents;
            }
        });

        redraw();
        updateGeneratedId();
    });

    document.getElementById('addCleaningStep').addEventListener('click', function() {
        syncCleaningStepsFromDom();
        steps.push({});
        redraw();
    });

    redraw();
    updateGeneratedId();
}


function annealingInstrumentName(seedData) {
    const instruments = (seedData || {}).instruments;
    if (Array.isArray(instruments) && instruments.length && instruments[0].name) {
        return String(instruments[0].name);
    }
    if ((seedData || {}).location) return String(seedData.location);
    return 'Tube furnace – MBE lab';
}


// GUI-only text formatting; no NOMAD parser or normalizer.
function annealingAtmosphereNote(select, custom, flowInput, strict, label) {
    const selected = select.value;
    const atmosphere = selected === '__custom__'
        ? custom.value.trim() : selected;
    const flowRaw = flowInput.value.trim();

    if (strict && selected === '__custom__' && !atmosphere) {
        throw new Error(label + ': enter the custom atmosphere.');
    }
    if (flowRaw && (!Number.isFinite(Number(flowRaw)) ||
        Number(flowRaw) < 0)) {
        if (strict) throw new Error(label + ': invalid gas flow.');
        return '';
    }

    const parts = [];
    if (atmosphere) parts.push('Atmosphere: ' + atmosphere);
    if (flowRaw) parts.push('Gas flow: ' + flowRaw + ' sccm');
    return parts.join('; ');
}

function appendAnnealingNote(existing, note) {
    const text = String(existing || '').trim();
    if (!note || text === note || text.endsWith('\n' + note)) {
        return text;
    }
    return text ? text + '\n' + note : note;
}

function annealingStepHtml(step, index) {
    step = step || {};
    const names = ['Heating', 'Holding', 'Cooling'];
    const phase = step.name || (index === 0 ? 'Heating' : 'Holding');
    const start = step.starting_temperature ?? '';
    const end = step.ending_temperature ?? '';
    const minutes = step.duration == null ? '' : Number(step.duration) / 60;
    const rate = start !== '' && end !== '' && Number(minutes) > 0
        ? Math.abs(Number(end) - Number(start)) / Number(minutes) : '';

    return `
      <div class="annealing-step-row">
        <div class="annealing-step-header">
          <strong>Step ${index + 1}</strong>
          <button type="button" class="annealing-remove-step">Remove step</button>
        </div>
        <div class="annealing-step-primary">
          <div>
            <label>Step type</label>
            <select class="annealing-step-type">
              ${names.map(name => `<option value="${name}"
                ${phase === name ? 'selected' : ''}>${name}</option>`).join('')}
              ${!names.includes(phase)
                ? `<option value="${escapeHtml(phase)}" selected>${escapeHtml(phase)} (existing)</option>`
                : ''}
            </select>
          </div>
          <div class="annealing-start-wrapper">
            <label>Starting temperature (°C) *</label>
            <input class="annealing-starting-temperature"
              type="number" step="any"
              value="${escapeHtml(String(start))}">
          </div>
          <div>
            <label class="annealing-end-label">Ending temperature (°C) *</label>
            <input class="annealing-ending-temperature"
              type="number" step="any"
              value="${escapeHtml(String(end))}">
          </div>
          <div class="annealing-mode-wrapper">
            <label>Specify by</label>
            <select class="annealing-specification">
              <option value="duration">Duration</option>
              <option value="rate">Ramp rate</option>
            </select>
          </div>
          <div class="annealing-rate-wrapper">
            <label>Ramp rate (°C/min) *</label>
            <input class="annealing-rate" type="number"
              min="0.000001" step="any"
              value="${escapeHtml(String(rate))}">
          </div>
          <div>
            <label class="annealing-duration-label">Duration (min) *</label>
            <input class="annealing-duration" type="number"
              min="0.000001" step="any"
              value="${escapeHtml(String(minutes))}">
          </div>
        </div>
        <div class="annealing-step-secondary">
                <div class="annealing-step-gas" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;">
                    <div>
                        <label>Atmosphere override</label>
                        <select class="annealing-step-atmosphere">
                            <option value="">Use recipe atmosphere</option>
                            <option value="O2">O₂</option>
                            <option value="Air">Air</option>
                            <option value="Ar">Ar</option>
                            <option value="N2">N₂</option>
                            <option value="Vacuum">Vacuum</option>
                            <option value="__custom__">Custom</option>
                        </select>
                    </div>
                    <div>
                        <label>Custom atmosphere</label>
                        <input class="annealing-step-atmosphere-custom"
                            type="text" placeholder="Only for Custom">
                    </div>
                    <div>
                        <label>Step gas flow (sccm)</label>
                        <input class="annealing-step-gas-flow"
                            type="number" step="any" min="0"
                            placeholder="Optional">
                    </div>
                </div>

          <div>
            <label>Comment</label>
            <textarea class="annealing-comment" rows="2">${escapeHtml(step.comment || '')}</textarea>
          </div>
        </div>
      </div>`;
}

function updateAnnealingRow(row) {
    const holding = row.querySelector('.annealing-step-type').value === 'Holding';
    const mode = row.querySelector('.annealing-specification');
    if (holding) mode.value = 'duration';

    const rateMode = !holding && mode.value === 'rate';
    const start = row.querySelector('.annealing-starting-temperature');
    const end = row.querySelector('.annealing-ending-temperature');
    const rate = row.querySelector('.annealing-rate');
    const duration = row.querySelector('.annealing-duration');

    row.querySelector('.annealing-start-wrapper').style.display =
        holding ? 'none' : '';
    row.querySelector('.annealing-mode-wrapper').style.display =
        holding ? 'none' : '';
    row.querySelector('.annealing-rate-wrapper').style.display =
        rateMode ? '' : 'none';

    row.querySelector('.annealing-end-label').textContent = holding
        ? 'Annealing temperature (°C) *'
        : 'Ending temperature (°C) *';

    row.querySelector('.annealing-duration-label').textContent = rateMode
        ? 'Calculated duration (min)'
        : 'Duration (min) *';

    duration.readOnly = rateMode;
    if (holding) start.value = end.value;

    if (rateMode) {
        const a = Number(start.value);
        const b = Number(end.value);
        const r = Number(rate.value);

        duration.value = start.value && end.value && rate.value &&
            Number.isFinite(a) && Number.isFinite(b) &&
            Number.isFinite(r) && r > 0 && a !== b
            ? String(Math.abs(b - a) / r) : '';
    }
}

function annealingStepPayload(row, index, strict) {
    const phase = row.querySelector('.annealing-step-type').value;
    const holding = phase === 'Holding';

    const endRaw = row.querySelector(
        '.annealing-ending-temperature'
    ).value.trim();

    const startRaw = holding ? endRaw : row.querySelector(
        '.annealing-starting-temperature'
    ).value.trim();

    const mode = row.querySelector('.annealing-specification').value;
    let minutes = Number(row.querySelector('.annealing-duration').value);

    if (!holding && mode === 'rate') {
        const raw = row.querySelector('.annealing-rate').value.trim();
        const r = Number(raw);

        minutes = startRaw && endRaw && raw &&
            Number.isFinite(r) && r > 0 &&
            Number(startRaw) !== Number(endRaw)
            ? Math.abs(Number(endRaw) - Number(startRaw)) / r
            : NaN;
    }

    if (strict && (
        !startRaw || !endRaw ||
        !Number.isFinite(Number(startRaw)) ||
        !Number.isFinite(Number(endRaw)) ||
        !Number.isFinite(minutes) || minutes <= 0
    )) {
        throw new Error(
            'Annealing step ' + (index + 1) +
            ': enter valid temperatures and duration or ramp rate.'
        );
    }

    const result = originalAnnealingStep(row.__recipeSourceStep || {});
    result.name = phase;

    if (startRaw && Number.isFinite(Number(startRaw)))
        result.starting_temperature = Number(startRaw);
    else delete result.starting_temperature;

    if (endRaw && Number.isFinite(Number(endRaw)))
        result.ending_temperature = Number(endRaw);
    else delete result.ending_temperature;

    if (Number.isFinite(minutes) && minutes > 0)
        result.duration = minutes * 60;
    else delete result.duration;

    const comment = row.querySelector('.annealing-comment').value.trim();
    const atmosphereNote = annealingAtmosphereNote(
        row.querySelector('.annealing-step-atmosphere'),
        row.querySelector('.annealing-step-atmosphere-custom'),
        row.querySelector('.annealing-step-gas-flow'),
        strict,
        'Annealing step ' + (index + 1)
    );
    const combinedComment = appendAnnealingNote(comment, atmosphereNote);
    if (combinedComment) result.comment = combinedComment;
    else delete result.comment;

    delete result.start_time;
    return result;
}

// Keep only the quantities defined by original AnnealingStep.m_def.
// This is GUI payload preparation, not a NOMAD metainfo normalizer.
function originalAnnealingStep(source) {
    const result = {};
    ['name', 'start_time', 'comment', 'duration',
        'starting_temperature', 'ending_temperature'].forEach(function(key) {
        if (source && Object.prototype.hasOwnProperty.call(source, key)) {
            result[key] = source[key];
        }
    });
    return result;
}

function renderAnnealingFields(seedData) {
    restoreProcessingTemplateBlock();
    const container = document.getElementById('processingDynamicFields');
    container.classList.remove('cleaning-editor');
    container.classList.add('annealing-editor');

    const instrument = annealingInstrumentName(seedData);
    container.innerHTML = `
        <div class="annealing-left-column">
            <div>
                <label for="annealingRecipeName">Recipe name</label>
                <input id="annealingRecipeName" type="text" required
                    placeholder="e.g. STO_O2_950C"
                    value="${escapeHtml((seedData || {}).name &&
                        (seedData || {}).name !== (seedData || {}).lab_id
                        ? (seedData || {}).name : '')}">
            </div>
            <div>
                <label for="annealingDescription">Description</label>
                <textarea id="annealingDescription" rows="3">${escapeHtml(
                    (seedData || {}).description || ''
                )}</textarea>
            </div>
        </div>
        <div class="annealing-right-column">
            <div class="annealing-condition-grid">
                <div>
                    <label for="annealingInstrument">Instrument / location *</label>
                    <select id="annealingInstrument" required>
                        <option ${instrument === 'Tube furnace – MBE lab' ? 'selected' : ''}>Tube furnace – MBE lab</option>
                        <option ${instrument === 'Tube furnace – 6th floor' ? 'selected' : ''}>Tube furnace – 6th floor</option>
                        <option ${instrument === 'Oven Chemlab' ? 'selected' : ''}>Oven Chemlab</option>
                        <option ${instrument === 'Rapid Thermal Annealing' ? 'selected' : ''}>Rapid Thermal Annealing</option>
                        <option ${instrument === 'MBE_GC' ? 'selected' : ''}>MBE_GC</option>
                        <option ${instrument === 'MBE_MC' ? 'selected' : ''}>MBE_MC</option>
                    </select>
                </div>
            </div>


            <div id="annealingPlasmaPowerWrapper" style="display:none;">
                <label for="annealingPlasmaPower">Plasma power (W)</label>
                <input id="annealingPlasmaPower" type="number"
                    min="0.001" step="any" placeholder="Optional">
                <p class="helper">Only for MBE_GC. Stored in the original recipe description.</p>
            </div>
            <div class="annealing-atmosphere">
                <h3>Annealing atmosphere</h3>
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;">
                    <div>
                        <label>Atmosphere</label>
                        <select id="annealingAtmosphere">
                            <option value="">No new atmosphere note</option>
                            <option value="O2">O₂</option>
                            <option value="Air">Air</option>
                            <option value="Ar">Ar</option>
                            <option value="N2">N₂</option>
                            <option value="Vacuum">Vacuum</option>
                            <option value="__custom__">Custom</option>
                        </select>
                    </div>
                    <div>
                        <label>Custom atmosphere</label>
                        <input id="annealingAtmosphereCustom"
                            type="text" placeholder="Only for Custom">
                    </div>
                    <div>
                        <label>Gas flow (sccm)</label>
                        <input id="annealingGasFlow" type="number"
                            min="0" step="any" placeholder="Optional">
                    </div>
                </div>
                <p class="helper">
                    Saved as text in the original recipe description.
                    For existing recipes, edit the description to change
                    previously saved atmosphere information.
                </p>
            </div>
            <div class="annealing-steps-heading"><h3>Annealing steps</h3></div>
            <div id="annealingSteps"></div>
            <button type="button" id="addAnnealingStep">+ Add step</button>
        </div>
    `;

    const left = container.querySelector('.annealing-left-column');
    const templateBlock = document.getElementById('processingTemplateBlock');
    if (left && templateBlock) left.insertBefore(templateBlock, left.firstChild);
    const targetUpload = document.getElementById('targetUploadFields');
    if (left && targetUpload) left.appendChild(targetUpload);
    document.getElementById('annealingRecipeName')
        .addEventListener('input', updateGeneratedId);

    const instrumentSelect = document.getElementById('annealingInstrument');
    if (instrument && !Array.from(instrumentSelect.options).some(function(option) {
        return option.value === instrument;
    })) {
        const existing = document.createElement('option');
        existing.value = instrument;
        existing.textContent = 'Existing instrument: ' + instrument;
        existing.selected = true;
        instrumentSelect.appendChild(existing);
    }
    instrumentSelect.addEventListener('change', function() {
        updateAnnealingInstrumentControls();
        updateGeneratedId();
    });

    const steps = Array.isArray(seedData.steps) && seedData.steps.length
        ? seedData.steps.map(originalAnnealingStep) : [{}];
    const stepContainer = document.getElementById('annealingSteps');

    function updateAnnealingInstrumentControls() {
        const instrument = instrumentSelect.value;
        const mbe = instrument === 'MBE_GC' || instrument === 'MBE_MC';
        const gc = instrument === 'MBE_GC';

        const plasma = document.getElementById(
            'annealingPlasmaPowerWrapper'
        );
        plasma.style.display = gc ? '' : 'none';

        const allowed = new Set(['', 'Vacuum', 'O2', 'Ar']);
        const selects = [
            document.getElementById('annealingAtmosphere'),
            ...stepContainer.querySelectorAll('.annealing-step-atmosphere')
        ];

        selects.forEach(function(select) {
            if (!select) return;
            Array.from(select.options).forEach(function(option) {
                const restricted = mbe && !allowed.has(option.value);
                option.disabled = restricted;
                option.hidden = restricted;
            });
            if (select.selectedOptions[0]?.disabled) select.value = '';
        });

        const customInputs = [
            document.getElementById('annealingAtmosphereCustom'),
            ...stepContainer.querySelectorAll(
                '.annealing-step-atmosphere-custom'
            )
        ];
        customInputs.forEach(function(input) {
            if (input) input.parentElement.style.display =
                mbe ? 'none' : '';
        });
    }


    const annealingModes = steps.map(() => 'duration');

    const refreshAnnealing = function(event) {
        const row = event.target.closest('.annealing-step-row');
        if (!row) return;

        const index = Array.from(
            stepContainer.querySelectorAll('.annealing-step-row')
        ).indexOf(row);

        if (index < 0) return;

        updateAnnealingRow(row);
        annealingModes[index] =
            row.querySelector('.annealing-specification').value;
        updateGeneratedId();
    };

    stepContainer.addEventListener('input', refreshAnnealing);
    stepContainer.addEventListener('change', refreshAnnealing);

    if (container.dataset.annealingIdHook !== '1') {
        container.dataset.annealingIdHook = '1';
        container.addEventListener('input', updateGeneratedId);
        container.addEventListener('change', updateGeneratedId);
    }

    function syncAnnealingStepsFromDom() {
        const updated = Array.from(
            stepContainer.querySelectorAll('.annealing-step-row')
        ).map((row, index) => annealingStepPayload(row, index, false));

        steps.splice(0, steps.length, ...updated);
    }

    function redraw() {
        stepContainer.innerHTML = steps.map(annealingStepHtml).join('');
        Array.from(stepContainer.querySelectorAll('.annealing-step-row'))
            .forEach(function(row, index) {
                row.__recipeSourceStep = originalAnnealingStep(steps[index]);
                row.querySelector('.annealing-specification').value =
                    annealingModes[index] || 'duration';
                updateAnnealingRow(row);
            });
        updateAnnealingInstrumentControls();
        updateGeneratedId();
        stepContainer.querySelectorAll('.annealing-remove-step')
            .forEach(function(button, index) {
                button.disabled = steps.length === 1;
                button.addEventListener('click', function() {
                    syncAnnealingStepsFromDom();
                    steps.splice(index, 1);
                    annealingModes.splice(index, 1);
                    redraw();
                });
            });
    }
    document.getElementById('addAnnealingStep').addEventListener('click', function() {
        syncAnnealingStepsFromDom();
        steps.push({});
        annealingModes.push('duration');
        redraw();
    });
    redraw();
    updateGeneratedId();
}

function renderSchemaScalarFields(container, seedData, overrideSpecs) {
    const definition = currentDefinition() || {};
    const specs = overrideSpecs || (
        Array.isArray(definition.field_specs)
            ? definition.field_specs
            : (definition.fields || []).map(function(name) {
                return {name: name, kind: 'text', unit: null};
            })
    );

    specs.forEach(function(spec) {
        const field = spec.name;
        const wrapper = document.createElement('div');
        wrapper.className = 'dynamic-field';
        wrapper.dataset.field = field;
        wrapper.dataset.kind = spec.kind || 'text';

        const label = document.createElement('label');
        label.textContent = friendlyFieldLabel(field) +
            (spec.unit ? ' (' + spec.unit + ')' : '');
        label.title = 'Existing NOMAD recipe quantity: ' + field;

        const initial = (seedData || {})[field];
        let input;
        if (spec.kind === 'boolean') {
            input = document.createElement('select');
            [['', 'Not set'], ['true', 'True'], ['false', 'False']]
                .forEach(function(pair) {
                    const option = document.createElement('option');
                    option.value = pair[0];
                    option.textContent = pair[1];
                    input.appendChild(option);
                });
            if (initial === true) input.value = 'true';
            if (initial === false) input.value = 'false';
        } else {
            input = document.createElement('input');
            input.type = spec.kind === 'number' ? 'number' : 'text';
            if (spec.kind === 'number') input.step = 'any';
            input.value = initial === null || initial === undefined
                ? '' : String(initial);
            if (spec.kind === 'number') input.placeholder =
                'Value in schema unit' + (spec.unit ? ': ' + spec.unit : '');
        }
        input.className = 'schema-field-value';
        input.dataset.field = field;
        wrapper.append(label, input);
        container.appendChild(wrapper);
    });
}

function renderEtchingFields(seedData) {
    restoreProcessingTemplateBlock();
    const container = document.getElementById('processingDynamicFields');
    container.innerHTML = `
        <div class="cleaning-left-column">
            <h3>Etching recipe</h3>
            <div>
                <label for="etchingRecipeName">Recipe name *</label>
                <input id="etchingRecipeName" required type="text"
                    placeholder="e.g. Buffered HF, 30 s"
                    value="${escapeHtml((seedData || {}).name || '')}">
            </div>
            <div>
                <label for="etchingDescription">Description</label>
                <textarea id="etchingDescription">${escapeHtml(
                    (seedData || {}).description || ''
                )}</textarea>
            </div>
        </div>
        <div class="cleaning-right-column">
            <h3>Etching parameters</h3>
            <p class="helper">Fields below come from the existing
                installed original EtchingRecipe schema. Numerical values use the stored
                NOMAD units shown in the labels.</p>
            <div id="etchingSchemaFields" class="field-grid"></div>
            <div id="etchingSubsectionFields"></div>
        </div>
    `;
    const scalarContainer = document.getElementById('etchingSchemaFields');
    const scalarSpecs = (currentDefinition().field_specs || [])
        .filter(function(spec) {
            return !['name', 'description', 'lab_id', 'recipe']
                .includes(spec.name);
        });
    renderSchemaScalarFields(scalarContainer, seedData || {}, scalarSpecs);

    const subsectionContainer = document.getElementById('etchingSubsectionFields');
    (currentDefinition().subsection_specs || [])
        .filter(function(spec) { return spec.name !== 'samples'; })
        .forEach(function(spec) {
        const wrapper = document.createElement('div');
        wrapper.className = 'schema-subsection';
        wrapper.dataset.section = spec.name;
        wrapper.dataset.repeats = spec.repeats ? 'true' : 'false';
        const label = document.createElement('label');
        label.textContent = friendlyFieldLabel(spec.name) +
            (spec.repeats ? ' (JSON list)' : ' (JSON object)');
        label.title = 'Existing NOMAD subsection: ' + spec.schema;
        const textarea = document.createElement('textarea');
        textarea.className = 'schema-subsection-json';
        textarea.rows = 4;
        textarea.placeholder = spec.repeats ? '[{"name": "..."}]' : '{"name": "..."}';
        if ((seedData || {})[spec.name] !== undefined) {
            textarea.value = JSON.stringify(seedData[spec.name], null, 2);
        }
        const hint = document.createElement('p');
        hint.className = 'helper';
        hint.textContent = 'Optional nested NOMAD section: ' + spec.schema +
            '. Validated by NOMAD on upload; leave blank if unused.';
        wrapper.append(label, textarea, hint);
        subsectionContainer.appendChild(wrapper);
    });

    const left = container.querySelector('.cleaning-left-column');
    const template = document.getElementById('processingTemplateBlock');
    if (left && template) left.insertBefore(template, left.firstChild);
    const target = document.getElementById('targetUploadFields');
    if (left && target) left.appendChild(target);
    document.getElementById('etchingRecipeName')
        .addEventListener('input', updateGeneratedId);
    updateGeneratedId();
}

// Existing recipe-specific forms cover common quantities. Additional fields
// from the installed NOMAD metainfo are shown rather than silently discarded.
const EDITED_RECIPE_FIELDS = {
    cleaning: ['name', 'description', 'method', 'duration', 'steps'],
    annealing: [
        'name', 'description', 'duration', 'steps', 'location', 'instruments'
    ]
};

function additionalRecipeSpecs() {
    const def = currentDefinition() || {};
    const edited = new Set(EDITED_RECIPE_FIELDS[currentSubtype] || []);
    return {
        fields: (def.field_specs || []).filter(function(spec) {
            return !edited.has(spec.name) && !spec.name.startsWith('trigger_');
        }),
        sections: (def.subsection_specs || []).filter(function(spec) {
            return !edited.has(spec.name) &&
                !['samples', 'instruments']
                    .includes(spec.name);
        })
    };
}

function renderRecipeAdditionalFields(seedData) {
    const specs = additionalRecipeSpecs();
    if (!specs.fields.length && !specs.sections.length) return;
    const container = document.getElementById('processingDynamicFields');
    const details = document.createElement('details');
    details.className = 'additional-recipe-fields';
    const summary = document.createElement('summary');
    summary.textContent = 'Additional existing NOMAD recipe fields';
    details.appendChild(summary);
    const hint = document.createElement('p');
    hint.className = 'helper';
    hint.textContent = 'These fields come from the installed schema. Values ' +
        'already present in an existing recipe are retained when editing.';
    details.appendChild(hint);
    const scalar = document.createElement('div');
    scalar.className = 'field-grid';
    details.appendChild(scalar);
    renderSchemaScalarFields(scalar, seedData || {}, specs.fields);
    specs.sections.forEach(function(spec) {
        const wrapper = document.createElement('div');
        wrapper.className = 'schema-subsection additional-subsection';
        wrapper.dataset.section = spec.name;
        wrapper.dataset.repeats = spec.repeats ? 'true' : 'false';
        const label = document.createElement('label');
        label.textContent = friendlyFieldLabel(spec.name) +
            (spec.repeats ? ' (JSON list)' : ' (JSON object)');
        label.title = 'Existing NOMAD subsection: ' + spec.schema;
        const textarea = document.createElement('textarea');
        textarea.className = 'schema-subsection-json';
        textarea.rows = 4;
        textarea.placeholder = spec.repeats
            ? '[{"name": "..."}]' : '{"name": "..."}';
        if ((seedData || {})[spec.name] !== undefined) {
            textarea.value = JSON.stringify(seedData[spec.name], null, 2);
            details.open = true;
        }
        wrapper.append(label, textarea);
        details.appendChild(wrapper);
    });
    const right = container.querySelector(
        '.cleaning-right-column, .annealing-right-column'
    );
    (right || container).appendChild(details);
}

function additionalRecipeReadonlyView(data) {
    const specs = additionalRecipeSpecs();
    const fields = specs.fields.filter(function(spec) {
        return data[spec.name] !== undefined && data[spec.name] !== null;
    }).map(function(spec) {
        return readonlyViewField(
            friendlyFieldLabel(spec.name) +
                (spec.unit ? ' (' + spec.unit + ')' : ''),
            data[spec.name]
        );
    }).join('');
    const sections = specs.sections.filter(function(spec) {
        return data[spec.name] !== undefined && data[spec.name] !== null;
    }).map(function(spec) {
        return readonlyViewTextarea(
            friendlyFieldLabel(spec.name),
            JSON.stringify(data[spec.name], null, 2)
        );
    }).join('');
    return fields || sections
        ? '<h3>Additional NOMAD recipe fields</h3><div class="field-grid">' +
            fields + '</div>' + sections
        : '';
}

function readRecipeAdditionalFields(data) {
    const details = document.querySelector('.additional-recipe-fields');
    if (!details) return;
    details.querySelectorAll('.dynamic-field').forEach(function(wrapper) {
        const name = wrapper.dataset.field;
        const kind = wrapper.dataset.kind || 'text';
        const input = wrapper.querySelector('.schema-field-value');
        if (!input || input.value === '') {
            delete data[name];
        } else if (kind === 'number') {
            const parsed = Number(input.value);
            if (!Number.isFinite(parsed)) {
                throw new Error(friendlyFieldLabel(name) + ' must be numeric.');
            }
            data[name] = parsed;
        } else if (kind === 'boolean') {
            data[name] = input.value === 'true';
        } else {
            data[name] = input.value.trim();
        }
    });
    details.querySelectorAll('.additional-subsection').forEach(function(wrapper) {
        const name = wrapper.dataset.section;
        const raw = wrapper.querySelector('.schema-subsection-json').value.trim();
        if (!raw) {
            delete data[name];
            return;
        }
        let value;
        try { value = JSON.parse(raw); }
        catch (_) { throw new Error(friendlyFieldLabel(name) + ': invalid JSON.'); }
        if (wrapper.dataset.repeats === 'true'
            ? !Array.isArray(value)
            : (!value || Array.isArray(value) || typeof value !== 'object')) {
            throw new Error(friendlyFieldLabel(name) + ': invalid subsection shape.');
        }
        data[name] = value;
    });
}



function backsideCoatingSeed(source) {
    const data = source || {};
    const element = document.createElement('div');
    element.innerHTML = String(data.description || '');
    const plain = (element.textContent || '').trim();

    const materialLine = plain.match(/^Coating material:\s*(.+)$/mi);
    const umLine = plain.match(
        /^Film thickness \((?:µm|μm|um)\):\s*(.+)$/mi
    );
    const nmLine = plain.match(/^Film thickness \(nm\):\s*(.+)$/mi);
    const methodLine = plain.match(/^Deposition method:\s*(.+)$/mi);

    const legacy = plain.match(
        /(\d+(?:[.,]\d+)?)\s*(µm|μm|um|nm)\s+of\s+([A-Za-z][A-Za-z0-9.+-]*)/i
    );

    let thickness = '';

    if (umLine) {
        thickness = String(Number(umLine[1].replace(',', '.')));
    } else if (nmLine) {
        thickness = String(Number(nmLine[1].replace(',', '.')) / 1000);
    } else if (legacy) {
        const factor = /^nm$/i.test(legacy[2]) ? 0.001 : 1;
        thickness = String(
            Number(legacy[1].replace(',', '.')) * factor
        );
    }

    return {
        name: data.name || '',
        material: materialLine
            ? materialLine[1].trim()
            : (legacy ? legacy[3] : 'Ti'),
        thickness: thickness,
        method: data.method ||
            (methodLine ? methodLine[1].trim() :
                /e[\s-]?beam/i.test(plain) ? 'E-beam evaporation' :
                /sputter/i.test(plain) ? 'Sputtering' : ''),
        instrument: Array.isArray(data.instruments)
            ? data.instruments.map(item => item.name || '')
                .filter(Boolean).join('; ')
            : '',
        notes: plain.replace(
            /^(Coating material:|Film thickness \((?:nm|µm|μm|um)\):|Deposition method:).*$/gmi,
            ''
        ).trim()
    };
}

function renderBacksideCoatingFields(seedData) {
    const data = backsideCoatingSeed(seedData);
    const container = document.getElementById('processingDynamicFields');
    container.classList.remove('cleaning-editor', 'annealing-editor');

    const materials = [
        'Ti', 'Al', 'Au', 'Pt', 'Cr', 'Ni', 'Cu', 'Ag', 'Pd'
    ];

    const selected = materials.includes(data.material)
        ? data.material : 'Other';

    const options = materials.map(material =>
        '<option value="' + material + '"' +
        (selected === material ? ' selected' : '') +
        '>' + material + '</option>'
    ).join('');

    container.innerHTML = `
        <div class="field-grid">
            <div>
                <label>Recipe name / ID (automatic)</label>
                <input id="backsideRecipeName" readonly
                    value="${escapeHtml(data.name)}">
            </div>
            <div>
                <label>Coating material *</label>
                <select id="backsideMaterial" required>
                    ${options}
                    <option value="Other"
                        ${selected === 'Other' ? 'selected' : ''}>
                        Other...
                    </option>
                </select>
                <div id="backsideCustomMaterialWrap"
                    ${selected === 'Other' ? '' : 'hidden'}>
                    <input id="backsideCustomMaterial"
                        placeholder="Enter coating material"
                        value="${escapeHtml(
                            selected === 'Other' ? data.material : ''
                        )}">
                </div>
            </div>
            <div>
                <label>Film thickness (µm) *</label>
                <input id="backsideThickness" type="number"
                    min="0.000001" step="any" required
                    value="${escapeHtml(data.thickness)}">
            </div>
            <div>
                <label>Deposition method *</label>
                <input id="backsideMethod" required
                    list="backsideMethods"
                    value="${escapeHtml(data.method)}">
                <datalist id="backsideMethods">
                    <option value="Sputtering">
                    <option value="E-beam evaporation">
                    <option value="Thermal evaporation">
                </datalist>
            </div>
            <div>
                <label>Instrument</label>
                <input id="backsideInstrument"
                    placeholder="e.g. PDI_Cleanroom_Pfeiffer_EBEV"
                    value="${escapeHtml(data.instrument)}">
            </div>
            <div>
                <label>Description / Additional notes</label>
                <textarea id="backsideNotes" rows="4">${escapeHtml(
                    data.notes
                )}</textarea>
            </div>
        </div>

    `;

    const materialSelect =
        document.getElementById('backsideMaterial');
    const customWrap =
        document.getElementById('backsideCustomMaterialWrap');

    materialSelect.addEventListener('change', function() {
        customWrap.hidden = materialSelect.value !== 'Other';
        updateGeneratedId();
    });

    if (container.dataset.backsideIdHook !== '1') {
        container.dataset.backsideIdHook = '1';
        container.addEventListener('input', updateGeneratedId);
        container.addEventListener('change', updateGeneratedId);
    }

    updateGeneratedId();
}

function readBacksideCoatingFields(data) {
    if (Array.isArray(data.samples) && data.samples.length) {
        throw new Error(
            'A reusable coating recipe must not contain sample references.'
        );
    }

    const value = id => document.getElementById(id).value.trim();
    const selected = value('backsideMaterial');
    const material = selected === 'Other'
        ? value('backsideCustomMaterial') : selected;

    const thickness = Number(value('backsideThickness'));
    const method = value('backsideMethod');
    const instrument = value('backsideInstrument');
    const notes = value('backsideNotes');

    if (!material || !method ||
        !Number.isFinite(thickness) || thickness <= 0) {
        throw new Error(
            'Enter a coating material, positive film thickness (µm), ' +
            'and deposition method.'
        );
    }

    const id = generatedId();

    if (id === '—') {
        throw new Error('Cannot generate a valid recipe ID.');
    }

    if (editorMode !== 'edit') {
        data.name = id;
    }

    data.method = method;
    data.description = [
        'Coating material: ' + material,
        'Film thickness (µm): ' + thickness,
        'Deposition method: ' + method,
        ...(notes ? ['', notes] : [])
    ].join('\n');

    if (instrument) {
        data.instruments = instrument.split(';').map(name => ({
            name: name.trim()
        })).filter(item => item.name);
    } else {
        delete data.instruments;
    }
}

function renderProcessingDynamicFields(seedData) {
    const container = document.getElementById('processingDynamicFields');
    container.classList.remove('cleaning-editor', 'annealing-editor');

    if (currentSubtype === 'cleaning') {
        renderCleaningFields(seedData || {});
        renderRecipeAdditionalFields(seedData || {});
        return;
    }

    if (currentSubtype === 'annealing') {
        renderAnnealingFields(seedData || {});
        renderRecipeAdditionalFields(seedData || {});
        return;
    }

    if (currentSubtype === 'backside_coating') {
        renderBacksideCoatingFields(seedData || {});
        return;
    }

    if (currentSubtype === 'etching') {
        renderEtchingFields(seedData || {});
        return;
    }

    container.innerHTML = '';
    renderSchemaScalarFields(container, seedData || {});
}

function populateProcessingTemplate(seedData) {
    const select = document.getElementById('processingTemplate');
    select.innerHTML = '<option value="">Blank recipe</option>';
    (allProcessingCatalogs[currentSubtype] || []).forEach(function(item, index) {
        const option = document.createElement('option');
        option.value = String(index);
        option.textContent = itemTitle(item);
        select.appendChild(option);
    });

    select.onchange = function() {
        if (select.value === '') {
            renderProcessingDynamicFields({});
        } else {
            const item = (allProcessingCatalogs[currentSubtype] || [])[Number(select.value)];
            renderProcessingDynamicFields(item ? item.data : {});
        }
    };

    renderProcessingDynamicFields(seedData || {});
}


function installInsertGeometryUi() {
    ['Outer', 'Inner'].forEach(function(side) {
        const base = document.getElementById('insert' + side + 'Size');
        const id = 'insert' + side + 'GeometryType';
        if (!base || document.getElementById(id)) return;

        base.parentElement.insertAdjacentHTML('beforebegin', `
            <div>
                <label for="${id}">Shape</label>
                <select id="${id}">
                    <option value="">Select geometry</option>
                    <option value="RectangleCuboid">Rectangle</option>
                    <option value="SquareCuboid">Square</option>
                    <option value="Cylinder">Circle</option>
                    <option value="CylinderSector">Circular sector</option>
                    <option value="keep">Keep existing original geometry</option>
                </select>
            </div>
        `);

        document.getElementById('insert' + side + 'CustomWrap')
            .insertAdjacentHTML('afterend', `
            <div id="insert${side}GeometryExtras">
                <div data-kind="radius">
                    <label>Radius (mm)</label>
                    <input class="insert-radius" type="number" min="0.001"
                        step="any" placeholder="25.4 for 2-inch wafer">
                </div>
                <div data-kind="length">
                    <label>Length (mm)</label>
                    <input class="insert-length" type="number"
                        min="0.001" step="any">
                </div>
                <div data-kind="angle">
                    <label>Central angle (°)</label>
                    <input class="insert-angle" type="number"
                        min="0.001" max="360" step="any"
                        placeholder="90 for quarter wafer">
                </div>
                <div data-kind="height">
                    <label>Height / thickness (mm)</label>
                    <input class="insert-height" type="number"
                        min="0.001" step="any" placeholder="Optional">
                </div>
            </div>
        `);

        document.getElementById(id).addEventListener('change', function() {
            updateInsertGeometryUi(side);
            updateGeneratedId();
        });

        document.getElementById('insert' + side + 'GeometryExtras')
            .addEventListener('input', updateGeneratedId);
    });
}

function updateInsertGeometryUi(side) {
    const type = document.getElementById(
        'insert' + side + 'GeometryType'
    ).value;
    const extras = document.getElementById(
        'insert' + side + 'GeometryExtras'
    );
    const rectangular = type === 'RectangleCuboid' ||
        type === 'SquareCuboid';
    const round = type === 'Cylinder' || type === 'CylinderSector';

    document.getElementById('insert' + side + 'Size')
        .parentElement.classList.toggle('hidden', type !== 'SquareCuboid');

    if (type !== 'SquareCuboid') {
        document.getElementById('insert' + side + 'CustomWrap')
            .classList.add('hidden');
    }

    // Rectangle dimensions are independent of square presets.
    if (!extras.querySelector('[data-kind="width"]')) {
        const lengthField = extras.querySelector('[data-kind="length"]');
        lengthField.insertAdjacentHTML(
            'beforebegin',
            '<div data-kind="width"><label>Width (mm)</label>' +
            '<input class="insert-width" type="number" ' +
            'min="0.001" step="any"></div>'
        );
    }

    const visible = {
        radius: round,
        width: type === 'RectangleCuboid', length: type === 'RectangleCuboid',
        angle: type === 'CylinderSector',
        height: rectangular || round
    };

    Object.entries(visible).forEach(function([kind, show]) {
        extras.querySelector('[data-kind="' + kind + '"]')
            .style.display = show ? '' : 'none';
    });
}

function loadInsertGeometryUi(side, geometry) {
    const def = String(geometry?.m_def || '').split('.').pop();
    const known = [
        'RectangleCuboid', 'SquareCuboid',
        'Cylinder', 'CylinderSector'
    ];

    document.getElementById('insert' + side + 'GeometryType').value =
        known.includes(def) ? def :
        geometry && Object.keys(geometry).length ? 'keep' : '';

    const extras = document.getElementById(
        'insert' + side + 'GeometryExtras'
    );

    for (const [field, quantity] of [
        ['radius', 'radius'],
        ['length', 'length'],
        ['angle', 'central_angle'],
        ['height', 'height']
    ]) {
        const input = extras.querySelector('.insert-' + field);
        const value = geometry?.[quantity];
        input.value = value == null ? '' :
            String(field === 'angle' ? value : Number(value) * 1000);
    }

    updateInsertGeometryUi(side);
    const widthInput = extras.querySelector('.insert-width');
    if (widthInput) {
        const savedWidth = geometry?.width;
        widthInput.value = savedWidth == null
            ? ''
            : String(Number(savedWidth) * 1000);
    }
}

function readInsertGeometryUi(side, previous) {
    const type = document.getElementById(
        'insert' + side + 'GeometryType'
    ).value;

    if (type === 'keep' && previous) return previous;
    if (!type || type === 'keep') {
        throw new Error(side + ' geometry must be selected.');
    }

    const mDef = 'nomad_material_processing.general.' + type;

    if (previous?.m_def && previous.m_def !== mDef) {
        throw new Error(
            side + ' geometry has an existing original subtype. ' +
            'Changing its class could discard fields; create a new insert.'
        );
    }

    const extras = document.getElementById(
        'insert' + side + 'GeometryExtras'
    );

    function value(field, required) {
        const raw = extras.querySelector('.insert-' + field).value.trim();
        if (!raw && !required) return null;
        const n = Number(raw);
        if (!raw || !Number.isFinite(n) || n <= 0) {
            throw new Error(side + ': invalid ' + field + '.');
        }
        return n;
    }

    const result = {...(previous || {}), m_def: mDef};

    if (type === 'Cylinder' || type === 'CylinderSector') {
        result.radius = value('radius', true) / 1000;
        if (type === 'CylinderSector') {
            const angle = value('angle', true);
            if (angle > 360) throw new Error('Angle must be <= 360°.');
            result.central_angle = angle;
        }
    } else {
        const width = type === 'SquareCuboid'
            ? selectedSquareSize(
                'insert' + side + 'Size',
                'insert' + side + 'Custom'
            )
            : value('width', true);
        if (!Number.isFinite(width) || width <= 0) {
            throw new Error(side + ': invalid width.');
        }
        result.width = width / 1000;
        result.length = type === 'SquareCuboid'
            ? width / 1000
            : value('length', true) / 1000;
    }

    const height = value('height', false);
    if (height !== null) result.height = height / 1000;
    else delete result.height;

    return result;
}

function populateEditor(data) {
    restoreTargetUploadFields();
    restoreProcessingTemplateBlock();
    data = data || {};
    ['processingFields','holderFields','insertFields'].forEach(function(id) {
        document.getElementById(id).classList.add('hidden');
    });


    if (currentType === 'processing_recipe') {
        document.getElementById('processingFields').classList.remove('hidden');
        populateProcessingTemplate(data);
    }


    if (currentType === 'holder') {
        document.getElementById('holderFields').classList.remove('hidden');
        const parsed = parseHolderId(data.lab_id);
        const materialPrefix = String(data.lab_id || '')
            .match(/^([HM])(?:[_-]|[0-9]|$)/i)?.[1]?.toUpperCase();

        document.getElementById('holderMaterial').value =
            parsed?.material || materialPrefix || 'H';
        document.getElementById('holderNumber').value = parsed ? parsed.number : 1;
        const thickness = geometryNumber(data.thickness);
        document.getElementById('holderThickness').value =
            Number.isFinite(thickness) && thickness > 0
                ? String(thickness * 1000) : '1';
        const size = inferHolderSizeMm(data) || 10;
        setSizeSelect('holderSize','holderCustomSizeWrap','holderCustomSize',size);

        clearHolderPositions();
        const positions = Array.isArray(data.positions) ? data.positions : [];
        positions.forEach(function(position) {
            let current = position;

            if ((position.x_position == null ||
                 position.y_position == null) &&
                position.rho != null &&
                position.theta != null) {

                const radius = Number(position.rho);
                const angle = Number(position.theta);

                if (Number.isFinite(radius) && Number.isFinite(angle)) {
                    const radians = angle * Math.PI / 180;
                    current = {
                        ...position,
                        x_position: radius * Math.cos(radians),
                        y_position: -radius * Math.sin(radians)
                    };
                }
            }

            addHolderPosition(current);
        });
        if (!positions.length) {
            // 10x10 mm cross: A center, B right, C below, D left, E above.
            [
                {name:'A', x_position:0, y_position:0},
                {name:'B', x_position:0.02, y_position:0},
                {name:'C', x_position:0, y_position:-0.02},
                {name:'D', x_position:-0.02, y_position:0},
                {name:'E', x_position:0, y_position:0.02},
            ].forEach(addHolderPosition);
        }
    }

    if (currentType === 'insert') {
        document.getElementById('insertFields').classList.remove('hidden');
        const parsed = parseInsertId(data.lab_id);
        const id = String(data.lab_id || '');

        const prefix = id.match(
            /^(XPS|MBE|PBN)(?=[0-9_-]|$)/i
        )?.[1]?.toUpperCase();

        const family = parsed?.family || prefix || null;

        const knownFamily = ['XPS','MBE','PBN'].includes(family)
            ? family : null;

        const custom = !knownFamily && Boolean(id);

        document.getElementById('insertFamily').value =
            knownFamily || (custom ? 'CUSTOM' : 'XPS');

        document.getElementById('insertFamilyCustomWrap')
            .classList.toggle('hidden', !custom);

        document.getElementById('insertFamilyCustom').value =
            custom ? (family || 'OTHER') : '';
        document.getElementById('insertNumber').value = parsed ? parsed.number : 1;

        const outer = geometryXY(data.outer_geometry);
        const inner = geometryXY(data.inner_geometry);
        setSizeSelect('insertOuterSize','insertOuterCustomWrap','insertOuterCustom',outer ? outer.width * 1000 : 10);
        setSizeSelect('insertInnerSize','insertInnerCustomWrap','insertInnerCustom',inner ? inner.width * 1000 : 5);
        installInsertGeometryUi();
        loadInsertGeometryUi('Outer', data.outer_geometry);
        loadInsertGeometryUi('Inner', data.inner_geometry);
    }

    updateGeneratedId();
}

function entityNoun() {
    if (currentType === 'processing_recipe') return 'recipe';
    if (currentType === 'holder') return 'holder';
    if (currentType === 'insert') return 'insert';
    return 'item';
}

async function openEditor(mode, item) {
    if (!libraryCatalogReady) return;
    if (currentType === 'sample_cut') {
        throw new Error('Use Substrate Processing for Sample Cut.');
    }

    if (mode === 'edit' && item) {
        const usage = itemUsage(item);
        if (usage.locked) {
            window.alert(
                'This item is locked because it is already referenced by NOMAD entries. ' +
                'Use Duplicate to create a new independent item.'
            );
            return;
        }
    }

    editorMode = mode;
    editorItem = item || null;

    document.getElementById('overrideIdControls')
        .classList.toggle('hidden', !canOverrideLibraryId());

    document.getElementById('overrideIdEnabled').checked = false;
    document.getElementById('overrideIdValue').value = '';
    document.getElementById('overrideIdField')
        .classList.add('hidden');
    document.getElementById('viewPanel').classList.add('hidden');
    document.getElementById('editorForm').classList.remove('hidden');
    document.getElementById('editorStatus').textContent = '';

    populateEditor(item ? JSON.parse(JSON.stringify(item.data || {})) : {});


    const target = document.getElementById('targetUploadFields');
    target.classList.toggle('hidden', mode === 'edit');

    if (mode === 'edit') {
        document.getElementById('modalTitle').textContent = 'Edit ' + itemTitle(item);
        document.getElementById('modalSubtitle').textContent = item.mainfile || item.entryId;
        document.getElementById('saveEditorButton').textContent = 'Save changes';
    } else {
        document.getElementById('modalTitle').textContent =
            mode === 'duplicate' ? 'New ' + entityNoun() + ' from ' + itemTitle(item) : 'Create new ' + entityNoun();
        document.getElementById('modalSubtitle').textContent =
            mode === 'duplicate'
                ? 'A new independent NOMAD entry will be created from this definition.'
                : currentLabel();
        document.getElementById('saveEditorButton').textContent = 'Save new ' + entityNoun();
    }

    document.getElementById('generatedIdHint').textContent =
        mode === 'edit'
            ? 'Existing ID is preserved while editing.'
            : canOverrideLibraryId()
                ? 'Use the suggested ID or override it.'
                : 'The ID is generated from the structured fields.';

    document.getElementById('saveEditorButton').disabled = false;
    openModal();
}

function validateFormula(value) {
    return /^[A-Z][A-Za-z0-9().+\-]*$/.test(value) && !/^(STO|DSO|GSO|BSO|LAO|KTO|LSAT)$/i.test(value);
}

function readDynamicFields(data) {
    document.querySelectorAll('.dynamic-field').forEach(function(wrapper) {
        const field = wrapper.dataset.field;
        const kind = wrapper.dataset.kind || 'text';
        const input = wrapper.querySelector('.schema-field-value');
        if (!input || input.value === '') {
            delete data[field];
            return;
        }
        let value;
        if (kind === 'number') {
            value = Number(input.value);
            if (!Number.isFinite(value)) {
                throw new Error(friendlyFieldLabel(field) + ' must be numeric.');
            }
        } else if (kind === 'boolean') {
            value = input.value === 'true';
        } else {
            value = input.value.trim();
        }
        if ((field === 'chemical_formula' || field === 'material') &&
            typeof value === 'string' && !validateFormula(value)) {
            throw new Error(friendlyFieldLabel(field) +
                ' must be a full chemical formula, e.g. SrTiO3.');
        }
        data[field] = value;
    });
}

function readEtchingFields(data) {
    const name = document.getElementById('etchingRecipeName').value.trim();
    if (!name) throw new Error('Etching recipe name is required.');
    data.name = name;
    const description = document.getElementById('etchingDescription').value.trim();
    if (description) data.description = description;
    else delete data.description;
    readDynamicFields(data);

    document.querySelectorAll('.schema-subsection').forEach(function(wrapper) {
        const name = wrapper.dataset.section;
        const repeats = wrapper.dataset.repeats === 'true';
        const raw = wrapper.querySelector('.schema-subsection-json').value.trim();
        if (!raw) {
            delete data[name];
            return;
        }
        let value;
        try {
            value = JSON.parse(raw);
        } catch (_) {
            throw new Error(friendlyFieldLabel(name) + ': invalid JSON.');
        }
        if (repeats && !Array.isArray(value)) {
            throw new Error(friendlyFieldLabel(name) + ' requires a JSON list.');
        }
        if (!repeats && (value === null || Array.isArray(value) ||
            typeof value !== 'object')) {
            throw new Error(friendlyFieldLabel(name) + ' requires a JSON object.');
        }
        data[name] = value;
    });

    // Recipes are definitions, not executions.
    delete data.samples;
    delete data.recipe;
}

function readCleaningFields(data) {
    // Execution timestamps belong to Substrate Processing, not recipes.
    delete data.datetime;
    delete data.end_time;

    const recipeName =
        document.getElementById('chemicalTreatmentName').value.trim();

    if (!recipeName) {
        throw new Error('Recipe name is required.');
    }

    data.name = recipeName;
    data.method = document.getElementById('chemicalTreatmentType').value;

    const description =
        document.getElementById('chemicalTreatmentDescription').value.trim();

    if (description) data.description = description;
    else delete data.description;

    // Preserve existing NOMAD tags; not edited in the Cleaning GUI.

    const rows =
        Array.from(document.querySelectorAll('.cleaning-step-row'));

    if (!rows.length) {
        throw new Error(
            'Chemical treatment requires at least one process step.'
        );
    }

    // Store only generic instrument names in the original NOMAD schema.
    const equipmentNames = [...new Set(rows.map(function(row) {
        const value = row.querySelector('.cleaning-agitation').value;
        return value === 'Sonication' ? CLEANING_INSTRUMENTS.US :
            value === 'HP' ? CLEANING_INSTRUMENTS.HP : '';
    }).filter(Boolean))];

    if (equipmentNames.length) {
        data.instruments = equipmentNames.map(name => ({name}));
    } else {
        delete data.instruments;
    }

    let totalDuration = 0;

    data.steps = rows.map(function(row, index) {
        const number = index + 1;

        const reagentSelect =
            row.querySelector('.cleaning-reagent');

        const reagentCustom =
            row.querySelector('.cleaning-reagent-custom');

        const reagent =
            reagentSelect.value === '__custom__'
                ? reagentCustom.value.trim()
                : reagentSelect.value;

        if (!reagent) {
            throw new Error(
                'Step ' + number + ': reagent / medium is required.'
            );
        }

        const durationRaw =
            row.querySelector('.cleaning-duration').value.trim();
        const duration = Number(durationRaw);

        if (!durationRaw || !Number.isFinite(duration) || duration <= 0) {
            throw new Error('Step ' + number +
                ': duration must be greater than zero.');
        }

        const unit = row.querySelector('.cleaning-duration-unit').value;
        const factors = {s: 1, min: 60, h: 3600};
        if (!Object.prototype.hasOwnProperty.call(factors, unit)) {
            throw new Error('Step ' + number + ': invalid duration unit.');
        }
        const durationSeconds = duration * factors[unit];

        const temperatureRaw =
            row.querySelector('.cleaning-temperature').value.trim();
        const temperature = temperatureRaw === '' ?
            null : Number(temperatureRaw);

        if (temperatureRaw && !Number.isFinite(temperature)) {
            throw new Error('Step ' + number + ': invalid temperature.');
        }

        totalDuration += durationSeconds;

        const sourceStep = row.__recipeSourceStep || {};
        // Copy only quantities from the original CleaningStep.m_def.
        // Do not transfer custom fields from old development templates.
        const step = {};
        ['start_time', 'comment'].forEach(function(key) {
            if (Object.prototype.hasOwnProperty.call(sourceStep, key)) {
                step[key] = JSON.parse(JSON.stringify(sourceStep[key]));
            }
        });
        step.name = reagent;
        step.duration = durationSeconds;
        if (temperature !== null) step.temperature = temperature;

        // NOMAD 1.0.6 CleaningStep.cleaning_reagents is a SINGLE
        // CompositeSystemReference (repeats=false), not a list.
        // Only preserve an actual, unchanged existing reference.
        const originalReagent = sourceStep.cleaning_reagents;
        const previousReagent = String(
            cleaningReagentName(sourceStep) || sourceStep.name || ''
        );
        if (previousReagent === reagent && originalReagent &&
            typeof originalReagent === 'object' &&
            !Array.isArray(originalReagent) &&
            typeof originalReagent.reference === 'string' &&
            Boolean(originalReagent.reference.trim())) {
            // Original CompositeSystemReference quantities only.
            const copy = {};
            ['name', 'lab_id', 'reference'].forEach(function(key) {
                if (Object.prototype.hasOwnProperty.call(originalReagent, key)) {
                    copy[key] = originalReagent[key];
                }
            });
            step.cleaning_reagents = copy;
        }
        
        const reagentReference = cleaningReferenceFromRow(row);
        // Preserve an existing reference for an unchanged reagent.
        // Explicitly entered reference fields take precedence.
        if (reagentReference) step.cleaning_reagents = reagentReference;

        const startTime = row.querySelector('.cleaning-start-time').value.trim();
        if (startTime) step.start_time = startTime;
        else delete step.start_time;

        const agitation = row.querySelector(".cleaning-agitation").value;
        if (agitation === 'Sonication' ||
            agitation === 'Magnetic Stirring') {
            step.agitation = agitation;
        }

        const comment =
            row.querySelector('.cleaning-comment').value.trim();

        if (comment) step.comment = comment;
        else delete step.comment;

        return step;
    });

    data.duration = totalDuration;
}


function readAnnealingFields(data) {
    // Execution timestamps belong to Substrate Processing, not recipes.
    delete data.datetime;
    delete data.end_time;

    // Exclude stale non-original fields from templates or previous PDI payloads.
    // Allowed root fields are taken from original AnnealingRecipe.m_def (1.0.6).
    const allowed = new Set([
        'm_def', 'name', 'datetime', 'lab_id', 'description', 'method',
        'location', 'end_time', 'tags', 'duration', 'steps', 'instruments'
    ]);
    Object.keys(data).forEach(function(key) {
        if (!allowed.has(key)) delete data[key];
    });
    const recipeName = document.getElementById('annealingRecipeName').value.trim();
    if (!recipeName) throw new Error('Recipe name is required.');
    data.name = recipeName;
    const description = document.getElementById('annealingDescription').value.trim();
    const atmosphereNote = annealingAtmosphereNote(
        document.getElementById('annealingAtmosphere'),
        document.getElementById('annealingAtmosphereCustom'),
        document.getElementById('annealingGasFlow'),
        true,
        'Annealing atmosphere'
    );
    let combinedDescription = appendAnnealingNote(
        description, atmosphereNote
    );

    if (document.getElementById('annealingInstrument').value === 'MBE_GC') {
        const raw = document.getElementById(
            'annealingPlasmaPower'
        ).value.trim();

        if (raw) {
            const power = Number(raw);
            if (!Number.isFinite(power) || power <= 0) {
                throw new Error('Plasma power must be greater than 0 W.');
            }
            combinedDescription = appendAnnealingNote(
                combinedDescription,
                'Plasma power: ' + power + ' W'
            );
        }
    }
    if (combinedDescription) data.description = combinedDescription;
    else delete data.description;

    const instrument = document.getElementById('annealingInstrument').value;
    if (!instrument) throw new Error('Annealing instrument / location is required.');
    // Original NOMAD InstrumentReference: generic name only.
    const instrumentNames = {
        MBE_GC: 'MBE8 growth chamber',
        MBE_MC: 'MBE8 middle chamber',
        'MBE growth chamber': 'MBE8 growth chamber',
        'MBE 2nd transfer chamber': 'MBE8 middle chamber'
    };
    const instrumentName = instrumentNames[instrument] || instrument;
    const previousInstrument = Array.isArray(data.instruments)
        ? data.instruments[0] : null;
    const previousName = previousInstrument &&
        (instrumentNames[previousInstrument.name] || previousInstrument.name);
    data.instruments = [
        previousInstrument && previousInstrument.reference &&
        previousName === instrumentName
            ? {...previousInstrument, name: instrumentName}
            : {name: instrumentName}
    ];
    data.location = instrument;
    if (instrument === 'MBE_GC' || instrument === 'MBE_MC') {
        const allowed = new Set(['', 'Vacuum', 'O2', 'Ar']);
        const atmosphere = document.getElementById(
            'annealingAtmosphere'
        ).value;
        if (!allowed.has(atmosphere)) {
            throw new Error('MBE atmosphere must be Vacuum, O2 or Ar.');
        }
        document.querySelectorAll('.annealing-step-atmosphere')
            .forEach(function(select) {
                if (!allowed.has(select.value)) {
                    throw new Error(
                        'MBE step atmosphere must be Vacuum, O2 or Ar.'
                    );
                }
            });
    }

    const rows = Array.from(document.querySelectorAll('.annealing-step-row'));
    if (!rows.length) throw new Error('Annealing requires at least one process step.');
    let totalDuration = 0;
    data.steps = rows.map(function(row, index) {
        const step = annealingStepPayload(row, index, true);
        totalDuration += step.duration;
        return step;
    });
    data.duration = totalDuration;
}




function editorArchiveData() {
    const existing = editorItem && editorMode === 'edit'
        ? JSON.parse(JSON.stringify(editorItem.data || {}))
        : {};
    const data = existing;
    data.m_def = currentSchema();
    data.lab_id = generatedId();
    data.name = data.lab_id;

    if (editorMode !== 'edit') {
        assertUniqueGeneratedId(data.lab_id);
    } else if (editorItem && itemUsage(editorItem).locked) {
        throw new Error(
            'This item became referenced after the editor was opened. ' +
            'Editing is blocked; use Duplicate instead.'
        );
    }

    if (!['processing_recipe', 'holder', 'insert'].includes(currentType)) {
        throw new Error('Unsupported library item type');
    }
    if (currentType === 'processing_recipe') {
        if (editorMode !== 'edit') {
            const template = document.getElementById('processingTemplate').value;
            if (template !== '') {
                Object.assign(data, JSON.parse(JSON.stringify((allProcessingCatalogs[currentSubtype][Number(template)] || {}).data || {})));
                data.m_def = currentSchema();
                data.lab_id = generatedId();
                data.name = data.lab_id;
            }
            // Recipes are reusable definitions, not executions. In particular,
            // The original EtchingRecipe inherits the original Etching process and can normalize
            // referenced samples if samples were copied from an old template.
            delete data.samples;
            delete data.recipe;
        }
        if (currentSubtype === 'cleaning') {
            readCleaningFields(data);
        } else if (currentSubtype === 'annealing') {
            readAnnealingFields(data);
        } else if (currentSubtype === 'backside_coating') {
            readBacksideCoatingFields(data);
        } else if (currentSubtype === 'etching') {
            if (editorMode === 'edit' && Array.isArray(data.samples) &&
                data.samples.length) {
                throw new Error(
                    'This historical etching recipe contains sample references. ' +
                    'Editing could run its inherited process normalizer. ' +
                    'Duplicate it to create a sample-free recipe instead.'
                );
            }
            readEtchingFields(data);
        } else {
            readDynamicFields(data);
        }
        if (currentSubtype !== 'etching' &&
            currentSubtype !== 'backside_coating') {
            readRecipeAdditionalFields(data);
        }
    }


    if (currentType === 'holder') {
        const thicknessMm = Number(document.getElementById('holderThickness').value);
        if (!Number.isFinite(thicknessMm) || thicknessMm <= 0) {
            throw new Error('Holder thickness must be greater than zero.');
        }
        data.thickness = thicknessMm / 1000;

        const rows =
            Array.from(
                document.querySelectorAll(
                    '.holder-position-row'
                )
            );

        if (!rows.length) {
            throw new Error(
                'A holder needs at least one position.'
            );
        }

        const names =
            new Set();

        const existingPositions = Array.isArray(data.positions)
            ? data.positions : [];

        data.positions =
            rows.map(
                function(row) {
                    const name =
                        row
                            .querySelector(
                                '.position-name'
                            )
                            .value
                            .trim()
                            .toUpperCase();

                    if (
                        !/^[A-Z][A-Z0-9]*$/.test(
                            name
                        )
                    ) {
                        throw new Error(
                            'Holder position names must use uppercase letters/numbers.'
                        );
                    }

                    if (
                        names.has(name)
                    ) {
                        throw new Error(
                            'Holder position names must be unique.'
                        );
                    }

                    names.add(name);

                    const size =
                        Number(
                            row
                                .querySelector(
                                    '.position-size'
                                )
                                .value
                        );

                    const rho =
                        Number(
                            row
                                .querySelector(
                                    '.position-rho'
                                )
                                .value
                        );

                    const theta =
                        Number(
                            row
                                .querySelector(
                                    '.position-theta'
                                )
                                .value
                        );

                    if (
                        !Number.isFinite(size) ||
                        size <= 0
                    ) {
                        throw new Error(
                            'Position ' +
                            name +
                            ' needs a valid size.'
                        );
                    }

                    if (
                        !Number.isFinite(rho) ||
                        rho < 0
                    ) {
                        throw new Error(
                            'Position ' +
                            name +
                            ' needs a valid Rho value.'
                        );
                    }

                    if (
                        !Number.isFinite(theta)
                    ) {
                        throw new Error(
                            'Position ' +
                            name +
                            ' needs a valid Theta value.'
                        );
                    }

                    const previous = existingPositions.find(function(pos) {
                        return String(pos.name || '').trim().toUpperCase() === name;
                    });

                    const previousGeometry = previous?.slot_geometry || {};
                    const squareDef = 'nomad_material_processing.general.SquareCuboid';

                    if (previousGeometry.m_def &&
                        previousGeometry.m_def !== squareDef) {
                        throw new Error(
                            'Position ' + name +
                            ' has a different original geometry. ' +
                            'Cannot replace it silently.'
                        );
                    }

                    const nextPosition = {
                        ...(previous || {}),
                        name,
                        x_position: (rho / 1000) * Math.cos(theta * Math.PI / 180),
                        y_position: -(rho / 1000) * Math.sin(theta * Math.PI / 180),
                        rho: rho / 1000,
                        theta: theta,
                        slot_geometry: {
                            width: size / 1000,
                            length: size / 1000
                        }
                    };
                    nextPosition.slot_geometry = {
                        ...previousGeometry,
                        ...nextPosition.slot_geometry,
                        m_def: squareDef
                    };
                    return nextPosition;
                }
            );

        data.number_of_positions =
            data.positions.length;

        // Preserve the existing physical holder lifecycle and additional tags.
        // A newly registered physical holder starts empty.
        data.tags = editorMode === 'edit'
            ? (Array.isArray(editorItem.data.tags) ? [...editorItem.data.tags] : [])
            : ['empty'];
}

    if (currentType === 'insert') {
        data.outer_geometry = readInsertGeometryUi(
            'Outer', data.outer_geometry
        );
        data.inner_geometry = readInsertGeometryUi(
            'Inner', data.inner_geometry
        );
        delete data.tags;
    }

    return data;
}

async function validateRecipeBeforeUpload(data) {
    // Validate the EXACT GUI payload with installed original NOMAD classes.
    // This is read-only; failure MUST prevent the following HTTP PUT.
    const response = await fetch('validate-recipe', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'Accept': 'application/json'},
        body: JSON.stringify({data: data})
    });
    const result = await response.json().catch(function() { return {}; });
    if (!response.ok || result.valid !== true || result.schema !== data.m_def) {
        const detail = result.detail || 'Original NOMAD archive validation failed.';
        throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
    }
    return result;
}

async function uploadArchive(uploadId, filename, data, overwrite) {
    if (currentType === 'processing_recipe') {
        await validateRecipeBeforeUpload(data);
    }
    const params = new URLSearchParams();
    params.append('file_name', filename);
    params.append('overwrite_if_exists', overwrite ? 'true' : 'false');
    params.append('trigger_processing', 'true');
    params.append('wait_for_processing', 'true');
    params.append('include_archive', 'true');

    const response = await fetch(
        nomadApiBase() + '/uploads/' + encodeURIComponent(uploadId) + '/raw/?' + params.toString(),
        {
            method:'PUT',
            headers:{'Content-Type':'application/json','Accept':'application/json'},
            body:JSON.stringify({data:data}, null, 2)
        }
    );
    if (!response.ok) throw new Error('Archive upload failed (' + response.status + ')');
    const result = await response.json();
    const errors = (((result || {}).processing || {}).entry || {}).errors || [];
    if (errors.length) throw new Error('NOMAD processing failed: ' + errors.join('; '));
    return result;
}



function showLibraryFeedback(level, message) {
    const anchor = document.getElementById('libraryStatus');
    if (!anchor) return;

    let notice = document.getElementById('libraryActionNotice');
    if (!notice) {
        notice = document.createElement('div');
        notice.id = 'libraryActionNotice';
        anchor.insertAdjacentElement('beforebegin', notice);
    }

    const success = level === 'success';
    notice.setAttribute('role', success ? 'status' : 'alert');
    notice.setAttribute('aria-live', success ? 'polite' : 'assertive');
    notice.style.cssText =
        'padding:12px 16px;margin:8px 0 14px;border-radius:8px;' +
        'font-weight:600;white-space:pre-wrap;' +
        (success
            ? 'background:#eaf6eb;color:#173b22;border:1px solid #6da778;'
            : 'background:#fff0f0;color:#a31919;border:1px solid #d76c6c;');
    notice.textContent = (success ? '✓ ' : '✕ ') + message;
}


async function saveEditor(event) {
    event.preventDefault();

    return window.PdiWriteFeedback.run(
        'library-save',
        'Saving library entry to NOMAD',
        ()=>saveEditorImpl(event),
        event.submitter||document.activeElement
    );
}

async function saveEditorImpl(event) {
    if (currentType === 'sample_cut') {
        event.preventDefault();
        throw new Error('Sample Cut is only available in Substrate Processing.');
    }
    event.preventDefault();
    const button = document.getElementById('saveEditorButton');
    const status = document.getElementById('editorStatus');
    const form = document.getElementById('editorForm');

    // Validate visible controls only. Hidden editor sections must not
    // silently block submission through native HTML validation.
    const invalid = Array.from(
        form.querySelectorAll('input, select, textarea')
    ).filter(function(input) {
        return !input.disabled &&
            input.getClientRects().length > 0 &&
            !input.checkValidity();
    });

    if (invalid.length) {
        const fields = invalid.map(function(input) {
            const label = input.closest('div')?.querySelector('label');
            return (label?.textContent || input.id ||
                input.className || 'Unknown field').trim() +
                ': ' + input.validationMessage;
        });
        status.style.color = '#a31919';
        status.textContent = 'Please check: ' + fields.join('; ');
        showLibraryFeedback('error', status.textContent);
        invalid[0].focus();
        return;
    }

    button.disabled = true;
    status.style.color = '';
    let uploadAccepted = false;
    try {
        // Original NOMAD sections without a verified EntryArchive.data root
        // must never reach the HTTP PUT path. This is an app-level safety
        // check; it does not introduce a schema, parser, or normalizer.
        const definition = currentDefinition();
        if (!definition || definition.write_supported !== true) {
            throw new Error((definition && definition.write_block_reason) ||
                'This NOMAD section cannot be uploaded safely. No changes were written.');
        }
        const data = editorArchiveData();
        let uploadId;
        let filename;
        let overwrite = false;

        if (editorMode === 'edit') {
            if (!editorItem || editorItem.published || !editorItem.uploadId || !editorItem.mainfile) {
                throw new Error('This item cannot be edited in place.');
            }

            for (const schema of definitionUsageSchemas()) {
                usageCatalogs[schema] = await queryEntriesBySchema(schema, false);
            }
            if (itemUsage(editorItem).locked) {
                throw new Error(
                    'This item is now referenced by NOMAD and is locked. ' +
                    'No changes were written.'
                );
            }
            if (currentType === 'holder') {
                await assertHolderGeometryNotChanged(editorItem);

                // Verify current NOMAD tags before overwriting the archive.
                const response = await fetch(
                    nomadApiBase() + '/entries/' +
                    encodeURIComponent(editorItem.entryId) + '/archive'
                );
                if (!response.ok) {
                    throw new Error('Could not verify physical holder tags.');
                }
                const result = await response.json();
                const latest = result?.data?.archive?.data ||
                    result?.archive?.data;
                if (!latest || latest.m_def !== data.m_def ||
                    latest.lab_id !== editorItem.data.lab_id) {
                    throw new Error('Physical holder identity verification failed.');
                }

                const snapshot = tags => JSON.stringify(
                    [...new Set(
                        (Array.isArray(tags) ? tags : [])
                            .filter(tag => typeof tag === 'string')
                    )].sort()
                );

                if (snapshot(latest.tags) !== snapshot(editorItem.data.tags)) {
                    throw new Error(
                        'Holder tags changed in NOMAD. Reload the Lab Library before editing.'
                    );
                }

                data.tags = Array.isArray(latest.tags)
                    ? [...latest.tags] : [];
            }

            uploadId = editorItem.uploadId;
            filename = editorItem.mainfile;
            overwrite = true;
            status.textContent = 'Saving changes...';
        } else {
            const latestItems = await queryEntriesBySchema(currentSchema());
            if (currentType === 'processing_recipe') {
                allProcessingCatalogs[currentSubtype] = latestItems;
            } else {
                currentItems = latestItems;
            }
            assertUniqueGeneratedId(data.lab_id);
            uploadId = document.getElementById('targetUpload').value;
            if (!uploadId) throw new Error('Select a target upload first.');
            filename = safeFilenamePart(data.lab_id) + '_' + timestampPart() + '.archive.yaml';
            status.textContent = 'Creating new ' + entityNoun() + '...';
        }


        await uploadArchive(uploadId, filename, data, overwrite);
        uploadAccepted = true;
        status.textContent = 'Saved successfully.';

        let reloaded = await loadCurrentType();
        let visible = reloaded && (
            editorMode === 'edit' ||
            currentItems.some(item => item.data?.lab_id === data.lab_id)
        );

        // Elasticsearch indexing may lag behind successful NOMAD processing.
        for (let attempt = 0; attempt < 3 && reloaded && !visible; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 700));
            reloaded = await loadCurrentType();
            visible = reloaded && currentItems.some(
                item => item.data?.lab_id === data.lab_id
            );
        }

        closeModal();

        if (!reloaded || !visible) {
            showLibraryFeedback(
                'error',
                'Saved to NOMAD, but the entry is not yet visible in the library. ' +
                'Please refresh the library before trying again.'
            );
        } else {
            showLibraryFeedback(
                'success',
                'Successfully saved to NOMAD: ' + data.lab_id
            );
        }

    } catch (error) {
        status.style.color = '#a31919';
        status.textContent = (uploadAccepted
            ? 'Saved to NOMAD, but a subsequent operation failed: '
            : 'Upload failed: ') + error.message;
        showLibraryFeedback('error', status.textContent);
    } finally {
        button.disabled = false;
    }
}

async function loadUploads() {
    const select = document.getElementById('targetUpload');
    const status = document.getElementById('uploadStatus');
    select.innerHTML = '<option value="">Loading uploads...</option>';
    try {
        const params = new URLSearchParams();
        params.append('roles','main_author');
        params.append('roles','coauthor');
        params.append('page_size','100');
        const response = await fetch(nomadApiBase() + '/uploads?' + params.toString());
        if (!response.ok) throw new Error('Upload request failed: ' + response.status);
        const result = await response.json();
        const uploads = (result.data || []).filter(function(upload) {
            return !upload.published && !upload.is_processing;
        });
        select.innerHTML = '<option value="">Select target upload...</option>';
        uploads.forEach(function(upload) {
            const option = document.createElement('option');
            option.value = upload.upload_id;
            option.textContent = (upload.upload_name || 'Unnamed upload') + ' — ' + upload.upload_id;
            select.appendChild(option);
        });
        status.textContent = uploads.length + ' writable unpublished upload(s) available.';
    } catch (error) {
        select.innerHTML = '<option value="">Could not load uploads</option>';
        status.textContent = 'Error: ' + error.message;
    }
}

function populateStaticControls() {
    ['holderSize','insertOuterSize','insertInnerSize'].forEach(function(id) {
        fillSizeSelect(id, true);
    });

    attachSizeToggle('holderSize','holderCustomSizeWrap');
    attachSizeToggle('insertOuterSize','insertOuterCustomWrap');
    attachSizeToggle('insertInnerSize','insertInnerCustomWrap');

    const override = document.getElementById('overrideIdEnabled');
    const customId = document.getElementById('overrideIdValue');

    override.addEventListener('change', function() {
        document.getElementById('overrideIdField')
            .classList.toggle('hidden', !override.checked);

        if (override.checked && !customId.value.trim()) {
            try {
                customId.value = validateLibraryId(
                    automaticGeneratedId()
                );
            } catch (error) {
                customId.value = '';
            }
        }

        updateGeneratedId();

        if (override.checked) {
            customId.focus();
            customId.select();
        }
    });

    customId.addEventListener('input', updateGeneratedId);

    ['holderMaterial','holderNumber','insertNumber','insertFamily'].forEach(function(id) {
        document.getElementById(id).addEventListener('input', function() {
            if (id === 'insertFamily') {
                document.getElementById('insertFamilyCustomWrap').classList.toggle(
                    'hidden',
                    document.getElementById('insertFamily').value !== 'CUSTOM'
                );

                const custom = document.getElementById(
                    'insertFamilyCustom'
                );

                if (
                    document.getElementById('insertFamily').value === 'CUSTOM' &&
                    !custom.value.trim()
                ) {
                    custom.value = 'OTHER';
                }
            }
            updateGeneratedId();
        });
    });

    ['holderCustomSize','insertOuterCustom','insertInnerCustom','insertFamilyCustom'].forEach(function(id) {
        document.getElementById(id).addEventListener('input', updateGeneratedId);
    });
}

async function initialise() {
    populateStaticControls();

    document.getElementById('librarySearch').addEventListener('input', renderLibrary);
    document.getElementById('closeModalButton').addEventListener('click', closeModal);
    document.getElementById('cancelEditorButton').addEventListener('click', closeModal);
    const editorForm = document.getElementById('editorForm');
    editorForm.noValidate = true;
    editorForm.addEventListener('submit', saveEditor);
    document.getElementById('addHolderPositionButton').addEventListener('click', function() {
        addHolderPosition({name:''});
    });
    document.getElementById('modalBackdrop').addEventListener('click', function(event) {
        if (event.target === event.currentTarget) closeModal();
    });

    try {
        await loadLibraryTypes();
        renderTypeTabs();
        renderSubtypeTabs();
        await Promise.all([loadCurrentType(), loadUploads()]);
    } catch (error) {
        document.getElementById('libraryStatus').textContent = 'Error: ' + error.message;
    }
}

let libraryRefreshPromise = null;
let libraryRefreshDeferred = false;

function refreshLibraryData() {
    if (libraryRefreshPromise) {
        return libraryRefreshPromise;
    }

    const modal = document.getElementById('modalBackdrop');

    if (modal && !modal.classList.contains('hidden')) {
        libraryRefreshDeferred = true;
        return Promise.resolve();
    }

    libraryRefreshDeferred = false;

    libraryRefreshPromise = (async function() {
        const upload = document.getElementById('targetUpload');
        const oldUpload = upload.value;

        await loadLibraryTypes();


        renderTypeTabs();
        renderSubtypeTabs();

        await Promise.all([
            loadCurrentType(),
            loadUploads()
        ]);

        if (Array.from(upload.options).some(function(opt) {
            return opt.value === oldUpload;
        })) {
            upload.value = oldUpload;
        }
    })().finally(function() {
        libraryRefreshPromise = null;
    });

    return libraryRefreshPromise;
}

window.addEventListener('message', function(event) {
    if (event.origin !== window.location.origin ||
        event.source !== window.parent ||
        !event.data ||
        event.data.type !== 'pdi-lab:resume') {
        return;
    }

    refreshLibraryData().catch(function(error) {
        console.error('Lab Library refresh failed:', error);
    });
});

document.addEventListener('DOMContentLoaded', function() {
    initialise().finally(function() {
        if (
            new URLSearchParams(window.location.search)
                .get('pdi_lab') === '1' &&
            window.parent !== window
        ) {
            window.parent.postMessage(
                {type: 'pdi-lab:ready', app: 'library'},
                window.location.origin
            );
        }
    });
});


// Centralized Lab Library error presentation
(function () {
    const errorPattern =
        /^(error\b|please check\b|could not\b|cannot\b|failed\b|unable\b|invalid\b|missing\b|parent archive unavailable\b|cut upload attempted\b|no writable\b)/i;

    function initialize() {
        const style = document.createElement('style');
        style.textContent = `
            .lab-library-error {
                color: #c62828 !important;
                font-weight: 600;
            }
            @media (prefers-color-scheme: dark) {
                .lab-library-error {
                    color: #ff7070 !important;
                }
            }
        `;
        document.head.appendChild(style);

        function updateErrors() {
            document.querySelectorAll(
                '.status, #cutParentDetails'
            ).forEach(function (element) {
                const message = element.textContent.trim();
                element.classList.toggle(
                    'lab-library-error',
                    errorPattern.test(message)
                );
            });
        }

        const observer = new MutationObserver(updateErrors);
        observer.observe(document.body, {
            subtree: true,
            childList: true,
            characterData: true
        });

        document.addEventListener('invalid', function (event) {
            const field = event.target;
            if (!field.closest || !field.closest('#editorForm')) return;

            const status = document.getElementById('editorStatus');
            if (!status) return;

            const label = field.labels?.[0]?.textContent.trim()
                || field.id || 'Field';

            status.textContent =
                'Error: ' + label + ': ' +
                (field.validationMessage || 'Invalid value.');

            status.classList.add('lab-library-error');
        }, true);

        updateErrors();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialize, {
            once: true
        });
    } else {
        initialize();
    }
})();
