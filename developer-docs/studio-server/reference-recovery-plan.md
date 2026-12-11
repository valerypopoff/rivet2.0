# Automatic reference recovery and diagnostics

Status: correctness checks passed locally; local opt-in and next-release
production configuration are wired, 30 November 2026. Performance qualification
is unfinished and deferred. Production qualification is not established. The
existing diagram layout changes are separate work and must be preserved. The requirements below remain acceptance
criteria; implementation presence is not a passing performance gate.
Reassessed against the current owners and pinned Node runtime on 30 November 2026.

## Current delivery evidence and activation

Automatic inspection requires `RIVET_REFERENCE_RECOVERY_ENABLED=1` on a dedicated
control API. The API itself still defaults off and never bypasses role, heap,
authorization, admission, storage integrity or cancellation checks. Supported
Compose commands now forward an explicit `RIVET_REFERENCE_RECOVERY_ENABLED`
setting (or its tier override) only to control; execution receives `0`.
The Helm production overlay prepares `referenceRecovery.enabled=true` for the
next qualified rollout. Generic chart values remain off; execution/evaluation
and maintenance-validation workloads receive `0`. This prepares release policy,
not a live production change. Healthy overview reads remain metadata-only.

Local activation on November 30 recreated only the owned control backend with
its existing image; execution, PostgreSQL, MinIO, proxy and web identities stayed
the same. The authenticated 126-project overview advertised protocol 1 available.
A real bounded pass for the requested bundle inspected two sources and returned
`partial` with `missing-library-definition`, repairing no metadata. Those missing
definitions remain actionable diagnostics, rather than a disabled-feature warning.
Enablement checks passed 35 launcher cases (the opt-in Docker lifecycle case
was not selected), all 37 Helm contracts and both headless Project connections
journeys. These checks establish activation/wiring, not performance qualification.
Commit preparation also passed the combined launcher/server-mode suite (45
passed, one opt-in Docker case skipped) and the complete 142-case Kubernetes
contract suite. These results do not establish production runtime headroom.
The broader local deployment-command run passed 1,402 cases, skipped four and
failed one: the wrong-installation receipt case stopped in Helm lint before its
intended assertion. That case passed unchanged in isolation; the lint failure's
cause is unresolved. That Kubernetes verification attempt did not pass and
is not a production qualification receipt. The November 30 follow-up fixed
lost native-command diagnostics and repeated the case with the originally
selected Helm version; see [the investigation](archive/deployment-operations.md#windows-helm-lint-investigation-30-november-2026).
The full follow-up Kubernetes verification passed (1,404 tests, four existing
skips, and all lint/render checks). Passing reruns must not be described as a
root-cause fix or production qualification.
The chart includes the extra owned session for every serving control process
and a possible editor surge in its PostgreSQL capacity guard. An installation
that fit the previous budget exactly must supply verified headroom before
activation; the change does not raise database capacity or reduce execution slots.

Local checks passed: 84 focused API tests, the existing reference-index and new
recovery PostgreSQL/MinIO integrations, source and compiled parser-worker tests,
the full web pure/type suite, and three focused browser journeys. These establish
bounded recovery behavior, exact repair guards and stale-result rejection; they
do not establish endpoint latency or concurrent control-memory headroom.

The follow-up code review reproduced two failures with disposable PostgreSQL/MinIO
storage: repeated cache hits postponed a temporary read failure's expiry, and a
parent-enforced read timeout omitted the affected project from diagnostics. Cache
hits now retain their original expiry. Worker timeouts retain a bounded project
diagnostic after worker exit and fresh access/selection checks; cancelled or revoked
requests still cannot return results. The regressions use an injected cache clock
and the unchanged five-second read limit, without restarting performance studies.
The frontend keeps one request controller and one generation fence; duplicate
unused request-identity fields were removed during the review.

An adjacent browser regression was also reproduced: a failed recheck with a
nonempty diagnostic result replaced earlier verified edges with an empty target
list. Partial/failure results now retain current revision-bound direct facts,
while displaying the latest diagnostic. They do not renew the retained facts'
expiry or survive revision/publication changes. A completed check or changed
scope replaces the previous result. Status-only responses reuse the unchanged
source array, avoiding a needless graph layout.

A single disposable performance smoke failed during fixture setup because its
execution child initialized app settings before registering the endpoint-auth
repository. It collected no latency samples. This was a custom harness failure,
not an observed production failure. The prototype and failed evidence are retained
under the Git-ignored `artifacts/reference-recovery-deferred/` and
`artifacts/reference-recovery-smoke.log`; the prototype is excluded from the API
source/build and has no maintained package command. The broader benchmark campaign
was not run. No live production configuration or data was changed.

Endpoint performance, representative concurrent control-work headroom and the
staging smoke below remain open production activation gates. Local development
can opt in for validation; do not activate production inspection or mark this
plan complete until those gates have evidence. Expanding
the benchmark is deferred; preserve these gaps instead of repeating expensive
studies without a focused qualification decision.

## Intended behavior

When a developer opens **Project connections**, display the known map immediately.
After the normal reference-overview request succeeds, start one optional recovery
pass if its Saved latest reference metadata is missing, outdated or incomplete.
Recreate recoverable metadata from the exact saved artifacts, refresh the normal
overview, and merge any verified partial direct references into the advisory map.
Keep Project connections limited to the map, scoped warnings and inspection
status. It does not show **Reference details** or **Check again**. Detailed
project/graph/node diagnostics and explicit rechecking remain in Project relationships.

Project connections follows outgoing Saved latest references from every bundle
member, including recursive dependencies, and excludes incoming-only consumers.
Warnings count unverified members and reachable external dependencies (including
unavailable targets). Classification uses the displayed graph after recovery
overlays. The automatic request is needed only when those dependencies have
missing or incomplete metadata; an unrelated incomplete consumer does not trigger
it. Returned incoming-only facts cannot expand the map. The existing bounded
server inspection scope, strict coverage rules and diagnostic data are unchanged.
ID-only recovery results preserve known name/path hints for missing targets while
preferring current catalog metadata for existing projects. Preserved hints never
make an unavailable project openable or promote reference coverage.

The 1 December 2026 dependency-scope correction replaces the earlier full-neighborhood
selection and incoming-source warning. Its browser regression covers unrelated
incomplete consumers, recovered direct facts, metadata refresh failure, cached
facts, automatic inspection and cancellation. It also verifies that the removed
controls stay absent. The shared diagnostics component retains both controls by
default for Project relationships.

Apply the same lifetime rules to the **Project relationships** modal. Its
**References** view concerns the selected project's Saved latest revision. Its
**Contributes to** view concerns the active endpoint/web-app revisions and live
dependency selections used by the existing publication overview. Reading today's
draft is not a substitute for inspecting a different published revision.

There is one automatic pass per scope/view in a modal session. Switching back to
an already visited view, a tree refresh, completion of recovery, and the recovery's
own catalog notification must not start another automatic pass. In Project
relationships, **Check again** is an explicit, separately bounded action.
Project connections has no manual artifact-recheck action. No startup scan, periodic repair loop,
durable job queue or background work after its owning viewer leaves is introduced.

## Findings that govern the design

- `managed/saved-project-reference-overview.ts` reads revision-bound JSONB
  summaries. It caps discovery at 1,000 sources and 12 MiB of metadata and does
  not read project bodies. Uncovered summaries currently contribute no targets.
- `project-reference-summary.ts` extracts graph callers and project targets
  independently. A failed traversal becomes `null`, without erasing the other
  component. `state: complete` alone does not prove component coverage.
- `listProjectBundleCalls` rejects unresolved library links. Graph-call inspection
  deliberately skips these links. Do not change that existing graph-deletion
  policy merely to make the new diagnostics stricter.
- The graph can warn because a project outside the displayed component has an
  unknown incoming connection. A scan limited to currently visible cards cannot
  establish complete incoming coverage.
- The read-only local investigation found summaries for all 126 projects. The
  two incomplete projects under `Stepan's test/GameEngine` contained one and four
  missing library definitions. Re-parsing those artifacts cannot reconstruct
  deleted definitions. This is historical diagnostic evidence, not a new live audit.
- `managed/reference-backfill.ts` already owns safe metadata repair: exact
  revision/workflow/blob identity, previous JSONB value, active-pointer checks,
  no uncertain-write replay, and catalog-only notification. It is an operator
  scan, not a function to run wholesale from a modal.
- Publication inspection already has a worker lifecycle, but its parser and
  admission are reserved for publication preparation. Recovery must not consume
  publication or workflow execution slots.
- `withManagedPostgresPoolMax` replaces a caller's requested pool maximum with
  the installation-wide ordinary pool setting. Requesting `max: 1` through that
  registry would not establish the proposed recovery connection limit.
- The `combined` runtime serves published traffic in the same process as the
  control plane. A worker there shares process memory and native thread-pool
  resources. The supported Compose generator already separates `control` and
  `execution`; the API profile alone is not evidence of spare shared resources.
- Before this change, `S3ManagedWorkflowBlobStore.getBytes` accepted a concrete
  `maxBytes` option, but its interface omitted it and a descriptor's stored size
  took precedence over that option. The automatic reader now uses a tested
  effective minimum of descriptor, caller and existing storage limits.

## Scope and compatibility

Keep this an advisory recovery feature. It does not edit projects, repair library
definitions, recreate deleted projects, publish, restore, or change runtime
dependency selection. It does not revive SQLite/filesystem serving or the deferred
continuous Saved latest enforcement work.

Keep the strict summary version and shape unchanged. Successfully reconstructed
summaries can replace missing/outdated/damaged index metadata using the existing
compare-and-swap protections and component-specific coverage rules. Partial
advisory results and diagnostic details live
in a bounded advisory cache and response, not in the strict publication/deletion
index. No schema migration or new persistent job/diagnostic table is needed.

This separation avoids changing every index consumer, adding diagnostic payloads
to revision records, or adding extra extraction to normal saves. A normal save
continues to attach its existing canonical summary atomically to the new revision.

Every diagram arrow remains a declared **direct** reference. `A → B → C` does not
add `A → C`. A genuine direct `A → C` remains even if another path also exists.
Partial knowledge never establishes complete coverage, a green contribution
status, publication eligibility, or a safe negative deletion check.

## Eligibility and production isolation

Automatic artifact inspection is supported only by the separate `control`
service. `execution`/`evaluation` expose no recovery route; `combined` advertises
automatic inspection unavailable and performs no artifact reads or parser work,
including for **Check again**. Its existing metadata reads and diagnostics remain
available. Do not add an opt-in that silently bypasses this restriction.

Before enabling recovery, verify that the deployment routes published endpoint
and app actions to execution services and that the control service has qualified
memory/CPU headroom. Cover control-side scheduled/evaluation work in the resource
study too; `control` does not mean otherwise idle. Shared PostgreSQL, object-store
and host contention still require qualification. Nothing in this plan guarantees
zero production impact merely because another thread or connection is used.

One request owns one pass, its worker and its database connection. Concurrent
requests get a bounded busy response; they do not share work, join a queue or
inherit the original caller's permissions. Reuse revision-result caches to avoid
repeated inspection rather than implementing multi-subscriber job ownership.

## Resource contract

Put the limits in one recovery-specific constants owner. They are initial hard
ceilings for implementation/qualification, not a reason to increase release
resources or relax existing storage, request, deployment or observation limits.

| Resource                 | Initial limit and exhaustion behavior                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP input               | 4 KiB admitted JSON body with a strict scope schema; no caller-provided object keys or revision inventories.                                                                                                                                                                                                                                                                                                          |
| Admission                | One request-owned pass per eligible control API process, no waiting queue or shared subscribers. Other requests return busy before candidate discovery or downloads.                                                                                                                                                                                                                                                  |
| Start rate               | At most one recovery pass per 60 seconds per control process, including manual and server-cache-only passes. With N eligible control replicas, the ceiling is N per minute; the installation lock serializes active work. Check/charge admission before opening a connection. The frontend can reuse accepted current cached details without another POST. Busy/cooldown responses never schedule an automatic retry. |
| Installation concurrency | A dedicated, nonblocking PostgreSQL advisory lock admits one recovery pass across control replicas. A peer holding the lock produces busy/deferred, not a lock wait or retry loop. Register an unused lock namespace; never reuse recording-storage transition locks.                                                                                                                                                 |
| Database                 | One short-lived owned `pg.Client` per pass, created from `getManagedDbConnectionConfig` with authoritative TLS. No shared pool or pool registry. Connection at most 500 ms, SQL statements at most 500 ms, driver watchdog at most 750 ms and row-lock waits at most 100 ms, clipped to the remaining deadline. Close the client after the pass.                                                                      |
| Processing lifetime      | 20-second admission/work deadline including connection, lookup, worker startup, downloads, inspection and writes. Stop new work and return bounded partial/deferred results at expiry. The client watchdog is 25 seconds, not proof that cleanup has completed. Local admission stays occupied until worker exit and owned connection/I/O settlement are confirmed.                                                   |
| Source work              | At most 20 distinct immutable revisions, serially, per pass. Deduplicate revisions shared by several publication roles.                                                                                                                                                                                                                                                                                               |
| Artifact bytes           | At most 8 MiB stored and 8 MiB decoded per artifact; at most 32 MiB aggregate stored and 32 MiB aggregate decoded per pass. Check descriptors before downloading and enforce streamed limits for legacy keys.                                                                                                                                                                                                         |
| Network/CPU              | Worker startup at most five seconds, each read at most five seconds, each CPU inspection at most two seconds; all share the pass deadline. A recovery-only S3 client uses one attempt per GET. The parent terminates a blocked parser; an in-worker timer is insufficient.                                                                                                                                            |
| Parser                   | One lazy thread with 256 MiB old-generation and 16 MiB young-generation limits, destroyed after the pass. Before downloading, a startup handshake must confirm a heap limit no greater than 320 MiB. Incompatible parent heap overrides disable inspection. Measure total control RSS/native memory; these flags are not a process memory ceiling.                                                                    |
| Metadata                 | Reuse each view's existing discovery limits: Saved latest uses 1,000 sources; live publication discovery retains its existing app/revision/edge bounds. A pass permits at most four discovery rounds, 2 MiB aggregate candidate/previous-summary text, 512 KiB per new canonical summary and 2 MiB aggregate canonical writes. Limits defer work, never establish completeness.                                       |
| Advisory output          | At most 2,000 known direct targets per revision and 5,000 per pass, 64 issues per revision and 200 per pass, within a 512 KiB total response. Explicit truncation keeps coverage incomplete.                                                                                                                                                                                                                          |
| Cache                    | At most 256 revision analyses and 4 MiB, keyed by storage identity, project/revision/exact blob identity and analysis version. Ten-minute expiry; transient failures have a five-minute automatic retry cooldown. Resolve mutable selection, names, paths, bundle membership, current summary and authorization again before use.                                                                                     |

The cache suppresses repeated parsing while the same modal is used or reopened.
It is not a durable promise to remember every failure forever. Eviction or a
server restart may allow a later modal opening to make one new bounded attempt.
There is no automatic retry on a timer, busy response, timeout or failed parse.
New saved content or a new analysis version has a distinct identity.
Reading cached results does not renew their expiry; otherwise repeated checks
could prevent recovery from a temporary storage failure indefinitely.
Use a monotonic clock for elapsed work budgets and process-local expiry; wall-clock
adjustments must not extend an admitted pass.

Reserve bytes before starting each GET/inspection. Descriptor sizes permit exact
reservation; unknown legacy sizes reserve the full remaining per-artifact allowance.
Count attempted work and failed/cancelled reads, not only successful outputs. Refund
unused reservation only after actual sizes are known; an interrupted inspection
keeps its conservative charge. No SDK retry can multiply the advertised budget.

Worker memory limits need a runtime check, not just constructor options. A small
no-allocation probe on pinned Node 24.22.3 observed a 280 MiB heap limit with the
proposed old/young settings, but 1,048 MiB when the parent used a 1,024 MiB old-space
override. Clearing worker `execArgv`/`NODE_OPTIONS` did not remove the parent
override in the companion probe. Fail closed before reading an artifact if the
actual image cannot honor the limit; do not change the API's global Node flags.
See [Node worker resource limits](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html#new-workerfilename-options)
and [libuv's shared thread pool](https://docs.libuv.org/en/v1.x/threadpool.html).

## Delivery order

### 1. Establish behavior checks before moving or extending code

Extend the owning tests first:

- `src/tests/project-reference-summary.test.ts`: healthy and faulty nodes together,
  a faulty node before the healthy one, two independent traversal failures,
  disabled calls, declared references, library-resolved calls, invalid selectors,
  unsupported PostgreSQL text and size exhaustion. Pin the existing strict output.
- `src/tests/managed-reference-index.integration.ts`: retain zero artifact reads
  during ordinary indexed lookup/overview, exact JSONB compare-and-swap behavior,
  future-version protection and catalog-only invalidation.
- Web tests: pin complete, partial and unavailable states, exact direct-arrow sets,
  selected-view retention, and rejection of mismatched saved revisions.

Use synthetic equivalents of the local missing-library cases. Do not copy user
project bodies, credentials or private investigation artifacts into fixtures.

### 2. Add one pure, tolerant artifact inspection operation

Proposed owners:

- `packages/studio-server-api/src/routes/workflows/reference-inspection.ts`
- `packages/studio-server-api/src/routes/workflows/reference-inspector.ts`
- `packages/studio-server-api/src/routes/workflows/reference-inspector-worker.ts`

Deserialize once in the worker. Validate the embedded project ID against the
server-selected workflow before accepting any facts. Produce:

1. The existing canonical strict summary, using `summarizeProjectReferences`.
2. Bounded known direct targets for advisory display.
3. Structured issue codes and graph/node locations, with explicit coverage and
   truncation flags.

Reuse canonical targets when the requested component is complete. Run tolerant
per-node discovery only for a failed requested component; a missing index entry
on an otherwise healthy artifact must not trigger a redundant full node walk.
For tolerant discovery, inspect authored nodes independently using the existing
Core call helpers and `inspectNodePrefabInstance`. A shallow single-node graph
view can reuse their exact target/version/prefab rules while catching a failure
at that node. Collect `Project.references` once outside that walk. Do not clone
all project graphs for every node, guess node types from titles, parse error
messages, or invent a second Subgraph selector implementation.

Only bundle-call targets and declared `Project.references` feed the project-target
list, as today. Do not union arbitrary graph-call results into that list: an alias
without a valid declared-project binding must not invent a new project edge.
Preserve disabled-node behavior. An inspector-only library warning on an unused
or disabled definition does not by itself make project-target coverage incomplete.
Diagnose extraction and catalog identity problems; do not download healthy target
projects merely to validate every target graph or claim full runtime validation.

Reuse the publication worker's established source/compiled entrypoint and
settlement patterns, with a separate worker/admission owner. Do not share its
queue or introduce an inline parsing fallback. Source-mode and compiled-image
tests must both use a real worker.
Give every request/worker message a pass ID and revision identity. Reject unknown,
late or mismatched replies, errors and exits from a retired worker. Read the actual
heap limit in a ready handshake before sending storage credentials or artifacts.

The worker owns object-store GET, integrity checks, decompression, UTF-8 decoding,
YAML parsing and traversal. Pass only server-selected artifact identities and
narrow storage configuration over private worker messaging. Never send credentials
in command arguments, logs or responses. Do not initialize/create buckets. The
parent receives bounded metadata, never a complete decoded project.
Canonical summary serialization and output sizing also happen in the worker.
Release active per-source payloads after their bounded write. A backend-owned,
4 MiB cache can retain the bounded canonical summary as well as advisory facts;
this lets a later independently admitted pass repair an index gap without another
artifact read. It still rechecks the exact current row/old JSONB and never retries
an uncertain write within the pass. Count cache keys as well as values. A backend
replacement creates a new cache, preserving the storage-identity boundary.
Do not structured-clone a project or its full library back to the request thread.

Fix the bounded byte-reader seam in `managed/blob-store.ts` and its interface:
honor the caller's limit even for descriptor keys, preserve hash/encoding checks,
and preserve existing defaults when no optional limit is supplied. Add transport
tests for oversized descriptors, misleading/missing content lengths, compression
expansion, abort and supported encodings. Never accept a partial object as valid.
Use a recovery-only one-attempt S3 client and fresh abortable stream per artifact;
normal storage client retry policies stay unchanged. Do not fall back to another
encoding, key or unverified legacy read after an integrity failure. Legacy keys
retain their existing weaker provenance; report only the verification available.

### 3. Add a scoped recovery service and guarded index repair

Proposed owner:
`packages/studio-server-api/src/routes/workflows/managed/reference-recovery.ts`.
Expose it through the existing managed backend/facade lifecycle in
`managed/backend.ts`, `data-backend.ts` and `storage-backend.ts`.
Derive its database/storage identity from the verified serving context. Do not
add a separate environment/bootstrap path that bypasses installation identity,
schema readiness, restore or storage-transition safeguards.

The server accepts a small scope, not arbitrary blob keys or SQL/revision lists:

- **Bundle connections:** current bundle identity. Prioritize uncovered sources
  already connected to the bundle, then uncovered Saved latest sources elsewhere
  that could contain unknown incoming edges. A work limit is not proof that the
  rest of the catalog is unrelated.
- **Project References:** current project identity and its current saved revision.
- **Project Contributes to:** selected project identity, using the existing active
  publication inventory and dependency-selection rules to identify unverified
  source revisions. Include independently published web-app roots. Do not inspect
  historical inactive revisions or substitute current drafts for published roots.

Recovery candidates include current-format explicit failures and `null` target
components, not only absent/old summaries. The operator backfill deliberately
skips classified failures; copying that candidate predicate would leave the actual
missing-library cases undiagnosed. Keep its safe update primitive, not its scan
selection. Future-version summaries remain unsupported and are reported without
reading or overwriting them.

Repaired publication roots can reveal previously hidden live dependencies. Reuse
the existing metadata traversal to discover that next frontier, without inventing
a second selector walker. Re-enumerate only after useful canonical repair and at
most four times per pass. Charge all rounds to the same time, byte and 20-revision
budgets; do not retry a source twice in one pass. If deeper sources remain, return
an explicit remaining/incomplete result rather than silently claiming success or
chaining another automatic request.

Captured release manifests remain authoritative. A missing/corrupt manifest is
not a missing reference summary and cannot be repaired by scanning a live draft.
Report that distinct limitation without changing or reconstructing the release.
A deleted live dependency also does not prove that its retained captured artifact
is missing or that the published endpoint is broken.

Resolve source identities, current pointers and blob keys on the server. Reuse
bounded metadata queries; select only needed fields and previous summary text.
Missing target projects need metadata diagnostics, not a scan of healthy sources.
An overview transport/auth failure must not trigger artifact scanning.
Enforce the recovery byte budget in SQL before transferring candidate/old-summary
JSON to Node. Discovery should return only uncovered source identities/reasons and
bounded previous-summary text, not every reachable project's complete summary.
Omitted metadata is a work-limit result; do not raise normal catalog limits.

For each admitted source:

1. Check eligibility/admission and remaining budgets, then validate revision-cache
   facts against current server metadata before acquiring artifact work.
2. Capture exact workflow/revision/blob identity, source role, and previous JSONB
   as PostgreSQL text. Preserve SQL NULL versus JSON null and numeric precision.
3. Inspect that immutable artifact in the dedicated worker.
4. If the canonical result covers the requested component and is within budget,
   attempt one atomic metadata update with exact row/blob identity and previous
   JSONB value. Retain the existing backfill predicate that this immutable
   revision remains active in at least one supported role. Summary facts belong
   to the revision, not to the modal. This is sufficient to preserve an active
   published revision's correct metadata even if its old draft role changed.
5. Skip future extractor versions, already repaired rows, inactive/deleted
   revisions and changed row/blob/summary identities. Revalidate scope selection
   separately as described below. Never overwrite a concurrent repair or replay
   a write whose acknowledgement is uncertain.
6. Preserve independent component coverage. Valid project targets can repair that
   component even when graph-call details are unavailable. A valid graph-call
   array does not establish complete project targets. Do not replace a previously
   valid current-format component with a failure marker, synthesize missing
   strict arrays from partial facts, or assert an empty complete dependency list.
   If no safe canonical repair is possible, retain the index and return only the
   bounded advisory facts/diagnostics.

Distinguish a safe immutable index update from the selected view's freshness.
Before returning results, re-resolve the requested draft/publication bindings and
catalog identity. A repaired revision still active elsewhere must not be reported
as the new Saved latest or replacement app publication. Return changed-during-check
for stale scope bindings; the UI refreshes its normal overview instead of applying
those old role-specific facts. Cache intrinsic artifact analysis, not the role,
catalog path/name or last request's permission result.

Extract the narrow compare-and-swap/notification primitive from
`reference-backfill.ts` where useful; preserve the operator command's behavior
and limits. Do not invoke the whole operator backfill or its startup/migration
flow from an HTTP handler.

Hold the installation advisory lock on the dedicated owned connection without a
long-lived transaction during object reads. Short writes use the same owned
connection. Losing that connection cancels the worker and forfeits the ability
to commit; do not reacquire transparently. Recheck authorization before each
artifact and write. Keep admission held through cancellation settlement.
The supported connection must preserve PostgreSQL session identity; transaction
poolers are not certified by this feature. Close the session only after the worker
and its I/O settle. On connection loss, another replica may acquire the released
lock before local worker termination finishes: cancel immediately and fence all
further writes on the old client. Do not promise instantaneous global CPU exclusivity
across a network failure or hold/reacquire a second connection to simulate it.

After actual index repairs, emit at most one existing **catalog-changed** event.
Do not bump workflow execution generations, evict immutable execution caches,
invalidate published pointers, or change endpoint/app policies. A notification
failure does not undo committed metadata; the initiating UI explicitly refreshes
the cheap overview.

Dispose the worker, S3 client, authorization watcher, advisory lock and owned
connection through normal backend shutdown. Stop admitting work during draining,
restore/cutover pause or revoked access. No recovery owner is created by an
execution-only process, liveness check or ordinary overview request.

### 4. Define the HTTP and diagnostic contracts

Extend `packages/studio-server-shared/workflow-types.ts` with advisory types and an
optional capability marker carrying protocol version, availability and a stable
unavailability reason. Add one control-plane endpoint in
`packages/studio-server-api/src/routes/workflows/publication-http.ts`:

`POST /api/workflows/projects/reference-recovery`

It performs one finite asynchronous pass while the existing view remains usable;
there is no create-job/poll/cancel endpoint family or shared subscriber state.
The authenticated request is the sole owner. Its abort or authorization loss
cancels the pass; concurrent callers get busy/cooldown rather than joining it.
Watch authorization for the request lifetime and recheck before each artifact,
write and response. Metadata repairs already committed before cancellation remain
valid; cancellation is not evidence that a write rolled back.

Handle actual disconnects (`req.aborted` and response closure before completion).
Do not abort on a normal request-body `close`/`end`: the JSON body can finish long
before background inspection does. Detach all listeners after normal completion.
If a later source hits a limit, preserve earlier accepted results/cache entries
and return a bounded partial/deferred response while still authorized. A killed
parser ends that pass; do not spawn a replacement to continue automatically.

Use existing operator/UI authentication, trusted-client and origin protections,
JSON size validation, fresh access checks and standard error envelopes. The
route is absent on execution-only profiles and rejects inspection in `combined`
before constructing clients/workers. A missing capability/older API means
recovery unavailable, not permission to download every project in the browser.

Each source result carries its project ID, exact revision, source role, analysis
version, known direct targets, component completeness, diagnostics and truncation.
Include explicit inspected publication/root/source revision bindings when relevant;
draft revision IDs alone cannot validate published diagnostics. Revalidate those
bindings on the server before responding. If the UI cannot match a published
binding to current metadata, label details as belonging to that inspected revision
or discard them and refresh; never describe them as the current publication.
Each issue identifies which coverage component it affects. Missing graph-call
details alone must not turn a complete project-target map into an incomplete map.
Advisory response truncation does not invalidate a separately verified canonical
summary; the fresh normal overview independently determines its coverage.
Include repaired/deferred counts, bounded remaining-work information and stable
busy/limit/read-failure codes. Unknown totals stay unknown.

Issue codes distinguish at least:

- Missing/outdated/damaged summary metadata; unrecognized future format.
- Missing library ID/definition or invalid library definition.
- Invalid project/graph target or selector, and missing target project.
- Unreadable/invalid artifact and embedded project-identity mismatch.
- Source changed during inspection; byte/time/output limit; busy or unavailable.

Attach graph ID/name and node ID/title only when actually known. A project-wide
read failure has no invented node location. Use bounded, JSONB/browser-safe plain
text. Never return raw parser/SDK exceptions, project bodies, prompts, node data,
storage keys, signed URLs or credentials.

The normal overview remains metadata-only. Optional cheap issue reasons/capability
may be added there; detailed lists and partial inspected facts come from the
recovery response. Do not silently raise its existing count/byte/time limits.

### 5. Implement one modal-owned frontend lifetime

Proposed owner:
`packages/studio-server-web/dashboard/useWorkflowReferenceRecovery.ts`.
Integrate with `WorkflowPublicationReferences.tsx`,
`WorkflowBundleConnectionsModal.tsx`, `bundleProjectConnections.ts`,
`WorkflowLibraryPanel.tsx` and `workflowApi.ts`.

- Wait for a successful, current cheap overview. Healthy views make no recovery
  request and start no worker. A transient revision mismatch gets one cheap
  refresh before being treated as a repair candidate.
- A disabled/missing capability shows existing metadata and an explanation, with
  no artifact POST, polling, browser-side download workaround or hidden manual
  bypass. New automatic work respects the server's start-rate and source cooldowns.
- Start the single automatic pass only when entering an eligible scope/view.
  Mark the session attempted before sending, preventing rerenders and own
  notifications from starting duplicate work.
- Retain the accepted map/list and selected relationship tab while checking.
  Show a modest **Checking missing references…** status. Closing, switching
  scope, unmounting or losing authorization cancels the owned request.
  Abort in the close/view-switch handler as well as effect cleanup; a modal exit
  animation must not keep the request authorized until its delayed unmount.
- Apply advisory facts only if project identity, exact saved/publication revision,
  view scope and current request generation still match. Resolve current names,
  paths and bundle membership from the current catalog. Partial facts never
  replace a complete current result.
  Reopening can reuse bounded facts only after matching current bindings and
  metadata. Unrelated tree updates must not erase valid cached facts or create
  another automatic attempt in the same modal session.
- Keep the advisory overlay separate from authoritative publication markers,
  contribution coverage, release validation and deletion checks. Use known
  Saved latest targets in the map/References view with incomplete coverage.
  Refresh Contributes to through its existing publication-overview algorithm;
  do not create an alternate transitive publication calculation in the browser.
- On completion or uncertain acknowledgement, refresh the normal overview once.
  Do not automatically repeat the POST. Limits/busy/errors leave a usable partial
  view. Project relationships offers an explicit **Check again** action, subject
  to server cooldowns; Project connections shows status without that control.
- Returning to a visited view reuses accepted results. A new saved revision
  invalidates old facts/diagnostics; fresh normal metadata may resolve the issue
  without another scan. There is no automatic continuation until everything passes.

### 6. Make remaining problems actionable without cluttering the map

Replace the lone generic warning with a scoped incomplete-coverage summary.
Project connections does not render diagnostic details or the manual recheck
control. Project relationships retains expandable **Reference details** and
**Check again**; these visibility choices do not change the recovered data.

Group problems by source project and saved/publication role. Show current project
name, extension-free path, the affected graph/node names where known, a plain
reason and an **Open project** action. Group repeated causes without dropping
their node locations; paginate/collapse long lists within the response bounds.
If the source is outside the map, explain that its unknown references could
connect it to this bundle. Distinguish malformed content from work deferred by a
limit or unavailable service.

Use the existing `onProjectPersistentOpen` flow. Preserve unsaved-change handling,
tab switching and current access checks. A deleted/unavailable project has no
working Open action. For a problem in a different published revision, label that
revision and explain that Open project opens current Saved latest. Do not restore
or materialize historical content. Direct graph/node navigation is not required
for this change and must not create a new editor-bridge protocol.

## Validation and production endpoint protection

### Required behavioral tests

| Boundary           | Required evidence                                                                                                                                                                                                                                                                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pure extraction    | A bad node cannot erase valid direct references before or after it; versions, declared references, disabled/prefab behavior and strict component outputs remain correct. Healthy canonical targets avoid a second node walk. Current-format explicit failures remain diagnostic candidates; future formats are not inspected/overwritten. No guessed/transitive edges.          |
| Worker/transport   | Real source and compiled workers; ready heap-limit check including inherited parent flags; identity check; all encodings; SDK attempts and failed-read byte accounting; byte/decode/output limits; blocked parser termination; abort during GET; stale/malformed replies; no inline fallback, credentials in output or local worker overlap.                                    |
| Admission          | Only one request owns work; bursts of identical/different scopes and peers get busy; one-minute start cap, cache and transient cooldown; process restart/eviction; cancellation holds admission through settlement.                                                                                                                                                             |
| PostgreSQL         | Real owned clients prove exclusive nonblocking admission, statement/lock bounds, old JSONB comparison, concurrent save/repair/delete, active-revision versus view-selection changes, future versions, rollback, uncertain acknowledgement and connection loss. No shared-pool acquisition or long open transaction during reads.                                                |
| Runtime protection | Ordinary overview/indexed checks still read zero blobs and spawn zero recovery workers. Execution-only routes are absent and combined inspection is disabled. Recovery neither borrows execution/publication slots nor evicts execution caches or changes configured concurrency.                                                                                               |
| UI                 | Known map first; healthy/unsupported no-op; recovery clears only resolved warnings; partial results survive a later source failure; named project/node problems; unknown incoming sources; exact direct arrows; frontier/output limits; busy/read failure; cache rebinding; immediate tab/close cancellation; stale draft/publication rejection; Open project with edited tabs. |

Extend the existing tests instead of duplicating full suites:

- API: `project-reference-summary.test.ts`, `api-profile.test.ts`,
  `managed-reference-query.test.ts`, plus focused recovery/worker tests.
- Real storage: extend `managed-reference-index.integration.ts` and its existing
  PostgreSQL/MinIO fixture. Keep its zero-blob overview and backfill CAS cases.
- Web: `published-items.test.ts`, `bundle-project-connections.test.ts` and small
  hook/state tests only where controlled browser interleavings do not suffice.
- Playwright: extend `bundle-project-connections.spec.ts` and the relationship
  case in `workflow-library-layout.spec.ts` with controlled responses. Preserve
  original timeouts and the existing diagram/keyboard/project-opening assertions.

Use fake time only for coordinator cooldown/deadline tests and controlled
barriers for races. Use real workers, PostgreSQL and HTTP transport at their
owning boundaries. Do not add arbitrary sleeps or substitute a passing rerun for
explaining a failed request-lifetime test.
Include an HTTP barrier test where the full POST body has arrived but inspection
is still held: normal body completion must not cancel the worker, while closing
the response/client must. Include a multi-level live-publication chain whose
initial missing summary hides the next dependency; prove bounded rediscovery
without a second browser POST or a false complete result.

### Performance qualification

The implementation must establish both structural isolation and bounded shared
resource impact. Calling work background is not proof of zero contention.

1. Prove no new recovery imports, artifact reads, queries, awaits, locks or
   admission calls enter GraphProcessor, Subgraph/Code execution, published
   endpoint/web-app loading or workflow execution workers. Retain current warm
   and cold execution read-count assertions and configured capacity.
2. Run the same built workload with recovery inactive and with the largest
   automatic pass active, including a multi-view burst. Cover warm tiny published
   endpoints, a recorded Subgraph run and cold captured-release loading on split
   control/execution services. Separately prove that combined, execution-only and
   evaluation profiles never start inspection. Exercise representative concurrent
   control-side scheduled/evaluation work for headroom, not only an idle editor.
3. Record p50/p95/p99, errors, recording completeness, pool waiters, object reads,
   event-loop delay and peak control/execution RSS. Include admission/dispatch and
   end-to-end request time; GraphProcessor duration alone is insufficient. Use
   existing measurement seams, with no per-run recovery instrumentation. Measure
   actual process RSS/native buffers and compare peak use with the deployment's
   configured control-memory envelope. Insufficient headroom blocks activation;
   neither increase global heap/pool settings nor resize workloads as a shortcut.
4. Predeclare the traffic and detection threshold from an unchanged A/A run.
   Use short interleaved paired runs, including real local PostgreSQL/MinIO, with
   a fixed initial study budget of ten minutes. Keep request mix, arrival pattern,
   concurrency and measurement windows identical. Finish compilers/builds before
   measurement. Use paired time-block comparisons and predeclare adequate sample
   counts before making p99 claims. The target is zero added endpoint work/time:
   any statistically supported positive latency change, or repeatable recovery-
   correlated stall, fails. A passing A/A noise envelope and paired confidence
   bounds must resolve p95/p99 changes to at most 1 ms; a noisier run is inconclusive.
   That is a measurement-resolution ceiling, not permission to add 1 ms. No new
   errors, recording losses or configured-capacity reductions are allowed. Do not
   apply the earlier Code-isolation latency allowance to this feature.
5. If the result regresses, reduce/defer optional recovery work or correct the
   resource sharing. Do not enlarge endpoint pools, shrink observation windows,
   remove recording checks or silently weaken the gate. One bounded repeat can
   investigate noise; unresolved timing stays unqualified instead of starting an
   open-ended cloud benchmark campaign.

Local data does not prove production performance. Before release, run one short
representative staging smoke of active recovery alongside the normal endpoint
acceptance workload and check control memory headroom. No production scan,
configuration change, fixture write or rollout is authorized by this plan.

### Maintained commands and registration

During implementation, use the checkout's pinned Node 24 and maintained commands:

```sh
yarn workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/project-reference-summary.test.ts src/tests/managed-reference-query.test.ts src/tests/api-profile.test.ts
yarn workspace @valerypopoff/rivet-studio-server-api run test:references-managed
yarn workspace @valerypopoff/rivet-studio-server-api run build
yarn workspace @valerypopoff/rivet-studio-server-web run check:project-publication
yarn studio-server:verify:web-pure
yarn check:file-tree
yarn studio-server:verify:test-style
PLAYWRIGHT_HEADLESS=1 PLAYWRIGHT_SLOW_MO=0 yarn studio-server:ui:observe bundle-project-connections.spec.ts
```

Use the established managed-test service/configuration setup rather than guessing
credentials. Execute the changed relationship browser case explicitly too. Enroll
new API tests in `deploy/studio-server/scripts/api-test-files.mjs` as required by
its discovery/selection rules; preserve the existing managed integration lane.
Existing editor specs stay in `scripts/ci/editor-test-shards.mjs`. List the actual
CI browser selection and run its shard guards if that manifest changes. Inspect
compiled API images for the new worker entrypoint; a source-only test is insufficient.
Before a later commit/push, read the optional local recurrence checklist and run
only relevant remaining checks against the final diff.

## Completion criteria

- Opening an eligible view makes one bounded automatic attempt; healthy views
  perform no recovery work. There is no request/timer/reopen retry storm.
- Automatic inspection is unavailable on combined/execution/evaluation profiles
  and under incompatible worker heap overrides. Short-lived database ownership,
  start-rate limits and attempted-byte accounting hold under failures too.
- Recoverable index gaps clear through guarded metadata repair and a fresh cheap
  overview. Partial facts remain available with honest, located diagnostics.
- A parent-enforced worker/read timeout identifies the affected project after
  confirmed worker exit, without returning results after cancellation or revocation.
- Missing definitions/projects stay unresolved; nothing is guessed or rewritten.
- Closing/switching/revocation/shutdown cannot publish stale facts, leak resources
  or free admission before work settles.
- Strict publication/deletion behavior, direct-edge semantics, cancellation,
  deployed recording/storage guards and existing execution limits remain intact.
- Behavioral, real-storage, compiled-worker, browser and bounded performance gates
  pass with their evidence recorded. Remaining gaps are named, not marked complete.
- Update `workflow-publication.md`, `bundle-project-connections-layout.md` and the
  backfill runbook to distinguish automatic advisory recovery from explicit
  large operator backfill. Mark this plan implemented only after those gates pass.
