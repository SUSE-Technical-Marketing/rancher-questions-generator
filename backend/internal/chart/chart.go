// Package chart reads the parts of a Helm chart the questions editor needs.
// It never writes chart contents to disk: archives are streamed and only a
// small set of top-level files is kept in memory.
package chart

import (
	"archive/tar"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"

	"gopkg.in/yaml.v3"
)

// MaxFileSize caps any single file read from a chart.
const MaxFileSize = 4 << 20

// Metadata is the subset of Chart.yaml shown in the UI.
type Metadata struct {
	APIVersion  string            `yaml:"apiVersion" json:"apiVersion"`
	Name        string            `yaml:"name" json:"name"`
	Version     string            `yaml:"version" json:"version"`
	AppVersion  string            `yaml:"appVersion,omitempty" json:"appVersion,omitempty"`
	Description string            `yaml:"description,omitempty" json:"description,omitempty"`
	Icon        string            `yaml:"icon,omitempty" json:"icon,omitempty"`
	Keywords    []string          `yaml:"keywords,omitempty" json:"keywords,omitempty"`
	Annotations map[string]string `yaml:"annotations,omitempty" json:"annotations,omitempty"`
}

// Chart is the editor's view of a chart: metadata plus raw file contents.
// Values are returned as raw YAML so the client can keep comments.
type Chart struct {
	Metadata      Metadata `json:"metadata"`
	ValuesYAML    string   `json:"valuesYaml"`
	ValuesSchema  string   `json:"valuesSchema,omitempty"`
	QuestionsYAML string   `json:"questionsYaml,omitempty"`
	AppReadme     string   `json:"appReadme,omitempty"`
	Readme        string   `json:"readme,omitempty"`
}

// wanted maps a lower-cased top-level file name to a setter.
func (c *Chart) set(name string, data []byte) bool {
	switch strings.ToLower(name) {
	case "values.yaml", "values.yml":
		c.ValuesYAML = string(data)
	case "values.schema.json":
		c.ValuesSchema = string(data)
	case "questions.yaml", "questions.yml":
		c.QuestionsYAML = string(data)
	case "app-readme.md":
		c.AppReadme = string(data)
	case "readme.md":
		c.Readme = string(data)
	case "chart.yaml":
		if err := yaml.Unmarshal(data, &c.Metadata); err != nil {
			return false
		}
	default:
		return false
	}
	return true
}

func (c *Chart) validate() error {
	if c.Metadata.Name == "" {
		return errors.New("not a Helm chart: Chart.yaml is missing or has no name")
	}
	return nil
}

// ErrNotGzip is returned when the payload is not a gzip archive (for example an HTML page).
var ErrNotGzip = errors.New("not a chart archive (.tgz): the content is not gzip-compressed")

// FromArchive reads a chart from a .tgz stream. Only files directly inside the
// chart's top-level directory are considered; subcharts are ignored.
func FromArchive(r io.Reader) (*Chart, error) {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return nil, ErrNotGzip
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	c := &Chart{}
	root := ""
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("reading chart archive: %w", err)
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		name := path.Clean(strings.TrimPrefix(hdr.Name, "./"))
		dir, file := path.Split(name)
		dir = strings.TrimSuffix(dir, "/")
		if dir == "" || strings.Contains(dir, "/") {
			continue // not at depth 1
		}
		if root == "" && strings.EqualFold(file, "Chart.yaml") {
			root = dir
		}
		if root != "" && dir != root {
			continue
		}
		if hdr.Size > MaxFileSize {
			continue
		}
		data, err := io.ReadAll(io.LimitReader(tr, MaxFileSize))
		if err != nil {
			return nil, fmt.Errorf("reading %s: %w", name, err)
		}
		c.set(file, data)
	}
	if err := c.validate(); err != nil {
		return nil, err
	}
	return c, nil
}

// FromDir reads a chart from an unpacked directory (for example a Git checkout).
func FromDir(dir string) (*Chart, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	c := &Chart{}
	for _, e := range entries {
		if !e.Type().IsRegular() {
			continue
		}
		info, err := e.Info()
		if err != nil || info.Size() > MaxFileSize {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			return nil, err
		}
		c.set(e.Name(), data)
	}
	if err := c.validate(); err != nil {
		return nil, err
	}
	return c, nil
}
