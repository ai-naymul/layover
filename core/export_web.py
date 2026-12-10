"""Export the browser payload (web/public/demo.json) from a captured MBTA feed and its timetable.

The browser builds its own Relate graph from this file and runs every query itself; nothing in it is a query
result. It holds, for one hour of one recorded day:
  lines, stations, stops, possible transfers       the network (subway, light rail, commuter rail)
  trips                                            active trains and later timetable-only next chances
  snapshots                                        the feed's predictions every 10 minutes across the hour,
                                                   applied to the graph as the replay clock passes them
  truth                                            what each stop event finally did: the feed's last predicted
                                                   time, and the time observed from vehicle positions (new captures)
  alerts                                           current or upcoming alerts from the start snapshot,
                                                   with 384-d embeddings (fastembed BAAI/bge-small-en-v1.5)
  chips                                            preset questions with their embeddings

Green Line trips whose realtime ids are not in the timetable are drawn from their live times and marked
`added`; the missed-connection rule cannot use them because they have no timetable.

  .venv/bin/python core/export_web.py --capture data/capture --at 1796504158
"""
from __future__ import annotations
import argparse, json, sys, zipfile
from bisect import bisect_left
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from core import gtfs

OUT = ROOT / "web" / "public" / "demo.json"
STEP, HOUR = 600, 3600
BOSTON = ZoneInfo("America/New_York")
NEXT_CHANCE_HOURS = 3
CHIPS = [
    "which lines have no trains today",
    "trains replaced by shuttle buses",
    "no step-free route to the platform",
    "elevator out of service at a transfer station",
    "stairs closed for construction",
    "delays because of a disabled train",
    "where can I park my bike",
    "ferry schedule changes",
]


def replay_picks(stamps, requested, duration=HOUR):
    """Start at the first snapshot at or after --at, then sample across that hour."""
    i = bisect_left(stamps, requested)
    if i == len(stamps):
        raise ValueError("no trip-updates snapshot at or after --at")
    at = stamps[i]
    if stamps[-1] < at + duration:
        raise ValueError("capture does not yet contain a full hour after the selected snapshot")
    return sorted({min(stamps, key=lambda s: abs(s - (at + k * STEP))) for k in range(duration // STEP + 1)})


def services_on(zf, date):
    """GTFS calendar with date exceptions, including feeds with only calendar_dates."""
    day = date.strftime("%Y%m%d")
    weekday = date.strftime("%A").lower()
    services = set()
    if "calendar.txt" in zf.namelist():
        services = {r["service_id"] for r in gtfs.rows(zf, "calendar.txt")
                    if r["start_date"] <= day <= r["end_date"] and r[weekday] == "1"}
    if "calendar_dates.txt" in zf.namelist():
        for r in gtfs.rows(zf, "calendar_dates.txt"):
            if r["date"] == day:
                if r["exception_type"] == "1":
                    services.add(r["service_id"])
                elif r["exception_type"] == "2":
                    services.discard(r["service_id"])
    return services


def alert_period(periods, at):
    # Keep one actual period: one containing replay time, otherwise the next one.
    # Never bridge the inactive gaps between separate periods. No periods means unbounded.
    if not periods:
        return 0, 2 ** 53 - 1
    current = [(s, e) for s, e in periods if (s is None or s <= at) and (e is None or at <= e)]
    future = [(s, e) for s, e in periods if s is not None and s > at]
    choices = current or future
    if not choices:
        return None
    s, e = min(choices, key=lambda p: p[0] or 0)
    return s if s is not None else 0, e if e is not None else 2 ** 53 - 1


def main():
    from core import feed  # raw-capture dependencies are only needed when exporting
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--capture", required=True)
    ap.add_argument("--at", type=int, required=True, help="unix time; use the nearest snapshot at or after this time")
    ap.add_argument("--duration", type=int, default=HOUR, help="recorded window in seconds, sampled every 600 seconds")
    ap.add_argument("--static", help="timetable zip (default: <capture>/static/MBTA_GTFS.zip, else data/MBTA_GTFS.zip)")
    ap.add_argument("--picked", default="", help="one sentence on how this hour was picked (saved in meta)")
    ap.add_argument("--out", default=str(OUT))
    ap.add_argument("--no-embeddings", action="store_true",
                    help="development dry run only: omit vectors (full-text alert search still works)")
    args = ap.parse_args()
    cap = Path(args.capture)
    static = Path(args.static) if args.static else next(
        p for p in (cap / "static" / "MBTA_GTFS.zip", ROOT / "data" / "MBTA_GTFS.zip") if p.exists())
    files = feed.trip_files(cap)
    stamps = [ts for ts, _ in files]
    try:
        picks = replay_picks(stamps, args.at, args.duration)
    except ValueError as err:
        ap.error(str(err))
    at = picks[0]
    snaps = {ts: feed.trip_snapshot(dict(files)[ts]) for ts in picks}

    zf = zipfile.ZipFile(static)
    routes = gtfs.routes(zf)
    tt_trips = gtfs.trips(zf, routes)
    all_stops = gtfs.stops(zf)

    active, added = set(), {}
    for snap in snaps.values():
        for tid, t in snap.items():
            if tid in tt_trips:
                active.add(tid)
            elif t["route"] in routes and t["stops"]:
                added[tid] = t                                   # a rail trip the timetable does not know
    route_trips = defaultdict(list)
    for tid, t in tt_trips.items():
        route_trips[t["route"]].append(tid)
    st = gtfs.stop_times(zf, tt_trips)

    def station_of(sid):
        return all_stops[sid]["parent"] or sid

    # Add later scheduled trains at transfer stations already in the replay. Include their full
    # stop order and headsign so missed.cypher can find the same destination on any walking route.
    # Calendar filtering matters: the static feed holds weekday and weekend trips together.
    initial_stops = {s for tid in active for _, s, _, _ in st.get(tid, [])}
    initial_stops |= {s for t in added.values() for s in t["stops"]}
    initial_stations = {station_of(s) for s in initial_stops}
    all_transfers = gtfs.transfers(zf, all_stops)
    transfer_stations = {station_of(s) for a, b, _ in all_transfers for s in (a, b)} & initial_stations
    end, later_until = at + args.duration, at + args.duration + HOUR * NEXT_CHANCE_HOURS
    from eval.freeze import day_midnight, ts_midnight  # shared service-day definition
    date = datetime.fromtimestamp(at, BOSTON).date()
    # Account for GTFS times past 24:00, including trips from the previous service day.
    max_secs = max((d for evs in st.values() for _, _, _, d in evs if d is not None), default=0)
    first_day = date - timedelta(days=max_secs // 86400)
    last_day = datetime.fromtimestamp(later_until, BOSTON).date()
    later = {}
    while first_day <= last_day:
        mid = day_midnight(first_day.strftime("%Y%m%d"))
        services = services_on(zf, first_day)
        for tid, t in tt_trips.items():
            if tid in active or t["service"] not in services:
                continue
            if any(d is not None and end < mid + d <= later_until and station_of(s) in transfer_stations
                   for _, s, _, d in st.get(tid, [])):
                # Trip ids are unique in the graph. In a four-hour horizon the same daily trip
                # normally occurs once; keep the earliest eligible instance if a feed repeats it.
                later.setdefault(tid, mid)
        first_day += timedelta(days=1)
    drawn_routes = {tt_trips[t]["route"] for t in active | later.keys()} | {t["route"] for t in added.values()}

    # line geometry at station level: the union of consecutive-station edges, chained into polylines
    lines = {}
    for r in sorted(drawn_routes):
        edges = set()
        for tid in route_trips[r][:400]:
            names = [station_of(s) for _, s, _, _ in st.get(tid, [])]
            edges |= {tuple(sorted((a, b))) for a, b in zip(names, names[1:]) if a != b}
        adj = defaultdict(set)
        for a, b in edges:
            adj[a].add(b); adj[b].add(a)
        used, paths = set(), []
        for s in [n for n in adj if len(adj[n]) != 2] + list(adj):
            for n in sorted(adj[s]):
                if frozenset((s, n)) in used:
                    continue
                path, prev, cur = [s, n], s, n
                used.add(frozenset((s, n)))
                while len(adj[cur]) == 2:
                    (nx,) = [x for x in adj[cur] if x != prev]
                    if frozenset((cur, nx)) in used:
                        break
                    used.add(frozenset((cur, nx))); path.append(nx); prev, cur = cur, nx
                paths.append(path)
        rt = routes[r]
        lines[r] = {"name": rt["name"] if rt["mode"] != "commuter_rail" else rt["long"].replace(" Line", ""),
                    "color": rt["color"], "mode": rt["mode"],
                    "paths": [[[all_stops[x]["lon"], all_stops[x]["lat"]] for x in p] for p in paths]}

    trips_out, used_stops = [], set()
    for tid in sorted(active | later.keys()):
        t = tt_trips[tid]
        evs = [[s, seq, a, d] for seq, s, a, d in st.get(tid, [])]
        used_stops |= {e[0] for e in evs}
        trips_out.append({"id": tid, "line": t["route"], "direction": t["direction"], "headsign": t["headsign"],
                          "added": False, "timetable_only": tid in later, "events": evs})
    for tid, t in sorted(added.items()):
        evs = sorted(([s, None, None, None] for s in t["stops"]), key=lambda e: t["stops"][e[0]][0] or t["stops"][e[0]][1])
        used_stops |= {e[0] for e in evs}
        trips_out.append({"id": tid, "line": t["route"], "direction": t["direction"], "headsign": "", "added": True,
                          "timetable_only": False, "events": evs})

    # service-day midnight per trip, from its start date in the first snapshot that has it
    svc = dict(later)
    for snap in snaps.values():
        for tid, t in snap.items():
            if t.get("start_date") and tid not in svc:
                svc[tid] = day_midnight(t["start_date"])
    for tr in trips_out:
        tr["mid"] = svc.get(tr["id"], ts_midnight(at))

    snapshots = []
    for ts in picks:
        live = {tid: [[s, a, d] for s, (a, d) in t["stops"].items() if s in used_stops]
                for tid, t in snaps[ts].items() if tid in active or tid in added}
        snapshots.append({"ts": ts, "live": live})

    stations = {}
    for sid in used_stops:
        p = station_of(sid)
        stations.setdefault(p, {"id": p, "name": all_stops[p]["name"], "lon": all_stops[p]["lon"], "lat": all_stops[p]["lat"], "lines": set()})
    stop_lines = defaultdict(set)
    for tr in trips_out:
        for e in tr["events"]:
            stop_lines[e[0]].add(tr["line"])
            stations[station_of(e[0])]["lines"].add(tr["line"])
    stops_out = [{"id": s, "name": all_stops[s]["name"], "lon": all_stops[s]["lon"], "lat": all_stops[s]["lat"],
                  "station": station_of(s), "lines": sorted(stop_lines[s])} for s in sorted(used_stops)]
    transfers = gtfs.transfers(zf, used_stops)
    tstops = {a for a, _, _ in transfers} | {b for _, b, _ in transfers}

    # what each stop event at a transfer stop finally did: last predicted time, and observed (vehicle positions)
    final = {}
    for ts, path in files:
        if ts < at:
            continue
        for tid, t in feed.trip_snapshot(path).items():
            if tid not in active:
                continue
            for sid, (a, d) in t["stops"].items():
                if sid in tstops:
                    pa, pd = final.get((tid, sid), (None, None))
                    final[(tid, sid)] = (a if a is not None else pa, d if d is not None else pd)
    obs = feed.vehicle_observations(cap, set(final))
    truth = {f"{t}|{s}": [*final[(t, s)], *(obs.get((t, s)) or (None, None))] for (t, s) in sorted(final)}

    alert_ts, raw_alerts = feed.alerts_at(cap, at)
    alerts = []
    for a in raw_alerts:
        period = alert_period(a.get("active", []), at)
        if period is None:
            continue
        a_stops = sorted({i["stop_id"] for i in a["informed"] if i["stop_id"] in used_stops})
        a_lines = sorted({i["route_id"] for i in a["informed"] if i["route_id"] in routes})
        modes = sorted({routes[r]["mode"] for r in a_lines} | {gtfs.MODES[all_stops[s]["vehicle_type"]]
                                                                   for s in a_stops if all_stops[s]["vehicle_type"] in gtfs.MODES})
        if not (a_stops or a_lines):
            continue                                              # bus-only alerts are out of scope
        alerts.append({"id": a["id"], "header": a["header"], "effect": a.get("effect"), "cause": a.get("cause"),
                       "active_from": period[0], "active_to": period[1],
                       "subway": any(m in ("subway", "light_rail") for m in modes), "modes": modes,
                       "stops": a_stops, "lines": a_lines})
    chips = [{"label": c, "emb": None} for c in CHIPS]
    for a in alerts:
        a["emb"] = None
    if not args.no_embeddings:
        from fastembed import TextEmbedding
        model = TextEmbedding("BAAI/bge-small-en-v1.5")
        for a, e in zip(alerts, model.embed([a["header"] for a in alerts])):
            a["emb"] = [round(float(x), 5) for x in e]
        for c, e in zip(chips, model.embed(CHIPS)):
            c["emb"] = [round(float(x), 5) for x in e]

    info = gtfs.feed_info(zf)
    dt = datetime.fromtimestamp(at, BOSTON)
    payload = {
        "meta": {"capture": f"{cap.name}, {dt:%a} {dt.day} {dt:%b %Y}",
                 "export_argv": ["core/export_web.py", *sys.argv[1:]], "export_args": vars(args),
                 "capture_format": "raw protobuf" if feed.is_raw(cap) else "json (5 Dec capture)",
                 "at": at, "snapshots": picks, "alerts_snapshot": alert_ts, "picked": args.picked,
                 "timetable": {"sha256": gtfs.sha256(static), "version": info.get("feed_version", "")},
                 "observed_truth": any(a is not None or d is not None for a, d in obs.values()),
                 "embedding_model": None if args.no_embeddings else "BAAI/bge-small-en-v1.5",
                 "timetable_only_until": later_until},
        "lines": lines,
        "stations": [{**v, "lines": sorted(v["lines"])} for v in sorted(stations.values(), key=lambda v: v["id"])],
        "stops": stops_out,
        "transfers": [{"a": a, "b": b, "min_time": m} for a, b, m in transfers],
        "trips": trips_out,
        "snapshots": snapshots,
        "truth": truth,
        "alerts": alerts,
        "chips": chips,
    }
    out = Path(args.out)
    out.write_text(json.dumps(payload, separators=(",", ":")))
    print(f"wrote {out} ({out.stat().st_size // 1024} KB): {len(lines)} lines, {len(stations)} stations, {len(stops_out)} stops, "
          f"{len(transfers)} transfers, {len(active)} active timetable trips + {len(added)} added + {len(later)} timetable only, "
          f"{len(picks)} snapshots, {len(truth)} truth keys ({len(obs)} observed), {len(alerts)} alerts (snapshot {alert_ts})")


if __name__ == "__main__":
    main()
