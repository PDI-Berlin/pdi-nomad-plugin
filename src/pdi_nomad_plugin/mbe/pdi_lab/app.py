import asyncio
import json
from hashlib import sha256
from importlib.metadata import version
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from nomad.config import config
from nomad.utils import hash as nomad_hash
from starlette.concurrency import run_in_threadpool

from pdi_nomad_plugin.mbe.growth_run_reservation import (
    create_growth_run_router,
)
from pdi_nomad_plugin.mbe.holder_loadout_update import (
    create_holder_update_router,
)
from pdi_nomad_plugin.mbe.pdi_lab.eln_persistence import (
    create_eln_persistence_router,
)

from .growth_hdf5_catalog import router as growth_hdf5_router

NOMAD_GUI_V2_MAJOR = 2


BASE_DIR = Path(__file__).resolve().parent
TEMPLATE_DIR = BASE_DIR / 'templates'
STATIC_DIR = BASE_DIR / 'static'


app = FastAPI()
app.include_router(growth_hdf5_router)

_h5web_dir = STATIC_DIR / 'h5web_lr'

if _h5web_dir.is_dir():
    app.mount(
        '/static/h5web_lr',
        StaticFiles(directory=_h5web_dir),
        name='pdi-h5web-lr',
    )
app.include_router(create_holder_update_router())


app.include_router(create_eln_persistence_router())


app.include_router(create_growth_run_router())


def dashboard_config_script():
    api = config.services.api_base_path.rstrip('/') + '/api/v1'
    gui_version = (
        2 if int(version('nomad-lab').split('.')[0]) >= NOMAD_GUI_V2_MAJOR else 1
    )
    return (
        '<script>window.NOMAD_API_BASE = '
        + json.dumps(api)
        + ';window.NOMAD_GUI_VERSION = '
        + str(gui_version)
        + ';</script>'
    )


def dashboard_html(html, scripts):
    # Prevent an older cached lifecycle helper from mixing with a newer view.
    for filename in scripts:
        fingerprint = sha256((STATIC_DIR / filename).read_bytes()).hexdigest()[:16]
        marker = f'<script src="static/{filename}"></script>'
        if html.count(marker) != 1:
            raise RuntimeError(f'Dashboard script marker missing: {filename}')
        html = html.replace(
            marker, f'<script src="static/{filename}?v={fingerprint}"></script>'
        )
    return HTMLResponse(html, headers={'Cache-Control': 'no-store'})


@app.get('/', response_class=HTMLResponse)
async def index():
    shell = (TEMPLATE_DIR / 'index.html').read_text(encoding='utf-8')
    inventory = (TEMPLATE_DIR / 'inventory.html').read_text(encoding='utf-8')
    script = '\n'.join(
        (STATIC_DIR / filename).read_text(encoding='utf-8')
        for filename in ('sample_lifecycle.js', 'inventory.js')
    )

    marker = '<script src="static/inventory.js"></script>'
    if inventory.count(marker) != 1:
        raise RuntimeError('Inventory script marker missing')

    inventory = inventory.replace(
        '<script src="static/sample_lifecycle.js"></script>', ''
    )
    inventory = inventory.replace(marker, '<script>' + script + '</script>', 1)
    inventory = inventory.replace(
        '</head>',
        dashboard_config_script() + '</head>',
        1,
    )

    base = config.services.api_base_path.rstrip('/')
    injected = (
        '<script>window.PDI_LAB_BASE = '
        + json.dumps(base)
        + ';window.PDI_LAB_INVENTORY_SRCDOC = '
        + json.dumps(inventory).replace('</', '<\\/')
        + ';</script>'
    )
    marker = '<script src="static/app.js"></script>'
    if shell.count(marker) != 1:
        raise RuntimeError('Workspace script marker missing')
    return dashboard_html(shell.replace(marker, injected + marker, 1), ('app.js',))


@app.get('/inventory', response_class=HTMLResponse)
async def inventory():
    html = (TEMPLATE_DIR / 'inventory.html').read_text()
    injection = dashboard_config_script()
    return dashboard_html(
        html.replace('</head>', injection + '</head>', 1),
        ('sample_lifecycle.js', 'inventory.js'),
    )


@app.get('/samples', response_class=HTMLResponse)
async def samples():
    html = (TEMPLATE_DIR / 'samples.html').read_text(encoding='utf-8')
    injection = dashboard_config_script()
    return dashboard_html(
        html.replace('</head>', injection + '</head>', 1),
        ('sample_lifecycle.js', 'hdf5_channels.js', 'sample_details.js'),
    )


@app.get('/eln', response_class=HTMLResponse)
async def eln():
    html = (TEMPLATE_DIR / 'eln.html').read_text(encoding='utf-8')
    return dashboard_html(
        html.replace('</head>', dashboard_config_script() + '</head>', 1),
        (
            'sample_lifecycle.js',
            'eln_model.js',
            'eln_nomad.js',
            'eln_finalize.js',
            'eln_orchestrator.js',
            'eln_native_client.js',
            'eln_ui.js',
        ),
    )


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


@app.get('/static/eln.css')
async def eln_styles():
    return FileResponse(
        STATIC_DIR / 'eln.css',
        media_type='text/css',
        headers={'Cache-Control': 'no-store'},
    )


@app.get('/static/mbe_drafts.js')
async def eln_native_drafts_javascript():
    return FileResponse(
        BASE_DIR.parent / 'new_mbe_experiment' / 'static' / 'mbe_drafts.js',
        media_type='application/javascript',
        headers={'Cache-Control': 'no-store'},
    )


@app.get('/static/mbe_nomad_write.js')
async def eln_native_writer_javascript():
    return FileResponse(
        BASE_DIR.parent / 'new_mbe_experiment' / 'static' / 'mbe_nomad_write.js',
        media_type='application/javascript',
        headers={'Cache-Control': 'no-store'},
    )


@app.get('/static/mbe_lifecycle_write.js')
async def eln_native_lifecycle_javascript():
    return FileResponse(
        BASE_DIR.parent / 'new_mbe_experiment' / 'static' / 'mbe_lifecycle_write.js',
        media_type='application/javascript',
        headers={'Cache-Control': 'no-store'},
    )


@app.get('/static/eln_native_client.js')
async def eln_native_client_javascript():
    return FileResponse(
        STATIC_DIR / 'eln_native_client.js',
        media_type='application/javascript',
    )


@app.get('/static/eln_orchestrator.js')
async def eln_orchestrator_javascript():
    return FileResponse(
        STATIC_DIR / 'eln_orchestrator.js',
        media_type='application/javascript',
    )


@app.get('/static/eln_finalize.js')
async def eln_finalize_javascript():
    return FileResponse(
        STATIC_DIR / 'eln_finalize.js',
        media_type='application/javascript',
    )


@app.get('/static/eln_model.js')
async def eln_model_javascript():
    return FileResponse(
        STATIC_DIR / 'eln_model.js', media_type='application/javascript'
    )


@app.get('/static/eln_nomad.js')
async def eln_nomad_javascript():
    return FileResponse(
        STATIC_DIR / 'eln_nomad.js', media_type='application/javascript'
    )


@app.get('/static/eln_ui.js')
async def eln_ui_javascript():
    return FileResponse(STATIC_DIR / 'eln_ui.js', media_type='application/javascript')


@app.get('/static/pdi-lab-logo-420.png')
async def sidebar_logo():
    return FileResponse(
        STATIC_DIR / 'pdi-lab-logo-420.png',
        media_type='image/png',
    )


@app.get('/static/inventory.js')
async def inventory_js():
    return FileResponse(
        STATIC_DIR / 'inventory.js', media_type='application/javascript'
    )


@app.get('/static/styles.css')
async def styles():
    return FileResponse(STATIC_DIR / 'styles.css', media_type='text/css')


@app.get('/static/app.js')
async def javascript():
    return FileResponse(
        STATIC_DIR / 'app.js',
        media_type='application/javascript',
    )


@app.get('/static/sample_lifecycle.js')
async def sample_lifecycle_javascript():
    return FileResponse(
        BASE_DIR.parent / 'pdi_lab' / 'static' / 'sample_lifecycle.js',
        media_type='application/javascript',
    )


@app.get('/static/hdf5_channels.js')
async def hdf5_channels_javascript():
    return FileResponse(
        STATIC_DIR / 'hdf5_channels.js',
        media_type='application/javascript',
    )


@app.get('/static/sample_details.js')
async def sample_details_javascript():
    return FileResponse(
        STATIC_DIR / 'sample_details.js', media_type='application/javascript'
    )


@app.get('/static/plotly.min.js')
async def sample_plotly_javascript():
    import plotly

    return FileResponse(
        Path(plotly.__file__).resolve().parent / 'package_data' / 'plotly.min.js',
        media_type='application/javascript',
    )


# One bounded preview at a time; original measurement files are never modified.
_afm_preview_slot = asyncio.Semaphore(1)


@app.post('/afm-preview')
async def afm_preview(request: Request):
    from .afm_preview import MAX_BYTES, flt_preview

    if request.headers.get('content-type') != 'application/octet-stream':
        raise HTTPException(415, 'Expected FLT bytes')
    if _afm_preview_slot.locked():
        raise HTTPException(503, 'AFM preview busy; reopen the panel to retry')
    async with _afm_preview_slot:
        payload = bytearray()
        async for chunk in request.stream():
            if len(payload) + len(chunk) > MAX_BYTES:
                raise HTTPException(413, 'FLT exceeds preview size limit')
            payload.extend(chunk)
        try:
            preview = await run_in_threadpool(flt_preview, payload)
        except ImportError as exc:
            raise HTTPException(503, 'Gwyddion reader is unavailable') from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(422, 'Gwyddion could not read this FLT') from exc
    return JSONResponse(preview, headers={'Cache-Control': 'no-store'})


@app.get('/static/pdi_write_feedback.js')
async def shared_write_feedback():
    return FileResponse(
        Path(__file__).parent / 'static' / 'pdi_write_feedback.js',
        media_type='application/javascript',
        headers={'Cache-Control': 'no-store'},
    )
