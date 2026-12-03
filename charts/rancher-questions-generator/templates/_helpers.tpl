{{/*
Expand the name of the chart.
*/}}
{{- define "rancher-questions-generator.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
Truncated to 40 chars so that suffixes (-frontend, -backend, -lb) and generated names such as k3s ServiceLB's svclb-<name>-<hash> stay within the 63 char DNS limit.
If release name contains chart name it will be used as a full name.
*/}}
{{- define "rancher-questions-generator.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 40 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 40 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 40 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Create chart name and version as used by the chart label.
*/}}
{{- define "rancher-questions-generator.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels
*/}}
{{- define "rancher-questions-generator.labels" -}}
helm.sh/chart: {{ include "rancher-questions-generator.chart" . }}
{{ include "rancher-questions-generator.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Selector labels
*/}}
{{- define "rancher-questions-generator.selectorLabels" -}}
app.kubernetes.io/name: {{ include "rancher-questions-generator.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}


{{/*
Create the name of the service account to use
*/}}
{{- define "rancher-questions-generator.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "rancher-questions-generator.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}
{{/*
Container image. Rancher Prime sets global.cattle.systemDefaultRegistry (e.g. registry.rancher.com) for
every app, but that registry only mirrors Rancher's own images, so it is used only when
image.useSystemDefaultRegistry is true (air-gapped installs that mirror this image there).
*/}}
{{- define "rancher-questions-generator.image" -}}
{{- $registry := .Values.image.registry -}}
{{- if .Values.image.useSystemDefaultRegistry }}
{{- with .Values.global.cattle.systemDefaultRegistry }}{{ $registry = . }}{{ end -}}
{{- end -}}
{{- $tag := .Values.image.tag | default .Chart.AppVersion -}}
{{- if $registry }}{{ printf "%s/%s:%s" $registry .Values.image.repository $tag }}{{ else }}{{ printf "%s:%s" .Values.image.repository $tag }}{{ end -}}
{{- end }}

{{/*
A list value that may also be given as a comma-separated string (Rancher's
install form cannot edit list items). Returns a comma-joined string.
*/}}
{{- define "rancher-questions-generator.csv" -}}
{{- $v := . -}}
{{- if kindIs "string" $v -}}{{- $v = splitList "," $v -}}{{- end -}}
{{- $out := list -}}
{{- range $v }}{{- $t := trim (toString .) -}}{{- if $t }}{{- $out = append $out $t -}}{{- end }}{{- end -}}
{{- join "," $out -}}
{{- end }}
