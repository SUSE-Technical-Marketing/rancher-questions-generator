# Rancher Questions Generator: one image with the Go API and the built web UI.
# Build: docker build -f Containerfile -t rancher-questions-generator .

FROM registry.suse.com/bci/nodejs:24 AS web
RUN npm install -g bun@1.4.5
WORKDIR /src
COPY package.json bun.lock ./
COPY packages/core/package.json packages/core/
COPY packages/ui/package.json packages/ui/
COPY packages/app/package.json packages/app/
COPY web/package.json web/
RUN bun install --frozen-lockfile
COPY packages packages
COPY web web
COPY vitest.config.ts ./
RUN bun run test && bun run typecheck && bun run build

FROM registry.suse.com/bci/golang:1.26 AS api
ARG VERSION=dev
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend ./
COPY --from=web /src/web/dist ./internal/web/dist
RUN go test ./... && \
    CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" -o /out/rqg ./cmd/rqg

FROM registry.suse.com/bci/bci-micro:16.0
ARG VERSION=dev
LABEL org.opencontainers.image.title="Rancher Questions Generator" \
      org.opencontainers.image.description="Author Rancher questions.yaml for Helm charts and SUSE AI Factory blueprints" \
      org.opencontainers.image.source="https://github.com/SUSE-Technical-Marketing/rancher-questions-generator" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="Apache-2.0"
COPY --from=api /out/rqg /usr/local/bin/rqg
ENV RQG_ADDR=:8080 HOME=/tmp
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/rqg"]
