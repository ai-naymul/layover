"""Native query and MCP uncertainty regressions from judging round four."""
import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'core'))
import relate
import store as S
try:
    import mcp_server as M
except ImportError:
    M = None

class RoundFour(unittest.TestCase):
    def test_native_station_search_stays_at_back_bay(self):
        db = relate.connect(str(S.STORE), read_only=True, preview=S.PREVIEW)
        try:
            alerts = S.search_alerts(db, 'elevator at Back Bay', M.AT if M else 1796823001)
            linked = {r['id'] for r in S.run(db, "MATCH (a:Alert)-[:AFFECTS]->(:Stop)-[:AT]->(:Station {name:'Back Bay'}) RETURN a.id AS id")}
            self.assertTrue(alerts)
            self.assertTrue(all(r['id'] in linked and 'elevator' in r['header'].lower() for r in alerts))
            self.assertEqual(S.search_alerts(db, 'unfindablewordxyz at Back Bay', M.AT if M else 1796823001), [])
        finally:
            db.close()

    @unittest.skipIf(M is None, 'mcp not installed')
    def test_mcp_departures_keep_basis_and_forecast(self):
        rows = M.missed_connections(200)
        self.assertTrue(any(r['connection_departure_basis'] == 'timetable' for r in rows))
        for r in rows:
            self.assertEqual(r['forecast_timestamp'], M.AT)
            self.assertTrue(r['forecast_at'])
            self.assertNotIn('connection_predicted_to_leave', r)
            self.assertIn('any line', r['next_chance_scope']); self.assertIn('next_chance_line', r)
            self.assertIn(r['connection_departure_basis'], ['predicted', 'timetable'])
            self.assertIn(r['next_chance_basis'], ['predicted', 'timetable', None])

if __name__ == '__main__':
    unittest.main()
