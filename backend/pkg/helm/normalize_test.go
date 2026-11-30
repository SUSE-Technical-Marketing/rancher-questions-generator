package helm

import "testing"

func TestNormalizeChartURL(t *testing.T) {
	in := "https://github.com/wiredquill/helm-charts/blob/main/ollama-suse-0.1.23.tgz"
	want := "https://github.com/wiredquill/helm-charts/raw/main/ollama-suse-0.1.23.tgz"
	if got := normalizeChartURL(in); got != want {
		t.Fatalf("got %s want %s", got, want)
	}
	if got := normalizeChartURL("https://example.com/a.tgz"); got != "https://example.com/a.tgz" {
		t.Fatal("unrelated URL changed")
	}
}
