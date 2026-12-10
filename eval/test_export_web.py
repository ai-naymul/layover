"""Export rules that must not depend on looking at the weekday capture."""
import io
import sys
import unittest
import zipfile
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from core import export_web as E


class ExportRules(unittest.TestCase):
    def test_start_snaps_forward_and_requires_a_complete_hour(self):
        stamps = list(range(1000, 5001, 30))
        self.assertEqual(E.replay_picks(stamps, 1001)[0], 1030)
        self.assertEqual(E.replay_picks(stamps, 1000)[0], 1000)
        self.assertEqual(len(E.replay_picks(stamps, 1001)), 7)
        for times, at in (([], 1000), (stamps, 6000), ([1000, 4599], 1000)):
            with self.assertRaises(ValueError):
                E.replay_picks(times, at)

    def test_full_policy_window_has_every_ten_minute_snapshot(self):
        stamps = list(range(1000, 16001, 30))
        picks = E.replay_picks(stamps, 1000, 12000)
        self.assertEqual(picks, list(range(1000, 13001, 600)))
        with self.assertRaises(ValueError):
            E.replay_picks(stamps[:-101], 1000, 12000)

    def test_alert_period_preserves_gaps_and_open_bounds(self):
        periods = [(300, 400), (100, 200), (500, None)]
        self.assertEqual(E.alert_period(periods, 150), (100, 200))
        self.assertEqual(E.alert_period(periods, 250), (300, 400))
        self.assertEqual(E.alert_period(periods, 200), (100, 200))
        self.assertEqual(E.alert_period([(None, 200)], 150), (0, 200))
        self.assertIsNone(E.alert_period([(100, 200)], 201))
        self.assertGreater(E.alert_period([], 150)[1], 2 ** 31)

    def test_calendar_respects_weekdays_date_bounds_and_exceptions(self):
        with zipfile.ZipFile(io.BytesIO(), 'w') as z:
            z.writestr('calendar.txt',
                       'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n'
                       'weekday,1,1,1,1,1,0,0,20261201,20261231\n'
                       'sunday,0,0,0,0,0,0,1,20261201,20261231\n'
                       'expired,1,1,1,1,1,1,1,20261101,20261130\n')
            z.writestr('calendar_dates.txt', 'service_id,date,exception_type\n'
                       'sunday,20261206,2\nspecial,20261206,1\n')
            self.assertEqual(E.services_on(z, date(2026, 12, 6)), {'special'})
            self.assertEqual(E.services_on(z, date(2026, 12, 9)), {'weekday'})
        with zipfile.ZipFile(io.BytesIO(), 'w') as z:
            z.writestr('calendar_dates.txt', 'service_id,date,exception_type\nextra,20261206,1\n')
            self.assertEqual(E.services_on(z, date(2026, 12, 6)), {'extra'})


if __name__ == '__main__':
    unittest.main()
