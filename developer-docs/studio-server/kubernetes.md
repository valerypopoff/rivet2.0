# Kubernetes

Start with [Docker Compose](server-stack.md) for a single machine. For an
operator-managed cluster use the [chart](../../deploy/studio-server/helm/)
and [external storage guide](external-storage-deployment.md). Maintainers
ship the hosted service through [Deploy Studio Server](release.md).

## Configuration ownership

The chart supplies defaults, the environment supplies placement and resources,
and the [installation](../../deploy/studio-server/installations/) supplies
database, bucket, endpoints and Secret references. Keep secret values out of
Git and chart values. Hosted releases select the chart and production values
from the requested commit and pin all four images by digest. Disposable staging
first installs the actual production predecessor, then upgrades with the same
candidate and its own isolation and sizing overrides.

HA uses rolling StatefulSets for control and execution. Hosted releases
[start a temporary editor backend](release.md#editor-availability) before
replacing the single control pod. A direct Helm upgrade skips that handoff.
Published workflows use separate execution workers. Budget for one fewer
serving worker, one temporary backend and the schema migration Job.
Proxy and web Deployments keep old pods ready during the rollout. See
[scaling and drains](runtime-autoscaling.md) and [capacity](resource-sizing.md).

## Chart checks

Run `yarn studio-server:verify:kubernetes` for local rendering and Linux lock
checks. For just the compact HA chart, run
`yarn node --test deploy/studio-server/scripts/ha-chart.test.mjs`. This checks
the native HPAs, API role settings and maintenance workloads. Upgrade cases
use Helm server dry-run with an isolated loopback API so that `lookup` sees
an existing volume claim. The claim must retain its name, size and storage
class even when a standalone upgrade leaves it unmounted.

## Local rehearsal

Use a dedicated local context. The launcher can otherwise use the current
`kubectl` context. It builds the four images, installs the chart and forwards
the proxy for browser checks. External PostgreSQL and S3 require the
`RIVET_K8S_DATABASE_*` and `RIVET_K8S_STORAGE_*` settings. To use a disposable
local pair instead, follow the example below.

### Local PostgreSQL and MinIO

No paid providers are required for a local managed-storage rehearsal. Opt in with
`RIVET_K8S_LOCAL_MANAGED_SERVICES=true`. The launcher provisions PostgreSQL 16 and
the same digest-pinned MinIO image used by the managed integration fixtures, with
ClusterIP Services and separate persistent claims in an owned namespace. Rivet
still uses `workflowStorage.backend=managed`, `runtimeLibraries.backend=managed`
and PostgreSQL App Settings: there is no mock backend or alternate importer.

From the repository root in PowerShell:

```powershell
Copy-Item deploy/studio-server/.env.kubernetes-local.example .env.kubernetes-local
# Edit this file; choose your local-only passwords/key before the first startup.
$env:RIVET_ENV_FILE = '.env.kubernetes-local'
yarn studio-server:setup:k8s-tools
yarn studio-server:dev:kubernetes-test
```

The example explicitly selects a separate Minikube profile/context and namespace
`rivet-restore-local`, and forwards Rivet to `http://127.0.0.1:8090`. Minikube starts
automatically if needed (4 CPUs/8192 MiB for this profile); Docker and Minikube must
already be installed. Startup preserves the current kubectl context. Docker Desktop
Kubernetes is also supported by setting context/provider to `docker-desktop`; enable
that cluster and allocate sufficient resources first. A default dynamic StorageClass
is required, or set `RIVET_K8S_LOCAL_STORAGE_CLASS`. Fresh standalone deployments
use temporary export storage. Upgrades retain any earlier maintenance claim
without mounting it. The historical local namespace is unchanged so the launcher
continues to find existing PostgreSQL and MinIO volumes.

Keep the same environment file for `yarn studio-server:dev:kubernetes-test:ps`,
`:logs` and `:down`. Check the namespace and persistent volumes before
recreating a local installation. Use only disposable data for [migration tests](vm-to-managed-migration.md).

## Hosted Evaluations

Evaluation storage uses the managed database. Preserve the separation of
control tasks from public runs and budget for evaluation load, recording writes
and SQL pools together. See [Evaluations](../EVALUATIONS.md).

## External gateway contract

With the embedded proxy, use its routing and session policy. When replacing it,
keep the external gateway in sync with the [routing contract](access-and-routing.md)
and the proxy configuration for the selected installation.
On the hosted service, check `/readyz` and separately check
`/__rivet_auth/prompt` to confirm that control is serving. A successful worker
probe alone cannot establish that the editor is reachable.

The cluster-owned gateway must route `/` to the `web` Service;
`/readyz` to execution for the singleton-control profile;
`/api/*`, `/workflows-latest/*`, `/apps-latest/*`, `/ws/latest-debugger`,
and `/__rivet_auth*` (rewritten to `/ui-auth*`) to the singleton `api` Service; `/workflows/*`
and `/apps/*` (including action WebSockets) to the `execution` Service;
and `/ws/executor*` to the `executor` Service. The existing
`/ws/executor/internal` path needs the same rewrite to the executor's
`/internal` path as the embedded proxy. Preserve the request path for other
routes, forward the public Host/protocol, support WebSocket upgrades and
long-lived SSE streams, and configure body-size/timeouts for graph runs and
web-app actions. Routes under `/internal` and `/metrics` must never be exposed
through the public gateway.
The route prefixes above are defaults: App Settings can change the workflow
and web-app bases. Unlike the embedded proxy, an external gateway does not
automatically poll those settings. Keep route bases fixed in production or
coordinate every change with DevOps before applying it.

The embedded proxy enforces browser authentication.
The replacement must implement its UI session gate and strip client-supplied
`X-Rivet-Proxy-Auth`, `X-Rivet-Client-IP`, `X-Rivet-Token-Free-Host`, and
correlation/forwarded identity headers before setting trusted values. API
browser routes expect `X-Rivet-Proxy-Auth` derived from `RIVET_KEY` as
`sha256(RIVET_KEY + ":proxy-auth")`; this credential must be injected only by
the trusted gateway, never exposed to browsers or logs. Set the trusted client
address from the verified ingress chain. Direct access to the API, execution,
and executor Services must be restricted by cluster network policy so a pod
cannot forge the gateway identity. The chart cannot validate a separately
managed gateway: verify these behaviors end-to-end in staging before exposing
the host. Until then, the external-mode services are not a complete public
deployment.

## Hosted release access

Both jobs use the [main deploy workflow](../../.github/workflows/deploy-studio-server.yml).
Keep production Secrets in place during upgrades. When rotating deployment
identities, confirm the provider and account in each job and verify both
environments before retiring the old access.

1. Both GitHub environments use Workload Identity Federation in `wartime-storyteller`.
   Set the environment variable `RIVET_GOOGLE_WORKLOAD_IDENTITY_PROVIDER` to
   `projects/530337102725/locations/global/workloadIdentityPools/rivet-release/providers/github-main`.
   The provider accepts GitHub's issuer, repository ID `1182394363`, owner ID
   `5064630`, ref `refs/heads/main` and workflow ref
   `valerypopoff/rivet2.0/.github/workflows/deploy-studio-server.yml@refs/heads/main`.
   Map `google.subject` to `assertion.sub`. Restrict the provider to the two
   `repo:valerypopoff/rivet2.0:environment:<environment>` subjects. Grant each
   subject `roles/iam.workloadIdentityUser` only on its own service account.
   Set `RIVET_GOOGLE_SERVICE_ACCOUNT` separately in each environment.
   - `rivet-managed-staging` uses `rivet-staging-coordinator@wartime-storyteller.iam.gserviceaccount.com`.
   - `rivet-production` uses `rivet-release-deployer@wartime-storyteller.iam.gserviceaccount.com`.
2. In `wartime-storyteller`, cluster `rivet-staging` in `europe-central2`, keep
   the administrator-owned [staging access](../../deploy/studio-server/installations/staging-access.yaml).
   The coordinator uses `roles/container.clusterViewer` for cluster discovery.
   The `rivet-staging-isolation-scope` and `rivet-staging-isolation-storage`
   policies must match its email. `rivet-staging-isolation-bindings` permits
   the named `rivet-release-ci` binding to the same Role in `rivet-staging-app`.
3. On `rivet-cluster`, the coordinator reads the predecessor through
   `rivet-qualification-helm-observer` in `rivet`. This grants `get` and `list`
   on **all Secrets in that namespace** because Helm stores its revisions in
   Secrets. Keep it read-only. The production job rechecks the predecessor before backup.
   The production account `rivet-release-deployer@wartime-storyteller.iam.gserviceaccount.com`
   has the `rivetProductionBackup` role for
   [Cloud SQL backup creation and listing](https://docs.cloud.google.com/sql/docs/postgres/iam-permissions)
   (`cloudsql.backupRuns.create`, `cloudsql.backupRuns.list`) with an
   [instance condition](https://docs.cloud.google.com/sql/docs/postgres/iam-conditions)
   restricted to `projects/wartime-storyteller/instances/rivet-and-support-db`
   and its backup resources. Exclude restore and delete. Retain its existing
   instance lookup for waiting on the operation.
4. Both GitHub environments authenticate through the main workflow. The
   production environment requires `valerypopoff`. The active main rulesets
   require a PR and the GitHub Actions `build` check, with empty bypass lists.
