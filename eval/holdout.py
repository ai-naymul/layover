"""Held-out result: how well does Layover predict missed connections on the frozen test half?

Headline = the test split, connections whose connecting train leaves 3-20 minutes after the
prediction. Also: the same on the dev half, accuracy by horizon (out to 45 minutes), and the
mistakes themselves, shown first rather than buried.

Run: .venv/bin/python eval/holdout.py
"""
from __future__ import annotations
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import benchlib as B

BUCKETS = [(180, 300), (300, 600), (600, 900), (900, 1200), (1200, 1800), (1800, 2700)]


def hm(ts):
    return datetime.fromtimestamp(ts, B.BOSTON).strftime("%-I:%M %p")




def describe(b, c):
    p = min((p for p in c["paths"] if p["sched_ok"]), key=lambda p: p["rd"])
    stop = b["stops"].get(p["a"], ["?"])[0]
    live, real = B.margins(c)
    return (f"| {hm(c['T'])} | {c['feeder']} to {c['connect']} at {stop} | {round(c['lead'] / 60)} min "
            f"| {B.mmss(live)} | {B.mmss(real)} |")


def report() -> str:
    b = B.load()
    m = b["meta"]
    test, dev = B.labeled(b, "test"), B.labeled(b, "dev")
    s, sd = B.score(test, "live"), B.score(dev, "live")
    lo, hi = B.bootstrap_f1(test, "live")
    dlo, dhi = B.bootstrap_f1(dev, "live")
    out = [
        "## Held-out result",
        "",
        f"Frozen from {m['capture_files']:,} MBTA GTFS-Realtime snapshots ({hm(m['capture_start'])} to {hm(m['capture_end'])} Boston time, "
        f"{(m['capture_end'] - m['capture_start']) // 3600} h). One prediction window every {m['every_s'] // 60} minutes; "
        f"dev = first half, test = second half, {m['embargo_s'] // 60}-minute gap between them. "
        "A connection counts as missed only if every walking route between the two trains misses; truth is each "
        "stop's last observed time in the whole capture.",
        "",
        "| split | windows | connections | really missed | precision | recall | F1 (95% CI) | TP / FP / FN |",
        "|---|---:|---:|---:|---:|---:|---|---:|",
        f"| **test (held out)** | {len({c['T'] for c in test})} | {len(test):,} | {s['tp'] + s['fn']} | {s['p']:.3f} | {s['r']:.3f} "
        f"| **{s['f1']:.3f}** ({lo:.3f} to {hi:.3f}) | {s['tp']} / {s['fp']} / {s['fn']} |",
        f"| dev | {len({c['T'] for c in dev})} | {len(dev):,} | {sd['tp'] + sd['fn']} | {sd['p']:.3f} | {sd['r']:.3f} "
        f"| {sd['f1']:.3f} ({dlo:.3f} to {dhi:.3f}) | {sd['tp']} / {sd['fp']} / {sd['fn']} |",
        "",
        f"The test half holds the evening rush: {(s['tp'] + s['fn']) / len(test):.0%} of its connections really break, "
        f"against {(sd['tp'] + sd['fn']) / len(dev):.0%} in the quieter dev half. Nothing is fitted to data; the horizon "
        f"({B.BENCH_LEAD[0] // 60} to {B.BENCH_LEAD[1] // 60} minutes) and the 30-minute connection limit were set before the test half was scored.",
        "",
        "### Accuracy by horizon (test half)",
        "",
        "How far ahead the connecting train leaves, measured from the moment of prediction.",
        "",
        "| horizon | connections | really missed | precision | recall | F1 |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for a, z in BUCKETS:
        rows = B.labeled(b, "test", lead=(a, z - 1))
        if not rows:
            continue
        r = B.score(rows, "live")
        tag = "" if z <= B.BENCH_LEAD[1] else " (beyond the headline range)"
        out.append(f"| {a // 60} to {z // 60} min{tag} | {len(rows)} | {r['tp'] + r['fn']} | {r['p']:.3f} | {r['r']:.3f} | {r['f1']:.3f} |")

    fns = [c for c in test if c["truth"] and not B.predicts(c, "live")]
    fps = [c for c in test if B.predicts(c, "live") and not c["truth"]]
    near = lambda c: abs(B.margins(c)[1]) <= 60
    late_feeder = sum(B.leg_errors(c)[0] > 30 for c in fns)
    late_conn = sum(B.leg_errors(c)[1] > 30 for c in fps)
    med = lambda xs: sorted(xs)[len(xs) // 2]
    out += [
        "",
        "### Where it goes wrong (test half, 3 to 20 minutes)",
        "",
        f"- **{len(fns)} missed connections it did not predict.** {sum(map(near, fns))} were really missed by a minute or less. "
        f"In {late_feeder} of the {len(fns)}, the feeder arrived later than its prediction "
        f"(median {B.mmss(med([B.leg_errors(c)[0] for c in fns])).lstrip("+")} later): it lost time after the prediction was made.",
        f"- **{len(fps)} false alarms.** {sum(map(near, fps))} were really made with a minute or less to spare. "
        f"In {late_conn} of the {len(fps)}, the connecting train left later than its prediction "
        f"(median {B.mmss(med([B.leg_errors(c)[1] for c in fps])).lstrip("+")} later, up to {round(max(B.leg_errors(c)[1] for c in fps) / 60)} minutes): "
        "a delay the feed had not yet predicted when the prediction was made.",
        "",
        "Slack is the best route's margin: positive means you make the train, negative means you miss it.",
        "",
        "**Missed, not predicted** (largest predicted slack first)",
        "",
        "| predicted at | connection | horizon | predicted slack | real slack |",
        "|---|---|---:|---:|---:|",
        *[describe(b, c) for c in sorted(fns, key=lambda c: -B.margins(c)[0])[:5]],
        "",
        "**False alarms** (largest real slack first)",
        "",
        "| predicted at | connection | horizon | predicted slack | real slack |",
        "|---|---|---:|---:|---:|",
        *[describe(b, c) for c in sorted(fps, key=lambda c: -B.margins(c)[1])[:5]],
    ]
    return "\n".join(out)


if __name__ == "__main__":
    print(report())
