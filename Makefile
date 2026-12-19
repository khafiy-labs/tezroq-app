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

verify: lint format-check typecheck test

COMPOSE_PROJECT ?= tezroq
.PHONY: up down
up:
	mkdir -p .local-bin
	CGO_ENABLED=0 GOOS=linux go build -trimpath -o .local-bin/ ./apps/api ./apps/worker
	cp infra/Dockerfile .local-bin/
	docker compose -p $(COMPOSE_PROJECT) up --build --wait

down:
	docker compose -p $(COMPOSE_PROJECT) down
