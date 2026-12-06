"""The hybrid query — vector + graph in ONE Cypher statement (Relate's signature).

A rider (or an agent) asks in free text; Relate vector-matches the semantically-closest service
alerts AND, in the same query, traverses the graph from each matched alert to the transfers it
affects. Neither a vector store (no graph hops) nor a plain graph (no semantic match of messy
free text) can do this in one shot.

Run: .venv/bin/python core/hybrid.py "accessible path between platforms at Downtown Crossing"
"""
from __future__ import annotations
import sys
from pathlib import Path

import relate
from fastembed import TextEmbedding

RL = Path(__file__).resolve().parent.parent / "data" / "transit.rl"

HYBRID = """
MATCH (a:Alert)
SEARCH a IN (VECTOR INDEX alert_vec FOR $q LIMIT 4) SCORE AS relevance
OPTIONAL MATCH (a)-[:AFFECTS]->(s:Stop)-[:TRANSFER]-(s2:Stop)
WITH a, relevance, s, collect(DISTINCT s2.name)[..6] AS transfers
RETURN a.header AS alert, round(relevance, 3) AS score,
       collect(DISTINCT s.name) AS affected_stops,
       head(collect(transfers)) AS transfers_at_risk
ORDER BY score DESC
"""


def main():
    q = sys.argv[1] if len(sys.argv) > 1 else "no accessible path between the platforms"
    qvec = list(TextEmbedding("BAAI/bge-small-en-v1.5").embed([q]))[0].tolist()
    conn = relate.connect(str(RL), read_only=True)
    print(f'query: "{q}"\n')
    for r in conn.execute(HYBRID, {"q": qvec}):
        print(f"  [{r['score']}] {r['alert'][:88]}")
        if r["affected_stops"]:
            print(f"        affects: {', '.join(x for x in r['affected_stops'] if x)[:80]}"
                  f"  | transfers at risk: {', '.join(r['transfers_at_risk'] or [])[:70]}")


if __name__ == "__main__":
    main()
