{{- define "rivet.env.resourceMonitoring" -}}
{{- $root := .root -}}
{{- if has .profile (list "control" "execution") -}}
{{- $container := ternary "execution" "api" (eq $root.Values.deploymentProfile "single-machine") -}}
{{- $resources := $root.Values.resources.execution -}}
{{- if eq .profile "control" -}}
{{- $container = ternary "api" "backend" $root.Values.compatibility.legacyStartupSettingsFiles -}}
{{- $resources = ternary $root.Values.resources.api (ternary $root.Values.resources.backendOverlap $root.Values.resources.backend (eq $root.Values.ha.controlPlane.mode "singleton-overlap")) $root.Values.compatibility.legacyStartupSettingsFiles -}}
{{- end -}}
{{- $allocation := dict "cpuRequestMillicores" "$(RIVET_RESOURCE_CPU_REQUEST)" "memoryRequestBytes" "$(RIVET_RESOURCE_MEMORY_REQUEST)" "cpuLimitMillicores" nil "memoryLimitBytes" nil -}}
{{- if and $resources.limits $resources.limits.cpu -}}{{- $_ := set $allocation "cpuLimitMillicores" "$(RIVET_RESOURCE_CPU_LIMIT)" -}}{{- end -}}
{{- if and $resources.limits $resources.limits.memory -}}{{- $_ := set $allocation "memoryLimitBytes" "$(RIVET_RESOURCE_MEMORY_LIMIT)" -}}{{- end -}}
- name: RIVET_RESOURCE_POD_NAME
  valueFrom:
    fieldRef:
      fieldPath: metadata.name
- name: RIVET_RESOURCE_CPU_REQUEST
  valueFrom:
    resourceFieldRef:
      containerName: {{ $container }}
      resource: requests.cpu
      divisor: 1m
- name: RIVET_RESOURCE_MEMORY_REQUEST
  valueFrom:
    resourceFieldRef:
      containerName: {{ $container }}
      resource: requests.memory
      divisor: "1"
{{- if and $resources.limits $resources.limits.cpu }}
- name: RIVET_RESOURCE_CPU_LIMIT
  valueFrom:
    resourceFieldRef:
      containerName: {{ $container }}
      resource: limits.cpu
      divisor: 1m
{{- end }}
{{- if and $resources.limits $resources.limits.memory }}
- name: RIVET_RESOURCE_MEMORY_LIMIT
  valueFrom:
    resourceFieldRef:
      containerName: {{ $container }}
      resource: limits.memory
      divisor: "1"
{{- end }}
- name: RIVET_DEPLOYMENT_RESOURCE_MONITORING
  value: {{ dict "enabled" true "containerized" true "name" "$(RIVET_RESOURCE_POD_NAME)" "allocation" $allocation "reportUrl" (printf "http://%s:%v/internal/resource-monitoring" (include "rivet.serviceFqdn" (dict "root" $root "serviceName" (include "rivet.apiServiceName" $root))) $root.Values.service.api.port) | toJson | quote }}
{{- end -}}
{{- end -}}

{{- define "rivet.env.vaultDotenv" -}}
- name: RIVET_VAULT_DOTENV_FILE_NAME
  value: {{ .Values.vault.dotenvFileName | quote }}
{{- end -}}

{{- define "rivet.env.legacyRestore" -}}
{{- $root := .root -}}
- name: RIVET_LEGACY_RESTORE_ENABLED
  value: {{ ternary "1" "0" (and $root.Values.legacyRestore.enabled (eq $root.Values.workflowStorage.backend "managed") (not $root.Values.compatibility.legacyStartupSettingsFiles)) | quote }}
- name: RIVET_LEGACY_RESTORE_INSTALLATION
  value: {{ printf "%s/%s" $root.Release.Namespace $root.Release.Name | quote }}
- name: RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS
  value: {{ dict "mode" $root.Values.publishedExecutionAdmission.mode "maxActiveRunsPerPod" $root.Values.publishedExecutionAdmission.maxActiveRunsPerPod | toJson | quote }}
{{- if and (eq (default "" .profile) "control") $root.Values.legacyRestore.enabled (not $root.Values.compatibility.legacyStartupSettingsFiles) }}
- name: RIVET_LEGACY_RESTORE_ROOT
  value: /data/rivet-restore
{{- if or (gt (int $root.Values.replicaCount.execution) 0) $root.Values.autoscaling.execution.enabled }}
- name: RIVET_LEGACY_RESTORE_EXECUTION_READY_URL
  value: {{ printf "http://%s:%v/readyz" (include "rivet.serviceFqdn" (dict "root" $root "serviceName" (include "rivet.executionServiceName" $root))) $root.Values.service.execution.port | quote }}
{{- end }}
{{- end }}
{{- end -}}

{{- define "rivet.env.databasePool" -}}
- name: RIVET_DEPLOYMENT_DATABASE_POOL_MAX
  value: {{ .Values.postgres.poolMaxPerApiPod | quote }}
{{- end -}}

{{- define "rivet.env.deploymentStorageBootstrap" -}}
{{- $root := . -}}
{{- $appDataRoot := "/data/rivet-app" -}}
{{- if hasKey . "root" -}}
{{- $root = .root -}}
{{- $appDataRoot = default $appDataRoot .appDataRoot -}}
{{- end -}}
{{- include "rivet.env.vaultDotenv" $root }}
{{ include "rivet.env.databasePool" $root }}
- name: RIVET_DEPLOYMENT_TOPOLOGY
  value: "replicated"
{{ include "rivet.env.legacyRestore" (dict "root" $root "profile" (default "" .profile)) }}
- name: RIVET_APP_DATA_ROOT
  value: {{ $appDataRoot | quote }}
- name: RIVET_DEPLOYMENT_STORAGE_MODE
  value: {{ $root.Values.workflowStorage.backend | quote }}
- name: RIVET_DEPLOYMENT_DATABASE_MODE
  value: {{ $root.Values.postgres.mode | quote }}
- name: RIVET_DEPLOYMENT_DATABASE_SSL_MODE
  value: {{ $root.Values.postgres.sslMode | quote }}
{{- if $root.Values.postgres.connectionStringSecretName }}
- name: RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING
  valueFrom:
    secretKeyRef:
      name: {{ $root.Values.postgres.connectionStringSecretName }}
      key: {{ $root.Values.postgres.connectionStringSecretKey }}
{{- else }}
- name: RIVET_DEPLOYMENT_DATABASE_HOST
  value: {{ $root.Values.postgres.host | quote }}
- name: RIVET_DEPLOYMENT_DATABASE_PORT
  value: {{ $root.Values.postgres.port | quote }}
- name: RIVET_DEPLOYMENT_DATABASE_NAME
  value: {{ $root.Values.postgres.database | quote }}
- name: RIVET_DEPLOYMENT_DATABASE_USERNAME
  value: {{ $root.Values.postgres.username | quote }}
{{- if $root.Values.postgres.passwordSecretName }}
- name: RIVET_DEPLOYMENT_DATABASE_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ $root.Values.postgres.passwordSecretName }}
      key: {{ $root.Values.postgres.passwordSecretKey }}
{{- end }}
{{- end }}
- name: RIVET_DEPLOYMENT_STORAGE_BUCKET
  value: {{ $root.Values.objectStorage.bucket | quote }}
- name: RIVET_DEPLOYMENT_STORAGE_REGION
  value: {{ $root.Values.objectStorage.region | quote }}
- name: RIVET_DEPLOYMENT_STORAGE_PREFIX
  value: {{ $root.Values.objectStorage.prefix | quote }}
- name: RIVET_DEPLOYMENT_STORAGE_ENDPOINT
  value: {{ $root.Values.objectStorage.endpoint | quote }}
- name: RIVET_DEPLOYMENT_STORAGE_FORCE_PATH_STYLE
  value: {{ $root.Values.objectStorage.forcePathStyle | quote }}
{{- if $root.Values.objectStorage.accessKeySecretName }}
- name: RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID
  valueFrom:
    secretKeyRef:
      name: {{ $root.Values.objectStorage.accessKeySecretName }}
      key: {{ $root.Values.objectStorage.accessKeySecretKey }}
{{- end }}
{{- if $root.Values.objectStorage.secretKeySecretName }}
- name: RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY
  valueFrom:
    secretKeyRef:
      name: {{ $root.Values.objectStorage.secretKeySecretName }}
      key: {{ $root.Values.objectStorage.secretKeySecretKey }}
{{- end }}
{{- end -}}

{{- define "rivet.env.appSettings" -}}
{{- $root := . -}}
{{- $includeDatabase := true -}}
{{- if hasKey . "root" -}}
{{- $root = .root -}}
{{- if hasKey . "includeDatabase" -}}
{{- $includeDatabase = .includeDatabase -}}
{{- end -}}
{{- end -}}
- name: RIVET_APP_SETTINGS_BACKEND
  value: {{ $root.Values.appSettings.backend | quote }}
{{- if $includeDatabase }}
- name: RIVET_DEPLOYMENT_DATABASE_SSL_MODE
  value: {{ $root.Values.postgres.sslMode | quote }}
{{- if $root.Values.postgres.connectionStringSecretName }}
- name: RIVET_APP_SETTINGS_DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ $root.Values.postgres.connectionStringSecretName }}
      key: {{ $root.Values.postgres.connectionStringSecretKey }}
{{- else }}
- name: RIVET_DEPLOYMENT_DATABASE_HOST
  value: {{ $root.Values.postgres.host | quote }}
- name: RIVET_DEPLOYMENT_DATABASE_PORT
  value: {{ $root.Values.postgres.port | quote }}
- name: RIVET_DEPLOYMENT_DATABASE_NAME
  value: {{ $root.Values.postgres.database | quote }}
- name: RIVET_DEPLOYMENT_DATABASE_USERNAME
  value: {{ $root.Values.postgres.username | quote }}
{{- if $root.Values.postgres.passwordSecretName }}
- name: RIVET_DEPLOYMENT_DATABASE_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ $root.Values.postgres.passwordSecretName }}
      key: {{ $root.Values.postgres.passwordSecretKey }}
{{- end }}
{{- end }}
{{- end }}
{{- if $root.Values.appSettings.encryptionKeySecretName }}
- name: RIVET_APP_SETTINGS_ENCRYPTION_KEY
  valueFrom:
    secretKeyRef:
      name: {{ $root.Values.appSettings.encryptionKeySecretName }}
      key: {{ $root.Values.appSettings.encryptionKeySecretKey }}
{{- end }}
{{- if $root.Values.appSettings.previousEncryptionKeySecretName }}
- name: RIVET_APP_SETTINGS_ENCRYPTION_KEY_PREVIOUS
  valueFrom:
    secretKeyRef:
      name: {{ $root.Values.appSettings.previousEncryptionKeySecretName }}
      key: {{ $root.Values.appSettings.previousEncryptionKeySecretKey }}
{{- end }}
{{- end -}}
{{- define "rivet.env.authKey" -}}
{{- if .Values.auth.keySecretName }}
- name: RIVET_KEY
  valueFrom:
    secretKeyRef:
      name: {{ .Values.auth.keySecretName }}
      key: {{ .Values.auth.keySecretKey }}
{{- end }}
{{- end -}}

{{- define "rivet.env.globalValues" -}}
{{- range $key, $value := .Values.env }}
- name: {{ $key }}
  value: {{ tpl (printf "%v" $value) $ | quote }}
{{- end }}
{{- end -}}

{{- define "rivet.env.proxyValues" -}}
{{- $root := . -}}
{{- range $key := list "RIVET_PUBLISHED_WORKFLOWS_BASE_PATH" "RIVET_LATEST_WORKFLOWS_BASE_PATH" "RIVET_PUBLISHED_APPS_BASE_PATH" "RIVET_LATEST_APPS_BASE_PATH" "RIVET_WEB_APPS_BASE_PATH" "RIVET_LATEST_WEB_APPS_BASE_PATH" "RIVET_PROXY_RESOLVER" "RIVET_TRUST_INCOMING_FORWARDED_HEADERS" "RIVET_TRUSTED_FORWARDING_PROXIES" }}
{{- if hasKey $root.Values.env $key }}
- name: {{ $key }}
  value: {{ tpl (printf "%v" (index $root.Values.env $key)) $root | quote }}
{{- end }}
{{- end }}
{{- end -}}

{{- define "rivet.env.apiWorkload" -}}
{{- $root := .root -}}
{{ include "rivet.env.resourceMonitoring" . }}
- name: PORT
  value: {{ .port | quote }}
- name: RIVET_API_PROFILE
  value: {{ .profile | quote }}
- name: RIVET_REFERENCE_RECOVERY_ENABLED
  value: {{ ternary "1" "0" (and (eq .profile "control") $root.Values.referenceRecovery.enabled (not $root.Values.workflowSchema.maintenanceValidation) (not (default false $root.haMaintenance))) | quote }}
{{- if $root.Values.ha.enabled }}
{{- /* A paired pool retains its published schedule scope and pod template
      while the editor changes to overlap. */}}
- name: RIVET_HA_CONTROL_PLANE_MODE
  value: {{ ternary "singleton" $root.Values.ha.controlPlane.mode (and (eq .profile "execution") $root.Values.ha.executionPools.enabled (eq $root.Values.ha.controlPlane.mode "singleton-overlap")) | quote }}
{{- end }}
{{ include "rivet.env.deploymentStorageBootstrap" (dict "root" $root "profile" .profile) }}
{{- if eq .profile "control" }}
- name: RIVET_PROJECT_BUNDLE_SCRATCH_ROOT
  value: {{ ternary "/data/rivet-restore/bundles" "/data/project-bundles" (or (default false $root.haMaintenance) (has $root.Values.ha.controlPlane.mode (list "singleton" "singleton-overlap"))) | quote }}
- name: RIVET_INTERNAL_PUBLISHED_WORKFLOWS_BASE_URL
  value: {{ printf "http://%s:%v/internal/workflows" (include "rivet.serviceFqdn" (dict "root" $root "serviceName" (include "rivet.executionServiceName" $root))) $root.Values.service.execution.port | quote }}
- name: RIVET_INTERNAL_LATEST_WORKFLOWS_BASE_URL
  value: {{ printf "http://%s:%v/internal/workflows-latest" (include "rivet.serviceFqdn" (dict "root" $root "serviceName" (include "rivet.apiServiceName" $root))) $root.Values.service.api.port | quote }}
{{- end }}
- name: RIVET_HOSTED_EVALUATIONS_ENABLED
  value: {{ $root.Values.hostedEvaluations.enabled | quote }}
- name: RIVET_RELEASE_MAINTENANCE
  value: {{ $root.Values.workflowSchema.maintenanceValidation | quote }}
- name: RIVET_HOSTED_EVALUATIONS_WORKER_CONCURRENCY
  value: {{ $root.Values.hostedEvaluations.workerConcurrency | quote }}
- name: RIVET_HOSTED_EVALUATIONS_LEASE_MS
  value: {{ $root.Values.hostedEvaluations.leaseMs | quote }}
- name: RIVET_HOSTED_EVALUATIONS_POLL_MS
  value: {{ $root.Values.hostedEvaluations.pollMs | quote }}
- name: RIVET_HOSTED_EVALUATIONS_MAX_JOBS_PER_RUN
  value: {{ $root.Values.hostedEvaluations.maxJobsPerRun | quote }}
- name: RIVET_HOSTED_EVALUATIONS_MAX_OUTSTANDING_JOBS
  value: {{ $root.Values.hostedEvaluations.maxOutstandingJobs | quote }}
- name: RIVET_DEPLOYMENT_METRICS_ENABLED
  value: {{ $root.Values.metrics.enabled | quote }}
- name: RIVET_WORKSPACE_ROOT
  value: /workspace
- name: RIVET_WORKFLOWS_ROOT
  value: /workflows
- name: RIVET_RUNTIME_LIBRARIES_ROOT
  value: /data/runtime-libraries
- name: RIVET_RUNTIME_PROCESS_ROLE
  value: api
- name: RIVET_RUNTIME_LIBRARIES_REPLICA_TIER
  value: {{ .replicaTier | quote }}
- name: RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED
  value: {{ if $root.Values.workflowSchema.maintenanceValidation }}"false"{{ else }}{{ .jobWorkerEnabled | quote }}{{ end }}
- name: RIVET_DEPLOYMENT_MANAGED_WORKFLOW_SCHEMA_MODE
  value: verify
- name: RIVET_DEPLOYMENT_MANAGED_WORKFLOW_SCHEMA_MIN_VERSION
  value: {{ $root.Values.workflowSchema.compatibility.minimumVersion | quote }}
- name: RIVET_DEPLOYMENT_MANAGED_WORKFLOW_SCHEMA_MAX_VERSION
  value: {{ $root.Values.workflowSchema.compatibility.maximumVersion | quote }}
- name: RIVET_MANAGED_MAINTENANCE_ENABLED
  value: {{ if and (eq .profile "control") (not $root.Values.workflowSchema.maintenanceValidation) }}"true"{{ else }}"false"{{ end }}
- name: RIVET_MANAGED_MAINTENANCE_INTERVAL_MS
  value: {{ $root.Values.managedMaintenance.intervalMs | quote }}
- name: RIVET_MANAGED_MAINTENANCE_LEASE_MS
  value: {{ $root.Values.managedMaintenance.leaseMs | quote }}
- name: RIVET_MANAGED_MAINTENANCE_BATCH_SIZE
  value: {{ $root.Values.managedMaintenance.batchSize | quote }}
- name: RIVET_MANAGED_EVALUATION_RETENTION_MODE
  value: {{ $root.Values.evaluationRetention.mode | quote }}
- name: RIVET_MANAGED_WEB_APP_ACTION_RETENTION_MODE
  value: {{ $root.Values.webAppActionRetention.mode | quote }}
- name: RIVET_MANAGED_WEB_APP_ACTION_RETENTION_HOURS
  value: {{ $root.Values.webAppActionRetention.retentionHours | quote }}
- name: RIVET_MANAGED_STALE_UPLOAD_RETENTION_MODE
  value: {{ $root.Values.staleUploadRetention.mode | quote }}
- name: RIVET_MANAGED_STALE_UPLOAD_RETENTION_MINIMUM_CANDIDATE_AGE_HOURS
  value: {{ $root.Values.staleUploadRetention.minimumCandidateAgeHours | quote }}
- name: RIVET_MANAGED_STALE_UPLOAD_RETENTION_REQUIRED_COMPLETED_SCANS
  value: {{ $root.Values.staleUploadRetention.requiredCompletedScans | quote }}
- name: RIVET_DEPLOYMENT_HEALTH_REFRESH_SECONDS
  value: {{ $root.Values.lifecycle.health.refreshSeconds | quote }}
- name: RIVET_DEPLOYMENT_HEALTH_CHECK_TIMEOUT_SECONDS
  value: {{ $root.Values.lifecycle.health.checkTimeoutSeconds | quote }}
- name: RIVET_DEPLOYMENT_HEALTH_STALE_AFTER_SECONDS
  value: {{ $root.Values.lifecycle.health.staleAfterSeconds | quote }}
- name: RIVET_DEPLOYMENT_SHUTDOWN_GRACE_SECONDS
  value: {{ $root.Values.lifecycle.shutdownGraceSeconds | quote }}
{{- if eq .profile "execution" }}
- name: RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_ADMISSION_MODE
  value: {{ $root.Values.publishedExecutionAdmission.mode | quote }}
- name: RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS
  value: {{ $root.Values.publishedExecutionAdmission.maxActiveRunsPerPod | quote }}
- name: RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_RETRY_AFTER_SECONDS
  value: {{ $root.Values.publishedExecutionAdmission.retryAfterSeconds | quote }}
{{- end }}
{{ include "rivet.env.appSettings" (dict "root" $root "includeDatabase" false) }}
{{ include "rivet.env.authKey" $root }}
{{ include "rivet.env.globalValues" $root }}
{{- end -}}

{{- define "rivet.env.executorWorkload" -}}
{{- $root := .root -}}
{{- include "rivet.env.vaultDotenv" $root }}
{{ include "rivet.env.legacyRestore" (dict "root" $root) }}
- name: PORT
  value: {{ .port | quote }}
- name: HOME
  value: /home/rivet
- name: RIVET_RUNTIME_LIBRARIES_ROOT
  value: /data/runtime-libraries
- name: RIVET_RUNTIME_PROCESS_ROLE
  value: executor
- name: RIVET_DEPLOYMENT_TOPOLOGY
  value: replicated
- name: RIVET_EXECUTOR_RUNTIME_CONFIG_URL
  value: {{ printf "http://127.0.0.1:%v/internal/executor-runtime-config" .apiPort | quote }}
- name: RIVET_RUNTIME_LIBRARIES_REPLICA_TIER
  value: editor
- name: RIVET_LLM_PROFILE_HEALTH_API_URL
  value: {{ printf "http://127.0.0.1:%v/api/workflows/llm-profile-health" .apiPort | quote }}
- name: RIVET_EXECUTION_ENVIRONMENT_API_URL
  value: {{ printf "http://127.0.0.1:%v/api/workflows/execution-environment" .apiPort | quote }}
{{ include "rivet.env.authKey" $root }}
{{ include "rivet.env.globalValues" $root }}
{{- end -}}
