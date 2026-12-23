from importlib import import_module
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, HTMLResponse
from nomad.config import config
from nomad.utils import hash as nomad_hash

app = FastAPI()

BASE_DIR = Path(__file__).resolve().parent
TEMPLATE_DIR = BASE_DIR / 'templates'
STATIC_DIR = BASE_DIR / 'static'


@app.get('/api/entry-id')
async def calculate_entry_id(
    upload_id: str,
    filename: str,
):
    return {
        'entry_id': nomad_hash(
            upload_id,
            filename,
        )
    }


@app.get('/', response_class=HTMLResponse)
async def index():
    # FIX: app.js used to guess its own deployment base path (/nomad-oasis)
    # by searching window.location.pathname for '/gui/' or '/dashboards/'.
    # That breaks whenever this page is loaded in a context where neither
    # substring is present in the URL (e.g. embedded inside NOMAD GUI v2),
    # causing every API call to 404. The backend always knows the real
    # base path, so inject it directly instead of guessing client-side.
    html = (TEMPLATE_DIR / 'index.html').read_text(encoding='utf-8')
    api_base = config.services.api_base_path.rstrip('/') + '/api/v1'
    injection = f'<script>window.NOMAD_API_BASE = {api_base!r};</script>'
    return html.replace(
        '<script src="./static/app.js"></script>',
        injection + '<script src="./static/app.js"></script>',
        1,
    )


@app.get('/static/styles.css')
async def styles():
    return FileResponse(
        STATIC_DIR / 'styles.css',
        media_type='text/css',
    )


@app.get('/static/app.js')
async def javascript():
    return FileResponse(
        STATIC_DIR / 'app.js',
        media_type='application/javascript',
    )


@app.get('/static/mbe_drafts.js')
async def mbe_drafts_javascript():
    return FileResponse(
        STATIC_DIR / 'mbe_drafts.js',
        media_type='application/javascript',
    )


@app.get('/static/mbe_nomad_write.js')
async def mbe_nomad_write_javascript():
    return FileResponse(
        STATIC_DIR / 'mbe_nomad_write.js',
        media_type='application/javascript',
    )


@app.get('/static/mbe_lifecycle_write.js')
async def mbe_lifecycle_write_javascript():
    return FileResponse(
        STATIC_DIR / 'mbe_lifecycle_write.js',
        media_type='application/javascript',
        headers={'Cache-Control': 'no-store'},
    )


@app.get('/static/sample_lifecycle.js')
async def sample_lifecycle_javascript():
    return FileResponse(
        BASE_DIR.parent / 'pdi_lab' / 'static' / 'sample_lifecycle.js',
        media_type='application/javascript',
    )


@app.get('/api/holder-lifecycle/capabilities')
def holder_lifecycle_capabilities():
    processes = import_module('pdi_nomad_plugin.mbe.processes')
    fill = getattr(processes, 'FillSubstrateHolderPDI', None)
    empty = getattr(processes, 'EmptySubstrateHolderPDI', None)

    available = (
        fill is not None
        and empty is not None
        and 'filled_substrate_holder' in empty.m_def.all_sub_sections
        and 'empty_substrate_holder' in empty.m_def.all_sub_sections
        and 'datetime' in empty.m_def.all_quantities
    )

    return {'empty_event': available}
