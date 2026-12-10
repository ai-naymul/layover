"""Judging regressions across native Relate and the MCP hold scenario."""
import contextlib
import hashlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'core'))
import relate
import store as S
try:
    import mcp_server as M
except ImportError:
    M = None


class RoundThree(unittest.TestCase):
    def test_manifest_and_timetable_provenance(self):
        published = S.ROOT / 'data/bench/weekday-2026-12-09.manifest.jsonl'
        rows = [json.loads(line) for line in published.read_text().splitlines()]
        self.assertTrue(rows)
        self.assertTrue(all(len(row['sha256']) == 64 for row in rows))
        raw = S.ROOT / 'data/capture/weekday-2026-12-09/manifest.jsonl'
        if raw.exists():
            self.assertEqual(hashlib.sha256(published.read_bytes()).digest(), hashlib.sha256(raw.read_bytes()).digest())
        demo = json.loads(S.PAYLOAD.read_text())
        timetable = raw.parent / 'static/MBTA_GTFS.zip'
        if timetable.exists():
            self.assertEqual(hashlib.sha256(timetable.read_bytes()).hexdigest(), demo['meta']['timetable']['sha256'])
        readme = (S.ROOT / 'README.md').read_text()
        self.assertIn(demo['meta']['timetable']['sha256'], readme)
        release = 'https://github.com/ai-naymul/layover/releases/tag/weekday-capture-2026-12-09'
        archive = '194c83a0c0a296572705daf189850da97a527a8302db0b61ac1409946fa074b6'
        for text in [readme, (S.ROOT / 'DATA_LICENSES.md').read_text()]:
            self.assertIn(release, text)
            self.assertIn(archive, text)
            self.assertIn('data/capture/', text)
            self.assertIn('make weekday', text)
            self.assertIn('make demo-data', text)
        self.assertNotIn('Only its manifest is published', readme)

    def test_native_disputed_outcome_and_query_explanation(self):
        conn = relate.connect(str(S.STORE), read_only=True, preview=S.PREVIEW)
        # Use the actual North Station pair rather than assuming a trip ID.
        misses = S.run(conn, (S.CYPHER / 'missed.cypher').read_text(), {'all': False})
        north = next(r for r in misses if r['at'] == 'North Station' and r['connect_to'] == 'Rockport')
        result = S.run(conn, (S.CYPHER / 'outcome.cypher').read_text(), north)[0]
        self.assertEqual(result['outcome'], 'disputed')
        self.assertEqual(result['dispute']['fd'] - result['dispute']['od'], 572)
        self.assertTrue(result['dispute']['origin'])
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            S.query()
        self.assertIn('observed 8:56:58 AM, feed final 9:06:30 AM', output.getvalue())
        self.assertIn('first stop are especially unreliable', output.getvalue())
        self.assertIn('timetable, no prediction yet', output.getvalue())
        conn.close()

    @unittest.skipIf(M is None, 'mcp not installed')
    def test_mcp_late_feeder_disappearance_is_not_a_save_and_rolls_back(self):
        for arrival in [990, 3590]:
            with self.subTest(arrival=arrival), tempfile.TemporaryDirectory() as temp:
                path = Path(temp) / 'hold.rl'
                conn = relate.connect(str(path), preview=S.PREVIEW)
                # Only the schema needed by the shared cohort and hold queries.
                S.run(conn, '''CREATE (a:Line {id:'A'}), (b:Line {id:'B'}),
                  (h:Station {name:'Hub'}), (z:Station {name:'End'}),
                  (up:Stop {id:'up'})-[:AT]->(z),
                  (f:Stop {id:'f'})-[:AT]->(h),
                  (c:Stop {id:'c'})-[:AT]->(h),
                  (f)-[:TRANSFER {min_time:60}]->(c),
                  (ta:Trip {id:'feeder', first_seq:0})-[:ON]->(a),
                  (tb:Trip {id:'connect', first_seq:1})-[:ON]->(b),
                  (ta)-[:STOPS_AT {seq:0,sa:0,sd:0,ra:50,rd:50}]->(up),
                  (ta)-[:STOPS_AT {seq:1,sa:$sa,sd:$sa,ra:$ra,rd:$ra}]->(f),
                  (tb)-[:STOPS_AT {seq:1,sa:$sd,sd:$sd,ra:$sd,rd:$sd}]->(c),
                  (ta)-[:PLANS {a:'f',b:'c',seq_a:1,seq_b:1,sa:$sa,sd:$sd,walk:60}]->(tb)''',
                      {'ra': arrival, 'sa': arrival - 890, 'sd': arrival - 820})
                conn.flush()
                conn.close()
                with patch.object(M, '_scratch', path), patch.object(M, 'AT', 0):
                    result = M.what_if_hold('feeder', 60)
                    self.assertEqual(result['saved'], [])
                    self.assertEqual(result['missed_before'], 1)
                    self.assertEqual(result['missed_after'], 1)
                    self.assertIn('only this train', result['note'])
                    self.assertEqual(M.what_if_hold('feeder', 60), result)
                conn = relate.connect(str(path), read_only=True, preview=S.PREVIEW)
                restored = S.run(conn, "MATCH (:Trip {id:'feeder'})-[e:STOPS_AT]->(:Stop {id:'f'}) RETURN e.ra AS ra")[0]['ra']
                self.assertEqual(restored, arrival)
                conn.close()
