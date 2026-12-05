"""Build the static transfer graph (data/transit.rl) from MBTA GTFS.

Scoped to rapid transit (route_type 0 = light rail / Green, 1 = subway / Red·Orange·Blue) so the
graph is focused on real transfer hubs (Park St, Downtown Crossing, Government Center…).

Graph:
  (:Stop {id,name,lat,lon,parent})
  (:Route {id,short,long,type})
  (:Trip {id,route_id,service_id})
  (:Trip)-[:STOPS_AT {seq,arr,dep}]->(:Stop)     arr/dep = seconds since midnight (schedule)
  (:Stop)-[:TRANSFER {min_time}]->(:Stop)        from transfers.txt (+ same-parent-station links)

Run: .venv/bin/python core/ingest_static.py   ->  data/transit.rl
"""
from __future__ import annotations
import csv, io, os, zipfile
from pathlib import Path

import requests
import relate

GTFS_URL = "https://cdn.mbta.com/MBTA_GTFS.zip"
DATA = Path(__file__).resolve().parent.parent / "data"
ZIP = DATA / "MBTA_GTFS.zip"
RL = DATA / "transit.rl"
RAPID_TYPES = {"0", "1"}       # light rail + heavy rail (the subway)
BATCH = 4000


def secs(hms: str) -> int | None:
    if not hms:
        return None
    h, m, s = hms.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def rows(zf: zipfile.ZipFile, name: str):
    with zf.open(name) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, "utf-8-sig"))


def load(conn, cypher: str, items: list[dict]):
    for i in range(0, len(items), BATCH):
        conn.execute(cypher, {"rows": items[i:i + BATCH]})


def main():
    DATA.mkdir(exist_ok=True)
    if not ZIP.exists():
        print("downloading MBTA_GTFS.zip …")
        ZIP.write_bytes(requests.get(GTFS_URL, timeout=60).content)
    zf = zipfile.ZipFile(ZIP)

    # routes -> keep rapid transit
    routes = [r for r in rows(zf, "routes.txt") if r["route_type"] in RAPID_TYPES]
    keep_routes = {r["route_id"] for r in routes}
    # trips on those routes
    trips = [t for t in rows(zf, "trips.txt") if t["route_id"] in keep_routes]
    keep_trips = {t["trip_id"] for t in trips}
    # stop_times for kept trips only (the big file; filtered)
    sts, used_stops = [], set()
    for st in rows(zf, "stop_times.txt"):
        if st["trip_id"] in keep_trips:
            used_stops.add(st["stop_id"])
            sts.append({"trip_id": st["trip_id"], "stop_id": st["stop_id"],
                        "seq": int(st["stop_sequence"]),
                        "arr": secs(st.get("arrival_time", "")),
                        "dep": secs(st.get("departure_time", ""))})
    # stops: used + their parent stations
    all_stops = {s["stop_id"]: s for s in rows(zf, "stops.txt")}
    parents = {all_stops[s]["parent_station"] for s in used_stops if all_stops.get(s, {}).get("parent_station")}
    keep_stops = used_stops | {p for p in parents if p}
    stops = [{"id": s["stop_id"], "name": s.get("stop_name", ""),
              "lat": float(s["stop_lat"]) if s.get("stop_lat") else None,
              "lon": float(s["stop_lon"]) if s.get("stop_lon") else None,
              "parent": s.get("parent_station", "")}
             for sid, s in all_stops.items() if sid in keep_stops]
    # transfers among kept stops
    xfers = []
    try:
        for x in rows(zf, "transfers.txt"):
            a, b = x.get("from_stop_id"), x.get("to_stop_id")
            if a in keep_stops and b in keep_stops and a != b:
                mt = x.get("min_transfer_time") or "0"
                xfers.append({"a": a, "b": b, "min_time": int(mt) if mt.isdigit() else 0})
    except KeyError:
        pass

    print(f"routes={len(routes)} trips={len(trips)} stop_times={len(sts)} stops={len(stops)} transfers={len(xfers)}")

    if RL.exists():
        RL.unlink()
    conn = relate.connect(str(RL))
    conn.execute("CREATE INDEX IF NOT EXISTS FOR (s:Stop) ON (s.id)")
    conn.execute("CREATE INDEX IF NOT EXISTS FOR (t:Trip) ON (t.id)")

    load(conn, "UNWIND $rows AS r MERGE (s:Stop {id:r.id}) "
               "SET s.name=r.name, s.lat=r.lat, s.lon=r.lon, s.parent=r.parent", stops)
    load(conn, "UNWIND $rows AS r MERGE (x:Route {id:r.route_id}) "
               "SET x.short=r.route_short_name, x.long=r.route_long_name, x.type=r.route_type", routes)
    load(conn, "UNWIND $rows AS r MERGE (t:Trip {id:r.trip_id}) "
               "SET t.route_id=r.route_id, t.service_id=r.service_id", trips)
    load(conn, "UNWIND $rows AS r MATCH (t:Trip {id:r.trip_id}), (s:Stop {id:r.stop_id}) "
               "MERGE (t)-[e:STOPS_AT {seq:r.seq}]->(s) SET e.arr=r.arr, e.dep=r.dep", sts)
    load(conn, "UNWIND $rows AS r MATCH (a:Stop {id:r.a}), (b:Stop {id:r.b}) "
               "MERGE (a)-[e:TRANSFER]->(b) SET e.min_time=r.min_time", xfers)
    conn.flush()

    for lbl, q in [("Stop", "MATCH (s:Stop) RETURN count(s) AS n"),
                   ("Trip", "MATCH (t:Trip) RETURN count(t) AS n"),
                   ("STOPS_AT", "MATCH ()-[e:STOPS_AT]->() RETURN count(e) AS n"),
                   ("TRANSFER", "MATCH ()-[e:TRANSFER]->() RETURN count(e) AS n")]:
        print(f"  {lbl}: {conn.execute(q).single()['n']}")
    print(f"built {RL}")


if __name__ == "__main__":
    main()
