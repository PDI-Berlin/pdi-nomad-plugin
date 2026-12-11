// FIX: this used to guess the deployment base path by searching
// window.location.pathname for '/gui/' or '/dashboards/'. That breaks when
// the page is loaded in a context where neither substring appears in the
// URL (e.g. embedded inside NOMAD GUI v2), silently sending every API call
// to the wrong, unprefixed URL (404). The backend now injects the real
// base path as window.NOMAD_API_BASE (see new_mbe_experiment/app.py);
// prefer that, and only fall back to the old URL-guessing if missing.
function nomadApiBase() {
    if (window.NOMAD_API_BASE) {
        return window.NOMAD_API_BASE;
    }

    const pathname = window.location.pathname;
    const markers = ['/gui/', '/dashboards/'];

    for (const marker of markers) {
        const index = pathname.indexOf(marker);

        if (index >= 0) {
            return (
                pathname.slice(0, index) +
                '/api/v1'
            );
        }
    }

    return '/api/v1';
}


const experimentState = {
    growthRunId: '',
    holder: null,
    positions: {},
    // UI planning data. This is not a new NOMAD metainfo quantity.
    nominalLayers: [{composition: '', thicknessNm: '', dopant: '', notes: ''}]
};

// Layer 1 is mandatory. The unmodified ExperimentMbePDI normalizer creates it.
// Additional ThinFilmMbe entries must be attached after its processing completes.
// Nothing in the local layer plan is silently written into original PDI quantities.


async function loadTreatmentHistoryEntries() {
    const definitions = [
        {type:'cleaning', label:'Cleaning', processSchema:'nomad_material_processing.general.Cleaning', recipeSchema:'nomad_material_processing.general.CleaningRecipe'},
        {type:'annealing', label:'Annealing', processSchema:'nomad_material_processing.general.Annealing', recipeSchema:'nomad_material_processing.general.AnnealingRecipe'},
        {type:'etching', label:'Etching', processSchema:'nomad_material_processing.general.Etching', recipeSchema:'nomad_material_processing.general.EtchingRecipe'},
        {type:'backside_coating', label:'Backside Coating', processSchema:'pdi_nomad_plugin.general.schema.BackSideCoatingPDI', recipeSchema:'pdi_nomad_plugin.general.schema.BackSideCoatingRecipePDI'}
    ];
    const treatments = [];
    for (const definition of definitions) {
        const recipes = await PdiSampleLifecycle.query(nomadApiBase(), definition.recipeSchema, PdiSampleLifecycle.fields(['name','lab_id']), false);
        const recipeNames = new Map(recipes.map(function(recipe) {
            const d = recipe.data || {};
            return [recipe.entry_id, d.name || d.lab_id || recipe.entry_name || recipe.entry_id];
        }));
        const entries = await PdiSampleLifecycle.query(nomadApiBase(), definition.processSchema, PdiSampleLifecycle.treatmentFields, false);
        for (const entry of entries) {
            const data = entry.data || {};
            const recipeRef = referenceValue(data.recipe);
            const recipeId = entryIdFromReference(recipeRef);
            treatments.push({
                entryId:entry.entry_id, uploadId:entry.upload_id,
                entryName:entry.entry_name || entry.entry_id,
                type:definition.type, label:definition.label,
                recipeName:recipeNames.get(recipeId) || '', data:data
            });
        }
    }
    return treatments;
}

function treatmentReferencesSubstrate(treatment, substrateEntryId) {
    if (!treatment || !treatment.data || !substrateEntryId) {
        return false;
    }

    // Only the original Process.samples[].reference relationship is verified.
    const samples = treatment.data.samples || [];
    return samples.some(function(sample) {
        return referenceEntryId(sample && sample.reference) === substrateEntryId;
    });
}

function nomadArchiveReference(
    uploadId,
    entryId
) {

    if (!uploadId || !entryId) {
        throw new Error(
            'uploadId and entryId are required ' +
            'for a NOMAD archive reference.'
        );
    }

    return (
        '../uploads/' +
        uploadId +
        '/archive/' +
        entryId +
        '#data'
    );
}


function treatmentDate(
    treatment
) {

    const data =
        treatment.data || {};

    return (
        data.datetime ||
        data.starting_time ||
        data.start_time ||
        data.ending_time ||
        ''
    );
}


async function loadTreatmentRecipes() {
    // Existing NOMAD recipes; unsupported local coating/cutting schemas are not queried.
    const types = [
        {type:'cleaning', schema:'nomad_material_processing.general.CleaningRecipe'},
        {type:'annealing', schema:'nomad_material_processing.general.AnnealingRecipe'},
        {type:'etching', schema:'nomad_material_processing.general.EtchingRecipe'}
    ];
    const recipeQuery = {owner: 'visible'};
    const recipes = [];
    for (const type of types) {
        const entries = await queryEntriesBySchema(type.schema, 500, ['entry_id','entry_name','data'], recipeQuery);
        entries.forEach(function(entry) {
            const data = entry.data || {};
            recipes.push({
                entryId: entry.entry_id, name:data.name || entry.entry_name || entry.entry_id,
                type:type.type, schema:type.schema
            });
        });
    }
    return recipes;
}


// FIX: was POSTing to /entries/query with required.include containing
// data.* paths (e.g. 'data.lab_id'), which /entries/query rejects with a
// 422 (it only serves indexed doc quantities, not archive content). Reuses
// the already-fixed queryEntriesBySchema(), which talks to
// /entries/archive/query instead and returns the same entry shape.
let sampleLifecycle;
async function loadSubstrates() {
    sampleLifecycle = await PdiSampleLifecycle.load(nomadApiBase());
    return sampleLifecycle.samples;
}


async function loadHolders() {
    return await queryEntriesBySchema(
        'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI',
        500, ['entry_id','upload_id','entry_name','data']);
}


let substrateCatalogState = [];
let treatmentHistoryState = [];
let treatmentHistoryIndex = new Map();


function substrateStatus(substrate) {

    if (substrate.grown) {
        return 'grown';
    }

    if (substrate.processed) {
        return 'processed';
    }

    if (substrate.asDelivered) {
        return 'as_delivered';
    }

    return '';
}


function uniqueSorted(values) {

    return Array.from(
        new Set(
            values.filter(Boolean)
        )
    ).sort(
        function(a, b) {
            return a.localeCompare(b);
        }
    );
}


function fillFilterSelect(
    elementId,
    values
) {

    const select =
        document.getElementById(
            elementId
        );

    const previousValue =
        select.value;

    select.innerHTML =
        '<option value="">All</option>';

    uniqueSorted(values).forEach(
        function(value) {

            const option =
                document.createElement(
                    'option'
                );

            option.value = value;
            option.textContent = value;

            select.appendChild(option);
        }
    );

    if (
        Array.from(select.options).some(
            function(option) {
                return (
                    option.value ===
                    previousValue
                );
            }
        )
    ) {
        select.value =
            previousValue;
    }
}


function updateSubstrateFilters() {

    fillFilterSelect(
        'filterMaterial',
        substrateCatalogState.map(
            function(substrate) {
                return substrate.material;
            }
        )
    );

    fillFilterSelect(
        'filterBatch',
        substrateCatalogState
            .flatMap(function(substrate) {
                return [
                    substrate.crystalId,
                    substrate.chargeId
                ];
            })
    );

    fillFilterSelect(
        'filterOrientation',
        substrateCatalogState.map(
            function(substrate) {
                return substrate.orientation;
            }
        )
    );

    fillFilterSelect(
        'filterOffcut',
        substrateCatalogState.map(
            function(substrate) {
                return substrate.offcut;
            }
        )
    );

    fillFilterSelect(
        'filterDirection',
        substrateCatalogState.map(
            function(substrate) {
                return substrate.offcutDirection;
            }
        )
    );
}


function cutParentEntryIds() {
    return sampleLifecycle?.consumed || new Set();
}

function substrateHasBeenCut(substrate) {
    if (
        !substrate ||
        !substrate.entryId
    ) {
        return false;
    }

    return cutParentEntryIds().has(
        substrate.entryId
    );
}


function filteredSubstrates() {

    const cutParents = cutParentEntryIds();
    const search =
        document.getElementById(
            'substrateSearch'
        ).value
            .trim()
            .toLowerCase();

    const material =
        document.getElementById(
            'filterMaterial'
        ).value;

    const batch =
        document.getElementById(
            'filterBatch'
        ).value;

    const orientation =
        document.getElementById(
            'filterOrientation'
        ).value;

    const offcut =
        document.getElementById(
            'filterOffcut'
        ).value;

    const direction =
        document.getElementById(
            'filterDirection'
        ).value;

    const status =
        document.getElementById(
            'filterStatus'
        ).value;


    const backcoatingFilter =
        document.getElementById('filterBackcoating').value;

    return substrateCatalogState.filter(
        function(substrate) {
                if (backcoatingFilter === 'yes' && !substrate.backCoated)
                    return false;
                if (backcoatingFilter === 'no' && substrate.backCoated)
                    return false;


            // Grown substrates cannot be assigned to a new MBE holder.
            if (!substrate.available || cutParents.has(substrate.entryId)) return false;

            const searchable = [
                substrate.labId,
                substrate.entryName,
                substrate.material,
                substrate.supplierId,
                substrate.crystalId,
                substrate.chargeId,
                substrate.orientation,
                substrate.offcut,
                substrate.offcutDirection
            ]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();


            if (
                search &&
                !searchable.includes(search)
            ) {
                return false;
            }

            if (
                material &&
                substrate.material !==
                material
            ) {
                return false;
            }

            if (
                batch &&
                substrate.crystalId !== batch &&
                substrate.chargeId !== batch
            ) {
                return false;
            }

            if (
                orientation &&
                substrate.orientation !==
                orientation
            ) {
                return false;
            }

            if (
                offcut &&
                substrate.offcut !==
                offcut
            ) {
                return false;
            }

            if (
                direction &&
                substrate.offcutDirection !==
                direction
            ) {
                return false;
            }

            if (
                status &&
                substrateStatus(
                    substrate
                ) !== status
            ) {
                return false;
            }

            return true;
        }
    );
}


function selectSubstrate(
    substrate
) {

    const position =
        getActivePosition();

    if (
        !position ||
        position.position_usage !==
        'substrate'
    ) {
        return;
    }


    if (substrateHasBeenCut(substrate)) {
        throw new Error(
            'Substrate ' + (substrate.labId || substrate.entryId) +
            ' has been cut into child samples and is no longer physically available.'
        );
    }

    const oldEntryId =
        position.substrate
            ? position.substrate.entryId
            : null;


    /*
     * Treatments already queued for another
     * substrate must not follow a replacement
     * substrate accidentally.
     */
    if (
        oldEntryId &&
        oldEntryId !== substrate.entryId
    ) {
        position.pendingTreatments = [];
    }


    position.substrate = {
        entryId:
            substrate.entryId,
        uploadId:
            substrate.uploadId,
        entryName:
            substrate.entryName,
        labId:
            substrate.labId,
        parentSample:
            substrate.parentSample,
        material:
            substrate.material,
        supplierId:
            substrate.supplierId,
        crystalId:
            substrate.crystalId,
        chargeId:
            substrate.chargeId,
        polishing:
            substrate.polishing,
        orientation:
            substrate.orientation,
        offcut:
            substrate.offcut,
        offcutDirection:
            substrate.offcutDirection,
        geometry:
            substrate.geometry || null,
        asDelivered:
            substrate.asDelivered,
        processed:
            substrate.processed,
        grown:
            substrate.grown
    };


    renderHolder();
    renderSubstrateResults();
    renderTreatmentQueue();
    updateStatePreview();
}


function reservedHolderResources(exceptPositionName) {
    const result = {
        substrates: new Set(),
        inserts: new Set(),
        unverified: []
    };

    // Unsaved assignments on the currently selected physical holder.
    Object.entries(experimentState.positions || {}).forEach(
        function([name, position]) {
            if (name === exceptPositionName) return;

            if (position.substrate && position.substrate.entryId) {
                result.substrates.add(String(position.substrate.entryId));
            }
            if (position.insertReduction && position.insertReduction.entryId) {
                result.inserts.add(String(position.insertReduction.entryId));
            }
        }
    );

    // Persisted occupancy on other physical holders.
    const catalog = holderCatalogState;
    if (!catalog || !Array.isArray(catalog.holders)) return result;

    const selectedPhysicalId = experimentState.holder
        ? experimentState.holder.entryId : null;

    catalog.holders.forEach(function(physical) {
        if (physical.entry_id === selectedPhysicalId) return;

        const state = holderWorkflowStatus(physical.data || {});
        if (state === 'empty') return;

        const snapshot = catalog.currentByPhysical &&
            catalog.currentByPhysical.get(physical.entry_id);

        if (!snapshot || !Array.isArray((snapshot.data || {}).positions)) {
            if (state === 'filled' || state === 'grown') {
                result.unverified.push(
                    (physical.data || {}).lab_id || physical.entry_id
                );
            }
            return;
        }

        // Unknown holders with a historical loadout are treated
        // conservatively until their physical status is confirmed.
        snapshot.data.positions.forEach(function(position) {
            const substrateId = entryIdFromReference(
                referenceValue(position.substrate)
            );
            const insertId = entryIdFromReference(
                referenceValue(position.insert_reduction)
            );
            if (substrateId) {
                result.substrates.add(substrateId);
                if (sampleLifecycle) {
                    for (const id of sampleLifecycle.growthDescendants.get(substrateId) || []) {
                        result.substrates.add(id);
                    }
                }
            }
            if (insertId) result.inserts.add(insertId);
        });
    });

    return result;
}


function assertUniqueHolderAssignments() {
    Object.entries(experimentState.positions || {}).forEach(
        function([name, position]) {
            const reserved = reservedHolderResources(name);

            if (reserved.unverified.length) {
                throw new Error(
                    'Occupancy could not be verified for holder(s): ' +
                    reserved.unverified.join(', ')
                );
            }

            const substrateId = position.substrate &&
                position.substrate.entryId;
            const insertId = position.insertReduction &&
                position.insertReduction.entryId;

            if (position.substrate && !substrateId) {
                throw new Error('Missing substrate entry ID at ' + name);
            }
            if (position.insertReduction && !insertId) {
                throw new Error('Missing insert entry ID at ' + name);
            }
            if (substrateId && substrateHasBeenCut({entryId: substrateId})) {
                throw new Error('Cut parent substrate cannot be assigned: ' + name);
            }
            if (substrateId && reserved.substrates.has(String(substrateId))) {
                throw new Error('Substrate already assigned elsewhere: ' + name);
            }
            if (insertId && reserved.inserts.has(String(insertId))) {
                throw new Error('Insert already assigned elsewhere: ' + name);
            }
        }
    );
}


function renderSubstrateResults() {

    const container =
        document.getElementById(
            'substrateResults'
        );

    container.innerHTML = '';


    const position =
        getActivePosition();

    if (
        !position ||
        position.position_usage !==
        'substrate'
    ) {

        const message =
            document.createElement('p');

        message.className = 'small';

        message.style.padding = '10px';

        message.textContent =
            'Select a substrate holder position first.';

        container.appendChild(
            message
        );

        return;
    }


    const substrateNameCollator =
        new Intl.Collator(
            undefined,
            {
                numeric: true,
                sensitivity: 'base'
            }
        );

    const occupied = reservedHolderResources(
        experimentState.activePositionName
    );

    const substrates =
        filteredSubstrates()
            .filter(
                function(substrate) {
                    return substrate.sampleType === (position.sampleType || position.substrate?.sampleType || 'substrate') &&
                        !occupied.unverified.length &&
                        !occupied.substrates.has(String(substrate.entryId)) &&
                        substrateFitsPosition(
                            substrate,
                            position
                        );
                }
            )
            .sort(
                function(a, b) {
                    const aName =
                        a.labId ||
                        a.entryName ||
                        a.entryId ||
                        '';

                    const bName =
                        b.labId ||
                        b.entryName ||
                        b.entryId ||
                        '';

                    return substrateNameCollator.compare(
                        aName,
                        bName
                    );
                }
            );


    if (substrates.length === 0) {

        const message =
            document.createElement('p');

        message.className = 'small';

        message.style.padding = '10px';

        const type = position.sampleType || position.substrate?.sampleType;
        message.textContent = type === 'growth_sample'
            ? 'No matching available Samples with linked Growth Run found.'
            : type === 'thin_film_stack'
                ? 'No matching available Thin Film Stacks found.'
                : 'No matching available substrates found.';

        container.appendChild(
            message
        );

        return;
    }


    substrates.forEach(
        function(substrate) {

            const row =
                document.createElement(
                    'div'
                );

            row.className =
                'substrate-result';


            if (
                position.substrate &&
                position.substrate.entryId ===
                substrate.entryId
            ) {
                row.style.background =
                    '#eef4fb';
            }


            const title =
                document.createElement(
                    'div'
                );

            title.style.fontWeight =
                'bold';

            title.textContent =
                substrate.labId ||
                substrate.entryName ||
                substrate.entryId;

            row.appendChild(title);


            const details =
                document.createElement(
                    'div'
                );

            details.className =
                'small';

            const parts = [
                substrate.material,
                substrate.orientation,
                substrate.offcut,
                substrate.offcutDirection,
                substrateStatus(
                    substrate
                )
            ].filter(Boolean);

            details.textContent =
                parts.join(' | ');

            row.appendChild(details);


            row.addEventListener(
                'click',
                function() {
                    selectSubstrate(
                        substrate
                    );
                }
            );


            container.appendChild(
                row
            );
        }
    );
}



// Original CrystallineSubstrate payloads from Substrate Intake, without local quantities.
function originalMbeSubstrateFields(data) {
    const components = Array.isArray(data.components) ? data.components : [];
    const first = components[0] || {};
    const formula = String(((first.pure_substance || {}).molecular_formula) || '').trim();
    const crystal = data.crystal_properties || {};
    const direction = ((crystal.surface_orientation || {}).hkl_reciprocal) || {};
    const indices = ['h_index','k_index','l_index'];
    const orientation = indices.every(function(k) {return direction[k] !== undefined && direction[k] !== null;})
        ? indices.map(function(k) {return direction[k];}).join(' ') : '';
    const miscut = (crystal.miscut || {}).cartesian_miscut || {};
    const ref = (miscut.reference_orientation || {});
    const tilt = Number(ref.angle);
    const direct = ref.hkl_reciprocal || {};
    const offcut = ref.angle !== undefined && Number.isFinite(tilt) ? String(tilt) + '°' : '';
    const offcutDirection = indices.every(function(k) {return direct[k] !== undefined && direct[k] !== null;})
        ? indices.map(function(k) {return direct[k];}).join(' ') : '';
    const crystalId = String(data.crystal_id || '').trim();
    const chargeId = String(data.charge_id || '').trim();
    return {
        formula:formula, material:formula, orientation:orientation, offcut:offcut,
        offcutDirection:offcutDirection,
        crystalId:crystalId,
        chargeId:chargeId
    };
}

async function initialiseSubstrates() {
    const container = document.getElementById('substrateResults');
    container.innerHTML = '<p class="small" style="padding:10px;">Loading substrates...</p>';
    try {
        const entries = await loadSubstrates();

        substrateCatalogState = entries.map(function(entry) {
            const data = entry.data || {};
            const fields = originalMbeSubstrateFields(sampleLifecycle.rootFields(entry));
            return {
                entryId:entry.entry_id, uploadId:entry.upload_id,
                entryName:entry.entry_name || entry.entry_id,
                labId:data.lab_id || data.name || entry.entry_name || entry.entry_id,
                sampleType:sampleLifecycle.sampleCategory(entry) === 'growth_sample'
                    ? 'growth_sample'
                    : data.m_def === PdiSampleLifecycle.STACK ? 'thin_film_stack' : 'substrate',
                available:sampleLifecycle.available(entry) &&
                    (data.m_def !== PdiSampleLifecycle.STACK ||
                        Boolean(sampleLifecycle.byId.get(PdiSampleLifecycle.refId(data.substrate)))),
                parentSample:data.parent_sample || null, material:fields.material, formula:fields.formula,
                supplierId:data.supplier_id || '', crystalId:fields.crystalId, chargeId:fields.chargeId,
                polishing:'', orientation:fields.orientation, offcut:fields.offcut,
                offcutDirection:fields.offcutDirection,
                asDelivered:data.as_delivered === true,
                processed:data.processed === true,
                grown:data.grown === true ||
                    (Array.isArray(data.tags) && data.tags.includes('grown')),
                backCoated:Array.isArray(data.tags) &&
                    data.tags.includes('backcoated'),
                geometry:sampleLifecycle.rootFields(entry).geometry || null
            };
        });
        updateSubstrateFilters();
        renderSubstrateResults();
    } catch (error) {
        console.error(error);
        container.innerHTML = '<p class="small" style="padding:10px;">Could not load original NOMAD substrates.</p>';
        throw error;
    }
}


function initialiseSubstrateFilterEvents() {
    document.getElementById('filterBackcoating')
        .addEventListener('change', renderSubstrateResults);


    document.getElementById(
        'substrateSearch'
    ).addEventListener(
        'input',
        renderSubstrateResults
    );


    [
        'filterMaterial',
        'filterBatch',
        'filterOrientation',
        'filterOffcut',
        'filterDirection',
        'filterStatus'
    ].forEach(
        function(elementId) {

            document.getElementById(
                elementId
            ).addEventListener(
                'change',
                renderSubstrateResults
            );
        }
    );
}


function treatmentProcessSchema(type) {

    const schemas = {
        cleaning:
            'nomad_material_processing.general.Cleaning',
        annealing:
            'nomad_material_processing.general.Annealing',
        etching:
            'nomad_material_processing.general.Etching',
        // Back-side coating is disabled: no verified original schema exists.
    };

    return schemas[type] || null;
}


function safeTreatmentPart(value) {

    return String(value || '')
        .trim()
        .replace(/\s+/g, '_')
        .replace(/[^A-Za-z0-9._-]/g, '');
}


function treatmentArchiveData(
    substrate,
    treatment
) {

    const processSchema =
        treatmentProcessSchema(
            treatment.type
        );

    if (!processSchema) {
        throw new Error(
            'Unsupported treatment type: ' +
            treatment.type
        );
    }

    if (
        !substrate.uploadId ||
        !substrate.entryId
    ) {
        throw new Error(
            'Selected substrate has no complete ' +
            'NOMAD reference.'
        );
    }

    if (
        !treatment.recipeUploadId ||
        !treatment.entryId
    ) {
        throw new Error(
            'Treatment recipe has no complete ' +
            'NOMAD reference: ' +
            treatment.name
        );
    }


    let datetime;

    if (treatment.datetime) {
        datetime =
            new Date(
                treatment.datetime
            ).toISOString();
    } else {
        datetime =
            new Date().toISOString();
    }


    const data = {
        m_def:
            processSchema,

        name:
            (
                substrate.labId ||
                substrate.entryName ||
                substrate.entryId
            ) +
            ' - ' +
            treatment.name,

        datetime:
            datetime,

        samples: [
            {
                name:
                    substrate.labId ||
                    substrate.entryName ||
                    substrate.entryId,

                reference:
                    nomadArchiveReference(
                        substrate.uploadId,
                        substrate.entryId
                    )
            }
        ],

        recipe:
            nomadArchiveReference(
                treatment.recipeUploadId,
                treatment.entryId
            )
    };


    if (treatment.notes) {
        data.description =
            treatment.notes;
    }


    return data;
}


function treatmentFilename(
    substrate,
    treatment,
    index
) {

    const substrateName =
        safeTreatmentPart(
            substrate.labId ||
            substrate.entryName ||
            substrate.entryId
        );

    const type =
        safeTreatmentPart(
            treatment.type
        );

    const time =
        new Date()
            .toISOString()
            .replace(/[-:TZ.]/g, '')
            .slice(0, 14);


    return (
        substrateName +
        '_' +
        type +
        '_' +
        time +
        '_' +
        String(index + 1) +
        '.archive.yaml'
    );
}


async function uploadTreatmentArchive() {
    throw new Error(
        'Treatment uploads from New MBE Experiment are disabled. ' +
        'Use the dedicated Sample Processing app and original NOMAD process schemas.'
    );
}


async function savePendingTreatments() {

    const position =
        getActivePosition();

    const status =
        document.getElementById(
            'treatmentSaveStatus'
        );

    const button =
        document.getElementById(
            'saveTreatmentsButton'
        );


    if (
        !position ||
        position.position_usage !==
        'substrate' ||
        !position.substrate
    ) {
        status.textContent =
            'Select a substrate first.';
        return;
    }


    const treatments =
        position.pendingTreatments || [];


    if (treatments.length === 0) {
        status.textContent =
            'No pending treatments to save.';
        return;
    }


    const substrate =
        position.substrate;

    const uploadId =
        document.getElementById(
            'targetUpload'
        ).value;


    if (!uploadId) {
        status.textContent =
            'Select a target upload first.';
        return;
    }


    button.disabled = true;

    const savedTreatments = [];


    try {

        for (
            let index = 0;
            index < treatments.length;
            index++
        ) {

            const treatment =
                treatments[index];

            status.textContent =
                'Saving treatment ' +
                String(index + 1) +
                ' of ' +
                String(treatments.length) +
                ': ' +
                treatment.name +
                '...';


            const data =
                treatmentArchiveData(
                    substrate,
                    treatment
                );

            const filename =
                treatmentFilename(
                    substrate,
                    treatment,
                    index
                );


            await uploadTreatmentArchive(
                uploadId,
                filename,
                data
            );


            savedTreatments.push(
                treatment
            );
        }


        position.pendingTreatments =
            treatments.filter(
                function(treatment) {
                    return (
                        !savedTreatments.includes(
                            treatment
                        )
                    );
                }
            );


        renderTreatmentQueue();
        updateStatePreview();


        status.textContent =
            String(savedTreatments.length) +
            ' treatment(s) saved. ' +
            'NOMAD processing was triggered.';


        /*
         * Reload the history query. Depending on NOMAD
         * processing time, newly written entries may not
         * be indexed immediately.
         */
        try {

            treatmentHistoryState =
                await loadTreatmentHistoryEntries();
            treatmentHistoryIndex = PdiSampleLifecycle.indexTreatments(treatmentHistoryState);

            renderTreatmentHistory();

        } catch (historyError) {

            console.warn(
                'Treatment history refresh failed:',
                historyError
            );
        }

    } catch (error) {

        /*
         * Keep treatments that were not saved.
         * Treatments already uploaded are removed from
         * the pending queue to avoid duplicate writes.
         */
        position.pendingTreatments =
            treatments.filter(
                function(treatment) {
                    return (
                        !savedTreatments.includes(
                            treatment
                        )
                    );
                }
            );

        renderTreatmentQueue();
        updateStatePreview();

        status.textContent =
            'Error after saving ' +
            String(savedTreatments.length) +
            ' treatment(s): ' +
            error.message;

    } finally {

        button.disabled =
            false;
    }
}


function initialiseTreatmentSaveControls() {

    if (
        document.getElementById(
            'saveTreatmentsButton'
        )
    ) {
        return;
    }


    const editor =
        document.querySelector(
            '.treatment-editor'
        );

    if (!editor) {
        console.warn(
            'Treatment editor not found.'
        );
        return;
    }


    const button =
        document.createElement(
            'button'
        );

    button.id =
        'saveTreatmentsButton';

    button.type =
        'button';

    button.className =
        'primary';

    button.style.marginTop =
        '12px';

    button.style.width =
        '100%';

    button.textContent =
        'Save treatments to NOMAD';

    button.addEventListener(
        'click',
        savePendingTreatments
    );


    const status =
        document.createElement(
            'p'
        );

    status.id =
        'treatmentSaveStatus';

    status.className =
        'small';

    status.textContent =
        'Treatments will be saved to the ' +
        'selected target upload.';


    editor.appendChild(
        button
    );

    editor.appendChild(
        status
    );
}


async function initialiseTreatmentRecipes() {

    const select =
        document.getElementById(
            'treatmentRecipeSelect'
        );

    const button =
        document.getElementById(
            'addTreatmentButton'
        );

    select.innerHTML =
        '<option value="">Loading treatment recipes...</option>';

    button.disabled = true;

    try {

        const recipes =
            await loadTreatmentRecipes();

        select.innerHTML =
            '<option value="">Select treatment recipe...</option>';


        const groups = {
            cleaning: 'Cleaning',
            annealing: 'Annealing',
            etching: 'Etching'
        };


        Object.keys(groups).forEach(
            function(type) {

                const recipesOfType =
                    recipes.filter(
                        function(recipe) {
                            return (
                                recipe.type ===
                                type
                            );
                        }
                    );

                if (
                    recipesOfType.length === 0
                ) {
                    return;
                }


                const group =
                    document.createElement(
                        'optgroup'
                    );

                group.label =
                    groups[type];


                recipesOfType.forEach(
                    function(recipe) {

                        const option =
                            document.createElement(
                                'option'
                            );

                        option.value =
                            recipe.entryId;

                        option.textContent =
                            recipe.name;

                        option.dataset.recipeType =
                            recipe.type;

                        option.dataset.recipeSchema =
                            recipe.schema;
                        option.dataset.recipeUploadId =
                            recipe.uploadId || '';

                        group.appendChild(
                            option
                        );
                    }
                );


                select.appendChild(
                    group
                );
            }
        );


        if (select.dataset.refreshHandlersInstalled !== '1') {
            select.addEventListener('change', function() {
                button.disabled = !select.value;
            });

            button.addEventListener('click', addTreatmentToQueue);
            select.dataset.refreshHandlersInstalled = '1';
        }

    } catch (error) {

        console.error(error);

        select.innerHTML =
            '<option value="">Could not load treatment recipes</option>';

        button.disabled = true;
    }
}


const TARGET_UPLOAD_STORAGE_KEY =
    'new_mbe_target_upload';


function installTargetUploadPersistence() {
    const select =
        document.getElementById(
            'targetUpload'
        );

    if (
        !select ||
        select.dataset.persistenceInstalled === '1'
    ) {
        return;
    }

    select.dataset.persistenceInstalled = '1';

    select.addEventListener(
        'change',
        function() {
            if (select.value) {
                sessionStorage.setItem(
                    TARGET_UPLOAD_STORAGE_KEY,
                    select.value
                );
            } else {
                sessionStorage.removeItem(
                    TARGET_UPLOAD_STORAGE_KEY
                );
            }
        }
    );
}


function restoreTargetUploadSelection() {
    const select =
        document.getElementById(
            'targetUpload'
        );

    if (!select) {
        return;
    }

    const saved =
        sessionStorage.getItem(
            TARGET_UPLOAD_STORAGE_KEY
        );

    if (
        saved &&
        Array.from(select.options).some(
            function(option) {
                return option.value === saved;
            }
        )
    ) {
        select.value = saved;
    }
}


function updateEmptyHolderButton() {
    const button = document.getElementById('emptyHolderButton');
    if (button) {
        button.textContent = 'Empty Holder';
        delete button.dataset.confirmEmptyId;
    }
    document.getElementById('cancelEmptyHolderButton')?.remove();
}


async function loadUploads() {

    const select =
        document.getElementById(
            'targetUpload'
        );

    const status =
        document.getElementById(
            'uploadStatus'
        );

    select.innerHTML =
        '<option value="">' +
        'Loading uploads...' +
        '</option>';

    status.textContent =
        'Loading writable NOMAD uploads...';


    const params =
        new URLSearchParams();

    params.append(
        'roles',
        'main_author'
    );

    params.append(
        'roles',
        'coauthor'
    );

    params.append(
        'page_size',
        '100'
    );


    try {

        const response =
            await fetch(
                nomadApiBase() +
                '/uploads?' +
                params.toString()
            );

        if (!response.ok) {
            throw new Error(
                'Upload request failed: ' +
                response.status
            );
        }


        const result =
            await response.json();

        const uploads =
            (result.data || []).filter(
                function(upload) {
                    return !upload.published;
                }
            );


        select.innerHTML =
            '<option value="">' +
            'Select target upload...' +
            '</option>';


        uploads.forEach(
            function(upload) {

                const option =
                    document.createElement(
                        'option'
                    );

                option.value =
                    upload.upload_id;

                const name =
                    upload.upload_name ||
                    'Unnamed upload';

                const entries =
                    upload.entries !== undefined
                        ? upload.entries
                        : '?';

                option.textContent =
                    name +
                    ' ? ' +
                    upload.upload_id +
                    ' (' +
                    entries +
                    ' entries)';

                select.appendChild(
                    option
                );
            }
        );


        status.textContent =
            String(uploads.length) +
            ' writable unpublished upload(s) ' +
            'available.';

    } catch (error) {

        select.innerHTML =
            '<option value="">' +
            'Could not load uploads' +
            '</option>';

        status.textContent =
            'Error: ' +
            error.message;
    }
}





function getActivePosition() {

    if (
        !experimentState.activePositionName
    ) {
        return null;
    }

    return experimentState.positions[
        experimentState.activePositionName
    ] || null;
}


function referenceEntryId(reference) {

    if (!reference) {
        return null;
    }


    if (
        typeof reference === 'object' &&
        reference.reference
    ) {
        return referenceEntryId(
            reference.reference
        );
    }


    if (typeof reference !== 'string') {
        return null;
    }


    const match =
        reference.match(
            new RegExp(
                '/archive/([^/#]+)'
            )
        );

    return match
        ? match[1]
        : null;
}


function substrateByEntryId(entryId) {

    if (!entryId) {
        return null;
    }

    return (
        substrateCatalogState.find(
            function(substrate) {
                return (
                    substrate.entryId ===
                    entryId
                );
            }
        ) || null
    );
}


function substrateLineage(substrate) {
    if (!substrate) return [];
    return [...(sampleLifecycle?.ancestry(substrate.entryId) || [substrate.entryId])]
        .map(id => substrateByEntryId(id)).filter(Boolean);
}

function treatmentHistoryForSubstrate(
    substrate
) {

    const lineage =
        substrateLineage(
            substrate
        );

    const rows = [];
    const seenTreatments = new Set();

    lineage.forEach(
        function(lineageSubstrate, index) {

            (treatmentHistoryIndex.get(lineageSubstrate.entryId) || []).forEach(
                function(treatment) {

                    if (
                        !seenTreatments.has(treatment.entryId) &&
                        sampleLifecycle.historyApplies(substrate.entryId, lineageSubstrate.entryId, treatmentDate(treatment)) &&
                        treatmentReferencesSubstrate(
                            treatment,
                            lineageSubstrate.entryId
                        )
                    ) {

                        seenTreatments.add(treatment.entryId);
                        rows.push({
                            treatment:
                                treatment,

                            substrate:
                                lineageSubstrate,

                            inherited:
                                index > 0
                        });
                    }
                }
            );
        }
    );


    rows.sort(
        function(a, b) {

            const dateA =
                treatmentDate(
                    a.treatment
                );

            const dateB =
                treatmentDate(
                    b.treatment
                );

            return String(
                dateA
            ).localeCompare(
                String(dateB)
            );
        }
    );


    return rows;
}


function renderTreatmentHistory() {

    const container =
        document.getElementById(
            'treatmentHistory'
        );

    container.innerHTML = '';

    const position =
        getActivePosition();


    if (
        !experimentState.holder ||
        !position ||
        position.position_usage !== 'substrate' ||
        !position.substrate
    ) {

        const empty =
            document.createElement(
                'p'
            );

        empty.className =
            'small';

        empty.textContent =
            'Select a substrate to view its history.';

        container.appendChild(
            empty
        );

        return;
    }


    const substrate =
        position.substrate;

    const lineage =
        substrateLineage(
            substrate
        );

    const history =
        treatmentHistoryForSubstrate(
            substrate
        );


    if (lineage.length > 1) {

        const lineageInfo =
            document.createElement(
                'p'
            );

        lineageInfo.className =
            'small';

        lineageInfo.textContent =
            'Substrate lineage: ' +
            lineage
                .slice()
                .reverse()
                .map(
                    function(item) {
                        return (
                            item.labId ||
                            item.entryName ||
                            item.entryId
                        );
                    }
                )
                .join(' ? ');

        container.appendChild(
            lineageInfo
        );
    }


    if (history.length === 0) {

        const empty =
            document.createElement(
                'p'
            );

        empty.className =
            'small';

        empty.textContent =
            'No treatment history found.';

        container.appendChild(
            empty
        );

        return;
    }


    history.forEach(
        function(row) {

            const treatment =
                row.treatment;

            const item =
                document.createElement(
                    'div'
                );

            item.className =
                'treatment-history-item';


            const title =
                document.createElement(
                    'div'
                );

            title.textContent =
                treatment.label +
                ': ' +
                (
                    treatment.recipeName ||
                    treatment.entryName
                );

            item.appendChild(
                title
            );


            if (row.inherited) {

                const inherited =
                    document.createElement(
                        'div'
                    );

                inherited.className =
                    'small';

                inherited.textContent =
                    'Inherited from ' +
                    (
                        row.substrate.labId ||
                        row.substrate.entryName ||
                        row.substrate.entryId
                    );

                item.appendChild(
                    inherited
                );
            }


            const date =
                treatmentDate(
                    treatment
                );

            if (date) {

                const dateElement =
                    document.createElement(
                        'div'
                    );

                dateElement.className =
                    'treatment-history-date';

                dateElement.textContent =
                    date;

                item.appendChild(
                    dateElement
                );
            }


            container.appendChild(
                item
            );
        }
    );
}


async function initialiseTreatmentHistory() {

    try {

        treatmentHistoryState =
            await loadTreatmentHistoryEntries();
        treatmentHistoryIndex = PdiSampleLifecycle.indexTreatments(treatmentHistoryState);

        renderTreatmentHistory();

    } catch (error) {

        console.error(error);

        const container =
            document.getElementById(
                'treatmentHistory'
            );

        container.innerHTML =
            '<p class="small">' +
            'Could not load treatment history.' +
            '</p>';
    }
}





function setDefaultTreatmentDateTime() {

    const input =
        document.getElementById(
            'treatmentDateTime'
        );

    if (!input || input.value) {
        return;
    }

    const now = new Date();

    const local =
        new Date(
            now.getTime() -
            now.getTimezoneOffset() * 60000
        )
            .toISOString()
            .slice(0, 16);

    input.value = local;
}


function addTreatmentToQueue() {

    const position =
        getActivePosition();

    if (
        !position ||
        position.position_usage !==
        'substrate'
    ) {
        return;
    }


    const select =
        document.getElementById(
            'treatmentRecipeSelect'
        );

    if (!select.value) {
        return;
    }


    const option =
        select.options[
            select.selectedIndex
        ];


    const treatmentDateTime =
        document.getElementById(
            'treatmentDateTime'
        ).value;

    const treatmentNotes =
        document.getElementById(
            'treatmentNotes'
        ).value.trim();


    if (!position.pendingTreatments) {
        position.pendingTreatments = [];
    }


    const exists =
        position.pendingTreatments.some(
            function(item) {
                return (
                    item.entryId ===
                    select.value
                );
            }
        );


    if (!exists) {

        position.pendingTreatments.push({
            entryId:
                select.value,
            name:
                option.textContent,
            type:
                option.dataset.recipeType,
            schema:
                option.dataset.recipeSchema,
            recipeUploadId:
                option.dataset.recipeUploadId,
            datetime:
                treatmentDateTime || null,
            notes:
                treatmentNotes || null
        });
    }


    select.value = '';


    document.getElementById(
        'treatmentDateTime'
    ).value = '';

    document.getElementById(
        'treatmentNotes'
    ).value = '';

    document.getElementById(
        'addTreatmentButton'
    ).disabled = true;


    renderTreatmentQueue();
    updateStatePreview();
}



function validateNominalLayers() {
    const list=experimentState.nominalLayers;
    if (!Array.isArray(list) || !list.length) {
        throw new Error('Layer 1 is mandatory.');
    }

    const model=window.NomadMbeDrafts;
    return list.map((layer,index)=>{
        const composition=String(layer.composition||'').trim();
        try {
            model.checkFormula(composition);
        } catch(e) {
            throw new Error('Layer '+(index+1)+': '+e.message);
        }

        const thickness=Number(layer.thicknessNm);
        if (
            !String(layer.thicknessNm??'').trim() ||
            !Number.isFinite(thickness) || thickness<=0
        ) {
            throw new Error(
                'Layer '+(index+1)+': thickness must be positive (nm).'
            );
        }

        const dopant=String(layer.dopant||'').trim();
        const dopantValue=String(layer.dopantValue??'').trim();
        const dopantUnit=String(layer.dopantUnit||'');

        const out={
            number:index+1,
            composition,
            thicknessNm:thickness,
            dopant,
            dopantValue,
            dopantUnit,
            notes:String(layer.notes||'').trim(),
            creation:index===0
                ?'original-ExperimentMbePDI-normalizer'
                :'post-normalization'
        };

        if (
            dopantValue &&
            (!dopant || !dopantUnit ||
            !Number.isFinite(+dopantValue) ||
            +dopantValue<=0)
        ) {
            throw new Error(
                'Layer '+(index+1)+': invalid doping value/unit.'
            );
        }

        // Validate chemical and doping data before saving anything.
        model.filmData(
            {
                m_def:'pdi_nomad_plugin.mbe.materials.ThinFilmMbe',
                name:'validation',
                lab_id:'validation'
            },
            {
                m_def:'nomad_material_processing.general.RectangleCuboid',
                length:1,
                width:1
            },
            out
        );
        return out;
    });
}

function renderNominalLayers() {
    const container=document.getElementById('layerStackList');
    if (!container) return;
    container.replaceChildren();

    const presets=window.NomadMbeDrafts.PRESETS;
    const refresh=()=>{
        updateNominalLayerPreview();
        updateStatePreview();
    };

    experimentState.nominalLayers.forEach((layer,index)=>{
        const card=document.createElement('div');
        card.className='layer-card';

        const header=document.createElement('div');
        header.className='layer-card-header';
        const title=document.createElement('strong');
        title.textContent='Layer '+(index+1)+
            (index===0
                ? ' — mandatory (PDI normalizer)'
                : ' — optional');
        header.appendChild(title);

        if (index>0) {
            const remove=document.createElement('button');
            remove.type='button';
            remove.className='secondary layer-remove-button';
            remove.textContent='Remove';
            remove.addEventListener('click',()=>{
                experimentState.nominalLayers.splice(index,1);
                renderNominalLayers();
                refresh();
            });
            header.appendChild(remove);
        }
        card.appendChild(header);

        const label=document.createElement('label');
        label.textContent='Nominal composition / formula';
        const select=document.createElement('select');

        for (const [value,name] of [
            ['','Choose formula'],
            ...presets.map(x=>[x,x]),
            ['__other__','Other — custom formula']
        ]) {
            const option=document.createElement('option');
            option.value=value;
            option.textContent=name;
            select.appendChild(option);
        }

        const current=String(layer.composition||'').trim();
        select.value=!current
            ? ''
            : presets.includes(current) && !layer.compositionOther
                ? current
                : '__other__';
        label.appendChild(select);

        const custom=document.createElement('input');
        custom.type='text';
        custom.placeholder='e.g. SrTiO3, La0.7Sr0.3MnO3';
        custom.value=select.value==='__other__'?current:'';
        custom.style.display=
            select.value==='__other__'?'':'none';

        const feedback=document.createElement('small');

        function check() {
            try {
                window.NomadMbeDrafts.checkFormula(layer.composition);
                feedback.textContent='';
            } catch(e) {
                feedback.textContent=e.message;
            }
        }

        select.addEventListener('change',()=>{
            layer.compositionOther=select.value==='__other__';
            layer.composition=layer.compositionOther
                ? custom.value
                : select.value;
            custom.style.display=layer.compositionOther?'':'none';
            check();
            refresh();
        });

        custom.addEventListener('input',()=>{
            layer.composition=custom.value;
            check();
            refresh();
        });

        label.appendChild(custom);
        label.appendChild(feedback);
        card.appendChild(label);

        for (const [key,text,type,placeholder] of [
            ['thicknessNm','Nominal thickness (nm)','number','e.g. 20'],
            ['dopant','Dopant element (optional)','text','e.g. La'],
            ['dopantValue','Nominal dopant concentration (optional)','text','e.g. 1e19']
        ]) {
            const field=document.createElement('label');
            field.textContent=text;
            const input=document.createElement('input');
            input.type=type;
            input.placeholder=placeholder;
            if (type==='number') input.step='any';
            input.value=layer[key]??'';
            input.addEventListener('input',()=>{
                layer[key]=input.value;
                refresh();
            });
            field.appendChild(input);
            card.appendChild(field);
        }

        const unitLabel=document.createElement('label');
        unitLabel.textContent='Nominal doping unit';
        const unit=document.createElement('select');

        for (const [value,text] of [
            ['','Not specified'],
            ['cm^-3','Nominal concentration (cm⁻³)'],
            ['at.%','Nominal atomic fraction (at.%)'],
            ['mol.%','Nominal molar fraction (mol.%)']
        ]) {
            const option=document.createElement('option');
            option.value=value;
            option.textContent=text;
            unit.appendChild(option);
        }

        unit.value=layer.dopantUnit||'';
        unit.addEventListener('change',()=>{
            layer.dopantUnit=unit.value;
            refresh();
        });

        unitLabel.appendChild(unit);
        card.appendChild(unitLabel);

        const notesLabel = document.createElement('label');
        notesLabel.textContent = 'Growth notes (optional)';

        const notesInput = document.createElement('input');
        notesInput.type = 'text';
        notesInput.value = layer.notes || '';
        notesInput.addEventListener('input', () => {
            layer.notes = notesInput.value;
            refresh();
        });

        notesLabel.appendChild(notesInput);
        card.appendChild(notesLabel);
        container.appendChild(card);
    });

    updateNominalLayerPreview();
}

function updateNominalLayerPreview() {
    const preview = document.getElementById('layerStackPreview');
    if (!preview) return;
    preview.replaceChildren();
    experimentState.nominalLayers.forEach(function(layer, index) {
        const row = document.createElement('div');
        row.className = 'layer-preview-row';
        row.textContent = 'Layer ' + (index + 1) + ': ' +
            (layer.composition.trim() || 'composition not specified') +
            (String(layer.thicknessNm).trim() ? ' · ' + layer.thicknessNm + ' nm' : '') +
            (index === 0 ? ' · automatically created' : ' · post-normalization');
        preview.appendChild(row);
    });
}

function addNominalLayer() {
    experimentState.nominalLayers.push({
        composition: '', thicknessNm: '', dopant: '', notes: ''
    });
    renderNominalLayers();
    updateStatePreview();
}

function updateGrowthRunId() {

    experimentState.growthRunId =
        document
            .getElementById('growthRunId')
            .value
            .trim();

    updateCombinedId();
    updateStatePreview();
}


async function loadHolderArchive(entryId) {

    const response = await fetch(
        nomadApiBase() +
        '/entries/' +
        encodeURIComponent(entryId) +
        '/archive/query',
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                required: '*'
            })
        }
     );

    if (!response.ok) {
        throw new Error(
            'Holder archive query failed: ' +
            response.status
        );
    }

    const result = await response.json();
    const archive =
        result &&
        result.data &&
        result.data.archive;

    if (!archive || !archive.data) {
        throw new Error(
            'Holder archive response has no archive.data.'
        );
    }

    return archive;
}













function experimentSafePart(value) {

    return String(value || '')
        .trim()
        .replace(/\s+/g, '_')
        .replace(/[^A-Za-z0-9._@-]/g, '');
}


async function archiveEntryId(
    uploadId,
    filename
) {

    const params =
        new URLSearchParams();

    params.append(
        'upload_id',
        uploadId
    );

    params.append(
        'filename',
        filename
    );

    const response =
        await fetch(
            'api/entry-id?' +
            params.toString()
        );

    if (!response.ok) {
        throw new Error(
            'Could not calculate NOMAD entry ID (' +
            response.status +
            ').'
        );
    }

    const result =
        await response.json();

    if (!result.entry_id) {
        throw new Error(
            'NOMAD entry ID is missing.'
        );
    }

    return result.entry_id;
}


async function uploadArchiveData() {
    throw new Error(
        'New MBE Experiment saving is disabled: the original MolecularBeamEpitaxy ' +
        'section is not an EntryData root. No NOMAD archive has been uploaded.'
    );
}


function experimentArchiveData(filledHolderReference) {
    throw new Error('Cannot serialize an MBE growth experiment until its original NOMAD fields and references have been verified.');
}





function updateStatePreview() {

    document.getElementById(
        'statePreview'
    ).textContent =
        JSON.stringify(
            experimentState,
            null,
            2
        );
}



/* -------------------------------------------------------------------------
 * MBE holder workflow v2
 *
 * Source of truth:
 * - physical holder geometry: SubstrateHolder archive
 * - current loadout: unreferenced FilledSubstrateHolder
 * - historical loadout: FilledSubstrateHolder referenced by MolecularBeamEpitaxy
 *
 * No holder layout names are hard-coded here. Geometry is rendered from the
 * positions stored in the physical holder archive.
 * ------------------------------------------------------------------------- */

let holderCatalogState = {
    empty: [],
    filled: [],
    experiments: [],
    current: []
};
let insertCatalogState = [];


// FIX: /entries/query (the plain search endpoint) only accepts pre-indexed
// "doc quantities" in required.include (entry_id, upload_id, results.*, ...).
// It cannot return archive content like data.lab_id -- NOMAD rejects that
// with 422 "data.lab_id is not a doc quantity". Archive content (anything
// under "data") has to come from /entries/archive/query instead, which
// takes a nested required shape: {metadata: {...}, data: {...}}.
//
// To avoid touching every call site, this still accepts the same flat
// 'include' list callers already pass (e.g. ['entry_id', 'upload_id',
// 'entry_name', 'data.lab_id', 'mainfile']) and splits it internally:
// entry_id/upload_id are always present on the result already, 'data.x'
// entries go under required.data, everything else (entry_name, mainfile,
// published, ...) goes under required.metadata. The returned objects keep
// the exact same shape callers already expect (entry.data.x, entry.entry_name, ...).
async function queryEntriesBySchema(schema, pageSize, include, options) {
    if (options && options.owner !== undefined && options.owner !== 'visible') {
        throw new Error('Only visible NOMAD entries are supported.');
    }

    const fields = include || ['entry_id', 'upload_id', 'entry_name'];
    const metadataRequired = {};
    const dataRequired = {};

    let wantsFullData = false;
    for (const field of fields) {
        if (field === 'entry_id' || field === 'upload_id') {
            continue;
        }
        if (field === 'data') {
            // Bare 'data' means 'the whole data section'.
            wantsFullData = true;
        } else if (field.startsWith('data.')) {
            dataRequired[field.slice('data.'.length)] = '*';
        } else {
            metadataRequired[field] = '*';
        }
    }

    const required = {};
    if (Object.keys(metadataRequired).length) {
        required.metadata = metadataRequired;
    }
    if (wantsFullData) {
        required.data = '*';
    } else if (Object.keys(dataRequired).length) {
        required.data = dataRequired;
    }

    const allEntries = [];
    const seen = new Set();
    const seenCursors = new Set();
    let cursor = null;
    let complete = false;

    for (let page = 0; page < 1000; page++) {
        const pagination = {page_size: pageSize || 500};
        if (cursor !== null) {
            pagination.page_after_value = cursor;
        }

        const response = await fetch(
            nomadApiBase() + '/entries/archive/query',
            {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({
                    owner: 'visible',
                    query: {
                        'section_defs.definition_qualified_name': schema
                    },
                    pagination: pagination,
                    required: required
                })
            }
        );

        if (!response.ok) {
            throw new Error(
                'NOMAD query failed for ' + schema +
                ': HTTP ' + response.status
            );
        }

        const result = await response.json();

        if (!Array.isArray(result.data)) {
            throw new Error('Invalid NOMAD query result for ' + schema);
        }

        for (const entry of result.data) {
            if (!entry.entry_id) {
                throw new Error('Missing entry_id for ' + schema);
            }
            if (seen.has(entry.entry_id)) continue;

            seen.add(entry.entry_id);

            const archive = entry.archive || {};
            allEntries.push(Object.assign(
                {
                    entry_id: entry.entry_id,
                    upload_id: entry.upload_id,
                    data: archive.data || {}
                },
                archive.metadata || {}
            ));
        }

        const next = result.pagination?.next_page_after_value;

        if (next === undefined || next === null || next === '') {
            complete = true;
            break;
        }

        if (seenCursors.has(String(next))) {
            throw new Error(
                'NOMAD pagination cursor repeated for ' + schema
            );
        }

        seenCursors.add(String(next));
        cursor = next;
    }

    if (!complete) {
        throw new Error(
            'NOMAD pagination incomplete for ' + schema
        );
    }

    return allEntries;
}

async function queryExperimentHolderReferences() {
    const response = await fetch(
        nomadApiBase() + '/entries/archive/query',
        {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                // FIX: without an explicit owner NOMAD defaults to owner="public",
                // which only returns PUBLISHED entries. Lab data lives in unpublished
                // uploads, so every query came back empty. "visible" = public + everything
                // the logged-in user can see (login is sent automatically via cookie).
                owner: 'visible',
                query: {
                    'section_defs.definition_qualified_name':
                        'pdi_nomad_plugin.mbe.processes.ExperimentMbePDI'
                },
                pagination: {page_size: 1000},
                required: {
                    data: {
                        substrate_holder: {
                            reference: '*'
                        }
                    }
                }
            })
        }
    );

    if (!response.ok) {
        throw new Error(
            'Experiment holder-reference query failed: ' +
            response.status
        );
    }

    const result = await response.json();
    return (result.data || []).map(function(entry) {
        const archive = entry.archive || {};
        return {
            entry_id: entry.entry_id,
            upload_id: entry.upload_id,
            data: archive.data || {}
        };
    });
}

function entryIdFromReference(reference) {
    if (!reference) return null;
    if (typeof reference === 'object') {
        reference = reference.reference || '';
    }
    const match = String(reference).match(/\/archive\/([^/#?]+)(?:#|$)/);
    return match ? match[1] : null;
}


function referenceValue(value) {
    if (!value) return '';
    if (typeof value === 'string') return value;
    return value.reference || '';
}


function filledPhysicalReference(data) {
    return referenceValue(data && data.substrate_holder);
}


function holderWorkflowStatus(data) {
    const tags = Array.isArray(data && data.tags) ? data.tags : [];
    const empty = tags.includes('empty');
    const filled = tags.includes('filled');
    const grown = tags.includes('grown');
    const legacy = tags.includes('ungrown');

    if (legacy || (empty && (filled || grown)) ||
        (grown && !filled) || (!empty && !filled)) {
        return 'unknown';
    }
    return empty ? 'empty' : (grown ? 'grown' : 'filled');
}


function filledHolderTimestamp(entry) {
    const data = entry && entry.data
        ? entry.data
        : {};

    const value = Date.parse(
        data.datetime || ''
    );

    return Number.isFinite(value)
        ? value
        : 0;
}


function physicalHolderCatalogKey(entry) {
    const data = entry.data || {};

    return String(
        data.lab_id ||
        data.name ||
        entry.entry_name ||
        entry.entry_id ||
        ''
    ).trim();
}


function canonicalPhysicalHolders(
    holders,
    currentByPhysical
) {
    const byLabId =
        new Map();

    holders.forEach(function(entry) {
        const key =
            physicalHolderCatalogKey(
                entry
            );

        if (!key) {
            return;
        }

        function score(candidate) {
            const data =
                candidate.data || {};

            const positions =
                Array.isArray(
                    data.positions
                )
                    ? data.positions
                    : [];

            const hasRecordedSnapshot =
                currentByPhysical.has(
                    candidate.entry_id
                );

            let value =
                positions.length;

            // Prefer the physical holder that a recorded original
            // FilledSubstrateHolder explicitly references. No lifecycle
            // status can be inferred from this relationship.
            if (hasRecordedSnapshot) value += 100000;

            return value;
        }

        const previous =
            byLabId.get(key);

        if (
            !previous ||
            score(entry) >
                score(previous)
        ) {
            byLabId.set(
                key,
                entry
            );
        }
    });

    return Array.from(
        byLabId.values()
    );
}


async function loadHolderCatalogV2() {
    const [holdersRaw, filledRaw] =
        await Promise.all([
            queryEntriesBySchema(
                'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI',
                500,
                [
                    'entry_id',
                    'upload_id',
                    'entry_name',
                    'data',
                    'mainfile',
                    'published'
                ]
            ),
            queryEntriesBySchema(
                'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI',
                500,
                [
                    'entry_id',
                    'upload_id',
                    'entry_name',
                    'data',
                    'mainfile',
                    'published'
                ]
            )
        ]);

    const experiments = await queryExperimentHolderReferences();
    const physicalCandidates =
        holdersRaw.filter(
            function(entry) {
                const data =
                    entry.data || {};

                const mDef =
                    String(
                        data.m_def || ''
                    );

                /*
                 * FilledSubstrateHolder inherits from
                 * SubstrateHolder, therefore guard both
                 * by m_def and by substrate_holder reference.
                 */
                return (
                    mDef !== 'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI' &&
                    !data.substrate_holder
                );
            }
        );

    const filled =
        filledRaw.filter(
            function(entry) {
                const mDef =
                    String(
                        (entry.data || {}).m_def ||
                        ''
                    );

                return (
                    !mDef ||
                    mDef === 'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI'
                );
            }
        );

    /*
     * Associate recorded loadouts with their exact physical holder reference.
     * Never infer the physical holder's current occupancy from these entries.
     */
    // Most recent recorded snapshot per physical holder. This is NOT proof
    // that the holder is currently occupied; NOMAD has no original status field.
    const currentByPhysical =
        new Map();

    filled.forEach(function(entry) {
        const data =
            entry.data || {};

        const physicalId =
            entryIdFromReference(
                filledPhysicalReference(
                    data
                )
            );

        if (!physicalId) {
            return;
        }

        const previous =
            currentByPhysical.get(
                physicalId
            );

        if (
            !previous ||
            filledHolderTimestamp(entry) >
                filledHolderTimestamp(
                    previous
                )
        ) {
            currentByPhysical.set(
                physicalId,
                entry
            );
        }
    });

    /*
     * One physical holder per logical lab_id.
     */
    const holders =
        canonicalPhysicalHolders(
            physicalCandidates,
            currentByPhysical
        );

    const canonicalIds =
        new Set(
            holders.map(
                function(entry) {
                    return entry.entry_id;
                }
            )
        );

    /*
     * Keep the most recent recorded snapshot for each canonical holder.
     * A snapshot may be historical, not a live holder status.
     */
    const canonicalCurrentByPhysical =
        new Map();

    currentByPhysical.forEach(
        function(entry, physicalId) {
            if (
                canonicalIds.has(
                    physicalId
                )
            ) {
                canonicalCurrentByPhysical.set(
                    physicalId,
                    entry
                );
            }
        }
    );

    const current =
        Array.from(
            canonicalCurrentByPhysical.values()
        );

    holderCatalogState = {
        holders: holders,

        // Retained for read-only catalog compatibility.
        empty: holders,

        filled: filled,
        experiments: experiments,
        current: current,
        currentByPhysical:
            canonicalCurrentByPhysical
    };

    return holderCatalogState;
}

// Insert selection intentionally unavailable: the original geometry contract
// has not been validated. No synthetic dimensions or substitute m_def.
async function loadInsertCatalogV2() {
    const schema = 'pdi_nomad_plugin.mbe.instrument.InsertReductionPDI';
    const entries = await queryEntriesBySchema(
        schema, 500, ['entry_id', 'upload_id', 'entry_name', 'data', 'data.inner_geometry', 'data.outer_geometry']
    );
    insertCatalogState = entries
        .filter(entry => entry.data && entry.data.m_def === schema)
        .map(entry => {
            const data = entry.data;
            return {
                entryId: entry.entry_id,
                uploadId: entry.upload_id,
                name: data.lab_id || data.name || entry.entry_name || entry.entry_id,
                labId: data.lab_id || '',
                innerGeometry: data.inner_geometry || null,
                outerGeometry: data.outer_geometry || null
            };
        });
    return insertCatalogState;
}


function holderDisplayStatus(workflowStatus, hasFilledHolder) {
    const labels = {
        empty: 'Empty Substrate Holder',
        filled: 'Filled Substrate Holder',
        grown: 'Filled Substrate Holder (Grown)',
        unknown: 'Unknown Substrate Holder Status'
    };
    return labels[workflowStatus] || labels.unknown;
}


async function initialiseHolderSelect() {
    const select =
        document.getElementById(
            'holderSelect'
        );

    const status =
        document.getElementById(
            'holderCatalogStatus'
        );

    select.innerHTML =
        '<option value="">Loading holders...</option>';

    if (status) {
        status.textContent =
            'Loading physical holders from NOMAD...';
    }

    try {
        const catalog =
            await loadHolderCatalogV2();

        await loadInsertCatalogV2();

        select.innerHTML =
            '<option value="">Select holder...</option>';

        let recordedLoadoutCount = 0;

        catalog.holders
            .slice()
            .sort(function(a, b) {
                const aData = a.data || {};
                const bData = b.data || {};

                const aName =
                    aData.lab_id ||
                    aData.name ||
                    a.entry_name ||
                    a.entry_id;

                const bName =
                    bData.lab_id ||
                    bData.name ||
                    b.entry_name ||
                    b.entry_id;

                return String(aName)
                    .localeCompare(
                        String(bName),
                        undefined,
                        {
                            numeric: true,
                            sensitivity: 'base'
                        }
                    );
            })
            .forEach(function(entry) {
                const data =
                    entry.data || {};

                const workflowStatus =
                    holderWorkflowStatus(
                        data
                    );

                const currentFilled =
                    catalog.currentByPhysical.get(
                        entry.entry_id
                    );

                if (currentFilled) recordedLoadoutCount += 1;

                const holderName =
                    data.lab_id ||
                    data.name ||
                    entry.entry_name ||
                    entry.entry_id;

                const option =
                    document.createElement(
                        'option'
                    );

                /*
                 * IMPORTANT:
                 * The option always points to the
                 * PHYSICAL SubstrateHolder.
                 */
                option.value =
                    entry.entry_id;

                option.dataset.kind =
                    'physical';

                option.dataset.status =
                    workflowStatus;

                option.dataset.uploadId =
                    entry.upload_id || '';

                option.dataset.filledEntryId = currentFilled
                    ? currentFilled.entry_id : '';

                option.textContent =
                    holderName +
                    ' — ' +
                    holderDisplayStatus(
                        workflowStatus,
                        Boolean(currentFilled)
                    );

                select.appendChild(
                    option
                );
            });

        if (status) {
            status.textContent =
                catalog.holders.length +
                ' physical holder(s): ' +
                recordedLoadoutCount +
                ' with recorded loadout. Current occupancy cannot be inferred ' +
                'from original NOMAD holder fields.';
        }

    } catch (error) {
        console.error(error);

        select.innerHTML =
            '<option value="">Could not load holders</option>';

        if (status) {
            status.textContent =
                'Error: ' +
                error.message;
        }
    }
}

function makePositionState(position) {
    return {
        position_usage: null,
        substrate: null,
        insertReduction: null,
        slotGeometry: position.slot_geometry || null,
        pendingTreatments: [],
        rho: position.rho,
        theta: position.theta,
        x_position: position.x_position,
        y_position: position.y_position,
    };
}


function resolveSubstrateFromFilled(position) {
    const substrateRef = position && position.substrate;
    const reference = referenceValue(substrateRef);
    const entryId = entryIdFromReference(reference);
    if (!entryId) return null;
    const known = substrateCatalogState.find(function(item) {
        return item.entryId === entryId;
    });
    if (known) return Object.assign({}, known);
    return {
        entryId: entryId,
        uploadId: '',
        entryName: substrateRef && substrateRef.name ? substrateRef.name : entryId,
        labId: substrateRef && substrateRef.name ? substrateRef.name : entryId,
        reference: reference
    };
}


function resolveInsertFromFilled(position) {
    const insert = position && position.insert_reduction;
    const reference = referenceValue(insert);
    const entryId = entryIdFromReference(reference);
    if (!entryId) return null;
    const known = insertCatalogState.find(function(item) {
        return item.entryId === entryId;
    });
    if (known) return Object.assign({}, known);
    return {
        entryId: entryId,
        uploadId: '',
        name: insert && insert.name ? insert.name : entryId,
        reference: reference
    };
}



/*
 * The installed NOMAD schema does not expose position_usage.
 * Restore this existing raw JSON field for GUI display only.
 * Never alter normalized substrate references or NOMAD archives.
 */
async function restoreFilledPositionUsage(archive, filledEntryId, physicalEntryId) {
    const processed = archive.data || {};
    const metadata = archive.metadata || {};
    const uploadId = metadata.upload_id;
    const mainfile = metadata.mainfile;
    const expectedDef =
        'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI';

    if (!uploadId || !mainfile) {
        throw new Error('Filled Holder has no upload ID or mainfile.');
    }
    if (metadata.entry_id && metadata.entry_id !== filledEntryId) {
        throw new Error('Filled Holder entry ID mismatch.');
    }
    if (processed.m_def !== expectedDef ||
        entryIdFromReference(filledPhysicalReference(processed)) !== physicalEntryId) {
        throw new Error('Processed Filled Holder does not match physical holder.');
    }

    const path = mainfile.split('/').map(encodeURIComponent).join('/');
    const url = nomadApiBase() + '/uploads/' +
        encodeURIComponent(uploadId) + '/raw/' + path;

    const response = await fetch(url, {cache: 'no-store'});
    if (!response.ok) {
        throw new Error('Cannot read original Filled Holder JSON: HTTP ' +
            response.status);
    }

    const raw = await response.json();
    const source = raw.data || {};

    if (source.m_def !== expectedDef ||
        entryIdFromReference(filledPhysicalReference(source)) !== physicalEntryId ||
        source.lab_id !== processed.lab_id) {
        throw new Error('Raw Filled Holder does not match processed archive.');
    }

    const rawPositions = Array.isArray(source.positions) ? source.positions : [];
    const processedPositions =
        Array.isArray(processed.positions) ? processed.positions : [];

    const byName = new Map();
    for (const position of rawPositions) {
        if (!position.name || byName.has(position.name)) {
            throw new Error('Missing or duplicate raw holder position.');
        }
        byName.set(position.name, position);
    }

    if (byName.size !== processedPositions.length) {
        throw new Error('Raw and processed holder position counts differ.');
    }

    const valid = ['substrate', 'si_dummy', 'sapphire_dummy'];
    const seen = new Set();

    const positions = processedPositions.map(function(position) {
        if (!position.name || seen.has(position.name) ||
            !byName.has(position.name)) {
            throw new Error('Holder position mismatch: ' + position.name);
        }
        seen.add(position.name);

        const original = byName.get(position.name);
        const usage = original.position_usage;

        if (usage !== undefined && usage !== null) {
            if (!valid.includes(usage)) {
                throw new Error('Invalid position_usage at ' + position.name);
            }
            if ((usage === 'substrate') !== Boolean(position.substrate)) {
                throw new Error('Substrate occupancy mismatch at ' + position.name);
            }
            if (position.position_usage &&
                position.position_usage !== usage) {
                throw new Error('Conflicting position_usage at ' + position.name);
            }
        }

        // Preserve references, geometry and all normalized fields.
        return Object.assign({}, position,
            usage ? {position_usage: usage} : {});
    });

    console.info('[MBE] Restored holder positions from original JSON:',
        positions.map(p => p.name + '=' +
            (p.position_usage || 'unspecified')).join(', '));

    return Object.assign({}, processed, {positions});
}

function applyFilledOverlay(filledData) {
    const filledPositions = Array.isArray(filledData.positions) ? filledData.positions : [];
    filledPositions.forEach(function(item) {
        if (!item.name || !experimentState.positions[item.name]) return;
        const target = experimentState.positions[item.name];
        // An insert alone is not evidence of a substrate or dummy.
        const usage = item.position_usage ||
            (item.substrate ? 'substrate' : null);
        if (usage && !['substrate', 'si_dummy', 'sapphire_dummy']
                .includes(usage)) {
            throw new Error('Unknown holder position usage: ' + usage);
        }
        target.position_usage = usage;
        target.substrate = resolveSubstrateFromFilled(item);
        target.sampleType = target.substrate?.sampleType || 'substrate';
        target.insertReduction = resolveInsertFromFilled(item);
    });
}


async function selectHolder() {
    const select =
        document.getElementById(
            'holderSelect'
        );

    const entryId =
        select.value;

    const option =
        select.options[
            select.selectedIndex
        ];

    if (!entryId) {
        resetHolderSelection(false);
        return;
    }

    // The old history belongs to the previous holder.
    document.getElementById('treatmentHistory').textContent = '';

    document
        .getElementById(
            'holderLabel'
        )
        .textContent =
        'Loading holder...';

    document
        .getElementById(
            'holderGrid'
        )
        .innerHTML =
        '<p class="small">Loading holder archive...</p>';

    try {
        /*
         * Holder selection now ALWAYS starts
         * from the physical SubstrateHolder.
         */
        const physicalArchive =
            await loadHolderArchive(
                entryId
            );

        const physicalData =
            physicalArchive.data || {};

        const physicalMetadata =
            physicalArchive.metadata || {};

        const workflowStatus =
            holderWorkflowStatus(
                physicalData
            );

        const holderName =
            physicalData.lab_id ||
            physicalData.name ||
            option.textContent ||
            entryId;

        const positions =
            Array.isArray(
                physicalData.positions
            )
                ? physicalData.positions
                : [];

        let filledHolder = null;

        /*
         * For occupied holders the physical holder
         * remains the selectable object.
         *
         * The FilledSubstrateHolder is loaded only
         * as the current occupancy snapshot.
         */
        const filledEntryId =
            option.dataset.filledEntryId ||
            '';

        // Historical FilledSubstrateHolder archives are not proof
        // of current physical occupancy.
        // Only explicit physical holder tags authorize restoring a loadout.
        if (filledEntryId &&
            (workflowStatus === 'filled' || workflowStatus === 'grown')) {
            const filledArchive =
                await loadHolderArchive(
                    filledEntryId
                );

            const filledData =
                await restoreFilledPositionUsage(
                    filledArchive, filledEntryId, entryId
                );

            const filledMetadata =
                filledArchive.metadata || {};

            filledHolder = {
                entryId:
                    filledEntryId,

                uploadId:
                    filledMetadata.upload_id ||
                    '',

                name:
                    filledData.name ||
                    filledEntryId,

                mainfile:
                    filledMetadata.mainfile ||
                    '',

                published:
                    filledMetadata.published ===
                    true,

                data:
                    filledData,

                metadata:
                    filledMetadata
            };
        }


        experimentState.holder = {
            id:
                holderName,

            entryId:
                entryId,

            uploadId:
                physicalMetadata.upload_id ||
                option.dataset.uploadId ||
                '',

            archiveData:
                physicalData,

            metadata:
                physicalMetadata,

            filledHolder:
                filledHolder,

            selectedKind:
                'physical',

            workflowStatus:
                workflowStatus
        };

        updateEmptyHolderButton(
            workflowStatus
        );

        experimentState.positions = {};

        positions.forEach(
            function(position) {
                if (position.name) {
                    experimentState.positions[
                        position.name
                    ] =
                        makePositionState(
                            position
                        );
                }
            }
        );

        if (filledHolder) {
            applyFilledOverlay(filledHolder.data);
            const info = document.getElementById('filledHolderSaveStatus');
            if (info) info.textContent =
                'Showing the most recent recorded NOMAD loadout as a historical ' +
                'reference. Current physical occupancy is NOT verified. ' +
                'Any changes are local only.';
        }

        experimentState.activePositionName =
            null;

        experimentState.currentFilledDirty =
            false;

        experimentState.experimentSaved =
            false;

        document
            .getElementById(
                'holderLabel'
            )
            .textContent =
            holderName +
            ' · ' +
            holderDisplayStatus(
                workflowStatus,
                Boolean(filledHolder)
            );

        renderHolderImageV2();
        renderHolder();
        renderTreatmentHistory();

        document
            .getElementById(
                'substratePicker'
            )
            .style.display =
            'none';

        updateCombinedId();
        updateStatePreview();

    } catch (error) {
        console.error(error);

        resetHolderSelection(false);

        document
            .getElementById(
                'holderLabel'
            )
            .textContent =
            'Could not load holder';

        document
            .getElementById(
                'holderGrid'
            )
            .innerHTML =
            '<div class="warning">' +
            'Could not load holder data from NOMAD: ' +
            escapeHtml(
                String(
                    error.message ||
                    error
                )
            ) +
            '</div>';
    }
}

function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}


function holderRawFileUrl(imagePath) {
    if (!experimentState.holder || !imagePath) return '';
    let rawPath = String(imagePath).replace(/^\.\//, '');
    const mainfile = String((experimentState.holder.metadata || {}).mainfile || '');
    if (!rawPath.includes('/') && mainfile.includes('/')) {
        rawPath = mainfile.slice(0, mainfile.lastIndexOf('/') + 1) + rawPath;
    }
    const encodedPath = rawPath.split('/').map(encodeURIComponent).join('/');
    return nomadApiBase() + '/uploads/' +
        encodeURIComponent(experimentState.holder.uploadId) + '/raw/' + encodedPath;
}


function renderHolderImageV2() {
    const wrap = document.getElementById('holderImageWrap');
    const image = document.getElementById('holderImage');
    if (!wrap || !image || !experimentState.holder) return;
    const imagePath = experimentState.holder.archiveData && experimentState.holder.archiveData.image;
    if (!imagePath) {
        wrap.style.display = 'none';
        image.removeAttribute('src');
        return;
    }
    image.onload = function() { wrap.style.display = 'block'; };
    image.onerror = function() { wrap.style.display = 'none'; };
    image.src = holderRawFileUrl(imagePath);
}


function positionCoordinates(position) {
    /*
     * Holder positions are defined by polar coordinates.
     * Rho + Theta are authoritative.
     *
     * x_position / y_position are retained only as
     * a legacy fallback for older holder definitions.
     */
    const rho =
        Number(
            position.rho
        );

    const theta =
        Number(
            position.theta
        );

    if (
        Number.isFinite(rho) &&
        Number.isFinite(theta)
    ) {
        const rad =
            theta *
            Math.PI /
            180;

        return {
            x:
                rho *
                Math.cos(rad),

            y:
                rho *
                Math.sin(rad)
        };
    }

    const x =
        Number(
            position.x_position
        );

    const y =
        Number(
            position.y_position
        );

    if (
        Number.isFinite(x) &&
        Number.isFinite(y)
    ) {
        return {
            x:
                x,
            y:
                y
        };
    }

    return {
        x: 0,
        y: 0
    };
}

function geometryNumber(value) {
    if (
        typeof value === 'number' &&
        Number.isFinite(value)
    ) {
        return value;
    }

    if (
        value &&
        typeof value === 'object' &&
        typeof value.magnitude === 'number' &&
        Number.isFinite(value.magnitude)
    ) {
        return value.magnitude;
    }

    const parsed = Number(value);

    return Number.isFinite(parsed)
        ? parsed
        : null;
}


function substrateFootprint(geometry) {
    if (!geometry || typeof geometry !== 'object') return null;

    const num = geometryNumber;
    const type = String(geometry.m_def || '').split('.').pop();

    if (type === 'Cylinder' || type === 'CylinderSector') {
        const radius = num(geometry.radius);
        const angle = type === 'Cylinder'
            ? 360 : num(geometry.central_angle);

        return radius > 0 && angle > 0 && angle <= 360
            ? {
                shape: type === 'Cylinder' ? 'circle' : 'circular_sector',
                radius: radius,
                central_angle: angle
            }
            : null;
    }

    if (type === 'SquareCuboid' || type === 'RectangleCuboid') {
        const width = num(geometry.width);
        const length = num(geometry.length) ??
            (type === 'SquareCuboid' ? width : null);

        return width > 0 && length > 0
            ? {shape: 'rectangle', width: width, length: length}
            : null;
    }

    return null;
}
function geometryFits(candidate, opening) {
    const a = substrateFootprint(candidate);
    const b = substrateFootprint(opening);
    if (!a || !b) return false;
    const tolerance = 0.00005; // 0.05 mm
    if (a.shape === 'rectangle' && b.shape === 'rectangle') {
        return (a.width <= b.width + tolerance &&
                a.length <= b.length + tolerance) ||
               (a.length <= b.width + tolerance &&
                a.width <= b.length + tolerance);
    }
    if (b.shape === 'circle') {
        if (a.shape === 'rectangle') {
            return Math.hypot(a.width, a.length) / 2 <= b.radius + tolerance;
        }
        return a.radius <= b.radius + tolerance;
    }
    if (b.shape === 'rectangle' && a.shape === 'circle') {
        return 2 * a.radius <= Math.min(b.width, b.length) + tolerance;
    }
    if (b.shape === 'circular_sector' && a.shape === 'circular_sector') {
        return a.radius <= b.radius + tolerance &&
            a.central_angle <= b.central_angle + 1e-6;
    }
    // Unverified cross-shape/sector fit is unsafe.
    return false;
}

function geometryXY(geometry) {
    if (
        !geometry ||
        typeof geometry !== 'object'
    ) {
        return null;
    }

    const width =
        geometryNumber(geometry.width);

    let length =
        geometryNumber(geometry.length);

    if (!Number.isFinite(width)) {
        return null;
    }

    if (!Number.isFinite(length)) {
        length = width;
    }

    return {
        width: width,
        length: length
    };
}


function positionSlotGeometry(position) {
    const explicit = position?.slotGeometry || null;
    if (substrateFootprint(explicit)) return explicit;

    // The original holder's generated Lab-ID records the square slot size.
    // Use only the documented 10/20 mm rectangular holder conventions.
    // This is a read-only derivation, never written into the NOMAD archive.
    const holder = experimentState.holder || {};
    const identifiers = [
        holder.labId, holder.lab_id, holder.id,
        holder.name, holder.data?.lab_id
    ];

    for (const identifier of identifiers) {
        const match = String(identifier || '').trim()
            .match(/^[HM][1-9]\\d*_(10|20)$/);
        if (match) {
            const side = Number(match[1]) / 1000;
            return {
                m_def: 'nomad_material_processing.general.SquareCuboid',
                width: side,
                length: side
            };
        }
    }

    return null; // Unknown geometry remains blocked.
}


function effectivePositionGeometry(position) {
    if (
        position &&
        position.insertReduction &&
        position.insertReduction.innerGeometry
    ) {
        return position.insertReduction.innerGeometry;
    }

    return positionSlotGeometry(position);
}


function geometryMatches(candidate, opening) {
    const a = substrateFootprint(candidate);
    const b = substrateFootprint(opening);
    if (!a || !b || a.shape !== b.shape) return false;

    const tolerance = 0.00005; // 0.05 mm, geometry in metres
    const same = (x, y) => Math.abs(x - y) <= tolerance;

    if (a.shape === 'rectangle') {
        return (same(a.width, b.width) &&
                same(a.length, b.length)) ||
               (same(a.width, b.length) &&
                same(a.length, b.width));
    }

    if (a.shape === 'circle') {
        return same(a.radius, b.radius);
    }

    if (a.shape === 'circular_sector') {
        return same(a.radius, b.radius) &&
               Math.abs(a.central_angle - b.central_angle) <= 1e-6;
    }

    return false;
}

function insertFitsPosition(insert, position) {
    if (!insert || !position) return false;
    const slot = positionSlotGeometry(position);
    if (!geometryMatches(insert.outerGeometry, slot)) return false;
    if (!substrateFootprint(insert.innerGeometry)) return false;
    if (!geometryFits(insert.innerGeometry, insert.outerGeometry)) return false;
    return !position.substrate ||
        geometryMatches(position.substrate.geometry, insert.innerGeometry);
}

function substrateFitsPosition(substrate, position) {
    if (!substrate || !position) {
        return false;
    }

    const target =
        effectivePositionGeometry(position);

    if (!substrateFootprint(target)) {
        return false;
    }

    if (!substrateFootprint(substrate.geometry)) {
        return false;
    }

    // Direct holder slots require matching dimensions.
    // Insert openings retain their existing fit validation.
    // A substrate must match the opening, also when an insert is used.
    return geometryMatches(substrate.geometry, target);
}


function positionDisplayState(position) {
    if (!position.position_usage) return 'empty';
    if (position.position_usage === 'substrate') {
        const type = position.sampleType || position.substrate?.sampleType;
        const label = type === 'growth_sample' ? 'Sample' : type === 'thin_film_stack' ? 'Thin Film Stack' : 'Substrate';
        return position.substrate ? (position.substrate.labId || position.substrate.entryName || label) : 'Select ' + label.toLowerCase();
    }
    if (position.position_usage === 'si_dummy') return 'Si dummy';
    if (position.position_usage === 'sapphire_dummy') return 'Sapphire / Al₂O₃ dummy';
    return position.position_usage;
}


function selectHolderPosition(positionName) {
    const position = experimentState.positions[positionName];
    if (!position) return;

    // Selecting an empty slot opens the substrate picker directly.
    // No physical occupancy is created until a substrate is assigned.
    if (position.position_usage === null ||
        position.position_usage === undefined) {
        position.position_usage = 'substrate';
    }

    experimentState.activePositionName = positionName;
    renderHolder();
    const picker = document.getElementById('substratePicker');
    const label = document.getElementById('activePositionLabel');
    if (label) label.textContent = 'Active holder position: ' + positionName;
    picker.style.display = position.position_usage === 'substrate' ? 'block' : 'none';
    if (position.position_usage === 'substrate') {
        renderSubstrateResults();
    }
    renderTreatmentHistory();
    updateProcessingButtonV2();
}


function renderHolder() {
    const grid = document.getElementById('holderGrid');

    const positionControlsPanel =
        document.getElementById('positionControlsPanel');
    grid.innerHTML = '';

    if (positionControlsPanel) {
        positionControlsPanel.innerHTML = '';
    }
    if (!experimentState.holder) return;

    const names = Object.keys(experimentState.positions);
    if (!names.length) {
        grid.innerHTML = '<div class="warning">This physical holder has no positions in NOMAD.</div>';
        return;
    }

    const disc = document.createElement('div');
    disc.className = 'holder-disc holder-disc-generic';
    const coords = names.map(function(name) {
        return {name: name, coord: positionCoordinates(experimentState.positions[name])};
    });
    let maxRadius = 0;
    coords.forEach(function(item) {
        maxRadius = Math.max(maxRadius, Math.hypot(item.coord.x, item.coord.y));
    });
    if (!maxRadius) maxRadius = 1;

    coords.forEach(function(item) {
        const position = experimentState.positions[item.name];
        const slot = document.createElement('button');
        slot.type = 'button';
        slot.className = 'holder-slot generic-slot';
        if (position.position_usage) slot.classList.add('active');
        if (position.position_usage && position.position_usage !== 'substrate') slot.classList.add('si-dummy');
        if (experimentState.activePositionName === item.name) slot.classList.add('selected-position');
        slot.style.left = (50 + 36 * item.coord.x / maxRadius) + '%';
        slot.style.top = (50 + 36 * item.coord.y / maxRadius) + '%';
        slot.innerHTML =
            '<span class="holder-slot-name">' + escapeHtml(item.name) + '</span>' +
            '<span class="holder-slot-state">' + escapeHtml(positionDisplayState(position)) + '</span>';

        if (position.insertReduction) {
            const inner = substrateFootprint(position.insertReduction.innerGeometry);
            const outer = substrateFootprint(position.insertReduction.outerGeometry);
            if (inner && outer && inner.shape === outer.shape &&
                (inner.shape === 'rectangle' || inner.shape === 'circle')) {
                const dimensions = f => f.shape === 'rectangle'
                    ? [f.width, f.length] : [2 * f.radius, 2 * f.radius];
                const a = dimensions(inner), b = dimensions(outer);
                if (b[0] > 0 && b[1] > 0) {
                    const windowElement = document.createElement('span');
                    windowElement.className = 'holder-insert-window';
                    windowElement.style.width =
                        (100 * Math.min(1, a[0] / b[0])) + '%';
                    windowElement.style.height =
                        (100 * Math.min(1, a[1] / b[1])) + '%';
                    if (inner.shape === 'circle') {
                        windowElement.style.borderRadius = '50%';
                    }
                    slot.appendChild(windowElement);
                }
            }
        }
        slot.addEventListener('click', function() {
            selectHolderPosition(item.name);
        });
        disc.appendChild(slot);
    });

    grid.appendChild(disc);

    if (!experimentState.activePositionName || !experimentState.positions[experimentState.activePositionName]) {
        const help = document.createElement('p');
        help.className = 'small holder-help';
        help.textContent = 'Click a holder position to assign a substrate or dummy.';
        grid.appendChild(help);
        return;
    }

    const positionName = experimentState.activePositionName;
    const position = experimentState.positions[positionName];
    const controls = document.createElement('div');
    controls.className = 'position-controls active-position-controls';
    controls.innerHTML = '<strong>Position ' + escapeHtml(positionName) + '</strong>';

    const row = document.createElement('div');
    row.className = 'assignment-buttons';
    [
        {value: null, label: 'Empty'},
        {value: 'substrate', label: 'Substrate'},
        {value: 'thin_film_stack', label: 'Thin Film Stack'},
        {value: 'growth_sample', label: 'Samples'},
        {value: 'si_dummy', label: 'Si dummy'},
        {value: 'sapphire_dummy', label: 'Sapphire / Al₂O₃ dummy'}
    ].forEach(function(item) {
        const button = document.createElement('button');
        button.type = 'button';
        const active = position.position_usage === 'substrate' ?
            (position.sampleType || position.substrate?.sampleType || 'substrate') : position.position_usage;
        button.className = item.value === active ? 'primary' : 'secondary';
        button.textContent = item.label;
        button.addEventListener('click', function() { setPositionUsage(positionName, item.value); });
        row.appendChild(button);
    });
    controls.appendChild(row);

    // Existing original PDI InsertReductionPDI archives only.
    const insertLabel = document.createElement('label');
    insertLabel.textContent = 'Insert (original PDI archive)';
    insertLabel.style.display = 'block';
    insertLabel.style.marginTop = '12px';

    const insertSelect = document.createElement('select');
    insertSelect.setAttribute('aria-label', 'Insert for position ' + positionName);

    const slotGeometry = positionSlotGeometry(position);
    const currentInsertId = position.insertReduction
        ? String(position.insertReduction.entryId || '')
        : '';

    const emptyOption = document.createElement('option');
    emptyOption.value = '';
    emptyOption.textContent = 'No insert';
    insertSelect.appendChild(emptyOption);

    const occupied = reservedHolderResources(positionName);

    insertCatalogState.forEach(function(insert) {
        if (String(insert.entryId) !== currentInsertId &&
            (occupied.unverified.length ||
             occupied.inserts.has(String(insert.entryId)))) {
            return;
        }

        const option = document.createElement('option');
        option.value = insert.entryId;
        option.textContent = insert.name;

        option.disabled = !insertFitsPosition(insert, position);
        if (option.disabled) {
            const slot = positionSlotGeometry(position);
            let reason = 'geometry not verified';
            if (!substrateFootprint(slot)) {
                reason = 'holder slot geometry missing';
            } else if (!substrateFootprint(insert.outerGeometry)) {
                reason = 'insert outer geometry missing';
            } else if (!geometryMatches(insert.outerGeometry, slot)) {
                reason = 'outer dimensions do not match holder slot';
            } else if (!substrateFootprint(insert.innerGeometry)) {
                reason = 'insert opening geometry missing';
            } else if (!geometryFits(insert.innerGeometry, insert.outerGeometry)) {
                reason = 'insert opening exceeds outer dimensions';
            } else if (position.substrate &&
                       !geometryMatches(position.substrate.geometry,
                                        insert.innerGeometry)) {
                reason = 'substrate and opening dimensions differ';
            }
            option.textContent += ' (' + reason + ')';
        }
        insertSelect.appendChild(option);
    });

    if (currentInsertId &&
        !insertCatalogState.some(item => item.entryId === currentInsertId)) {
        const missing = document.createElement('option');
        missing.value = currentInsertId;
        missing.textContent = 'Existing insert (not found in catalog)';
        missing.disabled = true;
        insertSelect.appendChild(missing);
    }

    insertSelect.value = currentInsertId;

    insertSelect.addEventListener('change', function() {
        const next = insertCatalogState.find(
            item => item.entryId === insertSelect.value
        ) || null;

        const reserved = reservedHolderResources(positionName);
        if (next && String(next.entryId) !== currentInsertId &&
            (reserved.unverified.length ||
             reserved.inserts.has(String(next.entryId)))) {
            window.alert('Insert is already assigned or its availability cannot be verified.');
            insertSelect.value = currentInsertId;
            return;
        }

        // Removing or switching an insert must respect the final slot geometry.
        // Direct loading requires matching dimensions, not merely a smaller sample.
        const candidatePosition = Object.assign({}, position, {
            insertReduction: next
        });
        if (position.substrate &&
            !substrateFitsPosition(position.substrate, candidatePosition)) {
            window.alert('Substrate geometry does not fit or cannot be verified.');
            insertSelect.value = currentInsertId;
            return;
        }

        if (next && !insertFitsPosition(next, candidatePosition)) {
            window.alert('Insert geometry does not fit or cannot be verified.');
            insertSelect.value = currentInsertId;
            return;
        }

        position.insertReduction = next;
        experimentState.currentFilledDirty = true;
        renderHolder();
        if (position.position_usage === 'substrate') {
            renderSubstrateResults();
        }
        updateStatePreview();
    });

    insertLabel.appendChild(insertSelect);
    controls.appendChild(insertLabel);

    if (!slotGeometry) {
        const warning = document.createElement('p');
        warning.className = 'small';
        warning.textContent =
            'No verified slot_geometry in original holder archive.';
        controls.appendChild(warning);
    }




    if (positionControlsPanel) {
        positionControlsPanel.appendChild(controls);
    } else {
        grid.appendChild(controls);
    }
}


function setPositionUsage(positionName, usage) {
    const position = experimentState.positions[positionName];
    if (!position) return;
    const isStack = ['thin_film_stack', 'growth_sample'].includes(usage);
    const sampleType = isStack ? usage : 'substrate';
    if (isStack) usage = 'substrate';
    if (position.substrate && position.substrate.sampleType !== sampleType) {
        position.substrate = null;
        position.pendingTreatments = [];
    }
    position.sampleType = sampleType;
    position.position_usage = usage;
    if (usage !== 'substrate') {
        position.substrate = null;
        position.pendingTreatments = [];
    }
    experimentState.activePositionName = positionName;
    experimentState.currentFilledDirty = true;
    const picker = document.getElementById('substratePicker');
    const label = document.getElementById('activePositionLabel');
    if (label) label.textContent = 'Active holder position: ' + positionName;
    picker.style.display = usage === 'substrate' ? 'block' : 'none';
    renderHolder();
    if (usage === 'substrate') {
        renderSubstrateResults();
    }
    renderTreatmentHistory();
    updateProcessingButtonV2();
    updateStatePreview();
}


const selectSubstrateOriginal = selectSubstrate;
selectSubstrate = function(substrate) {
    if (!substrate || substrateHasBeenCut(substrate)) {
        window.alert(
            'This substrate has been cut into child samples and is no longer physically available.'
        );
        return;
    }
    if (!substrate.available) {
        window.alert('This sample is no longer physically available.');
        return;
    }
    const position = getActivePosition();
    if (!position || position.position_usage !== 'substrate') return;

    const occupied = reservedHolderResources(
        experimentState.activePositionName
    );
    if (!substrate.entryId ||
        occupied.unverified.length ||
        occupied.substrates.has(String(substrate.entryId))) {
        window.alert('Substrate already assigned or its availability cannot be verified.');
        return;
    }
    if (!substrateFitsPosition(substrate, position)) {
        window.alert('Substrate geometry does not fit this position.');
        return;
    }

    position.substrate = {
        sampleType: substrate.sampleType,
        available: substrate.available,
        entryId: substrate.entryId,
        uploadId: substrate.uploadId,
        entryName: substrate.entryName,
        labId: substrate.labId,
        parentSample: substrate.parentSample,
        material: substrate.material,
        formula: substrate.formula,
        supplierId: substrate.supplierId,
        crystalId: substrate.crystalId,
        chargeId: substrate.chargeId,
        polishing: substrate.polishing,
        orientation: substrate.orientation,
        offcut: substrate.offcut,
        offcutDirection: substrate.offcutDirection,
        asDelivered: substrate.asDelivered,
        processed: substrate.processed,
        grown: substrate.grown,
        geometry: substrate.geometry || null
    };
    position.pendingTreatments = [];
    experimentState.currentFilledDirty = true;
    renderHolder();
    renderSubstrateResults();
    renderTreatmentHistory();
    updateProcessingButtonV2();
    updateStatePreview();

    // Re-read the selected substrate and related treatment state from NOMAD
    // without doing a browser reload, which would discard the unsaved holder.
    refreshSubstrateData().catch(function(error) {
        console.error('Could not refresh substrate data after selection:', error);
    });
};


function updateProcessingButtonV2() {
    const button = document.getElementById('openProcessingButton');
    if (!button) return;
    const position = getActivePosition();
    button.disabled = !(position && position.substrate && position.substrate.entryId);
}


function processingDashboardUrl() {
    const pathname = window.location.pathname;
    const marker = '/dashboards/';
    const index = pathname.indexOf(marker);
    const base = index >= 0 ? pathname.slice(0, index) : '';
    return base + '/dashboards/processing/';
}


function isInsidePdiLab() {
    if (window.parent === window) {
        return false;
    }

    try {
        return (
            window.parent.location.origin === window.location.origin &&
            window.parent.location.pathname.includes(
                '/dashboards/pdi-lab/'
            )
        );
    } catch (_) {
        return (
            new URLSearchParams(
                window.location.search
            ).get('pdi_lab') === '1'
        );
    }
}


function openSelectedSubstrateInProcessing() {
    const position = getActivePosition();
    if (!position || !position.substrate) return;

    if (isInsidePdiLab()) {
        window.parent.postMessage(
            {
                type: 'pdi-lab:navigate',
                target: 'processing',
                payload: {
                    type: 'pdi-lab:activate-processing',
                    substrateEntryId: position.substrate.entryId
                }
            },
            window.location.origin
        );
        return;
    }

    const params = new URLSearchParams();
    params.set('substrate_entry_id', position.substrate.entryId);
    params.set('return_url', window.location.href);
    window.location.href = processingDashboardUrl() + '?' + params.toString();
}


window.addEventListener('message', function(event) {
    if (
        event.origin !== window.location.origin ||
        event.source !== window.parent
    ) {
        return;
    }

    const data = event.data || {};

    if (data.type !== 'pdi-lab:resume') {
        return;
    }

    refreshExperimentCatalogs().catch(function(error) {
        console.error('Could not refresh MBE catalogs:', error);
    });
});


let experimentCatalogRefreshPromise = null;

function refreshExperimentCatalogs() {
    if (experimentCatalogRefreshPromise) {
        return experimentCatalogRefreshPromise;
    }

    experimentCatalogRefreshPromise = (async function() {
        const holder = document.getElementById('holderSelect');
        const upload = document.getElementById('targetUpload');
        const recipe = document.getElementById('treatmentRecipeSelect');

        const oldHolder = holder.value;
        const oldUpload = upload.value;
        const oldRecipe = recipe ? recipe.value : '';

        await refreshSubstrateData();

        await Promise.all([
            initialiseHolderSelect(),
            loadUploads(),
            recipe ? initialiseTreatmentRecipes() : Promise.resolve()
        ]);


        function restore(select, value) {
            if (value && Array.from(select.options).some(function(opt) {
                return opt.value === value;
            })) {
                select.value = value;
            }
        }

        restore(holder, oldHolder);
        restore(upload, oldUpload);

        if (!upload.value) {
            restoreTargetUploadSelection();
        }

        if (recipe) {
            restore(recipe, oldRecipe);
            document.getElementById('addTreatmentButton').disabled =
                !recipe.value;
        }

        // Keep unsaved holder positions and layer fields unchanged.
    })().finally(function() {
        experimentCatalogRefreshPromise = null;
    });

    return experimentCatalogRefreshPromise;
}

async function refreshSubstrateData() {
    const position = getActivePosition();
    const selectedId = position && position.substrate ? position.substrate.entryId : null;
    await Promise.all([initialiseSubstrates(), initialiseTreatmentHistory()]);
    if (selectedId && position) {
        const refreshed =
            substrateCatalogState.find(
                function(item) {
                    return (
                        item.entryId ===
                        selectedId
                    );
                }
            );

        if (refreshed) {
            position.substrate = Object.assign({}, refreshed);
        }
    }
    renderSubstrateResults();
    renderTreatmentHistory();
    renderHolder();
    updateProcessingButtonV2();
}


function renderTreatmentQueue() {
    const container = document.getElementById('treatmentQueue');
    if (!container) return;
    container.innerHTML = '<p class="small">Treatments are managed in the Sample Processing app.</p>';
}


/*
 * Holder slot_geometry uses original Geometry subclasses.
 * Archive compatibility must be validated against installed NOMAD metainfo.
 */

function xyForFilledHolderPosition(position, positionName) {
    // Original PDI holders use dimensionless rho and theta in degrees.
    // Never reinterpret rho as meters or convert the stored fields to x/y.
    const present = value => value !== undefined && value !== null && value !== '';
    const polar = present(position.rho) && present(position.theta);
    const cartesian = present(position.x_position) && present(position.y_position);
    if (!polar && !cartesian) {
        throw new Error('Missing original holder coordinates for ' + positionName);
    }
    const fields = polar ? ['rho', 'theta'] : ['x_position', 'y_position'];
    const result = {};
    fields.forEach(function(field) {
        const value = geometryNumber(position[field]);
        if (value === null || (field === 'rho' && value < 0)) {
            throw new Error('Invalid original ' + field + ' for ' + positionName);
        }
        result[field] = value;
    });
    return result;
}


function filledHolderArchiveData() {
    throw new Error('Cannot save a filled holder until position usage, dummy inserts and lifecycle have been mapped to original FilledSubstrateHolder quantities.');
}


/*
 * A successful HTTP PUT only confirms that NOMAD accepted the upload.
 * A Filled Holder / Experiment must not advance the physical holder's
 * lifecycle until the API also confirms its entry processing.
 *
 * Use NOMAD's existing processing result; do not run or replace normalizers.
 */
async function uploadArchiveDataV2() {
    throw new Error(
        'New MBE Experiment saving is disabled: no verified original EntryData root ' +
        'is available for the MBE and filled-holder sections.'
    );
}


function loadoutTimestamp() {
    return new Date().toISOString().replace(/[-:TZ.]/g, '');
}



// Original SubstrateHolder has no tags or grown/ungrown status.
// Never construct synthetic holder lifecycle quantities.


async function setPhysicalHolderWorkflowStatus(nextStatus) {
    const holder = experimentState.holder;
    if (!holder || !holder.entryId || !holder.archiveData) {
        throw new Error('Select a physical substrate holder first.');
    }

    const allowed = {
        unknown: ['empty', 'filled'],
        empty: ['filled'],
        filled: ['grown', 'empty'],
        grown: ['empty']
    };

    const writer = newMbeWriter();
    const before = await writer.getArchive(holder.entryId);

    if (before.data.m_def !==
        'pdi_nomad_plugin.mbe.instrument.SubstrateHolderPDI') {
        throw new Error('Selected entry is not a physical SubstrateHolderPDI.');
    }

    if (before.metadata && before.metadata.published === true) {
        throw new Error('Published physical holder is read-only.');
    }

    const currentStatus = holderWorkflowStatus(before.data);

    if (currentStatus === nextStatus) return;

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

    const states = new Set(['empty', 'filled', 'grown', 'ungrown']);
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

    // Keep the physical holder catalog synchronized.
    if (holderCatalogState && Array.isArray(holderCatalogState.holders)) {
        const catalogHolder = holderCatalogState.holders.find(
            item => item.entry_id === holder.entryId
        );
        if (catalogHolder) catalogHolder.data = verified.data;
    }

    const select = document.getElementById('holderSelect');
    const option = select && Array.from(select.options).find(
        item => item.value === holder.entryId
    );

    if (option) {
        option.dataset.status = nextStatus;
        if (nextStatus === 'empty') {
            option.dataset.filledEntryId = '';
        }
        option.textContent =
            (holder.id || holder.entryId) + ' — ' +
            holderDisplayStatus(nextStatus, false);
    }

    if (nextStatus === 'empty') {
        holder.filledHolder = null;
    }

    updateEmptyHolderButton();
}


function newMbeWriter() {
    if (!window.NomadMbeWriter) {
        throw new Error('NOMAD MBE write module is not loaded.');
    }
    return window.NomadMbeWriter.createClient({
        apiBase: nomadApiBase(),
        fetch: fetch.bind(window),
        entryIdForFile: archiveEntryId
    });
}

function selectedWritableUpload() {
    const select = document.getElementById('targetUpload');
    const value = select && select.value;
    if (!value) throw new Error('Select a writable, unpublished NOMAD target upload.');
    return value;
}

function currentLoadoutFingerprint() {
    return JSON.stringify({
        physicalHolder: experimentState.holder && experimentState.holder.entryId,
        positions: experimentState.positions
    });
}

async function saveFilledHolderToNomad() {
    const button = document.getElementById('saveFilledHolderButton');
    const status = document.getElementById('filledHolderSaveStatus');
    if (button) button.disabled = true;
    try {
        const uploadId = selectedWritableUpload();
        if (experimentState.savedExperiment) {
            throw new Error('Experiment already created. Start a new experiment for a new holder loadout.');
        }
        // Refresh NOMAD occupancy before creating a new Filled Holder.
        await loadHolderCatalogV2();
        const freshSamples = await PdiSampleLifecycle.load(nomadApiBase());
        sampleLifecycle = freshSamples;
        assertUniqueHolderAssignments();
        for (const position of Object.values(experimentState.positions)) {
            if (!position.substrate) continue;
            const sample = freshSamples.byId.get(position.substrate.entryId);
            if (!sample || !freshSamples.available(sample))
                throw new Error('Sample no longer available: ' + position.substrate.labId);
            if (sample.data.m_def === PdiSampleLifecycle.STACK &&
                !freshSamples.byId.has(PdiSampleLifecycle.refId(sample.data.substrate)))
                throw new Error('Thin Film Stack has no accessible underlying substrate: ' + position.substrate.labId);
        }

        const fingerprint = currentLoadoutFingerprint();
        if (experimentState.savedFilledHolder &&
            experimentState.savedFilledHolder.uploadId === uploadId &&
            experimentState.savedFilledHolder.fingerprint === fingerprint) {
            await setPhysicalHolderWorkflowStatus('filled');
            status.textContent = 'Filled holder already saved: ' +
                experimentState.savedFilledHolder.filename;
            return;
        }

        // Do not create another historical Filled Holder for a holder
        // that is already physically occupied or has an unknown state.
        const physicalState = holderWorkflowStatus(
            experimentState.holder.archiveData
        );
        if (physicalState !== 'empty') {
            throw new Error(
                'Physical holder status is ' + physicalState +
                '. Confirm it is empty before creating a new Filled Holder.'
            );
        }

        // Build only from unchanged original PDI classes. A temporary ID is used
        // exclusively for constructing the filled section, never saved to NOMAD.
        const draftState = Object.assign({}, experimentState, {
            growthRunId: experimentState.growthRunId || '_holder_only'
        });
        const draft = window.NomadMbeDrafts.build(
            draftState, [{}], nomadArchiveReference, xyForFilledHolderPosition
        );
        const data = Object.assign({}, draft.original_sections.filled_holder);
        const tag = experimentSafePart(experimentState.holder.id || 'holder');
        const stamp = Date.now().toString() + '_' +
            Math.random().toString(36).slice(2, 8);
        // Keep the original physical holder lab_id unchanged.
        // Historical Filled Holder archives have separate NOMAD entry IDs.
        const physicalLabId = String(
            experimentState.holder.archiveData.lab_id || ''
        ).trim();

        if (!physicalLabId) {
            throw new Error('Physical holder has no verified lab_id.');
        }

        data.lab_id = physicalLabId;
        data.name = physicalLabId;
        data.datetime = new Date().toISOString();

        // Filled Holder retains the physical holder identity.
        // Workflow status is stored exclusively in the existing tags.
        const reservedTags = new Set(['empty', 'ungrown', 'filled', 'grown']);
        data.tags = [
            ...new Set([
                ...(Array.isArray(data.tags) ? data.tags : [])
                    .filter(t => !reservedTags.has(t)),
                'filled'
            ])
        ];

        // Unique neutral filename; never encode workflow status in lab_id.
        const filename =
            experimentSafePart(physicalLabId) + '_' +
            stamp + '.archive.json';
        status.textContent = 'Creating filled holder in NOMAD...';
        const physicalId = experimentState.holder.entryId;
        if (entryIdFromReference(filledPhysicalReference(data)) !== physicalId) {
            throw new Error(
                'Filled Holder does not reference the selected physical holder.'
            );
        }

        const writer = newMbeWriter();
        const saved = await writer.createFilled(uploadId, filename, data);

        // The upload has succeeded. Never automatically repeat it.
        const stored = await writer.getArchive(saved.entryId);
        const storedPhysicalId =
            entryIdFromReference(filledPhysicalReference(stored.data));

        if (storedPhysicalId !== physicalId) {
            status.style.color = '#c62828';
            status.textContent =
                'Filled Holder was uploaded, but its physical holder ' +
                'reference could not be verified. Check NOMAD before retrying.';
            return;
        }

        experimentState.savedFilledHolder =
            Object.assign({}, saved, {fingerprint});
        experimentState.currentFilledDirty = false;

        try {
            await setPhysicalHolderWorkflowStatus('filled');
        } catch (statusError) {
            status.textContent =
                'Filled Holder archive saved, but physical holder status ' +
                'could not be verified: ' + statusError.message +
                '. Retry Save Filled Holder without creating a duplicate.';
            return;
        }

        // Refresh catalog data without rebuilding the holder editor
        // or discarding the current substrate and insert assignments.
        let indexed = false;
        try {
            const catalog = await loadHolderCatalogV2();
            indexed = catalog.filled.some(function(entry) {
                return entry.entry_id === saved.entryId &&
                    entryIdFromReference(
                        filledPhysicalReference(entry.data || {})
                    ) === physicalId;
            });
        } catch (refreshError) {
            console.warn(
                'Filled Holder saved; catalog refresh pending:',
                refreshError
            );
        }

        // Update only the existing physical holder option.
        const select = document.getElementById('holderSelect');
        const option = select && Array.from(select.options).find(
            item => item.value === physicalId
        );

        if (option) {
            option.dataset.filledEntryId = saved.entryId;
            const currentStatus = holderWorkflowStatus(
                experimentState.holder.archiveData
            );
            option.dataset.status = currentStatus;
            option.textContent =
                (experimentState.holder.id || physicalId) +
                ' — ' + holderDisplayStatus(currentStatus, true);
        }

        status.style.color = '#173b22';
        status.textContent = indexed
            ? 'Successfully saved Filled Holder to NOMAD: ' + filename
            : 'Filled Holder saved to NOMAD: ' + filename +
              '. Catalog indexing is pending; do not upload again.';
    } catch (error) {
        status.textContent = 'Filled holder save failed: ' + error.message;
    } finally {
        if (button) button.disabled = false;
    }
}


// Preserve existing SubstrateMbe processing metadata across MBE growth.
// Use only existing PDI quantities and the NOMAD archive edit API.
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


async function markFilledHolderGrownInNomad(filled, writer) {
    if (!filled || !filled.entryId || !experimentState.holder) {
        throw new Error('Missing filled or physical holder reference.');
    }

    const before = await writer.getArchive(filled.entryId);
    if (before.data.m_def !==
        'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI') {
        throw new Error('Unexpected Filled Holder schema.');
    }

    if (entryIdFromReference(filledPhysicalReference(before.data)) !==
        experimentState.holder.entryId) {
        throw new Error('Filled Holder physical reference mismatch.');
    }

    if (before.metadata && before.metadata.published === true) {
        throw new Error('Filled Holder archive is published/read-only.');
    }

    const reserved = new Set(['empty', 'ungrown', 'filled', 'grown']);
    const existing = Array.isArray(before.data.tags)
        ? before.data.tags : [];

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


function loadedFilledAssignmentsMatch(savedPositions) {
    if (!Array.isArray(savedPositions)) return false;
    const local = experimentState.positions || {};
    const seen = new Set();

    for (const saved of savedPositions) {
        if (!saved || !saved.name || seen.has(saved.name) ||
            !Object.prototype.hasOwnProperty.call(local, saved.name)) {
            return false;
        }
        seen.add(saved.name);
        const current = local[saved.name] || {};
        const substrateId = entryIdFromReference(
            referenceValue(saved.substrate)
        ) || null;
        const insertId = entryIdFromReference(
            referenceValue(saved.insert_reduction)
        ) || null;
        const usage = saved.position_usage ||
            (substrateId ? 'substrate' : null);

        if ((current.substrate?.entryId || null) !== substrateId ||
            (current.insertReduction?.entryId || null) !== insertId ||
            (current.position_usage || null) !== usage) {
            return false;
        }
    }

    return Object.entries(local).every(([name, position]) =>
        seen.has(name) ||
        !(position.position_usage || position.substrate ||
          position.insertReduction)
    );
}

async function confirmedFilledHolderForExperiment(uploadId) {
    const holder = experimentState.holder;
    if (!holder?.entryId) {
        throw new Error('No physical holder selected.');
    }

    const loaded = holder.filledHolder;
    let filled = experimentState.savedFilledHolder;

    if (loaded && (!filled || filled.entryId !== loaded.entryId)) {
        if (holder.workflowStatus !== 'filled') {
            throw new Error(
                'The physical holder is not in the filled state.'
            );
        }

        const catalogEntry = (holderCatalogState?.filled || []).find(
            item => item.entry_id === loaded.entryId
        );
        const storedUpload = loaded.uploadId ||
            catalogEntry?.upload_id || '';

        if (!loaded.entryId || !storedUpload) {
            throw new Error('Saved Filled Holder identity is incomplete.');
        }
        if (storedUpload !== uploadId) {
            throw new Error(
                'The existing Filled Holder belongs to a different upload. ' +
                'Select its original target upload; do not save it again.'
            );
        }
        if (loaded.published) {
            throw new Error(
                'The existing Filled Holder is published and cannot be ' +
                'updated by this experiment workflow.'
            );
        }

        // Read the existing NOMAD archive. Never create a second holder.
        const archive = await newMbeWriter().getArchive(loaded.entryId);
        const data = archive.data || {};

        if (data.m_def !==
            'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI') {
            throw new Error('Saved entry is not a FilledSubstrateHolderPDI.');
        }
        if (entryIdFromReference(filledPhysicalReference(data)) !==
            holder.entryId) {
            throw new Error(
                'Saved Filled Holder references a different physical holder.'
            );
        }
        if (!loadedFilledAssignmentsMatch(data.positions)) {
            throw new Error(
                'Saved loadout differs from the displayed holder assignments. ' +
                'No upload performed.'
            );
        }

        filled = {
            entryId: loaded.entryId,
            uploadId: storedUpload,
            filename: loaded.mainfile || catalogEntry?.mainfile || '',
            reference: window.NomadMbeWriter.ref(
                storedUpload, loaded.entryId
            ),
            fingerprint: currentLoadoutFingerprint()
        };
        experimentState.savedFilledHolder = filled;
    }

    if (!filled) {
        throw new Error(
            'No verified saved Filled Holder is available. ' +
            'Do not create a duplicate.'
        );
    }
    if (filled.uploadId !== uploadId) {
        throw new Error('Target upload differs from the saved Filled Holder.');
    }
    if (filled.fingerprint !== currentLoadoutFingerprint()) {
        throw new Error(
            'Holder assignments have changed since saving. ' +
            'The existing archive will not be overwritten.'
        );
    }
    return filled;
}

async function saveExperimentToNomad() {
    const button = document.getElementById('saveExperimentButton');
    const status = document.getElementById('experimentSaveStatus');

    function setExperimentSaveStatus(kind, message) {
        if (!status) return;

        const themes = {
            pending: {
                background: '#f3f4f6',
                foreground: '#374151',
                border: '#9ca3af',
                symbol: '…'
            },
            success: {
                background: '#dcfce7',
                foreground: '#14532d',
                border: '#22c55e',
                symbol: '✓'
            },
            error: {
                background: '#fee2e2',
                foreground: '#991b1b',
                border: '#ef4444',
                symbol: '✕'
            }
        };

        const theme = themes[kind];
        if (!theme) throw new Error('Invalid save status: ' + kind);

        status.textContent = theme.symbol + '  ' + message;
        status.style.backgroundColor = theme.background;
        status.style.color = theme.foreground;
        status.style.border = '2px solid ' + theme.border;
        status.style.borderRadius = '6px';
        status.style.padding = '12px 16px';
        status.style.marginTop = '12px';
        status.style.fontWeight = '600';
        status.style.lineHeight = '1.5';

        status.setAttribute('data-save-state', kind);
        status.setAttribute(
            'role', kind === 'error' ? 'alert' : 'status'
        );
        status.setAttribute(
            'aria-live', kind === 'error' ? 'assertive' : 'polite'
        );
    }

    if (button) button.disabled = true;
    setExperimentSaveStatus('pending', 'Saving MBE experiment...');
    try {
        const uploadId = selectedWritableUpload();
        const filled =
            await confirmedFilledHolderForExperiment(uploadId);
        const processingHistory = await captureProcessingHistory(
            filled, newMbeWriter()
        );
        if (!experimentState.savedExperiment) {
            const fresh = await PdiSampleLifecycle.load(nomadApiBase());
            for (const record of processingHistory) {
                const sample = fresh.byId.get(record.id);
                if (!sample || !fresh.available(sample))
                    throw new Error('Sample already superseded or unavailable: ' + record.id);
                if (record.schema === PdiSampleLifecycle.STACK &&
                    !fresh.byId.has(PdiSampleLifecycle.refId(sample.data.substrate)))
                    throw new Error('Thin Film Stack has no accessible underlying substrate: ' + record.id);
            }
        }
        const layers = validateNominalLayers();
        const draft = window.NomadMbeDrafts.build(
            experimentState, layers, nomadArchiveReference, xyForFilledHolderPosition
        );
        const growthId = experimentState.growthRunId.trim();
        const snapshot = JSON.stringify(draft.post_normalization_plan);
        const saved = experimentState.savedExperiment;
        let experiment;
        const writer = newMbeWriter();
        if (saved) {
            if (saved.uploadId !== uploadId || saved.growthId !== growthId ||
                saved.snapshot !== snapshot || saved.filledReference !== filled.reference) {
                throw new Error('Experiment already created with different data. Original archives will not be overwritten.');
            }
            experiment = saved;
        } else {
            const filename = experimentSafePart(growthId) + '_mbe_exp.archive.json';
            setExperimentSaveStatus(
                'pending',
                'Creating ExperimentMbePDI; original normalizer will create Layer 1...'
            );
            // Original ExperimentMbePDI.description is a verified original
            // quantity. Preserve nominal layer metadata as descriptive text
            // without inventing typed metainfo fields or modifying normalizers.
            const experimentData = Object.assign({}, draft.original_sections.mbe);
            experimentData.description = 'Nominal layer plan (all occupied positions):\n' +
                layers.map(function(layer) {
                    return 'Layer ' + layer.number + ': ' + (layer.composition || 'unspecified') +
                        (layer.thicknessNm === null ? '' : ', ' + layer.thicknessNm + ' nm') +
                        (layer.dopant ? ', dopant ' + layer.dopant : '') +
                        (layer.notes ? ', notes: ' + layer.notes : '');
                }).join('\n');
            experiment = await writer.createExperiment(
                uploadId, filename, experimentData, filled.reference
            );
            experiment.growthId = growthId;
            experiment.snapshot = snapshot;
            experiment.filledReference = filled.reference;
            experimentState.savedExperiment = experiment;
        }
        setExperimentSaveStatus(
            'pending',
            'Verifying original Layer 1 and connecting optional layers...'
        );
        const result = await writer.addExtraLayers(
            uploadId, experiment.entryId, draft.post_normalization_plan
        );

        await preserveProcessingHistory(
            processingHistory, writer
        );

        // Experiment saved: mark the historical Filled Holder grown.
        // Preserve its name, lab_id, references and geometry.
        await markFilledHolderGrownInNomad(filled, writer);

        // Update the current state of the physical holder separately.
        await setPhysicalHolderWorkflowStatus('grown');
        experimentState.experimentSaved = true;
        document.getElementById('startNewExperimentButton').style.display = '';
        const count = result.reduce((n, item) => n + item.extraLayers, 0);
        setExperimentSaveStatus(
            'success',
            'Saved and verified experiment. ' + result.length +
                ' stack(s), ' + count + ' optional layer reference(s).'
        );

        // Automatically prepare the next experiment only after verified success.
        try {
            await startNewExperiment();
            setExperimentSaveStatus(
                'success',
                'Experiment saved and verified. Ready for the next experiment.'
            );
        } catch (refreshError) {
            document.getElementById('startNewExperimentButton').style.display = '';
            setExperimentSaveStatus(
                'success',
                'Experiment saved and verified. Catalog refresh failed: ' +
                refreshError.message + '. Retry Start new experiment.'
            );
        }

    } catch (error) {
        setExperimentSaveStatus(
            'error',
            'Experiment save incomplete: ' + error.message +
                (experimentState.savedExperiment
                    ? ' Experiment entry exists; retry to resume, do not create a duplicate.'
                    : ' No experiment entry was confirmed.')
        );
    } finally {
        if (button) button.disabled = false;
    }
}


async function emptyCurrentHolder() {
    const status = document.getElementById('filledHolderSaveStatus');
    const button = document.getElementById('emptyHolderButton');
    const holder = experimentState.holder;

    if (!holder || !holder.archiveData) {
        if (status) status.textContent = 'Select a physical holder first.';
        return;
    }

    // Do not use window.confirm inside the NOMAD dashboard iframe.
    // Sandboxed iframes may suppress native modal dialogs.
    if (button && button.dataset.confirmEmptyId !== holder.entryId) {
        button.dataset.confirmEmptyId = holder.entryId;
        button.textContent = 'Confirm Empty Holder';

        const cancel = document.createElement('button');
        cancel.id = 'cancelEmptyHolderButton';
        cancel.type = 'button';
        cancel.className = 'secondary';
        cancel.textContent = 'Cancel';

        cancel.addEventListener('click', function() {
            delete button.dataset.confirmEmptyId;
            button.textContent = 'Empty Holder';
            cancel.remove();
            if (status) {
                status.textContent = 'Empty Holder cancelled.';
            }
        });

        button.insertAdjacentElement('afterend', cancel);

        if (status) {
            status.textContent =
                'Confirm that all samples have been physically removed from ' +
                holder.id + '. Click Confirm Empty Holder to update NOMAD.';
            status.scrollIntoView({block: 'center'});
        }
        return;
    }

    if (button) {
        delete button.dataset.confirmEmptyId;
        button.textContent = 'Empty Holder';
    }
    document.getElementById('cancelEmptyHolderButton')?.remove();

    if (button) button.disabled = true;

    try {
        if (status) status.textContent =
            'Updating physical holder status in NOMAD...';

        // Must succeed and be verified before local assignments are cleared.
        await setPhysicalHolderWorkflowStatus('empty');

        const physicalPositions =
            Array.isArray(holder.archiveData.positions)
                ? holder.archiveData.positions : [];

        experimentState.positions = {};

        physicalPositions.forEach(function(position) {
            if (position.name) {
                experimentState.positions[position.name] =
                    makePositionState(position);
            }
        });

        experimentState.activePositionName = null;
        experimentState.currentFilledDirty = true;
        experimentState.savedFilledHolder = null;

        // Only local active occupancy is cleared.
        // Historical NOMAD archives remain unchanged.
        renderHolder();
        renderTreatmentHistory();
        updateStatePreview();

        if (status) {
            status.textContent =
                'Physical holder confirmed EMPTY in NOMAD. ' +
                'Local assignments cleared. Historical archives preserved.';
        }

    } catch (error) {
        console.error(error);
        if (status) {
            status.textContent =
                'Empty Holder failed: ' + error.message +
                '. Local assignments were not cleared.';
        }
    } finally {
        if (button) button.disabled = false;
    }
}

function resetHolderSelection(clearSelect) {
    experimentState.holder = null;
    experimentState.positions = {};
    experimentState.activePositionName = null;
    experimentState.currentFilledDirty = false;
    updateEmptyHolderButton('empty');
    if (clearSelect) document.getElementById('holderSelect').value = '';
    document.getElementById('holderLabel').textContent = 'No holder selected';
    document.getElementById('holderGrid').innerHTML = '';
    document.getElementById('substratePicker').style.display = 'none';
    const wrap = document.getElementById('holderImageWrap');
    if (wrap) wrap.style.display = 'none';
    updateCombinedId();
    updateStatePreview();
    renderTreatmentHistory();
}


async function startNewExperiment() {
    const targetUpload = document.getElementById('targetUpload').value;
    experimentState.growthRunId = '';
    experimentState.nominalLayers = [{composition: '', thicknessNm: '', dopant: '', notes: ''}];
    renderNominalLayers();
    experimentState.experimentSaved = false;
    experimentState.savedFilledHolder = null;
    experimentState.savedExperiment = null;
    document.getElementById('growthRunId').value = '';
    document.getElementById('experimentSaveStatus').textContent = 'Configure the next experiment.';
    document.getElementById('filledHolderSaveStatus').textContent =
        'No holder loadout saved for this new experiment.';
    document.getElementById('startNewExperimentButton').style.display = 'none';
    resetHolderSelection(true);
    await Promise.all([initialiseHolderSelect(), refreshSubstrateData()]);
    if (targetUpload) document.getElementById('targetUpload').value = targetUpload;
}


function updateCombinedId() {
    const element = document.getElementById('combinedId');
    if (experimentState.growthRunId && experimentState.holder) {
        element.textContent = experimentState.growthRunId + '@' + experimentState.holder.id;
    } else {
        element.textContent = '—';
    }
}


function downloadLocalMbeDraft() {
    const status = document.getElementById('experimentSaveStatus');
    try {
        const draft = window.NomadMbeDrafts.build(
            experimentState, validateNominalLayers(), nomadArchiveReference,
            xyForFilledHolderPosition
        );
        const filename = experimentSafePart(experimentState.growthRunId || 'MBE') +
            '_LOCAL_DRAFT_NOT_NOMAD_ENTRY.json';
        const blob = new Blob([JSON.stringify(draft, null, 2)],
            {type: 'application/json'});
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        if (status) status.textContent =
            'Local draft exported. This is NOT a NOMAD archive and nothing was uploaded.';
    } catch (error) {
        if (status) status.textContent = 'Draft export failed: ' + error.message;
    }
}


function configureOriginalSchemaWriteSafety() {
    // The original PDI EntryData classes have been verified. Keep the explicit
    // save actions enabled; each verifies the response before advancing.
    for (const id of ['saveFilledHolderButton', 'saveExperimentButton']) {
        const button = document.getElementById(id);
        if (button) button.disabled = false;
    }
    const filled = document.getElementById('filledHolderSaveStatus');
    const experiment = document.getElementById('experimentSaveStatus');
    if (filled) filled.textContent = 'Choose a writable upload and save this loadout.';
    if (experiment) experiment.textContent =
        'Save the filled holder first. Layer 1 comes from the original normalizer; optional layers are linked afterwards.';
}

async function initialiseWorkflowV2() {
    configureOriginalSchemaWriteSafety();
    renderNominalLayers();
    installTargetUploadPersistence();

    await loadUploads();
    restoreTargetUploadSelection();

    /*
     * Growth Run IDs are never persisted between
     * completed/reloaded experiment sessions.
     */
    experimentState.growthRunId = '';

    const growthInput =
        document.getElementById(
            'growthRunId'
        );

    if (growthInput) {
        growthInput.value = '';
    }

    initialiseSubstrateFilterEvents();

    await Promise.all([
        initialiseSubstrates(),
        initialiseTreatmentHistory(),
        initialiseHolderSelect(),
    ]);

    updateCombinedId();
    updateStatePreview();
}

initialiseWorkflowV2().then(function() {
    if (isInsidePdiLab()) {
        window.parent.postMessage(
            {
                type: 'pdi-lab:ready',
                app: 'experiment'
            },
            window.location.origin
        );
    }
});
