"""Day-1 Gate — self-validating benchmark on the captured feed (no API key, no model).

Self-validating because the feed is its own answer key: a connection's TRUTH (did it break?) is
read from the capture window closest to when the connector actually departs (near-event prediction
≈ actual). The PREDICTION is the live-graph cascade run on an EARLIER window (a real forecast).

We measure, over a sample of prediction windows:
  candidates   = scheduled-feasible connections among active trips in that window
  predicted(T) = cascade says it breaks, using window T's predicted times
  truth        = it breaks using the near-event window's times
  baseline     = schedule-only (never flags a break — all candidates are scheduled-feasible)

Reports precision / recall / F1 of the live graph vs truth, and the schedule-only baseline.
Run: .venv/bin/python eval/gate.py
"""
from __future__ import annotations
import glob, json, sys
from pathlib import Path

import relate

ROOT = Path(__file__).resolve().parent.parent
RL = ROOT / "data" / "transit.rl"
MAXC = 1800
LEAD_MIN, LEAD_MAX = 180, 1200     # predict for connectors departing 3–20 min after the window
N_PRED_WINDOWS = 30

CANDIDATES = """
MATCH (ta:Trip)-[saA:STOPS_AT]->(s:Stop)
WHERE ta.active AND saA.arr IS NOT NULL AND saA.rt_arr IS NOT NULL
MATCH (s)-[x:TRANSFER]->(s2:Stop)<-[saB:STOPS_AT]-(tb:Trip)
WHERE tb.active AND tb <> ta AND tb.route_id <> ta.route_id
  AND saB.dep IS NOT NULL AND saB.rt_dep IS NOT NULL
  AND saB.dep >= saA.arr + x.min_time
  AND saB.dep - saA.arr <= $maxc
RETURN ta.id AS fa, s.id AS sid, tb.id AS fb, s2.id AS s2id,
       x.min_time AS mt, saA.rt_arr AS rtA, saB.rt_dep AS rtB
"""


def load_windows():
    """Return (sorted ts list, {ts: {(trip,stop): (rt_arr, rt_dep)}})."""
    idx = {}
    for f in glob.glob(str(ROOT / "data" / "capture" / "*.json")):
        try:
            ts = int(Path(f).stem)
        except ValueError:
            continue
        rec = json.loads(Path(f).read_text())
        d = {}
        for tu in rec["trip_updates"]:
            for s in tu["stops"]:
                d[(tu["trip_id"], s["stop_id"])] = (s.get("arr_time"), s.get("dep_time"))
        if d:
            idx[ts] = d
    return sorted(idx), idx


def nearest_ts(tss, target):
    import bisect
    i = bisect.bisect_left(tss, target)
    best = None
    for j in (i - 1, i, i + 1):
        if 0 <= j < len(tss):
            if best is None or abs(tss[j] - target) < abs(best - target):
                best = tss[j]
    return best


def overlay_window(conn, idx_ts):
    conn.execute("MATCH ()-[e:STOPS_AT]->() WHERE e.rt_arr IS NOT NULL SET e.rt_arr=null,e.rt_dep=null")
    conn.execute("MATCH (t:Trip) WHERE t.active SET t.active=null")
    rows = [{"trip_id": t, "stop_id": s, "rt_arr": a, "rt_dep": d} for (t, s), (a, d) in idx_ts.items()]
    tids = list({r["trip_id"] for r in rows})
    for i in range(0, len(tids), 4000):
        conn.execute("UNWIND $t AS tid MATCH (t:Trip {id:tid}) SET t.active=true", {"t": tids[i:i+4000]})
    for i in range(0, len(rows), 4000):
        conn.execute("UNWIND $rows AS r MATCH (t:Trip {id:r.trip_id})-[e:STOPS_AT]->(s:Stop {id:r.stop_id}) "
                     "SET e.rt_arr=r.rt_arr, e.rt_dep=r.rt_dep", {"rows": rows[i:i+4000]})


def main():
    tss, idx = load_windows()
    if len(tss) < 20:
        print("not enough windows:", len(tss)); sys.exit(1)
    print(f"windows: {len(tss)}  span {tss[0]}..{tss[-1]} ({(tss[-1]-tss[0])//60} min)")
    conn = relate.connect(str(RL))
    # sample prediction windows (skip the last ~20 min so truth windows exist)
    usable = [t for t in tss if t < tss[-1] - 1200]
    step = max(1, len(usable) // N_PRED_WINDOWS)
    pred_windows = usable[::step][:N_PRED_WINDOWS]

    g_tp = g_fp = g_fn = 0          # live graph
    truth_breaks = 0               # total real breaks (for schedule-only recall = 0)
    cand_total = 0
    for T in pred_windows:
        overlay_window(conn, idx[T])
        for c in conn.execute(CANDIDATES, {"maxc": MAXC}):
            rtB = c["rtB"]
            lead = rtB - T
            if not (LEAD_MIN <= lead <= LEAD_MAX):
                continue
            cand_total += 1
            pred = c["rtB"] < c["rtA"] + c["mt"]
            # truth: near-event window for both legs
            wt = nearest_ts(tss, rtB)
            w = idx.get(wt, {})
            fa = w.get((c["fa"], c["sid"])); fb = w.get((c["fb"], c["s2id"]))
            if not fa or not fb or fa[0] is None or fb[1] is None:
                continue
            truth = fb[1] < fa[0] + c["mt"]
            truth_breaks += 1 if truth else 0
            if pred and truth: g_tp += 1
            elif pred and not truth: g_fp += 1
            elif not pred and truth: g_fn += 1

    def prf(tp, fp, fn):
        p = tp / (tp + fp) if tp + fp else 0.0
        r = tp / (tp + fn) if tp + fn else 0.0
        f = 2 * p * r / (p + r) if p + r else 0.0
        return p, r, f

    gp, gr, gf = prf(g_tp, g_fp, g_fn)
    print(f"\nprediction windows: {len(pred_windows)}  scored candidate connections: {cand_total}")
    print(f"real breaks (truth): {truth_breaks}")
    print(f"\n{'method':<22}{'P':>8}{'R':>8}{'F1':>8}   (TP/FP/FN)")
    print(f"{'live graph (hybrid)':<22}{gp:>8.3f}{gr:>8.3f}{gf:>8.3f}   ({g_tp}/{g_fp}/{g_fn})")
    # schedule-only never predicts a break (all candidates scheduled-feasible):
    sp, sr, sf = prf(0, 0, truth_breaks)
    print(f"{'schedule-only':<22}{sp:>8.3f}{sr:>8.3f}{sf:>8.3f}   (0/0/{truth_breaks})")
    print(f"\nGATE: live graph recall {gr:.0%} of real breaks {('min','')[LEAD_MIN//60==0]}"
          f"~{LEAD_MIN//60}-{LEAD_MAX//60} min ahead; schedule-only sees 0.")


if __name__ == "__main__":
    main()
