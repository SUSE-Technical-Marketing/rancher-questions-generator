package chart

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func makeTgz(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for name, body := range files {
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(body)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		tw.Write([]byte(body))
	}
	tw.Close()
	gz.Close()
	return buf.Bytes()
}

func TestFromArchiveFixture(t *testing.T) {
	f, err := os.Open("testdata/ollama-suse-0.1.23.tgz")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	c, err := FromArchive(f)
	if err != nil {
		t.Fatal(err)
	}
	if c.Metadata.Name != "ollama-suse" || c.Metadata.Version != "0.1.23" {
		t.Fatalf("metadata = %+v", c.Metadata)
	}
	if c.ValuesYAML == "" || c.QuestionsYAML == "" || c.Readme == "" {
		t.Fatal("expected values, questions and readme")
	}
}

func TestFromArchiveIgnoresSubchartsAndTraversal(t *testing.T) {
	data := makeTgz(t, map[string]string{
		"app/Chart.yaml":                "apiVersion: v2\nname: app\nversion: 1.0.0\n",
		"app/values.yaml":               "replicaCount: 1\n",
		"app/charts/sub/values.yaml":    "sub: true\n",
		"app/charts/sub/questions.yaml": "questions: []\n",
		"../evil/values.yaml":           "evil: true\n",
	})
	c, err := FromArchive(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if c.ValuesYAML != "replicaCount: 1\n" || c.QuestionsYAML != "" {
		t.Fatalf("got values=%q questions=%q", c.ValuesYAML, c.QuestionsYAML)
	}
}

func TestFromArchiveErrors(t *testing.T) {
	if _, err := FromArchive(strings.NewReader("<html>not a chart</html>")); !errors.Is(err, ErrNotGzip) {
		t.Fatalf("html: got %v", err)
	}
	data := makeTgz(t, map[string]string{"app/values.yaml": "a: 1\n"})
	if _, err := FromArchive(bytes.NewReader(data)); err == nil || !strings.Contains(err.Error(), "Chart.yaml") {
		t.Fatalf("missing Chart.yaml: got %v", err)
	}
}

func TestFromDir(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "Chart.yaml"), []byte("apiVersion: v2\nname: d\nversion: 0.1.0\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "values.yaml"), []byte("x: 1\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "app-readme.md"), []byte("hello"), 0o644)
	c, err := FromDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if c.Metadata.Name != "d" || c.AppReadme != "hello" || c.ValuesYAML != "x: 1\n" {
		t.Fatalf("got %+v", c)
	}
}
