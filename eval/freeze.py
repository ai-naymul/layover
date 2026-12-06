"""Freeze the benchmark: turn ~9 hours of raw MBTA GTFS-Realtime captures (3.9 GB, kept local) into
one small labeled file that anyone can score with `make reproduce`, no API key and no capture needed.

What gets frozen, all restricted to subway / light-rail trips at stops that have a TRANSFER:
  - prediction windows: one feed snapshot every 10 minutes across the capture, each holding the
    live predicted arrival/departure for every (trip, transfer stop) in that snapshot
  - truth: for every (trip, stop) that appears, its LAST observed time across the whole capture
    (predictions converge on the actual as the train approaches, and the last one is taken before
    the trip drops out of the feed, so this is unbiased for connections that hold and that break)
  - the timetable for those (trip, stop) pairs, the TRANSFER edges with walk times, stop positions
  - a frozen split: dev = first half of the capture, test = second half, with a 20-minute gap so no
    connection can be scored in both. Nothing is fit to data; the split exists so that the settings
    (horizon range, max connection gap) were chosen without looking at the test half.

Run once, from the raw capture:  .venv/bin/python eval/freeze.py
Writes data/bench/frozen.json.gz
"""
from __future__ import annotations
import glob, gzip, json, time
from datetime import datetime, timezone
from pathlib import Path

import relate

ROOT = Path(__file__).resolve().parent.parent
RL = ROOT / "data" / "transit.rl"
OUT = ROOT / "data" / "bench" / "frozen.json.gz"
EVERY = 600           # one prediction window per 10 minutes of capture
TAIL = 50 * 60        # keep 50 minutes after the last window so long-horizon truth exists
EMBARGO = 20 * 60     # gap between dev and test windows


def main():
    t0 = time.time()
    files = sorted((int(Path(f).stem), f) for f in glob.glob(str(ROOT / "data" / "capture" / "*.json"))
                   if Path(f).stem.isdigit())
    first, last = files[0][0], files[-1][0]

    # choose prediction windows: the capture file nearest each 10-minute mark
    stamps = [ts for ts, _ in files]
    wanted, mark = [], first
    while mark <= last - TAIL:
        wanted.append(min(stamps, key=lambda s: abs(s - mark)))
        mark += EVERY
    wanted = sorted(set(wanted))
    split_at = first + (last - TAIL - first) // 2
    split = {ts: ("dev" if ts + EMBARGO <= split_at else "test" if ts >= split_at else "gap") for ts in wanted}
    wanted = [ts for ts in wanted if split[ts] != "gap"]

    conn = relate.connect(str(RL), read_only=True)
    route = {r["id"]: r["route"] for r in conn.execute("MATCH (t:Trip) RETURN t.id AS id, t.route_id AS route")}
    transfers = [[r["a"], r["b"], r["mt"]] for r in conn.execute(
        "MATCH (a:Stop)-[x:TRANSFER]->(b:Stop) RETURN a.id AS a, b.id AS b, x.min_time AS mt")]
    tstops = {a for a, _, _ in transfers} | {b for _, b, _ in transfers}
    stops = {r["id"]: [r["name"], r["lat"], r["lon"]] for r in conn.execute(
        "MATCH (s:Stop) WHERE s.id IN $ids RETURN s.id AS id, s.name AS name, s.lat AS lat, s.lon AS lon",
        {"ids": sorted(tstops)})}

    # one pass over the raw capture: windows we predict from, and every key's last observed times
    windows, final = {}, {}
    want = set(wanted)
    for ts, f in files:
        rec = json.loads(Path(f).read_text())
        live = {}
        for tu in rec["trip_updates"]:
            if tu["trip_id"] not in route:
                continue                                    # bus / commuter rail: not in the graph
            for s in tu["stops"]:
                if s["stop_id"] not in tstops:
                    continue
                k = f'{tu["trip_id"]}|{s["stop_id"]}'
                a, d = s.get("arr_time"), s.get("dep_time")
                if ts in want and (a is not None or d is not None):
                    live[k] = [a, d]
                pa, pd = final.get(k, (None, None))
                final[k] = [a if a is not None else pa, d if d is not None else pd]
        if ts in want:
            windows[ts] = live

    keys = set().union(*[set(w) for w in windows.values()])
    trips = sorted({k.split("|")[0] for k in keys})
    sched = {}
    for i in range(0, len(trips), 2000):
        for r in conn.execute(
                "MATCH (t:Trip)-[e:STOPS_AT]->(s:Stop) WHERE t.id IN $ids AND s.id IN $stops "
                "RETURN t.id AS t, s.id AS s, e.arr AS a, e.dep AS d", {"ids": trips[i:i + 2000], "stops": sorted(tstops)}):
            sched[f'{r["t"]}|{r["s"]}'] = [r["a"], r["d"]]

    payload = {
        "meta": {
            "source": "MBTA GTFS-Realtime TripUpdates, captured every ~30 s (https://cdn.mbta.com/realtime/TripUpdates.pb)",
            "timetable": "MBTA GTFS static (https://cdn.mbta.com/MBTA_GTFS.zip), subway and light rail only",
            "capture_start": first, "capture_end": last, "capture_files": len(files),
            "every_s": EVERY, "embargo_s": EMBARGO, "split_at": split_at,
            "frozen_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        },
        "stops": stops,
        "transfers": transfers,
        "routes": {t: route[t] for t in trips},
        "sched": sched,
        "final": {k: final[k] for k in sorted(keys)},
        "windows": [{"ts": ts, "split": split[ts], "live": windows[ts]} for ts in wanted],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(OUT, "wt", compresslevel=9) as fh:
        json.dump(payload, fh, separators=(",", ":"))
    n_dev = sum(1 for ts in wanted if split[ts] == "dev")
    print(f"froze {len(wanted)} windows ({n_dev} dev, {len(wanted) - n_dev} test) from {len(files)} captures, "
          f"{len(trips)} trips, {len(keys)} live keys, {len(transfers)} transfers "
          f"-> {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KB) in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
