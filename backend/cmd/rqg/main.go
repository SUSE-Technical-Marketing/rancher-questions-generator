// Command rqg serves the Rancher Questions Generator: the chart-fetching API and the web UI.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"rancher-questions-generator/internal/api"
	"rancher-questions-generator/internal/repos"
	"rancher-questions-generator/internal/sources"
	"rancher-questions-generator/internal/web"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if err := run(log); err != nil {
		log.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run(log *slog.Logger) error {
	store, err := repos.Load(os.Getenv("RQG_REPOSITORIES_FILE"), env("RQG_CREDENTIALS_DIR", "/etc/rqg/credentials"))
	if err != nil {
		return err
	}
	maxMB, _ := strconv.Atoi(env("RQG_MAX_DOWNLOAD_MB", "50"))
	var allowed []string
	if v := os.Getenv("RQG_ALLOWED_HOSTS"); v != "" {
		for _, h := range strings.Split(v, ",") {
			if h = strings.TrimSpace(h); h != "" {
				allowed = append(allowed, h)
			}
		}
	}
	fetcher := sources.New(sources.Config{MaxDownload: int64(maxMB) << 20, AllowedHosts: allowed}, store)
	defer fetcher.Close()

	srv := &api.Server{Fetcher: fetcher, Repos: store, Static: web.FS(), Version: version, Log: log, MaxUpload: int64(maxMB) << 20}
	addr := env("RQG_ADDR", ":8080")
	hs := &http.Server{
		Addr:              addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		WriteTimeout:      3 * time.Minute,
		IdleTimeout:       2 * time.Minute,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	errc := make(chan error, 1)
	go func() {
		log.Info("listening", "addr", addr, "version", version, "ui", srv.Static != nil, "repositories", len(store.List()))
		errc <- hs.ListenAndServe()
	}()
	select {
	case err := <-errc:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return hs.Shutdown(shutdownCtx)
	}
	return nil
}
