# Rancher Questions Generator

Build Rancher `questions.yaml` forms for Helm charts, and soon for SUSE AI Factory blueprints. Load a chart, pick
the values to ask about, organise them into tabs, and preview the exact install form Rancher will show.

It runs as a **standalone app** (one container, on any cluster or a laptop). It will also be available as a
**Rancher UI extension**, which is planned.

## What it does

- **Loads charts from anywhere:** a `.tgz` URL (GitHub file links work), a Helm repository, an OCI registry such as
  SUSE Application Collection, a Git repository (it finds every chart in the repo), a folder on your computer, or an
  uploaded archive.
- **Works on your local charts:** open a chart folder, or any folder that contains charts, and in Chrome or Edge save
  `questions.yaml` straight back into the chart folder. Files are read in the browser and never uploaded.
- **Starts you off well:** keeps the chart's existing `questions.yaml`, or suggests questions for common settings
  (service, ingress, storage, resources, GPU), including inside umbrella charts. Comments in `values.yaml` become
  descriptions, and `values.schema.json` sets types, enums and limits.
- **Edits visually:** drag questions between sections, rename sections in place, set `show_if` conditions and
  subquestions, quick-add templates. Service and ingress questions live in a predefined Networking section.
- **Has a top page:** the first section (Quick Start) holds the most-changed settings. Star any question to also show
  it there; the two copies stay in sync.
- **Previews the real form:** the install form as Rancher renders it, with live `show_if` and the values the install
  would set.
- **Checks your work:** flags enum defaults that aren't options, `show_if` references to missing questions, and more.
- **Keeps your work safe:** autosaves in the browser, saves and opens project files, undo and redo.

## Install with Helm

```bash
helm repo add questions https://wiredquill.github.io/rancher-questions-generator
helm install qgen questions/rancher-questions-generator -n questions --create-namespace
```

The default `ClusterIP` service works through Rancher (**Service Discovery → Services → open the http port**). For
direct access set `service.type=LoadBalancer`, or enable the Ingress with `ingress.enabled=true,ingress.host=…`.

### Private registries (SUSE Application Collection)

Create a Secret with `username` and `password` keys in the release namespace, then restart the pod:

```bash
kubectl -n questions create secret generic application-collection \
  --from-literal=username=<user> --from-literal=password=<access-token>
```

Credentials stay on the server and are never sent to the browser. To offer your own repositories, set
`repositories` and `credentials` in the chart values (see `values.yaml`).

## Run locally

```bash
mise install        # Bun, Go and Node versions from mise.toml
make install
make dev-api        # terminal 1: API on 127.0.0.1:18080
make dev-web        # terminal 2: UI on http://127.0.0.1:8765
```

Or run the container: `make run`, then open <http://127.0.0.1:18080>.

## How it's built

| Path | What it is |
|---|---|
| `packages/core` | Framework-free TypeScript: values parsing, question suggestions, validation, `show_if`, YAML output. |
| `packages/ui` | Vue 3 components shared by the standalone app and the future Rancher extension. |
| `web/` | The standalone app (Vite). |
| `backend/` | Go server: fetches charts (HTTP, Helm repos, OCI, Git, uploads) and serves the built UI. Stateless. |
| `charts/rancher-questions-generator` | Helm chart: one non-root, read-only Deployment and a Service, with an optional Ingress. |
| `Containerfile` | SUSE BCI-based multi-stage build. |

`make test` runs every test. Releases are tag-driven: pushing `vX.Y.Z` publishes the image to
`ghcr.io/wiredquill/rancher-questions-generator` and the chart to GitHub Pages.

## Roadmap

1. SUSE AI Factory blueprints: load a Blueprint, ask questions across its components, and generate an `AIWorkload`.
2. Rancher UI extension using the same components, backed by Rancher's ClusterRepos.
