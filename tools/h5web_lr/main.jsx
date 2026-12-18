import React from 'react';
import {createRoot} from 'react-dom/client';
import axios from 'axios';

import {
    App,
    H5GroveProvider,
    createAxiosFetcher
} from '@h5web/app';

import '@h5web/app/styles.css';

const root = createRoot(document.getElementById('root'));

try {
    const q = new URLSearchParams(location.search);

    const uploadId = q.get('upload_id');
    const file = q.get('file');
    const path = q.get('path');
    const api = new URL(q.get('api') || '', location.origin);

    function safePath(value) {
        return typeof value === 'string' &&
            value.length > 0 &&
            !value.includes('\\') &&
            !value.split('/').includes('..');
    }

    if (
        !/^[-_A-Za-z0-9]+$/.test(uploadId || '') ||
        !safePath(file) ||
        file.startsWith('/') ||
        !safePath(path) ||
        !path.startsWith('/') ||
        api.origin !== location.origin ||
        !/\/h5grove\/?$/.test(api.pathname)
    ) {
        throw new Error('Invalid NOMAD HDF5 reference');
    }

    const client = axios.create({
        adapter: 'fetch',
        withCredentials: true,
        params: {
            upload_id: uploadId,
            source: 'raw'
        }
    });

    const fetcher = createAxiosFetcher(client);

    root.render(
        <H5GroveProvider
            url={api.href.replace(/\/$/, '')}
            filepath={file}
            fetcher={fetcher}
        >
            <App
                initialPath={path}
                sidebarOpen={q.get('view') === 'growth'}
                disableDarkMode
            />
        </H5GroveProvider>
    );

} catch (error) {
    root.render(
        <p style={{padding: '16px', color: '#b02020'}}>
            HDF5 data unavailable: {error.message}
        </p>
    );
}
