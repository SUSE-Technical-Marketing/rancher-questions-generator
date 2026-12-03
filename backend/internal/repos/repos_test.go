package repos

import (
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func write(t *testing.T, dir, name, body string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestCredentialsFromSecrets(t *testing.T) {
	dir := t.TempDir()
	s, err := Load("", dir)
	if err != nil {
		t.Fatal(err)
	}
	status := func(name string) (bool, bool) {
		for _, r := range s.List() {
			if r.Name == name {
				return r.Authenticated, r.NeedsCredentials
			}
		}
		t.Fatalf("no repository %s", name)
		return false, false
	}

	// No Secrets yet: required ones are flagged, optional ones are not.
	if a, n := status("application-collection"); a || !n {
		t.Fatalf("application-collection: authenticated=%v needs=%v", a, n)
	}
	if a, n := status("nvidia"); a || n {
		t.Fatalf("nvidia: authenticated=%v needs=%v", a, n)
	}

	// A username/password Secret created after start is picked up without a restart.
	write(t, filepath.Join(dir, "application-collection"), "username", "user\n")
	write(t, filepath.Join(dir, "application-collection"), "password", "secret\n")
	if a, n := status("application-collection"); !a || n {
		t.Fatalf("after Secret: authenticated=%v needs=%v", a, n)
	}
	if _, c, _ := s.Get("application-collection"); c == nil || c.Username != "user" || c.Password != "secret" {
		t.Fatalf("credentials = %+v", c)
	}

	// An image pull Secret: the entry for the registry's host is used.
	auth := base64.StdEncoding.EncodeToString([]byte("scc-user:scc-pass"))
	write(t, filepath.Join(dir, "suse-ai-registry"), ".dockerconfigjson",
		`{"auths":{"https://other.example.com":{"username":"x","password":"y"},"registry.suse.com":{"auth":"`+auth+`"}}}`)
	if _, c, _ := s.Get("suse-ai-registry"); c == nil || c.Username != "scc-user" || c.Password != "scc-pass" {
		t.Fatalf("pull Secret credentials = %+v", c)
	}
}

func TestDockerCreds(t *testing.T) {
	// A single entry is used whatever host it names.
	c, ok := dockerCreds([]byte(`{"auths":{"https://dp.apps.rancher.io/v2/":{"username":"u","password":"p"}}}`), "registry.example.com")
	if !ok || c.Username != "u" || c.Password != "p" {
		t.Fatalf("single entry: %+v %v", c, ok)
	}
	// Several entries and none for the host: no credentials.
	if _, ok := dockerCreds([]byte(`{"auths":{"a.io":{"username":"u","password":"p"},"b.io":{"username":"u","password":"p"}}}`), "c.io"); ok {
		t.Fatal("expected no match")
	}
	// "auth" beside a username but no password (as Rancher-created pull Secrets have).
	auth := base64.StdEncoding.EncodeToString([]byte("u:p"))
	if c, ok := dockerCreds([]byte(`{"auths":{"dp.apps.rancher.io":{"username":"u","auth":"`+auth+`"}}}`), "dp.apps.rancher.io"); !ok || c.Password != "p" {
		t.Fatalf("username and auth: %+v %v", c, ok)
	}
	// The older .dockercfg format has no "auths" wrapper.
	if c, ok := dockerCreds([]byte(`{"dp.apps.rancher.io":{"username":"u","password":"p"}}`), "dp.apps.rancher.io"); !ok || c.Username != "u" {
		t.Fatalf("dockercfg: %+v %v", c, ok)
	}
}

func TestUseSecret(t *testing.T) {
	s, err := Load("", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	ref := &SecretRef{Namespace: "cattle-system", Name: "application-collection"}
	if _, err := s.UseSecret(ctx, "application-collection", ref); err == nil {
		t.Fatal("expected an error without a Secret reader")
	}
	auth := base64.StdEncoding.EncodeToString([]byte("u:p"))
	secrets := map[string]map[string][]byte{
		"cattle-system/application-collection": {".dockerconfigjson": []byte(`{"auths":{"dp.apps.rancher.io":{"auth":"` + auth + `"}}}`)},
		"cattle-system/other":                  {".dockerconfigjson": []byte(`{"auths":{"a.io":{"auth":"x"},"b.io":{"auth":"y"}}}`)},
	}
	s.SetSecretReader(func(_ context.Context, ns, name string) (map[string][]byte, error) {
		if d, ok := secrets[ns+"/"+name]; ok {
			return d, nil
		}
		return nil, errors.New("not found")
	})
	if _, err := s.UseSecret(ctx, "application-collection", &SecretRef{Namespace: "cattle-system", Name: "other"}); err == nil || !strings.Contains(err.Error(), "dp.apps.rancher.io") {
		t.Fatalf("wrong registry: %v", err)
	}
	r, err := s.UseSecret(ctx, "application-collection", ref)
	if err != nil || !r.Authenticated || r.NeedsCredentials || r.SecretRef == nil || r.SecretRef.Name != "application-collection" {
		t.Fatalf("use: %+v %v", r, err)
	}
	if _, c, _ := s.Get("application-collection"); c == nil || c.Username != "u" || c.Password != "p" {
		t.Fatalf("credentials = %+v", c)
	}
	r, _ = s.UseSecret(ctx, "application-collection", nil)
	if r.Authenticated || r.SecretRef != nil {
		t.Fatalf("after clearing: %+v", r)
	}
}
