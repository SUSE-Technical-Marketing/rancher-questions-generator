package sources

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"rancher-questions-generator/internal/repos"
)

func fixture(t *testing.T) []byte {
	t.Helper()
	b, err := os.ReadFile("../chart/testdata/ollama-suse-0.1.23.tgz")
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func newFetcher(t *testing.T, store *repos.Store, cfg Config) *Fetcher {
	t.Helper()
	if store == nil {
		store, _ = repos.Load(writeRepos(t, "repositories: []\n"), t.TempDir())
	}
	f := New(cfg, store)
	t.Cleanup(f.Close)
	return f
}

func writeRepos(t *testing.T, body string) string {
	p := filepath.Join(t.TempDir(), "repos.yaml")
	os.WriteFile(p, []byte(body), 0o644)
	return p
}

func isUserErr(err error, contains string) bool {
	var ue *UserError
	return errors.As(err, &ue) && strings.Contains(ue.Msg, contains)
}

func TestNormalizeChartURL(t *testing.T) {
	in := "https://github.com/wiredquill/helm-charts/blob/main/ollama-suse-0.1.23.tgz"
	want := "https://github.com/wiredquill/helm-charts/raw/main/ollama-suse-0.1.23.tgz"
	if got := NormalizeChartURL(in); got != want {
		t.Fatalf("got %s", got)
	}
	if got := NormalizeChartURL("https://example.com/a.tgz"); got != "https://example.com/a.tgz" {
		t.Fatal("unrelated URL changed")
	}
}

func TestParseGitURL(t *testing.T) {
	cases := map[string]GitRef{
		"https://github.com/wiredquill/ai-demos":      {URL: "https://github.com/wiredquill/ai-demos.git"},
		"https://github.com/o/r/tree/main/charts/app": {URL: "https://github.com/o/r.git", Ref: "main", Path: "charts/app"},
		"https://gitlab.com/g/p/-/tree/dev/c":         {URL: "https://gitlab.com/g/p.git", Ref: "dev", Path: "c"},
		"https://git.example.com/team/charts.git":     {URL: "https://git.example.com/team/charts.git"},
	}
	for in, want := range cases {
		got, ok := ParseGitURL(in)
		if !ok || got != want {
			t.Errorf("%s: got %+v ok=%v", in, got, ok)
		}
	}
	for _, in := range []string{"https://github.com/o/r/raw/main/c.tgz", "https://example.com/c.tgz", "oci://x/y"} {
		if _, ok := ParseGitURL(in); ok {
			t.Errorf("%s should not be a git URL", in)
		}
	}
}

func TestLoadURL(t *testing.T) {
	tgz := fixture(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/c.tgz":
			w.Write(tgz)
		case "/page":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Write([]byte("<html></html>"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	f := newFetcher(t, nil, Config{})
	ctx := context.Background()

	c, err := f.LoadURL(ctx, srv.URL+"/c.tgz", nil)
	if err != nil || c.Metadata.Name != "ollama-suse" {
		t.Fatalf("load: %v %+v", err, c)
	}
	if _, err := f.LoadURL(ctx, srv.URL+"/page", nil); !isUserErr(err, "web page") {
		t.Fatalf("html: %v", err)
	}
	if _, err := f.LoadURL(ctx, srv.URL+"/missing", nil); !isUserErr(err, "404") {
		t.Fatalf("404: %v", err)
	}
	small := newFetcher(t, nil, Config{MaxDownload: 1024})
	if _, err := small.LoadURL(ctx, srv.URL+"/c.tgz", nil); !isUserErr(err, "limit") {
		t.Fatalf("limit: %v", err)
	}
	if _, err := f.LoadURL(ctx, "file:///etc/passwd", nil); !isUserErr(err, "scheme") {
		t.Fatalf("scheme: %v", err)
	}
}

func TestAllowedHosts(t *testing.T) {
	f := newFetcher(t, nil, Config{AllowedHosts: []string{"example.com"}})
	_, err := f.LoadURL(context.Background(), "http://127.0.0.1:1/c.tgz", nil)
	if !isUserErr(err, "allowed hosts") {
		t.Fatalf("got %v", err)
	}
}

func TestHelmRepository(t *testing.T) {
	tgz := fixture(t)
	var sawAuthOnChart bool
	mux := http.NewServeMux()
	srv := httptest.NewServer(mux)
	defer srv.Close()
	mux.HandleFunc("/index.yaml", func(w http.ResponseWriter, r *http.Request) {
		if u, p, ok := r.BasicAuth(); !ok || u != "bob" || p != "pw" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Write([]byte(`apiVersion: v1
entries:
  ollama-suse:
  - name: ollama-suse
    version: 0.1.9
    urls: [old.tgz]
  - name: ollama-suse
    version: 0.1.23
    description: Ollama
    urls: [charts/ollama-suse-0.1.23.tgz]
`))
	})
	mux.HandleFunc("/charts/ollama-suse-0.1.23.tgz", func(w http.ResponseWriter, r *http.Request) {
		_, _, sawAuthOnChart = r.BasicAuth()
		w.Write(tgz)
	})

	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "s"), 0o700)
	os.WriteFile(filepath.Join(dir, "s", "username"), []byte("bob\n"), 0o600)
	os.WriteFile(filepath.Join(dir, "s", "password"), []byte("pw"), 0o600)
	store, err := repos.Load(writeRepos(t, "repositories:\n- name: priv\n  url: "+srv.URL+"/\n  credentialsSecret: s\n- name: missing\n  url: https://x\n  credentialsSecret: nope\n"), dir)
	if err != nil {
		t.Fatal(err)
	}
	f := newFetcher(t, store, Config{})
	ctx := context.Background()

	charts, err := f.ListCharts(ctx, RepoRef{Name: "priv"})
	if err != nil || len(charts) != 1 || charts[0].Versions[0] != "0.1.23" || charts[0].Description != "Ollama" {
		t.Fatalf("list: %v %+v", err, charts)
	}
	c, err := f.LoadRepoChart(ctx, RepoRef{Name: "priv"}, "ollama-suse", "")
	if err != nil || c.Metadata.Version != "0.1.23" {
		t.Fatalf("load latest: %v", err)
	}
	if !sawAuthOnChart {
		t.Fatal("credentials should be sent to the repository's own host")
	}
	if _, err := f.LoadRepoChart(ctx, RepoRef{Name: "priv"}, "ollama-suse", "9.9.9"); !isUserErr(err, "not found") {
		t.Fatalf("bad version: %v", err)
	}
	if _, err := f.ListCharts(ctx, RepoRef{URL: srv.URL}); !isUserErr(err, "401") {
		t.Fatalf("ad-hoc URL must not get credentials: %v", err)
	}
	if _, err := f.ListCharts(ctx, RepoRef{Name: "missing"}); !isUserErr(err, "needs credentials") {
		t.Fatalf("missing creds: %v", err)
	}
	v, err := f.ChartVersions(ctx, RepoRef{Name: "priv"}, "ollama-suse")
	if err != nil || len(v) != 2 || v[0] != "0.1.23" {
		t.Fatalf("versions: %v %v", err, v)
	}
}

// seedGit registers a local directory as a cached checkout so Git loading can
// be tested without network access.
func seedGit(f *Fetcher, url, ref, dir string) {
	c := &checkout{dir: dir, at: time.Now()}
	c.once.Do(func() {})
	f.git.m[url+"@"+ref] = c
}

func TestGitCharts(t *testing.T) {
	dir := t.TempDir()
	write := func(p, body string) {
		os.MkdirAll(filepath.Dir(filepath.Join(dir, p)), 0o755)
		os.WriteFile(filepath.Join(dir, p), []byte(body), 0o644)
	}
	write("charts/a/Chart.yaml", "apiVersion: v2\nname: a\nversion: 1.0.0\n")
	write("charts/a/values.yaml", "x: 1\n")
	write("charts/a/charts/sub/Chart.yaml", "apiVersion: v2\nname: sub\nversion: 1.0.0\n")
	write("demo/b/Chart.yaml", "apiVersion: v2\nname: b\nversion: 2.0.0\n")
	os.Symlink("/etc", filepath.Join(dir, "escape"))

	f := newFetcher(t, nil, Config{})
	const u = "https://git.example.com/r.git"
	seedGit(f, u, "", dir)
	ctx := context.Background()

	list, err := f.ListGitCharts(ctx, u, "")
	if err != nil || len(list) != 2 || list[0].Path != "charts/a" || list[1].Name != "b" {
		t.Fatalf("list: %v %+v", err, list)
	}
	c, err := f.LoadGit(ctx, u, "", "charts/a")
	if err != nil || c.ValuesYAML != "x: 1\n" {
		t.Fatalf("load: %v", err)
	}
	if _, err := f.LoadGit(ctx, u, "", ""); !isUserErr(err, "charts/a, demo/b") {
		t.Fatalf("root: %v", err)
	}
	for _, bad := range []string{"../../etc", "escape"} {
		if _, err := f.LoadGit(ctx, u, "", bad); !isUserErr(err, "no chart found") {
			t.Fatalf("%s: %v", bad, err)
		}
	}
}
