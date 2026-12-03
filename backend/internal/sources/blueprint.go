package sources

import (
	"bytes"
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"

	"gopkg.in/yaml.v3"
)

// MaxBlueprintFile caps blueprint YAML files (bundled blueprints with full
// chart values are a few hundred KB).
const MaxBlueprintFile = 4 << 20

// GitBlueprint summarises a SUSE AI Factory Blueprint found in a repository.
type GitBlueprint struct {
	Path        string   `json:"path"`
	Name        string   `json:"name,omitempty"` // metadata.name
	DisplayName string   `json:"displayName"`
	Version     string   `json:"version"`
	Description string   `json:"description,omitempty"`
	Source      string   `json:"source,omitempty"`
	Charts      []string `json:"charts"`
	Questions   int      `json:"questions"` // components that embed questions
}

// ClusterRepo is a Rancher ClusterRepo found next to blueprints; it lets
// blueprint chartRepo names resolve to URLs.
type ClusterRepo struct {
	Name      string `json:"name"`
	URL       string `json:"url,omitempty"`
	GitRepo   string `json:"gitRepo,omitempty"`
	GitBranch string `json:"gitBranch,omitempty"`
	Path      string `json:"path"`
}

type k8sDoc struct {
	APIVersion string `yaml:"apiVersion"`
	Kind       string `yaml:"kind"`
	Metadata   struct {
		Name string `yaml:"name"`
	} `yaml:"metadata"`
	Spec yaml.Node `yaml:"spec"`
}

type blueprintSpec struct {
	DisplayName string `yaml:"displayName"`
	Version     string `yaml:"version"`
	Description string `yaml:"description"`
	Source      string `yaml:"source"`
	Components  []struct {
		ChartName string     `yaml:"chartName"`
		Questions *yaml.Node `yaml:"questions"`
	} `yaml:"components"`
}

type clusterRepoSpec struct {
	URL       string `yaml:"url"`
	GitRepo   string `yaml:"gitRepo"`
	GitBranch string `yaml:"gitBranch"`
}

// scanYAML reads every document of a YAML file and collects blueprints and ClusterRepos.
func scanYAML(data []byte, rel string) (bps []GitBlueprint, crs []ClusterRepo) {
	dec := yaml.NewDecoder(bytes.NewReader(data))
	for {
		var d k8sDoc
		err := dec.Decode(&d)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			break // not a parseable YAML stream; skip the rest
		}
		switch {
		case d.Kind == "Blueprint" && strings.HasPrefix(d.APIVersion, "ai-factory.suse.com/"):
			var s blueprintSpec
			if d.Spec.Decode(&s) != nil {
				continue
			}
			b := GitBlueprint{Path: rel, Name: d.Metadata.Name, DisplayName: s.DisplayName, Version: s.Version, Description: s.Description, Source: s.Source, Charts: []string{}}
			for _, c := range s.Components {
				b.Charts = append(b.Charts, c.ChartName)
				if c.Questions != nil {
					b.Questions++
				}
			}
			bps = append(bps, b)
		case d.Kind == "ClusterRepo" && strings.HasPrefix(d.APIVersion, "catalog.cattle.io/"):
			var s clusterRepoSpec
			if d.Spec.Decode(&s) == nil && d.Metadata.Name != "" {
				crs = append(crs, ClusterRepo{Name: d.Metadata.Name, URL: s.URL, GitRepo: s.GitRepo, GitBranch: s.GitBranch, Path: rel})
			}
		}
	}
	return bps, crs
}

// ListGitBlueprints finds every Blueprint (and ClusterRepo) in a repository.
// A GitHub/GitLab tree link narrows the search to that folder.
func (f *Fetcher) ListGitBlueprints(ctx context.Context, repoURL, ref string) ([]GitBlueprint, []ClusterRepo, error) {
	sub := ""
	if g, ok := ParseGitURL(repoURL); ok {
		repoURL, sub = g.URL, g.Path
		if ref == "" {
			ref = g.Ref
		}
	}
	dir, err := f.git.clone(ctx, repoURL, ref)
	if err != nil {
		return nil, nil, err
	}
	root, err := insideCheckout(dir, sub)
	if err != nil {
		return nil, nil, userErr("folder %q not found in %s", sub, repoURL)
	}
	var (
		bps   []GitBlueprint
		crs   []ClusterRepo
		files int
		base  = mustEval(dir)
	)
	err = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(base, p)
		if d.IsDir() {
			name := d.Name()
			if name == ".git" || name == "node_modules" || name == ".github" || strings.Count(rel, string(filepath.Separator)) > 8 {
				return filepath.SkipDir
			}
			return nil
		}
		ext := strings.ToLower(path.Ext(d.Name()))
		if ext != ".yaml" && ext != ".yml" {
			return nil
		}
		if files++; files > 20000 {
			return filepath.SkipAll
		}
		if info, err := d.Info(); err != nil || info.Size() > MaxBlueprintFile || !info.Mode().IsRegular() {
			return nil
		}
		data, err := os.ReadFile(p)
		if err != nil || (!bytes.Contains(data, []byte("Blueprint")) && !bytes.Contains(data, []byte("ClusterRepo"))) {
			return nil
		}
		b, c := scanYAML(data, filepath.ToSlash(rel))
		bps = append(bps, b...)
		crs = append(crs, c...)
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	sort.SliceStable(bps, func(i, j int) bool {
		if bps[i].DisplayName != bps[j].DisplayName {
			return strings.ToLower(bps[i].DisplayName) < strings.ToLower(bps[j].DisplayName)
		}
		return bps[i].Path < bps[j].Path
	})
	return bps, crs, nil
}

// LoadGitFile returns a text file from a Git repository.
func (f *Fetcher) LoadGitFile(ctx context.Context, repoURL, ref, filePath string) (string, error) {
	dir, err := f.git.clone(ctx, repoURL, ref)
	if err != nil {
		return "", err
	}
	target, err := insideCheckout(dir, filePath)
	if err != nil {
		return "", userErr("file %q not found in %s", filePath, repoURL)
	}
	info, err := os.Stat(target)
	if err != nil || !info.Mode().IsRegular() {
		return "", userErr("file %q not found in %s", filePath, repoURL)
	}
	if info.Size() > MaxBlueprintFile {
		return "", userErr("%s is larger than the %d MB limit", filePath, MaxBlueprintFile>>20)
	}
	data, err := os.ReadFile(target)
	if err != nil {
		return "", err
	}
	return textOf(data, filePath)
}

// LoadText downloads a small text file (a blueprint) from a URL.
func (f *Fetcher) LoadText(ctx context.Context, rawURL string) (string, error) {
	rawURL = NormalizeChartURL(strings.TrimSpace(rawURL))
	resp, err := f.get(ctx, rawURL, nil)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if strings.Contains(resp.Header.Get("Content-Type"), "text/html") {
		return "", userErr("the URL returned a web page, not a YAML file; use a raw or GitHub file link")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, MaxBlueprintFile+1))
	if err != nil {
		return "", userErr("could not read %s: %v", rawURL, err)
	}
	if len(data) > MaxBlueprintFile {
		return "", userErr("the file is larger than the %d MB limit", MaxBlueprintFile>>20)
	}
	return textOf(data, rawURL)
}

func textOf(data []byte, name string) (string, error) {
	if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return "", userErr("%s is not a text file", name)
	}
	return string(data), nil
}

// insideCheckout resolves rel inside dir, refusing paths (or symlinks) that escape it.
func insideCheckout(dir, rel string) (string, error) {
	clean := path.Clean("/" + rel)
	target := filepath.Join(dir, filepath.FromSlash(clean))
	real, err := filepath.EvalSymlinks(target)
	if err != nil {
		return "", err
	}
	base := mustEval(dir)
	if real != base && !strings.HasPrefix(real, base+string(filepath.Separator)) {
		return "", errors.New("path escapes the checkout")
	}
	return real, nil
}
