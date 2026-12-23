'use strict';

const API = String(window.NOMAD_API_BASE || '/api/v1').replace(/\/$/, '');
const SUBSTRATE = 'pdi_nomad_plugin.mbe.materials.SubstrateMbe';
const CUT = 'pdi_nomad_plugin.general.schema.SampleCutPDI';

const OPERATIONS = {
    annealed: [
        'pdi_nomad_plugin.general.schema.AnnealingPDI',
        'nomad_material_processing.general.Annealing'
    ],
    cleaned: [
        'pdi_nomad_plugin.general.schema.CleaningPDI',
        'nomad_material_processing.general.Cleaning'
    ],
    etched: [
        'pdi_nomad_plugin.general.schema.EtchingPDI',
        'nomad_material_processing.general.Etching'
    ],
    backcoated: [
        'pdi_nomad_plugin.general.schema.BackSideCoatingPDI'
    ]
};

const el = id => document.getElementById(id);
const show = (id, value) => el(id).textContent = String(value);

const safe = value => String(value ?? '').replace(
    /[&<>"']/g,
    c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])
);

function refId(ref) {
    const value = typeof ref === 'object' ? ref?.reference : ref;
    return String(value || '').match(/\/archive\/([^/#?]+)/)?.[1] || '';
}

function entryUrl(id, uploadId) {
    return PdiSampleLifecycle.entryUrl(API, uploadId, id, window.NOMAD_GUI_VERSION);
}

async function post(path, body) {
    const response = await fetch(API + path, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error(path + ': HTTP ' + response.status);
    return response.json();
}

async function archives(schema) {
    return PdiSampleLifecycle.query(API, schema, PdiSampleLifecycle.fields(['samples']), false);
}

const recentPageSize = 50;
let recentCursor = null;
let recentGeneration = 0;
let recentTotal = 0;
let recentBusy = false;
let recentTimer;

function recentQuery(type, term) {
    const clauses = [];
    if (type) clauses.push({entry_type:type});
    if (term) clauses.push({or:[
        {entry_name:term}, {entry_type:term}, {upload_id:term}, {entry_id:term}
    ]});
    return clauses.length > 1 ? {and:clauses} : clauses[0] || {};
}

async function loadRecent(reset = true) {
    if (!reset && (!recentCursor || recentBusy)) return;
    if (reset) {
        recentGeneration++;
        recentCursor = null;
        recent = [];
        recentTotal = null;
        el('recentRows').replaceChildren();
    }
    const generation = recentGeneration;
    recentBusy = true;
    el('recentMore').disabled = true;
    show('recentCount','Loading recent entries…');
    try {
        const type = el('entryType').value;
        const term = el('entrySearch').value.trim();
        const pagination = {page_size:recentPageSize, order_by:'entry_create_time', order:'desc'};
        if (recentCursor) pagination.page_after_value = recentCursor;
        const result = await post('/entries/query', {
            owner:'visible', query:recentQuery(type,term), pagination,
            required:{include:['entry_id','upload_id','entry_name','entry_type',
                'entry_create_time','upload_create_time']},
            ...(reset && !type && !term ? {
                aggregations:{entryTypes:{terms:{quantity:'entry_type',size:200}}}
            } : {})
        });
        if (generation !== recentGeneration) return;
        recentTotal = result.pagination?.total ?? null;
        const next = result.pagination?.next_page_after_value || null;
        if (next && next === recentCursor) throw new Error('Recent entries pagination stalled');
        recentCursor = next;
        const seen = new Set(recent.map(r => r.id));
        for (const r of result.data || []) {
            if (!r.entry_id || seen.has(r.entry_id)) continue;
            seen.add(r.entry_id);
            recent.push({id:r.entry_id, upload:r.upload_id || '',
                name:r.entry_name || r.entry_id, type:r.entry_type || 'Other',
                date:r.entry_create_time || r.upload_create_time || ''});
        }
        if (!type && !term && reset) {
            const types = new Set(recent.map(r => r.type));
            for (const bucket of result.aggregations?.entryTypes?.terms?.data || []) {
                if (typeof bucket.value === 'string') types.add(bucket.value);
            }
            el('entryType').replaceChildren(new Option('All entry types',''));
            for (const value of [...types].sort()) el('entryType').add(new Option(value,value));
        }
        renderRecent();
    } catch (error) {
        if (generation === recentGeneration) show('recentCount','Recent entries unavailable: '+error.message);
    } finally {
        if (generation === recentGeneration) {
            recentBusy = false;
            el('recentMore').disabled = !recentCursor;
        }
    }
}

function materialOf(data) {
    const formula = data.components
        ?.map(c => c?.pure_substance?.molecular_formula)
        .find(Boolean);

    const name = String(formula || data.material ||
        data.chemical_formula || '').trim();

    return {
        STO: 'SrTiO3',
        SrTiO3: 'SrTiO3',
        MgO: 'MgO',
        YSZ: 'YSZ',
        GdScO3: 'GdScO3'
    }[name] || name || 'Unspecified material';
}

function millimeters(value) {
    const number = Number(
        value !== null && typeof value === 'object'
            ? value.magnitude : value
    );
    return Number.isFinite(number) && number > 0
        ? number * 1000 : NaN;
}

function sizeOf(geometry) {
    const width = millimeters(geometry?.width);
    const length = millimeters(geometry?.length ?? geometry?.width);
    if (!Number.isFinite(width) || !Number.isFinite(length)) return 'Other';
    const fmt = n => String(Number(n.toFixed(3)));
    return `${fmt(length)}×${fmt(width)}`;
}

function ancestorsOf(id, parents) {
    const ids = new Set([id]);
    let current = id;
    while (parents.has(current) && !ids.has(parents.get(current))) {
        current = parents.get(current);
        ids.add(current);
    }
    return ids;
}

function openBatchRepairForm(batchId) {
    const base = API.replace(/\/api\/v1$/, '');
    const params = new URLSearchParams({repair:'1'});

    if (batchId) params.set('batch',batchId);

    window.open(
        base+'/dashboards/substrate-intake/?'+params,
        '_blank',
        'noopener'
    );
}

function renderMaterial(name, samples) {
    const keys = ['processed','annealed','cleaned','etched','backcoated'];
    const counts = {total:samples.length};
    const sizes = new Map();

    for (const key of keys) counts[key] = 0;
    for (const sample of samples) {
        for (const key of keys) if (sample[key]) counts[key]++;
        sizes.set(sample.size, (sizes.get(sample.size) || 0) + 1);
    }

    const metrics = [
        ['Total',counts.total],
        ['Processed',counts.processed],
        ...[...sizes].sort((a,b) =>
            a[0].localeCompare(b[0], undefined, {numeric:true})
        ).map(([size, count]) => [size === 'Other' ? 'Other' : size + ' mm', count]),
        ['Annealed',counts.annealed],
        ['Backcoated',counts.backcoated],
        ['Cleaned',counts.cleaned],
        ['Etched',counts.etched]
    ];

    const card = document.createElement('div');
    card.className = 'material';
    card.innerHTML = `
        <div class="matheader">
            <strong>${safe(name)}</strong>
            <span>${counts.total} available</span>
        </div>
        <div class="matcounts">
            ${metrics.map(([label,n]) =>
                `<div class="metric"><b>${n}</b><span>${label}</span></div>`
            ).join('')}
        </div>
        <details>
            <summary>Show substrate names ▾</summary>
            <div class="list"></div>
        </details>`;
    if (name === 'Unspecified material') {
        const button = document.createElement('button');
        button.type = 'button';
        button.style.marginTop = '8px';
        button.textContent = 'Redefine properties';
        button.onclick = () => openBatchRepairForm();
        card.appendChild(button);
    }

    const details = card.querySelector('details');
    details.addEventListener('toggle', function() {
        if (!details.open || details.dataset.loaded) return;
        details.dataset.loaded = 'true';
        const list = details.querySelector('.list');
        list.innerHTML = samples.slice().sort((a,b) =>
            a.name.localeCompare(b.name,undefined,{numeric:true})
        ).map(s => {
            const label = `${safe(s.name)} · ${safe(s.size)}${s.processed ? ' · processed' : ''}`;
            const url = entryUrl(s.id, s.uploadId);
            return url
                ? `<a href="${safe(url)}" target="_blank" rel="noopener">${label}</a>`
                : `<span title="Upload ID missing">${label}</span>`;
        }).join('');
    });
    return card;
}

let recent = [];

function renderRecent() {
    const rows = recent;
    show('recentCount', rows.length + (recentTotal === null ? '' : ' of ' + recentTotal) + ' entries · newest first');

    const body = el('recentRows');
    body.replaceChildren();

    for (const r of rows) {
        const tr = document.createElement('tr');
        const date = document.createElement('td');
        date.textContent = r.date
            ? new Date(r.date).toLocaleString('de-DE') : '—';

        const name = document.createElement('td');
        const link = document.createElement('a');
        link.textContent = r.name;
        const url = entryUrl(r.id, r.upload);
        if (url) {
            link.href = url;
            link.target = '_blank';
            link.rel = 'noopener';
            name.appendChild(link);
        } else {
            name.textContent = r.name;
        }

        const typeCell = document.createElement('td');
        typeCell.textContent = r.type;
        const upload = document.createElement('td');
        upload.textContent = r.upload;
        tr.append(date,name,typeCell,upload);
        body.appendChild(tr);
    }

    if (!rows.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 4;
        td.textContent = 'No matching entries.';
        tr.appendChild(td);
        body.appendChild(tr);
    }
}

function renderSubstrateProgress({loaded, checked, total, done}) {
    const bar = el('inventoryProgress');

    if (done) {
        bar.removeAttribute('value');
        show('status', loaded + ' / ' + loaded +
            ' substrates loaded · checking processing and growth history…');
    } else {
        const known = total !== null && total >= checked && total > 0;
        if (known) {
            bar.max = total;
            bar.value = checked;
        } else {
            bar.removeAttribute('value');
        }

        show('status',
            checked + (known ? ' / ' + total : '') +
            ' matching archives checked · ' +
            loaded + ' substrates loaded…');
    }
}

async function refresh() {
    const button = el('refresh');
    if (button.disabled) return;

    const label = button.textContent;
    button.disabled = true;
    button.textContent = 'Refreshing NOMAD…';
    button.setAttribute('aria-busy','true');

    const bar = el('inventoryProgress');
    bar.hidden = false;
    bar.removeAttribute('value');

    show('error','');
    show('status',
        'Request sent to NOMAD · waiting for the first substrate page…');
    void loadRecent();

    try {
        // One compact, paginated lookup per operation category; inherited
        // schemas may match the same entry, which query() deduplicates.
        const categories = Object.entries(OPERATIONS);
        const [lifecycle, results] = await Promise.all([
            PdiSampleLifecycle.load(API, {
                profile:'inventory',
                onSubstrateProgress:renderSubstrateProgress
            }),
            Promise.all(categories.map(([,schemas]) => archives(schemas)))
        ]);
        const catalog = new Map();

        catalog.set(SUBSTRATE, lifecycle.samples
            .filter(e => e.data.m_def === SUBSTRATE)
            .map(e => ({id:e.entry_id, data:e.data,
                metadata:{upload_id:e.upload_id, entry_name:e.entry_name}})));

        catalog.set(CUT, lifecycle.cuts);

        const parents = new Map();
        const cutParents = new Set();

        for (const sub of catalog.get(SUBSTRATE)) {
            const parent = refId(sub.data.parent_sample);
            if (parent) {
                parents.set(sub.id,parent);
                cutParents.add(parent);
            }
        }

        for (const cut of catalog.get(CUT)) {
            const parent = refId(cut.data.parent_sample);
            if (parent) cutParents.add(parent);
            for (const child of cut.data.children_samples || []) {
                const id = refId(child);
                if (parent && id) parents.set(id,parent);
            }
        }

        const operations = {};
        for (const [index,[key]] of categories.entries()) {
            const ids = new Set();
            for (const record of results[index]) {
                for (const sample of record.data.samples || []) {
                    const id = refId(sample);
                    if (id) ids.add(id);
                }
            }
            operations[key] = ids;
        }

        const samples = catalog.get(SUBSTRATE)
            .filter(sub =>
                sub.data.m_def === SUBSTRATE &&
                sub.data.grown !== true &&
                !cutParents.has(sub.id) &&
                !lifecycle.consumed.has(sub.id)
            ).map(sub => {
                const ancestry = ancestorsOf(sub.id,parents);
                const status = {};
                for (const [key,ids] of Object.entries(operations)) {
                    status[key] = [...ancestry].some(id => ids.has(id));
                }
                return {
                    id: sub.id,
                    uploadId: sub.metadata.upload_id || '',
                    name: String(sub.data.lab_id || sub.data.name ||
                        sub.metadata.entry_name || sub.id),
                    material: materialOf(sub.data),
                    size: sizeOf(sub.data.geometry),
                    ...status,
                    processed: sub.data.processed === true ||
                        Object.values(status).some(Boolean)
                };
            });

        const materials = new Map();
        for (const sample of samples) {
            if (!materials.has(sample.material)) {
                materials.set(sample.material,[]);
            }
            materials.get(sample.material).push(sample);
        }

        const box = el('materials');
        box.replaceChildren();
        for (const [name,list] of [...materials].sort(
            (a,b) => a[0].localeCompare(b[0])
        )) {
            box.appendChild(renderMaterial(name,list));
        }
        if (!materials.size) box.textContent = 'No available substrates found.';
        const stackBox = el('startingStacks');
        stackBox.replaceChildren();
        const startingStacks = lifecycle.samples.filter(entry =>
            entry.data.m_def === PdiSampleLifecycle.STACK &&
            lifecycle.available(entry) &&
            lifecycle.isStartingStack(entry.entry_id)
        ).map(entry => {
            const ancestry = lifecycle.ancestry(entry.entry_id);
            const status = {};
            for (const [key, ids] of Object.entries(operations)) {
                status[key] = [...ancestry].some(id => ids.has(id));
            }
            const fields = lifecycle.rootFields(entry);
            return {
                id: entry.entry_id, uploadId: entry.upload_id,
                name: entry.data.lab_id || entry.data.name || entry.entry_id,
                material: materialOf(fields), size: sizeOf(fields.geometry),
                ...status, processed: entry.data.processed === true ||
                    Object.values(status).some(Boolean)
            };
        });
        if (startingStacks.length) {
            stackBox.appendChild(renderMaterial('Thin Film Stack', startingStacks));
        } else {
            stackBox.textContent = 'No available Thin Film Stacks without a linked growth output.';
        }
        show('startingStackCount', startingStacks.length);


        show('total',samples.length);
        show('processed',samples.filter(s => s.processed).length);
        const sizeCounts = new Map();
        for (const sample of samples) {
            sizeCounts.set(sample.size, (sizeCounts.get(sample.size) || 0) + 1);
        }
        const summary = el('sizeSummary');
        summary.querySelectorAll('[data-dynamic-size]').forEach(n => n.remove());
        for (const [size, count] of [...sizeCounts].sort((a,b) =>
            a[0].localeCompare(b[0], undefined, {numeric:true})
        )) {
            const tile = document.createElement('div');
            tile.className = 'tile';
            tile.dataset.dynamicSize = '1';
            const label = document.createElement('div');
            label.className = 'muted';
            label.textContent = size === 'Other' ? 'Other / unspecified' : size + ' mm';
            const number = document.createElement('strong');
            number.textContent = String(count);
            tile.append(label, number);
            summary.appendChild(tile);
        }

        show('status',`Refresh complete · ${samples.length} available substrates · ${materials.size} materials · ${new Date().toLocaleTimeString()}`);

    } catch (error) {
        show('error','Inventory incomplete: ' + error.message);
        show('status','NOMAD data could not be loaded reliably.');
        console.error(error);
    } finally {
        bar.hidden = true;
        button.textContent = label;
        button.removeAttribute('aria-busy');
        button.disabled = false;
    }
}

let batchAuditGeneration=0;
let batchAuditReports=[];

function renderBatchAudit() {
    const report=batchAuditReports[Number(el('batchAuditSelect').value)];
    const host=el('batchAuditDetails');

    host.replaceChildren();
    if (!report) return;

    const p=document.createElement('p');
    const counts=state=>report.rows.filter(r=>r.state===state).length;

    p.textContent='Declared: '+(report.expected ?? 'unknown')+
        ' · Listed: '+report.listed+
        ' · Correct: '+counts('linked')+
        ' · Missing: '+counts('missing')+
        ' · Conflicts/unavailable: '+
            (counts('conflict')+counts('unavailable'))+
        (report.complete
            ? ' · Membership consistent'
            : ' · Membership incomplete; review required');

    host.appendChild(p);

    const table=document.createElement('table');
    table.innerHTML='<thead><tr><th>Child substrate</th>'+
        '<th>Parent status</th><th>Detail</th></tr></thead><tbody></tbody>';

    for (const r of report.rows) {
        const row=table.tBodies[0].insertRow();

        for (const value of [r.name,r.state,r.reason])
            row.insertCell().textContent=value;
    }

    host.appendChild(table);

    const repair = document.createElement('button');
    repair.type = 'button';
    repair.textContent = 'Redefine properties';
    repair.disabled = !report.complete;
    repair.onclick = () => openBatchRepairForm(report.batchId);

    host.appendChild(repair);
}

async function openBatchAudit() {
    const dialog=el('batchAuditDialog');

    if (!dialog.open) dialog.showModal();

    const generation=++batchAuditGeneration;
    const select=el('batchAuditSelect');

    batchAuditReports=[];
    select.replaceChildren();
    select.disabled=true;

    el('batchAuditDetails').replaceChildren();

    show('batchAuditStatus',
        'Reading batch, substrate and cut archives…');

    try {
        const L=PdiSampleLifecycle;

        const [batches,children,cuts]=await Promise.all([
            L.query(API,L.BATCH,L.fields([
                'name','lab_id','number_of_substrates','substrates'
            ])),
            L.query(API,L.SUBSTRATE,L.fields([
                'name','lab_id','parent_sample'
            ])),
            L.query(API,L.CUT,L.fields(['children_samples']))
        ]);

        if(generation!==batchAuditGeneration) return;

        batchAuditReports=L.auditBatchParents(batches,children,cuts)
            .sort((a,b)=>a.name.localeCompare(
                b.name,undefined,{numeric:true}));

        let linked=0,missing=0,issues=0;

        for(const [index,report] of batchAuditReports.entries()){
            const n=report.rows.filter(r=>r.state==='missing').length;

            linked+=report.rows.filter(r=>r.state==='linked').length;
            missing+=n;
            issues+=report.rows.filter(
                r=>r.state==='conflict'||r.state==='unavailable'
            ).length;

            select.add(new Option(
                report.name+' · '+n+' parent refs missing',
                String(index)
            ));
        }

        show('batchAuditStatus',
            batchAuditReports.length+' batches · '+
            linked+' correct links · '+
            missing+' missing links · '+
            issues+' conflicting/unavailable links · Read-only');

        select.disabled=!batchAuditReports.length;

        if(batchAuditReports.length) renderBatchAudit();

    } catch(error) {
        if(generation===batchAuditGeneration)
            show('batchAuditStatus','Audit failed: '+error.message);
    }
}

el('batchAudit').addEventListener('click',openBatchAudit);
el('batchAuditSelect').addEventListener('change',renderBatchAudit);
el('closeBatchAudit').addEventListener(
    'click',()=>el('batchAuditDialog').close());
el('batchAuditDialog').addEventListener(
    'close',()=>++batchAuditGeneration);

el('refresh').addEventListener('click',refresh);
el('entryType').addEventListener('change', () => {
    clearTimeout(recentTimer);
    void loadRecent();
});
el('entrySearch').addEventListener('input', () => {
    clearTimeout(recentTimer);
    recentGeneration++;
    recentCursor = null;
    el('recentMore').disabled = true;
    recentTimer = setTimeout(() => void loadRecent(), 350);
});
el('recentMore').addEventListener('click', () => void loadRecent(false));
refresh();

// Refresh only when the inventory page is entered or restored.
function inventoryIsVisible() {
    if (document.hidden) return false;
    try {
        const frame = window.frameElement;
        if (!frame) return true;
        if (!frame.isConnected || !frame.getClientRects().length) return false;
        for (let node = frame; node; node = node.parentElement) {
            const style = window.parent.getComputedStyle(node);
            if (node.hidden || node.getAttribute('aria-hidden') === 'true' ||
                style.display === 'none' || style.visibility === 'hidden') {
                return false;
            }
        }
    } catch (_) {
        return !document.hidden;
    }
    return true;
}

let inventoryWasVisible = inventoryIsVisible();
let previousRoute = '';
try { previousRoute = window.parent.location.href; } catch (_) {}

function checkInventoryEntry() {
    const visible = inventoryIsVisible();
    let route = previousRoute;
    try { route = window.parent.location.href; } catch (_) {}
    const entered = visible && (!inventoryWasVisible || route !== previousRoute);
    inventoryWasVisible = visible;
    previousRoute = route;
    if (entered && !el('refresh').disabled) refresh();
}

document.addEventListener('visibilitychange', checkInventoryEntry);
window.addEventListener('focus', checkInventoryEntry);
window.addEventListener('pageshow', event => {
    if (event.persisted && !el('refresh').disabled) refresh();
});

try {
    if (window.parent !== window) {
        const parentWindow = window.parent;

        // React/NOMAD navigation can hide or reveal an existing iframe.
        const observer = new MutationObserver(checkInventoryEntry);
        observer.observe(parentWindow.document.body, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ['style', 'class', 'hidden', 'aria-hidden']
        });

        parentWindow.addEventListener('popstate', checkInventoryEntry);
        parentWindow.addEventListener('hashchange', checkInventoryEntry);

        // Explicitly handle clicking an Inventory navigation item.
        parentWindow.document.addEventListener('click', event => {
            const target = event.target.closest?.('a,button,[role="tab"]');
            if (!target || !/inventory/i.test(
                (target.textContent || '') + ' ' +
                (target.getAttribute('aria-label') || '')
            )) return;

            parentWindow.requestAnimationFrame(() => {
                parentWindow.requestAnimationFrame(() => {
                    if (inventoryIsVisible() && !el('refresh').disabled) {
                        refresh();
                    }
                });
            });
        }, true);
    }
} catch (error) {
    console.warn('Parent navigation monitoring unavailable:', error);
}
