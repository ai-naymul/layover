# An agent using Layover's graph as context

A recorded session, unedited: Claude Code (`claude-opus-5-5`) run headless from an empty folder with **only** the four
tools of [`core/mcp_server.py`](../core/mcp_server.py) allowed, every built-in tool (shell, files, web) blocked. The
server opens `data/layover.rl` read-only, so everything below comes from the committed graph. Tool results are
shortened to their first lines here; the questions and the answer are as the agent wrote them.

The agent found a Relate quirk along the way (see its answer): `datetime({epochSeconds: x})` returns the current
time when `x` is a null property. The server's schema text now tells agents to guard against it; this session
was recorded before that line was added.

To run it yourself (Python 3.10 or newer):

```bash
.venv/bin/pip install -r requirements-agent.txt
claude mcp add layover -- .venv/bin/python core/mcp_server.py
```

## The question

> It's 3:55 PM on Saturday 5 December in Boston. I'm on a Red Line train towards Braintree and I plan to change at Quincy Center onto the commuter rail to New Bedford. Will I make that connection? If not, when is my next train and how much longer will I wait, and is there anything in the service alerts at Quincy Center I should know about? Use the layover tools; show me which Cypher you ran.

## What the agent asked the graph (10 tool calls)

**1. `missed_connections`** `{"limit": 30}`

<details><summary>result</summary>

```json
{
 "result": [
  {
   "station": "Downtown Crossing",
   "feeder_line": "Orange",
   "feeder_to": "Oak Grove",
   "connecting_line": "Red",
   "connecting_to": "Alewife",
   "feeder_due": "Sat 5 Dec 2026, 3:53:00 PM",
   "feeder_predicted": "Sat 5 Dec 2026, 3:55:29 PM",
   "connection_due_to_leave": "Sat 5 Dec 2026, 3:56:00 PM",
   "connection_predicted_to_leave": "Sat 5 Dec 2026, 3:56:32 PM",
… (543 more lines)
```

</details>

**2. `schema`**

<details><summary>result</summary>

```json
{
 "result": "Layover: one recorded hour of the Boston MBTA (subway, light rail, commuter rail) as a Relate graph.\n\nThe predictions stored are the MBTA GTFS-Realtime feed as published at Sat 5 Dec 2026, 3:55:58 PM Boston time (Unix 1796504158).\nAll times are Unix seconds; Boston is America/New_York. To read one in Cypher:\ntoString(datetime({epochSeconds: r.rd, timezone: 'America/New_York'})).\n\n(:Line {id, name, color, mode})               mode: subway | light_rail | commuter_rail\n(:Station {id, name, lat, lon})\n(:Stop {id, name, lat, lon})-[:AT]->(:Station)  a platform\n(:Stop)-[:ON_LINE]->(:Line)\n(:Stop)-[:TRANSFER {min_time}]->(:Stop)        walk between platforms, seconds (MBTA transfers.txt)\n(:Trip {id, direction, headsign, added})-[:ON]->(:Line)\n(:Trip)-[:STOPS_AT {seq, sa, sd, ra, rd}]->(:Stop)\n    sa/sd: timetable arrival/departure; ra/rd: the feed's predicted arrival/departure (null if none)\n(:Alert {id, header, effect, cause, active_from, active_to, embedding})-[:AFFECTS]->(:Stop) or (:Line)\n(:Meta {capture, snapshot})\n\nIndexes: vector index `av` on Alert.embedding, full-text index `at` on Alert.header (english analyzer).\nA connection is missed when it works on the timetable but every walking route between the two trains misses\non the predictions."
}
```

</details>

**3. `read_cypher`**

```cypher
MATCH (st:Station {name:'Quincy Center'})<-[:AT]-(p:Stop)<-[s:STOPS_AT]-(t:Trip)-[:ON]->(l:Line)
WHERE l.mode = 'commuter_rail'
RETURN l.id AS line, t.id AS trip, t.headsign AS headsign, t.direction AS dir, t.added AS added, p.id AS platform,
  toString(datetime({epochSeconds: s.sd, timezone:'America/New_York'})) AS sched_dep,
  toString(datetime({epochSeconds: s.rd, timezone:'America/New_York'})) AS pred_dep
ORDER BY coalesce(s.sd, s.sa)
```

<details><summary>result</summary>

```json
{
 "rows": [
  {
   "line": "CR-NewBedford",
   "trip": "CP16CutoverWeekend-887296-8613",
   "headsign": "Fall River",
   "dir": 0,
   "added": false,
   "platform": "MM-0079-S",
   "sched_dep": "2026-12-05T14:35:00-05:00[America/New_York]",
   "pred_dep": "2026-12-06T13:08:17.642255-05:00[America/New_York]"
  },
… (94 more lines)
```

</details>

**4. `read_cypher`**

```cypher
MATCH (st:Station {name:'Quincy Center'})<-[:AT]-(p:Stop)<-[s:STOPS_AT]-(t:Trip)-[:ON]->(l:Line {id:'Red'})
WHERE t.headsign = 'Braintree'
RETURN t.id AS trip, p.id AS platform,
  toString(datetime({epochSeconds: s.sa, timezone:'America/New_York'})) AS sched_arr,
  toString(datetime({epochSeconds: s.ra, timezone:'America/New_York'})) AS pred_arr
ORDER BY s.sa
```

<details><summary>result</summary>

```json
{
 "rows": [
  {
   "trip": "77909959",
   "platform": "70101",
   "sched_arr": "2026-12-05T15:51:00-05:00[America/New_York]",
   "pred_arr": "2026-12-06T13:08:19.193013-05:00[America/New_York]"
  },
  {
   "trip": "77909960",
   "platform": "70101",
   "sched_arr": "2026-12-05T16:03:00-05:00[America/New_York]",
… (72 more lines)
```

</details>

**5. `read_cypher`**

```cypher
MATCH (m:Meta) RETURN m.capture AS capture, m.snapshot AS snapshot,
  toString(datetime({epochSeconds: toInteger(m.capture), timezone:'America/New_York'})) AS capture_bos,
  toString(datetime({epochSeconds: toInteger(m.snapshot), timezone:'America/New_York'})) AS snapshot_bos
```

<details><summary>result</summary>

```json
{
 "rows": [
  {
   "capture": "capture",
   "snapshot": 1796504158,
   "capture_bos": "2026-12-06T13:08:31.889254-05:00[America/New_York]",
   "snapshot_bos": "2026-12-05T15:55:58-05:00[America/New_York]"
  }
 ],
 "row_count": 1,
 "truncated": false
}
```

</details>

**6. `read_cypher`**

```cypher
MATCH (t:Trip)-[s:STOPS_AT]->(p:Stop)
WHERE t.id IN ['CP16CutoverWeekend-887322-8515','CP16CutoverWeekend-887342-8517']
RETURN t.id AS trip, s.seq AS seq, p.name AS stop,
  toString(datetime({epochSeconds: s.sd, timezone:'America/New_York'})) AS sched_dep,
  s.rd AS rd_raw, s.ra AS ra_raw
ORDER BY trip, seq
```

<details><summary>result</summary>

```json
{
 "rows": [
  {
   "trip": "CP16CutoverWeekend-887322-8515",
   "seq": 0,
   "stop": "South Station",
   "sched_dep": "2026-12-05T15:37:00-05:00[America/New_York]",
   "rd_raw": null,
   "ra_raw": null
  },
  {
   "trip": "CP16CutoverWeekend-887322-8515",
… (186 more lines)
```

</details>

**7. `search_alerts`** `{"words": "Quincy Center"}`

<details><summary>result</summary>

```json
{
 "result": [
  {
   "alert": "Quincy Adams Garage Notice: Beginning Tuesday, November 3, MBTA parking at Quincy Adams will be limited to the A side of the Garage. The B side of the garage will be reserved for Logan Express Braintree.",
   "effect": null,
   "lines": [
    "Red"
   ],
   "stations": [
    "Quincy Adams"
   ],
   "other_lines_by_transfer": [],
… (62 more lines)
```

</details>

**8. `search_alerts`** `{"words": "New Bedford"}`

<details><summary>result</summary>

```json
{
 "result": [
  {
   "alert": "The stairway connecting the Jackson Square lobby and the south end of the platform is closed until winter 2026. Use the stairway at the north end of the platform. This closure is for the construction of a new stairway and a second elevator.",
   "effect": null,
   "lines": [
    "Orange"
   ],
   "stations": [
    "Jackson Square"
   ],
   "other_lines_by_transfer": [],
… (19 more lines)
```

</details>

**9. `read_cypher`**

```cypher
MATCH (t:Trip)-[:ON]->(:Line {id:'Red'})
WHERE t.headsign = 'Braintree' AND t.id IN ['77909959','77909960','77909961','77909962','77909963']
MATCH (t)-[s:STOPS_AT]->(p:Stop)
WHERE s.ra IS NOT NULL OR s.rd IS NOT NULL
WITH t, s, p ORDER BY s.seq
WITH t, collect({stop:p.name, ra:s.ra})[0] AS next_stop
MATCH (t)-[q:STOPS_AT]->(:Stop)-[:AT]->(:Station {name:'Quincy Center'})
RETURN t.id AS trip, next_stop.stop AS next_stop_now,
  toString(datetime({epochSeconds: next_stop.ra, timezone:'America/New_York'})) AS next_stop_pred_arr,
  toString(datetime({epochSeconds: q.ra, timezone:'America/New_York'})) AS quincy_pred_arr,
  q.ra AS quincy_ra_raw
ORDER BY q.sa
```

<details><summary>result</summary>

```json
{
 "rows": [
  {
   "trip": "77909959",
   "next_stop_now": "Quincy Adams",
   "next_stop_pred_arr": "2026-12-05T15:56:51-05:00[America/New_York]",
   "quincy_pred_arr": "2026-12-06T13:08:52.872771-05:00[America/New_York]",
   "quincy_ra_raw": null
  },
  {
   "trip": "77909960",
   "next_stop_now": "North Quincy",
… (29 more lines)
```

</details>

**10. `read_cypher`**

```cypher
MATCH (a:Alert)-[:AFFECTS]->(x)
WHERE (x:Stop AND (x)-[:AT]->(:Station {name:'Quincy Center'}))
   OR (x:Line AND x.id IN ['Red','CR-NewBedford'])
RETURN DISTINCT a.id AS id, a.header AS header, a.effect AS effect, a.cause AS cause,
  labels(x)[0] AS target_kind, coalesce(x.id, x.name) AS target,
  toString(datetime({epochSeconds: a.active_from, timezone:'America/New_York'})) AS from_,
  CASE WHEN a.active_to IS NULL THEN null ELSE toString(datetime({epochSeconds: a.active_to, timezone:'America/New_York'})) END AS to_
```

<details><summary>result</summary>

```json
{
 "rows": [
  {
   "id": "1000004",
   "header": "The Riverside Ave entrance at Campello Station is currently closed. Passengers may continue to use the Plain St entrance.",
   "effect": null,
   "cause": null,
   "target_kind": "Line",
   "target": "CR-NewBedford",
   "from_": "1969-12-31T19:00:00-05:00[America/New_York]",
   "to_": "2038-01-18T22:14:07-05:00[America/New_York]"
  },
… (224 more lines)
```

</details>

## The agent's answer

## You won't make it: the 3:52 PM New Bedford train has already left Quincy Center

Your Red Line train isn't late; the connection was never possible from where you are. The 3:52 New Bedford train has already gone through Quincy Center, and the feed expects it at Braintree at 3:58 PM. The earliest a Braintree train can get you to Quincy Center is 4:03 PM.

**Your next train is the 5:07 PM New Bedford train** (train 8517). It's due at New Bedford at 6:33 PM. That's 75 minutes later than your plan: you'd have left at 3:52 and arrived around 5:12. The 5:07 has no live prediction yet because it doesn't leave South Station until 4:52, so the 5:07 time comes from the timetable. There's no alert cancelling or delaying it.

How long you wait depends on which Braintree train you're on. The walk to the commuter rail platform is listed as 5 min 39 s.

| Your train's next stop | Reaches Quincy Center | On the platform by | Wait for the 5:07 |
|---|---|---|---|
| North Quincy (3:58) | 4:03 PM | 4:09 PM | about 58 min |
| Charles/MGH (3:57) | 4:19 PM, 4 min late | 4:25 PM | about 42 min |
| Harvard (3:56) | 4:27 PM | 4:32 PM | about 35 min |

## Service alerts at Quincy Center
- **None are attached to Quincy Center itself.** A text search for "Quincy Center" only found a parking notice for the Quincy Adams garage, which is a different station.
- **On the New Bedford line:** Fall River train 8613 (the 2:20 PM from South Station) is running 5–15 minutes late. That isn't your train. At Campello, the Riverside Ave entrance is closed.
- **Elevators:** the Braintree elevator from the Red Line platform to the lobby is out, along with some at South Station and JFK/UMass. None of these affect a transfer at Quincy Center.
- Every commuter rail train ID today starts with "CP16CutoverWeekend", which suggests a special weekend timetable. No alert explains it, so check the posted schedule before you rely on the 5:07.

## Tools and Cypher I ran
I first ran three ready-made tools: `missed_connections` (limit 30), then `search_alerts("Quincy Center")` and `search_alerts("New Bedford")`. They run their own queries, which I can't see. `missed_connections` didn't flag your trip, because it only lists connections that work on the timetable and then fail on the predictions.

I then ran these six queries myself (only the line breaks are changed). In queries 1 and 2, trains with no prediction showed up as Sunday 1:08 PM. That's a side effect of my query, not real data: `datetime({epochSeconds: null})` returns the current time instead of null. Query 4 reads the raw values instead.

```cypher
// 1. Commuter rail departures at Quincy Center
MATCH (st:Station {name:'Quincy Center'})<-[:AT]-(p:Stop)
      <-[s:STOPS_AT]-(t:Trip)-[:ON]->(l:Line)
WHERE l.mode = 'commuter_rail'
RETURN l.id AS line, t.id AS trip, t.headsign AS headsign,
       t.direction AS dir, t.added AS added, p.id AS platform,
       toString(datetime({epochSeconds: s.sd,
                          timezone: 'America/New_York'})) AS sched_dep,
       toString(datetime({epochSeconds: s.rd,
                          timezone: 'America/New_York'})) AS pred_dep
ORDER BY coalesce(s.sd, s.sa)
```

```cypher
// 2. Braintree-bound Red Line arrivals at Quincy Center
MATCH (st:Station {name:'Quincy Center'})<-[:AT]-(p:Stop)
      <-[s:STOPS_AT]-(t:Trip)-[:ON]->(l:Line {id:'Red'})
WHERE t.headsign = 'Braintree'
RETURN t.id AS trip, p.id AS platform,
       toString(datetime({epochSeconds: s.sa,
                          timezone: 'America/New_York'})) AS sched_arr,
       toString(datetime({epochSeconds: s.ra,
                          timezone: 'America/New_York'})) AS pred_arr
ORDER BY s.sa
```

```cypher
// 3. Snapshot metadata (to explain the odd Sunday timestamps)
MATCH (m:Meta)
RETURN m.capture AS capture, m.snapshot AS snapshot,
       toString(datetime({epochSeconds: toInteger(m.capture),
                          timezone: 'America/New_York'})) AS capture_bos,
       toString(datetime({epochSeconds: toInteger(m.snapshot),
                          timezone: 'America/New_York'})) AS snapshot_bos
```

```cypher
// 4. Raw predictions for the 3:52 and 5:07 New Bedford trains
MATCH (t:Trip)-[s:STOPS_AT]->(p:Stop)
WHERE t.id IN ['CP16CutoverWeekend-887322-8515',
               'CP16CutoverWeekend-887342-8517']
RETURN t.id AS trip, s.seq AS seq, p.name AS stop,
       toString(datetime({epochSeconds: s.sd,
                          timezone: 'America/New_York'})) AS sched_dep,
       s.rd AS rd_raw, s.ra AS ra_raw
ORDER BY trip, seq
```

```cypher
// 5. Where each Braintree train is now, and when it reaches Quincy Center
MATCH (t:Trip)-[:ON]->(:Line {id:'Red'})
WHERE t.headsign = 'Braintree'
  AND t.id IN ['77909959','77909960','77909961','77909962','77909963']
MATCH (t)-[s:STOPS_AT]->(p:Stop)
WHERE s.ra IS NOT NULL OR s.rd IS NOT NULL
WITH t, s, p ORDER BY s.seq
WITH t, collect({stop: p.name, ra: s.ra})[0] AS next_stop
MATCH (t)-[q:STOPS_AT]->(:Stop)-[:AT]->(:Station {name:'Quincy Center'})
RETURN t.id AS trip, next_stop.stop AS next_stop_now,
       toString(datetime({epochSeconds: next_stop.ra,
                          timezone: 'America/New_York'})) AS next_stop_pred_arr,
       toString(datetime({epochSeconds: q.ra,
                          timezone: 'America/New_York'})) AS quincy_pred_arr,
       q.ra AS quincy_ra_raw
ORDER BY q.sa
```

```cypher
// 6. Every alert on a Quincy Center platform, the Red Line,
//    or the New Bedford line
MATCH (a:Alert)-[:AFFECTS]->(x)
WHERE (x:Stop AND (x)-[:AT]->(:Station {name:'Quincy Center'}))
   OR (x:Line AND x.id IN ['Red','CR-NewBedford'])
RETURN DISTINCT a.id AS id, a.header AS header, a.effect AS effect,
       a.cause AS cause, labels(x)[0] AS target_kind,
       coalesce(x.id, x.name) AS target,
       toString(datetime({epochSeconds: a.active_from,
                          timezone: 'America/New_York'})) AS from_,
       CASE WHEN a.active_to IS NULL THEN null
            ELSE toString(datetime({epochSeconds: a.active_to,
                                    timezone: 'America/New_York'})) END AS to_
```
