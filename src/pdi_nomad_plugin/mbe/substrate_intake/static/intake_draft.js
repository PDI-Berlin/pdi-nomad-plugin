(function (root) {
    'use strict';

    function captureFields(doc, ids) {
        const fields = {};

        for (const id of ids) {
            const node = doc.getElementById(id);
            if (!node) continue;

            fields[id] = {
                value: node.value,
                checked: node.type === 'checkbox' ? node.checked : null,
                origin: node.dataset.pdiFieldOrigin || null,
                defaultApplied: node.dataset.pdiDefaultApplied === 'true'
            };
        }

        return fields;
    }

    function restoreFields(doc, ids, fields) {
        for (const id of ids) {
            const node = doc.getElementById(id);
            const saved = fields[id];

            if (!node || !saved) continue;

            // Restore dynamically loaded NOMAD enum options.
            if (
                ['phys_bravais', 'phys_conductivity'].includes(id) &&
                saved.value &&
                !Array.from(node.options).some(o => o.value === saved.value)
            ) {
                const option = doc.createElement('option');
                option.value = saved.value;
                option.textContent = saved.value;
                node.appendChild(option);
            }

            node.value = saved.value ?? '';

            if (node.type === 'checkbox') {
                node.checked = saved.checked === true;
            }

            delete node.dataset.pdiFieldOrigin;
            delete node.dataset.pdiDefaultApplied;

            if (['box', 'reference'].includes(saved.origin)) {
                node.dataset.pdiFieldOrigin = saved.origin;
            }

            if (saved.defaultApplied) {
                node.dataset.pdiDefaultApplied = 'true';
            }
        }
    }

    function captureDopants(container) {
        return Array.from(
            container.querySelectorAll('.pdi-dopant-row')
        ).map(row => ({
            fields: Object.fromEntries(
                Array.from(row.querySelectorAll('input[data-key]'))
                    .map(input => [input.dataset.key, input.value])
            ),
            basis: row.querySelector('.pdi-ysz-basis')?.value || 'manual',
            concentration:
                row.querySelector('.pdi-ysz-input')?.value || ''
        }));
    }

    function missingAttachments(expected, current) {
        const missing = [];

        for (const [id, names] of Object.entries(expected)) {
            for (const name of names) {
                if (!(current[id] || []).includes(name)) {
                    missing.push(name);
                }
            }
        }

        return missing;
    }

    const helpers = {
        captureFields,
        restoreFields,
        captureDopants,
        missingAttachments
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = helpers;
    }

    if (!root.document) return;

    const doc = root.document;

    function initialize() {
        const actions = doc.getElementById('intakeDraftActions');

        if (
            new URLSearchParams(root.location.search).get('repair') === '1'
        ) {
            if (actions) actions.hidden = true;
            return;
        }

        if (!actions || !root.pdiIntakeDraftFieldIds) return;

        actions.hidden = false;

        const el = id => doc.getElementById(id);
        const status = el('intakeDraftStatus');
        const container = el('pdiDopantRows');

        const ids = [
            ...root.pdiIntakeDraftFieldIds(),
            'checkinLinkParents'
        ];

        const attachmentIds = ['boxPhoto', 'informationSheet'];

        const key = 'pdi-substrate-checkin-draft-v1:' +
            root.location.pathname;

        let timer = null;
        let ready = false;
        let baseline = null;
        let expected = {};

        function attachments() {
            return Object.fromEntries(
                attachmentIds.map(id => [
                    id,
                    Array.from(el(id)?.files || []).map(f => f.name)
                ])
            );
        }

        function snapshot() {
            const current = attachments();

            const remembered = Object.fromEntries(
                attachmentIds.map(id => [
                    id,
                    [...new Set([
                        ...(expected[id] || []),
                        ...(current[id] || [])
                    ])]
                ])
            );

            return {
                version: 1,
                fields: captureFields(doc, ids),
                dopants: captureDopants(container),
                dopantOrigin: container.dataset.pdiFieldOrigin || null,
                electronicReferences:
                    root.pdiIntakeCaptureElectronicDraft(),
                attachments: remembered
            };
        }

        function warning() {
            const missing = missingAttachments(
                expected, attachments()
            );

            return missing.length
                ? ' Re-select local attachments: ' + missing.join(', ') + '.'
                : '';
        }

        function persist() {
            if (!ready) return;

            try {
                const value = JSON.stringify(snapshot());

                if (value === baseline) {
                    root.sessionStorage.removeItem(key);
                    return;
                }

                root.sessionStorage.setItem(key, value);

                status.textContent =
                    'Draft saved locally in this tab.' + warning();

            } catch (error) {
                status.textContent =
                    'Draft could not be saved: ' + error.message;
            }
        }

        function schedule() {
            if (!ready) return;

            root.clearTimeout(timer);
            timer = root.setTimeout(persist, 150);
        }

        function clear() {
            root.clearTimeout(timer);
            expected = {};

            baseline = JSON.stringify(snapshot());

            try {
                root.sessionStorage.removeItem(key);
                status.textContent = 'Draft cleared.';
            } catch (error) {
                status.textContent =
                    'Could not clear stored draft: ' + error.message;
            }
        }

        function restore(saved) {
            if (saved.version !== 1 || !saved.fields ||
                !Array.isArray(saved.dopants)) {
                throw new Error('Unsupported draft format.');
            }

            restoreFields(doc, ids, saved.fields);

            root.pdiIntakeRestoreElectronicDraft(
                saved.electronicReferences || []
            );

            container.replaceChildren();

            for (const dopant of saved.dopants) {
                root.pdiIntakeAddDopant();

                const row = container.lastElementChild;

                for (const input of row.querySelectorAll('input[data-key]')) {
                    const value = dopant.fields?.[input.dataset.key];

                    if (value !== undefined) {
                        input.value = value;
                    }
                }

                const basis = row.querySelector('.pdi-ysz-basis');
                const concentration = row.querySelector('.pdi-ysz-input');

                if (basis && concentration) {
                    if (Array.from(basis.options).some(
                        opt => opt.value === dopant.basis
                    )) {
                        basis.value = dopant.basis;
                    }

                    basis.dispatchEvent(
                        new root.Event('change', {bubbles: true})
                    );

                    concentration.value = dopant.concentration || '';

                    if (basis.value !== 'manual') {
                        concentration.dispatchEvent(
                            new root.Event('input', {bubbles: true})
                        );
                    }
                }
            }

            delete container.dataset.pdiFieldOrigin;

            if (['box', 'reference'].includes(saved.dopantOrigin)) {
                container.dataset.pdiFieldOrigin = saved.dopantOrigin;
            }

            expected = Object.fromEntries(
                attachmentIds.map(id => [
                    id,
                    Array.isArray(saved.attachments?.[id])
                        ? saved.attachments[id].filter(
                            name => typeof name === 'string'
                        )
                        : []
                ])
            );

            root.updateMaterialFields();
            root.updateGeometryFields();
            root.updatePreview();
        }

        baseline = JSON.stringify(snapshot());

        try {
            const stored = root.sessionStorage.getItem(key);

            if (stored) {
                restore(JSON.parse(stored));
                status.textContent =
                    'Previous draft restored.' + warning();
            } else {
                status.textContent =
                    'Form changes are saved automatically in this tab.';
            }
        } catch (error) {
            status.textContent =
                'Draft could not be restored: ' + error.message;
        }

        ready = true;

        // Also track changes made programmatically by OCR and references.
        const originalPreview = root.updatePreview;

        root.updatePreview = function () {
            const result = originalPreview.apply(this, arguments);
            schedule();
            return result;
        };

        doc.addEventListener('input', schedule);
        doc.addEventListener('change', schedule);

        if (root.MutationObserver) {
            const observer = new root.MutationObserver(schedule);
            observer.observe(container, {
                childList: true,
                subtree: true
            });
        }

        root.addEventListener('pagehide', persist);

        doc.addEventListener('visibilitychange', () => {
            if (doc.visibilityState === 'hidden') persist();
        });

        let clearRequested = false;

        function flushClear() {
            if (!clearRequested) return;

            if (root.pdiIntakeUploadState?.isSaving?.()) {
                status.textContent =
                    'Form will be cleared after the current write finishes.';
                return;
            }

            clearRequested = false;

            try {
                root.resetForm();
            } catch (error) {
                status.textContent =
                    'Clear form failed: ' + error.message;
            }
        }

        el('clearIntakeDraft').addEventListener('click', () => {
            const dialog = doc.createElement('dialog');

            dialog.innerHTML = `
                <form method="dialog">
                    <h3>Clear form?</h3>
                    <p>Remove all substrate inputs, attachments
                    and the local draft?</p>
                    <p>The selected target upload will be retained.</p>
                    <div style="display:flex;gap:12px;justify-content:flex-end">
                        <button class="secondary" value="cancel" autofocus>
                            Cancel
                        </button>
                        <button value="clear">Clear form</button>
                    </div>
                </form>
            `;

            dialog.addEventListener('close', () => {
                const approved = dialog.returnValue === 'clear';
                dialog.remove();

                if (approved) {
                    clearRequested = true;
                    flushClear();
                }
            }, {once: true});

            doc.body.appendChild(dialog);
            dialog.showModal();
        });

        root.PdiIntakeDraft = {
            clear,
            flushClear,
            persist,
            confirmAttachments() {
                const missing = missingAttachments(
                    expected, attachments()
                );

                if (!missing.length) return true;

                return root.confirm(
                    'The following local attachments were not restored: ' +
                    missing.join(', ') +
                    '. Continue without restoring these original attachments?'
                );
            }
        };
    }

    if (doc.readyState === 'loading') {
        doc.addEventListener('DOMContentLoaded', initialize);
    } else {
        initialize();
    }

})(typeof window !== 'undefined' ? window : globalThis);
