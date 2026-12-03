// Package repos holds the server-side list of chart repositories and their
// credentials. Credentials are read from mounted Kubernetes Secrets (files)
// and are never accepted from, or returned to, the browser.
package repos

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"gopkg.in/yaml.v3"
)

// Repository is a configured chart source.
type Repository struct {
	Name        string `yaml:"name" json:"name"`
	URL         string `yaml:"url" json:"url"`
	Description string `yaml:"description,omitempty" json:"description,omitempty"`
	// CredentialsSecret names a directory under the credentials dir: a mounted
	// Secret with "username" and "password" keys, or an image pull Secret.
	CredentialsSecret string `yaml:"credentialsSecret,omitempty" json:"-"`
	// OptionalCredentials means the repository also works anonymously (for
	// example public charts in a registry that has gated ones too).
	OptionalCredentials bool `yaml:"optionalCredentials,omitempty" json:"-"`
	// Authenticated reports whether credentials were found (for the UI).
	Authenticated bool `yaml:"-" json:"authenticated"`
	// NeedsCredentials reports a configured secret that could not be read.
	NeedsCredentials bool `yaml:"-" json:"needsCredentials,omitempty"`
	// SecretRef is the Kubernetes Secret picked in the UI for this repository.
	SecretRef *SecretRef `yaml:"-" json:"secretRef,omitempty"`
}

// SecretRef names a Kubernetes Secret.
type SecretRef struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
}

// SecretReader returns a Secret's data (decoded).
type SecretReader func(ctx context.Context, namespace, name string) (data map[string][]byte, err error)

// Type is "oci" or "http".
func (r Repository) Type() string {
	if strings.HasPrefix(r.URL, "oci://") {
		return "oci"
	}
	return "http"
}

// Credentials for a repository or registry.
type Credentials struct {
	Username string
	Password string
}

// Defaults are used when no repositories file is configured. The names match
// the ClusterRepo names SUSE AI Factory blueprints refer to (chartRepo), so
// blueprint components resolve without extra configuration.
var Defaults = []Repository{
	{Name: "application-collection", URL: "oci://dp.apps.rancher.io/charts", Description: "SUSE Application Collection (requires credentials)", CredentialsSecret: "application-collection"},
	{Name: "suse-ai-registry", URL: "oci://registry.suse.com/ai/charts", Description: "SUSE AI charts (requires SUSE Customer Center credentials)", CredentialsSecret: "suse-ai-registry"},
	{Name: "rancher-charts", URL: "https://charts.rancher.io", Description: "Rancher charts"},
	{Name: "rancher-partner-charts", URL: "https://git.rancher.io/partner-charts", Description: "Rancher partner charts"},
	{Name: "nvidia", URL: "https://helm.ngc.nvidia.com/nvidia", Description: "NVIDIA NGC charts", CredentialsSecret: "ngc", OptionalCredentials: true},
	{Name: "nvidia-blueprints", URL: "https://helm.ngc.nvidia.com/nvidia/blueprint", Description: "NVIDIA blueprint charts", CredentialsSecret: "ngc", OptionalCredentials: true},
	{Name: "nvidia-runai", URL: "https://helm.ngc.nvidia.com/nvidia/runai", Description: "NVIDIA Run:ai charts (NGC key for chart downloads)", CredentialsSecret: "ngc", OptionalCredentials: true},
}

// Store is a fixed set of repositories. Credentials are read from the mounted
// Secrets on use, so a Secret created after the pod started is picked up
// (the kubelet fills an optional Secret volume within about a minute).
type Store struct {
	repos    []Repository
	credsDir string

	mu     sync.Mutex
	reader SecretReader
	picked map[string]*pickedSecret
}

// pickedSecret is a Secret chosen in the UI; its credentials are re-read every minute.
type pickedSecret struct {
	ref   SecretRef
	creds Credentials
	ok    bool
	at    time.Time
}

const pickedTTL = time.Minute

type file struct {
	Repositories []Repository `yaml:"repositories"`
}

// Load reads repositories from reposFile (empty = defaults). Credentials come
// from credsDir/<secret>/: "username" and "password" files, or the
// ".dockerconfigjson" of an image pull Secret.
func Load(reposFile, credsDir string) (*Store, error) {
	list := Defaults
	if reposFile != "" {
		data, err := os.ReadFile(reposFile)
		if err != nil {
			return nil, fmt.Errorf("reading repositories file: %w", err)
		}
		var f file
		if err := yaml.Unmarshal(data, &f); err != nil {
			return nil, fmt.Errorf("parsing repositories file: %w", err)
		}
		list = f.Repositories
	}
	s := &Store{credsDir: credsDir}
	seen := map[string]bool{}
	for _, r := range list {
		if r.Name == "" || r.URL == "" {
			return nil, errors.New("every repository needs a name and url")
		}
		if seen[r.Name] {
			return nil, fmt.Errorf("duplicate repository name %q", r.Name)
		}
		seen[r.Name] = true
		r.URL = strings.TrimSuffix(r.URL, "/")
		s.repos = append(s.repos, r)
	}
	return s, nil
}

// SetSecretReader enables picking Kubernetes Secrets for repositories.
func (s *Store) SetSecretReader(r SecretReader) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reader = r
}

// UseSecret makes a repository use the credentials in a Kubernetes Secret
// (nil returns it to its mounted Secret). The Secret must hold credentials
// for the repository's host.
func (s *Store) UseSecret(ctx context.Context, name string, ref *SecretRef) (Repository, error) {
	r, ok := s.find(name)
	if !ok {
		return Repository{}, fmt.Errorf("unknown repository %q", name)
	}
	s.mu.Lock()
	reader := s.reader
	s.mu.Unlock()
	if ref == nil {
		s.mu.Lock()
		delete(s.picked, name)
		s.mu.Unlock()
		return s.withStatus(r), nil
	}
	if reader == nil {
		return Repository{}, errors.New("this server cannot read Kubernetes Secrets")
	}
	data, err := reader(ctx, ref.Namespace, ref.Name)
	if err != nil {
		return Repository{}, err
	}
	c, ok := CredentialsFromSecret(data, hostOf(r.URL))
	if !ok {
		return Repository{}, fmt.Errorf("Secret %s/%s has no credentials for %s: it needs \"username\" and \"password\" keys, or an image pull entry for that registry", ref.Namespace, ref.Name, hostOf(r.URL))
	}
	s.mu.Lock()
	if s.picked == nil {
		s.picked = map[string]*pickedSecret{}
	}
	s.picked[name] = &pickedSecret{ref: *ref, creds: c, ok: true, at: time.Now()}
	s.mu.Unlock()
	return s.withStatus(r), nil
}

func (s *Store) find(name string) (Repository, bool) {
	for _, r := range s.repos {
		if r.Name == name {
			return r, true
		}
	}
	return Repository{}, false
}

// creds returns a repository's credentials: from a Secret picked in the UI, else its mounted Secret.
func (s *Store) creds(r Repository) (Credentials, *SecretRef, bool) {
	s.mu.Lock()
	p := s.picked[r.Name]
	reader := s.reader
	s.mu.Unlock()
	if p != nil {
		if time.Since(p.at) > pickedTTL && reader != nil {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			data, err := reader(ctx, p.ref.Namespace, p.ref.Name)
			cancel()
			c, ok := Credentials{}, false
			if err == nil {
				c, ok = CredentialsFromSecret(data, hostOf(r.URL))
			}
			s.mu.Lock()
			p = &pickedSecret{ref: p.ref, creds: c, ok: ok, at: time.Now()}
			s.picked[r.Name] = p
			s.mu.Unlock()
		}
		ref := p.ref
		return p.creds, &ref, p.ok
	}
	if r.CredentialsSecret == "" || s.credsDir == "" {
		return Credentials{}, nil, false
	}
	c, ok := readCreds(filepath.Join(s.credsDir, r.CredentialsSecret), hostOf(r.URL))
	return c, nil, ok
}

// withStatus fills in whether the repository has the credentials it needs.
func (s *Store) withStatus(r Repository) Repository {
	_, ref, ok := s.creds(r)
	r.SecretRef = ref
	if r.CredentialsSecret == "" && ref == nil {
		return r
	}
	r.Authenticated = ok
	r.NeedsCredentials = !ok && !r.OptionalCredentials
	return r
}

func hostOf(u string) string {
	u = strings.TrimPrefix(strings.TrimPrefix(strings.TrimPrefix(u, "oci://"), "https://"), "http://")
	if i := strings.IndexByte(u, '/'); i >= 0 {
		u = u[:i]
	}
	return strings.ToLower(u)
}

func readCreds(dir, host string) (Credentials, bool) {
	data := map[string][]byte{}
	for _, name := range []string{"username", "password", ".dockerconfigjson", ".dockercfg"} {
		if b, err := os.ReadFile(filepath.Join(dir, name)); err == nil {
			data[name] = b
		}
	}
	return CredentialsFromSecret(data, host)
}

// CredentialsFromSecret reads registry credentials from a Secret's data:
// "username" and "password" keys (Opaque or kubernetes.io/basic-auth), or an
// image pull Secret's entry for the host.
func CredentialsFromSecret(data map[string][]byte, host string) (Credentials, bool) {
	u, p := strings.TrimSpace(string(data["username"])), strings.TrimSpace(string(data["password"]))
	if u != "" && p != "" {
		return Credentials{Username: u, Password: p}, true
	}
	for _, name := range []string{".dockerconfigjson", ".dockercfg"} {
		if b, ok := data[name]; ok {
			if c, ok := dockerCreds(b, host); ok {
				return c, true
			}
		}
	}
	return Credentials{}, false
}

// RegistryHosts lists the registries an image pull Secret has entries for
// (host names only), or nil for other Secrets.
func RegistryHosts(data map[string][]byte) []string {
	var hosts []string
	for _, name := range []string{".dockerconfigjson", ".dockercfg"} {
		b, ok := data[name]
		if !ok {
			continue
		}
		var cfg struct {
			Auths map[string]json.RawMessage `json:"auths"`
		}
		auths := map[string]json.RawMessage{}
		if json.Unmarshal(b, &cfg) == nil && cfg.Auths != nil {
			auths = cfg.Auths
		} else {
			_ = json.Unmarshal(b, &auths)
		}
		for k := range auths {
			hosts = append(hosts, hostOf(k))
		}
	}
	return hosts
}

// Host is the registry host of a repository URL.
func (r Repository) Host() string { return hostOf(r.URL) }

type dockerAuth struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Auth     string `json:"auth"`
}

// dockerCreds finds the registry's entry in an image pull Secret
// (kubernetes.io/dockerconfigjson, or the older dockercfg without "auths").
// With a single entry it is used for any host: pull Secrets for one registry
// often name it differently (with a scheme or a path).
func dockerCreds(data []byte, host string) (Credentials, bool) {
	var cfg struct {
		Auths map[string]dockerAuth `json:"auths"`
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return Credentials{}, false
	}
	auths := cfg.Auths
	if auths == nil {
		if err := json.Unmarshal(data, &auths); err != nil {
			return Credentials{}, false
		}
	}
	var pick *dockerAuth
	for k, a := range auths {
		if hostOf(k) == host {
			a := a
			pick = &a
			break
		}
	}
	if pick == nil && len(auths) == 1 {
		for _, a := range auths {
			a := a
			pick = &a
		}
	}
	if pick == nil {
		return Credentials{}, false
	}
	// "auth" is base64("user:password"); some Secrets have it with only a username beside it.
	if pick.Password == "" && pick.Auth != "" {
		if raw, err := base64.StdEncoding.DecodeString(pick.Auth); err == nil {
			if u, p, ok := strings.Cut(string(raw), ":"); ok {
				return Credentials{Username: u, Password: p}, true
			}
		}
	}
	if pick.Username == "" || pick.Password == "" {
		return Credentials{}, false
	}
	return Credentials{Username: pick.Username, Password: pick.Password}, true
}

// List returns all repositories with their credential status.
func (s *Store) List() []Repository {
	out := make([]Repository, len(s.repos))
	for i, r := range s.repos {
		out[i] = s.withStatus(r)
	}
	return out
}

// Get returns a repository and its credentials (nil when none).
func (s *Store) Get(name string) (Repository, *Credentials, bool) {
	r, ok := s.find(name)
	if !ok {
		return Repository{}, nil, false
	}
	c, ref, ok := s.creds(r)
	r.SecretRef = ref
	if r.CredentialsSecret != "" || ref != nil {
		r.Authenticated = ok
		r.NeedsCredentials = !ok && !r.OptionalCredentials
	}
	if ok {
		return r, &c, true
	}
	return r, nil, true
}
