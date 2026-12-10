# An AI agent as a dispatcher's analyst (recorded session)

A real, unedited session: Codex (`gpt-6.1-sol`) as the MCP client, given only the `layover` tools from
[`core/mcp_server.py`](../core/mcp_server.py) and the brief in [`agent-brief.md`](agent-brief.md).

- Graph: the recorded Wednesday 9 December 2026 hour, at the **9:00 AM forecast** (`--forecast 9:00`), built from
  `web/public/demo.json`; the committed `data/layover.rl` (SHA-256 `81198bcbbda0c302...`) holds the 8:30 AM forecast.
- **Outcomes hidden** (`--no-outcomes`): the server worked on a copy with every recorded final and observed time removed,
  so the agent decided without knowing what happened. The outcomes were revealed afterwards, below.
- Recorded with the server code committed alongside this page (the first commit after `a747ed7`). Machine-readable transcript (tool calls with full arguments and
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
>    - the hold breaks another connection;
>    - an alert affects the walk at the transfer; or
>    - waiting costs the rider less than 10 minutes.
> 4. Every number you write must come from a tool result. Do not estimate passengers: the data has none.
> 5. Finish with a short note for the dispatcher (what you propose, what you abstain from and why, the deadline), and
>    a one-line message riders could be given if the hold is approved.

## Tool calls

1. `dispatcher_brief({"limit": 20, "min_wait_minutes": 10})`

<details><summary>result</summary>

```json
{
  "forecast_at": "Wed 9 Dec 2026, 9:00:25 AM",
  "forecast_timestamp": 1796824825,
  "outcomes_hidden": true,
  "close_call_rate": "On the recorded weekday about half of warnings under a minute short came true (eval/POLICY.md).",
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
              "margin_seconds": 23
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
              "margin_seconds": 83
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
          "connections_checked": 28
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
          "connections_checked": 28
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
          "connections_checked": 28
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
          ],
          "other_made_feasible": [],
          "broken": [],
          "connections_checked": 11
        },
        {
          "hold_seconds": 60,
          "warned_made_feasible": [],
          "warned_still_missed": [
            {
              "feeder_trip": "77745575",
              "station": "Arlington",
              "short_by_seconds": 41
            }
          ],
          "other_made_feasible": [],
          "broken": [],
         
```

</details>

## The agent's note for the dispatcher (verbatim)

For the stored forecast on **December 9, 2026**, propose these holds, in deadline order. All times are Boston time.

| Decide by | Connecting train and location | Proposed hold | Benefit |
|---|---|---|---|
| 9:02:53 AM | Green-E **77745542**, Medford/Tufts, at North Station | **120 seconds** | Saves Green-D **77745144** with **83 seconds** margin; avoids **18 minutes** extra wait. |
| 9:13:05 AM | Green-B **77745798**, Boston College, at Park Street | **120 seconds** | Saves Green-D **77745166** with **85 seconds** margin; avoids **11 minutes** extra wait. |
| 9:13:49 AM | Greenbush **FBTieJobPhase3A-886758-8403**, at Quincy Center | **60 seconds** | Saves Red **77871282** with **57 seconds** margin; avoids **93 minutes** extra wait. |

The proposed options show no broken connections and no alerts affecting the transfer walk. The Park Street and Quincy Center warnings are flagged as close calls.

Abstain from:

- **Green-B 77745773 at Arlington**, deadline **9:03:31 AM**: the **120-second** hold leaves only **19 seconds** margin.
- **Reading-bound CR-Haverhill at Malden Center**, deadline **9:07:48 AM**: an escalator outage affects the transfer walk; the **120-second** option also leaves Orange **77798254** only **9 seconds** margin.
- **Blue 78879058 at Government Center**, deadline **9:14:18 AM**: the saved connection has only **20 seconds** margin and costs riders just **6 minutes** to wait.
- **All remaining reviewed options**: none makes a warned connection feasible. This includes the Haymarket option for Green-E **77745542**; propose its North Station hold only.

The Quincy Center hold does **not** save Red **77871283**. These are forecast-based recommendations; operational effects beyond connection timing are not modelled.

Rider message, if approved: “This train is being held briefly to allow arriving passengers to transfer; please follow staff directions.”

## Then: what really happened

Revealed afterwards with `reveal_outcomes` in a separate session without `--no-outcomes` (same forecast):

| warned connection | outcome |
|---|---|
| Green-D to Green-E at North Station (proposed 2 min) | came true (known at 9:30:56 AM) |
| Orange to Green-E at North Station (proposed 2 min) | came true (known at 9:21:32 AM) |
| Orange to Green-E at North Station (proposed 2 min) | came true (known at 9:12:34 AM) |
| Orange to Green-E at North Station (proposed 2 min) | came true (known at 9:19:36 AM) |
| Orange to Green-E at North Station (proposed 2 min) | came true (known at 9:19:29 AM) |
| Green-D to Green-B at Arlington (abstained) | false alarm (known at 9:12:34 AM) |
| Orange to Haverhill at Malden Center (abstained) | came true (known at 9:09:36 AM) |
| Orange to Haverhill at Malden Center (abstained) | unknown (known at 9:14:40 AM) |
| Green-D to Green-B at Park Street (proposed 2 min) | came true (known at 9:24:37 AM) |
| Red to Greenbush at Quincy Center (proposed 1 min) | came true (known at 9:37:07 AM) |
| Red to Greenbush at Quincy Center (proposed 1 min) | came true (known at 9:43:25 AM) |
| Green-E to Blue at Government Center (abstained) | came true (known at 9:17:09 AM) |
| Green-B to Blue at Government Center (abstained) | came true (known at 9:24:00 AM) |

Every number in the agent's note comes from the tool results above. The holds were connection-timing scenarios
run in Relate transactions and rolled back: only the held train's times change; ridership is not in the data.
