# An AI agent as a dispatcher's analyst (recorded session)

A real, unedited session: Codex (`gpt-6.1-sol`) as the MCP client, given only the `layover` tools from
[`core/mcp_server.py`](../core/mcp_server.py) and the brief in [`agent-brief.md`](agent-brief.md).

- Graph: the recorded Wednesday 9 December 2026 hour, at the **9:00 AM forecast** (`--forecast 9:00`), built from
  `web/public/demo.json`; the committed `data/layover.rl` (SHA-256 `7158e6e12bd654ef...`) holds the 8:30 AM forecast.
- **Outcomes hidden** (`--no-outcomes`): the server worked on a copy with every recorded final and observed time removed,
  so the agent decided without knowing what happened. The outcomes were revealed afterwards, below.
- Recorded with the server code in the commit that adds this page. Machine-readable transcript (tool calls with full arguments and
  results, agent messages): [`sessions/2026-12-09-0900-blind.jsonl`](sessions/2026-12-09-0900-blind.jsonl).

```bash
codex exec -c 'mcp_servers.layover.command=".venv/bin/python"' \
  -c 'mcp_servers.layover.args=["core/mcp_server.py","--no-outcomes","--forecast","9:00"]' "<the brief>"
```

## The brief it was given

> ## The brief
> 
> You are the analyst for a control-room dispatcher on the MBTA. Use only the `layover` tools.
> 
> 1. Call `dispatcher_brief` with `limit` 20 for the hold decisions worth making (a warned rider would otherwise wait
>    10 minutes or more), soonest deadline first. It compares no hold with holds of 30 s, 1 min and 2 min for each
>    connecting train that warned connections are short for, and returns, per option, which warned
>    connections become feasible and with what margin, which other connections break and where, close-call flags,
>    alerts that affect the walk at the transfer, and the next chance if nothing is done.
> 2. You may check anything else with `missed_connections`, `search_alerts`, `what_if_hold` and `read_cypher`.
> 3. Propose at most one hold per connecting train. **Abstain** when:
>    - the margin the hold leaves is under 30 seconds;
>    - more than 2 in 10 arrivals forecast that far ahead came later than the margin
>      (`share_of_forecasts_this_far_ahead_later_than_margin` above 0.2): say when to re-check instead;
>    - the hold breaks another connection;
>    - an alert affects the walk at the transfer; or
>    - waiting costs the rider less than 10 minutes.
> 4. Every number you write must come from a tool result. Do not estimate passengers: the data has none.
> 5. Finish with a short note for the dispatcher (what you propose, what you abstain from and why, the deadline), and
>    a one-line message riders could be given if the hold is approved.

## Tool calls

1. `dispatcher_brief({"limit": 20})`

<details><summary>result</summary>

```json
{
  "forecast_at": "Wed 9 Dec 2026, 9:00:25 AM",
  "forecast_timestamp": 1796824825,
  "outcomes_hidden": true,
  "close_call_rate": "On the recorded weekday about half of warnings under a minute short came true (eval/POLICY.md).",
  "forecast_error": "Arrivals came later than forecast by a median of 7 s under 5 minutes ahead, 33 s at 5 to 10 and 73 s at 10 to 20 minutes (recorded weekday after the demo hour, web/src/calibration.js). Each feasible option gives the share of forecasts that far ahead that came later than its margin.",
  "note": "Connection-timing scenarios: only the held train's times change; ridership, other trains and operations are not modelled. Every hold ran in a Relate transaction and was rolled back.",
  "decisions": [
    {
      "connecting_trip": "77745542",
      "connecting_line": "Green-E",
      "connecting_to": "Medford/Tufts",
      "hold_at_station": "Haymarket",
      "decide_by": "Wed 9 Dec 2026, 9:01:07 AM",
      "departure_basis": "predicted",
      "warned": [
        {
          "feeder_trip": "77798248",
          "feeder_line": "Orange",
          "station": "Haymarket",
          "feeder_predicted": "Wed 9 Dec 2026, 9:08:04 AM",
          "walk_seconds": 169,
          "short_by_seconds": 586,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:18:21 AM",
          "next_chance_line": "Green-E",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 17
        }
      ],
      "alerts_affecting_the_walk": [],
      "options": [
        {
          "hold_seconds": 30,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77798248",
              "station": "Haymarket",
              "short_by_seconds": 303
            }
          ],
          "other_made_feasible": [],
          "broken": [],
          "connections_checked": 27
        },
        {
          "hold_seconds": 60,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77798248",
              "station": "Haymarket",
              "short_by_seconds": 273
            }
          ],
          "other_made_feasible": [
            {
              "station": "Lechmere",
              "feeder_line": "Green-D",
              "connecting_line": "Green-E",
              "feeder_trip": "77745144",
              "connecting_trip": "77745542"
            }
          ],
          "broken": [],
          "connections_checked": 27
        },
        {
          "hold_seconds": 120,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77798248",
              "station": "Haymarket",
              "short_by_seconds": 213
            }
          ],
          "other_made_feasible": [
            {
              "station": "Lechmere",
              "feeder_line": "Green-D",
              "connecting_line": "Green-E",
              "feeder_trip": "77745144",
              "connecting_trip": "77745542"
            }
          ],
          "broken": [],
          "connections_checked": 27
        }
      ]
    },
    {
      "connecting_trip": "78878764",
      "connecting_line": "Blue",
      "connecting_to": "Wonderland",
      "hold_at_station": "Government Center",
      "decide_by": "Wed 9 Dec 2026, 9:01:10 AM",
      "departure_basis": "predicted",
      "warned": [
        {
          "feeder_trip": "77745166",
          "feeder_line": "Green-D",
          "station": "Government Center",
          "feeder_predicted": "Wed 9 Dec 2026, 9:08:58 AM",
          "walk_seconds": 112,
          "short_by_seconds": 580,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:11:34 AM",
          "next_chance_line": "Blue",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 10
        },
        {
          "feeder_trip": "77745575",
          "feeder_line": "Green-D",
          "station": "Government Center",
          "feeder_predicted": "Wed 9 Dec 2026, 9:09:06 AM",
          "walk_seconds": 126,
          "short_by_seconds": 602,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:11:34 AM",
          "next_chance_line": "Blue",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 10
        }
      ],
      "alerts_affecting_the_walk": [],
      "options": [
        {
          "hold_seconds": 30,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77745166",
              "station": "Government Center",
              "short_by_seconds": 550
            },
            {
              "feeder_trip": "77745575",
              "station": "Government Center",
              "short_by_seconds": 572
            }
          ],
          "other_made_feasible": [
            {
              "station": "State",
              "feeder_line": "Orange",
              "connecting_line": "Blue",
              "feeder_trip": "77797565",
              "connecting_trip": "78878764"
            }
          ],
          "broken": [],
          "connections_checked": 10
        },
        {
          "hold_seconds": 60,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77745166",
              "station": "Government Center",
              "short_by_seconds": 520
            },
            {
              "feeder_trip": "77745575",
              "station": "Government Center",
              "short_by_seconds": 542
            }
          ],
          "other_made_feasible": [
            {
              "station": "State",
              "feeder_line": "Orange",
              "connecting_line": "Blue",
              "feeder_trip": "77797565",
              "connecting_trip": "78878764"
            }
          ],
          "broken": [],
          "connections_checked": 10
        },
        {
          "hold_seconds": 120,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77745166",
              "station": "Government Center",
              "short_by_seconds": 460
            },
            {
              "feeder_trip": "77745575",
              "station": "Government Center",
              "short_by_seconds": 482
            }
          ],
          "other_made_feasible": [
            {
              "station": "State",
              "feeder_line": "Orange",
              "connecting_line": "Blue",
              "feeder_trip": "77797565",
              "connecting_trip": "78878764"
            }
          ],
          "broken": [],
          "connections_checked": 10
        }
      ]
    },
    {
      "connecting_trip": "77745542",
      "connecting_line": "Green-E",
      "connecting_to": "Medford/Tufts",
      "hold_at_station": "North Station",
      "decide_by": "Wed 9 Dec 2026, 9:02:53 AM",
      "departure_basis": "predicted",
      "warned": [
        {
          "feeder_trip": "77745144",
          "feeder_line": "Green-D",
          "station": "North Station",
          "feeder_predicted": "Wed 9 Dec 2026, 9:11:21 AM",
          "walk_seconds": 131,
          "short_by_seconds": 639,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:20:07 AM",
          "next_chance_line": "Green-E",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 18
        },
        {
          "feeder_trip": "77797534",
          "feeder_line": "Orange",
          "station": "North Station",
          "feeder_predicted": "Wed 9 Dec 2026, 9:17:54 AM",
          "walk_seconds": 112,
          "short_by_seconds": 1013,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:20:07 AM",
          "next_chance_line": "Green-E",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 18
        },
        {
          "feeder_trip": "77797581",
          "feeder_line": "Orange",
          "station": "North Station",
          "feeder_predicted": "Wed 9 Dec 2026, 9:12:23 AM",
          "walk_seconds": 119,
          "short_by_seconds": 689,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:20:07 AM",
          "next_chance_line": "Green-E",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 18
        },
        {
          "feeder_trip": "77797589",
          "feeder_line": "Orange",
          "station": "North Station",
          "feeder_predicted": "Wed 9 Dec 2026, 9:19:10 AM",
          "walk_seconds": 119,
          "short_by_seconds": 1096,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:27:43 AM",
          "next_chance_line": "Green-E",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 25
        },
        {
          "feeder_trip": "77798254",
          "feeder_line": "Orange",
          "station": "North Station",
          "feeder_predicted": "Wed 9 Dec 2026, 9:15:24 AM",
          "walk_seconds": 112,
          "short_by_seconds": 863,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:20:07 AM",
          "next_chance_line": "Green-E",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 18
        }
      ],
      "alerts_affecting_the_walk": [],
      "options": [
        {
          "hold_seconds": 30,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77745144",
              "station": "North Station",
              "short_by_seconds": 7
            },
            {
              "feeder_trip": "77797534",
              "station": "North Station",
              "short_by_seconds": 983
            },
            {
              "feeder_trip": "77797581",
              "station": "North Station",
              "short_by_seconds": 659
            },
            {
              "feeder_trip": "77797589",
              "station": "North Station",
              "short_by_seconds": 1066
            },
            {
              "feeder_trip": "77798254",
              "station": "North Station",
              "short_by_seconds": 833
            }
          ],
          "other_made_feasible": [],
          "broken": [],
          "connections_checked": 27
        },
        {
          "hold_seconds": 60,
          "warned_made_feasible": [
            {
              "feeder_trip": "77745144",
              "station": "North Station",
              "margin_seconds": 23,
              "share_of_forecasts_this_far_ahead_later_than_margin": 0.7
            }
          ],
          "warned_still_missed": [
            {
              "feeder_trip": "77797534",
              "station": "North Station",
              "short_by_seconds": 953
            },
            {
              "feeder_trip": "77797581",
              "station": "North Station",
              "short_by_seconds": 629
            },
            {
              "feeder_trip": "77797589",
              "station": "North Station",
              "short_by_seconds": 1036
            },
            {
              "feeder_trip": "77798254",
              "station": "North Station",
              "short_by_seconds": 803
            }
          ],
          "other_made_feasible": [],
          "broken": [],
          "connections_checked": 27
        },
        {
          "hold_seconds": 120,
          "warned_made_feasible": [
            {
              "feeder_trip": "77745144",
              "station": "North Station",
              "margin_seconds": 83,
              "share_of_forecasts_this_far_ahead_later_than_margin": 0.5
            }
          ],
          "warned_still_missed": [
            {
              "feeder_trip": "77797534",
              "station": "North Station",
              "short_by_seconds": 893
            },
            {
              "feeder_trip": "77797581",
              "station": "North Station",
              "short_by_seconds": 569
            },
            {
              "feeder_trip": "77797589",
              "station": "North Station",
              "short_by_seconds": 976
            },
            {
              "feeder_trip": "77798254",
              "station": "North Station",
              "short_by_seconds": 743
            }
          ],
          "other_made_feasible": [],
          "broken": [],
          "connections_checked": 27
        }
      ]
    },
    {
      "connecting_trip": "77745418",
      "connecting_line": "Green-E",
      "connecting_to": "Heath Street",
      "hold_at_station": "Arlington",
      "decide_by": "Wed 9 Dec 2026, 9:03:05 AM",
      "departure_basis": "predicted",
      "warned": [
        {
          "feeder_trip": "77745575",
          "feeder_line": "Green-D",
          "station": "Arlington",
          "feeder_predicted": "Wed 9 Dec 2026, 9:02:28 AM",
          "walk_seconds": 164,
          "short_by_seconds": 127,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:18:37 AM",
          "next_chance_line": "Green-E",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 15
        }
      ],
      "alerts_affecting_the_walk": [],
      "options": [
        {
          "hold_seconds": 30,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77745575",
              "station": "Arlington",
              "short_by_seconds": 97
            }
          ],
          "other_made_feasible": [],
          "broken": [],
          "connections_checked": 3
        },
        {
          "hold_seconds": 60,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77745575",
              "station": "Arlington",
              "short_by_seconds": 67
            }
          ],
          "other_made_feasible": [],
          "broken": [],
          "connections_checked": 3
        },
        {
          "hold_seconds": 120,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77745575",
              "station": "Arlington",
              "short_by_seconds": 7
            }
          ],
          "other_made_feasible": [],
          "broken": [],
          "connections_checked": 3
        }
      ]
    },
    {
      "connecting_trip": "77798242",
      "connecting_line": "Orange",
      "connecting_to": "Forest Hills",
      "hold_at_station": "North Station",
      "decide_by": "Wed 9 Dec 2026, 9:03:25 AM",
      "departure_basis": "predicted",
      "warned": [
        {
          "feeder_trip": "77745426",
          "feeder_line": "Green-E",
          "station": "North Station",
          "feeder_predicted": "Wed 9 Dec 2026, 9:05:55 AM",
          "walk_seconds": 104,
          "short_by_seconds": 254,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:15:43 AM",
          "next_chance_line": "Orange",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 12
        },
        {
          "feeder_trip": "NorthFall26WKDYBase-881957-4008",
          "feeder_line": "CR-Fitchburg",
          "station": "North Station",
          "feeder_predicted": "Wed 9 Dec 2026, 9:03:49 AM",
          "walk_seconds": 360,
          "short_by_seconds": 384,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:15:43 AM",
          "next_chance_line": "Orange",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 12
        },
        {
          "feeder_trip": "NorthFall26WKDYBase-882174-3012",
          "feeder_line": "CR-Lowell",
          "station": "North Station",
          "feeder_predicted": "Wed 9 Dec 2026, 9:00:10 AM",
          "walk_seconds": 360,
          "short_by_seconds": 165,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:06:53 AM",
          "next_chance_line": "Orange",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 3
        }
      ],
      "alerts_affecting_the_walk": [],
      "options": [
        {
          "hold_seconds": 30,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77745426",
              "station": "North Station",
              "short_by_seconds": 224
            },
            {
              "feeder_trip": "NorthFall26WKDYBase-881957-4008",
              "station": "North Station",
              "short_by_seconds": 354
            },
            {
              "feeder_trip": "NorthFall26WKDYBase-882174-3012",
              "station": "North Station",
              "short_by_seconds": 135
            }
          ],
          "other_made_feasible": [],
          "broken": [],
          "connections_checked": 31
        },
        {
          "hold_seconds": 60,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77745426",
              "station": "North Station",
              "short_by_seconds": 194
            },
            {
              "feeder_trip": "NorthFall26WKDYBase-881957-4008",
              "station": "North Station",
              "short_by_seconds": 324
            },
            {
              "feeder_trip": "NorthFall26WKDYBase-882174-3012",
              "station": "North Station",
              "short_by_seconds": 105
            }
          ],
          "other_made_feasible": [
            {
              "station": "State",
              "feeder_line": "Blue",
              "connecting_line": "Orange",
              "feeder_trip": "78879054",
              "connecting_trip": "77798242"
            }
          ],
          "broken": [],
          "connections_checked": 31
        },
        {
          "hold_seconds": 120,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77745426",
              "station": "North Station",
              "short_by_seconds": 134
            },
            {
              "feeder_trip": "NorthFall26WKDYBase-881957-4008",
              "station": "North Station",
              "short_by_seconds": 264
            },
            {
              "feeder_trip": "NorthFall26WKDYBase-882174-3012",
              "station": "North Station",
              "short_by_seconds": 45
            }
          ],
          "other_made_feasible": [
            {
              "station": "State",
              "feeder_line": "Blue",
              "connecting_line": "Orange",
              "feeder_trip": "78879054",
              "connecting_trip": "77798242"
            }
          ],
          "broken": [],
          "connections_checked": 31
        }
      ]
    },
    {
      "connecting_trip": "77745773",
      "connecting_line": "Green-B",
      "connecting_to": "Boston College",
      "hold_at_station": "Arlington",
      "decide_by": "Wed 9 Dec 2026, 9:03:31 AM",
      "departure_basis": "predicted",
      "warned": [
        {
          "feeder_trip": "77745575",
          "feeder_line": "Green-D",
          "station": "Arlington",
          "feeder_predicted": "Wed 9 Dec 2026, 9:02:28 AM",
          "walk_seconds": 164,
          "short_by_seconds": 101,
          "close_call": false,
          "next_chance": "Wed 9 Dec 2026, 9:16:55 AM",
          "next_chance_line": "Green-B",
          "next_chance_basis": "predicted",
          "extra_wait_minutes": 13
        }
      ],
      "alerts_affecting_the_walk": [],
      "options": [
        {
          "hold_seconds": 30,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77745575",
              "station": "Arlington",
              "short_by_seconds": 71
            }
       
```

</details>

## The agent's note for the dispatcher (verbatim)

**Propose no holds from this brief.** Based on the forecast at **9:00:25 AM, December 9, 2026**, every potentially useful option fails an abstention rule. All times below are Boston time.

| Connecting train / transfer | Reason to abstain | Re-check / decision deadline |
|---|---|---|
| Green-E **77745542**, Medford/Tufts, North Station | A **120 s** hold leaves **83 s**, but the late-beyond-margin share is **0.5**. A **60 s** hold leaves only **23 s**. | Re-check before **9:02:53 AM**, the decision deadline. |
| Green-B **77745773**, Boston College, Arlington | A **120 s** hold leaves only **19 s**; late-beyond-margin share **0.35**. | Re-check at the feeder’s predicted arrival, **9:02:28 AM**; decide by **9:03:31 AM**. |
| CR-Haverhill **NorthFall26WKDYBase-882120-2305**, Reading, Malden Center | Abstain because the street-to-commuter-rail escalator is unavailable. A **120 s** hold also leaves the later Orange connection only **9 s**. | Deadline **9:07:48 AM**. |
| Green-B **77745798**, Boston College, Park Street | A **120 s** hold leaves **85 s**, but late-beyond-margin share **0.5**. A **60 s** hold leaves only **25 s**. | Re-check at feeder arrival **9:11:36 AM**; decide by **9:13:05 AM**. |
| CR-Greenbush **FBTieJobPhase3A-886758-8403**, Quincy Center | Even **120 s** leaves **117 s** with late-beyond-margin share **0.25**. The next chance is **10:46 AM**, an extra **93 minutes**, but reliability still fails the rule. | Re-check at Red feeder arrival **9:08:13 AM**; decide by **9:13:49 AM**. |
| Blue **78879058**, Wonderland, Government Center | The connection rescued by **120 s** leaves only **20 s**, share **0.75**, and waiting costs only **6 minutes**. The qualifying Green-B connection remains missed. | Deadline **9:14:18 AM**. |

For all remaining entries, no tested hold rescues a warned connection whose extra wait qualifies. Their earliest deadline is **9:01:07 AM**, for Green-E **77745542** at Haymarket. No tested option reports a broken connection.

**Dispatcher note:** Authorize no hold now. Re-check the uncertain candidates at the points above, before their deadlines; fresh forecasts must satisfy the margin and reliability rules, preserve other connections, and have no transfer-walk alert.

**Rider message, only if a hold is subsequently approved:** “This train is being held briefly to allow connecting riders to transfer.”

## Then: what really happened

Revealed afterwards with `reveal_outcomes` in a separate session without `--no-outcomes` (same 9:00 forecast), for every
warned connection a hold could have fixed in the forecast. A hold of h seconds rescues a connection that really was
missed by at most h (the same timing assumption the holds use).

| warned connection | forecast | wait without a hold | what happened | even a 2-minute hold |
|---|---|---|---|---|
| Green-D to Green-E at North Station | 10:39 short | 18 min | missed by 6:33 | would not have been enough |
| Green-D to Green-B at Arlington | 1:41 short | 13 min | made it anyway | was not needed |
| Orange to Haverhill at Malden Center | 0:57 short | 43 min | missed by 1:30 | would have rescued it |
| Orange to Haverhill at Malden Center | 1:51 short | 43 min | unknown | unknown |
| Green-D to Green-B at Park Street | 0:35 short | 11 min | missed by 2:17 | would not have been enough |
| Red to Greenbush at Quincy Center | 0:03 short | 93 min | missed by 7:24 | would not have been enough |
| Green-E to Blue at Government Center | 1:40 short | 6 min | missed by 3:16 | would not have been enough |

The agent held nothing. Four of the holds it declined would not have been enough and one was not needed; the one that
would have rescued a connection (Orange to Haverhill at Malden Center) it declined because an escalator outage affected
that walk, which the graph linked to the transfer. This is a counterfactual timing check on one forecast, not evidence
from real interventions; see [`eval/HOLDS.md`](../eval/HOLDS.md) for the backtest over the whole hour.
