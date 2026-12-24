.PHONY: bootstrap lint format format-check typecheck test verify

bootstrap:
	go mod download
	pnpm install --frozen-lockfile
	go test ./tests -run '^TestLocalDefaults$$'

lint:
	go vet ./...
	pnpm exec biome lint .

format:
	go fmt ./...
	pnpm exec biome format --write .

format-check:
	@files=$$(gofmt -l $$(go list -f '{{.Dir}}' ./...)) && test -z "$$files" || { echo "$$files"; exit 1; }
	pnpm exec biome format .

typecheck:
	pnpm exec tsc --noEmit

test:
	go test -race ./...

verify: dependencies build lint format-check typecheck test

COMPOSE_PROJECT ?= tezroq
export LOCAL_UID ?= $(shell id -u)
.PHONY: up down migrate seed
up:
	mkdir -p .local-bin .local-mail
	CGO_ENABLED=0 GOOS=linux go build -trimpath -o .local-bin/ ./apps/api ./apps/worker ./apps/migrate
	cp infra/Dockerfile .local-bin/
	cp /etc/ssl/certs/ca-certificates.crt .local-bin/
	docker compose -p $(COMPOSE_PROJECT) up --build --wait
	$(MAKE) migrate

# Loads the disposable multi-store fixture (2 organizations, 3 stores). Local only.
seed:
	docker compose -p $(COMPOSE_PROJECT) exec -T postgres psql -v ON_ERROR_STOP=1 -q -U postgres -d postgres < database/seed/multistore.sql

# Applies embedded Goose migrations as tezroq_migrate. Run after up; repeatable.
migrate:
	docker compose -p $(COMPOSE_PROJECT) run --rm --build migrate

down:
	docker compose -p $(COMPOSE_PROJECT) down

# Extracts the map of Uzbekistan for local work and for a release (docs/maps.md).
# MAP_BUILD is a daily build of maps.protomaps.com/builds. They stay online for some days.
MAP_REGION ?= infra/uzbekistan.geojson
MAP_ZOOM ?= 15
.PHONY: maps
maps:
	@test -n "$(MAP_BUILD)" || { echo "Usage: make maps MAP_BUILD=YYYYMMDD"; exit 1; }
	mkdir -p .local-maps
	go run github.com/protomaps/go-pmtiles@v1.31.2 extract https://build.protomaps.com/$(MAP_BUILD).pmtiles .local-maps/uzbekistan.pmtiles --region=$(MAP_REGION) --maxzoom=$(MAP_ZOOM)

.PHONY: build web browser dependencies generate-check acceptance
web:
	pnpm exec vite build apps/admin
	pnpm exec vite build apps/storefront
	pnpm exec vite build apps/storefront --base=/app/ --outDir=dist-app
	pnpm exec vite build apps/platform

build: web
	go build ./...

# GitHub Actions runs browser in separate jobs, in parallel with verify.
# SHARD=1/2 runs the first half of the tests. Without SHARD all tests run.
browser: web
	pnpm exec playwright install --with-deps --only-shell chromium webkit
	pnpm exec playwright test -c tests/playwright.config.ts $(if $(SHARD),--shard=$(SHARD))

dependencies:
	go mod verify
	go mod tidy -diff
	pnpm install --frozen-lockfile

generate-check:
	go generate ./...
	git diff --exit-code HEAD --
	@test -z "$$(git ls-files --others --exclude-standard)" || { git ls-files --others --exclude-standard; exit 1; }

# GitHub Actions runs verify in a clean checkout after make up.
ifeq ($(GITHUB_ACTIONS),true)
verify: generate-check acceptance
acceptance:
	TEST_DATABASE_URL="postgres://postgres@$$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' $$(docker compose -p $(COMPOSE_PROJECT) ps -q postgres))/postgres?sslmode=disable" go test -race -count=1 -v ./database ./apps/api
	sh tests/health.sh
	# The released program. Caddy 2.10.2 stops when a newer Go compiles it.
	curl -fsSL --retry 3 -o .local-bin/caddy.tar.gz https://github.com/caddyserver/caddy/releases/download/v2.10.2/caddy_2.10.2_linux_amd64.tar.gz
	echo "747df7ee74de188485157a383633a1a963fd9233b71fbb4a69ddcbcc589ce4e2cc82dacf5dbbe136cb51d17e14c59daeb5d9bc92487610b0f3b93680b2646546  .local-bin/caddy.tar.gz" | sha512sum -c
	tar -xzf .local-bin/caddy.tar.gz -C .local-bin caddy
	CADDY=.local-bin/caddy sh tests/caddy.sh
endif
