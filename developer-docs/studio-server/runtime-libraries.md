# Runtime Libraries

Managed runtime libraries let hosted Rivet `Code` nodes `require()` packages that are not baked into the base images.

The dashboard exposes this through `Settings` -> `Runtime libraries`.

## Managed Code node execution

The API's `runtime-libraries/managed-code-runner.ts` resolves dependencies
from the execution's immutable runtime snapshot. An activation changes the
release available to new runs. Live runs keep their physical release and
module instances. Clearing their CommonJS cache on activation would violate
that guarantee. Keep resolution and bootstrap costs separate from the time
spent evaluating user code.

Run the focused regression suite after changing these boundaries.

```sh
yarn workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/managed-code-runner.test.ts
```

## Ownership and job observation

Legacy-backup restore reuses the managed npm installer in a private preparation
tree before destructive confirmation. Native releases use the archived npm lock
to reinstall target-platform optional binaries without running archive/dependency
scripts or exposing server secrets; portable releases remain byte-preserving.
The prepared tree is fingerprinted, retained for retries and bound to OS/CPU,
Node ABI/version and libc identity. See
[restore preparation](./vm-to-managed-migration.md#target-platform-runtime-preparation)
for supported lock sources, memory/disk limits and recovery behavior.

`RuntimeLibraryServices` owns one lazily constructed backend. Drain rejects new
construction but retains an existing backend for accepted work; failed disposal
keeps that backend fenced and permits cleanup retry. Server composition registers
its disposal before app-settings closure. Drain fences admission on the existing
backend as well as new construction. Terminal UI status is not a cleanup
acknowledgement. Managed disposal preserves failed cleanup for retry,
without admitting new jobs. Repeated pool lease releases share the same close
promise and cannot hide a failed or still-pending database close.

The backend exposes `subscribeJob`, not Express response objects. Managed jobs
use a single-flight polling observer. `routes/runtime-library-job-stream.ts` owns SSE framing, initial lookup,
read/subscribe-gap reconciliation, keepalive and connection cleanup. Disconnect,
revocation and an actual stalled connection unsubscribe only the observation,
never the durable job. A false `Response.write()` result means the chunk was
accepted: pause until `drain`, then resume at the next log cursor. While blocked,
retain only the latest job snapshot, suppress keepalives, and do not queue
serialized events. Terminal delivery also waits for drain without duplicating
`done`. A connection that does not drain within 30 seconds is destroyed; drain,
disconnect and completion remove the stall timer and listeners.
Pending reads and observer failures cannot update a closed connection.

Managed forced disposal fences new claims, terminates both existing and late-registered
install processes, and awaits the worker's accepted job and outstanding heartbeat
before releasing its database lease. Heartbeat writes are single-flight. On
Windows, cancellation terminates the owned command process tree rather than
only `cmd.exe`; otherwise npm retains the output pipes and the job cannot finish.
Process-tree termination failures are logged, not treated as confirmed exit.

Graceful retirement is separate from forced disposal. `beginDrain()` fences new
job submission and claims, but a managed worker continues heartbeating an accepted
job, including a claim already in flight. `drainAcceptedWork()` awaits initialization,
accepted work, outstanding heartbeat writes and outcome persistence without killing
the installer or closing its store. Read/observation paths and accepted execution
preparation retain the existing managed owner. The API shutdown path now includes
this drain in its existing grace period before disposal; an ordinary SIGTERM still
has a finite deadline and is **not** a no-loss rolling-upgrade guarantee. A planned
retirement must await the acknowledgement before terminating the pod.

Planned worker retirement also rejects unresolved claim, activation or failure-
handling evidence after its process promise settles. An empty active-work count
is not an outcome acknowledgement. Forced disposal retains its existing resource-
closure behavior and never invents or retries the unknown result; operators must
reconcile uncertain work before certifying a planned replacement.
If a claim transaction cannot roll back, its connection is discarded rather than
returned to the pool, while the original claim error is preserved. A lost claim
acknowledgement never invokes the installer and cannot produce a drained result.

Native log notifications advance an observation cursor and read only the new
tail. They must not rescan retained history on every append; otherwise long
installation logs turn observation into quadratic work.

## Backend modes

Every supported installation uses the managed backend, including local
PostgreSQL/MinIO development. APIs start
synchronization from the authoritative PostgreSQL settings row. The editor
executor receives its configuration over authenticated loopback.

The backend stores:

- release metadata, activation state, and job state in Postgres
- immutable release artifacts in object storage
- immutable `cache-<UUID>/` directories under `RIVET_RUNTIME_LIBRARIES_ROOT` as local extracted caches

Managed mode reuses the same database and object-storage connection settings as
managed workflow storage and uses the fixed object key prefix `runtime-libraries/`.
Workflows and runtime libraries always use these managed services together.

## Backend wiring

The runtime-library backend is still selected once per process in
`packages/studio-server-api/src/runtime-libraries/backend.ts`:

- `managed` creates `ManagedRuntimeLibrariesBackend`

That managed facade keeps the supported runtime modes visible instead of hiding them:

- `managed/backend.ts` owns lifecycle, chooses whether this process is worker-enabled or sync-only, and preserves the public API surface
- `managed/context.ts` owns the shared Postgres/blob-store/local-cache/process identity dependencies
- `managed/job-store.ts` owns job persistence, job-log appends, heartbeats, and cancellation flags
- `job-observation.ts` owns backend-neutral polling observation
- `routes/runtime-library-job-stream.ts` owns SSE framing and termination semantics
- `managed/job-worker.ts` owns claim/heartbeat/recovery loops for worker-enabled processes
- `managed/artifact-activation.ts` owns build-upload-activate-finalize sequencing
- `managed/process-registry.ts` owns in-flight child-process tracking and termination
- `managed/replica-status.ts` owns stale-replica cleanup helpers
- `managed/cleanup.ts` remains the separate audit/prune orchestrator for historical releases, jobs, and orphaned artifacts

Managed schema initialization retains its existing session advisory lock to
serialize initializers. Inside the DDL transaction it takes the jobs table's
strongest required lock before creating indexes or applying idempotent ALTERs.
The advisory lock alone does not serialize ordinary job claims: taking a weaker
index lock first can deadlock against a claim upgrading RowShare to RowExclusive
while startup upgrades to AccessExclusive. Claims remain owned by `job-store.ts`;
there is no second queue or automatic replay. A real PostgreSQL lock-upgrade
regression runs in the existing managed migration integration lane, inside a
unique temporary schema, and never modifies installation jobs.

App Settings -> `Storage` shows the provisioned PostgreSQL connection/SSL mode and
S3-compatible location, with secret values hidden. It is read-only. Launchers
provision local services or select external services before startup; changing
an existing installation requires the coordinated operator procedure. There is
no file or SQLite fallback. The object key prefix stays `runtime-libraries/`.

Still-env-owned runtime-library process tuning:

- optional runtime-library sync tuning:
  - `RIVET_RUNTIME_LIBRARIES_SYNC_POLL_INTERVAL_MS`
- optional replica-status retention tuning:
  - `RIVET_RUNTIME_LIBRARIES_REPLICA_STATUS_RETENTION_MS`
  - `RIVET_RUNTIME_LIBRARIES_REPLICA_STATUS_CLEANUP_INTERVAL_MS`
- explicit process role for readiness reporting:
  - `RIVET_RUNTIME_PROCESS_ROLE=api|executor`
- explicit split-topology readiness tier override:
  - `RIVET_RUNTIME_LIBRARIES_REPLICA_TIER=endpoint|editor|none`
- explicit per-process job-worker ownership override:
  - `RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED=true|false`

The official API and executor images set `RIVET_RUNTIME_PROCESS_ROLE` automatically.
Custom launches should set it explicitly in managed storage so replica-readiness
reporting lands in the correct tier.

Default inference rules when you do not override the topology envs:

- `RIVET_RUNTIME_PROCESS_ROLE=api` defaults `RIVET_RUNTIME_LIBRARIES_REPLICA_TIER` to `endpoint`
- `RIVET_RUNTIME_PROCESS_ROLE=executor` defaults `RIVET_RUNTIME_LIBRARIES_REPLICA_TIER` to `editor`
- `RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED` defaults to `true`

Supported launchers assign the API profile and runtime-library tier explicitly.
Execution API replicas report `Endpoint execution`; the co-located editor
executor reports `Editor`. Local development follows the same role separation.

The current chart split uses the runtime-library topology envs like this:

- control-plane `api`
  - `RIVET_RUNTIME_PROCESS_ROLE=api`
  - `RIVET_RUNTIME_LIBRARIES_REPLICA_TIER=none`
  - `RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED=true`
- execution-plane `api`
  - `RIVET_RUNTIME_PROCESS_ROLE=api`
  - `RIVET_RUNTIME_LIBRARIES_REPLICA_TIER=endpoint`
  - `RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED=false`
- `executor`
  - `RIVET_RUNTIME_PROCESS_ROLE=executor`
  - `RIVET_RUNTIME_LIBRARIES_REPLICA_TIER=editor`

Default replica-status retention policy:

- `Local Docker Postgres`
  - retain stale replica rows for `24h`
  - run background stale-row cleanup every `15m`
- `Managed Postgres`
  - retain stale replica rows for `15m`
  - run background stale-row cleanup every `5m`

Retired storage aliases such as `RIVET_WORKFLOWS_STORAGE_*`, `RIVET_OBJECT_STORAGE_*`,
and `RIVET_STORAGE_BACKEND` fail fast in Docker launcher env files and point operators
to `Settings` -> `Storage`. The retired runtime-library alias
`RIVET_RUNTIME_LIBS_SYNC_POLL_INTERVAL_MS` always fails fast; use
`RIVET_RUNTIME_LIBRARIES_SYNC_POLL_INTERVAL_MS` if that low-level interval must
be overridden.

## On-disk layout and execution snapshots

Each completed release has its own physical directory under `RIVET_RUNTIME_LIBRARIES_ROOT`:

```text
<root>/
  manifest.json               # existing file authority / managed cache hint
  cache-<UUID>/
    package.json
    node_modules/
    .rivet-runtime-release.json
  jobs/                       # disposable preparation
  current/                    # retained legacy source, if present
```

The private `runtimeCache` field in the existing manifest selects a validated,
confined `cache-<UUID>` directory. There is no second activation database or
pointer file. A prepared descriptor contains that physical path and its release
and integrity identities. Existing API responses do not expose local paths.
Managed PostgreSQL activation and immutable object-storage archives remain the
authority. A damaged managed cache is rebuilt from that authority; an invalid
legacy file authority fails preparation rather than becoming an empty release.
Missing manifests also fail when retained releases or legacy activation state
exist; offline migration uses the same rule. A fresh empty directory is distinct
from lost activation metadata. Install/remove jobs also use a strict authority
read, rather than using the display normalizer as the basis for new state.
Managed startup reconstructs legacy-format caches
from the authoritative archive once, rather than trusting matching local metadata.
Warm-cache reuse also compares its checksum with the published artifact checksum,
when one is recorded. Matching release IDs and package lists alone cannot certify
a restored or damaged cache. A mismatch rebuilds from the checked archive while
preserving the files already bound to an older run.

Legacy `current/` is copied into an immutable directory without renaming or
removing the source. New install/remove operations publish complete directories
and update the manifest atomically. Even an empty selection has its own directory;
removing the last library cannot change an already bound run.

Managed caches are not automatically pruned: API-only restart is
not proof that every reader has stopped. Ephemeral caches
are reclaimed with their Pod; persistent/shared caches require explicit quiescent
maintenance. Allow disk space for retained releases plus extraction. Space and
archive-layout checks occur during preparation, never each Code invocation.
Insufficient space fails the new preparation while preserving existing runs.

## Execution bootstrap

API `ManagedCodeRunner` binds once, on its first successful require-enabled Code
invocation. Concurrent first uses share one preparation. No-require Code keeps
its existing fast path. Independent requests receive new runners; cross-project
Subgraphs and background work inherit their root runner, even after the HTTP
response. The binding is not a snapshot taken at HTTP admission: a run that has
not used libraries yet can select a later activation.

The editor `AppExecutorWorkerCodeRunner` binds once on the first require- or
Rivet-capable invocation. Both current-thread Code and ordinary worker Code use
that same physical path. Worker requests carry it before entering the queue.
Ordinary Code workers keep their existing invocation-local module state; they
share release bytes, not JavaScript objects.

The preparation hook returns an explicit verified snapshot, or `null` only for
unconfigured ambient Node resolution. Missing/void results and corrupt hosted
metadata fail before Code runs. Builtin modules and normal unconfigured desktop
resolution continue to work. Hosted `NODE_PATH` entries inside the mutable cache
root, including aliases that resolve there, are rejected, so an empty or older release cannot fall through to a newly
installed managed package. Intentional mutation of package files, `require.cache`
or explicit mutable absolute paths is outside this contract.

Activating another release never clears old CommonJS objects. Resolvers are
cached by physical anchor in a bounded lookup cache; evicting that lookup does
not evict live Node modules. The compiled-function cache remains separate and
bounded, with fresh invocation arguments. Supported native packages resolve from
the selected directory; an addon that cannot coexist across releases still needs
a controlled process restart.

API and bootstrap synchronization use one serialized, coalescing helper. Forced
waiters request a follow-up round rather than starting concurrent writers. Each
round returns its actual prepared descriptor; readiness reports that release.
Shutdown waits for all accepted synchronization rounds, including a forced round
queued while its predecessor settles, before closing clients. Concurrent disposal
callers share that wait; restarting synchronization waits for disposal to finish. No npm
install or workflow execution is automatically replayed.

Migration, restore, candidate staging and recovery read one validated
manifest/directory pair. Selected-runtime exports archive only that directory.
Full browser backups still contain retained source/history bytes and include them
in fingerprints and space estimates. Restore only normalizes its private
extraction. It does not rewrite a live source. See [target-platform preparation](vm-to-managed-migration.md#target-platform-runtime-preparation).
Operational flags:

- `RIVET_CODE_RUNNER_TELEMETRY=true` enables ManagedCodeRunner aggregate timing
  telemetry for endpoint runs when workflow debug headers are also enabled
- `RIVET_MANAGED_CODE_RUNNER_DISABLE_CACHE=true` disables only the compiled
  function cache
- `RIVET_MANAGED_CODE_RUNNER_FORCE_PREPARE_EVERY_CODE=true` restores the old
  per-code runtime-library checks without rebinding an already selected root, disabling telemetry or
  the compiled-function cache

## API surface

The runtime-library API lives under `/api/runtime-libraries`:

- `GET /` returns the current manifest, `hasActiveLibraries`, `updatedAt`, and any active job
- in `managed` mode, `GET /` also returns `replicaReadiness` for the current active release
- `POST /install` starts an install job
- `POST /remove` starts a removal job
- `POST /replicas/cleanup` immediately deletes rows that are already stale by heartbeat TTL
- `GET /jobs/:jobId` returns the current/most-recent job state
- `POST /jobs/:jobId/cancel` requests cancellation of a queued or running job
- `GET /jobs/:jobId/stream` streams job logs and status changes over SSE

Only one install/remove job can run at a time.

In `managed` mode that exclusivity is enforced in Postgres, not only in process memory.
In the current split, install/remove job ownership stays on the control-plane API while execution-plane API replicas run in sync-only mode.
The local container stack uses the same separate control and execution roles.

Job state and logs remain persisted in PostgreSQL and survive refreshes and
process restarts. Retired filesystem job semantics no longer apply.

Managed `replicaReadiness` is observational only:

- `endpoint` readiness reflects execution-plane API replicas
- `editor` readiness reflects executor-process replicas
- control-plane API replicas are excluded from endpoint readiness by reporting `tier=none`
- only replicas that have heartbeated recently are counted in the live denominator
- stale rows are excluded from the live denominator and reported separately
- polling `GET /api/runtime-libraries` does not trigger convergence by itself

The cleanup route is also observational only:

- it deletes only rows that are already stale
- it does not affect the active release, local caches, or reconciliation
- it is useful when managed Postgres still contains stale rows from previous containers, pods, or crashed processes and you want the modal to stop showing historical noise immediately

## Replica-status retention and cleanup

Replica-status rows exist to explain recent convergence and recent failures. They are not part of execution correctness.

Current behavior:

- rows become `stale` when their heartbeat is older than the current heartbeat TTL
- stale rows are excluded from the live denominator immediately
- background cleanup later removes old stale rows using the retention policy above
- `POST /api/runtime-libraries/replicas/cleanup` can remove the currently stale rows immediately without waiting for the retention window

Typical sources of stale rows:

- a Docker container restart against a persistent managed Postgres database
- a Kubernetes rollout that replaced old pods with new ones
- a pod crash, node loss, or network partition that prevented clean shutdown
- a replica that stopped reporting because it could not reach Postgres

## Job lifecycle

Current job statuses are:

- `queued`
- `running`
- `validating`
- `activating`
- `succeeded`
- `failed`

The dashboard opens an `EventSource` to `/jobs/:jobId/stream` and appends log lines live while the job runs.

Cancellation behavior:

- the UI or API can request cancellation while a job is queued or running
- the backend records `cancelRequestedAt` and stops the install/remove flow as soon as it can do so safely
- cancellation does not create a partial successful release; the previously active release remains active
- the current terminal state remains `failed`, with the cancellation time preserved in the job payload
- Windows CLI-shim descendants are terminated together; ordinary POSIX children retain SIGTERM then bounded SIGKILL escalation

## Install/remove model

Install and remove both rebuild a complete candidate release:

1. Read the active package set from the selected backend.
2. Add or remove the requested package entries from the candidate set.
3. Create a unique temporary candidate directory, preventing Node's package-resolution cache from remembering an earlier candidate's entry points. Clean up that candidate after completion/failure; never reuse it for another install.
4. Generate a synthetic `package.json` with the candidate dependencies.
5. Run `npm install --omit=dev --no-audit --no-fund` when dependencies are present.
6. Validate every requested package by resolving it from the candidate `node_modules`.
7. In `managed` mode, archive the full release and upload it to object storage.
8. Activate the new release.
9. Update the local `current/` cache and `manifest.json`.

This npm invocation is intentionally isolated from monorepo dependency
management. It installs a user-selected package set into a generated runtime
directory; repository packages continue to use only the root Yarn workspace
and immutable lockfile.

If activation fails after moving the previous `current/` aside, the runtime-library backend restores the backup release.

## Resolution behavior

Both execution paths resolve managed libraries from `current/node_modules`:

- the API uses `ManagedCodeRunner`
- the production and local-development executor images set `RIVET_CODE_RUNNER_REQUIRE_ROOT` to `.../current/node_modules` and rely on Rivet 2.0's app-executor `CodeRunner` seam instead of patching Rivet source; this keeps `require('package-name')` in editor Node runs pointed at the same UI-installed libraries as headless endpoint runs
- the shared proxy bootstrap also applies UI-managed Node executor proxy settings before installing Undici's proxy dispatcher: APIs use the PostgreSQL settings repository; the editor executor waits for an authenticated loopback snapshot and polls for changes, retaining its last valid policy if refresh fails
- the API image installs the root workspace graph with the `node-modules` linker and builds the shared Rivet runtime packages from the same monorepo revision before compiling the API, so hosted endpoint execution and editor-side execution use the same Rivet behavior

That means newly activated libraries take effect on the next workflow execution without restarting the API container.
In `managed` mode the executor bootstrap now reconciles the same active release into its own local `current/` cache before code-node `require()` resolution, so it no longer depends on a shared authoritative runtime-library mount.
API processes do the same before endpoint-side execution, so both endpoint execution and editor execution converge to the same active managed release.

In the current split, that means:

- execution-plane API replicas consume the active release for published execution
- control-plane API replicas can still reconcile managed releases for any local execution they retain, but they do not count toward `Endpoint execution` readiness

The local container stack uses that same split.

If no managed runtime-library set is active, code execution falls back to the dependencies baked into the running image / normal Node resolution.

## Persistence and reconciliation

Current persistence rules:

- authoritative release metadata and job state live in PostgreSQL; package archives live in object storage
- startup creates and validates rebuildable local cache directories
- startup reconciles the active release's checked archive before execution uses it; a cache failure never replaces the authoritative release with an empty one
- job logs and status survive refreshes and API restarts
- executor processes run the same reconciliation through the bootstrap layer before code execution
- replica-status rows also live in PostgreSQL; stale rows remain until background or explicit cleanup removes them

### Managed activation outcome ownership

Managed activation uploads an immutable archive before its PostgreSQL activation
transaction can atomically create the release, switch the active release, and mark
the job successful. A network failure after `COMMIT` may therefore leave the worker
without an acknowledgement even though the transaction committed. The activation
worker does not infer failure from that error or delete the uploaded archive.

Instead, it takes the runtime-library release-mutation transaction lock, resolves
the durable job/release/activation outcome on a fresh connection, and treats the
attempt as successful only when all recorded release identity, artifact-key, and
checksum values match. A known rolled-back attempt is conditionally marked failed;
an unavailable or contradictory outcome remains active for normal stale-job
recovery. In both cases its archive is retained for audit and the existing
24-hour orphan-artifact policy. This prevents a late error path from deleting an
artifact that a committed release now references.

Activation and `--apply` pruning share the same release-mutation lock, while
cancellation coordinates with activation through the locked job row. The
lock-owning activation, recovery, and prune transactions apply the same bounded
lock and statement timeout before they wait, so a blocked maintenance run cannot
indefinitely hold an activation worker. Terminal jobs cannot be overwritten by
late failure/cancellation cleanup. Pruning
re-reads database candidates while holding that lock, deletes database rows first,
and rechecks object keys for references immediately before object-storage deletion.

An activation also invalidates, but never clears or overlaps, the process-local
extracted-cache sync. If an older poll is already downloading a release, a forced
refresh waits for it and then re-reads the active release before publishing a
cache. Callers therefore cannot complete a newer activation with an older cache
sync still able to overwrite it.

## Managed cleanup tooling

Managed runtime-library state accumulates historical release rows, job rows, and
release artifacts. The repo now includes safe cleanup commands:

- `yarn studio-server:runtime-libraries:managed:audit`
- `yarn studio-server:runtime-libraries:managed:prune`
- `yarn studio-server:runtime-libraries:managed:prune -- --apply`

`audit` is read-only and writes a JSON snapshot under:

- `artifacts/runtime-library-cleanup/<timestamp>/audit.json`

Those generated snapshots are operational artifacts, not source files, and are ignored by Git.

`prune` is dry-run by default. It writes a pre-prune snapshot and prints the exact
release rows, job rows, and orphaned object-storage keys that would be deleted.
On `--apply`, that snapshot remains an audit record rather than a deletion
authority: the command revalidates database candidates under the release-mutation
lock and rechecks blob references at the final deletion boundary, so concurrent
activation/cancellation cannot turn a formerly safe candidate into a deleted live
artifact. If object storage partially rejects a delete batch, prune reports the
failure rather than counting the batch as removed; any remaining artifact stays
available for the next audited prune.
An incomplete or non-progressing object-store listing is also an audit failure,
never an assumed empty or complete result.

Retention policy:

- never delete the active release
- never delete releases referenced by queued/running/validating/activating jobs
- never delete releases newer than 7 days
- always retain the 5 newest inactive releases
- keep successful job rows for 30 days
- keep failed/cancelled job rows for 14 days
- delete orphaned runtime-library artifacts only if they are older than 24 hours

Integrity rule:

- release rows whose artifact is already missing are reported as integrity errors
- prune does not auto-delete those release rows
- post-prune verification fails if any retained release still points to a missing artifact

## UI behavior

The PostgreSQL catalog and immutable object archive are authoritative. The API
validates its cache or rebuilds it from that archive; the editor executor obtains
runtime and outbound proxy settings through authenticated loopback. Failed
preparation does not activate an empty or legacy release. Extracted package
directories are caches, not an alternative storage backend.

The current wrapper UI exposes a simple single-package workflow:

- install one package name/version at a time
- remove installed packages one at a time
- cancel a queued or running job from the settings tab
- show the live job log inline in the settings tab
- delayed install, remove, cancel, or refresh responses are ignored after the tab unmounts, so they cannot reopen an invisible SSE stream; reopening the tab performs a fresh server reconciliation and reconnects to an active job once
- while the tab is open, poll `/api/runtime-libraries` every 5 seconds so active job state can recover after a reconnect
- in `managed` mode, persisted job state can still be rehydrated across refreshes/reopen because the backend stores logs and status durably
- `RuntimeLibrariesSettingsTab.tsx` remains the Settings composition surface, `useRuntimeLibrariesState.ts` remains the public controller, and `runtimeLibrariesJobStream.ts` owns SSE connection helpers plus log/status patching so those state transitions are not duplicated inside the hook

Replica topology and Code-runtime synchronization are shown separately at `Settings` -> `Deployment`; see [deployment-status.md](deployment-status.md). Keeping it there prevents package-management UI from being mistaken for a general deployment-health view.

The underlying API accepts arrays for install/remove requests, so bulk operations are possible programmatically even though the dashboard currently uses one-at-a-time actions.

## Related feature

The separate `Run recordings` action browses stored workflow execution recordings, can filter runs by recorded workflow request or graph action input, opens replay bundles back into the editor by `recordingId`, and can delete individual runs; see [workflow-publication.md](workflow-publication.md).

## Key files

- `packages/studio-server-api/src/runtime-libraries/backend.ts` - root backend singleton chooser and public `prepareForExecution()` entrypoint
- `packages/studio-server-api/src/runtime-libraries/managed/backend.ts` - managed facade that keeps job-worker-enabled versus sync-only ownership explicit
- `packages/studio-server-api/src/runtime-libraries/managed/context.ts` - managed Postgres/blob-store/local-cache context plus global prepare-hook fallback
- `packages/studio-server-api/src/runtime-libraries/managed/job-store.ts` - managed job persistence, logs, cancellation, and heartbeats
- `packages/studio-server-api/src/runtime-libraries/job-observation.ts` - backend-neutral polling observation
- `packages/studio-server-api/src/routes/runtime-library-job-stream.ts` - SSE framing and done/error termination
- `packages/studio-server-api/src/runtime-libraries/managed/job-worker.ts` - worker loop, job claiming, and stale-job recovery
- `packages/studio-server-api/src/runtime-libraries/managed/artifact-activation.ts` - build-upload-activate-finalize flow
- `packages/studio-server-api/src/runtime-libraries/managed/process-registry.ts` - running-process tracking and termination
- `packages/studio-server-api/src/runtime-libraries/managed/replica-status.ts` - stale-replica cleanup helpers
- `packages/studio-server-api/src/runtime-libraries/managed/cleanup.ts` - audit/prune tooling for historical managed state
- `packages/studio-server-api/src/runtime-libraries/managed-code-runner.ts` - API-side `Code` node resolution path with lazy managed-package preparation, compiled-function caching, and endpoint telemetry
- `packages/studio-server-web/dashboard/app-settings/tabs/RuntimeLibrariesSettingsTab.tsx` - Settings tab composition surface
- `packages/studio-server-web/dashboard/useRuntimeLibrariesState.ts` - public dashboard controller for runtime-library admin flows
- `packages/studio-server-web/dashboard/runtimeLibrariesJobStream.ts` - browser-side SSE/log/status helper layer
