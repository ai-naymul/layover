"""Export the browser payload (web/public/demo.json) from a captured MBTA feed and its timetable.

The browser builds its own Relate graph from this file and runs every query itself; nothing in it is a query
result. It holds, for one hour of one recorded day:
  lines, stations, stops, possible transfers       the network (subway, light rail, commuter rail)
  trips                                            every train active in the hour, with its timetable
  snapshots                                        the feed's predictions every 10 minutes across the hour,
                                                   applied to the graph as the replay clock passes them
  truth                                            what each stop event finally did: the feed's last predicted
                                                   time, and the time observed from vehicle positions (new captures)
  alerts                                           the alerts in force at the start, from the same snapshot,
                                                   with 384-d embeddings (fastembed BAAI/bge-small-en-v1.5)
  chips                                            preset questions with their embeddings

Green Line trips whose realtime ids are not in the timetable are drawn from their live times and marked
`added`; the missed-connection rule cannot use them because they have no timetable.

  .venv/bin/python core/export_web.py --capture data/capture --at 1796504158
"""
from __future__ import annotations
import argparse, json, sys, zipfile
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from core import feed, gtfs

OUT = ROOT / "web" / "public" / "demo.json"
STEP, HOUR = 600, 3600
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


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--capture", required=True)
    ap.add_argument("--at", type=int, required=True, help="unix time the replay starts (nearest snapshot is used)")
    ap.add_argument("--static", help="timetable zip (default: <capture>/static/MBTA_GTFS.zip, else data/MBTA_GTFS.zip)")
    ap.add_argument("--picked", default="", help="one sentence on how this hour was picked (shown in the README)")
    ap.add_argument("--out", default=str(OUT))
    args = ap.parse_args()
    cap = Path(args.capture)
    static = Path(args.static) if args.static else next(
        p for p in (cap / "static" / "MBTA_GTFS.zip", ROOT / "data" / "MBTA_GTFS.zip") if p.exists())
    files = feed.trip_files(cap)
    stamps = [ts for ts, _ in files]
    picks = []
    for k in range(HOUR // STEP + 1):
        ts = min(stamps, key=lambda s: abs(s - (args.at + k * STEP)))
        if ts not in picks:
            picks.append(ts)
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
    # timetable for every trip of every route we draw (topology), and for the active trips (the replay)
    drawn_routes = {tt_trips[t]["route"] for t in active} | {t["route"] for t in added.values()}
    topo_trips = {t for r in drawn_routes for t in route_trips[r][:400]} | active
    st = gtfs.stop_times(zf, topo_trips)

    def station_of(sid):
        return all_stops[sid]["parent"] or sid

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
    for tid in sorted(active):
        t = tt_trips[tid]
        evs = [[s, seq, a, d] for seq, s, a, d in st.get(tid, [])]
        used_stops |= {e[0] for e in evs}
        trips_out.append({"id": tid, "line": t["route"], "direction": t["direction"], "headsign": t["headsign"],
                          "added": False, "events": evs})
    for tid, t in sorted(added.items()):
        evs = sorted(([s, None, None, None] for s in t["stops"]), key=lambda e: t["stops"][e[0]][0] or t["stops"][e[0]][1])
        used_stops |= {e[0] for e in evs}
        trips_out.append({"id": tid, "line": t["route"], "direction": t["direction"], "headsign": "", "added": True, "events": evs})

    # service-day midnight per trip, from its start date in the first snapshot that has it
    from eval.freeze import day_midnight, ts_midnight  # noqa: E402  (shared definition)
    svc = {}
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
    rail = {s for s, v in all_stops.items() if v["vehicle_type"] in gtfs.MODES}
    alerts = []
    for a in raw_alerts:
        if not feed.active(a, at) and a.get("active"):
            continue
        a_stops = sorted({i["stop_id"] for i in a["informed"] if i["stop_id"] in used_stops})
        a_lines = sorted({i["route_id"] for i in a["informed"] if i["route_id"] in routes})
        modes = sorted({routes[r]["mode"] for r in a_lines} | {gtfs.MODES[all_stops[s]["vehicle_type"]]
                                                                   for s in a_stops if all_stops[s]["vehicle_type"] in gtfs.MODES})
        if not (a_stops or a_lines):
            continue                                              # bus-only alerts are out of scope
        starts = [s for s, _ in a.get("active", []) if s] or [0]
        ends = [e for _, e in a.get("active", []) if e] or [2 ** 31 - 1]
        alerts.append({"id": a["id"], "header": a["header"], "effect": a.get("effect"), "cause": a.get("cause"),
                       "active_from": min(starts), "active_to": max(ends),
                       "subway": any(m in ("subway", "light_rail") for m in modes), "modes": modes,
                       "stops": a_stops, "lines": a_lines})
    from fastembed import TextEmbedding
    model = TextEmbedding("BAAI/bge-small-en-v1.5")
    for a, e in zip(alerts, model.embed([a["header"] for a in alerts])):
        a["emb"] = [round(float(x), 5) for x in e]
    chips = [{"label": c, "emb": [round(float(x), 5) for x in v]} for c, v in zip(CHIPS, model.embed(CHIPS))]

    info = gtfs.feed_info(zf)
    payload = {
        "meta": {"capture": cap.name, "capture_format": "raw protobuf" if feed.is_raw(cap) else "json (5 Dec capture)",
                 "at": at, "snapshots": picks, "alerts_snapshot": alert_ts, "picked": args.picked,
                 "timetable": {"sha256": gtfs.sha256(static), "version": info.get("feed_version", "")},
                 "observed_truth": bool(obs)},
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
          f"{len(transfers)} transfers, {len(active)} timetable trips + {len(added)} added, {len(picks)} snapshots, "
          f"{len(truth)} truth keys ({len(obs)} observed), {len(alerts)} alerts in force (snapshot {alert_ts})")


if __name__ == "__main__":
    main()
