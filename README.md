# Layover

**Help a control-centre dispatcher spot transfers about to break, test a train hold, and use recorded hours to
see how far to trust the warnings. Riders benefit from fewer missed connections.
A [Relate](https://relatedb.ai) graph in your browser tab works it out.**

**Try it:** https://ai-naymul.github.io/layover/ (no sign-up, no API key; the graph is built in the tab).

![Earlier Saturday replay, before the demo switched to Wednesday 9 December](docs/screenshot.png)

## Five minutes, for judges

1. **Open the app and press play** (40 seconds for the hour). Every 10 minutes of replay, the recorded feed's new
   predictions from one snapshot are written into the graph and Relate counts again: the headline and the board
   change with them. The recorded feed updated every 30 seconds; the replay applies one snapshot every 10 minutes.
2. **Open a row.** The timetable, the prediction and what really happened, side by side; the next train and the
   extra wait. Press *Hold 1 min* to make the connecting train wait and see which connections that saves or breaks.
3. **Alerts tab.** Pick "elevator out of service at a transfer station" (vector and full-text search fused in one
   `SEARCH`), then type your own words.
4. **Query tab.** Run a starter, or your own read-only Cypher, against the graph in the tab.
5. **Live now.** Switch to *Live now* for the MBTA's current predictions, refreshed every 30 seconds. The next
   20 minutes of predicted misses have their next chance and cost; outcomes are not known yet. The recorded hour
   stays available.
6. **In a clone:** `make setup`, then `make query` and `make cypher` open the committed graph `data/layover.rl`, and
   `make reproduce` regenerates the benchmark. [`docs/agent.md`](docs/agent.md) shows an AI agent using the same file.

## Use case

On Wednesday 9 December an Orange Line train was due at Downtown Crossing at 8:29 AM, and a Green-D train to
Riverside was due to leave Park Street at 8:36 AM, with 5 minutes 23 seconds to walk between them. On the timetable
that connection works. The 8:30 AM feed predicted the Orange train at 8:30:27, 87 seconds late, and the Green-D
departure at 8:35:27: the rider would miss it by 23 seconds. The next train to Riverside was predicted at 8:43:37.

Layover is for operations staff watching transfers, primarily a control-centre dispatcher. Live mode shows the
transfers about to break and the next chance for each destination. The hold what-if tests a decision: if this train
waits one minute, which connections does that save and which does it break downstream? Recorded hours show how far
to trust the warnings, with each warning checked against observed times where both exist, otherwise final predictions. The result counts train-to-train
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
| this repository | `relate-db` 1.5.0 (Python) | `data/layover.rl`, a single file (about 7 MB) you can open read-only with `make query` or `make cypher` |

All modes open their store with Relate's `hybrid-search` preview opt-in, for the alert search below.

**Why this mode.** The app needs a graph that changes while you watch: every 10 minutes of replay, the feed's new
predictions are written onto the `STOPS_AT` edges and the missed-connection query runs again, so the count moves the
way the forecast moved that day. Running Relate in the tab means no server to deploy and nothing for a judge to
install to see it work. The single file is the same graph at the start of the replay, for anyone who wants to inspect
it without a browser.

**What the graph models.**

```
(:Line)<-[:ON]-(:Trip)-[:STOPS_AT {seq, sa, sd, ra, rd, fa, fd, oa, od}]->(:Stop)-[:AT]->(:Station)
                                                           (:Stop)-[:ON_LINE]->(:Line)
                                    (:Stop)-[:TRANSFER {min_time}]->(:Stop)
(:Alert {header, effect, active_from, active_to, embedding})-[:AFFECTS]->(:Stop) / (:Line)
```

Indexes: a vector index on `Alert.embedding` (filtered by the alert's active period) and a full-text index on
`Alert.header` ([`build/8_alert_index.cypher`](web/src/cypher/build/8_alert_index.cypher)).

`sa`/`sd` are the timetable's arrival and departure, `ra`/`rd` the feed's predictions, all in Unix seconds.
`fa`/`fd` are final predictions and `oa`/`od` are observed times, when present.
`TRUTH_AT` edges hold every recorded stop's final and observed times, including platforms absent from the
train's timetable. `TRANSFER` edges and their walk times come from the MBTA's `transfers.txt`. The Wednesday hour
holds 20 lines, 256 stations, 488 stops, 833 trains, 425 transfers and 65 alerts in force.

**The queries** (all in [`web/src/cypher/`](web/src/cypher/)):

- [`missed.cypher`](web/src/cypher/missed.cypher): two trains on different lines joined by a transfer, where the
  connection works on the timetable (with time to walk) but the predictions say it is missed. A `NOT EXISTS`
  subquery checks every other walking route between the same two trains, because a rider only misses the connection
  if every route misses. A nested `EXISTS ... NOT EXISTS` keeps only real journeys: the second train must reach a
  station the first one does not (an Alewife-bound Red train has no reason to change to a commuter train for South
  Station). A `COLLECT` subquery then walks from the rider's platform through every transfer they can make to the
  next train to the *same destination*, so a missed Ashmont train is never replaced by a Braintree one: the rider's
  next chance, and so the cost of the miss. The app keeps only the first timetable departure to each destination
  the rider could make, breaking equal departure times by trip ID. A missing departure prediction can use the
  timetable only at the train's origin. Feeders more than 15 minutes late are left out of the app because their
  timetable no longer identifies a planned connection.
  The benchmark scores every pair (`$all`), as it was pre-registered.
- [`hybrid.cypher`](web/src/cypher/hybrid.cypher): Relate's hybrid search over the alerts in force at the replay
  time. One `SEARCH ... COMBINE (VECTOR INDEX ..., FULLTEXT INDEX ...) USING WRRF` ranks them by meaning and by their
  words and fuses the two rankings; the query then hops from each alert to the stops it names and across `TRANSFER`
  edges to other lines' trains leaving there in the next hour. The words matter: asked about an elevator out of
  service, the vector alone ranks three escalator outages first; fused with the full-text index, real elevator outages
  come first. `COMBINE` is a Relate 1.5 preview feature, switched on for this store with the `hybrid-search` opt-in.
  A question you type runs [`words.cypher`](web/src/cypher/words.cypher), the same query on the full-text index
  alone.
- [`outcome.cypher`](web/src/cypher/outcome.cypher): the every-route rule on observed times when both exist,
  otherwise final predictions. It returns the outcome and the walking route that decided it from the store itself.
- [`hold.cypher`](web/src/cypher/hold.cypher): the dispatcher's what-if. It delays one train from the transfer
  onwards, the missed-connection query runs again, and the app reports which connections were saved and which broke.

**Is a graph needed for this?** The core rule is a join over two trains and a transfer, and a plain Python version of
it ([`eval/benchlib.py`](eval/benchlib.py)) gives the same answer: [`eval/crosscheck.py`](eval/crosscheck.py) runs
`missed.cypher` through Relate on 72 frozen prediction windows and matches the Python rule in all 72, the same
1,979 missed connections to the second. What the graph adds is everything around the rule: the every-route check,
the journey test over both trains' remaining stops, the destination-correct next chance found by walking the
transfers, alerts linked to the stops they name and on to other lines, the what-if that writes to the graph and asks
again, and a Query tab where you can ask your own questions of the same graph.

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
make reproduce   # regenerate eval/RESULTS.md and eval/WEEKDAY.md from the frozen files
make test        # rule tests, and the browser's Cypher files run under Node
```

At the 8:30 AM snapshot the app finds 251 missed train pairs across the timetable, including 110 connecting
train departures in the next 20 minutes. `make query` prints:

```
data/layover.rl: 251 missed connections predicted by the 8:30 AM feed (303 transfer routes, timing varies, web/src/cypher/missed.cypher)

   8:29 AM         Green-D -> Green-E          at Government Center      short 0:28  next to Medford/Tufts 8:37 AM, +7 min; came true
   8:30 AM         Green-D -> Green-E          at Lechmere               short 2:54  next to Medford/Tufts 8:40 AM, +10 min; came true
   8:30 AM            Blue -> Green-C          at Government Center      short 3:17  next to Cleveland Circle 8:40 AM, +12 min; unknown
   ...
```

**In the app:** press play (or Space) to replay the hour in 40 seconds, or drag the timeline. Switch between
*Timetable*, *Recorded* and *Live now* to compare the recorded timetable and predictions, or watch current
predictions. Live now uses a separate graph; play and scrubbing are off while its Boston clock advances. Open a row
to see the timetable, prediction and next chance, and to hold the connecting train for 30, 60 or 120 seconds.
Recorded rows also show what really happened. The *Alerts* tab runs hybrid search on recorded example questions
or full-text search on your own words. The *Query* tab always uses the recorded graph and lights up any station
a result names.

## Use it from an AI agent

[`core/mcp_server.py`](core/mcp_server.py) is an MCP server that gives an agent the committed graph as context: the
schema, the missed connections with each one's next chance, hybrid search for recorded example questions
(full-text for other words) joined to the stations it names,
read-only Cypher, and a dispatcher's what-if that holds a train inside a Relate transaction, counts again, and rolls
back. [`docs/agent.md`](docs/agent.md) has two unedited sessions of Claude Code, allowed only those tools. Those sessions use the earlier Saturday store.
A dispatcher can test holds and find downstream connections a hold would break; a rider's assistant can check the next train to the same destination.

```bash
.venv/bin/pip install -r requirements-agent.txt      # Python 3.10 or newer
claude mcp add layover -- .venv/bin/python core/mcp_server.py
```

## Where the data lives

| path | what it is |
|---|---|
| `data/layover.rl` | the persistent Relate store: the graph at 8:30 AM, Wednesday 9 December 2026. `make store` rebuilds it |
| `web/public/demo.json` | the recorded hour the app replays and `make store` builds from: the timetable for those trains, 7 feed snapshots (8:30 to 9:30 AM on Wednesday 9 December 2026), each stop's final prediction, and the alerts in force with their vectors |
| `web/src/cypher/` | every Cypher statement, shared by the app, `core/store.py`, the Node tests and the cross-check |
| `data/bench/weekday-2026-12-09.json.gz` | the pre-registered weekday benchmark: 20 prediction windows, observed times and final predictions |
| `data/bench/saturday-2026-12-05.json.gz` | the frozen benchmark: 72 prediction windows from 8:43 AM to 9:50 PM |
| `opfs://layover` in your browser | the app's own copy of the graph; clear the site's data to remove it |

The raw feed capture behind these files is not in the repository because of its size. `core/capture.py` records a new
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
For a dry run, use `core/export_web.py --out /tmp/demo.json` with a completed development capture, then
`core/store.py build --payload /tmp/demo.json --out /tmp/layover.rl` and `core/store.py query --out /tmp/layover.rl`
with the repository's Python environment.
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

See the full [weekday result](eval/WEEKDAY.md), the [pre-registration](eval/PREREGISTRATION.md),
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
The app adds journey and planned-departure filters, the origin-only timetable fallback and the 15-minute feeder
limit; these are display rules. The benchmark still requires predictions for both trains and scores every pair
with `$all = true`.

## What it does not do

- **Live outcomes are not known yet.** Live now fetches current MBTA predictions from the reader's browser. Accuracy
  is measured only on recordings, where warnings can be checked against what happened.
- **The Saturday truth is the feed's final prediction** at each stop, because that capture has no vehicle
  positions. The weekday capture records them.
- **Green Line connections are scored on the weekday**, across Green-B, Green-C, Green-D and Green-E.
  They were absent from the Saturday benchmark because those trips did not match its timetable. Added trips
  without timetable times are still counted but excluded from scoring.
- **Truth covers only walking routes that had predictions.** A route absent from the recorded predictions cannot
  be checked against final times.
- **Walk times are the MBTA's** `min_transfer_time`, not measured.
- **Typed alert questions match words, not meaning.** The example questions' vectors were computed ahead of time, so
  the app downloads no model; a question you type has no vector and uses the full-text index alone. Live now has no
  vectors and offers typed words search only.
- **The hold what-if is simple:** the held train keeps the extra delay at every later stop, and no other train
  changes. It counts train-to-train connections, not passengers; ridership is not in the data.
- **One city and two captured days.** The demo replays Wednesday 9 December, 8:30 to 9:30 AM, chosen by
  the Makefile rule above. The earlier Saturday demo hour was picked by hand.

## Data, licences and credits

Code: MIT. MBTA data is provided by MassDOT under the MassDOT Developers License Agreement; Relate is Apache-2.0,
copyright Neo4j, Inc. Details in [`DATA_LICENSES.md`](DATA_LICENSES.md).

Built for the [Relate by Neo4j Hackathon](https://relate.devpost.com/) with Relate 1.5.0, Vite,
`gtfs-realtime-bindings` and `fastembed` (`BAAI/bge-small-en-v1.5`). Written with the help of Claude Code, an AI
coding assistant.
