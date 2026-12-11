# Layover

**Which Boston train connections are about to break, what each one costs a rider, and whether holding a train would
help. A [Relate](https://relatedb.ai) graph database works it out in your browser tab, and the same graph is a single
file in this repository.**

**Try it:** [the story, already open](https://ai-naymul.github.io/layover/?at=9:01&open=costliest) or
[the app from the start](https://ai-naymul.github.io/layover/) (no sign-up, no API key).
**Inspect it:** `make setup && make query`.

![At 9:01 AM in the recorded hour: the Red Line train to Alewife reaches Quincy Center 3 seconds after the 9:12 to Greenbush leaves; the next train to Greenbush is at 10:46. A 1-minute hold makes the connection work with 57 seconds to spare, and none of the connections Relate checks breaks.](docs/screenshot.png)

## What it is, and what it is not

- **A decision-support prototype for a control-room dispatcher.** It finds transfers that work on the timetable but
  break on the MBTA's own live predictions, says what each one costs a rider, and screens a hold of the connecting
  train against the connections Layover plans to and from that train in the next hour: what it fixes, what it breaks,
  and how far to trust the margin.
- **It never acts on a train.** A person decides; holds are tested in the graph and rolled back. It has not been
  validated with a working dispatcher.
- **Its accuracy comes from the MBTA's predictions.** Layover joins them through the network; it does not improve
  them. The board's own warnings: about 3 in 4 came true on the recorded weekday (precision 0.752), close calls
  under a minute about half, and the board caught about half of the real misses it plans for (recall 0.465,
  [eval/POLICY.md](eval/POLICY.md)): it favours fewer, surer warnings. The underlying rule, pre-registered: almost
  9 in 10 warnings came true (precision 0.889) and about 6 in 7 real misses were warned (recall 0.856), F1 **0.872** on
  9,256 connections ([eval/WEEKDAY.md](eval/WEEKDAY.md)).
- **Forecasts are not truth, and holds are checked against what happened.** Arrivals forecast 5 to 10 minutes ahead
  came later than forecast by more than a minute about 1 time in 3, so every hold result says how far to trust its
  margin. Backtested against the recorded times ([eval/HOLDS.md](eval/HOLDS.md)): holds that only work in the forecast
  rescued 43 of 174 connections (25%); holding only when the margin beats the measured forecast error rescued 20 of 34
  (59%), with 3 still missed.
- **The graph's value is following connections, not better predictions:** the walk between platforms, the next train
  that reaches the same place, and the other connections a hold breaks further along the held train's route
  ([what the graph adds to a hold](eval/HOLDS.md)).
- **One city.** One recorded weekday morning (pre-registered), a retrospective Saturday, and live predictions.

## Five minutes, for judges

1. **Open [the story link](https://ai-naymul.github.io/layover/?at=9:01&open=costliest).** It replays Wednesday
   9 December at 9:01 AM and opens the costliest warning: the Red Line train to Alewife misses the 9:12 to Greenbush at
   Quincy Center by 3 seconds, and the next train to Greenbush is at 10:46. "How Relate found it" shows the trains,
   platforms and walk the query returned.
2. **Press Hold 1 min.** "Works 57 s to spare · Breaks none of 7 checked · Saves a 93-min wait". Relate checked the
   connections to and from that train in the next hour. Then: "Re-check before holding. Later that morning about 4 in
   10 arrivals forecast 8 min ahead came more than 57 s late. Re-check at 9:03."
3. **Press play** (the replay runs to 10:00, past the last forecast, so warnings can resolve). At 9:37 it resolves: it
   came true, and in the recording the rider was 7 min 24 s short: the Red train arrived eight minutes later than
   forecast.
   Press the hold again: "this hold would not have been enough". Nothing is revealed before the replay gets there.
4. **Then open [the same three seconds at North Station](https://ai-naymul.github.io/layover/?at=9:01&open=NorthFall26WKDYBase-882174-3012,77745426).**
   In the same 9:00 forecast a Lowell commuter train is 3 seconds short for a Green E train. A 1-minute hold works here
   too, but Relate follows the held train on to Park Street and finds two connections it would break, to save a rider
   3 minutes. A check of the one pair cannot see that.
5. **Alerts:** type "elevator Back Bay" (the graph resolves the station and returns its elevator outage), or pick an
   example, which uses Relate's vector and full-text search fused in one `SEARCH`. **Query:** any read-only Cypher
   against the graph in the tab. **Live now:** the MBTA's current predictions, refreshed every 30 seconds.
6. **In a clone:** `make setup`, then `make query` and `make cypher` open the committed graph `data/layover.rl`;
   `make reproduce` regenerates every report in `eval/`. [`docs/agent-brief.md`](docs/agent-brief.md) runs an AI agent
   on the same file as a bounded dispatcher's analyst, with the recorded outcomes hidden while it decides.

## Use case

On Wednesday 9 December an Orange Line train was due at Downtown Crossing at 8:29 AM, and a Green-D train to
Riverside was due to leave Park Street at 8:36 AM, with 5 minutes 23 seconds to walk between them. On the timetable
that connection works. The 8:30 AM feed predicted the Orange train at 8:30:27, 87 seconds late, and the Green-D
departure at 8:35:27: the rider would miss it by 23 seconds. The next train to Riverside was predicted at 8:43:37.

Layover is for operations staff watching transfers, primarily a control-centre dispatcher. Live mode shows the
transfers about to break and the next chance for each destination. The hold what-if tests a decision: if this train
waits one minute, which connections become feasible and which become infeasible? Eligibility is fixed before
changing times, so leaving the display's delay limit or forecast horizon cannot count as a save. Recorded hours show how far
to trust the warnings, with each warning checked against observed times where both exist, otherwise final predictions. If a deciding
arrival or departure differs by more than 120 seconds between observed and final times, the app calls the outcome
"disputed" and shows both times. Observed departures at a train's first stop are especially unreliable. The result counts train-to-train
connections, not passengers: the data has no ridership. Riders benefit when staff can preserve a connection;
planners can review recurring trouble spots in the recordings.

The relationships that matter are the ones a timetable cannot express on its own: which platform you can walk to from
which, and how long that takes; which trains stop at each platform, on the timetable and as predicted; which platforms
belong to the same station; and which stops and lines a service alert names.

## How it uses Relate

**Mode: single file and in-browser.** The same schema and the same Cypher files run in both places.

| where | Relate | store |
|---|---|---|
| your browser tab (the app) | `@relate/relate-wasm` 1.5.0 in a Web Worker | `opfs://layover`, a file in the browser's private storage, so a reload reopens the graph instead of rebuilding it; in memory where that storage is unavailable |
| Live now in your browser | `@relate/relate-wasm` 1.5.0 in the same Web Worker | a separate in-memory WASM store, rebuilt every 30 seconds from the MBTA API; the recorded OPFS store and `data/layover.rl` are unchanged |
| this repository | `relate-db` 1.5.0 (Python) | `data/layover.rl`, a single file (about 18 MB) you can open read-only with `make query` or `make cypher` |

All modes open their store with Relate's `hybrid-search` preview opt-in, for the alert search below.

The web build runs those same queries to generate the first forecast and a cache of timetable plans.
The map and first count can appear while the worker opens its writable graph; the tab then runs the opening forecast
again itself and says whether the result matched the build's. The cache is fingerprinted
from the full payload, queries and engine code; it contains no hand-maintained results. Remaining forecasts
run one at a time when idle, with reader requests first, and pause during playback or while the tab is hidden.
Hold comparisons are requested only when the Holds to decide view is open.

**Why this mode.** The app needs a graph that changes while you watch: every 10 minutes of replay, the feed's new
predictions are written onto the `STOPS_AT` edges and the missed-connection query runs again, so the count moves the
way the forecast moved that day. Running Relate in the tab means no server to deploy and nothing for a judge to
install to see it work. The single file is the same graph at the start of the replay, for anyone who wants to inspect
it without a browser.

**What the graph models.**

```
(:Line)<-[:ON]-(:Trip)
  -[:STOPS_AT {
    seq, sa, sd, ra, rd, fa, fd, oa, od
  }]->(:Stop)-[:AT]->(:Station)
(:Stop)-[:ON_LINE]->(:Line)
(:Stop)-[:TRANSFER {min_time}]->(:Stop)
(:Trip)-[:PLANS {
  a, b, walk, seq_a, seq_b, sa, sd
}]->(:Trip)
(:Alert {
  header, effect, active_from, active_to,
  embedding
})-[:AFFECTS]->(:Stop) / (:Line)
```

Indexes: a vector index on `Alert.embedding` (filtered by the alert's active period) and a full-text index on
`Alert.header` ([`build/8_alert_index.cypher`](web/src/cypher/build/8_alert_index.cypher)).

`sa`/`sd` are the timetable's arrival and departure, `ra`/`rd` the feed's predictions, all in Unix seconds.
`fa`/`fd` are final predictions and `oa`/`od` are observed times, when present.
`TRUTH_AT` edges hold every recorded stop's final and observed times, including platforms absent from the
train's timetable. `TRANSFER` edges and their walk times come from the MBTA's `transfers.txt`. The Wednesday hour
holds 20 lines, 256 stations, 488 stops, 833 trains, 425 transfers and 65 alerts (62 in force at 8:30 AM).
Each `STOPS_AT` also carries `rest`, the stations the train still calls at after that stop, for the next-chance search.

**The queries** (all in [`web/src/cypher/`](web/src/cypher/)):

- [`build/6_stop_plans.cypher`](web/src/cypher/build/6_stop_plans.cypher): Relate builds `PLANS` relationships once
  from the timetable: the first train a rider could catch to each destination, whatever its line (equal departures
  break by trip ID); it becomes a planned connection only if it is on another line and goes somewhere the feeder does
  not. If the first train is on the rider's own line, that is the plan and Layover does not warn about it. They
  persist in OPFS.
- [`missed.cypher`](web/src/cypher/missed.cypher): each forecast checks predictions along those planned connections.
  A `NOT EXISTS` checks that every walking route between the trains misses. Missing departure predictions use the
  timetable only at the train's origin; feeders more than 15 minutes late are listed separately. A `COLLECT` finds the
  rider's next chance: the next train on any line, from a platform they can walk to, that calls at the missed train's
  next station and its last one (so a Green C train to Government Center counts for a missed Green B, and a train on
  another branch never does). The cost is the gap between the missed departure and that train's, as clock times.
  The benchmark scores every pair (`$all`) directly from stop events, as pre-registered.
- [`hybrid.cypher`](web/src/cypher/hybrid.cypher): Relate's hybrid search over the alerts in force at the replay
  time. One `SEARCH ... COMBINE (VECTOR INDEX ..., FULLTEXT INDEX ...) USING WRRF` ranks them by meaning and by their
  words and fuses the two rankings; the query then hops from each alert to the stops it names and across `TRANSFER`
  edges to other lines' trains leaving there in the next hour. The words matter: asked about an elevator out of
  service, the vector alone ranks three escalator outages first; fused with the full-text index, real elevator outages
  come first. `COMBINE` is a Relate 1.5 preview feature, switched on for this store with the `hybrid-search` opt-in.
  Questions mentioning a transfer station put alerts with transfers to another line first using Cypher graph
  connectivity, then search score; this reranking is labelled in the results. The first example is
  "elevator out of service at a transfer station", whose top weekday result reaches 36 other-line trains.
  A question you type runs [`words.cypher`](web/src/cypher/words.cypher), the same query on the full-text index
  alone.
- [`outcome.cypher`](web/src/cypher/outcome.cypher): the every-route rule on observed times when both exist,
  otherwise final predictions. It returns the outcome and the walking route that decided it from the store itself.
  A miss is confirmed only when every walk the timetable allows between the two trains has recorded truth; otherwise
  the outcome is unknown, unless a route with known times shows the rider made it.
  Deciding events with observed and final times more than 120 seconds apart are disputed, with both times and an
  origin-departure reliability explanation. This affects the app and `make query`, not the benchmark.
- [`hold.cypher`](web/src/cypher/hold.cypher): the dispatcher's what-if. It delays one train from the transfer
  onwards. `hold_cohort.cypher` freezes every eligible planned pair involving the train in the warning's forecast,
  including initially feasible pairs and riders already walking whose train has not left, so the warning you opened
  is always in its own cohort. `hold_feasibility.cypher` compares each pair's best walking route before and
  after the hold. Saved means infeasible became feasible; broken means feasible became infeasible. The pre-hold
  display eligibility and one-hour forecast horizon are never reapplied to the changed times. The live graph and
  MCP tool use the same queries. Holds restore the forecast afterwards.

**Is a graph needed for this?** The core rule is a join over two trains and a transfer, and a plain Python version of
it ([`eval/benchlib.py`](eval/benchlib.py)) gives the same answer: [`eval/crosscheck.py`](eval/crosscheck.py) runs
`missed.cypher` through Relate on 72 frozen prediction windows and matches the Python rule in all 72, the same
1,979 missed connections to the second. What the graph adds is everything around the rule: the every-route check,
the journey test over both trains' remaining stops, the destination-correct next chance found by walking the
transfers, alerts linked to the stops they name and on to other lines, the what-if that writes to the graph and asks
again, and a Query tab where you can ask your own questions of the same graph.
[`eval/HOLDS.md`](eval/HOLDS.md) measures the part a single-pair check cannot see: of 375 holds in the demo hour that make a warned
connection feasible, 29 (8%) break another modelled connection, every one of them at a later station on the
held train's route.

## Setup and run

You need Python 3.9 or newer, Node 18 or newer, `make` and `git`. No API key. Tested with Python 3.9.6 and 3.14 and
Node 22 on macOS.

```bash
git clone https://github.com/ai-naymul/layover && cd layover
make setup       # a Python venv with relate-db 1.5.0, and the web app's npm packages
make query       # open data/layover.rl read-only and print the missed connections at 8:30 AM
make cypher      # interactive read-only Cypher prompt against the same file (Ctrl-D to leave)
make alerts      # hybrid alert search using a recorded example vector
make web         # run the server at http://localhost:4173; stop with Ctrl-C
make reproduce   # regenerate every report in eval/ from the committed files (about 20 minutes)
make test        # rule tests, and the browser's Cypher files run under Node
```

At the 8:30 AM snapshot the graph finds 251 missed train pairs across the timetable. The headline counts only
connecting departures after now and within 20 minutes, using predictions or the labelled origin-only timetable
fallback. The headline also states how many warnings the 15-minute feeder limit leaves out. The running-late summary reads
the underlying predicted stop events, including excluded trains. The board's "Next 20 minutes", costly count, summary's costliest example and timeline marks share that
window, including departures forecast after the replay ends. The timeline extends to include those marks;
the replay clock itself stops at the recorded hour. Departed connectors appear in an "Already lost" note. The summary's example never comes from history or
beyond that window, and timetable times say "timetable, no prediction yet". `make query` prints:

```
data/layover.rl: 251 missed connections predicted by the 8:30 AM feed (303 transfer routes, timing varies, web/src/cypher/missed.cypher)

   8:29 AM         Green-D -> Green-E          at Government Center      short 0:28  next train to Medford/Tufts: Green-E 8:37 AM, +6 min (predicted); came true
   8:30 AM         Green-D -> Green-E          at Lechmere               short 2:54  next train to Medford/Tufts: Green-E 8:40 AM, +10 min (predicted); came true
   ...
   8:31 AM             Red -> Green-B          at Park Street            short 3:31  next train to Government Center: Green-C 8:35 AM, +4 min (predicted); came true
   ...
```

**In the app:** press play (or Space) to replay the morning, 8:30 to 10:00, in a minute, or drag the timeline. Each bar
on the timeline is the number of connections at risk at that moment, the count in the top bar; hover one to read it. Switch between
*Timetable*, *Recorded* and *Live now* to compare the recorded timetable and predictions, or watch current
predictions. Live now uses a separate graph; play and scrubbing are off while its Boston clock advances. Open a row
to see the timetable, prediction and next chance, and to hold the connecting train for 30, 60 or 120 seconds.
Recorded rows also show came true, false alarm, disputed or pending outcomes. History keeps one lifecycle per
train pair, from the last forecast before its moment, even when later snapshots move that moment. A selected row
stays open across a seek while the next snapshot loads. On phones the sheet opens with the first actionable row
visible, before the longer replay context. Live hold buttons are available only before the connecting departure,
with a "decide by" deadline. The *Alerts* tab runs hybrid search on recorded example questions
or full-text search on your own words. The *Query* tab always uses the recorded graph and lights up any station
a result names.

## Use it from an AI agent

[`core/mcp_server.py`](core/mcp_server.py) is an MCP server that gives an agent the committed graph as context: the
schema, the missed connections with each one's next chance and the basis (predicted or timetable) of every time,
alert search joined to the stations it names, read-only Cypher, a what-if that holds a train inside a Relate
transaction and rolls back, and `dispatcher_brief`, which compares no hold with 30 s, 1 min and 2 min holds for the
most urgent decisions: what each makes feasible and with what margin, what it breaks and where, and alerts that affect
the walk. With `--no-outcomes` the server works on a copy with every recorded outcome removed, so an agent decides
without seeing what happened; `--forecast 9:00` builds the same graph at another recorded forecast.

[`docs/agent-brief.md`](docs/agent-brief.md) is the brief a bounded dispatcher's analyst gets: propose, never act;
abstain when the margin is thin, when forecasts that far ahead too often run later than the margin, when a hold breaks
another connection or when an alert affects the walk. [`docs/agent.md`](docs/agent.md) is a recorded session with
Codex as the MCP client at the 9:00 forecast, outcomes hidden: it held nothing and said when to re-check each
candidate. Revealed afterwards, four of those holds would not have been enough and one was not needed; the one that
would have rescued a connection it declined because an escalator outage affected that walk.

```bash
.venv/bin/pip install -r requirements-agent.txt      # Python 3.10 or newer
claude mcp add layover -- .venv/bin/python core/mcp_server.py --no-outcomes --forecast 9:00
```

## Where the data lives

| path | what it is |
|---|---|
| `data/layover.rl` | the persistent Relate store: the graph at 8:30 AM, Wednesday 9 December 2026. `make store` rebuilds it |
| `web/public/demo.json` | the recorded hour the app replays and `make store` builds from: the timetable for those trains, 7 feed snapshots (8:30 to 9:30 AM on Wednesday 9 December 2026), each stop's final prediction, and the alerts in force with their vectors |
| `web/src/cypher/` | every Cypher statement, shared by the app, `core/store.py`, the Node tests and the cross-check |
| `data/bench/weekday-2026-12-09.manifest.jsonl` | published weekday capture manifest, with feed timestamps, byte counts and SHA-256 hashes |
| `data/bench/weekday-2026-12-09.json.gz` | the pre-registered weekday benchmark: 20 prediction windows, observed times and final predictions |
| `data/bench/saturday-2026-12-05.json.gz` | the frozen benchmark: 72 prediction windows from 8:43 AM to 9:50 PM |
| `opfs://layover` in your browser | the app's own copy of the graph; clear the site's data to remove it |

The raw weekday feed capture is published in the
[weekday-capture-2026-12-09 release](https://github.com/ai-naymul/layover/releases/tag/weekday-capture-2026-12-09).
The release archive has SHA-256
`194c83a0c0a296572705daf189850da97a527a8302db0b61ac1409946fa074b6`.
Verify that hash, extract the archive into `data/capture/` so the capture is at
`data/capture/weekday-2026-12-09/`, then run `make weekday` and `make demo-data` to rebuild the
weekday benchmark and browser payload (including the Relate store).
The weekday capture's timetable file (`static/MBTA_GTFS.zip`) has SHA-256
`19a319aa57fb8928b3cb04ebb9a0e49f414bf33951a724d508be6accbcfd30d7`
(Winter 2027, version D, published 7 December 2026). `core/capture.py` records a new
one (`make setup-build` installs what it needs).

Run `make demo-data` to export the hour starting at 8:30 AM Boston time on Wednesday 9 December 2026 from
`data/capture/weekday-2026-12-09`, the first full hour of the capture, at the end of the morning peak, then run
`make store` automatically. The hour was chosen by rule after the capture stopped early and before looking at
that hour's results; the earlier 5:00 PM rule could not be applied because the capture stopped at 12:32 PM.
The Makefile computes the Unix time using `America/New_York`;
the exporter starts at the nearest trip-updates snapshot at or after that time and requires a full recorded hour.
The payload records the selection rule, capture name and date, and export arguments in `meta`.

Exports also include timetable-only trains departing from the replay's transfer stations in the three hours
after the hour ends, using the service calendar for that date. Their full stop order, destination and scheduled
times let the next-chance query find later trains; they have no live predictions and the query labels their next
chances as timetable times. Alert periods retain the interval containing replay time, or the next interval,
without joining gaps between periods. Vehicle positions supply observed arrival and departure where available.
For a dry run from the released capture:
`.venv/bin/python core/export_web.py --capture data/capture/weekday-2026-12-09 --at 1796823000 --out /tmp/demo.json`,
then `.venv/bin/python core/store.py build --payload /tmp/demo.json --out /tmp/layover.rl` and
`.venv/bin/python core/store.py query --out /tmp/layover.rl`.
When the embedding model cannot be downloaded, `--no-embeddings` allows a development dry run with null
vectors and full-text alert search. It records that omission in `meta`; `make demo-data` always generates vectors.

## How well it works

The pre-registered test is **Wednesday 9 December 2026**, 8:22 AM to 12:32 PM Boston time, with 20 prediction
windows, all test. Each train pair counts once, at its first candidate window 3 to 20 minutes ahead; a miss means
every walking route misses. The primary truth comes from vehicle positions, and the co-primary uses the feed's
final prediction. Intervals resample whole feeder trains.

| weekday truth | connections | really missed | precision | recall | F1 (95% interval) |
|---|---:|---:|---:|---:|---|
| primary, observed times | 9,256 | 2,371 | 0.889 | 0.856 | **0.872** (0.850 to 0.890) |
| co-primary, final predictions | 10,183 | 2,778 | 0.891 | 0.844 | **0.867** (0.844 to 0.887) |

All four pre-registered criteria were met:

1. Primary F1 at least 0.70: **0.872**.
2. Beat feeder delay only with the paired interval above zero: **0.872 vs 0.748**, gap **+0.124**
   (0.105 to 0.146).
3. Beat one walk time for all transfers: **0.872 vs 0.869**. The gap's interval, **-0.005 to +0.010**,
   includes zero, so this small difference is not conclusive.
4. Observed and final-word truth agree on at least 90% of shared pairs: **9,121 of 9,239 (98.7%)**.

A [protocol note](eval/PROTOCOL.md) scores each pair strictly at its first candidate window (17 pairs differ):
9,239 connections, F1 still 0.872. See the full [weekday result](eval/WEEKDAY.md), the [pre-registration](eval/PREREGISTRATION.md),
the [9 December amendment](eval/PREREGISTRATION.md#L7) moving the unstarted Monday capture to Wednesday,
and the [10 December amendment](eval/PREREGISTRATION.md#L17) documenting the early stop before scoring.
The capture covers the tail of the morning peak and midday; it has no evening rush.

Saturday 5 December is the **retrospective** set: an earlier scorer saw the whole day before the split was fixed.
Its truth is the feed's final prediction, with no vehicle positions. Each connection counts once, 3 to 20 minutes ahead:

| Saturday sample or method | connections | really missed | precision | recall | F1 (95% interval) |
|---|---:|---:|---:|---:|---|
| Layover, afternoon and evening (test half) | 1,984 | 368 | 0.792 | 0.818 | **0.805** (0.767 to 0.838) |
| Layover, morning and midday (dev half) | 2,057 | 125 | 0.764 | 0.648 | **0.701** (0.611 to 0.771) |
| feeder train's delay only (test) | 1,984 | 368 | 0.471 | 0.924 | 0.624 |
| one walk time for every transfer (test) | 1,984 | 368 | 0.801 | 0.745 | 0.772 |

The [Saturday result and ablations](eval/RESULTS.md) include every horizon and the errors listed one by one.
The board has a separate retrospective evaluation, [The board's own rule (not pre-registered)](eval/POLICY.md).
It runs the app's actual PLANS and journey filters, origin-only timetable fallback, 15-minute feeder limit and
next-20-minute window over 21 snapshots from 8:22 to 11:42 AM. Each pair counts once. Of 1,414 warnings,
968 came true, 319 were false alarms, 51 were disputed and 76 unknown: precision **0.752**, recall **0.465**
against truly missed planned connections in the sampled window. Close calls under 60 seconds have precision
**0.459**, about half; timetable fallback warnings **0.578**; commuter-rail warnings **0.641**. The board favours
precision: it shows the first planned train to each destination and sets aside feeders over 15 minutes late.
Disputed and unknown outcomes are excluded from precision. See the report for horizon-specific recall and
its denominator. These board results do not replace the pre-registered headline above.

## What it does not do

- **Live outcomes are not known yet.** Live now fetches current MBTA predictions from the reader's browser. Accuracy
  is measured only on recordings, where warnings can be checked against what happened.
- **Live timetable coverage is limited to trips in the current predictions.** Live mode never substitutes a timetable
  departure (the API's window does not show a train's true origin), so both trains need predictions; next chances
  only search trains that have predictions.
- **Same-platform changes are not modelled.** The timetable reader keeps only walks between different platforms, so a
  change between two lines at one shared platform (Green Line branches in the central subway) is not a route. Some
  warnings and hold side effects would change if it were: the North Station example's two Park Street breaks have a
  same-platform fallback at Copley.
- **The hold check is a timing screen, calibrated on the same morning.** The forecast error behind "re-check" was
  measured later the same recorded morning (same trains in part, pooled over lines): a same-day retrospective
  calibration, not a validated model. Collateral connections are checked in the forecast; the backtest checks the
  warned connection against recorded times.
- **Recorded times are accurate to about 10 seconds** (vehicle positions polled every 10 s), and walk times are the
  MBTA's minimums: a 3-second shortfall is a close call, not a precise prediction.
- **Cancellations and skipped stops are not modelled.** The recorded hour has no cancelled trains among the app's
  trains; the feed marks 40 Green Line stop events as skipped, and those stops can still appear as timetable next
  chances. A missing prediction is not evidence that a train is cancelled or will skip a stop.
- **The next chance is the next train to the missed train's next and last stations,** not to a rider's own
  destination, which the data does not have.
- **The Saturday truth is the feed's final prediction** at each stop, because that capture has no vehicle
  positions. The weekday capture records them.
- **Green Line connections are scored on the weekday**, across Green-B, Green-C, Green-D and Green-E.
  They were absent from the Saturday benchmark because those trips did not match its timetable. Added trips
  without timetable times are still counted but excluded from scoring.
- **Truth covers only walking routes that had predictions.** A route absent from the recorded predictions cannot
  be checked against final times.
- **Walk times are the MBTA's** `min_transfer_time`, not measured.
- **Alerts are network context, not step-free routing.** An elevator outage at a warned transfer is shown next to
  the hold; the walk time is not changed by it. The recorded alerts are those captured at 8:26 AM, filtered by their
  active periods.
- **Typed alert questions match words, not meaning.** The example questions' vectors were computed ahead of time, so
  the app downloads no model; a question you type has no vector and uses the full-text index. Named stations are
  resolved in Cypher and restrict typed results to alerts linked there. Live now has no
  vectors and offers typed words search only.
- **Holds are connection-timing scenarios:** only the held train's times change from the chosen stop onwards.
  The cohort and eligibility are fixed on the warning's pre-hold forecast. Ridership and other operations are not
  modelled, including passenger demand, platform capacity, signalling, knock-on delays to other trains or recovery
  time. Saved and broken count feasibility changes, not warnings disappearing from a list.
- **Observed origin departures can be unreliable.** A deciding observed/final difference above 120 seconds produces
  a disputed outcome with both times. Disputed and pending warnings do not count as confirmed misses on the map.
  The benchmark remains exactly the pre-registered rule and truth definitions.
- **No-service hints need known times.** Live now distinguishes no train predictions in the next hour from zero
  missed connections. It shows the next service time only if the live response contains one.
- **One city and two captured days.** The demo replays Wednesday 9 December, 8:30 to 9:30 AM, chosen by
  the Makefile rule above. The earlier Saturday demo hour was picked by hand.

## Data, licences and credits

Code: MIT. MBTA data is provided by MassDOT under the MassDOT Developers License Agreement; Relate is Apache-2.0,
copyright Neo4j, Inc. Details in [`DATA_LICENSES.md`](DATA_LICENSES.md).

Built for the [Relate by Neo4j Hackathon](https://relate.devpost.com/) with Relate 1.5.0, Vite,
`gtfs-realtime-bindings` and `fastembed` (`BAAI/bge-small-en-v1.5`). Written with the help of Claude Code, an AI
coding assistant.
