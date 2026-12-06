"""Unit tests for the benchmark rules, on a hand-built two-route example.

    python -m unittest discover -s eval -p 'test_*.py'
"""
import unittest

import benchlib as B

# An Orange train F reaches Downtown Crossing (stop A). Two ways onto Red train C:
#   A -> B (Red platform at Downtown Crossing), 120 s walk
#   A -> P (Park Street, Red), 300 s walk
T = 10_000                       # prediction window time; timetable seconds are used as-is (mid = 0)


def bench(live_F_at_A=10_600, live_C_at_B=10_700, live_C_at_P=10_760, final=None):
    final = final or {"F|A": [10_650, 10_650], "C|B": [10_700, 10_700], "C|P": [10_760, 10_760]}
    return {
        "stops": {"A": ["Downtown Crossing", 42.3555, -71.0605], "B": ["Downtown Crossing", 42.3556, -71.0603],
                  "P": ["Park Street", 42.3564, -71.0624]},
        "transfers": [["A", "B", 120], ["A", "P", 300]],
        "routes": {"F": "Orange", "C": "Red"},
        "sched": {"F|A": [10_300, 10_300], "C|B": [10_500, 10_500], "C|P": [10_660, 10_660]},
        "final": final,
        "windows": [{"ts": T, "split": "test", "live": {
            "F|A": [live_F_at_A, live_F_at_A], "C|B": [live_C_at_B, live_C_at_B], "C|P": [live_C_at_P, live_C_at_P]}}],
    }


def only_pair(b, **kw):
    pairs = B.connections(b, b["windows"][0], mid=0, **kw)
    assert len(pairs) == 1, pairs
    return pairs[0]


class Rules(unittest.TestCase):
    def test_missed_only_when_every_route_is_missed(self):
        # live: F at A 10_600. Via B: 10_600+120=10_720 > 10_700 missed. Via P: 10_900 > 10_760 missed.
        self.assertTrue(B.predicts(only_pair(bench()), "live"))

    def test_one_working_route_means_the_connection_holds(self):
        # C waits at Park Street until 11_000: the 300 s walk makes it, so the rider is fine
        self.assertFalse(B.predicts(only_pair(bench(live_C_at_P=11_000)), "live"))

    def test_the_timetable_alone_never_predicts_a_miss(self):
        self.assertFalse(B.predicts(only_pair(bench()), "timetable"))

    def test_single_leg_methods_use_one_live_time_each(self):
        p = only_pair(bench())
        self.assertTrue(B.predicts(p, "feeder_late"))      # 10_600+120 > timetable 10_500; +300 > 10_660
        self.assertFalse(B.predicts(p, "connector_late"))  # timetable 10_300+120 <= 10_700: holds

    def test_truth_uses_final_times_and_the_same_every_route_rule(self):
        self.assertTrue(B.truth(only_pair(bench())))       # 10_650+120 > 10_700 and 10_650+300 > 10_760
        held = bench(final={"F|A": [10_400, 10_400], "C|B": [10_700, 10_700], "C|P": [10_760, 10_760]})
        self.assertFalse(B.truth(only_pair(held)))

    def test_unknown_truth_is_dropped_not_guessed(self):
        partial = bench(final={"F|A": [10_650, 10_650], "C|B": [10_700, 10_700], "C|P": [None, None]})
        self.assertIsNone(B.truth(only_pair(partial)))
        # ...but a route known to work settles it even if another is unknown
        works = bench(final={"F|A": [10_400, 10_400], "C|B": [10_700, 10_700], "C|P": [None, None]})
        self.assertFalse(B.truth(only_pair(works)))

    def test_horizon_is_the_connecting_trains_live_departure_minus_window_time(self):
        p = only_pair(bench())
        self.assertEqual(p["lead"], 10_700 - T)
        self.assertEqual(B.connections(bench(), bench()["windows"][0], mid=0, lead=(0, 600)), [])

    def test_scores(self):
        p, r, f = B.prf(3, 1, 2)
        self.assertEqual((p, r), (0.75, 0.6))
        self.assertAlmostEqual(f, 2 * 0.75 * 0.6 / 1.35)
        self.assertEqual(B.prf(0, 0, 5), (0.0, 0.0, 0.0))

    def test_shuffled_transfer_times_keep_the_graph_shape(self):
        b = bench()
        times = B.shuffled_walks(b, seed=1)
        self.assertEqual(sorted(times.values()), sorted(mt for _, _, mt in b["transfers"]))
        self.assertEqual(set(times), {(a, c) for a, c, _ in b["transfers"]})



class NewRules(unittest.TestCase):
    """Rules added for the pre-registered weekday evaluation (see eval/PREREGISTRATION.md)."""

    def test_each_pair_is_scored_once_at_first_sighting(self):
        b = bench()
        later = {"ts": T + 600, "split": "test", "live": dict(b["windows"][0]["live"])}
        b["windows"].append(later)
        b["sched"] = {k: v for k, v in b["sched"].items()}
        rows_all = B.labeled(b, "test", lead=(0, 3600))
        rows_once = B.labeled(b, "test", lead=(0, 3600), once=True)
        self.assertEqual((len(rows_all), len(rows_once)), (2, 1))
        self.assertEqual(rows_once[0]["T"], T)

    def test_observed_truth_uses_vehicle_times(self):
        b = bench()
        b["obs"] = {"F|A": [10_400, 10_420], "C|B": [None, 10_700], "C|P": [None, 10_760]}
        p = only_pair(b)
        self.assertFalse(B.truth(p, "observed"))        # observed: 10_400 + 120 <= 10_700, the rider made it
        self.assertTrue(B.truth(p, "final"))            # the feed's final word said missed
        b["obs"] = {}
        self.assertIsNone(B.truth(only_pair(b), "observed"))

    def test_impossible_and_in_seat_transfers_are_not_edges(self):
        sys_path = str(B.ROOT)
        import sys
        if sys_path not in sys.path:
            sys.path.insert(0, sys_path)
        from core.gtfs import transfer_rows
        keep = {"A", "B", "C", "D"}
        rows = [{"from_stop_id": "A", "to_stop_id": "B", "transfer_type": "2", "min_transfer_time": "120"},
                {"from_stop_id": "A", "to_stop_id": "C", "transfer_type": "3", "min_transfer_time": ""},
                {"from_stop_id": "B", "to_stop_id": "D", "transfer_type": "2", "min_transfer_time": "90", "from_trip_id": "t1"},
                {"from_stop_id": "C", "to_stop_id": "C", "transfer_type": "2", "min_transfer_time": "60"},
                {"from_stop_id": "C", "to_stop_id": "Z", "transfer_type": "2", "min_transfer_time": "60"}]
        self.assertEqual(transfer_rows(rows, keep), [("A", "B", 120)])

    def test_timetable_times_use_each_trips_service_day(self):
        b = bench()
        b["svc"] = {"F": 0, "C": 100}                    # C's service day starts 100 s later
        pairs = B.connections(b, b["windows"][0], lead=None)
        p = next(x for x in pairs[0]["paths"] if x["b"] == "B")
        self.assertEqual((p["sa"], p["sd"]), (10_300, 100 + 10_500))


if __name__ == "__main__":
    unittest.main()
