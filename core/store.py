"""The persistent Relate store judges can open: data/layover.rl, a single file.

It is the same graph the browser builds, from the same payload (web/public/demo.json) and the same Cypher files
(web/src/cypher/build/*.cypher), with the feed's predictions from the first snapshot of the replay applied.

  make store     build data/layover.rl
  make query     open it read-only and print the missed connections the app shows at the start of the replay
  make cypher    a read-only Cypher prompt on data/layover.rl (or: python core/store.py cypher "MATCH ...")
"""
from __future__ import annotations
import argparse, json, re, sys, time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import relate

ROOT = Path(__file__).resolve().parent.parent
CYPHER = ROOT / "web" / "src" / "cypher"
PAYLOAD = ROOT / "web" / "public" / "demo.json"
STORE = ROOT / "data" / "layover.rl"
BOSTON = ZoneInfo("America/New_York")
PREVIEW = "hybrid-search"   # Relate 1.5 preview: SEARCH ... COMBINE (vector, full-text) USING WRRF, as the app uses


def statements(text: str) -> list[str]:
    return [s.strip() for s in re.split(r";\s*\n", text) if s.strip()]


def rest_after(d: dict, t: dict, seq) -> list:
    """The stations a train still calls at after this stop, in order; engine.js rowsFor() computes the same."""
    if seq is None:
        return []
    station = d.setdefault("_station_of", {x["id"]: x["station"] for x in d["stops"]})
    order = sorted((e for e in t["events"] if e[1] is not None), key=lambda e: e[1])
    return [station[e[0]] for e in order if e[1] > seq and station.get(e[0])]


def rows_for(d: dict) -> dict:
    """The parameter rows for each build file; web/src/engine.js rowsFor() builds the same rows."""
    return {
        "1_lines": [{"id": k, "name": v["name"], "color": v["color"], "mode": v["mode"]} for k, v in d["lines"].items()],
        "2_stations": d["stations"],
        "3_stops": d["stops"],
        "4_transfers": d["transfers"],
        "5_trips": [dict({k: t[k] for k in ("id", "line", "direction", "headsign", "added", "mid")},
                         first_seq=min((e[1] for e in t["events"] if e[1] is not None), default=None)) for t in d["trips"]],
        "6_stop_events": [{"t": t["id"], "s": s, "seq": seq, "sa": sa, "sd": sd,
                           **dict(zip(("fa", "fd", "oa", "od"), d.get("truth", {}).get(f"{t['id']}|{s}", [None] * 4))),
                           "truth": f"{t['id']}|{s}" in d.get("truth", {}), "rest": rest_after(d, t, seq)}
                          for t in d["trips"] for s, seq, sa, sd in t["events"]],
        "7_alerts": [{k: a[k] for k in ("id", "header", "effect", "cause", "active_from", "active_to", "emb")} for a in d["alerts"]],
        "6_truth": [dict(zip(("t", "s"), key.split("|")),
                         **dict(zip(("fa", "fd", "oa", "od"), times)))
                    for key, times in d.get("truth", {}).items()],
        "9_alert_links": [{"id": a["id"], "stops": a["stops"], "lines": a["lines"]} for a in d["alerts"]],
    }


def run(db, text: str, params: dict | None = None):
    out = []
    for st in statements(text):
        out = list(db.execute(st, params or {}))
    return out


def hold_cohort(db, held, at):
    pairs = run(db, (CYPHER / "hold_cohort.cypher").read_text(), {"held": held, "at": at})
    return pairs, run(db, (CYPHER / "hold_feasibility.cypher").read_text(), {"pairs": pairs})


def hold_changes(before, after):
    was = {(r["ta"], r["tb"]): r for r in before}
    return {
        "saved": [r for r in after if was[r["ta"], r["tb"]]["short_by"] > 0 >= r["short_by"]],
        "broken": [r for r in after if was[r["ta"], r["tb"]]["short_by"] <= 0 < r["short_by"]],
        "missed_before": sum(r["short_by"] > 0 for r in before),
        "missed_after": sum(r["short_by"] > 0 for r in after),
        "cohort": len(before),
    }


def capture_name(d: dict) -> str:
    dt = datetime.fromtimestamp(d["meta"]["at"], BOSTON)
    return "Boston MBTA, " + dt.strftime("%A ") + str(dt.day) + dt.strftime(" %B %Y")


def display_path(path: Path):
    return path.relative_to(ROOT) if path.is_relative_to(ROOT) else path


def build(path: Path = STORE, payload: Path = PAYLOAD, snapshot: int = 0):
    d = json.loads(payload.read_text())
    if not d.get("trips"):
        sys.exit(f"refusing to build: {payload} has no trips")
    if path.resolve() == payload.resolve():
        sys.exit("refusing to overwrite the payload with the store")
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()
    t0 = time.time()
    db = relate.connect(str(path), preview=PREVIEW)
    rows = rows_for(d)
    for f in sorted((CYPHER / "build").glob("*.cypher")):
        r = rows.get(f.stem)
        if r is None:
            run(db, f.read_text())
            continue
        for i in range(0, len(r), 2000):
            run(db, f.read_text(), {"rows": r[i:i + 2000]})
    snap = d["snapshots"][snapshot]
    live = [{"t": t, "s": s, "ra": a, "rd": b} for t, evs in snap["live"].items() for s, a, b in evs]
    run(db, (CYPHER / "snapshot_clear.cypher").read_text())
    for i in range(0, len(live), 2000):
        run(db, (CYPHER / "snapshot_set.cypher").read_text(), {"rows": live[i:i + 2000]})
    run(db, "CREATE (:Meta {capture: $c, snapshot: $ts, built_by: 'core/store.py'})", {"c": capture_name(d), "ts": snap["ts"]})
    db.flush()
    counts = {lbl: db.execute(f"MATCH (n:{lbl}) RETURN count(n) AS n").single()["n"] for lbl in ("Line", "Station", "Stop", "Trip", "Alert")}
    print(f"built {display_path(path)} ({path.stat().st_size // 1024} KB) in {time.time() - t0:.1f}s: {counts}; "
          f"predictions from the {hm(snap['ts'])} snapshot")


def hm(ts: int) -> str:
    return datetime.fromtimestamp(ts, BOSTON).strftime("%I:%M %p").lstrip("0")


def query(path: Path = STORE):
    if not path.exists():
        sys.exit(f"{display_path(path)} not found: run `make store` first")
    db = relate.connect(str(path), read_only=True, preview=PREVIEW)
    at = db.execute("MATCH (m:Meta) RETURN m.snapshot AS ts").single()["ts"]
    t0 = time.time()
    rows = run(db, (CYPHER / "missed.cypher").read_text(), {"all": False})
    ms = (time.time() - t0) * 1000
    best = {}
    for r in rows:                                    # one per train pair, closest call (as the app does)
        k = (r["ta"], r["tb"])
        if k not in best or r["short_by"] < best[k]["short_by"]:
            best[k] = r
    pairs = sorted(best.values(), key=lambda r: r["ra"])
    print(f"{display_path(path)}: {len(pairs)} missed connections predicted by the {hm(at)} feed "
          f"({len(rows)} transfer routes, {ms:.0f} ms, web/src/cypher/missed.cypher)\n")
    for r in pairs:
        outcome = run(db, (CYPHER / "outcome.cypher").read_text(), {"ta": r["ta"], "tb": r["tb"]})[0]
        dispute = outcome.get("dispute")
        detail = ""
        if dispute:
            clock = lambda ts: datetime.fromtimestamp(ts, BOSTON).strftime("%I:%M:%S %p").lstrip("0")
            for label, obs, final in [("arrival", "oa", "fa"), ("departure", "od", "fd")]:
                if dispute[obs] is not None and dispute[final] is not None and abs(dispute[obs] - dispute[final]) > 120:
                    detail += f"; deciding {label}: observed {clock(dispute[obs])}, feed final {clock(dispute[final])}"
            if dispute["origin"]:
                detail += "; observed departures at a train's first stop are especially unreliable"
        if not r['predicted']:
            detail += f"; connecting departure {hm(r['rd'])} (timetable, no prediction yet)"
        n = r["next"]
        nxt = (f"next train to {r['connect_to']}: {n['line']} {hm(n['dep'])}{' at ' + n['at'] if n['at'] != r['dest'] else ''}, +{n['dep'] // 60 - r['rd'] // 60} min ({'predicted' if n['live'] else 'timetable, no prediction yet'})"
               if n else f"no later train to {r['connect_to']} in the data")
        print(f"  {hm(r['ra']):>8}  {r['feeder']:>14} -> {r['connect']:<16} at {r['at']:<22} short {r['short_by'] // 60}:{r['short_by'] % 60:02d}  {nxt}; {outcome['outcome']}{detail}")


def example_question(text: str, closest: bool = False, payload: dict | None = None):
    """Reuse recorded example vectors; never invent an embedding for new words."""
    chips = (payload or json.loads(PAYLOAD.read_text()))["chips"]
    tokens = lambda value: set(re.findall(r"[\w]+", value.casefold()))
    want = tokens(text)
    exact = next((c for c in chips if tokens(c["label"]) == want), None)
    if exact or not closest:
        return exact
    return max(chips, key=lambda c: len(want & tokens(c["label"])) / max(1, len(want | tokens(c["label"]))))


def search_alerts(db, text: str, at: int, closest: bool = False):
    chip = example_question(text, closest)
    safe = " ".join(re.findall(r"[^\W_]+", text, re.UNICODE))[:200]
    if not safe:
        return []
    params = {"text": safe, "t": at, "transfer": "transfer" in text.casefold()}
    if chip:
        params["q"] = chip["emb"]
    else:
        normalize = lambda value: " ".join(re.findall(r"[^\W_]+", value.lower().replace("'", "").replace(".", ""), re.UNICODE))
        stations = run(db, (CYPHER / "station_words.cypher").read_text(), {"stationText": normalize(text)})
        remaining = normalize(text)
        for station in stations:
            remaining = remaining.replace(normalize(station["name"]), ' ')
        if stations:
            remaining = re.sub(r"\b(at|in|on|the|station)\b", " ", remaining).strip()
            params["text"] = remaining or 'alert'
        params.update(stations=[s['id'] for s in stations], stationOnly=bool(stations) and not remaining.strip())
    return run(db, (CYPHER / ("hybrid.cypher" if chip else "words.cypher")).read_text(), params)


def alerts(text: str | None, path: Path = STORE):
    text = text or "elevator out of service at a transfer station"
    db = relate.connect(str(path), read_only=True, preview=PREVIEW)
    at = db.execute("MATCH (m:Meta) RETURN m.snapshot AS ts").single()["ts"]
    chip = example_question(text, closest=True)
    print(f"Hybrid alert search at {hm(at)}; recorded vector: {chip['label']}")
    show(search_alerts(db, text, at, closest=True))


def show(rows: list, limit: int = 40):
    if not rows:
        print("(no rows)")
        return
    cols = list(rows[0].keys())
    cell = lambda v: "" if v is None else json.dumps(v) if isinstance(v, (dict, list)) else str(v)
    body = [[cell(r.get(c))[:60] for c in cols] for r in rows[:limit]]
    w = [max(len(c), *(len(b[i]) for b in body)) for i, c in enumerate(cols)]
    print("  ".join(c.ljust(w[i]) for i, c in enumerate(cols)))
    for b in body:
        print("  ".join(v.ljust(w[i]) for i, v in enumerate(b)))
    print(f"({len(rows)} row{'s' if len(rows) != 1 else ''}{f', first {limit} shown' if len(rows) > limit else ''})")


EXAMPLES = [
    "MATCH (l:Line) RETURN l.id AS line, l.mode AS mode ORDER BY mode, line",
    "MATCH (st:Station {name: 'Downtown Crossing'})<-[:AT]-(s:Stop)-[x:TRANSFER]->(s2:Stop) "
    "RETURN s.id AS from_platform, s2.id AS to_platform, x.min_time AS walk_seconds",
    "MATCH (a:Alert) SEARCH a IN (FULLTEXT INDEX at FOR 'elevator' LIMIT 5) SCORE AS s "
    "MATCH (a)-[:AFFECTS]->(s2:Stop)-[:AT]->(st:Station) RETURN st.name AS station, a.header AS alert",
]


def cypher(text: str | None, path: Path = STORE):
    if not path.exists():
        sys.exit(f"{display_path(path)} not found: run `make store` first")
    db = relate.connect(str(path), read_only=True, preview=PREVIEW)
    if text:
        try:
            show(run(db, text))
        except Exception as err:
            sys.exit(f"error: {str(err).splitlines()[0]}")
        return
    print(f"Read-only Cypher on {display_path(path)} (Relate {relate.__version__ if hasattr(relate, '__version__') else ''}). "
          "End a query with ; and press Enter. Ctrl-D to leave. Try:")
    for e in EXAMPLES:
        print(f"  {e};")
    buf = []
    while True:
        try:
            line = input("cypher> " if not buf else "   ...> ")
        except EOFError:
            print()
            return
        buf.append(line)
        if line.rstrip().endswith(";"):
            q = "\n".join(buf).rstrip().rstrip(";")
            buf = []
            try:
                show(run(db, q))
            except Exception as err:  # show Relate's message and keep the prompt open
                print(f"error: {str(err).splitlines()[0]}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=["build", "query", "cypher", "alerts"])
    ap.add_argument("text", nargs="?", help="for cypher: one query to run instead of the prompt")
    ap.add_argument("--payload", type=Path, default=PAYLOAD, help="browser payload to build from")
    ap.add_argument("--out", type=Path, default=STORE, help="store to build or open")
    ap.add_argument("--snapshot", type=int, default=0, help="for build: which recorded forecast to store (0 is 8:30 AM)")
    a = ap.parse_args()
    {"build": lambda: build(a.out, a.payload, a.snapshot), "query": lambda: query(a.out),
     "alerts": lambda: alerts(a.text, a.out)}.get(a.cmd, lambda: cypher(a.text, a.out))()
