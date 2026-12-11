"""Dashboard display tests without a live NOMAD or Gwyddion instance."""

import importlib.util
import unittest
from pathlib import Path
from types import SimpleNamespace

import numpy as np

path = (
    Path(__file__).resolve().parents[1]
    / 'src/pdi_nomad_plugin/mbe/pdi_lab/afm_preview.py'
)
spec = importlib.util.spec_from_file_location('dashboard_afm_preview', path)
preview = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)


class AfmPreviewTest(unittest.TestCase):
    def test_existing_reader_and_physical_units(self):
        header = (
            b'[Data Version]\r\nProgram=SPMLab\r\n'
            b'ResolutionX=2\r\nResolutionY=2\r\nDataOffset=256\r\n[Data]\r\n'
        )
        payload = header.ljust(256, b'\x00') + b'\x00' * 16
        channel = SimpleNamespace(
            data=np.array([[1e-9, 2e-9], [np.nan, 3e-9]]),
            xreal=2e-6,
            yreal=4e-6,
            si_unit_xy='m',
            si_unit_z='m',
        )

        def load(path, timeout):
            self.assertEqual(path.read_bytes(), payload)
            self.assertEqual(timeout, 30)
            return SimpleNamespace(channels={'Height': channel})

        result = preview.flt_preview(payload, load)
        self.assertEqual(result['x'], [0.5, 1.5])
        self.assertEqual(result['y'], [3.0, 1.0])
        np.testing.assert_allclose(result['z'][0], [0.0, 0.0], atol=1e-10)
        self.assertIsNone(result['z'][1][0])
        self.assertAlmostEqual(result['z'][1][1], 0.0)
        self.assertEqual(result['scan_size'], [2.0, 4.0])
        self.assertEqual(result['flattening'], 'first-order-line')
        self.assertEqual(result['xy_unit'], 'µm')
        self.assertEqual(result['z_unit'], 'nm')
        with self.assertRaises(ValueError):
            preview.flt_preview(payload[:-1], load)
        with self.assertRaises(ValueError):
            preview.flt_preview(b'not an FLT', load)

    def test_first_order_line_flatten_preserves_non_linear_features(self):
        x = np.arange(5, dtype=float)
        features = np.array([1.0, -2.0, 2.0, -2.0, 1.0])
        original = np.vstack([100 + 7 * x + features, -30 - 2 * x + features])
        copy = original.copy()
        corrected = preview.first_order_flatten(original)
        np.testing.assert_allclose(
            corrected, np.vstack([features, features]), atol=1e-12
        )
        np.testing.assert_array_equal(original, copy)
        missing = np.array(
            [[np.nan, 2.0, 5.0, 8.0, np.nan], [np.nan, np.nan, np.nan, np.nan, np.nan]]
        )
        corrected = preview.first_order_flatten(missing)
        np.testing.assert_allclose(corrected[0, 1:4], 0, atol=1e-12)
        np.testing.assert_array_equal(np.isnan(corrected), np.isnan(missing))

    def test_subsampling_and_unknown_units(self):
        channel = SimpleNamespace(
            data=np.ones((600, 800)),
            xreal=2,
            yreal=3,
            si_unit_xy='V',
            si_unit_z='A',
        )
        result = preview.channel_preview('Signal', channel)
        self.assertEqual(result['stride'], 2)
        self.assertEqual(result['resolution'], [800, 600])
        self.assertEqual(len(result['z']), 300)
        self.assertEqual(result['xy_unit'], 'V')
        self.assertIsNone(result['flattening'])
        self.assertEqual(result['z'][0][0], 1.0)


if __name__ == '__main__':
    unittest.main()
