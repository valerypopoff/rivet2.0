# Kubernetes

PostgreSQL and S3-compatible storage are the supported server stores. Kubernetes
is optional; single-machine commands use Docker Compose without starting a cluster.
[Supported Server Stack](./server-stack.md) covers single-machine containers.
Use the [release guide](release.md) for hosted deployments. The old qualification
gates, recovery tools and `studio-server:kubernetes:release` command are retired.
References to them below describe the previous installation and are historical.

The active [release workflow](release.md) uses committed installation values and
a private per-run kubeconfig. The chart uses native RollingUpdate and one
execution HPA. Both HA tiers remain StatefulSets and
execution replaces one worker at a time, without a Deployment surge. Proxy/web
Deployments keep `maxUnavailable: 0` and `maxSurge: 1`. The single control backend
may briefly pause editor/dashboard/control API access. Its separate
`lifecycle.backend` values use a 5-second preStop and 150-second grace, while
execution and proxy retain their longer drain windows. Remove old rollout
guards and controller overrides before using this chart. Only the installed
predecessor runs from its archived chart when disposable staging is rebuilt.

The [native execution HPA](runtime-autoscaling.md) scales both ways. The chart
preserves the live execution and proxy replica counts on upgrade. Allow enough
memory and distinct nodes for all requested workers. With placement or capacity
constraints the StatefulSet waits for a replacement to become ready before it
continues. The release deadline allows for seven serial replacements at 270
seconds of grace each plus startup. Resetting staging has a separate 15-minute
deadline because draining the proxy alone can take more than five minutes.

## Historical installation notes

The following transition procedures describe the previous release tooling.
Use the [current release guide](release.md) for the hosted installation.

The opt-in [runtime-HA/singleton developer profile](runtime-ha-singleton-control-plan.md)
keeps six proxies and two published execution pods, with one web and one combined
editor/maintenance backend (ten steady-state pods). Existing replicated-control
defaults are unchanged. Use a qualified same-image bridge and the journaled
`--ha-control-plane-transition`, not a raw replica-count edit. The release command
requires separate `evidence.runtimeControl` before either transition direction or
singleton deployment. A developer-only pause is expected; destructive restores
remain separately disruptive. Retired per-pod runtime-library cache claims are
retained for recovery; they are not silently deleted or counted as storage savings.
Runtime autoscaling remains opt-in, must retain at least two execution replicas,
and may not set its maximum below the initial count. OnDelete execution HPA
scale-down stays disabled. The separate opt-in
[drain-aware controller](runtime-autoscaling.md) enables automatic capacity
removal through owned retirement rather than killing accepted runs; it requires
its own qualification before production enablement.

For the lower-redundancy edge, compose `gke-compact-edge.yaml` after
`gke-ha.yaml` and `gke-runtime-ha.yaml`. Its default is now **one proxy** with
`availability.gkeGatewayProfile: compact` and `topologySpread.minDomains: 1`.
The launcher also defaults to one proxy when no explicit count is provided.
There are five application Pods, or six including the execution autoscaler.
`gke-runtime-autoscaling.yaml` permits proxy growth from one to four; execution
retains its two-owner minimum and two-zone placement. Regional HA remains six
proxies across three zones. One proxy provides no redundancy against a Pod/node
failure; the zero-unavailable rolling-update policy covers planned replacement.

Proxy updates keep `maxUnavailable: 0`, `maxSurge: 1`, NEG endpoint health,
readiness stabilization and draining. A one-proxy PDB uses `minAvailable: 1`
to block voluntary eviction of the sole endpoint; node maintenance needs spare
capacity before that eviction can proceed. Existing two-proxy compact values
remain supported with minimum two and `minDomains: 2`.

Use focused request-continuity qualification for ordinary one-proxy releases.
Staging defaults to the observed installation's proxy replica/HPA/spread settings.
A protected `production.proxyMinimum` of one or two can select the reviewed
target profile before production changes; the staging projection changes all
three edge settings together. The recorded production baseline and settings
digest still describe the actual live installation. Readiness and evidence use
the target minimum and allow healthy autoscaler growth. Full frontend-eviction stress remains a separate multi-proxy test and is
rejected locally for a one-proxy installation, before provider setup. Zero Ready
or healthy current proxy endpoints still fail qualification.

These are source defaults, not a live resize. Explicit installed Helm values
continue to override chart defaults. Applying the reduction requires reviewed
values setting `replicaCount.proxy: 1`, `autoscaling.proxy.minReplicas: 1` and
`availability.topologySpread.minDomains: 1`, together, while keeping the existing
HPA ceiling, CPU target, shutdown profile and workload reservations. Publish the
updated chart/tooling before the next approved rollout; do not combine an edge
resize with `--ha-control-plane-transition`. That separate ownership-transfer
procedure still requires at least two compact proxies; restore spare edge
capacity before requesting it.
The deployment-command ownership-transfer fixture therefore explicitly selects
two proxies, HPA minimum two and two-zone placement; ordinary compact defaults
must not silently change that separate recovery test.

The locally prepared installation bundle now encodes those three one-proxy
settings together. Its verifier compares decoded values against the successful
installation, permits only those three changes, and renders the actual private
values with the current chart. It checks the one-proxy HPA/PDB, zero-unavailable
surge, unchanged reservations/shutdown settings and two-zone execution placement.
Regeneration preserves this alignment. This prepares a candidate; it does not
publish the installation object, change protected CI configuration or resize
live Pods. The matching local staging configuration now carries the new values
hash and `production.proxyMinimum: 1`. Pair those fields with the production
configuration and the new immutable installation object when publishing. Hosted
production setup verifies the decoded values hash and all three edge settings
before materializing adapters; a stale or mixed configuration cannot deploy.
Both HA control modes require at least two initial execution owners; enabled
execution autoscaling must retain that minimum and have a maximum covering both
its minimum and initial capacity. Enabled GKE frontend HPAs must also have maxima
covering their minimum and initial counts. Invalid ranges fail Helm preflight,
not partway through applying Kubernetes resources. The explicit temporary
maintenance-validation mode retains its ability to stop public workloads.
The isolated frontend eviction proof bounds its final minimum-sample collection
by `deploymentTimeoutSeconds`, just like its availability waits. Timing out exports
settled observations but cannot produce a passing receipt or replay evictions.

Once separately qualified and approved, the topology-only command is:

```bash
yarn studio-server:kubernetes:release -- --context <context> --namespace <namespace> --release <release> --manifest <installed-promoted-manifest.json> --values <qualified-singleton-control-values.yaml> --ha-control-plane-transition --confirm <release>
```

The installation values must compose the GKE HA and runtime-HA overlays and retain
the reviewed storage, Secret references and resource budgets. These overlays are
composition references: pass one complete reviewed environment values file to
`--values`, not repeated CLI `--values` options. First install that
same manifest as a replicated-control bridge through the ordinary release command;
do not add the transition flag to its version upgrade. For a reverse transfer,
use the **currently installed** manifest and qualified replicated-control values,
again with `--ha-control-plane-transition`. After a later ten-pod version upgrade,
the original older bridge manifest is not a valid topology-only rollback target.
An image rollback is a separate certified, schema-compatible operation. Neither
command is deployment approval, and neither may be replaced by raw Helm scaling.

The topology preflight requires read access to cluster-scoped
`volumeattachments`, in addition to the exact restore PV/PVC. It checks that
access before changing proxy health or withdrawing developers; it does not grant
RBAC automatically. Every developer pod must match its recorded StatefulSet UID,
ordinal name and role, both at preflight and at subsequent retirement reads.
Matching release labels alone do not authorize retiring a replacement or foreign
owner. If these checks fail, reconcile operator permissions or inventory first;
do not bypass the storage-release or ownership gates.

After a lost Helm acknowledgement, resume with the exact `--resume-ha` token.
Recovery inspects the desired templates without rerunning Helm or retirement.
During reverse-transfer verification, control-owned proxy health is the expected
final configuration, not evidence that the earlier runtime-edge gate was skipped.
Owner-phase recovery still requires execution-owned health. The surviving backend
StatefulSet must retain its recorded UID even after templates have been applied;
a same-name recreated controller is not accepted as the recorded owner.

For a complete external PostgreSQL/S3 values example and first-install Secret
commands, see [External storage deployment handoff](./external-storage-deployment.md).

### Configuration ownership

`helm/values.yaml` and the shared `helm/overlays/prod.yaml` and `test.yaml`
describe application behavior, not a particular installation. They must not
name a provider endpoint, bucket, database host/user, deployment Secret, Vault
role/path, public hostname, or ingress controller. Production retains release
verification, TLS policy, admission, lifecycle and provisional capacity settings;
these are adjustable policies, not claims about the operator's provider capacity.

The release command merges chart defaults, production policy, the operator's
`--values` (or values generated from `--env-file`), then immutable release values.
Supply actual PostgreSQL wiring, bucket, region and credential references in that
operator-owned configuration. Helm refuses missing required storage/auth inputs
during lint/template, before the command creates Secrets or changes workloads.
An empty object-storage endpoint is supported for AWS regional discovery, but a
region must be explicitly supplied; GCS/other compatible services supply their
own endpoint. Vault is disabled unless the operator opts in and supplies its role,
secret path and dotenv template. Explicit existing integrations remain supported.

Copy the commented example under `deploy/studio-server/examples/` into an ignored
environment file; do not customize the tracked production/test policy per cluster.
Reuse existing Secret names, encryption keys and storage locations on upgrade.
Previously inherited example identities must be made explicit before upgrading;
missing configuration must not silently select a different destination. This
cleanup does not move existing data or change a running installation by itself.

Offline verification uses explicit dummy settings in
`scripts/fixtures/kubernetes-environment.values.yaml`, outside the chart and never
selected by a deployment launcher. `studio-server:verify:kubernetes` covers both
missing-input failures and rendering with Secret-backed, Vault, AWS, GCS and
custom endpoint inputs. Local MinIO/release-gate overlays are deliberate disposable
fixtures, not universal cloud defaults, and retain their explicit local settings.

Backend HA is opt-in and requires immutable release evidence described in the
[browser-aware HA contract](archive/ha-rolling-upgrades.md#production-browser-version-continuity).
HA web pods use the configured object-storage Secret references to retain
compressed immutable frontend files across pod replacement. No database or UI
key is projected into web pods. Keep `web-assets/` outside object-expiration
rules; no application restore or retention job deletes that release history.
Browser-continuous upgrades require v3 evidence; legacy v1/v2 HA first needs an
explicit maintenance conversion. Brief restore/bundle-preparation interruption
while their singleton owner is replaced is expected.

The broader availability guarantees are described in the
[HA rolling-upgrade contract and acceptance gates](archive/ha-rolling-upgrades.md).
Regional GKE Gateway installations have an opt-in
`helm/overlays/gke-ha.yaml` frontend policy: six proxy replicas, hard three-zone
spread, `nodeTaintsPolicy: Honor` and required hostname separation. The optional
`availability.topologySpread.nodeTaintsPolicy` accepts empty (omitted), `Honor`
or `Ignore`; the GKE guard requires `Honor`, while generic profiles retain the
omitted default. Honor needs Kubernetes 1.26+ with the topology node-inclusion
feature enabled (GA in 1.33). Its higher placement/capacity requirement
is deliberate; see the [GKE policy and qualification boundary](archive/ha-rolling-upgrades.md#gke-frontend-availability-policy-qualified-global-edge-pair).
The exact promoted `1a00f3293` to `35c317ddb` image pair passed isolated GKE,
PostgreSQL and GCS qualification through a global GKE Gateway, including real
serving-node consolidation. That does not qualify the existing regional
production Gateway's withdrawal behavior; see the [read-only production
handoff boundary](archive/gcp-ha-staging.md#production-handoff-boundary-found-by-read-only-inspection).
The subsequent regional primary/browser upgrade passed, but recovery exposed an
18-second shared-DNS outage after GKE evicted both DNS replicas. This is a real
availability gap, separate from the later operator management-stream timeout;
regional zero-downtime qualification remains blocked. See the
[regional closure and DNS evidence](archive/gcp-ha-staging.md#regional-closure-and-dns-failure-analysis-2026-10-19).
The proxy mitigation is now implemented locally: shared upstream zones retain
known peers during transient DNS refresh failure instead of resolving on the
request path. The controlled-DNS Docker regression checks all three shipped
templates, published execution routing, health, reload and headless browser
continuity. It does not change GKE DNS or certify new images in the regional
Gateway; [scope and checks](./development.md#proxy-dns-recovery-and-health).
No live production change or new paid rehearsal follows automatically.
That is not permission to change a live installation or a substitute for its
first maintenance conversion. For this profile, review capacity and use an
explicit suitable `--timeout 40m`: its frontend phase took about 24 minutes,
and the full primary upgrade took about 57. Deadlines apply per phase; accepted
long/paused work can extend overall duration without being killed.
The release command still accepts one installation `--values` file. Incorporate
the profile fields into that reviewed file before using the command; do not pass
repeated `--values` flags or bypass the release owner with raw Helm.
The default remains a singleton. First conversion uses an explicitly owned
maintenance cutover; subsequent HA upgrades require the exact installed
predecessor image/source certificate. Never replace OnDelete owners with a raw
Helm upgrade or manual scale-down. Local runtime proof is not a provider-gateway
certificate, nor authorization to change an existing GCP installation.
The opt-in executor owner path `/ws/executor/owner/*` must route to the API, not
directly to the executor. The embedded proxy preserves its signed path and existing
UI/proxy authentication gate. External gateways must implement that route before
future HA activation; current non-HA `/ws/executor/internal` routing is unchanged.

Development frontend watching is confined to the Docker dev launcher, which
explicitly selects the web Dockerfile's `development` target. The Kubernetes
release command and image CI use the default final target: static assets on
port 3000, no source mounts, compiler processes or development environment flags.
Keep the default image target and chart ports unchanged when extending dev tooling.
Verify this boundary with `studio-server:verify:kubernetes` and a default-target
web-image build/smoke, not a production-cluster restart. The release helper still
requires a clean tracked checkout matching the promoted source/chart/schema
identity; local dev changes must be committed and promoted before deployment.

Open managed-mode risks and recommended remediation work are tracked in
[`kubernetes-managed-mode.md`](./audits/kubernetes-managed-mode.md).

The production chart defaults to `gateway.mode: external`: it deploys HTTP
ClusterIP Services, but no Rivet proxy Deployment/Service/HPA/PDB or Ingress.
The cluster owner supplies the hostname, TLS, ingress/gateway, authentication
gate, and path routing. `gateway.mode: embedded` retains the older in-chart
proxy for existing installations and disposable local/release-gate tests. Do
not switch an existing release to `external` until its replacement gateway is
ready: Helm will remove the embedded proxy and Ingress during the upgrade.

The default (non-HA) cluster profile uses separate workloads:

- `web`: fixed at `1` in the current endpoint-heavy recommended shape
- `backend`: singleton with one application container supervising the control API and hosted editor executor as separate Node processes
- `execution`: scalable

The `single-machine` profile uses one Rivet application StatefulSet pod, with
the same role containers and service contracts. PostgreSQL/MinIO remain separate
private dependency pods and schema migration remains a Job. Role containers
have distinct ports, file-cache subpaths and worker identities. Internal services
publish not-ready addresses for bootstrap/restore; the gateway waits for aggregate
pod readiness. See [Supported Server Stack](./server-stack.md) for the two launch
commands, prerequisites, production `.env` settings and single-pod tradeoffs.

The normal schema-migration Job initializes the small restore-control schema and
binds it to the Helm namespace/release before serving starts. Existing complete
control tables are validated without repeating DDL in serving processes. Restore
requires bootstrap storage to match the authoritative settings; a drifted or
shared catalog must not be adopted by the restore UI.
During a long restore, peers wait in fenced standby without stores/writer leases.
Their maintenance probes keep them alive but do not certify execution readiness;
completion waits for actual restored-consumer warmup responses. Ordinary traffic
remains unavailable until the verified generation is restarted normally.
The editor participant releases its writer lease only after draining, then stays
fenced through `restarting`/`completed`. It does not signal itself to exit: the API
requests the co-located supervisor restart. Otherwise an executor exit can race
the restart acknowledgement and be mistaken for an unexpected child crash.

### External gateway contract

The cluster-owned gateway must route `/` to the `web` Service;
`/readyz` to the singleton `api` Service;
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

Crucially, the embedded proxy is also a security boundary, not just a router.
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

## Migration verification before release

### Incompatible-reader maintenance cutover

Schema-15 running Evaluation headers require new readers. The release helper
refuses an ordinary rolling upgrade from older or unidentified readers. After
draining accepted runs, pausing GitOps/operators that can recreate workloads, and
confirming this release owns **all consumers of the destination database**, use
the normal immutable-manifest release command with `--maintenance-cutover`.
This is an explicit downtime operation, not a zero-downtime upgrade.

The helper stores a release/namespace/candidate-bound ConfigMap journal with a
compare-and-swap resource version and expiring runner lease. It disables release
HPAs, stops proxy/web admission before other workloads, and waits for all old
release pods to disappear. It never force-deletes a stalled pod.
Already terminal migration-hook pods are ignored here so failed-hook recovery can
reach Helm's next hook cleanup; active hooks and every old reader pod still block.
Normal Kubernetes termination grace still applies, so drain accepted runs before starting. External
gateways/controllers and consumers in other releases/namespaces are the operator's
responsibility; the journal does not create a global PostgreSQL reader lease.

The candidate starts with `workflowSchema.maintenanceValidation=true`, traffic
and Evaluation replicas zero, and autoscaling off. Its APIs return
`503 release_maintenance` for application requests and deny socket upgrades;
health/metrics stay available. Scheduling, hosted Evaluation claims,
runtime-library jobs and managed background maintenance remain disabled.
Validation checks both readiness and closed application admission before the
helper applies the normal release values to resume. Chart-owned admission and
migration identity survive stale Vault dotenv values.
For an already-HA installation, validation preserves the HA controller names,
kinds and storage identities. It does not switch to legacy Deployments and back.
Every validation API is checked. Fenced validation owners are then stopped before
restoring the normal OnDelete environment; they accept no work and alone skip the
preStop propagation sleep. Ordinary serving pods retain the full drain timings.
The command waits for actual final release settlement before completing its
ownership journal, not merely Helm success. See the exact
[maintenance-plan, backup and settlement contracts](archive/deployment-operations.md).
Only the co-located executor's exact GET bootstrap-configuration route passes
the application barrier; its existing loopback and dual-token checks still
apply. Client authorization and graph execution stay denied. Blocking bootstrap
would prevent the combined backend from becoming ready for validation.

The migration Job has a namespace-scoped, list-only ServiceAccount/Role for Pods,
Deployments, StatefulSets and HPAs. It refuses unknown/older reader pods, old
controllers with desired replicas, or HPAs that can recreate old readers. Serving
templates carry a reserved reader-version annotation. Direct Helm/CLI migrations
cannot skip this check. Standalone PostgreSQL upgrades of older or unversioned
existing catalogs require stopped readers/writers and the operator command's
`RIVET_MANAGED_SCHEMA_OFFLINE=1`; fresh empty bootstrap needs no acknowledgement.

Failure never automatically rolls back or resumes. Preserve diagnostics and the
journal. Stop the previous runner, repair forward, and rerun the **same immutable
manifest** with `--resume-cutover <token printed by the failed command>`. Recovery
requires an expired ownership lease and the exact token; it re-quiesces and
repeats validation even after a lost Helm acknowledgement. Do not delete the
journal, widen schema compatibility, or use `helm rollback` to bypass recovery.
If lease ownership or cleanup cannot be confirmed, the command reports admission
as unconfirmed rather than claiming it is paused. Stop competing runners and
inspect actual workloads/gateway state before recovery; a command already in
flight may have committed despite a lost acknowledgement.
All release paths validate journal format and release/namespace identity, even
when it says `complete`. A completed journal permits another rollout only after
its runner releases the lease (or the lease expires). Failure cleanup stops and
settles outstanding renewal requests before reading ownership; an expired or
unconfirmed lease fences subsequent controller mutations. It does not undo a
Kubernetes/Helm request already in flight.
Expiration also fences renewal and phase advancement after a long operation;
the same runner cannot silently reacquire its expired lease. Only a new explicit
exact-token recovery can claim that lease after the previous runner is stopped.
A live disposable-cluster
rehearsal is required before production promotion; render/unit checks alone do
not prove API authorization, pod draining or external-controller ownership.

The Studio Server deployment-contract job runs
`yarn node deploy/studio-server/scripts/verify-managed-workflow-schema.mjs`
against a disposable PostgreSQL 16.8 container before the Kubernetes checks.
Run `yarn studio-server:build` first locally: the check imports the compiled API
migration implementation used by the migration image, not a mock database.
It verifies a fresh migration, verify-only startup, idempotent migration, and
rejection of a same-named recordings index with an incorrect predicate.
Helm contract tests derive the expected migration version and production release
fixture from `CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION`. Rendering still compares
the independent chart configuration with that runtime version; schema bumps must
update the chart, but must not require copying another numeric test constant.
Docker is required; the fixture accepts no external database URL, publishes
only on loopback at an allocated port, and removes its container and volume.

Keep database catalog expectations independent from fixtures. A missing `]`
in the failed/suspicious-recordings index expectation previously passed mocked
tests because they reused that expectation as database output. Real PostgreSQL
correctly returned the complete expression, causing the Helm migration hook to
fail with `BackoffLimitExceeded`. Correcting that validation expectation does
not change migration SQL, checksums, or the schema version. Do not loosen index
validation or edit previously applied migration SQL to fix catalog formatting.

If a Helm migration hook fails, inspect the migration pod log under the release
gate's uploaded `failure/` artifacts; `BackoffLimitExceeded` is only the Job
summary, not its root cause.

## Topology ownership

That split is intentional. The control-plane `backend` owns:

- `/api/*`
- `/ui-auth`
- `${RIVET_LATEST_WORKFLOWS_BASE_PATH:-/workflows-latest}`
- `${RIVET_LATEST_APPS_BASE_PATH:-/apps-latest}`
- `/internal/workflows-latest/:endpointName`
- `/ws/latest-debugger`

The `execution` Deployment owns:

- `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH:-/workflows}`
- `${RIVET_PUBLISHED_APPS_BASE_PATH:-/apps}`
- `/internal/workflows/:endpointName`

An internal-only workflow remains on the private `/internal/workflows/:publishedEndpointName` and `/internal/workflows-latest/:draftEndpointName` routes; both corresponding public routes return 404. The latest-draft route lives on the control-plane `api` Service, while the published route lives on the execution Service. Helm injects each Service's in-cluster DNS URL into the control-plane API workload, so Project Settings shows the correct internal address for each route even with custom Service ports and cluster DNS domains. API startup preserves those chart-owned URLs across Vault dotenv loading. The cluster-owned public gateway must return 404 for `/internal` and `/internal/*`; the embedded proxy does this in compatibility mode. ClusterIP alone does not restrict other Pods in the cluster, so use a namespace/network-policy boundary if untrusted workloads share the cluster. Managed migration 12 defaults existing published workflows to public, so upgrading does not withdraw their external endpoints.

Wait for the Helm upgrade to complete before switching an endpoint to internal-only. During a rolling execution Deployment update, an old image may still serve public traffic and does not know about the new access setting. Once all execution Pods run the new image, every public request reads the current access policy from PostgreSQL before admission; already-admitted requests may still finish. Do not rely on the switch as a rollout-time security barrier.

Do not manually scale a default singleton backend. The opt-in HA composition
adds signed owner routing and bounded debugger relays while keeping each accepted
execution process-local. Enable it only through the guarded release command and
its certified [HA contract](archive/ha-rolling-upgrades.md), not a raw Helm upgrade.

Publication commands use the project identity and publication version from the
single Project Settings read; commands that publish or restore executable draft
content also use its draft revision. The old duplicate endpoint
`settings.expectedRevisionId` is accepted only as a matching HTTP compatibility
field; the backend uses the draft precondition alone. Managed schema
migration 13 adds the project-scoped `publication_version` counter and must run
before the new API starts accepting publication writes. All comparisons happen
under the PostgreSQL workflow row lock, before changing publication state. A
competing save or publication that wins the lock causes 409 without changing the
live version. No sticky session or Pod-local publication cache is involved.
Old browser tabs or API clients that omit preconditions receive 400 and must
reload/update; do not weaken validation during rollout. The candidate,
managed-release, and capacity smoke callers supply reviewed preconditions
without the duplicate endpoint revision field. The managed release gate changes
the draft precondition itself to test a genuine stale-command 409, then checks
unchanged history and concurrent publication updates against PostgreSQL through the deployed
proxy/API before exercising workflow execution.

Without HA, the chart enforces `backend=1`. Backend autoscaling remains disabled
in both compositions. The singleton's `OrderedReady` plus single-ordinal
`RollingUpdate` terminates ordinal `0` before replacement, accepting a short
control-plane interruption. Certified HA instead uses `Parallel`/`OnDelete`,
explicit retirement and a ready surge. Its release helper preserves observed
capacity with API-server resource-version guards, including the final autoscaler
restoration; concurrent scaling blocks a stale Helm write rather than deleting
an unretired owner. Do not set the helper-owned `ha.rolloutResourceVersions` map
in environment values.
An ordinary HA upgrade also preserves existing Service routes and Vault/auth
identity. Changing ports/selectors or credential injection requires maintenance;
an image compatibility certificate cannot make those old/new contracts agree.
The controller journals StatefulSet UIDs, uses resource-version guarded scaling,
and rechecks all completed owners before recording a successful rollout.

The supported chart currently requires managed workflow and runtime-library storage, so canonical workflow bytes are transactional in PostgreSQL/object storage and do not use the filesystem save journal. Filesystem deployments still use the same API image and startup recovery code in local Docker and single-host installations. A downstream Kubernetes shape that re-enables filesystem workflow storage must keep the backend singleton, mount project files, dataset sidecars, and `.rivet-transactions` from one PVC at the same workflow-root mount, and retain serial pod replacement. Prefer `ReadWriteOncePod` when the CSI driver supports it. `ReadWriteOnce` alone may allow multiple pods on one node and is not a single-writer guarantee. Scaling a filesystem-backed control plane above one replica is unsupported; high availability requires shared locking or the managed transactional backend.

Workflow storage initializes before the API listens. Its filesystem capability probe and journal recovery therefore gate readiness. An ambiguous recovery leaves the pod unready and logs a transaction ID plus safe project-relative path; do not delete that transaction evidence until the underlying storage state has been inspected. The configured termination grace period normally lets active filesystem operations drain, but crash correctness comes from recovery rather than graceful shutdown.

## Scaling model

Scaling in this chart is per Deployment or StatefulSet, not in fixed pod pairs.

- a new `execution` pod is only another execution-plane API pod
- in embedded compatibility mode, a new `proxy` pod is only another nginx proxy pod
- a new `web` pod is only another dashboard shell pod
- the default `backend` StatefulSet stays at one pod; certified HA explicitly supports 2-8 backends with owner routing and controlled retirement

That means rising endpoint demand should usually add `execution` pods first. In external mode, gateway capacity is owned and scaled by DevOps, outside this chart.

Recommended operator mental model:

- scale `execution` for workflow endpoint throughput
- keep the external gateway redundant so ingress and websocket termination do not become a single bottleneck
- keep `web=1` when the dashboard is only used by one operator and temporary UI hiccups are acceptable
- keep `backend=1` unless deliberately enabling the certified HA composition

Typical endpoint-heavy production shape:

- external gateway: sized independently by DevOps
- `execution`: `2` to `10`
- `web`: `1`
- `backend`: `1`

Do not treat that as a forced ratio. The application and cluster-owned gateway scale independently.

## Hosted Evaluations

Managed hosted Evaluations are an opt-in durable scheduler running on the editor
backend. They share that backend container's CPU/memory budget with interactive
editor runs, not the published `execution` tier. Enabling them creates no extra
pod, container, Service, or PostgreSQL pool. Start conservatively because a large
evaluation batch can slow interactive work:

```yaml
hostedEvaluations:
  enabled: false # set true only for an approved managed deployment
  workerConcurrency: 1 # concurrent trial jobs per editor backend; 1..8
  leaseMs: 60000 # 15,000..600,000
  pollMs: 1000 # 250..30,000
  maxJobsPerRun: 2000 # 1..100,000
  maxOutstandingJobs: 10000 # maxJobsPerRun..1,000,000
```

The `control` API both accepts submissions and claims durable trial jobs. Its
existing `GraphProcessor` adapter runs trials inside the same backend container
that supervises the interactive editor executor; this shares resources, not
interactive debugger sessions or mutable graph state. There is no second queue,
executor transport or scheduler. Browser/desktop and ordinary remote evaluation
execution are unchanged. The `execution` API never claims trial jobs.

Workers start only after storage and runtime-library synchronization are ready.
Storage initialization/health reads alone cannot start graphs. Release-validation,
restore standby and the API-only HA maintenance owner do not claim trials.
Shutdown/retirement uses the existing coordinator drain before closing its pool;
accepted worker loss still becomes interruption evidence, never an automatic
replay. Metrics are scraped through the backend API ServiceMonitor.

`workerConcurrency` limits concurrent evaluation jobs per backend; it is not a
global limit on interactive runs, nor a promise that the editor stays fast under
batch load. Size `resources.backend` for both workloads and retain the global
submission quotas. Increasing `replicaCount.execution` adds no Evaluation capacity.

The old `evaluation` profile, `replicaCount.evaluation`, `resources.evaluation` and
`hostedEvaluations.scheduling` remain only for verified predecessor-image rollback.
Normal charts do not render that worker or require its scheduling/resource budget.
Docker upgrades recognize only a labelled, installation/storage-bound predecessor
evaluation container, stop it gracefully and remove that exact container without
removing volumes. Other unknown services remain a hard ownership failure.

Submission creates the immutable project snapshot, normal `.rivet-data` sidecar snapshot, visible run projection, content-addressed dataset snapshot, scheduler parent, and deterministic trial rows in one PostgreSQL transaction. Before any row is written, the coordinator rejects a suite that exceeds `maxJobsPerRun`. Inside the same transaction it takes a transaction-scoped PostgreSQL advisory lock, counts queued, claimed, and accepted jobs through a partial outstanding-job index, and rejects a submission that would exceed `maxOutstandingJobs`. This is an installation-wide decision, not a best-effort process-local check, and it does not scan terminal job history as retained Evaluation runs grow. Capacity rejection returns `429 evaluation_batch_capacity_exceeded` with `Retry-After: 5`; it creates no partial run and the hosted editor does not silently fall back to browser execution. Retrying interrupted trials takes the same advisory lock and reserves the same outstanding-job budget before it requeues anything, so recovery work cannot bypass the batch ceiling. A caller-supplied run ID is accepted only by the transaction-owned run-projection insert, so a concurrent duplicate produces a conflict and rolls back every related write.

The immutable dataset snapshot, visible run projection, scheduler parent, and all deterministic jobs are committed together before any worker can claim work. A job has a stable run/case/trial identity and fencing token. It is **claimed** first and becomes **accepted** immediately before graph execution. An expired pre-accept claim, or a claim observed while its worker is already shutting down, is automatically returned to the queue because no graph can have started. An accepted worker loss is shown as an interrupted trial and is never silently repeated; only a durable cancel request produces cancellation evidence. The process-local cancellation index is scoped by both project and run, matching the database isolation boundary even when a caller reuses a run ID in another project. During pod shutdown, active trials receive an abort signal and the coordinator waits only a bounded fraction of the lease before yielding to API resource disposal; a graph runner that ignores cancellation remains an accepted lease and is later recorded as an explicit interruption. Turning `hostedEvaluations.enabled` off stops new submissions and worker claims, but retained hosted runs remain inspectable and cancelable; an active hosted run cannot be deleted, so re-enabling the feature cannot resurrect an orphaned schedule. The hosted Runs UI reads the scheduler's stable state and only shows retry controls for an enabled hosted scheduler with individually interrupted jobs. It defaults to no selection, lets an operator refresh and select exact trials, and requires confirmation that a retry can repeat model calls, tools, external side effects, and cost. The authenticated `POST /api/workflows/evaluation-runs/:runId/retry-interrupted` route then rechecks each job's interrupted/canceled state and the same global capacity budget in its transaction; stale selection returns a conflict, canceled work is never revived, and no browser reload or background task retries accepted work.

Cancellation and explicit retry take the same transaction-scoped PostgreSQL advisory lock for that durable run before they read mutable jobs, so a cancellation cannot miss a trial that a concurrent retry has just returned to the queue.

Retry is additionally fail-closed against inconsistent scheduler state: every selected job must still be `interrupted`, and its parent must still be `interrupted` or already `running` because another selected retry reactivated it. A `queued`, `completed`, or `canceled` parent returns a conflict instead of being revived.

An operator may requeue only a selected subset. If another job remains interrupted, its warning and individual retry control remain visible while the parent is running the selected work. Scheduler refreshes revalidate the operator's selected job IDs against the latest durable state without clearing selections that are still interrupted.

Requeue removes only facts derived from the selected interrupted trials: it clears the interruption warning and recomputes accounting from settled retained trials, retaining partial accounting only when such evidence remains. If other jobs are still interrupted, their single warning is retained without accumulating duplicate messages across partial retries.

When `metrics.enabled=true`, the control API reports finite submission outcomes, while the Evaluation worker reports queued/claimed/accepted outstanding jobs, the outstanding-job limit, active trials, and worker-concurrency limit. Enabling `metrics.serviceMonitor.enabled=true` adds a direct internal Evaluation ServiceMonitor; it is never exposed through the proxy. Use those signals together with the existing execution admission metrics to demonstrate that a batch cannot breach the published endpoint SLO.

### Evaluation retention

Managed Evaluation evidence is retained by the singleton, PostgreSQL-fenced maintenance owner, never by an arbitrary browser, history read, or published execution replica. Helm starts with the chart-owned `evaluationRetention.mode: audit`, which reports bounded counts through `rivet_managed_evaluation_retention_candidates` without deleting data. Inspect that signal for the real installation first, then explicitly change the value to `enforce`; `disabled` is available only for a controlled maintenance pause. The chart rejects a raw environment override.

In enforce mode, the task holds the current lease and rechecks it immediately before every destructive delete. It deletes only expired `temporary` replay artifacts, and excludes a recording while its hosted parent is `queued` or `running` or any trial job is queued, claimed, or accepted. `failure`, `baseline`, and `retained` references are never cleanup candidates. Compact run history and the dataset snapshot used as a run's provenance stay durable. A dataset snapshot may be removed only after one hour when no stored run in that project still references its fingerprint. The same active-parent/job predicate keeps an expired provisional replay readable while hosted work is still active; terminal finalization then renews or pins its reference atomically. Evaluation artifacts are PostgreSQL-owned today; any future object-store payload must use the durable object-deletion outbox rather than this metadata-only worker.

The Runs tab makes temporary expiry explicit and offers **Keep replay recordings** and **Release replay recordings**. Keeping converts only still-live temporary recordings to `retained`; releasing `retained` recordings starts a fresh 24-hour temporary window. Every operator-initiated retention update confirms that its artifact still exists: if cleanup won a race, the UI leaves that item unchanged and asks the operator to refresh. Hosted terminal projection instead updates replay retention in the same PostgreSQL transaction as the final run state; if an artifact is already missing, that transaction rolls back and the worker records explicit interruption evidence rather than publishing a final reference it cannot fulfill. Deleting a run remains an explicit destructive action: it removes its replay artifacts, while an already saved compact baseline remains comparable but no longer has those replays.

Endpoint-tier isolation does not guarantee editor responsiveness. Keep the feature
disabled in high-volume production until shared-backend resource use, worker-loss,
cancellation and concurrent batch/public capacity scenarios have been measured
with immutable release images. The editor may pause during backend replacement.

### Hosted Evaluation disruption certificate

`yarn studio-server:verify:kubernetes:managed-evaluations` is the protected staging
certificate for the durable hosted-Evaluation path. The Build Images manual
`run_managed_kubernetes_evaluation_gate` selection first deploys the immutable
candidate through the provider gate. It requires the exact allowlisted staging
context, `RIVET_K8S_EVALUATION_GATE_CONFIRM=disrupt-staging-editor-backend`, and
exactly one shared editor backend. This explicitly authorizes editor/API downtime
in the disposable staging installation. When both certificates are selected,
published-capacity verification finishes before backend disruption. All provider,
capacity and Evaluation mutations share the existing non-canceling staging lock.

For the deliberate joint scenario, select both `run_managed_kubernetes_evaluation_gate` and `run_managed_kubernetes_evaluation_joint_capacity_gate`, **without** either separate capacity input. The provider job rejects any other joint selection before it deploys staging. The protected provider configuration must supply the ordinary `capacity` block and `hostedEvaluationGate.jointCapacity.trialDelayMs`. The runner rejects a trial delay shorter than `capacity.jobTimeoutSeconds + 60 seconds` and a capacity timeout above 14 minutes. It verifies the dedicated Evaluation trial immediately before the public-load Job is created and again at the Job-completion boundary, before report collection or cleanup can consume the trial's duration. It then cancels only that generated joint run before the independent worker-loss/retry/cancellation scenarios begin. This preserves the single-worker certificate precondition. It reuses the exact capacity runner, temporary endpoints, scoped credential, cleanup, and sanitized evidence contract; it does not introduce another load engine or a batch request path. The Evaluation artifact retains both `hosted-evaluations/` and `published-capacity/`, including the sanitized capacity report and calibration review, so the joint lifecycle and load evidence cannot be separated.

After durable acceptance, the runner deliberately deletes the identified shared
editor backend with UID preconditions and zero grace. This interrupts editor/API
availability as well as the selected trial. The explicit confirmation is
`RIVET_K8S_EVALUATION_GATE_CONFIRM=disrupt-staging-editor-backend`; the certificate
requires exactly one backend and never selects execution, maintenance, proxy,
web, database or object-store pods. Only read polling after this planned loss may
wait through temporary gateway unavailability; writes are never replayed. This
is a protected staging disruption test, never an ordinary production operation.

Add this bounded non-secret block to the protected provider-gate JSON:

```json
{
  "hostedEvaluationGate": {
    "waitSeconds": 240,
    "publicProbeRequests": 8,
    "jointCapacity": {
      "trialDelayMs": 180000
    }
  }
}
```

`jointCapacity` is ignored unless the joint manual-dispatch input is selected. Its delay is not a performance knob: set it to at least the configured capacity Job timeout plus 60 seconds, after reviewing the Evaluation execution timeout for the staging release. Do not add it as an unsafely long default to a general production chart.

The runner submits a one-trial, execution-only snapshot of the long deterministic fixture and immediately abandons its initiating request path: no browser connection is required after the server returns `202`. It proves duplicate submission returns `409`, waits for one accepted trial, probes the independently scalable published endpoint while that trial is running, deletes only the exact Evaluation worker Pod, and requires one explicit interrupted trial. It then requests the selected retry and requires exactly one settled second attempt; it separately proves a durable cancellation. Its report keeps only run/job IDs, state transitions, attempt counts, timestamps, public status counts, and failure classes. It never stores response bodies, project content, provider headers, or credentials, and it deletes only its generated hosted runs. A passing report is staging evidence, not a license to enable hosted Evaluation retention enforcement without a separate audit-mode review.

## Autoscaling prerequisites

The current HPAs are CPU-based:

- `proxy` HPA targets the `proxy` Deployment
- `execution` HPA targets the `execution` Deployment

Before relying on those HPAs in production, set real CPU and memory requests in the chart values for at least:

- `resources.proxy`
- `resources.execution`

Without CPU requests, CPU-utilization HPA behavior is not trustworthy. The chart shape is ready for autoscaling, but operators should treat resource sizing as a required part of the production handoff.

## Local rehearsal

Use the local Kubernetes launcher when you want the closest practical browser-level rehearsal of the real chart:

```bash
yarn studio-server:dev:kubernetes-test
```

If Helm is not already on PATH, install the pinned cached copy first:

```bash
yarn studio-server:setup:k8s-tools
```

The setup command reuses an explicit Helm override, system Helm, or an existing cached copy without downloading. If no Helm is available, it downloads the pinned archive and checksum with bounded retries and verifies the checksum before installing; a failed fetch identifies its URL and cause. Kubernetes release gates continue to resolve Helm in the same explicit → PATH → cached order.

Current behavior:

- builds local `proxy`, `web`, `api`, and `executor` images
- deploys the real Helm chart into a dedicated namespace
- uses the explicit `RIVET_K8S_CONTEXT` when set
- otherwise uses the current `kubectl` context when one exists
- otherwise falls back to the `minikube` context automatically when the Minikube CLI is installed
- keeps `backend=1`
- keeps `web=1`
- scales `proxy` and `execution`
- port-forwards the proxy service for local browser access
- on Docker Desktop, imports freshly built images into the cluster node containers
- on Minikube, loads freshly built images with `minikube image load --daemon=true`
- on Minikube-backed `dev`, `up`, and `recreate`, starts the target Minikube profile automatically when needed

By default the launcher expects:

- external managed Postgres
- external S3 or S3-compatible storage
- local renderer inputs named `RIVET_K8S_DATABASE_*` and `RIVET_K8S_STORAGE_*`

### Local PostgreSQL/MinIO and UI backup restoration

No paid providers are required for a managed-storage restore rehearsal. Opt in with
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
is required, or set `RIVET_K8S_LOCAL_STORAGE_CLASS`. This class also applies to the
chart's restore scratch claim (64 GiB). Claim sizes are capacity requests, not a
promise that this much disk is available; extraction must fit the actual local disk.

The `.env` owns the local PostgreSQL database/user/password, S3 bucket/region/access
credentials, UI key, namespace/release, volume sizes/class, and proxy port. Connection
URLs are derived from the namespaced Services; optional explicit database/endpoint
URLs must match these Services. The example shows both URLs. PostgreSQL TLS is
disabled only for this disposable local fixture; MinIO requires path-style S3
addressing. Neither dependency is exposed on a host port. Do not use `localhost`
for a dependency from a Rivet pod.

Local mode requires key UI authentication. Open the printed URL, sign in with
`RIVET_KEY`, then use **Settings → Storage → Restore legacy backup** and upload the
original archive. Storage connections remain read-only in Kubernetes. Review the
archive summary and type `RESTORE LEGACY BACKUP`; accepted restore work drains,
imports, verifies, and restarts automatically. The restore replaces only this
installation's scoped state. Verify workflows, publication/access, settings and
UI-defined environment variables, recordings, and supported runtime libraries;
exercise a safe endpoint and restart to verify persistence. Do not run arbitrary
restored production graphs without reviewing their external side effects.

Lifecycle and safety:

- `up` resumes built images; `dev` rebuilds without erasing PostgreSQL/MinIO data.
- `down` uninstalls Rivet and stops the local dependencies, but retains their PVCs
  and Secrets. It removes the chart's scratch claim; it is not a pause for an active
  restore. Wait for restoration to finish first.
- `recreate` deliberately erases only the named, owned local PostgreSQL/MinIO PVCs
  and Secrets, then rebuilds a fresh rehearsal. It does not delete the namespace,
  cluster, host directories, or any external storage. A failed uninstall stops cleanup.
- An existing namespace without the launcher's ownership label is rejected rather
  than adopted. Resource/Secret ownership is checked before mutation. Changing
  database credentials, Rivet encryption/auth key, S3 credentials/location, or volume settings
  on retained data is rejected: keep the original `.env`, or use explicit `recreate`
  for disposable data. Local state files are scoped by context/namespace/release.
- Local mode rejects external service URLs and remote cluster providers. Turn the
  flag off and use a separate installation with the existing external-service
  variables to rehearse actual managed PostgreSQL/S3. External mode never provisions
  dependencies, and `down`/`recreate` no longer delete whole namespaces.
- Local secrets are submitted to Kubernetes over stdin, not written to generated
  values or dependency manifests. Local mode does not print key-bearing login URLs.
  `.env` and Kubernetes Secrets still contain sensitive values; keep them private.

Tests: `kubernetes-local-services.test.ts` covers configuration, parsed manifests,
provisioning order, readiness waits, ownership, credential preservation, and cleanup.
It is enrolled in the explicit Kubernetes lane. Local emulation verifies Rivet's
PostgreSQL/S3 API path, chart networking and restoration, not cloud IAM, provider
durability/failover or AWS-specific storage guarantees.

For an automated browser-level restore against this disposable installation:

```powershell
$env:RIVET_ENV_FILE = '.env.kubernetes-local'
$env:PLAYWRIGHT_BASE_URL = 'http://127.0.0.1:8090'
$env:PLAYWRIGHT_HEADLESS = '1'
$env:PLAYWRIGHT_SLOW_MO = '0'
$env:PLAYWRIGHT_LOCAL_KUBERNETES_RESTORE = '1'
yarn studio-server:ui:observe local-kubernetes-restore.spec.ts
Remove-Item Env:PLAYWRIGHT_LOCAL_KUBERNETES_RESTORE
```

This test is destructive to the disposable installation: it creates an ordinary-mode
Linux v1 legacy archive in a test-owned scratch directory (avoiding Windows mode
translation and inherited fsGroup setgid bits), uploads it through the UI,
confirms replacement, waits through supervised
restart, and checks a workflow/publication fixture plus a restored browser-visible
environment variable. It checks the local namespace owner and the server's storage
endpoint/bucket first, refuses a nonlocal URL, and is skipped without explicit opt-in.
Before recovery it also checks the control pod's local storage bindings; ordinary
settings routes remain fenced during accepted restore. A failed earlier attempt
can be explicitly resumed via **Retry restore** as part of this destructive opt-in
test, then a new fixture is uploaded. Unexpected persistent HTTP failures or failed
restore phases fail the test; transient proxy/auth-subrequest errors during the
supervised restart are polled until verified completion.
It does not certify your actual archive or execute production graphs. Use the manual
procedure above for your downloaded backup and additional recording/library checks.
The test checks exact project identity, published endpoint/access metadata, and
executes only its own empty graph on an execution pod: public access must remain
404 for the internal-only fixture, while its internal endpoint returns 200.

Restore import uses the backend's explicit `restore` initialization mode: verify the
existing workflow schema and destination bucket, suppress background tasks, then
copy data. It must not use the CLI's `copy` mode, which can migrate a fresh schema
and requires the Kubernetes migration Job's identity/permissions. The live browser
test and supervised managed regression cover this serving-pod distinction; no RBAC
or schema-cutover safety check is relaxed.

The local overlay at [deploy/studio-server/helm/overlays/local-kubernetes.yaml](../../deploy/studio-server/helm/overlays/local-kubernetes.yaml) is not a standalone values file. It is meant to be merged with the generated values file from `deploy/studio-server/scripts/dev-kubernetes.mjs`.

Managed runtime-library startup now serializes its shared Postgres schema initialization behind a PostgreSQL advisory lock. That avoids first-boot deadlocks when the control-plane API and execution/editor processes start against the same managed database at the same time.

## Managed Release Gate

`yarn studio-server:verify:kubernetes` is the fast deterministic gate. It renders and validates the chart plus Kubernetes contracts, but it does not start a cluster.

The public proxy routes exactly `/healthz`, `/livez` and `/readyz` to the control
API, outside the editor login/SPA fallback. These read-only health endpoints
accept GET/HEAD only; other methods receive HTTP 405 and `Allow: GET, HEAD`
before forwarding. Do not use 401/403 for this rejection: the proxy's existing
authentication error handlers intentionally render a login page for those codes.
They preserve API JSON, HTTP status and `Cache-Control: no-store`; they do not
certify execution-replica readiness. A frontend HTML response or login page is not
readiness, even when it returns HTTP 200. The gate distinguishes non-JSON content
from failed HTTP status in its diagnostic. This routing is shared by the image
and compatibility Compose templates. The existing real-NGINX DNS fixture
(`node deploy/studio-server/scripts/verify-proxy-dns.mjs`, enrolled in the gateway
CI lane) checks all three templates without an operator session, including API
503 propagation (including HEAD), method rejection, unchanged operator API
authentication, non-health path isolation, API outage and address recovery.
All three template fixtures use `nginx:1.27.5-alpine`, matching the production
proxy Dockerfile and dev Compose rather than relying on a floating Nginx tag.
The same fixture now covers transient DNS outages beyond TTL, a warm reload,
cold readiness, authoritative NXDOMAIN and browser continuity; see
[proxy DNS verification](development.md#proxy-dns-recovery-and-health).
Release readiness also rejects `restoreMaintenance: true`, including restore
warmup responses whose process health is ready. This changes only the gate's
acceptance check, not the runtime health contract used by restore coordination.

Release qualification, both provider-gateway modes, and the cross-store restore
drill share `lib/kubernetes-runtime-readiness.mjs`: HTTP 200 must carry API JSON
with `ok: true`, `state: ready`, and no active restore maintenance. A substring
such as "ready" in HTML or "not-ready" is insufficient. Invalid readiness stops
later surface probes. This validator is deliberately not used for proxy/frontend
liveness or the restore coordinator's warmup handshake, whose semantics differ.
Provider interruption checks accept only HTTP 502/503/504 as runtime/gateway
unavailability, consume/cancel each response, and still restore the owned network
policy after a failed assertion. Redirects, authentication errors and missing
routes cannot certify an outage.
The gate owners are import-safe for behavioral tests: importing them does not
start a CLI, create a namespace or mutate a staging release. Direct-invocation
tests retain the required context/confirmation checks before cluster work.

The image workflow now also runs a disposable live managed-mode gate before it promotes public tags. It creates a four-node Kind cluster (one control plane plus three workers), starts isolated PostgreSQL and MinIO dependencies, installs the real chart with the exact OCI digest for every candidate image, and accesses the app only through the proxy. The disposable MinIO server is pinned to a Docker Hub release and OCI digest, matching the local Minikube dependency manifest and managed API integration test. Each API process initializes managed workflow storage before starting the bootstrap runtime-library sync: the workflow blob store creates the shared bucket on first install, rechecking after a creation conflict, while bootstrap sync expects it to exist. This ordering also covers the separate execution replicas; the co-located executor waits for the control API. These fixtures do not pull a separate client image. The disposable hostPath/PVC is initially root-owned, so only the fixture MinIO container overrides the image's unprivileged default user. The smoke suite verifies:

- singleton backend plus two proxy and two execution replicas;
- Helm schema migration, managed PostgreSQL App Settings with execution-runtime propagation through a replacement pod, and managed object storage;
- published/latest workflow requests;
- published/latest web-app HTML and HTTP actions;
- a web-app WebSocket action;
- recordings, replay-project retrieval, and the statistics catalog;
- the release mode additionally proves long-running web-app WebSocket owner loss, reconnect replay as an explicit interruption, App Settings encryption-key rotation, and PostgreSQL/MinIO readiness failure then recovery. The disposable Kind fixtures keep dependency data in node-local directories while their pods are replaced, so these checks exercise an outage and recovery without silently turning the probe into a data-loss test;

The runner generates a dedicated Rivet key for each disposable namespace and
uses it as a bearer token for public workflow probes. Control-plane API probes
continue through the proxy's trusted internal boundary, so the gate exercises
the same public workflow authentication contract as an external caller.
During forced WebSocket owner loss, reconnect attempts tolerate transient proxy
handshake failures while replacement pods converge, but the replay assertion
remains bounded to two minutes and still requires the durable interrupted event.

- persistence after backend and execution-pod replacement.

Replacement verification separates two contracts. An authenticated loopback
workflow request runs inside the exact replacement execution pod via namespace-
scoped `kubectl exec`; its returned hostname must match that pod and its App
Settings value must survive. A separate bounded workflow request through the
public proxy proves routing recovery and the persisted value. Public requests
may legitimately keep reaching a healthy sibling (including through pooled
upstream connections); load balancing is not a promise to visit every replica
within 90 seconds. Neither successful sibling traffic nor readiness alone may
substitute for executing on the replacement. These probes execute only the
disposable, side-effect-free gate fixture; they are not automatic replay of
user writes. HTTP failure of an individual direct request is not silently retried
by its transport, and credentials come from the pod environment, not command
arguments or diagnostic artifacts.

`develop` pushes and `develop`/`staging` PRs use `.github/workflows/studio-server-verify.yml` directly. For an eligible `staging` or `main` image build, Build Images calls the full `studio-server-verification-jobs.yml` workflow once after its source check succeeds. The reusable verifier builds Studio Server once, then runs four isolated API shards, web tests, host compatibility, repository contracts, and Kubernetes render/contracts in parallel while preserving the final `verify` status. Only standalone verification classifies changes and skips heavy jobs on unrelated commits. The `yarn studio-server:test` command remains the complete sequential local gate.

The image workflow is path-gated to Studio Server and its Rivet runtime/deployment dependency closure. Repository verification and immutable candidate-image construction start concurrently. Every candidate set must pass the authenticated Compose smoke (`yarn studio-server:verify:candidate-images`), which verifies API/web routing, the key gate, executor WebSocket connectivity, and a published workflow execution through the production proxy.

Relevant pushes to `staging` run the image workflow and Studio Server verification. Image releases always retain the disposable managed-Kubernetes Kind gate: Docker and Kubernetes share the managed serving contract, and cluster qualification must not be skipped merely because a push changes application code. Legacy container smoke and local-upgrade rehearsal remain isolated import/export compatibility checks, not managed Docker deployment certification. Protected provider/capacity/Evaluation certificates remain manually selectable. Staging promotion may update only the staging alias; production deployment still requires a promoted production manifest and the canonical release command. Both aliases recheck branch head before promotion. npm and desktop publishing retain their existing triggers.
If the production release-manifest pointer is missing, a staging run fails with a recovery instruction; only the main release path may repair or bootstrap production lineage.

The managed release and provider gates compare immutable candidate digests with images actually present in the rendered Helm manifest. The combined backend uses the API image for both API and executor processes, so a normal release does not render the standalone executor image. That image remains in the candidate set for rollback; if a predecessor-compatibility pod does render it, its digest must match the candidate exactly.

The disposable Kind gate is mandatory for every image release, including staging and ordinary application changes. A skipped or failed gate cannot certify the supported serving stack. Scheduled runs and `run_managed_kubernetes_disruption` still use `yarn studio-server:verify:kubernetes:managed-disruption`, adding controlled proxy rollout, execution-node drain, WebSocket owner-loss/reconnect, App Settings key rotation and PostgreSQL/MinIO outage/recovery. GitHub runs schedules only from the default branch. Dependency startup failures preserve non-secret pod, event and log diagnostics.
If Helm installation times out, the gate prints a compact workload status before
deleting the disposable namespace. Download the `managed-kubernetes-release-gate-*`
workflow artifact and inspect `failure/kubectl-1.log` for events,
`failure/kubectl-3.log` for pod descriptions, the matching pod logs, and
`failure/helm-status.log` / `failure/helm-hooks.yaml` for the release and
migration hook. A Helm `context deadline exceeded` message alone does not
identify whether the migration Job, an image pull, scheduling, or a readiness
probe blocked installation. In the first-install failure on 2026-09-26, the
API logs showed a 404 from bootstrap runtime-library `HeadBucket` before the
workflow store could create the bucket; the executor and proxy crashes were
downstream of the missing API. Keep the storage-before-sync order when changing
startup orchestration.
After an execution-node drain, the release gate retries the public workflow probe for a bounded 90-second recovery window. A connection that was already attached to the evicted pod may close once during endpoint turnover; the gate still fails if the public route does not recover within the window.

After execution-pod replacement, the read-only published web-app GET also has
a bounded 90-second recovery window, with five-second request deadlines. Pod
readiness and one successful workflow request do not guarantee every subsequent
Service connection has converged. A connection-refused 502 at this boundary is
not itself evidence of lost publication data. Recovery must return the expected
app HTML and the original published action revision, not merely HTTP 200 or a
login/error page; persistent failure still blocks image promotion. No web-app
action POST is retried by this HTML recovery check. Behavioral tests import the
runner without starting its CLI and exercise connection loss, 502/503 recovery,
deadline expiry, wrong HTML and revision drift. A subprocess check also proves
direct CLI invocation still executes and rejects a missing context before any
cluster work; importability must never turn the mandatory gate into a no-op.

Replacement selection excludes terminating pods and every UID present before
deletion: an already-ready sibling cannot stand in for the new execution pod.
StatefulSet replacements may retain their name, but must have a new UID. The
`/readyz` probe certifies control-plane routing only; a separate workflow request
must report the new execution pod's hostname and the retained environment value.

Disruption-mode storage outage checks require the runtime's HTTP 503
`dependency_unavailable` response with a failed `workflow_storage_unavailable`
check. Proxy errors, authentication failures, stale health checks and unrelated
dependency failures cannot certify the intended outage. Replay failure must be a
server/storage error, not a missing or unauthorized recording. These outage
diagnostics use `kubectl exec` in the owned backend container to probe its API
over loopback: Kubernetes may remove an unready pod from Service routing, making
a proxy 502 insufficient to classify the failure. The diagnostic uses the API's
existing proxy/session token helpers inside the container, without exporting the
installation key or duplicating authentication rules. Recovery probes still use
the public proxy path. After MinIO returns, a bounded read-only replay probe
consumes the artifact and compares its SHA-256 digest with the bytes captured
before disruption; HTTP 200 alone is not proof of retained data. Readiness
responses are consumed, and unsuccessful public replay responses are canceled,
so repeated probes do not retain idle response streams.
Behavioral tests cover sibling/terminating-pod rejection, StatefulSet name reuse,
health failure classification, transient replay recovery, changed replay data and
dependency restoration on assertion failure.

For a deliberate local run, first create the disposable Kind topology and then provide the exact candidate image repositories and digests. The runner will refuse to run unless both context variables exactly match the active context; it also deletes only a namespace carrying its own ownership label.

```bash
kind create cluster --name rivet-managed-release --config deploy/studio-server/scripts/kind-managed-release-cluster.yaml
export RIVET_K8S_RELEASE_GATE_CONTEXT=kind-rivet-managed-release
export RIVET_K8S_RELEASE_GATE_ALLOW_CONTEXT=kind-rivet-managed-release
export RIVET_K8S_RELEASE_GATE_PROXY_IMAGE_REPOSITORY=ghcr.io/<owner>/<repo>/proxy
export RIVET_K8S_RELEASE_GATE_PROXY_IMAGE_DIGEST=sha256:<digest>
# Set the corresponding WEB, API, and EXECUTOR repository/digest variables too.
export RIVET_K8S_RELEASE_GATE_REGISTRY_USERNAME=<registry-user>
export RIVET_K8S_RELEASE_GATE_REGISTRY_PASSWORD=<registry-token>
yarn studio-server:verify:kubernetes:managed-live
```

The default image pull policy is `Always`, which is the required setting for CI
and shared registries. For a disposable local Kind cluster only, load the exact
digest-pinned candidate images into every node and set
`RIVET_K8S_RELEASE_GATE_IMAGE_PULL_POLICY=IfNotPresent`. The gate still requires
and renders each `repository@sha256:digest`; the override changes only whether
Kubernetes contacts a registry for an image already present on the node.

Use `yarn studio-server:verify:kubernetes:managed-disruption` only against this disposable Kind context. Set `RIVET_K8S_RELEASE_GATE_KEEP_NAMESPACE=true` when investigating a failure; otherwise the owned namespace is removed after artifacts are collected.

This gate proves the repository's chart/runtime interaction on Kind. It does not replace staging certification against the real managed PostgreSQL service, object store, ingress controller, TLS, DNS, and network policies used by production.

### Provider-backed staging gate

The disposable Kind gate is the release candidate's cluster contract. The protected provider gate is the separate, manual certification path for the actual ingress controller, DNS, TLS, managed PostgreSQL, S3-compatible storage, and network policy implementation used by a staging environment. It is deliberately not run on every image push: it mutates the selected staging Helm release, so it requires a protected GitHub environment approval and an explicit workflow-dispatch choice.

Create the GitHub environment `rivet-managed-staging`, require the appropriate approvers, and configure:

- repository variable `RIVET_K8S_STAGING_CONTEXT` with the exact kube-context name;
- environment secrets `RIVET_K8S_STAGING_KUBECONFIG_B64`, `RIVET_K8S_STAGING_VALUES_B64`, and `RIVET_K8S_STAGING_CONFIG_B64` as base64-encoded kubeconfig, Helm values, and gate configuration respectively; and, when outage drills are configured, `RIVET_K8S_STAGING_INTERRUPTION_MANIFESTS_TGZ_B64` as a base64-encoded gzip tarball of the referenced NetworkPolicy manifests;
- a protected job token with `packages: write`, plus GHCR package policy that permits the staging cluster to pull the immutable candidate images.

The values file remains an environment-owned Helm overlay. It should reference existing Secrets or Vault paths, not contain plaintext production credentials. The workflow creates the protected file paths from `RUNNER_TEMP` in a shell step after the job starts, because GitHub does not expose `runner.temp` in job-level expressions. The gate configuration is restored only into that runner temporary directory and is never uploaded. Its shape is:

```json
{
  "namespace": "rivet-staging-rivet",
  "release": "rivet-staging",
  "gatewayMode": "external",
  "baseUrl": "https://rivet-staging.example.test",
  "requestHeaders": { "authorization": "Bearer <staging-key-or-session>" },
  "workflowProbe": {
    "path": "/workflows/provider-gate",
    "method": "POST",
    "body": { "input": "provider-gate" },
    "contains": "provider-gate"
  },
  "webAppProbe": {
    "path": "/apps/provider-gate",
    "contains": "Provider gate"
  },
  "keyRotation": {
    "currentSecretName": "rivet-settings-old",
    "nextSecretName": "rivet-settings-new",
    "secretKey": "encryptionKey"
  },
  "legacyImport": {
    "probe": {
      "path": "/workflows/legacy-import",
      "method": "POST",
      "body": { "input": "legacy" },
      "contains": "legacy"
    }
  },
  "interruptionManifests": {
    "postgres": {
      "applyFile": "block-postgres.yaml",
      "restoreFile": "block-postgres.yaml",
      "restoreAction": "delete"
    }
  }
}
```

`namespace` must begin with `rivet-staging-`; the runner requires both configured context values to exactly equal the active context and requires `RIVET_K8S_PROVIDER_GATE_CONFIRM=deploy-staging`. Set `gatewayMode` explicitly to `external` or `embedded` to match the intended deployment. It rejects loopback staging hosts and accepts only same-origin HTTPS probes, checking the parsed URL origin as well as the path spelling before sending credentials. It does not follow redirects, so a probe cannot silently run against another host. Each workflow and web-app probe must include a response marker, so a generic 200 page cannot pass as execution evidence. Probe headers cannot impersonate trusted gateway identity headers.

For each configured dependency outage, put the config-relative Kubernetes manifests in the optional interruption archive under the same relative paths. The workflow rejects archive path traversal and symbolic or hard links before extracting into the runner temporary directory; the runner also rejects missing or symlinked referenced manifests. Each manifest may contain only a `NetworkPolicy` explicitly in that staging namespace. `restoreAction: "delete"` deletes the named test policy after the readiness-failure assertion; `"apply"` applies a separate restoring policy. The runner attempts the restore even if the apply command fails after changing an earlier resource, so a later rejection does not normally leave the configured staging outage in place. This is intentionally narrow: the runner will not execute arbitrary shell commands or apply cluster-scoped resources. Configure the policies to sever only the selected staging dependency, then the gate verifies `/readyz` becomes unready, restores the policy, waits for recovery, and re-runs both workflow and web-app probes.

When `keyRotation` is supplied, the gate writes an unchanged Run recordings settings snapshot to ensure an encrypted row exists, performs the documented old/new, new/old, and new-only Helm rollouts, and reads the same settings after every phase. When `legacyImport` is supplied, the staging release must already exist and retain its legacy PVC during the test. The gate checks the supplied legacy-data probe, rolls back to the preceding Helm revision, checks it again, then reinstalls the candidate and checks both current and legacy probes. This is a staging-only destructive acceptance test, not a recovery recipe for production.

Run it from **Build Images** -> **Run workflow**, enabling `run_managed_kubernetes_provider_gate`. The protected job allows up to 180 minutes because candidate deployment, optional three-phase key rotation, legacy rollback, and outage recovery are each bounded independently; the default Helm operation bound is 15 minutes. The job resolves the deployed candidate images to digests, verifies the rendered release uses them, probes the public HTTPS endpoint, and uploads only workload/manifest/log artifacts under `artifacts/kubernetes-managed-provider-gate`. In `external` mode it forces proxy/Ingress resources off even when reusing old Helm values, checks that no proxy resource remains, and requires the public `/internal/workflows/*` route to return 404. It cannot certify the external gateway's implementation of header stripping, UI authentication, or network isolation: DevOps must verify those separately. In `embedded` mode it checks the release-owned Ingress host. Candidate Helm upgrades are atomic: a failed rollout rolls the release back instead of leaving a partial failed candidate deployed. When upgrading an existing staging release, the gate reuses its existing Helm values so omitted values are not reset; a new staging release uses only the supplied values. The gate treats any Helm history error other than an explicitly absent release as a failure, rather than risking an install-style upgrade with no inherited values. The gate labels and owns only its configured registry pull secret (by default, `rivet-managed-provider-gate-registry`) and refuses to overwrite a same-named secret without its ownership label. A first green run is required operational evidence; repository tests can validate this harness but cannot substitute for access to the real provider services.

### Published execution capacity calibration and certificate

The [resource-sizing handoff](resource-sizing.md) records the preflight,
representative workload matrix, evidence worksheet, and approval boundary for
replacing provisional production limits. Keep those acknowledgements until
DevOps can provide verified staging monitoring; this gate's deterministic
traffic alone does not size the web, combined backend, migration, or arbitrary
graph workloads.

`yarn studio-server:verify:kubernetes:managed-capacity` is the protected **staging capacity** command for the high-volume published execution plane. It is not a generic load-test utility and it must never be aimed at production. GitHub **Build Images** has two mutually exclusive manual dispatches, both of which first run the provider gate to deploy the current immutable candidate image set in the protected `rivet-managed-staging` environment:

- `run_managed_kubernetes_capacity_observe` records a baseline in `observe` mode. It never promotes candidate aliases, even if every ordinary release gate succeeds.
- `run_managed_kubernetes_capacity_gate` runs `certify` mode. A failed certificate blocks that manually requested candidate from promotion.

Selecting both inputs fails before any capacity work begins and the provider deployment is not started. An observe run is isolated from the destructive hosted-Evaluation certificate; use a later, explicitly reviewed run for the joint saturation scenario.

The runner requires both the provider-gate acknowledgement (`RIVET_K8S_PROVIDER_GATE_CONFIRM=deploy-staging`) and its separate exact acknowledgement (`RIVET_K8S_CAPACITY_GATE_CONFIRM=certify-staging`). Both configured context variables must exactly match the active context, the namespace must begin `rivet-staging-`, and the live Helm manifest must contain every selected deployed `repository@sha256:digest` image (web, API, and executor, plus proxy only in embedded mode). It does not upgrade an arbitrary release: the provider gate owns candidate deployment. In external mode, its load Job calls the configured public HTTPS gateway from inside the cluster; staging must permit that DNS and egress path. In embedded mode, it calls the in-cluster proxy Service. The capacity runner only adds short-lived owned resources and removes them before returning:

- two uniquely identified temporary projects based on the deterministic Code-plus-Delay fixture, published as one short and one long endpoint;
- one uniquely named ConfigMap containing a non-secret worker configuration;
- when endpoint bearer authentication is enabled, one uniquely named Secret containing only an expiring, endpoint-scoped capability; and
- one single-attempt bounded Job using the candidate API image, explicitly non-root/read-only/capability-free and without a service-account token; and
- the temporary projects, Job, ConfigMap, and disposable capability Secret during cleanup. Cleanup failure fails the run rather than leaving undisclosed staging artifacts.

The worker can construct only `POST /workflows/<safe-generated-endpoint>` URLs. It cannot accept a path, a `/workflows-latest/...` route, an internal execution-service target, arbitrary request headers (the schema rejects `requestHeaders`), or a retry policy. It sends neither a management credential nor a Kubernetes service-account token. When bearer authentication is enabled, the host-side runner derives an HMAC capability from the protected runner credential and places that capability—not `RIVET_KEY`—in a disposable Secret. The capability expires with the Job (at most three hours) and is valid only for the two fixture endpoints; the published route verifies the signature, expiry, and normalized endpoint name. The ConfigMap and JSON report cannot contain it. The normal `/workflows-latest/...` route never accepts it. This preserves the proxy-to-execution public-runtime proof while keeping the shared key out of the Job and its artifacts.

Add a `capacity` object to the existing protected provider-gate JSON. Keep the JSON, request headers, kubeconfig, and Helm values in the protected environment secrets; do not commit them.

```json
{
  "capacity": {
    "serviceNamePrefix": "rivet-staging",
    "requestTimeoutMs": 30000,
    "controlCanaryEveryRequests": 10,
    "controlCanaryTimeoutMs": 5000,
    "sampleIntervalMs": 5000,
    "jobTimeoutSeconds": 900,
    "requireExecutionMetrics": true,
    "prometheus": {
      "baseUrl": "https://prometheus.staging.example.test",
      "headers": { "authorization": "Bearer <prometheus-read-token>" },
      "queries": {
        "memoryHighWaterBytes": "REPLACE_WITH_VALIDATED_EXECUTION_MEMORY_QUERY",
        "nodeEphemeralHighWaterBytes": "REPLACE_WITH_VALIDATED_TOTAL_LOCAL_EPHEMERAL_QUERY"
      }
    },
    "stages": [
      { "name": "warmup", "scenario": "fast", "expect": "success", "concurrency": 4, "requests": 40 },
      { "name": "steady", "scenario": "long", "expect": "success", "concurrency": 12, "requests": 120 },
      { "name": "overload", "scenario": "long", "expect": "overload", "concurrency": 48, "requests": 160 }
    ],
    "thresholds": {
      "maximumP95Ms": { "warmup": 3000, "steady": 10000, "overload": 15000 },
      "maximumUnexpectedRate": 0.01,
      "maximumControlCanaryFailureRate": 0,
      "maximumRecordingDrops": 0
    }
  }
}
```

The two query values above are deliberately **non-runnable placeholders**.
DevOps must replace and test them against live staging metrics before running
the gate. The runner checks for one finite, nonnegative Prometheus vector sample, not that
the labels select the right Pods or that a metric accounts for every disk-backed
`emptyDir` and log. In particular, `container_fs_usage_bytes` alone is not a
Pod's total local-ephemeral usage. An optional `downstreamConcurrency` query
can be supplied if an actual provider/tool concurrency metric is available;
the built-in fixture makes no downstream calls, so it is not required for its
certificate. Rivet does not emit a built-in
`rivet_provider_requests_in_flight` metric. Do not use a constant or an
unrelated aggregate merely to make certification pass; see the
[resource-sizing handoff](resource-sizing.md#before-running-a-trial).

`serviceNamePrefix` is optional: omit it when the chart service prefix is the Helm release name, or set it to the actual service prefix when the staging Helm values use `fullnameOverride`; it identifies the proxy and control API ClusterIP Services. Stage names are unique lowercase DNS fragments; each stage is capped at 256 concurrent workers and 20,000 requests, with a 50,000-request cap for the whole run. At least one stage must explicitly expect overload. `fast` uses a 75 ms deterministic graph and `long` uses a 1.5 s deterministic graph. They intentionally prove request scheduling, admission, recording persistence, proxy routing, and Code-node execution without invoking an external LLM, tool, or provider. Add provider/tool scenarios only after their data, idempotency, and cost boundaries are separately approved.

Before certification, enable direct execution metrics in the staging values:

```yaml
metrics:
  enabled: true
```

The operator identity also needs read access to execution Pods and Events plus Kubernetes API pod-proxy access for `pods/<name>:8080/proxy/metrics`. Metrics remain internal ClusterIP endpoints; this does not publish `/metrics` through the proxy. Each sample records bounded active-run/admission gauges, recording queue, and per-Pod drop counters compared with the pre-load baseline (a Pod first seen after the baseline uses zero), plus per-Pod restart/OOM evidence and eviction events. The Job makes a direct backend `/readyz` control canary at the configured interval while the proxy receives load. The report includes p50/p95/p99, exact status counts, rejected/failed/timeout counts, canary outcomes, metric samples, pod-event evidence, the selected stage thresholds, and the immutable candidate image references. It excludes request headers, raw request bodies, prompts, outputs, and provider credentials.

The observe dispatch sets `RIVET_K8S_CAPACITY_GATE_MODE=observe` and uploads both sanitized `capacity-report.json` and `capacity-review.md`. The review summarizes only stage latencies/outcomes, aggregate safety signals, and external high-water observations; it never contains headers, PromQL, credentials, project content, prompts, or outputs. It derives restart counts as the per-Pod increase from the pre-load baseline and de-duplicates newly observed OOM/eviction Pods, so repeated sampling cannot inflate incident counts. It also records the mandatory review decisions: validate query scope, compare several representative runs, then propose explicit resource, admission, and HPA values through normal review. A missing, unsupported, or incomplete report stays diagnostic and cannot support sizing or promotion.

The certificate dispatch sets `RIVET_K8S_CAPACITY_GATE_MODE=certify`. Certification requires `requireExecutionMetrics: true`, the `capacity.prometheus` block, and a complete report whose stage names, request totals, outcome totals, and control-canary counts exactly match the declared configuration. A scheduling-edge sample with no execution Pod is retained as evidence but does not require metrics; every sampled live execution Pod must have all three external high-water values as one finite Prometheus vector sample. The gate otherwise fails if a required event/Prometheus sample is unavailable, a stage exceeds its p95 or unexpected-result limit, a control canary fails, recording drops increase beyond the limit, an overload stage never receives visible `429` admission rejection, or a new restart/OOM/eviction occurs after the baseline sample. Both modes require the exact staging acknowledgement and refuse non-staging contexts. On every normal finalization path, the gate writes `capacity-report.json`, including setup, scheduling, Job, and cleanup failures: it records the completed phase, available Pod snapshots and report data, plus cleanup outcome and only a failure class—not a raw exception, request header, PromQL expression, or credential. If writing the local evidence artifact itself fails, the command fails explicitly rather than claiming a certificate. The separate diagnostic logs retain the bounded command context.

This certificate is deliberately not proof of final production sizing. It requires a healthy pre-load execution-Pod baseline with zero active runs, observes at least one active published run, and fails if a baseline Pod disappears; otherwise idle-only or replaced-Pod samples could understate the peak. It records staging execution memory/node-ephemeral observations and optional downstream concurrency, but it does not infer safe limits or provider/tool correctness from one run. Retain the provider charts and JSON report together. Do not change HPA bounds, admission ceilings, Evaluation quotas, placement, or resource limits automatically from one run. First establish a stable staging envelope, then promote explicit values through normal review. The separate hosted-Evaluation certificate probes public traffic while Evaluation work is active; the optional joint dispatch adds the bounded high-concurrency case, but it still needs retained staging evidence before it can support final public-SLO claims.

### UI legacy restore

Managed deployments support **Settings → Storage → Restore legacy backup**;
see [the restore procedure](vm-to-managed-migration.md#restore-a-downloaded-legacy-backup-into-initialized-kubernetes).
The chart creates a separate RWO restore-scratch claim rather than changing the
existing StatefulSet's immutable volumeClaimTemplates. Configure `legacyRestore.size`
and `storageClassName` for the cluster; only the control backend mounts this claim.
The scratch claim is not authoritative application storage. Upload/extraction files
are removed after successful restoration or cancellation, and encrypted preservation
snapshots are then erased. Unreferenced objects and unknown S3 versions are preserved,
not interpreted as installation ownership by their prefix.
Runtime-library migration's intermediate tar also uses this scratch claim rather
than the small pod `/tmp`; allow space for both extracted data and that artifact.
Warmup waits for the execution tier when replicas or its HPA are enabled, and for
the Evaluation tier when hosted Evaluations are enabled. An intentionally zero
execution tier with HPA disabled must not make restore wait on an empty Service;
such a restore does not certify later execution-pod startup.

`RIVET_LEGACY_RESTORE_ENABLED`, root, installation identity and supervisor token are
deployment-owned across Vault dotenv loading. The schema binds operations to the
namespace/release identity. Restore needs a dedicated application catalog and
matching bootstrap/effective PostgreSQL location. The chart reserves two additional
connections per API pod, one extra for the control owner and two for the editor
participant. Existing default advertised PostgreSQL capacity remains 200.
Serving API workloads consume the same storage-bootstrap declaration as the
migration Job (without duplicate environment names); the declaration receives the
actual runtime profile. Rendering these values only for init/migration containers
does not enable restore or fence running peers. Role-level render tests require
enabled/installation settings on every API and readiness URLs only on control.
Provider grants must allow the control schema and
conditional deletion of the scoped artifacts. No extra workload-editing RBAC is granted.

All components must run the restore-capable release. During replacement, new pods
must honor the durable gate before seeding settings or starting background writers.
The current administrator session stays usable through a control-only API startup;
private recovery UI is also reachable at `/?restore-legacy-backup`. Existing live
Kubernetes release/restore qualification is still required; no production namespace
is mutated by implementation tests.

### Cross-store backup and restore drill

`yarn studio-server:verify:kubernetes:managed-restore` is the protected **operator** command for disaster-recovery evidence. It deliberately does not create database snapshots or object copies itself: PostgreSQL PITR/snapshot creation, object-store version retention, and encrypted-key backup are provider-owned controls. The command takes their recovery point as input, restores it through provider-owned Kubernetes Jobs, and verifies that the restored stores work together.

Run the command only from the exact clean checkout named by the promoted release manifest captured with the backup. The runner rejects a dirty or different checkout, a chart-digest mismatch, a non-promoted release, a context that does not exactly match its allowlist, a missing `RIVET_K8S_RESTORE_DRILL_CONFIRM=restore-disposable-target` acknowledgement, or any target namespace that already exists. It creates only a namespace beginning `rivet-restore-` with the drill ownership label in the same Kubernetes create request, deploys only the manifest's immutable image digests, then rechecks that live ownership label before it removes the Helm release, runs the provider cleanup Job, deletes the namespace, and waits up to five minutes for that deletion to finish. The runner reads each provider driver YAML once, validates that exact in-memory document as one owned no-retry Job, then applies that same document; a driver Job that reports failure fails immediately instead of consuming its full timeout. It never contacts the source namespace, database, bucket/prefix, or hostname after the provider driver has received its declared recovery point.

The protected, non-secret configuration file and Helm values are environment-owned. Keep credentials, kubeconfigs, authenticated probe headers, backup credentials, and key values out of Git. A restore target must use all-new identities: namespace, Helm release, a non-local HTTPS DNS hostname (including a non-production OAuth callback configuration), database identifier, and object-storage bucket/prefix. Hostname, database identifier, and bucket separation are checked without trusting letter case; hostname comparison also canonicalizes DNS trailing dots, so reusing the source hostname on another HTTPS port or as a fully-qualified DNS name is still rejected. Every HTTP probe refuses redirects, so a misrouted target cannot obtain success from another host. The backup manifest has this exact shape; `release` is the existing promoted Studio Server release manifest, not a tag:

```json
{
  "formatVersion": 1,
  "createdAt": "2026-08-29T04:00:00.000Z",
  "source": {
    "namespace": "rivet-production",
    "baseUrl": "https://rivet.example.com"
  },
  "release": "<complete promoted Studio Server release manifest>",
  "database": {
    "provider": "managed-postgres",
    "sourceId": "rivet-production-postgres",
    "recoveryPointId": "provider-snapshot-or-pitr-id",
    "recoveryPointAt": "2026-08-29T03:55:00.000Z"
  },
  "objectStorage": {
    "provider": "s3-compatible",
    "bucket": "rivet-production-artifacts",
    "prefix": "rivet/production",
    "recoveryPointId": "object-version-set-id",
    "recoveryPointAt": "2026-08-29T03:55:00.000Z",
    "versioningRetentionSeconds": 604800
  },
  "appSettings": {
    "encryptionKeyIds": ["0123456789abcdef"]
  }
}
```

`release` must be an object with the complete promoted manifest created by the release pipeline; the string above is only a documentation placeholder. The manifest accepts no extra fields, so credentials and key material cannot be accidentally placed in the backup receipt. Object version retention must be at least the requested maximum RPO. The App Settings identifiers are the 16-character derived key IDs stored in PostgreSQL, never the key values themselves.

The restore configuration supplies the manifest, distinct target, objective, authenticated probes, and three provider Jobs:

```json
{
  "backup": "<backup-manifest object above>",
  "target": {
    "namespace": "rivet-restore-20260829",
    "release": "rivet-restore",
    "baseUrl": "https://rivet-restore.example.net",
    "databaseId": "rivet-restore-postgres",
    "objectStorage": { "bucket": "rivet-drills", "prefix": "2026-08-29" }
  },
  "objectives": { "maximumRpoSeconds": 86400, "maximumRtoSeconds": 7200 },
  "requestHeaders": { "authorization": "Bearer <restore-target-only credential>" },
  "probes": {
    "appSettings": { "path": "/api/app-settings/run-recordings", "contains": "retentionDays" },
    "oauth": { "path": "/api/app-settings/web-app-auth", "contains": "provider" },
    "project": { "path": "/api/...", "contains": "synthetic-restored-project" },
    "workflow": {
      "path": "/workflows/restored",
      "method": "POST",
      "body": { "input": "restore" },
      "contains": "restored-workflow"
    },
    "webApp": { "path": "/apps/restored", "contains": "Restored web app" },
    "recording": { "path": "/api/...", "contains": "synthetic-restored-recording" },
    "evaluation": { "path": "/api/...", "contains": "synthetic-restored-evaluation" },
    "runtimeLibrary": { "path": "/api/...", "contains": "synthetic-restored-library" }
  },
  "restoreDriver": { "applyFile": "restore.yaml", "jobName": "restore-driver", "timeoutSeconds": 1800 },
  "integrityDriver": { "applyFile": "integrity.yaml", "jobName": "integrity-driver", "timeoutSeconds": 900 },
  "cleanupDriver": { "applyFile": "cleanup.yaml", "jobName": "cleanup-driver", "timeoutSeconds": 900 }
}
```

Every `applyFile` is a regular, non-symlink file below the config directory. It must render exactly one `batch/v1` Job in the restore namespace, with `backoffLimit: 0`, `restartPolicy: Never`, `rivet.restore-drill/owned: "true"`, and the matching `rivet.restore-drill/role` of `restore`, `integrity`, or `cleanup`. The restore driver uses environment-owned workload identity/Vault/provider credentials to restore the named PostgreSQL point and object version set to the target. It writes one non-secret final log line:

```text
RIVET_RESTORE_DRIVER_REPORT={"formatVersion":1,"completedAt":"...","database":{"recoveryPointId":"...","targetId":"...","managedWorkflowSchemaVersion":3},"objectStorage":{"recoveryPointId":"...","bucket":"...","prefix":"...","objectsRestored":42},"encryptionKeyIds":["0123456789abcdef"]}
```

The integrity driver must inspect database-owned object references against the restored object store, report missing references and orphan count, and run a negative fixture: remove one known synthetic referenced object, prove it is reported missing, restore it, then emit:

```text
RIVET_RESTORE_INTEGRITY_REPORT={"formatVersion":1,"checkedAt":"...","referencedObjectCount":42,"missingReferences":[],"orphanObjectCount":3,"negativeProbe":{"missingReference":"...","detected":true,"restored":true}}
```

The restore and integrity reports must each prove positive object recovery/reference counts; this prevents a nominal drill from skipping object-backed recordings and runtime libraries. Any nonempty `missingReferences` fails the drill with the exact object IDs. Orphans are counted rather than automatically deleted. The app-settings and OAuth probes must read restored encrypted rows, so a missing declared App Settings key cannot be hidden by a nominal HTTP success. The report records exact release/schema/key IDs, both provider recovery IDs, target identity, actual RPO from the oldest restored store point, and end-to-end RTO. A run is marked passed only after the owned namespace deletion is confirmed; a failure report records only the controlled failure stage and cleanup status, while raw command diagnostics stay in protected operator logs. It never contains request headers, credentials, key material, or raw provider-driver logs.

Start with a synthetic disposable provider project, then a sanitized production-shaped backup. Preserve the last successful JSON report in the operations evidence store and record the owner, frequency, retention windows, RPO/RTO objectives, and source release. Do **not** schedule the command until that protected operating procedure and target-cleanup ownership are approved: scheduling a provider-credentialed restore is an operational authorization, not a source-code default.

## Managed workflow schema migrations

Managed workflow DDL is versioned and serialized separately from ordinary API startup:

- `managed_workflow_schema_migrations` records each immutable migration version, name, SHA-256 checksum, application version, and application time.
- Each migration runs in a PostgreSQL transaction behind a repository-specific `pg_advisory_xact_lock`, with bounded lock and statement timeouts. The migration library retries only PostgreSQL lock-timeout, deadlock, and serialization failures, and every retry starts a new transaction; callers retain the existing bounded retry for connection-level network failures.
- Existing databases from releases before the ledger are baselined by rerunning migration 1 idempotently, validating every migration-1 table column type/nullability and required default, required table DML privileges with row-level security disabled, exact operational-index signature and usable catalog state, semantic and validated primary/unique/foreign-key/check constraint with usable primary/unique backing indexes, plus the schema-qualified folder-move function's body, execution signature, and API-role execute privilege, and then recording version 1 in the same transaction.
- Local Docker and simple managed single-process deployments default to startup mode `migrate`, preserving their automatic first-run behavior.
- Kubernetes API pods are forced into `verify` mode after Vault dotenv loading. They take a shared advisory lock, validate the ledger/checksum and critical schema shape, and fail startup with a precise compatibility error instead of applying DDL.

The chart owns migration execution through the `workflow-schema-migration` Helm hook Job. It runs `pre-install,pre-upgrade` with the candidate API image. The Job validates candidate deployment-storage settings in memory, runs workflow schema migration using those settings before migration 2 creates `app_settings`, then initializes the PostgreSQL settings backend. Each absent domain is seeded from its matching regular, valid legacy JSON file when available; absent deployment storage instead uses the validated Helm/Vault settings directly. Both phases reuse one rendered database credential set; the Job does not declare duplicate database environment names. A missing, malformed, symlinked, or non-file legacy entry leaves that domain on the candidate bootstrap/default instead of replacing the whole bootstrap root. Serving pods remain verify-only. Vault injection is pre-populate-only and explicitly init-first, so the injected agent renders `/vault/dotenv` before this Job sources it and no sidecar can keep the one-shot hook alive. A successful hook is deleted; a failed hook remains for logs and blocks the release.

For a normal chart install, keep:

```yaml
workflowSchema:
  migrationJob:
    enabled: true
    backoffLimit: 2
    activeDeadlineSeconds: 600
```

Set `workflowSchema.migrationJob.enabled=false` only when an external delivery pipeline runs the exact candidate API image's schema command before Helm rolls API pods. API pods remain verify-only in that mode; disabling the Job without an external migration makes an install or upgrade fail closed.

### Managed maintenance

Migration 3 adds the managed-maintenance lease and durable object-deletion outbox. Migration 4 adds durable reconciliation checkpoints and integrity findings. Migrations 5 through 7 add the hosted-Evaluation coordinator, outstanding-work index, and Evaluation-retention indexes. Migration 8 adds the nullable workflow-recordings correlation_id with a 16-to-96-character database check. Migration 9 adds non-negative per-domain active and last-completed object-inventory byte totals to reconciliation state. Migration 10 adds the partial terminal-row index that bounds web-app action transport retention. Migration 11 adds exact newest-first indexes for input-filtered workflow recording searches, including failed-only searches. Migration 12 adds the checked, public-by-default workflow endpoint access column. Migration 13 adds a nonnegative publication-version counter, defaulting existing projects to `0`; it does not republish existing artifacts. Endpoint and web-app publication commands compare the reviewed version under the workflow row lock and increment it in the same transaction as the change. Migration 14 adds the durable scheduled-run queue, installation binding and scheduled recording identity. Migration 15 adds the hosted-Evaluation pending-projection index. Running Evaluation headers assemble trial evidence from the fenced job ledger; this format requires schema-15 readers. Drain accepted work and stop older managed API readers and Evaluation coordinators before cutover. The explicit maintenance-cutover helper stops release-owned controllers and waits for their pods; the normal rolling-release path does not. This format transition requires an operator-controlled maintenance cutover, not an ordinary rolling upgrade. The release minimum rollback-compatible schema is 15: additive DDL does not make the new running data representation safe for an older image. The control API owns scheduling; execution replicas do not each start a scheduler. See [Scheduled runs](./scheduled-runs.md). A normal release verifies exactly the current schema version, presently `15`, and its migration Job applies that exact version before serving pods start. Every current migration is additive, but a guarded **forward rollback** must satisfy two independent checks: the target is the candidate manifest's canonical predecessor, and that predecessor API accepts the candidate's declared schema window. Never copy a historical `2..4` window, select an older ancestor merely because its schema is in range, or widen a normal serving release to bypass verification.

Only the singleton `control` API pod receives `RIVET_MANAGED_MAINTENANCE_ENABLED=true`. The scalable `execution` Deployment receives `false`, so published endpoint traffic cannot create one global retention scan per replica or allocate the reconciliation-only runtime-library S3 client. Helm owns this boundary and the `managedMaintenance.intervalMs` (default `300000`), `leaseMs` (default `60000`), and `batchSize` (default `100`) values; `env` overrides for those variables are rejected. The worker uses a PostgreSQL fencing token, so a stale control pod cannot commit the recording-retention mutation after a successor owns the lease. Each pass selects candidates in PostgreSQL and removes at most `batchSize` recording rows while holding the fence, so a large backlog converges without loading its history into the API process or using one unbounded transaction. Recording/replay object keys are queued in the same transaction as removed metadata, then deleted only after a fresh database-reference recheck. Temporary blob-store failures retry with exponential backoff; still-referenced keys become `blocked` rather than being removed. A later deletion intent reopens a blocked key, because its final reference may have been removed after the earlier safety check.

The same fenced pass also runs a bounded, **audit-only** reconciliation page for each domain. Workflow metadata is checked with object `HEAD` requests; workflow and runtime-library prefixes are listed only as candidate sources; and Evaluation recording rows are checked for a parent Evaluation run. A missing referenced object or a missing Evaluation parent creates durable integrity evidence. An unreferenced workflow/runtime object must be at least 24 hours old and appear in two completed scans before it is eligible for any policy. The reconciler itself never deletes an object and never enqueues the deletion outbox. It stores prefix-relative last-key checkpoints and raw subjects only in PostgreSQL; the checkpoints never depend on provider continuation tokens. Fenced, committed object-list pages add only their returned metadata sizes to the durable active or last-completed generation total; this is inventory size, not payload-download or provider-billing usage. Logs, metrics, and status use finite aggregate summaries and never expose object keys.

Detailed reconciliation subjects stay out of metrics, ordinary status output, and logs. An authenticated control-plane operator can inspect one bounded page through `GET /api/workflows/maintenance/reconciliation/findings?state=open&domain=workflows&pageSize=50&offset=0`. The endpoint exists only for managed workflow storage, limits `pageSize` to 100 and `offset` to 10,000, and returns raw subject keys only in its authenticated response; it is deliberately not a dashboard or public endpoint.
This timer owns managed endpoint-recording retention plus explicit recording/project deletion. Known blobs that a request uploaded but failed to attach to durable metadata also enter this outbox before any direct delete is attempted; if PostgreSQL cannot accept that intent, Rivet leaves the object untouched rather than risking a duplicate-key delete of a live artifact. It also owns the separately reviewed workflow stale-upload policy. Helm exposes `staleUploadRetention` with `mode: audit`, `minimumCandidateAgeHours: 24`, and `requiredCompletedScans: 2`. Audit mode reports only finite eligible/ineligible candidate gauges. An operator may choose `enforce` only after reviewing retained findings and metrics; each enforce pass locks one bounded candidate page, so a candidate that became referenced again is considered once without preventing later safe candidates in that page from being reviewed. Enforcement accepts exactly Rivet-created revision/recording artifact key shapes, requires the configured age from the current uninterrupted open finding (a resolved finding starts that clock again), repeats the live workflow-metadata reference query in the same fenced transaction, then queues the typed `workflow-stale-upload-reconciliation` intent. The outbox repeats the reference check immediately before the blob delete. Switching back to `audit` or `disabled` blocks pending stale-upload intents instead of deleting them. Unknown outbox reasons fail closed, and object keys/provider errors remain in authorized durable records rather than ordinary logs. It also owns short-lived terminal web-app action **transport** rows: these are reconnect/cancellation state, not Run recordings. The chart starts `webAppActionRetention` in `audit` mode, reports a bounded candidate gauge, and requires the same PostgreSQL fence plus a terminal/age recheck before an operator enables `enforce`. It also owns the separate P10-C Evaluation lifecycle: expired temporary replays and unreferenced dataset snapshots are observed in `audit` mode by default. Only after retained candidate evidence may an operator select `evaluationRetention.mode: enforce`; its destructive worker locks bounded recording/snapshot candidate pages, then still excludes active hosted work and failure, baseline, or manually retained replays. The audit does not replace the runtime-library cleanup command or authorize future object-store payload domains. Those domains require their own retention policy, reference adapter, protected-artifact tests, and an explicitly reviewed deletion phase.
Recording uploads and inserts are conservative exceptions to immediate
pre-commit cleanup: an import can share keys with another in-flight import,
and a failed INSERT acknowledgement may follow a commit. Failed recording writes
are not automatically replayed or immediately queued for deletion; potential
orphans remain for the reconciliation policy above. A failed upload first waits
for its other accepted uploads to settle. This does not change normal recording
retention or authorize enabling destructive reconciliation.

Outside Kubernetes, the equivalent operator commands are:

```bash
yarn studio-server:workflow-schema:migrate
yarn studio-server:workflow-schema:verify
yarn studio-server:managed-reconciliation:status
```

`managed-reconciliation:status` is a read-only managed-PostgreSQL operator command. It reports every domain, explicitly marks a fresh database as `not-started`, and otherwise reports phase, completed generation, active and last-completed object-inventory bytes, error timestamps, and aggregate finding counts. It intentionally never prints object keys, prompts, run payloads, or credentials. Run it from a control-plane environment with the same managed-storage configuration and database credentials as the API.

These commands migrate PostgreSQL schema only. They are distinct from `workflow-storage:migrate` / `workflow-storage:verify`, which copy and compare workflow data between filesystem and managed storage.

Recovery rules:

- If the hook times out or loses its database connection, inspect the retained Job logs and rerun the release after fixing connectivity. Transaction rollback plus migration ids/checksums make a retry safe.
- Do not edit migration ledger rows or change released migration SQL to bypass a checksum mismatch. Deploy a compatible image or add a new corrective migration.
- A database with a future migration version must not be served by an older image. Roll forward to a compatible image; database rollback requires an explicitly designed backward migration and should not be improvised.
- Add future schema work as a new ordered migration in `schema-migrations.ts`. Keep overlapping releases compatible with expand-and-contract changes; defer destructive contraction until old pods cannot still be running.

Useful commands:

- `yarn studio-server:dev:kubernetes-test:config`
- `yarn studio-server:dev:kubernetes-test:ps`
- `yarn studio-server:dev:kubernetes-test:logs`
- `yarn studio-server:dev:kubernetes-test:down`

Useful Minikube-specific overrides:

- `RIVET_K8S_CONTEXT=minikube`
- `RIVET_K8S_CLUSTER_PROVIDER=minikube`
- `RIVET_K8S_MINIKUBE_PROFILE=minikube`
- `RIVET_K8S_MINIKUBE_BIN=/path/to/minikube`

Helm resolution order for the local launcher and `yarn studio-server:verify:kubernetes` is:

1. `RIVET_K8S_HELM_BIN`
2. system `helm`
3. cached Helm under `.data/tools/helm/`

If none of those exist, the launcher/verification flow fails with an explicit instruction to run `yarn studio-server:setup:k8s-tools`.

## DevOps handoff map

This repo is already shaped like a Kubernetes application, but it is not the single-container sample chart shape. Treat the production deployment as a custom web/control/execution app with a co-located executor; the fourth, proxy image is retained for embedded compatibility mode:

| DevOps expectation                            | This repo                                                                                                                                                                                                                                                                                          |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Root `deploy/studio-server/images/` directory | Present. It contains four runtime images: `deploy/studio-server/images/proxy/Dockerfile`, `deploy/studio-server/images/web/Dockerfile`, `deploy/studio-server/images/api/Dockerfile`, and `deploy/studio-server/images/executor/Dockerfile`.                                                       |
| Application user `uid/gid=10001`              | Present. Runtime images and chart security contexts run workloads as `10001:10001`.                                                                                                                                                                                                                |
| Environment overlays                          | Present under [deploy/studio-server/helm/overlays](../../deploy/studio-server/helm/overlays). If your GitLab template requires `deploy/overlays`, point that wrapper at these values or copy environment overrides from here; do not replace the custom chart with a generic single-service chart. |
| Helm chart                                    | Present under [deploy/studio-server/helm](../../deploy/studio-server/helm). External mode renders `web`, singleton `backend`, scalable `execution`, ClusterIP Services, HPAs, Vault annotations, and validation guards. Embedded mode also renders proxy and Ingress resources.                    |
| CI image build                                | Current publishing is GitHub Actions at [.github/workflows/studio-server-images.yml](../../.github/workflows/studio-server-images.yml). If deploying from GitLab CI, create equivalent jobs for all four Dockerfiles or reuse the published GHCR images.                                           |
| Vault AppRole                                 | The chart uses Vault Injector annotations through `vault.role`, `vault.authPath`, `vault.secretPath`, and `vault.dotenvTemplate`. The containers source `/vault/dotenv` during startup.                                                                                                            |

Do not deploy this app with a generic one-Deployment chart unless that chart can faithfully express the workload roles and the [external gateway contract](#external-gateway-contract):

- public browser traffic enters the cluster-owned gateway (or the embedded proxy in compatibility mode)
- dashboard/editor assets come from `web`
- `/api/*`, latest workflow execution, and `/ws/latest-debugger` go to singleton `backend`
- published workflow endpoint traffic goes to scalable `execution`
- the internal editor Node executor websocket goes to the co-located executor process in the singleton `backend`

If company delivery requires a root `.gitlab-ci.yml`, treat the current GitHub workflow as the image-publish reference and the Helm values in this document as the deploy reference. The GitLab pipeline must either:

- reuse the published GHCR images and only run Helm deploy stages, or
- build and push four images, one per Dockerfile, then pass the resulting repositories and one shared tag through `images.*`

Environment-specific Vault AppRoles from CI should line up with the chart values:

- CI/deploy credentials belong in the GitLab pipeline template
- the pod runtime Vault role belongs in `vault.role`
- the Vault auth mount, when not default, belongs in `vault.authPath`
- the secret rendered into `/vault/dotenv` belongs in `vault.secretPath`

Do not use `vault.roleIdSecretName`; that value is retired and the chart rejects it during render.

## Cluster prerequisites

Have these ready before the first `helm upgrade --install`:

- a `linux/amd64` node pool, unless the API and executor images are rebuilt for another platform
- an ingress controller that supports websocket upgrades and long-lived websocket connections
- DNS for the public Rivet hostname and a TLS secret or certificate-manager integration
- a Kubernetes Secret or Vault value for the App Settings encryption key; the shared `RIVET_KEY` works only as a compatibility fallback
- managed Postgres reachable from the cluster
- the provider's PostgreSQL `max_connections` value, so `postgres.maxConnections` can describe real capacity instead of an estimate
- S3 or S3-compatible object storage reachable from the cluster
- Vault Injector installed when `vault.enabled=true`
- `metrics-server` or equivalent resource metrics if the CPU HPAs are enabled
- GHCR image-pull access, either anonymous for public images or `imagePullSecrets` for private packages

The pods need outbound network access to Postgres, object storage, Vault, and GHCR during image pulls. Only embedded-gateway mode needs in-cluster proxy DNS resolution through `env.RIVET_PROXY_RESOLVER`.

## Production handoff

The production starting point is [deploy/studio-server/helm/overlays/prod.yaml](../../deploy/studio-server/helm/overlays/prod.yaml).

Keep that shared policy provider-neutral. In an operator-owned values file,
DevOps must supply or confirm:

- exact `images.*.repository` and digests (supplied by the release command, not hand-selected tags)
- `clusterDomain` if the cluster does not use `cluster.local`
- the external gateway host, TLS, UI gate, route mapping, and trusted-header handling described above (owned outside this chart)
- Vault role, secret path, and dotenv template if Vault is used
- managed Postgres secret wiring
- `postgres.maxConnections`, `postgres.reservedConnections`, and `postgres.poolMaxPerApiPod` against the provider's actual database limit and the execution HPA maximum
- object-storage bucket, region, endpoint, and secret wiring
- `objectStorage.prefix` for workflow objects (`runtime-libraries/` remains a separate, fixed namespace)
- `auth.keySecretName` or equivalent Vault-provided `RIVET_KEY`
- `writableVolumeLimits.*` from measured workspace, workflow, app-data, and runtime-library high-water marks
- for every deployed workload, complete memory and node-ephemeral-storage request/limit pairs, or the documented temporary rationale under `resourceLimitAcknowledgements`; remove an acknowledgement as soon as its measured limit is supplied

The chart defaults deliberately use `example.invalid/...` image repositories and the templates fail validation until those placeholders are replaced. This keeps production installs from silently using stale or accidental images.

The Rivet 2 wrapper image pipeline publishes the default GitHub Container Registry repositories as:

```yaml
images:
  proxy:
    repository: ghcr.io/valerypopoff/rivet2.0-studio-server/proxy
    tag: latest
  web:
    repository: ghcr.io/valerypopoff/rivet2.0-studio-server/web
    tag: latest
  api:
    repository: ghcr.io/valerypopoff/rivet2.0-studio-server/api
    tag: latest
  executor:
    repository: ghcr.io/valerypopoff/rivet2.0-studio-server/executor
    tag: latest
```

The `rivet2.0-studio-server/*` packages are owned by this monorepo; the retired `cloud-hosted-rivet2-wrapper/*` packages are not release targets. The `latest` tag is promoted only from the current `main` head; commit-SHA and version-tag image tags are produced by the same workflow. All four images build from one monorepo commit, first publish under the attempt-isolated `candidate-<commit SHA>-<run ID>-<attempt>` tag, and receive public tags only after the complete image matrix and release gates succeed. This prevents a rerun from overwriting another candidate before its gates resolve; promotion then resolves each candidate to its immutable OCI digest. Runs for the same Git ref are serialized, and the final alias step re-reads `main`, so overlapping pushes or a delayed scheduled/manual run cannot race an older image set back onto `latest`.
Tags remain convenient for local and rehearsal installs. Production must use the promoted release manifest described below; it supplies the exact digest for every image and the chart rejects tag-only production values.
If the GHCR packages are private, configure `imagePullSecrets`; public packages should pull anonymously.

Current published image platforms:

- `proxy` and `web`: `linux/amd64` and `linux/arm64`
- `api` and `executor`: `linux/amd64`

Run the production chart on `linux/amd64` nodes unless the API and executor images are rebuilt for another platform.

### Environment values skeleton

The complete Secret-based example is under `deploy/studio-server/examples/`.
The following is an alternative **explicit Vault integration**, not a default.
Keep the filled-in environment file outside shared chart policy, for example in
ignored `artifacts/deployment/environment-values.yaml` or a private infrastructure
repository. The release command supplies images and release identity last:

```yaml
fullnameOverride: rivet

imagePullSecrets:
  # Required only when the GHCR packages are private.
  # - name: ghcr-pull-secret

gateway:
  mode: external
ingress:
  enabled: false # The cluster owner installs the gateway/Ingress separately.

vault:
  enabled: true
  role: <vault-approle-name>
  authPath: <vault-auth-path>
  secretPath: <vault-secret-data-path>
  tlsSkipVerify: false
  caSecretName: <vault-ca-secret>
  caCertPath: /vault/tls/ca.crt
  dotenvFileName: dotenv
  dotenvTemplate: |
    {{- with secret "<vault-secret-data-path>" -}}
    {{- range $key, $value := .Data.data }}
    {{ $key }}={{ $value | toJSON }}
    {{- end }}
    {{- end }}
  # Keep this small-dotenv injector bounded; do not use it for large files.
  agentResources:
    requests:
      cpu: 50m
      memory: 64Mi
      ephemeral-storage: 64Mi
    limits:
      cpu: 250m
      memory: 128Mi
      ephemeral-storage: 256Mi

postgres:
  mode: managed
  # Must equal the provider-side max_connections value.
  maxConnections: 200
  # Kept free for migration Jobs, provider administration, and incident access.
  reservedConnections: 30
  # Shared query-pool connections available to each API process.
  poolMaxPerApiPod: 10
  host: <postgres-host>
  port: 5432
  database: <postgres-database>
  username: <postgres-username>
  sslMode: require
  # If Vault is disabled, also set passwordSecretName/passwordSecretKey

objectStorage:
  endpoint: <s3-or-compatible-endpoint>
  bucket: <bucket-name>
  region: <bucket-region>
  prefix: workflows/
  forcePathStyle: false
  # If Vault is disabled, also set accessKeySecretName and secretKeySecretName

auth:
  # If Vault is disabled, set keySecretName/keySecretKey.
  # If Vault is enabled, /vault/dotenv may provide RIVET_KEY instead.
  keySecretName: ''

metrics:
  # Enable only with an internal scraper/NetworkPolicy plan.
  enabled: false
  serviceMonitor:
    enabled: false
  prometheusRule:
    enabled: false

resources:
  proxy:
    requests:
      cpu: 100m
      memory: 128Mi
  execution:
    requests:
      cpu: 500m
      memory: 1Gi
```

The migration Job validates bucket, endpoint, region, prefix, and path-style in memory, then seeds the encrypted deployment-storage settings row only if it is absent. It does not create a bootstrap settings file. The legacy combined `storageUrl` remains in the version-1 payload for older binaries, but new binaries do not infer a custom provider's region or the workflow prefix from it. The chart passes `objectStorage.prefix` into the bootstrap environment. Endpoint must be an HTTP(S) origin; prefix must be a relative path ending in `/` and cannot overlap `runtime-libraries/`. After Vault dotenv loading, Kubernetes restores chart-owned storage location, PostgreSQL target and pool limit, storage/database modes, app-settings backend, topology, and app-data root; Vault can still supply credentials such as the database password and S3 keys. A stale Vault `RIVET_DEPLOYMENT_STORAGE_URL` alongside the chart bucket fails bootstrap instead of silently redirecting older readers. Immediately after importing the authoritative PostgreSQL row, the migration Job compares its location, PostgreSQL connection, and S3 credentials with the validated Helm/Vault bootstrap values. Serving pods run the same redacted comparison at startup. Mismatches name fields but never print credentials or overwrite the row; reconcile them before rollout. Serving APIs refuse to start if the authoritative row selects filesystem storage or local-Docker PostgreSQL.

**Existing installations are not relocated by a Helm values edit.** The PostgreSQL settings row wins over bootstrap values once present. Rows saved before the explicit fields existed retain their old effective bucket, inferred region, and `workflows/` prefix; merely supplying a new `objectStorage.prefix` does not move their objects. Check the active Storage tab (read-only in Kubernetes) and the existing bucket keys before a rollout. Changing bucket or prefix requires an operator migration: quiesce writers, copy and verify all workflow objects to the new namespace, update the authoritative settings row in a controlled maintenance window, then roll every API/executor replica together. Do not use a normal Helm upgrade or App Settings save as an object migration. The API retains an established object location even if a single-host operator temporarily selects Local folders, and rejects a different location when Object storage is reselected. Region, endpoint, path-style, credential, or database connection changes also require a coordinated restart because serving processes construct clients at startup. The API rejects Storage-tab writes in replicated topology so a browser cannot make current and restarted pods disagree. The settings payload remains version 1 with optional fields for mixed-version readers. **A custom workflow prefix cannot be represented in the legacy `storageUrl`: do not roll back to an image that reads only that URL after activating a custom prefix.** The automated release rollback command does not inspect the encrypted storage row and cannot establish key-layout compatibility. Treat such a rollback as a separate storage restore: stop writers, restore the previous object namespace and settings row from verified backups, then roll out the older image. Do not run old and new readers together during a prefix migration.

There is no automated online object-location migration in this release. Do not change the bucket or prefix of a live installation until a separate, rehearsed operator procedure can copy and verify objects and update the encrypted settings row atomically with the rollout.

The chart ships baseline CPU and memory requests for every workload so CPU HPAs have a real denominator. Treat them as a starting point: load-test representative workflows, observe CPU, memory, temporary-storage use, request latency, and external-provider latency, then tune requests and HPA targets. A generic hard memory limit can kill a valid long-running workflow during a temporary peak, so the chart does not pretend that one default fits every environment.

Helm validates every chart-owned integer that becomes a runtime limit or a Kubernetes integer field from its raw value. This rejects fractional native YAML/JSON values instead of allowing Helm's `int` conversion to truncate them before the pod starts. The coverage includes hosted Evaluation quotas, published-execution admission, PostgreSQL pool/capacity values, API replica and HPA bounds, lifecycle/probe settings, schema/maintenance controls, and availability settings. Component service and database ports must also be whole TCP ports in the `1`–`65535` range. Keep these fields as ordinary whole numbers in environment overlays and generated release values; do not rely on `--set-json` or a JSON/YAML value being coerced safely.

Every chart-managed disposable writable volume is nevertheless bounded: `writableVolumeLimits` caps workspace, workflow materialization, app-data caches, and runtime-library cache storage; `tmpVolume.sizeLimit` caps `/var/tmp`, and `tmpVolume.nodeTmpSizeLimit` caps a separate `/tmp`. These prevent a single volume from growing without a bound, but their starting values are not capacity evidence or a substitute for whole-container `ephemeral-storage` limits. Both scratch volumes are ordinary node-disk-backed `emptyDir`, not RAM-backed tmpfs. The static web container has a read-only root filesystem; backend, execution, and Evaluation root filesystems remain writable pending a representative workflow/plugin compatibility gate.

For a production release, Helm requires each deployed component (`web`, `api`, combined `backend`, and `execution`, plus `proxy` only in embedded mode and `evaluation` only when enabled) to provide either both memory request/limit and both `ephemeral-storage` request/limit values, or a non-trivial component-specific explanation under `resourceLimitAcknowledgements`. `resources.api` also budgets the migration Job; `resources.executor` is reserved for the legacy startup-files compatibility path, not the current combined backend. Those values must be Kubernetes quantity strings (for example `750Mi`, `2Gi`, or `1G`); Helm rejects non-string values and common unsupported quantity forms before a release reaches the cluster, while Kubernetes remains the final admission authority. The acknowledgement is a deliberate temporary decision, not a second configuration source: Helm rejects it once the corresponding complete resource policy exists. The supplied production overlay records the current measured-limit deferral explicitly. Replace those explanations only after the [resource-sizing handoff](resource-sizing.md) has complete evidence for each active workload, not merely a passing deterministic published-route capacity gate.

The sample `service.type: NodePort` / single `service.targetPort` pattern from simple apps does not apply here. This chart creates component services internally and keeps them as `ClusterIP`. In external mode it creates no Ingress; DevOps routes to the component Services outside the chart. Only embedded mode routes a chart Ingress to the `proxy` Service.

The cluster-owned ingress must set its own body-size ceiling. If App Settings -> `Web apps` -> `Button data` is set above `100 MiB`, raise that ceiling to the same or a larger value too. In embedded mode, set the appropriate ingress-controller annotation as well; the running app cannot rewrite external ingress settings.

If you are adapting a standard single-app overlay, do not expect these sample keys to do anything until the chart explicitly supports them:

- `writableDirs`
- `sidecar`
- `probes`
- `strategy`
- `topologySpreadConstraints`
- `pdb`
- single-service `hpa`

Use this chart's existing `autoscaling.execution`, `resources.*`, `vault`, and component `service.*` values instead. `autoscaling.proxy` and chart-owned `ingress` apply only in embedded compatibility mode. Add new chart support intentionally if the cluster standard requires one of the unsupported knobs.

### Prometheus metrics and alerts

The API has an opt-in, pull-only Prometheus text endpoint at `/metrics`, exposed by the direct `api` and `execution` **ClusterIP** Services. The proxy has a separate opt-in exporter: it reads only NGINX aggregate `stub_status` counters over Pod-local loopback and exposes `/metrics` only on an internal proxy-Service port. Neither surface is routed through the public proxy listener or Ingress. API scrapes do not open PostgreSQL connections, call object storage, or create a worker; every source is collected independently, and telemetry failure cannot change workflow execution, recording persistence, readiness, or the remaining scrape data.

Enable the endpoint only after deciding how the monitoring namespace is allowed to reach those services:

```yaml
metrics:
  enabled: true
  proxyExporter:
    # Optional aggregate NGINX process counters; no routes, inputs, or IDs.
    enabled: true
  serviceMonitor:
    enabled: true
    interval: 30s
    scrapeTimeout: 10s
    # Add the label required by the installed Prometheus Operator, if any.
    additionalLabels:
      release: kube-prometheus-stack
  # Start disabled. Enable only after observing the rule thresholds in staging.
  prometheusRule:
    enabled: false
    for: 10m
    additionalLabels:
      release: kube-prometheus-stack
  # Optional ConfigMap definitions for an operator-provided Grafana importer.
  # This neither installs Grafana nor enables any scrape.
  grafanaDashboards:
    enabled: true
    additionalLabels:
      grafana_folder: Rivet
```

When `proxyExporter.enabled=true`, the chart starts the digest-pinned `nginx/nginx-prometheus-exporter` sidecar with a read-only non-root filesystem. Its memory request and limit are mandatory, so enabling observability cannot introduce an unbounded sidecar; node-ephemeral storage is intentionally not required because the sidecar has no writable filesystem. NGINX binds its `stub_status` page to `127.0.0.1:18080`, so it is reachable only within the proxy Pod; the exporter reads it over the shared Pod network namespace and uses the proxy Service's internal `metrics` port `9113`. The public listener has no `/metrics` or `/stub_status` location. Enable a matching NetworkPolicy before a monitoring namespace scrapes that Service. The exporter port and the `webAppActionRetention.retentionHours` lifecycle window are strict positive whole numbers: the chart rejects fractional values before a Pod can receive an environment value that the API would reject at startup.

`proxyExporter.enabled`, `serviceMonitor.enabled`, `prometheusRule.enabled`, and `grafanaDashboards.enabled` are independent opt-ins, and each requires `metrics.enabled=true`. The ServiceMonitor and PrometheusRule resources require the Prometheus Operator CRDs to be installed. `grafanaDashboards.enabled` creates one labeled ConfigMap containing the versioned `rivet-control-plane` and `rivet-published-execution` dashboard JSON definitions; the cluster's own Grafana sidecar or import controller must be configured to discover that label. Each dashboard uses an interactive Prometheus-datasource selector, so it does not assume a deployment-specific datasource UID. The chart does not install Grafana, make dashboards public, or enable metrics merely by rendering the ConfigMap. All values are chart-owned, so Vault or `env` cannot override the final deployment policy after the API entrypoint loads dotenv. Their interval and alert hold values accept positive Prometheus durations such as `30s`, `10m`, or `1h30m`. Minimal installations can leave the whole block disabled and do not need Prometheus, Grafana, or their CRDs.

After the monitoring stack is reachable and its labels have been checked, an operator can enable the additional failure-mode rules explicitly:

```yaml
metrics:
  enabled: true
  prometheusRule:
    enabled: true
    for: 10m
    failureModeAlerts:
      enabled: true
      postgresPoolWaiting: 1
      maintenanceStaleSeconds: 900
      outboxBlockedEntries: 1
      evaluationQueueUtilization: 0.9
    # Requires kube-state-metrics to be scraped by this Prometheus.
    clusterStateAlerts:
      enabled: true
      restartIncrease: 1
```

These opt-in rules cover PostgreSQL pool waiters, runtime-library job failures, stale fenced maintenance, blocked deletion-outbox rows, hosted-Evaluation outstanding-job saturation, and aggregate-by-namespace/profile App Settings synchronization. `clusterStateAlerts` adds proxy/execution restart, OOM-kill, and eviction rules from the standard `kube-state-metrics` series. It deliberately stays disabled unless the target Prometheus scrapes `kube-state-metrics`; Rivet does not duplicate Kubernetes state into application metrics. Enable the rules only after confirming the Prometheus Operator's namespace/pod labels and routing policy. Their defaults are conservative starting points, not a production paging policy; inject each relevant failure in staging, tune it, assign an owner, and retain the evidence before it pages anyone.

The current metric families are intentionally low-cardinality and contain no project IDs, workflow names, prompts, inputs, secrets, request IDs, or error text:

- HTTP request count and duration, labeled only by bounded route class, method, and status class;
- process liveness/readiness and the fixed health-check names;
- published execution admission decisions, active runs by public surface, draining, and forced shutdown interruptions;
- recording persistence queue depth/active write count, drops, and write failures;
- aggregate NGINX proxy connection states and total HTTP requests, with no route, status, project, workflow, request-ID, or payload labels;
- shared PostgreSQL pool totals/idle/waiting counts, read in memory without a database query;
- managed workflow/runtime-library object-storage operation count and duration, labeled only by fixed domain, operation, and success/error;
- runtime-library job activity and terminal outcome;
- control-plane maintenance attempt/success timestamps and bounded pass outcomes;
- durable deletion-outbox entries and oldest entry age by the fixed pending, claimed, and blocked states;
- managed App Settings synchronization timestamps, listener/poll state, and bounded source/outcome counters; and
- reconciliation page outcomes, returned work-item counts, durable completion/error timestamps, and open finding counts.

#### Request correlation

Each proxy template overwrites any client-provided `X-Rivet-Correlation-Id` with Nginx's `$request_id`. The API accepts the forwarded value only when the internal proxy-auth header validates; direct callers receive a generated `rvt-UUID`. The API echoes the ID in its response header, exposes it to CORS callers, adds it to sanitized graph request context, and retains it in filesystem SQLite or managed PostgreSQL recording identity. The proxy-auth header itself is never passed to graph context.

The correlation ID is a bounded diagnostic field, not a Prometheus label. Do not add it, a workflow name, prompts, input values, credentials, or error text to metrics. Executor and hosted-Evaluation structured-log/trace propagation are planned follow-up work, so today the reliable join is proxy/API log or retained recording identity rather than a distributed trace.

#### Control-plane freshness and backlog reference

These metric families are updated by the existing maintenance worker, reconciliation task, and App Settings notification/poll paths. /metrics only renders their in-process state: it does **not** query PostgreSQL, list object storage, or run a worker. The outbox snapshot is scheduled only after the outbox-drain stage completes; one snapshot per control process may be in flight, and its outcome cannot delay or change deletion behavior.

| Metric family                                                                                                                                                                                                                                                                                                                                                                              | Meaning and scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| rivet_managed_maintenance_passes_total, rivet_managed_maintenance_last_attempt_timestamp_seconds, rivet_managed_maintenance_last_success_timestamp_seconds                                                                                                                                                                                                                                 | The control API's fenced maintenance attempts. A completed pass ran every registered task and drained the outbox; failed, lease_lost, and not_owner are distinct bounded outcomes. Timestamps are process-local and reset when the pod is replaced.                                                                                                                                                                                                                                                               |
| rivet_managed_object_deletion_outbox_entries, rivet_managed_object_deletion_outbox_oldest_entry_age_seconds, rivet_managed_object_deletion_outbox_operations_total                                                                                                                                                                                                                         | Durable deletion backlog state. claimed means a pending row currently has an unexpired claim; blocked is intentionally retained for investigation. An age of 0 means that state currently has no rows, not that the outbox was never sampled.                                                                                                                                                                                                                                                                     |
| rivet_managed_reconciliation_pages_total, rivet_managed_reconciliation_returned_items_total, rivet_managed_reconciliation_scanned_object_bytes_total, rivet_managed_reconciliation_active_object_bytes, rivet_managed_reconciliation_last_completed_object_bytes, rivet_managed_reconciliation_last_completed_timestamp_seconds, rivet_managed_reconciliation_last_error_timestamp_seconds | One bounded audit page per domain. “Returned items” means keys/objects returned by workflow/runtime pages or candidate integrity rows returned by the Evaluation query. `scanned_object_bytes_total` counts only object metadata sizes from fenced, committed object-list pages; it is neither payload-download volume nor provider-billing usage, and metadata/Evaluation phases add zero. The two per-domain gauges are durable generation aggregates; the status command is the authoritative checkpoint view. |
| rivet_managed_settings_listener_connected, rivet_managed_settings_poll_in_flight, rivet_managed_settings_synchronization_total, rivet_managed_settings_last_success_timestamp_seconds, rivet_managed_settings_last_failure_timestamp_seconds                                                                                                                                               | One API process's PostgreSQL LISTEN and poll synchronization activity. A successful local poll proves that replica refreshed its revision index; it does not prove that every replica has converged.                                                                                                                                                                                                                                                                                                              |

Use the target's normal instance/Pod labels to inspect every API replica. The maintenance/outbox series normally come from profile="control"; managed App Settings series can appear on each API profile. A new or restarted pod has no maintenance-success timestamp until it completes a pass, so pair freshness queries with target availability/readiness rather than treating an absent series as a successful timestamp.

Useful starting PromQL, to be tuned from staged evidence rather than paged immediately:

```promql
# Seconds since the latest successful control-plane maintenance pass.
time() - max(rivet_managed_maintenance_last_success_timestamp_seconds{profile="control"})

# Backlog by safety state; investigate blocked rows rather than retrying them blindly.
sum by (state) (rivet_managed_object_deletion_outbox_entries{profile="control"})

# Oldest outstanding work in each nonempty state.
max by (state) (
  rivet_managed_object_deletion_outbox_oldest_entry_age_seconds{profile="control"}
  * on (state) group_left
  (rivet_managed_object_deletion_outbox_entries{profile="control"} > 0)
)

# Domain freshness and recent local App Settings synchronization failures.
time() - max by (domain) (rivet_managed_reconciliation_last_completed_timestamp_seconds{profile="control"})
sum by (profile, source) (
  increase(rivet_managed_settings_synchronization_total{outcome="failure"}[15m])
)
```

The optional rule set is a conservative starting signal for an unready execution pod, sustained enforced public-admission saturation, recording drops, and object-storage errors. Reconciliation progress/open-finding and Evaluation-retention candidate/deletion metrics are also available, but they do not yet have tuned incident rules. The proxy exporter adds bounded edge-process state, but the baseline still does not replace Kubernetes restart/OOM/eviction alerts, executor telemetry, or end-to-end correlation/tracing. Enable it without paging first, validate cardinality and overhead during the published-route load gate, then create separate control-plane and high-load execution-plane dashboards and tune thresholds from staging/production evidence. The singleton backend remains a low-volume control service, not a throughput or HA claim.

### PostgreSQL connection budget

The number of registered or occasional endpoint users does not directly determine the database size. What matters is the peak number of requests running at the same time, how long their database work takes, and how many execution pods Kubernetes may create. Slow LLM calls do not hold a PostgreSQL connection for their whole duration; the pool checks connections out only for database operations.

Each managed API process shares one query pool across workflow storage, runtime libraries, App Settings, and resumable web-app action state. `postgres.poolMaxPerApiPod` controls that pool and defaults to `10`. Each API pod may also own three dedicated `LISTEN` connections for settings invalidation, workflow cache invalidation, and web-app action coordination. The scheduler has a separate pool capped at two connections per eligible API owner; it is not part of the shared pool. The chart reserves separate headroom for migrations, provider maintenance, and emergency access.

The chart validates this worst-case formula:

```text
required connections = reservedConnections
                     + apiPods * (poolMaxPerApiPod + 3 LISTEN connections)
                     + schedulerPods * 2
                     + restoreConnections

apiPods = backend replicas + maximum execution replicas
        + legacy Evaluation pods, when enabled
        + (HA ? one surge + (replicated control ? one maintenance : zero) : zero)
schedulerPods = backend replicas + (HA ? maximum execution replicas + one surge : zero)
restoreConnections = managed restore enabled ? apiPods * 2 + 3 : zero
```

With the generic non-HA production policy and execution HPA explicitly enabled
up to ten, the budget is `30 + 11 * 13 + 2 + 25 = 200`, including managed restore.
A provider capped at 100 supports at most three execution pods with that same
30/10/restore policy: `30 + 4 * 13 + 2 + 11 = 95`. With two steady-state execution
pods and default pool settings, full HA reserves 133 connections and the ten-pod
profile reserves 101, both including their one eligible surge. These are declared
connection ceilings, not measured usage or permission to raise a shared provider's
limit. Helm refuses an unsafe combination before deployment. In particular, do
not omit the new execution-owned scheduler pools when sizing the ten-pod profile.

`postgres.maxConnections` is validation input only; Helm cannot change the provider's database setting. Confirm it on the target database or in the provider console. With sufficient privileges, the direct checks are:

```sql
SHOW max_connections;
SELECT count(*) AS open_connections FROM pg_stat_activity;
```

When increasing `autoscaling.execution.maxReplicas`, either prove the existing database budget still fits, increase provider capacity, reduce the per-pod pool only after load testing, or introduce a carefully designed connection proxy. PostgreSQL notification listeners require session semantics, so do not place them behind transaction-pooling mode without a separate direct-listener path.

### Persistence and storage

LLM Profile circuit-breaker health is part of managed operational state. Every backend and execution replica uses the shared `llm_profile_health` Postgres table; do not replace it with pod-local memory, a browser snapshot, or SQLite in a multi-replica cluster. The table stores the exact project id for efficient project-scoped listing and atomic reset, plus the serialized state used by row-locked begin/finish/renew transitions. Transitions and reset operations also share a project-scoped PostgreSQL advisory lock, which closes the new-row race between a project reset and a transition whose placeholder has not stored its project id yet.

The backend's hosted executor sidecar calls the loopback `/api/workflows/llm-profile-health` route and authenticates with the existing `RIVET_KEY`-derived proxy token. Published and latest endpoint runs plus HTTP/WebSocket web-app actions are injected directly with the managed store. No additional public Service or Ingress route is required for executor coordination.

Half-open ownership is a renewable lease. Postgres time is authoritative across replicas; renewals are monotonic, a successful probe invalidates permits from the pre-open health generation, and a stale finish after a project reset is a no-op. These guarantees depend on all replicas using the same Postgres database and applying the managed schema before serving traffic.

In Kubernetes, production should stay on managed storage:

- `workflowStorage.backend=managed`
- `runtimeLibraries.backend=managed`
- workflow metadata, publication state, recording metadata, resumable web-app action state, and runtime-library state live in managed Postgres
- workflow blobs, recording/replay blobs, and runtime-library artifacts live in object storage

Kubernetes requires `appSettings.backend=postgres`. Every App Settings domain is stored in the managed PostgreSQL `app_settings` table as an AES-256-GCM-encrypted payload with a monotonic revision. Compare-and-swap writes prevent silent administrative overwrites. PostgreSQL notifications invalidate replica caches quickly, and a five-second revision poll converges after dropped notifications. Notification failure cannot change the result of an already-committed save, and replicas acknowledge revisions only after successful repository refresh so transient failures remain retryable. Each HTTP request captures one immutable settings snapshot.

Backend and execution pods receive separate pod-local `emptyDir` app-data volumes for other reconstructible state. The control pod mounts its local volume at `/data/rivet-app` for the API and at `/home/rivet/.local/share/com.valerypopoff.rivet2` for the co-located executor. A single backend container runs both existing processes under a supervisor; it does not merge their graph runtimes or change their service ports. The executor still starts with `/app` as its working directory, matching its standalone image. API profile, process role, and listening port, plus executor port, host, and runtime-library tier, remain deployment-owned after Vault dotenv loading; a stale dotenv cannot make the API listen on a different port than the supervisor probes. The supervisor starts the API first, waits for `/readyz`, then launches the executor. It reports readiness only after the executor signals that its code workers and WebSocket listener are ready and the listener accepts connections. A child exit terminates the other process and restarts the pod. The combined container's initial CPU/memory request is the sum of the former API and executor requests; it has one shared resource limit and OOM fate. This is container-count compliance, not an expected memory reduction.

Managed mode writes neither `deployment-storage.json` nor `node-executor-proxy.json`. APIs initialize from PostgreSQL before starting managed runtime-library sync. The executor waits for the authenticated loopback `/internal/executor-runtime-config` response before accepting work; that route is restricted to the control API, loopback socket, and both service tokens, and is never a browser API. It supplies the authoritative storage snapshot at startup and refreshes proxy settings every five seconds. An unavailable initial response prevents executor startup; later refresh failures retain the last valid proxy policy. The combined image declares runtime-config protocol 1 and checks the loopback URL before launching either process; the executor also checks the API response protocol. The executor derives its LLM-profile-health and execution-environment service routes from that same verified loopback origin instead of trusting separate dotenv URLs, because those requests carry service authentication headers and can return environment values or referenced project contents. Production VM/Compose uses the same supervisor: legacy installations retain file-backed settings, while fresh/upgraded installations use selected SQLite and authenticated loopback runtime-config protocol 2. Both service URLs remain supervisor-owned across dotenv loading. The standalone executor image remains a separate release artifact for predecessor rollback and explicit standalone use. Hosted package plugins remain pod-local, reconstructible caches. The proxy mounts no app-data volume: it polls the authenticated control-plane `/internal/app-settings/proxy-config` endpoint, which returns only route prefixes, timeout/body limits, an empty legacy trusted-host list, backend kind, and a revision. Failed fetches preserve the last valid nginx config, and every candidate still passes `nginx -t` before reload.

This change removes **startup settings-file writes**, not all pod-local writes. Runtime-library caches, package preparation, temporary files, and other `emptyDir` use remain; do not describe this chart as wholly disk-write-free. Explicit standalone and legacy file-backed deployments retain their existing bootstrap behavior; supported empty local-Docker installations initialize SQLite automatically.

Published/latest workflow and web-app processes therefore share storage credentials, recording policy, endpoint auth, OAuth, runtime limits, route slugs, environment overlays, websocket overrides, and proxy settings through PostgreSQL rather than a network filesystem. Storage/database changes still require a pod rollout because backend singletons are process-scoped. Dynamic route, timeout, trusted-client, auth, recording, and environment changes propagate without a shared-volume mount. The Docker-only startup wait setting remains ignored by Kubernetes.

The managed schema also stores short-lived web-app action runs, sequenced replay/progress events, and cross-pod cancellation commands. Every API pod receives `RIVET_RUNNER_SLOT_ID` from its Kubernetes pod name. The gateway keeps the graph processor on that owning pod, renews its database lease while it is running, and uses Postgres notifications plus polling to deliver durable events/cancellation across pods. A browser reconnect can therefore land on another API pod and resume the same authorized action; a crashed or drained owner eventually emits an explicit interrupted terminal event. The database run ledger is intentionally short-lived (terminal rows are pruned after 24 hours) and separate from the long-term Run recordings artifacts. WebSocket action message limits are captured when the API process starts, so roll out API pods after raising or lowering `Settings` -> `Web apps` -> `Button data`.

Runtime-library local files are caches/workspaces, not the source of truth in managed mode. The default is `emptyDir` for execution replicas. Only set `runtimeLibraries.cache.existingClaimName` if the PVC can be mounted by every pod that needs it; with more than one `execution` replica, that usually means an RWX-capable volume. A single RWO claim reused by multiple execution pods can leave pods stuck waiting for volume attachment.

`tmpVolume` creates independent bounded `emptyDir` volumes at `/var/tmp` (default `2Gi`) and `/tmp` (default `1Gi`) for backend, execution, Evaluation, migration, web, and the optional embedded proxy. Node's `os.tmpdir()` and the API's native-I/O temporary root use `/tmp`; the migration Job explicitly stages its app data under `/var/tmp`. Keep both mounts: moving only one leaves the other on the container writable layer. Production rendering requires `tmpVolume.enabled=true`; the chart validates both sizes and reserves the `/tmp` volume name. Increase the limits only after measuring actual package-install, workflow, and migration high-water marks. Do not use the unsupported generic `writableDirs` overlay key. These mounts do not make Kubernetes disk-write-free: root writable layers for graph-capable containers, logs, and container images still use node storage. API/executor image defaults route npm and XDG caches under `/tmp`, and replicated entrypoints restore `TMPDIR`, the npm cache, and `XDG_CACHE_HOME` after loading Vault dotenv so stale secrets cannot redirect scratch. They also clear uppercase `NPM_CONFIG_CACHE`, which npm prefers over the lowercase cache setting. Hosted plugin installs pass an explicit scratch-local pnpm store; package trees and release artifacts remain in their existing app-data/runtime-library mounts. Application data is not redirected to scratch.

### Dependency export scratch

Dependency exports are separate from ordinary `/tmp` and `/var/tmp`: only the
singleton control backend mounts `/data/project-bundles`, a node-disk `emptyDir`
bounded by `writableVolumeLimits.projectBundles` (default `3Gi`). This accommodates
the default `2Gi` application scratch budget and `32Mi` free-space reserve.
These are ceilings/headroom, not preallocation: the exporter writes only the ZIP,
with no raw staging tree. Accounting follows compressed output and retained ZIPs.
Set `RIVET_PROJECT_BUNDLE_FREE_SPACE_RESERVE_BYTES` through chart `env` to tune
headroom (1 MiB to 1 GiB), and keep the volume and Pod limits consistent with budgets.
Vault dotenv cannot redirect the configured export root; chart `env` cannot
override it. Whole-Pod ephemeral-storage limits must also cover this volume.
In the default non-HA profile, exports survive container restart but not Pod
replacement; prepare them again after replacement. HA publishes completed
exports to shared object storage, so those downloads survive owner replacement.
See [project bundles](project-bundles.md#deployment-scratch-capacity).

### Gateway and public routes

In external mode, the cluster-owned gateway implements the [external gateway contract](#external-gateway-contract) and routes to these chart Services. In embedded compatibility mode, the chart-owned Ingress enters the in-chart proxy, which applies the same routing:

| Public path                                | Internal target                                       |
| ------------------------------------------ | ----------------------------------------------------- |
| `/`                                        | `web`                                                 |
| `/__rivet_web/*`                           | `web` (immutable HA frontend builds)                  |
| `/api/*` and `/ui-auth`                    | singleton `backend` API                               |
| `/workflows/*`                             | scalable `execution` API                              |
| `/workflows-latest/*`                      | singleton `backend` API                               |
| `/apps/*`                                  | scalable `execution` API                              |
| `/apps-latest/*`                           | singleton `backend` API                               |
| `/apps/*/actions/ws`                       | scalable `execution` API websocket                    |
| `/apps-latest/*/actions/ws`                | singleton `backend` API websocket                     |
| `/ws/latest-debugger`                      | singleton `backend` API websocket                     |
| `/ws/executor/internal` and `/ws/executor` | executor process in the singleton `backend` container |

Keep gateway body-size limits high enough for project import/export and keep websocket timeouts long. The tracked nginx overlay examples use `100m` body size and `86400` second read/send timeouts. In external mode, the gateway must replace the embedded proxy's authentication and trusted-header boundary before routing `/workflows` to `execution`; merely forwarding HTTP to the Service is unsafe.

For HA, external gateways must forward `/__rivet_web/*` without stripping its
build/path segments and preserve the editor's `webBuild` query parameter. The
same UI authentication boundary applies to these assets as to other frontend
files. Review this route in the actual provider gateway before activation;
local embedded-proxy verification is not provider-ingress certification.

### Published execution admission

The execution API has a per-process admission gate for product-facing graph work. It is
shared by published `/workflows/*`, trusted in-cluster `/internal/workflows/*`, published
web-app HTTP actions, and published web-app WebSocket actions. It does not apply to
`/workflows-latest/*`, `/apps-latest/*`, or editor/control traffic: those remain on the
singleton backend, which preserves protected operator capacity. WebSocket upgrades also
enforce the same API-profile split as their HTTP routes, so a direct request to a control
pod cannot bypass the execution-plane policy.

On shutdown, the execution runtime first becomes unready and rejects new public work, then sends
server.draining and closes upgraded web-app client sockets. Accepted graph runs remain owned by
the draining pod for the normal grace period; managed clients can reconnect and resume their
durable action stream through a healthy replica. Closing the client socket prevents Node's HTTP
server from waiting for an idle upgraded connection for the entire pod grace period. HTTP graph
processors are tracked separately: if they still run at the deadline, Rivet aborts them before
forcing their client connections closed, then uses the chart's reserved finalization margin to
let processor cleanup and recording finalization settle before storage is disposed.

The gate deliberately keeps **no local waiting queue**. Kubernetes may add execution pods,
but a waiting queue in every existing pod would turn a burst into unbounded latency and
memory use. Each `execution` API pod uses these typed values:

```yaml
publishedExecutionAdmission:
  # disabled | observe | enforce
  mode: disabled
  maxActiveRunsPerPod: 4
  retryAfterSeconds: 1
```

- `disabled` retains legacy admission behavior. It still rejects new published requests
  while the API is draining for shutdown.
- `observe` tracks active published graph runs and logs threshold crossings, but continues
  admitting work. Use it to collect staging load evidence without changing caller behavior.
- `enforce` rejects immediately once `maxActiveRunsPerPod` is active. A workflow or HTTP
  web-app action receives `429`, `Retry-After`, and
  `execution_capacity_exceeded`; drain returns `503` and `execution_draining`.
  A WebSocket action receives the corresponding `action.rejected` code after its protocol
  handshake. Rejected work is neither executed nor recorded, and Rivet does not retry it.

Admission event logging is edge-triggered once per saturation or drain period, so an
overload burst or a rolling shutdown cannot create its own log storm.

The generic chart default is `disabled`; the production overlay selects the conservative
initial envelope of four active runs per execution pod. With its current 2–10 execution
replica range, that is 8–40 active public graph runs. Treat this as a safety ceiling, not
proof of a production capacity target: first run the published-route staging load gate in
`observe` mode, then tune requests, limits, HPA bounds, and the enforced value from actual
provider, storage, and recording evidence. Helm owns these environment variables and
reapplies them after Vault dotenv loading, so a stale secret cannot override the deployment
policy.

### Writable-volume and pod-resource policy

`emptyDir` limits and pod resource limits solve different failure modes. The former bounds a particular disposable filesystem; the latter gives the scheduler an honest memory/node-ephemeral reservation and ceiling for the entire container. Configure both from the representative per-workload measurements in the [resource-sizing handoff](resource-sizing.md), not from the deterministic published-route gate alone or by copying starting values into production unchanged:

```yaml
writableVolumeLimits:
  workspace: 2Gi
  workflows: 2Gi
  appData: 1Gi
  runtimeLibraries: 8Gi

resources:
  execution:
    requests:
      cpu: 500m
      memory: <measured-reservation>
      ephemeral-storage: <measured-reservation>
    limits:
      memory: <measured-ceiling>
      ephemeral-storage: <measured-ceiling>
```

The backend has one resource map and one resource-limit acknowledgement for both processes. Move any old `resources.executor` override to `resources.backend`; the normal chart rejects that retired resource key rather than silently ignoring its limits. Move the old executor limit rationale to `resourceLimitAcknowledgements.backend` as well. An old acknowledgement key may remain in reused Helm values during upgrade, but it no longer authorizes the active backend. The explicit predecessor-rollback mode can still use the old executor resource override and validates only the resource maps used by that mode. The supervisor checks the shared runtime-configuration protocol at startup; no compatibility init container is rendered in the normal file-free mode. While a safe measured ceiling is not yet available, production may retain a component-specific `resourceLimitAcknowledgements.backend` or `.execution` memory/ephemeral-storage rationale. It must explain the deferral; the production chart rejects a missing/short rationale, and it also rejects a stale rationale once both request and limit are set. Do not use an acknowledgement to bypass a known safe limit.

### Health, lifecycle, and availability

The chart owns health and lifecycle policy explicitly. Do not try to override it through arbitrary dotenv keys; use the typed `lifecycle`, `rollout`, and `availability` values. API containers capture the chart-owned lifecycle values before loading Vault dotenv and reapply them afterward, so a stale secret file cannot silently change probe timing or shutdown policy.

API health endpoints have separate meanings:

- `GET /livez`: shallow process liveness. It remains `200` during a recoverable dependency outage and while the process is draining; it becomes unhealthy only after the runtime reaches its stopped state.
- `GET /readyz`: startup/drain and required-dependency readiness. It returns `503` while starting, draining, stopped, stale, or unable to use a required dependency.
- `GET /healthz`: backward-compatible alias for liveness. New probes should use `/livez` or `/readyz` according to intent.

Readiness does not open a new database/object-storage transaction for every kubelet request. Each API process refreshes a cached health snapshot in the background. The default required checks cover App Settings, workflow storage, runtime libraries, and web-app action coordination. In managed mode this includes PostgreSQL and S3-compatible object-storage checks; in filesystem mode it verifies the owned roots/cache state. Responses contain stable reason codes, check names, timestamps, and durations, but never raw dependency errors or secrets. A timed-out or draining health refresh aborts checked-out PostgreSQL probe clients and S3 `HeadBucket` requests. PostgreSQL connection acquisition is capped at 10 seconds, while S3 connection establishment is capped at 10 seconds and idle socket waits at 60 seconds; the socket limit is not a total upload-duration limit.

Managed object-storage credentials must allow the S3-compatible `HeadBucket` operation used by readiness, in addition to the object operations used by normal storage. On AWS S3 this commonly requires bucket-level `s3:ListBucket`; verify the equivalent permission for the selected provider.

Default health timing is controlled by:

```yaml
lifecycle:
  health:
    refreshSeconds: 5
    checkTimeoutSeconds: 3
    staleAfterSeconds: 20
```

Keep `staleAfterSeconds` greater than `refreshSeconds + checkTimeoutSeconds`. Short values can flap readiness during normal provider latency. The provider transport bounds are deliberately independent from the shorter readiness wait: a dependency implementation that ignores cancellation remains deduplicated until its bounded transport operation settles instead of accumulating retries. A provider-wide outage may make every execution pod unready because PostgreSQL/object storage are required to execute published work; liveness deliberately stays healthy so Kubernetes does not create a restart storm.

The non-HA composition's rendered probe contract is:

| Workload               | Container | Startup                  | Liveness                | Readiness                |
| ---------------------- | --------- | ------------------------ | ----------------------- | ------------------------ |
| `backend` StatefulSet  | `backend` | supervisor `GET /readyz` | supervisor `GET /livez` | supervisor `GET /readyz` |
| `execution` Deployment | `api`     | `GET /livez`             | `GET /livez`            | `GET /readyz`            |
| `proxy` Deployment     | `proxy`   | TCP proxy port           | TCP proxy port          | TCP proxy port           |
| `web` Deployment       | `web`     | `GET /`                  | `GET /`                 | `GET /`                  |

Startup probes tolerate cold reconciliation without letting liveness restart a valid slow boot forever. Permanent failures remain bounded by `lifecycle.probes.startup.failureThreshold` and its period.

The supervisor health listener is not exposed by a Service or public gateway. Its readiness combines the API's own `/readyz`, an executor-ready IPC signal after code-worker prewarming, and a loopback connection to the executor listener. Its liveness checks child-process state and the executor listener, without treating a PostgreSQL/S3 outage as a reason to restart the pod. The backend startup probe allows the API startup budget plus the executor's bounded configuration wait. Kubernetes still routes the API and executor through their existing Services and named ports.

Termination is coordinated across Kubernetes and the API:

- `preStopDelaySeconds` defaults to `5` to give endpoint removal time to propagate before SIGTERM. It is only propagation margin, not the application drain mechanism.
- SIGTERM immediately makes API readiness false, stops accepting new web-app actions, and closes HTTP acceptance. A concurrent initial health refresh cannot return the pod to ready.
- accepted HTTP connections and active web-app actions may finish within `shutdownGraceSeconds`, default `120`.
- cleanup is serialized and may run again after a late startup initializer settles; managed runtime-library initialization cannot start its worker once shutdown begins.
- work still active at the deadline is force-closed or persisted as interrupted; recording persistence is flushed before managed resources close.
- `terminationGracePeriodSeconds` defaults to `150` and validation requires room for shutdown grace, pre-stop delay, and a 25-second finalization margin.

Tune shutdown and pod termination values together. Longer drain windows improve completion probability but slow rollouts and node maintenance.

Every workload has an explicit rolling strategy and preferred topology spread plus pod anti-affinity. Execution defaults to `maxUnavailable: 0` and `maxSurge: 1`; the embedded proxy uses the same strategy when present. PodDisruptionBudgets are emitted only when a tier's effective minimum replica count is greater than one; production external mode protects execution, while embedded mode can also protect proxy. The singleton backend intentionally has no PDB, because a one-pod PDB would block voluntary disruption without creating high availability. Placement defaults are preferred rather than required so Minikube and small clusters remain schedulable.

`rollout.minReadySeconds` controls how long replacement web/proxy Deployment
pods must remain ready before becoming available to the rolling controller. Its
default is `0` for compatibility. Provider health-check/NEG programming can lag
Pod readiness; the isolated GKE rehearsal uses `120` seconds alongside its
separate pre-stop/drain settings. Tune and qualify both windows through the real
edge, rather than treating Kubernetes readiness alone as load-balancer health.

The non-HA backend remains a validated singleton. Do not raise that composition's
backend replica count or bypass its validation. The opt-in `ha.enabled` composition
uses separate OnDelete owners, signed incarnation-fenced editor routing and shared
coordination; see [HA rolling upgrades](archive/ha-rolling-upgrades.md). It requires its
guarded release path and qualification, not simply more replicas on the singleton
Service. Existing singleton-to-HA conversion still needs a separately reviewed
maintenance transition.

### Vault dotenv contract

Runtime images source `/vault/dotenv` at startup and also accept the Vault Injector default fallback path `/vault/secrets/<dotenvFileName>`. API and executor workloads receive the configured full dotenv; in embedded mode only, the proxy's chart-owned template writes only `RIVET_KEY` to that path.

The chart's typed dotenv contract emits `agent-pre-populate-only: "true"` and `agent-init-first: "true"`. The latter ensures the schema-migration Job and serving containers can source `/vault/dotenv` before using credentials. Vault still injects a pre-population init container even though the backend now has one running application container. If the cluster's one-container-per-pod rule also counts init containers, DevOps must supply an approved secret-delivery replacement before claiming policy compliance; do not disable Vault injection without replacing its credentials. Vault also receives explicit CPU, memory, and node-ephemeral requests and limits from `vault.agentResources` (`50m`/`64Mi`/`64Mi` requested and `250m`/`128Mi`/`256Mi` limited by default). These small bounds are intentionally separate from the long-running graph workloads, because the injected agent only renders the dotenv file. The Injector owns the shared in-memory secret volume and its standard annotations do not expose a chart-owned `sizeLimit`; do not use this dotenv contract for large rendered payloads.

`vault.annotations` remains available for extra Injector configuration, but chart-owned dotenv injection, ordering, and agent-resource annotations render afterward and take precedence over the same annotation keys. The chart validates all six `vault.agentResources` quantities as positive Kubernetes quantities whenever its typed injector is active. Helm can prove only the admission annotations; a provider-backed staging release must inspect a resulting Pod and confirm that `vault-agent-init` is first, has those resources, and rendered the expected file. See HashiCorp's [Vault Agent Injector annotation reference](https://developer.hashicorp.com/vault/docs/deploy/kubernetes/injector/annotations) before changing the injector implementation or annotation names.

When Vault is enabled, the dotenv file should provide the sensitive values that should not live directly in Helm values:

```dotenv
RIVET_KEY=<shared-random-secret>
RIVET_DEPLOYMENT_DATABASE_PASSWORD=<postgres-password>
RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID=<object-storage-access-key-id>
RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY=<object-storage-secret-access-key>
# Arbitrary provider aliases used by LLM Chat/Profile are supported too:
BILLING_OPENAI_KEY=<provider-api-key>
```

You may provide `RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING` instead of `RIVET_DEPLOYMENT_DATABASE_PASSWORD`, but keep the non-secret `postgres.host`, `postgres.database`, and `postgres.username` values in the Helm values because chart validation uses them to catch incomplete managed-storage configuration. The migration Job uses these bootstrap values to seed the encrypted deployment-storage row only when it is absent. API and execution replicas then read PostgreSQL; the editor executor receives its startup snapshot over authenticated pod-local loopback, not through a settings file.

Vault dotenv injection is the preferred place for production LLM/provider credentials. The full injected file is sourced only by backend API, execution API, and editor executor workloads, so custom credential names do not require a fixed chart template list. In embedded mode, the proxy receives a generated one-variable dotenv containing only `RIVET_KEY`; it does not receive provider credentials. Non-secret development values may use `env`, which is likewise projected into execution workloads while the embedded proxy receives only its route/resolver settings. Do not commit provider keys in Helm values. Browser access remains separately restricted by `RIVET_ENV_ALLOWLIST`; server-side availability never makes a secret browser-readable.

`RIVET_KEY` must be available to the API workloads and the separately managed trusted gateway in external mode, or to the chart proxy in embedded mode. It is used for trusted gateway-to-API identity and optional public route/UI access checks; never expose it to browsers or logs.

If Vault is disabled, create Kubernetes secrets that match the chart values. For example:

```bash
kubectl -n your-namespace create secret generic rivet-shared-key \
  --from-literal=RIVET_KEY='<shared-random-secret>'

kubectl -n your-namespace create secret generic rivet-postgres \
  --from-literal=password='<postgres-password>'

kubectl -n your-namespace create secret generic rivet-object-storage \
  --from-literal=accessKeyId='<object-storage-access-key-id>' \
  --from-literal=secretAccessKey='<object-storage-secret-access-key>'
```

Then set:

```yaml
vault:
  enabled: false

auth:
  keySecretName: rivet-shared-key
  keySecretKey: RIVET_KEY

postgres:
  passwordSecretName: rivet-postgres
  passwordSecretKey: password

objectStorage:
  accessKeySecretName: rivet-object-storage
  accessKeySecretKey: accessKeyId
  secretKeySecretName: rivet-object-storage
  secretKeySecretKey: secretAccessKey
```

Use `postgres.connectionStringSecretName` instead of the host/database/username/password tuple only if your operations standard prefers a single connection-string secret.

### App Settings key rotation

1. Back up PostgreSQL and create the new key Secret.
2. Compatibility rollout: keep the old key configured as `appSettings.encryptionKeySecretName` and expose the new key through `appSettings.previousEncryptionKeySecretName`. Wait until every old-generation pod has been replaced. All running pods can now decrypt either key, while writes still use the old key.
3. Primary-key rollout: switch `appSettings.encryptionKeySecretName` to the new key and `appSettings.previousEncryptionKeySecretName` to the old key. Wait until the migration Job, backend, and every execution replica complete a healthy rollout. Startup initializes every registered settings domain, so fallback-encrypted rows are read and rewritten with each pod's primary. During the rolling overlap, old-primary and new-primary pods may rewrite a row more than once, but both generations can decrypt it.
4. Removal rollout: only after every pod uses the new primary, remove `previousEncryptionKeySecretName`.

Never perform the primary-key swap as the first rolling step: an old pod that knows only the old key cannot decrypt a row already rewritten by a new pod. Never remove the old key before all rows have been re-encrypted. A row encrypted by an unavailable key fails startup/read explicitly; it never falls back to defaults. PostgreSQL backup and the encryption keys must be backed up separately and restored together.

Configure the App Settings backend and encryption key in environment values:

```yaml
appSettings:
  backend: postgres
  encryptionKeySecretName: rivet-app-settings
  encryptionKeySecretKey: encryptionKey
```

Create `rivet-app-settings` as a Kubernetes Secret or supply the same variable through Vault. Prefer a dedicated random secret of at least 32 characters. If no dedicated key is configured, the API falls back to `RIVET_KEY` for compatibility; do not rotate that shared key casually when it is also the only settings decryption key.

For a one-time upgrade from a chart release that used the shared app-data PVC, keep the old claim provisioned and add:

```yaml
appSettings:
  legacyImport:
    existingClaimName: rivet-app-data
```

Only the migration Job mounts that claim, read-only. Each JSON domain seeds PostgreSQL only when its row is absent. Legacy files are considered independently, so a partial old claim cannot discard candidate bootstrap settings for domains it does not contain; unusable legacy entries are ignored with a warning. Rerunning the hook therefore cannot replace newer database settings. Keep the old claim intact through the rollback window, then remove `legacyImport.existingClaimName` in a later release. A rollback to an old image can read the old PVC but cannot see settings changed after database cutover; take a PostgreSQL backup before upgrade and avoid changing settings until rollback acceptance is complete.

### Immutable production release and rollback

Do not deploy the production overlay with ad hoc image tags or a raw `helm upgrade`. A successful **Build Images** workflow retains one promoted Studio Server release manifest. It binds the source commit, a canonical digest of the complete Helm chart, managed-workflow schema contract, CI run, the exact OCI digest for proxy, web, API, and executor, and one canonical predecessor release. The production chart retains the promoted manifest's own semantic digest in its release-identity ConfigMap, rejects incomplete identity, and the deployment command rejects a manifest whose chart contents do not match the checked-out chart.

Promoted manifests are published to `ghcr.io/valerypopoff/rivet2.0-studio-server/release-manifest` under `manifest-<canonical-sha256>` tags. The publisher rejects a tag that does not equal the manifest's semantic digest and refuses to overwrite different content. The `production` retag command first pulls and validates that exact promoted artifact, requires the source and destination to use the same repository, and permits only the `production` destination. It retags the acknowledged immutable registry digest, not the source tag: a tag change after validation cannot substitute another artifact. The pointer advances only after repository/image gates pass, the candidate's predecessor is rechecked, its immutable manifest artifact is published, and the complete runtime image set is promoted. Treat the content-derived tags as permanent release evidence and exclude them from registry cleanup. The 90-day GitHub Actions artifact is a convenient downloadable copy, not the durable authority.

First publication treats only an explicit missing-manifest response as permission
to create a new content-addressed tag. Docker's containerd-style
`failed to resolve reference "<reference>": <reference>: not found` is supported
only when both references match the requested registry tag exactly. Bare
`not found`, unrelated references, credential-helper errors, authentication
denials, transport failures and mixed diagnostics are not absence evidence.
The image-inspection bootstrap path supplies the same expected identity. A
repeat after a lost publish acknowledgement pulls and validates existing content
instead of rebuilding it; different content is still rejected before any push.
Publication regressions exercise this whole sequence through the real publisher
with a Docker-command stand-in, without writing to GHCR or advancing production.

For ordinary deployment, `--manifest` is optional. The command pulls
`ghcr.io/valerypopoff/rivet2.0-studio-server/release-manifest:production` with Docker,
resolves this pull's acknowledged registry digest to an immutable local image ID,
and extracts the manifest with `docker create`/`docker cp` without starting the
artifact container. A concurrent promotion cannot change that selection. Docker
and registry access (including `docker login ghcr.io` when required) are needed;
a production release must already have been promoted by CI, even for a first
installation. A missing pointer, failed authentication/network request, invalid
or candidate manifest fails closed: there is no cached or mutable-tag fallback.
Extraction first copies into a private temporary directory. Only a regular
manifest file of at most 1 MiB is accepted; symlinks and directories are rejected
before reading or publishing output. Publication uses exclusive file creation,
so a concurrently created output is not overwritten or deleted on failure.
Temporary containers receive unique owned names before creation is dispatched,
so cleanup can target them even if the create acknowledgement is lost. Their
anonymous volumes and extraction/selection directories are removed on success/failure.
Cleanup errors remain visible alongside the original extraction error, including
Docker transport failures; failed cleanup
cannot be reported as successful deployment or advance the production pointer.

The command prints the selected `source.sha` and semantic manifest digest. Check
out that exact commit if it differs from `HEAD`; the launcher never changes Git
state. Selection, promoted-manifest validation, source/clean-checkout/chart and
schema/image validation all precede cluster changes, including generated Secrets.
The same selection and validation apply to `--dry-run`, which does not mutate the
cluster. Validated evidence is retained as `release-manifest.json` and
`release-selection.json` under `artifacts/kubernetes-production-release/<release>/`;
the latter records automatic pointer, registry digest and local image identity,
or the explicit input path, plus source commit and semantic manifest digest.
An explicit input pin is not rewritten by selection diagnostics, including Windows
case aliases. If its filename is `release-selection.json` in the diagnostic
directory, metadata uses `release-selection-metadata.json` instead.

For a reproducible deployment, supply `--manifest <path>` to pin a previously
validated release. Explicit manifests bypass registry retrieval entirely and
remain supported for offline preflight. A downloadable copy is also available
from the successful Build Images workflow. `--rollback-to` always requires an
explicit `--manifest` identifying the failed release; the current production
pointer must never infer it. Both manifest commands and the deployment command
reject paths outside this checkout; the deployment command also rejects a
different Git `HEAD`, tracked local modifications, or chart contents. Untracked
environment values and generated diagnostics remain allowed. Keep environment
values limited to cluster-specific configuration and secret references; do not
put `images.*`, `release.*`, or `workflowSchema.compatibility.*` in them.

#### One-time release-lineage cutover

The **Build Images** workflow normally performs the format-2 lineage cutover without operator work. When the durable `production` pointer is absent, it first inspects all four promoted `latest` images. A partially present image set fails closed. For a complete image set, the workflow searches this repository's non-expired promoted-manifest artifacts from `main`, rejects fork-owned run evidence, validates each candidate manifest, and cross-checks its source repository, ref, and commit against the artifact run. It accepts a manifest only when its proxy, web, API, and executor repositories and immutable digests also exactly match the promoted images. It republishes that content-addressed manifest, advances the durable pointer, and binds the new candidate to it as its predecessor.

The next candidate can therefore read a version-1 promoted predecessor and write a version-2 lineage manifest. Legacy manifests remain deployable and usable as a first predecessor, but a failed legacy release cannot itself authorize automated forward rollback because it has no predecessor record.

Recovery stages downloaded manifests in a unique directory beneath the checkout's
`artifacts/` directory and removes it on exit.
Both manifest validation and OCI publication intentionally reject input paths
outside the checkout. Using `$RUNNER_TEMP` for recovery would make every otherwise
valid downloaded manifest fail validation; do not relax the CLI's path boundary
to accommodate an external staging directory. Promoted-image inspection must
also distinguish an absent registry tag from authentication or transport errors:
only genuine absence can contribute to an automatic first-install bootstrap.

If the complete legacy image set has no retained matching manifest, automatic recovery cannot prove a rollback target and still fails closed. Only that exceptional case requires a manual **Build Images** dispatch with `allow_release_lineage_bootstrap`, after explicitly accepting that the transition has no automated rollback to the pre-lineage image set. A true initial installation with neither promoted images nor a manifest pointer bootstraps automatically. Registry/API failures and partial promoted image sets are never treated as an empty registry.

For an installation last released by a workflow that never generated release
manifests, retrying a push cannot create the missing predecessor evidence. Check
the last successful run's artifacts and workflow revision first; candidate image
tags, build records, and Kubernetes gate reports are not promoted manifests.
After accepting the one-time rollback limitation, open GitHub Actions **Build
Images**, select **Run workflow** on `main`, and enable
`allow_release_lineage_bootstrap`. Leave unrelated staging/provider options at
their defaults. Rerunning the failed push does not enable this manual-only input.
The failed job writes the same instructions and a direct **Build Images** link to
its GitHub job summary, because another push cannot recreate missing historical
source, chart, schema, and image-set evidence.
The successful release creates the durable `production` manifest pointer, which
later releases use normally. This input starts release history; it does not
disable verification gates or alter an already-running deployment.

First render exactly what would be installed. This changes no cluster state and retains the rendered manifest plus values under `artifacts/kubernetes-production-release/<release>/`:

```bash
yarn studio-server:kubernetes:release -- \
  --values path/to/environment-values.yaml \
  --context your-context \
  --release rivet \
  --namespace your-namespace \
  --dry-run
```

After reviewing the generated artifacts, deploy with the explicit release-name confirmation:

```bash
yarn studio-server:kubernetes:release -- \
  --values path/to/environment-values.yaml \
  --context your-context \
  --release rivet \
  --namespace your-namespace \
  --confirm rivet
```

The command always layers `deploy/studio-server/helm/overlays/prod.yaml`, then the environment values, then generated digest-pinned manifest values. It runs Helm lint/template preflight, captures release history, and uses `helm upgrade --install --wait --wait-for-jobs --timeout 15m` for a normal release. It deliberately does **not** add `--atomic`: once the pre-upgrade migration Job commits, automatically restoring an older workload would leave that workload pointed at a newer database schema. On failure, inspect the saved history, rendered values, and migration diagnostics; repair forward or use the explicit forward rollback below. The forward-rollback command may use `--atomic` because it disables the migration Job and does not change the database schema.

Never use ordinary `helm rollback` after a migration Job may have committed. To restore the exact tested predecessor image set while deliberately preserving the newer database schema, use a **forward rollback**. It succeeds only when the target promoted manifest's canonical digest, source/schema summary, and four image digests reproduce the failed release's predecessor reference, and the failed release also declares that predecessor schema compatible:

```bash
yarn studio-server:kubernetes:release -- \
  --manifest artifacts/releases/<failed-run-id>/release-manifest.json \
  --rollback-to artifacts/releases/<previous-run-id>/release-manifest.json \
  --values path/to/environment-values.yaml \
  --context your-context \
  --release rivet \
  --namespace your-namespace \
  --confirm rivet
```

That operation disables the schema-migration Job, uses the predecessor's immutable images, and widens only that API's verify-only schema upper bound to the candidate schema version. A sibling, older ancestor, modified manifest, bootstrap release, or lineage-less failed release is rejected even when its schema number falls in the broad compatibility interval. If the command rejects either identity or schema compatibility, do not force Helm rollback: use a forward repair release or the provider-backed database restore procedure.

The forward-rollback values also enable `compatibility.legacyStartupSettingsFiles` for predecessor images that still require their pod-local startup projections. That emergency mode restores the predecessor's separate API and executor containers; older API images have no combined-backend supervisor. It temporarily uses the API resource request for each container. Normal releases set the switch to `false`, run one backend application container, and write neither settings file. The compatibility switch is not an operator storage mode and must not be enabled on an ordinary release. The predecessor images still cannot read a newly activated custom workflow prefix; use the separate verified storage-restore procedure for that case.

With release name `rivet`, the default Kubernetes object names are prefixed as `rivet-rivet-*` because the chart name is also `rivet`. Set `fullnameOverride: rivet` in the environment values if the desired object prefix is just `rivet-*`.

### First deploy checks

After install or upgrade, check the rollout from the cluster side before opening the browser (adjust the example object prefix if `fullnameOverride` differs):

```bash
kubectl -n your-namespace get pods,svc
kubectl -n your-namespace rollout status deployment/rivet-web
kubectl -n your-namespace rollout status deployment/rivet-execution
kubectl -n your-namespace rollout status statefulset/rivet-backend
```

If Helm stops on the schema hook, inspect the retained Job before retrying:

```bash
kubectl -n your-namespace get jobs -l app.kubernetes.io/component=workflow-schema-migration
kubectl -n your-namespace logs job/<release>-rivet-workflow-schema-migration
```

In external mode, verify the DevOps-owned HTTPS gateway, including the expected authentication challenge and a public 404 for `/internal/workflows/<published-endpoint>`. The gateway may be outside this release or namespace; do not expect a chart Ingress or proxy Service. In embedded mode only, port-forward the proxy Service:

```bash
kubectl -n your-namespace port-forward svc/rivet-proxy 8080:80
curl -i http://127.0.0.1:8080/
```

If server UI auth is disabled with `env.RIVET_SERVER_UI_AUTH_MODE: "none"` or the verified client IP matches `Settings` -> `General` -> `Trusted clients`, `/api/config` should be reachable through the selected gateway directly (the examples below use the embedded proxy's local port-forward; substitute the public HTTPS origin in external mode):

```bash
curl -i http://127.0.0.1:8080/api/config
```

If server UI auth is in key mode for the forwarded host, authenticate first and reuse the cookie:

```bash
curl -i -c rivet-cookies.txt \
  -H 'Content-Type: application/json' \
  -d '{"key":"<RIVET_KEY>"}' \
  http://127.0.0.1:8080/__rivet_auth

curl -i -b rivet-cookies.txt http://127.0.0.1:8080/api/config
```

If server UI auth should use OAuth, do not provide retired `RIVET_SERVER_UI_OAUTH_*` env values. Instead:

1. First deploy with `RIVET_SERVER_UI_AUTH_MODE=none` or `key`.
2. Open `Settings` -> `OAuth` and save the shared OAuth provider settings and session policy.
3. Open `Settings` -> `Rivet Server UI access` and save `Server UI admin emails`.
4. Register `https://<public-host>/__rivet_auth/oauth/callback` with the provider for the server UI callback. If web-app OAuth is also enabled, register the app callback path configured in the same OAuth tab, usually `https://<public-host>/apps/auth/callback`.
5. Change deployment env to `RIVET_SERVER_UI_AUTH_MODE=oauth` and roll out the backend API so the mode env is re-read.

For a new GitOps install, bootstrap the server UI with `RIVET_SERVER_UI_AUTH_MODE=none` or `key`, then save OAuth and admin-email settings through the authenticated UI before switching the deployment mode to `oauth`. Do not insert plaintext JSON into `app_settings`; payload encryption and revisioning are application-owned. An upgrade may instead use the one-time read-only legacy PVC import described above.

Public workflow execution routes require `Authorization: Bearer <RIVET_KEY>` when `Settings` -> `Endpoints` -> `Access control` is enabled. It is enabled by default and stored in the encrypted workflow-endpoint-auth settings domain.

Web-app routes under `/apps/*` and `/apps-latest/*` follow the persisted `Settings` -> `Web apps` -> `Auth` mode:

- `Key` is the default. Visitors enter the Rivet key before opening web apps.
- `OAuth` redirects web-app page visitors through the configured OAuth provider, returns them to the originally requested app URL after callback, and then checks the per-web-app allowed-email list stored in Project Settings. The allowlist is fail-closed: leave it empty only when nobody should be able to open that app yet.
- `No gate` leaves web-app routes open at the API layer and should only be used behind an external access-control layer.

Verified clients listed in `Settings` -> `General` -> `Trusted clients` bypass web-app auth in every mode. See [Trusted clients](trusted-clients.md): configure forwarding proxy CIDRs separately and never authorize clients from Host headers. OAuth provider/session settings and trusted clients are encrypted App Settings rows; per-web-app email allowlists remain publication metadata. External OAuth URLs must use HTTPS, local dummy OAuth is development-only, and profile debug logging should stay off because it can expose profile data. Keep `RIVET_CORS_ALLOWED_ORIGINS` empty unless a known external browser origin needs direct API access. The proxy receives only non-secret route/timeout settings, not the bypass policy and keeps `RIVET_TRUST_INCOMING_FORWARDED_HEADERS=false` unless a trusted ingress rewrites forwarded headers.

If an ingress or gateway rewrites the upstream `Host` or terminates TLS before the Rivet proxy and the API must see the original public host/scheme, configure that ingress to strip any client-supplied `X-Forwarded-Host` / `X-Forwarded-Proto` headers and write its own trusted values, then set `env.RIVET_TRUST_INCOMING_FORWARDED_HEADERS: "true"`. Leave it false for directly internet-facing proxies or untrusted ingress chains. The effective host/proto feed OAuth callback construction, same-origin web-app action checks, client trust, server UI cookie security, and `/api/config` browser URLs.

Hosted browser Node executor and latest-debugger defaults are normalized to the
editor page's current origin when `/api/config` marks them as automatic. Direct
HTTPS ingress therefore keeps `wss` on the public hostname and port even if the
TLS terminator exposes an HTTP/internal service origin upstream. Explicit saved
WebSocket overrides keep their own authority, path and query. This browser-only
normalization does not change the proxy's authenticated upgrade routes, pod
services, internal workflow URLs, OAuth callback construction, cookie policy or
forwarded-header trust. Keep the ingress trust configuration above correct for
those other server-side policies; browser URL normalization is not a substitute.
No new Helm value or environment variable is required for this behavior.

If `fullnameOverride` is not set, replace `rivet-*` with the rendered object names from `kubectl get`.

Common first-deploy failure patterns:

- `ImagePullBackOff`: check GHCR visibility, tag names, and `imagePullSecrets`
- `Pending`: check image pulls, runtime-library cache PVC attachment when configured, and any optional legacy-import PVC; normal App Settings no longer require a shared claim
- Vault injector never creates `/vault/dotenv`, or a chart init container starts before it exists: check `vault.role`, `vault.authPath`, `vault.secretPath`, Vault auth policy, Injector installation, and the mutated Pod's first `vault-agent-init` container plus its `vault.agentResources` reservations
- API pods crash during startup: check Postgres connection values, object-storage credentials, and whether the secret keys match the names in `postgres.*`, `objectStorage.*`, or `/vault/dotenv`
- HPA shows missing metrics: install/fix `metrics-server` and set CPU requests for `resources.proxy` and `resources.execution`
- Helm reports `PostgreSQL capacity is too small`: confirm the provider's actual `max_connections`, then adjust provider capacity, execution `maxReplicas`, or `postgres.poolMaxPerApiPod`; do not raise `postgres.maxConnections` only to silence validation
- browser loads but websockets disconnect through ingress: check websocket upgrade support and long read/send timeout annotations on the ingress controller

The production contract today is:

- `workflowStorage.backend=managed`
- `runtimeLibraries.backend=managed`
- `gateway.mode=external`; there is no chart proxy replica in production
- `replicaCount.web=1`
- `replicaCount.backend=1`
- `replicaCount.execution=2`
- `autoscaling.proxy.enabled=false`
- `autoscaling.web.enabled=false`
- `autoscaling.backend.enabled=false`
- `autoscaling.execution.enabled=true`
- `autoscaling.execution.maxReplicas=10`
- `postgres.maxConnections=200`, `postgres.reservedConnections=30`, and `postgres.poolMaxPerApiPod=10`, which budget 200 worst-case connections for the generic non-HA policy with one backend, ten execution pods, scheduler and managed restore
- `env.RIVET_PUBLISHED_WORKFLOWS_BASE_PATH=/workflows`
- `env.RIVET_LATEST_WORKFLOWS_BASE_PATH=/workflows-latest`
- `env.RIVET_PUBLISHED_APPS_BASE_PATH=/apps`
- `env.RIVET_LATEST_APPS_BASE_PATH=/apps-latest`
- `/ws/latest-debugger` is enabled by default for latest workflow and latest web-app action debugging; set `env.RIVET_ENABLE_LATEST_REMOTE_DEBUGGER=false` only for deployments that intentionally forbid this hosted debugger websocket
- `appSettings.backend=postgres` is required; no shared app-data PVC or RWX storage class is required for App Settings
- storage/database, routes, trusted clients, endpoint/web-app auth, OAuth, runtime limits, recording policy, environment overlays, websocket overrides, and executor proxy settings are persisted as encrypted PostgreSQL App Settings. Storage changes require pod rollout; dynamic non-startup settings propagate by revision notification/polling. The external gateway does not consume this projection; coordinate route changes with DevOps. The embedded proxy consumes only the authenticated non-secret projection and has no app-data mount
- `clusterDomain=cluster.local` unless the cluster DNS suffix is different
- `env.RIVET_PROXY_RESOLVER` is needed only in embedded mode for in-cluster nginx DNS resolution
- control-plane runtime-library reporting should stay at `RIVET_RUNTIME_LIBRARIES_REPLICA_TIER=none` with the job worker enabled there
- execution-plane runtime-library reporting should stay at `RIVET_RUNTIME_LIBRARIES_REPLICA_TIER=endpoint` with `RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED=false`
- executor runtime-library reporting should stay at `RIVET_RUNTIME_LIBRARIES_REPLICA_TIER=editor`
- the cluster-owned gateway and `execution` scale independently; in embedded mode the proxy has its own HPA
- baseline resource requests are defined for every workload; tune them from production-like load tests before treating the HPA thresholds as final

Chart-maintainer note:

- backend/execution chart reuse is intentionally shallow
- shared env and pod fragments live in `_env.tpl` and `_pod.tpl`
- backend and execution pods use independent `emptyDir` app-data volumes for other local caches; the managed storage and executor-proxy settings are not projected into them
- `web` remains mostly explicit so rendered pod shape stays operator-readable; the embedded proxy templates are isolated behind `gateway.mode`

## Repo-local verification

Run this before handing the repo to DevOps:

```bash
yarn studio-server:verify:kubernetes
```

That command proves:

- automatic/explicit promoted-manifest selection, immutable extraction, fail-closed
  preflight, cleanup, diagnostic pinning and explicit failed-release rollback rules
- the local rehearsal values path still renders cleanly
- the static Kubernetes contract tests still pass
- the production overlay still lint-renders with concrete image repository overrides

For a live-cluster local check, also run:

```bash
yarn studio-server:dev:kubernetes-test
```

Then validate the local embedded-mode rehearsal:

- the proxy URL opens successfully
- `/api/config` returns the expected published/latest base paths
- published workflow runs succeed through the scaled `execution` Deployment
- latest workflow runs and latest web-app action runs still debug through the singleton `backend`

## Operator checklist

For opt-in automatic execution **scale-down**, see
[drain-aware runtime autoscaling](runtime-autoscaling.md). It replaces execution
HPA with one independent controller; the compact layout is seven baseline pods
including that controller. Old HA receipts do not qualify it for production.

- scale `execution` for endpoint demand
- have DevOps keep the external gateway redundant; embedded installations must keep their proxy redundant
- keep `web` fixed at `1` unless real dashboard traffic becomes significant
- keep the control plane conservative and do not scale `backend`
- do not couple gateway and `execution` replica counts mechanically; let each tier scale for its own pressure
- keep `postgres.maxConnections` equal to the real provider limit and re-check the rendered connection formula whenever execution `maxReplicas` or the per-pod pool changes
- load-test and tune the chart's baseline CPU and memory requests before treating HPA behavior as production-ready
- supply the same `RIVET_KEY` to the API workloads and only to the trusted gateway component that derives and injects the proxy-auth token; never expose it to browsers or logs
- route `${RIVET_LATEST_WORKFLOWS_BASE_PATH}`, `${RIVET_LATEST_APPS_BASE_PATH}`, and `/ws/latest-debugger` to the singleton control plane
- route `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH}` and `${RIVET_PUBLISHED_APPS_BASE_PATH}` to the execution plane
- keep runtime-library job ownership on the singleton control plane and keep execution replicas in sync-only mode
- treat the local launcher as a rehearsal wrapper around the real chart, not a separate deployment contract
