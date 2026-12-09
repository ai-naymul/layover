"""Regression checks for native search, portable times and frozen-file coverage."""
import gzip
import json
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'core'))
import store
import holdout
import weekday


class Findings(unittest.TestCase):
    def test_portable_times(self):
        for hour, label in ((0, '12:05 AM'), (9, '9:05 AM'), (12, '12:05 PM'), (16, '4:05 PM')):
            ts = int(datetime(2026, 12, 5, hour, 5, tzinfo=store.BOSTON).timestamp())
            self.assertEqual(store.hm(ts), label)
            self.assertEqual(holdout.hm(ts), label)
            self.assertEqual(weekday.hm(ts), 'Sat 5 Dec, ' + label)
        self.assertEqual(store.capture_name({'meta': {'at': ts}}), 'Boston MBTA, Saturday 5 December 2026')
        for path in ['core/store.py', 'core/mcp_server.py', 'eval/holdout.py', 'eval/weekday.py']:
            self.assertNotIn('%' + '-', (store.ROOT / path).read_text())

    def test_hybrid_uses_recorded_vector_and_other_words_use_fulltext(self):
        class DB:
            def execute(self, query, params):
                self.query, self.params = query, params
                return []
        db = DB()
        chip = store.example_question('Elevator out of service at a transfer station!')
        self.assertTrue(chip)
        store.search_alerts(db, chip['label'], 123)
        self.assertIn('COMBINE', db.query)
        self.assertEqual(db.params['q'], chip['emb'])
        store.search_alerts(db, 'my unrelated question', 123)
        self.assertNotIn('COMBINE', db.query)
        store.search_alerts(db, 'elevator outage', 123, closest=True)
        self.assertIn('COMBINE', db.query)

    def test_weekday_coverage_reads_the_frozen_schema(self):
        # freeze.py writes observed_keys, routes and windows; no trips/live_keys meta keys.
        b = {'meta': {'observed_keys': 2, 'unmatched_trip_snapshots': {},
                      'capture': 'tiny', 'capture_start': 1000, 'capture_end': 2000,
                      'every_s': 600, 'timetable': {'version': 'test', 'sha256': '0000'}},
             'routes': {'a': 'Red', 'b': 'Orange'}, 'modes': {}, 'svc': {},
             'sched': {}, 'transfers': [], 'stops': {}, 'final': {}, 'obs': {},
             'windows': [{'ts': 1000, 'split': 'test', 'live': {'a|s': [1000, None]}},
                         {'ts': 1600, 'split': 'test', 'live': {'a|s': [1600, None], 'b|s': [None, 1700]}}]}
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'tiny.json.gz'
            with gzip.open(path, 'wt') as f:
                json.dump(b, f)
            text = weekday.report(path)
        self.assertIn('Trips in the windows: 2; live keys 3; observed keys 2.', text)


if __name__ == '__main__':
    unittest.main()
