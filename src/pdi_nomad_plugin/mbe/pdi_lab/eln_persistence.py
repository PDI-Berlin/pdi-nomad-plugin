"""Atomic single-file persistence for PDI electronic lab notebooks."""

import fcntl
import json
import os
import re
import tempfile
from datetime import datetime, timezone
from pathlib import Path


class ELNConflict(Exception):
    pass


def filename_for_run(run):
    if not isinstance(run, str):
        raise ValueError('Invalid Growth Run ID.')

    run = run.strip().lower()

    if not re.fullmatch(r'm[0-9]+', run):
        raise ValueError('Invalid Growth Run ID.')

    return f'pdi_eln__{run}.json'


def read_envelope(path):
    try:
        with Path(path).open('r', encoding='utf-8') as stream:
            return json.load(stream)
    except FileNotFoundError:
        return None


def canonical(value):
    return json.dumps(
        value,
        sort_keys=True,
        separators=(',', ':'),
        ensure_ascii=False,
        allow_nan=False,
    )


def equal(a, b):
    # JSON numbers have no separate integer/float identity.
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b

    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a == b

    if type(a) is not type(b):
        return False

    if isinstance(a, dict):
        return a.keys() == b.keys() and all(equal(a[key], b[key]) for key in a)

    if isinstance(a, list):
        return len(a) == len(b) and all(equal(x, y) for x, y in zip(a, b))

    return a == b


def validate_envelope(envelope, run, holder_ref):
    if (
        not isinstance(envelope, dict)
        or envelope.get('kind') != 'pdi-eln-draft'
        or envelope.get('run') != run
        or envelope.get('holder_ref') != holder_ref
    ):
        raise ValueError('ELN envelope identity mismatch.')

    index = envelope.get('save_index')

    if type(index) is not int or index < 1:
        raise ValueError('Invalid ELN save index.')

    document = envelope.get('document')

    if (
        not isinstance(document, dict)
        or document.get('holder_ref') != holder_ref
        or str(document.get('growth_run_id', '')).lower() != run
    ):
        raise ValueError('ELN document identity mismatch.')

    if document.get('state') not in ('draft', 'running', 'finalizing', 'closed_nomad'):
        raise ValueError('Invalid ELN state.')

    revision = document.get('revision')

    if type(revision) is not int or revision < 0:
        raise ValueError('Invalid ELN revision.')


def atomic_write(path, envelope):
    path = Path(path)
    temp_path = None

    try:
        with tempfile.NamedTemporaryFile(
            mode='w',
            encoding='utf-8',
            dir=path.parent,
            prefix='.pdi-eln-tmp-',
            delete=False,
        ) as stream:
            temp_path = Path(stream.name)

            json.dump(
                envelope,
                stream,
                ensure_ascii=False,
                indent=2,
                allow_nan=False,
            )

            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())

        os.replace(temp_path, path)

        directory_fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)

        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)

    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


FINALIZATION_STAGES = (
    'treatments_pending',
    'prepared',
    'experiment_created',
    'layers_verified',
    'lifecycle_verified',
)


def validate_transition(old, new):
    state = new.get('state')
    previous = old.get('state') if old else None

    if previous == 'closed_nomad':
        raise ELNConflict('Finalized ELN is read-only.')

    if state in ('draft', 'running'):
        if previous == 'finalizing':
            raise ELNConflict('Cannot reopen an active finalization.')

        if new.get('finalization') or new.get('experiment_ref'):
            raise ELNConflict('Unexpected native finalization.')

        return

    if state not in ('finalizing', 'closed_nomad'):
        raise ValueError('Invalid ELN state.')

    f = new.get('finalization')

    if not isinstance(f, dict):
        raise ELNConflict('Missing finalization checkpoint.')

    stage = f.get('stage')

    if stage not in FINALIZATION_STAGES:
        raise ELNConflict('Invalid finalization stage.')

    plan = f.get('plan')

    if not isinstance(plan, dict):
        raise ELNConflict('Missing finalization plan.')

    if (
        plan.get('growth_run_id') != new.get('growth_run_id')
        or plan.get('holder_ref') != new.get('holder_ref')
        or plan.get('physical_holder_ref') != new.get('physical_holder_ref')
    ):
        raise ELNConflict('Finalization identity mismatch.')

    if previous != 'finalizing':
        if state != 'finalizing':
            raise ELNConflict('Finalization must be prepared first.')

        if stage not in ('treatments_pending', 'prepared'):
            raise ELNConflict('Invalid initial finalization stage.')

        return

    before = old.get('finalization') or {}
    previous_stage = before.get('stage')

    if previous_stage not in FINALIZATION_STAGES:
        raise ELNConflict('Invalid previous finalization stage.')

    if not equal(before.get('plan'), plan):
        raise ELNConflict('Frozen finalization plan cannot change.')

    if before.get('started_at') != f.get('started_at'):
        raise ELNConflict('Finalization timestamp cannot change.')

    if not equal(
        before.get('physical_holder_snapshot'), f.get('physical_holder_snapshot')
    ):
        raise ELNConflict('Physical holder snapshot cannot change.')

    previous_index = FINALIZATION_STAGES.index(previous_stage)
    current_index = FINALIZATION_STAGES.index(stage)

    if current_index not in (previous_index, previous_index + 1):
        raise ELNConflict('Invalid finalization stage transition.')

    if stage != 'treatments_pending':
        if any(
            not event.get('process_ref')
            for event in new.get('substrate_preparation', [])
        ):
            raise ELNConflict('Pending surface treatments remain.')

    if state == 'closed_nomad':
        if (
            previous_stage != 'lifecycle_verified'
            or stage != 'lifecycle_verified'
            or not new.get('experiment_ref')
            or new.get('experiment_ref') != f.get('experiment_ref')
        ):
            raise ELNConflict('Incomplete native finalization.')


def save_envelope(path, run, holder_ref, document, expected):
    path = Path(path)
    run = run.strip().lower()

    if path.name != filename_for_run(run):
        raise ValueError('Invalid ELN destination.')

    # Stable lock outside the raw directory.
    # Do not delete the lock after each request.
    lock_dir = path.parent.parent / '.pdi_eln_locks'
    lock_dir.mkdir(mode=0o700, exist_ok=True)

    lock_path = lock_dir / f'{run}.lock'

    with lock_path.open('a+b') as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)

        latest = read_envelope(path)

        if latest is not None:
            validate_envelope(latest, run, holder_ref)

        if not equal(latest, expected):
            raise ELNConflict('ELN changed by another writer. Reload before saving.')

        if latest is not None and equal(latest['document'], document):
            return latest

        if latest is not None:
            old = latest['document']

            if old['state'] == 'closed_nomad':
                raise ELNConflict('Finalized ELN is read-only.')

            if old['state'] == 'finalizing' and document.get('state') not in (
                'finalizing',
                'closed_nomad',
            ):
                raise ELNConflict('Cannot reopen an active finalization.')

            if document.get('revision', -1) <= old['revision']:
                raise ELNConflict('ELN revision must increase.')

        envelope = {
            'kind': 'pdi-eln-draft',
            'run': run,
            'holder_ref': holder_ref,
            'save_index': (latest['save_index'] if latest else 0) + 1,
            'saved_at': datetime.now(timezone.utc).isoformat(),
            'document': document,
        }

        validate_envelope(envelope, run, holder_ref)

        validate_transition(
            latest['document'] if latest else None,
            document,
        )

        atomic_write(path, envelope)

        readback = read_envelope(path)

        if not equal(readback, envelope):
            raise RuntimeError('ELN write verification failed.')

        return readback


def create_eln_persistence_router():
    from fastapi import APIRouter, Depends, HTTPException
    from fsspec.implementations.local import LocalFileSystem
    from nomad.app.v1.routers.auth import get_current_user
    from nomad.auth.scopes import Scope
    from nomad.files import StagingUploadFiles, UploadFiles
    from pydantic import BaseModel

    from pdi_nomad_plugin.mbe.growth_run_reservation import (
        normalize_growth_run_id,
        reservation_collection,
        verify_reservation_holder,
    )

    router = APIRouter()

    authenticated = get_current_user(
        [Scope.ENTRIES_WRITE],
        allow_anonymous=False,
    )

    class SaveRequest(BaseModel):
        growth_run_id: str
        upload_id: str
        holder_entry_id: str
        document: dict
        expected: dict | None = None

    @router.post('/api/eln/save')
    def save_eln(body: SaveRequest, user=Depends(authenticated)):
        try:
            run = normalize_growth_run_id(body.growth_run_id)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None

        verify_reservation_holder(body.upload_id, body.holder_entry_id, user)

        reservation = reservation_collection().find_one(
            {
                '_id': run,
                'upload_id': body.upload_id,
                'holder_entry_id': body.holder_entry_id,
            }
        )

        if reservation is None:
            raise HTTPException(409, 'Growth Run reservation conflict.')

        files = UploadFiles.get(body.upload_id)

        if not isinstance(files, StagingUploadFiles):
            raise HTTPException(409, 'Upload is not editable.')

        if files.is_frozen:
            raise HTTPException(409, 'Upload is frozen.')

        if not isinstance(files._fs, LocalFileSystem):
            raise HTTPException(503, 'Unsupported ELN storage backend.')

        holder_ref = f'../uploads/{body.upload_id}/archive/{body.holder_entry_id}#data'

        path = Path(files.raw_file_object(filename_for_run(run)).os_path)

        # Prevent accidental creation beside unmigrated revisions.
        if not path.exists() and any(path.parent.glob(f'pdi_eln__{run}__r*.json')):
            raise HTTPException(409, 'Legacy ELN requires migration.')

        try:
            return save_envelope(
                path,
                run,
                holder_ref,
                body.document,
                body.expected,
            )
        except ELNConflict as exc:
            raise HTTPException(409, str(exc)) from None
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None

    return router
