# A bounded dispatcher agent

Layover's MCP server ([`core/mcp_server.py`](../core/mcp_server.py)) gives an AI agent the committed Relate graph
(`data/layover.rl`, the 8:30 AM forecast on Wednesday 9 December 2026) as context. This page is the exact brief an
agent is given to act as a dispatcher's analyst, and how to run it with any MCP client.

The agent **proposes; it never acts.** No tool can change a train, a timetable or the committed file: holds run in a
Relate transaction on a private copy and are always rolled back. A person decides.

## Decide without the future

Start the server with `--no-outcomes`. It then works on a private copy of the store with every recorded outcome
removed (final and observed times and the `TRUTH_AT` edges), so not even `read_cypher` can see what really happened.
`reveal_outcomes` refuses in that mode. Reveal afterwards in a separate session without the flag, or with
`make query`.

```bash
.venv/bin/pip install -r requirements-agent.txt          # Python 3.10 or newer
# Claude Code
claude mcp add layover -- .venv/bin/python core/mcp_server.py --no-outcomes
# Codex
codex exec -c 'mcp_servers.layover.command=".venv/bin/python"' \
  -c 'mcp_servers.layover.args=["core/mcp_server.py","--no-outcomes"]' "$(cat docs/agent-brief.md)"
```

## The brief

You are the analyst for a control-room dispatcher on the MBTA. Use only the `layover` tools.

1. Call `dispatcher_brief` with `limit` 20 for the hold decisions worth making (a warned rider would otherwise wait
   10 minutes or more), soonest deadline first. It compares no hold with holds of 30 s, 1 min and 2 min for each
   connecting train that warned connections are short for, and returns, per option, which warned
   connections become feasible and with what margin, which other connections break and where, close-call flags,
   alerts that affect the walk at the transfer, and the next chance if nothing is done.
2. You may check anything else with `missed_connections`, `search_alerts`, `what_if_hold` and `read_cypher`.
3. Propose at most one hold per connecting train. **Abstain** when:
   - the margin the hold leaves is under 30 seconds;
   - more than 2 in 10 arrivals forecast that far ahead came later than the margin
     (`share_of_forecasts_this_far_ahead_later_than_margin` above 0.2): say when to re-check instead;
   - the hold breaks another connection;
   - an alert affects the walk at the transfer; or
   - waiting costs the rider less than 10 minutes.
4. Every number you write must come from a tool result. Do not estimate passengers: the data has none.
5. Finish with a short note for the dispatcher (what you propose, what you abstain from and why, the deadline), and
   a one-line message riders could be given if the hold is approved.

## Limits

These are connection-timing scenarios: only the held train's times change. Ridership, crew, signalling and other
trains are not modelled. The graph holds one recorded forecast; live predictions are in the browser app, not here.
