"""Record the MBTA's GTFS-Realtime feeds exactly as published, for the benchmark.

Saves the raw protobuf of each feed, gzipped, so nothing the feed says is lost: trip start dates, directions,
cancelled and skipped stops, alert active periods, causes and effects, and vehicle positions (which give observed
arrival and departure times, independent of the predictions). The static timetable zip is saved once at the start
with its sha256, so the capture can be joined to exactly the timetable that was in force.

  python core/capture.py --out data/capture/weekday --hours 18

Layout of <out>:
  static/MBTA_GTFS.zip, static/MBTA_GTFS.sha256
  trip_updates/<feed_ts>.pb.gz, vehicle_positions/<feed_ts>.pb.gz, alerts/<feed_ts>.pb.gz
  manifest.jsonl   one line per saved file: feed, feed_ts, polled_at, bytes, sha256

A feed is saved only when its header timestamp changes. No API key is needed for MBTA's .pb feeds.
"""
from __future__ import annotations
import argparse, gzip, hashlib, json, shutil, sys, time
from pathlib import Path

import requests
from google.transit import gtfs_realtime_pb2

BASE = "https://cdn.mbta.com/realtime/"
FEEDS = {  # name: (url, poll every N seconds)
    "trip_updates": (BASE + "TripUpdates.pb", 30),
    "vehicle_positions": (BASE + "VehiclePositions.pb", 10),
    "alerts": (BASE + "Alerts.pb", 300),
}
STATIC = "https://cdn.mbta.com/MBTA_GTFS.zip"
MIN_FREE_GB = 1.0


def get(url: str, timeout: int = 20) -> bytes | None:
    try:
        r = requests.get(url, timeout=timeout)
        r.raise_for_status()
        return r.content
    except Exception as e:                      # one bad poll must not end an 18-hour capture
        print(f"[warn] {time.strftime('%H:%M:%S')} {url}: {e}", file=sys.stderr, flush=True)
        return None


def feed_ts(raw: bytes) -> int | None:
    m = gtfs_realtime_pb2.FeedMessage()
    try:
        m.ParseFromString(raw)
    except Exception:
        return None
    return int(m.header.timestamp) or None


def free_gb(path: Path) -> float:
    return shutil.disk_usage(path).free / 1e9


def save_static(out: Path):
    d = out / "static"
    d.mkdir(parents=True, exist_ok=True)
    z = d / "MBTA_GTFS.zip"
    if z.exists():
        return
    raw = get(STATIC, timeout=120)
    if raw is None:
        print("[warn] could not download the static timetable; continuing with realtime only", flush=True)
        return
    z.write_bytes(raw)
    digest = hashlib.sha256(raw).hexdigest()
    (d / "MBTA_GTFS.sha256").write_text(f"{digest}  MBTA_GTFS.zip  downloaded {int(time.time())}\n")
    print(f"static timetable saved ({len(raw) // 1024} KB, sha256 {digest[:12]})", flush=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True, help="folder for this capture, e.g. data/capture/weekday")
    ap.add_argument("--hours", type=float, default=1.0)
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for name in FEEDS:
        (out / name).mkdir(exist_ok=True)
    print(f"capturing to {out} for {args.hours} h; free disk {free_gb(out):.1f} GB", flush=True)
    save_static(out)

    last_ts = {n: None for n in FEEDS}
    due = {n: 0.0 for n in FEEDS}
    saved = {n: 0 for n in FEEDS}
    stop_at = time.time() + args.hours * 3600
    next_status = time.time()
    with open(out / "manifest.jsonl", "a") as manifest:
        while time.time() < stop_at:
            now = time.time()
            for name, (url, every) in FEEDS.items():
                if now < due[name]:
                    continue
                due[name] = now + every
                raw = get(url)
                if raw is None:
                    continue
                ts = feed_ts(raw)
                if ts is None or ts == last_ts[name]:
                    continue                         # unparseable, or the feed has not changed
                last_ts[name] = ts
                path = out / name / f"{ts}.pb.gz"
                path.write_bytes(gzip.compress(raw, 6))
                manifest.write(json.dumps({"feed": name, "feed_ts": ts, "polled_at": int(now), "bytes": len(raw),
                                           "sha256": hashlib.sha256(raw).hexdigest()}) + "\n")
                manifest.flush()
                saved[name] += 1
                if saved[name] == 1:
                    print(f"first {name} saved: feed time {time.strftime('%H:%M:%S', time.localtime(ts))}", flush=True)
            if now >= next_status:
                next_status = now + 300
                gb = free_gb(out)
                print(f"[{time.strftime('%H:%M:%S')}] saved " + ", ".join(f"{n} {c}" for n, c in saved.items())
                      + f"; free disk {gb:.1f} GB", flush=True)
                if gb < MIN_FREE_GB:
                    print("stopping: less than 1 GB of disk left", flush=True)
                    break
            time.sleep(1)
    print("done: " + ", ".join(f"{n} {c}" for n, c in saved.items()), flush=True)


if __name__ == "__main__":
    main()
