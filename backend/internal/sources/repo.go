package sources

import (
	"context"
	"io"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/mod/semver"
	"gopkg.in/yaml.v3"

	"rancher-questions-generator/internal/chart"
	"rancher-questions-generator/internal/repos"
)

// ChartSummary describes a chart available in a repository.
type ChartSummary struct {
	Name        string   `json:"name"`
	Versions    []string `json:"versions"`
	AppVersion  string   `json:"appVersion,omitempty"`
	Description string   `json:"description,omitempty"`
	Icon        string   `json:"icon,omitempty"`
	Keywords    []string `json:"keywords,omitempty"`
}

type indexEntry struct {
	Name        string   `yaml:"name"`
	Version     string   `yaml:"version"`
	AppVersion  string   `yaml:"appVersion"`
	Description string   `yaml:"description"`
	Icon        string   `yaml:"icon"`
	Keywords    []string `yaml:"keywords"`
	URLs        []string `yaml:"urls"`
}

type index struct {
	Entries map[string][]indexEntry `yaml:"entries"`
}

type indexCache struct {
	ttl time.Duration
	mu  sync.Mutex
	m   map[string]cachedIndex
}

type cachedIndex struct {
	at  time.Time
	idx *index
}

func newIndexCache(ttl time.Duration) *indexCache {
	return &indexCache{ttl: ttl, m: map[string]cachedIndex{}}
}

// RepoRef identifies a repository: a configured name, or an ad-hoc public URL.
type RepoRef struct {
	Name string `json:"repository,omitempty"`
	URL  string `json:"repositoryUrl,omitempty"`
}

func (f *Fetcher) resolveRepo(ref RepoRef) (repos.Repository, *repos.Credentials, error) {
	if ref.Name != "" {
		r, c, ok := f.repos.Get(ref.Name)
		if !ok {
			return r, nil, userErr("unknown repository %q", ref.Name)
		}
		if r.NeedsCredentials {
			return r, nil, userErr("repository %q needs credentials: create the %q secret (see the chart README)", r.Name, r.CredentialsSecret)
		}
		return r, c, nil
	}
	u := strings.TrimSuffix(strings.TrimSpace(ref.URL), "/")
	if u == "" {
		return repos.Repository{}, nil, userErr("a repository name or URL is required")
	}
	return repos.Repository{Name: u, URL: u}, nil, nil
}

func (f *Fetcher) loadIndex(ctx context.Context, repoURL string, creds *repos.Credentials) (*index, error) {
	// The cache key includes the credential identity so an anonymous request
	// never sees an index fetched with credentials.
	key := repoURL + "\x00"
	if creds != nil {
		key += creds.Username + "\x00" + creds.Password
	}
	f.index.mu.Lock()
	if c, ok := f.index.m[key]; ok && time.Since(c.at) < f.index.ttl {
		f.index.mu.Unlock()
		return c.idx, nil
	}
	f.index.mu.Unlock()

	resp, err := f.get(ctx, repoURL+"/index.yaml", creds)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, f.cfg.MaxDownload))
	if err != nil {
		return nil, err
	}
	var idx index
	if err := yaml.Unmarshal(data, &idx); err != nil || idx.Entries == nil {
		return nil, userErr("%s does not look like a Helm repository (no valid index.yaml)", repoURL)
	}
	f.index.mu.Lock()
	f.index.m[key] = cachedIndex{at: time.Now(), idx: &idx}
	f.index.mu.Unlock()
	return &idx, nil
}

// ListCharts lists charts in a Helm or OCI repository.
func (f *Fetcher) ListCharts(ctx context.Context, ref RepoRef) ([]ChartSummary, error) {
	r, creds, err := f.resolveRepo(ref)
	if err != nil {
		return nil, err
	}
	if r.Type() == "oci" {
		return f.listOCI(ctx, strings.TrimPrefix(r.URL, "oci://"), creds)
	}
	idx, err := f.loadIndex(ctx, r.URL, creds)
	if err != nil {
		return nil, err
	}
	out := make([]ChartSummary, 0, len(idx.Entries))
	for name, versions := range idx.Entries {
		if len(versions) == 0 {
			continue
		}
		sortEntries(versions)
		latest := versions[0]
		s := ChartSummary{Name: name, AppVersion: latest.AppVersion, Description: latest.Description, Icon: latest.Icon, Keywords: latest.Keywords}
		for _, v := range versions {
			s.Versions = append(s.Versions, v.Version)
		}
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// LoadRepoChart loads a chart by name (and optional version) from a repository.
func (f *Fetcher) LoadRepoChart(ctx context.Context, ref RepoRef, name, version string) (*chart.Chart, error) {
	r, creds, err := f.resolveRepo(ref)
	if err != nil {
		return nil, err
	}
	if r.Type() == "oci" {
		return f.loadOCI(ctx, strings.TrimPrefix(r.URL, "oci://")+"/"+name, version, creds)
	}
	idx, err := f.loadIndex(ctx, r.URL, creds)
	if err != nil {
		return nil, err
	}
	versions := idx.Entries[name]
	if len(versions) == 0 {
		return nil, userErr("chart %q not found in %s", name, r.Name)
	}
	sortEntries(versions)
	entry := versions[0]
	if version != "" {
		found := false
		for _, v := range versions {
			if v.Version == version {
				entry, found = v, true
				break
			}
		}
		if !found {
			avail := make([]string, 0, 5)
			for i, v := range versions {
				if i == 5 {
					avail = append(avail, "…")
					break
				}
				avail = append(avail, v.Version)
			}
			return nil, userErr("version %s of chart %q not found in %s (available: %s)", version, name, r.Name, strings.Join(avail, ", "))
		}
	}
	if len(entry.URLs) == 0 {
		return nil, userErr("chart %s %s has no download URL in the index", name, entry.Version)
	}
	chartURL, err := resolveRef(r.URL+"/", entry.URLs[0])
	if err != nil {
		return nil, err
	}
	// Only send repository credentials to the repository's own host.
	var c *repos.Credentials
	if sameHost(r.URL, chartURL) {
		c = creds
	}
	return f.LoadURL(ctx, chartURL, c)
}

func resolveRef(base, ref string) (string, error) {
	b, err := url.Parse(base)
	if err != nil {
		return "", err
	}
	r, err := url.Parse(ref)
	if err != nil {
		return "", err
	}
	return b.ResolveReference(r).String(), nil
}

func sameHost(a, b string) bool {
	ua, err1 := url.Parse(a)
	ub, err2 := url.Parse(b)
	return err1 == nil && err2 == nil && ua.Host == ub.Host
}

// sortEntries sorts newest first by semver; invalid versions sort last.
func sortEntries(e []indexEntry) {
	sort.SliceStable(e, func(i, j int) bool { return semverLess(e[j].Version, e[i].Version) })
}

func semverLess(a, b string) bool {
	va, vb := "v"+strings.TrimPrefix(a, "v"), "v"+strings.TrimPrefix(b, "v")
	okA, okB := semver.IsValid(va), semver.IsValid(vb)
	switch {
	case okA && okB:
		return semver.Compare(va, vb) < 0
	case okA != okB:
		return !okA // invalid sorts as older
	default:
		return a < b
	}
}

// ChartVersions lists the versions of one chart, newest first.
func (f *Fetcher) ChartVersions(ctx context.Context, ref RepoRef, name string) ([]string, error) {
	r, creds, err := f.resolveRepo(ref)
	if err != nil {
		return nil, err
	}
	if r.Type() == "oci" {
		return f.OCITags(ctx, strings.TrimPrefix(r.URL, "oci://")+"/"+name, creds)
	}
	idx, err := f.loadIndex(ctx, r.URL, creds)
	if err != nil {
		return nil, err
	}
	versions := idx.Entries[name]
	if len(versions) == 0 {
		return nil, userErr("chart %q not found in %s", name, r.Name)
	}
	sortEntries(versions)
	out := make([]string, len(versions))
	for i, v := range versions {
		out[i] = v.Version
	}
	return out, nil
}
