# Hosted execution isolation: production completion plan

The 1 December adaptive worker-lifecycle follow-up is tracked in
[adaptive execution pools](./adaptive-execution-pools.md). It separates resident
workers from admission capacity and records its own memory, cold-burst and
cleanup checks. The November qualification and accepted latency bounds below
describe the preceding fully warm composition.

Status: normal server composition and API-owned consumer adapters implemented;
local qualification complete with the user's measured p99 acceptance on
2026-11-28. Release qualification and deployment remain gated below.
The normal server source now places Workflow Code in execution processes.
This does not claim that the running production release has changed.
On 2026-11-27, the user approved a small measured latency increase so the
current process design can be completed and qualified. The earlier absolute
zero-added-latency requirement below is superseded by that decision; it does not
authorize unbounded queuing, reduced capacity or unrestricted slowdown.
The user also approved four shared control-side execution workers, with retryable
busy responses for excess developer/latest work and durable jobs waiting in their
existing queues. Published production execution retains its current configured
concurrency. This resolves the control-side policy choice; its implementation
and qualification remain part of the work below.
On 2026-11-27, the user revised the added-latency ceiling to **less than 3 ms
at the median, p95 and p99**, against identical traffic through the direct runtime.
This supersedes the earlier 1-ms median / 2-ms p95/p99 ceiling.
Errors, recording completeness and configured capacity must remain unchanged.
This budget applies to the new qualification campaign; previous failed screens
remain historical evidence and are not relabelled as passes.
The [local qualification campaign](./hosted-execution-isolation-qualification.md)
records the frozen traffic, resource envelope and Windows shutdown repair.
The implementation now has typed busy responses, shared recorder/IPC budgets,
durable slot leases and scheduled/Evaluation output adapters. Debugger, web-app
transport and server startup/drain integration are implemented. Windows
source/compiled checks, complete Linux-image contracts, three managed-store
suites and the required browser journeys passed. Local capacity and latency
measurements are recorded, including the failed conservative 1-ms tail screen.
The release qualification limits remain explicit in the ledger below and
[implementation report](./hosted-execution-isolation-candidate.md). This document
does not authorize deployment.

The frozen full campaign and the authorized twenty-pair focused confirmation
are complete. All 320,000 measured requests and 264,000 recordings passed.
The strict analysis passes 86 of 90 latency checks. On 2026-11-28, the user
accepted the measured recorded-Subgraph p99 upper bounds of 3.25 ms combined
and 3.54 ms fresh-only and instructed us to finish. Local qualification is
complete with that scoped exception for the exact measured image and settings.
Preserve the failed strict reports and separate
[acceptance decision](./hosted-execution-isolation-qualification.md#accepted-local-qualification-2026-11-28).
All other latency checks and safeguards remain unchanged. No further unchanged
load campaign or speculative runtime change is needed.

The final startup review corrected a configuration regression: an execution-only
server with the local chart's disabled HTTP gate must still use its declared
worker count. The unconfigured combined-development profile continues to share
four control workers. Settings/admission tests cover that distinction, and the
managed cross-process endpoint fixture exercises the disabled-gate execution role.

Repository paths below are relative to `F:/Programming/Rivet2.0`.
Historical results and reproduction commands remain in
[the endpoint pilot report](./hosted-execution-isolation-endpoint-pilot.md) and
[the earlier thread experiment](./hosted-execution-isolation-gate-a.md).
Those are evidence records, not completed production qualification.

## 1. Result required before calling the problem fixed

1. Every hosted root runs its GraphProcessor, nested graphs, authored Code,
   Expressions, JS Map/Filter callbacks and relevant plugin execution in an
   execution process. The API process retains transport and authoritative services.
2. Synchronous Code, including a loop reached after an await, cannot occupy the
   API event loop. Another available execution process can still run a root.
   API health/control responsiveness must also be measured under CPU saturation;
   process separation alone does not reserve host CPU.
3. Inputs, outputs, reference selection, settings freshness, library resolution,
   recordings, debugger behavior and supported Node APIs retain their contracts.
   Standalone Node/Desktop execution remains unchanged.
4. Cancellation and shutdown keep ownership until physical execution and accepted
   parent operations settle. Unknown execution or write outcomes are not replayed.
5. Existing admission, lease, access, recording and deployment safeguards remain.
   No universal 30-second workflow timeout, silent 8-MiB ingress limit, extra
   unbounded queue, or runtime fallback to executing Code in the API process.
6. The completed runtime passes behavior, capacity, packaged-runtime and the
   measured-latency qualification below. The user approved a small measured
   increase, not a universal sub-millisecond limit. Report actual median and tail
   costs separately; do not turn the failed conservative 1-ms screen into a pass
   or silently permit a materially larger cost or reduced accepted capacity.
7. All affected API-owned hosted consumers use the selected driver, the qualified immutable release
   is deployed through the existing guarded path, and required production
   observation and cleanup are complete.

The existing editor executor in `packages/studio-server-executor/src/executor.mts`
already runs outside the API process. Preserve that separation and its relay,
authorization and recording contracts; do not migrate it into the new pool just
to make all executors look identical. The migration scope is the API-owned
execution paths listed below. Browser/standalone Desktop execution is also outside it.

This is not an adversarial sandbox for
arbitrary native code, and does not isolate external database/network systems
from their own overload. Do not claim stronger guarantees.

## 2. Starting evidence and gaps

| Evidence at the start of this plan                                                                                                    | Consequence for implementation                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| A real Code loop blocks the direct API event loop.                                                                                    | The underlying production defect remains. Passing prototype tests is not a fix.                                                                 |
| The real-route process pilot keeps the API responsive, persists recordings and handles settings/publication replacement.              | Reuse these fixtures and the route composition seam. Do not build another imitation endpoint.                                                   |
| Recording-enabled medians increased from 2.419 to 3.177 ms without Code, and from 2.540 to 3.305 ms with trivial Code.                | Diagnose and reduce the measured overhead before activation. The recording campaign had 1,000 observations per path, not enough to qualify p99. |
| The unrecorded campaign had 10,000 observations per path and also had slower medians.                                                 | Keep both raw campaigns, including unfavorable pairs; do not cherry-pick the improved trivial-Code p99.                                         |
| A diagnostic process can run existing chdir/umask cases; worker threads reject those operations.                                      | Continue with processes. Do not remove these APIs to make the old thread candidate pass.                                                        |
| Thirty-two small recorded roots fit a synthetic 2-CPU/4-GiB process experiment only with an explicit heap setting, at about 3.61 GiB. | This is not realistic capacity or replacement headroom. Repeat with actual services, libraries, caches and payloads.                            |
| Per-root process replacement was extremely expensive in the small retirement experiment.                                              | Prefer prewarmed reuse; do not choose per-root retirement without a new measured reason.                                                        |
| Process globals also persist in the direct runtime.                                                                                   | A counter surviving reuse is not itself a regression. Separate run-owned authority/resources from process-owned module state.                   |
| Production consumers still directly access processors; the new endpoint candidate has partial real service adapters and a supervisor. | The remaining work is implementation and qualification, not merely changing a flag.                                                             |

Confirmed extra work in the pilot, with **unmeasured individual cost**:

- `process-pool.ts` serializes requests for validation, then child IPC serializes
  the object again. Each endpoint request contains the full project definition.
- `endpoint-session.ts` constructs serving runtime options in the parent;
  `runtime.ts` constructs another runtime using placeholder providers in the child.
- A captured recording is serialized in the child, deserialized in the parent,
  and serialized again by the real persistence owner.
- Response JSON is encoded in the child, parsed by the parent and encoded again
  by Express. This is also a compatibility risk: the direct helper adds
  `durationMs` to the original value before serialization.
- The current pilot omits real datasets/reference/health providers and the
  production socket/debugger path. Its 30-second root deadline, 8-MiB request
  guard and ignored stdout/stderr are diagnostic choices, not production policy.

Do not attribute the entire measured slowdown to any one of these without
profiling. Do not promise that removing them necessarily meets the final gate.

The subsequent [endpoint implementation](./hosted-execution-isolation-candidate.md)
removes repeated definition transport on cache hits, preserves original-value
response encoding, and hands encoded root recordings to the persistence owner
without a parent decode/re-encode. Its services are bound to the accepted root
and request context. The independent-process timing screen still shows a
latency regression. The Node-PID-1 parent-loss probe also establishes the need
for an init reaper; a passing shell-wrapped probe alone was insufficient. The
subsequent image/Helm/Compose integration retains that reaper, with a packaged
init smoke and an authored-loop parent-loss check. It does not close the other
lifecycle or latency gates. These findings block activation rather than relaxing
the acceptance rules.

## 3. Runtime boundary and ownership

Use one reusable execution process per active root. All intermediate values stay
in its heap; serialize only explicit boundary data. Do not dispatch individual
Code nodes, classify source text as safe, or execute unsupported work directly.
One active root is the failure boundary: terminating an unresponsive worker must
not terminate other accepted roots. Sharing active roots to reduce memory would
change that contract and requires separate design/qualification.

The production implementation belongs under the proposed
`packages/studio-server-api/src/hosted-execution/` directory:

| Proposed owner        | Responsibility                                                                                                                                            |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `driver.ts`           | Prepared execution contract: start, foreground result, terminal settlement, cancellation, event subscription and disposal. No route or scheduling policy. |
| `supervisor.ts`       | Process capacity, startup, assignment, generation tracking, cancellation escalation, replacement, readiness and drain.                                    |
| `process-worker.ts`   | Minimal compiled bootstrap and the existing Node/Core engine, with child-local implementations of the required capabilities.                              |
| `protocol.ts`         | Versioned data-only requests/replies, validation, message/byte limits and request/run/generation identity.                                                |
| `service-adapters.ts` | Explicit parent-owned service calls and tracking of accepted operations. Split only when an independently owned service warrants it.                      |
| `capture-handoff.ts`  | Encoded capture ownership and bounded handoff into the existing recording persistence path. Prefer extending existing owners over duplicating them.       |

These filenames describe responsibilities, not a requirement to create empty
abstractions. Reuse the existing `ManagedCodeRunner`, GraphProcessor, action
binding logic, `ExecutionSession`, recording codecs and evidence owners.

The driver must distinguish these ownership milestones:

`preparing -> prepared -> dispatch attempted -> started -> foreground available
-> graph settled -> accepted parent work settled/capture custody transferred
-> reusable or confirmed exited`

This is not a mandatory linear state machine: a failed or cancelled root may
never produce foreground output, and service calls/capture transfer can overlap
execution. Expose one terminal-settlement promise, optional foreground/events,
and cancellation; keep dispatch acknowledgement and resource custody as internal
bookkeeping. Do not make consumers wait for a foreground event that cannot occur.

Durable acceptance stays with the caller. Preparation must not accidentally
start the graph; characterize plugin/module initialization separately rather
than assuming all preparation is side-effect free. Lost start acknowledgement
means an uncertain outcome, not permission to run the root again.

A received foreground response does not release the execution slot. Recordings
need custody transfer to a bounded parent owner, not necessarily completed remote
upload, before the execution owner can finish.

### Dependencies and decision rules

The original order was characterization and profiling, then an unactivated
endpoint slice and its latency/behavior gate. Steps 2–4 iterated together because
the runtime/capture mechanisms were needed to remove pilot overhead. The user's
subsequent approval of a small measured increase allowed completion of the
remaining adapters; it did not make the original no-slowdown screen pass.
Production qualification still requires Gates D–F; Gate G records deployment.
A resource failure or a materially larger cost requires a concrete decision,
not silent relaxation.

The pool owns bounded process slots, not a second durable scheduler. Scheduled
runs and Evaluations keep their existing queues, acceptance, leases and retries.
Keep one implementation of each production mechanism; migrate the experimental
endpoint adapter onto it instead of maintaining two increasingly complete stacks.

## 4. Ordered implementation work

### Step 0 — Freeze baselines, scope and acceptance contracts

**Owners:** `app.ts`, `runtime-profile.ts`, `published-execution-admission.ts`,
`middleware/body-admission.ts`, current pilot and the release configuration.

- Record source/tree/lockfile hashes, image digest, Node/native-package versions,
  exact commands, fixtures and effective CPU/memory/PID limits.
- Preserve the current direct runtime with the prerequisite fixes and the
  identified shipping release for whole-change qualification. Record HEAD
  separately: the last local commit is not necessarily the deployed release.
  Do not use a slower intermediate implementation as the only baseline.
- Inventory actual mounted entry points and profile placement. Published traffic
  uses `execution`/combined; latest/editor and hosted Evaluations use control/
  combined; the legacy evaluation profile has separate compatibility behavior.
- Record each existing admission scope, scheduled/Evaluation concurrency,
  per-browser scope limit, body-byte reservation and cancellation/shutdown bound.
  Published admission is not a universal cap: latest endpoints currently do not
  acquire that permit. A pool size of 32 cannot simply be applied to every profile.
- Produce a per-profile capacity/dispatch table before choosing worker counts.
  Preserve existing accepted capacity and rejection behavior. Where a surface
  lacks a compatible global bound, show the concrete queue/resource choices and
  obtain a decision before introducing a new public limit. Never silently add
  waiting or reduce concurrency.
- Separate CPU/memory requests, enforced limits, and the deliberately constrained
  local experiment. Do not assume that a 4-GiB request is a 4-GiB production
  limit, or that the historical 32-run setting is still current. Verify the
  configuration before selecting the final capacity campaign.
- Account for the separate editor executor's existing CPU/memory use when it
  shares a container/Pod with the control API; an API-only memory total is not
  the whole control-profile budget.
- Inspect configured native libraries/plugins read-only when needed. Keep private
  bundles, credentials and production content out of Git and diagnostic output.
- Review reusable execution/event/codec helpers in
  `packages/app-executor/bin/executor.mts` and `executorHost.mts` before creating
  equivalents. Keep their editor-specific transport, authentication and ownership
  semantics separate; do not assume launching another HTTP/WebSocket server per
  worker will preserve endpoint behavior or latency.

**Deliverable:** baseline manifest, entry-point/capability map and resolved
capacity/semantics contract. Gate A remains open until required differences have
been resolved; theoretical concerns alone do not justify removing features.

### Step 1 — Establish shared behavior checks before optimizing

Extend the owning tests with reusable fixtures that exercise the direct runtime
and the candidate. Compare observable behavior, excluding only genuinely
nondeterministic identifiers/timestamps through explicit normalization.
The direct characterization must pass at this stage. Candidate cases requiring
not-yet-built adapters are explicit remaining work, not prerequisites that make
adapter implementation impossible. They must all pass before final qualification;
do not hide them behind permanent skips or count them as successful coverage.

| Contract           | Required cases                                                                                                                                                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP output        | Primitive, array, null, undefined, falsy input, root and nested Date/Buffer/typed values, getters, enumerable/non-enumerable properties, existing durationMs, and top-level/nested toJSON. Include toJSON using this.durationMs. |
| Output failures    | Cycles, BigInt, throwing getters/toJSON, disconnected response, and failure after an early 200; preserve result/error timing and terminal evidence.                                                                              |
| Engine values      | Function/class/alias/mutation values across nodes, nested Rivet, legacy Code, Expressions, JS Map/Filter, built-in and installed plugins, native require.                                                                        |
| Freshness          | Settings update during preparation and between roots; same-path project replacement; publish/restore/revision changes; frozen reference closure versus live target validation.                                                   |
| Libraries          | Lazy first require, pinned release within a root, rotation between roots, missing/corrupt release, in-flight retirement and native dependencies.                                                                                 |
| Execution lifetime | Actual sync loop and loop after await; early output plus tail; cancellation before start and during each boundary; no permit release on client disconnect alone.                                                                 |
| Persistence        | Root and child captures, names/snapshot references, cost completeness, missing-capture evidence, queue pressure, lost write acknowledgement and recovery.                                                                        |
| Reuse              | Fresh per-run inputs/context/credentials/capabilities, rejected old callbacks and replies, released captures/listeners; ordinary process-global state treated separately.                                                        |

Preserve call style, not just returned values. Inventory synchronous hooks,
asynchronous operations and event/stream callbacks separately. For example,
`ProjectReferenceLoader.getDatasetProvider` is synchronous, while `loadProject`
is asynchronous. Resolve the provider association during asynchronous loading
and expose a child-local synchronous lookup; do not turn it into a Promise or
invent blocking synchronous RPC. Apply the same check to registry and Code
runner hooks, including synchronous `require` after lazy preparation.

The pilot's nested JSON example does not establish the entire response contract.
In particular, root Date/Buffer/toJSON values can behave differently when
`sendJsonWithDuration` sees a decoded value instead of the original object.
Prove the case through the actual route before selecting an encoding optimization.

Document the intentional execution-process boundary in plain language: Node
operations remain available in that process; they cannot mutate the API process.
Do not demand fresh globals on every root or emulate arbitrary process methods
by forwarding them to the API. If an actual supported workflow depends on a
conflicting cross-process effect, record that concrete compatibility decision.
Process IDs, process exit and process-global effects now belong to the execution
process; they cannot retain the API process's identity/effects while achieving
isolation. Record these intentional boundaries explicitly, rather than claiming
that every observable Node process value will be identical.

**Gate A:** the behavior oracle and supported process/reuse contract exist.
No broad Node API restriction is introduced to satisfy isolation.

### Step 2 — Attribute and reduce the pilot overhead

**Owners:** `scripts/hosted-isolation/{endpoint-pilot,endpoint-session,
process-pool,runtime}.ts`, `execution-http-support.ts`,
`filesystem-execution-cache.ts`, managed execution caches and recording owners.

1. Add development-only stage timings/byte/copy counters around request parsing,
   auth/release resolution, runtime preparation, dispatch, child initialization,
   engine/Code execution, output encoding, capture handoff and full settlement.
   Use local durations and bracketed IPC round trips; do not subtract unrelated
   process clock origins. Measure with instrumentation off for acceptance.
2. Run a separate load-generator process against separate direct/candidate server
   runs. Do not keep an idle candidate pool inside the baseline process. Preserve
   comparable cache warming, offered traffic, persistence and resource settings.
   First run direct-versus-direct calibration to expose harness/order bias; this
   calibrates the measurement and is not an isolation pass. Keep ordinary HTTP
   middleware/settings costs visible rather than attributing all time to IPC.
3. Optimize one attributed cost at a time, beginning with:
   - Reuse immutable definition data by verified artifact/revision identity,
     with bounded cache bytes and eviction. A cache hit never replaces fresh
     access checks or caller-dependent reference validation. Compare actual
     direct-path project identity/cache behavior before imposing extra cloning
     or reusing mutable per-run state.
     The current filesystem path reuses materialized project data but constructs
     a new `NodeDatasetProvider` for each execution. Preserve that distinction:
     a definition-cache hit must not share a mutable dataset provider between roots.
   - Prepare child runtime capabilities once from the accepted request data.
     Remove duplicate placeholder runtime construction. Keep environment reads
     and lazy managed-library pinning at their existing semantic boundaries.
   - Encode a bounded request once where the transport permits it. Validate
     lengths/schema without repeatedly traversing the full object. Keep Node IPC
     unless measurement justifies a different transport; no custom framing first.
   - Transfer encoded recordings into the persistence owner without decoding and
     re-encoding all events. Reserve aggregate parent/child/buffer memory before
     allocation and transfer custody explicitly; never bypass capture limits.
   - Reduce response copies only after Step 1 proves exact compatibility.
     Preserve the existing envelope, duration/header behavior and serialization
     failures. Do not assume pre-encoded JSON is equivalent for arbitrary values.
     Duration decoration currently precedes JSON serialization. Custom `toJSON`
     can inspect that decoration; moving it afterwards is not equivalent. Any
     required coordination to preserve this behavior must be measured as well.
4. Preserve failed experiments and paired measurements. Keep unrelated speedups
   out of the comparison; they cannot hide isolation overhead.

The user subsequently approved the measured small-request overhead. Preserve
the cost breakdown and report the final latency distribution; do not turn this
into an arbitrary larger allowance or rerun unchanged code until it appears faster.

**Engineering checkpoint:** record an attributed cost profile and the smallest
concrete runtime/capture changes needed to test the hypothesis. Implement those
through Steps 3–4 without activating the new runtime. Do not mark Gate C passed
from a mock-provider microbenchmark. Cheap Gate B memory checks remain mandatory
before expanding worker counts.

### Step 3 — Implement the production supervisor and bounded protocol

Promote proven behavior into the production owner rather than importing the
development scripts or retaining parallel runtime implementations.

- Integrate startup/readiness and disposal in `server.ts` through
  `ServerResourceLifecycle`. Initialize required parent services before worker
  readiness, fence new root admission before drain, and dispose the supervisor
  after its callers but before storage, runtime-library and settings owners.
  Distinguish rejecting new roots from completing accepted roots' service work.
  Failed shutdown must retain the resource and its downstream stores for retry;
  do not hide an unconfirmed worker exit and continue closing its dependencies.
- Prewarm usable workers before declaring that scope ready. Track warming,
  running, retiring and fenced workers together. Failed replacement must reduce
  available capacity visibly; it must not trigger direct execution.
- Reserve a worker/capacity before dispatch, respect each caller's durable
  acceptance point and preserve existing no-queue admission where applicable.
- Validate protocol version, worker generation, root ID, operation ID, payload
  schema and sizes. Late/duplicate/foreign replies cannot settle another root.
  Reject malformed input before invoking a service.
- Bound aggregate queued bytes, active service calls, output/capture transfers,
  caches, stdout/stderr and replacement overlap. The pilot's 8-MiB limit is not
  the production request contract. Preserve the current 100-MiB endpoint body
  limit and body-admission accounting; characterize additional representation
  overhead before promising concurrency for large accepted requests.
- Keep cancellation/control traffic responsive during large data transfer.
  Apply backpressure; do not silently drop authoritative events or receipts.
- Reuse existing cancellation/shutdown policy per surface. The pilot's fixed
  30-second timer and immediate kill are not production workflow timeouts.
  Escalate non-cooperative Code at the existing applicable boundary.
  Keep prompt transport cancellation acknowledgement separate from physical
  settlement. Fence parent capabilities immediately on lease loss/cancellation,
  even when the child cannot process an abort message. A missing heartbeat is
  diagnostic information, not a new timeout for a legitimate long computation.
- Release a forcibly stopped slot only after confirmed process/tree settlement
  and settlement of accepted parent work. A kill request, IPC disconnect or
  rejected Promise is not proof of that condition.
- Handle parent loss independently of the executor event loop. Its disconnect
  callback cannot run while authored JavaScript spins synchronously. Prove an
  OS/supervisor mechanism that reaps the owned process tree in this case.
- Require a marker from inside the actual authored loop in those tests. A
  process-start or pre-dispatch acknowledgement does not prove the blocking
  Code was entered. Include parent loss after that marker, not only idle exit.
- On Windows, preserve hidden launches and exact process identity; on Linux,
  verify process-group/container ownership and descendants. The existing
  `utils/exec.ts` helper requests termination but is not a complete settlement
  proof. Use or extend audited helpers only after tests establish their contract.
  If native OS support is required, keep that helper narrow and qualify it in the
  actual supported images. Never kill by executable name or an unchecked PID.
- Build a minimal bootstrap that does not import API listeners, migrations,
  maintenance or duplicate settings/SQL owners. Preserve required proxy/CA and
  package initialization; do not blindly strip all inherited Node options.
  Distinguish startup-only configuration from live per-run settings according to
  the existing runtime. Do not promise that changing a per-run environment object
  reconfigures a process-initialized proxy, TLS context or native library.
- Preserve console/error behavior with bounded transport. The diagnostic choice
  to ignore child stdout/stderr must not silently remove supported diagnostics.

Reuse means new per-run capabilities and cleanup, not a fabricated pristine
JavaScript VM. Fence host-issued callback/RPC handles after their root ends.
Do not promise to erase authored globals or intercept every arbitrary native
timer: those are not reliably enumerable. Test that stale callbacks cannot regain
host authority and that a blocked reused child remains cancellable from outside.
Bound replacement attempts/backoff and total live-plus-retiring resources so a
crashing workload cannot trigger an unbounded respawn loop. Any required retirement
policy must be included in sustained capacity measurements.

**Gate D, lifecycle part:** failure-injection tests prove no premature capacity
release, no orphan execution, no cross-run service authority and no replay.

### Step 4 — Connect real services and recording custody

Keep repositories, pools, durable leases and access policy in the parent. Build
typed child proxies for required methods; never send callbacks/source for the
parent to evaluate and never let a proxy accidentally open a second SQL pool.
Preserve synchronous/asynchronous signatures from Step 1. Load the actual
registered plugin implementation in the child using validated module/version
descriptors; transporting NodeRegistration functions or instantiating authored
plugin hooks in the API is not a substitute.

| Capability / current owner                                                                                 | Implementation and preservation                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings and runtime policy — `hosted-runtime-policy.ts`, `environment-variable-settings.ts`               | Fresh per-run snapshot at current points; no environment mutation shared between roots.                                                                                 |
| References — `storage-backend.ts`, `ProjectReferenceLoader.ts`, `SubgraphProjectTarget.ts`                 | Exact frozen snapshots where applicable; live validateTarget on cache hits; caller identity, IDs, datasets and original recording names preserved.                      |
| Datasets and native I/O — `DatasetProvider.ts`, `NodeDatasetProvider.ts`, `local-metadata/execution-io.ts` | Preserve mutable-provider and export/save behavior, virtual paths and filesystem permissions. An empty in-memory dataset provider is not an adapter.                    |
| Managed libraries — `runtime-libraries/{backend,manifest,managed-code-runner}.ts`                          | Parent-authorized lazy release preparation, child require/import, exact release pinning, rotation and cleanup ownership. A shared path alone is not proof of retention. |
| Stored values, knowledge stores and browser storage                                                        | Typed per-run operations, existing validation/cloning/transaction behavior, browser RPC version and client authorization. No automatic retry of uncertain writes.       |
| LLM profile health, provider events and costs                                                              | Preserve fresh checks, root correlation, event order, partial/unknown cost and health outcomes. SDK/plugin/user callback work remains off the API event loop.           |
| Status, user input and debugger                                                                            | Ordered run-scoped events/controls; pause/resume/step/input, socket reconnect and fresh access revocation must use the real transports.                                 |
| Root/child recording and Evaluation artifacts                                                              | Existing codecs, immutable replay data, names, datasets, evidence IDs and persistence/recovery policy. No new recording format or schema migration is presumed.         |

Every parent operation registers ownership before invocation and restores the
accepted request context. On cancellation, stop accepting new operations but
retain already accepted writes until settlement. Lost replies preserve unknown
outcomes. Use retries only where the existing operation contract proves them safe.

For recording handoff:

1. The child captures under a budget and completes/discards the capture according
   to the existing policy. Do not serialize unbounded events before reserving memory.
2. The parent validates the transfer identity/length and reserves its custody
   budget, including transient overlap and encoding/compression workspace.
3. The child releases its reservation only on acknowledged custody transfer or
   confirmed disposal. A parent receiving bytes is not proof of durable upload.
4. Root permits may finish once physical work and accepted operations settle and
   the bounded persistence owner has custody; retain asynchronous upload behavior.
5. `run-evidence.ts`, `execution-evidence-owner.ts`, `recording-memory.ts`,
   `web-app-execution.ts` and `subgraph-recordings.ts` remain authoritative.
   Include recovery after failed transfer, queue admission, upload and database ack.

Share lifecycle/capture logic with the real execution session. Do not promote
the pilot's duplicated evidence handling as a second authoritative implementation.

Complete this work as one real endpoint slice first: production supervisor,
required services, original response semantics and actual recording persistence,
all reached through the existing route's test-scoped composition seam.
**Gate C:** that slice passes its behavior checks and the measured-latency
screen against the direct controls, with the user's approved small overhead.
Only then expand migration to the remaining
surfaces. This early screen does not replace full Gate F qualification.

**Gate D, service part:** real filesystem and PostgreSQL/storage tests pass with
the complete adapters, including accepted-write cancellation and capture recovery.
Missing required capabilities fail before graph invocation, never via fallback.

### Step 5 — Migrate every hosted consumer

Use the prepared-execution driver at the real ownership boundary. Supplying
processor options alone does not move execution out of the API.

| Migration order                        | Owning code and required checks                                                                                                                                                                                                                                                    |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Published/latest endpoints          | `routes/workflows/execution.ts`, `hosted-processor.ts`, `execution-session.ts`: public/internal auth, body parsing, release freshness, early output and tail ownership.                                                                                                            |
| 2. Web-app HTTP actions                | `routes/workflows/web-app-http.ts`, `web-app-execution.ts`: actual UI action binding, state/storage/context, response trace and captures. This path directly constructs a processor today.                                                                                         |
| 3. Web-app sockets and latest debugger | `web-app-action-websocket.ts`, Node `webAppSocketGateway.ts`/`webAppHandler.ts`, `latestWorkflowRemoteDebugger.ts`: prepared-action hooks, replay/resume, lease loss, browser storage, access revocation and debugger controls. Do not manufacture a partial GraphProcessor proxy. |
| 4. Scheduled runs                      | `scheduled-runs/runner.ts`: prepare/accept/start order, occurrence fencing, interactive-input rejection, interruption evidence and existing retry policy.                                                                                                                          |
| 5. Hosted Evaluations                  | `evaluation-runs/hosted-execution.ts` and coordinator: acceptance/fencing, provider/tool events, portable outputs, metrics and exact capture recovery. Transactions stay in their persistence owner.                                                                               |

Keep standalone Node/Desktop APIs and their default execution local. Introduce
the hosted driver through explicit server composition, not through an implicit
fallback inside the public Node package. Keep any staged selection internal and
test-scoped until the complete production scope is qualified.

Instrument an actual Code-family loop through each migrated entry point. Verify
where execution occurs, rather than relying only on imports or text searches.
Include nested/installed-plugin paths, not only the standard Code node.

**Gate E:** all hosted entry points and supported profiles use the production
driver where they were API-owned, or retain their already separate executor,
under integration tests. No remaining authored execution path in scope
runs on the API event loop.

### Step 6 — Qualify reliability, capacity and performance

Run final-source checks in the actual immutable Linux image and supported local
Windows environment, with the intended runtime-library/native package set.

| Failure/pressure boundary | Evidence required                                                                                                                                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start/cancel races        | Cancel before assignment, during preparation, after dispatch without ack, during execution, after foreground and during capture transfer. Exactly one terminal outcome; no replay.                    |
| Blocked/failed processes  | Sync and post-await loops, process.exit/native crash, startup error, failed replacement, parent death and descendants holding pipes. Control stays responsive and ownership remains correct.          |
| Service work              | Slow/failed/lost read/write replies, cancellation during an accepted PostgreSQL transaction, stale owner/generation and auth revocation. No forgotten accepted writes or cross-run effects.           |
| Backpressure              | Large request/output/capture, blocked receiver, slow browser/debugger, full service queue and saturated workers. Bounded memory with visible failure, no silent authoritative loss.                   |
| Reuse and revision churn  | Many roots, cache eviction, settings/library/publication changes, recycled workers and surviving stale callbacks. No growing host-owned captures, listeners, handles or retained request credentials. |
| Recordings/recovery       | Root and cross-project Subgraph replay, exact names/data/versions, missing and partial evidence, lost storage acknowledgements and restarts.                                                          |
| Profiles/capacity         | Actual execution/control/combined limits and workload mix, realistic libraries/caches, one replacement plus capture overlap, prolonged async waits and simultaneous CPU-heavy roots.                  |

Retain existing timeouts and safety windows. Tests should use actual entry/ack/
settlement barriers with bounded diagnostic deadlines, not fixed sleeps or bigger
timeouts to hide races. Real PostgreSQL tests establish locking/fencing; simulated
pools do not. Keep the existing physical-ownership fixes and their regression tests.
Run deliberate infinite-loop and parent-death fixtures in owned subprocesses,
with an external watchdog and cleanup from the test coordinator. In particular,
the direct blocking control must not hang that coordinator's own event loop.
Use monotonic elapsed-time bounds in the harness; retain the existing clock
authority for real lease expiry.

Measure container-total CPU/memory/PID usage, child counts, queued bytes, startup/
replacement time, root/capture/RPC owners, OOM/restarts and worker failures.
Linux cgroup totals already include child work; do not double-count their RSS.
Check process-fallback resource monitoring separately so children do not become
invisible on local installations.

**Gate B final capacity:** supported concurrency and realistic replacement/data
headroom fit the declared resources. The synthetic 3.61-GiB result cannot pass
this gate. If resources or admission must change, present the measured change and
cost/behavior impact explicitly; do not quietly enlarge the test envelope.

#### Performance method and acceptance

- Freeze fixtures, traffic schedules, budgets, measurement duration, cache state
  and analysis before the final campaign. Include both required baselines.
- Use separate load generation and direct/candidate runs with equivalent resources.
  No concurrent local build/browser load; record any external interference.
- Measure actual client first-byte and body-complete p50/p95/p99, full root/capture
  settlement, offered/accepted/completed throughput, queue wait, errors/rejections,
  readiness and replacement. Worker timings and server headers are diagnostics.
  Timestamp transport milestones consistently; keep client JSON decoding separate
  and establish that the generator is not the bottleneck.
- Primary workloads: no-Code, trivial and sequential Code, references/subgraphs,
  actual service/RPC work, recording on/off, representative payloads and mixed
  short/long async traffic. Include cold revision/library changes separately.
- If the verified execution limit remains 32, test concurrency 1/4/16/32 and controlled
  bursts; otherwise use the verified limits. Keep baseline overload distinct
  from supported-load acceptance.
- Include normal persistence throughput without per-request forced drain.
  The pilot's recording drain is a useful diagnostic, not that workload.
  Use a controlled offered-load schedule to avoid hiding latency through a
  closed-loop client that slows down when the server slows down.
- Predeclare the primary workload/load combinations and the rest as functional
  or overload diagnostics. Do not demand a separate p99 campaign for every
  fault-injection or value-shape case; do not exclude known slow normal workloads.
- Choose independent block count and sample size from calibration variance and
  the simultaneous comparison count, then freeze them before candidate results.
  Five pairs are an initial diagnostic minimum, not proof of adequate power.
  The 10,000-observation p99 floor is likewise not a sufficiency guarantee.
  Treat blocks as independent units; do not inflate confidence using correlated requests.
- For every primary workload and quantile, report the simultaneous one-sided 95% upper
  bound on candidate-minus-baseline latency against the approved **less-than-3-ms
  ceiling for the median, p95 and p99**. The previous zero and 1/2-ms bounds are
  historical. Any materially larger cost requires a new decision. Throughput's one-sided
  95% lower ratio bound must be >= 1, with no added errors/timeouts/rejections or
  smaller accepted capacity. No aggregate may hide a slower required workload.
- Validate the analysis implementation and predeclare any sequential sampling
  rule. Favorable point estimates or insufficient confidence do not pass.
- Smaller maximum-size/fault samples establish only their stated behavior.
  Live-provider staging checks complement deterministic substitutes; they do not
  replace reproducible performance comparisons. Do not run the full repeated
  performance campaign against billable providers; use bounded real-provider
  acceptance separately from the deterministic load test.

**Gate F:** final complete runtime passes behavior, realistic capacity and the
performance contract. No deployment on the basis of the earlier pilot.

### Step 7 — CI, packaging and operational completion

- Add fast protocol/limit/state tests to the existing API test manifest
  `deploy/studio-server/scripts/api-test-files.mjs`; use existing owner suites for
  integration instead of copying the entire engine test suite.
- Reuse `hosted-runtime-policy.test.ts`, `workflow-execution-filesystem.test.ts`,
  `managed-code-runner.test.ts`, `recording-memory.test.ts`, admission/shutdown,
  managed reference/recording, scheduled and Evaluation tests where applicable.
- Run actual process/parent-loss checks on Linux and Windows. Keep expensive
  realistic-capacity and performance campaigns in qualification, not every push.
- Retain required headless browser coverage for async recording playback, web-app
  physical ownership, accepted resume and managed debugger channels. Enroll new
  cases deliberately in `scripts/ci/editor-test-shards.mjs`; measure hosted time
  including runner queueing rather than infer savings from local timing.
- Verify emitted worker paths, package inclusion, registry/bootstrap loading,
  non-root filesystem access, proxy/CA behavior, signals and clean drain in the
  exact image. `tsconfig.runtime.json` currently excludes the prototype folder;
  passing its scripts does not prove production packaging.
- Add metrics for usable/warming/fenced workers, active roots, accepted RPCs,
  transfer bytes/custody, startup/replacement failures and dropped diagnostics.
  Keep health/control independent of a blocked child and free of user payloads.
- Update development, runtime/resource-monitoring and release documentation with
  supported profiles, lifecycle, configuration, metrics and recovery. Record
  unresolved limits precisely; remove prototype duplication only after replacement
  coverage exists. Retain meaningful historical evidence.
- Once production process tests cover a prototype's distinct contract, retire
  that duplicate runner/adapter from active CI. Preserve shared fixtures and
  historical results, not permanent parallel thread/process/serving frameworks.

### Step 8 — Guarded staging and production rollout

1. Review the final diff, applicable Git-ignored recurrence checklist, source
   provenance and all gate receipts before commits/pushes. Preserve unrelated work.
2. Complete normal develop/main CI and build immutable images. Use the existing
   qualified release/deployment library and recording-storage transition guard.
3. Test staging at its own settings, then an authorized representative production
   capacity configuration. Do not infer production readiness from staging's
   smaller default run/replica limits.
4. Exercise real endpoint/web-app/debugger, schedule and Evaluation journeys,
   failure/replacement, recording backup/restore and rollback under the existing
   observation windows. Preserve the single editor backend's reconnect contract.
5. Promote only the exact qualified release under the user's release authorization.
   This planning request does not itself start a rollout or approve resource changes.
6. Observe actual production latency, failures, admission, memory/CPU, child
   replacement and capture health; complete owned-fixture cleanup.
7. Rollback uses the guarded previous immutable release after fencing new work
   and accounting for accepted roots/writes. Never switch an in-flight root to
   the direct driver or automatically rerun it.

**Gate G:** production is running the qualified isolated implementation, required
workflows/acceptance and observations passed, and cleanup is complete. Until then
report implementation, qualification and deployment as separate statuses.

## 5. Reviewable implementation batches

| Batch | Concrete result                                                                                     | Depends on                       |
| ----- | --------------------------------------------------------------------------------------------------- | -------------------------------- |
| 1     | Baseline/capability/capacity map, expanded shared behavior oracle, measured stage profile.          | Current pilot                    |
| 2     | Attributed copy/preparation/cache changes and measured hypotheses; preserved failed measurements.   | 1; Gate A and resource preflight |
| 3     | Minimal production driver/supervisor/protocol, process-tree proof and capture handoff, unactivated. | 2; iterate with 4                |
| 4     | Real endpoint service/evidence/capture slice and Gate C latency/behavior checks.                    | 2–3                              |
| 5     | Finish endpoint coverage and web-app HTTP migration through the proven driver.                      | 4; Gate C                        |
| 6     | Socket actions, browser storage and debugger migration.                                             | 4–5                              |
| 7     | Scheduled/Evaluation migration and full profile/capacity coverage.                                  | 4–6                              |
| 8     | Lean CI/packaging and complete performance qualification; produces Gate F.                          | 5–7; Gates D/E                   |
| 9     | Guarded rollout and production verification; produces Gate G.                                       | 8; release authorization         |

Each batch records changed owners, invariants, commands/results, source/image
identity and remaining gates. Finish each slice's tests before expanding scope.
Report implemented, qualified and deployed status separately. A failed activation
gate requires further implementation or an explicit requirement decision; it
does not authorize degradation.

## 6. Validation commands and current completion ledger

The normal serving runtime lives in `src/hosted-execution/`. All in-scope
API-owned consumers, live pool resizing and the normal server lifecycle are
wired to it. See [implementation and limits](./hosted-execution-isolation-candidate.md)
for the exact service/recording boundary, final-image identity, measurements and
remaining release qualification. Earlier prototype receipts do not qualify it.

Existing commands useful during implementation, from the repository root:

Use the pinned Node runtime and the documented disposable PostgreSQL/storage
test setup. These commands are not permission to point tests at production data.

```powershell
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:test
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:candidate:verify
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:candidate:contracts
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:candidate:web-apps
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:candidate:parent-loss
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/scheduled-run-execution.test.ts src/tests/hosted-evaluation-execution.test.ts
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run test:async-managed
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run test:scheduled-managed
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run test:published-execution-managed
node scripts/checks/check-doc-links.mjs
```

Use the required headless `studio-server:ui:observe` runner for affected browser
behavior. Run expensive jobs sequentially. The candidate commands above exercise
the serving driver; old thread/process prototype commands are diagnostic history.

- [x] Direct blocking defect and child-process feasibility characterized.
- [x] Real endpoint pilot, current behavior checks and failed latency campaigns recorded.
- [x] Existing web-app physical-ownership and pilot capture-release repairs retained.
- [x] Serving supervisor, services, shared sessions, four-worker control admission and configured published admission implemented with no direct fallback.
- [x] Durable queue reservation, reusable sequential leases, live resizing and startup/drain integration implemented.
- [x] Adjacent review reproduced and fixed stale replacement timers recreating removed capacity; real-process contracts cover overlapping shrink/grow and recovery for a retained durable lease.
- [x] Root/child recording custody, shared bytes/counts, bounded transport and temporary capture-transfer coordination implemented. The confirmed 32-root recording loss is fixed and the original failures are retained.
- [x] Parent-owned child metadata travels with acknowledged bytes. Queue registration follows child-copy turn release and remains owned through terminal/physical settlement, including a lost final release. The worker-timer experiment was removed after a blocked-Code regression exposed its metadata gap. Private protocol version 3 passed final-image contracts, 47 focused tests, required browser journeys and maximum-body pressure checks. An invalidated screen's direct recording-writer overflow remains unexplained; it did not recur in the full campaign or focused confirmation. Those timing studies are complete; the measured recorded-Subgraph p99 exception was explicitly accepted by the user.
- [x] Linux native descendant owner, Windows Job Objects and container init integrated. Final-image init, native/process, endpoint, web-app and detached-parent-loss checks passed.
- [x] Current-source unit/process, real PostgreSQL/storage and required headless browser checks passed; final results and scope are in the implementation report.
- [x] Final-image 4/32-worker memory checks and two 10,000-request-per-path timing campaigns completed. These are measured local workloads, not universal production guarantees; the strict 1-ms tail screen failed for Code.
- [x] Gate A: process semantics and four-control-worker policy resolved; fresh access, output, provider, recording and cancellation contracts checked.
- [x] Gate E implementation: every affected API-owned consumer migrated; the existing separate editor and Node/Desktop boundaries retained.
- [ ] Gates B/D final deployment qualification: local checks passed the complete control backend plus editor at four concurrent runs in 1 GiB and published capacity through 32 workers. Four maximum-size uploads exposed a confirmed OOM regression in the 4-GiB test profile. The unchanged runtime passed the repeated four-way maximum-body suite at an explicit 8 GiB, peaking at 6,149,963,776 bytes. Four maximum bodies with recording enabled also passed in both runtimes, preserving successful outcomes and explicit capacity-unavailable recording evidence under the unchanged capture limit. The production sizing example now requests 8 GiB for the 32-worker target; this has not changed live production. Native-library/replacement mixes and representative deployment qualification remain separate checks. See the [closure assessment](./hosted-execution-isolation-qualification.md#closure-assessment).
- [x] Gates C/F local performance qualification: complete with the user's 2026-11-28 acceptance of the measured recorded-Subgraph p99 bounds for the exact image and settings. The original full matrix passed 82 of 84 strict comparisons; the final stricter analysis passes 86 of 90 checks. Accepted p99 bounds are 3.245/3.254 ms combined and 3.542/3.540 ms fresh-only. All 320,000 measured requests and 264,000 recordings passed. Preserve raw failed reports and the separate acceptance receipt; keep the strict analyzer, all other < 3-ms checks and all safeguards unchanged. No further unchanged timing loop is required. See the [acceptance decision](./hosted-execution-isolation-qualification.md#accepted-local-qualification-2026-11-28). Committed-release CI and deployment qualification remain separate gates.
- [ ] Gate F release packaging/CI: the complete local image passed; remote workflows and staging acceptance for the committed release have not run.
- [x] Windows/debugger validation follow-up: kernel-job adapter shutdown passed the full deployment/launcher/render gate. A separate-process test reproduced idle debugger replay stalling at an unreferenced callback; the fix passed all 27 focused debugger tests, ten fresh browser repetitions and both related browser journeys. The final Linux image passed all seven contract groups. Preserve the original failures and all intervening receipts in the [campaign report](./hosted-execution-isolation-qualification.md). Capacity and sustained latency remain separate gates.
- [x] Qualification-tool review: the client enforces the existing 20-second elapsed deadline even for a continuously streaming body, while retaining active/idle connection settings. Invalid analysis reruns replace stale passes with failed reports. Shared evidence validation preserves ordinary analysis exactly. The focused analyzer freezes original evidence, tightens the correction, retains all old pairs and requires fresh-only checks as well as combined checks. TypeScript and expanded self-tests passed before measurement; they validate tooling, not the runtime's latency gate.
- [x] Test maintenance review: the focused command covers the serving runtime instead of only its earlier prototype. Callback assertions fail directly, test-owned resources settle on failure, and debugger tests reuse the verified prebuilt runtime in CI. All 72 focused cases passed in source and prebuilt modes, with 20 consumer cases and ten selection/style checks. Controlled context-loss and replay regressions were detected. See the [review](./hosted-execution-isolation-candidate.md#test-maintenance-review-2026-11-28); serving behavior and the accepted qualification remain unchanged.
- [ ] Gate G: guarded production rollout, observation and cleanup complete.
