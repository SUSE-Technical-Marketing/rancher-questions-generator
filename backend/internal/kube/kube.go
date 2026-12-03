// Package kube is a minimal, read-only Kubernetes client for Secrets. In a
// cluster it uses the pod's service account; elsewhere it uses the current
// context of $KUBECONFIG or ~/.kube/config. Secret contents stay on the server.
package kube

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

const saDir = "/var/run/secrets/kubernetes.io/serviceaccount"

// Client reads Secrets from one cluster.
type Client struct {
	base  string
	token string
	http  *http.Client
	// Namespace is the pod's namespace (in a cluster) or the context's namespace.
	Namespace string
	// InCluster reports whether the service account is used.
	InCluster bool
	// Context names the kubeconfig context (outside a cluster).
	Context string
}

// Secret is a Kubernetes Secret. Data values are decoded.
type Secret struct {
	Metadata struct {
		Name      string `json:"name"`
		Namespace string `json:"namespace"`
	} `json:"metadata"`
	Type string            `json:"type"`
	Data map[string][]byte `json:"data"`
}

// New connects with the service account when running in a cluster, else with the kubeconfig.
func New() (*Client, error) {
	if host := os.Getenv("KUBERNETES_SERVICE_HOST"); host != "" {
		return inCluster(host, os.Getenv("KUBERNETES_SERVICE_PORT"))
	}
	return fromKubeconfig()
}

func inCluster(host, port string) (*Client, error) {
	token, err := os.ReadFile(filepath.Join(saDir, "token"))
	if err != nil {
		return nil, fmt.Errorf("reading the service account token: %w", err)
	}
	ca, err := os.ReadFile(filepath.Join(saDir, "ca.crt"))
	if err != nil {
		return nil, fmt.Errorf("reading the cluster CA: %w", err)
	}
	ns, _ := os.ReadFile(filepath.Join(saDir, "namespace"))
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(ca)
	if port == "" {
		port = "443"
	}
	return &Client{
		base:      "https://" + strings.Trim(host, "[]") + ":" + port,
		token:     strings.TrimSpace(string(token)),
		http:      &http.Client{Timeout: 15 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}},
		Namespace: strings.TrimSpace(string(ns)),
		InCluster: true,
	}, nil
}

type kubeconfig struct {
	CurrentContext string `yaml:"current-context"`
	Clusters       []struct {
		Name    string `yaml:"name"`
		Cluster struct {
			Server                   string `yaml:"server"`
			CertificateAuthority     string `yaml:"certificate-authority"`
			CertificateAuthorityData string `yaml:"certificate-authority-data"`
			InsecureSkipTLSVerify    bool   `yaml:"insecure-skip-tls-verify"`
		} `yaml:"cluster"`
	} `yaml:"clusters"`
	Contexts []struct {
		Name    string `yaml:"name"`
		Context struct {
			Cluster   string `yaml:"cluster"`
			User      string `yaml:"user"`
			Namespace string `yaml:"namespace"`
		} `yaml:"context"`
	} `yaml:"contexts"`
	Users []struct {
		Name string `yaml:"name"`
		User struct {
			Token                 string         `yaml:"token"`
			TokenFile             string         `yaml:"tokenFile"`
			ClientCertificate     string         `yaml:"client-certificate"`
			ClientCertificateData string         `yaml:"client-certificate-data"`
			ClientKey             string         `yaml:"client-key"`
			ClientKeyData         string         `yaml:"client-key-data"`
			Exec                  map[string]any `yaml:"exec"`
		} `yaml:"user"`
	} `yaml:"users"`
}

// ErrNoConfig means neither a service account nor a kubeconfig was found.
var ErrNoConfig = errors.New("not running in a cluster and no kubeconfig found")

func fromKubeconfig() (*Client, error) {
	path := os.Getenv("KUBECONFIG")
	if i := strings.IndexByte(path, os.PathListSeparator); i >= 0 {
		path = path[:i] // the first file only
	}
	if path == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, ErrNoConfig
		}
		path = filepath.Join(home, ".kube", "config")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, ErrNoConfig
		}
		return nil, fmt.Errorf("reading kubeconfig: %w", err)
	}
	var kc kubeconfig
	if err := yaml.Unmarshal(data, &kc); err != nil {
		return nil, fmt.Errorf("parsing kubeconfig: %w", err)
	}
	dir := filepath.Dir(path)
	rel := func(p string) string {
		if p == "" || filepath.IsAbs(p) {
			return p
		}
		return filepath.Join(dir, p)
	}
	ctxName := kc.CurrentContext
	var clusterName, userName, ns string
	for _, c := range kc.Contexts {
		if c.Name == ctxName {
			clusterName, userName, ns = c.Context.Cluster, c.Context.User, c.Context.Namespace
		}
	}
	if clusterName == "" {
		return nil, fmt.Errorf("kubeconfig %s has no current context", path)
	}
	c := &Client{Namespace: ns, Context: ctxName}
	tlsCfg := &tls.Config{MinVersion: tls.VersionTLS12}
	for _, cl := range kc.Clusters {
		if cl.Name != clusterName {
			continue
		}
		c.base = strings.TrimSuffix(cl.Cluster.Server, "/")
		tlsCfg.InsecureSkipVerify = cl.Cluster.InsecureSkipTLSVerify //nolint:gosec // the user's own kubeconfig setting
		var ca []byte
		if cl.Cluster.CertificateAuthorityData != "" {
			ca, _ = base64.StdEncoding.DecodeString(cl.Cluster.CertificateAuthorityData)
		} else if cl.Cluster.CertificateAuthority != "" {
			ca, _ = os.ReadFile(rel(cl.Cluster.CertificateAuthority))
		}
		if len(ca) > 0 {
			pool := x509.NewCertPool()
			pool.AppendCertsFromPEM(ca)
			tlsCfg.RootCAs = pool
		}
	}
	if c.base == "" {
		return nil, fmt.Errorf("kubeconfig %s: cluster %q not found", path, clusterName)
	}
	// RQG_KUBE_SERVER points the kubeconfig's credentials at another API URL,
	// for example Rancher's proxy to its local cluster (…/k8s/clusters/local).
	if v := strings.TrimSuffix(os.Getenv("RQG_KUBE_SERVER"), "/"); v != "" {
		c.base = v
	}
	for _, u := range kc.Users {
		if u.Name != userName {
			continue
		}
		switch {
		case u.User.Token != "":
			c.token = u.User.Token
		case u.User.TokenFile != "":
			t, err := os.ReadFile(rel(u.User.TokenFile))
			if err != nil {
				return nil, fmt.Errorf("reading the kubeconfig token file: %w", err)
			}
			c.token = strings.TrimSpace(string(t))
		case u.User.ClientCertificateData != "" || u.User.ClientCertificate != "":
			certPEM, keyPEM, err := clientCert(u.User.ClientCertificateData, u.User.ClientKeyData, rel(u.User.ClientCertificate), rel(u.User.ClientKey))
			if err != nil {
				return nil, err
			}
			pair, err := tls.X509KeyPair(certPEM, keyPEM)
			if err != nil {
				return nil, fmt.Errorf("kubeconfig client certificate: %w", err)
			}
			tlsCfg.Certificates = []tls.Certificate{pair}
		case u.User.Exec != nil:
			return nil, fmt.Errorf("kubeconfig user %q uses an exec plugin, which is not supported; use a kubeconfig with a token (for example one downloaded from Rancher)", userName)
		}
	}
	c.http = &http.Client{Timeout: 15 * time.Second, Transport: &http.Transport{TLSClientConfig: tlsCfg, Proxy: http.ProxyFromEnvironment}}
	return c, nil
}

func clientCert(certData, keyData, certFile, keyFile string) ([]byte, []byte, error) {
	read := func(data, file string) ([]byte, error) {
		if data != "" {
			return base64.StdEncoding.DecodeString(data)
		}
		return os.ReadFile(file)
	}
	cert, err := read(certData, certFile)
	if err != nil {
		return nil, nil, fmt.Errorf("kubeconfig client certificate: %w", err)
	}
	key, err := read(keyData, keyFile)
	if err != nil {
		return nil, nil, fmt.Errorf("kubeconfig client key: %w", err)
	}
	return cert, key, nil
}

// StatusError is an error response from the API server.
type StatusError struct {
	Code    int
	Message string
}

func (e *StatusError) Error() string { return e.Message }

// Server is the API server URL, for display.
func (c *Client) Server() string { return c.base }

// Do sends a request to the API server and decodes a JSON response into out
// (when not nil). Non-2xx responses become a *StatusError.
func (c *Client) Do(ctx context.Context, method, path, contentType string, body []byte, out any) error {
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, rd)
	if err != nil {
		return err
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	req.Header.Set("Accept", "application/json")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("contacting the Kubernetes API: %w", err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if err != nil {
		return err
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		var st struct {
			Message string `json:"message"`
		}
		_ = json.Unmarshal(data, &st)
		if st.Message == "" {
			st.Message = res.Status
		}
		return &StatusError{Code: res.StatusCode, Message: st.Message}
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(data, out)
}

func (c *Client) get(ctx context.Context, path string, out any) error {
	return c.Do(ctx, http.MethodGet, path, "", nil, out)
}

// ListSecrets lists the Secrets in a namespace, or in every namespace when ns is "".
func (c *Client) ListSecrets(ctx context.Context, ns string) ([]Secret, error) {
	path := "/api/v1/secrets"
	if ns != "" {
		path = "/api/v1/namespaces/" + url.PathEscape(ns) + "/secrets"
	}
	var list struct {
		Items []Secret `json:"items"`
	}
	if err := c.get(ctx, path, &list); err != nil {
		return nil, err
	}
	return list.Items, nil
}

// GetSecret reads one Secret.
func (c *Client) GetSecret(ctx context.Context, ns, name string) (Secret, error) {
	var s Secret
	err := c.get(ctx, "/api/v1/namespaces/"+url.PathEscape(ns)+"/secrets/"+url.PathEscape(name), &s)
	return s, err
}

// NewClient connects to an API server URL with a bearer token (tests, tools).
func NewClient(base, token string, hc *http.Client) *Client {
	if hc == nil {
		hc = http.DefaultClient
	}
	return &Client{base: strings.TrimSuffix(base, "/"), token: token, http: hc, Context: "test"}
}
