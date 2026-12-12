{{- define "rivet.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "rivet.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name (include "rivet.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "rivet.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" -}}
{{- end -}}

{{/*
Validate a value that this chart later passes to Helm's `int` function or a
Kubernetes integer field. Helm silently truncates native floating-point YAML
values; rejecting them here keeps the rendered manifest and runtime config
identical to the operator's declared value.
*/}}
{{- define "rivet.assertNonNegativeWholeNumber" -}}
{{- $path := .path -}}
{{- $value := toString .value -}}
{{- if not (regexMatch "^(0|[1-9][0-9]*)$" $value) -}}
{{- fail (printf "%s must be a non-negative whole number" $path) -}}
{{- end -}}
{{- end -}}

{{- define "rivet.labels" -}}
helm.sh/chart: {{ include "rivet.chart" . }}
app.kubernetes.io/name: {{ include "rivet.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "rivet.selectorLabels" -}}
app.kubernetes.io/name: {{ include "rivet.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "rivet.componentLabels" -}}
{{ include "rivet.selectorLabels" .root }}
app.kubernetes.io/component: {{ if and (eq .component "backend") (default false .root.haMaintenance) }}maintenance{{ else }}{{ .component }}{{ end }}
{{- end -}}

{{- define "rivet.proxyServiceName" -}}
{{- printf "%s-proxy" (include "rivet.fullname" .) -}}
{{- end -}}

{{- define "rivet.serviceSelector" -}}
{{- $component := .component -}}
{{- if eq .root.Values.deploymentProfile "single-machine" -}}
{{- $component = "backend" -}}
{{- end -}}
{{ include "rivet.componentLabels" (dict "root" .root "component" $component) }}
{{- end -}}

{{- define "rivet.webServiceName" -}}
{{- printf "%s-web" (include "rivet.fullname" .) -}}
{{- end -}}

{{- define "rivet.apiServiceName" -}}
{{- printf "%s-api" (include "rivet.fullname" .) -}}
{{- end -}}

{{- define "rivet.executorServiceName" -}}
{{- printf "%s-executor" (include "rivet.fullname" .) -}}
{{- end -}}

{{- define "rivet.executionServiceName" -}}
{{- printf "%s-execution" (include "rivet.fullname" .) -}}
{{- end -}}

{{- define "rivet.evaluationServiceName" -}}
{{- printf "%s-evaluation" (include "rivet.fullname" .) -}}
{{- end -}}

{{- define "rivet.serviceFqdn" -}}
{{- $serviceName := .serviceName -}}
{{- $namespace := .root.Release.Namespace -}}
{{- $clusterDomain := default "cluster.local" .root.Values.clusterDomain -}}
{{- printf "%s.%s.svc.%s" $serviceName $namespace $clusterDomain -}}
{{- end -}}

{{- /* Only the maintenance owner and overlap peers need the shared lock and bundle scratch. */ -}}
{{- define "rivet.mountMaintenance" -}}
{{- if and .Values.ha.enabled (or .haMaintenance (ne .Values.ha.controlPlane.mode "replicated")) -}}true{{- end -}}
{{- end -}}

{{- /* Keep the same disk and kernel lock when upgrading an existing release. */ -}}
{{- define "rivet.maintenanceClaimName" -}}
{{- $base := include "rivet.fullname" . -}}
{{- $previous := printf "%s-legacy-restore" $base -}}
{{- if and .Release.IsUpgrade (lookup "v1" "PersistentVolumeClaim" .Release.Namespace $previous) -}}
{{- $previous -}}
{{- else -}}
{{- printf "%s-maintenance" $base -}}
{{- end -}}
{{- end -}}

{{- define "rivet.backendName" -}}
{{- if and .Values.ha.enabled (default false .haMaintenance) -}}
{{- printf "%s-maintenance-backend" (include "rivet.fullname" .) -}}
{{- else if .Values.ha.enabled -}}
{{- printf "%s-ha-backend" (include "rivet.fullname" .) -}}
{{- else -}}{{- printf "%s-backend" (include "rivet.fullname" .) -}}{{- end -}}
{{- end -}}

{{- define "rivet.executionName" -}}
{{- if .Values.ha.enabled -}}
{{- printf "%s-ha-execution" (include "rivet.fullname" .) -}}
{{- else -}}
{{- printf "%s-execution" (include "rivet.fullname" .) -}}
{{- end -}}
{{- end -}}

{{- define "rivet.evaluationName" -}}
{{- printf "%s-evaluation" (include "rivet.fullname" .) -}}
{{- end -}}

{{- define "rivet.backendHeadlessServiceName" -}}
{{- printf "%s-backend-headless" (include "rivet.fullname" .) -}}
{{- end -}}

{{- define "rivet.image" -}}
{{- if .image.digest -}}
{{- printf "%s@%s" .image.repository .image.digest -}}
{{- else -}}
{{- $tag := default .root.Chart.AppVersion .image.tag -}}
{{- printf "%s:%s" .image.repository $tag -}}
{{- end -}}
{{- end -}}

{{- define "rivet.vaultBaseAnnotations" -}}
{{- if .Values.vault.enabled -}}
{{- /* Preserve extension annotations, but render chart-owned injection policy after them. */ -}}
{{- range $key, $value := .Values.vault.annotations }}
{{ $key }}: {{ tpl (printf "%v" $value) $ | quote }}
{{- end }}
{{- if .Values.vault.secretPath }}
vault.hashicorp.com/agent-inject: "true"
vault.hashicorp.com/agent-pre-populate-only: "true"
vault.hashicorp.com/agent-init-first: "true"
vault.hashicorp.com/agent-inject-secret-{{ .Values.vault.dotenvFileName }}: {{ .Values.vault.secretPath | quote }}
vault.hashicorp.com/secret-volume-path-{{ .Values.vault.dotenvFileName }}: "/vault"
vault.hashicorp.com/agent-inject-file-{{ .Values.vault.dotenvFileName }}: {{ .Values.vault.dotenvFileName | quote }}
vault.hashicorp.com/agent-requests-cpu: {{ .Values.vault.agentResources.requests.cpu | quote }}
vault.hashicorp.com/agent-requests-mem: {{ .Values.vault.agentResources.requests.memory | quote }}
vault.hashicorp.com/agent-requests-ephemeral: {{ index .Values.vault.agentResources.requests "ephemeral-storage" | quote }}
vault.hashicorp.com/agent-limits-cpu: {{ .Values.vault.agentResources.limits.cpu | quote }}
vault.hashicorp.com/agent-limits-mem: {{ .Values.vault.agentResources.limits.memory | quote }}
vault.hashicorp.com/agent-limits-ephemeral: {{ index .Values.vault.agentResources.limits "ephemeral-storage" | quote }}
{{- end }}
{{- if .Values.vault.role }}
vault.hashicorp.com/role: {{ .Values.vault.role | quote }}
{{- end }}
{{- if .Values.vault.authPath }}
vault.hashicorp.com/auth-path: {{ .Values.vault.authPath | quote }}
{{- end }}
{{- if .Values.vault.caSecretName }}
vault.hashicorp.com/tls-secret: {{ .Values.vault.caSecretName | quote }}
vault.hashicorp.com/ca-cert: {{ .Values.vault.caCertPath | quote }}
{{- end }}
{{- if .Values.vault.tlsSkipVerify }}
vault.hashicorp.com/tls-skip-verify: "true"
{{- end }}
{{- end -}}
{{- end -}}
{{- define "rivet.vaultAnnotations" -}}
{{- include "rivet.vaultBaseAnnotations" . }}
{{- if and .Values.vault.enabled .Values.vault.secretPath .Values.vault.dotenvTemplate }}
vault.hashicorp.com/agent-inject-template-{{ .Values.vault.dotenvFileName }}: |
{{ .Values.vault.dotenvTemplate | nindent 2 }}
{{- end }}
{{- end -}}

{{- define "rivet.vaultWebAnnotations" -}}
{{- include "rivet.vaultBaseAnnotations" . }}
{{- if and .Values.vault.enabled .Values.vault.secretPath }}
vault.hashicorp.com/agent-inject-template-{{ .Values.vault.dotenvFileName }}: |
  {{ printf "{{- with secret %q -}}" .Values.vault.secretPath }}
  RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID={{ "{{ .Data.data.RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID | toJSON }}" }}
  RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY={{ "{{ .Data.data.RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY | toJSON }}" }}
  {{ "{{- end }}" }}
{{- end }}
{{- end -}}

{{- define "rivet.vaultProxyAnnotations" -}}
{{- include "rivet.vaultBaseAnnotations" . }}
{{- if and .Values.vault.enabled .Values.vault.secretPath }}
vault.hashicorp.com/agent-inject-template-{{ .Values.vault.dotenvFileName }}: |
  {{ printf "{{- with secret %q -}}" .Values.vault.secretPath }}
  RIVET_KEY={{ "{{ .Data.data.RIVET_KEY | toJSON }}" }}
  {{ "{{- end }}" }}
{{- end }}
{{- end -}}
