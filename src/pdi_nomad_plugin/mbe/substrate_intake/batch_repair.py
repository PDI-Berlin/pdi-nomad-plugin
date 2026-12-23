"""Add-only repair of existing PDI substrate archives."""

import hashlib
import json
import re
from copy import deepcopy
from pathlib import PurePosixPath

import yaml

if __package__:
    from .metadata_correction import merge_expected, protect_identity, stage_corrections
else:
    from metadata_correction import merge_expected, protect_identity, stage_corrections

BATCH = 'pdi_nomad_plugin.mbe.materials.SubstrateBatchMbe'
SUBSTRATE = 'pdi_nomad_plugin.mbe.materials.SubstrateMbe'
COMPONENT = 'nomad.datamodel.metainfo.basesections.v1.PureSubstanceComponent'
SUBSTANCE = 'nomad.datamodel.metainfo.basesections.v1.PureSubstanceSection'
ID_PATTERN = re.compile(r'^[-_A-Za-z0-9]+$')


def formula_component(formula):
    return {
        'm_def': COMPONENT,
        'mass_fraction': 1.0,
        'pure_substance': {'m_def': SUBSTANCE, 'molecular_formula': formula},
    }


def identity(ref):
    if isinstance(ref, dict):
        ref = ref.get('reference')

    match = (
        re.search(
            r'(?:^|/)uploads/([-_A-Za-z0-9]+)/archive/([-_A-Za-z0-9]+)#/?data$',
            ref or '',
        )
        if isinstance(ref, str)
        else None
    )

    if not match:
        raise ValueError('Unverified archive reference: ' + str(ref))

    return match.groups()


def membership(data):
    refs = data.get('substrates')
    n = data.get('number_of_substrates')

    if not isinstance(refs, list) or type(n) is not int or n < 1:
        raise ValueError('Batch has no complete substrate reference list.')

    ids = [identity(ref) for ref in refs]

    if len(ids) != n or len(set(ids)) != n:
        raise ValueError('Batch reference count/identity mismatch.')

    return ids


def empty(value):
    return value is None or value == '' or value == [] or value == {}  # noqa: PLR1714


def formula(data):
    for component in data.get('components') or []:
        if isinstance(component, dict):
            value = (component.get('pure_substance') or {}).get('molecular_formula')
            if value:
                return value
    return None


def add_missing(raw, normalized, patch, path='', added=None, kept=None):  # noqa: PLR0917
    """Add missing properties without replacing existing properties."""

    added = [] if added is None else added
    kept = [] if kept is None else kept

    for key, value in patch.items():
        name = path + key
        old = raw.get(key)
        normalized_value = normalized.get(key)

        if key == 'geometry' and isinstance(value, dict):
            dimensions = ('width', 'length', 'height', 'radius', 'central_angle')

            current = [v for v in (old, normalized_value) if isinstance(v, dict)]

            has_dimensions = any(
                any(not empty(v.get(k)) for k in dimensions) for v in current
            )

            if not has_dimensions and all(
                empty(v) or isinstance(v, dict) for v in (old, normalized_value)
            ):
                if all(not set(v) - {'m_def'} - set(dimensions) for v in current):
                    raw[key] = deepcopy(value)
                    added.append(name)
                    continue

            types = {v['m_def'] for v in current if v.get('m_def')}

            if types != {value.get('m_def')}:
                kept.append(name)
                continue

            nested = deepcopy(old) if isinstance(old, dict) else {}

            if not nested.get('m_def'):
                nested['m_def'] = value['m_def']

            add_missing(nested, normalized_value or {}, value, name + '.', added, kept)

            if nested != old:
                raw[key] = nested

            continue

        if isinstance(value, dict):
            if not empty(old) and not isinstance(old, dict):
                kept.append(name)
                continue

            if not empty(normalized_value) and not isinstance(normalized_value, dict):
                kept.append(name)
                continue

            if any(
                isinstance(v, dict)
                and v.get('m_def')
                and value.get('m_def')
                and v['m_def'] != value['m_def']
                for v in (old, normalized_value)
            ):
                kept.append(name)
                continue

            nested = deepcopy(old) if isinstance(old, dict) else {}

            add_missing(nested, normalized_value or {}, value, name + '.', added, kept)

            if nested and nested != old:
                raw[key] = nested

        elif empty(old) and empty(normalized_value):
            raw[key] = deepcopy(value)
            added.append(name)

        elif old != value and normalized_value != value:  # noqa: PLR1714
            kept.append(name)

    return added, kept


def supplement_dopants(raw, normalized, requested, added, kept):
    """Match existing native repeating dopant sections by element."""

    def by_element(rows):
        if not isinstance(rows, list) or any(
            not isinstance(r, dict) or not r.get('element') for r in rows
        ):
            raise ValueError('Existing dopants need manual review.')

        result = {r['element']: r for r in rows}

        if len(result) != len(rows):
            raise ValueError('Duplicate dopant elements need manual review.')

        return result

    current = raw.get('dopants') or []
    processed = normalized.get('dopants') or []

    a, b, wanted = map(by_element, (current, processed, requested))

    if set(a) != set(b):
        raise ValueError('Raw and processed dopant identity differs.')

    result = deepcopy(current)
    by_name = by_element(result)

    for element, values in wanted.items():
        path = 'dopants.' + element

        if element not in by_name:
            result.append(deepcopy(values))
            added.append(path)

        else:
            add_missing(by_name[element], b[element], values, path + '.', added, kept)

    if result != current:
        raw['dopants'] = result
        return result

    return None


def repair_document(record, patch, batch_record, link_parents, crystal_id_from=None):
    original = record['raw']
    result = deepcopy(original)
    raw = result['data']
    normalized = record['data']

    root = BATCH if record['entry_id'] == batch_record['entry_id'] else SUBSTRATE

    if raw.get('m_def') != root or normalized.get('m_def') != root:
        raise ValueError('Unexpected substrate schema.')

    added, kept = [], []
    expected = {}

    original_lab_id = normalized.get('lab_id')

    if not original_lab_id:
        raise ValueError('Missing stable Lab ID.')

    if raw.get('lab_id') and raw['lab_id'] != original_lab_id:
        raise ValueError('Raw/processed Lab ID differs.')

    desired = deepcopy(patch)

    if crystal_id_from is not None:
        requested = desired.get('crystal_id')
        raw_id = raw.get('crystal_id')
        processed_id = normalized.get('crystal_id')

        if raw_id and processed_id and raw_id != processed_id:
            raise ValueError('Raw and processed Crystal ID differ: ' + original_lab_id)

        current = processed_id or raw_id

        if current == crystal_id_from and requested != current:
            raw['crystal_id'] = requested
            raw['lab_id'] = original_lab_id

            added.append('crystal_id')

            if not raw.get('name') and normalized.get('name'):
                raw['name'] = normalized['name']
                added.append('name')

    requested_formula = formula(desired)
    desired.pop('components', None)

    if requested_formula:
        for source in (raw, normalized):
            current = formula(source)

            if current and current != requested_formula:
                raise ValueError(
                    'Conflicting chemical formula on '
                    + original_lab_id
                    + ': '
                    + str(current)
                )

        if not formula(raw):
            current = raw.get('components') or []

            if not current or (
                len(current) == 1
                and isinstance(current[0], dict)
                and all(empty(v) for k, v in current[0].items() if k != 'm_def')
            ):
                raw['components'] = [formula_component(requested_formula)]

            elif (
                len(current) == 1
                and isinstance(current[0], dict)
                and current[0].get('m_def') == COMPONENT
                and isinstance(current[0].get('pure_substance', {}), dict)
            ):
                component = current[0]
                component.setdefault('mass_fraction', 1.0)
                component.setdefault('pure_substance', {})
                component['pure_substance'].setdefault('m_def', SUBSTANCE)
                component['pure_substance']['molecular_formula'] = requested_formula

            else:
                raise ValueError(
                    'Existing component structure requires review: ' + original_lab_id
                )

            added.append('components.pure_substance.molecular_formula')
            expected['formula'] = requested_formula

    if 'elemental_composition' in desired:
        for key in ('dopants', 'elemental_composition'):
            for source in (raw, normalized):
                if not empty(source.get(key)) and source[key] != desired.get(key):
                    raise ValueError(
                        'Existing composition requires review: ' + original_lab_id
                    )

    requested_dopants = desired.pop('dopants', None)

    add_missing(raw, normalized, desired, added=added, kept=kept)

    expected['fields'] = {}

    for path in added:
        if path.startswith('components.'):
            continue

        target = expected['fields']
        value = raw
        parts = path.split('.')

        for part in parts[:-1]:
            value = value[part]
            target = target.setdefault(part, {})

        target[parts[-1]] = deepcopy(value[parts[-1]])

    if requested_dopants is not None:
        dopants = supplement_dopants(raw, normalized, requested_dopants, added, kept)

        if dopants is not None:
            expected['dopants'] = dopants

    if root == BATCH:
        refs = membership(normalized)
        raw_refs = raw.get('substrates')

        if raw_refs and [identity(r) for r in raw_refs] != refs:
            raise ValueError('Existing batch references differ.')

        if raw.get('number_of_substrates') != normalized['number_of_substrates']:
            raise ValueError('Batch counts differ.')

        if not raw_refs:
            raw['substrates'] = deepcopy(normalized['substrates'])
            added.append('preserve existing substrate references')

        # Never regenerate/overwrite existing child substrate archives.
        if raw.get('trigger_create_substrate') is not False:
            raw['trigger_create_substrate'] = False
            added.append('disable original create trigger')

        expected['children'] = refs

    elif link_parents:
        target = (batch_record['upload_id'], batch_record['entry_id'])

        for source in (raw, normalized):
            parent = source.get('parent_sample')

            if not empty(parent) and identity(parent) != target:
                raise ValueError(
                    'Existing physical parent must be preserved: ' + original_lab_id
                )

        if empty(raw.get('parent_sample')):
            raw['parent_sample'] = {
                'reference': (
                    '../uploads/' + target[0] + '/archive/' + target[1] + '#data'
                ),
                'name': (
                    batch_record['data'].get('lab_id')
                    or batch_record['data'].get('name')
                ),
            }

            added.append('parent_sample')

        expected['parent'] = target

    # Preserve the existing derived identity if metadata is supplemented.
    if raw != original['data'] and not raw.get('lab_id'):
        raw['lab_id'] = original_lab_id
        added.append('preserve existing Lab ID')

    expected['lab_id'] = original_lab_id
    expected['schema'] = root

    return result, added, kept, expected


def plan_batch(  # noqa: PLR0917
    batch,
    children,
    patch,
    link_parents,
    crystal_id_from=None,
    correction_fields=(),
    clear_fields=(),
    correction_scope='matching',
):
    if crystal_id_from is not None and (correction_fields or clear_fields):
        raise ValueError('Conflicting correction modes.')

    if batch['data'].get('m_def') != BATCH:
        raise ValueError('Selected entry is not a native substrate batch.')

    if crystal_id_from is not None:
        if not isinstance(crystal_id_from, str) or not crystal_id_from:
            raise ValueError('Missing original Crystal ID.')

        if batch['data'].get('crystal_id') != crystal_id_from:
            raise ValueError('Original batch Crystal ID changed. Reload the batch.')

        if (
            not isinstance(patch.get('crystal_id'), str)
            or not patch['crystal_id'].strip()
            or patch['crystal_id'] == crystal_id_from
        ):
            raise ValueError('Specify a different Crystal ID.')

    refs = membership(batch['data'])

    if {(c['upload_id'], c['entry_id']) for c in children} != set(refs) or len(
        children
    ) != len(refs):
        raise ValueError('Batch membership changed or is incomplete.')

    rows = []

    for record in [batch, *children]:
        candidate = record
        applicable = patch
        changes, preserved, removed = [], [], []
        checks = {}

        if correction_fields or clear_fields:
            (candidate, applicable, changes, preserved, checks, removed) = (
                stage_corrections(
                    record,
                    batch,
                    patch,
                    correction_fields,
                    clear_fields,
                    correction_scope,
                )
            )

        result, added, kept, expected = repair_document(
            candidate, applicable, batch, link_parents, crystal_id_from=crystal_id_from
        )

        kept.extend(preserved)

        if 'dopants' in checks:
            expected['dopants'] = checks.pop('dopants')

        merge_expected(expected['fields'], checks)

        expected['cleared_fields'] = removed

        if changes:
            expected['protected_name'] = record['data'].get('name')

            if 'geometry' in checks:
                expected['geometry_type'] = checks['geometry'].get('m_def')

        if record['data'].get('parent_sample'):
            expected['parent'] = identity(record['data']['parent_sample'])

        protect_identity(record, result)

        changed = result != record['raw']
        filename = record['mainfile']
        content = None

        if changed:
            if filename.endswith('.json'):
                content = json.dumps(
                    result, ensure_ascii=False, indent=2, allow_nan=False
                )
            else:
                content = yaml.safe_dump(result, sort_keys=False, allow_unicode=True)

        old_crystal = record['data'].get('crystal_id')
        new_crystal = result['data'].get('crystal_id')

        correction = None
        retained_crystal_id = None

        if crystal_id_from is not None:
            if (
                old_crystal == crystal_id_from
                and new_crystal == patch.get('crystal_id')
                and old_crystal != new_crystal
            ):
                correction = {'old': old_crystal, 'new': new_crystal}

            elif old_crystal and old_crystal != patch.get('crystal_id'):
                retained_crystal_id = old_crystal

        rows.append(
            {
                'metadata_corrections': changes,
                'correction': correction,
                'retained_crystal_id': retained_crystal_id,
                'upload_id': record['upload_id'],
                'entry_id': record['entry_id'],
                'mainfile': filename,
                'entry_hash': record['entry_hash'],
                'lab_id': record['data']['lab_id'],
                'added': added,
                'kept': kept,
                'content': content,
                'expected': expected,
            }
        )

    fingerprint = hashlib.sha256(
        json.dumps(rows, sort_keys=True, default=str).encode()
    ).hexdigest()

    return {
        'entries': rows,
        'fingerprint': fingerprint,
        'writes': sum(row['content'] is not None for row in rows),
    }


def read_record(uid, eid, user):
    from nomad.app.v1.routers import entries, uploads

    if not ID_PATTERN.fullmatch(uid) or not ID_PATTERN.fullmatch(eid):
        raise ValueError('Invalid entry/upload identity.')

    upload = uploads._get_upload_with_write_access(uid, user)

    if getattr(upload, 'published', False):
        raise ValueError('Published uploads cannot be repaired.')

    entry = upload.get_entry(eid)

    if not entry or not entry.entry_hash:
        raise ValueError('Entry or current hash unavailable: ' + eid)

    mainfile = PurePosixPath(entry.mainfile)

    if (
        mainfile.is_absolute()
        or '..' in mainfile.parts
        or not mainfile.name.endswith(
            ('.archive.json', '.archive.yaml', '.archive.yml')
        )
    ):
        raise ValueError('Invalid original archive mainfile.')

    entry_hash = entry.entry_hash
    ctx = entries.ServerContext(upload)

    with ctx.raw_file(str(mainfile), 'rt') as file:
        raw = (
            json.load(file) if mainfile.name.endswith('.json') else yaml.safe_load(file)
        )

    response = entries.answer_entry_archive_request(
        query={'entry_id': eid}, required={'data': '*'}, user=user
    )

    row = response.get('data', {})

    if row.get('entry_id') != eid or row.get('upload_id') != uid:
        raise ValueError('Processed archive identity mismatch.')

    data = row.get('archive', {}).get('data')

    if (
        not isinstance(raw, dict)
        or not isinstance(raw.get('data'), dict)
        or not isinstance(data, dict)
    ):
        raise ValueError('Missing raw or processed archive data.')

    return {
        'upload_id': uid,
        'entry_id': eid,
        'entry_hash': entry_hash,
        'mainfile': str(mainfile),
        'raw': raw,
        'data': data,
    }


def prepare_batch(  # noqa: PLR0917
    uid,
    eid,
    child_ids,
    patch,
    link_parents,
    user,
    crystal_id_from=None,
    correction_fields=(),
    clear_fields=(),
    correction_scope='matching',
):
    batch = read_record(uid, eid, user)

    if batch['data'].get('m_def') != BATCH:
        raise ValueError('Expected native substrate batch.')

    refs = membership(batch['data'])

    if len(child_ids) != len(refs) or set(child_ids) != {cid for _, cid in refs}:
        raise ValueError('Batch membership differs from verified preview.')

    children = [read_record(cuid, cid, user) for cuid, cid in refs]

    return plan_batch(
        batch,
        children,
        patch,
        link_parents,
        crystal_id_from=crystal_id_from,
        correction_fields=correction_fields,
        clear_fields=clear_fields,
        correction_scope=correction_scope,
    )
