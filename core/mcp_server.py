"""Layover as an MCP server: the transit graph in data/layover.rl as context for an AI agent.

Five tools over the committed Relate store, running the same Cypher files as the app (web/src/cypher/): the
graph's schema, the missed connections predicted at the stored moment with each one's next chance, a full-text
search of the service alerts in force joined to the stations they name, read-only Cypher for anything else, and a
dispatcher's what-if (hold a train, count again) run inside a transaction that is always rolled back. The
committed store is only ever opened read-only; the what-if works on a private copy, so an agent cannot change it.

  pip install -r requirements-agent.txt            (Python 3.10 or newer)
  claude mcp add layover -- .venv/bin/python core/mcp_server.py
"""
from __future__ import annotations
import shutil, sys, tempfile, threading
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import relate
import store as S
from mcp.server.mcpserver import MCPServer
from mcp.types import ToolAnnotations

_local = threading.local()
# --no-outcomes: the agent decides without the future. The server works on a private copy of the store with every
# recorded outcome (final and observed times, TRUTH_AT edges) removed, so even read_cypher cannot see what happened.
NO_OUTCOMES = "--no-outcomes" in sys.argv
STORE = S.STORE
# --forecast 9:00: a private store built from the same recorded hour at another forecast (the committed file is 8:30)
FORECAST = sys.argv[sys.argv.index("--forecast") + 1] if "--forecast" in sys.argv else None
if FORECAST:
    import contextlib, json
    snaps = json.loads(S.PAYLOAD.read_text())["snapshots"]
    clock = lambda ts: (lambda d: f"{d.hour % 12 or 12}:{d.minute:02d}")(datetime.fromtimestamp(ts, S.BOSTON))
    pick = next((i for i, sn in enumerate(snaps) if clock(sn["ts"]) == FORECAST), None)
    if pick is None:
        sys.exit(f"--forecast {FORECAST}: the recorded forecasts are at {', '.join(clock(sn['ts']) for sn in snaps)}")
    STORE = Path(tempfile.mkdtemp(prefix="layover-forecast-")) / "layover.rl"
    with contextlib.redirect_stdout(sys.stderr):           # stdout carries the MCP protocol
        S.build(STORE, S.PAYLOAD, pick)
if NO_OUTCOMES:
    blind = Path(tempfile.mkdtemp(prefix="layover-blind-")) / "layover.rl"
    shutil.copyfile(STORE, blind)
    STORE = blind
    _strip = relate.connect(str(STORE), preview=S.PREVIEW)
    _strip.execute("MATCH ()-[e:STOPS_AT]->() SET e.fa = null, e.fd = null, e.oa = null, e.od = null, e.truth = null")
    _strip.execute("MATCH ()-[t:TRUTH_AT]->() DELETE t")
    _strip.close()


def db():
    """A Relate connection belongs to the thread that opened it, and the server runs tools on worker threads, so
    each thread opens its own (read-only) connection to the same file."""
    if not hasattr(_local, "db"):
        _local.db = relate.connect(str(STORE), read_only=True, preview=S.PREVIEW)
    return _local.db


AT = db().execute("MATCH (m:Meta) RETURN m.snapshot AS ts").single()["ts"]
_scratch = Path(tempfile.mkdtemp(prefix="layover-")) / "what-if.rl"    # what-ifs never touch data/layover.rl
shutil.copyfile(STORE, _scratch)
_what_if = threading.Lock()
READ = ToolAnnotations(readOnlyHint=True, idempotentHint=True, openWorldHint=False)
# How often an arrival forecast this far ahead came later than a margin: web/src/calibration.js, measured by
# eval/calibrate.mjs on the recorded weekday morning after the demo hour (the app uses the same table).
import json as _json
_CAL = _json.loads((S.ROOT / "web/src/calibration.js").read_text().split("export default", 1)[1].strip().rstrip(";"))


def risk(lead_seconds: float, margin: float) -> float:
    lead = lead_seconds / 60
    b = next((b for b in _CAL["buckets"] if b["lead_min"][0] <= lead < b["lead_min"][1]), _CAL["buckets"][-1])
    i = next((i for i, x in enumerate(b["later_by"]) if x > margin), None)
    return 0.05 if i is None else round(1 - b["pct"][i] / 100 + 0.05, 2)


def boston(ts: int | None) -> str | None:
    if ts is None:
        return None
    dt = datetime.fromtimestamp(ts, S.BOSTON)
    return dt.strftime("%a ") + str(dt.day) + dt.strftime(" %b %Y, ") + dt.strftime("%I:%M:%S %p").lstrip("0")


def plain(v):
    """Relate values as JSON: nodes and relationships become their properties."""
    if isinstance(v, (str, int, float, bool)) or v is None:
        return v
    if isinstance(v, dict):
        return {k: plain(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [plain(x) for x in v]
    props = getattr(v, "properties", None)
    return {k: plain(x) for k, x in dict(props).items()} if props is not None else str(v)


SCHEMA = f"""Layover: one recorded hour of the Boston MBTA (subway, light rail, commuter rail) as a Relate graph.

The predictions stored are the MBTA GTFS-Realtime feed as published at {boston(AT)} Boston time (Unix {AT}).
All times are Unix seconds; Boston is America/New_York. To read one in Cypher:
CASE WHEN r.rd IS NULL THEN null ELSE toString(datetime({{epochSeconds: r.rd, timezone: 'America/New_York'}})) END
(keep the CASE: in Relate 1.5 a null epochSeconds property gives the current time, not null).

(:Line {{id, name, color, mode}})               mode: subway | light_rail | commuter_rail
(:Station {{id, name, lat, lon}})
(:Stop {{id, name, lat, lon}})-[:AT]->(:Station)  a platform
(:Stop)-[:ON_LINE]->(:Line)
(:Stop)-[:TRANSFER {{min_time}}]->(:Stop)        walk between platforms, seconds (MBTA transfers.txt)
(:Trip {{id, direction, headsign, added}})-[:ON]->(:Line)
(:Trip)-[:STOPS_AT {{seq, sa, sd, ra, rd, fa, fd, oa, od, truth}}]->(:Stop)
(:Trip)-[:TRUTH_AT {{fa, fd, oa, od}}]->(:Stop) includes recorded platforms absent from the timetable.
    sa/sd: timetable arrival/departure; ra/rd: the feed's predicted arrival/departure (null if none)
    fa/fd: final predicted arrival/departure; oa/od: observed arrival/departure (null if none)
    truth: this stop event was present in the recorded truth. For outcomes, use oa and od only when both
    trains have their respective observed times on a walking route, otherwise use fa and fd.
(:Alert {{id, header, effect, cause, active_from, active_to, embedding}})-[:AFFECTS]->(:Stop) or (:Line)
(:Meta {{capture, snapshot}})

Indexes: vector index `av` on Alert.embedding, full-text index `at` on Alert.header (english analyzer).
A connection is missed when it works on the timetable but every walking route between the two trains misses
on the predictions."""

server = MCPServer(
    name="layover",
    instructions=SCHEMA + "\n\nStart with missed_connections or dispatcher_brief, use search_alerts for disruptions, "
                          "what_if_hold for a dispatcher's question, and read_cypher for anything else. Report times in "
                          "Boston time." + (" Recorded outcomes are hidden in this session: decide from the forecast."
                                            if NO_OUTCOMES else ""),
)


@server.tool(annotations=READ)
def schema() -> str:
    """The graph's labels, relationships, properties, indexes and time units."""
    return SCHEMA


@server.tool(annotations=READ)
def missed_connections(limit: int = 30) -> list[dict]:
    """Connections that work on the timetable but are missed on the feed's predictions, one per pair of trains,
    soonest first, journeys only (the second train goes somewhere the first does not): where, by how much, and the
    rider's next chance (the next train on any line, from a platform they can walk to, that calls at the missed train's next and last stations), and its cost."""
    best = {}
    for r in S.run(db(), (S.CYPHER / "missed.cypher").read_text(), {"all": False}):
        k = (r["ta"], r["tb"])
        if k not in best or r["short_by"] < best[k]["short_by"]:
            best[k] = r
    out = []
    upcoming = [r for r in best.values() if r["rd"] is not None and r["rd"] >= AT]   # trains already gone are not decisions
    for r in sorted(upcoming, key=lambda r: r["ra"])[: max(1, min(limit, 200))]:
        nxt = r["next"]
        out.append({
            "forecast_at": boston(AT), "forecast_timestamp": AT,
            "station": r["at"], "feeder_line": r["feeder"], "feeder_to": r["feeder_to"],
            "connecting_line": r["connect"], "connecting_to": r["connect_to"],
            "feeder_due": boston(r["sa"]), "feeder_predicted": boston(r["ra"]),
            "connection_due_to_leave": boston(r["sd"]), "connection_departure": boston(r["rd"]),
            "connection_departure_basis": "predicted" if r["predicted"] else "timetable",
            "feeder_arrival_basis": "predicted",
            "walk_seconds": r["walk"], "short_by_seconds": r["short_by"],
            "next_chance_scope": "next train on any line that calls at the missed train's next and last stations",
            "next_chance_line": nxt["line"] if nxt else None,
            "next_chance": boston(nxt["dep"]) if nxt else None,
            "next_chance_basis": ("predicted" if nxt["live"] else "timetable") if nxt else None,
            "next_chance_to": nxt["to"] if nxt else None, "next_chance_from_station": nxt["at"] if nxt else None,
            "next_chance_walk_seconds": nxt["walk"] if nxt else None,
            "extra_wait_minutes": (nxt["dep"] // 60 - r["rd"] // 60) if nxt else None,
            "feeder_trip": r["ta"], "connecting_trip": r["tb"], "from_platform": r["stop_a"], "to_platform": r["stop_b"],
        })
    return out


@server.tool(annotations=READ)
def search_alerts(words: str) -> list[dict]:
    """Service alerts in force at the stored moment matching these words (hybrid search for a recorded example question, otherwise full-text), with the
    stations they name and the other lines reachable from there by transfer."""
    rows = S.search_alerts(db(), words, AT)
    names = {r["id"]: r["name"] for r in S.run(db(), "MATCH (s:Stop)-[:AT]->(st:Station) RETURN s.id AS id, st.name AS name")}
    return [{"alert": r["header"], "effect": r["effect"], "lines": r["lines"],
             "stations": sorted({names.get(s, s) for s in r["stops"]}),
             "other_lines_by_transfer": sorted({l for _, l in r["links"] if l}),
             "their_trains_leaving_there_this_hour": r["trains"]} for r in rows]


def pairs(conn) -> dict:
    best = {}
    for r in S.run(conn, (S.CYPHER / "missed.cypher").read_text(), {"all": False}):
        k = (r["ta"], r["tb"])
        if k not in best or r["short_by"] < best[k]["short_by"]:
            best[k] = r
    return best


@server.tool(annotations=ToolAnnotations(readOnlyHint=True, idempotentHint=True, openWorldHint=False))
def what_if_hold(connecting_trip: str, seconds: int, at_station: str | None = None) -> dict:
    """A dispatcher's what-if: the connecting train waits `seconds` at `at_station` (default: its first predicted
    stop) and stays that much later for the rest of its run. Relate counts the missed connections again inside a
    transaction that is then rolled back, and this returns which connections the hold saves and which it breaks."""
    seconds = max(0, min(int(seconds), 900))
    with _what_if:
        conn = relate.connect(str(_scratch), preview=S.PREVIEW)
        conn.autocommit = False
        try:
            where = ("MATCH (t:Trip {id: $trip})-[e:STOPS_AT]->(:Stop)-[:AT]->(st:Station) WHERE st.name = $station "
                     "RETURN e.seq AS seq ORDER BY seq LIMIT 1") if at_station else \
                    "MATCH (t:Trip {id: $trip})-[e:STOPS_AT]->(:Stop) WHERE e.rd IS NOT NULL RETURN e.seq AS seq ORDER BY seq LIMIT 1"
            found = S.run(conn, where, {"trip": connecting_trip, "station": at_station})
            if not found:
                return {"error": f"trip {connecting_trip} has no predicted stop" + (f" at {at_station}" if at_station else "")}
            cohort, before = S.hold_cohort(conn, connecting_trip, AT)
            S.run(conn, (S.CYPHER / "hold.cypher").read_text(), {"tb": connecting_trip, "seq": found[0]["seq"], "hold": seconds})
            after = S.run(conn, (S.CYPHER / "hold_feasibility.cypher").read_text(), {"pairs": cohort})
        finally:
            conn.rollback()                              # the hold existed only inside this transaction
            conn.close()
    changes = S.hold_changes(before, after)
    brief = lambda r: {"station": r["at"], "feeder_line": r["feeder"], "connecting_line": r["connect"],
                       "connecting_trip": r["tb"], "feeder_predicted": boston(r["ra"]), "short_by_seconds": r["short_by"]}
    return {"forecast_at": boston(AT), "forecast_timestamp": AT,
            "cohort_arrivals_from": boston(AT), "cohort_arrivals_until": boston(AT + 3600),
            "held": connecting_trip, "seconds": seconds, "from_stop_sequence": found[0]["seq"],
            "missed_before": changes["missed_before"], "missed_after": changes["missed_after"],
            "cohort": changes["cohort"],
            "saved": [brief(r) for r in changes["saved"]],
            "broken": [brief(r) for r in changes["broken"]],
            "note": "Connection-timing scenario: only this train's times change; ridership and other operations are not modelled. Run in a Relate transaction and rolled back."}


def _hold_once(conn, trip: str, seq: int, seconds: int, cohort: list) -> list:
    """Hold `trip` from stop sequence `seq` inside the open transaction and return the cohort's feasibility after."""
    S.run(conn, (S.CYPHER / "hold.cypher").read_text(), {"tb": trip, "seq": seq, "hold": seconds})
    return S.run(conn, (S.CYPHER / "hold_feasibility.cypher").read_text(), {"pairs": cohort})


@server.tool(annotations=ToolAnnotations(readOnlyHint=True, idempotentHint=True, openWorldHint=False))
def dispatcher_brief(limit: int = 5, station: str | None = None, min_wait_minutes: int = 10) -> dict:
    """The most urgent hold decisions at the stored moment, compared deterministically. For each connecting train
    that warned connections are short for (soonest deadline first): no hold versus 30 s, 1 min and 2 min, each run in
    a Relate transaction that is rolled back. Returns, per option, which warned connections become feasible (with the
    margin left), which other connections break and where, plus close-call flags, alerts that affect the walk at the
    transfer, and the next chance if nothing is done. Only decisions worth a hold are included: a warned rider would
    otherwise wait at least `min_wait_minutes` (or there is no later train). It proposes nothing: the numbers are for a
    person to decide."""
    worth = lambda r: r["next"] is None or r["next"]["dep"] // 60 - r["rd"] // 60 >= min_wait_minutes
    rows = [r for r in pairs(db()).values() if r["seq_b"] is not None and AT <= r["rd"] <= AT + 1200
            and (station is None or r["dest"] == station or r["at"] == station)]
    keep = {(r["tb"], r["seq_b"]) for r in rows if worth(r)}
    rows = [r for r in rows if (r["tb"], r["seq_b"]) in keep]
    groups = {}
    for r in sorted(rows, key=lambda r: (r["rd"], r["tb"])):
        groups.setdefault((r["tb"], r["seq_b"]), []).append(r)
    alerts_q = (S.CYPHER / "transfer_alerts.cypher").read_text()
    out = []
    with _what_if:
        for (trip, seq), warned in list(groups.items())[: max(1, min(int(limit), 20))]:
            conn = relate.connect(str(_scratch), preview=S.PREVIEW)
            conn.autocommit = False
            try:
                cohort, before = S.hold_cohort(conn, trip, AT)
                options = []
                for seconds in (30, 60, 120):
                    after = _hold_once(conn, trip, seq, seconds, cohort)
                    conn.rollback()                      # each option starts from the forecast, not the last hold
                    changes = S.hold_changes(before, after)
                    saved = {(x["ta"], x["tb"]) for x in changes["saved"]}
                    left = {(x["ta"], x["tb"]): x["short_by"] for x in after}   # best route after the hold
                    options.append({
                        "hold_seconds": seconds,
                        "warned_made_feasible": [{"feeder_trip": w["ta"], "station": w["at"], "margin_seconds": -left[(w["ta"], w["tb"])],
                                                  "share_of_forecasts_this_far_ahead_later_than_margin":
                                                      risk(w["ra"] - AT, -left[(w["ta"], w["tb"])])}
                                                 for w in warned if (w["ta"], w["tb"]) in saved and (w["ta"], w["tb"]) in left],
                        "warned_still_missed": [{"feeder_trip": w["ta"], "station": w["at"],
                                                 "short_by_seconds": left.get((w["ta"], w["tb"]), w["short_by"] - seconds)}
                                                for w in warned if (w["ta"], w["tb"]) not in saved],
                        "other_made_feasible": [{"station": x["at"], "feeder_line": x["feeder"], "connecting_line": x["connect"],
                                                 "feeder_trip": x["ta"], "connecting_trip": x["tb"]}
                                                for x in changes["saved"] if (x["ta"], x["tb"]) not in {(w["ta"], w["tb"]) for w in warned}],
                        "broken": [{"station": x["at"], "feeder_line": x["feeder"], "connecting_line": x["connect"],
                                    "feeder_trip": x["ta"], "connecting_trip": x["tb"], "now_short_by_seconds": x["short_by"]}
                                   for x in changes["broken"]],
                        "connections_checked": changes["cohort"],
                    })
            finally:
                conn.rollback()
                conn.close()
            w0 = warned[0]
            alerts = S.run(db(), alerts_q, {"stop_a": w0["stop_a"], "stop_b": w0["stop_b"], "t": AT})
            out.append({
                "connecting_trip": trip, "connecting_line": w0["connect"], "connecting_to": w0["connect_to"],
                "hold_at_station": w0["dest"], "decide_by": boston(w0["rd"]),
                "departure_basis": "predicted" if w0["predicted"] else "timetable",
                "warned": [{"feeder_trip": w["ta"], "feeder_line": w["feeder"], "station": w["at"],
                            "feeder_predicted": boston(w["ra"]), "walk_seconds": w["walk"], "short_by_seconds": w["short_by"],
                            "close_call": abs(w["short_by"]) < 60,
                            "next_chance": boston(w["next"]["dep"]) if w["next"] else None,
                            "next_chance_line": w["next"]["line"] if w["next"] else None,
                            "next_chance_basis": ("predicted" if w["next"]["live"] else "timetable") if w["next"] else None,
                            "extra_wait_minutes": (w["next"]["dep"] // 60 - w["rd"] // 60) if w["next"] else None}
                           for w in warned],
                "alerts_affecting_the_walk": [{"station": a["at"], "alert": a["header"], "effect": a["effect"]} for a in alerts],
                "options": options,
            })
    return {"forecast_at": boston(AT), "forecast_timestamp": AT, "outcomes_hidden": NO_OUTCOMES,
            "close_call_rate": "On the recorded weekday about half of warnings under a minute short came true (eval/POLICY.md).",
            "forecast_error": "Arrivals came later than forecast by a median of 7 s under 5 minutes ahead, 33 s at 5 to 10 and "
                              "73 s at 10 to 20 minutes (recorded weekday after the demo hour, web/src/calibration.js). Each "
                              "feasible option gives the share of forecasts that far ahead that came later than its margin.",
            "note": "Connection-timing scenarios: only the held train's times change; ridership, other trains and operations "
                    "are not modelled. Every hold ran in a Relate transaction and was rolled back.",
            "decisions": out}


@server.tool(annotations=READ)
def reveal_outcomes(pairs_to_check: list[list[str]]) -> dict:
    """After deciding: what really happened to these [feeder_trip, connecting_trip] pairs, from recorded vehicle
    positions or the feed's final predictions, with the recorded margin (so a proposed hold can be checked: a hold of
    h seconds would have rescued a connection that really was missed by at most h). Unavailable while outcomes are
    hidden (--no-outcomes)."""
    if NO_OUTCOMES:
        return {"error": "Outcomes are hidden in this session (--no-outcomes). Decide first; reveal in a separate session."}
    q = (S.CYPHER / "outcome.cypher").read_text()
    res = []
    for ta, tb in pairs_to_check[:50]:
        r = S.run(db(), q, {"ta": ta, "tb": tb})
        final = (r[0]["final"] or {}) if r else {}
        res.append({"feeder_trip": ta, "connecting_trip": tb, "outcome": r[0]["outcome"] if r else "unknown",
                    "resolved_at": boston(r[0]["resolveAt"]) if r and r[0]["resolveAt"] else None,
                    # recorded best-route margin: negative is how short the rider really was; a hold of h seconds
                    # would have rescued the connection if h >= -margin
                    "recorded_margin_seconds": final.get("margin")})
    return {"outcomes": res}


@server.tool(annotations=READ)
def read_cypher(query: str) -> dict:
    """Run one read-only Cypher query on the graph (writes are refused by the store). Up to 100 rows."""
    try:
        rows = S.run(db(), query)
    except Exception as err:  # hand Relate's message back so the agent can fix its query
        return {"error": str(err).splitlines()[0]}
    return {"rows": plain(rows[:100]), "row_count": len(rows), "truncated": len(rows) > 100}


if __name__ == "__main__":
    server.run()
