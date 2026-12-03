package sources

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const testBlueprint = `apiVersion: catalog.cattle.io/v1
kind: ClusterRepo
metadata:
  name: partner
spec:
  url: https://charts.partner.example
---
apiVersion: ai-factory.suse.com/v1alpha1
kind: Blueprint
metadata:
  name: chat-1-0-0
spec:
  displayName: Chat
  version: 1.0.0
  source: Partner
  components:
    - chartRepo: application-collection
      chartName: ollama
      chartVersion: 1.55.0
      questions:
        questions:
          - variable: ollama.gpu.enabled
            type: boolean
    - chartRepo: partner
      chartName: webui
      chartVersion: 2.0.0
`

func TestGitBlueprints(t *testing.T) {
	dir := t.TempDir()
	write := func(p, body string) {
		os.MkdirAll(filepath.Dir(filepath.Join(dir, p)), 0o755)
		os.WriteFile(filepath.Join(dir, p), []byte(body), 0o644)
	}
	write("partners/x/blueprints/chat-1.0.0.yaml", testBlueprint)
	write("partners/x/other.yaml", "kind: ConfigMap\n")
	write("broken.yaml", "kind: Blueprint\n  : : [\n")
	write(".github/workflows/ci.yaml", "kind: Blueprint\napiVersion: ai-factory.suse.com/v1alpha1\nspec: {displayName: Nope}\n")
	os.Symlink("/etc/hosts", filepath.Join(dir, "escape.yaml"))

	f := newFetcher(t, nil, Config{})
	const u = "https://github.com/o/r.git"
	seedGit(f, u, "", dir)
	ctx := context.Background()

	bps, crs, err := f.ListGitBlueprints(ctx, u, "")
	if err != nil || len(bps) != 1 {
		t.Fatalf("list: %v %+v", err, bps)
	}
	b := bps[0]
	if b.DisplayName != "Chat" || b.Version != "1.0.0" || b.Path != "partners/x/blueprints/chat-1.0.0.yaml" || strings.Join(b.Charts, ",") != "ollama,webui" || b.Questions != 1 {
		t.Fatalf("blueprint: %+v", b)
	}
	if len(crs) != 1 || crs[0].Name != "partner" || crs[0].URL != "https://charts.partner.example" {
		t.Fatalf("cluster repos: %+v", crs)
	}

	// A tree link narrows the search.
	seedGit(f, u, "main", dir)
	if bps, _, err := f.ListGitBlueprints(ctx, "https://github.com/o/r/tree/main/partners", ""); err != nil || len(bps) != 1 {
		t.Fatalf("tree link: %v %+v", err, bps)
	}
	if _, _, err := f.ListGitBlueprints(ctx, "https://github.com/o/r/tree/main/missing", ""); !isUserErr(err, "not found") {
		t.Fatalf("missing folder: %v", err)
	}

	text, err := f.LoadGitFile(ctx, u, "", "partners/x/blueprints/chat-1.0.0.yaml")
	if err != nil || text != testBlueprint {
		t.Fatalf("load: %v", err)
	}
	for _, bad := range []string{"../../etc/hosts", "escape.yaml", "partners"} {
		if _, err := f.LoadGitFile(ctx, u, "", bad); !isUserErr(err, "not found") {
			t.Fatalf("%s: %v", bad, err)
		}
	}
}

func TestLoadText(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/bp.yaml":
			w.Write([]byte(testBlueprint))
		case "/page":
			w.Header().Set("Content-Type", "text/html")
			w.Write([]byte("<html>"))
		case "/bin":
			w.Write([]byte{0x1f, 0x8b, 0, 0})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	f := newFetcher(t, nil, Config{})
	ctx := context.Background()
	if text, err := f.LoadText(ctx, srv.URL+"/bp.yaml"); err != nil || text != testBlueprint {
		t.Fatalf("load: %v", err)
	}
	if _, err := f.LoadText(ctx, srv.URL+"/page"); !isUserErr(err, "web page") {
		t.Fatalf("html: %v", err)
	}
	if _, err := f.LoadText(ctx, srv.URL+"/bin"); !isUserErr(err, "not a text file") {
		t.Fatalf("binary: %v", err)
	}
	if _, err := f.LoadText(ctx, srv.URL+"/missing"); !isUserErr(err, "404") {
		t.Fatalf("404: %v", err)
	}
}
