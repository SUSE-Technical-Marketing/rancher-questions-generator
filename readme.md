# Rancher Questions Generator

Build Rancher `questions.yaml` forms for Helm charts and SUSE AI Factory blueprints. Load a chart or a blueprint,
pick the values to ask about, organise them into tabs, and preview the exact install form people will see.

Use it three ways, all from the same code:

| | What you get | Install |
|---|---|---|
| **Rancher UI extension** | A **Questions Generator** page in Rancher. Charts come from Rancher's repositories with Rancher's credentials, and blueprints install into AI Factory with your Rancher login. Nothing else to run. | [Rancher extension](#rancher-ui-extension) |
| **Kubernetes deployment** | The app on any cluster, for a team, with a Helm chart. Adds Git, URL and OCI chart sources and a Secret picker for registry credentials. | [Kubernetes](#kubernetes-helm-chart) |
| **Standalone** | The same app in one container on your laptop. | [Standalone](#standalone-container) |

## Install

### Rancher UI extension

Needs Rancher 2.13 or later.

1. **Extensions → ⋮ → Manage Repositories → Create**. Name it `questions-generator`, Target **HTTP(S) URL**, Index
   URL `https://suse-technical-marketing.github.io/rancher-questions-generator`.
2. **Extensions → Available**, find **Questions Generator** and **Install**. Reload the page when Rancher asks.
3. Open **Questions Generator** in the main menu.

Or add the repository with kubectl on Rancher's `local` cluster, then install it from **Extensions → Available**:

```bash
kubectl apply -f - <<EOF
apiVersion: catalog.cattle.io/v1
kind: ClusterRepo
metadata:
  name: questions-generator
spec:
  url: https://suse-technical-marketing.github.io/rancher-questions-generator
EOF
```

Newer versions show up under **Extensions → Installed**.

The extension loads charts from your ClusterRepos (Application Collection, SUSE AI, NVIDIA, …) without extra
credentials, lists the Blueprints in AI Factory and installs them there (**Install to cluster…**). Git, URL and
upload sources need the server, so they are only in the app.

### Kubernetes (Helm chart)

```bash
helm repo add questions https://suse-technical-marketing.github.io/rancher-questions-generator
helm install qgen questions/rancher-questions-generator -n questions --create-namespace
```

Or in Rancher: **Apps → Repositories → Create** with the same URL, then **Apps → Charts → Questions Generator**,
which shows an install form.

The default `ClusterIP` service works through Rancher (**Service Discovery → Services → open the http port**). For
direct access set `service.type=LoadBalancer`, or enable the Ingress with `ingress.enabled=true,ingress.host=…`.
For private registries see [below](#private-registries-suse-application-collection-suse-ai-nvidia-ngc). To install
blueprints from the app, run it on Rancher's `local` cluster with `blueprintInstall.enabled=true`.

### Standalone (container)

```bash
docker run --rm -p 127.0.0.1:8080:8080 ghcr.io/suse-technical-marketing/rancher-questions-generator:latest
```

Open <http://127.0.0.1:8080>. Podman works the same way. Public charts, Git repositories, folders and files work
without any setup; private registries need credentials (see
[Private registries](#private-registries-suse-application-collection-suse-ai-nvidia-ngc)). To build from source, see
[Run locally](#run-locally).

## What it does

- **Loads charts from anywhere:** a `.tgz` URL (GitHub file links work), a Helm repository, an OCI registry such as
  SUSE Application Collection, a Git repository (it finds every chart in the repo), a folder on your computer, or an
  uploaded archive.
- **Works on your local charts:** open a chart folder, or any folder that contains charts, and in Chrome or Edge save
  `questions.yaml` straight back into the chart folder. Files are read in the browser and never uploaded.
- **Starts you off well:** keeps the chart's existing `questions.yaml`, or starts blank. **Suggest common questions**
  adds questions for common settings (service, ingress, storage, resources, GPU), including inside umbrella charts. Comments in `values.yaml` become
  descriptions, and `values.schema.json` sets types, enums and limits.
- **Edits visually:** drag questions between sections, rename sections in place, set `show_if` conditions and
  subquestions, quick-add templates. Service and ingress questions live in a predefined Networking section.
- **Has a top page:** the first section (Quick Start) holds the most-changed settings. Star any question to also show
  it there; the two copies stay in sync.
- **Groups settings that belong together:** picking a Service type adds the port, node port or load balancer fields,
  each shown only for its type; enabling Ingress or persistence reveals their options. A group moves, stars and
  deletes as one.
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

**From the app:** **Install to cluster…** creates or updates the Blueprint where AI Factory runs, after a dry run. It
checks:

- the name: replace the Blueprint, or install a copy under another name;
- other versions of the blueprint: AI Factory offers the newest, so it warns when the cluster has a newer one;
- that every `chartRepo` is a ClusterRepo there, and that the cluster accepts the Blueprint.

It leaves out the labels a copied Blueprint carries from its original installer (the AI Factory chart, Helm, Fleet),
which would otherwise remove the copy on their next sync. Set **Source** to **Custom** (Blueprint details, ✎) to list
your own blueprints apart from SUSE's, NVIDIA's and partners'.

Where it works:

- In the **Rancher extension**, always, with your Rancher login.
- In the app installed on Rancher's `local` cluster with `blueprintInstall.enabled=true` (grants create/patch on
  Blueprints).
- Run locally, with a kubeconfig from that Rancher pointed at `local`:
  `KUBECONFIG=~/.kube/rancher.yaml RQG_KUBE_SERVER=https://<rancher-host>/k8s/clusters/local make dev-api`.
- Anywhere else the dialog explains why it cannot install.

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

## Private registries (SUSE Application Collection, SUSE AI, NVIDIA NGC)

**Pick a Secret in the UI.** Where a repository needs credentials, choose a Kubernetes Secret that holds them, such as
the image pull Secret your workloads already use. The server reads Secrets in its own namespace and in the namespaces
listed in `secretPicker.namespaces` (read-only Roles), and only their names reach the browser. Run locally, it uses your
kubeconfig's current context (for example `KUBECONFIG=~/.kube/rancher.yaml make dev-api`); limit it with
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

### The Rancher extension

The extension lives in `extension/` (Yarn 1 and `@rancher/shell`, as Rancher's tooling expects) and compiles the
shared `packages/` from source.

```bash
cd extension
corepack enable && yarn install
yarn build-pkg questions-generator   # builds dist-pkg/questions-generator-<version>
yarn serve-pkgs                      # serves it on http://127.0.0.1:4500
```

In Rancher, enable **Preferences → Extension developer features**, then **Extensions → ⋮ → Developer Load** with
`http://127.0.0.1:4500/questions-generator-<version>/questions-generator-<version>.umd.min.js` (the browser loads it,
so Rancher itself does not need to reach your machine). Bump the version in `pkg/questions-generator/package.json`
to load a new build without a cache.

## How it's built

| Path | What it is |
|---|---|
| `packages/core` | Framework-free TypeScript: values parsing, question suggestions, validation, `show_if`, YAML output, blueprints. |
| `packages/ui` | Vue 3 components: question list, editor, form preview. |
| `packages/app` | The whole app, shared by the standalone app and the extension through a small `Platform` interface. |
| `web/` | The standalone app (Vite), backed by the Go server. |
| `extension/` | The Rancher UI extension, backed by Rancher's API. |
| `backend/` | Go server: fetches charts (HTTP, Helm repos, OCI, Git, uploads) and blueprints, and serves the built UI. Stateless. |
| `charts/rancher-questions-generator` | Helm chart: one non-root, read-only Deployment and a Service, with an optional Ingress. |
| `Containerfile` | SUSE BCI-based multi-stage build. |

`make test` runs every test. Releases are tag-driven: pushing `vX.Y.Z` publishes the image to
`ghcr.io/suse-technical-marketing/rancher-questions-generator`, and the app chart and the Rancher extension (same version) to the
Helm repository on GitHub Pages.
