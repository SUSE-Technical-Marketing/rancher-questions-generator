// Package sources fetches Helm charts from URLs, Helm repositories, OCI
// registries and Git repositories.
package sources

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"rancher-questions-generator/internal/chart"
	"rancher-questions-generator/internal/repos"
)

// UserError is an error whose message is safe and useful to show to the user.
type UserError struct{ Msg string }

func (e *UserError) Error() string { return e.Msg }

func userErr(format string, a ...any) error { return &UserError{Msg: fmt.Sprintf(format, a...)} }

// Config tunes the fetcher.
type Config struct {
	MaxDownload  int64         // bytes, per download
	Timeout      time.Duration // per outbound request
	AllowedHosts []string      // optional allowlist of hostnames (suffix match); empty = any
	GitCacheTTL  time.Duration
}

// Fetcher loads charts. It is safe for concurrent use.
type Fetcher struct {
	cfg    Config
	repos  *repos.Store
	client *http.Client
	index  *indexCache
	git    *gitCache
}

// New returns a Fetcher.
func New(cfg Config, store *repos.Store) *Fetcher {
	if cfg.MaxDownload == 0 {
		cfg.MaxDownload = 50 << 20
	}
	if cfg.Timeout == 0 {
		cfg.Timeout = 60 * time.Second
	}
	if cfg.GitCacheTTL == 0 {
		cfg.GitCacheTTL = 10 * time.Minute
	}
	f := &Fetcher{cfg: cfg, repos: store, index: newIndexCache(10 * time.Minute)}
	f.client = &http.Client{
		Timeout: cfg.Timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("too many redirects")
			}
			return f.checkHost(req.URL)
		},
	}
	f.git = newGitCache(cfg.GitCacheTTL, f.checkHost)
	return f
}

// Close removes cached Git checkouts.
func (f *Fetcher) Close() { f.git.close() }

func (f *Fetcher) checkHost(u *url.URL) error {
	if u.Scheme != "https" && u.Scheme != "http" && u.Scheme != "oci" {
		return userErr("unsupported URL scheme %q", u.Scheme)
	}
	if len(f.cfg.AllowedHosts) == 0 {
		return nil
	}
	host := u.Hostname()
	if ip := net.ParseIP(host); ip == nil {
		for _, a := range f.cfg.AllowedHosts {
			if host == a || strings.HasSuffix(host, "."+a) {
				return nil
			}
		}
	}
	return userErr("host %q is not in the allowed hosts list", host)
}

func (f *Fetcher) get(ctx context.Context, rawURL string, creds *repos.Credentials) (*http.Response, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, userErr("invalid URL: %v", err)
	}
	if err := f.checkHost(u); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "rancher-questions-generator")
	if creds != nil {
		req.SetBasicAuth(creds.Username, creds.Password)
	}
	resp, err := f.client.Do(req)
	if err != nil {
		return nil, userErr("could not download %s: %v", u.Redacted(), err)
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, userErr("download of %s failed: %s", u.Redacted(), resp.Status)
	}
	return resp, nil
}

// LoadURL loads a chart archive from a direct URL.
func (f *Fetcher) LoadURL(ctx context.Context, rawURL string, creds *repos.Credentials) (*chart.Chart, error) {
	rawURL = strings.TrimSpace(rawURL)
	if strings.HasPrefix(rawURL, "oci://") {
		ref, version, _ := strings.Cut(strings.TrimPrefix(rawURL, "oci://"), ":")
		return f.loadOCI(ctx, ref, version, creds)
	}
	if g, ok := ParseGitURL(rawURL); ok {
		return f.LoadGit(ctx, g.URL, g.Ref, g.Path)
	}
	rawURL = NormalizeChartURL(rawURL)
	resp, err := f.get(ctx, rawURL, creds)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if strings.Contains(resp.Header.Get("Content-Type"), "text/html") {
		return nil, userErr("the URL returned a web page, not a chart archive (.tgz); use a direct download link")
	}
	return f.readArchive(resp.Body)
}

// LoadArchive loads an uploaded chart archive.
func (f *Fetcher) LoadArchive(r io.Reader) (*chart.Chart, error) { return f.readArchive(r) }

func (f *Fetcher) readArchive(r io.Reader) (*chart.Chart, error) {
	lr := &io.LimitedReader{R: r, N: f.cfg.MaxDownload + 1}
	c, err := chart.FromArchive(lr)
	if lr.N <= 0 {
		return nil, userErr("chart archive is larger than the %d MB limit", f.cfg.MaxDownload>>20)
	}
	if err != nil {
		return nil, &UserError{Msg: err.Error()}
	}
	return c, nil
}

// NormalizeChartURL rewrites GitHub "blob" page links to their raw download form.
func NormalizeChartURL(u string) string {
	const prefix = "https://github.com/"
	if strings.HasPrefix(u, prefix) {
		if parts := strings.SplitN(strings.TrimPrefix(u, prefix), "/", 5); len(parts) == 5 && parts[2] == "blob" {
			return prefix + parts[0] + "/" + parts[1] + "/raw/" + parts[3] + "/" + parts[4]
		}
	}
	return u
}
