# Rancher Questions Generator. Tools are pinned in mise.toml (`mise install`).
IMAGE ?= ghcr.io/suse-technical-marketing/rancher-questions-generator
VERSION ?= dev
PORT ?= 18080

.PHONY: install dev-api dev-web test build image run chart-lint clean

install:            ## Install JS dependencies
	bun install --frozen-lockfile

dev-api:            ## Run the Go API on :$(PORT) (pair with dev-web)
	cd backend && RQG_ADDR=127.0.0.1:$(PORT) go run ./cmd/rqg

dev-web:            ## Run the Vite dev server on :8765, proxying /api to dev-api
	bun run dev

test:               ## Run all tests and type checks
	bun run test
	bun run typecheck
	cd backend && go vet ./... && go test ./...

build:              ## Build the single binary with the UI embedded
	bun run build
	rm -rf backend/internal/web/dist/assets backend/internal/web/dist/index.html
	cp -R web/dist/. backend/internal/web/dist/
	cd backend && CGO_ENABLED=0 go build -ldflags "-X main.version=$(VERSION)" -o ../rqg ./cmd/rqg

image:              ## Build the container image
	docker build -f Containerfile --build-arg VERSION=$(VERSION) -t $(IMAGE):$(VERSION) .

run: image          ## Run the container image on :$(PORT)
	docker run --rm --read-only --tmpfs /tmp -p 127.0.0.1:$(PORT):8080 $(IMAGE):$(VERSION)

chart-lint:         ## Lint and render the Helm chart
	helm lint charts/rancher-questions-generator
	helm template qgen charts/rancher-questions-generator > /dev/null

clean:
	rm -rf web/dist rqg backend/internal/web/dist/assets backend/internal/web/dist/index.html
