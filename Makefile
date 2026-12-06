# Layover. Everything a judge needs runs without an API key or the raw feed capture.
PY ?= $(shell test -x .venv/bin/python && echo .venv/bin/python || echo python3)

.PHONY: help setup reproduce test web freeze

help:
	@echo "make setup      install Python + web dependencies"
	@echo "make reproduce  benchmark: held-out F1, ablation, Relate cross-check -> eval/RESULTS.md"
	@echo "make test       benchmark rule tests + the browser's Relate queries under Node"
	@echo "make web        build and serve the in-browser demo on http://localhost:4173"
	@echo "make freeze     rebuild data/bench/saturday-2026-12-05.json.gz (needs the local raw capture)"

setup:
	python3 -m venv .venv && .venv/bin/pip install -q -r requirements.txt
	cd web && npm ci

reproduce:
	$(PY) eval/reproduce.py

test:
	$(PY) -m unittest discover -s eval -p 'test_*.py'
	cd web && npm test

web:
	cd web && npm run build && npm run preview

freeze:
	$(PY) eval/freeze.py --capture data/capture --out data/bench/saturday-2026-12-05.json.gz --split halves
