# Recording durability

Managed-storage installations enable new durable recording admission by default.
`RIVET_RECORDING_DURABILITY_ENABLED=false` (or `0`) explicitly disables new
admission; an unset/empty value uses the enabled default. Helm, Docker Compose
and the Kubernetes `.env` launcher use the same default and preserve explicit
opt-out. Use the [release procedure](release.md) for changes to recorded data.

## Guarantees and limits

Managed recording traces now support `identity`, `gzip` and Brotli (`br`) in the
existing hash/length descriptor. New managed traces default to Brotli quality 4;
the existing explicit compression setting still overrides the default. Projects
and datasets retain their codecs. Legacy filesystem/SQLite writers reject an
explicit `br` setting, and otherwise preserve their format. Search workers and
playback decode all managed codecs with the same integrity and output-size checks.

Deploy compatible readers before enabling a new codec. Recompression skips every
recording with retained run evidence, compares exact decoded bytes before swapping
only the trace pointer/encoded size, and retires old files through ordinary
reference-checked maintenance. Readers recheck a replaced missing trace once;
input searches re-evaluate a changed source without silently advancing their cursor.

Brotli preparation reserves 32 MiB of transient codec workspace within the
existing shared recording-memory ceiling and releases it after native compression
settles. This is separate from retained input/output accounting. Capacity exhaustion
keeps the existing recording-unavailable behavior; it does not fail a successful
business run. Local 5/32/99 MiB incompressible probes observed up to roughly
22 MiB higher compression peaks than gzip. These probes are not a hard bound on
whole-process RSS or a production latency measurement.

If artifact preparation fails, all started compressors settle before the retained
recording reservation is released. Successful preparations remain concurrent.
The historical converter charges failed reads against its work budget and stops
without advancing past a confirmed unpublished transaction. Its release guard
requires a completed journal for the installed reader release, rather than treating
an expired process lease as proof that a deployment finished.

With managed storage, recording enabled and
`RIVET_RECORDING_DURABILITY_ENABLED=true`, production endpoints, HTTP/WebSocket
web-app actions and API execution sessions allocate a stable recording identity
immediately when metadata capacity is available. The server registers it in
PostgreSQL asynchronously. Graph execution, response delivery and execution
slot release do not wait for registration or outcome writes. Replay serialization
still consumes CPU on the serving thread. Durable run evidence starts when
registration commits. A process crash before that point can leave no entry.

Negotiated hosted Browser/Node editor runs keep their separate pre-invocation
registration protocol; a failed registration there prevents that recorded editor
run. Scheduled graph execution uses asynchronous metadata too, while its existing
occurrence-completion path still awaits replay persistence. Evaluation capture
retains its separate trial protocol. Recording-off and legacy clients retain
their existing behavior.

Execution outcome and replay availability are independent. The actual execution
owner queues its known result before replay persistence. The background writer
waits for registration and outcome handling, never the graph. A lost lease becomes
**outcome unknown**, never a guessed failure. The Node executor owns its lease
even when its browser observer disconnects; the browser cannot override a
Node-owned outcome. Existing web-app/schedule/trial controllers remain the
execution authorities.

Complete replay artifacts use immutable keys and content digests. A bounded
manifest is committed before uploads; an acknowledged handoff means all required
objects are stored and the ready state is committed. Normal publication commits
the recording row, ready flag, available evidence and release of pending bytes
together. A separate ready write on every success would add a synchronous
PostgreSQL commit to each background writer.

If publication fails after upload, the writer checks the committed state and
fingerprint. An already published match succeeds even if the commit reply was
lost. A matching pending upload gets a separate ready receipt, including when
the editor has yet to confirm the outcome. A process can die before either
commit. Recovery therefore selects pending manifests regardless of readiness,
verifies the stored objects and requires a matching confirmed outcome before
publication. It never invokes the graph.

Each managed transaction sends `BEGIN` and both local timeouts together.
The callback runs only after the complete setup succeeds. Staging reads the
bound manifest under lock. Publication locks the same run and token, checks
that the stored manifest is a JSON object and compares the proposed content's
fingerprint without transferring the full manifest again. A missing or null
manifest prevents publication even when the fingerprint matches.

For a new manifest, the managed writer locks the run, binds the replay project
and takes the installation-wide pending-byte advisory lock. Keep acquisition
in its own statement. At READ COMMITTED the following conditional update sees
reservations committed while the writer waited. It checks the total and stores
the manifest in one round trip. An identical retry reuses its reservation.
An over-budget write rolls back with 503 before any upload.

Events still only in recorder memory, a dropped queue item, or bytes lost before
upload cannot be reconstructed. When registration committed, their evidence
remains visible as pending or unavailable. No recording system can infer the result of an external business
side effect from a lost owner. This implementation never automatically reruns a
workflow to produce a replacement recording.

Child captures register after completion, sharing the immutable handoff writer
and an explicit root link. Repeated calls have different capture IDs. Missing
snapshots, serialization, admission or upload confirmation mark root coverage
incomplete when observable. A rejected child capture without a root evidence
handle logs its capture ID and the caller's correlation ID when available.
An owner crash leaves coverage unknown. Child registration happens outside
business execution and cannot enumerate every nested invocation after a crash.
Known incomplete child coverage is committed together with the root's outcome,
so failure of an earlier coverage update cannot hide either. Lease expiry also
preserves an already observed incomplete child capture. When a WebSocket action is still running at the settlement
deadline or shutdown flush, its replay is marked incomplete; the changing recorder
is never serialized as a completed run. The same rule applies to API sessions
and scheduled captures. HTTP web-app response-mapping errors still return an
action error, but do not rewrite a successful graph's stored outcome and make
its replay conflict with its run evidence.
Unfinished capture is withheld even when durable metadata is disabled. Evaluation
runners also honor the session's withheld recorder, retaining their trial error
without publishing a partial replay as complete.

New traces optionally include `graphStart.subgraphTargets`, a string-only
snapshot of external target names resolved for the caller graph. It is display
evidence, not child-execution or access evidence. The existing version-1 trace
envelope, codecs, artifact limits and shared replay-project identity remain
unchanged. Metadata consumes the same capture budget; capacity rejection keeps
its existing unavailable-recording behavior and cannot change a successful
business result. Older traces remain playable with IDs when historical names
are absent.

Socket capture accepts explicit registered process-event names and the existing
named-event prefixes. Non-object JSON frames and JavaScript prototype-property
names are ignored as non-events. They cannot interrupt capture or fabricate
recorded events; a subsequent valid terminal still settles normally.

Evaluations keep their existing durable trial state and Evaluation recording
store, retention and expiry. Their serialized artifact is frozen before writing;
uncertain writes are read back and at most one identical retry is allowed.
Recording failure does not change a successful graph result. Evaluation artifacts
are not duplicated into workflow history or statistics.

## When execution outpaces recording

Published endpoints prioritize live requests over complete replay history.
The execution limit bounds simultaneous runs. Even with healthy storage, clients
that immediately replace each completed request can finish short workflows
faster than the server can save them. Once the [recording limits](#numeric-bounds)
are reached, the server can reject a new capture while preserving the successful
response and any external effects of the run.

After the backlog drains, **Run recordings** can still have gaps.

- If Rivet saved the outcome but rejected the capture, a successful run can
  show **Recording unavailable** with reason `capacity`.
- If the separate metadata queue also filled and neither record was saved,
  the run is absent from history and counts. The request's correlation ID
  in the admission log may be the only trace in Rivet.
- A replay can also be saved without a separate execution-evidence row.
  Check for a playable recording before counting a run as missing.

Draining saves accepted work. It cannot restore a rejected capture. For example,
an appointment can exist even if its booking run is missing. Check the booking
system and correlate the original request with server logs before taking action.
Never repeat a workflow just to recreate its recording.

## Why these additions exist

The extra state answers two different questions: whether a graph's outcome was
observed, and whether its replay is available. A single success/failure flag
cannot describe a successful graph whose recording was lost. The manifest makes
an interrupted upload recoverable; stable IDs and content checks prevent that
recovery from creating a duplicate or publishing different bytes.

This adds no execution scheduler, workflow retries, separate service or new
operator screen. Production requests enqueue bounded background work; the
existing maintenance worker repairs saved handoffs. The Run recordings UI keeps
its normal controls and only adds the status needed to explain an unavailable
replay. Additional mechanisms should demonstrate a failure this design cannot
handle before expanding these responsibilities.

## Storage, history and recovery

Schema **20** adds `workflow_run_evidence`, indexes and the recording-deletion
trigger. Its bounded JSON contains identity snapshots, outcome and artifact
descriptors, not request bodies or full replay contents. Exception details remain
in the private replay; the journal stores a fixed summary. Tokens and manifests
are excluded from history DTOs.

The existing maintenance owner recovers persisted handoffs; it is not an execution
queue. Healthy writes finish their availability notification directly, so normal
traffic does not consume the recovery backlog. Recovery prioritizes pending
handoffs and uses the existing maintenance cadence (five minutes by default).
It stays off startup readiness. No new service, broker or external scheduler is
required.

For a durable endpoint or web-app run the evidence writer owns the availability
notification. If delivery fails, the unnotified row remains eligible for recovery.
Runs without an evidence handle use the direct persistence callback. Most runs
have no matching profile failure, so the managed health store checks for a
matching correlation ID with one read. For a match it locks and rechecks the
current rows in a transaction before updating any failure evidence.

For workflow endpoints, publication still precedes delivery. Once delivery
succeeds, the existing metadata workers can acknowledge several deliveries
with one PostgreSQL update. The first delivery opens a 100 ms collection
window. Only the receipt is delayed. The window occupies neither metadata
worker and a metadata flush closes it immediately. Each evidence owner keeps
at most one batch in flight and one collecting, with up to 128 recording and
project ID pairs each.
When full, the current writer acknowledges its own delivery inline. The same
inline path handles recovery and other execution surfaces. A failed batch
leaves each unacknowledged row eligible for idempotent recovery. Retrying a
notification can only link a pending profile failure to the saved recording.

Shutdown fences new work and drains registration before stopping evidence
heartbeats. The evidence owner waits for outstanding batches. An accepted
recording that finishes later writes its receipt inline so the recording
drain also covers that write before the storage clients close.
`managed-operations.test.ts` covers the registration barrier.

The shared object-reference query protects manifested pending artifacts from
reconciliation and deletion. Explicit deletion locks and closes pending evidence
before queuing blob deletion; deletion of an ordinary recording also updates its
evidence through the trigger. Late writers cannot resurrect a deleted replay.
Source-project deletion retains historical recordings/evidence as before.

Versioned history requests (`includeEvidence=true`) combine playable recordings
with unrepresented attempts using SQL pagination, without downloading replay
blobs. Old clients keep the playable-only contract. Input predicates cannot match
missing payloads, including `not_exists`; the response reports unsearchable
attempts. Known execution telemetry contributes once to statistics; incomplete
telemetry is excluded with an explicit count. Unavailable replay does not imply
unknown execution cost. No historical backfill is needed.

The managed project picker uses the same combined attempt set for project counts
and global totals in one query. An unpublished project with only pending or
unavailable evidence still appears. Publishing a replay replaces its evidence
contribution rather than adding another run; deleting it removes that contribution.
Global totals retain historical runs whose source project has been deleted, even
though those projects no longer appear in the picker. The UI labels these counts
as runs, not playable recordings.

The existing Run recordings UI shows pending/unavailable/unknown states and
prevents opening a nonexistent replay. New protocol registration/readback routes
use existing UI authorization. Executor access remains an exact service-route
allowlist; no general operator or project API access is added.

Editor uploads validate the project and dataset snapshots before changing a
run's outcome. A pending response is reserved for a verified replay awaiting its
executor-owned outcome; an invalid or conflicting retry cannot use an older
ready handoff as proof of success. The browser likewise rejects definitive
validation/authorization/content errors without replaying the upload, while
retaining bounded readback/retry for uncertain writes and transient failures.

## Numeric bounds

Up to two background metadata jobs can be in flight. Each starts on an I/O
turn. Outcomes and child coverage still await their own registration. New
registrations stop at 256 pending metadata jobs so a slow database cannot
consume all execution slots or database connections. Completed captures serialize in
the existing background persistence queue, not in the request or Subgraph callback.
Server recorders share one in-process memory-accounting owner. Active captures,
queued root/child recordings and direct scheduled/Evaluation captures retain
their reservations until disposal or persistence completion. Incoming prepared
editor uploads join the same accounting at the writer. Recording switches and
the Evaluation artifact store remain independent.

The owner admits at most 256 captures/reservations and 256 MiB of estimated data;
each raw capture has a 64 MiB estimate and 100,000-event limit. Each payload
inspection has a 250,000-value limit. Strings and backing buffers are included, aliases are reused
during capture, and settled payloads are rechecked for mutation at queue admission
and again before encoding. A mutated intermediate value cannot enter a blocked
writer queue using its earlier, smaller estimate.
The recheck reads the recorder's current events rather than retaining a second
payload list. Native Map/Set entries, error causes and sparse-array slots are
included; collection inspection does not call user iterators or format error
stacks. Failed processor/socket attachment removes partial listeners and releases
its capture reservation. Unexpected serving-queue admission errors are reported
as rejected recording work; callers release their captures and retain the graph's
known outcome. The low-level queue still rejects uninitialized policy explicitly.
Error classification cannot let a hostile thrown value bypass capture/write
cleanup or replace the original serialization error.
Completed reservations release their estimator rather than allocating a new
empty one. An estimator reuses its traversal stack and clears its payload
references even on failed inspection; it still remeasures mutable data at both
handoff boundaries.

The persistence queue starts jobs in arrival order, one per I/O turn. It can
overlap up to four root captures with accepted evidence handles. Each must retain
at most 1 MiB at admission. The shared memory estimate must be at or below
64 MiB when another write starts alongside it. This lets a run progress during storage
waits while leaving room for encoding and native compression. Each run keeps
its own evidence token, manifest and publication transaction. Independent jobs
can finish in either order. A child, larger capture or job without a durable
root handle waits for exclusive access. Later jobs cannot pass it.

Only the serving backend for the dedicated `execution` profile enables an
upload worker per workflow store. Combined servers and offline migrations
use the ordinary client. The worker runs the S3 SDK for durable trace PUTs.
This keeps signing and request processing off the
event loop that serves endpoint requests. The worker accepts up to four
concurrent transfers of at most 1 MiB of stored bytes each. It copies only the
specified bytes so the writer retains the original for integrity checks and
retries. Larger traces, overflow, projects and datasets use the ordinary client.
Allow for the worker runtime and its connections when sizing execution pods.

Both paths use the same conditional write, storage configuration and deadline.
The writer waits for acknowledgement, verifies an existing object on HTTP 412
and checks the persisted manifest after an uncertain write. Losing the worker
interrupts pending uploads and leaves the ordinary client available for recovery.
Only the evidence writer decides whether to repeat an interrupted upload.

Each additional active job uses an existing queue slot. The count limit remains
one head plus the configured pending writes (64 for deferred captures when
the setting is zero). All jobs retain their byte charges until cleanup.
When a write settles before the next start, request I/O gets a fresh turn.
See [the endpoint comparison](resource-sizing.md#compare-recorded-endpoint-runs-locally)
for measuring service capacity and response latency separately.

When all write slots are occupied, the recording owner can accept up to
128 additional published workflow root captures or 128 MiB of retained inputs
per process, whichever fills first. Short runs can finish several times while
one write is pending. Bounding handoffs by half of each shared budget keeps
one stalled stage from consuming the whole process allowance. The overall
limits still apply across all stages and can cause earlier rejection.
This handoff applies in every execution admission mode. The owner retains
the charged capture and its write inputs.
It holds no HTTP response, execution permit or processor. Each freed slot
goes to the oldest handoff before a new arrival can take it. Increasing the
write limit promotes eligible handoffs immediately. Shrinking the limit
preserves accepted work. Shutdown drains both stages before closing storage.
Other producers use the write queue directly.

During sustained storage failure, preserve live execution and already accepted
captures. Reject the newest recording when the handoff buffer fills or its
charge would exceed the shared memory limit. With metrics enabled, watch
`rivet_workflow_recording_persistence_pending_handoffs` for accumulating work.
Queue rejections increment `rivet_workflow_recording_persistence_dropped_total`
even when the warning is rate limited. For an admitted evidence handle, the
server attempts to record the known execution outcome and mark replay
unavailable. If PostgreSQL is unreachable, the diagnostic can be the only
record of the failed update. When no evidence handle exists, a rejected
published capture still logs the request correlation ID, even with metrics
disabled. Background LLM-profile health notifications for rejected captures
use a single writer with at most 256 outstanding updates, including the active
one. Excess notifications are diagnosed without starting another database
operation. Durable publication retains its own notification and recovery path.

Until durable publication, a process crash can also lose in-memory work.

Only the active [worker transfer turn](hosted-execution-isolation-candidate.md)
can hold an optional root recording allowance. It consumes one reservation
and 32,896 estimated bytes from the shared budget until replaced by exact
credit or released on settlement. Declining the allowance falls back to
exact admission without counting a rejection. The worker still waits for
the API to acknowledge custody before releasing its recording.

Measurement is shared across admission and preparation. Encoding and direct
uploads reserve their working headroom once, for strings, UTF-8 and compression;
re-encoding resets the borrowed writer reservation before a later write.
These are conservative admission estimates, not exact heap/RSS or allocation
limits. Opaque closures/proxies and changes made by unrelated code cannot be
fully measured; garbage collection can retain released allocations temporarily.

Capacity exhaustion discards replay data without cancelling the graph. Known
outcomes and costs remain separate; managed evidence uses its existing capacity
unavailability state and child captures mark coverage incomplete. The v1 replay
payload format, immutable artifacts and retry protocol are unchanged. Compare
large traces as well as mixed workloads when measuring request latency.
Check event-loop delay and p95 alongside replay correctness.
Start timestamps are captured before queuing, so a storage backlog does not
shift a run to a later time. Repeated missing-child notifications coalesce per
root, and a dropped root capture marks availability only after registration.

Registration, the execution outcome and any unavailability update for a
rejected capture share one metadata admission slot while pending. Each write
joins the queue after its predecessor settles, leaving both writers free
for runnable work. Shutdown waits for the last update in each chain, including
work queued after a failure. Independent updates such as missing-child reports
count separately.

| Boundary                                   | Current bound                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Owner lease / renewal                      | 180 seconds / 30 seconds; server owners batch renewals                                                              |
| Upload handle                              | One hour after registration or a valid active-owner renewal/outcome; deletion always fences it                      |
| Metadata / outcome / manifest              | 32 KiB / 4 KiB / 64 KiB database limits; registration input limited to 24 KiB                                       |
| Pending metadata admission                 | Stop new registration at 256 pending chains. Admitted runs can still enqueue their completion                       |
| Deferred raw captures                      | Write queue plus at most 128 published root handoffs or 128 MiB, charged to the same process limits                 |
| Profile health recording notifications     | At most 256 outstanding writes per process. Report excess notifications without starting more database work         |
| Capture/prepared memory admission          | 256 MiB estimated per process; 64 MiB per raw capture; preparation retains its working reservation until settlement |
| Active preparation/verification accounting | 256 MiB per process; existing per-artifact 100 MiB bound remains                                                    |
| Durable pending compressed bytes           | 1 GiB per installation, admitted under a transaction advisory lock                                                  |
| Immutable upload                           | At most three attempts under one 300-second upload deadline; exact keys and bytes only                              |
| Editor upload                              | Existing 24 MiB decoded limit; at most two identical uploads with readback                                          |
| Recovery batch                             | At most ten handoffs; 20-second work-start budget, with separately bounded SQL/blob operations                      |
| Recovery retries                           | At most twelve failures or 24 hours from the prepared/outcome update; exponential backoff up to one hour            |
| Metadata expiry/retention writes           | At most 1,000 rows per policy/pass                                                                                  |
| Deleted/available evidence                 | Trimmed after the upload window and update are at least two days old; normal recording rows remain authoritative    |

Integrity failures and permanent storage permission/client errors close the
handoff rather than repeatedly retrying it. Missing objects may still be an
incomplete upload and get bounded recovery. Unavailable metadata follows existing
recording age/count settings after the late-upload safety window. Pending bytes
cannot be retained indefinitely. These are accounting/admission limits, not hard
whole-process RSS or provider billing caps.

The existing metrics registry exports pending/unavailable attempts, unknown
outcomes, pending bytes and oldest pending age. Labels do not contain run IDs,
project names or payload values. Logs use the existing sanitized recording
diagnostics.
The scrape also exposes estimated recording memory, its limit, retained capture
count and cumulative memory rejections. They are process-local observations,
not measurements of distinct heap objects or whole-process memory.

## Activation and rollback

Once schema 20 and compatible binaries are already installed, enabling the flag
is a configuration-only rolling change. Reuse the exact successful image
qualification and focused flag-validation evidence while their bindings remain
valid; enabling the flag alone does not require rebuilding images, rerunning the
migration or repeating full staging qualification. Keep the Helm setting and
protected CI installation configuration consistent. Verify available durable
evidence as well as protocol capability and healthy Pods after activation.

1. Keep the flag false while applying schema 20 through the maintained migration
   task and rolling all relevant binaries. Chart defaults are 20/20; the existing
   rollback-compatible reader floor remains 17, subject to exact-image evidence.
   When upgrading older binaries, set the opt-out explicitly in Helm values or
   the shared `.env` before the mixed-version rollout; the new default is true.
2. Verify that **all** maintenance, reconciliation and deletion owners understand
   the new reference set. An old GC binary does not know pending manifest keys.
3. Qualify the exact candidate images through the normal staging process, then
   enable the flag on the serving profiles that accept recorded executions.
   Recheck capability negotiation, owner renewal and background recovery.
4. Disabling the flag stops new protocol admission. Existing accepted uploads,
   history reads, finalization and recovery still work. Disabling new recording
   capture likewise does not discard an already accepted durable handoff. Root
   and called-project captures attached to that accepted run can still enter
   the bounded persistence queue; ordinary new captures stay disabled. Existing
   queue count and byte limits continue to apply.
5. Before downgrading the maintenance/GC owner, stop new admission and finish or
   explicitly delete pending handoffs using the maintained recording deletion
   path. Confirm there are no manifested pending/unavailable references:

   ```sql
   SELECT count(*) AS protected_handoffs
   FROM workflow_run_evidence
   WHERE manifest_json IS NOT NULL AND availability IN ('pending', 'unavailable');
   ```

   A nonzero result blocks the GC-owner downgrade. Do not truncate the journal or
   remove blob references to make this check pass. Leave additive schema objects
   installed; normal compatibility/rollback checks still apply.

Historical lost recordings remain lost. Full event journaling is a separate
design, not an implied guarantee of this metadata protocol.

## Local verification

Run the wire-level tests for conditional PUTs, cancellation and worker shutdown
with `yarn workspace @valerypopoff/rivet-studio-server-api test:files src/tests/managed-artifact-transport.test.ts`.

The managed CI lane runs `test:recording-durability-managed` with disposable
PostgreSQL and MinIO. It covers abrupt child-process exit after upload before
the ready flag commits, rollback with a pending receipt, fresh-owner recovery,
shared notification commits, failed receipt recovery, shutdown during a batch,
two writers competing for the last pending bytes, lost acknowledgements
after manifest and publication commits, concurrent publication/deletion,
conflicting content, partial upload and the real API execution route.
The blocked-write check holds registration open across two waves of four
requests, verifies permit release, then fills the remaining handoff slots.
The next run must still succeed. After recovery the first eight replays must
be available and the overflow run must have a successful outcome with
`availability=unavailable` and `reason=capacity`.
`verify-managed-workflow-schema.mjs` checks the real migration and bounded
trigger-install lock contention, including preserved legacy rows.

Focused API, App, executor and hosted-provider tests cover asynchronous registration,
registration failure without blocking production graphs, unknown outcomes, capacity,
immutable retries, legacy compatibility and owner separation. Headless
Playwright covers the actual browser recording protocol, ordinary capture
regressions and unavailable history rows.
The metadata drain also covers follow-up work queued by an earlier job and keeps
processing after a rejected job. Child-coverage fault injection verifies that a
known root failure can still publish its replay.

The normal fixture runs correctness and fault-injection checks, including the
blocked-storage execution test. Extra timing samples are opt-in:

```sh
yarn workspace @valerypopoff/rivet-studio-server-api recording-durability:measure
```

This uses the same disposable fixture with `--measure`. It prints
`LOCAL_DURABILITY_MEASUREMENTS` for equal 512 KiB payloads,
five sequential samples per writer, registration time, recovery time and fixture
peak RSS. These measure storage work, not added run latency. A representative local sample measured median registration around
2.3 ms, ordinary writes around 12 ms and durable writes around 24 ms; a short
recovery pass took 4.4 ms. Fixture peak RSS was about 465 MiB, including the
TypeScript/test runtime. This is a loopback diagnostic with compressible data,
not production load or a strict memory-ceiling proof. Production latency and
backlog behavior must be observed during approved activation.

Measurement mode also prints `LOCAL_EXECUTION_LATENCY`: warmed requests through
the real published route, four at a time, with alternating durability-off/on
blocks in the same process and persistence drains outside the timed windows.
On 2026-11-13, the final 16 samples per mode measured median/p95 **8.3/14.5 ms off** and
**8.2/11.7 ms on**. Four additional requests finished in **8.6–16.5 ms** while
registration was deliberately blocked; all execution slots were released before
unblocking, and all four recordings then became available. Unit faults also
hold outcome writes and reject registration while preserving the graph result.
These checks prove storage is not an execution dependency and showed no slowdown
in this local sample. They do not establish zero CPU cost or production tail
latency under sustained load; background storage still consumes finite resources.
