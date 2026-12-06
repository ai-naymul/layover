"""Ablation: which part of the graph earns its keep?

Every method scores the same candidate connections on the frozen test half (3-20 minutes ahead).
The F1 gap to Layover comes with a 95% interval from a paired bootstrap over prediction windows.

Run: .venv/bin/python eval/ablation.py
"""
from __future__ import annotations
import statistics
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import benchlib as B

SEEDS = 20


def path_level(b: dict) -> dict:
    """The older per-route scoring (eval/GATE.md) for continuity: each timetable-feasible route
    counted on its own, without the every-route rule."""
    tp = fp = fn = 0
    for w in b["windows"]:
        if w["split"] != "test":
            continue
        for c in B.connections(b, w, lead=None):
            for p in c["paths"]:
                if not p["sched_ok"] or p["fa"] is None or p["fd"] is None:
                    continue
                if not (B.BENCH_LEAD[0] <= p["rd"] - c["T"] <= B.BENCH_LEAD[1]):
                    continue
                t, pr = p["fd"] < p["fa"] + p["mt"], p["rd"] < p["ra"] + p["mt"]
                tp += pr and t; fp += pr and not t; fn += t and not pr
    return dict(zip(("p", "r", "f1"), B.prf(tp, fp, fn)), tp=tp, fp=fp, fn=fn)


def report() -> str:
    b = B.load()
    test, dev = B.labeled(b, "test"), B.labeled(b, "dev")
    base = B.score(test, "live")
    out = [
        "## Ablation",
        "",
        f"Same {len(test):,} candidate connections on the test half for every method (3 to 20 minutes ahead). "
        "The last column is how far each method falls short of Layover, with a paired 95% interval.",
        "",
        "| method | what it knows | precision | recall | F1 test | F1 dev | F1 gap to Layover (95% CI) |",
        "|---|---|---:|---:|---:|---:|---|",
    ]
    for m, (name, knows) in B.METHODS.items():
        s, d = B.score(test, m), B.score(dev, m)
        if m == "live":
            gap = "n/a"
            name = f"**{name}**"
        else:
            lo, hi = B.paired_delta(test, "live", m)
            gap = f"{base['f1'] - s['f1']:+.3f} ({lo:+.3f} to {hi:+.3f})"
        out.append(f"| {name} | {knows} | {s['p']:.3f} | {s['r']:.3f} | {s['f1']:.3f} | {d['f1']:.3f} | {gap} |")

    shuffled = [B.score(test, "live_shuffled", B.shuffled_walks(b, seed)) for seed in range(SEEDS)]
    f1s = [s["f1"] for s in shuffled]
    beat = sum(f >= base["f1"] for f in f1s)
    lo, hi = B.paired_delta(test, "live", "live_shuffled", walks2=B.shuffled_walks(b, 0))
    pl = path_level(b)
    out += [
        "",
        "### Control: same graph, transfer walk times shuffled",
        "",
        f"Keep every TRANSFER edge but deal its walk time out at random ({SEEDS} seeds). If the edges' real data did not "
        f"matter, this would score like Layover. F1 {statistics.mean(f1s):.3f} on average "
        f"(sd {statistics.stdev(f1s):.3f}, range {min(f1s):.3f} to {max(f1s):.3f}); {beat} of {SEEDS} shuffles reach Layover's {base['f1']:.3f}. "
        f"Gap for seed 0: {base['f1'] - f1s[0]:+.3f} ({lo:+.3f} to {hi:+.3f}).",
        "",
        "### What the ablation says",
        "",
        "- **A timetable cannot see a missed connection at all.** Every candidate works on paper, so timetable-only finds none.",
        "- **The second leg is what makes a warning trustworthy.** Using only the feeder's delay raises far more false alarms; "
        "checking the connecting train's live departure as well, one hop further along the graph, is what lifts precision.",
        "- **The walk times on the TRANSFER edges carry real information.** Replacing them with a geometry estimate, with zero, "
        "or with shuffled values all score lower.",
        "- **The alert search is not part of this prediction.** Alerts feed the search tab (vector + graph), not the cascade, "
        "so we make no claim that alert text improves missed-connection accuracy.",
        "",
        f"For comparison with the earlier gate (eval/GATE.md), which scored each walking route separately rather than each "
        f"connection: on this frozen test half that per-route scoring gives F1 {pl['f1']:.3f} "
        f"(precision {pl['p']:.3f}, recall {pl['r']:.3f}, {pl['tp']} / {pl['fp']} / {pl['fn']}).",
    ]
    return "\n".join(out)


if __name__ == "__main__":
    print(report())
