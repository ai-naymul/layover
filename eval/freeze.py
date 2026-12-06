"""Freeze a benchmark day: turn a raw MBTA GTFS-Realtime capture (kept local, hundreds of MB to GB) into one
small labeled file that anyone can score with `make reproduce`, with no API key and no capture.

Scope: subway, light rail and commuter rail trips whose realtime trip id is in the static timetable, at stops
that have a possible TRANSFER (transfers.txt types 0-2). Trips the timetable does not know (the feed marks
Green Line trips ADDED with ids like ADDED-1585137583) are counted in the metadata, not scored.

What gets frozen:
  windows   one snapshot every 10 minutes: each (trip, transfer stop)'s live predicted arrival and departure.
            Cancelled trips are dropped; a skipped stop has no time, so no route through it can be used.
  final     each (trip, stop)'s LAST predicted time anywhere in the capture (the feed's final word).
  obs       observed arrival and departure from vehicle positions (new captures only), independent of the
            predictions: the first timestamp the train reports STOPPED_AT the stop, and the first after that
            at which it reports a different stop.
  sched     the timetable times; svc gives each trip's service-day midnight, from its start date.
  split     'halves': dev = first half, test = second half, 20-minute gap. 'test': every window is test (a
            day scored once under rules committed before it was captured; see eval/PREREGISTRATION.md).

  python eval/freeze.py --capture data/capture --out data/bench/saturday-2026-12-05.json.gz --split halves
  python eval/freeze.py --capture data/capture/weekday --out data/bench/weekday.json.gz --split test
"""
from __future__ import annotations
import argparse, gzip, json, sys, time, zipfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from core import feed, gtfs

BOSTON = ZoneInfo("America/New_York")
EVERY, TAIL, EMBARGO = 600, 50 * 60, 20 * 60


def day_midnight(yyyymmdd: str) -> int:
    d = datetime.strptime(yyyymmdd, "%Y%m%d").replace(tzinfo=BOSTON)
    return int(d.timestamp())


def ts_midnight(ts: int) -> int:
    return int(datetime.fromtimestamp(ts, BOSTON).replace(hour=0, minute=0, second=0, microsecond=0).timestamp())


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--capture", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--static", help="timetable zip (default: <capture>/static/MBTA_GTFS.zip, else data/MBTA_GTFS.zip)")
    ap.add_argument("--split", choices=["halves", "test"], required=True)
    args = ap.parse_args()
    t0, cap = time.time(), Path(args.capture)
    static = Path(args.static) if args.static else next(
        (p for p in (cap / "static" / "MBTA_GTFS.zip", ROOT / "data" / "MBTA_GTFS.zip") if p.exists()), None)
    files = feed.trip_files(cap)
    if not files or static is None:
        sys.exit(f"nothing to freeze: {len(files)} trip snapshots in {cap}, timetable {static}")

    zf = zipfile.ZipFile(static)
    routes = gtfs.routes(zf)
    trips = gtfs.trips(zf, routes)
    all_stops = gtfs.stops(zf)
    rail = {s for s, v in all_stops.items() if v["vehicle_type"] in gtfs.MODES}
    transfers = gtfs.transfers(zf, rail)
    tstops = {a for a, _, _ in transfers} | {b for _, b, _ in transfers}

    first, last = files[0][0], files[-1][0]
    stamps = [ts for ts, _ in files]
    wanted, mark = set(), first
    while mark <= last - TAIL:
        wanted.add(min(stamps, key=lambda s: abs(s - mark)))
        mark += EVERY
    wanted = sorted(wanted)
    split_at = first + (last - TAIL - first) // 2
    split = {ts: "test" if args.split == "test" else
             "dev" if ts + EMBARGO <= split_at else "test" if ts >= split_at else "gap" for ts in wanted}
    wanted = [ts for ts in wanted if split[ts] != "gap"]
    want = set(wanted)

    windows, final, seen, unmatched, start_date = {}, {}, Counter(), Counter(), {}
    for ts, path in files:
        snap = feed.trip_snapshot(path)
        live = {}
        for tid, t in snap.items():
            if tid not in trips:
                if ts in want and t["route"] in routes:      # a rail trip the timetable does not know (buses are out of scope)
                    unmatched[f'{t["route"]} {t["rel"]}'] += 1
                continue
            if t.get("start_date"):
                start_date[tid] = t["start_date"]
            for sid, (a, d) in t["stops"].items():
                if sid not in tstops:
                    continue
                k = f"{tid}|{sid}"
                if ts in want:
                    live[k] = [a, d]
                pa, pd = final.get(k, (None, None))
                final[k] = [a if a is not None else pa, d if d is not None else pd]
        if ts in want:
            windows[ts] = live
            seen.update(trips[tid]["route"] for tid in {k.split("|")[0] for k in live})

    keys = set().union(*[set(w) for w in windows.values()])
    if not keys:
        sys.exit("refusing to write: no scorable (trip, transfer stop) predictions in any window")
    used = sorted({k.split("|")[0] for k in keys})
    sched = {f"{tid}|{sid}": [a, d] for tid, evs in gtfs.stop_times(zf, used, tstops).items() for _, sid, a, d in evs}
    obs = {f"{t}|{s}": v for (t, s), v in feed.vehicle_observations(cap, {tuple(k.split("|")) for k in keys}).items()}
    svc = {tid: day_midnight(start_date[tid]) if tid in start_date else ts_midnight(first) for tid in used}
    info = gtfs.feed_info(zf)

    payload = {
        "meta": {
            "source": "MBTA GTFS-Realtime (https://cdn.mbta.com/realtime/), captured by core/capture.py",
            "capture": cap.name, "capture_format": "raw protobuf" if feed.is_raw(cap) else "json (5 Dec capture)",
            "capture_start": first, "capture_end": last, "capture_snapshots": len(files),
            "timetable": {"file": static.name, "sha256": gtfs.sha256(static), "version": info.get("feed_version", "")},
            "every_s": EVERY, "embargo_s": EMBARGO, "split": args.split, "split_at": split_at,
            "routes_scored": dict(sorted(seen.items())), "unmatched_trip_snapshots": dict(unmatched.most_common()),
            "observed_keys": len(obs), "frozen_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        },
        "stops": {s: [all_stops[s]["name"], all_stops[s]["lat"], all_stops[s]["lon"]] for s in sorted(tstops)},
        "transfers": [list(x) for x in transfers],
        "routes": {t: trips[t]["route"] for t in used},
        "modes": {r: v["mode"] for r, v in routes.items()},
        "svc": svc,
        "sched": sched,
        "final": {k: final[k] for k in sorted(keys)},
        "obs": obs,
        "windows": [{"ts": ts, "split": split[ts], "live": windows[ts]} for ts in wanted],
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(out, "wt", compresslevel=9) as fh:
        json.dump(payload, fh, separators=(",", ":"))
    n_dev = sum(1 for ts in wanted if split[ts] == "dev")
    print(f"froze {len(wanted)} windows ({n_dev} dev, {len(wanted) - n_dev} test) from {len(files)} snapshots: "
          f"{len(used)} trips, {len(keys)} live keys, {len(obs)} observed, {len(transfers)} possible transfers; "
          f"scored routes {dict(seen.most_common(6))}; unmatched {sum(unmatched.values())} trip-snapshots "
          f"-> {out} ({out.stat().st_size // 1024} KB) in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
