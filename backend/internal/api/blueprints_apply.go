package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"rancher-questions-generator/internal/kube"
)

const (
	blueprintAPI = "/apis/ai-factory.suse.com/v1alpha1"
	fieldManager = "rancher-questions-generator"
)

// ClusterAccess lets the UI install Blueprints into the cluster the server
// is connected to (where SUSE AI Factory runs).
type ClusterAccess struct {
	Client *kube.Client
	// Reason explains why installing is not possible (Client nil or turned off).
	Reason string
}

type clusterStatus struct {
	Available bool   `json:"available"`
	Reason    string `json:"reason,omitempty"`
	Where     string `json:"where,omitempty"`
}

func (a *ClusterAccess) where() string {
	c := a.Client
	if c.InCluster {
		return "the cluster this server runs in"
	}
	s := "kubeconfig context " + c.Context
	if strings.Contains(c.Server(), "/k8s/clusters/") {
		s += " (" + c.Server() + ")"
	}
	return s
}

func (s *Server) clusterStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.status(r.Context()))
}

func (s *Server) status(ctx context.Context) clusterStatus {
	a := s.Cluster
	if a == nil || a.Client == nil {
		reason := "this server is not connected to a cluster"
		if a != nil && a.Reason != "" {
			reason = a.Reason
		}
		return clusterStatus{Reason: reason}
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	where := a.where()
	if err := a.Client.Do(ctx, http.MethodGet, blueprintAPI, "", nil, nil); err != nil {
		var se *kube.StatusError
		if errors.As(err, &se) && se.Code == http.StatusNotFound {
			return clusterStatus{Where: where, Reason: "SUSE AI Factory is not installed on " + where + " (no ai-factory.suse.com API). It runs on Rancher's local cluster: use the Rancher extension, or run this server with a kubeconfig for that cluster"}
		}
		return clusterStatus{Where: where, Reason: err.Error()}
	}
	return clusterStatus{Available: true, Where: where}
}

type applyReq struct {
	YAML   string `json:"yaml"`
	DryRun bool   `json:"dryRun,omitempty"`
}

type otherVersion struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

const familyLabel = "ai-factory.suse.com/blueprint-name"

type installCheck struct {
	Exists          bool           `json:"exists"`
	ExistingVersion string         `json:"existingVersion,omitempty"`
	OtherVersions   []otherVersion `json:"otherVersions,omitempty"`
	MissingRepos    []string       `json:"missingRepos"`
	Errors          []string       `json:"errors"`
}

// blueprintDoc finds the Blueprint in a (multi-document) YAML file and
// prepares it for server-side apply: cluster-managed metadata is dropped.
func blueprintDoc(text string) (map[string]any, string, error) {
	dec := yaml.NewDecoder(strings.NewReader(text))
	for {
		var doc map[string]any
		err := dec.Decode(&doc)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, "", fmt.Errorf("invalid YAML: %w", err)
		}
		if doc["kind"] != "Blueprint" || !strings.HasPrefix(fmt.Sprint(doc["apiVersion"]), "ai-factory.suse.com/") {
			continue
		}
		meta, _ := doc["metadata"].(map[string]any)
		name, _ := meta["name"].(string)
		if name == "" {
			return nil, "", errors.New("the Blueprint has no metadata.name")
		}
		clean := map[string]any{"name": name}
		for _, k := range []string{"labels", "annotations"} {
			if v, ok := meta[k]; ok {
				clean[k] = v
			}
		}
		doc["metadata"] = clean
		delete(doc, "status")
		return doc, name, nil
	}
	return nil, "", errors.New("no Blueprint (kind: Blueprint, apiVersion ai-factory.suse.com/…) in the YAML")
}

func chartRepos(doc map[string]any) []string {
	spec, _ := doc["spec"].(map[string]any)
	comps, _ := spec["components"].([]any)
	seen := map[string]bool{}
	var out []string
	for _, c := range comps {
		m, _ := c.(map[string]any)
		if r, _ := m["chartRepo"].(string); r != "" && !seen[r] {
			seen[r] = true
			out = append(out, r)
		}
	}
	return out
}

// otherVersions lists the other Blueprints with the same blueprint-name label.
// It is a hint only, so errors are ignored.
func (a *ClusterAccess) otherVersions(ctx context.Context, doc map[string]any, name string) []otherVersion {
	meta, _ := doc["metadata"].(map[string]any)
	labels, _ := meta["labels"].(map[string]any)
	family, _ := labels[familyLabel].(string)
	if family == "" {
		return nil
	}
	var list struct {
		Items []struct {
			Metadata struct {
				Name string `json:"name"`
			} `json:"metadata"`
			Spec struct {
				Version string `json:"version"`
			} `json:"spec"`
		} `json:"items"`
	}
	q := url.Values{"labelSelector": {familyLabel + "=" + family}}
	if err := a.Client.Do(ctx, http.MethodGet, blueprintAPI+"/blueprints?"+q.Encode(), "", nil, &list); err != nil {
		return nil
	}
	var out []otherVersion
	for _, it := range list.Items {
		if it.Metadata.Name != name {
			out = append(out, otherVersion{Name: it.Metadata.Name, Version: it.Spec.Version})
		}
	}
	return out
}

// apply sends a server-side apply of the Blueprint.
func (a *ClusterAccess) apply(ctx context.Context, doc map[string]any, name string, dryRun bool) error {
	body, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	q := url.Values{"fieldManager": {fieldManager}, "force": {"true"}}
	if dryRun {
		q.Set("dryRun", "All")
	}
	path := blueprintAPI + "/blueprints/" + url.PathEscape(name) + "?" + q.Encode()
	return a.Client.Do(ctx, http.MethodPatch, path, "application/apply-patch+yaml", body, nil)
}

// installBlueprint checks (dryRun) or installs a Blueprint.
func (s *Server) installBlueprint(w http.ResponseWriter, r *http.Request) {
	var req applyReq
	if !decode(w, r, &req) {
		return
	}
	st := s.status(r.Context())
	if !st.Available {
		writeErr(w, http.StatusConflict, "cannot install here: "+st.Reason)
		return
	}
	doc, name, err := blueprintDoc(req.YAML)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	a := s.Cluster
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	var existing struct {
		Spec struct {
			Version string `json:"version"`
		} `json:"spec"`
	}
	exists := true
	if err := a.Client.Do(ctx, http.MethodGet, blueprintAPI+"/blueprints/"+url.PathEscape(name), "", nil, &existing); err != nil {
		var se *kube.StatusError
		if !errors.As(err, &se) || se.Code != http.StatusNotFound {
			writeErr(w, http.StatusBadGateway, "reading the existing Blueprint: "+err.Error())
			return
		}
		exists = false
	}

	if !req.DryRun {
		if err := a.apply(ctx, doc, name, false); err != nil {
			writeErr(w, http.StatusUnprocessableEntity, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"name": name, "created": !exists})
		return
	}

	check := installCheck{Exists: exists, ExistingVersion: existing.Spec.Version, MissingRepos: []string{}, Errors: []string{}}
	var repos struct {
		Items []struct {
			Metadata struct {
				Name string `json:"name"`
			} `json:"metadata"`
		} `json:"items"`
	}
	if err := a.Client.Do(ctx, http.MethodGet, "/apis/catalog.cattle.io/v1/clusterrepos", "", nil, &repos); err != nil {
		check.Errors = append(check.Errors, "could not list ClusterRepos to check chartRepo names: "+err.Error())
	} else {
		have := map[string]bool{}
		for _, it := range repos.Items {
			have[it.Metadata.Name] = true
		}
		for _, rn := range chartRepos(doc) {
			if !have[rn] {
				check.MissingRepos = append(check.MissingRepos, rn)
			}
		}
		sort.Strings(check.MissingRepos)
	}
	check.OtherVersions = a.otherVersions(ctx, doc, name)
	if err := a.apply(ctx, doc, name, true); err != nil {
		check.Errors = append(check.Errors, err.Error())
	}
	writeJSON(w, http.StatusOK, check)
}
