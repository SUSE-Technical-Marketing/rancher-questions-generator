// Command rqg serves the Rancher Questions Generator: the chart-fetching API and the web UI.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"rancher-questions-generator/internal/api"
	"rancher-questions-generator/internal/kube"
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
	kc, kerr := kube.New()
	secrets := secretAccess(log, kc, kerr)
	cluster := clusterAccess(kc, kerr)
	if secrets.Client != nil {
		store.SetSecretReader(secrets.Reader())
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

	srv := &api.Server{Fetcher: fetcher, Repos: store, Static: web.FS(), Version: version, Log: log, MaxUpload: int64(maxMB) << 20, Secrets: secrets, Cluster: cluster}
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

// secretAccess connects to Kubernetes for picking credential Secrets in the UI.
// RQG_SECRET_NAMESPACES lists the namespaces to read ("*" = all). In a cluster
// the pod's own namespace is always included; outside one (with a kubeconfig)
// the default is every namespace the kubeconfig user can read.
func secretAccess(log *slog.Logger, c *kube.Client, err error) *api.SecretAccess {
	if os.Getenv("RQG_SECRETS") == "off" {
		return &api.SecretAccess{Reason: "picking Kubernetes Secrets is turned off"}
	}
	if err != nil {
		log.Info("Kubernetes Secrets not available", "reason", err.Error())
		return &api.SecretAccess{Reason: err.Error()}
	}
	var namespaces []string
	all := false
	for _, ns := range strings.Split(os.Getenv("RQG_SECRET_NAMESPACES"), ",") {
		if ns = strings.TrimSpace(ns); ns == "*" {
			all = true
		} else if ns != "" && !slices.Contains(namespaces, ns) {
			namespaces = append(namespaces, ns)
		}
	}
	if c.InCluster && c.Namespace != "" && !slices.Contains(namespaces, c.Namespace) {
		namespaces = append([]string{c.Namespace}, namespaces...)
	}
	if all || (!c.InCluster && len(namespaces) == 0) {
		namespaces = nil
	}
	log.Info("Kubernetes Secrets available", "inCluster", c.InCluster, "namespaces", namespaces)
	return &api.SecretAccess{Client: c, Namespaces: namespaces}
}

// clusterAccess enables installing Blueprints. With a kubeconfig it is on;
// in a cluster it needs RQG_BLUEPRINT_INSTALL=on (the chart's
// blueprintInstall.enabled, which also grants the RBAC).
func clusterAccess(c *kube.Client, err error) *api.ClusterAccess {
	if err != nil {
		return &api.ClusterAccess{Reason: err.Error()}
	}
	if c.InCluster && os.Getenv("RQG_BLUEPRINT_INSTALL") != "on" {
		return &api.ClusterAccess{Reason: "installing Blueprints is turned off for this server (chart value blueprintInstall.enabled). AI Factory runs on Rancher's local cluster: install from the Rancher extension, or run this server with a kubeconfig for that cluster"}
	}
	return &api.ClusterAccess{Client: c}
}
