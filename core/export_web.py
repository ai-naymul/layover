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

    # route polylines: for each route, the longest active trip's ordered stop coords
    lines = {}
    for rid in list(COLORS):
        row = conn.execute(
            "MATCH (t:Trip {route_id:$r})-[e:STOPS_AT]->(s:Stop) WHERE s.lat IS NOT NULL "
            "WITH t, count(e) AS n ORDER BY n DESC LIMIT 1 "
            "MATCH (t)-[e2:STOPS_AT]->(s2:Stop) WHERE s2.lat IS NOT NULL "
            "RETURN collect([e2.seq, s2.lon, s2.lat]) AS pts", {"r": rid}).single()
        if row and row["pts"]:
            pts = sorted(row["pts"], key=lambda p: p[0])
            lines[rid] = {"color": COLORS[rid], "coords": [[p[1], p[2]] for p in pts]}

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

    OUT.parent.mkdir(parents=True, exist_ok=True)
    payload = {"window": args.window.stem, "stops": list(stops.values()), "lines": lines,
               "transfers": transfers, "trips": trips, "alerts": alerts}
    OUT.write_text(json.dumps(payload))
    kb = OUT.stat().st_size // 1024
    print(f"wrote {OUT.relative_to(ROOT)} ({kb} KB): {len(stops)} stops, {len(lines)} lines, "
          f"{len(transfers)} transfers, {len(trips)} stop-events, {len(alerts)} alerts")


if __name__ == "__main__":
    main()
