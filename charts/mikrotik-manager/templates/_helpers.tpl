{{/*
Expand the chart name.
*/}}
{{- define "mikrotik-manager.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{/*
Create a release-specific name, unless the release already includes the chart name.
*/}}
{{- define "mikrotik-manager.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Common labels.
*/}}
{{- define "mikrotik-manager.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
{{ include "mikrotik-manager.selectorLabels" . }}
app.kubernetes.io/version: {{ default .Chart.AppVersion .Values.backend.image.tag | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{/*
Selector labels.
*/}}
{{- define "mikrotik-manager.selectorLabels" -}}
app.kubernetes.io/name: {{ include "mikrotik-manager.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/*
Resolve the Secret for a component, defaulting to a release-specific name.
*/}}
{{- define "mikrotik-manager.componentSecretName" -}}
{{- $componentValues := index .root.Values .component | default dict -}}
{{- $auth := index $componentValues "auth" | default dict -}}
{{- default (printf "%s-%s" (include "mikrotik-manager.fullname" .root) .component) (index $auth "existingSecret") -}}
{{- end -}}

{{/*
Render a registry-qualified image reference. Repositories in values exclude registries.
*/}}
{{- define "mikrotik-manager.renderImage" -}}
{{- $image := .repository -}}
{{- if .digest -}}
  {{- $image = printf "%s@%s" $image .digest -}}
{{- else -}}
  {{- $image = printf "%s:%s" $image .tag -}}
{{- end -}}
{{- $globalRegistry := default "docker.io" .root.Values.global.image.registry -}}
{{- $registry := default $globalRegistry .registry | trimSuffix "/" -}}
{{- printf "%s/%s" $registry $image -}}
{{- end -}}

{{/*
Use a component image pull policy, falling back to the global policy.
*/}}
{{- define "mikrotik-manager.imagePullPolicy" -}}
{{- default .root.Values.global.image.pullPolicy .pullPolicy | default "IfNotPresent" -}}
{{- end -}}

{{/*
Render pod-level imagePullSecrets, allowing an explicit empty component list to override global secrets.
*/}}
{{- define "mikrotik-manager.imagePullSecrets" -}}
{{- $globalImage := .root.Values.global.image -}}
{{- $componentValues := index .root.Values .component | default dict -}}
{{- range .path -}}
  {{- $componentValues = index $componentValues . | default dict -}}
{{- end -}}
{{- $pullSecrets := $globalImage.pullSecrets -}}
{{- if hasKey $componentValues "pullSecrets" -}}
  {{- $pullSecrets = index $componentValues "pullSecrets" -}}
{{- end -}}
{{- with $pullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end -}}
{{- end -}}

{{/*
PostgreSQL connection host and URL.
*/}}
{{- define "mikrotik-manager.postgresHost" -}}
{{- if .Values.postgres.enabled -}}
{{- printf "%s-postgres" (include "mikrotik-manager.fullname" .) -}}
{{- else -}}
{{- required "postgres.external.host is required when postgres.enabled is false" .Values.postgres.external.host -}}
{{- end -}}
{{- end -}}

{{- define "mikrotik-manager.postgresPort" -}}
{{- if .Values.postgres.enabled -}}
{{- .Values.postgres.service.port -}}
{{- else -}}
{{- .Values.postgres.external.port -}}
{{- end -}}
{{- end -}}

{{- define "mikrotik-manager.databaseUrl" -}}
{{- $user := urlquery .Values.postgres.auth.username -}}
{{- $database := urlquery .Values.postgres.auth.database -}}
{{- $url := printf "postgresql://%s@%s:%v/%s" $user (include "mikrotik-manager.postgresHost" .) (include "mikrotik-manager.postgresPort" .) $database -}}
{{- if and (not .Values.postgres.enabled) .Values.postgres.external.sslMode -}}
{{- printf "%s?sslmode=%s" $url (.Values.postgres.external.sslMode | urlquery) -}}
{{- else -}}
{{- $url -}}
{{- end -}}
{{- end -}}

{{/*
Redis connection host, port and URL.
*/}}
{{- define "mikrotik-manager.redisHost" -}}
{{- if .Values.redis.enabled -}}
{{- printf "%s-redis" (include "mikrotik-manager.fullname" .) -}}
{{- else -}}
{{- required "redis.external.host is required when redis.enabled is false" .Values.redis.external.host -}}
{{- end -}}
{{- end -}}

{{- define "mikrotik-manager.redisPort" -}}
{{- if .Values.redis.enabled -}}
{{- .Values.redis.service.port -}}
{{- else -}}
{{- .Values.redis.external.port -}}
{{- end -}}
{{- end -}}

{{- define "mikrotik-manager.redisUrl" -}}
{{- $scheme := "redis" -}}
{{- if and (not .Values.redis.enabled) .Values.redis.external.tls -}}
{{- $scheme = "rediss" -}}
{{- end -}}
{{- printf "%s://%s:%v/%v" $scheme (include "mikrotik-manager.redisHost" .) (include "mikrotik-manager.redisPort" .) .Values.redis.external.database -}}
{{- end -}}

{{/*
InfluxDB connection host, port and URL.
*/}}
{{- define "mikrotik-manager.influxdbHost" -}}
{{- if .Values.influxdb.enabled -}}
{{- printf "%s-influxdb" (include "mikrotik-manager.fullname" .) -}}
{{- else -}}
{{- required "influxdb.external.host is required when influxdb.enabled is false" .Values.influxdb.external.host -}}
{{- end -}}
{{- end -}}

{{- define "mikrotik-manager.influxdbPort" -}}
{{- if .Values.influxdb.enabled -}}
{{- .Values.influxdb.service.port -}}
{{- else -}}
{{- .Values.influxdb.external.port -}}
{{- end -}}
{{- end -}}

{{- define "mikrotik-manager.influxdbUrl" -}}
{{- $scheme := "http" -}}
{{- if not .Values.influxdb.enabled -}}
{{- $scheme = .Values.influxdb.external.scheme -}}
{{- end -}}
{{- printf "%s://%s:%v" $scheme (include "mikrotik-manager.influxdbHost" .) (include "mikrotik-manager.influxdbPort" .) -}}
{{- end -}}

{{/*
Environment for the API backend.
*/}}
{{- define "mikrotik-manager.backendEnv" -}}
- name: NODE_ENV
  value: production
- name: TZ
  value: {{ .Values.app.timezone | quote }}
- name: DATABASE_URL
  value: {{ include "mikrotik-manager.databaseUrl" . | quote }}
- name: DB_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "mikrotik-manager.componentSecretName" (dict "root" . "component" "postgres") }}
      key: {{ .Values.postgres.auth.passwordKey }}
- name: REDIS_URL
  value: {{ include "mikrotik-manager.redisUrl" . | quote }}
{{- if .Values.redis.auth.enabled }}
- name: REDIS_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "mikrotik-manager.componentSecretName" (dict "root" . "component" "redis") }}
      key: {{ .Values.redis.auth.passwordKey }}
{{- end }}
- name: INFLUXDB_URL
  value: {{ include "mikrotik-manager.influxdbUrl" . | quote }}
- name: INFLUXDB_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ include "mikrotik-manager.componentSecretName" (dict "root" . "component" "influxdb") }}
      key: {{ .Values.influxdb.auth.tokenKey }}
- name: INFLUXDB_ORG
  value: {{ .Values.influxdb.org | quote }}
- name: INFLUXDB_BUCKET
  value: {{ .Values.influxdb.bucket | quote }}
- name: CORS_ORIGIN
  value: {{ .Values.app.corsOrigin | quote }}
- name: PASSWORD_LOGIN
  value: {{ .Values.app.passwordLogin | toString | quote }}
- name: TLS_MODE
  value: proxy
- name: PORT
  value: "3001"
- name: NETFLOW_BIND_PORT
  value: "2055"
- name: POLLER_ROLE
  value: all
- name: POLLER_CONCURRENCY
  value: {{ .Values.backend.pollerConcurrency | quote }}
- name: POLLER_JOB_TIMEOUT_MS
  value: {{ .Values.backend.pollerJobTimeoutMs | quote }}
- name: POLLER_INTERVAL_MS
  value: {{ .Values.backend.pollerIntervalMs | quote }}
- name: POLLER_JOB_RETENTION_SEC
  value: {{ .Values.backend.pollerJobRetentionSec | quote }}
- name: POLLER_JOB_RETENTION_COUNT
  value: {{ .Values.backend.pollerJobRetentionCount | quote }}
{{- with .Values.backend.extraEnv }}
{{ toYaml . }}
{{- end }}
{{- end -}}

{{/*
Wait for the database services before starting the API.
*/}}
{{- define "mikrotik-manager.waitForServices" -}}
- name: wait-for-services
  image: {{ include "mikrotik-manager.renderImage" (dict "root" . "repository" .Values.backend.waitForServices.image.repository "tag" .Values.backend.waitForServices.image.tag "registry" .Values.backend.waitForServices.image.registry) | quote }}
  imagePullPolicy: {{ include "mikrotik-manager.imagePullPolicy" (dict "root" . "pullPolicy" .Values.backend.waitForServices.image.pullPolicy) }}
  command:
    - sh
    - -c
    - until nc -z "$POSTGRES_HOST" "$POSTGRES_PORT" && nc -z "$REDIS_HOST" "$REDIS_PORT" && nc -z "$INFLUXDB_HOST" "$INFLUXDB_PORT"; do sleep 2; done
  env:
    - name: POSTGRES_HOST
      value: {{ include "mikrotik-manager.postgresHost" . | quote }}
    - name: POSTGRES_PORT
      value: {{ include "mikrotik-manager.postgresPort" . | quote }}
    - name: REDIS_HOST
      value: {{ include "mikrotik-manager.redisHost" . | quote }}
    - name: REDIS_PORT
      value: {{ include "mikrotik-manager.redisPort" . | quote }}
    - name: INFLUXDB_HOST
      value: {{ include "mikrotik-manager.influxdbHost" . | quote }}
    - name: INFLUXDB_PORT
      value: {{ include "mikrotik-manager.influxdbPort" . | quote }}
  resources:
    requests:
      cpu: 10m
      memory: 16Mi
    limits:
      cpu: 100m
      memory: 64Mi
{{- end -}}

{{/*
Create a PVC for one stateful component.
*/}}
{{- define "mikrotik-manager.pvc" -}}
{{- $name := .name -}}
{{- $persistence := .persistence -}}
{{- if and $persistence.enabled (not $persistence.existingClaim) }}
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: {{ printf "%s-%s" (include "mikrotik-manager.fullname" .root) $name }}
  labels:
    {{- include "mikrotik-manager.labels" .root | nindent 4 }}
  annotations:
    helm.sh/resource-policy: keep
spec:
  accessModes:
    {{- toYaml $persistence.accessModes | nindent 4 }}
  {{- with $persistence.storageClassName }}
  storageClassName: {{ . | quote }}
  {{- end }}
  resources:
    requests:
      storage: {{ $persistence.size }}
{{- end }}
{{- end -}}

{{/*
Mount a persistent claim, or use an ephemeral volume when persistence is disabled.
*/}}
{{- define "mikrotik-manager.dataVolume" -}}
- name: data
  {{- if .persistence.enabled }}
  persistentVolumeClaim:
    claimName: {{ default (printf "%s-%s" (include "mikrotik-manager.fullname" .root) .name) .persistence.existingClaim }}
  {{- else }}
  emptyDir: {}
  {{- end }}
{{- end -}}
