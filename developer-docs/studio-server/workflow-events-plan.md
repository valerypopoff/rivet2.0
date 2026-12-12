# Workflow events: implementation and qualification plan

Status: **implemented; latest query/save fixes verified locally**, 11 December 2026.
Initial source baseline: `6c9581f34` on `develop`.
The initial scope was reassessed against the execution, transport, pool and query
owners on 1 December. The confirmed scope and nonfatal write policy below supersede earlier
proposed defaults. Later approved additions are included: saved queries,
configurable columns, CSV download, and UI-managed recording/retention settings.

The [current query/save follow-up](#current-query-and-saved-field-follow-up)
records the December 11 fixes and their focused checks. Its date-filter contract
supersedes older retention-gated read behavior in this plan. Earlier qualification
receipts remain historical evidence, not a fresh deployment claim.

The user selected PostgreSQL JSONB and a native explorer using React Query
Builder. This plan adds a Server-only **Record event** node and a **Workflow
events** window. Developers supply an event name and an arbitrary JSON object;
they do not create tables, columns, primary keys or indexes for individual event
shapes. The server owns storage, provenance, query generation and retention.

Implementation and deployment are separate steps. Nothing here authorizes a
production change. The local performance results and their limits are recorded
at the end; they are not production qualification.

## 1. Decisions and scope

### Agreed direction

- Reuse managed PostgreSQL. Add no analytics database, message broker, sidecar or
  external analytics application.
- Use `react-querybuilder` for native filter editing. PostgreSQL executes the
  actual queries; Rivet does not implement its own database or expression engine.
- Support any project executed by Server, including unsaved editor revisions and
  projects called through Subgraph nodes. No save-first requirement for logging.
  Repeated node invocations append independent events, even with identical data.
- Provide raw event browsing, exact counts, distinct counts and grouped summaries
  from the same filter definition. No SQL knowledge is required.
- Protect existing execution, cancellation, recording, publication and deployment
  contracts. Workflows without this node do not start event writes or analytics.

### Confirmed product decisions, 1 December 2026

1. **Execution scope:** server-executed runs only, including ordinary Server
   editor Node runs. Browser execution inside the Server editor shows a clear
   unsupported-executor error and makes no storage request. A Server web page
   alone does not give a browser processor a server-owned execution capability.
2. **Write failure:** continue the workflow with a visible logging failure.
   Return `recorded: false` and structured error information when persistence
   cannot be confirmed. Never report the event as saved. Preserve normal graph
   cancellation; continuing after a logging failure does not override Stop.

Implement this single failure policy rather than adding configuration modes.
A caller can branch on `recorded` if it wants different graph behavior. A caller
intentionally re-executing a workflow creates new events; delivery deduplication
does not turn business-level reruns into exactly-once execution.

### Included in v1

- One JSON object per invocation; an event name may come from configuration or
  an input port, following existing node conventions.
- Scalars and nested objects; arrays are retained and displayed, but array
  expansion and array-element aggregations are outside the initial query UI.
- Automatic capture of execution identity and human-readable name snapshots.
- Filters with AND/OR groups, typed comparison and explicit missing/null tests.
- Matching events, event count, distinct scalar counts, and grouped event/distinct
  counts. Grouping by a field also supplies its list of distinct values. These
  cover the requested questions without a general-purpose reporting engine.
- Retained modal state during the current dashboard session, cancellation,
  pagination and bounded automatic field discovery.
- Saved queries, configurable table columns and bounded CSV downloads.
- UI-managed recording and retention settings, bounded write/query admission,
  and diagnostic counters.

### Deliberately outside v1

Natural-language query generation, arbitrary SQL, joins, cross-event funnels or
cohorts, user-authored formulas, materialized dashboards, sharing/scheduling
reports, editable events, event mutation/deletion nodes, Browser
executor writes, automatic collection of every node's inputs/outputs, and an
in-memory delivery mode.
These are not prerequisites for the requested feature.
Numeric aggregates, calculated columns and time-bucket charts are later
extensions to the same query contract, not initial acceptance requirements.

## 2. Current code boundaries that implementation must respect

| Concern                                | Existing owner and required integration                                                                                                                                                                                                                                                      |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node definition and serialization      | `packages/core/src/model/nodes/`, `model/Nodes.ts`, Core exports and generated node specifications. Register the type everywhere so a saved project remains readable outside Server; execution requires an explicit host capability.                                                         |
| Host capability and execution identity | `packages/core/src/model/ProcessContext.ts`, `ProcessContextBuilder.ts`, `GraphProcessor.ts`, `api/createProcessor.ts`. Carry the optional sink through normal and nested processors; bind the current node invocation, not a mutable global current run.                                    |
| Node API                               | `packages/node/src/api.ts` forwards Core options. Preserve default Node/Desktop behavior without a sink.                                                                                                                                                                                     |
| API-owned execution                    | `packages/studio-server-api/src/routes/workflows/hosted-runtime-policy.ts` and `src/hosted-execution/{protocol,child-services,run-services,process-worker}.ts`. This covers endpoints, server-side web-app actions, schedules and hosted evaluations.                                        |
| Ordinary Server editor Node execution  | **Separate path:** `packages/studio-server-executor/src/executor.mts`, `internalApiUrls.mts` and `clientAuthorization.mts`, using `packages/app-executor/bin/executorHost.mts`. It currently supplies services through authenticated HTTP. Updating only `RunServices` would miss this path. |
| Storage, migration and cleanup         | Managed storage config and `src/routes/workflows/managed/{db,context,schema-migrations,maintenance}.ts`; lifecycle ownership in `src/server.ts`.                                                                                                                                             |
| Pool ownership                         | `src/managed-postgres-pool.ts`. Its current helper overrides `config.max` with the global pool maximum. Setting `max: 2` on a config alone does not establish a two-connection feature pool.                                                                                                 |
| Authenticated explorer HTTP            | `src/app.ts`, `mountControlPlaneRoutes`, after the existing `/api` operator-auth boundary and before feature-specific body parsing. Do not mount analytics on execution-only replicas.                                                                                                       |
| Native window and entry point          | `packages/studio-server-web/dashboard/WorkflowLibraryPanel.tsx`, existing modal lifecycle patterns, and `packages/studio-server-web/modal-sizing.css`.                                                                                                                                       |

These were the source boundaries checked before implementation. The final
ownership and implementation corrections are recorded below and in
[Workflow events](workflow-events.md). Do not create another generic services
framework.

## 3. Node, data and delivery contracts

### Record event

Proposed type: `recordWorkflowEvent`; displayed name: **Record event**; category:
**Input/Output**. Inputs: `event-name` and `data` (object). Always return a
`recorded` boolean and a `result` object. The object has stable keys:

```typescript
{
  operationId: string | null;
  eventId: string | null;
  recordedAt: string | null;
  error: { code: string; message: string; outcome: 'rejected' | 'unknown' } | null;
}
```

On success the receipt fields are populated and `error` is null. On failure,
`recorded` is false, receipt fields remain null unless confirmed, and `error`
explains the outcome. Both output ports remain ordinary values. **Do not emit
control-flow-excluded outputs for a logging failure**: that can exclude downstream
nodes and violate the user's instruction to continue the workflow. Authors can
deliberately branch on `recorded`. Do not copy the payload into another output.

Example:

```json
{
  "eventName": "workflow_step",
  "data": {
    "id": 8256727528952,
    "user_id": 89237523,
    "workflow_type": "normal"
  }
}
```

- The payload's `id` and `user_id` are ordinary properties, never primary keys.
- One invocation stores one event. Loops, splits and calls from different graphs
  remain separate invocations. There is no arbitrary total event-count cap on a
  run; per-operation and server-capacity limits still apply.
- A recorded event remains if the workflow later fails or is cancelled. These
  are observations at the time the node ran, not a transaction rolled back with
  the whole workflow. Authors log a separate outcome event when they need one.
- The node is a side effect. Verify its behavior when outputs are unconnected,
  under existing graph selection/exclusion rules, without making excluded nodes
  run or changing the scheduler for other nodes.
- Frozen/preloaded results and passive playback do not execute this side effect.
  Preserve their existing result-origin indication; an old `recorded: true`
  receipt is not evidence of a new write. Do not add automatic result caching
  for this node. Cover library/prefab instances without deduplicating distinct
  invocations by their shared source-node ID.
- No data is stored on project save, publication, preview, node configuration,
  or passive recording playback. A deliberate new live run does emit events.
- Host absence, disabled feature and unsupported executor return distinct,
  clear logging errors with `recorded: false`. Never fall back to memory,
  local files, SQLite or console output. A logging failure is not a failed
  workflow; its normal outputs and remaining nodes continue unchanged.
- Validate the node's missing/wrong payload inside its nonfatal boundary rather
  than marking ports in a way that converts those errors into downstream control
  exclusions. Keep ordinary conditional/excluded inputs and graph structural
  errors unchanged; this node must not make an intentionally skipped branch run.
- Preserve the type in export/import, bundle capture, library nodes and history
  operations. Unsupported hosts can inspect/save it without executing it.

### Automatic metadata

Separate the developer's `data` object from server metadata. Capture:

- A server-generated event ID and server ingestion timestamp in UTC.
- The host's root execution/correlation identity, Core root/graph run identity,
  node process identity, split index, and originating node ID.
- Root project identity and actual executing project/graph identity, including
  cross-project Subgraphs; revision/release identity where the host knows it.
- Project/graph/node names and path as historical display snapshots. Names are
  not join keys and a later rename does not rewrite events.
- An execution source such as published endpoint, editor server, web-app action,
  schedule or evaluation. Deployment environment comes from the host, not data.

Do not fabricate a saved revision for an unsaved editor graph. Keep genuinely
unavailable metadata null. Deletion or rename of the current project must not
delete or mislabel historical events. Access decisions use the installation and
authenticated host capability, never a payload field or display name.

### Validation before persistence

Accept portable JSON only: a root object, finite numbers, strings, booleans,
null, nested objects and arrays. Reject cycles, undefined values, functions,
BigInt and unsupported object instances instead of allowing `JSON.stringify`
to silently remove or transform them. Reject unsafe integer numbers; identifiers
outside JavaScript's safe integer range must be strings. Reject PostgreSQL JSONB
incompatibilities such as NUL characters and unpaired Unicode surrogates with an
actionable error, checking property names as well as string values.

Bound depth, all visited values (including array elements), properties, string
lengths and total serialized UTF-8 bytes before creating large copies or IPC
frames. Reject an overlong string/array before walking or encoding all of it.
Use a shared pure validator at the node and server boundary, with server
validation authoritative. Do not echo payloads in
validation errors or operational logs. Arbitrary property names, including dots
and quotes, remain data; use segment arrays to address nested paths.

After producer admission, validate and encode the payload once into a bounded
JSON string. Pass that same string through IPC/HTTP and as the JSONB parameter;
the server rechecks size and parsed JSON shape without re-stringifying it.
Use JSONB equality for duplicate comparison, not property-order-sensitive text
equality or a new custom canonical-JSON implementation.

### Durable acknowledgement and duplicate delivery

1. Bind a stable operation identity before transport to the trusted run namespace
   and the Core graph-run/process/split identity. Do not use the developer's `id`,
   event name, node ID alone, or mutable tab state as the uniqueness key. Include
   the operation ID in both the stored row and node result for lookup after an
   unknown acknowledgement. Treat structured key parts unambiguously, not as
   delimiter-concatenated strings that can collide.
2. The service writes one row and commits before returning its event ID and
   timestamp. `recorded: true` means PostgreSQL acknowledged commit under the
   deployment's existing durability settings; it is not a new disaster-recovery
   guarantee beyond those settings.
3. A unique operation key prevents duplicate rows for the same originating run
   and node invocation. On conflict, return the original receipt only if event
   name, payload and immutable execution identity match. Reject changed reuse.
   Different invocations with identical JSON still produce different events.
   This comparison excludes server-generated timestamp/event ID and never
   changes the existing row. Do not use a no-op UPDATE that would add write load
   or change row metadata just to retrieve an existing receipt.
4. Before admission, cancellation means no write. After admission, cancellation
   cannot establish whether a commit happened: retain accepted work through
   settlement, and do not replay the graph or manufacture a new operation ID.
5. A lost acknowledgement is an **unknown outcome**, not a confirmed failure to
   store. Preserve the operation identity in diagnostic failure evidence so the
   result can be correlated. Do not add an unbounded background retry queue.
6. Retain existing worker fences and shutdown deadlines. Reject new appends
   during drain; settle accepted writes before releasing their owner. A failed
   physical shutdown must not be reported as a reusable worker slot.

Deduplication is a delivery guarantee within retained history, not an unlimited
archive of old request IDs. Closed execution capabilities reject late appends;
there is no public endpoint for replaying old historical operations.
The first version makes one bounded delivery attempt; it does not automatically
retry writes, replay failed workflows or add receipt polling. Duplicate protection
handles repeated delivery safely without requiring an outbox, retry worker or
per-run database lease.

### Non-fatal failure reporting

Payload validation failures, unavailable service, admission rejection and storage
errors return `recorded: false` with a stable, bounded diagnostic. An ambiguous
commit/acknowledgement returns `outcome: unknown`; it must not be labelled
definitely lost. The node never throws one of these errors into the rest of the
graph. User-requested cancellation and process termination still follow the
existing abort/fencing path; do not catch an abort and keep executing the graph.
Classify `rejected` only when no write was admitted or PostgreSQL positively
confirmed statement/transaction rollback. A lost connection, invalid success
body or timeout after dispatch is unknown unless non-commit is proven. An
adapter's transport error is not sufficient proof that no event was stored.

Show a nonfatal warning alongside this node's outputs in the editor and recording
inspector. Derive it from the typed result; absence of that result in an older
recording is not a failed write and must not create a warning. Existing root
success/failure classification does not change.
Operational diagnostics count rejected/unknown writes with low-cardinality reason
labels and rate-limited messages; never put user IDs or payload values in metrics
labels. Use existing metrics/log collection. Do not add fleet-wide health polling
or treat a control process's local counters as complete evidence about execution
replicas. The explorer explains that it counts stored events; it does not claim
complete delivery or show a misleading global "no failures" indicator.

All analytics count **stored events**. Exact query results cannot prove every
attempted business event was recorded when logging is allowed to fail without
stopping a workflow. Document that limitation clearly. Do not store a failed-write
notification in the same unavailable event store or make warning delivery another
reason to fail an endpoint.

## 4. Storage, retention and resource limits

Create a domain-specific `src/workflow-events/` owner with small modules for
configuration, store, service/runtime, query compilation and routes. Put the
additive schema in `src/routes/workflows/managed/workflow-events-schema.ts` and
register the next available ordered migration. The baseline is schema 23;
recheck the head instead of assuming migration 24 is still free.

The initial `workflow_events` table contains:

| Column group                            | Purpose                                                                                            |
| --------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `event_id`, `recorded_at`, `event_name` | Stable receipt, time selection and event category.                                                 |
| Operation identity                      | Host-bound root/correlation, graph-run and node-process identity for duplicate delivery detection. |
| Execution metadata                      | Project/revision/graph/node IDs, source and bounded display snapshots.                             |
| `payload JSONB`                         | Developer fields; constrained to a JSON object.                                                    |

Use no cascading foreign key to current projects, recordings or revisions.
Start with receipt/operation uniqueness and B-tree indexes for time, event name
plus time, and project plus time. Inspect real plans for the qualification
fixtures before deciding whether a payload GIN index pays for its write/storage
cost. Do not create indexes or tables automatically for arbitrary user fields.
Exact aggregations remain server-side; a UI row limit is never applied before
counting matching events.

Proposed conservative starting limits, to be measured rather than advertised as
qualified capacity:

| Resource           | Initial policy                                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Event payload      | 64 KiB UTF-8, depth 8, at most 256 object properties and 4,096 visited values including array elements.                                                                                 |
| Event name         | 1–128 characters, bounded UTF-8 encoding; no NUL.                                                                                                                                       |
| Producer admission | Per root: 2 in-flight appends and at most 8 waiting invocation references, admitted before encoding. No payload copies for waiting calls; further calls return a nonfatal busy outcome. |
| Writer admission   | At most 4 active DB writes and 64 waiting operations per API process, with an 8 MiB combined admitted-payload budget. Expire a waiting operation at its original deadline.              |
| Writer deadline    | 3 seconds end-to-end including admission; a shorter statement timeout leaves time for cleanup. Use existing tighter caller/shutdown bounds where applicable.                            |
| Explorer admission | 1 active database read per control process, shared by queries and discovery; reject excess requests promptly with a retryable response rather than accumulating work.                   |
| Query deadline     | 5-second DB statement limit and a slightly longer bounded transport/cleanup deadline. Cancellation must reach PostgreSQL or retire the client safely.                                   |
| Filter shape       | 32 predicates, 4 nesting levels, 100 values per IN list; bounded total request bytes.                                                                                                   |
| Request envelopes  | 64 KiB query description; 256 KiB internal append envelope including JSON-string escaping. Validate the decoded document against its separate 64 KiB limit.                             |
| Result size        | 50 default / 100 maximum event rows, 500 grouped rows, 4 MiB encoded response; report continuation or truncation explicitly. Never truncate a stored payload to make a page fit.        |
| Query range        | Required, defaults to the last 24 hours, limited to configured retention.                                                                                                               |
| Retention          | Proposed default 30 days; deployment-configurable finite duration. No silent unlimited history.                                                                                         |

Limits apply across requests and account for multiplication by replicas,
including temporary overlap during a rollout. Preserve the existing deployment
connection budget. Use separate, explicitly bounded
writer and read pools, distinguishing their identities so registry reuse cannot
merge them accidentally. Add a small explicit per-lease limit option to the
existing pool owner if needed; preserve its current default for every other
caller and test both. A feature limit may lower, not raise, the operator's global
per-pool ceiling. Do not merely set the ignored `PoolConfig.max` field.

Producer admission must precede JSON encoding and IPC/HTTP dispatch. The existing
worker allows 1,024 generic pending service calls and large frames; that is not a
suitable event-write budget. Use one small feature-specific limiter owned by the
root sink, shared by its nested graphs and released on settlement. It retains
only a bounded number of invocation references, not a second encoded-payload
queue. Apply the same helper to the editor executor. No extra reservation RPC or
new transport-credit protocol is needed. Waiting deadlines include time already
spent at the producer; do not reset them on entering the parent queue.

The parent additionally accounts for accepted payload bytes, parsed HTTP
envelopes and duplicate-receipt work. Aborted queued operations release their
references; admitted SQL remains owned until confirmed settlement. Result-page
construction also has a bounded candidate-row/byte budget; a 4 MiB response cap
alone is not a bound on rows already fetched into Node memory. Seek from the last
returned row when a byte cap ends a page, so the next page loses no events.

No activity is triggered by a workflow that never calls this sink. Initialize
database resources lazily where lifecycle ownership allows, without polling to
discover whether a node exists. Event-store unavailability produces nonfatal
logging outcomes and feature diagnostics; it must not introduce a new global
readiness failure that takes otherwise healthy endpoints out of service.
Creating graph options binds a callable sink without connecting, pinging or
migrating the event store. Contain lazy initialization failures inside the append
outcome; otherwise a logging outage could fail a graph before its node even ran.

Register retention with the existing maintenance/lease owner, not an independent
timer on every replica. Delete indexed oldest batches under existing lease
validation and transaction bounds. Include events in backup/restore validation;
disable writer/cleanup activity during restore exactly as for other managed
domains. Track retention lag and table/index growth. Use ordinary PostgreSQL
vacuuming and measured indexes before adding partition-management machinery.
The same keeper advances a fixed cutoff per pass and limits rows, time and work
per turn; it cannot monopolize the shared maintenance loop while catching up.
Deleting a row also ends its duplicate-receipt retention. Do not promise replay
protection after expiry or introduce permanent tombstones just for that case.

Use the saved **Settings → Workflow events → Event recording** switch for
accepting new writes. This supersedes the original environment-gate proposal.
Originally planned: use `RIVET_WORKFLOW_EVENTS_RETENTION_DAYS` for finite retention
(default 30). Superseded by the saved Days retained control documented below.
Other initial resource limits are named domain constants, not a new
settings panel full of knobs. Turning off writes leaves retained history readable
and bounded cleanup operational. Confirmed invalid configuration fails release
preflight; transient event-service errors do not change global endpoint readiness.

## 5. Query contract and native explorer

### API and query compilation

Proposed read endpoints, mounted only on the authenticated control plane:

- `GET /api/workflow-events/capabilities`: availability, retention and UI limits.
- `POST /api/workflow-events/fields`: bounded field discovery for a selected
  event name/time range; returns types, sample coverage and truncation status.
- `POST /api/workflow-events/query`: a versioned, validated query description,
  mode, grouping/aggregations and pagination cursor; never client SQL.

Separate `canRecord` from `canBrowse`: disabled writes must not hide stored
history. Reuse existing bootstrap capability data for the palette; fetch limits
when opening the explorer. Do not poll capabilities on each run or make another
database query on ordinary project-tree refresh.

Core portable payload/sink types and explorer transport types have different
owners: the former belong in Core, the latter in
`packages/studio-server-shared/workflow-events-types.ts`. Shared types contain
no React, PostgreSQL or Server configuration dependencies.

Use React Query Builder for filter editing, adapting its output once to the
small transport contract. The backend validates the complete query again and
compiles a fixed SELECT shape. Values and JSON path segments are parameters;
columns, functions and operators come from server-owned allowlists.

Do not trust UI validation or accept a library's fallback expression for an
unsupported rule. Some query exporters can omit invalid rules or substitute a
true condition. Here, an invalid field/operator/type/group must reject the
request, never broaden it. Prefer a small domain compiler to supporting every
SQL/export feature of the component.
Keep only AND/OR groups and the documented negative operators in v1; hide the
component's general NOT/formula/export features. A syntactically valid manual
JSON path is allowed even when discovery did not see it. Invalid path structure
is an error, but an unknown key is ordinary missing data.

Use a read-only transaction, schema-qualified tables and per-operation timeouts.
Client disconnect must not release the admission slot while its SQL keeps
running. Do not use PostgreSQL cancellation credentials from an untrusted
request. Test the actual cancellation method supported by the pinned `pg`
version and destroy an unsettled client instead of returning it to the pool.

### Comparison and aggregation semantics

- Filter fields are explicit `metadata` fields or `data` path-segment arrays.
  Do not confuse a literal key `a.b` with nested keys `a` / `b`.
- String matching is case-sensitive in v1. Contains/begins/ends treat `%`, `_`
  and backslashes literally; there is no regular-expression language in v1.
- Equality and membership are type-sensitive. Numeric `123` differs from string
  `"123"`; no implicit text-to-number or date conversion.
- Missing, explicit null, empty string, false and zero remain distinct.
  `is missing` and `is null` are separate operators. Negative comparisons such
  as not-equal/not-in exclude missing/null and incompatible types; include them
  explicitly with an OR group when desired. Document this beside the control.
- Numeric comparison operates only on numeric values. Guard casts so a
  differently typed historical value cannot abort the query. Do not implement
  sum/average/percentile machinery or silently coerce numeric strings in v1.
- Event count counts rows. Distinct count counts non-null scalar values of the
  selected field after filtering, with type distinctions preserved. Ten events
  for one user produce event count 10 and distinct-user count 1.
- Grouped summaries aggregate all matching rows before ordering/limiting groups.
  Use a maximum of two scalar grouping fields and one selected count metric.
  Any omitted groups are explicit. Missing/null/type-tagged scalar groups use
  distinct labels; never group a missing value with the literal text "Missing".
  Distinct counts exclude null, missing and non-scalar values and report their
  excluded-row count in the same bounded summary response.
- Dates use server `recorded_at`, with an inclusive start and exclusive end.
  Date-only UI selections convert using the displayed timezone before sending
  exact instants. Data properties are not auto-parsed into timestamps. Reject a
  range outside the advertised retention policy explicitly; do not silently
  shorten it while presenting the count as an answer for the requested range.
- Return integer counts as lossless decimal strings, with typed result metadata.
  Do not round them through JS numbers.
- Counts are exact for the selected query snapshot, not sampled or estimated.
  Timeout/overload returns an error, not a partial total disguised as complete.

### Field discovery and pagination

Discovery reads a bounded recent sample: initially 32 rows, at most 2 MiB of raw
payload, and at most 256 distinct scalar paths. It runs on explicit opening or
filter-scope refresh, not every keystroke or ordinary project-tree request.
Return observed types and `sampled: true`; it is not an exhaustive schema.
Allow manual entry of a path and comparison type, so rare older fields remain
queryable without a full historical scan or a schema-registry service. Event-name
suggestions use the same bounded sample and allow typed names; do not introduce
a hidden unbounded DISTINCT scan or a field/event-name registry on every append.

Raw event pagination uses `recorded_at, event_id` keyset ordering, not large
OFFSET scans. Bind cursors to the normalized query, order and upper time bound;
reject malformed/mismatched cursors. Keep request data bounded even though
there is no fixed maximum number of pages a user can browse.
Preserve PostgreSQL timestamp precision in cursor fields: retrieve a UTC text
value with microseconds rather than round-tripping through JavaScript `Date`.
Keep this conversion local to the event repository; do not change global `pg`
type parsers. Test rows within the same millisecond and byte-limited page ends.

Within one request, return rows/counts that claim to describe the same selection
from one SQL statement or a short repeatable-read transaction. PostgreSQL's
default read-committed isolation does not give multiple statements one snapshot.
Do not run a separate total-count query on every event-list page; counts are an
explicit Summary request.

Each query request has its own read snapshot. Do not claim that a count and later pages
form one long-lived database snapshot: concurrent commits and retention can
change what is available. Show query time/range, retain stable ordering, and
reset pagination when filters change. Never hold a transaction open for the
lifetime of a modal or silently expand its time range.

### Window behavior

Add **Workflow events** to the global library actions near Run statistics.
Use the existing modal surface, backdrop, focus restoration and responsive
sizing; no new navigation shell or embedded third-party application.

The window has event-name/project/source/time filters, the visual condition
builder, a deliberate **Run query** button, and **Events / Summary** modes.
Summary supports event count and distinct scalar counts, with optional grouping.
Events show time/name/project and selected data columns,
with an expandable escaped JSON view for each record.

- Initially select all projects and last 24 hours. Source selection makes
  editor/test/evaluation events distinguishable from published traffic.
- Run one initial bounded event query. Editing conditions does not execute SQL
  automatically. Field suggestions are advisory and do not block manual paths.
- Keep draft filters separate from the last applied query. Retain results with
  an honest stale/loading indication; an older response cannot replace a newer
  query or arrive after disposal.
- Closing cancels owned reads and retains drafts/query selection in the current
  dashboard session. Reopening refreshes applied results explicitly without
  inventing persistent saved dashboards.
- No automatic refresh polling, per-keystroke SQL, or exact total alongside
  every page. A user can explicitly rerun the applied query for fresh data.
- Distinguish no matches, unavailable feature, auth expiry, invalid query,
  timeout, overload and truncated group results. Do not show zero for errors.
- Escape property names/values; no HTML or Markdown evaluation of event data.
  Keep table rendering bounded and render expanded payloads only on demand.
  Show an inline logging warning from a node's typed result, not a toast per
  failed event or a new global notification bus.

## 6. Execution adapters and authorization

### API-owned workers

Add an optional host sink to Core execution options. A thin child adapter sends
`events.append` through the existing run service; the parent validates and owns
the write. Pass only the capability flag to the worker, never a DB connection
string or a global event-store object.

Propagate the original sink through Subgraphs and bind fresh invocation
metadata once per emitting node. Do not wrap it repeatedly at every ancestor,
which would duplicate events. Cover reused processors, sibling roots, splits,
loop iterations, called projects and overlapping runs. No callback/promise may
write using a replacement root's metadata.

Extend protocol validation and compatibility deliberately. Do not change the
protocol number casually: decide whether an optional capability preserves the
current wire contract, and test mixed/older peers rejecting an unavailable
operation safely. Existing malformed-frame and fence checks remain mandatory.

### Ordinary Server editor Node executor

Provide the same sink contract through the separate executor's authenticated
HTTP adapter. Add a narrowly scoped internal append route, with the existing
trusted proxy/executor authentication and private routing restrictions before
body parsing. Derive its URL from the established runtime-service origin; no
credential-bearing URL and no direct browser access to service credentials.

The adapter is bound in `createProcessorOptions` to that admitted run. Recheck
how the root correlation and node identity arrive in this path; missing identity
must be explicit rather than borrowing the most recently active editor tab.
Apply the same body limit, stable operation key, deadlines and duplicate-receipt
rules. Do not build a second repository or a second event format for this path.

### Browser and standalone execution are unsupported

Do not add a browser append route/provider or a default Node/Desktop store.
The node can remain readable in every editor, but running it without the Server
capability returns `recorded: false` and an explicit unsupported-environment
message without a network request. Check this negative case in the Server
editor's Browser mode as well as standalone execution.

### Palette and public compatibility

Expose creation in the Server editor only when capability discovery says it is
available. `RivetAppHostUiConfig.capabilities` currently defaults existing flags
to enabled; the new Server-only affordance must default **off** outside Server.
Do not change defaults of existing flags. Visibility is an affordance, not the
execution authorization check. Preserve existing project parsing and missing-
plugin/library safeguards when importing a project containing this node.

## 7. Ordered implementation and test gates

### Phase A — contracts and characterization

1. Encode the confirmed scope and nonfatal failure policy in contract tests.
2. Add a small representative graph fixture using the normal execution harness,
   including a root, a same-project child and a called external project.
3. Characterize node side-effect scheduling, current identity propagation,
   shutdown settlement and editor executor service injection before changing them.
4. Define portable event/sink types, query/result types and pure validators.
   Pin one reviewed React-18-compatible React Query Builder version and lockfile
   when the UI is implemented; check its exports/peer requirements with the
   actual production build. Planning does not install a dependency.

Gate: regression cases demonstrate the existing identity/cancellation boundary;
new contract tests cover limits and malformed JSON without a database.

### Phase B — schema and repository

1. Implement additive DDL, the append/duplicate-receipt transaction, event reads
   and bounded retention. Keep SQL in the domain repository/query owner.
2. Implement explicit feature pool limits and lifecycle ownership without
   modifying limits for existing consumers.
3. Add a real-PostgreSQL integration file and maintained package command, for
   example `test:workflow-events-managed`. Include it in the relevant existing
   managed CI lane; do not create a new deployment rehearsal for this feature.
4. Update schema verification and backup/restore inventories that enumerate
   tables. Confirm predecessor readers tolerate the additive tables and current
   rollback/schema guards still reject incompatible releases.

Gate: real concurrent inserts, duplicate/changed-key races, transaction rollback,
server timestamps, precise JSON values and retention pass with actual PG clients.

### Phase C — node and both Server execution paths

1. Add `RecordWorkflowEventNode.ts`, its registry entry, exports and node docs.
2. Forward the optional sink through Core/API/Node options; do not modify
   default runtimes or acquire it when absent.
3. Implement the API parent/child adapter and authenticated editor Node adapter
   against the same service. Keep Browser writes unsupported explicitly.
4. Preserve stable operation IDs through transport failure, cancellation,
   drain and partial execution; keep receipts in failure evidence when known.
   Implement the producer limiter before encoding, not only the DB queue.
5. Regenerate node-spec/help assets from their owning docs. Include the node in
   any managed validation/reference inspection classification of known node types.
   It introduces no project-reference edge.

Gate: one real isolated runtime and one ordinary hosted editor Node run write
the expected events and provenance. Nested invocations are not duplicated;
playback performs zero writes; unavailable hosts report the clear nonfatal error.
Logging validation/outage/overload/unknown outcomes retain the graph's ordinary
outputs, while cancellation still stops it.

### Phase D — safe explorer API

1. Implement typed filters, exact summary generation, cursor validation,
   sampled field discovery and admission/cancellation.
2. Mount control reads and restricted internal appends with existing auth and
   body-parser ordering. No explorer route on execution-only replicas.
3. Verify SQL values/paths are parameters, all invalid rules reject, and every
   aggregate processes the filtered population before applying display limits.
   Include consistent per-request snapshots and precise cursor timestamps.

Gate: real HTTP auth/body/timeout cases plus real PG filter/aggregate cases pass.
An interrupted read releases its DB work and slot; writes still progress under
the configured read load.

### Phase E — native UI

1. Add `WorkflowEventsModal.tsx`, a focused controller and the query-builder
   adapter under the dashboard owner. Keep transport/state/rendering boundaries
   clear without building another global state framework.
2. Wire the global action and capability state. Integrate component controls
   with existing labels, buttons, dropdowns and modal styles.
3. Add frontend pure tests for query adaptation and state transitions, and
   `playwright-observe/workflow-events.spec.ts` for the actual window.
   Include the inline nonfatal warning and an ordinary downstream node that
   still executes when the log write is rejected or its outcome is unknown.
4. Add the browser spec to the real editor CI selection and update its membership
   checks. Do not claim coverage merely because the file is discoverable locally.

Gate: required headless browser journeys pass against a completed production
frontend build; query counts, late responses, close/reopen, auth expiry, grouping,
large payload display, narrow layout and focus restoration are checked.

### Phase F — bounded qualification and release preparation

1. Run the workload study in section 9, using existing load/PG harness pieces.
   Do not restart the historical multi-hour isolation benchmark campaign.
2. Document measured event volume, payload sizes, retention, pool totals, query
   plans, latency and memory. Tighten a confirmed problem; do not add speculative
   infrastructure or hide failures by raising deadlines.
3. Update developer/user docs and qualify the final feature configuration.
   Use a deployment-owned enable switch for safe rollback; do not make ordinary
   users create tables or configure a second service. Availability after the
   qualified rollout should be automatic for supported Server installations.
4. Run normal image/schema/release gates. Production activation requires the
   usual separate rollout authorization and qualification evidence.

On initial introduction, deploy and verify all serving roles before enabling
creation/use of the new node through the deployment switch. Use the existing
rollout verification, not a new distributed capability-consensus service. Old
binaries cannot be assumed to execute a new node type: confirm rollback behavior
before publishing workflows that require it. Disabling writes retains event data
but does not teach old binaries the node type. This is separate from additive
database-schema compatibility; later releases must preserve the v1 node contract.

## 8. Regression ownership: keep tests lean

| Layer             | Cases that need this layer                                                                                                                                                                                                                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pure Core/domain  | Bounded payload walking including huge arrays/strings and invalid Unicode; unchanged input; no sink; stable ordinary output ports on failure; operation identity; path/operator validation; literal string patterns; missing/null/mixed types; cursor binding. Use tables, not a separate test setup for every scalar. |
| Real PostgreSQL   | Concurrent duplicate deliveries and changed reuse; rollback/lost receipt; exact counts/grouping before limits; type distinctions and large counts; microsecond/capped-byte pagination; snapshot consistency; index plans; bounded retention and missing current projects. Mocks cannot prove these.                    |
| Service/HTTP      | Auth before parsing, internal versus public access, writes disabled while reads remain available, producer and parent admission, statement cancellation and connection settlement. Reuse existing server/auth harnesses.                                                                                               |
| Real execution    | Root/nested/cross-project/loop/split emission, two overlapping runs and a reused processor, async work after foreground output, stop/drain, and ordinary Server editor Node execution. Add targeted cases to existing execution harnesses rather than a parallel runtime.                                              |
| Browser           | One integrated filtering/summary/pagination journey; one held-request lifetime/error journey; one end-to-end Server node-to-explorer journey with real PG. Reuse shared auth/focus/setup helpers. Check that Browser execution shows the unsupported warning and sends no write.                                       |
| Migration/restore | Upgrade from current predecessor, repeat verification, retained backup restore, cleanup fencing and rollback compatibility. Use existing schema/restore owners.                                                                                                                                                        |

Special regression expectations:

- Replaying a stored recording makes no append call.
- Frozen/preloaded node results make no append call and cannot masquerade as a
  new write; library instances and loop/split iterations keep distinct identities.
- Ten identical intentional invocations create ten events; concurrent duplicate
  delivery of one invocation creates one and returns the original receipt.
- A failed or cancelled write cannot become an acknowledged success, and a
  committed-but-unacknowledged event is not described as definitely absent.
- Logging failures remain nonfatal and visibly distinct from successful writes;
  an ordinary downstream node still runs, and user cancellation is not swallowed.
  A later workflow failure keeps prior events.
- Renames/deletions do not destroy event history or rewrite historical names.
- Missing/null/string-number mismatches cannot quietly change distinct counts.
- Expensive reads fail explicitly rather than returning a fabricated zero.
- No new capability bypasses fresh UI access or existing executor authorization.
- Parallel log-node pressure stays bounded before serialization and does not
  consume the generic IPC budget needed by other host operations.

## 9. Performance and capacity qualification

Separate the **unchanged workflow path** from the **explicit logging cost**.
This feature cannot truthfully promise zero added time to a graph that chooses
to await a durable database append.

First run a short calibration. Then use three interleaved baseline/candidate
pairs on the same topology, PG, payloads, concurrency and recording settings.
Use local deterministic graphs, not billable LLM calls. Record warmup separately.
Use one 100k-row realistic fixture for the main checks. Run one additional
1m-row query-capacity probe with concurrent ordinary traffic; do not repeat the
whole endpoint matrix for every database size. Check the 64 KiB boundary in a
separate bounded stress case. Fixture generation is batched and performed before
latency sampling. Retention volume remains part of the reported operating range,
not an assertion that every possible 30-day dataset will fit these query limits.

After calibration, freeze request count/duration and concurrency before measuring
the final candidate. For example, 5,000 measured requests per pair member yields
actual tail observations without open-ended loops. Record the chosen sample
count; do not claim meaningful p99 evidence from a handful of requests.

Only these workload families are required initially:

1. Existing no-event endpoint, explorer idle.
2. The same endpoint while the allowed summary slot query a large time range.
   Compare with the no-analytics baseline to measure the total user-visible
   impact; do not describe this as identical background load on both versions.
3. Endpoint emitting 1 and 10 events, with recorded Subgraph coverage.
4. A 100-event run to expose cumulative write cost and bounds, plus a deliberate
   overload/failure run to establish controlled rejection and recovery.
5. Event browsing and exact distinct/grouped queries, plus the separate scale probe.

Measure endpoint p50/p95/p99, failures, throughput, admitted capacity, append
latency/counts, missing/duplicate receipts, query latency/cancellation, connection
counts, process/container RSS, PostgreSQL CPU/IO and retention lag. Count all
events using operation IDs after settlement, not just client HTTP success.

Proposed initial acceptance budgets (not inherited approvals or measured facts):

- No-event runs: no new SQL or background task per run; added median <= 1 ms and
  p95/p99 <= 3 ms relative to the matching baseline, with unchanged failure rate
  and configured endpoint concurrency. Apply this during concurrent queries too.
- One acknowledged append on the production-shaped healthy DB: added median
  <= 10 ms, p95 <= 25 ms and p99 <= 50 ms. Report ten/100-event cumulative cost
  separately; do not compare those runs to a single-write budget.
- Representative supported queries finish inside the 5-second statement bound;
  pathological queries stop within their cancellation/cleanup deadline.
- No unbounded queue, connection growth or retained payloads after repeated
  open/close/drain cycles. The representative load has no writer admission errors;
  the explicit overload case reports nonfatal logging failures promptly and
  leaves normal serving usable. Unsuccessful writes are counted separately from
  endpoint failures; they cannot be hidden by a successful HTTP response.
- All acknowledged writes have one retained event; duplicate-delivery tests do
  not inflate counts. Counts reconcile across all execution adapters.

Agree or adjust these budgets once during calibration, before qualifying the
final candidate. Do not move them after seeing an inconvenient result. Aim for
a focused study under 30 minutes excluding fixture/build preparation. If timing
noise prevents a decision, retain the result as inconclusive and explain the
specific next experiment; do not launch hours of uncontrolled repetitions.

A separate pool is not CPU/IO isolation. If concurrent analytics still degrades
serving, reduce the read budget, improve the measured query/index, or propose a
separate analytics store in a later design. Do not silently turn exact counts
into estimates or weaken endpoint admission to obtain a pass.

## 10. Commands, docs and completion criteria

Implementation adds the domain tests to maintained scripts before claiming
them as gates. Use the repo-pinned Node/Yarn and the current checkout's command
names. Indicative commands once the named files exist:

```powershell
# Regenerate node help/specifications before the final frontend build.
yarn check:graph-builder-node-specs --write
yarn check:file-tree
# Focused Core tests while iterating; planned file name shown here.
yarn workspace @valerypopoff/rivet2-core node --import tsx --test test/model/nodes/RecordWorkflowEventNode.test.ts
yarn workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/workflow-events.test.ts src/tests/workflow-events-routes.test.ts
yarn workspace @valerypopoff/rivet-studio-server-api run test:workflow-events-managed
yarn workspace @valerypopoff/rivet-studio-server-api run build
yarn workspace @valerypopoff/rivet-studio-server-web run test
yarn workspace @valerypopoff/rivet-studio-server-web run build
$env:PLAYWRIGHT_HEADLESS='1'
$env:PLAYWRIGHT_SLOW_MO='0'
yarn studio-server:ui:observe workflow-events.spec.ts
node scripts/checks/check-doc-links.mjs
```

Use the normal CI preview config and installed/pinned browser for frontend
verification; await successful build completion and normal process/port cleanup.
Run the App typecheck, relevant node-menu/browser execution cases and both
style/structure gates when Core/App boundaries change. Run the complete Core
suite once for the final Core change using Node's quoted glob, not on every edit:
`yarn workspace @valerypopoff/rivet2-core node --import tsx --test --test-concurrency=4 './test/**/*.test.ts'`.
Complete style/generation steps before the final build and browser pass. Do not
overlap a Core rebuild with consumers using its generated output. Apply the relevant
`ci-pre-push.local.md` entries before committing or pushing.

Update `server-stack.md`, `development.md`, `access-and-routing.md`, this plan,
the new node's `.mdx` help, and `packages/docs/docs/user-guide/working-with-projects.md`
or a focused Workflow events guide. Document source scope, write failures,
unknown outcomes, retained history, sampled field discovery, null semantics,
query limits and measured operating limits in language a user can understand.
Review affected package versions when delivering the feature; do not bump
unrelated packages in the planning change.

Local implementation completion (production deployment remains separate):

- [x] Product choices resolved: Server execution only; visible nonfatal logging errors.
- [x] The confirmed scope matrix is implemented; no hidden unsupported Server path.
- [x] Node, durable store and duplicate receipts implemented with actual PG proof.
- [x] API-owned and editor executor paths verified; Browser writes rejected clearly.
- [x] Exact bounded query semantics and authenticated native explorer complete.
- [x] Retention, shutdown, backup/restore and deployment rollback checks passed locally.
- [x] Relevant unit/integration/browser tests selected by actual CI and passed locally.
- [x] Final configured capacity and performance qualified locally, with limits below.
- [x] Documentation and generated node assets updated; delivery evidence records
      source/build/configuration. Local checks are not called hosted qualification.

## References

- [Server stack](server-stack.md)
- [Execution routing baseline](../EXECUTION-ROUTING-BEHAVIOR-BASELINE.md)
- [Execution identity and snapshots](../EXECUTION-IDENTITY-AND-SNAPSHOTS.md)
- [Hosted execution isolation plan](hosted-execution-isolation-plan.md)
- [Access and routing](access-and-routing.md)
- [Resource monitoring](resource-monitoring.md) — neighboring bounded SQL domain,
  not a general event store to extend.
- [PostgreSQL JSONB](https://www.postgresql.org/docs/current/datatype-json.html)
- [PostgreSQL statement defaults and limits](https://www.postgresql.org/docs/current/runtime-config-client.html)
- [PostgreSQL transaction snapshots](https://www.postgresql.org/docs/current/sql-set-transaction.html)
- [node-postgres timestamp precision](https://node-postgres.com/features/types)
- [React Query Builder](https://github.com/react-querybuilder/react-querybuilder)
- [Query export and validation behavior](https://react-querybuilder.js.org/docs/utils/export)

## Implementation and local evidence — 1 December 2026

The node, both execution adapters, managed store, migration 24, retention,
operator explorer and documentation are implemented. The production write switch
remains off by default. Deployment/image qualification and production activation
are separate release work; no production changes were made here.

Confirmed gaps found and fixed during implementation:

- Node has its own execution-context builder. It now forwards the sink; the
  actual isolated-worker test detects missing forwarding.
- Lost/malformed acknowledgements cannot become a successful receipt. Queued
  cancellation rejects before dispatch; accepted SQL remains owned to settlement.
- Explorer close/reopen retains drafts, rejects late responses and restores
  keyboard focus. The default range includes the current minute.
- Scalar aggregation replaced per-row display-object grouping and duplicate
  DISTINCT work. One analytics query per API process passed where two competing
  million-row scans exceeded the unchanged five-second SQL limit. The writer
  limit remains four. These limits share one configuration owner.
- Retention deletes at most 10,000 expired rows per leased pass (five-second
  statement limit) and exposes backlog age. The earlier 500-row proposal would
  drain only about 1.7 events/second at the default five-minute cadence.

The original write study used four real isolated workers, 1,000 requests per
sample and a PostgreSQL container limited to two CPUs / 1 GiB. All 3,100 writes
were acknowledged and present exactly once; there were no endpoint or write
failures. One-event added latency was approximately 4.04 ms median, 12.83 ms p95
and 11.21 ms p99, below the proposed 10/25/50 ms limits. Ten-event and 100-event
runs had median total latencies of 57.85 ms and 560.69 ms respectively.

The final query study kept four endpoint workers and used three interleaved
pairs of 5,000 requests per member, a 100,000-row fixture and a separate
1,000,000-row probe. All local query/endpoint gates passed:

- With analytics running, the largest 100k-fixture increases across pairs were
  approximately 0.147 ms median, 0.412 ms p95 and 0.366 ms p99.
- The million-row probe increased median/p95 by about 0.448/1.377 ms relative to
  its comparison; p99 did not increase. No endpoint or query failed.
- Observed million-row aggregate requests finished in 741–953 ms. This short
  capacity probe is not a statistically established query p99.
- The million-row table and indexes occupied about 642 MB. Peak parent RSS was
  698 MiB, including the co-located HTTP load generator; it is not a standalone
  production API memory measurement.

The baseline toggled the event capability within the same compiled runtime;
this is local feature-overhead evidence, not a historical-binary comparison or
proof of production capacity. No-event code paths acquire no event pool or SQL
work. Heavy query concurrency is rejected explicitly rather than queued.

Local evidence is retained in the ignored files
`artifacts/workflow-events/qualification.json` (original study, including its
failed million-row query gate) and `artifacts/workflow-events/query-study.json`
(final passing query study). Runtime/schema tests cover duplicate and changed
reuse, a lost acknowledgement after commit, type/null/missing semantics,
microsecond and byte-limited pagination, cancellation, lease fencing, backup
restoration, the editor HTTP adapter and an actual isolated worker. Nine Core
cases include cross-project identity, Browser rejection, unconnected execution,
reused processors and frozen/preloaded output. Three headless browser scenarios
passed, including the real PostgreSQL fixture.

The existing authenticated control boundary, trusted internal executor/proxy
checks, execution fences, shutdown deadlines and release guards remain in force.
Three explicit import edges were reviewed: the shared query contract, the
maintenance registration and the integration test's real editor adapter. No
runtime dependency from production API code to the editor executor was added.

Final local checks also passed: API and production web builds, web type checks,
generated Node client freshness, 91 focused API tests, nine Core tests, two web
query-adapter tests, strict Helm lint with the offline managed fixture, 36
deployment cutover tests, CI membership/policy checks, dependency install state,
documentation links and whitespace validation. The final integrated browser
run passed all three scenarios after the query/admission changes. Temporary
test containers were removed; the local development stack was not modified.

## Reassessment fixes — 1 December 2026

- An unexpected exception from a supplied event sink could fail the graph. The
  node now contains thrown or malformed acknowledgements as an unknown logging
  outcome, preserves ordinary outputs and still propagates real cancellation.
  Producer, node and repository share one unchanged operation-ID encoder.
- The repository could call a duplicate write rejected when its receipt lookup
  timed out, or treat a receipt removed concurrently by retention as changed
  data. It now distinguishes a verified content conflict from an unavailable
  receipt. SQLSTATE `40003` remains unknown. No automatic write retry was added.
- Query validation now rejects NUL and invalid Unicode before PostgreSQL.
  The visual adapter rejects missing membership values and field-to-field rules,
  so unfinished filters cannot be silently converted to literal strings.
- The explorer validates successful response shapes before using them and
  preserves arbitrary JSON property names, including `__proto__` and dotted
  keys. Malformed responses retain previous results with a visible error.
- Removed the parallel applied-draft signature. A single typed query projection
  now controls submission and stale-result detection. It includes comparison
  types and omits inactive controls and pagination. Reopening after an initial
  read failure uses the whole current draft rather than only its date range.
- Removed unused detail/summary CSS left over from the earlier row renderer.
- The real-database browser test exposed an enabled Run query button during
  field discovery, allowing a user's next query to compete with the same
  window's owned read. The button now follows the existing busy state, including
  discovery; drafting and dismissal stay available. The server's single-reader
  limit and cross-client busy responses are unchanged.
- The default time range now leaves at least a minute inside one-day retention.
  Previously rounding a full day down to a minute made the first request invalid
  when the deployment selected the supported minimum retention of one day.

The read admission, aggregate SQL, ordinary insert, retention limits and
workflow-without-events execution path did not change in this review. The
earlier measured workload results remain historical local evidence; the full
performance study was not repeated for these failure-path and explorer fixes.

Review verification passed:

- Core's 2,251-test suite: 2,249 passed in the sandbox; the two temporary-workspace
  CJS build tests passed when rerun with filesystem access. Their initial
  failures were access-denied errors, not changed-code failures.
- 75 focused API tests covering events, route authentication, schema integrity,
  pool ownership and hosted execution services; six web query/response tests.
- Real PostgreSQL integration and all four headless Playwright scenarios using
  the final production web build, including the previously failing own-read
  contention scenario. An initial browser run failed that case and led to the
  disabled-while-busy fix; it was not dismissed as timing noise.
- Core and Node builds/export checks, API build, production web build, focused
  web typecheck, generated Node client freshness, CI policy and import-boundary
  checks, test-style checks, documentation links and whitespace checks.

Review logs are under ignored `artifacts/workflow-events/review-*`. No production
or local-development configuration was changed, and the feature remains disabled
by default. Runtime/query capacity qualification is still the earlier local
study above; this review is not a fresh production performance measurement.

## Completion audit — 1 December 2026

Checking the individual requirements uncovered remaining work behind the earlier
checked checklist: path/correlation snapshots were incomplete, explicit library
split and browser pagination coverage was missing, and the performance harness
had not enabled recording for its Subgraph workload. These are now implemented:

- Portable event metadata accepts optional path, revision and correlation fields.
  The node snapshots the current root path or the actual resolved child path,
  never an unrelated root path when child information is unavailable. Evaluation
  runs bind the same correlation ID to event storage and worker execution; web
  apps pass their known root revision. Older rows and senders remain readable.
- The metadata filter allowlist includes these fields and the existing root path
  and definition key. Unavailable metadata remains null/absent. Deployment stage
  is not guessed from workflow input or from `NODE_ENV`, which does not identify
  a production versus staging installation.
- Regression cases cover split library instances inside a same-project Subgraph,
  cross-project known/unknown paths, independent host correlations, and logging
  warnings after recording serialization. The palette's existing eligibility
  owner now also owns the Server-only opt-in check, with explicit default-off
  and library-mode cases.
- The browser journey now exercises next/previous keyset pages and historical
  metadata display, in addition to its existing filters, summaries, cancellation,
  malformed responses and retained-state checks.
- `--recorded-study` adds the missing bounded performance workload without
  repeating the large query fixture. It uses the same latency gates as the plan
  and releases each confirmed replay after checking root/child coverage.

Implementation and local release qualification remain separate. The final
validation result below governs completion; production activation is still off.

The added recorded-Subgraph workload passed on 1 December 2026. It used four
isolated workers and three fixed 1,000-request comparisons per variant. All
9,610 captures were present at settlement and released; all 5,100 acknowledged
events were stored once, with no endpoint or write failures.

- Largest observed no-event increases across pairs: 0.357 ms median, 0.465 ms
  p95 and 1.448 ms p99, within the unchanged 1/3/3 ms budgets.
- Largest one-event increases: 3.182 ms median, 4.029 ms p95 and 4.340 ms p99,
  within the unchanged 10/25/50 ms budgets.
- Ten/100-event median totals: 42.645/389.724 ms. The 100-event case is a bounded
  cumulative-cost probe, not a statistically meaningful tail estimate.
- Peak parent RSS was 574.75 MiB including its HTTP load generator; this is not
  a production-pod memory forecast. Writer connections remained at four.

Evidence: ignored `artifacts/workflow-events/recorded-study.json` and
`completion-managed.log`. The same run passed all four headless browser
scenarios, the editor/isolated-worker PostgreSQL checks, retention and backup
verification. The earlier large-dataset query study was not rerun.

The completion audit's final Core run passed all 2,252 tests without skips. The
focused runtime/API group passed 40 tests; the palette/host group passed five;
all six web query tests and the App/web typechecks passed. Core, Node, API and
production web builds passed. Generated node help/specifications were refreshed
after the user-doc update and their freshness check passed. The implementation
scope is complete; committing, hosted CI/image qualification and production
activation remain separate delivery steps.

After refreshing the generated assets, the final rebuilt UI passed all four
headless browser scenarios again against the disposable PostgreSQL fixture.
Final evidence is in `artifacts/workflow-events/completion-core-tests.log`,
`completion-web-build.log`, `completion-final-browser.log` and
`recorded-study.json`. Test containers and the preview process were removed.

## Settings control revision — 1 December 2026

The user's UI-switch requirement supersedes the deployment environment gate.
The recording enable flag is now the versioned `workflow events` managed
settings domain, edited in **Settings → Workflow events → Event recording**
through the existing Save/Revert controls. The default remains disabled, with
no environment-variable override and no restart required to apply a save.

The domain is optional in older restore snapshots and excluded from eager
per-request settings capture. Each append reads the synchronized cached setting
outside any opening request snapshot; it adds no database read per node and
does not change already accepted writes. PostgreSQL settings notifications use
the existing replica synchronization and failure handling. A setting read failure
remains a nonfatal event-write failure.

The authenticated `/api/app-settings/workflow-events` resource requires an exact
revision to save; malformed booleans and stale writes are rejected. The Server
node palette advertises supported capability independently of recording state,
so disabling logging does not prevent authors from editing Record event nodes.
Browser execution remains unsupported. Querying existing history and bounded
retention continue when recording is disabled.

Validation covers persistence, older-backup defaults, stale saves, changes inside
an already-open request, absence of per-read SQL, and the actual Settings switch
with retained PostgreSQL events. The earlier workload measurements describe
the append/query implementation; this UI-policy change does not rerun them.

The settings revision passed six focused event/API tests, 33 settings repository
and synchronization tests, 23 web tests, API/web typechecks and builds, and all
four event browser scenarios using PostgreSQL for both policy and event storage.
The existing Settings navigation/scrolling scenario also passed after adding the
new tab to its expected list. Generated node help/specifications and developer
and user documentation were updated. The runtime no longer reads an enablement
environment variable. Retention was still a separate deployment setting at
this stage; the Saved event retention revision below moves it into Settings.

## Holistic failure-isolation review — 1 December 2026

Rechecked the Core node, Server editor adapter, isolated-worker capability,
PostgreSQL admission and write ownership, managed settings, retention, query
limits, explorer and schema integration. Ownership remains split by layer;
event failures do not become graph exceptions, and no per-event query or new
background worker was added by this review.

Two failing regression cases established real gaps, now corrected:

- Cancellation during database session setup could still dispatch an INSERT.
  Check cancellation after setup and before each subsequent statement.
- The outer runtime fallback classified an unexpected storage exception as a
  definite rejection even after entering the write operation. It now reports
  unknown in that case, retaining rejection for failures before a write starts.

The new failure integration uses the actual isolated process and PostgreSQL.
It checks database timeouts, lost acknowledgements, thrown service failures and
SQL rejection while retaining downstream output, warnings and replay data.
An observed timeout did commit before its disconnect was processed, so the
test explicitly permits that outcome instead of equating timeout with absence.
The original success, exact-receipt deduplication, query, retention and backup
checks remain in the same maintained suite.

Final review validation results are recorded below. No production configuration
or live data is changed by these disposable tests. Previous performance studies
remain the measured evidence; this review does not claim a new production load
measurement. Shared-database capacity remains an operational limit, and logging
does not bypass real workflow cancellation or an overall execution deadline.

The final review passed 13 Core event tests, 128 related API/settings/runtime/
pool/schema/response tests, the real PostgreSQL fault scenarios and all four
headless event-explorer/settings browser scenarios. API build, documentation
links and test-style checks passed. The existing settings suite required its
normal Docker permissions; its 46 cases passed unchanged when rerun with that
fixture available. The fault scenarios have their own event name and do not
alter the browser fixture's successful-event population.

Evidence is in ignored `artifacts/workflow-events/holistic-managed.log`,
`holistic-related-tests.log`, `holistic-app-settings.log` and
`holistic-api-build.log`. The related-test log includes the initial sandbox
failure; the separate app-settings log records the successful rerun. All owned
test containers and the web preview were stopped. No benchmark or production
rollout was started.

## Named saved queries — 1 December 2026

The explorer now saves, restores, updates and deletes named query definitions
using the managed settings backend. A definition preserves the date range,
typed filters, summary/grouping choices and optional display column, without
result data or pagination cursors. Selecting it only restores the form; Run
query remains explicit. Definitions are server-wide and survive reloads.

The new optional settings domain is excluded from per-request snapshots. It
reuses operator access and revision conflicts, and is bounded to 50 definitions
and 256 KiB. Static validation permits retaining old date ranges; execution
still enforces retention. No schema migration or event-write-path change is
required. Validation covers definition round trips, malformed/stale saves and
the real PostgreSQL-backed save/reload/update/delete browser journey.

Validation passed nine focused API tests, seven web query tests, API/web
typechecks and builds, and all five headless browser scenarios against the
disposable PostgreSQL settings backend. The saved-query scenario reloads the
page before restoring the definition and verifies that selection does not
issue an event query. It then updates and deletes the saved definition while
retaining the active form. Evidence: ignored `saved-queries-*.log` files under
`artifacts/workflow-events/`. No live settings or production data were changed.

## Release migration review — 1 December 2026

Found and fixed a release blocker: migration 24 and rollback floor 23 were
declared, but the shared mixed-schema qualification matrix still ended at
21 → 22. A genuine 23 → 24 staged release would stop with “no reviewed
mixed-writer probe” after its schema verification. The gate was not bypassed.

Added the explicit 23 → 24 transition with its own bounded DDL contention
check and candidate-owned event writes/deduplication/queries alongside both
recording participants. The original exact image, run, Pod and receipt checks
remain in force. The local optional image pair now targets schemas 23 and 24.
Schema 22 → 23 still requires maintenance and is not added to the rolling matrix.

The existing compiled PostgreSQL CI gate now includes a populated schema-23
upgrade as a non-superuser database owner. It verifies a deliberate failure
after table creation rolls back both DDL and ledger, clean concurrent retry
applies version 24 once, and project/publication/recording/settings snapshots
remain intact. Encrypted settings are also read back through their real owner.
All 23 committed migration checksums were compared with the checkout baseline
and are unchanged. The chart's candidate schema window remains exactly 24,
serving APIs remain verify-only, and the approved rollback floor stays 23.

Validation passed the expanded PostgreSQL 16.8 compiled-schema gate, all 42
schema unit tests, 110 HA/release/cutover contract tests, 69 manifest/launcher
tests (one existing optional test skipped), and the two Helm schema contracts.
Helm lint passed using the maintained local fixture values; upgrade rendering
keeps migration at exactly 24, serving APIs verify-only, rolling hook retries
disabled, and stale public/internal schema overrides rejected. Documentation,
test-style and import-boundary checks passed. Evidence is under the ignored
`artifacts/workflow-events/release-*.log` files.

The actual predecessor/candidate container pair has not been built or qualified
by this review. Its immutable-image mixed-schema gate, fresh staging
qualification and production preflight remain mandatory during rollout. No
production database, rollout or installation settings were changed.

## Selectable event columns — 1 December 2026

Replaced the single Extra column selector with a searchable Columns multiselect.
Time, Event and Project are selected by default but can all be removed; multiple
metadata/data fields can be selected together. Event details remain accessible
independently of those choices. The saved-query explanatory paragraph was removed.

Column selection is display-only and does not issue event queries. Saved query
settings now use version 2 with a column array and migrate existing version-1
definitions to their previous basic columns plus the optional extra field.
No database-table migration or execution-path change is involved.

The column menu uses the existing select component. Escape closes an open menu
without dismissing the explorer; a subsequent Escape closes the modal normally.
The browser regression covers this distinction and retaining an empty column
selection across closing and reopening the modal.

Validation passed the API and web event tests (including version-1 migration
with and without an extra column), the workflow-events type check, API and web
builds, and all six headless browser scenarios against a disposable PostgreSQL
fixture. The browser run also verifies that changing columns makes no query
request and that multiple selected fields survive saving and a page reload.
PostgreSQL persistence, cancellation, retention and backup checks passed;
documentation links, formatting and import-boundary checks also passed.
Evidence: `artifacts/workflow-events/columns-browser-verified.log` and the
`columns-api-tests.log` / `columns-web-build.log` files. No production state was
changed.

## CSV query exports — 1 December 2026

Added Download CSV beside Run query. It captures the current query and selected
columns, reads all event pages through the existing bounded query API, and
downloads the completed file without a preparation modal. Summary mode exports
the displayed Group/Count structure and rejects truncated results.

The controller owns cancellation, loading/error state and download eligibility.
Closing the explorer or replacing the query invalidates late completions.
The CSV owner handles sequential pagination, quoting, formula-safe text,
32 MiB output and a two-minute deadline. Any failure discards the accumulated
file; queries and existing event results remain intact. Shared column projection
keeps table/export values aligned. No database or workflow runtime change is
required.

Validation passed all 11 focused web tests, the workflow-events type check,
the production web build and all eight headless browser scenarios. Browser
checks verify a delayed export's loading spinner, all-page downloads using the
current filters and selected columns, cancellation, failure without partial
downloads, retained results and saved-query restoration. The same disposable
PostgreSQL run passed the existing HTTP, retention, cancellation and backup
checks. Documentation links, formatting, test-style and import-boundary checks
passed. Evidence: `artifacts/workflow-events/csv-browser-verified.log` and
`csv-web-build.log`.

## Explorer modal layout — 1 December 2026

The Columns dropdown now uses the existing fixed-position body-portal pattern
above the modal, keeping its dark styling, automatic viewport placement and
menu-first Escape handling. The explorer now uses the shared modal header,
title, separator and close-button styles. Only the content below the header
scrolls.

The production web build, workflow-events type check, formatting and documentation
links passed. All seven relevant headless browser scenarios passed, including
actual pointer access beyond the modal bounds, selecting a portaled option,
menu-first Escape, narrow-screen header positioning and the CSV flows. The
portal/header screenshot was inspected. Database-only settings persistence
scenarios were not repeated for this presentation-only change. Evidence:
`artifacts/workflow-events/modal-layout-browser.log` and `modal-layout-build.log`.

## Record event placement — 1 December 2026

Record event is now in Add node → Debug and uses the existing debug bug icon
on its canvas title. The node-reference sidebar and instructions match that
placement. Runtime behavior and server-only availability are unchanged.

The nine node-title checks, Core ESM build, production web build, generated
node-catalog freshness check and focused Debug-node Playwright journey passed.
The browser adds Record event from the actual Debug submenu and compares its
icon with the other Debug nodes. Evidence:
`artifacts/workflow-events/debug-node-browser-final.log`.

## Compact sidebar actions — 1 December 2026

The sidebar starts with Run recordings and an ellipsis. The ellipsis expands
the existing action order; a top-right cross collapses it. Pointer clicks do
not transfer focus to the replacement toggle; keyboard activation transfers
focus between the cross and ellipsis. Recording and schedule counts, the mounted
action handlers and open-modal state keep their existing lifetimes.

Existing feature fixtures explicitly prepare the expanded action menu through
`waitForDashboardReady`; compact-menu checks pass `{ expandActions: false }` to
inspect the real initial state. The shared preparation changes only test UI
state, not application defaults.

The production web build, workflow-events type check, formatting, documentation
links and test-style check passed. Nine headless browser scenarios passed for
compact/expanded controls, focus return, modal access, CSV flows and existing
footer alignment. Compact and expanded screenshots were inspected in a focused
repeat. Evidence: `artifacts/workflow-events/compact-actions-browser.log`,
`compact-actions-visual.log` and `compact-actions-build.log`.

## Saved event retention — 1 December 2026

Removed the introductory explorer paragraph and the capabilities read that only
supplied its retention/recording status text. Settings → Workflow events now
owns both Event recording and Days retained, preserving the 1–3650-day range.
Settings version 2 initializes missing legacy retention from the prior environment
value, while saved retention is authoritative. Older enabled-only clients keep
the current day count. Existing ETag and Save/Revert behavior remain in force.

Already-created query pools read the live cached value; maintenance captures it
once per leased pass for both deletion and lag reporting. No event-write query,
table migration, pool limit, cancellation or cleanup limit changes.

API and production web builds, the workflow-events type check, 12 focused API
tests, formatting, documentation links and test-style checks passed. The managed
PostgreSQL suite and all 10 headless browser scenarios passed, covering retention
changes without recreating the reader, saved settings after reload, invalid
input, disabled recording with readable history, leased/bounded cleanup and
backup data. The test server now returns JSON validation errors like the API;
its former Express HTML fallback had hidden the expected validation message.
Evidence: `artifacts/workflow-events/retention-unit.log`,
`retention-api-build.log`, `retention-web-build.log`, and
`retention-browser-final.log`. No production rollout or workload benchmark was
run for this settings change.

## Dropdown consistency and local API alignment — 1 December 2026

Explorer and query-builder selectors now share a feature-local adapter around
the existing Atlaskit control and the standard dark dropdown styling. All menus
use the existing portal boundary and close on Escape without dismissing the
explorer. Multi-column selection and saved-query behavior remain unchanged.

The local retention error came from an older API image returning enabled-only
settings to a newly rebuilt frontend. The guarded development launcher rebuilt
and activated the API; its read-only settings response then included 30-day
retention while preserving enablement and the original update timestamp. The
frontend now explains a missing retention field as an API update requirement;
it still rejects invalid settings and never guesses a deletion policy.

The workflow-events type check, 11 web tests, PostgreSQL integration, formatting,
documentation links and test-style checks passed. All 11 browser scenarios
passed, with the filter scenario repeated after correcting an order-sensitive
assertion on equivalent AND predicates. The other browser checks cover styled
menus, Escape, CSV, settings persistence and saved-query selection. Evidence:
`artifacts/workflow-events/dropdowns-browser-verified.log`,
`dropdown-filter-browser.log`, `dropdown-managed.log`, `dropdown-unit.log`, and
`local-api-refresh.log`. The local stack is healthy; no production deployment
was performed.

## Final commit review — 1 December 2026

The delivered scope includes the Record event node, managed event storage,
schema 24 rollout checks, saved recording/retention settings, saved queries,
typed filter controls, configurable columns, CSV export and compact sidebar
actions. Removed the unused capabilities mocks from the browser fixture and
updated the original scope notes and user guide to match these later additions.

The fresh dependency audit discovered
[GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) in the
locked `cross-spawn` 7.0.6 dependency. Updated only that compatible dependency
to 7.1.2, including its zero-install cache and PnP state. The audit now passes
without a new exception. The maintained security suite verifies the version
resolved by ESLint and a real Windows batch file's literal arguments, including
quotes and variable syntax.

Final validation passed: 145 focused API tests, 319 web tests plus 39 web build/
serving tests, 19 dependency-security regressions, `test:style`, the exact root
`prettier:check`, changed-file formatting, actionlint, the production web build,
and all 11 headless browser scenarios with the real PostgreSQL fixture. The
unchanged Core implementation's earlier full run passed 2,252 tests; its receipt
and the earlier schema/performance qualification remain retained rather than
being rerun for the final UI and documentation cleanup.

Commit-stage receipts are in ignored `artifacts/workflow-events/commit-*.log`.
The final browser receipt is `commit-browser.log`; it also confirms cancellation,
retention fencing and backup checks. Hosted CI, exact-image qualification and
production rollout remain separate delivery steps. No private settings or
operator artifacts belong in this commit.

## Current query and saved-field follow-up

Implemented and locally verified on 11 December 2026. The date-filter update was
committed as `15402c107`; the saved-field repair follows it. No event-table,
settings-version or database migration is required.

- Date bounds filter stored rows independently of retention. Historical and
  future ranges can return empty results. Retention still controls background
  deletion; store identity, cancellation, admission and resource limits remain.
  Exact saved fractions are preserved, defaults span 24 hours across clock
  changes, and invalid local calendar or skipped clock times are rejected.
- Saving retains the union of referenced fields and explicitly added custom
  fields, including unused declarations, their types and literal path segments.
  Unused sampled suggestions are excluded. Restoring validates every definition,
  type and duplicate identity before replacing the form. Removed unused fields
  do not return on a later save.
- The existing 256-custom-field limit now reports a rejected addition without
  trimming the catalog or clearing the input. Replacing an existing type is
  allowed at the limit, and metadata definitions do not consume these slots.

Validation passed: 17 web unit tests, 21 focused API tests with memory settings
and controlled reader fixtures, and four headless Playwright checks using mocked
API routes. Browser coverage includes save/reopen/update/reload, explicit removal,
all three field types, the full-catalog boundary, ordinary query behavior and
denied-access cleanup. Web type checking, repository policy and formatting checks
also passed. The API persistence regression uses the existing collection format;
it proves that unused field definitions survive its save/read cycle.

Ignored receipts: `artifacts/events-custom-fields-api.log`,
`artifacts/events-custom-review-web.log`,
`artifacts/events-custom-review-browser.log` and
`artifacts/events-custom-review-policy.log`. Live PostgreSQL integration,
release qualification and deployment were not rerun for this follow-up.

## Explorer controls and layout — 12 December 2026

Implemented the [explorer controls](workflow-events.md#explorer-panels) for Events, Summary
and Combine. Browser-local fold preferences survive reloads. Display columns
wrap and support pointer and keyboard reordering. Results can widen the dialog
within the viewport. List conditions support multiline editing and preserve
literal values on save and restore. Both saved-query views use the danger
button style for deletion. No API or persistence format changed.

Local verification passed on the development server with 20 web unit tests,
25 Workflow events browser cases and four related editor and layout cases.
The managed integration suite and three additional browser cases passed with
disposable PostgreSQL. The managed cases cover recording settings, named
queries and a saved Combine join. See the [verification guide](workflow-events.md#verification)
for test ownership and fixture setup.

## Entity analytics — 12 December 2026

The [Entity analytics view](workflow-events.md#entity-analytics) extends the
initial count-only analysis with reusable identities, typed measurements,
adjacent intervals and distributions. The Events side of the header retains
the original explorer, Summary and Combine. Report definitions are independent
of those saved-query collections. Relationships between entities and joins of
different event sources are outside the analytics view.

The [verification suite](workflow-events.md#verification) covers isolation by
ID and group, missing observations, interval weighting and result limits in
PostgreSQL. The managed browser case exercises save, reload, rename and CSV
export. Browser fixtures also cover conflicting edits across sessions and
access denial across modes. Evaluate performance under representative event
volumes before expanding the existing single-reader or time limits.
