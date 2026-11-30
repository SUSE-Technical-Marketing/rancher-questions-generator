package sources

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"sort"
	"strings"

	ocispec "github.com/opencontainers/image-spec/specs-go/v1"
	"oras.land/oras-go/v2/content"
	"oras.land/oras-go/v2/registry/remote"
	"oras.land/oras-go/v2/registry/remote/auth"
	"oras.land/oras-go/v2/registry/remote/errcode"

	"rancher-questions-generator/internal/chart"
	"rancher-questions-generator/internal/repos"
)

const helmChartLayer = "application/vnd.cncf.helm.chart.content.v1.tar+gzip"

func (f *Fetcher) authClient(host string, creds *repos.Credentials) *auth.Client {
	c := &auth.Client{Client: f.client, Cache: auth.NewCache()}
	c.SetUserAgent("rancher-questions-generator")
	if creds != nil {
		c.Credential = auth.StaticCredential(host, auth.Credential{Username: creds.Username, Password: creds.Password})
	}
	return c
}

func (f *Fetcher) ociRepo(ref string, creds *repos.Credentials) (*remote.Repository, error) {
	repo, err := remote.NewRepository(ref)
	if err != nil {
		return nil, userErr("invalid OCI reference %q: %v", ref, err)
	}
	host := repo.Reference.Registry
	if err := f.checkHost(mustURL("oci://" + host)); err != nil {
		return nil, err
	}
	repo.Client = f.authClient(host, creds)
	return repo, nil
}

// OCITags lists chart versions (tags) for an OCI chart reference, newest first.
func (f *Fetcher) OCITags(ctx context.Context, ref string, creds *repos.Credentials) ([]string, error) {
	repo, err := f.ociRepo(ref, creds)
	if err != nil {
		return nil, err
	}
	var tags []string
	err = repo.Tags(ctx, "", func(t []string) error {
		tags = append(tags, t...)
		return nil
	})
	if err != nil {
		return nil, ociErr(ref, err)
	}
	for i, t := range tags {
		tags[i] = strings.ReplaceAll(t, "_", "+") // Helm stores + as _ in tags
	}
	sort.SliceStable(tags, func(i, j int) bool { return semverLess(tags[j], tags[i]) })
	return tags, nil
}

func (f *Fetcher) loadOCI(ctx context.Context, ref, version string, creds *repos.Credentials) (*chart.Chart, error) {
	if version == "" {
		tags, err := f.OCITags(ctx, ref, creds)
		if err != nil {
			return nil, err
		}
		if len(tags) == 0 {
			return nil, userErr("no versions found for %s", ref)
		}
		version = tags[0]
	}
	repo, err := f.ociRepo(ref, creds)
	if err != nil {
		return nil, err
	}
	tag := strings.ReplaceAll(version, "+", "_")
	desc, err := repo.Resolve(ctx, tag)
	if err != nil {
		return nil, ociErr(ref+":"+version, err)
	}
	manifestBytes, err := content.FetchAll(ctx, repo, desc)
	if err != nil {
		return nil, ociErr(ref+":"+version, err)
	}
	var m ocispec.Manifest
	if err := json.Unmarshal(manifestBytes, &m); err != nil {
		return nil, userErr("%s:%s has an unreadable manifest", ref, version)
	}
	for _, l := range m.Layers {
		if l.MediaType != helmChartLayer {
			continue
		}
		if l.Size > f.cfg.MaxDownload {
			return nil, userErr("chart archive is larger than the %d MB limit", f.cfg.MaxDownload>>20)
		}
		rc, err := repo.Fetch(ctx, l)
		if err != nil {
			return nil, ociErr(ref+":"+version, err)
		}
		defer rc.Close()
		return f.readArchive(io.LimitReader(rc, l.Size))
	}
	return nil, userErr("%s:%s is not a Helm chart (no chart layer)", ref, version)
}

func (f *Fetcher) listOCI(ctx context.Context, base string, creds *repos.Credentials) ([]ChartSummary, error) {
	host, prefix, _ := strings.Cut(base, "/")
	reg, err := remote.NewRegistry(host)
	if err != nil {
		return nil, userErr("invalid registry %q", host)
	}
	reg.Client = f.authClient(host, creds)
	var out []ChartSummary
	err = reg.Repositories(ctx, "", func(names []string) error {
		for _, n := range names {
			if prefix != "" {
				if !strings.HasPrefix(n, prefix+"/") {
					continue
				}
				n = strings.TrimPrefix(n, prefix+"/")
			}
			if n != "" && !strings.Contains(n, "/") {
				out = append(out, ChartSummary{Name: n})
			}
		}
		return nil
	})
	if err != nil {
		return nil, userErr("this registry does not allow listing charts; enter the chart name instead (%v)", shortErr(err))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func ociErr(ref string, err error) error {
	var ec *errcode.ErrorResponse
	if errors.As(err, &ec) {
		switch ec.StatusCode {
		case 401, 403:
			return userErr("access to %s was denied: check the registry credentials", ref)
		case 404:
			return userErr("%s was not found", ref)
		}
	}
	return userErr("could not fetch %s: %v", ref, shortErr(err))
}

func shortErr(err error) string {
	s := err.Error()
	if len(s) > 200 {
		s = s[:200] + "…"
	}
	return s
}
