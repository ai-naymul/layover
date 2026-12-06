"""Export a self-contained demo payload for the in-browser map: geometry + one real rush window
+ alerts. The browser builds its own Relate WASM store from this (UNWIND) and runs the cascade +
hybrid live — nothing precomputed, no server.

Run: .venv/bin/python core/export_web.py [--window data/capture/<ts>.json]
Writes web/public/demo.json.
"""
from __future__ import annotations
import argparse, glob, json, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import relate
from core.query import times_from_window

ROOT = Path(__file__).resolve().parent.parent
RL = ROOT / "data" / "transit.rl"
OUT = ROOT / "web" / "public" / "demo.json"

COLORS = {"Red": "#DA291C", "Mattapan": "#DA291C", "Orange": "#ED8B00", "Blue": "#003DA5",
          "Green-B": "#00843D", "Green-C": "#00843D", "Green-D": "#00843D", "Green-E": "#00843D"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--window", type=Path, default=None)
    args = ap.parse_args()
    if args.window is None:
        # pick a window well into the capture (rush / lots of delays)
        files = sorted(glob.glob(str(ROOT / "data" / "capture" / "*.json")), key=lambda f: int(Path(f).stem))
        args.window = Path(files[int(len(files) * 0.55)])
    print("window:", args.window.name)
    rt = {(r["trip_id"], r["stop_id"]): (r["rt_arr"], r["rt_dep"]) for r in times_from_window(args.window)}
    active = {t for (t, _s) in rt}

    conn = relate.connect(str(RL), read_only=True)
    stops = {r["id"]: {"id": r["id"], "name": r["name"], "lat": r["lat"], "lon": r["lon"]}
             for r in conn.execute("MATCH (s:Stop) WHERE s.lat IS NOT NULL RETURN s.id AS id, s.name AS name, s.lat AS lat, s.lon AS lon")}
    transfers = [{"a": r["a"], "b": r["b"], "min_time": r["mt"]}
                 for r in conn.execute("MATCH (a:Stop)-[x:TRANSFER]->(b:Stop) RETURN a.id AS a, b.id AS b, x.min_time AS mt")]

    # one dot per station: platforms that share a name collapse to their mean position (schematic map)
    by_name = {}
    for s in stops.values():
        by_name.setdefault(s["name"], []).append(s)
    station_pos = {n: [round(sum(p["lon"] for p in ps) / len(ps), 6), round(sum(p["lat"] for p in ps) / len(ps), 6)]
                   for n, ps in by_name.items()}

    # full line topology, branches included: union the consecutive-station edges of many trips per route,
    # then chain them into polylines that pass exactly through the station dots
    lines, station_routes = {}, {}
    for rid in COLORS:
        seqs = {}
        for r in conn.execute(
                "MATCH (t:Trip {route_id:$r}) WITH t LIMIT 8000 "
                "MATCH (t)-[e:STOPS_AT]->(s:Stop) WHERE s.lat IS NOT NULL "
                "RETURN t.id AS tid, e.seq AS seq, s.name AS name, s.id AS sid", {"r": rid}):
            seqs.setdefault(r["tid"], []).append((r["seq"], r["name"]))
            stops[r["sid"]].setdefault("routes", set()).add(rid)   # which lines serve each platform
        edges = set()
        for evs in seqs.values():
            names = [n for _, n in sorted(evs)]
            edges |= {tuple(sorted((a, b))) for a, b in zip(names, names[1:]) if a != b}
        adj = {}
        for a, b in edges:
            adj.setdefault(a, set()).add(b)
            adj.setdefault(b, set()).add(a)
        used, paths = set(), []

        def walk(start, nxt):
            path, prev, cur = [start, nxt], start, nxt
            used.add(frozenset((start, nxt)))
            while len(adj[cur]) == 2:
                (n,) = [x for x in adj[cur] if x != prev]
                if frozenset((cur, n)) in used:
                    break
                used.add(frozenset((cur, n)))
                path.append(n)
                prev, cur = cur, n
            return path

        for s in [n for n in adj if len(adj[n]) != 2] + list(adj):
            for n in sorted(adj[s]):
                if frozenset((s, n)) not in used:
                    paths.append(walk(s, n))
        if paths:
            lines[rid] = {"color": COLORS[rid], "paths": [[station_pos[n] for n in p] for p in paths]}
            for n in adj:
                station_routes.setdefault(n, set()).add(rid)
        print(f"  {rid}: {len(adj)} stations, {len(edges)} edges -> {len(paths)} polylines")

    stations = [{"name": n, "lon": station_pos[n][0], "lat": station_pos[n][1],
                 "routes": sorted(station_routes.get(n, []))} for n in station_pos]
    for s in stops.values():
        s["routes"] = sorted(s.get("routes", []))

    # active trips' stop-events with sched (graph) + rt (window) — what the browser runs the cascade on
    trips = []
    for r in conn.execute(
        "MATCH (t:Trip)-[e:STOPS_AT]->(s:Stop) WHERE t.id IN $ids "
        "RETURN t.id AS tid, t.route_id AS rid, s.id AS sid, e.seq AS seq, e.arr AS sa, e.dep AS sd",
        {"ids": list(active)}):
        k = (r["tid"], r["sid"])
        ra, rd = rt.get(k, (None, None))
        trips.append({"trip": r["tid"], "route": r["rid"], "stop": r["sid"], "seq": r["seq"],
                      "sa": r["sa"], "sd": r["sd"], "ra": ra, "rd": rd})

    arows = list(conn.execute(
        "MATCH (a:Alert) "
        "OPTIONAL MATCH (a)-[:AFFECTS]->(s:Stop) WITH a, collect(DISTINCT s.id) AS stops "
        "OPTIONAL MATCH (a)-[:AFFECTS]->(x:Route) "
        "RETURN a.id AS id, a.header AS header, stops, collect(DISTINCT x.id) AS routes"))
    from fastembed import TextEmbedding
    embs = list(TextEmbedding("BAAI/bge-small-en-v1.5").embed([r["header"] for r in arows]))
    alerts = [{"id": r["id"], "header": r["header"], "emb": e.tolist(),
               "stops": r["stops"], "routes": r["routes"]} for r, e in zip(arows, embs)]

    # preset hybrid-search chips with precomputed query embeddings (so the browser needs no model)
    # chosen by what they retrieve (both line shutdowns; a staircase match on different words; access)
    CHIPS = ["which lines have no trains today", "stairs closed for construction",
             "elevator or escalator out of service"]
    cvecs = list(TextEmbedding("BAAI/bge-small-en-v1.5").embed(CHIPS))
    chips = [{"label": c, "emb": v.tolist()} for c, v in zip(CHIPS, cvecs)]

    OUT.parent.mkdir(parents=True, exist_ok=True)
    payload = {"window": args.window.stem, "stops": list(stops.values()), "stations": stations, "lines": lines,
               "transfers": transfers, "trips": trips, "alerts": alerts, "chips": chips}
    OUT.write_text(json.dumps(payload))
    kb = OUT.stat().st_size // 1024
    print(f"wrote {OUT.relative_to(ROOT)} ({kb} KB): {len(stops)} stops, {len(lines)} lines, "
          f"{len(transfers)} transfers, {len(trips)} stop-events, {len(alerts)} alerts")


if __name__ == "__main__":
    main()
