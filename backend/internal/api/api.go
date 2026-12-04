// Package api exposes the chart-fetching HTTP API and serves the web UI.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"rancher-questions-generator/internal/chart"
	"rancher-questions-generator/internal/repos"
	"rancher-questions-generator/internal/sources"
)

// Server holds the API dependencies.
type Server struct {
	Fetcher *sources.Fetcher
	Repos   *repos.Store
	Static  fs.FS // built web UI; may be nil
	Version string
	Log     *slog.Logger
	// MaxUpload caps uploaded archives (bytes).
	MaxUpload int64
	// Secrets lets the UI pick Kubernetes Secrets for credentials; may be nil.
	Secrets *SecretAccess
	// Cluster lets the UI install Blueprints; may be nil.
	Cluster *ClusterAccess
}

// Handler returns the HTTP handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.health)
	mux.HandleFunc("GET /api/repositories", s.listRepos)
	mux.HandleFunc("POST /api/repositories/charts", s.listCharts)
	mux.HandleFunc("GET /api/secrets", s.listSecrets)
	mux.HandleFunc("POST /api/repositories/secret", s.useSecret)
	mux.HandleFunc("GET /api/cluster", s.clusterStatus)
	mux.HandleFunc("POST /api/cluster/blueprints", s.installBlueprint)
	mux.HandleFunc("POST /api/charts/versions", s.chartVersions)
	mux.HandleFunc("POST /api/charts/load", s.loadChart)
	mux.HandleFunc("POST /api/charts/upload", s.uploadChart)
	mux.HandleFunc("POST /api/git/charts", s.listGitCharts)
	mux.HandleFunc("POST /api/git/blueprints", s.listGitBlueprints)
	mux.HandleFunc("POST /api/blueprints/load", s.loadBlueprint)
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeErr(w, http.StatusNotFound, "unknown API endpoint")
	})
	if s.Static != nil {
		mux.Handle("/", spa(s.Static))
	}
	return securityHeaders(mux)
}

func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "version": s.Version})
}

func (s *Server) listRepos(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"repositories": s.Repos.List()})
}

type chartsReq struct {
	sources.RepoRef
	Chart string `json:"chart,omitempty"`
}

func (s *Server) listCharts(w http.ResponseWriter, r *http.Request) {
	var req chartsReq
	if !decode(w, r, &req) {
		return
	}
	charts, err := s.Fetcher.ListCharts(r.Context(), req.RepoRef)
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"charts": charts})
}

func (s *Server) chartVersions(w http.ResponseWriter, r *http.Request) {
	var req chartsReq
	if !decode(w, r, &req) {
		return
	}
	if req.Chart == "" {
		writeErr(w, http.StatusBadRequest, "chart is required")
		return
	}
	v, err := s.Fetcher.ChartVersions(r.Context(), req.RepoRef, req.Chart)
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"versions": v})
}

// loadReq accepts exactly one of: url, repository/repositoryUrl + chart, git.
type loadReq struct {
	URL string `json:"url,omitempty"`
	sources.RepoRef
	Chart   string          `json:"chart,omitempty"`
	Version string          `json:"version,omitempty"`
	Git     *sources.GitRef `json:"git,omitempty"`
}

func (s *Server) loadChart(w http.ResponseWriter, r *http.Request) {
	var req loadReq
	if !decode(w, r, &req) {
		return
	}
	var (
		c   *chart.Chart
		err error
	)
	switch {
	case req.Git != nil && req.Git.URL != "":
		c, err = s.Fetcher.LoadGit(r.Context(), req.Git.URL, req.Git.Ref, req.Git.Path)
	case req.Chart != "":
		c, err = s.Fetcher.LoadRepoChart(r.Context(), req.RepoRef, req.Chart, req.Version)
	case req.URL != "":
		c, err = s.Fetcher.LoadURL(r.Context(), req.URL, nil)
	default:
		writeErr(w, http.StatusBadRequest, "provide a url, a repository and chart, or a git source")
		return
	}
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (s *Server) uploadChart(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, s.MaxUpload+1<<20)
	file, _, err := r.FormFile("chart")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "upload a chart archive in the \"chart\" form field")
		return
	}
	defer file.Close()
	c, err := s.Fetcher.LoadArchive(file)
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (s *Server) listGitCharts(w http.ResponseWriter, r *http.Request) {
	var req sources.GitRef
	if !decode(w, r, &req) {
		return
	}
	if req.URL == "" {
		writeErr(w, http.StatusBadRequest, "url is required")
		return
	}
	charts, err := s.Fetcher.ListGitCharts(r.Context(), req.URL, req.Ref)
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"charts": charts})
}

func (s *Server) listGitBlueprints(w http.ResponseWriter, r *http.Request) {
	var req sources.GitRef
	if !decode(w, r, &req) {
		return
	}
	if req.URL == "" {
		writeErr(w, http.StatusBadRequest, "url is required")
		return
	}
	bps, crs, err := s.Fetcher.ListGitBlueprints(r.Context(), req.URL, req.Ref)
	if err != nil {
		s.fail(w, err)
		return
	}
	if bps == nil {
		bps = []sources.GitBlueprint{}
	}
	if crs == nil {
		crs = []sources.ClusterRepo{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"blueprints": bps, "clusterRepos": crs})
}

// blueprintReq accepts exactly one of: url, git (with path to the YAML file).
type blueprintReq struct {
	URL string          `json:"url,omitempty"`
	Git *sources.GitRef `json:"git,omitempty"`
}

// loadBlueprint returns the raw blueprint YAML; the browser parses it so
// comments and formatting survive a round trip.
func (s *Server) loadBlueprint(w http.ResponseWriter, r *http.Request) {
	var req blueprintReq
	if !decode(w, r, &req) {
		return
	}
	var (
		text string
		err  error
	)
	switch {
	case req.Git != nil && req.Git.URL != "" && req.Git.Path != "":
		text, err = s.Fetcher.LoadGitFile(r.Context(), req.Git.URL, req.Git.Ref, req.Git.Path)
	case req.URL != "":
		text, err = s.Fetcher.LoadText(r.Context(), req.URL)
	default:
		writeErr(w, http.StatusBadRequest, "provide a url or a git source with a path")
		return
	}
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"yaml": text})
}

func (s *Server) fail(w http.ResponseWriter, err error) {
	var ue *sources.UserError
	switch {
	case errors.As(err, &ue):
		writeErr(w, http.StatusUnprocessableEntity, ue.Msg)
	case errors.Is(err, context.DeadlineExceeded):
		writeErr(w, http.StatusGatewayTimeout, "the request timed out")
	default:
		s.Log.Error("request failed", "err", err)
		writeErr(w, http.StatusInternalServerError, "internal error: "+err.Error())
	}
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request: "+err.Error())
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

// spa serves static files, falling back to index.html for client routes.
func spa(static fs.FS) http.Handler {
	files := http.FileServerFS(static)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, "/")
		if p != "" {
			if st, err := fs.Stat(static, p); err == nil && !st.IsDir() {
				if strings.HasPrefix(p, "assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				}
				files.ServeHTTP(w, r)
				return
			}
		}
		index, err := fs.ReadFile(static, "index.html")
		if err != nil {
			http.Error(w, "web UI not built", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeContent(w, r, "index.html", time.Time{}, strings.NewReader(string(index)))
	})
}
