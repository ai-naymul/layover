"""Relate vs Python: run the exact cascade query the browser runs (read from web/src/engine.js)
through Relate on every frozen window, and require it to agree with the benchmark's Python rules
on which connections break and by how much.

Run: .venv/bin/python eval/crosscheck.py
"""
from __future__ import annotations
import re
import sys
from importlib.metadata import version
from pathlib import Path

import relate

sys.path.insert(0, str(Path(__file__).resolve().parent))
import benchlib as B

ENGINE = B.ROOT / "web" / "src" / "engine.js"


def cascade_query() -> str:
    m = re.search(r"export const CASCADE = `([\s\S]*?)`;", ENGINE.read_text())
    if not m:
        raise SystemExit("could not find CASCADE in web/src/engine.js")
    return m.group(1)


def store_for(b: dict, w: dict):
    """A Relate store shaped like the browser's (engine.js schema) holding one prediction window."""
    db = relate.connect(":memory:")
    db.execute("UNWIND $r AS x CREATE (:Stop {id: x.id, name: x.name})",
               {"r": [{"id": k, "name": v[0]} for k, v in b["stops"].items()]})
    db.execute("UNWIND $r AS x MATCH (a:Stop {id: x.a}), (c:Stop {id: x.b}) CREATE (a)-[:TRANSFER {min_time: x.mt}]->(c)",
               {"r": [{"a": a, "b": c, "mt": mt} for a, c, mt in b["transfers"]]})
    rows = []
    for k, (ra, rd) in w["live"].items():
        t, s = k.split("|")
        sa, sd = b["sched"].get(k, (None, None))
        rows.append({"t": t, "route": b["routes"][t], "s": s, "sa": sa, "sd": sd, "ra": ra, "rd": rd})
    db.execute("UNWIND $r AS x MERGE (t:Trip {id: x.t}) SET t.route = x.route "
               "WITH x, t MATCH (s:Stop {id: x.s}) "
               "CREATE (t)-[:STOPS_AT {sa: x.sa, sd: x.sd, ra: x.ra, rd: x.rd}]->(s)", {"r": rows})
    return db


def run() -> tuple[bool, str]:
    b, query = B.load(), cascade_query()
    agree = total = 0
    diffs = []
    for w in b["windows"]:
        got = {}
        rows = list(store_for(b, w).execute(query))
        if len(rows) >= 200:
            diffs.append(f"window {w['ts']}: hit the query's LIMIT 200, comparison would be partial")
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
    text = (f"The exact cascade query from `web/src/engine.js`, run through Relate {version('relate-db')} on all "
            f"{len(b['windows'])} frozen windows, agrees with the Python rules in **{agree} of {len(b['windows'])}** windows: "
            f"the same {total} missed connections and the same shortfall to the second." if ok else
            "**Relate and Python disagree:**\n" + "\n".join(f"- {d}" for d in diffs))
    return ok, text


if __name__ == "__main__":
    ok, text = run()
    print(text)
    sys.exit(0 if ok else 1)
