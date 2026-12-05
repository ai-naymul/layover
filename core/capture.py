"""Capture real MBTA GTFS-Realtime into timestamped JSON windows.

The self-validating benchmark needs hours of held-out live feed: at time T we predict which
transfers break in [T, T+N], and the feed AT T+N is the answer key. So we just need to record
the feed faithfully over time. No API key needed for MBTA's raw .pb feeds.

Run (background):  python core/capture.py --out data/capture --secs 30 --hours 4
Each poll writes data/capture/<unix_ts>.json : {ts, trip_updates:[...], alerts:[...]}.
"""
from __future__ import annotations
import argparse, json, time, os, sys
from pathlib import Path

import requests
from google.transit import gtfs_realtime_pb2

FEEDS = {
    "TripUpdates": "https://cdn.mbta.com/realtime/TripUpdates.pb",
    "Alerts": "https://cdn.mbta.com/realtime/Alerts.pb",
    "VehiclePositions": "https://cdn.mbta.com/realtime/VehiclePositions.pb",
}


def fetch(url: str) -> gtfs_realtime_pb2.FeedMessage | None:
    try:
        r = requests.get(url, timeout=15)
        r.raise_for_status()
        m = gtfs_realtime_pb2.FeedMessage()
        m.ParseFromString(r.content)
        return m
    except Exception as e:  # one bad poll shouldn't kill the capture
        print(f"[warn] {url}: {e}", file=sys.stderr, flush=True)
        return None


def trip_updates(m) -> list[dict]:
    out = []
    for e in m.entity:
        if not e.HasField("trip_update"):
            continue
        tu = e.trip_update
        stus = []
        for s in tu.stop_time_update:
            stus.append({
                "stop_id": s.stop_id, "seq": s.stop_sequence,
                "arr_delay": s.arrival.delay if s.HasField("arrival") else None,
                "arr_time": s.arrival.time if s.HasField("arrival") else None,
                "dep_delay": s.departure.delay if s.HasField("departure") else None,
                "dep_time": s.departure.time if s.HasField("departure") else None,
            })
        out.append({"trip_id": tu.trip.trip_id, "route_id": tu.trip.route_id, "stops": stus})
    return out


def alerts(m) -> list[dict]:
    out = []
    for e in m.entity:
        if not e.HasField("alert"):
            continue
        a = e.alert
        def _txt(t):
            return t.translation[0].text if t and t.translation else ""
        out.append({
            "id": e.id,
            "header": _txt(a.header_text),
            "description": _txt(a.description_text),
            "informed": [{"route_id": s.route_id, "stop_id": s.stop_id,
                          "trip_id": s.trip.trip_id if s.HasField("trip") else ""}
                         for s in a.informed_entity],
        })
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data/capture")
    ap.add_argument("--secs", type=int, default=30)
    ap.add_argument("--hours", type=float, default=4.0)
    args = ap.parse_args()
    outdir = Path(args.out); outdir.mkdir(parents=True, exist_ok=True)
    deadline = time.time() + args.hours * 3600
    n = 0
    while time.time() < deadline:
        ts = int(time.time())
        tu = fetch(FEEDS["TripUpdates"]); al = fetch(FEEDS["Alerts"])
        rec = {"ts": ts,
               "trip_updates": trip_updates(tu) if tu else [],
               "alerts": alerts(al) if al else []}
        (outdir / f"{ts}.json").write_text(json.dumps(rec))
        n += 1
        if n % 10 == 0:
            print(f"[{n}] ts={ts} trips={len(rec['trip_updates'])} alerts={len(rec['alerts'])}", flush=True)
        time.sleep(max(1, args.secs - (time.time() - ts)))
    print(f"done: {n} polls -> {outdir}", flush=True)


if __name__ == "__main__":
    main()
