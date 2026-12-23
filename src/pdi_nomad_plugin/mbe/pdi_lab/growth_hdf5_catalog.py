"""Read-only metadata catalog of original growth HDF5 channels."""

import re
from datetime import datetime, timedelta, timezone
from math import isfinite
from typing import Annotated
from zoneinfo import ZoneInfo

import h5py
from fastapi import APIRouter, Depends, HTTPException
from nomad.app.v1.models import User
from nomad.app.v1.routers.auth import get_current_user
from nomad.app.v1.routers.uploads import get_upload_with_read_access
from nomad.auth.scopes import Scope
from nomad.files import UploadFiles

router = APIRouter()


def local_entity(group, name):
    """Resolve hard links and simple internal soft links only."""
    link = group.get(name, getlink=True)

    if isinstance(link, h5py.HardLink):
        return group[name]

    if not isinstance(link, h5py.SoftLink):
        return None

    path = link.path

    if not path.startswith('/'):
        path = group.name + '/' + path

    current = group.file

    for part in path.split('/'):
        if not part or part == '.':
            continue

        if part == '..' or not isinstance(current, h5py.Group):
            return None

        if not isinstance(current.get(part, getlink=True), h5py.HardLink):
            return None

        current = current[part]

    return current


def text_attribute(dataset, name):
    value = dataset.attrs.get(name, '')

    if isinstance(value, bytes):
        return value.decode('utf-8', errors='replace')

    if isinstance(value, str):
        return value

    return ''


def hdf_clock_start(group, time):
    timestamps = local_entity(group, 'timestamp')

    if (
        not isinstance(timestamps, h5py.Dataset)
        or timestamps.ndim != 1
        or not timestamps.size
    ):
        return None

    try:
        value = timestamps[0]

        if isinstance(value, bytes):
            value = value.decode('utf-8')

        stamp = datetime.fromisoformat(str(value))

        if stamp.tzinfo is None:
            stamp = stamp.replace(tzinfo=ZoneInfo('Europe/Berlin'))

        unit = text_attribute(time, 'units').strip().lower()

        factors = {
            '': 1,
            's': 1,
            'second': 1,
            'seconds': 1,
            'ms': 0.001,
            'min': 60,
            'minute': 60,
            'h': 3600,
            'hour': 3600,
        }

        factor = factors.get(unit)
        elapsed = float(time[0])

        if factor is None or not isfinite(elapsed):
            return None

        origin = stamp.astimezone(timezone.utc) - timedelta(seconds=elapsed * factor)

        return origin.isoformat()

    except (ValueError, TypeError, OverflowError, OSError):
        return None


def describe_hdf5(hdf):
    children = []
    clock_start = None

    for name in hdf.keys():
        obj = local_entity(hdf, name)

        row = {
            'name': name,
            'kind': (
                'group'
                if isinstance(obj, h5py.Group)
                else 'dataset'
                if isinstance(obj, h5py.Dataset)
                else 'link'
            ),
            'series': None,
        }

        if isinstance(obj, h5py.Group):
            time = local_entity(obj, 'time')
            value = local_entity(obj, 'value')

            if (
                isinstance(time, h5py.Dataset)
                and isinstance(value, h5py.Dataset)
                and time.ndim == value.ndim == 1
                and time.shape == value.shape
                and time.size > 0
                and time.dtype.kind in 'fiu'
                and value.dtype.kind in 'fiub'
            ):
                row['series'] = {
                    'timePath': '/' + name + '/time',
                    'valuePath': '/' + name + '/value',
                    'count': int(time.size),
                    'unit': text_attribute(value, 'units'),
                    'timeUnit': text_attribute(time, 'units'),
                    'longName': text_attribute(value, 'long_name'),
                }

        if clock_start is None and row['series'] is not None:
            clock_start = hdf_clock_start(obj, time)

        children.append(row)

    return {
        'kind': 'group',
        'children': children,
        'clockStart': clock_start,
    }


@router.get('/api/growth-hdf5/catalog')
def growth_hdf5_catalog(
    upload_id: str,
    file: str,
    user: Annotated[
        User,
        Depends(get_current_user([Scope.UPLOADS_READ, Scope.EXTERNAL_H5GROVE_READ])),
    ],
):
    if (
        not re.fullmatch(r'[-_A-Za-z0-9]+', upload_id)
        or not file
        or file.startswith('/')
        or '\\' in file
        or any(part in ('', '.', '..') for part in file.split('/'))
        or not file.lower().endswith(('.h5', '.hdf5', '.nxs'))
    ):
        raise HTTPException(400, 'Invalid HDF5 file reference.')

    # Same upload-access verification used by NOMAD H5Grove.
    get_upload_with_read_access(upload_id, user, include_others=True)

    upload_files = UploadFiles.get(upload_id)

    if upload_files is None:
        raise HTTPException(404, 'Upload unavailable.')

    try:
        with (
            upload_files.raw_file(file, 'rb') as raw,
            h5py.File(raw, 'r') as hdf,
        ):
            return describe_hdf5(hdf)
    except (OSError, ValueError) as error:
        raise HTTPException(404, 'HDF5 file unavailable.') from error
