# Workflow events: final run result and run time

Status: **implemented; qualification closed with user-accepted latency deviation**, 2 December 2026.
Implementation baseline: `e27de8993`. The final runtime was qualified at
`7b77c26aa`; the scope and recorded deviations below supersede the original proposal.

The user explicitly accepted the larger comparison's observed added latency:
1.50 ms median, 1.65 ms p95 and 21.82 ms p99. This closes this feature's
qualification gate for candidate `7b77c26aa`. The strict automated 1/3/3-ms
result remains failed; raw measurements and general harness limits are unchanged.
See the final acceptance record below. Earlier open-gate statements are the
historical assessments before this acceptance.

## Scope and decisions

Add two automatic fields, with no change to Record event's inputs:

| Field | Query / CSV value | Meaning |
| --- | --- | --- |
| Run result | `runResult`: `successful`, `failed`, `no-final-result`, or null | Final outcome of the root workflow attempt that emitted the event. |
| Run time | `runDurationMs`: finite nonnegative number or null | That root run's elapsed milliseconds, formatted like Run Activity in the UI. |

Display **Successful**, **Failed**, **No final result**. Until an authoritative
result exists, display neutral **Not available yet** and return JSON null.
Unknown does not mean failed, and No final result does not mean still running.
Zero is a valid duration and is distinct from null.

An event emitted two seconds into a twelve-second run is saved immediately.
After completion, a fresh query can show its final result and twelve seconds,
not the ten seconds since the event. All events from its nested/cross-project
Subgraphs share that **root** result and duration. Their own node, graph, project,
payload and ingestion timestamps remain unchanged.

Both fields work in Columns, typed conditions, grouped summaries, distinct
counts, saved queries and CSV. Counts remain event counts; several events from
one run are not silently collapsed into one. New aggregation modes and child
duration columns are outside this change.

### Corrections made during reassessment

- **Remove the per-event link table and second tracking UUID.** Existing events
  already store the root identity. Add one completion table and leave the
  existing event INSERT and immutable JSON unchanged.
- **Remove the event-table insertion-XID column, five-minute retention grace,
  global restore/view generation and coordinated cleanup-policy redesign.**
  Freeze the newly added outcome values where pagination needs it; preserve the
  current event insertion, retention and keyset-pagination behavior.
- **Do not equate cancellation notification with completed execution.** Run
  Activity currently receives abort before cleanup. A later exact-root timing
  update must not reopen the run or change its cancellation status.
- **Do not await completion persistence in an execution finalizer.** The standalone
  executor already awaits `onRunSettled`; adding a network write there directly
  would delay release even if HTTP's first response was already sent.
- **Do not trust a generic session/transport result as the graph outcome.**
  Response encoding, Evaluation result validation or recording delivery can fail
  after the graph has completed. Capture the graph's own terminal evidence.
- **No historical reconstruction or new infrastructure in the critical scope.**
  Use focused regression/performance gates, not an open-ended benchmark campaign.

## 1. Characterize the actual behavior before changing it

Use deterministic barriers and the real processor/session owners.

1. Establish current success and excluded-output classification. The existing
   condition is `outputs.output?.type === 'control-flow-excluded'`; an empty
   object, absent output property, null or another falsy value is not newly
   classified as No final result.
2. Cover thrown failures, unsuccessful Stop, successful abort, and a caught child
   failure followed by a successful parent. Preserve existing classification;
   do not add a fourth terminal outcome.
3. Hold an asynchronous tail after `graphOutputsReady`. Neither the HTTP response
   nor a child completion may finalize the root's fields.
4. Reuse a processor and run simultaneous roots with the same logical job or
   correlation ID. Confirm distinct root identities and correct child inheritance.
5. Hold cancellation cleanup after `graphAbort`. Confirm how Run Activity first
   marks the root aborted and how an additive final timing can update only that
   root without reactivation.
6. Record query, append, worker-release and no-event baselines. Preserve current
   admission limits, body bounds, timeout behavior and cancellation guarantees.

A killed process or a lost terminal message without reliable graph evidence
leaves null values. A timeout alone never proves Failed or No final result.

## 2. Own root outcome and timing in Core

Add a small portable, immutable completion snapshot on the existing root
processor lifecycle. It contains root identity, known graph classification and
optional elapsed milliseconds. It has no storage, HTTP or Studio Server imports.

- Start at the existing root `start` boundary in `#emitGraphStart`, after
  preparation and before graph execution. Use a monotonic clock.
- Finish once the root's final scheduler/async/stream cleanup has settled.
  Snapshot the timer before notifying the new completion consumer or persisting
  event metadata. Include normal provider waits, pauses and user-input waits.
- Capture the original graph outcome before transport/recording/reporting work
  can replace it with its own error. If graph cleanup itself fails, preserve that
  actual execution failure.
- Cache the snapshot: a retry must return the same duration, not a later clock
  reading. Do not manufacture a duration for a failure before the start boundary.
- Share the existing pure excluded-output classifier between API and standalone
  execution rather than adding another copy. Preserve successful-abort behavior.
- Read the snapshot before processor disposal. The root snapshot is independent
  of whether recording, debug observation or node timings are enabled.

Use a read-only getter/optional completion observer at this owner; do not collect
the whole graph event stream. Server adapters enable this small facility without
enabling `captureNodeTimings`. No per-node timing, extra process, polling timer,
project serialization or retained graph object is needed.

### Run Activity compatibility

Forward canonical root timing through an additive, root-scoped transport field
or notification supported by the existing adapters. Verify actual decoders and
older peers before choosing the wire shape; do not change the existing void
`finish` payload or emit a fake `graphFinish` after an abort.

Run Activity prefers canonical timing for new Server runs. A late timing update
must match the exact root, preserve terminal status, ignore stale/replaced roots,
and never add an active run back to the list. In particular, abort-to-cleanup
time must be included once settlement is confirmed. Preserve older-peer and
recording replay fallbacks. Live elapsed time can remain provisional.

Only live Server execution produces database completion records. Replaying or
importing a recording must not create new events, complete another root or
replace its recorded timing with the current clock.

Use a shared/public presentation helper for formatting. The web wrapper must not
import a private App module. HTTP response latency, existing session timers,
child recording durations and recording timestamps keep their current meanings.

## 3. Reuse existing identity and execution ownership

Key the new result by `(source, root_project_id, root_run_id)`, using the same
normalized values already stored in each event. `source` and the owning project
come from the host; root identity comes from its actual processor.

- Bind that identity to the accepted execution capability. Validate it against
  the owning request/definition before storing completion.
- Do not use correlation ID alone: a schedule, Evaluation or other logical job
  may execute several distinct roots. No extra UUID or per-event linking protocol.
- A new execution gets a new root. Managed child/async processors inherit their
  existing root without producing competing root completion records.
- Keep event operation IDs, duplicate receipts, original metadata comparison and
  all existing event append validation unchanged.
- Track only compact per-root state. A successfully acknowledged append or a
  possibly committed write makes completion eligible. Disabled recording,
  validation rejection and definite pre-dispatch failure do not start completion
  persistence. A run without eligible events creates no database work.
- This state belongs to one execution invocation, not a reusable runtime, global
  store or the singleton internal HTTP router. Closing/reusing a processor must
  not carry a previous root's timestamps, flags or identity into its next run.
- Track a maximum confirmed ingestion timestamp, not every normal event or its
  payload. If needed to resolve unconfirmed receipts, retain a strictly bounded
  set of operation IDs; never accumulate all events in memory. On overflow,
  preserve an explicit unresolved flag rather than declaring missing receipts
  verified or keeping an unbounded set.
- Close new append admission at actual root settlement and preserve all already
  accepted operations through their existing physical-settlement owner. Do not
  add a second drain that holds a worker until analytics persistence completes.

Integrate through the existing owners:

| Execution surface | Owning code |
| --- | --- |
| Published/developer endpoints | `hosted-execution/endpoint-session.ts`, `session.ts` |
| Web-app HTTP and interactive actions | `hosted-execution/web-app.ts`, same session owner |
| Scheduled runs | `scheduled-runs/runner.ts` |
| Hosted Evaluations | `evaluation-runs/hosted-execution.ts`, per actual target/evaluator root |
| Ordinary Server editor | `studio-server-executor/src/executor.mts`, `workflowEvents.mts`, App Executor host hooks |

For isolated execution, add the small snapshot to the existing terminal result.
Validate its identity, enum, finite duration and size; retain old-peer behavior
when it is absent. No debug stream or extra child RPC for each event.

For the ordinary Server editor, enqueue completion in the host adapter without
returning its network promise from the awaited settlement hook. The bounded
dispatcher owns that promise and catches failures. Use existing trusted
proxy/executor authentication before parsing a completion body. Browser execution
remains unsupported for Record event.

Keep one retry owner per path. The internal completion endpoint acknowledges a
committed result under the store's deadline; its HTTP caller waits in the detached
dispatcher, not in the execution hook. Do not enqueue it again in the API and
report that second queue's acceptance as durable completion.

Completion for already accepted events must continue after the recording switch
is disabled. This does **not** bypass maintenance, restore, storage-identity or
shutdown gates. Use their existing ownership/drain sequence; discard stale work
on a database replacement rather than replaying it into the restored database.

Queued callbacks retain the original store/lifecycle owner and cancellation
signal. They must not call a global getter after restore and accidentally obtain
the replacement database's store.

## 4. Persist one completion per root, off the response path

Add `workflow_event_run_results` in the existing managed PostgreSQL database:

- Primary key: the source/root-project/root-run tuple above.
- Immutable public facts: terminal result and nullable canonical duration.
- Database finalization timestamp and top-level insertion transaction identity,
  used for ordering/visibility, not for calculating run duration.
- Minimal bounded cleanup bookkeeping, including confirmed event-time bounds and
  whether receipts still need verification. This is not a second execution journal.

Require valid classification and finite nonnegative duration in both application
validation and database constraints. Public facts never become last-writer-wins:
identical retries succeed, conflicting completion evidence is rejected/reported.
No overwriting a duration with zero after an error.

**The event write stays unchanged:** same INSERT, receipt and JSON; no link
INSERT, per-event UPDATE, trigger, new event index or explicit transaction added.
A result can exist before a late event becomes readable because the join uses
the root key, not a foreign key to an individual receipt.

Create a dispatcher owned by `workflow-events/`, with these initial limits:

- At most one active finalization write per API process. Collect up to 16 summaries
  over at most 50 ms per INSERT, inside the existing
  event writer pool's total connection limit. It may not starve normal appends.
- At most 256 pending summaries and 1 MiB total queued bytes, including retries.
  Enforce a small per-summary limit and never capture processors or graph payloads.
- At most three attempts within 30 seconds, using existing database deadlines.
  Only the idempotent metadata write can be retried; never replay a workflow.
- Healthy completion should become queryable promptly; measure its lag and queue
  occupancy. Capacity is not proven merely because these limits look reasonable.

Enqueue only compact plain data synchronously. Do not await its SQL, HTTP request,
retry delay or queue availability from a processor callback, `onRunSettled`,
response handler, worker-release path or durable-job reservation. On saturation,
keep the workflow result and report unavailable enrichment with bounded diagnostics.

Integrate shutdown explicitly: stop new producers, settle accepted append work,
flush eligible completion work within the existing shutdown budget, then close
pool leases. Do not shorten safety windows, postpone process retirement for an
analytics retry, create an unbounded fire-and-forget list, or reuse the unbounded
recording-evidence deferred queue.

## 5. Expose typed fields and keep late outcomes coherent

Add the fields to one shared typed catalog:

- `runResult`: nullable enumerated string, with the three readable labels.
- `runDurationMs`: nullable number, numeric comparisons in milliseconds.

Use it for API validation, query-builder controls, columns and saved-query
restoration. Neither field depends on sampled data. User payload properties with
the same names stay separate `data` fields and cannot override built-in types.

The SQL owner maps both fields to the same left-joined result for row projection,
conditions, summaries and distinct counts. Requested-but-unknown values become
JSON null consistently, including Is null / Is not null. Existing negative
comparison semantics remain unchanged. Do not conflate an unrequested field
with a known null result.

### Keep ordinary queries lean

Derive the need for run metadata from selected columns and query conditions/
grouping/distinct fields. Add a small optional request projection flag if needed;
derive it from existing saved columns rather than storing a second configuration.

Ordinary queries and field discovery that do not need the fields keep the current
SQL path. For an event page that only displays them, select the bounded page
first, then join results by their primary key. Only a filter/aggregate using the
new fields requires joining before pagination/aggregation. Prove those plans
against representative data; do not add a broad JSON index preemptively.

Adding a run column to an already loaded page must fetch its metadata through
the controller's normal cancellable request path. It must not show omitted
values as if their final outcome were unknown.

### Freeze outcome values, not the entire database

A run becoming complete must not change its outcome-derived filter membership
halfway through the same paginated query or CSV operation.

For queries needing the fields, capture PostgreSQL's native snapshot with the
first query and carry a bounded, versioned outcome-view token in its cursors.
Store `pg_current_xact_id()` on result insertion and use
`pg_visible_in_snapshot` to decide which **immutable terminal facts** existed
for that view. An uncommitted completion stays invisible to later pages of that
view even if it commits meanwhile. A timestamp or sequence alone is insufficient.

Use top-level transaction IDs, not tuple `xmin` or subtransaction IDs. Store the
database-start identity with each result and view: transaction IDs copied by a
logical restore belong to another database lifetime and must not hide restored
facts. Reject an outstanding view after a database restart. Bind the
view to the filter identity, limit token bytes/lifetime, validate it before SQL,
and parameterize all SQL. Capture the snapshot and initial selection in one
coherent statement/short transaction. Test active transactions and savepoints;
never truncate an oversized snapshot. No connection or transaction is kept open
between browser requests.

This deliberately freezes **run outcome enrichment** only. Existing event
ingestion/retention and keyset pagination keep their current semantics; do not
advertise a persistent snapshot of the entire event database. A retention change
that invalidates the requested range still fails through the existing validator.
Exact preservation of rows deleted by retention would require a separate export/
retention design, not an invisible change to the configured retention policy.

Explicit Run query and reopening refresh start a fresh outcome view. Next/Previous
reuse it. Download CSV starts one fresh view for all its pages, preserving current
120-second/32-MiB limits, cancellation, formula protection and no-partial-download
behavior. Saved queries store definitions and columns, never result-view tokens.
No periodic heavy query or new preparation dialog.

The relevant PostgreSQL semantics are documented in its
[snapshot functions](https://www.postgresql.org/docs/16/functions-info.html).
Verify support against the deployed version. These semantics are a design basis,
not evidence that the implementation or its performance has passed.

## 6. Safe migration, retention and historical limits

Use the next free migration after current schema 24. Add the completion table
and its narrow indexes; do not alter old migration checksums or rewrite the event
table. Preserve lock/statement deadlines, the compatibility window, rollback
rules, storage-transition guard and production preflight.

Test fresh install, populated-schema upgrade, interrupted migration and retry,
concurrent startup, mixed readers/writers, backup and restore. Old writers keep
their existing event path; events without completion evidence show null. Wire
fields must be optional where older peers omit them and validated when supplied.
Do not add another deployment switch or change the user's UI recording setting.

Completion data is independent of recordings and current project rows. Deleting
a project or expiring a recording cannot erase an event's result.

Keep cleanup with the existing event retention/maintenance owner:

- For fully confirmed receipts, track their latest **database ingestion**
  timestamp as constant-size state. A completion becomes a safe cleanup candidate
  only after all of its events are physically gone. The oldest retained event
  timestamp can provide a conservative global frontier using the existing time
  index; it may retain a completion longer, never delete it too early.
- Do not substitute the run-finished time or the current retention setting for
  proof of deletion. Retention can change while deletion is still catching up.
- Resolve a bounded set of unconfirmed receipt IDs using the existing unique
  operation-ID index, with small maintenance batches. If absence/settlement cannot
  be proved, retain and count the unresolved metadata rather than guess, spin,
  or launch a full event-table scan.
- Public terminal facts stay immutable; optional cleanup bookkeeping may be
  updated separately without changing the outcome-view contract.
- Prove cleanup progress, byte bounds and safety under lost acknowledgements,
  long runs spanning retention, policy changes and partial deletion. An unresolved
  cleanup backlog is reported as an operational limit, not called fixed.
- Restore data together or clear the domain together through the existing
  supervised restore. Drop pending dispatcher state on restore/replacement.
  Do not introduce a new global database-generation protocol.

Historical backfill is not a release prerequisite. Events from runs completed
before the feature may have no reliable result/duration. Do not infer it from
names, a nearby timestamp, recording availability or a reused correlation ID.
Do not relabel an older session timer as the new canonical duration. Any later
backfill needs exact evidence and a separately reviewed scope.

## 7. UI and failure behavior

Update the shared contract, response decoder and web controller together.

- Offer both columns and condition fields without discovery. Match the existing
  accessible success/error/warning colors; unknown values remain neutral.
- Run time uses the common duration format; its conditions and CSV use explicit
  numeric milliseconds. Result filters use labels backed by stable enum values.
- Preserve current saved-query defaults, field removal, stale-response rejection,
  close/reopen state, keyboard behavior and export preloader.
- Changing columns or loading a query cannot display stale outcome metadata from
  another root or a replaced response.
- A fresh query shows later results. Logging/finalization failure must not change
  graph outputs, run success, recording behavior, endpoint status or cancellation.
- Diagnostics distinguish unknown completion, conflicting evidence, queue
  saturation and failed persistence without logging event payloads or credentials.

## 8. Validation and performance gates

Implement in reviewable order: characterization and root snapshot; additive
schema/store; runtime adapters and bounded dispatcher; typed querying/outcome
view; UI/CSV; retention/restore; focused qualification and documentation.

### Correctness coverage

| Owner | Required checks |
| --- | --- |
| Core / Run Activity | Exact root timing, async tails, caught child errors, excluded versus empty output, Stop/abort cleanup, stale timing update, reused processor, legacy/replay fallback. |
| Runtime adapters | Endpoint, web-app, schedule, Evaluation and ordinary Server editor; recording off; disabled event node has no completion SQL; no debug observer; transport failure after graph success; release before metadata retry. |
| PostgreSQL | Identical/conflicting completion retries, concurrent roots, result before/after event visibility, unknown acknowledgements, null/numeric filters, grouped/distinct values, retention and restore. |
| Query lifetime | Completion transaction held across pages, outcome token mismatch/expiry/size, Previous and CSV reuse, fresh query sees new outcome, unchanged ordinary query path. |
| Browser | Late Successful/Failed/No final result, duration matches Run Activity, conditions/columns, saved query reload, CSV, cancellation and stale-response protection. |

Extend the existing focused Core/App, `workflow-events*.test.ts`, managed
PostgreSQL and `workflow-events.spec.ts` suites. Do not duplicate every end-to-end
flow at every layer or replace deterministic barriers with sleeps.

Run affected package builds/type checks, import-boundary and documentation-link
checks. The required UI gate uses the repo runner with
`PLAYWRIGHT_HEADLESS=1`, `PLAYWRIGHT_SLOW_MO=0`, targeting relevant specs.

### Endpoint performance is a release gate, not an architectural assertion

Use the **current runtime with this feature absent** as the baseline, including
the current event node and adaptive workers. Do not compare to a pre-isolation
version or spend the old 10/25/50-ms event-append budget a second time.

Structural requirements:

- No additional SQL round trip, index update, link row or transaction per event.
- No completion SQL/HTTP/retry awaited by endpoint delivery or worker release.
- No pools, completion tasks or polling for runs without eligible events.
- Same concurrency limit, worker lifecycle, body-memory/cancellation bounds,
  Kubernetes resource envelope and pod policy.
- Dispatcher memory includes in-flight work and retries; idle workers and finished
  graph/recording buffers are not retained by queued closures.

Run a fixed, interleaved before/after study in the actual Linux image and matched
deployment-sized limits. Reuse fixtures and the existing workload harness:

1. No-event endpoint, analytics idle.
2. The same endpoint while the allowed query slot uses the new outcome filters
   and grouped/distinct queries on representative retained data.
3. Matched 1- and 10-event runs; a separate 100-event burst for cumulative cost.
4. Completion bursts and temporarily slow/unavailable PostgreSQL, including
   cancellation, worker retirement and bounded shutdown.

Measure endpoint p50/p95/p99, throughput/errors, worker-release time, event append
latency/receipt counts, metadata availability lag, queue/connection peaks,
container RSS and PostgreSQL CPU/IO. Separate cold worker growth from warm
execution and keep load-generator effects out of server memory claims.

Keep the existing 1/3/3-ms no-event ceilings as hard outer limits. Compare the
new feature's **incremental** latency against the current baseline for eventful
runs too; the older initial event-write allowance is not a new allowance.
Investigate repeatable slowdowns even below a ceiling. Missing metadata/queue
drops under healthy representative load are also failures, not hidden behind
successful HTTP responses.

A dedicated read pool is not CPU/IO isolation. If joins or finalization contend
with serving, improve the query or reduce background work before release; do
not raise endpoint latency budgets, change exact counts, weaken safeguards or
increase pod resources to obtain a pass.

Use three fixed interleaved pairs and the existing sample sizes as the first
qualification, targeting under 30 minutes excluding fixture/image preparation.
Separate normal-load latency from maximum-throughput stress: record achieved rate
and load-generator scheduling lag, and do not classify an offered rate that the
unchanged baseline cannot sustain as normal load. Keep all latency limits intact.
Use a focused lower-rate check for a saturated workload family rather than
rerunning unrelated families. Retain the saturation measurements and report
capacity limits separately.
Do not rerun unrelated million-row or isolation studies. If confidence is
insufficient, mark the gate inconclusive and identify one bounded next experiment.
Source review alone cannot establish no production slowdown.

The normal release still needs migration/compatibility, exact-image staging and
production preflight. Record local and hosted evidence separately; no deployment
or performance run is authorized by writing this plan.

## Completion checklist

- [x] Characterized graph classification, exact timing and abort-to-settlement.
- [x] One canonical snapshot reaches Run Activity and every Server adapter.
- [x] Existing append SQL/receipts/metadata remain unchanged.
- [x] Bounded completion work cannot delay worker release or break the workflow (unit and PostgreSQL adapter checks; loaded Linux blocked-completion and shutdown checks passed on 2 December).
- [x] All typed query/column/saved-query/CSV paths handle known and unknown values.
- [x] Outcome values remain coherent during pagination/export.
- [x] Migration, mixed peers, safe cleanup and supervised restore verified.
- [x] Performance qualification closed: no-event, one-event, query-pressure and outage checks passed; the user accepted the measured ten-event latency deviation on 2 December.
- [x] Developer/user docs explain root scope, milliseconds, event counts, fresh
      queries, historical limits and operationally unresolved metadata.

Implementation is complete. The previously completed Workflow events UI is preserved.
Fresh verification passed all 12 browser cases with the real PostgreSQL fixture,
including migration rollback/retry, concurrent startup, immutable events, active
transaction outcome views, logical-restore identity, retention, saved queries and
CSV. Focused API, debugger, activity and web tests also passed.

The first Linux run preserved its saturation measurements in
`artifacts/workflow-event-run-outcomes/linux-saturation.json`. It did not qualify
normal latency: unrestricted traffic produced large and inconsistent tails, and
its control connection expired before collecting final counters. The harness
now closes control connections explicitly, supports this host's cgroup-v1 memory
counter and records generator scheduling lag. Normal-load qualification was
stopped with the gate open by request; these preliminary runs do not establish
production performance.


### Recorded study setup (before the follow-up review)

The study image is `sha256:8050f68f71ea79cda8fc3004e06b52472fdca1719b514c3827186cb223b801b5`.
The baseline is the immutable `e27de8993` archive image
`sha256:e7d8e7a0c8f95c981c103777990e7925f94091c6464f564c1cc3fcb89b4c0780`.
Both keep the existing adaptive supervisor with maximum 16, within 2 CPU / 4 GiB.
PostgreSQL has 2 CPU / 1 GiB and the separate Linux load client has 1 CPU / 1 GiB.
No Kubernetes requests, scaling rules, application concurrency values or timeout
budgets change. This Docker host uses cgroup v1; the harness supports v1 and v2.

Normal cases use 1,000 measured requests per member, three interleaved pairs,
50 requests/second for zero or one event and 20 requests/second for ten events.
Each member first runs real short workflows to prepare four workers, then warms
100 requests in the same load client. This separates cold process/client startup
from steady-state latency; the ceiling burst still exercises on-demand growth.
The harness records scheduling lag and rejects an offered rate the baseline or
candidate cannot sustain. The event-heavy 50-request/second trial was overloaded
even on the unchanged baseline and is retained as diagnostic evidence.

The focused prepared-worker, one-event trial passed: incremental p50 +0.143 ms,
p95 +0.570 ms, p99 +0.804 ms. Its 1,100 acknowledged events all have completion
metadata; both pools returned to one worker. This is a calibration receipt, not
the final three-pair result. The interrupted full study is retained in the ignored
`artifacts/workflow-event-run-outcomes/linux-qualified.json`; it is not a PASS receipt.

The completion writer now batches at most 16 summaries with at most 50 ms
collection delay. SQL still preserves each root's immutable outcome and detects
conflicting retries; unrelated valid summaries survive a conflicting entry.
This reduces extra commit/connection work without changing any event INSERT.
Retention removes at most 10,000 eligible results per pass, matching the existing
event-deletion row budget, and rotates indexed unknown-receipt probes.

The verification also covers the three reporting callbacks (`graphFinish`,
`done`, `finish`): their failure cannot rewrite the graph outcome. Delivery errors
still follow the existing execution behavior.


### Performance gate disposition - 1 December 2026

At the user's explicit request, the performance gate is **open**, not passed.
Further benchmarking, runner provisioning and deployment remain deferred.
The implementation is ready for review; this document does not authorize rollout.

The local Windows/Docker measurements cannot resolve the requested 1/3/3-ms
incremental latency limits reliably. A control comparison sent both members to
the same unchanged baseline runtime, with the same clients and resources. Its
three paired p99 differences were +72.913, -136.953 and -659.855 ms. This proves
that the local measurement can exceed the budget without any code change. It
does not prove that this feature meets the budget, nor establish a regression.
The receipt is `artifacts/workflow-event-run-outcomes/linux-control.json`.

The local study also found harness limitations: cgroup-v1 counters, a stale HTTP
control connection, bulk fixture setup exceeding its statement budget, and
warm workers being insufficiently prepared. The harness now supports both cgroup
versions, closes control connections, seeds in bounded batches, warms each client
and uses real short workflows to prepare workers. Observation windows and
application deadlines were not shortened. An automatic frontend build was also
observed consuming over one CPU and 7 GiB; subsequent checks waited for it to end.

To close this gate, run the committed harness on a quiet Linux runner with the
recorded resource limits, three fixed pairs, query pressure and failure checks.
The final case set must establish: latency limits, all acknowledged events and
healthy completions, release while completion SQL is blocked, bounded shutdown,
and return to one idle worker. The full loaded Linux failure/shutdown sequence
was not reached in the interrupted local study. Keep that limitation explicit.

Fresh completed correctness receipts include: 12 headless browser cases against
the real PostgreSQL API; migration 24-to-25 rollback/retry and concurrent startup;
23-to-25 non-superuser release-schema verification; native outcome snapshots,
batched immutable retries, retention, restore and actual editor/isolated adapters;
Core reporting-failure/abort timing; and App activity/replay compatibility.
A new API test is registered in the standard CI manifest.


Final local checks after cleanup passed: the default API manifest covers 172
default and 8 Kubernetes tests; 67 release/sharding contract assertions; 51
executor/managed-debugger checks; test-style, import/editor/runtime boundaries,
changed-file formatting and local documentation links. The existing 12-case
browser/real-PostgreSQL receipt remains authoritative for UI behavior; a final
focused browser pass also passed against the rebuilt frontend. No commit, push
or deployment was performed in this implementation turn.


### Follow-up correctness review - 1 December 2026

The review corrected three completion-lifecycle gaps without changing event
writes or workflow execution:

- Canonicalize accepted receipt timestamps to six fractional digits before
  choosing the latest receipt. Preserve the returned timestamp and all available
  microseconds; mixed millisecond/microsecond receipts cannot invert the bound.
- A closed editor transport rejects new appends and cannot recreate a completion
  queue after a late accepted append settles. That accepted append still keeps
  its original acknowledgement.
- Start the 30-second completion deadline at enqueue, including queue waiting.
  Expired entries do not discard fresh entries sharing a batch. Active work
  remains counted until physical settlement, even after cancellation.

The shared queue now has one array-based sender contract for both single-message
editor delivery and API batches, rather than separate scalar and batch senders.
Regression checks cover these gaps and cancellation while a send is settling.
The production performance gate remains open; no benchmark or deployment was
restarted for this review.

Review validation passed:

- All 12 completion lifecycle tests, including the four new regressions.
- Focused API query/settings/internal-route tests and all 13 web query/CSV tests.
- API and executor builds, plus the web Workflow events type check.
- Disposable PostgreSQL migration, root outcomes, immutable retries, native
  snapshot paging, cancellation, retention and backup/restore checks, with all
  12 headless `workflow-events.spec.ts` cases against the rebuilt frontend.
- Import boundaries, local documentation links, touched-code formatting and
  `git diff --check`.

This verifies correctness for the exercised paths, not production latency or
loaded shutdown qualification. Those remain in the open performance gate above.

### Implementation-completion audit - 1 December 2026

Rechecked the non-performance requirements against Core, ordinary and isolated
Server execution, the shared endpoint/web-app/schedule/Evaluation runtime policy,
schema and retention, query snapshots, saved queries, CSV and Run Activity.
One missing lifecycle reset was corrected: starting another run on the same
processor must clear the prior completion and start time. The reset now belongs
to the shared execution-identity initializer, including replay. A failure before
the new start boundary therefore has null duration rather than elapsed time
measured from the prior run.

Both regressions failed before the fix and passed afterward. The focused Core
lifecycle, asynchronous-branch, characterization and replay/reuse suites passed
all 215 tests. No additional feature implementation remains in the revised scope.
The performance and loaded-failure/shutdown qualification gate remains open, and
normal exact-image staging and production preflight are still required for rollout.

After this reset fix, Core, Node, API and executor builds passed, as did all 14
completion/debugger-policy tests and all 12 browser cases with the disposable
PostgreSQL integration suite. Documentation links, formatting and whitespace
checks passed. No benchmark, commit, push or deployment was performed.

### Adjacent timing review - 1 December 2026

The managed-debugger settled/timing handoff could outlive its own projection.
A synchronous reset in a settled-event subscriber caused an exception; selecting
another run allowed the old timing update to follow the newly displayed run.
Both cases were reproduced before the fix. The existing projection revision now
fences both parts of the handoff, with an unchanged-view control case ensuring
valid timing still arrives.

The full editor type check also exposed two integration omissions: the new
completion event was absent from the exhaustive lifecycle map, and the shared
duration formatter was outside the composite TypeScript project's file list.
Both are corrected. Completion remains observational: existing owners still
decide resource settlement and cancellation. No database, endpoint execution,
timeout or performance-gate policy changes are part of these fixes.

Validation passed: all 95 focused editor coordination, activity, subscription and
managed-debugger tests; the full editor TypeScript check; and the two headless
managed-debugger browser scenarios for reconnect and shared selection against
the rebuilt frontend. Returning to a previously selected run retains its timing.
Import boundaries, changed-file formatting, documentation links and whitespace
checks also passed. The performance gate remains open; no benchmark was run.

### Test quality review - 1 December 2026

- Replaced assertions inside contained diagnostic callbacks with assertions on
  the collected reports after queue settlement. Covered recovery, retry
  exhaustion and permanent failures in one scenario table, including cleanup
  when diagnostic observers throw.
- Strengthened the existing Core reuse test with an exact controlled clock,
  delayed reads and zero duration. Existing async success/failure cases now
  assert root completion before and after their tail settles; no duplicate graph
  fixtures were added. Deferred unit checks have bounded test timeouts/cleanup.
- Moved the native snapshot's initial query inside the pending completion
  transaction, retaining its savepoint. This now tests active-transaction
  visibility rather than only a transaction started after the view.
- Removed redundant database-level malformed-input checks; fast unit tests own
  typed fields and token identity, expiry, bounds and invalid snapshot cases.
- Expanded the existing activity case to reject active, foreign, child and
  invalid timing updates. CSV coverage now includes a zero duration. Browser
  fixtures preserve terminal-result immutability with separate run identities.

Passed: 159 Core checks, 95 editor checks, 28 API checks, 13 web query/CSV checks,
the disposable PostgreSQL integration suite and the focused headless run-outcome
browser scenario. The full editor type check and test-style checks also passed.
Production implementation and safeguards are unchanged. The performance gate
remains open; no performance measurements or deployment were run.

### Comparison audit against e27de8993 - 1 December 2026

The prior correctness receipts remain valid for their exercised cases, but the
comparison reproduced an additional gap, corrected in the follow-up below.
`WorkflowEventStore.completeRuns` checked cancellation/deadline before its awaited
`set_config` query, then started INSERT without rechecking. When cancellation or
expiry occurred during that setup query, a new metadata INSERT still started. The
existing event-append path rechecks both boundaries after the same setup step.

A deterministic, local pool-adapter probe produced zero post-boundary INSERTs
for append and one for completion, for both cancellation and expired deadline.
The cancelled completion eventually rejects, but only after sending the write;
the expired completion can resolve successfully. The probe is retained at
`artifacts/workflow-event-run-outcomes/review-completion-boundaries.ts`.
No real database or production resources were touched by this probe.

This did not replay a workflow or change its result, but it violated the new
completion writer's cancellation/deadline contract. Follow-up requirements:

- [x] Recheck the original signal and remaining deadline after awaited setup and
  before subsequent completion SQL; preserve actual settlement of dispatched SQL.
- [x] Add regression coverage for cancellation and expiry during setup, including
  the duplicate-completion acknowledgement path.

Allowing already-admitted work to settle when admission closes is intentional
and is not classified as a defect. The comparison audit did not modify production
code. The performance and loaded-failure/shutdown gates remain open; no new
performance study or deployment was run.

### Completion cancellation and deadline fix - 1 December 2026

The completion writer now checks cancellation and the original three-second
deadline before statement-timeout setup and again after it settles. The INSERT
and any duplicate acknowledgement lookup each pass this boundary. The lookup's
statement timeout is capped by the remaining original budget and the existing
two-second statement limit; it does not receive a fresh deadline.

Dispatched SQL is still awaited. Its connection, completion slot, shared writer
slot and byte accounting remain owned until settlement, even after cancellation
or expiry. Closing admission still allows admitted work to settle; it is not
treated as cancellation. Batch size, queue limits, retries, recording and
workflow-result semantics are unchanged.

Five deterministic regressions failed before this fix and passed afterward:
cancellation and deadline expiry during initial setup and during a duplicate
INSERT, plus the remaining-budget calculation before duplicate lookup. Deferred
SQL barriers prove that cancellation cannot release active work early. These
tests use a controlled clock and do not shorten production timeouts.

Validation passed: all 33 focused API tests, the API build and the disposable
PostgreSQL integration suite, including schema-25 migration/retry, immutable
completion retries, snapshot visibility, cancellation, retention and backup/
restore checks. Changed-code formatting, test-style, documentation links and
diff whitespace checks also passed. The performance and loaded-failure/shutdown
gates remain open; no benchmark or deployment was run.

### Commit preparation - 2 December 2026

The full source gate identified four unreviewed cross-workspace imports in the
new completion, outcome-view and duration owners. These deliberately use the
existing shared-source build convention: the API compiles the shared files into
its own output and the editor bundles them. The shared package does not publish
standalone runtime JavaScript. Their exact source/specifier pairs are now reviewed
in the import inventory; no broad allowance or runtime behavior was changed.

Final commit checks passed: the full root `test:style` gate (including package
install state, file-tree/import boundaries, generated Graph Builder assets and
CI contracts), root `prettier:check`, and formatting of all changed code. The
passing correctness, package-build and headless browser receipts above are
retained for their unchanged inputs; no application behavior changed during
commit preparation. The performance and loaded Linux failure/shutdown gates
remain open. No benchmark, runner provisioning, push or deployment was run.

### Controlled GCP qualification - 2 December 2026

The user authorized one temporary GCP qualification within USD 5 and three
hours. The candidate is commit `7b77c26aa77c3a7e39a11e33a997c55a727446e9`, image
`sha256:ee6854a4e35ae6120f9ed1f7501196ec3c6634c8368ee7080b65858de9ee0638`;
the baseline remains `e27de8993` and its recorded immutable image above.

The isolated `n2-standard-8` host in `us-central1-a` had no service account or
swap. Application containers retained 2 CPU / 4 GiB, PostgreSQL 2 CPU / 1 GiB and
the load client 1 CPU / 1 GiB. It used synthetic data and had a provider-side
automatic deletion deadline before the authorized three-hour limit. This is a
comparison of the packaged supervisor/session/store through the harness HTTP
endpoint, not a GKE ingress or complete production-route acceptance test.

The initial host Node 18 setup exited before measurements. It was preserved and
cleaned up; subsequent work uses checksum-verified Node 24.22.1, matching the
application image. No application timeout or safety window was changed.

The initial three-round control completed all 18,000 measured requests without
errors. Zero/one-event timing was stable, but one ten-event p99 difference was
-18.804 ms. A control must reject large differences in either direction: the
old one-sided comparison could incorrectly accept a large apparent improvement.
The harness now checks absolute differences for same-target controls while
retaining the one-sided incremental budget for baseline/candidate comparisons.
Its `--self-test` covers both directions, the exact threshold, bounded sample
sizes and rejection of invalid outage modes before Docker fixture creation.

A bounded `--count` option (1,000–4,000; default unchanged) supports a focused
larger control for ten-event runs. The rate, resource limits, request deadlines
and observation windows remain unchanged. Evidence is retained under
`artifacts/workflow-event-run-outcomes/gcp-20261202/`.

The first 5,000-request follow-up exceeded the harness's existing 240-second
Docker-command deadline before completing a pair. Its evidence is retained;
that deadline was not enlarged. The count/rate validation now reserves 35
seconds of setup headroom within that bound and rejects oversized combinations
before creating fixtures. The corrected follow-up used 4,000 requests at 20/s.

That same-code follow-up still differed at p99 by **+8.739 ms** (28.223 versus
36.962 ms), with zero request failures. Further ten-event repetitions were
stopped after the completed pair; the subsequent in-progress synthetic load
was stopped and its fixture cleaned up. This does not establish a regression
in the new feature, but it cannot establish the 3-ms incremental limit either.
The original control's raw `passed: true` predates the symmetric-control fix;
the retained analysis correctly marks its timing stability as failed.

The candidate comparison for the stable families completed three pairs each,
1,000 measured requests per member at 50 requests/second, with the offered rate
sustained and all 1/3/3-ms incremental budgets met:

| Workload | Largest observed added p99 |
| --- | --- |
| No events | +0.061 ms |
| One event per run | +0.362 ms |
| No-event runs during outcome-query pressure | +0.255 ms |

These are observed differences, not statistical upper confidence bounds.
All 18,000 measured requests in those comparisons succeeded. All 6,568 expected
candidate events and 3,400 eligible root completions were present. A separate
shutdown acknowledgement was also verified after shutdown. Completion visibility
lag was about 32/52/100 ms at p50/p95/p99; endpoint delivery does not await it.

Loaded reliability checks also passed: a 32-request, 100-events-per-run burst
had no failures; the admission-ceiling test returned only expected HTTP 429s;
blocked completion SQL did not retain foreground work; and shutdown during a
blocked write exited successfully in 4.244 seconds without OOM. The small
100-event burst's median increased by 16.683 ms in this observation. It is a
capacity/reliability check, not a statistically qualified latency comparison.
Complete PostgreSQL outage was not exercised by this GCP harness.

Both pools returned to one ready worker after the unchanged 35-second
observation. Sampled candidate cgroup memory peaked at about 1.38 GiB and settled
at 311 MiB, within the unchanged 4-GiB bound; these are sampled values, not a
kernel high-water measurement. No application implementation, timeout,
concurrency setting, Kubernetes resource request or scaling policy changed.

**The full performance gate remains open.** The stable subset and exercised
failure/shutdown checks passed; the actual ten-event baseline/candidate
comparison and complete database-outage coverage remain outstanding. Normal
exact-image staging and production preflight also remain separate release gates.

On 2 December the user explicitly accepted the **8.74-ms p99 variation between
identical baseline code**. Further investigation or repetition solely to reduce
that control variation is not required. Record this as an accepted measurement
limitation, preserving the original raw results. The acceptance applies to the
observed baseline variation; it does not supply the missing ten-event candidate
measurement, change the configured runtime safeguards, or close the untested
database-outage check. The general harness defaults remain unchanged.

The VM and its auto-delete boot disk were removed and independently verified
absent at 01:11:52 Tbilisi on 2 December. The VM existed for about 52 minutes;
the provisional cloud-cost estimate is approximately USD 0.40, below the USD 5
limit, not a finalized billing statement. Temporary local SSH keys and bulky
source/image transfer files were deleted. Reports, resource observations,
checksums and cleanup receipts remain in the ignored evidence directory. No
production resources, data or credentials were used, and no deployment ran.

### Targeted ten-event and outage follow-up - 2 December 2026

The user authorized the two remaining checks within the original USD 5 / three-hour
budget. A second temporary VM reuses the same immutable baseline/candidate images,
resource limits, worker policy and timeouts. The earlier accepted same-code noise
is not being re-investigated.

The complete-database-outage check passed. PostgreSQL is stopped after the first
event in a recorded Subgraph run is acknowledged. Its later event returns a
visible logging failure while the graph remains successful. New recorded and
no-event runs also succeed while the test database is down. After the unchanged
35-second observation, there is one ready worker, no retained execution/service
operations, and no active, queued or byte-accounted event writes. Restoring the
same database resumes event/completion persistence; failed events are not replayed.
A second outage during shutdown exits cleanly in 0.588 seconds, and all previously
acknowledged events remain stored. These are preloaded synthetic workflows; this
does not claim that operations requiring unavailable project/database data can run.

The harness's administrative PostgreSQL pool observes expected idle-disconnect
errors during this fault injection, as the application pool already does. This
keeps a fixture-only EventEmitter error from killing the test process. Application
code is unchanged. The outage case is opt-in through `--outage=1 --bursts=0` in
the existing qualification script.

The first three ten-event pairs, 1,000 measured requests per member at 20/s, had
no request failures and retained all 33,000 candidate events and 3,300 completions.
They did not meet the timing gate:

| Pair | Added p50 | Added p95 | Added p99 |
| --- | --- | --- | --- |
| 1 | +1.058 ms | +1.366 ms | +0.674 ms |
| 2 | -0.942 ms | +4.843 ms | +28.990 ms |
| 3 | +0.991 ms | +3.484 ms | +9.490 ms |

No OOM or PostgreSQL CPU throttling was observed; both API containers had some
CPU throttling. Those observations do not establish the cause of the tail spikes.
One bounded larger confirmation used 4,000 requests per member, the same three
pairs and offered rate, and no repeated outage or previously passed workload
families. All 24,000 measured requests succeeded; all 123,000 candidate events
and 12,300 completions were present. Both pools returned to one ready worker.
The unchanged 1/3/3-ms incremental limits were still not met:

| Pair | Added p50 | Added p95 | Added p99 |
| --- | --- | --- | --- |
| 1 | +0.212 ms | -0.595 ms | -2.051 ms |
| 2 | +0.332 ms | +1.363 ms | +21.825 ms |
| 3 | +1.504 ms | +1.649 ms | +6.429 ms |

A separate, explicitly diagnostic-only pair enabled the runtime's existing
phase timings. It did not reproduce the large difference: added p99 was
1.569 ms. Its slow runs spent much of their time in event-append round trips
on both versions. This does not isolate database I/O, IPC scheduling or another
cause, and the instrumented result is not substituted for failed qualification.
No safe application fix was established; production code remains unchanged.

At the end of the follow-up, measured ten-event latency remained the blocker;
complete outage, recovery and shutdown checks had passed. The subsequent user
acceptance below closes that blocker. Further event-append investigation is
optional improvement work, not required to finish this qualification. Raw reports,
exact harnesses and resource observations are under
`artifacts/workflow-event-run-outcomes/gcp-20261202-followup/`. The initial failed
comparisons remain part of that evidence; no latency ceiling was relaxed.

The follow-up VM and boot disk were independently verified absent at 02:02:55
Tbilisi on 2 December. Both cloud runs together are estimated at USD 0.71, not a
final billing statement. Temporary SSH keys and large local transfer files were
removed. Completion of cloud cleanup was within the original three-hour limit.

### Final user acceptance - 2 December 2026

After reviewing the larger comparison, the user explicitly accepted the observed
worst added latency of **1.50 ms median, 1.65 ms p95 and 21.82 ms p99**. The
performance gate is therefore **closed by acceptance of this measured deviation**,
not by claiming compliance with the original 1/3/3-ms limits.

This acceptance applies to candidate commit
`7b77c26aa77c3a7e39a11e33a997c55a727446e9`, image
`sha256:ee6854a4e35ae6120f9ed1f7501196ec3c6634c8368ee7080b65858de9ee0638`,
against baseline `e27de8993`. It does not set a new general latency budget.
Raw failed timing reports, passing correctness/outage evidence and cleanup
receipts remain unchanged. No more performance work is required for this feature
qualification. Normal release, migration and deployment preflight gates remain
separate; this acceptance did not deploy anything.
