# Hosted execution isolation

The server uses child processes for API-owned graph work. Keep the distinction
between [worker lifetimes](adaptive-execution-pools.md) and execution admission.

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
releasing its slot. The [prepared definition checks](adaptive-execution-pools.md#prepared-definitions)
cover oversized uncached definitions.

Deliberate cancellation before dispatch also has a distinct retirement cause:
it replenishes the worker without consuming or resetting the crash-replacement
budget. A prior failure keeps its original cause, and guardian/termination
failures remain fenced. See the [cancellation checks](adaptive-execution-pools.md#repeated-cancellation).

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
For a root recording, the worker keeps its capture reservation and requests
the exclusive transfer turn. The API can grant credit for up to 8,192 UTF-16
code units with the turn. A fitting recording uses that credit directly.
The API checks the length and replaces the offer with an exact reservation
synchronously at acceptance. If the offer is unavailable or too small, the
worker requests exact credit before sending bytes. The API releases any
unused offer first. This saves a round trip for small recordings.

The worker waits for custody acknowledgement before discarding its copy.
Terminal receipt releases the turn unless outstanding service calls require
an explicit earlier release to avoid waiting on the same turn. The parent
passes its `EncodedRecordingCapture` lease into the existing persistence queue.
Root acknowledgement alone cannot establish a completed run. If the worker
disappears before refund and terminal delivery, keep the transfer turn and
both copies charged until physical settlement. Then release the worker credit
and discard the unclaimed root capture. Never infer success or replay the graph.

Child metadata travels with the acknowledged bytes in `capture.accept`. The worker
discards its copy before the existing `capture.end`. The parent releases that
temporary-copy turn, then owns a referenced queue callback in the
accepted-service ledger. A pending callback keeps the run alive without holding
a later root transfer turn. Synchronous Code in the worker cannot strand metadata
or prevent that callback from running. Terminal receipt or physical child loss
drains accepted transfers, recovers a missing final release, and waits for queue
work before slot reuse. Request context, cancellation and strict turn ownership
are retained. Private parent/child protocol version 5 rejects mixed runtime
implementations. The worker receives the HTTP web-app component, optional
Chat state and an explicit flag controlling raw outputs. It applies the same
response mapping as in-process execution before serialization. The legacy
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

Protocol version 4 adds the root capture offer to the transfer turn and a
graph completion flag to the foreground response. Only a confirmed completion can release
[published execution admission](workflow-publication.md#endpoint-responses-and-async-completion)
before worker settlement. The parent still owns child metadata after the
acknowledged transfer. The [child recording qualification](./hosted-execution-isolation-qualification.md#targeted-child-recording-commit)
covers the earlier protocol.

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
that CPU limit. Use an external load generator when measuring the service in isolation.

See [measurement and acceptance criteria](hosted-execution-isolation-qualification.md).
