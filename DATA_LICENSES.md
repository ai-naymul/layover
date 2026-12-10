# Data and licences

## Code

The code in this repository is MIT licensed (`LICENSE`).

## MBTA data

The transit data comes from the Massachusetts Bay Transportation Authority:

- the GTFS timetable, `MBTA_GTFS.zip`: for the weekday capture and the demo, the archive in force on Wednesday
  9 December 2026 (Winter 2027, version D, published 7 December 2026, SHA-256
  `19a319aa57fb8928b3cb04ebb9a0e49f414bf33951a724d508be6accbcfd30d7`); for the Saturday capture, the earlier
  archive ("Winter 2027, 2026-12-03T14:41:27+00:00, version D", SHA-256
  `9a71635b9d76190614c353ce692eaef6e06e1feecbb5e379c1f90747e384992c`), and
- the GTFS-Realtime feeds (TripUpdates, VehiclePositions, Alerts) from `https://cdn.mbta.com/realtime/`, recorded by
  `core/capture.py`.

Files in this repository that contain MBTA data, in reduced form: `data/layover.rl`, `web/public/demo.json` and
`data/bench/*.json.gz`.

The raw weekday capture is available in the
[weekday-capture-2026-12-09 release](https://github.com/ai-naymul/layover/releases/tag/weekday-capture-2026-12-09),
under the same MassDOT terms. The release archive has SHA-256
`194c83a0c0a296572705daf189850da97a527a8302db0b61ac1409946fa074b6`.
Verify the hash and extract into `data/capture/`, giving `data/capture/weekday-2026-12-09/`.
Run `make weekday`, then `make demo-data`, to rebuild the weekday benchmark, browser payload, and Relate store.

Live now calls the MBTA V3 API at `https://api-v3.mbta.com` from the reader's browser, under the same MassDOT
terms. Small real API samples for offline tests are saved in `web/test/fixtures/`.

MassDOT is the provider of this data. Its use is governed by the
[MassDOT Developers License Agreement](https://www.mass.gov/doc/developers-license-agreement-11132009/download), as
stated on the [MBTA GTFS page](https://www.mbta.com/developers/gtfs). This project is not affiliated with or endorsed
by MassDOT or the MBTA.

## Relate

[Relate](https://relatedb.ai) is Apache-2.0 licensed, copyright 2026 Neo4j, Inc.

- The web app bundles `@relate/relate-wasm` 1.5.0. Its licence text ships with the app as
  `web/public/RELATE_LICENSE.txt`.
- The Python scripts use `relate-db` 1.5.0, installed from PyPI and not redistributed here.

## Embedding model

The alert vectors in `web/public/demo.json` were computed once, at export time, with `BAAI/bge-small-en-v1.5` (MIT
licence) through `fastembed`. The model itself is not part of this repository or the app.
