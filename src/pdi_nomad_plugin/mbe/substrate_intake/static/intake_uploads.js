(function (root) {
    'use strict';

    async function listUploads(fetcher, apiBase) {
        const uploads = new Map();
        const seenCursors = new Set();

        let cursor = null;
        let page = 1;

        for (let attempt = 0; attempt < 1000; attempt++) {
            const params = new URLSearchParams();
            params.append('roles', 'main_author');
            params.append('roles', 'coauthor');
            params.set('page_size', '100');

            if (cursor !== null) {
                params.set('page_after_value', cursor);
            } else if (page > 1) {
                params.set('page', String(page));
            }

            const response = await fetcher(
                apiBase + '/uploads?' + params.toString(),
                {cache: 'no-store'}
            );

            if (!response.ok) {
                throw new Error('Upload query failed: HTTP ' + response.status);
            }

            const result = await response.json();

            if (!Array.isArray(result.data)) {
                throw new Error('Invalid upload listing response.');
            }

            for (const upload of result.data) {
                if (!upload.upload_id) {
                    throw new Error('Upload ID missing from listing.');
                }
                uploads.set(upload.upload_id, upload);
            }

            const pg = result.pagination || {};
            const next = pg.next_page_after_value;

            if (next !== undefined && next !== null && next !== '') {
                if (seenCursors.has(next)) {
                    throw new Error('Upload pagination stalled.');
                }

                seenCursors.add(next);
                cursor = next;
                continue;
            }

            if (
                Number.isInteger(pg.total) &&
                uploads.size < pg.total
            ) {
                if (cursor !== null || !result.data.length) {
                    throw new Error('Incomplete upload listing.');
                }

                page++;
                continue;
            }

            return [...uploads.values()].filter(upload => !upload.published);
        }

        throw new Error('Upload pagination limit exceeded.');
    }

    async function createUpload(fetcher, apiBase, name) {
        const cleanName = name.trim();

        if (!cleanName) {
            throw new Error('Upload name is required.');
        }

        const params = new URLSearchParams({
            upload_name: cleanName,
            publish_directly: 'false'
        });

        const response = await fetcher(
            apiBase + '/uploads?' + params.toString(),
            {
                method: 'POST',
                headers: {
                    Accept: 'application/json'
                }
            }
        );

        if (!response.ok) {
            throw new Error('Upload creation failed: HTTP ' + response.status);
        }

        const result = await response.json();
        const upload = result.data || {};
        const id = result.upload_id;

        if (
            !id ||
            (upload.upload_id && upload.upload_id !== id) ||
            upload.published
        ) {
            throw new Error('New upload identity could not be verified.');
        }

        return {
            ...upload,
            upload_id: id,
            upload_name: upload.upload_name || cleanName
        };
    }

    function mount(options) {
        const doc = root.document;
        const el = id => doc.getElementById(id);

        const select = el('targetUpload');
        const status = el('uploadStatus');
        const save = el('saveButton');
        const refreshButton = el('refreshUploadsButton');
        const createButton = el('createUploadButton');
        const unlockButton = el('unlockIntakeButton');
        const cancelUnlockButton = el('cancelIntakeUnlockButton');
        let unlockRequested = false;


        const enabled = options.enabled;
        const prefix = 'pdi-substrate-intake-v1:' + root.location.pathname;

        const read = key => {
            try {
                return root.sessionStorage.getItem(prefix + key);
            } catch (_) {
                return null;
            }
        };

        const write = (key, value) => {
            try {
                if (value === null) {
                    root.sessionStorage.removeItem(prefix + key);
                } else {
                    root.sessionStorage.setItem(prefix + key, value);
                }
            } catch (_) {
                // In-memory write locking remains active.
            }
        };

        let busy = false;
        let saving = false;
        let verified = false;
        let confirmed = false;
        let locked = Boolean(read(':pending-write'));
        let running = null;
        if (!enabled) {
            el('intakeUploadActions').hidden = true;
        }

        function canSave() {
            return enabled && verified && !busy &&
                !saving && !locked && Boolean(select.value);
        }

        function sync() {
            if (!enabled) return;

            select.disabled = busy || saving || locked;
            refreshButton.disabled = busy || saving;
            save.disabled = !canSave();

            if (!locked || saving || busy) {
                unlockRequested = false;
            }

            unlockButton.hidden = !locked || saving;
            unlockButton.disabled = busy || saving;
            unlockButton.textContent = unlockRequested
                ? 'Confirm unlock'
                : 'Unlock after checking NOMAD';

            if (cancelUnlockButton) {
                cancelUnlockButton.hidden =
                    !locked || !unlockRequested || saving;
                cancelUnlockButton.disabled = busy || saving;
            }
        }

        function render(uploads, preferred) {
            select.replaceChildren();

            const placeholder = doc.createElement('option');
            placeholder.value = '';
            placeholder.textContent = 'Select target upload...';
            select.appendChild(placeholder);

            const sorted = [...uploads].sort((a, b) =>
                String(a.upload_name || '').localeCompare(
                    String(b.upload_name || ''),
                    undefined,
                    {numeric: true, sensitivity: 'base'}
                )
            );

            for (const upload of sorted) {
                const option = doc.createElement('option');
                option.value = upload.upload_id;
                option.textContent =
                    (upload.upload_name || 'Unnamed upload') +
                    ' — ' + upload.upload_id +
                    ' (' + (upload.entries ?? '?') + ' entries)';
                select.appendChild(option);
            }

            select.value = uploads.some(u => u.upload_id === preferred)
                ? preferred : '';

            write(':selected-upload', select.value || null);
        }

        function refresh() {
            if (!enabled || saving) return Promise.resolve(false);
            if (running) return running;
            if (busy) return Promise.resolve(false);

            const preferred = select.value || read(':selected-upload');

            busy = true;
            verified = false;
            sync();

            status.textContent = 'Refreshing NOMAD uploads...';

            running = (async () => {
                try {
                    const uploads = await listUploads(
                        root.fetch.bind(root), options.apiBase()
                    );

                    render(uploads, preferred);
                    verified = true;

                    status.textContent =
                        uploads.length + ' unpublished uploads available.' +
                        (preferred && !select.value
                            ? ' Previously selected upload is no longer available.'
                            : '');

                    return true;
                } catch (error) {
                    status.textContent =
                        'Refresh failed: ' + error.message +
                        ' Previous selection retained; refresh before saving.';
                    return false;
                } finally {
                    busy = false;
                    running = null;
                    sync();
                }
            })();

            return running;
        }

        function beginSave() {
            if (!canSave()) return false;

            saving = true;
            confirmed = false;

            // Persist the safety marker before any asynchronous archive write.
            write(':pending-write', select.value);
            sync();

            return true;
        }

        function confirmSave() {
            confirmed = true;
            write(':pending-write', null);
        }

        function finishSave(writeAttempted) {
            saving = false;

            locked = Boolean(writeAttempted && !confirmed);

            if (!locked) {
                write(':pending-write', null);
            }

            sync();
        }

        if (enabled) {
            select.addEventListener('change', () => {
                write(':selected-upload', select.value || null);
                sync();

                if (!locked) {
                    const saveStatus = el('saveStatus');
                    saveStatus.textContent = select.value
                        ? 'Ready: selected target upload.'
                        : 'Choose a writable upload before saving.';
                    saveStatus.className = select.value ? 'small' : 'warning';
                    saveStatus.style.color = '';
                }
            });

            refreshButton.addEventListener('click', refresh);
            createButton.href = options.apiBase()
                .replace(/\/api\/v1\/?$/, '') + '/gui/v2/projects';

            createButton.addEventListener('click', event => {
                if (event.ctrlKey || event.metaKey ||
                    event.shiftKey || event.altKey) return;

                status.textContent =
                    'Create the upload and configure its permissions in NOMAD. ' +
                    'Return here afterwards and click Refresh uploads.';

                let popup = null;

                try {
                    popup = root.open(
                        '',
                        '_blank',
                        'popup,width=1100,height=850,resizable=yes,scrollbars=yes'
                    );

                    if (popup) {
                        popup.opener = null;
                        popup.location.replace(createButton.href);
                        event.preventDefault();
                    }

                    // If the popup is blocked, the original link remains
                    // available as a standard new-tab navigation.

                } catch (_) {
                    if (popup) popup.close();
                }
            });

            unlockButton.addEventListener('click', () => {
                const saveStatus = el('saveStatus');

                if (!locked || busy || saving) {
                    saveStatus.textContent =
                        'Unlock unavailable while an operation is active.';
                    return;
                }

                if (!unlockRequested) {
                    unlockRequested = true;
                    saveStatus.className = 'warning';
                    saveStatus.style.color = '#b45309';
                    saveStatus.textContent =
                        'Confirm only after verifying the previous batch ' +
                        'and all generated substrates in NOMAD. ' +
                        'Do not submit the same batch again.';
                    sync();
                    return;
                }

                write(':pending-write', null);

                if (read(':pending-write')) {
                    saveStatus.className = 'warning';
                    saveStatus.style.color = '#b00020';
                    saveStatus.textContent =
                        'Unlock failed: the stored write lock remains active.';
                    return;
                }

                locked = false;
                unlockRequested = false;
                sync();

                saveStatus.className = 'small';
                saveStatus.style.color = '#15803d';
                saveStatus.textContent =
                    'Write lock successfully released after manual ' +
                    'verification. Reset the form before creating ' +
                    'the next batch.';
            });

            if (cancelUnlockButton) {
                cancelUnlockButton.addEventListener('click', () => {
                    unlockRequested = false;
                    sync();

                    const saveStatus = el('saveStatus');
                    saveStatus.className = 'warning';
                    saveStatus.style.color = '#b00020';
                    saveStatus.textContent =
                        'Unlock cancelled. Saving remains locked.';
                });
            }

            if (locked) {
                el('saveStatus').textContent =
                    'Previous write result requires verification in NOMAD. ' +
                    'Saving is locked.';
            }
        }

        sync();

        return {
            refresh,
            canSave,
            beginSave,
            confirmSave,
            finishSave,
            sync,
            isSaving: () => saving,
            canReset: () => enabled && !saving && !locked
        };
    }

    const api = {listUploads, createUpload, mount};

    root.PdiIntakeUploads = api;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
