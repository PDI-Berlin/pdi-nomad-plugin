"""Shared Growth Run ID reservation for PDI MBE dashboards."""

import logging
import re
from contextlib import contextmanager
from datetime import datetime, timezone
from uuid import uuid4

from pymongo.errors import DuplicateKeyError

COLLECTION_NAME = 'pdi_growth_run_reservations'

logger = logging.getLogger(__name__)


class GrowthRunConflict(Exception):
    """Growth Run ID belongs to another holder or upload."""


class GrowthRunCounterMissing(RuntimeError):
    """No counter yet for this machine; the first ID must be entered by hand."""


def normalize_growth_run_id(value: str) -> str:
    if not isinstance(value, str):
        raise ValueError('Invalid Growth Run ID.')

    value = value.strip().lower()

    if not re.fullmatch(r'm[0-9]+', value):
        raise ValueError('Invalid Growth Run ID.')

    return value


def reserve_growth_run(
    collection,
    growth_run_id: str,
    upload_id: str,
    holder_entry_id: str,
    user_id: str,
) -> dict:
    run = normalize_growth_run_id(growth_run_id)

    for value in (upload_id, holder_entry_id, user_id):
        if not isinstance(value, str) or not value.strip():
            raise ValueError('Incomplete reservation identity.')

    document = {
        '_id': run,
        'upload_id': upload_id,
        'holder_entry_id': holder_entry_id,
        'created_by': user_id,
        'created_at': datetime.now(timezone.utc),
    }

    try:
        collection.insert_one(document)
        created = True

    except DuplicateKeyError:
        existing = collection.find_one({'_id': run})

        if existing is None:
            holder_reservation = collection.find_one(
                {'holder_entry_id': holder_entry_id}
            )

            if holder_reservation is not None:
                raise GrowthRunConflict(
                    'Filled Holder is already reserved for another Growth Run ID.'
                ) from None

            raise RuntimeError('Reservation could not be verified.')

        if (
            existing.get('upload_id') != upload_id
            or existing.get('holder_entry_id') != holder_entry_id
        ):
            raise GrowthRunConflict(
                f'Growth Run ID {run} is already reserved.'
            ) from None

        created = False

    return {
        'growth_run_id': run,
        'upload_id': upload_id,
        'holder_entry_id': holder_entry_id,
        'reserved': True,
        'created': created,
    }


def ensure_reservation_indexes(collection):
    collection.create_index(
        [('holder_entry_id', 1)],
        unique=True,
        name='unique_filled_holder',
        partialFilterExpression={'holder_entry_id': {'$type': 'string'}},
    )


def reservation_collection():
    from nomad import infrastructure
    from nomad.config import config

    client = infrastructure.mongo_client

    if client is None:
        raise RuntimeError('NOMAD MongoDB connection is not initialized.')

    return client.get_database(config.mongo.db_name).get_collection(COLLECTION_NAME)


FILLED_HOLDER_SCHEMA = 'pdi_nomad_plugin.mbe.instrument.FilledSubstrateHolderPDI'


@contextmanager
def holder_operation_lock(holder_entry_id, collection=None):
    if not isinstance(holder_entry_id, str) or not holder_entry_id:
        raise ValueError('Missing holder identity.')

    if collection is None:
        collection = reservation_collection().database.get_collection(
            'pdi_holder_operation_locks'
        )

    token = uuid4().hex

    try:
        collection.insert_one(
            {
                '_id': holder_entry_id,
                'token': token,
                'created_at': datetime.now(timezone.utc),
            }
        )
    except DuplicateKeyError:
        raise GrowthRunConflict(
            'Holder is currently being modified. Retry later.'
        ) from None

    try:
        yield
    finally:
        collection.delete_one(
            {
                '_id': holder_entry_id,
                'token': token,
            }
        )


def verify_reservation_holder(upload_id, holder_entry_id, user):
    """Verify upload write access and the native Filled Holder identity."""

    from fastapi import HTTPException
    from nomad.app.v1.routers import entries, uploads

    uploads._get_upload_with_write_access(
        upload_id,
        user,
    )

    result = entries.answer_entry_archive_request(
        query={'entry_id': holder_entry_id},
        required={
            'data': {
                'm_def': '*',
                'substrate_holder': '*',
            }
        },
        user=user,
    )

    entry = result.get('data', {})
    data = entry.get('archive', {}).get('data', {})

    if entry.get('entry_id') != holder_entry_id or entry.get('upload_id') != upload_id:
        raise HTTPException(
            status_code=409,
            detail='Filled Holder identity mismatch.',
        )

    if data.get('m_def') != FILLED_HOLDER_SCHEMA:
        raise HTTPException(
            status_code=422,
            detail='Entry is not a native Filled Holder.',
        )

    if not data.get('substrate_holder'):
        raise HTTPException(
            status_code=422,
            detail='Filled Holder has no physical holder reference.',
        )

    return {
        'upload_id': upload_id,
        'holder_entry_id': holder_entry_id,
    }


REGULAR_RUN_PATTERN = re.compile(r'm([0-9])([0-9]{4,})')

PREFIX_PATTERN = re.compile(r'm[0-9]')


def normalize_machine_prefix(value):
    if not isinstance(value, str):
        raise ValueError('Invalid MBE machine prefix.')

    prefix = value.strip().lower()

    if not PREFIX_PATTERN.fullmatch(prefix):
        raise ValueError('Invalid MBE machine prefix.')

    return prefix


def parse_growth_run(value):
    run = normalize_growth_run_id(value)
    match = REGULAR_RUN_PATTERN.fullmatch(run)

    if not match:
        raise ValueError('Invalid regular Growth Run ID.')

    prefix = 'm' + match.group(1)
    number = int(match.group(2))

    if run != format_growth_run(prefix, number):
        raise ValueError('Non-canonical Growth Run ID.')

    return {
        'growth_run_id': run,
        'machine_prefix': prefix,
        'run_number': number,
    }


def format_growth_run(machine_prefix, run_number):
    prefix = normalize_machine_prefix(machine_prefix)

    if (
        isinstance(run_number, bool)
        or not isinstance(run_number, int)
        or run_number < 0
    ):
        raise ValueError('Invalid run number.')

    return f'{prefix}{run_number:04d}'


def is_regular_growth_run(value):
    try:
        parse_growth_run(value)
        return True
    except ValueError:
        return False


def growth_run_number(value):
    return parse_growth_run(value)['run_number']


def validate_new_growth_run(value, *, is_test=False, allow_test_ids=False):
    run = normalize_growth_run_id(value)

    if is_test:
        if not allow_test_ids:
            raise ValueError('Test Growth Run IDs are disabled.')
        return run

    return parse_growth_run(run)['growth_run_id']


def next_regular_growth_run(
    existing_ids,
    machine_prefix,
    *,
    excluded_test_ids=(),
):
    prefix = normalize_machine_prefix(machine_prefix)

    excluded = {normalize_growth_run_id(value) for value in excluded_test_ids}

    numbers = []

    for value in existing_ids:
        run = normalize_growth_run_id(value)

        if run in excluded:
            continue

        if not is_regular_growth_run(run):
            continue

        parsed = parse_growth_run(run)

        if parsed['machine_prefix'] == prefix:
            numbers.append(parsed['run_number'])

    if not numbers:
        raise RuntimeError(
            'No regular Growth Run ID found for '
            + prefix
            + '. Counter initialization required.'
        )

    return format_growth_run(prefix, max(numbers) + 1)


EXPERIMENT_SCHEMA = 'pdi_nomad_plugin.mbe.processes.ExperimentMbePDI'


def collect_native_growth_run_ids():
    """Internal global inventory. Never expose archive metadata."""

    from nomad import search
    from nomad.app.v1.models import (
        MetadataPagination,
        MetadataRequired,
    )

    ids = set()
    seen_entries = set()
    seen_cursors = set()
    cursor = None

    for _ in range(10000):
        pagination = MetadataPagination(
            page_size=100,
            page_after_value=cursor,
        )

        result = search.search(
            owner=None,
            query={'section_defs.definition_qualified_name': EXPERIMENT_SCHEMA},
            pagination=pagination,
            required=MetadataRequired(
                include=[
                    'entry_id',
                    'data.lab_id#' + EXPERIMENT_SCHEMA,
                    'data.name#' + EXPERIMENT_SCHEMA,
                ]
            ),
        )

        for entry in result.data:
            entry_id = entry.get('entry_id')

            if not entry_id or entry_id in seen_entries:
                raise RuntimeError('Invalid experiment search pagination.')

            seen_entries.add(entry_id)

            data = entry.get('data', {})
            found = False

            for field in ('lab_id', 'name'):
                value = data.get(field)

                if not isinstance(value, str):
                    continue

                try:
                    run = normalize_growth_run_id(value)
                except ValueError:
                    continue

                ids.add(run)
                found = True

            if not found:
                # No agreed ID format yet: an experiment without an m<digits>
                # ID occupies no Growth Run ID, so skip it instead of failing.
                logger.warning(
                    'ExperimentMbePDI %s has no valid Growth Run ID, skipped.',
                    entry_id,
                )

        cursor = result.pagination.next_page_after_value

        if not cursor:
            if len(seen_entries) != result.pagination.total:
                raise RuntimeError('Incomplete native experiment inventory.')

            return ids

        if cursor in seen_cursors:
            raise RuntimeError('Experiment search pagination stalled.')

        seen_cursors.add(cursor)

    raise RuntimeError('Native experiment inventory exceeded page limit.')


COUNTER_COLLECTION_NAME = 'pdi_growth_run_counters'


def counter_collection():
    from nomad import infrastructure
    from nomad.config import config

    client = infrastructure.mongo_client

    if client is None:
        raise RuntimeError('NOMAD MongoDB connection is not initialized.')

    return client.get_database(config.mongo.db_name).get_collection(
        COUNTER_COLLECTION_NAME
    )


def initialize_growth_run_counter(collection, machine_prefix, last_number):
    """Administrative initialization. Never decrease a counter."""

    prefix = normalize_machine_prefix(machine_prefix)
    format_growth_run(prefix, last_number)

    collection.update_one(
        {'_id': prefix},
        {'$max': {'last_number': last_number}},
        upsert=True,
    )


def allocate_growth_run_number(collection, machine_prefix):
    """Atomically allocate the next machine-specific number."""

    from pymongo import ReturnDocument

    prefix = normalize_machine_prefix(machine_prefix)

    result = collection.find_one_and_update(
        {'_id': prefix},
        {'$inc': {'last_number': 1}},
        return_document=ReturnDocument.AFTER,
        upsert=False,
    )

    if result is None:
        raise GrowthRunCounterMissing(
            'No Growth Run counter for '
            + prefix
            + ' yet. Enter the first Growth Run ID by hand once.'
        )

    return format_growth_run(prefix, result['last_number'])


def allocate_and_reserve_growth_run(  # noqa: PLR0917
    reservations,
    counters,
    machine_prefix,
    upload_id,
    holder_entry_id,
    user_id,
    *,
    occupied_ids=(),
):
    """Allocate and reserve a run for one verified Filled Holder."""

    prefix = normalize_machine_prefix(machine_prefix)

    for value in (upload_id, holder_entry_id, user_id):
        if not isinstance(value, str) or not value.strip():
            raise ValueError('Incomplete reservation identity.')

    occupied = {normalize_growth_run_id(value) for value in occupied_ids}

    def existing_reservation():
        existing = reservations.find_one({'holder_entry_id': holder_entry_id})

        if existing is None:
            return None

        if existing.get('upload_id') != upload_id:
            raise GrowthRunConflict('Filled Holder reservation conflict.')

        run = existing['_id']

        if not run.startswith(prefix):
            raise GrowthRunConflict('Filled Holder belongs to another machine.')

        return {
            'growth_run_id': run,
            'upload_id': upload_id,
            'holder_entry_id': holder_entry_id,
            'reserved': True,
            'created': False,
        }

    existing = existing_reservation()

    if existing is not None:
        return existing

    for _ in range(10000):
        run = allocate_growth_run_number(counters, prefix)

        if run in occupied:
            continue

        try:
            return reserve_growth_run(
                reservations,
                run,
                upload_id,
                holder_entry_id,
                user_id,
            )

        except GrowthRunConflict:
            existing = existing_reservation()

            if existing is not None:
                return existing

            if reservations.find_one({'_id': run}):
                continue

            raise

    raise RuntimeError('No free Growth Run ID found within allocation limit.')


def create_growth_run_router():
    from fastapi import APIRouter, Depends, HTTPException
    from nomad.app.v1.routers.auth import get_current_user
    from nomad.auth.scopes import Scope
    from pydantic import BaseModel

    router = APIRouter()

    authenticated_user = get_current_user(
        [Scope.ENTRIES_WRITE],
        allow_anonymous=False,
    )

    class AllocationRequest(BaseModel):
        machine_prefix: str
        upload_id: str
        holder_entry_id: str

    class ReservationRequest(BaseModel):
        growth_run_id: str
        upload_id: str
        holder_entry_id: str

    @router.get('/api/growth-runs')
    def list_growth_runs(
        machine_prefix: str = 'm8',
        user=Depends(authenticated_user),
    ):
        try:
            prefix = normalize_machine_prefix(machine_prefix)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None

        collection = reservation_collection()

        rows = []

        for entry in collection.find(
            {
                '_id': {'$regex': '^' + prefix},
                'is_test': {'$ne': True},
            },
            {'_id': 1},
        ):
            run = entry['_id']

            if is_regular_growth_run(run):
                rows.append(run)

        rows.sort(
            key=growth_run_number,
            reverse=True,
        )

        counter = counter_collection().find_one({'_id': prefix})

        return {
            'machine_prefix': prefix,
            'recent_ids': rows[:20],
            'initialized': counter is not None,
            'next_candidate': (
                format_growth_run(prefix, counter['last_number'] + 1)
                if counter is not None
                else None
            ),
        }

    @router.post('/api/growth-runs/allocate')
    def allocate(
        body: AllocationRequest,
        user=Depends(authenticated_user),
    ):
        verify_reservation_holder(
            body.upload_id,
            body.holder_entry_id,
            user,
        )

        try:
            with holder_operation_lock(body.holder_entry_id):
                result = allocate_and_reserve_growth_run(
                    reservation_collection(),
                    counter_collection(),
                    body.machine_prefix,
                    body.upload_id,
                    body.holder_entry_id,
                    str(user.user_id),
                    occupied_ids=collect_native_growth_run_ids(),
                )

        except GrowthRunConflict:
            raise HTTPException(
                status_code=409,
                detail='Growth Run reservation conflict.',
            ) from None

        except GrowthRunCounterMissing as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None

        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None

        return {
            'growth_run_id': result['growth_run_id'],
            'reserved': True,
            'created': result['created'],
        }

    @router.post('/api/growth-runs/reserve')
    def reserve(
        body: ReservationRequest,
        user=Depends(authenticated_user),
    ):
        verify_reservation_holder(
            body.upload_id,
            body.holder_entry_id,
            user,
        )

        collection = reservation_collection()

        try:
            with holder_operation_lock(body.holder_entry_id):
                run = normalize_growth_run_id(body.growth_run_id)

                existing = collection.find_one({'_id': run})

                if existing is None:
                    parsed = parse_growth_run(run)

                    if run in collect_native_growth_run_ids():
                        raise GrowthRunConflict('Growth Run ID already occupied.')

                result = reserve_growth_run(
                    collection,
                    run,
                    body.upload_id,
                    body.holder_entry_id,
                    str(user.user_id),
                )

                if is_regular_growth_run(run) and not (existing or {}).get(
                    'is_test', False
                ):
                    parsed = parse_growth_run(run)

                    initialize_growth_run_counter(
                        counter_collection(),
                        parsed['machine_prefix'],
                        parsed['run_number'],
                    )

        except GrowthRunConflict:
            raise HTTPException(
                status_code=409,
                detail='Growth Run reservation conflict.',
            ) from None

        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None

        return {
            'growth_run_id': result['growth_run_id'],
            'reserved': True,
            'created': result['created'],
        }

    return router
