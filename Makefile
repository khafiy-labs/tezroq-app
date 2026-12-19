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
