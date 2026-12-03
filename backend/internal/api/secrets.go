package api

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"rancher-questions-generator/internal/kube"
	"rancher-questions-generator/internal/repos"
)

// SecretAccess lets the UI pick Kubernetes Secrets for repository credentials.
// Only Secret names, types and registry host names are sent to the browser.
type SecretAccess struct {
	Client *kube.Client
	// Namespaces the server may read Secrets in; nil means every namespace.
	Namespaces []string
	// Reason explains why Client is nil.
	Reason string
}

// Allowed reports whether Secrets in ns may be read.
func (a *SecretAccess) Allowed(ns string) bool {
	return a != nil && a.Client != nil && ns != "" && (a.Namespaces == nil || slices.Contains(a.Namespaces, ns))
}

// Reader reads Secret data for the repository store.
func (a *SecretAccess) Reader() repos.SecretReader {
	return func(ctx context.Context, ns, name string) (map[string][]byte, error) {
		if !a.Allowed(ns) {
			return nil, errors.New("this server is not allowed to read Secrets in namespace " + ns)
		}
		s, err := a.Client.GetSecret(ctx, ns, name)
		if err != nil {
			return nil, secretErr(err, ns)
		}
		return s.Data, nil
	}
}

func secretErr(err error, ns string) error {
	var se *kube.StatusError
	if errors.As(err, &se) {
		switch se.Code {
		case http.StatusForbidden:
			return errors.New("not allowed to read Secrets in " + ns + ": add it to the chart's secretNamespaces (" + se.Message + ")")
		case http.StatusNotFound:
			return errors.New(se.Message)
		}
	}
	return err
}

// secretInfo describes a Secret that can hold registry credentials.
type secretInfo struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Type      string `json:"type"`
	// Registries the image pull Secret has entries for (host names only).
	Registries []string `json:"registries,omitempty"`
}

func (s *Server) listSecrets(w http.ResponseWriter, r *http.Request) {
	a := s.Secrets
	if a == nil || a.Client == nil {
		reason := "Kubernetes Secrets are not available"
		if a != nil && a.Reason != "" {
			reason = a.Reason
		}
		writeJSON(w, http.StatusOK, map[string]any{"available": false, "reason": reason})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	namespaces := a.Namespaces
	if namespaces == nil {
		namespaces = []string{""}
	}
	out := []secretInfo{}
	var problems []string
	for _, ns := range namespaces {
		list, err := a.Client.ListSecrets(ctx, ns)
		if err != nil {
			problems = append(problems, secretErr(err, nsLabel(ns)).Error())
			continue
		}
		for _, sec := range list {
			if info, ok := describe(sec); ok {
				out = append(out, info)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Namespace != out[j].Namespace {
			return out[i].Namespace < out[j].Namespace
		}
		return out[i].Name < out[j].Name
	})
	where := "every namespace"
	if a.Namespaces != nil {
		where = strings.Join(a.Namespaces, ", ")
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"available":  true,
		"namespaces": a.Namespaces,
		"where":      where,
		"cluster":    clusterLabel(a.Client),
		"secrets":    out,
		"problems":   problems,
	})
}

func nsLabel(ns string) string {
	if ns == "" {
		return "the cluster"
	}
	return ns
}

func clusterLabel(c *kube.Client) string {
	if c.InCluster {
		return "this cluster"
	}
	return "kubeconfig context " + c.Context
}

// describe keeps Secrets that can hold registry credentials.
func describe(sec kube.Secret) (secretInfo, bool) {
	info := secretInfo{Namespace: sec.Metadata.Namespace, Name: sec.Metadata.Name, Type: sec.Type}
	switch sec.Type {
	case "kubernetes.io/dockerconfigjson", "kubernetes.io/dockercfg":
		info.Registries = repos.RegistryHosts(sec.Data)
		sort.Strings(info.Registries)
		return info, true
	case "kubernetes.io/basic-auth":
		return info, true
	case "Opaque", "":
		_, u := sec.Data["username"]
		_, p := sec.Data["password"]
		return info, u && p
	}
	return info, false
}

type useSecretReq struct {
	Repository string `json:"repository"`
	Namespace  string `json:"namespace,omitempty"`
	Name       string `json:"name,omitempty"`
}

// useSecret makes a repository use a Secret's credentials (no name: stop using one).
func (s *Server) useSecret(w http.ResponseWriter, r *http.Request) {
	var req useSecretReq
	if !decode(w, r, &req) {
		return
	}
	var ref *repos.SecretRef
	if req.Name != "" {
		if !s.Secrets.Allowed(req.Namespace) {
			writeErr(w, http.StatusForbidden, "this server is not allowed to read Secrets in namespace "+req.Namespace)
			return
		}
		ref = &repos.SecretRef{Namespace: req.Namespace, Name: req.Name}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	repo, err := s.Repos.UseSecret(ctx, req.Repository, ref)
	if err != nil {
		writeErr(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"repository": repo})
}
