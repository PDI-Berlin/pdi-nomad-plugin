import importlib.util
import json
import sys
import unittest
from pathlib import Path

p = (
    Path(__file__).resolve().parents[1]
    / 'src/pdi_nomad_plugin/mbe/substrate_intake/batch_repair.py'
)


sys.path.insert(0, str(p.parent))

spec = importlib.util.spec_from_file_location('batch_repair', p)
R = importlib.util.module_from_spec(spec)
spec.loader.exec_module(R)


def ref(e):
    return {'reference': '../uploads/u/archive/' + e + '#data'}


def record(e, data, raw=None):
    return {
        'entry_id': e,
        'upload_id': 'u',
        'entry_hash': 'hash-' + e,
        'mainfile': e + '.archive.json',
        'data': data,
        'raw': {'data': raw or data},
    }


class BatchRepairTests(unittest.TestCase):
    def setUp(self):
        self.b = record(
            'b',
            {
                'm_def': R.BATCH,
                'lab_id': 'B',
                'number_of_substrates': 2,
                'substrates': [ref('a'), ref('c')],
                'trigger_create_substrate': False,
            },
            {
                'm_def': R.BATCH,
                'lab_id': 'B',
                'number_of_substrates': 2,
                'trigger_create_substrate': True,
            },
        )

        self.a = record(
            'a',
            {
                'm_def': R.SUBSTRATE,
                'lab_id': 'A',
                'geometry': {'width': 0.005},
                'processed': True,
                'description': 'preserve',
            },
        )

        self.c = record(
            'c',
            {
                'm_def': R.SUBSTRATE,
                'lab_id': 'C',
                'components': [R.formula_component('GdScO3')],
                'parent_sample': ref('b'),
            },
        )

    def test_patch_preserves_history(self):
        plan = R.plan_batch(
            self.b,
            [self.a, self.c],
            {
                'components': [R.formula_component('GdScO3')],
                'geometry': {'width': 0.01},
            },
            True,
        )

        b, a, c = plan['entries']
        br = json.loads(b['content'])['data']
        ar = json.loads(a['content'])['data']

        self.assertFalse(br['trigger_create_substrate'])
        self.assertEqual(br['substrates'], [ref('a'), ref('c')])
        self.assertEqual(ar['geometry']['width'], 0.005)
        self.assertTrue(ar['processed'])
        self.assertEqual(ar['description'], 'preserve')
        self.assertEqual(R.formula(ar), 'GdScO3')
        self.assertEqual(R.identity(ar['parent_sample']), ('u', 'b'))
        self.assertEqual(ar['lab_id'], 'A')

    def test_add_missing_geometry(self):
        self.a['data']['geometry'] = {'m_def': 'example.SquareCuboid', 'width': 0.005}

        plan = R.plan_batch(
            self.b,
            [self.a, self.c],
            {
                'geometry': {
                    'm_def': 'example.SquareCuboid',
                    'width': 0.01,
                    'height': 0.0005,
                }
            },
            True,
        )

        ar = json.loads(plan['entries'][1]['content'])['data']

        self.assertEqual(ar['geometry']['width'], 0.005)
        self.assertEqual(ar['geometry']['height'], 0.0005)

    def test_refuse_different_parent(self):
        self.a['data']['parent_sample'] = ref('physical')

        with self.assertRaises(ValueError):
            R.plan_batch(self.b, [self.a, self.c], {}, True)

    def test_refuse_conflicting_formula(self):
        self.a['data']['components'] = [R.formula_component('MgO')]

        with self.assertRaises(ValueError):
            R.plan_batch(
                self.b,
                [self.a, self.c],
                {'components': [R.formula_component('GdScO3')]},
                True,
            )

    def test_refuse_incomplete_batch(self):
        with self.assertRaises(ValueError):
            R.plan_batch(self.b, [self.a], {}, True)

    def test_explicit_crystal_id_correction(self):
        from copy import deepcopy

        self.b['raw']['data']['crystal_id'] = 'OLD'
        self.b['data']['crystal_id'] = 'OLD'

        self.a['data']['crystal_id'] = 'OLD'
        self.a['data']['name'] = 'Historical sample'

        self.a['raw']['data'] = deepcopy(self.a['data'])
        self.a['raw']['data'].pop('lab_id')
        self.a['raw']['data'].pop('name')

        self.c['data']['crystal_id'] = 'OTHER'
        self.c['raw']['data']['crystal_id'] = 'OTHER'

        plan = R.plan_batch(
            self.b,
            [self.a, self.c],
            {'crystal_id': 'GdScO3_110K'},
            False,
            crystal_id_from='OLD',
        )

        b, a, c = plan['entries']
        br = json.loads(b['content'])['data']
        ar = json.loads(a['content'])['data']

        self.assertEqual(br['crystal_id'], 'GdScO3_110K')
        self.assertEqual(br['lab_id'], 'B')

        self.assertEqual(ar['crystal_id'], 'GdScO3_110K')
        self.assertEqual(ar['lab_id'], 'A')
        self.assertEqual(ar['name'], 'Historical sample')
        self.assertTrue(ar['processed'])

        self.assertIsNone(c['content'])
        self.assertEqual(c['retained_crystal_id'], 'OTHER')

    def test_crystal_id_without_explicit_correction(self):
        self.b['data']['crystal_id'] = 'OLD'
        self.b['raw']['data']['crystal_id'] = 'OLD'
        self.a['data']['crystal_id'] = 'OLD'
        self.a['raw']['data']['crystal_id'] = 'OLD'

        plan = R.plan_batch(
            self.b, [self.a, self.c], {'crystal_id': 'GdScO3_110K'}, False
        )

        b = json.loads(plan['entries'][0]['content'])['data']

        self.assertEqual(b['crystal_id'], 'OLD')
        self.assertIsNone(plan['entries'][1]['content'])

    def test_refuse_stale_crystal_id_correction(self):
        self.b['data']['crystal_id'] = 'OLD'

        with self.assertRaises(ValueError):
            R.plan_batch(
                self.b,
                [self.a, self.c],
                {'crystal_id': 'GdScO3_110K'},
                False,
                crystal_id_from='STALE',
            )

    def test_correct_complete_metadata(self):
        from copy import deepcopy

        patch = {
            'crystal_id': 'GdScO3_110K',
            'charge_id': '0815_MN1234',
            'components': [R.formula_component('GdScO3')],
            'geometry': {
                'm_def': 'example.SquareCuboid',
                'width': 0.005,
                'height': 0.0005,
            },
        }

        for rec in (self.b, self.a):
            for d in (rec['data'], rec['raw']['data']):
                d['crystal_id'] = 'BAD'
                d['charge_id'] = 'WRONG'
                d['components'] = [R.formula_component('MgO')]

        self.a['raw']['data'] = deepcopy(self.a['data'])
        self.a['raw']['data'].pop('lab_id')

        self.a['raw']['data']['parent_sample'] = ref('b')
        self.a['data']['parent_sample'] = ref('b')

        plan = R.plan_batch(
            self.b,
            [self.a, self.c],
            patch,
            False,
            correction_fields=list(patch),
            correction_scope='all',
        )

        a = json.loads(plan['entries'][1]['content'])['data']

        self.assertEqual(a['lab_id'], 'A')
        self.assertEqual(a['crystal_id'], 'GdScO3_110K')
        self.assertEqual(a['charge_id'], '0815_MN1234')
        self.assertEqual(R.formula(a), 'GdScO3')
        self.assertEqual(a['geometry']['width'], 0.005)
        self.assertEqual(a['parent_sample'], ref('b'))
        self.assertTrue(a['processed'])

    def test_preserve_different_geometry(self):
        old = {'m_def': 'example.SquareCuboid', 'width': 0.005, 'height': 0.0005}

        self.a['data']['geometry'] = old
        self.a['raw']['data']['geometry'] = old

        plan = R.plan_batch(
            self.b,
            [self.a, self.c],
            {
                'geometry': {
                    'm_def': 'example.SquareCuboid',
                    'width': 0.01,
                    'height': 0.0005,
                }
            },
            False,
            correction_fields=['geometry'],
            correction_scope='matching',
        )

        self.assertIsNone(plan['entries'][1]['content'])

    def test_remove_incorrect_dopant(self):
        for d in (self.a['data'], self.a['raw']['data']):
            d['dopants'] = [{'element': 'La'}]

        plan = R.plan_batch(
            self.b,
            [self.a, self.c],
            {},
            False,
            clear_fields=['dopants'],
            correction_scope='all',
        )

        a = json.loads(plan['entries'][1]['content'])['data']

        self.assertNotIn('dopants', a)
        self.assertEqual(a['lab_id'], 'A')
        self.assertTrue(a['processed'])

    def test_refuse_protected_identity_correction(self):
        with self.assertRaises(ValueError):
            R.plan_batch(
                self.b,
                [self.a, self.c],
                {'lab_id': 'NEW'},
                False,
                correction_fields=['lab_id'],
                correction_scope='all',
            )


if __name__ == '__main__':
    unittest.main()
