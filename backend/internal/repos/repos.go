// Package repos holds the server-side list of chart repositories and their
// credentials. Credentials are read from mounted Kubernetes Secrets (files)
// and are never accepted from, or returned to, the browser.
package repos

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"gopkg.in/yaml.v3"
)

// Repository is a configured chart source.
type Repository struct {
	Name        string `yaml:"name" json:"name"`
	URL         string `yaml:"url" json:"url"`
	Description string `yaml:"description,omitempty" json:"description,omitempty"`
	// CredentialsSecret names a directory under the credentials dir holding
	// "username" and "password" files (a mounted Secret).
	CredentialsSecret string `yaml:"credentialsSecret,omitempty" json:"-"`
	// Authenticated reports whether credentials were found (for the UI).
	Authenticated bool `yaml:"-" json:"authenticated"`
	// NeedsCredentials reports a configured secret that could not be read.
	NeedsCredentials bool `yaml:"-" json:"needsCredentials,omitempty"`
}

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

// Defaults are used when no repositories file is configured.
var Defaults = []Repository{
	{Name: "application-collection", URL: "oci://dp.apps.rancher.io/charts", Description: "SUSE Application Collection (requires credentials)", CredentialsSecret: "application-collection"},
	{Name: "rancher-charts", URL: "https://charts.rancher.io", Description: "Rancher charts"},
	{Name: "rancher-partner-charts", URL: "https://git.rancher.io/partner-charts", Description: "Rancher partner charts"},
	{Name: "bitnami", URL: "oci://registry-1.docker.io/bitnamicharts", Description: "Bitnami charts (OCI)"},
}

// Store is an immutable set of repositories.
type Store struct {
	repos []Repository
	creds map[string]Credentials
}

type file struct {
	Repositories []Repository `yaml:"repositories"`
}

// Load reads repositories from reposFile (empty = defaults) and credentials
// from credsDir/<secret>/{username,password}.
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
	s := &Store{creds: map[string]Credentials{}}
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
		if r.CredentialsSecret != "" {
			if c, ok := readCreds(filepath.Join(credsDir, r.CredentialsSecret)); ok {
				s.creds[r.Name] = c
				r.Authenticated = true
			} else {
				r.NeedsCredentials = true
			}
		}
		s.repos = append(s.repos, r)
	}
	return s, nil
}

func readCreds(dir string) (Credentials, bool) {
	u, err1 := os.ReadFile(filepath.Join(dir, "username"))
	p, err2 := os.ReadFile(filepath.Join(dir, "password"))
	if err1 != nil || err2 != nil {
		return Credentials{}, false
	}
	return Credentials{Username: strings.TrimSpace(string(u)), Password: strings.TrimSpace(string(p))}, true
}

// List returns all repositories.
func (s *Store) List() []Repository { return append([]Repository(nil), s.repos...) }

// Get returns a repository and its credentials (nil when none).
func (s *Store) Get(name string) (Repository, *Credentials, bool) {
	for _, r := range s.repos {
		if r.Name == name {
			if c, ok := s.creds[name]; ok {
				return r, &c, true
			}
			return r, nil, true
		}
	}
	return Repository{}, nil, false
}
