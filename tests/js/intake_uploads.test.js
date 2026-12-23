const test = require('node:test');
const assert = require('node:assert/strict');

const {
    listUploads, createUpload
} = require(
    '../../src/pdi_nomad_plugin/mbe/substrate_intake/static/intake_uploads.js'
);

function response(data) {
    return {
        ok: true,
        json: async () => data
    };
}

test('Upload listing follows pagination and excludes published uploads', async () => {
    const calls = [];

    const fetcher = async url => {
        calls.push(url);

        if (calls.length === 1) {
            return response({
                data: [
                    {upload_id: 'a', published: false},
                    {upload_id: 'b', published: true}
                ],
                pagination: {
                    total: 3,
                    next_page_after_value: 'next'
                }
            });
        }

        return response({
            data: [{upload_id: 'c', published: false}],
            pagination: {total: 3}
        });
    };

    const uploads = await listUploads(fetcher, '/api/v1');

    assert.deepEqual(uploads.map(u => u.upload_id), ['a', 'c']);
    assert.match(calls[1], /page_after_value=next/);
});

test('Failed upload listing is not interpreted as an empty catalog', async () => {
    await assert.rejects(
        listUploads(
            async () => ({ok: false, status: 403}),
            '/api/v1'
        ),
        /403/
    );
});

test('New uploads are created through native NOMAD API', async () => {
    const upload = await createUpload(
        async (url, opts) => {
            assert.equal(opts.method, 'POST');
            assert.equal(opts.headers.Accept, 'application/json');
            assert.match(url, /upload_name=New\+Batch/);
            assert.match(url, /publish_directly=false/);

            return response({
                upload_id: 'new-id',
                data: {
                    upload_id: 'new-id',
                    upload_name: 'New Batch',
                    published: false
                }
            });
        },
        '/api/v1',
        'New Batch'
    );

    assert.equal(upload.upload_id, 'new-id');
});

test('Unverified upload creation is rejected', async () => {
    await assert.rejects(
        createUpload(
            async () => response({data: {}}),
            '/api/v1',
            'New Batch'
        ),
        /identity/
    );
});

test('Stalled pagination is rejected', async () => {
    await assert.rejects(
        listUploads(
            async () => response({
                data: [{upload_id: 'a'}],
                pagination: {next_page_after_value: 'same'}
            }),
            '/api/v1'
        ),
        /stalled/
    );
});

const {mount} = require(
    '../../src/pdi_nomad_plugin/mbe/substrate_intake/static/intake_uploads.js'
);

function browser(t, fetcher) {
    const store = new Map();

    function makeDocument() {
        const nodes = new Map();

        function makeNode() {
            return {
                value: '',
                textContent: '',
                style: {},
                hidden: false,
                disabled: false,
                options: [],
                handlers: {},
                replaceChildren() {
                    this.options = [];
                },
                appendChild(child) {
                    this.options.push(child);
                },
                addEventListener(type, fn) {
                    this.handlers[type] = fn;
                }
            };
        }

        return {
            getElementById(id) {
                if (!nodes.has(id)) nodes.set(id, makeNode());
                return nodes.get(id);
            },
            createElement: makeNode
        };
    }

    const globals = {
        document: makeDocument(),
        location: {pathname: '/substrate-intake'},
        fetch: fetcher,
        confirm: () => true,
        sessionStorage: {
            getItem: key => store.get(key) ?? null,
            setItem: (key, value) => store.set(key, value),
            removeItem: key => store.delete(key)
        }
    };

    for (const [key, value] of Object.entries(globals)) {
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);

        Object.defineProperty(globalThis, key, {
            value,
            configurable: true,
            writable: true
        });

        t.after(() => {
            if (descriptor) {
                Object.defineProperty(globalThis, key, descriptor);
            } else {
                delete globalThis[key];
            }
        });
    }

    function controller() {
        return mount({
            enabled: true,
            apiBase: () => '/api/v1'
        });
    }

    return {
        controller,
        el: id => globalThis.document.getElementById(id),
        reload() {
            globalThis.document = makeDocument();
            return controller();
        }
    };
}

test('Upload refresh failure retains selection but disables saving', async t => {
    let fail = false;

    const b = browser(t, async () => fail
        ? {ok: false, status: 503}
        : response({
            data: [{upload_id: 'u1', published: false}],
            pagination: {total: 1}
        })
    );

    const c = b.controller();

    await c.refresh();

    const select = b.el('targetUpload');
    select.value = 'u1';
    select.handlers.change();

    assert.equal(c.canSave(), true);

    fail = true;
    await c.refresh();

    assert.equal(select.value, 'u1');
    assert.equal(c.canSave(), false);
    assert.equal(b.el('saveButton').disabled, true);
});

test('Interrupted write remains locked after page reload and refresh', async t => {
    const b = browser(t, async () => response({
        data: [{upload_id: 'u1', published: false}],
        pagination: {total: 1}
    }));

    const first = b.controller();

    await first.refresh();

    const select = b.el('targetUpload');
    select.value = 'u1';
    select.handlers.change();

    assert.equal(first.beginSave(), true);
    assert.equal(first.canSave(), false);

    // Simulate reload before the original write returns.
    const reloaded = b.reload();

    await reloaded.refresh();

    assert.equal(b.el('targetUpload').value, 'u1');
    assert.equal(reloaded.canSave(), false);
    assert.equal(reloaded.beginSave(), false);
    assert.equal(b.el('saveButton').disabled, true);
    assert.equal(b.el('unlockIntakeButton').hidden, false);
});

test('Verified successful save releases the write lock', async t => {
    const b = browser(t, async () => response({
        data: [{upload_id: 'u1', published: false}],
        pagination: {total: 1}
    }));

    const c = b.controller();

    await c.refresh();

    const select = b.el('targetUpload');
    select.value = 'u1';
    select.handlers.change();

    assert.equal(c.beginSave(), true);

    c.confirmSave();
    c.finishSave(true);

    assert.equal(c.canSave(), true);
    assert.equal(b.el('saveButton').disabled, false);
});

test('Manual unlock requires explicit confirmation', async t => {
    let requests = 0;

    const b = browser(t, async () => {
        requests++;
        return response({
            data: [{upload_id: 'u1', published: false}],
            pagination: {total: 1}
        });
    });

    const first = b.controller();
    await first.refresh();

    const select = b.el('targetUpload');
    select.value = 'u1';
    select.handlers.change();

    assert.equal(first.beginSave(), true);
    first.finishSave(true);

    const c = b.reload();
    await c.refresh();

    const unlock = b.el('unlockIntakeButton');
    const cancel = b.el('cancelIntakeUnlockButton');
    const status = b.el('saveStatus');
    const before = requests;

    assert.equal(c.canSave(), false);
    assert.equal(c.canReset(), false);
    assert.equal(unlock.hidden, false);

    // First click requests confirmation without unlocking.
    unlock.handlers.click();

    assert.equal(unlock.textContent, 'Confirm unlock');
    assert.equal(cancel.hidden, false);
    assert.equal(c.canSave(), false);
    assert.equal(c.canReset(), false);
    assert.match(status.textContent, /Confirm only after/);

    // Cancellation must preserve the write lock.
    cancel.handlers.click();

    assert.equal(c.canSave(), false);
    assert.equal(c.canReset(), false);
    assert.equal(cancel.hidden, true);
    assert.match(status.textContent, /Unlock cancelled/);

    // Explicit confirmation releases the lock.
    unlock.handlers.click();
    unlock.handlers.click();

    assert.equal(c.canSave(), true);
    assert.equal(c.canReset(), true);
    assert.equal(unlock.hidden, true);
    assert.equal(cancel.hidden, true);
    assert.equal(status.style.color, '#15803d');
    assert.match(status.textContent, /successfully released/);

    // Unlock must not perform any NOMAD API requests.
    assert.equal(requests, before);

    // Reload must not restore the released lock.
    const reloaded = b.reload();
    await reloaded.refresh();

    assert.equal(reloaded.canSave(), true);
    assert.equal(reloaded.canReset(), true);
    assert.equal(b.el('unlockIntakeButton').hidden, true);
});
