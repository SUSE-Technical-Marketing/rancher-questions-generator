# Rancher Questions Generator

Build Rancher `questions.yaml` forms for Helm charts and SUSE AI Factory blueprints. Load a chart or a blueprint,
pick the values to ask about, organise them into tabs, and preview the exact install form people will see.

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

## SUSE AI Factory blueprints

A [Blueprint](https://github.com/SUSE/aif) (`ai-factory.suse.com/v1alpha1`) lists Helm chart components. Each
component can embed a Rancher questions document that replaces the chart's own `questions.yaml` in the AI Factory
install wizard:

```yaml
components:
  - chartRepo: application-collection   # a Rancher ClusterRepo name
    chartName: ollama
    chartVersion: 1.55.0
    values: { ... }                      # the component's defaults
    questions:                           # omit: chart's questions.yaml; questions: [] = YAML only
      questions:
        - variable: ollama.gpu.enabled   # relative to this chart's values
          label: Enable GPU
          type: boolean
          group: Inference
```

- **Import a blueprint** from the SUSE AI Factory or partner catalogs, any Git repository or folder, a URL, a local
  file (saved straight back in Chrome and Edge), or pasted YAML. Every component chart is downloaded: `chartRepo`
  names resolve to this server's repositories (`application-collection`, `suse-ai-registry`, `nvidia`,
  `nvidia-blueprints`, `nvidia-runai`, …), to `ClusterRepo` documents in the same file, or to a URL you enter.
- **Edit each component's form** with the full editor. The values tree shows the chart's values with the blueprint's
  values applied, and marks the ones the blueprint sets. Choose per component: blueprint questions, the chart's own
  questions, or YAML only. Edit the component's blueprint values too.
- **Blueprint setup form:** `spec.questions` is one form AI Factory shows before the components. Each question has a
  `component` (a chartName) and a `variable` in that chart's values. The editor works on
  `<component>.<variable>` (the form AI Factory renders, and what `show_if` uses) over all components' values, and
  splits it back on save.
- **Open a blueprint folder:** pick a folder (for example a catalog repo with `blueprints/` and `charts/`) to list its
  blueprints. Charts in it with the same name and version are used instead of downloading them. Charts kept somewhere
  else? Add that folder under the component's **Chart source → Local chart folders**. In Chrome and Edge, save the
  blueprint and each chart's `questions.yaml` straight back.
- **Download from Git branches:** a component's "Download from" accepts `https://github.com/org/repo.git#branch`.
- **Create a blueprint from any chart:** the chart and its questions become the first component; add more charts.
  Names and labels follow the AI Factory convention (`<slug>-<version>`).
- **Save without churn:** only what changed is rewritten, so comments, formatting and other documents in the file stay
  exactly as they were.
- **See the result:** the Install tab shows the `AIWorkload` an install with the preview answers creates, with only
  the answers that differ from the blueprint values, as AI Factory saves them.

### Try a blueprint in AI Factory

**From the app:** **Install to cluster…** creates or updates the Blueprint where AI Factory runs, after a dry run that
checks the name (replace, or install a copy under another name), that every `chartRepo` is a ClusterRepo there, and
that the cluster accepts it. It works when the server can reach that cluster, which is Rancher's `local` cluster:

- Locally, with a kubeconfig from that Rancher pointed at `local`:
  `KUBECONFIG=~/.kube/mort.yaml RQG_KUBE_SERVER=https://<rancher-host>/k8s/clusters/local make dev-api`.
- Installed on Rancher's `local` cluster, with `blueprintInstall.enabled=true` (grants create/patch on Blueprints).
- On any other cluster the dialog explains why it cannot install; the Rancher extension (planned) installs with your
  own Rancher login.

**With kubectl:**

AI Factory runs on Rancher's `local` cluster, where Blueprints are cluster-scoped (no namespace). With a kubeconfig for
any cluster in that Rancher, reach `local` through Rancher's proxy:

```bash
LOCAL=https://<rancher-host>/k8s/clusters/local

kubectl --server $LOCAL apply --dry-run=server -f my-blueprint-1-0-0.yaml   # check against the Blueprint schema
kubectl --server $LOCAL apply -f my-blueprint-1-0-0.yaml
kubectl --server $LOCAL get blueprints.ai-factory.suse.com
```

It then appears under **AI Factory → Blueprints** and installs through the wizard. Remove it with
`kubectl --server $LOCAL delete blueprint.ai-factory.suse.com <name>`.

- Give it a new `metadata.name`: `apply` overwrites a Blueprint with the same name, including the bundled ones. The
  generator names Blueprints `<slug>-<version>` from the display name and version (Blueprint details, ✎).
- Each component's `chartRepo` must be a `ClusterRepo` on `local` (`kubectl --server $LOCAL get clusterrepos`).

## Install with Helm

```bash
helm repo add questions https://wiredquill.github.io/rancher-questions-generator
helm install qgen questions/rancher-questions-generator -n questions --create-namespace
```

The default `ClusterIP` service works through Rancher (**Service Discovery → Services → open the http port**). For
direct access set `service.type=LoadBalancer`, or enable the Ingress with `ingress.enabled=true,ingress.host=…`.

### Private registries (SUSE Application Collection, SUSE AI, NVIDIA NGC)

**Pick a Secret in the UI.** Where a repository needs credentials, choose a Kubernetes Secret that holds them, such as
the image pull Secret your workloads already use. The server reads Secrets in its own namespace and in the namespaces
listed in `secretPicker.namespaces` (read-only Roles), and only their names reach the browser. Run locally, it uses your
kubeconfig's current context (for example `KUBECONFIG=~/.kube/mort.yaml make dev-api`); limit it with
`RQG_SECRET_NAMESPACES`.

**Or configure it in the chart.** The server also reads Secrets mounted from its own namespace. Point the chart at a
Secret you already have:

```bash
helm upgrade qgen questions/rancher-questions-generator -n questions --reuse-values \
  --set credentials.application-collection.existingSecret=suse-application-collection
```

Image pull Secrets (`kubernetes.io/dockerconfigjson`) work as they are: the entry for the registry's host is used. Or
create a Secret with `username` and `password` keys (other key names: set `usernameKey`/`passwordKey`):

```bash
kubectl -n questions create secret generic application-collection \
  --from-literal=username=<user> --from-literal=password=<access-token>
```

Secrets created after install are picked up within about a minute, without a restart. The same goes for
`suse-ai-registry` (SUSE Customer Center credentials for `registry.suse.com/ai/charts`) and `ngc`
(username `$oauthtoken`, password your NGC API key; only needed for gated NVIDIA charts).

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
| `packages/core` | Framework-free TypeScript: values parsing, question suggestions, validation, `show_if`, YAML output, blueprints. |
| `packages/ui` | Vue 3 components shared by the standalone app and the future Rancher extension. |
| `web/` | The standalone app (Vite). |
| `backend/` | Go server: fetches charts (HTTP, Helm repos, OCI, Git, uploads) and blueprints, and serves the built UI. Stateless. |
| `charts/rancher-questions-generator` | Helm chart: one non-root, read-only Deployment and a Service, with an optional Ingress. |
| `Containerfile` | SUSE BCI-based multi-stage build. |

`make test` runs every test. Releases are tag-driven: pushing `vX.Y.Z` publishes the image to
`ghcr.io/wiredquill/rancher-questions-generator` and the chart to GitHub Pages.

## Roadmap

1. Rancher UI extension using the same components, backed by Rancher's ClusterRepos and the cluster's Blueprints.
