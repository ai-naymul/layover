"""How well does Layover predict missed connections? The Saturday 5 December benchmark.

The day is split in time: dev = morning and midday, test = afternoon and evening, with a 20-minute gap. The split
is retrospective (an earlier gate script looked at the whole day before it was frozen), so it is reported as
such; the clean held-out test is the pre-registered weekday (eval/PREREGISTRATION.md).

Primary unit: each (feeder, connector) train pair scored once, at the first window in which it is a candidate
3-20 minutes ahead; 95% interval by bootstrap over late (feeder) trains. Per-window scoring is shown for continuity.

Run: .venv/bin/python eval/holdout.py
"""
from __future__ import annotations
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import benchlib as B

BUCKETS = [(180, 300), (300, 600), (600, 900), (900, 1200), (1200, 1800), (1800, 2700), (2700, 3600)]
MARGINS = [("under 1 minute", 0, 60), ("1 to 5 minutes", 60, 300), ("5 minutes or more", 300, 10 ** 9)]


def hm(ts):
    return datetime.fromtimestamp(ts, B.BOSTON).strftime("%I:%M %p").lstrip("0")


def row(label, rows, cluster):
    s = B.score(rows, "live")
    lo, hi = B.bootstrap_f1(rows, "live", cluster=cluster)
    return (f"| {label} | {len(rows):,} | {s['tp'] + s['fn']} | {s['p']:.3f} | {s['r']:.3f} | **{s['f1']:.3f}** "
            f"({lo:.3f} to {hi:.3f}) | {s['tp']} / {s['fp']} / {s['fn']} |"), s


def describe(b, c):
    p = min((p for p in c["paths"] if p["sched_ok"]), key=lambda p: p["rd"])
    stop = b["stops"].get(p["a"], ["?"])[0]
    live, real = B.margins(c)
    return (f"| {hm(c['T'])} | {c['feeder']} to {c['connect']} at {stop} | {round(c['lead'] / 60)} min "
            f"| {B.mmss(live)} | {B.mmss(real)} |")


def report(path=B.FROZEN) -> str:
    b = B.load(path)
    m = b["meta"]
    test, dev = B.labeled(b, "test", once=True), B.labeled(b, "dev", once=True)
    test_w = B.labeled(b, "test")
    t_row, s = row("**test** (afternoon and evening), pairs once", test, "feeder")
    d_row, sd = row("dev (morning and midday), pairs once", dev, "feeder")
    w_row, _ = row("test, every window (as first published)", test_w, "window")
    cr = [c for c in test if "commuter_rail" in c["modes"]]
    c_row, _ = row("test, commuter-rail connections only", cr, "feeder")
    unmatched = sum(m.get("unmatched_trip_snapshots", {}).values())
    lines = ", ".join(m.get("routes_scored", {}))
    out = [
        "## Saturday 5 December: retrospective split",
        "",
        f"{m['capture_snapshots']:,} MBTA GTFS-Realtime snapshots, {hm(m['capture_start'])} to {hm(m['capture_end'])} Boston time, "
        f"one prediction window every {m['every_s'] // 60} minutes. Scored lines: {lines}. "
        f"Rail trips the timetable did not know were left out and counted ({unmatched:,} trip-snapshots, almost all Green "
        "Line), so this benchmark has no Green Line connections. Truth is each stop's last predicted time in the capture "
        "(the feed's final word); this capture has no vehicle positions. A connection counts as missed only if every "
        "walking route between the two trains misses.",
        "",
        "The split is retrospective: an earlier gate script scored windows across the whole day before the split was "
        "frozen, and nothing is fitted to data, so the test half is not a clean held-out set. The clean test is the "
        "pre-registered weekday in `eval/PREREGISTRATION.md`.",
        "",
        "| scored | connections | really missed | precision | recall | F1 (95% CI) | TP / FP / FN |",
        "|---|---:|---:|---:|---:|---|---:|",
        t_row, d_row, c_row, w_row,
        "",
        f"Each train pair counts once, at the first window in which it is 3 to 20 minutes ahead; intervals resample whole "
        f"late trains, because one late train's connections succeed or fail together. On a Saturday the afternoon half "
        f"breaks more connections ({(s['tp'] + s['fn']) / max(1, len(test)):.0%}) than the morning half "
        f"({(sd['tp'] + sd['fn']) / max(1, len(dev)):.0%}).",
        "",
        "### By horizon (test half, pairs once)",
        "",
        "How far ahead the connecting train leaves, measured from the moment of prediction.",
        "",
        "| horizon | connections | really missed | precision | recall | F1 |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for a, z in BUCKETS:
        rows = B.labeled(b, "test", lead=(a, z - 1), once=True)
        if rows:
            r = B.score(rows, "live")
            tag = "" if z <= B.BENCH_LEAD[1] else " (beyond the headline range)"
            out.append(f"| {a // 60} to {z // 60} min{tag} | {len(rows):,} | {r['tp'] + r['fn']} | {r['p']:.3f} | {r['r']:.3f} | {r['f1']:.3f} |")
    out += ["", "### By predicted margin (test half, pairs once)", "",
            "How close the call was: the best route's predicted slack, either side of zero.", "",
            "| predicted margin | connections | precision | recall | F1 |", "|---|---:|---:|---:|---:|"]
    for label, lo, hi in MARGINS:
        rows = [c for c in test if lo <= abs(B.margins(c)[0]) < hi]
        if rows:
            r = B.score(rows, "live")
            out.append(f"| {label} | {len(rows):,} | {r['p']:.3f} | {r['r']:.3f} | {r['f1']:.3f} |")

    fns = [c for c in test if c["truth"] and not B.predicts(c, "live")]
    fps = [c for c in test if B.predicts(c, "live") and not c["truth"]]
    near = lambda c: abs(B.margins(c)[1]) <= 60
    med = lambda xs: sorted(xs)[len(xs) // 2] if xs else 0
    late_feeder = sum(B.leg_errors(c)[0] > 30 for c in fns)
    late_conn = sum(B.leg_errors(c)[1] > 30 for c in fps)
    out += [
        "",
        "### Where it goes wrong (test half, pairs once, 3 to 20 minutes)",
        "",
        f"- **{len(fns)} missed connections it did not predict.** {sum(map(near, fns))} were really missed by a minute or less. "
        f"In {late_feeder} of the {len(fns)}, the feeder arrived later than its prediction "
        f"(median {B.mmss(med([B.leg_errors(c)[0] for c in fns])).lstrip('+')} later).",
        f"- **{len(fps)} false alarms.** {sum(map(near, fps))} were really made with a minute or less to spare. "
        f"In {late_conn} of the {len(fps)}, the connecting train left later than its prediction "
        f"(median {B.mmss(med([B.leg_errors(c)[1] for c in fps])).lstrip('+')} later"
        + (f", up to {round(max(B.leg_errors(c)[1] for c in fps) / 60)} minutes)." if fps else ")."),
        "- The prediction is two MBTA predictions and a walk time combined: when the MBTA's own forecast for either train "
        "is wrong, so is Layover. Close calls are where that shows (table above).",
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
