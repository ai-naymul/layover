"""The live cascade: connections that were SCHEDULED to work but will be MISSED under live predictions.

MBTA GTFS-RT gives absolute predicted times (POSIX), not delays. So:
  scheduled-feasible : sched_dep_B >= sched_arr_A + min_time   (schedule seconds, same day)
  live-broken        : pred_dep_B  <  pred_arr_A  + min_time   (absolute POSIX)
A newly-missed connection is scheduled-feasible AND live-broken — a feeder's live lateness
propagating along the TRANSFER edge changes whether you make the connecting train. The multi-hop
graph (feeder STOPS_AT -> TRANSFER -> connector STOPS_AT) is what sees it; a per-stop delay cannot.

Run (live):   .venv/bin/python core/query.py
Run (replay): .venv/bin/python core/query.py --window data/capture/<ts>.json
"""
from __future__ import annotations
import argparse, json
from pathlib import Path

import requests
import relate
from google.transit import gtfs_realtime_pb2

RL = Path(__file__).resolve().parent.parent / "data" / "transit.rl"
TRIP_URL = "https://cdn.mbta.com/realtime/TripUpdates.pb"
MAX_CONNECT_S = 1800   # a transfer within 30 min counts as a real connection


def _rows_from_stus(iter_stops):
    """iter_stops yields (trip_id, stop_id, rt_arr, rt_dep) absolute POSIX (0/None if absent)."""
    out = []
    for trip_id, stop_id, rt_arr, rt_dep in iter_stops:
        out.append({"trip_id": trip_id, "stop_id": stop_id,
                    "rt_arr": rt_arr or None, "rt_dep": rt_dep or None})
    return out


def times_from_feed(raw: bytes) -> list[dict]:
    m = gtfs_realtime_pb2.FeedMessage(); m.ParseFromString(raw)
    def it():
        for e in m.entity:
            if not e.HasField("trip_update"):
                continue
            tid = e.trip_update.trip.trip_id
            for s in e.trip_update.stop_time_update:
                yield (tid, s.stop_id,
                       s.arrival.time if s.HasField("arrival") else 0,
                       s.departure.time if s.HasField("departure") else 0)
    return _rows_from_stus(it())


def times_from_window(path: Path) -> list[dict]:
    rec = json.loads(path.read_text())
    def it():
        for tu in rec["trip_updates"]:
            for s in tu["stops"]:
                yield (tu["trip_id"], s["stop_id"], s.get("arr_time"), s.get("dep_time"))
    return _rows_from_stus(it())


# scheduled-feasible (schedule seconds) AND live-broken (absolute predicted times)
CASCADE = """
MATCH (ta:Trip)-[saA:STOPS_AT]->(s:Stop)
WHERE ta.active AND saA.arr IS NOT NULL AND saA.rt_arr IS NOT NULL
MATCH (s)-[x:TRANSFER]->(s2:Stop)<-[saB:STOPS_AT]-(tb:Trip)
WHERE tb.active AND tb <> ta AND tb.route_id <> ta.route_id
  AND saB.dep IS NOT NULL AND saB.rt_dep IS NOT NULL
  AND saB.dep >= saA.arr + x.min_time          // scheduled-feasible
  AND saB.dep - saA.arr <= $maxc               // a real connection (within window)
  AND saB.rt_dep < saA.rt_arr + x.min_time     // live-broken: connector leaves before you can walk over
RETURN ta.route_id AS feeder, s.name AS at_stop, s2.name AS to_stop, tb.route_id AS connect,
       (saA.rt_arr + x.min_time - saB.rt_dep) AS short_by_s,
       (saB.dep - saA.arr - x.min_time) AS sched_slack_s
ORDER BY short_by_s DESC LIMIT 25
"""


def overlay(conn, rows: list[dict]):
    conn.execute("MATCH ()-[e:STOPS_AT]->() WHERE e.rt_arr IS NOT NULL SET e.rt_arr=null, e.rt_dep=null")
    conn.execute("MATCH (t:Trip) WHERE t.active SET t.active=null")
    tids = list({r["trip_id"] for r in rows})
    for i in range(0, len(tids), 4000):
        conn.execute("UNWIND $t AS tid MATCH (t:Trip {id:tid}) SET t.active=true", {"t": tids[i:i+4000]})
    for i in range(0, len(rows), 4000):
        conn.execute("UNWIND $rows AS r MATCH (t:Trip {id:r.trip_id})-[e:STOPS_AT]->(s:Stop {id:r.stop_id}) "
                     "SET e.rt_arr=r.rt_arr, e.rt_dep=r.rt_dep", {"rows": rows[i:i+4000]})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--window", type=Path, default=None)
    args = ap.parse_args()
    rows = (times_from_window(args.window) if args.window
            else times_from_feed(requests.get(TRIP_URL, timeout=20).content))
    print(f"live stop-updates: {len(rows)}")
    conn = relate.connect(str(RL))
    overlay(conn, rows)
    conn.flush()
    broken = list(conn.execute(CASCADE, {"maxc": MAX_CONNECT_S}))
    print(f"\nnewly-missed connections (scheduled-feasible, now broken): {len(broken)}\n")
    for r in broken[:25]:
        print(f"  {r['feeder']:>8} @ {r['at_stop'][:22]:<22} -> {r['connect']:<8} miss by {r['short_by_s']:>4}s "
              f"(had {r['sched_slack_s']}s scheduled slack)")


if __name__ == "__main__":
    main()
