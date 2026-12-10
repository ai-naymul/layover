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


def db():
    """A Relate connection belongs to the thread that opened it, and the server runs tools on worker threads, so
    each thread opens its own (read-only) connection to the same file."""
    if not hasattr(_local, "db"):
        _local.db = relate.connect(str(S.STORE), read_only=True, preview=S.PREVIEW)
    return _local.db


AT = db().execute("MATCH (m:Meta) RETURN m.snapshot AS ts").single()["ts"]
_scratch = Path(tempfile.mkdtemp(prefix="layover-")) / "what-if.rl"    # what-ifs never touch data/layover.rl
shutil.copyfile(S.STORE, _scratch)
_what_if = threading.Lock()
READ = ToolAnnotations(readOnlyHint=True, idempotentHint=True, openWorldHint=False)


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
    instructions=SCHEMA + "\n\nStart with missed_connections, use search_alerts for disruptions, what_if_hold for "
                          "a dispatcher's question, and read_cypher for anything else. Report times in Boston time.",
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
    for r in sorted(best.values(), key=lambda r: r["ra"])[: max(1, min(limit, 200))]:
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
            "extra_wait_minutes": round((nxt["dep"] - r["rd"]) / 60) if nxt else None,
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
