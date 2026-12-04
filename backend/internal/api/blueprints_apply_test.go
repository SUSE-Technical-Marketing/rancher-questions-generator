package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"rancher-questions-generator/internal/kube"
)

const testBlueprint = `apiVersion: catalog.cattle.io/v1
kind: ClusterRepo
metadata: {name: extra}
spec: {url: https://example.com}
---
apiVersion: ai-factory.suse.com/v1alpha1
kind: Blueprint
metadata:
  name: helpdesk-1-0-0
  resourceVersion: "42"
  uid: abc
  labels: {ai-factory.suse.com/blueprint-name: helpdesk}
spec:
  displayName: Helpdesk
  version: 1.0.0
  components:
    - {chartName: ollama, chartRepo: application-collection, chartVersion: 1.0.0}
    - {chartName: webui, chartRepo: missing-repo, chartVersion: 2.0.0}
status: {ready: true}
`

// fakeAPI is a tiny Kubernetes API with Blueprints and ClusterRepos.
type fakeAPI struct {
	mu      sync.Mutex
	stored  map[string]map[string]any
	patches []string
}

func (f *fakeAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case r.URL.Path == "/apis/ai-factory.suse.com/v1alpha1":
		w.Write([]byte(`{}`))
	case r.URL.Path == "/apis/catalog.cattle.io/v1/clusterrepos":
		w.Write([]byte(`{"items":[{"metadata":{"name":"application-collection"}}]}`))
	case strings.HasPrefix(r.URL.Path, "/apis/ai-factory.suse.com/v1alpha1/blueprints/"):
		name := strings.TrimPrefix(r.URL.Path, "/apis/ai-factory.suse.com/v1alpha1/blueprints/")
		switch r.Method {
		case http.MethodGet:
			if b, ok := f.stored[name]; ok {
				json.NewEncoder(w).Encode(b)
				return
			}
			w.WriteHeader(http.StatusNotFound)
			w.Write([]byte(`{"message":"not found"}`))
		case http.MethodPatch:
			body, _ := io.ReadAll(r.Body)
			f.patches = append(f.patches, r.URL.RawQuery+" "+r.Header.Get("Content-Type")+" "+string(body))
			if r.URL.Query().Get("dryRun") == "" {
				var obj map[string]any
				json.Unmarshal(body, &obj)
				f.stored[name] = obj
			}
			w.Write(body)
		}
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func TestInstallBlueprint(t *testing.T) {
	api := &fakeAPI{stored: map[string]map[string]any{}}
	ts := httptest.NewServer(api)
	defer ts.Close()
	s := &Server{Cluster: &ClusterAccess{Client: kube.NewClient(ts.URL, "tok", ts.Client())}}
	h := s.Handler()

	rec, out := do(t, h, "GET", "/api/cluster", "")
	if rec.Code != 200 || out["available"] != true {
		t.Fatalf("status: %d %v", rec.Code, out)
	}

	body, _ := json.Marshal(map[string]any{"yaml": testBlueprint, "dryRun": true})
	rec, out = do(t, h, "POST", "/api/cluster/blueprints", string(body))
	if rec.Code != 200 || out["exists"] != false {
		t.Fatalf("check: %d %v", rec.Code, out)
	}
	if m, _ := out["missingRepos"].([]any); len(m) != 1 || m[0] != "missing-repo" {
		t.Fatalf("missing repos: %v", out["missingRepos"])
	}
	if len(api.stored) != 0 || !strings.Contains(api.patches[0], "dryRun=All") {
		t.Fatalf("dry run stored something: %v", api.patches)
	}

	body, _ = json.Marshal(map[string]any{"yaml": testBlueprint})
	rec, out = do(t, h, "POST", "/api/cluster/blueprints", string(body))
	if rec.Code != 200 || out["name"] != "helpdesk-1-0-0" || out["created"] != true {
		t.Fatalf("apply: %d %v", rec.Code, out)
	}
	last := api.patches[len(api.patches)-1]
	if !strings.Contains(last, "fieldManager=rancher-questions-generator") || !strings.Contains(last, "application/apply-patch+yaml") {
		t.Fatalf("apply request: %s", last)
	}
	meta := api.stored["helpdesk-1-0-0"]["metadata"].(map[string]any)
	if _, ok := meta["resourceVersion"]; ok || meta["labels"] == nil || api.stored["helpdesk-1-0-0"]["status"] != nil {
		t.Fatalf("metadata not cleaned: %v", api.stored["helpdesk-1-0-0"])
	}

	// Installing again updates it, and the check says it exists.
	body, _ = json.Marshal(map[string]any{"yaml": testBlueprint, "dryRun": true})
	_, out = do(t, h, "POST", "/api/cluster/blueprints", string(body))
	if out["exists"] != true || out["existingVersion"] != "1.0.0" {
		t.Fatalf("second check: %v", out)
	}
}

func TestInstallUnavailable(t *testing.T) {
	s := &Server{Cluster: &ClusterAccess{Reason: "turned off"}}
	rec, out := do(t, s.Handler(), "GET", "/api/cluster", "")
	if rec.Code != 200 || out["available"] != false || out["reason"] != "turned off" {
		t.Fatalf("status: %v", out)
	}
	rec, _ = do(t, s.Handler(), "POST", "/api/cluster/blueprints", `{"yaml":"x"}`)
	if rec.Code != http.StatusConflict {
		t.Fatalf("install: %d", rec.Code)
	}
}
