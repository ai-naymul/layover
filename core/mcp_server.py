"""Layover as an MCP server: the transit graph in data/layover.rl as context for an AI agent.

Four read-only tools over the committed Relate store, running the same Cypher files as the app
(web/src/cypher/): the graph's schema, the missed connections predicted at the stored moment with each one's
next chance, a full-text search of the service alerts in force joined to the stations they name, and read-only
Cypher for anything else. The store is opened read-only, so an agent cannot change it.

  pip install -r requirements-agent.txt            (Python 3.10 or newer)
  claude mcp add layover -- .venv/bin/python core/mcp_server.py
"""
from __future__ import annotations
import sys, threading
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
READ = ToolAnnotations(readOnlyHint=True, idempotentHint=True, openWorldHint=False)


def boston(ts: int | None) -> str | None:
    return None if ts is None else datetime.fromtimestamp(ts, S.BOSTON).strftime("%a %-d %b %Y, %-I:%M:%S %p")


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
(:Trip)-[:STOPS_AT {{seq, sa, sd, ra, rd}}]->(:Stop)
    sa/sd: timetable arrival/departure; ra/rd: the feed's predicted arrival/departure (null if none)
(:Alert {{id, header, effect, cause, active_from, active_to, embedding}})-[:AFFECTS]->(:Stop) or (:Line)
(:Meta {{capture, snapshot}})

Indexes: vector index `av` on Alert.embedding, full-text index `at` on Alert.header (english analyzer).
A connection is missed when it works on the timetable but every walking route between the two trains misses
on the predictions."""

server = MCPServer(
    name="layover",
    instructions=SCHEMA + "\n\nStart with missed_connections, use search_alerts for disruptions, and read_cypher "
                          "for anything else. Report times in Boston time.",
)


@server.tool(annotations=READ)
def schema() -> str:
    """The graph's labels, relationships, properties, indexes and time units."""
    return SCHEMA


@server.tool(annotations=READ)
def missed_connections(limit: int = 30) -> list[dict]:
    """Connections that work on the timetable but are missed on the feed's predictions, one per pair of trains,
    soonest first: where, by how much, and the rider's next chance on the line they missed and what it costs."""
    best = {}
    for r in S.run(db(), (S.CYPHER / "missed.cypher").read_text()):
        k = (r["ta"], r["tb"])
        if k not in best or r["short_by"] < best[k]["short_by"]:
            best[k] = r
    out = []
    for r in sorted(best.values(), key=lambda r: r["ra"])[: max(1, min(limit, 200))]:
        nxt = r["next"]
        out.append({
            "station": r["at"], "feeder_line": r["feeder"], "feeder_to": r["feeder_to"],
            "connecting_line": r["connect"], "connecting_to": r["connect_to"],
            "feeder_due": boston(r["sa"]), "feeder_predicted": boston(r["ra"]),
            "connection_due_to_leave": boston(r["sd"]), "connection_predicted_to_leave": boston(r["rd"]),
            "walk_seconds": r["walk"], "short_by_seconds": r["short_by"],
            "next_chance": boston(nxt["dep"]) if nxt else None,
            "extra_wait_minutes": round((nxt["dep"] - r["rd"]) / 60) if nxt else None,
            "feeder_trip": r["ta"], "connecting_trip": r["tb"], "from_platform": r["stop_a"], "to_platform": r["stop_b"],
        })
    return out


@server.tool(annotations=READ)
def search_alerts(words: str) -> list[dict]:
    """Service alerts in force at the stored moment whose text matches these words (full-text index), with the
    stations they name and the other lines reachable from there by transfer."""
    from_web = (S.CYPHER / "words.cypher").read_text()
    text = " ".join("".join(ch if ch.isalnum() or ch in "'-" else " " for ch in words).split())[:200]
    if not text:
        return []
    rows = S.run(db(), from_web, {"text": text, "t": AT})
    names = {r["id"]: r["name"] for r in S.run(db(), "MATCH (s:Stop)-[:AT]->(st:Station) RETURN s.id AS id, st.name AS name")}
    return [{"alert": r["header"], "effect": r["effect"], "lines": r["lines"],
             "stations": sorted({names.get(s, s) for s in r["stops"]}),
             "other_lines_by_transfer": sorted({l for _, l in r["links"] if l}),
             "their_trains_leaving_there_this_hour": r["trains"]} for r in rows]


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
