"""Smoke-test: confirm Relate's hybrid vector+graph query works as the project needs.

Part of the Day-1 Gate (issue #1). Run: .venv/bin/python core/relate_check.py
Verified 5 Dec 2026 against relate-db 1.5.0 (Cypher 25): vector() literals, CREATE VECTOR INDEX
with OPTIONS{indexConfig}, and SEARCH ... SCORE AS all work and rank by cosine similarity.
"""
import relate


def main() -> None:
    conn = relate.connect(":memory:")
    conn.execute("CREATE (:Stop {id:'A', name:'Alewife'})")
    assert conn.execute("MATCH (s:Stop) RETURN count(s) AS n").single()["n"] == 1

    conn.execute("CREATE (:Alert {id:'a1', route_id:'Red', embedding: vector([1.0,0.0,0.0], 3, FLOAT32)})")
    conn.execute("CREATE (:Alert {id:'a2', route_id:'Red', embedding: vector([0.0,1.0,0.0], 3, FLOAT32)})")
    conn.execute(
        """CREATE VECTOR INDEX alert_vec IF NOT EXISTS FOR (a:Alert) ON (a.embedding) WITH [a.route_id]
           OPTIONS {indexConfig: {`vector.dimensions`: 3, `vector.similarity_function`: 'cosine'}}"""
    )
    rows = list(conn.execute(
        """MATCH (a:Alert)
           SEARCH a IN (VECTOR INDEX alert_vec FOR $vec WHERE a.route_id IN $r LIMIT 2) SCORE AS score
           RETURN a.id AS id, round(score,3) AS score ORDER BY score DESC""",
        {"vec": [0.9, 0.1, 0.0], "r": ["Red"]},
    ))
    assert rows and rows[0]["id"] == "a1" and rows[0]["score"] > rows[1]["score"], rows
    ver = {c["name"]: c["versions"] for c in conn.execute("CALL dbms.components()")}
    print("OK — hybrid vector+graph SEARCH works. rows:", rows)
    print("versions:", ver)


if __name__ == "__main__":
    main()
