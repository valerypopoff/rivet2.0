# Studio Server architecture

[Installation](../../deploy/studio-server/README.md) and the [supported stack](server-stack.md)
describe the launchers and storage prerequisites. This guide covers request
ownership, lifetime and persistence. Use [repository structure](repo-structure.md)
to locate the workspaces.

## Where a request runs

The proxy serves the dashboard and hosted editor and routes each API request
or socket upgrade to its owner. The table uses the default route prefixes.
[Access and routing](access-and-routing.md) owns path configuration,
proxy headers, body limits and authorization.

| Request or responsibility | Owner |
| --- | --- |
| Dashboard, editor, project tree, saves, publication, settings and administrative APIs | Control API |
| Latest workflows, latest web apps and `/ws/latest-debugger` | Control API, with the debugger attached to the owning process |
| Interactive Node editor sessions | Editor executor alongside the control API |
| Durable [Evaluations](../EVALUATIONS.md) | Control API, sharing the backend budget with the editor |
| Published `/workflows`, `/apps` and internal published execution | Execution API, with separate capacity for public traffic |
| Maintenance | The installation's maintenance owner. A dedicated HA maintenance process accepts no user runs. |

[Runtime profiles](../../packages/studio-server-api/src/runtime-profile.ts)
determine which handlers are mounted. The combined profile supports local
integration tests. The legacy `evaluation` profile is route-free. Current
deployments run trials on control. See [Kubernetes](kubernetes.md) for
deployment-specific routing, [worker pools](adaptive-execution-pools.md)
for concurrency and [autoscaling](runtime-autoscaling.md) for scaling policy.

## Admission and completion

The [publication guide](workflow-publication.md#endpoint-responses-and-async-completion)
defines when outputs can be returned. A completed HTTP reply, a terminal graph,
a persisted recording and a drained worker are separate observations. Check
[recording durability](recording-durability.md) before diagnosing missing
history from response status alone.

## Hosted editor integration boundaries

Embed [RivetAppHost](../HOSTED-WEB-APP-CONTRACTS.md#hosted-editor) with the
shared style entrypoint. Keep project activation, graph editing, run capture
and [browser recovery](../EDITOR-WORKSPACE-STATE.md#browser-recovery)
in the editor. The dashboard owns navigation, publication and server settings.
Use the [bridge](editor-bridge.md) for frame messages, host callbacks and
save acknowledgments. Keep importer-specific overrides in
`packages/studio-server-web/overrides/` and shared wire contracts in
`packages/studio-server-shared/`.

| Integration | Owning guide |
| --- | --- |
| Bundle comparison, merge, extracted files and archive transfers | [Project bundles](project-bundles.md) |
| Workspace and executor identity | [Execution coordination](../EXECUTION-COORDINATION.md) |
| Published web apps and resumable actions | [Web app publication](workflow-publication.md#web-app-publish-flow) and [browser storage](web-app-browser-storage.md) |
| Health and fallback for model profiles | [Circuit breaker](../LLM-PROFILE-CIRCUIT-BREAKER.md) and [hosted suspension](workflow-publication.md#durable-llm-profile-suspension) |
| Timed execution and workflow events | [Scheduled runs](scheduled-runs.md) and [workflow events](workflow-events.md) |

## Hosted editor executor recovery

New owner-routed editor sessions prefer `rivet-session-v2`, with v1 fallback for
older servers. The existing `DebuggerSessions` capability and owner checks still
authorize recovery. `DebuggerSessionDelivery` retains functional messages until
receipt and paces both live traffic and replay. Diagnostic history is independently
bounded and may be projected/evicted with an explicit partial-history marker.
Actual outputs, storage changes and pending prompts/dataset operations are never
replaced with display placeholders. Dataset operation IDs prevent replaying writes;
only their completed replies may be retransmitted. An unrecoverable connection
clears unfinished displays and reports an unknown outcome, not a fabricated
cancellation. No schema, service or deployment-topology change is required.
See [session recovery](editor-bridge.md).

## Managed latest-debugger isolation

An editor session and a latest-workflow debugger are separate channels.
A relay can forward an authenticated observation or control to the owning
peer. It cannot move a processor, turn a published execution into a debuggable
one, or authorize a different project. See [channel isolation](access-and-routing.md#latest-debugger-model)
and [verification](development.md#isolated-latest-debugger-verification).

## Workflow repositories and serving composition

`routes/workflows/storage-composition.ts` creates one `WorkflowStorageServices`
owner per installation. Its `getRepository(kind)` waits for the same managed
backend and returns the requested service. All six services share the same
PostgreSQL pool, object storage and shutdown sequence. Route authentication and
authorization remain independent of repository selection.

| Repository | Owns | Serving entry point |
| --- | --- | --- |
| `projects` | Hosted IO, revisions, tree, folder and project creation, namespace changes and receipt recovery | `project-storage.ts` and `namespace-router.ts` |
| `bundles` | Archive import, explicit bundle operations, comparison and merge | `getExplicitBundleService` in `project-storage.ts` |
| `publications` | Reviewed endpoint and web-app updates, history, preview and restore | `publication-storage.ts` |
| `references` | Indexed lookups, overview, bundle details and recovery | `project-references.ts` |
| `execution` | Published and latest targets, web-app policy and project loaders | `execution-storage.ts` |
| `recordings` | Recording persistence, evidence, history, artifacts and statistics | `recording-storage.ts` |

`managed/backend.ts` constructs these services once. `storage-backend.ts` exposes
lifecycle, health, reconciliation details and operational stores to the server.
The reconciliation status CLI reads from `managed/reconciliation.ts` directly.

The serving composition root injects `managed/operations.ts` to create shared
profile-health/Evaluation stores and the optional Evaluation coordinator with
narrow execution-source callbacks. Backend initialization is the only place
that constructs these stores.
This keeps failed factory configuration inside an already reachable resource
owner and keeps operational stores available for accepted shutdown flushes.
Offline managed adapters omit that factory. A newly created coordinator receives
any pending retirement request before it can start. Deferred published endpoint,
project reference and Evaluation subgraph loaders check the original owner
when invoked. They can finish accepted work during drain and reject after
close, even if another owner still holds the shared database pool.
The managed lifecycle drains operational producers before closing persistence;
initialization alone must not start graph execution. Preserve that ordering when
adding resources. See [feature-readiness consolidation](./feature-readiness-refactoring.md).

Shared pool ownership includes close acknowledgement: after the final lease is
released, the registry keeps that pool visible and refuses new leases for the
same configuration until `pool.end()` succeeds. A pending or failed close is not
zero usage and must not silently create a replacement pool. Synchronous driver
throws and rejected close promises retain the same failed outcome; do not retry
an uncertain close automatically. An unconfirmed close requires process recovery.

Managed context construction validates the relevant maintenance/retention and
storage configuration before acquiring a shared lease. If acquisition is fenced,
dispose only the object clients constructed by that attempt, never an injected
store whose ownership was not transferred. Preserve original and cleanup errors.
Shared-settings disposal similarly waits for its original listener/pool close
result. Failed cleanup retains the selected backend instead of enabling retained
JSON-file fallback. Failed startup plus failed cleanup remains a failed startup
on subsequent checks until explicit cleanup is confirmed; diagnostics retain both
causes. These are process-local lifecycle rules, not new database schemas.

The web app action server attaches its upgrade handler only after PostgreSQL
coordination and interrupted-run recovery succeed. If either step fails, startup
closes the gateway without interrupting stored runs, disposes the coordinator
and releases its pool lease. A cleanup failure preserves both errors.

The managed execution-invalidation listener uses the same acknowledgement rule.
Its controller owns the client from construction through connection, LISTEN and
confirmed close. Disposal waits for in-flight startup; concurrent disposal calls
share one result. A failed close is retained and blocks listener replacement,
including manual initialization and timer reconnects. Endpoint-pointer caching
stays unhealthy so execution uses authoritative reads. Normal reconnect resumes
only after the previous close succeeds; concurrent initializers await the same
replacement. An unconfirmed close requires process recovery, not a blind retry.
Context shutdown must propagate that failure instead of closing its pool beneath
an unsettled listener.

Published HTTP endpoints resolve current access metadata before acquiring their
shared execution permit, then load project/frozen-release artifacts and construct
per-run state only for admitted requests. Preparation is tracked during shutdown
and retains its permit through the full background tail. Each public managed
request verifies access against a PostgreSQL snapshot taken after its lookup
was admitted. The first lookup reads immediately. Overlapping lookups on the
same repository can read multiple endpoint names in one statement on the next
event-loop turn. Enrollment closes before the query starts. Each caller still
checks its own endpoint, acquires its own execution permit and materializes its
own graph. A repository loads at most four distinct cold frozen releases at
once. Up to 28 additional release keys from admitted public runs can wait up to
one second for a slot. Requests for the same immutable release share the load.
If the endpoint changes during loading, the admitted public run independently
rechecks the pointer. A public replacement keeps its eligibility for a cold
reader. A private or unpublished replacement returns 404 before its artifacts
are read. The route checks for a
closed public response immediately before taking a run slot, across all storage
modes. A disconnect after admission leaves the accepted run under its normal
execution owner.

Managed lookups compare notification sequence numbers to detect access or
publication changes. Wall time controls only how long idle tracking entries are
retained. If an older lookup outlives a discarded change and its target can no
longer be verified, the existing bounded retry reads the current pointer.
See [request admission](access-and-routing.md#http-body-admission-and-parsing) for the HTTP boundary.

## Managed installation ownership

Docker and Helm set `RIVET_INSTALLATION_ID` to the stable `docker/<project>` or
`<namespace>/<release>` identity. The serving entry point requires this value.
The migration process holds a PostgreSQL advisory lock through schema changes
and initial binding. Both startup and migration reject a missing or mismatched
identity on a bound catalog. A standalone schema tool without an ID can only
migrate an unbound catalog.

The API checks the settings database before seeding rows and checks the active
workflow database separately if the saved connection differs. The existing
`rivet_restore_control.installation` row holds the installation ID and workspace
epoch used by HA exports and recording maintenance. Recording conversion keeps
the version 1 receipt format and rechecks both fields before publishing a new
blob. New installations create only the binding. Upgrades read any existing
operation journal without modifying it. Resolve unfinished operations with
the previous release before upgrading.

Storage settings expose connection status and setup guidance. The server
accepts no backup uploads. See [upgrading older installations](server-stack.md#upgrading-older-installations)
for the last revision with legacy transfer tools.

## Serving module boundaries

The server composition in `server.ts` registers resources with
`ServerResourceLifecycle` in caller-before-store disposal order. Startup is
single-flight; synchronous admission fencing precedes drain. A failed fence is
retried before disposal, and a failed close retains that resource and its
downstream dependencies. Confirmed closes alone detach ownership. Existing
workflow generation leases and recording drains remain in their owning services.
The lifecycle does not replay transactions. `server-activity.ts` provides typed
maintenance probes. Invalid or unavailable counts fail closed. Transport admission and
foreground-versus-terminal execution tracking remain separate.

`workflow-inputs.ts` normalizes public paths. Repository contracts accept typed
operations and managed storage resolves virtual project paths.
Recording pagination uses one named
`WorkflowRecordingPageQuery`, with mutable input filters captured before async
delegation. `workflow-failure.ts` carries stable conflict codes.
Preserve the structured code when translating a mutation error. Missing
published Subgraph fallback requires the publication-missing code.

Runtime-library owners fence job admission at drain, not just lazy construction.
Local disposal cancels and awaits the accepted candidate operation, including
its process pipes and staging cleanup; terminal UI status alone is not proof
of cleanup. Managed disposal drains job/heartbeat work before releasing its pool
and object client. Repeated pool lease releases share the original pending or
failed close acknowledgement; calling `release()` again cannot invent success.
Runtime SSE delivery pauses on backpressure and resumes from its cursor, with
one latest observation and a bounded stall deadline; transport pressure never
cancels the durable job. The dashboard's bridge checks monotonic deadlines even
when browser timers are throttled. Undelivered committed notifications hand off
to the existing authoritative tree reconciler rather than retaining an overflow
queue or replaying uncertain mutations.

Hosted saves capture the request before acquiring the project repository.
The save keeps the immutable project and dataset strings and copies the nested
mutation metadata. Normalization writes to a separate object so the receipt
still describes the original submission. Project and folder creation go to
`projects`. Bundle uploads go to [`bundles.importFiles`](./project-bundles.md#uploading-bundles-into-the-workflow-library).

Publication dispatch captures reviewed commands synchronously and rejects
unknown commands before opening storage. Recording history snapshots the page
and filter while keeping the caller's abort signal connected.

Reference lookups copy graph IDs, reserve a slot and start their deadline
before waiting for storage. The database receives the remaining budget.
Check the monotonic clock before each statement, including commit, and before
accepting a result. A queued reply can run before an overdue timer when the
event loop is busy. Cancellation releases the caller immediately.
The database helper keeps the original `pool.connect()` promise until it owns
the client. If cancellation wins during handoff, the helper destroys the
unclaimed client as soon as the pool delivers it. The pool admission slot
stays occupied until acquisition fails or the client is released. This bounds
the pool queue even when callers disconnect faster than the pool can respond.

The API process in `server.ts` owns the hosted runtime and the socket listeners.
At startup, `createApiApp` in `app.ts` builds one set of workflow endpoint routers
and one set of HTTP web-app routers per serving app. The combined profile
shares those sets across its control and published mounts. The private
housekeeping worker and the legacy evaluation profile skip this construction.
`routes/workflows/execution.ts` owns public and internal workflow endpoints.
`web-app-http.ts` owns web-app HTML, redirects, JSON and action requests.

In production, the app passes the hosted runtime to the web-app factory and
its session factory to the workflow routers. The hosted session factory takes
precedence over a workflow-only override. Standalone callers can omit both
dependencies for direct execution. The app makes this choice at startup.
`execution-http-support.ts` provides common HTTP response, timing, telemetry
and published-admission helpers. The web-app preflight limit and prepared
requests remain shared across published and latest HTTP actions.

Web-app preparation, request-context normalization, runtime options and recording
identity live in `web-app-execution.ts`, shared by HTTP and WebSocket adapters.
Authentication HTML belongs to `web-app-auth-presentation.ts`. WebSocket origin
checks, session fencing and early-response behavior remain transport-specific.

The management router in `routes/workflows/index.ts` owns the order of the
`/api/workflows` handlers, GET cache headers and graph-reference cancellation.
`recording-http.ts` registers recording catalogs, run search, replay downloads,
deletion and run statistics on that router using the parent's timing middleware,
JSON parser and request-abort helper.

`routes/workflows/publication-http.ts` registers saved-version handlers before
the graph-reference routes and publication handlers after them. Publish and
restore requests use the parent JSON parser and notify the workflow tree on
success. The publication services own policy, reviewed-state capture and
transactions.

Reference recovery has its own request body limit. The management router
registers the route independently of the environment at module import.
`createApiApp` selects which profiles mount management routes. The managed
reference repository checks the current process capability before allocating
a worker and during recovery. Only dedicated control with
`RIVET_REFERENCE_RECOVERY_ENABLED=1` can inspect or repair references.

App Settings keeps HTTP handlers, session projection, parser instances and
compatibility exports in `routes/app-settings.ts`. The versioned repositories
in `app-settings/settings-repository.ts` own validation and request snapshots.
`app-settings/managed-settings-store.ts` persists revisioned rows in PostgreSQL.
For changes that depend on another settings row, such as a saved query
referencing a workflow event variable, validate the value returned by
`readDependency()` and pass its revision guard to `update()`. PostgreSQL
locks the affected rows in key order and checks their revisions in the same
statement as the write. A conflict requires fresh validation.
To test invalid stored data, write the row through the in-memory backend and
let the repository read it.
Ordinary settings changes cannot activate a different storage backend.

The Evaluation API keeps one router in `routes/workflows/evaluation-runs.ts`,
with its two body parsers, compatibility exports and thirteen run/evidence
handlers. Startup registration attaches five hosted-control handlers from
`hosted-evaluation-http.ts` and five shared-library handlers from
`evaluation-library-http.ts`. The existing stores, coordinator and library
notifier still own operations and lifetime; these modules only handle HTTP.
No nested router or request-time forwarding is added.
The library notification stream subscribes before its initial revision read and
carries the newest observed revision into its opening state. A concurrent save
cannot fall between the read and subscription. Failed reads and disconnected
clients release the temporary listener; this adds no workflow execution work.

The `WorkflowRepositories` contract in `routes/workflows/data-backend.ts` lists
the operations that each serving repository exposes. Project and bundle writes
require the reviewed mutation data. Prepared bundle imports and direct setup
operations stay outside those contracts. Adding a method to a managed service
does not automatically expose it to serving callers.

The API and executors use PostgreSQL for metadata and S3-compatible object
storage for artifacts. `yarn check:file-tree` rejects SQLite driver imports
in the server and executor source trees.

`publication-policy.ts` owns reviewed-state validation, version increments,
endpoint identity and access validation, and web-app email normalization.
The publication dispatcher captures reviewed preconditions before waiting for
storage. The managed service rechecks them in its transaction. Publishing a
draft checks its revision as well as the project ID and publication version.
Access changes, restore and unpublish use the project ID and publication version.
Endpoint access changes also require an active publication. The managed service
owns route uniqueness, artifact integrity, locking, rollback and invalidation.

The serving owner captures the connection configuration once. Startup and
repository requests share one pending initialization. A failure permits a retry only after
confirmed disposal of the failed backend. A cleanup failure keeps that backend
attached so another caller cannot create competing workers or pools.

Recording registration can itself be the first repository request. Failed startup
must release its resources before reporting the error to that caller. Waiting for
the recording queue during that cleanup would deadlock.

During retirement, stop accepting new work and let the coordinator finish
accepted jobs. `drain()` blocks new construction immediately, including a
deferred constructor that has yet to run. It fences existing producers before
waiting for pending initialization. Once ready, the managed backend joins reference
recovery, Evaluations, maintenance and deferred evidence work before stopping the
recording heartbeat. The owner then flushes recording
persistence and health outcomes while existing stores are still available.
`dispose()` shares that drain before releasing the managed context. HTTP and
WebSocket admission and active-run waits remain the server's responsibility.
A delivered response can still have pending recording work.

`hosted-runtime-policy.ts` supplies environment, code runner, native IO, reference
and cross-project loaders, health store, debugger and child-recording options for
endpoint, web-app, scheduled and hosted Evaluation execution. Preparation checks
cancellation between asynchronous boundaries and returns run-local configuration.
`hosted-processor.ts` binds that policy to serving dependencies.
`ExecutionSession` owns a processor's recording attachment, foreground execution,
full terminal completion, timing and disposal. A response delivery failure never
releases a still-running background tail. HTTP authorization/admission, WebSocket
session handling, scheduled acceptance and Evaluation persistence remain owned by
their respective callers. WebSocket handlers already own their Node execution
lifecycle and consume the same runtime policy without wrapping a second session.
No cross-run processor, mutable dataset provider or compiled plan is shared.
Failed recorder construction or attachment disposes a prepared processor before invocation.
Post-terminal disposal failures are reported without exception contents and
cannot replace the graph outcome or prevent recording persistence.

Recording writes use environment-derived capture, dataset and compression
settings independently of live queue/retention policy. Storage startup initializes
the recording queue's validated capacity before producers start; the existing
settings subscription updates that limit. Temporary synchronization failures
retain the last validated queue bound without weakening authorization or
destructive retention checks. Queue policy is detached only after storage drain
and close, and is reset between storage generations.
Queue activity is observable before initialization and after policy disposal:
counts remain available to scrapes and drain checks. The
capacity is `null` without policy, so metrics omit its gauge rather than claim
an unlimited or stale limit. This never permits admission before initialization.
Scheduled recordings check the same dataset-capture policy before exporting
datasets. Excluded datasets are never loaded just to be discarded by the writer,
so an unavailable exporter cannot prevent a dataset-free replay from being saved.

Post-save notification failures cannot erase a committed replay, alter its
outcome or trigger another insert.
Diagnostic error inspection and logging are both best effort, so even an error
with throwing accessors or a failed logger cannot interrupt the write queue.
The same rule applies to cleanup and queue-overflow reports: failed reporting
cannot invalidate storage initialization, interrupt drain or turn a rejected
recording into a graph failure. Cleanup diagnostics identify the `cleanup` phase.
Persistence diagnostics contain bounded project/graph/correlation identifiers
and serialization, persistence or notification phases, never raw provider errors.
The queue remains process-local. A process or storage failure can interrupt persistence.

## Serving-path refactors

Execution materialization reuses immutable source bytes and a bounded parsed-data
cache. Each load returns detached project,
attached-data and dataset objects. Concurrent managed endpoint/web-app requests
coalesce only source IO and route metadata, never the materialized project or
dataset provider. Each caller receives
detached project, attached data, datasets, access lists and diagnostic metadata.
The endpoint/web-app materializer validates the artifact's project identity
against the selected workflow, matching the Subgraph/reference boundaries.
Source resolution retains its invalidation retries before the source becomes
shareable. Per-caller cloning does not trigger extra route or object-storage IO.
Reference loading checks invalidation after asynchronous artifact IO, without
duplicating that check after the following synchronous parse/clone.
Admission uses conservative byte accounting (32 MiB total, 8 MiB per entry by default);
oversized definitions bypass caching.
Disabled caches also bypass expanded-data serialization used for admission accounting.
The source-text lower bound rejects clearly oversized entries before an extra
serialized allocation. Fresh, unretained default-parser results need no second
clone: they belong exclusively to the caller. Retained definitions and injected
parsers still clone every consumer; no mutable definition is shared.
Fresh SQL route/access checks for published HTTP execution and invalidation guards
for cached internal loads remain authoritative. Source/revision guards still
detect concurrent changes. Cross-project and legacy
reference loads reuse the same narrow materialization path rather than loading
publication history. Processor state and compiled plans remain run-scoped;
external Subgraph plans are never made reusable across runs. Replay formats and
artifact identity are unchanged.

Managed endpoint/web-app publication reads and verifies both draft artifacts and
validates the project before opening a writer transaction. The command owns a
snapshot of the reviewed preconditions captured before preparation; a
caller cannot mutate that object during the storage wait to retarget publication.
The transaction rechecks project identity, draft revision and publication version
under the row lock before claiming routes, appending history and updating pointers. A changed
draft never silently substitutes another artifact. Invalidations remain
commit-owned. No object-storage wait or project parse holds a workflow row lock.

`HostedEvaluationJobStore` owns Hosted Evaluation SQL and complete transactions:
submission, state reads, cancellation/retry/deletion, claims, acceptance,
heartbeats, terminal writes and expired-lease recovery. It borrows the existing
managed pool and transactional recording-retention capability. It does not start
workers or close storage. `HostedEvaluationCoordinator` keeps validation and
snapshot preparation, active tasks, graph dispatch, timers, wakeups and retirement.
Cancellation and retry still notify after commit but before releasing the client;
failed terminal ownership acknowledgement still prevents a successful retirement
proof.
The coordinator keeps one map keyed by task promise for both cancellation metadata
and draining. Encoded job IDs can overlap between runs, so they are not process-local
ownership keys. Recovery caches run metadata by an unambiguous project/run tuple;
opaque identifiers may contain colons. Persisted job IDs and SQL predicates are unchanged.

Hosted Evaluation job rows remain the authoritative fenced trial ledger. While
work is outstanding, the run projection stores a compact header and an internal
marker, not copies of every settled trial. Index-backed pending-work checks avoid
rescanning prior result bodies on each claim/settlement.
Progress locks only scheduler control metadata; it does not fetch or parse the
immutable project/dataset snapshot on each settlement. Terminal finalization loads
that snapshot once. Lease recovery shares run metadata across expired jobs in the
same transaction, without a new cross-run cache or duplicated counters.
Detail/list reads assemble the header and ordered trials in one PostgreSQL statement; the internal marker
never enters public responses. Renaming, explicit cancellation and manual retry
preserve existing evidence. Generic snapshot/checkpoint writes cannot overwrite a
ledger-owned queued, running or manually retried run. Ownership is established
in the submission/retry transaction, not deferred until the next worker claim.
Generic snapshots cannot set the internal projection marker, and every public
read/rename boundary removes it. Manual retry locks and assembles the run in one
statement rather than fetching a full terminal snapshot twice. Repeated
cancellation of a terminal run reads
through the already leased connection; it must not wait for another pool slot
before releasing that connection. Terminal finalization still assembles all trials and
commits quality/accounting/recording retention atomically. Worker shutdown or lease
loss is interruption, including when the evaluator returns a canceled result
instead of throwing; only a durable user cancellation is cancellation.

Managed run deletion shares one transaction-owned primitive between the generic
store and hosted coordinator. It locks trial jobs before scheduler/projection
rows, refuses queued/running parents or any queued/claimed/accepted child, and
then deletes evidence and the run atomically. Disabling the coordinator does not
make existing jobs safe to delete. Even an inconsistent terminal parent cannot
override active child ownership. Terminal and non-hosted deletion remain supported.

Migration 15 added the partial pending-projection index. A reader must
understand compact running headers to interpret unfinished Evaluations.
Use the [release guide](release.md#schema-compatibility) when changing
persisted representations. A successful SQL migration alone cannot
establish reader compatibility.

Worker and parsed-cache metrics use finite, payload-free labels. Queue/active
counts and reserved argument bytes include all owners; worker instances remain
counted until termination acknowledgement. Histograms separate queue wait,
dispatched RPC, startup/shutdown, parse, admission accounting and clone time.
Cache retained bytes are conservative budgets, not exact heap usage. Prometheus
scrapes read in-memory counters only and never issue catalog SQL.

Replay artifact deduplication and cross-run compiled-plan caching are separate concerns.

## SQL and immutable-artifact boundaries

Explicit bundles are tree-owned containers, not execution roots. Migration 16
stores a stable folder UUID; membership is projected into tree/editor bindings.
Duplication prepares immutable artifacts and commits the complete group atomically.
The same identity bounds shared Remote Debugger sessions and passive projection.
See [project bundles](project-bundles.md) for topology and copy contracts; publishing
and cross-project execution remain project-owned.

Managed hosted draft saves prepare immutable objects outside database
transactions and recheck the observed workflow metadata under the row lock before
publishing revision pointers. A change during preparation produces a conflict,
not a last-writer-wins save. No-op saves do not upload a redundant revision.
Unused/precommit objects go through reference-aware deletion intents, including
uncertain commit outcomes. Transaction-local lock/statement timeouts are 5/60
seconds. Commit/rollback hooks run only after releasing the pool connection;
cleanup must not acquire another connection while retaining the first one.

The settings, workflow and runtime-library clients share PostgreSQL connection
policy with the editor executor. Defaults are 10 seconds for connection setup,
60 seconds for server statements and 65 seconds for driver queries. Explicit
client configuration can change the deadlines. URL options cannot disable them.

The deployment SSL mode controls certificate verification. Rivet removes the
legacy `sslmode` hint, rejects other `ssl*` and `uselibpqcompat` overrides before
saving or using a connection, and explicitly sets `ssl: false` in disabled mode.
An idle connection failure logs only an error code. The pool drops that
connection and reconnects on demand. Losing an idle connection never triggers
a replay of work.

New S3 revision/recording keys carry an `artifact-v1` descriptor suffix with the
expected stored SHA-256, stored size, decoded size and encoding. SQL retains the
whole immutable key; S3 metadata cannot redefine the expected descriptor. Uploads
use conditional creation and verify existing bytes on an idempotent retry.
Managed recording traces default to Brotli quality 4; explicit gzip/identity
configuration remains supported. Project and dataset snapshots retain gzip/identity. All report actual stored and decoded
sizes. Stream reads and decompression enforce a 100 MiB per-artifact bound;
oversized or corrupt objects fail closed. Earlier descriptor-free plain-text
objects remain readable within that bound. Recording input-search workers receive
the descriptor's encoding. Payload uploads/reads have a five-minute absolute
deadline in addition to transport timeouts. Reconciliation recognizes both key
generations, including unique recompressed trace names. The source-only
`studio-server:recordings:recompress` command uses byte-verified pointer swaps
and the normal deletion outbox. Without `--apply` the command inventories
encodings through the [read-only operator connection](server-stack.md#standalone-storage-commands).
Recompression and project compaction reserve stdout for the JSON result and
send schema diagnostics to stderr.

Managed schema 23 enables shared recording project snapshots. Durable
recording persistence reuses one verified snapshot for the exact project and attached
data from multiple runs. Each run retains its own trace, metadata and optional
dataset. The snapshot is a v4 project encoded as JSON with its original project
ID at the start of the envelope. The replay API binds the recording ID after
verifying the blob, so older clients can open independent replay tabs through
the existing API. Playback reads unconverted recordings from their original
artifacts.

Recording persistence pins the object in its manifest before uploading.
Maintenance retires a generation only after its last retained recording and
pending manifest release it. Subsequent snapshots use fresh object keys so
delayed deletion targets the retired object. Confirmed missing or corrupt
objects stop receiving new references. Readers and maintenance processes
must support shared ownership before the first writer or compactor starts.

Historical recording conversion is an optional source-checkout operator
command, excluded from serving images and normal maintenance. It checks a
bounded page, compares the decoded replay, and verifies the replacement before
changing the pointer and
queuing the original blob in one transaction. It reads no live project
revisions. The retention owner deletes replaced blobs after checking their
references. A replay request that encountered a retired key reads the current
pointer once after a missing-object response. For historical recordings use
`yarn studio-server:recording-projects:compact` after reviewing the supported options.

Workflow object downloads request `Accept-Encoding: gzip` so S3-compatible
providers return the original stored bytes, not a transcoded representation.
Google Cloud Storage's XML API otherwise transparently expands objects uploaded
with `Content-Encoding: gzip`, breaking stored-size/checksum verification and
increasing download traffic. `StoredObjectHttpHandler` adds the negotiation header
at the existing Node HTTP transport boundary **after** SDK authentication signing.
It must remain unsigned: Google's frontend can append `gzip(gfe)` to that header.
The SDK still signs all its normal authentication headers. This policy is confined
to `GetObject` requests, identified by the pinned SDK's serialized `x-id` operation
marker. Bucket listings must not negotiate gzip: their XML protocol responses
are parsed directly by the SDK, not by the artifact decoder. Uploads, listings,
HEADs and deletion requests are unchanged. Wire-level tests protect operation
selection as well as signing when upgrading the SDK.
The Node transport does not automatically decompress the response. Size/hash
verification therefore precedes the existing bounded local decoding for playback,
replay projects/datasets and recording-input extraction. Both restored and newly
written recordings remain compressed at rest; no object rewrite, re-upload,
database migration or repeat restore is needed. Identity and descriptor-free
plain-text objects retain their existing read behavior. Runtime-library archives
use a separate blob-store owner and do not set gzip content-encoding metadata;
they are not changed by this fix.

The managed input-search loader forwards the descriptor's `decodedBytes` along
with encoded bytes to the extraction worker. Its gunzip operation enforces that
bound and checks the exact decoded length before parsing; matching stored bytes
alone cannot authorize a larger expansion. Artifact input extraction uses strict
UTF-8 decoding (with legacy BOM handling preserved). Invalid text is an extraction
failure, never a silently repaired input or cached non-match. Descriptor-free and
third-party text-only sources retain their existing interface; no guessed size
from catalog accounting is promoted to an integrity bound.

Caller cancellation is checked again after local text decoding: a read canceled
during asynchronous gunzip cannot return success. This does not interrupt a
running bounded zlib job or add another worker/decoder owner.

`managed-artifact-transport.test.ts` exercises actual signed SDK requests against
an HTTP fixture that simulates GCS transcoding and frontend header modification.
It is enrolled in the API test manifest.
It reproduces the old failure, verifies signatures and exact stored bytes after
the fix, and covers replay artifacts, identity/legacy reads, immutable-write
verification, retries, corruption, truncation, chunked overflow and cancellation.
The listing fixture gzip-encodes XML if requested, proving object negotiation does
not break bucket listings. Cancellation waits for explicit body-arrival and socket
closure signals rather than short polling deadlines; the test has an overall timeout.
Compiled-worker regressions cover decoded-size mismatch/overflow, invalid UTF-8,
empty gzip and recovery after failure. Managed service coverage verifies descriptor
propagation without imposing encoded metadata on text-only providers.

Real GCS verification must also compare
descriptor size/hash and bounded decoding without logging payloads or credentials;
MinIO alone does not reproduce Google's frontend behavior.

See Google's [gzip transcoding contract](https://docs.cloud.google.com/storage/docs/transcoding)
for the distinction between compressed storage and decompressed delivery.

The managed async integration test validates descriptor-bearing keys with the
shared artifact grammar and checks every SQL revision/recording reference against
objects under the configured prefix. It also retrieves each completed fixture run's
recording and replay project through the authenticated HTTP routes used by the
recordings modal and validates their decoded recording/project formats. An
authenticated input search also matches each run's unique input through the
managed encoded-byte/cache/worker path. Logical filename assertions apply before
the descriptor suffix, not to the end of the physical S3 key.

Evaluation history uses `GET /api/workflows/evaluation-runs/history`: compact
headers, keyset pagination by `(started_at, run_id)` descending, 25 rows by
default and a maximum of 100. Cursors are bound to project/suite scope. PostgreSQL
strips trial and evidence bodies for current-format runs. Bounded
legacy pages are normalized before stripping so quality semantics stay intact.
Summary identity and timestamps are checked against their SQL ordering columns;
an inconsistent stored JSON header fails closed instead of skipping or repeating
history through a misleading cursor.
Cursor timestamps come from the exact SQL ordering value, not the JSON header's
spelling or PostgreSQL's millisecond-only JavaScript `Date`. Equivalent legacy
timestamp formats and PostgreSQL microseconds must not omit or repeat runs.
PostgreSQL projects the cursor timestamp explicitly as UTC ISO text with six
fractional digits; header validation uses this same value, independent of session
`DateStyle`, time zone and the driver's built-in date parser.
The picker fetches full details only for the selected run, caches a bounded set,
and exposes detail failures/retry without displaying another run's evidence.
The first page becomes visible before selected details finish: a slow or failed
body read must not hide successful compact history. Initial selection, later
selections and retries share one hydration path. Missing persisted selections
outside the first page fall back to its latest run; cross-project/run responses
are rejected. Scope changes and overlay unmount invalidate pending pagination
independently. A page may merge only into the project/suite and continuation
cursor that requested it; a late response cannot overwrite a reopened panel.
The client filters compact headers by both project and suite, matching the
full-history boundary for third-party or stale provider responses.
Live execution still takes precedence. The old full-list method remains for
compatibility with non-hosted stores, not the hosted picker. Temporary Evaluation
recording cleanup runs on a bounded maintenance timer, not list/detail reads.
Recording maintenance uses the PostgreSQL lease and deletion outbox described
in [recording durability](recording-durability.md).

## Runtime settings

The [supported stack](server-stack.md#shared-dotenv-settings) lists deployment
inputs. Keep editable server configuration in its settings domain. Use
[runtime libraries](runtime-libraries.md) for dependency snapshots,
[trusted clients](trusted-clients.md) for network policy and
[recording durability](recording-durability.md#numeric-bounds) for capacity limits.

### Runtime environment overrides

The wrapper owns UI-managed runtime variables through the versioned App Settings
repository in PostgreSQL. Its list API returns names
and configuration metadata only; it never returns saved values. The authenticated
Settings value-reveal route reads one requested value at a time with a no-store
response, solely for deliberate operator edits.
At the start of a Node/headless execution, the wrapper captures an immutable
override map and passes it to upstream Rivet as `executionEnvironment`. Upstream
builds a per-run `process.env` view for Node-executed Code nodes and resolves Node/provider
environment fallbacks from that same view without mutating the process global.
This prevents one concurrent run from observing another run's overrides.

The API process applies this to published/latest workflow endpoints and web-app
HTTP/WebSocket actions directly. The app-executor process obtains the overlay
from an executor-authenticated internal API endpoint for each run; the endpoint
cannot be read through ordinary browser proxy authentication. Browser executor
lookups remain intentionally narrower: a managed variable must be explicitly
marked browser-accessible and cannot have a protected secret-like name. A
same-origin `BroadcastChannel` invalidates the hosted editor's in-memory env
cache after a Settings save, preserving fast warm node-editor opens without
stale values.

App Settings domains use encrypted, revisioned PostgreSQL rows. Each API replica captures its cached execution settings at request entry. PostgreSQL notifications and revision polling keep replicas up to date. The editor executor reads configuration from the control API over authenticated loopback.

### Managed app-settings authority

Explicit freshness checks, such as execution-environment reads, share adjacent
checks only while they are queued and have not started, with at most eight
callers sharing each check. The bound avoids releasing a whole execution burst
from one I/O completion. A write or another queued operation breaks that group;
an already-running check is never reused for a later caller. Every waiting
request installs the refreshed snapshot in its own async context.

Ordinary request-scoped `read()` remains pinned. There is no time-based cache
or relaxation of backend synchronization and freshness checks.

The typed `VersionedSettingsRepository` keeps one contract across deployment shapes. Migration 2 creates `app_settings`, each payload is encrypted with AES-256-GCM and authenticated against its domain key and schema version, writes use monotonic compare-and-swap revisions, and API replicas invalidate caches through `LISTEN`/`NOTIFY` plus a five-second revision poll. Notification publication happens after commit and cannot turn a committed settings save into an API failure. A replica acknowledges a newer revision only after its matching repositories refresh successfully, so a transient read or decrypt failure remains retryable by the poller. Schema verification requires the settings table, every column/default, and the cryptographic field-shape constraints. `AsyncLocalStorage` pins one immutable snapshot per HTTP request so a settings update cannot mix old and new policy inside one request.

The PostgreSQL notification connection is owned before connection/LISTEN completion: early errors are observed and shutdown closes an opening client. Reconnects are coalesced; late events from an old socket do not affect its successor. Initialization cannot start a poll timer after disposal. Live published concurrency is a control-only domain: its committed subscription updates the in-memory admission counter instead of adding an eager settings read to each run.

When metrics are enabled in managed mode, maintenance/outbox and reconciliation observations are recorded only while their existing background paths run; `/metrics` renders that in-process state without new PostgreSQL or object-store work. The App Settings listener/poll metrics are deliberately replica-local: a successful poll proves only that API process refreshed its revision index, not that every replica has converged.

`RIVET_APP_SETTINGS_ENCRYPTION_KEY` should come from a dedicated Kubernetes Secret or Vault value; `RIVET_KEY` is only a compatibility fallback. Rotation requires a compatibility rollout before the primary swap: first deploy every pod with the old primary and new secondary, then deploy the new primary and old secondary, and remove the old key only after a final healthy rollout. Reading a fallback-key row re-encrypts it with the local primary; the compatibility rollout ensures every pod can decrypt either form during the second rolling overlap. Losing every key capable of decrypting a row is intentionally fatal rather than silently replacing security-sensitive settings with defaults.

The migration Job applies the managed schema before initializing App Settings. For each absent row the repository inserts the domain's bootstrap value or default, then reads the winning revision if another process inserted first. Existing values remain authoritative. The projection check reports deployment-storage drift without printing secrets. The executor reads runtime configuration over authenticated loopback and the proxy receives a non-secret snapshot. A mounted legacy volume alone does not seed the PostgreSQL rows.

## Extending the server

- Add a route to the appropriate profile and enforce authorization before
  parsing or loading sensitive data. Exercise both the allowed and denied
  routes with the [development checks](development.md).
- Keep route handlers thin. Capture mutable request values before awaiting
  a repository. Fence writes with current identities, preserve cancellation
  and give every long-lived resource an owner that participates in drain.
- Keep reusable behavior in the shared packages. Run the [cross-host checks](feature-readiness-refactoring.md#verification)
  for changes to editor or runtime behavior.
- Read readiness, resource history and worker pressure in [Deployment](deployment-status.md).
  Use the [release guide](release.md) for rollout and recovery.
