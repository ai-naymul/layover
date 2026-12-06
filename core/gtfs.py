"""Read the parts of an MBTA GTFS static feed that Layover uses: subway, light rail and commuter rail.

One reader for the benchmark (eval/freeze.py), the stored graph and the browser payload, so the three cannot
drift apart. Transfers follow transfers.txt: only types 0 (recommended), 1 (timed) and 2 (needs a minimum
time) between two different stops; type 3 means the transfer is not possible and is dropped, and
trip-specific rows (in-seat transfers) are dropped too.
"""
from __future__ import annotations
import csv, hashlib, io, zipfile
from pathlib import Path

MODES = {"0": "light_rail", "1": "subway", "2": "commuter_rail"}


def secs(hms: str | None) -> int | None:
    """'25:10:00' -> 90600 (GTFS times can run past midnight)."""
    if not hms:
        return None
    h, m, s = hms.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def rows(zf: zipfile.ZipFile, name: str):
    with zf.open(name) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, "utf-8-sig"))


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def feed_info(zf: zipfile.ZipFile) -> dict:
    try:
        return next(rows(zf, "feed_info.txt"))
    except (KeyError, StopIteration):
        return {}


def routes(zf: zipfile.ZipFile) -> dict:
    return {r["route_id"]: {"name": r.get("route_short_name") or r.get("route_long_name") or r["route_id"],
                            "long": r.get("route_long_name", ""), "color": "#" + (r.get("route_color") or "999999"),
                            "type": r["route_type"], "mode": MODES[r["route_type"]]}
            for r in rows(zf, "routes.txt") if r["route_type"] in MODES}


def trips(zf: zipfile.ZipFile, route_ids) -> dict:
    keep = set(route_ids)
    return {t["trip_id"]: {"route": t["route_id"], "service": t["service_id"],
                           "direction": int(t["direction_id"]) if t.get("direction_id") else None,
                           "headsign": t.get("trip_headsign", "")}
            for t in rows(zf, "trips.txt") if t["route_id"] in keep}


def stop_times(zf: zipfile.ZipFile, trip_ids, only_stops=None) -> dict:
    """trip_id -> [(seq, stop_id, arr_secs, dep_secs)] in stop order (optionally only some stops)."""
    keep, out = set(trip_ids), {}
    for st in rows(zf, "stop_times.txt"):
        if st["trip_id"] in keep and (only_stops is None or st["stop_id"] in only_stops):
            out.setdefault(st["trip_id"], []).append(
                (int(st["stop_sequence"]), st["stop_id"], secs(st.get("arrival_time")), secs(st.get("departure_time"))))
    for v in out.values():
        v.sort()
    return out


def stops(zf: zipfile.ZipFile) -> dict:
    return {s["stop_id"]: {"name": s.get("stop_name", ""), "parent": s.get("parent_station", ""),
                           "lat": float(s["stop_lat"]) if s.get("stop_lat") else None,
                           "lon": float(s["stop_lon"]) if s.get("stop_lon") else None,
                           "vehicle_type": s.get("vehicle_type", "")}
            for s in rows(zf, "stops.txt")}


def transfer_rows(raw_rows, keep_stops) -> list[tuple[str, str, int]]:
    """Possible stop-to-stop transfers among `keep_stops`, with their minimum time in seconds."""
    out = []
    for x in raw_rows:
        a, b, kind = x.get("from_stop_id"), x.get("to_stop_id"), x.get("transfer_type", "0") or "0"
        if a == b or a not in keep_stops or b not in keep_stops:
            continue
        if kind not in ("0", "1", "2") or x.get("from_trip_id") or x.get("to_trip_id"):
            continue                                   # 3 = not possible; trip-specific rows are in-seat
        t = x.get("min_transfer_time") or x.get("min_walk_time") or ("0" if kind in ("0", "1") else "")
        if t.isdigit():
            out.append((a, b, int(t)))
    return out


def transfers(zf: zipfile.ZipFile, keep_stops) -> list[tuple[str, str, int]]:
    return transfer_rows(rows(zf, "transfers.txt"), set(keep_stops))
