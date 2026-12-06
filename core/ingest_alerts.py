"""Vector/alert layer — the hybrid half. Load GTFS-RT service alerts as Alert nodes, embed their
free text (384-d ONNX, local, no key), link them into the graph, and build the vector index.

This is what makes Layover a Relate HYBRID (vector + graph in one Cypher query), not just a graph:
free-text alerts ("no accessible path between the platforms at …") are matched semantically, then
the graph traverses from the matched alert to the stops/routes/transfers it affects.

Run: .venv/bin/python core/ingest_alerts.py [--window data/capture/<ts>.json]
"""
from __future__ import annotations
import argparse, glob, json
from pathlib import Path

import relate
from fastembed import TextEmbedding

ROOT = Path(__file__).resolve().parent.parent
RL = ROOT / "data" / "transit.rl"
DIM = 384


def alerts_from_window(path: Path) -> list[dict]:
    rec = json.loads(path.read_text())
    return rec.get("alerts", [])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--window", type=Path, default=None)
    args = ap.parse_args()
    if args.window is None:
        files = sorted(glob.glob(str(ROOT / "data" / "capture" / "*.json")), key=lambda f: int(Path(f).stem))
        args.window = Path(files[-1])
    alerts = alerts_from_window(args.window)
    # dedupe by id, keep ones with text
    seen, rows = set(), []
    for a in alerts:
        if a["id"] in seen or not (a.get("header") or a.get("description")):
            continue
        seen.add(a["id"])
        rows.append(a)
    print(f"alerts: {len(rows)} (from {args.window.name})")

    texts = [(a.get("header", "") + ". " + a.get("description", ""))[:1000] for a in rows]
    embedder = TextEmbedding("BAAI/bge-small-en-v1.5")
    vecs = [v.tolist() for v in embedder.embed(texts)]

    conn = relate.connect(str(RL))
    conn.execute("MATCH (a:Alert) DETACH DELETE a")  # refresh
    node_rows = [{"id": a["id"], "header": a.get("header", "")[:300],
                  "desc": a.get("description", "")[:1500], "emb": v}
                 for a, v in zip(rows, vecs)]
    for i in range(0, len(node_rows), 500):
        conn.execute("UNWIND $rows AS r CREATE (a:Alert {id:r.id, header:r.header, description:r.desc, "
                     "embedding: vector(r.emb, 384, FLOAT32)})", {"rows": node_rows[i:i+500]})
    conn.execute("""CREATE VECTOR INDEX alert_vec IF NOT EXISTS FOR (a:Alert) ON (a.embedding)
                    OPTIONS {indexConfig: {`vector.dimensions`: 384, `vector.similarity_function`: 'cosine'}}""")

    # link alerts into the graph (only to subway stops/routes that exist)
    aff_stop, aff_route = [], []
    for a in rows:
        for inf in a.get("informed", []):
            if inf.get("stop_id"):
                aff_stop.append({"a": a["id"], "s": inf["stop_id"]})
            if inf.get("route_id"):
                aff_route.append({"a": a["id"], "r": inf["route_id"]})
    for i in range(0, len(aff_stop), 2000):
        conn.execute("UNWIND $rows AS r MATCH (a:Alert {id:r.a}), (s:Stop {id:r.s}) MERGE (a)-[:AFFECTS]->(s)",
                     {"rows": aff_stop[i:i+2000]})
    for i in range(0, len(aff_route), 2000):
        conn.execute("UNWIND $rows AS r MATCH (a:Alert {id:r.a}), (x:Route {id:r.r}) MERGE (a)-[:AFFECTS]->(x)",
                     {"rows": aff_route[i:i+2000]})
    conn.flush()

    n_as = conn.execute("MATCH (:Alert)-[e:AFFECTS]->(:Stop) RETURN count(e) AS n").single()["n"]
    n_ar = conn.execute("MATCH (:Alert)-[e:AFFECTS]->(:Route) RETURN count(e) AS n").single()["n"]
    print(f"Alert nodes: {len(node_rows)}  AFFECTS->Stop: {n_as}  AFFECTS->Route: {n_ar}  vector index: alert_vec")


if __name__ == "__main__":
    main()
