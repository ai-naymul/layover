# Layover

**Replay a recorded hour of the Boston subway and commuter rail, and see which transfers riders miss, what each miss
costs them, and whether the warning came true. A Relate graph in your browser tab works it out.**

**Try it:** https://ai-naymul.github.io/layover/ (no sign-up, no API key; the graph is built in the tab).

![Layover replaying Saturday 5 December, 4:07 PM: 44 missed connections ahead, mostly Orange Line trains running late into Red and Blue at Downtown Crossing and State](docs/screenshot.png)

## Five minutes, for judges

1. **Open the app and press play** (40 seconds for the hour). Every 10 minutes of replay, the recorded feed's new
   predictions are written into the graph and Relate counts again: the headline and the board change with them.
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

On Saturday 5 December an Orange Line train was due at Downtown Crossing at 3:56 PM, and a Red Line train was due
to leave at 4:02, with under three minutes to walk between the platforms. On the timetable that connection works. At
3:55 the MBTA's feed predicted the Orange train at 4:05, almost ten minutes late: the connection was gone, and the
next Red Line train was predicted at 4:11. Riders on that train found out on the platform.

Layover takes the MBTA's own predictions for every train and finds, across the whole network, the connections that
work on paper but are now missed. For each one it says by how much, when the next train on that line leaves the same
station, and later in the replay, whether it really happened. It is built for three people:

- **a rider**, who wants to know before arriving whether to run or wait, and how long the wait is;
- **a dispatcher**, who can ask "if I hold this Red Line train one minute, how many connections does that save, and
  does it break any further along its route?" and get the answer from the graph in under a second;
- **a planner**, who can see where connections break: of the 59 connections the feed said riders would miss during
  this hour, 50 were Orange Line trains, running up to 14 minutes late, into the Red Line at Downtown Crossing or the
  Blue Line at State.

The relationships that matter are the ones a timetable cannot express on its own: which platform you can walk to from
which, and how long that takes; which trains stop at each platform, on the timetable and as predicted; which platforms
belong to the same station; and which stops and lines a service alert names.

## How it uses Relate

**Mode: single file and in-browser.** The same schema and the same Cypher files run in both places.

| where | Relate | store |
|---|---|---|
| your browser tab (the app) | `@relate/relate-wasm` 1.5.0 in a Web Worker | `opfs://layover`, a file in the browser's private storage, so a reload reopens the graph instead of rebuilding it; in memory where that storage is unavailable |
| Live now in your browser | `@relate/relate-wasm` 1.5.0 in the same Web Worker | a separate in-memory WASM store, rebuilt every 30 seconds from the MBTA API; the recorded OPFS store and `data/layover.rl` are unchanged |
| this repository | `relate-db` 1.5.0 (Python) | `data/layover.rl`, a single file (2.2 MB) you can open read-only with `make query` or `make cypher` |

All modes open their store with Relate's `hybrid-search` preview opt-in, for the alert search below.

**Why this mode.** The app needs a graph that changes while you watch: every 10 minutes of replay, the feed's new
predictions are written onto the `STOPS_AT` edges and the missed-connection query runs again, so the count moves the
way the forecast moved that day. Running Relate in the tab means no server to deploy and nothing for a judge to
install to see it work. The single file is the same graph at the start of the replay, for anyone who wants to inspect
it without a browser.

**What the graph models.**

```
(:Line)<-[:ON]-(:Trip)-[:STOPS_AT {seq, sa, sd, ra, rd}]->(:Stop)-[:AT]->(:Station)
                                                           (:Stop)-[:ON_LINE]->(:Line)
                                    (:Stop)-[:TRANSFER {min_time}]->(:Stop)
(:Alert {header, effect, active_from, active_to, embedding})-[:AFFECTS]->(:Stop) / (:Line)
```

Indexes: a vector index on `Alert.embedding` (filtered by the alert's active period) and a full-text index on
`Alert.header` ([`build/8_alert_index.cypher`](web/src/cypher/build/8_alert_index.cypher)).

`sa`/`sd` are the timetable's arrival and departure, `ra`/`rd` the feed's predictions, all in Unix seconds.
`TRANSFER` edges and their walk times come from the MBTA's `transfers.txt`. The Saturday hour holds 19 lines,
205 stations, 361 stops, 245 trains, 227 transfers and 59 alerts in force.

**The queries** (all in [`web/src/cypher/`](web/src/cypher/)):

- [`missed.cypher`](web/src/cypher/missed.cypher): two trains on different lines joined by a transfer, where the
  connection works on the timetable (with time to walk) but the predictions say it is missed. A `NOT EXISTS`
  subquery checks every other walking route between the same two trains, because a rider only misses the connection
  if every route misses. A nested `EXISTS ... NOT EXISTS` keeps only real journeys: the second train must reach a
  station the first one does not (an Alewife-bound Red train has no reason to change to a commuter train for South
  Station). A `COLLECT` subquery then walks from the rider's platform through every transfer they can make to the
  next train to the *same destination*, so a missed Ashmont train is never replaced by a Braintree one: the rider's
  next chance, and so the cost of the miss. The benchmark scores every pair (`$all`), as it was pre-registered.
- [`hybrid.cypher`](web/src/cypher/hybrid.cypher): Relate's hybrid search over the alerts in force at the replay
  time. One `SEARCH ... COMBINE (VECTOR INDEX ..., FULLTEXT INDEX ...) USING WRRF` ranks them by meaning and by their
  words and fuses the two rankings; the query then hops from each alert to the stops it names and across `TRANSFER`
  edges to other lines' trains leaving there in the next hour. The words matter: asked about an elevator out of
  service, the vector alone ranks three escalator outages first; fused with the full-text index, real elevator outages
  come first. `COMBINE` is a Relate 1.5 preview feature, switched on for this store with the `hybrid-search` opt-in.
  A question you type runs [`words.cypher`](web/src/cypher/words.cypher), the same query on the full-text index
  alone.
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
make query       # open data/layover.rl read-only and print the missed connections at 3:55 PM
make cypher      # type your own read-only Cypher against the same file
make web         # build and serve the app at http://localhost:4173
make reproduce   # the benchmark, about 20 s; rewrites eval/RESULTS.md, which should come out unchanged
make test        # rule tests, and the browser's Cypher files run under Node
```

`make query` prints:

```
data/layover.rl: 28 missed connections predicted by the 3:55 PM feed (36 transfer routes, 385 ms, web/src/cypher/missed.cypher)

   3:55 PM          Orange -> Red              at Downtown Crossing      short 1:22  next to Alewife 4:02 PM, +6 min
   3:56 PM            Blue -> Orange           at State                  short 0:29  next to Oak Grove 4:07 PM, +10 min
   3:56 PM    CR-Fitchburg -> Red              at Porter                 short 2:53  next to Alewife 4:05 PM, +9 min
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
schema, the missed connections with each one's next chance, a full-text alert search joined to the stations it names,
read-only Cypher, and a dispatcher's what-if that holds a train inside a Relate transaction, counts again, and rolls
back. [`docs/agent.md`](docs/agent.md) has two unedited sessions of Claude Code, allowed only those tools. As a
dispatcher, it tests twelve holds and finds the cascade the board alone cannot show: holding an Orange Line train at
North Station saves one connection and breaks another at Downtown Crossing. As a rider's assistant, it works out that
the 3:52 PM to New Bedford has already left Quincy Center and how long the wait for the next one is.

```bash
.venv/bin/pip install -r requirements-agent.txt      # Python 3.10 or newer
claude mcp add layover -- .venv/bin/python core/mcp_server.py
```

## Where the data lives

| path | what it is |
|---|---|
| `data/layover.rl` | the persistent Relate store: the graph at 3:55 PM, Saturday 5 December. `make store` rebuilds it |
| `web/public/demo.json` | the recorded hour the app replays and `make store` builds from: the timetable for those trains, 7 feed snapshots (3:55 to 4:55 PM), each stop's final prediction, and the alerts in force with their vectors |
| `web/src/cypher/` | every Cypher statement, shared by the app, `core/store.py`, the Node tests and the cross-check |
| `data/bench/saturday-2026-12-05.json.gz` | the frozen benchmark: 72 prediction windows from 8:43 AM to 9:50 PM |
| `opfs://layover` in your browser | the app's own copy of the graph; clear the site's data to remove it |

The raw feed capture behind these files is not in the repository because of its size. `core/capture.py` records a new
one (`make setup-build` installs what it needs).

## How well it works

A prediction is scored against what the feed itself said once both trains had run. On Saturday 5 December, every
10 minutes from 8:43 AM to 9:50 PM, each connection counted once, 3 to 20 minutes ahead:

| afternoon and evening (test half) | connections | really missed | precision | recall | F1 (95% interval) |
|---|---:|---:|---:|---:|---|
| Layover | 1,984 | 368 | 0.792 | 0.818 | **0.805** (0.767 to 0.838) |
| feeder train's delay only | 1,984 | 368 | 0.471 | 0.924 | 0.624 |
| one walk time for every transfer | 1,984 | 368 | 0.801 | 0.745 | 0.772 |

Checking the connecting train's prediction, the second train in the pattern, is what makes a warning trustworthy:
precision goes from 0.47 to 0.79. Accuracy falls with distance (F1 0.92 three to five minutes ahead, 0.37 at 45 to
60 minutes) and on close calls (0.52 when the predicted margin is under a minute). The intervals resample whole late
trains. Everything, including the misses listed one by one, is in [`eval/RESULTS.md`](eval/RESULTS.md).

This Saturday split is retrospective: an earlier version of the scorer saw the whole day before the split was fixed.
The clean test is a weekday capture with its rules, thresholds and code fixed in advance in
[`eval/PREREGISTRATION.md`](eval/PREREGISTRATION.md) (git tag `prereg-weekday`). Its result will be published here
whether or not it meets them.

## What it does not do

- **Live outcomes are not known yet.** Live now fetches current MBTA predictions from the reader's browser. Accuracy
  is measured only on recordings, where warnings can be checked against what happened.
- **The Saturday truth is the feed's last word**, each stop's final prediction, because that capture has no vehicle
  positions. The weekday capture records them.
- **No Green Line connections are scored in the recording.** The feed's Green Line trips that day are not in the
  timetable, so the rule cannot compare them. The app draws trains without timetable times from their predictions;
  Live now can score Green Line trips when the API provides their schedules.
- **Walk times are the MBTA's** `min_transfer_time`, not measured.
- **Typed alert questions match words, not meaning.** The example questions' vectors were computed ahead of time, so
  the app downloads no model; a question you type has no vector and uses the full-text index alone. Live now has no
  vectors and offers typed words search only.
- **The hold what-if is simple:** the held train keeps the extra delay at every later stop, and no other train
  changes.
- **One city, one recorded Saturday hour** so far. The hour (3:55 to 4:55 PM) was picked by hand, not by a rule.

## Data, licences and credits

Code: MIT. MBTA data is provided by MassDOT under the MassDOT Developers License Agreement; Relate is Apache-2.0,
copyright Neo4j, Inc. Details in [`DATA_LICENSES.md`](DATA_LICENSES.md).

Built for the [Relate by Neo4j Hackathon](https://relate.devpost.com/) with Relate 1.5.0, Vite,
`gtfs-realtime-bindings` and `fastembed` (`BAAI/bge-small-en-v1.5`). Written with the help of Claude Code, an AI
coding assistant.
