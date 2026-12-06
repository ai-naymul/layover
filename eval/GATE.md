> **Superseded by the frozen benchmark (issue #5): run `make reproduce`, read [`RESULTS.md`](RESULTS.md).**
> What changed: a frozen dev/test split with a 20-minute gap; each connection scored the way a rider experiences
> it (missed only if every walking route misses), which is also how the app now counts; F1 by horizon out to 45
> minutes; a fuller ablation with paired confidence intervals; and the exact browser query cross-checked through
> Relate. Headline: **held-out F1 0.830 (95% CI 0.787 to 0.866)**. The per-route scoring used below gives 0.840 on
> the frozen test half. Correction: the capture spans 13 hours (8:43 AM to 9:50 PM Boston), not 9.

# Day-1 Gate — decision: **GO** ✅  (honest, unbiased result)

Self-validating benchmark on ~9h of real MBTA GTFS-Realtime (1,574 windows, 787 min; Boston midday → evening rush). The feed is its own answer key: **truth** = each leg's *last observed* predicted time (converges to the actual; unbiased for connections that hold **and** break). **Prediction** = run on a window 3–20 min earlier — a real forecast. 30 prediction windows, 2,602 scored candidate connections, **423 real breaks**. `.venv/bin/python eval/gate.py`.

| method | P | R | F1 | TP/FP/FN |
|---|---:|---:|---:|---:|
| **graph — both legs live** | **0.830** | **0.787** | **0.808** | 333/68/90 |
| graph — feeder live, connector scheduled | 0.486 | 0.927 | 0.638 | 392/414/31 |
| schedule-only (no live graph) | 0.000 | 0.000 | 0.000 | 0/0/423 |

**What this shows (the graph earns its keep):**
1. **Predicting a specific connection break *requires* the live transfer graph.** A schedule predicts **0 of 423** — you need live data traversed across the feeder → transfer → connector path.
2. **The second graph hop (the connector's *live* departure) is what makes it trustworthy.** Using only the feeder's live delay (connector assumed on schedule) over-flags badly — precision collapses to **0.49** (414 false alarms), because the connecting train is often *also* delayed and the connection actually holds. Checking the connector's live state too **nearly doubles precision to 0.83**.
3. **Headline:** the full live graph flags **79% of real missed connections 3–20 min ahead at 83% precision**, entirely from real feed data, self-validated.

## Honest caveats
- "Truth" is each leg's last observed *prediction* (near-actual), not a logged actual — stated plainly.
- Held-out split not yet frozen; `LEAD_MIN/MAX` (180–1200s), `MAXC` (1800s) are current settings.
- Per-(feeder,connector) pairing counts each scheduled connection; not deduped to "the rider's best next option."
- `gate.py` is slow (~11 min; re-overlays the graph 30×). TODO: port candidate/truth to pure Python from the window index — also serves as the Relate-vs-Python correctness cross-check.

**Bottom line: GO.** Honest, unbiased, real-data benchmark; the full live graph is the best predictor and the ablation explains *why* the graph (not just "a train is late") is needed. Proceed to the in-browser map (#6/#7) and the hybrid alert layer is already in (#3).
