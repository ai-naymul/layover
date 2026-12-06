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
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import relate

BOSTON = ZoneInfo("America/New_York")


def boston_midnight(ts: int) -> int:
    d = datetime.fromtimestamp(ts, BOSTON).replace(hour=0, minute=0, second=0, microsecond=0)
    return int(d.timestamp())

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
       x.min_time AS mt, saA.rt_arr AS rtA, saB.rt_dep AS rtB,
       saA.arr AS schedA, saB.dep AS schedB
"""


def load_windows():
    """Return (sorted ts list, {ts: {(trip,stop): (rt_arr,rt_dep)}}, final{(trip,stop):(arr,dep)}).

    `final` = the LAST non-null observed times for each (trip,stop) across all windows — the best
    estimate of what actually happened (predictions converge to actuals near the event). Using it
    for ground truth is unbiased for connections that hold AND that break (a near-event-window
    lookup is not: on-time trips complete and drop out of the feed, keeping only late ones)."""
    files = []
    for f in glob.glob(str(ROOT / "data" / "capture" / "*.json")):
        try:
            files.append((int(Path(f).stem), f))
        except ValueError:
            continue
    files.sort()
    idx, final = {}, {}
    for ts, f in files:
        rec = json.loads(Path(f).read_text())
        d = {}
        for tu in rec["trip_updates"]:
            for s in tu["stops"]:
                k = (tu["trip_id"], s["stop_id"])
                a, dp = s.get("arr_time"), s.get("dep_time")
                d[k] = (a, dp)
                pa, pd_ = final.get(k, (None, None))
                final[k] = (a if a is not None else pa, dp if dp is not None else pd_)
        if d:
            idx[ts] = d
    return sorted(idx), idx, final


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
    tss, idx, final = load_windows()
    if len(tss) < 20:
        print("not enough windows:", len(tss)); sys.exit(1)
    print(f"windows: {len(tss)}  span {tss[0]}..{tss[-1]} ({(tss[-1]-tss[0])//60} min)")
    conn = relate.connect(str(RL))
    # sample prediction windows (skip the last ~20 min so truth windows exist)
    usable = [t for t in tss if t < tss[-1] - 1200]
    step = max(1, len(usable) // N_PRED_WINDOWS)
    pred_windows = usable[::step][:N_PRED_WINDOWS]

    g_tp = g_fp = g_fn = 0          # live graph (both legs live + transfer)
    pd_tp = pd_fp = pd_fn = 0       # point-delay (feeder live vs connector SCHEDULED — no 2nd live leg)
    truth_breaks = 0
    cand_total = 0
    for T in pred_windows:
        overlay_window(conn, idx[T])
        mid = boston_midnight(T)
        for c in conn.execute(CANDIDATES, {"maxc": MAXC}):
            rtB = c["rtB"]
            lead = rtB - T
            if not (LEAD_MIN <= lead <= LEAD_MAX):
                continue
            # truth from each leg's FINAL observed time (unbiased for holds and breaks)
            fa = final.get((c["fa"], c["sid"])); fb = final.get((c["fb"], c["s2id"]))
            if not fa or not fb or fa[0] is None or fb[1] is None:
                continue
            cand_total += 1
            truth = fb[1] < fa[0] + c["mt"]
            truth_breaks += 1 if truth else 0
            pred_g = c["rtB"] < c["rtA"] + c["mt"]                    # uses connector's LIVE departure
            pred_pd = (mid + c["schedB"]) < c["rtA"] + c["mt"]        # uses connector's SCHEDULED departure
            if pred_g and truth: g_tp += 1
            elif pred_g and not truth: g_fp += 1
            elif not pred_g and truth: g_fn += 1
            if pred_pd and truth: pd_tp += 1
            elif pred_pd and not truth: pd_fp += 1
            elif not pred_pd and truth: pd_fn += 1

    def prf(tp, fp, fn):
        p = tp / (tp + fp) if tp + fp else 0.0
        r = tp / (tp + fn) if tp + fn else 0.0
        f = 2 * p * r / (p + r) if p + r else 0.0
        return p, r, f

    gp, gr, gf = prf(g_tp, g_fp, g_fn)
    pp, pr, pf = prf(pd_tp, pd_fp, pd_fn)
    sp, sr, sf = prf(0, 0, truth_breaks)
    print(f"\nprediction windows: {len(pred_windows)}  scored candidate connections: {cand_total}")
    print(f"real breaks (truth): {truth_breaks}")
    print(f"\n{'method':<26}{'P':>8}{'R':>8}{'F1':>8}   (TP/FP/FN)")
    print(f"{'graph, connector LIVE':<26}{gp:>8.3f}{gr:>8.3f}{gf:>8.3f}   ({g_tp}/{g_fp}/{g_fn})")
    print(f"{'graph, connector SCHED':<26}{pp:>8.3f}{pr:>8.3f}{pf:>8.3f}   ({pd_tp}/{pd_fp}/{pd_fn})")
    print(f"{'schedule-only (no graph)':<26}{sp:>8.3f}{sr:>8.3f}{sf:>8.3f}   (0/0/{truth_breaks})")
    print(f"\nGATE: predicting a specific connection break REQUIRES the live transfer graph — "
          f"schedule-only scores 0 of {truth_breaks}. The live graph predicts {gr:.0%} of real breaks "
          f"{LEAD_MIN//60}-{LEAD_MAX//60} min ahead (F1 {gf:.3f}). (Both live rows traverse the graph; "
          f"'connector SCHED' vs 'LIVE' just differ on whether the 2nd leg uses its live prediction.)")


if __name__ == "__main__":
    main()
