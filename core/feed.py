"""Read captured MBTA GTFS-Realtime, in either capture format.

  old (5 Dec): <dir>/<ts>.json            {ts, trip_updates:[{trip_id, route_id, stops:[...]}], alerts:[...]}
  new        : <dir>/trip_updates/<ts>.pb.gz, vehicle_positions/<ts>.pb.gz, alerts/<ts>.pb.gz (core/capture.py)

A trip snapshot maps trip_id -> {route, direction, start_date, rel, stops: {stop_id: (arr, dep)}}. Cancelled trips
are dropped, and a skipped stop gets no time, so no route through it can be used. Vehicle positions give observed
arrival and departure times per (trip, stop), which do not depend on the predictions being scored.
"""
from __future__ import annotations
import glob, gzip, json
from pathlib import Path

from google.transit import gtfs_realtime_pb2 as rt

SKIPPED = rt.TripUpdate.StopTimeUpdate.SKIPPED
CANCELED = rt.TripDescriptor.CANCELED
STOPPED_AT = rt.VehiclePosition.STOPPED_AT
REL = {v: k for k, v in rt.TripDescriptor.ScheduleRelationship.items()}


def is_raw(folder: Path) -> bool:
    return (Path(folder) / "trip_updates").is_dir()


def trip_files(folder: Path) -> list[tuple[int, Path]]:
    folder = Path(folder)
    if is_raw(folder):
        return sorted((int(p.name.split(".")[0]), p) for p in (folder / "trip_updates").glob("*.pb.gz"))
    return sorted((int(p.stem), p) for p in folder.glob("*.json") if p.stem.isdigit())


def _msg(path: Path) -> rt.FeedMessage:
    m = rt.FeedMessage()
    m.ParseFromString(gzip.decompress(path.read_bytes()))
    return m


def trip_snapshot(path: Path) -> dict:
    path = Path(path)
    out = {}
    if path.suffix == ".json":
        rec = json.loads(path.read_text())
        for tu in rec["trip_updates"]:
            out[tu["trip_id"]] = {"route": tu["route_id"], "direction": None, "start_date": None, "rel": "SCHEDULED",
                                  "stops": {s["stop_id"]: (s.get("arr_time"), s.get("dep_time")) for s in tu["stops"]
                                            if s.get("arr_time") is not None or s.get("dep_time") is not None}}
        return out
    for e in _msg(path).entity:
        if not e.HasField("trip_update"):
            continue
        tu = e.trip_update
        if tu.trip.schedule_relationship == CANCELED:
            continue
        stops = {}
        for s in tu.stop_time_update:
            if s.schedule_relationship == SKIPPED:
                continue
            a = s.arrival.time if s.HasField("arrival") and s.arrival.time else None
            d = s.departure.time if s.HasField("departure") and s.departure.time else None
            if a is not None or d is not None:
                stops[s.stop_id] = (a, d)
        out[tu.trip.trip_id] = {"route": tu.trip.route_id,
                                "direction": tu.trip.direction_id if tu.trip.HasField("direction_id") else None,
                                "start_date": tu.trip.start_date or None, "rel": REL.get(tu.trip.schedule_relationship, "?"),
                                "stops": stops}
    return out


def vehicle_observations(folder: Path, keys=None) -> dict:
    """(trip_id, stop_id) -> [observed_arrival, observed_departure], from vehicle positions.

    Arrival = the first vehicle timestamp reporting STOPPED_AT that stop. Departure = the first timestamp after
    that at which the same trip reports a different stop. Either can be None (passed between polls, or the
    capture ended). Resolution is the 10-second poll plus the feed's own update interval."""
    folder = Path(folder)
    obs, at = {}, {}
    files = sorted((int(p.name.split(".")[0]), p) for p in (folder / "vehicle_positions").glob("*.pb.gz")) if is_raw(folder) else []
    for feed_ts, p in files:
        for e in _msg(p).entity:
            if not e.HasField("vehicle"):
                continue
            v = e.vehicle
            trip, stop = v.trip.trip_id, v.stop_id
            if not trip or not stop:
                continue
            ts = int(v.timestamp) or feed_ts
            prev = at.get(trip)
            if prev and prev != stop:                         # it has moved on from the stop it was at
                k = (trip, prev)
                if k in obs and obs[k][1] is None:
                    obs[k][1] = ts
                at.pop(trip, None)
            if v.current_status == STOPPED_AT:
                k = (trip, stop)
                if keys is None or k in keys:
                    if k not in obs:
                        obs[k] = [ts, None]
                at[trip] = stop
    return obs


def alert_files(folder: Path) -> list[tuple[int, Path]]:
    folder = Path(folder)
    if is_raw(folder):
        return sorted((int(p.name.split(".")[0]), p) for p in (folder / "alerts").glob("*.pb.gz"))
    return trip_files(folder)


def alerts_at(folder: Path, ts: int) -> tuple[int | None, list[dict]]:
    """Alerts from the last alerts snapshot taken at or before `ts`, with the snapshot's own time."""
    files = [f for f in alert_files(folder) if f[0] <= ts]
    if not files:
        return None, []
    snap_ts, p = files[-1]
    if p.suffix == ".json":
        rec = json.loads(Path(p).read_text())
        return snap_ts, [{**a, "active": [], "effect": None, "cause": None} for a in rec.get("alerts", [])]
    out = []
    txt = lambda t: t.translation[0].text if t.translation else ""
    for e in _msg(p).entity:
        if not e.HasField("alert"):
            continue
        a = e.alert
        out.append({"id": e.id, "header": txt(a.header_text), "description": txt(a.description_text),
                    "effect": rt.Alert.Effect.Name(a.effect), "cause": rt.Alert.Cause.Name(a.cause),
                    "active": [[int(x.start) or None, int(x.end) or None] for x in a.active_period],
                    "informed": [{"route_id": s.route_id, "route_type": s.route_type if s.HasField("route_type") else None,
                                  "stop_id": s.stop_id, "trip_id": s.trip.trip_id if s.HasField("trip") else "",
                                  "direction_id": s.direction_id if s.HasField("direction_id") else None}
                                 for s in a.informed_entity]})
    return snap_ts, out


def active(alert: dict, ts: int) -> bool:
    """In force at `ts`. Alerts without periods (old captures) are treated as active."""
    if not alert.get("active"):
        return True
    return any((s is None or s <= ts) and (e is None or ts <= e) for s, e in alert["active"])
