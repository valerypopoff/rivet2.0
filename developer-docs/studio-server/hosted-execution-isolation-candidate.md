# Hosted execution process candidate

The current worker-lifecycle follow-up and its separate qualification are in
[adaptive execution pools](./adaptive-execution-pools.md). The status and latency
campaign below are the 28 November historical snapshot.

Status at that snapshot: **normal serving composition implemented; local qualification complete with accepted p99 exception; release qualification pending**,
2026-11-28. `server.ts` now selects the shared process runtime for API-owned
endpoints, web-app actions, schedules and hosted Evaluations. Direct adapters
remain available for isolated tests and explicit library callers; there is no
runtime fallback to them after an isolated failure. Production has not been
deployed with this change. See the [completion plan](./hosted-execution-isolation-plan.md)
for the remaining release gates.

The final local image is
`sha256:502e18ffea034d6bc43af01c04cc0448ccfcb7f0018d043172e622cde15b2767`.
Its packaged contracts, Windows process checks, focused tests, maximum-body
pressure checks and required browser journeys passed. An earlier matched
latency screen was invalidated by a direct-runtime recording-writer overflow;
the longer direct diagnostic passed without reproducing it. A subsequent valid
two-pair screen passed the pooled point ceiling, with variable tails; the full
campaign then completed with all 280,000 measured requests and 176,000 readable
recordings, but only 82 of 84 simultaneous latency comparisons passed. The
authorized twenty-pair focused confirmation added 40,000 successful requests
and 88,000 readable recordings on the unchanged image. Its final, stricter
analysis passes 86 of 90 checks: recorded Subgraph p99 upper bounds are
3.245/3.254 ms combined and 3.542/3.540 ms fresh-only. All pooled added-latency
estimates remain below 3 ms, but the strict confidence gate fails. The user
explicitly accepted the reported 3.25-ms combined / 3.54-ms fresh-only p99
bounds on 2026-11-28 and instructed us to finish. Local qualification is complete
with that exception for this exact runtime and measured settings. Strict
reports remain unchanged; all other latency checks and safeguards remain in
force. See the [acceptance decision](./hosted-execution-isolation-qualification.md#accepted-local-qualification-2026-11-28)
and the
[current qualification assessment](./hosted-execution-isolation-qualification.md#closure-assessment)
before interpreting the historical receipts below as release qualification.

## Implemented boundary

`src/hosted-execution/` owns the candidate process supervisor, private IPC
protocol, worker bootstrap, per-root services and execution sessions. It does not
import the experimental thread/process runtimes from `src/scripts/`.
Both the server and independent test harnesses select it through explicit
composition. Node/Desktop continue to use their existing local processor.

One reserved child executes the whole graph, including authored Code and its
intermediate values. Immutable definitions are cached by the resolved revision
key; oversized definitions are used for one root without entering that cache.
Every root receives fresh inputs, environment, context and service capabilities.
Per-root dataset providers are not replaced by an empty worker-local provider.

The API owns runtime-library preparation, native catalog I/O, dataset methods,
reference/subgraph loaders and profile-health operations. Asynchronous loading
establishes the child-local association needed by the synchronous
`getDatasetProvider` hook. The parent captures the accepted request's async
context before dispatching service calls. Cancellation fences new graph-service
calls while retaining bounded recording handoff for the accepted root; terminal
settlement closes that handoff too. Already accepted operations must settle
before releasing the slot. Nothing
automatically retries uncertain writes or executes a failed child on the API.

The protocol validates message envelopes, operation/root IDs and definition
acknowledgements. Duplicate foreground/result messages cannot settle a new root.
Startup and definition preparation have bounded waits; there is no newly added
maximum graph runtime. The endpoint cancellation escalation uses the existing
five-second recording-settlement bound. A failed physical termination leaves
the worker unavailable rather than claiming a usable slot.

A prepared definition must not survive an abandoned start outside the bounded
cache. Cancellation after preparation and definition/start transport or observer
setup failures retire the child through that same guarded settlement path before
releasing its slot. The [adaptive-pool review](./adaptive-execution-pools.md#adjacent-prepared-memory-review)
records the regression cases and real Linux before/after proof for an oversized
uncached definition.
Deliberate cancellation before dispatch also has a distinct retirement cause:
it replenishes the worker without consuming or resetting the crash-replacement
budget. A prior failure keeps its original cause, and guardian/termination
failures remain fenced. See the [repeated-cancellation review](./adaptive-execution-pools.md#repeated-cancellation-review).

The guardian runs independently of authored JavaScript. Windows uses kernel
Job Objects, opened process handles and creation timestamps. Linux workers start
under a native subreaper using pidfds, with a container init above the API.
Current Windows and packaged Linux parent-loss checks include detached native
children and require every owned process to be reaped. Guardian loss fences the
pool; unconfirmed tree settlement cannot release capacity. This is not a native
code sandbox or a promise of recovery after every possible OS/helper failure.

The initial Linux parent-loss probe distinguished executable work from unreaped
processes. With Node as container PID 1, killing the API after the in-Code marker
stopped the busy worker and native descendant, but left both as zombies and
the guardian waiting. The same probe with `docker run --init` reaped all owned
processes. A shell-PID-1 run also passed; it is not a substitute for the
production-shaped Node-PID-1 check. This confirms a reaper requirement for the
candidate. The API image now includes Alpine's `tini` and uses it for direct
startup. Helm's backend/HA commands retain it explicitly; Compose and restored
host rehearsals use Docker's init support. Online editor adoption preserves the
exact admitted old or new launcher, rather than silently stripping the reaper.
The normal server now selects the isolated runtime; these earlier receipts explain
why both the subreaper and container init are required.

The image smoke runs a read-only, non-root init probe. It checks real orphan
reaping, forwarding shutdown to the supervisor without broadcasting it to its
descendants, and preserving child exit status. The final complete image and its
authored-loop parent-loss checks are recorded below. Earlier mounted-runtime
test layers are diagnostic receipts and do not replace that complete-image result.

## Response and recording compatibility

`workflow-response.ts` is authoritative for duration decoration and output
unwrapping. Decoration occurs before `JSON.stringify` in both drivers. This
preserves root Date/Buffer behavior, getters, custom `toJSON` (including
`this.durationMs`), falsy values, own/non-enumerable duration properties, and
serialization failures. The child sends encoded JSON rather than transporting
arbitrary output objects across an IPC clone. Code-runner diagnostic headers
use the child's counters/cache size, not an unused parent runner's counters.

The existing `ExecutionSession` owns graph completion, foreground delivery,
tail work, cost and recorder disposal. The API remains the evidence owner.
For a root recording, the child retains its existing capture reservation,
offers the encoded length, obtains parent memory credit, transfers the exact
encoding and waits for custody acknowledgement. The parent then passes its
`EncodedRecordingCapture` lease into the existing persistence queue. Child
metadata travels with the acknowledged bytes in `capture.accept`; the worker
discards its copy before the existing `capture.end`. The parent releases that
temporary-copy turn, then owns a referenced queue callback in the
accepted-service ledger. Synchronous Code in the worker cannot strand metadata
or prevent that callback from running. Terminal receipt or physical child loss
drains accepted transfers, recovers a missing final release, and waits for queue
work before slot reuse. Request context, cancellation and strict turn ownership
are retained. Private parent/child protocol version 3 rejects mixed runtime
implementations; this changes no stored recording format. The legacy
recorder-shaped callback retains its existing awaited behavior. It does
not decode and re-encode events. Queue rejection, persistence failure,
abandoned transfer and disposal release that lease. The codec, persisted format,
dataset policy and recovery schema are unchanged.

Child recording options come from the earlier serving-runtime snapshot; root
recording options come from the later session snapshot, just as in the direct
driver. Changing recording settings during preparation must not silently bind
both to whichever snapshot was read last. The service-policy regression test
protects this distinction separately from transfer and persistence checks.

Child recording bytes and counts are now charged against the parent's existing
recording budget through a separate, bounded numeric pipe. A child obtains credit
before its capture policy retains more data; the API never blocks waiting for that
pipe. Unconfirmed refunds remain charged until physical worker settlement, and
a child cannot become reusable while retaining a capture credit. This accounts for
recording custody, not arbitrary authored heap allocations or all HTTP/IPC buffers.
Those still require the large-payload and aggregate transport qualification.

The normal subgraph sink also accepts the acknowledged encoded capture directly.
It retains the original recording ID, creation time and immutable project/graph
metadata; it does not deserialize and serialize events again. Custom legacy
callbacks retain their recorder-shaped contract. A real cross-project endpoint
check verifies that the child recording remains readable and named correctly.

The targeted experiment combining final turn release and encoded-child
submission was removed after it failed to establish a useful latency improvement.
That experiment returned the serving protocol to version 2. The later
parent-owned metadata handoff above uses private protocol version 3 and requires
its own qualification. The earlier measurements and preserved
experimental source are described in the
[qualification report](./hosted-execution-isolation-qualification.md#targeted-child-recording-commit).

## Checks and measurement

The focused tests cover message rejection, request-context preservation,
accepted-write settlement, synchronous reference-provider lookup and encoded
capture ownership. The real endpoint fixture compares direct and candidate
responses, persisted recordings, settings/revision changes, early response with
live tail work, admission rejection and cancellation of an actual infinite
Code loop. Expected serialization failures remain failures.

`endpoint-benchmark.ts` runs API and load generator in different processes.
Every direct block starts without a candidate worker. It alternates five pairs,
warms caches, measures first byte/full response and drains physical work and
recording persistence outside the response interval. Drop/failure counters
invalidate a recording measurement. `--calibration` compares direct against
direct to expose harness/order noise. Raw samples are retained with the report.
Point estimates can reject a candidate; this harness does not assert the final
simultaneous-confidence, multi-concurrency or hosted-production performance gate.
When all processes share one constrained container, the generator also shares
that CPU limit; final qualification requires the external generator in the plan.

### Historical candidate verification and failed zero-overhead gate (2026-11-27)

The API build and 87 focused tests passed; the existing Windows SQLite
cache-link replacement test was skipped on that platform. Both required
headless browser checks passed (endpoint background recording/playback and
web-app physical cancellation ownership). On Windows/Node 24.22.3 and
Linux/Node 24.22.1, the real endpoint candidate passed 16 response cases,
fresh settings/publication checks, four durable recordings, child telemetry,
tail ownership/admission and actual infinite-loop cancellation with confirmed
worker exit. These checks do not cover every hosted capability or surface.

The then-final independent-process, recording-disabled campaign used five alternating
pairs and 10,000 observations per path per fixture in a 2-CPU/4-GiB container.
The client measured body completion before JSON decoding and reported decoding
separately. The direct/direct calibration had 1,000 observations per path; it
exposed noise rather than establishing a performance pass. The larger candidate
screen still failed:

| Full response | Direct p50 | Candidate p50 | Direct p95 | Candidate p95 |
| ------------- | ---------: | ------------: | ---------: | ------------: |
| No Code       |   1.154 ms |      1.403 ms |   1.787 ms |      2.224 ms |
| Trivial Code  |   1.371 ms |      1.832 ms |   2.080 ms |      2.936 ms |

Both p99s also increased. Raw data, per-block observations and compiled source
hashes are in `final-measurement-linux.json`; `final-calibration-linux.json`
records the control. Earlier `independent-linux.json` observations included
client decoding in the body-complete interval and are retained as superseded
diagnostics. None of these is a hosted speedup or full capacity qualification.

The recording-enabled diagnostic also failed the latency screen: 1,000 samples
per path gave full-response medians of 2.262 versus 2.724 ms without Code and
2.534 versus 3.325 ms with trivial Code. It verified actual persistence without
recording drops/failures or retained parent capture reservations. Its smaller
sample is not a p99 qualification; evidence is in `final-recordings-linux.json`.
All timings belong to the compiled hashes saved in those reports. The later
child-recording snapshot repair is covered by functional checks, not claimed
as a new performance qualification. The focused capture/service/response set
passed all 25 tests after that repair.

Candidate/execution-source typed lint, documentation links, test-style checks
and API manifest/shard checks passed. The API manifest remains sorted and each
new focused test is selected exactly once. A separate full-file lint of
`storage-backend.ts` still reports five pre-existing findings (one import cycle
and four inline type imports), reproduced against `HEAD`; this change does not
claim that file is lint-clean.

Removing duplicate encoding and using real adapters did not meet the unchanged
latency contract. Do not claim a single remaining cause without stage profiling.
Continuing under a zero-added-latency contract requires reducing the measured
request-path overhead or revisiting where HTTP requests enter the execution
process. Accepting a positive latency budget instead requires an explicit
user decision; it would still not waive the remaining correctness, capacity
and deployment gates.

The user made that decision later on 2026-11-27: accept a small measured latency
increase and finish this process design. The earlier zero-overhead failures remain
valid historical measurements, but are no longer a reason to stop implementation.
They do not permit a larger unmeasured cost or reduced published capacity.
The user separately approved four control workers, as recorded below.

## Completion work after the latency decision

The opt-in `--profile` run collected 500 observations per driver/workload. Its
local stage timings put the combined process boundary/parent work around
0.25–0.28 ms median. Response encoding was only a few microseconds; the Code
fixture additionally used a runtime-library RPC. This is diagnostic attribution,
not a final-source or p99 qualification. Raw observations and compiled hashes
are in `artifacts/hosted-execution-completion-20261127/profile.json`.

Child adapters and the Code engine now live in import leaves. The API-facing
Code runner still supplies the same default library provider and shared caches.
Workers no longer import the API's runtime-library backend through those modules.
A four-worker observation reduced cgroup usage from about 543 to 509 MiB; this
single observation is not a general memory guarantee.

The pool now starts at most four workers concurrently and rejects assignment
until preparation finishes. Replacement waits for confirmed process/tree and
accepted-service settlement, uses 250/500/1000-ms backoff, and stops after three
consecutive failures without a completed root. Startup failure cleans up the
partial pool; drain cancels pending replacement. Warming/fenced capacity is
visible to the pool's health check. Registration-in-flight is also awaited
before retirement chooses who must confirm process exit.

The real recorded-endpoint capacity screen passed 32 simultaneous roots with
256-KiB intermediate values in a 2-CPU/4-GiB container with a 256-MiB reserve.
All 32 recordings were readable, the next request received the existing 429,
and control HTTP remained responsive. Peak cgroup memory was 3,444,318,208 bytes
(about 3.21 GiB). This is a filesystem-backed workload, not complete managed-store,
large-payload, native-library or sustained-load qualification.

Detached native children exposed a separate confirmed gap in process-group
termination. The Linux worker now starts beneath a small native subreaper built
into the API image; pidfds fence signalling, and the helper stays alive until
all descendants have been killed and reaped. The detached-child parent-loss
control failed before this change and passed after it. The outer init remains
necessary to reap the helper itself after API loss. Windows uses unnamed kernel
jobs held by one guardian helper, with kill-on-close and active-process-count
confirmation. Dedicated Windows descendant checks remain part of qualification.

From the repository root with the pinned Node runtime:

```powershell
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:candidate:verify
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:candidate:benchmark --calibration --samples=200 --report=calibration.json
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:candidate:benchmark --samples=2000 --report=comparison.json
# Diagnostic attribution only; these instrumented observations never qualify latency.
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:candidate:benchmark --profile --samples=100 --report=profile.json
# Separate recording campaign; smaller samples are diagnostic only.
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:candidate:benchmark --recordings --samples=200 --report=recordings.json
# Linux image: abrupt API loss after a marker from inside a real busy Code loop,
# with a native descendant. Exit 2 means the full process tree was not reaped.
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:candidate:parent-loss
```

These commands use generated local projects and do not access production.
The parent-loss observer provisions disposable PostgreSQL/MinIO settings before
starting its kill target. In an isolated Linux image without Docker, pass
`--managed-settings=<private file>` for fresh services on the qualification
network (`pg` and `objectstore`); the observer retains cleanup ownership and the
normal 30-second authored-loop and 12-second reaping deadlines. Import settings
domains before initializing their repositories in the killed process.
Keep builds, heavy tests and measurements sequential. The ignored evidence
directory for this implementation is `artifacts/hosted-execution-production-20261127/`.

## Code review corrections (2026-11-27)

The follow-up review fixed several ownership and protocol gaps without activating
the runtime:

- Retirement now wins over a completion arriving before or during it. The active
  run, accepted writes and any transferred recording remain owned until process
  settlement is confirmed; late completions cannot release a permit early.
- Cancellation during definition preparation starts retirement without waiting
  for the definition timeout. Its pending run still waits for confirmed exit.
- RPC IDs remain strictly increasing, but may have gaps after a local serialization
  rejection. Reused/older IDs remain invalid. A success without a foreground
  result is rejected rather than leaving an HTTP request unanswered.
- The supervisor binds the resolved revision and grants capabilities. Callers
  no longer duplicate a revision key or send placeholder capability objects.
- Encoded recordings expose an immutable receipt; their bytes are private to the
  memory owner, so replacing payload/length cannot bypass its reservation.
  Persistence reserves the existing standalone-upload allowance for UTF-8 and
  codec buffers; it does not borrow the smaller raw-recorder allowance after
  the raw events have been released in the child. Unicode and low-budget checks
  verify rejection before persistence buffers are allocated.
- Guardian disconnect, exit and transport failure fence new admission and service
  calls, and request termination of the known primary process. Unconfirmed tree settlement remains
  quarantined. This is containment, not automatic guardian recovery or a substitute
  for the complete descendant qualification.
- A failed/missing capture handoff explicitly marks the recording unavailable
  while preserving the known execution outcome. The unavailable write is still
  attempted if the outcome write fails; ownership is released after these attempts.

Deterministic lifecycle tests control process-exit confirmation and accepted-write
completion separately. They cover both completion/retirement orderings, missing
foreground output, RPC gaps/duplicates, definition cancellation and guardian
loss/close acknowledgements. These tests do not pretend to prove OS tree cleanup.
The earlier timing reports remain historical evidence, not performance
qualification for the reviewed code.

Review receipts are under `artifacts/hosted-execution-review-20261127/`. The
broader execution/evidence regression run passed 96 tests; after the final
Unicode reservation fix, the 17 memory tests passed separately. A real Linux
probe killed the guardian after an in-Code marker: the primary worker exited,
new admission was fenced, and unconfirmed tree ownership was retained. That
containment result does not close the remaining recovery gates. The subsequent
init integration and its distinct parent-loss checks are described above.

The fast checks are selected in the normal API manifest. To run them directly:

```powershell
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/hosted-execution-worker.test.ts src/tests/hosted-execution-services.test.ts src/tests/recording-memory.test.ts src/tests/recording-durability.test.ts src/tests/workflow-response.test.ts
```

## Completion work (27 November 2026)

The approved control-side capacity is four workers. A full pool returns a typed
503 with `Retry-After: 1` before execution preparation or evidence admission.
Published admission retains its own configured limit. A local real-route check
accepted four concurrent latest runs, rejected the fifth, kept the catalog
responsive and verified all four recordings. A separate 32-worker published
check verified 32 recordings at about 3.18 GiB peak in a 2-CPU/4-GiB container.
Those checks predate the remaining consumer integrations and do not qualify the
final source, managed stores or a complete control deployment with its editor.

Raw recorder credits now share the parent budget for both bytes and capture
counts; outbound IPC buffers share a bounded transport budget until the actual
write completes. A capture's credit is not refunded on an unconfirmed worker
exit. Durable execution leases retain one slot across explicit sequential
target/evaluator roots and never replay a failed root automatically.

The worker has separate output contracts: scheduled runs do not JSON-encode
unused outputs, evaluations validate portable outputs inside the worker, and
HTTP responses retain encoding in the worker. Shared session code owns terminal
and evidence handling. Scheduled and Evaluation adapters accept the prepared
lease, and their queue owners can reserve before claiming, leaving work queued
when capacity is unavailable.

Debugger controls use a small processor-control interface. Node/Desktop keep
their real GraphProcessor; the hosted observer transports already-sanitized
messages and retains prompt callbacks in the child. Web-app adapters preserve
the existing action context, state mapping and browser storage; the gateway
still owns durable acceptance, cancellation and physical-completion notification.
The normal server source now selects this runtime. These changes remain subject
to their final consumer, packaged-image and release gates; they are not a claim
that the running production deployment has changed.

Workers send a minimal bootstrap handshake before loading runtime packages.
Only after OS ownership is registered does the parent authorize loading the
worker (including the source compiler in development). Linux builds compile
the small native owner with `cc`; packaged images supply their own compiled
owner. The CI artifact restore explicitly restores its executable mode.

The control pool admits four runs, but starts only one worker. A combined
development server with published admission disabled shares those four slots
across its URLs. With published admission enabled, published roots have their
own pool at the configured limit. Confirmed work grows each pool toward demand
plus one spare, with two concurrent startups shared across the API process.
Unused admission reservations (including empty durable-job polls) do not start
workers. Surplus available workers retire after a 30-second idle grace; active
or retained durable leases cannot be reaped. Capacity changes do not prewarm
unused slots or interrupt accepted leases. Readiness requires usable capacity
and a healthy owner, not a resident process for every admitted slot. See the
[adaptive-pool policy and measurements](adaptive-execution-pools.md).
Server shutdown closes the execution pool before disposing its callers' stores.

An execution-only profile also uses an explicitly declared capacity when HTTP
admission is disabled, as in the default local Helm chart. The final startup
review fixed a mode-only check that had incorrectly treated this as a missing
capacity and refused startup. Unconfigured combined development still shares
four control slots; no published count is invented for an unconfigured
execution-only profile. The managed cross-process endpoint fixture now covers
this role and configuration as part of its existing recording/recovery journey.

The existing protected `/metrics` endpoint exposes finite `control`, `published`
or `shared` pool labels: configured capacity, logical reserved slots, running
work, waiting work, leased workers, usable/warming/retiring/fenced workers,
accepted parent operations and pending outbound bytes. Startup and worker-wait
histograms complement lifecycle counts. The legacy `active` snapshot field
still means logical reservations; `running` measures assigned executions.
Lifecycle counters distinguish startup/replacement failures, guardian loss and
capacity rejection. Scraping these values adds no worker polling timer and no
project, request, prompt or credential labels. Recording custody continues to
use the existing recording metrics and budgets.

Final integration review also rejected invalid debugger preload data without
terminating the workflow and moved the response-delivery fault fixture to the
encoded response's actual `send` boundary. A fixture whose owning IPC connection
is already closed exits before constructing storage or execution resources.

Current Windows checks (2026-11-27, Node 24.22.3) passed 170 focused API tests
with one existing SQLite-link platform skip, 22 source-process lifecycle tests
and the same 22 compiled-process tests. Native process contracts verify cwd/
umask and filesystem operations without API effects, function/class/alias values
between nodes, rejected invalid debugger preload, live pool resizing and leases
retained during drain. The real endpoint probe passed all 16 response cases,
fresh settings, publication replacement, root/child recording, CPU-loop
cancellation and replacement without replay. The detached-child parent-loss
probe reported no surviving owned processes. These are local Windows receipts;
they do not substitute for the packaged Linux and production release gates.

The later packaged parent-loss run exposed an exit-observation race: Linux can
return `ESRCH` while reading an already opened `/proc/<pid>/stat`, as well as
`ENOENT` before open. The shared Linux identity reader now handles both forms
of disappearance and still propagates permission/other read errors and malformed
identity data. The guardian also tolerates exit between identity read and signal
delivery, then performs its unchanged process-group settlement check. A missing
leader alone does not authorize capacity release. The probe retains its separate
zombie and fully-reaped outcomes. The failed probe receipt is retained.

The final benchmark enables failure counters explicitly, recognizes labelled
metrics, rejects capture-capacity failures and verifies the retained recording
count after each server block. A faster run that silently lost recordings is
therefore not accepted as latency evidence. Fixture retention covers both warmup
and measured requests. Serving registration is a separate type-only dependency
so storage construction does not import the execution runtime back into itself.

## Final local qualification and remaining release gates

The adjacent lifecycle review found and reproduced a replacement/resize race:
after a worker failed, reducing the pool to one could still leave two live
workers when its old replacement timer fired. Pool resizing now cancels removed
idle slots' pending replacement, and every new launch supersedes the slot's
older timer. The callback also rechecks current capacity and accepted leases.
The real-process contract covers removal during backoff and overlapping shrink/
grow operations, including live worker identity rather than only reported slots.
It also requires a failed worker to be replaced when an accepted durable lease
still owns that slot outside the new steady limit.
This changes no request-path work or published limit and does not cancel a
replacement still needed by an accepted durable lease.
The adjacent review passed the 44 lifecycle/service/recording-memory tests,
source and compiled process contracts, the current Linux image checks below,
and all three headless recording/web-app/debugger browser journeys. The earlier
unexplained browser timeout and Windows deployment-helper failures remain
historical unresolved observations, not fixes attributed to this pool change.

The heavier 32-root, 1-MiB intermediate-value qualification exposed an actual
regression: the direct driver retained 32 recordings; the first isolated run
retained 27, and an instrumented repeat retained 23. All requests completed and
the 4-GiB container stayed below its memory limit. The shared 256-MiB recording
budget rejected overlapping raw/serialized/IPC copies during `capture.reserve`.
Do not hide this by increasing the budget or count a smaller payload as its fix.
The correction coordinates the temporary serialization/handoff phase across
workers, including child recordings, while retaining concurrent graph execution.
Queued turns are canceled on owner settlement; unrelated accepted writes still
retain the run but do not block another recording's turn. Unclaimed transferred
captures are released after their capture operations settle. The final focused
handoff/worker/memory suite passed 43 tests.

The earlier adjacent-review Linux image (`6076dbc50d8e`, including the resize fix) passed the init/native probes,
process contracts, HTTP/socket web-app parity, 16 endpoint response cases,
root/child recording and detached-parent-loss checks. In separate 2-CPU runs:

| Capacity workload                                                | Recordings retained | Kernel peak memory | Control request |
| ---------------------------------------------------------------- | ------------------- | ------------------ | --------------- |
| Four control workers, 1-GiB container                            | 4 / 4               | 522 MiB            | 5.4 ms          |
| 32 published workers, 1-MiB intermediate values, 4-GiB container | 32 / 32             | 3.39 GiB           | 5.2 ms          |
| 32 CPU-busy published workers, 4-GiB container                   | 32 / 32             | 3.24 GiB           | 288 ms          |

The recording regression is fixed in those workloads without raising the byte
budget, dropping evidence, lowering concurrency or changing timeouts. The control
row measures the API and its workers; it is not a whole-Pod/editor memory result.
These capacity runs are filesystem-backed. Separate managed-store and browser
results follow; neither turns them into a whole-Pod or hosted load measurement.
The adjacent-review receipts are in the ignored
`artifacts/hosted-execution-adjacent-20261127/` directory, including the failed
pre-fix pool reproduction. These are individual observations, not evidence of a
speed or memory improvement over earlier runs.

The timing campaigns used the capture-corrected image (`5086781032af`), before
the final startup-policy and Linux exit-observation corrections. Those corrections
do not change the measured request execution path. The campaigns used five alternating fresh-process pairs
and 10,000 measured requests per driver per workload, plus identical warmup.
The recorder-enabled campaign verified every retained recording and no rejected
captures. Full-response observations, in milliseconds:

| Recording | Workload     | Direct p50 | Isolated p50 | Added p95 | Added p99 |
| --------- | ------------ | ---------- | ------------ | --------- | --------- |
| Off       | No Code      | 1.311      | 1.651        | 0.449     | 0.922     |
| Off       | Trivial Code | 1.595      | 2.235        | 1.195     | 1.763     |
| On        | No Code      | 2.029      | 2.704        | 0.698     | 0.628     |
| On        | Trivial Code | 2.386      | 3.323        | 1.051     | 1.129     |

The median cost remains in the small-increase class the user approved. The
conservative `--max-added-ms=1` screen **did not pass** for the Code tails in
either campaign; do not describe it as passed or promise a universal 1-ms bound.
The smaller direct/direct calibration also varied by roughly 0.32–0.52 ms at p99.
These observations are not simultaneous confidence bounds or hosted/production
measurements. Preserve both failed screen receipts when assessing the release.

A separate instrumented sample (500 requests per path, not acceptance timing)
attributed about 0.46 ms median to the lazy runtime-library preparation round
trip for Code. Its median recording handoff was about 1.11 ms after foreground
execution. That phase includes the bounded begin/reserve/accept/end exchange.
Do not remove fresh library selection or the capture custody acknowledgements to
erase this cost. The uninstrumented observations above remain authoritative for
the measured latency tradeoff.

The current-source managed suites also passed: asynchronous endpoints and hosted
Evaluations (real PostgreSQL claims, fencing, lost acknowledgements, process loss
and terminal evidence), scheduled work (competing claims, queue expiry and CAS),
and published-execution settings (independent processes, missed notifications,
reconnect/restart, database outage and drain preservation). All three required
headless browser journeys passed: async recording playback, web-app physical
ownership, and costs/statistics with the actual debugger transport.
The combined browser rerun originally passed two journeys but timed out waiting
for the cost fixture's latest-debugger lifecycle events. Its passing focused
repeat did not establish a fix. The subsequent investigation below supersedes
that unresolved status; the failed trace remains part of the evidence.

The broader Windows Kubernetes gate passed its 141 API and 29 launcher checks,
then recorded three failures in its 1,406-test deployment group: a CIM process
inventory error in `container-launcher-owner.test.mjs` and two unconfirmed
timeout-shutdown results in `maintenance-deployment-plan.test.mjs`. All three
passed unchanged in isolation; the two complete files then passed all 49 tests
together. A full unchanged repeat passed process discovery but reproduced both
adapter-shutdown failures. Four concurrent focused runners and a 236-test
deployment subset passed; a diagnostic run captured successful taskkill exits.
The full diagnostic run then passed 1,402 deployment tests with four intentional
skips, as well as its API/launcher checks and local/production Helm rendering.
Those diagnostic passes did not establish a fix. The subsequent investigation
below replaces the unreliable adapter shutdown dependency; the single earlier
CIM inventory failure remains a distinct observation.

The follow-up [qualification investigation](./hosted-execution-isolation-qualification.md)
reproduced both adapter failures with unchanged taskkill output handling and
captured native exit code 1 while the targets were still live. WMI recorded
cancelled process queries for the exact helpers. The maintenance adapter now
uses the existing kernel job and private EOF control channel. Forty-one focused
deployment/ownership checks passed. The final complete deployment gate passed
1,402 tests with four intentional skips, all 29 launcher checks, and both Helm
renders. The preceding full run also passed all 141 API checks. Adapter deadlines,
unknown-settlement rejection and persistent-proxy exit rules remain unchanged.

The original browser trace and fresh reproductions locate the debugger timeout
in late replay, after successful live delivery. An unchanged ten-repeat campaign
failed twice. A separate-process reader reproduced the idle event-loop stall:
the relay had unreferenced its pending `setImmediate`. Keeping that callback
referenced fixes the regression without changing history bounds, write ordering
or timeouts. All 27 focused debugger tests, ten fresh browser repetitions, and
both related browser journeys passed. The final Linux image also passed all
seven contract groups, including the separate-process replay regression and
native owner/parent-loss probes.

Local performance qualification is complete with the user's explicit measured
p99 acceptance. The historical 1-ms screen and subsequent strict 3-ms reports
retain their failed numerical verdicts. The approved exception is recorded
separately and bound to this exact candidate; no additional unchanged campaign
is needed. No request, recording, cleanup or generator-validity check failed
in the completed full and focused campaigns.

Remaining release qualification is explicit:

- The measured 4/32-worker workloads do not cover every mix of maximum-size
  input/output, native libraries, replacement and recording overlap. Qualify the
  intended deployment mix, sustained arrivals and the complete control Pod
  (including its separate editor). Preserve the 100-MiB endpoint contract.
- The final image passed local contract checks, but the GitHub build/verification
  workflows, staging acceptance, guarded promotion and production observation
  have not run for a committed release of this candidate. The existing recording-storage
  transition guard and observation windows remain mandatory.

No release or production health/performance result is implied by this document.

## Test maintenance review (2026-11-28)

The focused `hosted-isolation:test` command now selects the actual serving
worker/service, recording-budget, response and debugger suites. Its previous
selection covered only the earlier prototype and measurement helpers. All
selected files were already in ordinary API CI; this changes the focused
entrypoint without scheduling a second copy in CI.

Request-context and accepted-child assertions now run outside callbacks whose
failures can be caught by the runtime. Controlled waits and failure cleanup use
the existing deadline helper, including the former duplicate host-store timer.
Held writes and transfers release in cleanup, so a failed assertion cannot strand
later tests. The encoded-child test name describes its actual byte-custody
coverage; full-project omission remains the responsibility of real-process
contracts rather than an empty unit fixture.

The idle-debugger regression retains its independent process, 1,004-frame stream,
one-second replay deadline and twenty-second startup limit. It uses the common
source/prebuilt runtime selector and closes its observer and child on failure.
CI can reuse its verified compiled build instead of transforming the relay again.
Deliberately restoring the unreferenced wake reproduces the stalled replay and
fails the test, with cleanup completing. Disabling request-context capture also
fails both context checks directly instead of timing out.

Distinct protocol-ordering, physical-exit, recording-custody, access, restart and
OS-ownership cases remain separate. The Node web-app, real-process, managed-store
and browser checks cover different boundaries; they are not interchangeable
with unit stand-ins. The earlier prototype helpers still back supported diagnostic
commands, so their focused input/ownership checks remain. No serving runtime,
accepted latency exception, memory limit or deployment safeguard changed in this
test review; the completed performance campaign was not repeated.

Validation passed: all 72 focused cases in both source and prebuilt modes,
20 schedule/Evaluation/runtime-policy cases, TypeScript, and ten test-selection
and style checks. The deliberate context-loss and unreferenced-replay mutations
failed their intended assertions and completed cleanup. These mutation failures
are expected diagnostic results, not failures of the retained runtime.

The cost-browser fixture treats blank optional provider URLs as unset and keeps
its reset request inside provider cleanup. An explicitly empty environment value
previously selected the dashboard's base URL for reset despite starting a local
provider; the complete three-journey browser check covers that setup path.
