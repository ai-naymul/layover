# Layover. Everything a judge needs runs without an API key or the raw feed capture.
PY ?= $(shell test -x .venv/bin/python && echo .venv/bin/python || echo python3)

.PHONY: help setup setup-build reproduce test web freeze store query cypher weekday alerts demo-data

help:
	@echo "make setup      install Python + web dependencies"
	@echo "make reproduce  benchmark F1, ablation, Relate cross-check -> eval/RESULTS.md and eval/WEEKDAY.md"
	@echo "make test       benchmark rule tests + the browser's Relate queries under Node"
	@echo "make query      open the committed graph data/layover.rl read-only and print what the app shows"
	@echo "make alerts     hybrid alert search with a recorded example vector"
	@echo "make cypher     a read-only Cypher prompt on data/layover.rl"
	@echo "make store      rebuild data/layover.rl from web/public/demo.json"
	@echo "make demo-data  export the weekday's first full hour, from 8:30 AM, then rebuild the store (needs the completed capture)"
	@echo "make web        build and serve the in-browser demo on http://localhost:4173"
	@echo "make freeze     rebuild data/bench/saturday-2026-12-05.json.gz (needs the local raw capture)"
	@echo "make weekday    freeze the pre-registered weekday capture and write eval/WEEKDAY.md (needs the raw capture)"

setup:
	python3 -m venv .venv && .venv/bin/pip install -q -r requirements.txt
	cd web && npm ci

setup-build:
	.venv/bin/pip install -q -r requirements-build.txt

reproduce:
	$(PY) eval/reproduce.py
	$(PY) eval/protocol.py > /dev/null
	node eval/policy.mjs
	node eval/calibrate.mjs
	node eval/holds.mjs

test:
	$(PY) -m unittest discover -s eval -p 'test_*.py'
	cd web && npm test

web:
	cd web && npm run build && npm run preview

freeze:
	$(PY) eval/freeze.py --capture data/capture --out data/bench/saturday-2026-12-05.json.gz --split halves

store:
	$(PY) core/store.py build

query:
	$(PY) core/store.py query

alerts:
	$(PY) core/store.py alerts "$(or $(QUESTION),elevator out of service at a transfer station)"

cypher:
	$(PY) core/store.py cypher

WEEKDAY = data/capture/weekday-2026-12-09
# Chosen by rule after the capture stopped early, before inspecting the hour: Wednesday, 8:30 AM in Boston.
DEMO_AT = $(shell $(PY) -c 'from datetime import datetime; from zoneinfo import ZoneInfo; print(int(datetime(2026, 12, 9, 8, 30, tzinfo=ZoneInfo("America/New_York")).timestamp()))')
demo-data:
	$(PY) core/export_web.py --capture $(WEEKDAY) --at $(DEMO_AT) --picked "8:30 AM, the first full hour of the capture, at the end of the morning peak; chosen by rule after the capture stopped early and before looking at that hour's results (the earlier 5:00 PM rule could not be applied because that hour was never recorded)"
	$(MAKE) store

weekday:
	$(PY) eval/freeze.py --capture $(WEEKDAY) --out data/bench/weekday-2026-12-09.json.gz --split test
	$(PY) eval/weekday.py data/bench/weekday-2026-12-09.json.gz --out eval/WEEKDAY.md
