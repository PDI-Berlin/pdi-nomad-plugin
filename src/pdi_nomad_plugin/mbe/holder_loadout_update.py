"""Update an existing holder loadout without changing NOMAD schemas."""

from copy import deepcopy


class HolderUpdateConflict(Exception):
    """The saved loadout differs from the expected snapshot."""


def reference_identity(value):
    if isinstance(value, dict):
        value = value.get('reference')

    if not isinstance(value, str) or not value.strip():
        raise ValueError('Missing archive reference.')

    return value.strip()


def positions_by_name(positions):
    if not isinstance(positions, list):
        raise ValueError('Invalid holder positions.')

    result = {}

    for position in positions:
        if not isinstance(position, dict):
            raise ValueError('Invalid position.')

        name = position.get('name')

        if not isinstance(name, str) or not name or name in result:
            raise ValueError('Missing or duplicate position name.')

        result[name] = position

    return result


def build_updated_holder(raw, expected_positions, requested_positions):
    result = deepcopy(raw)
    data = result.get('data', {})

    if data.get('m_def') != (
        'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI'
    ):
        raise ValueError('Not a native Filled Holder.')

    old_positions = data.get('positions')

    if old_positions != expected_positions:
        raise HolderUpdateConflict('Holder has changed. Reload before updating.')

    old = positions_by_name(old_positions)
    requested = positions_by_name(requested_positions)

    if set(old) != set(requested):
        raise ValueError('Physical holder positions cannot be changed.')

    substrates = set()
    inserts = set()

    for name, position in old.items():
        new = requested[name]

        usage = new.get('position_usage')
        substrate = new.get('substrate')
        insert = new.get('insert_reduction')

        if usage not in (None, 'substrate', 'si_dummy', 'sapphire_dummy'):
            raise ValueError(f'Invalid position usage: {name}')

        if (usage == 'substrate') != bool(substrate):
            raise ValueError(f'Substrate assignment mismatch: {name}')

        for value, seen in (
            (substrate, substrates),
            (insert, inserts),
        ):
            if value:
                identity = reference_identity(value)

                if identity in seen:
                    raise ValueError('Duplicate holder assignment.')

                seen.add(identity)

        # Only occupancy may change.
        for key in ('substrate', 'insert_reduction', 'position_usage'):
            if new.get(key) is None:
                position.pop(key, None)
            else:
                position[key] = deepcopy(new[key])

    if not substrates:
        raise ValueError(
            'At least one substrate is required. '
            'Use Empty Holder to remove the loadout.'
        )

    return result


def archive_reference(value, default_upload):
    import re

    if hasattr(value, 'get'):
        value = value.get('reference')

    if not isinstance(value, str):
        raise ValueError('Missing archive reference.')

    match = re.fullmatch(
        r'(?:\.\./|/)?(?:uploads/([^/]+)/archive/|upload/archive/)'
        r'([^/#]+)#/?data',
        value,
    )

    if not match:
        raise ValueError('Invalid archive reference.')

    return match.group(1) or default_upload, match.group(2)


def read_raw_holder(upload_id, mainfile):
    import json

    from nomad.files import UploadFiles

    files = UploadFiles.get(upload_id)

    try:
        with files.raw_file(mainfile, 'rb') as stream:
            return json.load(stream)
    finally:
        files.close()


def verify_current_holder(physical_id, holder_id):
    from datetime import datetime, timezone

    from nomad import search
    from nomad.app.v1.models import MetadataPagination, MetadataRequired
    from nomad.files import UploadFiles

    filled = 'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI'
    experiment = 'pdi_nomad_plugin.mbe.processes.ExperimentMbePDI'

    candidates = []
    cursor = None
    seen = set()

    for schema in (filled, experiment):
        cursor = None
        seen = set()
        for _ in range(1000):
            pagination = MetadataPagination(
                page_size=100,
                page_after_value=cursor,
            )

            result = search.search(
                owner=None,
                query={'section_defs.definition_qualified_name': schema},
                pagination=pagination,
                required=MetadataRequired(include=['entry_id', 'upload_id']),
            )

            for row in result.data:
                eid = row['entry_id']
                uid = row['upload_id']
                files = UploadFiles.get(uid)

                try:
                    with files.read_archive(eid) as archive:
                        data = archive[eid]['data']
                        ref = data.get('substrate_holder')

                        if not ref:
                            continue

                        _, target = archive_reference(ref, uid)

                        if data.get('m_def') == experiment:
                            if target == holder_id:
                                raise HolderUpdateConflict(
                                    'Holder already linked to an MBE experiment.'
                                )
                            continue

                        if target != physical_id:
                            continue

                        value = data.get('datetime')
                        try:
                            date = datetime.fromisoformat(
                                str(value).replace('Z', '+00:00')
                            )
                            if date.tzinfo is None:
                                date = date.replace(tzinfo=timezone.utc)
                            stamp = date.timestamp()
                        except (ValueError, TypeError):
                            stamp = 0

                        candidates.append((stamp, eid))
                finally:
                    files.close()

            cursor = result.pagination.next_page_after_value

            if not cursor:
                break

            if cursor in seen:
                raise RuntimeError('Holder search incomplete.')

            seen.add(cursor)
        else:
            raise RuntimeError('Holder search incomplete.')

    if not candidates:
        raise HolderUpdateConflict('Current holder not indexed.')

    newest = max(stamp for stamp, _ in candidates)
    current = [eid for stamp, eid in candidates if stamp == newest]

    if current != [holder_id]:
        raise HolderUpdateConflict(
            'Selected Filled Holder is not the unique current loadout.'
        )


def validate_position_references(positions, upload_id, user):
    from nomad.app.v1.routers import entries

    for key in ('substrate', 'insert_reduction'):
        seen = set()

        for position in positions:
            value = position.get(key)

            if not value:
                continue

            uid, eid = archive_reference(value, upload_id)

            if (uid, eid) in seen:
                raise ValueError('Duplicate physical resource.')

            seen.add((uid, eid))

            result = entries.answer_entry_archive_request(
                query={'entry_id': eid},
                required={'data': {'m_def': '*'}},
                user=user,
            )['data']

            if result.get('upload_id') != uid or result.get('entry_id') != eid:
                raise ValueError('Resource identity mismatch.')


def occupancy_signature(positions, upload_id):
    return {
        name: tuple(
            archive_reference(position[key], upload_id) if position.get(key) else None
            for key in ('substrate', 'insert_reduction')
        )
        for name, position in positions_by_name(positions).items()
    }


def verify_processed_occupancy(upload_id, entry_id, expected, user):
    from nomad.app.v1.routers import entries

    result = entries.answer_entry_archive_request(
        query={'entry_id': entry_id},
        required={'data': {'positions': '*'}},
        user=user,
    )['data']

    current = result['archive']['data']['positions']

    if (
        result.get('entry_id') != entry_id
        or result.get('upload_id') != upload_id
        or occupancy_signature(current, upload_id)
        != occupancy_signature(expected, upload_id)
    ):
        raise HolderUpdateConflict(
            'Processed holder occupancy could not be verified. Reload holder.'
        )


def create_holder_update_router():
    import inspect
    import io
    import json
    from pathlib import PurePosixPath
    from typing import get_args

    from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile
    from fastapi.params import Depends as DependsParameter
    from nomad.app.v1.routers import entries, uploads
    from pydantic import BaseModel
    from starlette.concurrency import run_in_threadpool

    from pdi_nomad_plugin.mbe.growth_run_reservation import (
        GrowthRunConflict,
        holder_operation_lock,
        reservation_collection,
        verify_reservation_holder,
    )

    router = APIRouter()

    native_write = next(
        route.endpoint
        for route in uploads.router.routes
        if route.endpoint.__name__ == 'put_upload_raw_path'
    )

    annotation = inspect.signature(native_write).parameters['user'].annotation

    authenticate = next(
        arg.dependency
        for arg in get_args(annotation)
        if isinstance(arg, DependsParameter)
    )

    class UpdateRequest(BaseModel):
        upload_id: str
        holder_entry_id: str
        expected_positions: list[dict]
        positions: list[dict]

    @router.get('/api/holder-loadout/status')
    def holder_status(
        upload_id: str,
        holder_entry_id: str,
        user=Depends(authenticate),
    ):
        verify_reservation_holder(upload_id, holder_entry_id, user)

        reserved = reservation_collection().find_one(
            {'holder_entry_id': holder_entry_id}
        )

        return {'locked': reserved is not None}

    @router.post('/api/holder-loadout/update')
    async def update_holder(
        body: UpdateRequest,
        request: Request,
        user=Depends(authenticate),
    ):
        uid = body.upload_id
        eid = body.holder_entry_id

        verify_reservation_holder(uid, eid, user)

        try:
            with holder_operation_lock(eid):
                if reservation_collection().find_one({'holder_entry_id': eid}):
                    raise HolderUpdateConflict('Holder already reserved for an ELN.')

                upload = uploads._get_upload_with_write_access(uid, user)
                entry = upload.get_entry(eid)

                if not entry or not entry.entry_hash:
                    raise HolderUpdateConflict('Current entry hash unavailable.')

                mainfile = PurePosixPath(entry.mainfile)

                if (
                    mainfile.is_absolute()
                    or '..' in mainfile.parts
                    or not mainfile.name.endswith('.archive.json')
                ):
                    raise ValueError('Invalid original holder mainfile.')

                entry_hash = entry.entry_hash
                raw = read_raw_holder(uid, str(mainfile))

                physical_uid, physical_id = archive_reference(
                    raw['data']['substrate_holder'], uid
                )

                physical = entries.answer_entry_archive_request(
                    query={'entry_id': physical_id},
                    required={'data': {'tags': '*'}},
                    user=user,
                )['data']

                if physical.get('upload_id') != physical_uid:
                    raise HolderUpdateConflict('Physical holder mismatch.')

                tags = set(physical['archive']['data'].get('tags', []))

                if 'filled' not in tags or tags.intersection({'empty', 'grown'}):
                    raise HolderUpdateConflict(
                        'Physical holder is not in Filled state.'
                    )

                await run_in_threadpool(verify_current_holder, physical_id, eid)

                updated = build_updated_holder(
                    raw, body.expected_positions, body.positions
                )

                await run_in_threadpool(
                    validate_position_references,
                    updated['data']['positions'],
                    uid,
                    user,
                )

                if updated != raw:
                    content = json.dumps(
                        updated, ensure_ascii=False, allow_nan=False, indent=2
                    ).encode('utf-8')

                    file = UploadFile(
                        filename=mainfile.name,
                        file=io.BytesIO(content),
                    )

                    try:
                        await native_write(
                            request=request,
                            upload_id=uid,
                            path=''
                            if str(mainfile.parent) == '.'
                            else str(mainfile.parent),
                            user=user,
                            file=[file],
                            overwrite_if_exists=True,
                            entry_hash=entry_hash,
                            wait_for_processing=True,
                            trigger_processing=True,
                            auto_decompress=False,
                        )
                    finally:
                        await file.close()

                if read_raw_holder(uid, str(mainfile)) != updated:
                    raise HolderUpdateConflict(
                        'Update could not be verified. Reload holder.'
                    )

                verify_reservation_holder(uid, eid, user)

                await run_in_threadpool(
                    verify_processed_occupancy,
                    uid,
                    eid,
                    updated['data']['positions'],
                    user,
                )

                return {
                    'upload_id': uid,
                    'entry_id': eid,
                    'filename': str(mainfile),
                    'positions': updated['data']['positions'],
                    'updated': updated != raw,
                }

        except (GrowthRunConflict, HolderUpdateConflict) as exc:
            raise HTTPException(409, detail=str(exc)) from exc

        except ValueError as exc:
            raise HTTPException(422, detail=str(exc)) from exc

    return router
