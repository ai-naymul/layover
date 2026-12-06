"""The MCP server's tools answer from any thread (the server runs tools on worker threads), and stay read-only.
Skipped when the optional `mcp` package is not installed (requirements-agent.txt)."""
import sys, unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "core"))
try:
    import mcp_server as M
except ImportError:
    M = None


@unittest.skipIf(M is None, "mcp not installed")
class AgentTools(unittest.TestCase):
    def test_tools_work_from_worker_threads(self):
        with ThreadPoolExecutor(4) as pool:
            missed = pool.submit(M.missed_connections, 5).result()
            alerts = pool.submit(M.search_alerts, "elevator").result()
            rows = pool.submit(M.read_cypher, "MATCH (l:Line) RETURN count(l) AS n").result()
        self.assertTrue(missed and missed[0]["station"])
        self.assertTrue(all("elevator" in a["alert"].lower() for a in alerts))
        self.assertEqual(rows["rows"][0]["n"], 19)

    def test_read_only(self):
        self.assertIn("error", M.read_cypher("CREATE (:X)"))


if __name__ == "__main__":
    unittest.main()
