# Architecture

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
See [the recovery contract and limits](editor-executor-recovery-plan.md).

## Bundle comparison

The managed bundle service supplies `POST /api/workflows/bundles/compare/manifest`
and `/compare/pair`, behind normal authentication, explicit bundle intent, strict
schemas and no-store responses. The catalog captures up to 256 projects/512 folders
per bundle in one cancellation-aware, bounded SQL statement. Pair reads validate
current memberships and Older revision ownership before releasing SQL and reading
the selected project-only artifact through the existing revision/blob decoder.
Malformed artifacts give located errors without exposing project contents/storage
keys. Newer is returned as an authoritative path/identity, not another snapshot.

The read-only `/compare/changes` route uses Core's project comparison engine for
the reviewed pairs, so cosmetic edits, paired project names and corresponding
Subgraph targets agree with editor inspection. It compares two pairs at a time,
with at most four artifact reads after releasing SQL connections. Saved Changed
and editor Unsaved indicators remain separate. An explicit Retry check repeats
only that read; it preserves the reviewed mapping and pinned Older revisions.

`useWorkflowBundleComparison` owns transient modal/confirmed/pending selection state.
`editorBundleComparison` owns reference reads and attachment behind the serialized
editor queue; normal workspace loading, tab activation, saves and conflicts retain
their existing owners. The tree is a navigation projection, not a replacement
namespace/mutation model. Immutable reference caching is bounded and direct Older
dependency reads use captured per-version pointers only for visible graph display.
No SQL schema, migration, background job or deployment configuration is added.
See [Project bundles](project-bundles.md) and the
[implementation/acceptance plan](bundle-comparison-plan.md).

## Managed latest-debugger isolation

Core's `LatestDebuggerMessage` union covers handshake, scoped process/lifecycle
messages, diagnostics, controls and replies. Shared readers/builders govern the
real relay and editor boundaries without cloning authored payloads or changing
sentinel encoding. Managed transport has its own classification before legacy
executor parsing. One subscription may provide a typed lifecycle callback; prompt
closure and physical settlement never masquerade as `ProcessEventMessageMap`
events. Both callback roles share disposal and canonical display admission.

The adapter owns selected-run command policy and pause-to-pin dispatch as well as
handshake facts, cursors and acknowledgement timers. The socket runtime projects
those facts and calls `suspend()` on a transient disconnect. It does not duplicate
selection rules or cast managed lifecycle messages into legacy graph events.

Rejected/stale controls and malformed acknowledgements report finite `ownership`
metadata; unavailable owners and acknowledgement timeouts report `unavailable`.
These reuse the same production reporter as history/publication failures. Every
reporting call is best-effort, including rejection and timeout paths.

`ManagedLatestSession` owns managed handshake/channel facts, cursors, acknowledgement
timers and reconstruction coordination under the existing socket runtime.
`LatestDebuggerRuns` remains the sole catalogue/history owner. Socket generations,
reconnect scheduling and ordinary Node bridges remain in `executorSession`.
Every independent history loss invalidates state; only availability warnings are
connection-deduplicated. Shared wire helpers preserve historical writer ordering
while peer readers accept property reordering. Reconciliation watches canonical
root/running facts rather than payload updates, without renewing original admission.
Production diagnostics use finite categories, never execution contents or IDs.

HA command acknowledgement requires the original peer socket, forwarding ID,
command ID and the shared validated result shape. A wrong-command or malformed
reply cannot settle pending state or be rewritten into a valid acknowledgement.
The existing bounded deadline reports outcome-unknown; the command is not resent.

Replay delivery is fenced by a projection revision: reset or nested selection
retires the previous replay turn before its remaining frames can update a view.
The same fence covers the two-part settled/timing handoff: if a lifecycle
subscriber resets the session or selects another run, the old timing update
cannot follow it into the replacement view. `rootRunCompleted` is observational
in the editor lifecycle map; it does not independently release execution resources.
Pending command timers are registered before the transport effect, so an immediate
acknowledgement or disposal cannot leave an orphaned timeout. Failed sends dispose
their timer without retrying. Unsupported events from an already admitted, exact
root mark only that root's history incomplete and withdraw its pending-prompt proof;
foreign or contradictory scopes have no such authority. The fixed compatibility
warning is deduplicated while each loss still invalidates state.

Editor presentation separates negotiated transport identity, selected-root
lifecycle and retained canvas detail. The session exposes its verified role and
channel; ActionBar and product selectors do not reparse URLs. Root controls use
the bounded catalogue plus the original coordinator admission, not canvas
`graphRunning` reconstructed from possibly evicted history. Shared compatibility
policy in `remoteExecutionProjection` protects managed and legacy source/member
views while leaving their intentional transport/presentation differences explicit.

The server and editor implement channel/protocol-v2 isolation.
It reuses the existing Node debugger and bounded HA event stream rather than
creating per-admin execution services. Request-owned processors retain execution
and persistence; authenticated observers subscribe to one routing channel.
Exact root/owner-incarnation controls and one-shot prompt callbacks replace
unscoped modifying commands for this managed transport only.

An execution owner advertising scope `promptLifecycle: 1` publishes an exact
`latest-prompt-closed` event before invoking a consumed prompt callback. This
reuses the channel-filtered live/replay stream across HA peers and carries only
the prompt ID, not its answers. The editor keeps bounded pending-prompt metadata
so historical selection cannot reopen an answered question. Stream gaps and
older owners without that capability do not constitute proof of a pending prompt;
their retained questions are activity-only rather than guessed interactive state.
The session withdraws already displayed uncertifiable questions on a history
diagnostic by rebuilding the selected view; control-owner availability notices do
not invalidate history. Closure/settlement publication is best-effort: observer
delivery failures cannot prevent an accepted answer or ownership cleanup.

`executorSession` delegates channel handshake and pending command replies to
`ManagedLatestSession`, which coordinates the existing catalogue/history owner.
`useManagedLatestExecution` admits only that
root's display updates through existing lifetime fences and canonical reducers.
Historical selection performs no execution, recording persistence or command
replay. The server retains execution ownership through physical settlement,
independently of browser observation. Local acceptance is not provider qualification.
See [routing contracts and current verification](access-and-routing.md#channel-isolation-implementation-status).

## Supported serving stack

New server deployments use PostgreSQL and S3-compatible storage. Docker Compose
and Kubernetes are deployment choices around the same application.
See [Supported Server Stack](./server-stack.md) for entry points, profiles and
migration boundaries. File/SQLite paths below are historical migration/fixture
internals, not alternative deployments. Desktop/standalone runtimes are unchanged.

Container deployments retain the same control, execution and Evaluation roles;
they do not revive a combined API profile or require knowledge of replica count.
The local-storage launcher starts private PostgreSQL/MinIO services. External
storage is operator-provided. The managed serving contract requires verify-only
processes and shared stores, not a Kubernetes environment marker.
Startup credentials and release orchestration are described in
[Supported Server Stack](./server-stack.md#ownership-startup-and-recovery).

## Workflow repositories and serving composition

`routes/workflows/storage-services.ts` owns one installation's persistence
resources and shutdown lifecycle. Feature delegations select a narrow repository
(`projects`, `publications`, `execution`, `recordings`) instead of receiving the
combined adapter. This is a TypeScript dependency boundary, not authorization or
a new backend instance. Filesystem migration compatibility remains in its legacy
adapter; do not delete it as unused serving code.

The [workflow storage routing refactor](./workflow-storage-routing-plan.md)
separates filesystem project IO and execution loading from the compatibility
facade. It preserves these resource owners and intentional backend differences.
The plan records the preservation requirements and local verification.

The serving composition root injects `managed/operations.ts` to create shared
profile-health/Evaluation stores and the optional Evaluation coordinator with
narrow execution-source callbacks. Construction occurs once during owned backend
initialization, not inside the backend constructor.
This keeps failed factory configuration inside an already reachable resource
owner and keeps operational stores available for accepted shutdown flushes.
Offline managed adapters omit that factory. A getter arriving after drain cannot
create it; an earlier retirement request is forwarded to a newly created
coordinator before it can start. Factories must not start producers themselves.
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
are read. Legacy restore waits for active public metadata reads to settle,
including reads whose HTTP client has disconnected. The route checks for a
closed public response immediately before taking a run slot, across all storage
modes. A disconnect after admission leaves the accepted run under its normal
execution owner.

Managed lookups compare notification sequence numbers to detect access or
publication changes. Wall time controls only how long idle tracking entries are
retained. If an older lookup outlives a discarded change and its target can no
longer be verified, the existing bounded retry reads the current pointer.
Warm releases use the existing cache directly. See the
[admission contract and local checks](./published-endpoint-admission-plan.md).

## Managed legacy backup restore

`legacy-restore/service.ts` is the singleton control-backend owner for the UI's
destructive legacy restore. It runs archive/import work in a fixed child worker,
reusing the per-domain services exported by `migrate-workflow-storage.ts`; the
offline CLI retains its empty-destination contract. There is no new controller
deployment, Kubernetes Job, bucket sweep, or database swap.

The importer's explicit backend `restore` mode verifies the initialized workflow
schema and destination bucket before copying data, with background tasks disabled.
It must not use the fresh-target CLI `copy` mode: that can migrate schema and is
not authorized from a serving container. The deployment migration task (Compose
one-shot service or Kubernetes Job) remains the sole schema owner; restore requires
neither its identity nor Kubernetes permissions. The real local-cluster browser fixture and supervised
managed regression exercise this distinction.

`rivet_restore_control` stores the deployment binding, safe public journal and
encrypted recovery snapshot outside the application's reset tables. The private
schema and deployment binding initialize in one transaction on first install;
complete existing control tables require only ownership validation.
The deployment migrator holds that same restore coordinator across the ownership
preflight, workflow DDL and initial binding; an unfinished restore blocks upgrade.
Coordinator disposal shares one settlement promise across startup-failure and
shutdown callers, including the original failure, so concurrent cleanup cannot
close its PostgreSQL pool twice.
This closes the first-install check/commit race without a second coordination
system or changing normal read-only schema verification.
Serving APIs and the editor executor hold shared PostgreSQL session leases; the restore worker
requires exclusive ownership after drain. Maintenance is checked before settings
seeding, blocks ordinary routes, suppresses background jobs during validation
restart, and retains the administrator's authentication/settings snapshot for
control-only recovery. The existing supervisor receives a loopback/token-only
managed restart action. Lost browser connections do not own accepted work.
Running API workloads receive the same chart-owned storage bootstrap as the
migration Job, with their actual profile passed to the restore declaration.
The enable/installation values must reach every serving role; control alone gets
scratch and configured-consumer readiness URLs. Job-only environment rendering
cannot enable the feature or provide distributed writer fencing.

Deletion uses a closed table registry, rejects external foreign keys/custom
triggers/RLS/inheritance, takes table locks and truncates with RESTRICT. The registry
includes the recording-evidence journal. Only exact source-owned topology and
recording-deletion triggers are recognized, including their definitions, function
bodies and execution settings; a matching trigger name alone is insufficient.
Schema changes must keep this registry aligned and pass the managed restore
integration, including evidence-row clearing and unrelated-data preservation.
Workflow-object deletion captures exact references whose resource identities match their owning
rows, constrains them to the effective workflow namespace and binds their
ETag/current version. Unversioned deletion is conditional; unrelated objects,
unreferenced objects and unproven historical versions are not swept.
Runtime-library archives are always retained: their bucket-global fixed prefix
and content-derived migration IDs do not establish exclusive ownership. Their
catalog is still replaced, and the existing importer selects/verifies the backed-up
release. This rule also applies to inventories saved by earlier restore attempts.
New deletion inventories query only workflow artifacts; missing or protected
retained runtime archives cannot veto an otherwise valid replacement.
The installation
binding is the chart's namespace/release identity; sharing one application catalog
between independent Rivet installations is unsupported.

Current deployment-storage settings are an explicit preservation exception. Shared
OAuth settings are kept only when they provide the current administrator's UI
login; with key-based UI access, the source web-app OAuth settings are restored.
Ordinary settings, including UI environment values and
Browser-access flags, use the source import descriptors. Source archive hashes
are checked before normalization/import; native modules and ELF/PE/Mach-O runtime
binaries are rejected because this legacy format cannot certify platform or ABI
compatibility. Interrupted validation verifies the uploaded digest and rebuilds
only its UUID-owned extraction directory. The service owns its worker process,
terminates it during shutdown and resumes from the durable checkpoint on restart.
Validation cancellation waits for that worker to exit before cleaning scratch or
settling the request. Replacement cannot be cancelled after it is accepted.
The journal can advertise confirmation just before its validator exits; confirmation
waits for that owned task and then rechecks admission under the coordinator.
Validation cancellation also covers this handoff, without treating accepted
replacement work as cancellable.
Confirmation and retry recheck lifecycle admission after asynchronous preparation,
immediately before committing their checkpoint, not just when acquiring a lock.
Shutdown also owns an in-progress upload: abort its stream, persist the
non-destructive failure and release its coordinator before closing the control
store. Recheck admission after asynchronous lock acquisition. Failed advisory-lock
queries discard their connection rather than returning a possibly locked session
to the pool; worker deadlines use the same graceful/forced termination path as
shutdown. Table clearing likewise discards a connection if rollback cannot be
acknowledged, while preserving the original operation error. Legacy layout
normalization makes both private rename-parent directories
owner-writable, without changing the original backup's modes.
Terminal recovery retries encrypted-snapshot erasure without reclassifying a
verified restore as failed. A lost final restart acknowledgement closes the
current generation for normal supervisor recovery instead of requiring a
checkpoint that has already been erased.
Task-failure handling is bound to its original operation ID and cannot overwrite
completed, cancelled or ready-to-confirm checkpoints left by another owner.
Finalization coalesces per service and holds the coordinator while checking the
checkpoint, removing owned scratch and committing completion. Shutdown waits for
accepted finalization; the supervisor acknowledgement is bounded and the lock is
released before requesting restart.
After a restart acknowledgement, that service stops admission and progress
reconciliation until process replacement. It must not resend restart from the
next status poll or reclassify the supervisor's closing listener as a failed
restore. Warmup and normal serving each construct a fresh owner.
Permission preflight checks every required SQL privilege and conditionally deletes
fresh, restore-owned S3 probes in both artifact namespaces; Object Lock-protected
deletion candidates block replacement. Runtime preflight shares the importer's directory
validator without creating another full library-archive buffer.
It also checks conservative runtime tar/PAX scratch capacity before acceptance
and immediately before deletion. Intermediate runtime tars use the UUID-owned
restore PVC scratch, not the pod's bounded `/tmp`; the underlying importer still
buffers the artifact and therefore retains its existing memory tradeoff.
Document-scoped workspace epochs reject writes from older browser tabs after a
restore. Polling cannot overwrite a newer UI action response. Confirmation shows
source and destination counts, and ordinary validation failures do not restart or
interrupt the serving installation.
The panel addresses the single `/api/legacy-restore` router prefix. Browser mocks
must match that exact path boundary, not arbitrary suffixes that conceal duplicated
API prefixes. Uncached runtime config advertises maintenance so opening the normal
UI automatically selects the standalone recovery panel, including after a lost
start acknowledgement; progress polling can also redirect an already open panel.
Status reads have a ten-second deadline and resume sequential polling on timeout.
Small control requests have a one-minute deadline; a timed-out acknowledgement
is treated as potentially accepted and is never automatically resent. Uploads
retain their separate one-hour server receive window.
Only the verified extraction may normalize an unambiguous legacy runtime release
layout; the offline importer retains its strict source-freeze contract. A
replacement worker waits for the predecessor's coordinator lock, then rechecks
the checkpoint; it cannot overwrite a still-running owner's terminal state.
The existing server poll also reconciles idle service ownership: if a predecessor
outlives the replacement worker's lock wait, its eventual restart checkpoint is
still adopted. A non-destructive failure after serving resources were drained
restarts the original generation instead of leaving a permanently fenced UI.
Warmup retains its separate verification/completion owner; polling cannot restart
it prematurely. No additional timer or job runner is introduced.
Only terminal non-blocking checkpoints trigger serving recovery; uploading,
validation and waiting for confirmation are not evidence that serving was drained.
The installed workspace epoch is committed atomically with destructive
checkpoints and survives later cancelled/invalid uploads. Ordinary request bodies
keep their two-minute receive deadline while authenticated backup streaming has
a one-hour deadline. Read-only/SSE observers do not own durable work; drain counts
mutating HTTP requests plus the existing execution/storage owners instead.
Replicas retain a fenced, probe-responsive standby during long restores rather
than crash-looping. Warmup success requires healthy stores and an explicit warmup
marker, not a standby's maintenance probe response.
No production graph is run by restore verification.
An executor's lost serving-lease connection is fatal, not a graceful-drain
acknowledgement: it must not keep writing after PostgreSQL has released its lock.
Polling responses arriving after participant disposal do not trigger restarts or
other lifecycle actions, and its owned lease listener is removed after drain.
After releasing its lease, the editor stays paused through restart/completion
checkpoints until the co-located API requests the supervisor-owned restart. A
self-signal could race that request and look like an unexpected executor crash.

Regression owners: `legacy-restore.test.ts`, the real PostgreSQL/MinIO migration
fixture (including signed HTTP upload and the real child worker), the supervisor
maintenance/warmup/restart tests and headless `legacy-restore.spec.ts`. Live Kubernetes
and provider-specific Object Lock/conditional-deletion qualification remain separate
release evidence; mocked browser checks do not establish those guarantees.
The managed fixture additionally starts compiled APIs, the actual bundled editor
executor and the real supervisor, with independently restarted execution and
Evaluation peers. It requires automatic completion, healthy normal generations,
restored runtime caches and private UI environment visibility, then exercises a
test-owned empty endpoint while checking its restored internal-only access policy.
`test:legacy-restore-managed` is a focused entry to that same fixture and ownership
test; the default `test:migration-managed` keeps the full migration negative cases.

## HTTP Call response ownership

Published endpoints, web-app actions and hosted editor runs use the shared
[Core HTTP Call lifecycle](../CORE-ENGINE.md#http-call-response-lifecycle).
It releases discarded retry/error replies while retaining their status/header
evidence. Cleanup adds no awaited work to successful requests, changes no
admission limit and requires no server flag or database migration. It does not
change configured retries or establish whether a remote mutation took effect.
See the [implementation and validation record](http-call-response-cleanup-plan.md)
for real transport checks and local performance measurements.

## OpenRouter LLM execution

LLM Chat and LLM Profile share Core's first-class OpenRouter adapter across hosted
editor, Node executor, endpoints, web apps and Evaluations. Host runtime settings
resolve `openRouterApiKey` or `OPENROUTER_API_KEY`, also used by the OpenRouter
classifier provider. Do not special-case this provider in route
handlers or bypass the shared profile-health/recording lifecycle. Model discovery
uses the public catalog without sending execution credentials. See the
[LLM contract](../LLM-CHAT-V2-CONTRACT.md#openrouter-provider) for request,
reasoning-continuity, capability enforcement and pricing rules.
OpenRouter embedded-error normalization and stream-completion validation belong
to Core's model boundary, including errors received inside HTTP 200; hosts must
not infer success from the transport status or a synthetic EOF finish event.
Truncated streams fail before tool delegation; normal cancellation still aborts
the request. Rejected structured replies retain reported physical-call cost.

## Hosted editor integration boundaries

Runtime results forward Core's numeric `cost` and object DataValue
`costBreakdown` with USD `{ llm, classifier, other }` subtotals. Core owns
aggregation across nodes, nested graphs, delegated tools, and managed async work;
transports must not re-sum bounded diagnostics. Early outputs are provisional
snapshots; terminal outputs include late managed work. Unknown prices keep the
known subtotal incomplete. Existing endpoint output unwrapping is unchanged:
selecting a user value does not inject metrics into that value. See
[execution data flow](../EXECUTION-DATA-FLOW.md).

Editor Browser/Node transports share authored run capture and selection in
`packages/app/src/hooks/preparedEditorRun.ts`; `EditorRunSession` owns per-run
cancellation/cleanup without taking ownership from the project-scoped executor
runtime registry. Remote preparation rechecks the original project and ready socket and
uploads immediately before dispatch. Early HTTP/graph output remains distinct
from terminal completion and must not dispose recording/event owners.
Remote Evaluation preparation and trial dispatch use the same captured
ready-connection fence. A reconnect, even to the same URL, cannot redirect a
prepared trial, attach its recorder to a replacement socket, or receive its
cancellation. Durable hosted Evaluations retain coordinator-owned cancellation.
Evaluation upload keys are prepared once, but each trial checks the shared
upload slot immediately before dispatch and restores its definition if needed.
Upload caches are weakly keyed by socket identity, not active-tab lifetime or
executor URL; separate project runtimes and reconnects cannot share a warm slot.
Partial upload failures invalidate the previous slot key rather than silently
reusing an executor that already accepted some replacement data.

Evaluation UI uses separate definition/dataset/history/comparison views and a
dedicated history hook. Durable run commands remain project-scoped; navigation
does not cancel already accepted persistence. Suites/datasets/baselines remain
instance-library resources, including when a baseline command finishes after
switching projects. Server storage contracts and transactions are unchanged.
An off-screen completed mutation invalidates only its originating history cache.
Same-run renames are ordered at the stable store boundary, independently of panel
lifetime; this is client coordination, not a replacement for adapter transactions.

Library creation/reassignment/removal and file transfer have separate command
owners. Commands recheck current dependencies and running-suite constraints;
asynchronous dataset replacement rejects newer edits. Recording hydration cannot
change a workspace after its originating scope has disappeared. Editor sessions
also own recording finalization, so cleanup waits for the accepted recording tail
without taking over the executor connection. See the
[ownership and verification checklist](../EXECUTION-REFACTOR-ACCEPTANCE.md).

## Serving module boundaries

The server composition in `server.ts` registers resources with
`ServerResourceLifecycle` in caller-before-store disposal order. Startup is
single-flight; synchronous admission fencing precedes drain. A failed fence is
retried before disposal, and a failed close retains that resource and its
downstream dependencies. Confirmed closes alone detach ownership. Existing
workflow generation leases, worker unknown-outcome rules and recording drains
remain in their owning services; the lifecycle does not replay transactions.
`server-activity.ts` provides typed maintenance probes, including queued catalog
reads and writes. Invalid/unavailable counts fail closed. Transport admission and
foreground-versus-terminal execution tracking remain separate.

`workflow-inputs.ts` normalizes public paths once, with physical containment still
enforced by the filesystem adapter. Backend contracts accept typed operations,
not arbitrary request values. Recording pagination uses one named
`WorkflowRecordingPageQuery`, with mutable input filters captured before async
delegation. `workflow-failure.ts` carries stable conflict/busy codes through
worker error envelopes; adapters inspect native SQLite extended result codes,
not error prose. Mutation message translation preserves the original structured
conflict code; it must not turn a state-change or destination conflict into an
unclassified HTTP error. Missing published Subgraph fallback requires the specific
publication-missing code, not any 409 response.
SQLite uniqueness translation is statement-scoped: project destinations and
web-app slug writes identify their domain constraints at the catalog boundary.
Publication-version, recording and composite web-app identity collisions remain
internal failures. Never blanket-map `SQLITE_CONSTRAINT_*` to a route conflict.
Worker loss retains its unavailable code and adds
`operationOutcome: unknown | not-dispatched`, distinguishing dispatched work
from queued work without automatically replaying either.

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

`legacy-workflow-commands.ts` owns legacy project/publication locking and
post-mutation invalidation hooks. `legacy-project-storage.ts` owns filesystem
tree/hosted IO, identity-safe saves and post-commit statistics. It receives the
execution invalidator from composition in the compatibility facade. Hosted saves
capture their input before adapter acquisition or writer waits; filesystem saves
reuse the normalized written contents for statistics and the returned revision.
`legacy-execution-storage.ts` owns filesystem execution/reference loaders,
targeted web-app access-policy reads and cache/policy invalidation; the existing
execution cache and source implementations remain unchanged. Published and
latest web-app loads share one implementation after selecting the executable
file; source paths and publication bindings still identify the saved project.
`filesystem-project-identity.ts` supplies the physical ID scan shared by saves
and cross-project Subgraphs, independently of UI/tree projections.

`storage-backend.ts` retains mode selection, compatibility exports, capability
guards, indexed-reference admission/deadlines and shared recording policy.
Publication dispatch selects one narrow repository inside each supported command
case, after synchronously capturing the reviewed command. Unsupported commands
reject before opening storage; filesystem commands enter their existing writer
without another await. Short project/recording delegations remain explicit. This
is not a universal repository or SQL framework; legacy IO result nullability and
mode-specific web-app binding/path mapping remain deliberate.

Web-app preparation, request-context normalization, runtime options and recording
identity live in `web-app-execution.ts`, shared by HTTP and WebSocket adapters.
Authentication HTML belongs to `web-app-auth-presentation.ts`; HTTP routing,
redirects, action body admission and web-app response delivery belong to
`web-app-http.ts`. `execution.ts` owns the four workflow endpoint routers and
retains compatibility re-exports for both web-app routers and shared helpers.
`execution-http-support.ts` holds the existing common HTTP response, timing,
telemetry and published-admission helpers without registering routes or adding
request work. The web-app module owns one preflight counter and prepared-action
map shared by its published/latest routers; app mounts and their middleware
ordering remain unchanged.
WebSocket origin checks, session fencing and early-response behavior remain
transport-specific. Neither adapter acquires a second run-session owner.
The [web-app HTTP separation plan](web-app-http-separation-plan.md) records the
extraction scope, compatibility contracts and verification evidence.

Recording catalogs, run search, replay downloads, deletion and run-statistics
HTTP routes live in `routes/workflows/recording-http.ts`. Its registration
function attaches the existing handlers directly to `workflowsRouter`; it
receives the parent's timing middleware, JSON parser and request-abort helper.
The parent retains GET cache headers, graph-reference cancellation and the
compatibility exports. Storage, search, statistics and execution owners are
unchanged. See the [recording HTTP separation record](recording-http-separation-plan.md).

Publication and saved-version HTTP handlers live in `routes/workflows/publication-http.ts`.
Two startup registration functions retain the original history and publication
blocks on `workflowsRouter`, with the graph-reference routes between them. They
reuse the parent JSON parser and existing tree notifier; publication policy,
reviewed-state capture, transactions and execution remain in their existing
services. The small private path schemas call the same shared normalizer.
See the [publication HTTP separation record](publication-http-separation-plan.md).

App Settings keeps ordinary settings, session projection, parser instances and
compatibility exports in `routes/app-settings.ts`. Startup registration attaches
the sixteen local-upgrade handlers from `routes/local-upgrade-http.ts` and ten
VM-migration handlers from `routes/vm-migration-http.ts` to that same router.
There is no nested router or new operation owner: the local and VM services keep
their existing shared job state. Authentication order, bounded parsing and
streamed download settlement remain unchanged. The
[HTTP separation record](app-settings-http-separation-plan.md) documents checks.

The Evaluation API keeps one router in `routes/workflows/evaluation-runs.ts`,
with its two body parsers, compatibility exports and thirteen run/evidence
handlers. Startup registration attaches five hosted-control handlers from
`hosted-evaluation-http.ts` and five shared-library handlers from
`evaluation-library-http.ts`. The existing stores, coordinator and library
notifier still own operations and lifetime; these modules only handle HTTP.
No nested router or request-time forwarding is added. See the
[Evaluation HTTP separation record](evaluation-http-separation-plan.md).
The library notification stream subscribes before its initial revision read and
carries the newest observed revision into its opening state. A concurrent save
cannot fall between the read and subscription. Failed reads and disconnected
clients release the temporary listener; this adds no workflow execution work.

Workflow contracts live in `routes/workflows/data-backend.ts`, independently of
the PostgreSQL implementation. Project IO, publication, execution sources and
recording repositories are separate interfaces; `WorkflowDataBackend` composes
them for adapter registration. New consumers should depend on the smallest
repository they need. Managed compatibility types re-export these contracts,
rather than making SQLite derive its API from the managed backend class.

`publication-policy.ts` owns reviewed-state validation, version increments,
endpoint-name/access validation and endpoint publication identity. Adapters
translate their pointer representation into that policy and recheck it inside
their existing atomic mutation boundary. Draft-publishing commands check the
reviewed draft; access/unpublish commands check project identity and publication
version without requiring an unchanged draft. Endpoint access requires an active
endpoint publication, not merely a saved endpoint preference or retained history.
Route uniqueness, artifact integrity, locking, rollback and invalidation remain
adapter-owned. No generic transaction abstraction replaces those guarantees.
The command dispatcher snapshots reviewed preconditions before asynchronous
delegation; SQL adapters also snapshot them at direct-call boundaries. A caller
mutating its request object during a writer/row-lock wait cannot change the
publication state that the command was authorized to act on.

`WorkflowStorageServices` owns one serving installation's workflow adapter,
operational stores and retention timer. `storage-composition.ts` is the serving
construction site and captures the selected generation and managed connection
configuration. The mode cannot change during that owner's lifetime. Existing
route entry points forward to the owner; offline migration adapters remain
separate and never join serving timers. On shutdown, reject new resource
construction and fence managed producer startup immediately, then wait for
initialization/retention and producer shutdown, flush recordings and their health
evidence, and close resources. Existing
resources remain available during persistence drain. Failed initialization is
retryable only after confirmed resource cleanup; unknown cleanup outcomes retain
the old owner. Failed disposal must never detach it or admit a replacement.
Managed initialization is single-flight and cannot restart the coordinator after
drain begins, including through health/Evaluation store getters.
Shutdown fences an already-constructed managed adapter before awaiting its late
initialization, so the initializer cannot start a coordinator during shutdown.
Deferred adapter construction that has not begun is canceled without allocating
resources; an initializer already running is still awaited and disposed.
The owner's public operational-store getters route to the selected backend;
managed owners never construct filesystem health/Evaluation stores. Resource
shutdown confirms catalog termination before closing local operational stores,
so accepted deletion hooks retain access to them. An unconfirmed catalog close
keeps those stores open and the owner fenced. Operational-store closes are
independently settled even if a disposer throws synchronously.
The owner exposes a single-flight `drain()` independently of `dispose()`:
drain fences new construction, stops producers and flushes persistence, while
disposal reuses that drain and confirms catalog termination before closing stores.
HTTP/WebSocket admission and active-run waits still belong to the server; do not
close storage merely because a transport has delivered its foreground response.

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
counts remain available to scrapes, offline migration and drain checks. The
capacity is `null` without policy, so metrics omit its gauge rather than claim
an unlimited or stale limit. This never permits admission before initialization.
Scheduled recordings check the same dataset-capture policy before exporting
datasets. Excluded datasets are never loaded just to be discarded by the writer,
so an unavailable exporter cannot prevent a dataset-free replay from being saved.

Legacy saves initialize the required index without requesting retention cleanup.
Explicit startup cleanup remains ordered before writers; a failed cleanup does
not invalidate the index. Regular cleanup follows the post-save callback so
diagnostic retention holds can be installed first. Post-save notification failures
cannot erase a committed replay, alter its outcome or trigger another insert.
The filesystem writer ends its rollback scope once the index is committed.
Diagnostic error inspection and logging are both best effort, so even an error
with throwing accessors or a failed logger cannot interrupt the write queue.
The same rule applies to cleanup and queue-overflow reports: failed reporting
cannot invalidate storage initialization, interrupt drain or turn a rejected
recording into a graph failure. Cleanup diagnostics identify the `cleanup` phase.
Persistence diagnostics contain bounded project/graph/correlation identifiers
and serialization, persistence or notification phases, never raw provider errors.
See the [recording persistence repair plan](recording-persistence-fix-plan.md)
for scope, regressions and deployment limits. The queue remains process-local;
this change does not provide durable retries after a process or storage failure.

These boundaries are maintainability refactors, not a measured production latency
claim. They do not alter database schemas, artifact formats or API revision IDs.

## Serving-path refactors

The serving SQLite workflow catalog has one worker-thread connection owner.
Complete catalog operations cross the boundary, not SQL fragments. Transactions,
schema/integrity checks and artifact preparation retain their owning invariants.
The HTTP process retains maintenance/write leases and operational deletion hooks.
Worker initialization is single-flight. The queue allows at most 64 outstanding
operations and 128 MiB of serialized arguments; overload rejects before dispatch.
Both queued and active catalog RPCs count toward maintenance drain, including
reads. Parent write leases still cover full multi-operation mutations and host
callbacks. A worker owner snapshots its selected database/artifact paths before
lazy startup. `withSignal()` cancels only queued work and releases its admission
bytes; dispatch removes the cancellation listener. Dispatched work must report
its real outcome, and a canceled drain wait never cancels a running transaction.
Readiness passes its abort signal to the queue so expired probes cannot accumulate
behind slow storage. Shutdown always remains available even with an aborted signal.
Shutdown drains accepted work and awaits worker termination before returning,
including when the catalog's close operation fails. The close RPC remains counted
by drain/status until that acknowledgement; receiving the SQL close reply alone
does not release it. Closing an unused owner never starts a worker. Backend
initialization publishes write policy only after success; rejected mode changes
cannot disable a writer or enter writer leases on a verifier. A lifecycle revision
prevents late initialization from reopening admission after shutdown starts.
Serving worker owners are terminal after close; offline direct adapters retain
explicit reopen support after shutdown completes. Worker loss holds pending write
leases until termination completes, then fails requests without replaying writes:
a dispatched operation may have committed, so reload
durable state before retrying. Offline conversion/verification keeps its direct
catalog adapter. Other operational stores are not silently moved to this worker.
If the termination request itself throws or rejects, pending operations and drain
remain held until an independent worker exit confirms SQL has stopped. Further
shutdown errors are contained, not treated as exit. A canceled/timed-out drain
wait cannot release those reservations; never force a generation switch around
an unconfirmed old worker. Successful termination uses the normal acknowledgement
path without an extra wait or retry.

Execution materialization reuses immutable source bytes and a bounded parsed-data
cache, across local and managed storage. Each load returns detached project,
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
proof. See the [refactor implementation record](hosted-evaluation-persistence-refactor-plan.md).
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

Managed migration 15 adds the partial pending-projection index. Running header
storage requires a schema-15 reader, so release manifests no longer declare
schema-14 or older images safe rollback targets. Quiesce older managed API readers
and Evaluation workers before this format cutover; do not mix old and new readers
or coordinators, or override the schema window to make an older reader start.
The deployment helper requires an explicit maintenance cutover for incompatible
or unidentified installed readers. A release-scoped, compare-and-swap journal
records an expiring runner lease and exact candidate identity. It disables HPAs,
stops ingress before readers, waits for pod termination without forced deletion,
then installs and probes a paused validation release before resuming traffic.
Direct migration also checks reader/controller inventory using namespace-scoped
RBAC. Unknown/old pods or recreatable old controllers block migration. Operators
must first drain accepted runs, pause external reconcilers and ensure all database
consumers belong to the release; Kubernetes labels are not a global database lock.
An unknown outcome never triggers automatic rollback/resume. Repair forward with a compatible
image. Ordinary local/browser Evaluation persistence and historical run formats
remain compatible and unchanged.

Worker and parsed-cache metrics use finite, payload-free labels. Queue/active
counts and reserved argument bytes include all owners; worker instances remain
counted until termination acknowledgement. Histograms separate queue wait,
dispatched RPC, startup/shutdown, parse, admission accounting and clone time.
Cache retained bytes are conservative budgets, not exact heap usage. Prometheus
scrapes read in-memory counters only and never issue catalog SQL.

The [refactor completion checklist](./serving-refactor-verification.md) maps these
boundaries to executable regressions and a disposable component benchmark. Replay
artifact deduplication and cross-run compiled-plan caching remain deliberately
deferred; neither is required by these narrower refactors.

## SQL and immutable-artifact boundaries

Explicit bundles are tree-owned containers, not execution roots. Migration 16
stores a stable folder UUID; membership is projected into tree/editor bindings.
Duplication prepares immutable artifacts and commits the complete group atomically.
The same identity bounds shared Remote Debugger sessions and passive projection.
See [project bundles](project-bundles.md) for topology and copy contracts; publishing
and cross-project execution remain project-owned.

Ordinary SQLite draft saves use a focused catalog update. They preserve active
publication, historical version and web-app artifact references without loading
their bodies, rewriting child rows or rebuilding the folder table. Only changed
draft/dataset artifacts are published; the metadata snapshot is rechecked inside
`BEGIN IMMEDIATE`, including concurrent moves/publication/access changes. Missing
legacy tree summaries may require reading the current draft pair once. Route
ownership is unchanged by this operation.

SQLite workflow readiness is a bounded metadata probe, not a database-wide
integrity scan. Catalog initialization still verifies schema, SQLite integrity,
foreign keys and routes; `LocalWorkflowCatalog.checkIntegrity()` is the explicit
full check. Per-endpoint recording retention partitions by workflow identity and
trimmed, case-folded historical endpoint name, matching managed PostgreSQL.
The recording maintenance pass also collects unreferenced local artifacts in
bounded batches. Collection has a 24-hour default grace period (minimum one
hour), excludes staging/unknown files, and scans references in yielding chunks
of 100 compact metadata rows without holding a writer lock. A separate read
connection's `data_version` is checked under the final writer lock: any
intervening catalog write defers deletion until a later pass, including writes
through the collector's own catalog instance. Only the candidate hashes are
retained in memory. File identity is rechecked under that lock. Drafts,
publication history, web apps, replay artifacts and runtime libraries protect
shared objects. Writers
check prepared-object presence under that same lock before publishing pointers;
a racing collector cannot leave a committed dangling reference. This is local
generation collection, not permission to prune retained source roots or backups.

Publication/access and folder/project moves use focused metadata mutations too.
They append new history only, keep unchanged artifacts and child rows, and guard
path topology and revisions atomically. Web-app slug swaps release old claims
inside the same transaction before assigning new ones. Explicit historical
restore and project creation retain the general snapshot path.

Managed hosted draft saves prepare immutable objects outside database
transactions and recheck the observed workflow metadata under the row lock before
publishing revision pointers. A change during preparation produces a conflict,
not a last-writer-wins save. No-op saves do not upload a redundant revision.
Unused/precommit objects go through reference-aware deletion intents, including
uncertain commit outcomes. Transaction-local lock/statement timeouts are 5/60
seconds. Commit/rollback hooks run only after releasing the pool connection;
cleanup must not acquire another connection while retaining the first one.
Shared managed pools also default to a 60-second server statement deadline and
65-second driver query deadline for ordinary reads outside transactions. Explicit
pool configuration can override these operator limits.

PostgreSQL connection URLs cannot override the selected TLS policy. The legacy
`sslmode` URL hint is discarded; other `ssl*` and `uselibpqcompat` query options
are rejected without echoing credentials. The explicit deployment mode owns
certificate verification, and `disable` explicitly sets `ssl: false` rather than
inheriting driver environment settings. This applies to settings/listener,
workflow and runtime-library connection boundaries.

New S3 revision/recording keys carry an `artifact-v1` descriptor suffix with the
expected stored SHA-256, stored size, decoded size and encoding. SQL retains the
whole immutable key; S3 metadata cannot redefine the expected descriptor. Uploads
use conditional creation and verify existing bytes on an idempotent retry.
Managed recording traces default to Brotli quality 4; explicit gzip/identity
configuration remains supported. Project/dataset snapshots and legacy local
recording formats retain gzip/identity. All report actual stored and decoded
sizes. Stream reads and decompression enforce a 100 MiB per-artifact bound;
oversized or corrupt objects fail closed. Earlier descriptor-free plain-text
objects remain readable within that bound. Recording input-search workers receive
the descriptor's encoding. Payload uploads/reads have a five-minute absolute
deadline in addition to transport timeouts. Reconciliation recognizes both key
generations, including unique recompressed trace names. The source-only
[recompression tool](recording-brotli-plan.md) uses byte-verified pointer swaps
and the normal deletion outbox; it does not install a background task.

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
objects stop receiving new references. Schema 23 is a maintenance cutover
that retires older readers before opening managed storage. See the
[snapshot sharing plan](recording-snapshot-sharing-plan.md).

Historical recording conversion is an optional source-checkout operator
command, excluded from serving images and normal maintenance. It checks a
bounded page, compares the decoded replay, and verifies the replacement before
changing the pointer and
queuing the original blob in one transaction. It reads no live project
revisions. The retention owner deletes replaced blobs after checking their
references. A replay request that encountered a retired key reads the current
pointer once after a missing-object response. See
[historical compaction](recording-snapshot-sharing-plan.md#compact-existing-recordings).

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
Precopy-aware migration stores forward descriptor uploads through the immutable
boundary; legacy server-side text precopy remains only for descriptor-free writes.

Evaluation history uses `GET /api/workflows/evaluation-runs/history`: compact
headers, keyset pagination by `(started_at, run_id)` descending, 25 rows by
default and a maximum of 100. Cursors are bound to project/suite scope. Both SQL
backends strip trial/evidence bodies in SQL for current-format runs; bounded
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
The timer and project-scoped write-side cleanup share a maximum of 100 expired
rows per pass; saving a recording cannot drain an entire backlog in its writer
transaction. Other projects and non-temporary recordings are excluded from
write-side expiry cleanup. Background cleanup checks the maintenance marker in
legacy mode as well as selected SQLite, even without a configured control
journal: the HTTP barrier alone cannot protect an in-process timer during backup.
The expiry index is installed only when writes are permitted, including selected
live SQLite. Paused validation neither creates the index nor deletes rows.

The operator migration CLI now exports the selected validated live SQLite
generation to a separate PostgreSQL/S3 destination. It never substitutes retained
legacy files. It requires a stopped/quiesced source and durable maintenance
barrier, streams projects individually, preserves catalog identities, history,
compressed recording contents and operational domains, verifies the frozen
logical source again, and opens the
destination serving gate only after exact verification. This is an offline CLI
adapter. The authenticated Migration tab can also run this adapter through a
supervised maintenance/drain barrier without requiring a migration enable flag.
Neither path switches traffic or hot-selects another backend. See
[VM-to-managed migration](./vm-to-managed-migration.md).

## Scheduled runs

The sidebar's **Scheduled runs** action manages a server-owned durable SQL queue,
not browser timers. Local `scheduled-runs.sqlite` and managed schema 14 share the
transactional claim/revision contract. Execution uses saved project identity and
the shared hosted processor policy, waits for full completion, and records root
and called-project runs without adding endpoint statistics. Maintenance drains
scheduled preparation/execution; uncertain worker loss is never automatically
retried. See [Scheduled runs](./scheduled-runs.md) for calendar, lease, input,
recording, backup and restored-installation guarantees and limits.

## Portable saved-project exports

**Download bundle** connects API-owned snapshot collection and streaming
ZIP jobs to Core-owned manifest validation and the public Node `loadProjectBundle`
loader. Explicit project/version bindings preserve matching datasets and Subgraph
wire contracts; local execution never guesses server paths. Legacy aliases obtain
their artifact-owned datasets through the additive reference-loader hook, not the
caller's provider. Captured files feed a backpressured ZIP writer without raw
staging, then one final source check gates atomic publication. The same authenticated
download contract serves filesystem, local SQLite and managed PostgreSQL/S3 sources;
the ZIP always lives in private control-API scratch, not authoritative source storage. See
[Portable project bundles](project-bundles.md) for ownership, limits, lifecycle,
security, release requirements and regression commands.

## Development frontend modes

Production HA uses a separate, immutable browser-asset boundary, owned by
`packages/studio-server-web/production/`. A web replica publishes its compressed
content-addressed build to installation-scoped S3 before readiness, then serves
current HTML and any retained version's import/CSS/worker graph. The dashboard's
iframe is pinned to its build; browser code receives no storage credentials.
Files are never silently expired or replaced, so an old tab needs neither a
reload nor an old pod. See the [browser continuity contract](archive/ha-rolling-upgrades.md#production-browser-version-continuity)
for bounds, retention policy, authentication and release certification. Ordinary
static/non-HA and development servers keep their existing entry points.

Ordinary dev uses Vite HMR. The optional `studio-server:dev:tunnel` launcher uses
the same stack and data with a supervised Vite build watcher and independent
HTTP/SSE server (`packages/studio-server-web/dev/`). Builds are published as
immutable, content-deduplicated generations. An HTML base precedes all asset
references, and the iframe carries the dashboard's generation ID. A failed build
cannot replace current HTML or remove old lazy chunks. The HTTP supervisor owns
publication and bounded-cache collection. Generation-scoped SSE connections pin
open tabs; asset/HTML responses and a five-minute disconnect grace protect reads
and reconnects. Collection reclaims only unused history, never the current build.
Legacy unscoped clients conservatively pin all history. If pinned builds still
fill the cache, publication fails visibly and retries after five minutes rather
than evicting a live editor. Compiler children await publication, and replacement
compilation waits for retired publication cleanup before reusing build output.

Refresh permission belongs to the editor's live Jotai store and committed browser
recovery, not just the dashboard's active-project dirty dot. A development-only
handshake checks all tabs, active work and checkpoint durability, briefly blocks
input, and is checked synchronously by the same-origin dashboard before reload.
Node drags, wire connections and focused inline inputs also block refresh before
the input lock is applied; they need not have committed a dirty edit yet.
The development status stream retains nginx UI authorization. No production
launcher, data authority, API/executor watcher or Kubernetes behavior changes.
See [Development](development.md#tunnel-friendly-development).
`studio-server:verify:tunnel:integration` owns a separate disposable code fixture
for source rebuild/failure/repair and browser measurements. It neither migrates
data nor restarts the operator's API/executor stack. Actual tunnel forwarding and
live backend execution remain separate acceptance checks.

## Trusted-client access

Authentication bypass uses verified client IPs/networks, never hostnames. The API
owns the policy, while nginx supplies authenticated address provenance. See
[Trusted clients](trusted-clients.md) for migration, forwarding peers, dummy OAuth
isolation, and long-lived connection revocation. Hosted executor upgrade authorization
uses the control API rather than trusting clients merely because they share its network.

## Repository layout

- Rivet and Studio Server are packages in one Yarn monorepo. Upstream editor,
  runtime, and public package behavior remains owned by the existing Rivet
  workspaces; hosted product behavior remains owned by the Studio Server
  workspaces. A cross-package change is valid when that ownership is explicit.
- `packages/studio-server-web/` contains the hosted dashboard, browser entrypoint, and the tracked alias-based override layer for upstream editor behavior.
- `packages/studio-server-api/` contains workflow management, publication, recordings, runtime-library management, native IO shims, plugin install/load routes, and guarded shell/config endpoints. Filesystem project references treat hint paths as candidates rather than authority: a hinted project must retain the referenced project ID, otherwise the loader resolves the current project path by that immutable ID. This preserves published references when a project is moved or a former hint path is reused.
- `packages/studio-server-shared/` contains browser/server contracts such as hosted env constants, editor-bridge messages, workflow types, and recording helpers.
- `packages/studio-server-executor/` is the packaged Node executor used behind the executor websocket.
- `packages/studio-server-bootstrap/` contains runtime/bootstrap code used by the API and executor processes in containerized modes.
- `deploy/studio-server/images/` contains the canonical image build definitions plus shared proxy-image runtime assets.
- `deploy/studio-server/compose/` contains Compose files, Compose-only Dockerfiles, and Compose-only proxy templates.
- `deploy/studio-server/scripts/` contains Studio Server launchers, environment loading, and deployment verification; root `scripts/` remains shared Rivet tooling.
- `.github/` contains CI workflows.

## Runtime shape

The normal existing single-host local migration is browser-operated, including
private control preparation and coordinated API/executor restarts. The combined
supervisor owns the private `local-upgrade-ui.mjs` configuration and per-boot loopback
control capability; the operator API owns authorization, revision/drain checks and
durable transitions. A separate App Data path/installation-identity binding prevents an absent
control volume from becoming a legacy fallback. UI convenience never bypasses
offline owner leasing, archive verification, paused runtime validation or explicit
irreversible write resumption. Custom/manual deployments and unstartable/corrupt
installations retain the documented protected recovery path.

Shutdown deadline races cancel their timers when work completes, so an idle API
can exit cleanly before the supervisor's forced-shutdown deadline. Migration status
includes combined runtime readiness; automatic validation never races executor startup.

The local files-to-SQLite upgrade is explicit for existing supervised single-host
deployment. Its durable generation selects workflow/recording metadata, plaintext
App Settings, runtime-library authority and operational SQLite snapshots together.
API and executor share a startup revision and remain fenced until paused
activation has been validated and writes explicitly resumed. Return-to-legacy
and offline recovery are available only before that write boundary. A genuinely
empty supported Compose installation initializes SQLite automatically before API
or executor launch. Any entry in any of the four source roots (even an empty
folder or settings-only installation) retains the legacy upgrade path. Kubernetes
remains PostgreSQL/S3. See
[Local metadata storage upgrade](local-metadata-upgrade.md) for provisioning,
backup certification, restart/recovery and the required real-data rehearsal.

`initializeNewLocalStorage` runs under the supervisor's reserved-volume owner
lease. Its private `initializing` record distinguishes interrupted first start
from legacy UI provisioning; failures never launch a legacy fallback. The offline
`initializeEmptyLocalInstallation` rechecks empty roots and the independent UUID
binding, stages and verifies the ordinary catalog/settings schemas, seeds default
App Settings and empty operational SQLite databases, and commits a certified live
generation before publishing `ready`. Its certificate explicitly identifies an
empty installation, not a restored backup. Repeated initialization verifies the
same generation; ordinary restarts never rerun it after user writes. Lost or
corrupt established control/binding records remain startup errors. Settings hides
the upgrade tab for completed/fresh SQLite and managed deployments; incomplete
legacy or paused upgrade states retain their operator controls and reload reminder.

Supported Compose proxies poll the authenticated, non-secret
`/internal/app-settings/proxy-config` projection, just like managed proxies.
Public routes and proxy limits therefore follow SQLite settings without writing
legacy JSON projections. The existing nginx validator/reloader retains the last
valid configuration across temporary API failures.

Before activation, the paused operator UI can create/download a four-root
backup and verify its actual archive in isolated scratch. A background job,
private control-volume archive and pause/revision/source-bound receipt own
this flow; download completion/off-VM storage remains an explicit operator
attestation. New local SQLite settings require no key. Exact read-only tree/project/history
exports stay available during maintenance without warming filesystem caches.
All mutation and execution paths remain fenced.

Supported Compose startup discovers retained UI/manual control roots automatically;
the enable flag is retired. New private bootstrap records bind an installation UUID,
not a secret, to the persistent volume and App Data. Local settings schema version 2
stores JSON with existing CAS/revision and integrity guarantees. Version-1 encrypted
rows convert transactionally only on writable startup, preserving revisions and
timestamps. Paused/read-only verification retains original bytes/proofs. Legacy keys
are decode-only compatibility inputs; missing keys cannot authorize resetting data.
Managed PostgreSQL settings continue to use AES-GCM encryption.

### Runtime environment overrides

The wrapper owns UI-managed runtime variables through the versioned App Settings
repository (legacy JSON, selected local SQLite or managed PostgreSQL). Its list API returns names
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

Kubernetes stores every App Settings domain as an encrypted, revisioned PostgreSQL row. Control and execution API replicas capture the same immutable settings snapshot at each request boundary, then converge across replicas through PostgreSQL notifications with revision polling as the durable fallback. The editor executor calls its co-located backend API over loopback in Kubernetes and the `api` service in Docker, so environment-overlay saves become available to new runs without a deployment restart or a shared settings volume.

### Managed app-settings authority

Explicit freshness checks, such as execution-environment reads, share adjacent
checks only while they are queued and have not started, with at most eight
callers sharing each check. The bound avoids releasing a whole execution burst
from one I/O completion. A write or another queued operation breaks that group;
an already-running check is never reused for a later caller. Every waiting
request installs the check's exact refreshed snapshot in its own async context,
including unchanged-file-signature reads.
Ordinary request-scoped `read()` remains pinned. There is no time-based cache
or relaxation of backend synchronization and freshness checks.

The typed `VersionedSettingsRepository` keeps one contract across deployment shapes. Fresh/upgraded supported Docker installations use private plaintext SQLite settings with revisioned writes; legacy single-host file mode uses atomic JSON files and a process-local watcher. Kubernetes sets `RIVET_APP_SETTINGS_BACKEND=postgres`: migration 2 creates `app_settings`, each payload is encrypted with AES-256-GCM and authenticated against its domain key and schema version, writes use monotonic compare-and-swap revisions, and API replicas invalidate caches through `LISTEN`/`NOTIFY` plus a five-second revision poll. Notification publication happens after commit and cannot turn a committed settings save into an API failure. A replica acknowledges a newer revision only after its matching repositories refresh successfully, so a transient read or decrypt failure remains retryable by the poller. Schema verification requires the settings table, every column/default, and the cryptographic field-shape constraints. `AsyncLocalStorage` pins one immutable snapshot per HTTP request so a settings update cannot mix old and new policy inside one request.

The PostgreSQL notification connection is owned before connection/LISTEN completion: early errors are observed and shutdown closes an opening client. Reconnects are coalesced; late events from an old socket do not affect its successor. Initialization cannot start a poll timer after disposal. Live published concurrency is a control-only domain: its committed subscription updates the in-memory admission counter instead of adding an eager settings read to each run.

An existing VM is not converted by changing this settings domain. The migration wizard stages content-addressed project snapshots while the VM is live, then freezes the source and copies filesystem workflow, publication, recording, Evaluation, health, runtime-library and App Settings state into an independently configured managed destination. The destination gate blocks serving APIs and the Kubernetes schema Job during an incomplete import; a separate exact verification pass opens it. Managed route materialization is probed read-only, including endpoint access and web-app policy, before routing changes. Its operator sequence and remaining manual execution/cutover checks are in [VM to managed migration](vm-to-managed-migration.md).

When metrics are enabled in managed mode, maintenance/outbox and reconciliation observations are recorded only while their existing background paths run; `/metrics` renders that in-process state without new PostgreSQL or object-store work. The App Settings listener/poll metrics are deliberately replica-local: a successful poll proves only that API process refreshed its revision index, not that every replica has converged.

`RIVET_APP_SETTINGS_ENCRYPTION_KEY` should come from a dedicated Kubernetes Secret or Vault value; `RIVET_KEY` is only a compatibility fallback. Rotation requires a compatibility rollout before the primary swap: first deploy every pod with the old primary and new secondary, then deploy the new primary and old secondary, and remove the old key only after a final healthy rollout. Reading a fallback-key row re-encrypts it with the local primary; the compatibility rollout ensures every pod can decrypt either form during the second rolling overlap. Losing every key capable of decrypting a row is intentionally fatal rather than silently replacing security-sensitive settings with defaults.

The migration Job owns first installation and legacy import. It validates Helm/Vault deployment-storage values in memory to connect to PostgreSQL and migrate the workflow schema, including migration 2's `app_settings` table. It then enables the PostgreSQL settings backend and seeds each absent row independently: a matching regular, valid legacy JSON file wins for that domain, while a missing or unusable legacy file uses the candidate bootstrap/default. The read-only legacy root is never substituted for the whole candidate root, and each imported source records its hash. An existing deployment-storage row is never overwritten by Helm values; location and credential drift is reported without logging secrets. PostgreSQL is the sole settings writer after cutover, with no dual-write period or Kubernetes startup settings-file projection. APIs load storage settings directly from PostgreSQL; the co-located executor waits for an authenticated loopback configuration response. The proxy has no app-data mount and receives a deliberately non-secret snapshot over its trusted internal API route.
The route map below describes logical ownership. In `RIVET_API_PROFILE=combined`, one API process serves both the control-plane and published-execution surfaces. In split deployments, `RIVET_API_PROFILE=control` and `RIVET_API_PROFILE=execution` separate those surfaces into different API workloads. The optional internal `RIVET_API_PROFILE=evaluation` worker has neither route family: it claims durable hosted-Evaluation jobs from PostgreSQL only.

```text
Browser
  |- /                       -> dashboard shell
  |- /?editor               -> hosted Rivet editor inside an iframe
  |- /api/*                 -> control-plane API
  |- /workflows/*           -> execution-plane API
  |- /apps/*                -> execution-plane API
  |- /workflows-latest/*    -> control-plane API
  |- /apps-latest/*         -> control-plane API
  |- /ws/latest-debugger    -> control-plane latest debugger websocket
  |- /ws/executor/internal  -> executor websocket used by the hosted editor
  `- /ws/executor           -> executor websocket kept for upstream-compatible clients
```

In Docker dev and production, nginx fronts the stack and injects the trusted proxy header the API expects.
The repo-local Docker stacks still run the API in `combined` mode, so both workflow route families terminate at the same `api` container there even though the published-vs-latest split remains a first-class deployment contract.
Production Compose, Docker development, and Kubernetes run the API and executor processes under one backend-container supervisor, on ports `80`/`21889` in Compose and the chart-defined ports in Kubernetes. The proxy still runs separately in Docker and reaches the executor at `api:21889`; external browser access flows through `/ws/executor*`. Docker development keeps independent API and executor source watchers inside that container, while the production image runs their built entrypoints. The executor port never inherits the API's generic `PORT`.
Kubernetes API-only execution replicas and the migration Job keep their original entrypoint. Both combined topologies wait for API readiness before launching the executor, and the backend health probe becomes ready only after both are ready. The production Docker backend uses SQLite settings for fresh/upgraded installations and file-backed settings for legacy ones. Selected SQLite uses authenticated loopback runtime-config protocol 2; Kubernetes uses PostgreSQL and protocol 1. In Kubernetes, the executor derives its other authenticated API routes from that verified loopback origin, so a stale dotenv cannot redirect service credentials or environment/project reads to a different host.
In local direct-process mode, the services run separately without nginx. The Vite dev server only proxies `/api/*` and `/ws/executor*`, so published/latest workflow endpoints, Rivet web apps, `/ui-auth`, and `/ws/latest-debugger` are not recreated there with production-like routing or trust behavior.

The current runtime keeps the control plane conservative while published execution scales separately:

- control plane
  - dashboard/editor APIs
  - workflow mutation and publication
  - runtime-library admin flows
  - plugin admin flows
  - latest execution, latest web apps, and latest debugger
- execution plane
  - published endpoint execution
  - published Rivet web app HTML, app JSON, HTTP action compatibility, and resumable WebSocket action execution
  - internal published-only execution for trusted in-cluster callers
- Evaluation batch plane (optional, internal only)
  - durable hosted-Evaluation target and evaluator trials
  - no control, latest, published workflow, or web-app route ownership

Each execution-plane API process has one shared published-execution admission gate for
published workflow endpoints and published web-app actions (HTTP and WebSocket). The gate
has no per-pod waiting queue: it either admits work immediately or returns a structured
overload response, so overload cannot become unbounded request memory and latency. Latest
and editor/control execution remain on the backend and never consume these slots. The API
switches the gate into drain mode before shutdown, which rejects new published work while
already admitted work receives the normal shutdown deadline. HTTP graph processors are tracked
independently of client sockets; any that remain after that deadline are aborted before their
connections and shared storage resources are forced closed. Web-app clients are politely closed
during drain so Node does not treat an idle upgraded socket as unfinished server work; their
durable action stream can reconnect to a healthy execution replica.

That control-plane singleton is intentional, not accidental. In the current supported Kubernetes topology:

- `backend` stays at one replica
- `execution` is the horizontal scale boundary for endpoint traffic
- optional `evaluation` replicas are a separately bounded batch tier and never receive proxy traffic
- `proxy` stays as a separate scalable ingress tier in front of the execution plane
- `web` may stay at `1` when dashboard/editor traffic is negligible
- latest workflow execution, latest web-app action execution, and `/ws/latest-debugger` stay on the same control-plane process boundary
- published endpoint execution and published web-app action execution scale on the execution Deployment and remain non-debuggable
- processors remain on their original owner; authenticated v2 HA peers relay bounded observations and exact controls without transferring execution

The important operational detail is that these tiers scale independently. A new execution replica is only another execution-plane API pod; it does not automatically imply a matching proxy pod. In an endpoint-heavy deployment, `execution` is the primary scale target, `proxy` is the supporting ingress tier, `web` can remain fixed at `1`, and `backend` remains singleton by constraint rather than by capacity preference.

Managed API processes share one reference-counted PostgreSQL query pool across workflow storage, runtime libraries, App Settings, and resumable web-app action state when those subsystems resolve to the same database configuration. `RIVET_DEPLOYMENT_DATABASE_POOL_MAX` caps that shared pool, with a default of `10`. App Settings, workflow invalidation, and web-app action coordination each retain one dedicated connection because PostgreSQL `LISTEN` requires session ownership. The Kubernetes chart conservatively budgets `poolMaxPerApiPod + 3` connections for every backend, execution, and enabled Evaluation API pod, then validates the worst-case execution HPA plus fixed batch-worker count against the operator-declared PostgreSQL capacity. The Evaluation profile does not allocate the web-app gateway, so this is deliberately an upper bound rather than an attempt to share public capacity.

API lifecycle is split into shallow liveness and cached dependency readiness. Startup initializes App Settings, runtime libraries, workflow storage, and one health snapshot before listening; control, execution, and combined profiles also initialize web-app action coordination, while the internal Evaluation profile deliberately does not. A drain that races the initial health refresh cannot reopen readiness. `/livez` (and legacy `/healthz`) reports process liveness; `/readyz` also requires a fresh successful snapshot for App Settings, workflow storage, and runtime libraries; profiles that expose web-app actions additionally require the web-app action gateway. Managed checks cover the owning PostgreSQL/S3 seams, but they run on a deduplicated background interval rather than in each probe request. Their cancellation signal reaches PostgreSQL probe clients and S3 `HeadBucket` requests; managed PostgreSQL acquisition and S3 connection/socket waits are also bounded so a timed-out provider cannot permanently occupy the health loop.

On termination, readiness changes to draining before resource disposal, pending health checks are aborted, web-app action acceptance closes, and the HTTP server plus already accepted web-app runs share one configurable deadline. Resource disposal is serialized and repeatable so an initializer that settles after the first shutdown pass still receives cleanup; managed runtime-library initialization is stop-aware and cannot start its worker after disposal begins. Work that exceeds the deadline is explicitly interrupted before the recording queue, its linked LLM-profile evidence updates, and managed resources close. Each managed subsystem releases its PostgreSQL pool lease, the shared pool closes after its final owner releases it, and independently owned S3 clients close explicitly. Filesystem workflow storage drains its shared read/write coordinator before disposal; hosted saves journal and checksum the `.rivet-project`/`.rivet-data` pair under `.rivet-transactions`, so a hard stop recovers to the complete pre-commit generation or validates the complete committed generation before startup readiness. The filesystem LLM-profile-health SQLite handle is owned by the same workflow-storage lifecycle and closes before app-data cleanup or a replacement instance can take it over. Kubernetes aligns pre-stop propagation time, application drain, and pod termination grace; replicated tiers also receive zero-unavailable rolling updates, preferred cross-node placement, and conditional disruption budgets. These lifecycle guarantees make the supported singleton-control/scalable-execution topology safe to roll, but they do not remove the singleton control-plane constraint described above.

### Evaluation Library collaboration

Evaluation Library suites, baselines, and datasets are instance-wide authoring data, not copies in each workflow project. The API serializes physical storage changes through its library lock, then evaluates each guarded mutation against independent content-derived versions for suites and datasets. Browser diffing and server tokens use the same canonical JSON equality, so serialization property order cannot manufacture a mutation or conflict. A browser enables resource-scoped mutation only after the snapshot supplies a non-empty token for every current suite and dataset; an older, partial, or malformed token map safely uses the guarded whole-library replacement compatibility path instead. Different editors can therefore save changes to different resources from stale library snapshots without overwriting each other. A stale change to the same suite or dataset returns a structured conflict with the current resource snapshot; the server never silently chooses an editor's value.

The authenticated Evaluation Library event stream carries only a revision and source-client ID. Browsers reload the normal snapshot after an invalidation and retain their unsent resource edits, so a remote update cannot overwrite a local one. Invalidations that arrive during a refresh request coalesce into one further refresh; they are not discarded because a fetch was in flight. The stream is process-local by design and relies on the supported single-control-plane deployment; a multi-control-plane topology requires durable shared fan-out.

A same-resource conflict leaves the local edit visible and opens the global shared-library resolution dialog, even when the Evaluations workspace is closed. It presents the current server and pending local resource and offers **Use server version** or, for a local put, **Keep mine as copy**. The latter creates a new resource ID, preserves the server resource, retains only the newest queued local edit for that resource, retargets only a suite that was newly created in the same local batch when a copied dataset was its dependency, and retries the resulting resource-scoped mutation. It never rewires an existing suite merely because it was edited alongside the conflicted dataset. Deletes deliberately have no copy action. A failed mutation is a queue barrier: later local mutations wait until that issue is resolved, so a second failure cannot replace the first dialog or strand an edit. A transport/429/5xx failure is a separate retryable state: it preserves the pending local mutation and offers **Retry save** instead of claiming another editor changed the resource. Retrying refreshes the snapshot first, including when a proxy or older server supplied a malformed bare 409 rather than the required resource conflict. Do not collapse either state into a generic save toast or silently drop a queue entry. Opening a project with no legacy embedded Evaluations preserves the already hydrated library identity and never queues a save. Actual legacy imports retain the guarded whole-library compatibility write because their migration marker is library-level idempotency metadata.

### LLM profile suspension state

LLM Profile suspension state is wrapper-owned operational state, not project content and not a Rivet Stored Value. The state has to coordinate concurrent endpoint, web-app, and hosted-editor runs, so it uses a dedicated atomic store:

- filesystem mode keeps `llm-profile-health.sqlite` under `RIVET_APP_DATA_ROOT`; this is appropriate for the supported single-host filesystem topology
- managed mode keeps `llm_profile_health` rows in the shared Postgres database, so control-plane and execution replicas observe the same suspensions and recovery attempts
- managed workflow schema ownership is explicit: Docker/simple-host API startup may migrate, while Kubernetes runs one versioned/checksummed Helm hook migration and starts every serving API replica in verify-only mode. The hook bootstraps candidate database settings under an isolated ephemeral app-data root, migrates the database schema before enabling the PostgreSQL settings backend, and then imports any legacy settings without mutating a volume observed by serving pods. Both paths share the same transactional advisory-lock library; process-local initialization promises are only an optimization, never the cross-replica lock.
- each run receives the selected store through Rivet's `llmProfileHealthStore` processor option; published/latest workflow requests and HTTP/WebSocket web-app actions therefore share the same reliability history. Classifier Profiles reuse this atomic store and recording evidence with a separate `classifier-profile` key namespace and `identity.family = classifier`; legacy entries without a family remain LLM entries. The separate **Classifier profile suspension** Project Settings tab passes a family filter on list/reset, so clearing classifier history never clears LLM history. This is an additive JSON contract, not a new table or schema migration. Classifiers use response deadlines, not streaming first-output/inactivity timers; per-candidate availability failure counts, ignored configuration/auth/validation failures and fenced half-open permits follow the same durable lifecycle. See [Classifier nodes](../CLASSIFIER-NODES.md).
- every API-owned endpoint or web-app execution receives a per-action opaque correlation id. When the existing Run recording queue finishes storing the replay bundle, it resolves a pending failure-evidence reference to that recording id. Hosted editor execution uses a separate capability-gated path: when **Record local graph executions** is enabled, Browser mode or Studio Server's internal Node executor receives one opaque correlation. Browser mode records directly; Node mode carries the correlation over the private remote-run frame while the browser records only that request's WebSocket events before it is sent. Every captured live editor run uploads its replay/project/dataset snapshot to the authenticated local-editor-recordings route, not only runs with unhealthy LLM-profile evidence. Parent and cross-project child recordings share that correlation, allowing the parent workflow's recordings view to discover both. A socket that cannot produce a terminal recording, or a local snapshot/upload that cannot be retained, resolves any health evidence as unavailable. The API resolves the current saved project by its stable metadata ID, with an exact relative tree-path fallback for an older or temporarily unindexed client, before verifying saved/executed project IDs; it never reads a raw requested filesystem path. It caps the combined UTF-8 payload at 24 MiB, stores it as an `editor` run, and links any pending health evidence to the resulting recording ID. Editor runs are excluded from the production run analytics catalog and statistics. Server recording configuration and retention still apply. This keeps health metadata separate from replay content and makes concurrent actions safe.
- legacy health JSON is normalized on read. Invalid suspension-link metadata is discarded in memory rather than being allowed to break the Settings view or recording-retention pass; well-formed legacy history remains untouched until a later state transition writes it.
- active suspension contributors are temporarily excluded from normal recording retention in both filesystem and managed storage. The hold is released on recovery/reset; an explicit recording delete best-effort marks the reference deleted rather than turning an already-successful recording delete into a false API failure.
- the hosted Browser executor uses the authenticated `/api/workflows/llm-profile-health` bridge, while the hosted Node executor uses the wrapper-specific executor entrypoint and the same bridge

Classifier chain deadlines cover provider execution and bounded health completion. Slow reliability storage cannot produce late successful node outputs, and service exception text is not copied into classifier attempt diagnostics. Classifier regression tests exercise fail-open services, no-request fully suspended chains, and single-probe concurrent recovery. The shared classifier health contract runs against independent SQLite connections and real PostgreSQL stores, including lease renewal, stale pre-recovery permits, family-scoped manual reset and recording contributor evidence. The managed migration rehearsal compares exact classifier health rows after both legacy and selected live-SQLite transfer. Operational snapshots retain these records in the existing `llm-profile-health.sqlite`/`llm_profile_health` container; no family-specific backup or database is necessary.

Expiration during failed-candidate cleanup remains a timeout, not an HTTP rejection that the node's status-code switch can suppress. Cancellation during health admission/completion stops the chain; late admissions release their permits as ignored without executing a model.

Reliability settings stored in an LLM Profile are authoring data. Upstream
standalone Rivet deliberately leaves them inert; Rivet Studio Server activates
them by supplying this store to every hosted execution surface. The outer
Project Settings modal owns the operational **LLM profile suspension** tab. It polls only
while open, shows active suspensions plus profiles awaiting or running their
single recovery attempt, and can
atomically delete one profile's complete reliability history or every profile's history
for the project. The embedded Rivet editor receives the execution store but not
the management provider. Workflow catalog entries carry the immutable Rivet
project metadata id separately from the filesystem path or managed catalog id,
so health lookup remains correctly scoped even when loading the full project
for friendly graph and node labels fails. The dashboard loads the full project
only when an operational reliability row needs those labels. Filesystem mode derives the id in
the same cached parse used for graph/node statistics rather than reparsing every
project for each tree request.

The storage adapter is backend-owned and reused across runs. Filesystem mode opens one lazy SQLite connection per API process, while managed mode reuses the existing managed-workflow Postgres pool; neither path creates a database or pool for each graph or web-app action.

The store, not the browser or executor client, owns timestamps; managed mode uses the Postgres clock so replicas cannot disagree because of pod clock skew. `begin`, `finish`, and permit `renew` are atomic; only one half-open probe may own a live lease, renewals never shorten that lease, and long closed-state attempts also refresh their permits. A successful half-open probe clears every permit admitted before the circuit opened, so a late result from the previous health generation cannot immediately poison the recovered route. Managed transitions and resets take the same project-scoped PostgreSQL advisory lock in addition to row locks, so an atomic project reset cannot race a just-started transition whose placeholder row has not acquired its project id yet. Project-wide reset is one backend operation, and a late completion after reset is a no-op rather than recreating deleted state. Project Settings administration lists and resets records by the exact persisted `identity.projectId`, never by a hash or key prefix; an existing key cannot be rebound to another project.

Closed-state permits are retained while their provider candidates are in flight. Permits abandoned by a crashed executor are pruned after a conservative minimum of 24 hours (or a longer configured health-policy interval), so repeated process loss cannot grow a durable row forever; a completion carrying an expired permit is treated as stale.

Deleting a project also deletes its health records. Filesystem mode performs
the SQLite reset before removing project files. Managed mode deletes Postgres
health rows inside the same transaction that deletes the workflow row. A reset
or deletion invalidates retained permits, so a late completion from an already
running request cannot recreate the removed record.

### Resumable web-app action transport

Newly rendered Rivet web apps call graph-backed buttons over `/apps/<slug>/actions/ws` or `/apps-latest/<slug>/actions/ws`. The upstream client owns the WebSocket protocol, button-local progress/loading state, reconnect, replay, cancellation, and idempotent request IDs. The wrapper owns route selection, same-origin upgrade checks, web-app gate/OAuth policy, project/revision resolution, `ManagedCodeRunner`, datasets, project references, latest Remote Debugger attachment, and recorder persistence. It keeps the legacy `POST .../actions/run` endpoint for already-open pages emitted by an older renderer, but never retries a WebSocket action through HTTP because that could repeat an external side effect.

Filesystem deployments use upstream's process-local action ledger. Managed deployments use the wrapper's Postgres-backed run store and coordinator: the run record carries an owner scope, lease, sequenced event replay, and cancellation command; Postgres `LISTEN`/`NOTIFY` wakes connected replicas while batched polling covers missed notifications. Both delivery paths are at-least-once, and the coordinator suppresses already-delivered event sequences before invoking subscriptions. A cancellation stays accepted once its database command is stored even if the notification is temporarily unavailable, because polling will deliver it to the owner. The graph processor stays on its owning API process, so another replica can replay durable events but never takes over a live run. Pod/runner identities come from `RIVET_RUNNER_SLOT_ID` in Kubernetes and hostname elsewhere. A drained or failed owner records an explicit interruption once its lease expires. Short-lived transport rows are intentionally separate from long-lived Run recordings: single-host managed deployments preserve the existing 24-hour enforced cleanup, while the Kubernetes chart moves cleanup to the singleton fenced maintenance owner and starts it in audit mode. Published requests only create/update their own transport rows; they never run a global retention scan. Recorder attachment happens before `processor.run()`, while persistence waits for the upstream durable terminal event.

## Hosted UI model

The shared App owns node settings and browser recovery in every host. See the
canonical [node-editor sessions and Monaco models](../MONACO-EDITOR-SURFACES.md#node-settings-ownership)
and [workspace activation/recovery](../EDITOR-WORKSPACE-STATE.md) guides; Studio
Server must not implement another buffer, baseline or checkpoint authority.
Cloned graph/node IDs are intentionally supported. Complete owner identities,
irreversible session tokens and project-scoped Undo prevent cross-project edits;
canonical text commits synchronously while expensive derived work may debounce.

Hosted asynchronous AI, Subgraph loading and provider imports must retain those
guards at their mutation boundaries. Cancellation does not assume the provider
honors abort. Warm invalid JSON drafts are not durable checkpoint content.
Browser recovery stays invisible when healthy or pending, retries transient
failures automatically, and warns only for blocked bootstrap or unsaved work at
risk. Actual project Save success is separate from recovery acknowledgement.
The focused browser/owner checks are listed in
[Development](./development.md#node-settings-ownership-regressions).

- The top-level page is the wrapper dashboard. It renders the workflow library, project settings, app settings, runtime libraries, run recordings, an About dialog with the app name and version, and an `<iframe src="/?editor">`. The workflow-library footer keeps its utilities in the stable order `Run recordings`, `Run statistics`, `Published`, and `Settings`. All four labels align with the root folder names, not nested project names; recordings and settings icons sit separately in the left gutter without shifting their labels. The footer inset uses the same body inset, row padding, folder-toggle width and row gap as root folder rows. Project indentation and publication markers do not affect this alignment. The footer alignment regression measures label and icon positions with root folders expanded and collapsed at desktop and narrow viewport widths. Runtime-library administration lives in the dedicated `Settings` tab instead of a second modal.
- The editor owns the active graph and canvas viewport as project-scoped browser workspace state. It snapshots the latest graph position continuously while a graph is active; Node library and UI-graph canvases never overwrite that snapshot. Navigation is part of the coherent document-local recovery checkpoint, not an independent synchronous `sessionStorage` fragment. The app shell requests a checkpoint on hidden visibility while the page is still alive; non-bfcache `pagehide` flushing is best effort and cannot guarantee completion after the document closes. The one-time workspace restore waits for the storage-backed atoms' post-mount render so it cannot accept atom defaults before hydration. Restoring or reopening an existing hosted tab prefers its valid last-open graph and that graph's saved viewport; the main graph is only a fallback. This state is local editor UI state and is not written into project YAML or treated as a collaborative project edit.
- The workflow library header is the left panel chrome: it stays `37px` high without a bottom divider, and the whole open-state header row folds the sidebar with square hover corners while keeping the sidebar icon before the `Rivet Studio Server` title. Collapsed mode becomes a persistent full-height `30px` rail button with a centered `>` chevron and, when a workflow is open, a larger green/yellow dot in the former header slot for the opened project's aggregate `Published` or `Unpublished changes` status. Aggregate `Unpublished` uses no dot. Folding the panel hides the contents visually without unmounting the workflow tree, and reopening waits for the width animation to finish before revealing those contents. The open-state splitter has a wider pointer target than its visual line, disables width transitions during active pointer capture, and folds/unfolds while dragging when the pointer crosses half of the configured minimum width.
- The project-tree splitter cannot resize while a visible modal is open in either the dashboard or its same-origin editor iframe. `useDashboardModalGuard` observes semantic modal elements (`aria-modal="true"` or native `dialog:modal`), including portal/stack changes, iframe loads and iframe/ancestor visibility changes. Native `dialog.show()` is modeless and does not block resizing; `showModal()` does. Hidden retained dialogs, non-modal popovers and modals inside an invisible editor iframe do not lock it. Honor the `hidden` attribute explicitly because modal CSS can override the browser's default display rule. The separator exposes `aria-disabled` and ignores hit testing while blocked. Mouse and touch/pen starts independently check the live DOM. The animation-frame width commit rechecks once per frame instead of rescanning modal DOM on every movement event; modal opening cancels the existing drag and queued width update without changing the retained width. Touch/pen drags also stop and release their listeners when pointer capture is lost. Closing only the topmost of several modals does not unlock resizing. This does not disable other dashboard interactions or change editor focus ownership. `hosted-modal-focus.spec.ts` covers both documents, nested modals, active-drag cancellation, native modeless/modal behavior, iframe hide/show, hidden-dialog transitions, real Chromium touch capture loss and resizing after close, while keeping fullscreen output's own resize handles usable. Output/focus fixtures explicitly load their authored projects through mocked reads and the real editor bridge; they do not depend on restoring legacy localStorage fragments.
- The workflow library tree now includes custom context menus on both project and folder entries. Project menus keep **Inspect recordings** and **Run statistics** together in a separated group immediately before **Delete project**; each action opens its modal for the clicked immutable project ID. These menus stack above the sidebar splitter, so overlapping menu items own hover and clicks instead of exposing the resize cursor or starting a drag. This is local hit-test ordering, not a modal lock: resizing outside the menu and after dismissal remains available. `hosted-modal-focus.spec.ts` checks project and folder menus overlapping the splitter, rename activation without a width change, and resizing afterward. Project and folder names wrap in their row instead of ellipsizing, including an unbroken long name. Their publication dots and folder-count pills align with the first text line rather than the center of a wrapped row; the project context-menu keeps its 274px design width, with viewport clamping and wrapped long names.
- Project details live in the project context-menu header, not above the workflow tree. `WorkflowProjectSummary.tsx` renders the clicked project as a full-width Settings strip followed by its name and compact API/APP route rows. The strip and cog open Project Settings. Its underlined reference count is a separate button that opens Changes in referenced projects directly and dismisses the context menu. The same status text and reference action appear in Project Settings. `getWorkflowProjectSummaryStatus` distinguishes raw saved changes in the project (including its web-app publications) from changes in distinct captured referenced projects: local-only, reference-only, and both have separate text. Missing dependencies and unverified coverage remain warnings. Published/unpublished-change strips use solid green/yellow fills; contribution-only summaries use the matching text and outline, and a project with both its own publication and a contribution retains a secondary contribution line. Fully unpublished projects use a neutral strip. Right-clicking does not switch editor tabs. API rows copy the full published URL through the shared clipboard helper and existing toast notifications; APP rows open a new tab with `noopener noreferrer` and close the menu. Their visible routes omit the same-origin leading slash but retain a different host. Configured prefixes and escaping use the same route builder as the Published catalog. Fresh web-app results must match the requested path and project identity; saved-revision changes invalidate old links and superseded reads cannot restore them. Retained publications remain visible after draft-graph removal, draft-only apps are excluded, and known publications show loading/unavailable feedback while reads settle or fail. Save is shown only for the currently open dirty project. The summary fills the menu top without an inset card or divider; the opening cursor anchors its lower-left corner, with viewport clamping taking priority near screen edges. A header resize observer maintains that anchor while asynchronous details wrap or load. The menu uses a consistent 274px width, wraps names and routes, and shrinks or scrolls within the viewport. Its filled strips use black solid cogs; contribution-only strips use the matching green/yellow cog. Newer comparison rows expose the same actions; frozen Older rows remain read-only.
- Project rows open the clicked workflow in editor preview mode on single click. Opening a different not-yet-open project in preview mode replaces the previous clean preview tab; when that preview is the active editor tab, the bridge replaces it in place so selection does not blink back to a persistent tab during the handoff. Clicking an already-open persistent project only activates it and does not evict the current preview slot. Double-clicking the row, editing the project, running it, saving it, activating Remote Debugger on the active preview project, or hitting an unsafe replacement path promotes that tab to a normal persistent editor tab. The Remote Debugger promotion watches only Rivet's `external-debugger` executor-session target, so normal hosted Node executor reconnects do not persist preview tabs. Preview tabs are marked through `RivetWorkspaceHost` tab UI state so upstream Rivet renders their editor tabs in italic without wrapper DOM/CSS patches. The project detail card therefore keeps only a visibly button-like `Settings` action and a conditional `Save` action, with row click/double-click owning open intent. `Save` is shown only when the selected workflow is the active editor project and Rivet reports unsaved changes. Folder clicks and tree whitespace never clear project selection or its detail card, including collapsing the selected project's ancestor folder; selecting another project replaces the selection. Editor-tab activation and catalog removal/path reconciliation still update selection through `useWorkflowLibrarySelection`, not a tree-body click-away handler. Project rows currently expose `Rename project`, `Compare opened project with this one` when a different normal workflow project is open in the editor, `Compare to the published version` on the active/open project when it is in `Unpublished changes`, `Download`, `Duplicate`, and a guarded `Delete project` action. When the compare target itself is in `Unpublished changes`, the dashboard uses the same saved-version chooser pattern as download/duplicate so the user can compare against either that target's published snapshot or saved live file.
- Folder rows currently expose `Rename folder`, `New folder`, `New project`, `Upload project`, and `Delete folder`; `New folder` creates a child beneath the selected folder and expands both the parent and new child after refresh. A plain folder click toggles only that folder, while Ctrl-click on Windows/Linux or Cmd-click on macOS applies the clicked folder's next open/closed state to every folder in the tree, including nested folders that are currently hidden. Folder navigation preserves project selection. Automatic selected-row scrolling responds to selection changes and reopening its own ancestor folders, not every change to the expansion map: opening an unrelated folder must not pull a long tree away from the user's current position. Folder rename edits inline in the tree, closes the edit field on `Enter`, shows a row preloader until the backend rename returns, and preserves the row's expanded/collapsed state.
- `Delete folder` is enabled only for empty ordinary folders, and the API enforces the same empty-folder rule if called directly. Bundle roots instead expose `Delete bundle`, including for non-empty bundles, with an exact-name confirmation modal and atomic managed deletion. The displayed name is selectable/copyable; active workflow/web-app publications must be unpublished first. See [Project bundles](./project-bundles.md) for deletion/retention and concurrency safeguards.
- The workflow library also exposes a root-level `+ New folder` action that creates top-level folders rather than nested ones.
- Folder-level project creation now lives only in the folder context menu, not in an inline `+` button on the row.
- Projects and folders can also be moved by drag-and-drop between folders or back to the root, with the dashboard retargeting open editor tabs when project paths change.
- `New project` prompts for a name, creates a new blank `.rivet-project` in the target folder through the workflow API, expands that folder, refreshes the tree, and opens the new project in the editor.
- `Rename project` in the project context menu, or a single unmodified `F2` for the selected project while its Server-tree row (or the otherwise focus-less dashboard) owns focus, edits the project row inline in the tree. The wrapper must never relay an iframe `F2` into this action: when focus is in the editor graph tree, upstream `GraphList` owns F2 and renames the open graph; editor canvas and editable-field F2 events remain editor-local. Starting rename cancels a still-queued single-click preview open, and a project-open completion never steals focus from an active inline rename field; an already-dispatched editor open is otherwise allowed to complete normally. `Enter` hides the edit field immediately, shows a row preloader until the backend rename returns, changes only the project catalog name/path, retargets selected/open project paths through `movedProjectPaths`, and asks `RivetWorkspaceHost.updateProjectMetadata(..., { persistedExternally: true })` to update already-open editor path/title surfaces without clearing unrelated unsaved graph edits. The saved YAML and managed draft revision remain unchanged, preserving publication state; a later actual save aligns the YAML title with the tree name as a real content change. Folder moves/renames use the same hosted metadata seam with a path-only patch when the project file name does not change. A successful inline rename can replace its focused input with a new row and leave browser focus on the page, so a single unmodified `F2` from the otherwise focus-less dashboard re-enters rename for the still-selected project. All origins share one eligibility guard, so F2 cannot start a background rename while a mutation, drag, menu, or modal is active. The page-level fallback also never runs while an input or iframe owns focus. Project Settings intentionally does not expose a second rename control.
- `ProjectSettingsModal.tsx` is now mostly presentational. Publish, unpublish, and guarded delete flows live in `useProjectSettingsActions.ts`, while endpoint validation plus status labels live in `projectSettingsForm.ts`.
- `Duplicate` creates a sibling project file through the API and refreshes the tree without changing the current selection or editor tab. Duplicate names now use the same saved-version tag model as downloads, such as `Name [published] Copy` or `Name [unpublished changes] Copy`; exact-name collisions get numbered variants, but duplicate-of-duplicate naming otherwise stays literal. For `unpublished_changes`, the dashboard opens a chooser so the user can duplicate either the saved live version or the published snapshot.
- `Download` streams a saved `.rivet-project` file to the browser. It ignores unsaved editor changes and, for `unpublished_changes`, lets the user choose between the saved live file and the published snapshot. The download flow also leaves selection, open tabs, and folder expansion unchanged.
- `Delete project` in the project context menu never deletes immediately. For projects with no workflow endpoint publication and no published web apps, it opens the existing Project Settings modal on `Danger zone`, where the user must click `Delete project` again and confirm. For projects with a published workflow endpoint, unpublished workflow changes, or any published web apps, it opens `Endpoint` and shows a toast telling the user to unpublish the workflow endpoint and web apps first. Ordinary Settings entry always starts on `Endpoint`. Initial tab selection does not bypass verified publication reads or deletion guards.
- `Upload project` opens a browser file picker, uploads a chosen `.rivet-project` into the target folder, refreshes the tree, and leaves selection, open tabs, and folder expansion unchanged.
- Project Settings shows `Last published at ...` next to the `Published` or `Unpublished changes` workflow status badge. `Unpublished` shows `Workflow is not published as endpoint.` beside the status badge instead, using the same secondary status-text size and vertical alignment as the timestamp. The timestamp comes from stored publication metadata, with a fallback for older already-published projects that predate the explicit field. Its vertical tab list offers `Endpoint`, `Web apps`, `LLM profile suspension`, `Decision AI profile suspension`, `Published endpoint revision history` and `Danger zone`. The `Endpoint` tab uses the same compact prefixed endpoint-path control style as web apps, with no extra visible field label and with `Publish`/`Update` and `Unpublish` actions attached to the row. Workflow endpoint help describes the saved published slug until the user clicks `Publish` or `Update`, so editing the field alone does not imply that the live URL changed. Endpoint and web-app slug validation errors render directly under their slug controls before any URL/help copy. The history tab lists every successful endpoint publish for the project and lets users star, add comment labels, download, preview, or restore the selected stored snapshot. Only `Danger zone` exposes the guarded `Delete project` button; it is enabled only after verified review confirms both the workflow endpoint and all web apps are unpublished. The `Web apps` tab lists `Project.uiGraphs`, shows each app row's colored publication status pill before the app name, lets each app use its own `/apps/<slug>` URL, renders that path as a link against the current Rivet server origin, and only shows the companion `/apps-latest/<slug>` latest-draft link while the row is in `Unpublished changes` and still exists in the current draft. Each web app can publish, update, or unpublish independently without requiring or changing the workflow endpoint publication. A published web app's `Update` action is disabled until its slug draft differs from the currently published slug or the row reports `Unpublished changes`. Projects with no web apps and projects with unpublished-only web apps get explicit empty-state text before any available rows. Published apps whose UI graph was removed from the current draft remain visible there only for unpublish cleanup. When web-app OAuth mode is active, each published app row also has an allowed-email list; saving that access list updates wrapper publication metadata only and does not republish the app or mutate project YAML.
- `Run recordings` is controller-driven: `useRunRecordingsController.ts` owns the catalog, session/selection policy, shared view generation and guarded deletion sequence. `useRecordingRunsQuery.ts` owns root browsing, filter state, progressive input search and query reconciliation; `useRecordingSubRuns.ts` owns child metadata pagination, validation and retry/reconciliation. `recording-run-counts.ts` shares the existing count-decrement calculation. `RecordingWorkflowSelect.tsx` and `RecordingRunsTable.tsx` render the same UI facade. Input-filtered pages use an opaque continuation bound to the workflow/filter tuple: only the true initial request makes the one-record newest probe, and continuation responses fill their page within a bounded scheduling budget. Results append while the controller continues searching without rebuilding its deduplication set, and `RecordingRunsTable.tsx` virtualizes those appended cards without resetting measurements for unchanged rows. The controller exposes search progress as server-reported analyzed candidates over the selected status scope's already-loaded recording total; the progress bar needs neither a new count request nor an artifact read, reaches 100% only when the cursor exhausts the search, and preserves its last value after a manual stop. Workflow summaries and ordinary run pages use metadata indexes and omit unused project statistics; compressed recording/replay payloads remain lazy until replay or input-filter scanning needs them. A recording's ordinary parent `nodeExcluded` events, including a Watch branch that exhausts without reaching Stop, replay through the same editor data-flow reducer and retain the recorded **Not ran** state in inline and fullscreen output. Filesystem bundle drift checks run at startup or as throttled background work rather than blocking list requests. The history includes workflow endpoint runs and web-app action graph runs; web-app rows use their route path, such as `/apps/<slug>` or `/apps-latest/<slug>`, as the historical endpoint-at-execution label. Opening a recording hides the modal without flushing that controller state; the explicit modal close button is the reset boundary. The editor opens each virtual replay tab with the active Browser/Node selection instead of the default. Replay and published-version-preview tabs are detached from the workflow tree, so tree synchronization never treats their deliberate absence from it as a remote deletion. Recording mode is bound to both that replay project's ID and its exact virtual path, so its yellow frame, playback controls, and disabled executor status never leak into another open document, even if an old replay artifact reused an ID.
- `Settings` in the workflow-library bottom action stack opens the wrapper-owned app settings modal. `AppSettingsModal.tsx` is a composition shell: each settings domain owns its form state, normalization, scoped save draft, and post-save behavior in `packages/studio-server-web/dashboard/app-settings/`, while `useSettingsFormResource.ts` provides the shared load/revision/save/conflict lifecycle. This prevents one tab from resetting or saving another tab's unsaved values. The modal uses a macOS-style left vertical tab rail so the many operator settings remain scannable without pushing the active form downward; taller settings panels let the modal grow up to the viewport first, then only the right-side panel scrolls while the tab rail stays fixed. App Settings tab panels do not repeat the active tab name as a heading, and save/error feedback appears in the action row beside the buttons. The `General` tab surfaces app identity and owns the `Trusted hosts` list for exact hostnames that bypass all built-in browser/public-route gates. The `Shell execution` tab sets the timeout and captured-output caps for allowed editor-side server commands, such as Git history and revision comparison; it does not limit workflows, web apps, LLM calls, HTTP Call nodes, or endpoints. The `Rivet Server UI access` tab documents that the editor/dashboard gate mode is selected by deployment env through `RIVET_SERVER_UI_AUTH_MODE`, while storing the OAuth admin-email allowlist in app data. The `Storage` tab is a read-only PostgreSQL/S3 deployment summary, with secret configured flags rather than editable passwords or connection strings. It offers no filesystem/database selectors or Save action. Both local-storage and external-storage use the same managed stack; the panel explains how to set the selected tier's `.env` connections and start a separate external installation without claiming an automatic data transfer. Original v1 legacy restore remains available beneath that summary. The `Endpoints` tab owns published/latest workflow endpoint route slugs plus the default-on bearer-token requirement for public workflow endpoint calls. The `Web apps` tab owns web-app route slugs and browser auth mode: its `Routes` section stores the published/latest app top-level URL slugs in app data, and its `Auth` section stores only whether app visitors use `Key`, `OAuth`, or `No gate`. The `OAuth` tab owns the shared provider, dummy-login, and session settings in app data instead of reading the old OAuth env vars. The workflow and web-app route tabs write the shared `settings/public-routes.json` contract and wait for `/api/config` to reflect changes before showing success. The `Run recordings` tab stores recording queue depth, per-endpoint run history length, and age retention in app data instead of reading the old recordings limit env vars. The `Runtime libraries` tab installs, removes, cancels, and observes Code-node packages through the existing runtime-library job APIs. The `Node executor proxy` tab stores runtime `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` values in app data so both hosted editor Node execution and API/headless endpoint execution can use an outbound proxy without reading those values from `.env`; the same tab also stores optional websocket URL overrides for the hosted Node executor and default Remote Debugger, while blank values keep the normal host-derived `/ws/executor/internal` and `/ws/latest-debugger` defaults. The `Docker` tab is explicitly launcher-only and has no Kubernetes runtime effect.
- `Migration` is retained only for authenticated eligible legacy-source installations and is hidden on managed Docker/Kubernetes deployments; it is not a local-managed-to-external transfer tool. Its operator-authenticated API tests an explicit managed PostgreSQL/S3 destination, persists a source maintenance marker outside the settings domain, blocks new data requests and WebSocket upgrades, waits for admitted HTTP/editor/web-app work and recording/library jobs to settle, then spawns the retryable filesystem-to-managed importer and an independent verify pass. The editor executor puts a per-run lease in the same app-data mount before checking the marker so a run cannot slip across the pause boundary. The durable status record has no target credentials and an interrupted run requires re-entry; a verified copy does not switch active storage or redirect Kubernetes traffic. Resuming VM writes after a final copy requires re-entered destination credentials and closes its startup gate first, including after a verify-child crash. See [VM to managed migration](vm-to-managed-migration.md).
- `Runtime libraries` keeps `useRuntimeLibrariesState.ts` as the public controller. SSE framing, log merging, and job status patching live in `runtimeLibrariesJobStream.ts`, while the settings-tab panels stay largely presentational.
- in `filesystem` mode, that tab treats install/remove logs and terminal status as session-local UI state: once the user leaves the tab after a finished job, reopening it falls back to the installed libraries list unless another job is still actively running. `managed` mode keeps its persisted job-state behavior.
- Browser picker filtering for Rivet's custom file extensions is not fully reliable across browsers, so the dashboard validates the selected filename after picking and the API validates it again before writing anything.
- Dashboard Save and dashboard-originated Ctrl/Cmd+S construct separate data-only bridge commands. The shortcut listener ignores repeated keydown events, while an explicit Save remains available when Evaluations suppresses the shortcut; DOM events must never become command payload fields.
- The iframe renders the upstream Rivet app plus wrapper-provided overrides and a small `EditorMessageBridge` composition component. `useEditorCommandBridge.ts` owns serialized command validation and FIFO dispatch, while normal open/refresh, detached replay/preview/compare, and delete/path-move implementations live in focused `editorProject*Commands.ts` modules. `usePreviewProjectLifecycle.ts` owns preview promotion/replacement safety, `useWorkflowRecordingBridge.ts` owns replay loading/cache projection, and `useEditorBridgeInteractions.ts` owns hosted find/duplicate replay plus canvas-focus capture. Rivet itself owns iframe-focused Save shortcuts. Save completion, active project changes, and open-project counts are forwarded through `RivetAppHost` callbacks instead of wrapper-owned copies of upstream save/menu hooks. `HostedEditorApp` captures the upstream workspace API through `RivetAppHost.onWorkspaceHostReady`, and open, close, replace-current, path-move, external title/description updates, opening-project loading tabs, compare commands, and dashboard-originated saves enter Rivet through that `RivetWorkspaceHost` instead of wrapper-owned tab-state mutations. While a wrapper-initiated workflow-project open is pending, the dashboard ignores only transient active-path callbacks for other paths so closing/replacing a preview tab cannot briefly reselect a persistent project; normal editor-tab clicks still update the left selection once no wrapper open is pending. Path moves and renames use an acknowledged bridge command so the dashboard does not complete a rename/move interaction before the iframe has retargeted open-project paths, preview bookkeeping, session caches, hosted revision paths, and any externally persisted title/path metadata. Project compare is intentionally transient editor UI state: the dashboard sends a saved-live reference project path, or a current-published-version preview virtual path when the chosen reference side is published, plus optional side labels, the iframe loads and deserializes only that `.rivet-project`, then calls `RivetWorkspaceHost.startProjectCompare(...)` without saving wrapper metadata or importing datasets for the reference project.
- Editor keyboard actions such as `Ctrl+C`, `Ctrl+X`, `Ctrl+V`, iframe-focused `Ctrl+D`, iframe-focused `Ctrl+S`, and Rivet find/search shortcuts stay anchored to editor-side behavior inside the iframe. The hosted wrapper now makes the node canvas itself a focus target, clears stale editor search/context-menu input focus on normal canvas interactions, relays dashboard-focused `Ctrl+F` and dashboard-focused `Ctrl+D` into the iframe before browser find/bookmark UI opens, catches iframe-focused physical `KeyF` find shortcuts before the browser opens find, focuses visible mounted editor search fields before falling back to graph search, suppresses the browser focus ring on the iframe/canvas, and lets upstream Rivet's save transition own the actual save behavior.
- `HostedIOProvider` replaces desktop file APIs with API-backed load/save behavior and supports virtual replay paths of the form `recording://<recordingId>/replay.rivet-project` plus read-only published-version preview paths of the form `published-version-preview://<encodedRelativePath>/<encodedVersionId>/preview.rivet-project`.
- Wrapper-specific UI lives under `packages/studio-server-web/dashboard/`. Hosted editor hook/component overrides live under `packages/studio-server-web/overrides/`. Upstream editor UI still lives under `packages/app/`.
- The upstream graph-tree clipboard works across hosted projects within one editor session: graph/folder Copy snapshots only the selected graphs, folder/root Paste adds fresh graph and node identities while remapping calls within that batch, and the destination's ordinary Save writes the new graphs. Uncopied graph dependencies and project resources are not imported and may need manual repair in the destination. A graph clipboard item cannot trigger canvas node Paste, and reloading the editor clears this in-app clipboard. The headless [`graph-cross-project-clipboard.spec.ts`](../../packages/studio-server-web/playwright-observe/graph-cross-project-clipboard.spec.ts) scenario verifies node/graph Paste separation, cross-project Save, and API-backed reopening after the destination tab closes.

Dataset export is project-scoped, not selected-tab-scoped. `BrowserDatasetProvider.exportDatasetsForProject` snapshots an active project's live data immediately; an inactive project is read from a single IndexedDB transaction without changing the selected dataset owner. Native sidecar saves capture datasets before awaiting path permission. A delayed save must never attach the newly selected tab's datasets to the old project's file.

Restoring an existing tab snapshot may read a saved file to recover missing Evaluation data or a clean baseline, but it must not commit that file's datasets or revision binding over the workspace's local data. Recheck the tab's identity/path throughout a deferred import and immediately before activation; closing or moving the tab invalidates that import's authority. Verified native snapshots without a host-specific Evaluation cache need no repeated disk read.

Hosted accepted/pending revisions persist as `hostedProjectRevisions` inside the atomic document-local workspace checkpoint, alongside project content and saved baselines. A different window's save, a newer independent revision cache, or a server save whose browser checkpoint fails must not authorize an older recovered snapshot to overwrite it. Explicit checkpoint selection restores that checkpoint's revision authority, not the replaced workspace's. Legacy `localStorage`/`sessionStorage` revision caches are retained but not adopted: an unbound recovered tab cannot save in place, and its first authoritative tree observation offers the existing Reload/Keep mine decision rather than silently accepting that version. Save As remains available as a separate copy operation. Initial IO binds remain provisional until the real project tab is registered: loading-placeholder updates cannot prune them or certify them in recovery. Reload settlement owns provisional-revision rollback for both errors and cancellations, preserves concurrent path moves, never resurrects a pruned tab, and excludes new saves (including Save As) while a reload is active. Checkpoints retain the original authority until a reload actually accepts its candidate snapshot.

## API surface overview

- `/api/workflows/*` manages workflow folders/projects, project creation/duplication/uploading/downloading, workflow endpoint publication, web-app publication, published-version history, movement/rename, and the recordings browser APIs.
- `/api/runtime-libraries/*` manages runtime-library state, replica readiness, stale-replica cleanup, install/remove jobs, job cancellation, and live log streaming over SSE from the control plane.
- `/api/app-settings/*` manages wrapper-owned app settings such as run-recording retention limits, persisted Node executor outbound proxy values, optional executor/debugger websocket URL overrides, web-app route slugs, web-app browser auth mode, and shared OAuth settings. Every domain is backed by `VersionedSettingsRepository` in `packages/studio-server-api/src/app-settings/settings-repository.ts`: descriptors own defaults, parsing, schema migration, serialization, and optional fail-closed recovery, while the repository owns immutable caching, atomic writes, revision hashes, update serialization, external-file polling, and subscriptions. Shared Zod-backed primitives in `packages/studio-server-api/src/app-settings/schema.ts` remove duplicated low-level validation without absorbing domain fallback, partial-update, or secret policy. API startup initializes all repositories. Request middleware synchronously captures execution-dependent domain snapshots before routing, so one request cannot observe a mix of execution settings revisions. Control-only policies can opt out with `capturePerRequest: false`; live published concurrency updates its shared in-memory admission counter through a committed subscription instead. Settings GET/PATCH responses use `ETag`/`If-Match`; stale edits return `409`, and the dashboard refreshes the latest baseline without discarding the user's current form.
- `/api/native/*` exposes the hosted editor's filesystem API, constrained to allowed roots and supported base dirs.
- `/api/projects/*` exposes hosted project discovery and IO helper routes (`/list`, `/open-dialog`, `/load`, `/save`, `/workspace-root`) for the hosted IO provider.
- `/api/plugins/*` downloads, extracts, and loads NPM plugins for upstream plugin flows.
- `/api/shell/exec` runs allowlisted shell commands (`git` and `pnpm` by default, extendable via env).
- `/api/config`, `/api/path/*`, and `/api/config/env/:name` expose hosted-mode configuration, app-data paths, and allowlisted env vars.
- `/api/config` includes `executorWsUrlIsOverride` and `remoteDebuggerDefaultWsIsOverride`. An explicit `false` marks an automatic URL which the browser normalizes to its own current origin, avoiding localhost addresses or insecure websocket schemes introduced by tunnel/proxy Host rewriting and TLS termination. Explicit overrides retain their authority, and older config responses keep the existing same-host HTTPS normalization. This is browser routing policy, not permission to trust incoming forwarded headers; disabled debugger URLs stay empty.
- `POST ${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH}/:endpointName` executes the frozen published snapshot through the execution-plane API.
- `GET ${RIVET_PUBLISHED_APPS_BASE_PATH}/:slug` serves one published declarative Rivet web app from its frozen snapshot/revision through the execution-plane API; `POST ${RIVET_PUBLISHED_APPS_BASE_PATH}/:slug/actions/run` runs that web app's same-project graph actions through the same execution dependencies.
- `POST ${RIVET_LATEST_WORKFLOWS_BASE_PATH}/:endpointName` executes the latest live draft for a still-published workflow through the control-plane API, keyed by the current draft endpoint name.
- `GET ${RIVET_LATEST_APPS_BASE_PATH}/:slug` serves a published web-app slug from the latest saved draft/current server-side project through the control-plane API; `POST ${RIVET_LATEST_APPS_BASE_PATH}/:slug/actions/run` runs that web app's same-project graph actions against that saved draft.
- `POST /internal/workflows/:endpointName` is an internal published-only execution route mounted on the execution-plane API service and not exposed through nginx.
- In `managed` mode, those execution routes use API-local derived caches for warm endpoint execution; Postgres plus object storage remain authoritative, and cache invalidation is driven by same-process post-commit clearing plus Postgres `LISTEN/NOTIFY` across both control-plane and execution-plane API replicas.
- A later cleanup pass kept that behavior intact but extracted the managed execution subsystem into focused internal modules so the large managed backend remains orchestration-oriented instead of owning the whole execution state machine inline. The later hardening pass also made the writer replica ignore self-originated `NOTIFY` payloads and tightened listener startup/disposal behavior without changing route contracts or cache semantics.

## Core wrapper seams

Same-project Graph Input/Output rename propagation is project-scoped: skip explicit
cross-project Subgraphs and incomplete `other-projects` selections even if their
graph IDs equal the edited graph's ID. Cross-project renames instead use the saved
boundary's stable node identities, preserving caller wire keys while updating
labels and runtime input/output names. Both preserve the visible connection;
neither requires manual rewiring for an ordinary rename of the same node.

Cross-project Subgraph replay persistence is part of the child node's completion boundary for hosted Browser and Node editor runs: the caller does not report a terminal result until the child upload completes. This prevents closing a tab immediately after completion from discarding its called-project replay. Those local uploads have a 60-second deadline so a stalled API cannot hold graph completion indefinitely. API-hosted runs only enqueue onto the existing drained persistence queue, without waiting for storage I/O. Persistence errors remain best-effort and do not change graph outputs. Re-selecting the same target in the canvas must still apply an updated authored boundary; compare the complete node data, not just project, graph, and version IDs.

Recording `createdAt` is logical run creation/start for new captures, not the time
an upload or background persistence finishes. `ExecutionSession` and the optional
Core `SubgraphProjectRun.createdAt` carry a captured wall-clock timestamp through
success and failure; editor captures do the same. Stores reuse their existing
timestamp field and SQL insert path without schema changes. Historical/imported
timestamps remain untouched; omitted timestamps retain the old save-time fallback.
See [recording families](./development.md#collapsible-recording-families) for upload
compatibility, sorting and retention semantics.

Playing a child recording from Run recordings is a new editor display session,
not a new stored run. The local playback acceptance boundary clears the owning
tab's previous graph/node histories and page selections even when the artifact
has no root `start` event. It preserves the loaded artifact, neighboring tabs,
frozen outputs and Run Activity retention; repeated Play clicks cannot inflate
the canvas execution selector. Real repeated invocations within the recording
remain selectable. The focused headless `recording-playback-history.spec.ts`
checks this through the recordings modal and is included in the normal web CI lane.
Playback constructs its processor for the recording entry graph even after the
user navigates into a nested graph, keeping Abort diagnostics correctly scoped.
It skips live dataset export and partial-run/preload planning; those are live
execution policies, not filters on historical evidence.
If playback is canceled during preparation and its tab becomes inactive, run
disposal releases only that still-open owner's display reservation. Previous
results remain intact; no synthetic recording terminal is added to Run Activity.
Accepted playback event delivery and cleanup remain bound to the loaded recorder,
not merely a project ID that a reopened tab can reuse. Superseded playback is
canceled and its queued display events are ignored; an ordinary project-path
move keeps the same recorder and continues normally.
Selecting another recording tab is not replacement: the first replay's immutable
graph-history reference follows its reserved display through synchronous event
updates and snapshot capture/restore. It can complete while inactive without
touching the new selection. A selection change before playback acceptance still
releases the original display reservation, preserving its prior outputs. No new
session atom, persisted token or copied history is introduced.

- Workflow library management, publication, execution, and recordings live in `packages/studio-server-api/src/routes/workflows/`.
- Bundle upload reuses Core manifest/dependency validation through `project-bundle-import.ts`; the managed `bundle-import.ts` owns atomic folder/group creation and reference-aware artifact cleanup. The dashboard's `projectBundleUpload.ts` owns bounded ZIP/directory reading, not storage mutation. Fresh project identities and remapped Subgraph/dataset ownership let imported projects move independently. See [project bundles](project-bundles.md) for limits, failure recovery and verification.
- Hosted cross-project Subgraphs use a dedicated target identity (`project metadata ID` plus `latest` or `published`), not a legacy Project Reference. The browser picker reads the workflow tree and an authenticated boundary-only preview that omits Graph Input defaults; execution resolves the exact saved or published artifact and its dataset sidecar through the active filesystem or managed backend. The Node editor executor uses an authenticated internal API fetch; browser and API-hosted runs use the same Core loader seam. A root run resolves each target once, shares the result with nested child processors, and bypasses reusable execution plans when a target pointer may change. The child processor retains normal graph-output streaming and shares the caller's run-global/stored-value state, while separate project-scoped recording events produce a replay under the called project's ID. Hosted browser/Node editor runs upload that replay only when local execution recording is enabled; API endpoint/web-app runs do not allocate child recorders while server recording is disabled and otherwise apply the server's partial-output/trace policy. The central recording persistence boundary enforces the dataset snapshot setting for all surfaces, including editor uploads and called-project runs. The recording list labels these entries as Subgraph runs and shows the called graph rather than calling it an endpoint. Keep the execution target and recording owner based on immutable project ID, not a stale tree path; reject duplicate filesystem IDs instead of choosing an arbitrary file. An unsupported desktop host shows the target as non-editable and cannot execute it.
- The hosted Node editor enters through `studio-server-executor`, injects the Subgraph loader/recording callbacks into the app executor's `createProcessor` options, and then passes through the Node API's `createNodeProcessContext` to Core. Keep all three seams in sync: an option accepted by `createProcessor` but omitted from the Node process context makes a hosted Node run incorrectly report that Studio Server is unsupported. `packages/node/test/api.test.ts` exercises a real cross-project call through that Node entry point and verifies both target resolution and child-run attribution.
- The target preloader rejects missing graphs and cross-project dependency cycles before execution. A saved boundary is a wire contract: stable Graph Input/Output node IDs identify renamed ports, while the saved caller `portId` remains the connection key and the current target `id` supplies its label and runtime key. Input boundaries now record the node ID; old saved inputs without it can match only by their unchanged name, and an already-renamed legacy input must be reselected rather than guessed. Removed nodes, type changes, and caller-port collisions still produce a warning and runtime error until the author reviews and reselects. Runtime mapping must cover authored defaults, connected values, output selection/pruning, named partials, and streamed inputs as well as final outputs. Recording readers in both backends must preserve the `subgraph_project` surface; losing it would incorrectly classify child runs as endpoint statistics. Child recordings retain the caller's correlation key when present, allowing parent/child evidence to be matched across project recording lists. The Project Settings publication snapshot includes dynamic Saved-latest Subgraph dependencies, so the warning corresponds to the same draft revision the user reviews before publishing.
- The saved cross-project boundary keeps its caller port IDs after a passive preview refresh. Compatible target renames update visible labels by stable Graph Input/Output node ID without rewriting those port IDs; changed types, removed nodes, and collisions keep the saved layout visible and require explicit review. The hosted settings panel owns the **This project / Other projects** mode and **Saved latest / Published** version. An explicit version switch fetches the requested graph first, then changes the version and authored boundary together; a missing graph or failed preview leaves the previous version intact. Compatible renames reconcile the boundary before saving it, while incompatible changes still show a warning-colored connection-review message. The node body and settings share a searchable graph dropdown. For **This project**, it uses the graph panel's folder-first, alphabetic tree order and displays graph names under their folder headings rather than flattening path labels. Graph-folder headings reuse the graph panel's expanded-folder SVG; the Studio Server workflow-tree navigation keeps its separate expansion affordance. For **Other projects**, workflow folders and projects expand inline in a single depth-first option list; expanding a project shows its graphs in that same graph-panel tree order, using on-demand boundary-only previews. Do not build separate selector option groups and append expanded children after their siblings. An incomplete **Other projects** choice is serialized as `targetScope: 'other-projects'` and rejected before execution instead of accidentally running a same-project graph. Opening the dropdown refreshes the selected target; choosing a graph is the explicit boundary-acceptance step. Deleted graphs and failed previews are reported separately, with the last known preview retained on transient failure. Desktop mode hides the hosted controls while continuing to reject an existing external target. None of these cases silently rewrites the authored target or its wires.
- The hosted Subgraph settings label the scope switch **Graph source** and place **Use Error Output** and **Skip unused outputs** in the foldable **Outputs** group. The Saved-latest explanatory hint is not shown in this panel. A warning caused by a version switch appears immediately below **Version**, while passive boundary and preview warnings remain with the graph selector. Version selection and runtime behavior are unchanged.
- A selected external Subgraph target displays `Project name > graph name` in the settings and canvas selectors. Its header link sends the stable project/graph IDs through the same-origin editor bridge. The dashboard resolves the project ID against a fresh workflow tree and uses the ordinary project-opening command with a preferred graph ID. The editor verifies both IDs before switching tabs; a moved/deleted project or missing saved graph fails visibly rather than opening an unrelated project or graph. Existing open tabs are focused through the normal project-opening path.
- Request correlation is owned by packages/studio-server-api/src/request-correlation.ts: proxy-originated IDs are authenticated, direct IDs are server-generated, sanitized graph context receives the value, and both recording stores retain it. It is a diagnostic join key, never a metrics label.
- The Run recordings browser opts into `includeSubgraphRuns` for selected projects. `recording-workflow-scope.ts` owns the equivalent filesystem, SQLite and managed SQL predicates: direct rows plus called-project rows sharing a nonempty correlation key with a retained non-Subgraph root owned by the selected project. An inbound child is not an anchor for its caller's siblings. Counts, pagination and input search use the same scope; continuations include the scope flag. This is a metadata-only browse expansion, not a change to replay ownership, retention or statistics. Deleting a root can unlink retained children from that caller view; Any and the called project's view still expose them.
- Managed workflow storage internals now live under `packages/studio-server-api/src/routes/workflows/managed/`, with `backend.ts` acting as a facade/composition root over `context.ts`, `db.ts`, `transactions.ts`, `mappers.ts`, `revision-factory.ts`, `endpoint-sync.ts`, the domain services (`catalog.ts`, `revisions.ts`, `publication.ts`, `recordings.ts`), and the execution-support modules. `recording-retention.ts` owns recording retention's SQL task and policy reference; `recordings.ts` constructs/registers it while retaining startup/recovery state and its public service methods. The existing maintenance owner still owns scheduling, fencing and physical object deletion; the extraction adds no execution-path work or runtime resources.
- Managed tree reads bulk-join current revision statistics rather than querying each revision separately. Current catalogs need three metadata queries (folders, workflow/revision summaries, web-app publications), independent of project count, and no S3 reads. Compatibility backfills for old revisions with missing statistics fetch only project definitions, in batches of at most four, then persist the derived counts. Hosted-I/O path lists select only relative paths. SQLite trees retain their compact persisted-summary path.
- Publication settings in both SQL backends read only the draft project definition, not datasets or historical snapshots. SQLite uses its saved, dataset-inclusive revision/statistics summary; legacy catalogs without a summary retain the bounded cached fallback. Its content read is checked against captured metadata before returning. PostgreSQL captures publication metadata under its existing transaction before reading the immutable project object. Actual publication/restore/export operations still read the payloads they need.
- SQLite publication stars/comments update just the selected version's metadata row under a write transaction; they preserve draft revision/publication version and other annotations, honor maintenance/read-only guards, and never read or rewrite immutable artifacts. Duplication loads only the chosen latest/published project and dataset pair. Full snapshots remain the authority for structural/publication mutation CAS and migration certification; do not replace those checks with caches. SQL-backed run statistics likewise use compact projections and aggregate catalogs; see [Recording performance](./recording-search-performance.md#sql-backed-browsing-and-statistics).
- Managed warm execution is internally split across `execution-cache.ts`, `execution-invalidation.ts`, and `execution-service.ts`; this is an internal maintainability boundary only, not a separate product/API surface. `execution-cache.ts` uses `lru-cache` only for generic bounded eviction; workflow-scoped reverse indexes, exact byte accounting, oversized-entry rejection, and invalidation remain wrapper-owned policy.
- Filesystem recording compatibility code stays under `packages/studio-server-api/src/routes/workflows/`, with `recordings.ts` as the public orchestrator over `recordings-artifacts.ts`, `recordings-metadata.ts`, `recordings-maintenance.ts`, `recordings-store.ts`, and `recordings-db.ts`.
- Native hosted filesystem routes stay under `packages/studio-server-api/src/routes/`, with `native-io.ts` delegating managed virtual-path rules to `workflows/managed-virtual-io.ts` instead of mixing them into one long route file.
- Runtime-library management lives under `packages/studio-server-api/src/runtime-libraries/`, with `backend.ts` choosing the per-process backend singleton and the managed path split into a facade plus `context.ts`, `job-store.ts`, `job-stream.ts`, `job-worker.ts`, `artifact-activation.ts`, `process-registry.ts`, and `replica-status.ts`. Historical retention and orphan cleanup stay in `managed/cleanup.ts` as a separate operator-facing orchestrator.
- Dashboard/editor iframe coordination lives in `packages/studio-server-shared/editor-bridge.ts` and `packages/studio-server-web/dashboard/`.
- Composite canvas controls can mark their container with `data-canvas-focus-preserve`. The hosted pointer-down focus handler must leave focus alone anywhere inside that container, including non-input dropdown options. The searchable Subgraph body selector uses this boundary: otherwise canvas focus blurs the select and removes its menu before the option click. Stopping React event propagation alone cannot protect against the bridge's document capture listener. `subgraph-output-pruning.spec.ts` covers mouse selection, replacement, and persistence after saving and reopening with mocked configuration and evaluation-library initialization.
- Workflow-library UI orchestration is composed by `useWorkflowLibraryController.ts`; tree loading/expansion, SSE-driven remote tree invalidation, selection and preview debounce, drag/drop, filesystem mutations, saved-version actions, and retained Run recordings state live in `useWorkflowLibraryTree.ts`, `useWorkflowLibraryTreeSync.ts`, `useWorkflowLibrarySelection.ts`, `useWorkflowLibraryDragAndDrop.ts`, `useWorkflowLibraryMutations.ts`, `useWorkflowProjectVersionActions.ts`, and `useRunRecordingsModalState.ts`. `workflow-tree-events.ts` is an intentionally API-local invalidation notifier: it emits revision tokens only after successful control-plane mutations, while every dashboard rereads the normal storage-backed tree. It is not an execution-plane stream or a substitute for future shared cross-replica fan-out. Folder and project inline rename rows share `WorkflowInlineRenameInput.tsx`, and all move/rename operations still converge on the controller's single `movedProjectPaths` bridge handoff so selected rows, Project Settings state, and editor tabs move together. Wrapper-owned multi-position choices use the shared compact `SegmentedControl.tsx` primitive across App Settings modes, Project Settings sections, Run recordings controls, and Run statistics controls; the vertical App Settings tab rail remains a separate navigation pattern. App Settings, Project Settings, published-history, and workflow overlay styles live beside their surfaces instead of extending the project-tree stylesheet.
- Project settings, run recordings, and runtime-library modal logic now sit behind focused dashboard controllers and helpers instead of staying inline in the modal components.
- Project Settings → General edits `Project.metadata.globalVariables` in the upstream editor project, then uses the normal hosted save path; the dashboard does not maintain a second project-global store or bridge command. Core validates portable literals, nonblank IDs, and each declared data-type shape at the project-file boundary and before each root run, which emits ordinary `globalSet` lifecycle events after `graphStart`; recording replay replays those stored events rather than assigning values again. The upstream editor clears old definitions before loading the complete reference closure, ignores late completion after replacement/unmount, verifies each loaded project identity, and follows Core’s cycle-tolerant first-visit traversal so project-global discovery matches execution. Hosted browser checks should exercise the editor modal itself, while Core serialization/runtime tests own the project-file and executor contract.
- Dashboard shell orchestration now sits in `useDashboardSidebar.ts`, `useEditorBridgeEvents.ts`, and `editorBridgeFocus.ts`, with `DashboardPage.tsx` mostly composing those seams instead of owning all iframe, layout, and focus logic itself.
- Hosted editor mounting uses Rivet 2.0's `RivetAppHost` seam from `packages/app/src/host.tsx`, with `host.css` as the source-level style entrypoint. The wrapper passes the runtime `/api/config` executor websocket URL as `executor.internalExecutorUrl`; by default that URL is derived from the current request host as `/ws/executor/internal`, and App Settings can provide an explicit websocket override when a deployment needs one. On HTTPS pages, same-host `ws://` runtime config values are upgraded in the browser to `wss://` before being passed to Rivet, which protects deployments where the TLS terminator did not preserve `X-Forwarded-Proto: https` all the way to `/api/config`. The same normalization is also applied to hosted Remote Debugger defaults and opened-project executor metadata so older browser/session storage cannot keep restoring a stale same-host `ws://` debugger URL. The hosted Remote Debugger default URL follows the same runtime config path, defaulting to `/ws/latest-debugger` when latest debugging is enabled and staying blank when disabled unless an override is saved. Node executor mode then reuses Rivet's upstream executor-session and remote-executor transport. The wrapper also passes explicit provider overrides from `hostedRivetProviders`: `HostedIOProvider`, an injected import/export-capable `HostedDatasetProvider`, hosted environment lookup, and hosted path-policy reads. Upstream Rivet owns internal executor classification, debugger handoff, save transitions, menu command dispatch, workspace open/close/path-move transitions, hosted metadata updates, and the editor-owned clean baseline for the project-tab unsaved-changes dot. The wrapper must not alias `useExecutorSession`, `useRemoteDebugger`, `useGraphExecutor`, `useRemoteExecutor`, `useSaveProject`, `useMenuCommands`, `useWindowsHotkeysFix`, `io/TauriIOProvider`, or `utils/globals/ioProvider`. Wrapper-owned external title changes after project rename/save use `RivetWorkspaceHost.updateProjectMetadata(..., { persistedExternally: true })`; dashboard-originated saves use `RivetWorkspaceHost.saveCurrentProject()`, and clean-baseline-only wrapper save flows use `markCurrentProjectClean()` or `markProjectClean()` instead of dirty-state atom imports. The wrapper uses the upstream `RivetAppHost.ui` policy to keep the iframe File menu to `import_graph`, `export_graph`, `settings`, and `get_help`, set `keyboardShortcuts.saveProject: true` so Rivet alone owns iframe-focused saves, and set `webApps.desktopPreview: false` so hosted mode hides the desktop-only web-app preview action while leaving command behavior in Rivet. The shared editor retains project context when tabs close or are replaced. Actual workflow deletion passes the authoritative project ID to `RivetWorkspaceHost.deleteProjectContext()`, which resets live values, removes only that local context key and awaits its recovery flush, including for closed tabs. There is no hosted settings, project-state or updater-hook module replacement. `HostedDatasetProvider` also prunes stale browser IndexedDB dataset rows for the project before importing the authoritative hosted project payload.
- Hosted environment lookup is cached and deduplicated in `packages/studio-server-web/overrides/utils/tauri.ts`. Upstream node editor UI context creation may resolve OpenAI and plugin env defaults every time a node settings panel is opened, so the hosted shim must cache empty allowlist responses as well as real values, share pending requests, and resolve independent env names concurrently. Repeated warm `/api/config/env/*` calls while opening node settings are a hosted-wrapper regression, not a project YAML or opened-project snapshot caching issue. This browser seam is intentionally narrower than server execution: Docker launchers mount the exact dotenv selected by `RIVET_ENV_FILE`, `.env`, or `.env.dev` into only `api` and `executor`, so arbitrary LLM credential aliases are available to Node/headless runs without making the complete environment readable by browser JavaScript.
- Run-recording queue and retention limits are wrapper-owned app settings, not upstream Rivet settings and not `.env` recordings variables. Fresh/upgraded local installations read the SQLite settings domain; the legacy file backend reads `settings/run-recordings.json` under `RIVET_APP_DATA_ROOT`; the Kubernetes managed backend reads the same typed domain from encrypted PostgreSQL settings. If no value has been saved, all backends use the same conservative defaults. The legacy `RIVET_RECORDINGS_MAX_PENDING_WRITES`, `RIVET_RECORDINGS_MAX_RUNS_PER_ENDPOINT`, and `RIVET_RECORDINGS_RETENTION_DAYS` env vars are ignored.
- Deployment storage/database settings are wrapper-owned app settings. Fresh/upgraded single-host mode persists the domain in SQLite. Legacy single-host file mode persists `settings/deployment-storage.json` with owner-only permissions where supported. Kubernetes persists the domain as an AES-256-GCM-encrypted PostgreSQL row without a pod-local settings-file projection. APIs initialize managed runtime-library sync from that row; the co-located executor receives a startup snapshot over authenticated loopback. Secret fields are exposed to the dashboard only as configured/not-configured booleans. Storage mode changes are not hot-swapped inside a running process because workflow backends, managed caches, and runtime-library sync workers are singleton process state.
- Workflow and web-app route slugs are wrapper-owned app settings, not project YAML. API route getters read the active repository snapshot dynamically; do not cache route families in module-level constants. In supported Compose and Kubernetes deployments, the proxy fetches the non-secret route/timeout/trusted-host projection from the authenticated internal `/internal/app-settings/proxy-config` endpoint, validates the generated nginx config, and reloads only after `nginx -t` succeeds. A failed fetch or invalid candidate keeps the last valid proxy config. Custom legacy deployments can retain the existing JSON-file watcher fallback. Changing slugs from Settings updates `/api/config` and the proxy route families without a manual stack restart.
- Runtime outbound proxy settings for the hosted Node executor are wrapper-owned app settings, not upstream Rivet settings and not `.env` proxy variables. In Kubernetes the PostgreSQL row is authoritative; the co-located executor reads an authenticated loopback snapshot before accepting work and polls for changes, retaining the last valid policy on refresh failure. Execution API pods read the repository directly. Optional executor/default-debugger websocket URL overrides remain typed settings; blank values derive from the public host. No execution or proxy replica depends on a cross-pod app-data filesystem.
- Hosted opened-project state follows Rivet 2.0's split model: tab metadata stays in `projectsState.openedProjects`, while full project content stays in `openedProjectSnapshotsState`. Wrapper hosted hooks should prefer `RivetWorkspaceHost` for open/replace/close/path-move and title/description metadata behavior. Wrapper atom reads are still acceptable for hosted-only path lookup, duplicate-id checks, stale-empty-tab cleanup, and session/revision cache synchronization, but wrapper code should not manually reimplement tab close fallback, path rewriting, or live project metadata patching when the workspace host provides it. If the wrapper overrides upstream opened-project sync, it must still preserve Rivet's saved-content digest comparison so `savedProjectContentDigestsState` and `projectUnsavedChangesState` keep driving the editor-owned unsaved-changes dot, and it must preserve `OpenedProjectInfo.executorMode` so per-project Browser/Node/Remote Debugger selection survives tab switches.
- External Remote Debugger uses one shared session for an open bundle, attachable from any member. Explicit project references (cross-project Subgraph nodes and legacy `project.references`, in both directions) or a bundle manifest define membership, not folders or URLs. Every member immediately has the same Stop Remote Debugger button; stopping from any tab disconnects the shared observation, not the runtime execution. Actual root identities route A → B → C data correctly even when attaching from C. Source display and disconnect cleanup respect membership generations: closing/reopening A does not let its old run paint the new A tab, while B/C can finish observing. A normal file move does not end the source tab's lifetime. Dependency views retain existing data/lifetime protections and local executor preferences; runtime graph mismatches never replace authored definitions. See [execution identity](../EXECUTION-IDENTITY-AND-SNAPSHOTS.md#remote-dependency-observations-across-open-tabs) for ownership and verification. Ordinary Node executor contracts and deployment topology stay unchanged; managed latest-debugger HA transport uses protocol v2 channel filtering and exact-owner controls.
- Overlapping roots on that shared debugger retain source priority in both directions: a new root retires its own old passive view, and cannot paint passive calls into another still-active source tab. Exclusions are captured once per root and exact tab lifetime, do not hide descendants, and do not turn same-root return calls into independent runs.
- Tree opens of an already-open project use `RivetWorkspaceHost.activateProject`, not `openProjectSnapshot` or `replaceCurrent`. Re-activating the current project is a content-preserving no-op; selecting an inactive tab restores its workspace snapshot without marking it clean. Preview promotion changes only tab UI state. Explicit refresh (`reloadFromDisk`) remains a separate snapshot-replacement operation with identity validation and a new saved baseline. Optional Subgraph navigation can select a graph without replacing the project or clearing its unsaved state.
- Tab activation is coordinated per atom store, with the newest selection aborting pending preparation (including a click on the active tab). Preparation never holds a queue lock: even an IO provider that ignores cancellation cannot block the next selection. The default 60-second deadline exposes a retryable loading error. Fetch and worker deserialization accept the same cancellation signal; hosted IO defers dataset imports and revision binding until identity/path/current-selection checks pass. Dataset replacement uses one abortable IndexedDB transaction, and inactive refreshes do not change the live dataset owner. Async recovery rereads the latest snapshot after IO; an absent static-data payload means deleted data, not permission to restore saved data. Workspace transitions read the current project and live graph from the store at execution time, not from a pre-IO render closure.
- Closing a project uses the same activation path for replacement tabs. A superseded replacement is cancellation, not an IO failure: closing waits for the newer selection, then finishes only the old tab's cleanup without selecting yet another tab or clearing another project's run state. If the closing tab remains active, its close is cancelled instead of leaving it selected without an open tab. Activation and close both read current tab metadata from the store rather than retaining path/title copies across queued work.
- `useActivateOpenedProject` is the shared activation owner for desktop and hosted editors. Hosted `providers.projectActivation` supplies only Evaluation caching and executor-mode normalization; no `useLoadProject` source replacement is needed. New projects, templates, file-browser opens, path opens, and explicit replacements all use `useWorkspaceHostOpenProject` and the same store-scoped activation coordinator; never call `loadProject` directly from another opening surface. Tab/snapshot registration is synchronous and derived cache hydration runs independently, so later completion cannot overwrite a path move, live edits, or a close. Loading placeholders also supersede pending selections; cancelled or unselected placeholders cannot activate on completion.
- `useSyncProjectDirtyState` owns content comparison for both editors. Saved-content baselines and content/static-data dirty flags persist in the same `project` storage group as recovered tabs and snapshots. Reloading an edited workspace must retain its indicators; a legacy workspace without a baseline must not erase an explicit dirty flag. Baselines are serialized stable content, not server revision tokens. An externally persisted rename patches only the baseline's metadata, leaving unsaved graph content dirty and allowing Undo back to saved content to become clean. Close removes that tab's baseline and flags; closing another tab must not clear the active project's comparison inspection.
- Editor workspace recovery persists the active static-data payload with project identity, tab snapshots, and dirty baselines. The static-data store is a document-local in-memory derived cache; older workspaces may read the retained legacy IndexedDB cache once, but must never write or clear it. Durable payloads belong to the project file and recovery checkpoint, not an independently written cache database. `staticDataCacheCoordinator` serializes reads, edits and clear/hydrate operations per provider; hooks must not bypass it. Hydration rereads the live payload after clearing so edits made during that wait survive. Stale editor callbacks cannot add data or dirty flags to the next selected project. Failed cache reads are handled, and a failed clear does not proceed with inserts into residual data. Snapshot inputs distinguish an explicitly undefined `data` property from an omitted property with embedded legacy data. Project v4's optional `data` record carries the same file/image payloads across real save/load boundaries, independently of plugin attachments. Save completion compares against the exact pre-IO content and payload snapshot, never the tab selected later.
- Browser recovery writes `project`, `graph`, and `graphBuilder` together in one versioned `workspace-recovery/v1/<document-id>` record. Session storage selects the last committed checkpoint; reloads and duplicated browser documents read that checkpoint but write fresh keys, so another window cannot overwrite its unsaved workspace. Shared preferences and the Evaluation library keep their existing shared ownership. Legacy IndexedDB/localStorage fragments are imported non-destructively only when no checkpoint is selected; missing/corrupt selected checkpoints block bootstrap rather than silently resetting or mixing legacy groups. `WorkspaceRecoveryStatus` distinguishes pending/committed/unavailable recovery from an actual project save, offers retry and explicit recovery selection, and warns before unloading unprotected edits. Choosing another recovery retires the old writer before reload so late writes cannot change the choice. Originals are retained, not automatically deleted. Custom `AsyncStorageBackend` implementations may supply `listKeys(prefix)` for checkpoint discovery; writes must resolve only once durably committed. Built-in IndexedDB writes await `transaction.done`, and explicit flushes reject on failure. Successful in-memory open/close or server saves do not wait on or falsely fail because of browser recovery; background checkpoint errors remain visible separately.
- Recovery bootstrap validates known project/graph, tab identities/order, snapshots, payloads and dirty-baseline shapes before mounting editor atoms. A malformed authority is not permission to use an empty default. Legacy groups are loaded together, committed and read back before publishing their new recovery reference; originals survive interrupted imports. Every checkpoint acknowledgement includes exact read-back verification. The envelope owns its write queue, and captures content, generation and backend when scheduled so queued old-backend work cannot copy a replacement workspace. Project-scoped navigation belongs to that envelope; the former independent `rivet-project-editor-reload-v1` session fragment is retained but ignored. Visibility changes checkpoint while the document is running; `pagehide` is best-effort only, not a promise of post-close persistence.
- `HostedIOProvider` accepts an optional positive `loadTimeoutMs` constructor option (default 60 seconds). Preparation and deferred dataset import share one deadline, including the interval before commit; a deferred import does not get a fresh full timeout. Native/user file selection does not use this hosted deadline. Activation's own default deadline still bounds ordinary editor selections.
- Replacing a host storage backend deselects its old recovery writer: late commits may preserve that writer's checkpoint but cannot redirect the active reload reference. Distinct backend wrappers get distinct keys even within one document. Reinitializing a previously used backend reads its latest verified checkpoint, not its initial legacy import.
- Recovery selection is generation-guarded too: a late older choice, a retired writer, or a provider switched away and back cannot redirect reload after newer intent. Selection copies the chosen bytes into a fresh verified checkpoint that no active writer owns, so queued writes or another window's edits cannot change the chosen recovery. Failed source reads are retryable without adopting legacy data or clearing a newer committed checkpoint. An inaccessible session reference (including access to the session-storage object itself) is unknown authority and blocks bootstrap rather than silently importing older fragments. Ephemeral `AsyncStorageBackend` providers must declare `persistsAcrossReload: false`; the built-in memory fallback does so, never publishes a dead session pointer, and shows a memory-only warning with an unsaved-work unload guard. Existing persistent custom providers keep their contract without a required API change.
- `useInitializeWorkspace` owns bootstrap independently of the loader's rendering and host error-callback identity. Reads carry the current loader/backend guard. Obsolete or unmounted initialization cannot hydrate over a replacement workspace, certify its partial groups, or report its errors against the new owner. Each group replaces its in-memory authority only after a valid current read; corrupt persisted primitives (including empty strings and JSON `null`) fail closed rather than looking like missing data. Host error-notification failures are diagnostics, not a reason to lose the authoritative startup error. A successful retry of the session reload-reference write restores `reloadAvailable`; Retry remains available when the checkpoint is saved but automatic reload recovery is not.
- Download-only legacy browser IO declares `projectSaveConfirmation: 'download-only'`: requesting a download is not proof of a file write, so the workspace retains its dirty baseline and emits no durable `onProjectSaved` event. Hosted/native/file-handle providers retain their existing save contract, acknowledging only a successful write.
- `RivetAppLoader` mounts inactive project snapshots before its normalization effect writes them. A write-only subscription does not hydrate an `atomWithStorage` value; normalizing its default empty map would erase recoverable inactive edits during startup.
- File pickers are user interactions rather than timed preparation, but their selected-file read still belongs to an activation revision. IO callbacks may be asynchronous and must be awaited. File-browser opens request deferred commits: reopening an existing path only activates its tab, and a newer selection rejects the old result before importing datasets. Tauri sidecar reads prepare the dataset/Evaluation payload without changing the live provider; the validated commit passes cancellation guards into the dataset provider, matching hosted path opens.
- A hosted bootstrap failure must not hide recovery behind the dashboard's loading overlay or empty-workspace iframe policy. `RivetAppHost.onInitializationError` reaches the wrapper before `EditorMessageBridge` can mount; the validated `editor-initialization-failed` event reveals the editor's recovery UI without marking it ready for commands. The event carries no raw diagnostics. A successful recovered bootstrap clears that state through the normal ready handshake.
- Close confirmation compares current store content to the saved baseline at click time, not only the last rendered dirty dot. Missing baselines on any recovered tab require confirmation too, including scratch projects. Explicit clean-baseline acknowledgements likewise retain newer live content/data as dirty rather than treating an earlier persisted snapshot as proof that every edit is saved. Hosted opening commands distinguish a newer selection's cancellation from genuine load failure; superseded work must not produce a misleading error.
- Recovered tabs from older builds may have no saved baseline. Treat those conservatively as dirty, not as proof of a save; neither the dirty observer nor a metadata-only rename may invent a clean baseline. A verified path load can establish the baseline from the saved file while continuing to display the recovery snapshot; Save or explicit Refresh also establishes one. Freshly opened tabs already receive a verified baseline. If every remaining close replacement fails, retain the usable active tab rather than exposing its canvas without a tab owner. Check the latest registry before deciding: if the failed replacements were themselves closed during IO, the original close can finish normally.
- Hosted Tauri API shims must cover every upstream `@tauri-apps/api/*` subpath used by Rivet's browser bundle; currently that includes the `tauri` subpath for guarded native `invoke` calls. Wrapper module overrides for Rivet internals are importer-scoped to `packages/app/src` so unrelated wrapper or dependency files with matching basenames are not rewritten accidentally. Prefer upstream host/provider/workspace seams such as environment providers, path policy providers, and `RivetWorkspaceHost` over wrapper copies of upstream modules.
- Settings use App's shared atoms without a hosted `state/settings` replacement. `ui.debuggerConnection` supplies the live runtime default and URL normalization to `useDebuggerConnectionSettings`; saved strings retain the legacy `recoil-persist.debuggerDefaultUrl` key. A missing preference stays missing until the user submits it, allowing runtime defaults to change without replacing explicit custom URLs. The connection panel follows hydration until the first user edit. Blank connection submissions use the current host default. `ui.checkForUpdates: false` prevents hosted update checks, including forced checks; standalone desktop keeps the shared download-page updater. The obsolete hosted updater/modal atom is removed, not migrated into App.
- API workflow execution imports `@valerypopoff/rivet2-node` and related Rivet packages through normal `workspace:^` dependencies. Yarn PnP resolves those dependencies from the same checkout and lockfile as the Studio Server packages.
- Docker and local Kubernetes images build from the monorepo root. Their dependency layer uses the root Yarn metadata and their source layer copies the required Rivet and Studio Server workspaces from the same Git revision. No secondary source context or generated package-link tree participates in execution.
- Docker development mounts the monorepo package sources that each service needs. Workspace build commands establish the generated `dist` contracts before API or executor startup.
- Hosted browser/file IO lives in `packages/studio-server-web/io/HostedIOProvider.ts`.
- Shared browser/backend contracts live in `packages/studio-server-shared/`.

## Storage model

Changing away from an installation's existing backend requires a separate verified
migration, in either direction. One read-only `storageModeChangeBlockedReason`
drives the inactive selector's disabled state; API writes independently compare
the requested mode with authoritative settings before accepting configuration.
Keeping or updating the current backend does not require a mode change.

| Area                             | Purpose                                                                                                 | Local direct-process default                                             | Docker default                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------- |
| `RIVET_WORKSPACE_ROOT`           | Allowed workspace root for general hosted file operations                                               | repo root                                                                | `/workspace`                                |
| `RIVET_WORKFLOWS_ROOT`           | Filesystem-mode workflow tree plus filesystem-mode `.published/` snapshots                              | `<repo>/workflows`                                                       | `/workflows`                                |
| `RIVET_WORKFLOW_RECORDINGS_ROOT` | Filesystem-mode recording bundles                                                                       | `<repo>/workflows/.recordings` by default, or a separate configured root | `/workflow-recordings` in Docker when split |
| `RIVET_APP_DATA_ROOT`            | App-level state such as plugins, logs, app-settings JSON files, and filesystem-mode `recordings.sqlite` | `<repo>/.data/rivet-app`                                                 | `/data/rivet-app`                           |
| `RIVET_RUNTIME_LIBRARIES_ROOT`   | Runtime-library local cache, manifest, and job workspace                                                | `<repo>/.data/runtime-libraries`                                         | `/data/runtime-libraries`                   |

In Docker-based modes:

- `Settings` -> `Storage` configures the existing backend; it cannot migrate data. Local-to-S3/PostgreSQL activation is rejected by the API before a write and disabled in the UI with a read-only policy reason. Files-to-SQLite completion is a prerequisite, not permission to bypass the still-unimplemented selected-SQLite-to-managed transfer. Existing managed deployments remain configurable. Single-host legacy installations write `settings/deployment-storage.json` under `RIVET_APP_DATA_ROOT`; selected SQLite uses its settings domain. Kubernetes stores the typed domain in encrypted PostgreSQL without startup settings files. Credential/configuration changes require restarting/recreating the affected processes so singleton backends and runtime-library sync state are rebuilt consistently.
- `RIVET_ARTIFACTS_HOST_PATH` is the normal shared host root for filesystem-backed artifacts; the launcher derives `workflows/`, `workflow-recordings/`, and `runtime-libraries/` from it unless the per-path envs are set explicitly.
- that derivation is launcher-owned. Direct raw Compose runs do not expand `RIVET_ARTIFACTS_HOST_PATH` into the per-path host mounts, so manual Compose diagnostics must either go through the dev/prod npm launcher scripts or provide explicit absolute `RIVET_WORKFLOWS_HOST_PATH`, `RIVET_WORKFLOW_RECORDINGS_HOST_PATH`, and `RIVET_RUNTIME_LIBS_HOST_PATH` values. If those values are omitted, Compose uses isolated repo-local `.data/*` directories instead of the external artifact root.
- `RIVET_WORKFLOWS_HOST_PATH` backs `/workflows`, so in `filesystem` mode it stores live projects and published snapshots.
- `RIVET_WORKFLOW_RECORDINGS_HOST_PATH` backs `/workflow-recordings`, so filesystem-mode recording writes no longer contend with workflow-source reads on the same Windows bind mount.
- `RIVET_RUNTIME_LIBS_HOST_PATH` backs `/data/runtime-libraries`.
- the official API and executor images run as uid/gid `10001:10001`, so filesystem bind mounts must grant that uid the required read/write access.
- the app-data directory is a separate local volume and in `filesystem` mode holds `recordings.sqlite`, file-backed app-settings JSON, plugin files, and app logs. In Kubernetes managed mode each pod gets disposable app data; durable settings live in PostgreSQL, while hosted package-plugin directories are reconstructible per-pod caches and both plugin API phases can materialize a missing local package.

The saved `Settings` -> `Storage` mode decides which paths are authoritative:

- `Local folders`
  - workflows are authoritative under `RIVET_WORKFLOWS_ROOT`
  - published version history and its durable star/comment state live under the workflow root's hidden `.published/` directory
  - published web-app state lives in the project settings sidecar and points at frozen `.published/` snapshots by `uiGraphId`
  - each web-app row derives its own dashboard status by comparing the current saved project plus dataset sidecar with that pinned web-app snapshot; the workflow endpoint publication state is not part of that comparison
  - runtime libraries are authoritative under `RIVET_RUNTIME_LIBRARIES_ROOT`
  - published/latest workflow execution now keeps a local startup-warmed endpoint index plus a lazy materialization cache on the API process
  - the cache facade delegates uncached resolution/materialization to a dedicated filesystem execution source, so degraded requests can bypass the cache without inventing separate publication rules
  - that materialization cache keeps the parsed project for the current file signature, so warm hits do not reparse the YAML workflow file on every request
  - those filesystem caches are derived accelerators only; stat-validated filesystem contents remain authoritative and out-of-band edits are still honored without restart
  - cache freshness is split between global workflow-tree validation and selected-pointer routing validation, and uncertainty degrades to cold bypass rather than stale execution
  - workflow unpublish closes only the workflow route families even though the saved draft `endpointName` remains stored for later republish convenience
  - web-app route families stay open until each web-app publication is explicitly unpublished
- `Object storage`
  - workflow metadata lives in Postgres and workflow blobs live in object storage
  - published version history and its durable star/comment state live in Postgres `workflow_published_versions` and points at durable workflow revision blobs in object storage
  - published web-app state lives in Postgres `workflow_web_apps`, with each slug pointing at the immutable workflow revision that was current when the UI graph was published
  - each web-app row is `Published` only when `workflow_web_apps.revision_id` matches the workflow's current draft revision; otherwise it is shown as `Unpublished changes`, including when the current draft no longer contains that UI graph
  - workflow recording metadata lives in Postgres `workflow_recordings`
  - workflow recording artifacts live in object storage
  - API replicas may keep local warm execution caches for endpoint pointers and immutable revision payloads; those caches are derived accelerators, not a new source of truth
  - runtime-library release metadata, activation state, and job state live in Postgres
  - runtime-library release artifacts live in object storage under the fixed `runtime-libraries/` prefix
  - `RIVET_RUNTIME_LIBRARIES_ROOT` remains a local extracted cache/workspace on each process, not the shared source of truth
  - archive upload precedes the atomic release/activation/job transition. An ambiguous database commit acknowledgement is resolved from the locked durable state; the worker never deletes that archive on the error path. Activation and manual managed-runtime-library pruning share the same bounded transaction lock, while cancellation coordinates through the locked job row; pruning revalidates database candidates and blob references before deletion. Per-process cache refreshes are serialized, so a forced post-activation refresh cannot be overwritten by an older in-flight poll.
  - Kubernetes app settings are encrypted PostgreSQL state shared through the typed repository; execution-plane `RIVET_APP_DATA_ROOT` is only a pod-local compatibility/cache area and never a distributed source of truth
  - package-plugin registration is not currently part of the API-hosted published execution contract, so the execution plane does not assume persistent plugin state

## Historical compatibility matrix

The retained migration and compatibility fixtures exercise the older shapes
below. These are not supported entry points for new deployments; current Docker
and Kubernetes serving use managed stores and separate role profiles.

| Shape                                        | Status                                                                        | Notes                                                                                                                 |
| -------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `filesystem + combined`                      | Supported                                                                     | Primary backward-compatible single-host mode                                                                          |
| `filesystem + control`                       | Supported                                                                     | Useful for control-plane/admin validation without managed services                                                    |
| `filesystem + execution`                     | Unsupported                                                                   | Execution-only API requires managed storage                                                                           |
| `managed + local-docker + combined`          | Supported                                                                     | Existing Docker rehearsal path backed by local Postgres plus explicitly configured object storage, often local MinIO  |
| `managed + local-docker + control/execution` | Supported through repo-local split validation plus local dependency rehearsal | Use this to keep split-era contracts honest without treating Docker combined mode as proof of the real split topology |

Interpretation rules:

- `Local Docker Postgres` means managed metadata uses the optional local Compose Postgres service; object storage is still controlled by the separate project artifact storage section
- in that shape, workflows and runtime libraries are still authoritative in Postgres plus object storage; the difference is only that those services are local Docker dependencies instead of managed external services
- filesystem mode remains single-host by design and is not a multi-replica scaling target

## Important environment variables

### Routing and auth

- `RIVET_PUBLISHED_WORKFLOWS_BASE_PATH`, `RIVET_LATEST_WORKFLOWS_BASE_PATH`, `RIVET_PUBLISHED_APPS_BASE_PATH`, and `RIVET_LATEST_APPS_BASE_PATH` provide first-run/deployment defaults for public route prefixes. A saved settings-repository value wins until changed again through the UI: JSON in single-host file mode and encrypted PostgreSQL in Kubernetes. Chart defaults remain `/workflows`, `/workflows-latest`, `/apps`, and `/apps-latest`.
- `RIVET_WEB_APPS_BASE_PATH` and `RIVET_LATEST_WEB_APPS_BASE_PATH` remain backward-compatible aliases for those first-run defaults. When both names are present, the newer `RIVET_PUBLISHED_APPS_BASE_PATH` and `RIVET_LATEST_APPS_BASE_PATH` values win so local `.env` overrides are not masked by older Compose defaults.
- `/api/config` returns the normalized workflow and active web-app route prefixes. The dashboard uses that runtime response for Project Settings links and prefixed slug inputs, so production images can pick up route-prefix changes after container restart and browser reload without rebuilding the web bundle.
- The API-hosted `/ws/latest-debugger` websocket for latest workflow endpoint runs and latest web-app action runs is enabled by default. Set `RIVET_ENABLE_LATEST_REMOTE_DEBUGGER=false` only as an advanced deployment hardening override.
- `RIVET_KEY` is the shared secret used for proxy-auth token derivation, public workflow bearer auth, and server UI key-mode auth.
- In any nginx/proxy-fronted deployment such as Docker or Kubernetes, `RIVET_KEY` must always be present on both `proxy` and `api` even if the server UI gate or public workflow bearer checks are disabled, because `/api/*`, `/ui-auth`, and `/ws/latest-debugger` still rely on the trusted proxy header derived from that key.
- Workflow endpoint bearer-token checks are configured in `Settings` -> `Endpoints` -> `Access control`, are enabled by default, and are not read from `.env`.
- `RIVET_SERVER_UI_AUTH_MODE` controls dashboard/editor access from deployment env: `none`, `key`, or `oauth`. If it is unset, legacy `RIVET_REQUIRE_UI_GATE_KEY=true` still maps to key mode. OAuth mode uses the provider settings saved in `Settings` -> `OAuth` and the `Server UI admin emails` saved in `Settings` -> `Rivet Server UI access`; empty admin lists deny all OAuth users. Bootstrap with `none` or `key`, save the shared OAuth settings and admin allowlist once, then switch this env mode to `oauth`.
- The six supported Docker launchers expose only `key` (default) and `oauth` through the shared dotenv; `none` and invalid values are rejected before startup. Their shared `RIVET_PORT` overrides the tier-default loopback browser port without changing internal service ports or storage identity. Auth-mode changes also preserve installation identity, enabling key bootstrap followed by OAuth. Tier-specific port variables and development-auth bypass flags are not forwarded. See [Supported Server Stack](server-stack.md) for bootstrap and restart obligations.
- Local Docker storage credentials are shared `RIVET_LOCAL_*` inputs, independent of deployment tier. Resource ownership remains project/stage-scoped. Startup preserves agreeing legacy tier-prefixed credentials when initializing the shared names; ambiguous legacy values require explicit selection, and storage-identity checks continue to prohibit silent credential changes against retained volumes.
- `RIVET_CORS_ALLOWED_ORIGINS` is an optional comma-separated list of external browser origins that may receive credentialed CORS responses. Same-origin browser requests are allowed automatically; leave this empty unless a known browser app needs direct API/workflow access.
- Web-app auth mode and OAuth provider settings are not read from `.env`. Configure the mode in `Settings` -> `Web apps` -> `Auth`, configure the shared provider/session settings in `Settings` -> `OAuth`, and configure server UI admin emails in `Settings` -> `Rivet Server UI access`; the API stores them through the active settings repository and applies them to the active published/latest web-app route families and, when `RIVET_SERVER_UI_AUTH_MODE=oauth`, to the server UI gate. The supported web-app modes are `Key`, `OAuth`, and `No gate`. OAuth web apps are fail-closed when their allowed-email list is empty. Legacy `RIVET_WEB_APPS_AUTH_MODE`, `OAUTH_*`, and retired `RIVET_SERVER_UI_OAUTH_*` env values are ignored.
- `Settings` -> `General` -> `Trusted hosts` lists exact hostnames that bypass server UI auth, bypass web-app auth in any web-app auth mode, and also bypass public workflow bearer auth. The legacy `RIVET_UI_TOKEN_FREE_HOSTS` env var is rejected by Docker launchers and ignored by runtime services.
- `RIVET_TRUST_INCOMING_FORWARDED_HEADERS` defaults to `false`; the proxy derives effective browser host/protocol values from the actual request unless this is explicitly enabled behind a trusted ingress that strips and rewrites `X-Forwarded-Host` and `X-Forwarded-Proto`.
- The server UI auth prompt is rendered by the API through `/ui-auth/prompt`; nginx uses `auth_request` to ask `/ui-auth/check` before serving the dashboard/editor, API, and editor websocket routes.
- App Settings -> `Endpoints` controls nginx `proxy_read_timeout` and `proxy_send_timeout` for `/api/*`, `${RIVET_PUBLISHED_WORKFLOWS_BASE_PATH}`, `${RIVET_PUBLISHED_APPS_BASE_PATH}`, `${RIVET_LATEST_WORKFLOWS_BASE_PATH}`, and `${RIVET_LATEST_APPS_BASE_PATH}`. The setting is saved in seconds, defaults to `180`, and reaches the proxy through the local file watcher or Kubernetes's authenticated non-secret settings projection; saved changes rewrite a generated timeout include, validate the full nginx config, and reload nginx without a stack restart. Websocket routes keep their separate long-lived timeouts. App Settings -> `Web apps` separately controls the maximum JSON data that a web-app button action can send, stored in bytes in the same typed domain and defaulting to `100 MiB`; the proxy applies it as `client_max_body_size` only to the published/latest web-app route families, while the API applies the same bound before routing an action.

### Storage and runtime libraries

Current managed deployments seed connection settings from deployment `.env` or
Helm values, then load their encrypted PostgreSQL settings. The Storage tab is
read-only for the replicated serving contract in both Docker and Kubernetes;
UI restore replaces application data, not infrastructure connections. The local
launcher provisions PostgreSQL/MinIO automatically without exposing their ports.
The file/SQLite activation details below apply only to historical migration sources.

- Configure the existing storage/database through `Settings` -> `Storage`. Local installations cannot activate `Object storage + PostgreSQL` with a selector: the UI explains the files-to-SQLite prerequisite and the API enforces it. Selected SQLite also rejects a blind managed switch: use the authenticated Migration tab or the offline, verified native transfer described in `vm-to-managed-migration.md`. The metadata database controls appear for existing managed deployments; saved managed credentials remain inactive in local mode. Both backends belong to one typed deployment-storage domain. Legacy single-host mode persists it in private `settings/deployment-storage.json`, selected SQLite in its settings domain, and Kubernetes in encrypted PostgreSQL. Managed storage holds workflow files, recordings, published snapshots and runtime-library artifacts in object storage; PostgreSQL stores metadata. The public API returns only `...Configured` booleans for secrets and a read-only activation-block reason.
- `Local Docker Postgres` is a local rehearsal option for managed metadata only. It uses the optional Compose Postgres default connection, but object storage remains controlled by the separate project artifact storage fields. Make sure the managed-services Compose profile is running before restarting into object-storage mode.
- Storage mode, database mode, managed PostgreSQL credentials, and object-storage credentials are read from the active settings repository, not `.env`. If the file-backed domain is absent, Docker/API runtime defaults to `Local folders` and `Local Docker Postgres`. Kubernetes's migration Job seeds the PostgreSQL row from Helm/Vault bootstrap values only when the row is absent. Serving APIs load that row directly, and the co-located executor receives its startup configuration through the authenticated loopback API; Kubernetes does not project compatibility settings files into pod-local app data.
- Managed workflow object location is stored as explicit bucket, endpoint, region, prefix, and path-style fields alongside the compatibility `storageUrl` in the version-1 deployment-storage payload. Legacy rows lacking those fields resolve with the original URL parser and `workflows/` prefix. Runtime libraries keep their independent `runtime-libraries/` prefix. Active managed storage cannot change object location or addressing through App Settings without an operator migration and restart; replicated Kubernetes topology rejects all Storage-tab writes because existing API/executor clients are startup-scoped and a mixed-pod configuration would split writes. Helm bootstrap values seed only an absent PostgreSQL row, never overwrite an existing location.
- `RIVET_ARTIFACTS_HOST_PATH` remains a launcher-level bootstrap/default for filesystem host bind mounts. `Settings` -> `Storage` shows the active/default host artifacts path for reference only; Docker/Compose/Kubernetes still need their mounts to point at the desired host storage before the container starts, so the running app cannot edit this value safely.
- `RIVET_WORKFLOW_RECORDINGS_ROOT` controls only where filesystem recording bundles live; if it is unset outside Docker, the app falls back to `<RIVET_WORKFLOWS_ROOT>/.recordings`.
- `RIVET_WORKFLOW_EXECUTION_DEBUG_HEADERS` enables additive execution timing headers for endpoint resolve/materialize/execute stages in both filesystem and managed modes.
- `RIVET_RUNTIME_LIBRARIES_SYNC_POLL_INTERVAL_MS` tunes managed runtime-library background reconciliation for API and executor processes.
- `RIVET_RUNTIME_LIBRARIES_REPLICA_STATUS_RETENTION_MS` and `RIVET_RUNTIME_LIBRARIES_REPLICA_STATUS_CLEANUP_INTERVAL_MS` tune how long stale managed replica-status rows are kept and how often background cleanup runs.
- `RIVET_RUNTIME_PROCESS_ROLE=api|executor` tells managed runtime-library readiness reporting which process role the current runtime represents.
- `RIVET_RUNTIME_LIBRARIES_REPLICA_TIER=endpoint|editor|none` lets the split topology report execution-plane API replicas as `endpoint`, executor replicas as `editor`, and control-plane API replicas as `none`.
- `RIVET_ENV_FILE` is a launcher-level override that lets repo tooling load an explicit env file instead of `.env` / `.env.dev`; it exists for repeatable compatibility verification and custom local rehearsals

Development-only execution measurement is available through:

- `yarn workspace @valerypopoff/rivet-studio-server-api run workflow-execution:measure -- --base-url http://localhost:8080 --endpoint hello-world --kind published --runs 5 --warmups 1`
- this tool is read-only and meant for route-timing diagnosis; in managed mode it helps compare cold-hit versus warm-hit behavior, while in filesystem mode it exposes the fixed resolve/materialize cost directly without changing server behavior

### Safety and compatibility

- `RIVET_ENV_ALLOWLIST` extends only the browser-facing hosted env shim beyond the built-in OpenAI vars. It is not needed for Node/headless LLM aliases, whose values stay in the API/executor process environment. Browser-side hosted env lookups are cached for the current page session, so restart/recreate the app and reload the browser after changing env values that the Browser executor should see. The API rejects protected credential categories even when explicitly allowlisted, including `RIVET_KEY` variants, sensitive name segments such as password/secret/token/credential/private key, and common database credential names and URLs. Never use this allowlist for server-only credentials or the complete environment.
- `PINECONE_API_KEY` is a runtime-only secret for Node-executed Pinecone Knowledge Stores. Production and development Compose forward it only to the combined backend, where both processes inherit it. It is intentionally not browser-visible through the hosted env shim and the Browser executor cannot run those stores.
- `RIVET_SHELL_ALLOWLIST` extends the hosted shell-command allowlist beyond `git` and `pnpm`.
- `RIVET_EXTRA_ROOTS` adds more allowed filesystem roots.
- App Settings -> `Shell execution` bounds allowed editor-side server commands: `Command timeout` is stored in seconds and `Maximum captured output` is stored as bytes after the UI accepts MiB. These do not control workflow HTTP proxy timeouts or workflow execution.

### Recording defaults

Workflow recording settings are documented in detail in [workflow-publication.md](workflow-publication.md). The current defaults are:

- enabled by default
- `gzip` compression at level `4`
- retention window `14` days
- `100` max pending background writes
- `100` max runs per endpoint
- dataset snapshots disabled by default
- trace and partial-output capture disabled by default

These retention limits have the same meaning in both storage modes. The per-endpoint cap is keyed by workflow plus historical endpoint name, so reusing an unpublished slug for another project cannot evict the first project's history. Filesystem mode removes SQLite rows and bundle directories. In managed mode, control-plane APIs coordinate retention through one PostgreSQL maintenance lease at startup and on a bounded timer (five minutes by default); endpoint-serving replicas do not scan global history. The maintenance worker selects and deletes at most one configured batch of PostgreSQL rows per pass after validating and holding its PostgreSQL fencing lease in the same transaction and enqueues the resulting recording/replay blob keys in a durable outbox. It then rechecks that each key has no remaining database reference immediately before deleting it from object storage. Transient object-store failures stay pending with exponential backoff; a key still referenced is marked `blocked` for investigation rather than being deleted; a later deletion intent reopens it after its final reference is removed. Explicit recording and project deletion use the same outbox. Completed outbox rows are retained for seven days for auditability. Known pre-commit upload failures also use this outbox rather than immediately deleting: the worker validates ownership first, and a PostgreSQL outage leaves the object for reconciliation instead of risking a duplicate-key delete. Reconciliation now has one additional, separately typed workflow stale-upload policy: after a key survives the configured age for its current unresolved finding plus completed-scan proof, matches Rivet's immutable revision/recording artifact grammar, and still has no live metadata reference, `staleUploadRetention.mode: enforce` may queue it through the same outbox. The chart defaults to `audit`; returning it to `audit` or `disabled` blocks already queued stale-upload intents at the final delete boundary. This is still not a generic object-prefix reconciler: runtime-library cleanup and future object-store payload domains need separate policy/adapters.

Every outbox claim also checks and briefly locks the current maintenance lease
in the same SQL statement. Expired or replaced owners cannot claim new deletions.
That lock ends before object-store I/O; already issued calls retain their per-key
claim fencing and live-reference checks. This adds no foreground query or new
maintenance service.

Recording uploads and metadata inserts are an exception to immediate pre-commit
cleanup. Concurrent imports may use the same recording identity and artifact
keys, and an INSERT connection failure can follow a successful commit. A failed
upload waits for all accepted sibling uploads to settle, including when an
adapter throws before returning a promise, then retains their keys;
a failed INSERT is not automatically retried and likewise retains its keys.
The original failure is reported without claiming whether a recording committed.
Existing reconciliation may later identify genuinely unreferenced immutable keys;
its default audit mode does not itself delete them. This conservative hold also
applies to a definite INSERT error because another concurrent import may still
be using the same keys.

## Dev and production modes

The supported launchers all run the same managed control, execution and
Evaluation roles. Docker is the default local orchestrator, not a distinct
application storage mode. The earlier filesystem/combined-profile descriptions
in this guide describe migration sources and compatibility fixtures only.

| Mode                          | Entry command                                                                               | Browser entry                 | Notes                                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Docker dev                    | `yarn studio-server:dev:local-storage` or `yarn studio-server:dev:external-storage`         | Loopback port 8080 by default | Builds the current checkout. Local storage provisions private PostgreSQL/MinIO; external storage uses the deployment values from the same `.env`.   |
| Docker staging                | `yarn studio-server:staging:local-storage` or `yarn studio-server:staging:external-storage` | Loopback port 8082 by default | Uses an immutable candidate/promoted release and a clean matching checkout.                                                                         |
| Docker production             | `yarn studio-server:prod:local-storage` or `yarn studio-server:prod:external-storage`       | Loopback port 8083 by default | Requires a promoted release, verified predecessor and explicit production confirmation. A trusted external gateway owns public HTTPS.               |
| Explicit Kubernetes rehearsal | `yarn studio-server:dev:kubernetes-test`                                                    | Port-forwarded loopback entry | Deploys the same managed roles through the Helm chart against isolated local PostgreSQL/MinIO. It is not implicitly started by the Docker commands. |

Tier-specific `DEV_`, `STAGING_` and `PROD_` values select connections and ports
without changing application behavior. Legacy production/direct-process aliases
are retired rather than silently redirecting to another deployment. See
[Supported Server Stack](server-stack.md) for flags, receipts, shutdown and recovery.

The API now depends on Node's built-in `node:sqlite`, so host-based API execution requires Node 24+.

For the current Kubernetes handoff contract, see [kubernetes.md](kubernetes.md).

## Boundary guidelines

- Put generally reusable editor/runtime behavior in the owning Rivet package and hosted-only behavior in the owning Studio Server package.
- Prefer public Rivet host/provider/workspace seams before adding a hosted override.
- Keep necessary hosted editor overrides under `packages/studio-server-web/overrides/`, with importer-scoped Vite aliases and focused contract tests.
- `packages/studio-server-shared/` is for contracts both the browser and server need.
- Route files should stay thin request/response glue; domain logic belongs in helpers or service modules.
