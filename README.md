# Layover

**A live transit graph that runs in your browser — no server — and shows which connections across the whole city are about to break.**

> ⚠️ Work in progress (Relate by Neo4j Hackathon, Dec 2026). Built with [Relate / RelateDB](https://relatedb.ai).

## Use case
Your transit app reroutes *you* around a delay. It can't show you the *whole network's* connections failing live. Layover ingests a city's **GTFS-Realtime** feed and, as delays stream in, traverses the **transfer graph** (multi-hop) and vector-searches the free-text **service alerts** to answer, in one query: *which transfers across the city break in the next N minutes, and why* — entirely client-side.

The relationships that matter: `Trip →(STOPS_AT)→ Stop →(TRANSFER)→ Stop ←(STOPS_AT)← Trip`. A feeder trip's live delay propagates along transfer edges and changes whether a connection still holds — something a per-stop delay number can't see.

## How it uses Relate
- **Mode:** in-memory / OPFS **in the browser (WASM)** for the live demo; a single-file `transit.rl` for the Python core + the reproducible benchmark.
- **Why this mode:** the whole point is a live graph *where the questions are* (your browser), with no server to deploy — Relate's embedded WASM build makes the hybrid vector+graph query run client-side.
- **What the graph models:** stops, routes, trips, scheduled + real-time arrivals/departures, transfer edges, and free-text service alerts (vector-indexed) linked to the routes/stops they affect.

## Setup and run
*(filled in as the build lands — see the open issues for progress.)*
```bash
# core (Python)
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python core/capture.py --out data/capture   # record a live feed window
# benchmark (no API key)
make reproduce
# in-browser demo
cd web && npm install && npm run dev
```

## Where the data lives
- A committed single-file Relate store at `data/transit.rl` (inspect with `relate info --database data/transit.rl`).
- A curated held-out feed window under `data/` for the self-validating benchmark.
- Live data: MBTA GTFS-Realtime (`https://cdn.mbta.com/realtime/*.pb`), no API key. Licenses in `docs/DATA_LICENSES.md`.
