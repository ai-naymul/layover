"""Relate vs Python: run the exact missed-connection query the browser runs (web/src/cypher/missed.cypher)
through Relate on every frozen window, and require it to agree with the benchmark's Python rules
on which connections break and by how much.

Run: .venv/bin/python eval/crosscheck.py
"""
from __future__ import annotations
import sys
from importlib.metadata import version
from pathlib import Path

import relate

sys.path.insert(0, str(Path(__file__).resolve().parent))
import benchlib as B

MISSED = B.ROOT / "web" / "src" / "cypher" / "missed.cypher"


def cascade_query() -> str:
    """The missed-connection query exactly as the browser runs it."""
    return MISSED.read_text()


def store_for(b: dict, w: dict):
    """A Relate store in the browser's schema (web/src/cypher/build) holding one prediction window. The frozen
    benchmark keeps only transfer stops, so each stop stands in for its own station here."""
    db = relate.connect(":memory:")
    lines = sorted(set(b["routes"].values()))
    db.execute("UNWIND $r AS x CREATE (:Line {id: x})", {"r": lines})
    db.execute("UNWIND $r AS x CREATE (st:Station {id: x.id, name: x.name}) "
               "CREATE (:Stop {id: x.id, name: x.name})-[:AT]->(st)",
               {"r": [{"id": k, "name": v[0]} for k, v in b["stops"].items()]})
    db.execute("UNWIND $r AS x MATCH (a:Stop {id: x.a}), (c:Stop {id: x.b}) CREATE (a)-[:TRANSFER {min_time: x.mt}]->(c)",
               {"r": [{"a": a, "b": c, "mt": mt} for a, c, mt in b["transfers"]]})
    trips = sorted({k.split("|")[0] for k in w["live"]})
    db.execute("UNWIND $r AS x MATCH (l:Line {id: x.line}) CREATE (:Trip {id: x.id})-[:ON]->(l)",
               {"r": [{"id": t, "line": b["routes"][t]} for t in trips]})
    mid = B.service_midnight(w["ts"])
    rows = []
    for k, (ra, rd) in w["live"].items():
        t, s = k.split("|")
        sa, sd = b["sched"].get(k, (None, None))
        base = b.get("svc", {}).get(t, mid)
        rows.append({"t": t, "s": s, "sa": None if sa is None else base + sa, "sd": None if sd is None else base + sd, "ra": ra, "rd": rd})
    db.execute("UNWIND $r AS x MATCH (t:Trip {id: x.t}), (s:Stop {id: x.s}) "
               "CREATE (t)-[:STOPS_AT {sa: x.sa, sd: x.sd, ra: x.ra, rd: x.rd}]->(s)", {"r": rows})
    return db


def run() -> tuple[bool, str]:
    b, query = B.load(), cascade_query()
    agree = total = 0
    diffs = []
    for w in b["windows"]:
        got = {}
        rows = list(store_for(b, w).execute(query, {"all": True, "planned": None}))
        for r in rows:                                          # closest call per pair, as the UI shows
            k = (r["ta"], r["tb"])
            got[k] = min(got.get(k, r["short_by"]), r["short_by"])
        want = {}
        for c in B.connections(b, w, lead=None):
            if B.predicts(c, "live"):
                want[(c["ta"], c["tb"])] = min(p["ra"] + p["mt"] - p["rd"] for p in c["paths"] if p["sched_ok"])
        total += len(want)
        if got == want:
            agree += 1
        else:
            diffs.append(f"window {w['ts']}: Relate {len(got)} vs Python {len(want)}; "
                         f"only Relate {sorted(set(got) - set(want))[:3]}, only Python {sorted(set(want) - set(got))[:3]}")
    ok = agree == len(b["windows"]) and not diffs
    text = (f"The exact missed-connection query from `web/src/cypher/missed.cypher`, run through Relate {version('relate-db')} on all "
            f"{len(b['windows'])} frozen windows, agrees with the Python rules in **{agree} of {len(b['windows'])}** windows: "
            f"the same {total} missed connections and the same shortfall to the second." if ok else
            "**Relate and Python disagree:**\n" + "\n".join(f"- {d}" for d in diffs))
    return ok, text


if __name__ == "__main__":
    ok, text = run()
    print(text)
    sys.exit(0 if ok else 1)
