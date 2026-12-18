"""Plan explicit native metadata corrections without editing archive identities."""

from copy import deepcopy

PATHS = frozenset(
    {
        'supplier',
        'supplier_id',
        'charge_id',
        'crystal_id',
        'components',
        'crystal_properties.surface_orientation.hkl_reciprocal',
        'crystal_properties.miscut.cartesian_miscut.reference_orientation',
        'geometry',
        'polishing',
        'delivery_date',
        'description',
        'crystal_properties.bravais_lattices',
        'electronic_properties.conductivity_type',
        'electronic_properties.carrier_density',
        'electronic_properties.carrier_density_deviation',
        'electronic_properties.electrical_resistivity',
        'dopants',
    }
)

CLEARABLE = PATHS - {'components'}


def get(data, path):
    for key in path.split('.'):
        if not isinstance(data, dict):
            return None

        data = data.get(key)

    return data


def put(data, path, value):
    parts = path.split('.')

    for key in parts[:-1]:
        if data.get(key) is None:
            data[key] = {}

        if not isinstance(data[key], dict):
            raise ValueError('Unsafe subsection structure: ' + path)

        data = data[key]

    data[parts[-1]] = deepcopy(value)


def remove(data, path):
    keys = path.split('.')

    for key in keys[:-1]:
        if not isinstance(data, dict) or key not in data:
            return

        data = data[key]

    if isinstance(data, dict):
        data.pop(keys[-1], None)


def empty(v):
    return v is None or v == '' or v == [] or v == {}  # noqa: PLR1714


def contains_reference(value):
    if isinstance(value, dict):
        return any(
            key in ('reference', 'm_ref', 'parent_sample', 'substrates')
            or contains_reference(v)
            for key, v in value.items()
        )

    if isinstance(value, list):
        return any(contains_reference(v) for v in value)

    return isinstance(value, str) and '/archive/' in value and '#data' in value


def effective(record, path):
    current = get(record['data'], path)

    return get(record['raw']['data'], path) if empty(current) else current


def comparable(path, value):
    if path == 'components' and isinstance(value, list):
        return [
            (v.get('pure_substance') or {}).get('molecular_formula')
            if isinstance(v, dict)
            else None
            for v in value
        ]

    if path == 'geometry' and isinstance(value, dict):
        return {
            k: v
            for k, v in value.items()
            if k in ('m_def', 'width', 'length', 'height', 'radius', 'central_angle')
        }

    return value


def stage_corrections(record, batch, patch, paths, clears=(), scope='matching'):  # noqa: PLR0917
    paths = set(paths or [])
    clears = set(clears or [])

    if paths - PATHS or clears - CLEARABLE or paths & clears:
        raise ValueError('Unknown, conflicting or protected correction field.')

    if scope not in ('matching', 'all'):
        raise ValueError('Unknown correction scope.')

    for path in paths:
        if empty(get(patch, path)):
            raise ValueError('Missing explicit correction value: ' + path)

    staged = deepcopy(record)
    desired = deepcopy(patch)

    raw = staged['raw']['data']
    norm = staged['data']

    lab_id = norm.get('lab_id')

    if not lab_id or (raw.get('lab_id') and raw['lab_id'] != lab_id):
        raise ValueError('Cannot preserve original Lab ID.')

    corrected, kept, removed = [], [], []
    expected = {}

    is_batch = (record['upload_id'], record['entry_id']) == (
        batch['upload_id'],
        batch['entry_id'],
    )

    def may_change(path, target):
        old = effective(record, path)

        return (
            scope == 'all'
            or is_batch
            or empty(old)
            or comparable(path, old) == comparable(path, effective(batch, path))
            or comparable(path, old) == comparable(path, target)
        )

    # A validated YSZ composition must be corrected as a coherent unit.

    coupled = set()

    if 'elemental_composition' in patch and paths & {'components', 'dopants'}:
        coupled = {'components', 'dopants', 'elemental_composition'}

        if coupled & clears or not all(not empty(get(patch, p)) for p in coupled):
            raise ValueError('Incomplete coupled material composition.')

        paths |= coupled

        if not all(may_change(p, get(patch, p)) for p in coupled):
            for p in coupled:
                remove(desired, p)
                kept.append(p + ' (different existing composition)')

            paths -= coupled

    # Preserve a different, unedited child material.

    if 'components' not in paths and not empty(desired.get('components')):
        old = effective(record, 'components')

        if not empty(old) and comparable('components', old) != comparable(
            'components', desired['components']
        ):
            remove(desired, 'components')

            if 'elemental_composition' in desired:
                remove(desired, 'elemental_composition')
                remove(desired, 'dopants')

            kept.append('components (different material retained)')

    chemistry_changed = False

    for path in sorted(paths | clears):
        new = None if path in clears else get(patch, path)
        old = effective(record, path)

        if not may_change(path, new):
            remove(desired, path)
            kept.append(path + ' (different child value)')
            continue

        raw_old = get(raw, path)
        norm_old = get(norm, path)

        if path in clears:
            remove(desired, path)

            if empty(raw_old) and empty(norm_old):
                continue

        elif comparable(path, old) == comparable(path, new) and (
            empty(raw_old) or comparable(path, raw_old) == comparable(path, new)
        ):
            continue

        if any(contains_reference(v) for v in (raw_old, norm_old, new)):
            raise ValueError('Correction would modify a reference: ' + path)

        if path in clears:
            remove(raw, path)
            remove(norm, path)
            removed.append(path)

        else:
            put(raw, path, new)
            put(norm, path, new)
            put(expected, path, new)

        if path in ('components', 'dopants'):
            chemistry_changed = True

        item = {'field': path, 'old': old, 'new': new}

        if not empty(raw_old) and comparable(path, raw_old) != comparable(path, old):
            item['raw_old'] = raw_old

        corrected.append(item)

    # Recalculate derived elemental fractions after material changes.

    if chemistry_changed and 'elemental_composition' not in paths:
        old = effective(record, 'elemental_composition')

        if not empty(old):
            if contains_reference(old):
                raise ValueError('Elemental composition contains a reference.')

            remove(raw, 'elemental_composition')
            remove(norm, 'elemental_composition')
            remove(desired, 'elemental_composition')

            corrected.append(
                {
                    'field': 'elemental_composition',
                    'old': old,
                    'new': 'Recalculate with existing normalizer',
                }
            )

    if corrected:
        # Explicitly retain the historical identity.

        raw['lab_id'] = lab_id

        if not raw.get('name') and norm.get('name'):
            raw['name'] = norm['name']

        # Preserve an existing normalized parent reference when absent
        # from the original raw file.

        if empty(raw.get('parent_sample')) and not empty(norm.get('parent_sample')):
            raw['parent_sample'] = deepcopy(norm['parent_sample'])
            kept.append('existing normalized parent reference preserved')

    return staged, desired, corrected, kept, expected, removed


def merge_expected(target, additions):
    for key, value in additions.items():
        if isinstance(value, dict) and isinstance(target.get(key), dict):
            merge_expected(target[key], value)
        else:
            target[key] = deepcopy(value)


def protect_identity(record, result):
    original = record['raw']

    old = original['data']
    new = result['data']

    if original.get('metadata') != result.get('metadata'):
        raise ValueError('Archive metadata changed.')

    for key in ('m_def', 'lab_id', 'name', 'parent_sample', 'substrates'):
        if not empty(old.get(key)) and new.get(key) != old[key]:
            raise ValueError('Protected field changed: ' + key)

    if new.get('lab_id') not in (None, '', record['data'].get('lab_id')):
        raise ValueError('Lab ID changed.')
