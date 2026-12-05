"""The live cascade: which connections were scheduled-feasible but BREAK under live delays.

Works in delay-space (no service-date math): a transfer A@S -> B@S' is scheduled-feasible when
sched_dep_B >= sched_arr_A + min_time (slack = sched_dep_B - sched_arr_A - min_time >= 0). Under
live delays it survives iff slack + dep_delay_B - arr_delay_A >= 0. A feeder's delay propagating
along the transfer edge is what breaks it — the multi-hop graph, not a per-stop delay number.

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


def delays_from_feed(raw: bytes) -> list[dict]:
    m = gtfs_realtime_pb2.FeedMessage(); m.ParseFromString(raw)
    out = []
    for e in m.entity:
        if not e.HasField("trip_update"):
            continue
        tid = e.trip_update.trip.trip_id
        for s in e.trip_update.stop_time_update:
            out.append({"trip_id": tid, "stop_id": s.stop_id,
                        "arr_delay": s.arrival.delay if s.HasField("arrival") else 0,
                        "dep_delay": s.departure.delay if s.HasField("departure") else 0})
    return out


def delays_from_window(path: Path) -> list[dict]:
    rec = json.loads(path.read_text())
    out = []
    for tu in rec["trip_updates"]:
        for s in tu["stops"]:
            out.append({"trip_id": tu["trip_id"], "stop_id": s["stop_id"],
                        "arr_delay": s.get("arr_delay") or 0, "dep_delay": s.get("dep_delay") or 0})
    return out


# Real-time cascade, bounded to trips ACTIVE in the live feed (~888) and LATE feeders only.
CASCADE = """
MATCH (ta:Trip)-[saA:STOPS_AT]->(s:Stop)
WHERE ta.active AND saA.arr_delay > 0 AND saA.arr IS NOT NULL
MATCH (s)-[x:TRANSFER]->(s2:Stop)<-[saB:STOPS_AT]-(tb:Trip)
WHERE tb.active AND tb <> ta AND tb.route_id <> ta.route_id AND saB.dep IS NOT NULL
  AND saB.dep >= saA.arr + x.min_time
  AND saB.dep - saA.arr <= $maxc
WITH ta, tb, s, s2,
     (saB.dep - saA.arr - x.min_time) AS slack,
     saA.arr_delay AS dA, coalesce(saB.dep_delay, 0) AS dB
WITH ta, tb, s, s2, slack, dA, dB, (slack + dB - dA) AS live_slack
WHERE live_slack < 0
RETURN ta.route_id AS feeder, s.name AS at_stop, s2.name AS to_stop, tb.route_id AS connect,
       -live_slack AS short_by_s, dA AS feeder_delay_s, slack AS sched_slack_s
ORDER BY short_by_s DESC LIMIT 25
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--window", type=Path, default=None)
    args = ap.parse_args()
    delays = (delays_from_window(args.window) if args.window
              else delays_from_feed(requests.get(TRIP_URL, timeout=20).content))
    print(f"live stop-updates: {len(delays)}")

    conn = relate.connect(str(RL))
    # clear the previous overlay (scoped: only edges/trips we marked last time)
    conn.execute("MATCH ()-[e:STOPS_AT]->() WHERE e.arr_delay IS NOT NULL SET e.arr_delay=null, e.dep_delay=null")
    conn.execute("MATCH (t:Trip) WHERE t.active SET t.active=null")
    # mark the trips present in this feed as active (bounds the cascade join)
    tids = list({d["trip_id"] for d in delays})
    for i in range(0, len(tids), 4000):
        conn.execute("UNWIND $t AS tid MATCH (t:Trip {id:tid}) SET t.active=true", {"t": tids[i:i+4000]})
    for i in range(0, len(delays), 4000):
        conn.execute(
            "UNWIND $rows AS r MATCH (t:Trip {id:r.trip_id})-[e:STOPS_AT]->(s:Stop {id:r.stop_id}) "
            "SET e.arr_delay=r.arr_delay, e.dep_delay=r.dep_delay", {"rows": delays[i:i+4000]})
    conn.flush()

    broken = list(conn.execute(CASCADE, {"maxc": MAX_CONNECT_S}))
    print(f"\nnewly-broken connections (scheduled-feasible, now missed): {len(broken)}\n")
    for r in broken[:25]:
        print(f"  {r['feeder']:>8} @ {r['at_stop'][:22]:<22} -> {r['connect']:<8} short by {r['short_by_s']:>4}s "
              f"(feeder late {r['feeder_delay_s']}s, had {r['sched_slack_s']}s slack)")


if __name__ == "__main__":
    main()
