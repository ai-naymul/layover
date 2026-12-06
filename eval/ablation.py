"""Ablation: what does each piece of information add?

Every method scores the same candidate connections on the Saturday test half (each train pair once, 3-20 minutes
ahead). The F1 gap to Layover comes with a 95% interval from a paired bootstrap over late (feeder) trains.

These are sensitivity checks. Truth uses the TRANSFER edges' own walk times, so the walk-time rows measure how much
the answer depends on those times, not whether they are physically right. And the comparison is about information,
not about databases: the same rule computed as a plain join (eval/benchlib.py does exactly that) gives the same
answer, which eval/crosscheck.py checks against the Relate query.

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
    """The first published per-route scoring (the day-one gate, commit 342375c), for continuity: each timetable-feasible route counted
    on its own, every window, without the every-route rule."""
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


def report(path=B.FROZEN) -> str:
    b = B.load(path)
    test, dev = B.labeled(b, "test", once=True), B.labeled(b, "dev", once=True)
    base = B.score(test, "live")
    out = [
        "## Ablation (Saturday test half)",
        "",
        f"Same {len(test):,} candidate connections for every method, each train pair once, 3 to 20 minutes ahead. The last "
        "column is how far each method falls short of Layover, with a paired 95% interval over late trains.",
        "",
        "| method | what it knows | precision | recall | F1 test | F1 dev | F1 gap to Layover (95% CI) |",
        "|---|---|---:|---:|---:|---:|---|",
    ]
    for m, (name, knows) in B.METHODS.items():
        s, d = B.score(test, m), B.score(dev, m)
        if m == "live":
            gap, name = "n/a", f"**{name}**"
        else:
            lo, hi = B.paired_delta(test, "live", m, cluster="feeder")
            gap = f"{base['f1'] - s['f1']:+.3f} ({lo:+.3f} to {hi:+.3f})"
        out.append(f"| {name} | {knows} | {s['p']:.3f} | {s['r']:.3f} | {s['f1']:.3f} | {d['f1']:.3f} | {gap} |")

    f1s = [B.score(test, "live_shuffled", B.shuffled_walks(b, seed))["f1"] for seed in range(SEEDS)]
    beat = sum(f >= base["f1"] for f in f1s)
    const = B.score(test, "live_constant")
    clo, chi = B.paired_delta(test, "live", "live_constant", cluster="feeder")
    pl = path_level(b)
    out += [
        "",
        "### Control: the same transfer graph, walk times shuffled",
        "",
        f"Every TRANSFER edge kept, its walk time dealt out at random ({SEEDS} seeds): F1 {statistics.mean(f1s):.3f} on "
        f"average (sd {statistics.stdev(f1s):.3f}, range {min(f1s):.3f} to {max(f1s):.3f}); {beat} of {SEEDS} reach "
        f"Layover's {base['f1']:.3f}.",
        "",
        "### What this does and does not show",
        "",
        "- **A timetable cannot see a missed connection.** Every candidate works on paper by definition, so the "
        "timetable row is zero by construction; it is a control, not a competitor.",
        "- **The connecting train's live time is what makes a warning trustworthy.** With only the feeder's delay, "
        f"precision is {B.score(test, 'feeder_late')['p']:.2f}; adding the connector's live departure (the second leg) "
        f"lifts it to {base['p']:.2f}.",
        f"- **The per-transfer walk times add a little.** One walk time for every transfer scores {const['f1']:.3f}, "
        f"{base['f1'] - const['f1']:.3f} below Layover (interval {clo:+.3f} to {chi:+.3f}). This measures sensitivity to "
        "the walk-time model, not its physical accuracy.",
        "- **This is about information, not a database.** The rule is a join over two trains and a transfer; "
        "`eval/benchlib.py` computes it without Relate, and `eval/crosscheck.py` shows the Relate query returns the "
        "same rows. What Relate adds is where the query runs and what it is combined with, not a different answer.",
        "- **The alert search is not part of this prediction.** It powers the search tab only; we make no claim that "
        "alert text improves missed-connection accuracy.",
        "",
        f"For comparison with the first published numbers (the day-one gate, commit 342375c: each walking route on its own, every window): "
        f"on this test half that scoring gives F1 {pl['f1']:.3f} (precision {pl['p']:.3f}, recall {pl['r']:.3f}).",
    ]
    return "\n".join(out)


if __name__ == "__main__":
    print(report())
