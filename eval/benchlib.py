"""The rules of the Layover benchmark, shared by holdout.py, ablation.py and the tests.

A *connection* is a rider's plan to step off one train (the feeder) and catch another line's train
(the connector). Several walking routes can join the same two trains, e.g. Orange at Downtown
Crossing onto the Red train either on the Downtown Crossing Red platform or by walking to Park
Street. A connection is MISSED only if every route between the two trains misses: if any route
still works, the rider makes it. Predictions and truth use the same rule.

  candidate   at least one route that works on the timetable (connector leaves >= feeder arrives
              + walk, within 30 minutes), both trains in the feed at prediction time
  horizon     the connector's live predicted departure minus the prediction time
  truth       every route misses using each stop's LAST observed time in the whole capture
  prediction  every route misses using the method's times (see METHODS)
"""
from __future__ import annotations
import gzip, json, math, random
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
FROZEN = ROOT / "data" / "bench" / "frozen.json.gz"
BOSTON = ZoneInfo("America/New_York")
MAXC = 1800                 # a connection is a transfer the timetable allows within 30 minutes
BENCH_LEAD = (180, 1200)    # the headline horizon: 3 to 20 minutes ahead
WALK_SPEED, WALK_BASE = 1.2, 60   # geometry baseline: straight-line metres at 1.2 m/s, plus 60 s

# method -> (name, what it knows). Every method sees the same candidate connections.
METHODS = {
    "timetable": ("Timetable only", "both trains on their timetable"),
    "feeder_late": ("Feeder delay only", "feeder's live arrival, connector on its timetable"),
    "connector_late": ("Connector delay only", "connector's live departure, feeder on its timetable"),
    "live": ("Live graph (Layover)", "both live predictions, walk times from the TRANSFER edges"),
    "live_geometry": ("Live, walk from geometry", f"both live, walk = distance / {WALK_SPEED} m/s + {WALK_BASE} s"),
    "live_no_walk": ("Live, no walk time", "both live, walk = 0"),
}


def load(path: Path = FROZEN) -> dict:
    with gzip.open(path, "rt") as fh:
        return json.load(fh)


def service_midnight(ts: int) -> int:
    d = datetime.fromtimestamp(ts, BOSTON).replace(hour=0, minute=0, second=0, microsecond=0)
    return int(d.timestamp())


def _metres(s1, s2) -> float:
    (_, lat1, lon1), (_, lat2, lon2) = s1, s2
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(h))


def connections(b: dict, window: dict, mid: int | None = None, lead=BENCH_LEAD, maxc: int = MAXC) -> list[dict]:
    """Candidate connections in one prediction window, each with every route between its trains."""
    T = window["ts"]
    mid = service_midnight(T) if mid is None else mid
    live, sched, final, routes, stops = window["live"], b["sched"], b["final"], b["routes"], b["stops"]
    at = defaultdict(list)
    for k in live:
        t, s = k.split("|")
        at[s].append(t)
    pairs = defaultdict(list)
    for a, c, mt in b["transfers"]:
        for ta in at.get(a, ()):
            for tb in at.get(c, ()):
                if ta == tb or routes.get(ta) == routes.get(tb):
                    continue
                ka, kb = f"{ta}|{a}", f"{tb}|{c}"
                ra, rd = live[ka][0], live[kb][1]
                if ra is None or rd is None:
                    continue                                       # no live time: not a usable route
                sa = sched.get(ka, (None, None))[0]
                sd = sched.get(kb, (None, None))[1]
                sa = None if sa is None else mid + sa
                sd = None if sd is None else mid + sd
                pairs[(ta, tb)].append({
                    "a": a, "b": c, "mt": mt, "sa": sa, "sd": sd, "ra": ra, "rd": rd,
                    "fa": final.get(ka, (None, None))[0], "fd": final.get(kb, (None, None))[1],
                    "geo": _metres(stops[a], stops[c]) / WALK_SPEED + WALK_BASE if a in stops and c in stops else mt,
                    "sched_ok": sa is not None and sd is not None and sa + mt <= sd <= sa + maxc,
                })
    out = []
    for (ta, tb), paths in pairs.items():
        ok = [p for p in paths if p["sched_ok"]]
        if not ok:
            continue
        h = min(p["rd"] for p in ok) - T
        if lead and not (lead[0] <= h <= lead[1]):
            continue
        out.append({"ta": ta, "tb": tb, "feeder": routes[ta], "connect": routes[tb], "T": T, "lead": h, "paths": paths})
    return out


def _times(p: dict, method: str, walks: dict | None):
    walk = p["mt"]
    if method == "live_geometry":
        walk = p["geo"]
    elif method == "live_no_walk":
        walk = 0
    elif method == "live_shuffled":
        walk = walks[(p["a"], p["b"])]
    arr = p["sa"] if method in ("timetable", "connector_late") else p["ra"]
    dep = p["sd"] if method in ("timetable", "feeder_late") else p["rd"]
    return arr, dep, walk


def predicts(pair: dict, method: str, walks: dict | None = None) -> bool:
    """True if the method says every route between the two trains misses."""
    verdicts = []
    for p in pair["paths"]:
        arr, dep, walk = _times(p, method, walks)
        if arr is not None and dep is not None:
            verdicts.append(dep < arr + walk)
    return bool(verdicts) and all(verdicts)


def truth(pair: dict) -> bool | None:
    """Did it really break? None when a route's outcome is unknown and no known route worked."""
    unknown = False
    for p in pair["paths"]:
        if p["fa"] is None or p["fd"] is None:
            unknown = True
            continue
        if p["fd"] >= p["fa"] + p["mt"]:
            return False
    return None if unknown else True


def shuffled_walks(b: dict, seed: int) -> dict:
    """Same transfer graph, walk times dealt out at random: does the specific edge data matter?"""
    times = [mt for _, _, mt in b["transfers"]]
    random.Random(seed).shuffle(times)
    return {(a, c): t for (a, c, _), t in zip(b["transfers"], times)}


def prf(tp: int, fp: int, fn: int):
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    return p, r, (2 * p * r / (p + r) if p + r else 0.0)


def labeled(b: dict, split: str, lead=BENCH_LEAD) -> list[dict]:
    """Every scorable candidate connection in a split, with its truth."""
    rows = []
    for w in b["windows"]:
        if split not in (w["split"], "all"):
            continue
        for c in connections(b, w, lead=lead):
            t = truth(c)
            if t is not None:
                c["truth"] = t
                rows.append(c)
    return rows


def score(rows: list[dict], method: str, walks: dict | None = None) -> dict:
    tp = fp = fn = tn = 0
    for c in rows:
        pr = predicts(c, method, walks)
        if pr and c["truth"]: tp += 1
        elif pr: fp += 1
        elif c["truth"]: fn += 1
        else: tn += 1
    p, r, f = prf(tp, fp, fn)
    return {"tp": tp, "fp": fp, "fn": fn, "tn": tn, "p": p, "r": r, "f1": f}


def bootstrap_f1(rows: list[dict], method: str, reps: int = 1000, seed: int = 0, walks: dict | None = None):
    """95% interval for F1, resampling whole prediction windows (connections in one window move together)."""
    by_w = defaultdict(list)
    for c in rows:
        by_w[c["T"]].append((predicts(c, method, walks), c["truth"]))
    groups = list(by_w.values())
    rng, f1s = random.Random(seed), []
    for _ in range(reps):
        tp = fp = fn = 0
        for g in (groups[rng.randrange(len(groups))] for _ in groups):
            for pr, t in g:
                tp += pr and t
                fp += pr and not t
                fn += t and not pr
        f1s.append(prf(tp, fp, fn)[2])
    f1s.sort()
    return f1s[int(0.025 * reps)], f1s[int(0.975 * reps) - 1]


def paired_delta(rows: list[dict], m1: str, m2: str, reps: int = 1000, seed: int = 0, walks2: dict | None = None):
    """95% interval for F1(m1) - F1(m2), both scored on the same resampled windows."""
    by_w = defaultdict(list)
    for c in rows:
        by_w[c["T"]].append((predicts(c, m1), predicts(c, m2, walks2), c["truth"]))
    groups = list(by_w.values())
    rng, ds = random.Random(seed), []
    for _ in range(reps):
        a = [0, 0, 0]
        z = [0, 0, 0]
        for g in (groups[rng.randrange(len(groups))] for _ in groups):
            for p1, p2, t in g:
                a[0] += p1 and t; a[1] += p1 and not t; a[2] += t and not p1
                z[0] += p2 and t; z[1] += p2 and not t; z[2] += t and not p2
        ds.append(prf(*a)[2] - prf(*z)[2])
    ds.sort()
    return ds[int(0.025 * reps)], ds[int(0.975 * reps) - 1]


def margins(c: dict) -> tuple[float | None, float | None]:
    """Best route's slack in seconds (positive = you make it): predicted live, and actual."""
    live = [p["rd"] - (p["ra"] + p["mt"]) for p in c["paths"]]
    real = [p["fd"] - (p["fa"] + p["mt"]) for p in c["paths"] if p["fa"] is not None and p["fd"] is not None]
    return (max(live) if live else None), (max(real) if real else None)


def leg_errors(c: dict) -> tuple[float, float]:
    """On the route the rider would really take: how much later (+) or earlier (-) than predicted
    the feeder arrived and the connecting train left, in seconds."""
    ps = [p for p in c["paths"] if p["fa"] is not None and p["fd"] is not None]
    p = max(ps, key=lambda p: p["fd"] - (p["fa"] + p["mt"]))
    return p["fa"] - p["ra"], p["fd"] - p["rd"]


def mmss(s: float) -> str:
    s = round(s)
    return f"{'-' if s < 0 else '+'}{abs(s) // 60}:{abs(s) % 60:02d}"
