package api

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"testing/fstest"

	"rancher-questions-generator/internal/repos"
	"rancher-questions-generator/internal/sources"
)

func newServer(t *testing.T) http.Handler {
	t.Helper()
	store, err := repos.Load("", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f := sources.New(sources.Config{}, store)
	t.Cleanup(f.Close)
	s := &Server{
		Fetcher: f, Repos: store, Version: "test", MaxUpload: 10 << 20,
		Log:    slog.New(slog.NewTextHandler(io.Discard, nil)),
		Static: fstest.MapFS{"index.html": {Data: []byte("<html>app</html>")}, "assets/a.js": {Data: []byte("js")}},
	}
	return s.Handler()
}

func do(t *testing.T, h http.Handler, method, path, body string) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var out map[string]any
	json.Unmarshal(rec.Body.Bytes(), &out)
	return rec, out
}

func TestHealthAndRepos(t *testing.T) {
	h := newServer(t)
	rec, out := do(t, h, "GET", "/api/health", "")
	if rec.Code != 200 || out["version"] != "test" {
		t.Fatalf("health: %d %v", rec.Code, out)
	}
	rec, out = do(t, h, "GET", "/api/repositories", "")
	list, _ := out["repositories"].([]any)
	if rec.Code != 200 || len(list) != len(repos.Defaults) {
		t.Fatalf("repos: %d %v", rec.Code, out)
	}
	if strings.Contains(rec.Body.String(), "credentialsSecret") {
		t.Fatal("secret names must not be exposed")
	}
}

func TestLoadErrorsAreReadable(t *testing.T) {
	h := newServer(t)
	rec, out := do(t, h, "POST", "/api/charts/load", `{}`)
	if rec.Code != 400 || !strings.Contains(out["error"].(string), "provide a url") {
		t.Fatalf("empty: %d %v", rec.Code, out)
	}
	rec, out = do(t, h, "POST", "/api/charts/load", `{"url":"file:///etc/passwd"}`)
	if rec.Code != 422 || !strings.Contains(out["error"].(string), "scheme") {
		t.Fatalf("scheme: %d %v", rec.Code, out)
	}
	rec, _ = do(t, h, "POST", "/api/charts/load", `{"bogus":1}`)
	if rec.Code != 400 {
		t.Fatalf("unknown field: %d", rec.Code)
	}
	rec, out = do(t, h, "POST", "/api/blueprints/load", `{"git":{"url":"https://github.com/o/r.git"}}`)
	if rec.Code != 400 || !strings.Contains(out["error"].(string), "with a path") {
		t.Fatalf("blueprint without path: %d %v", rec.Code, out)
	}
	rec, out = do(t, h, "POST", "/api/blueprints/load", `{"url":"file:///etc/passwd"}`)
	if rec.Code != 422 || !strings.Contains(out["error"].(string), "scheme") {
		t.Fatalf("blueprint scheme: %d %v", rec.Code, out)
	}
	rec, _ = do(t, h, "POST", "/api/git/blueprints", `{}`)
	if rec.Code != 400 {
		t.Fatalf("git blueprints without url: %d", rec.Code)
	}
	rec, out = do(t, h, "GET", "/api/nope", "")
	if rec.Code != 404 || out["error"] == nil {
		t.Fatalf("unknown endpoint: %d", rec.Code)
	}
}

func TestUpload(t *testing.T) {
	h := newServer(t)
	data, _ := os.ReadFile("../chart/testdata/ollama-suse-0.1.23.tgz")
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, _ := mw.CreateFormFile("chart", "c.tgz")
	fw.Write(data)
	mw.Close()
	req := httptest.NewRequest("POST", "/api/charts/upload", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var out struct {
		Metadata   struct{ Name string } `json:"metadata"`
		ValuesYAML string                `json:"valuesYaml"`
	}
	json.Unmarshal(rec.Body.Bytes(), &out)
	if rec.Code != 200 || out.Metadata.Name != "ollama-suse" || out.ValuesYAML == "" {
		t.Fatalf("upload: %d %s", rec.Code, rec.Body.String())
	}
}

func TestSPA(t *testing.T) {
	h := newServer(t)
	for _, p := range []string{"/", "/some/route"} {
		rec, _ := do(t, h, "GET", p, "")
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), "app") {
			t.Fatalf("%s: %d", p, rec.Code)
		}
	}
	rec, _ := do(t, h, "GET", "/assets/a.js", "")
	if rec.Code != 200 || !strings.Contains(rec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("asset: %d %v", rec.Code, rec.Header())
	}
}
