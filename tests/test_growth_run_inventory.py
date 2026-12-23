"""collect_native_growth_run_ids() must not fail on experiments without an ID."""

import sys
import types

import pytest

try:
    import pymongo.errors  # noqa: F401
except ImportError:  # CI installs nomad-lab without pymongo
    _errors = types.ModuleType('pymongo.errors')
    _errors.DuplicateKeyError = type('DuplicateKeyError', (Exception,), {})
    _pymongo = types.ModuleType('pymongo')
    _pymongo.ReturnDocument = types.SimpleNamespace(AFTER=True)
    _pymongo.errors = _errors
    sys.modules['pymongo'] = _pymongo
    sys.modules['pymongo.errors'] = _errors

from pdi_nomad_plugin.mbe import growth_run_reservation as grr  # noqa: E402


class _Pagination:
    def __init__(self, total):
        self.total = total
        self.next_page_after_value = None


class _Result:
    def __init__(self, data):
        self.data = data
        self.pagination = _Pagination(len(data))


@pytest.fixture
def fake_search(monkeypatch):
    """Replace nomad.search and nomad.app.v1.models with small stubs."""

    entries = []

    search_module = types.ModuleType('nomad.search')
    search_module.search = lambda **kwargs: _Result(entries)

    models_module = types.ModuleType('nomad.app.v1.models')
    models_module.MetadataPagination = lambda **kwargs: kwargs
    models_module.MetadataRequired = lambda **kwargs: kwargs

    nomad_module = sys.modules.get('nomad') or types.ModuleType('nomad')
    monkeypatch.setitem(sys.modules, 'nomad', nomad_module)
    monkeypatch.setattr(nomad_module, 'search', search_module, raising=False)
    monkeypatch.setitem(sys.modules, 'nomad.search', search_module)
    monkeypatch.setitem(sys.modules, 'nomad.app.v1.models', models_module)

    return entries


def test_experiments_without_id_are_skipped(fake_search, caplog):
    fake_search.extend(
        [
            {'entry_id': 'a', 'data': {'lab_id': 'm80001'}},
            {'entry_id': 'b', 'data': {'name': 'M80002'}},
            {'entry_id': 'c', 'data': {'lab_id': 'test_s4b', 'name': 'my test'}},
            {'entry_id': 'd', 'data': {}},
        ]
    )

    with caplog.at_level('WARNING'):
        ids = grr.collect_native_growth_run_ids()

    assert ids == {'m80001', 'm80002'}
    assert 'c' in caplog.text
    assert 'd' in caplog.text


def test_no_experiments_gives_empty_set(fake_search):
    assert grr.collect_native_growth_run_ids() == set()


class _NoCounter:
    def find_one_and_update(self, *args, **kwargs):
        return None


def test_missing_counter_gives_clear_error():
    with pytest.raises(grr.GrowthRunCounterMissing, match='m8'):
        grr.allocate_growth_run_number(_NoCounter(), 'm8')
