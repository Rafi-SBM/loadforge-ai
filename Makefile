PYTHON ?= python3
WEB_DIR := web

.PHONY: test build demo compose-config
test:
	$(PYTHON) -m pytest -q
	web/node_modules/.bin/tsc -p worker/tsconfig.json --noEmit
build:
	npm run build --prefix $(WEB_DIR)
demo:
	$(PYTHON) -m runner.loadforge.cli demo --scenario db_pool
compose-config:
	docker compose -f lab/compose.yml config --quiet
