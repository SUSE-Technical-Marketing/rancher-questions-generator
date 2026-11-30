package sources

import (
	"context"
	"errors"
	"io/fs"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/plumbing"

	"rancher-questions-generator/internal/chart"
)

// GitRef points at a chart (or a repository of charts) in Git.
type GitRef struct {
	URL  string `json:"url"`
	Ref  string `json:"ref,omitempty"`  // branch or tag; empty = default branch
	Path string `json:"path,omitempty"` // chart directory inside the repository
}

// GitChart is a chart found in a Git repository.
type GitChart struct {
	Path        string `json:"path"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	Description string `json:"description,omitempty"`
}

// ParseGitURL recognises Git repository URLs, including GitHub/GitLab
// "tree" links such as https://github.com/o/r/tree/main/charts/app.
func ParseGitURL(raw string) (GitRef, bool) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return GitRef{}, false
	}
	p := strings.Trim(u.Path, "/")
	if strings.HasSuffix(p, ".git") {
		return GitRef{URL: u.String()}, true
	}
	switch u.Host {
	case "github.com", "gitlab.com":
	default:
		return GitRef{}, false
	}
	parts := strings.Split(p, "/")
	// gitlab uses /-/tree/
	for i, s := range parts {
		if s == "-" {
			parts = append(parts[:i], parts[i+1:]...)
			break
		}
	}
	if len(parts) == 2 {
		return GitRef{URL: u.Scheme + "://" + u.Host + "/" + parts[0] + "/" + parts[1] + ".git"}, true
	}
	if len(parts) >= 4 && parts[2] == "tree" {
		return GitRef{
			URL:  u.Scheme + "://" + u.Host + "/" + parts[0] + "/" + parts[1] + ".git",
			Ref:  parts[3],
			Path: strings.Join(parts[4:], "/"),
		}, true
	}
	return GitRef{}, false
}

type gitCache struct {
	ttl   time.Duration
	check func(*url.URL) error
	mu    sync.Mutex
	m     map[string]*checkout
	root  string
}

type checkout struct {
	once sync.Once
	dir  string
	err  error
	at   time.Time
}

func newGitCache(ttl time.Duration, check func(*url.URL) error) *gitCache {
	return &gitCache{ttl: ttl, check: check, m: map[string]*checkout{}}
}

func (g *gitCache) close() {
	g.mu.Lock()
	defer g.mu.Unlock()
	for k, c := range g.m {
		if c.dir != "" {
			os.RemoveAll(c.dir)
		}
		delete(g.m, k)
	}
}

func (g *gitCache) evictLocked() {
	for k, c := range g.m {
		if time.Since(c.at) > g.ttl {
			if c.dir != "" {
				os.RemoveAll(c.dir)
			}
			delete(g.m, k)
		}
	}
}

// clone returns a shallow checkout of url@ref, cached for the TTL.
func (g *gitCache) clone(ctx context.Context, repoURL, ref string) (string, error) {
	u, err := url.Parse(repoURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return "", userErr("Git URL must be http(s): %q", repoURL)
	}
	if err := g.check(u); err != nil {
		return "", err
	}
	key := repoURL + "@" + ref
	g.mu.Lock()
	g.evictLocked()
	c, ok := g.m[key]
	if !ok {
		c = &checkout{at: time.Now()}
		g.m[key] = c
	}
	g.mu.Unlock()

	c.once.Do(func() {
		dir, err := os.MkdirTemp("", "rqg-git-*")
		if err != nil {
			c.err = err
			return
		}
		cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
		defer cancel()
		opts := &git.CloneOptions{URL: repoURL, Depth: 1, SingleBranch: true, Tags: git.NoTags}
		if ref != "" {
			opts.ReferenceName = plumbing.NewBranchReferenceName(ref)
		}
		_, err = git.PlainCloneContext(cctx, dir, false, opts)
		if err != nil && ref != "" {
			os.RemoveAll(dir)
			os.MkdirAll(dir, 0o700)
			opts.ReferenceName = plumbing.NewTagReferenceName(ref)
			_, err = git.PlainCloneContext(cctx, dir, false, opts)
		}
		if err != nil {
			os.RemoveAll(dir)
			if errors.Is(err, context.DeadlineExceeded) {
				c.err = userErr("cloning %s timed out", repoURL)
			} else {
				c.err = userErr("could not clone %s: %v", repoURL, shortErr(err))
			}
			return
		}
		c.dir = dir
	})
	if c.err != nil {
		g.mu.Lock()
		if g.m[key] == c {
			delete(g.m, key)
		}
		g.mu.Unlock()
	}
	return c.dir, c.err
}

// ListGitCharts finds every chart (directory with Chart.yaml) in a repository.
func (f *Fetcher) ListGitCharts(ctx context.Context, repoURL, ref string) ([]GitChart, error) {
	if g, ok := ParseGitURL(repoURL); ok {
		repoURL = g.URL
		if ref == "" {
			ref = g.Ref
		}
	}
	dir, err := f.git.clone(ctx, repoURL, ref)
	if err != nil {
		return nil, err
	}
	var out []GitChart
	err = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(dir, p)
		if d.IsDir() {
			name := d.Name()
			if name == ".git" || name == "node_modules" || strings.Count(rel, string(filepath.Separator)) > 5 {
				return filepath.SkipDir
			}
			// Subcharts of a chart are not offered separately.
			if name == "charts" {
				if _, err := os.Stat(filepath.Join(filepath.Dir(p), "Chart.yaml")); err == nil {
					return filepath.SkipDir
				}
			}
			return nil
		}
		if d.Name() != "Chart.yaml" {
			return nil
		}
		chartDir := filepath.Dir(p)
		c, err := chart.FromDir(chartDir)
		if err != nil {
			return nil
		}
		relDir, _ := filepath.Rel(dir, chartDir)
		out = append(out, GitChart{Path: filepath.ToSlash(relDir), Name: c.Metadata.Name, Version: c.Metadata.Version, Description: c.Metadata.Description})
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out, nil
}

// LoadGit loads a chart from a directory in a Git repository.
func (f *Fetcher) LoadGit(ctx context.Context, repoURL, ref, chartPath string) (*chart.Chart, error) {
	dir, err := f.git.clone(ctx, repoURL, ref)
	if err != nil {
		return nil, err
	}
	clean := path.Clean("/" + chartPath) // forbid escaping the checkout
	target := filepath.Join(dir, filepath.FromSlash(clean))
	if real, err := filepath.EvalSymlinks(target); err != nil || !strings.HasPrefix(real+string(filepath.Separator), mustEval(dir)+string(filepath.Separator)) {
		return nil, userErr("no chart found at %q in %s", chartPath, repoURL)
	}
	c, err := chart.FromDir(target)
	if err != nil {
		if chartPath == "" || chartPath == "." {
			charts, lerr := f.ListGitCharts(ctx, repoURL, ref)
			if lerr == nil && len(charts) > 0 {
				names := make([]string, 0, len(charts))
				for _, ch := range charts {
					names = append(names, ch.Path)
				}
				return nil, userErr("the repository root is not a chart; choose one of: %s", strings.Join(names, ", "))
			}
		}
		return nil, userErr("no chart found at %q in %s", chartPath, repoURL)
	}
	return c, nil
}

func mustEval(p string) string {
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return r
	}
	return p
}

func mustURL(s string) *url.URL {
	u, _ := url.Parse(s)
	if u == nil {
		u = &url.URL{}
	}
	return u
}
