# Hosted execution isolation: local gate results

Status: historical Gate A tooling and local results, starting 2026-11-14.
The thread experiment and initial child-process probes below predate normal
serving integration. The early 1 ms small-run and 5 ms 8 MiB allowances were
superseded by a no-slowdown requirement, then by the user's 2026-11-27 approval
of a small measured increase. None of those decisions changes these old results
or makes a failed screen pass. Current serving code, measurements and open release
gates are in the [implementation report](./hosted-execution-isolation-candidate.md)
and [completion plan](./hosted-execution-isolation-plan.md).
Thread and process evidence below remain separate; neither qualifies the final
production implementation by itself.

This records the [isolation plan](./hosted-execution-isolation-plan.md) evidence
and remaining gates. An infinite-loop test does not qualify normal-run latency
or production capacity.

## Child-process feasibility (2026-11-27)

The new `process-pool.ts` owns one diagnostic child at a time; a caller may reuse
it only for the explicit fixture experiment. There is no automatic replacement,
business replay or serving mode. `process-worker.ts` uses the same real hosted
runtime and generated projects. IPC uses explicit advanced serialization;
request/definition size limits stay diagnostic-only. Failed observation does
not cancel accepted graph work, while a process failure keeps its slot owned
until its exit is observed. These helpers do not qualify descendant-process
cleanup or arbitrary native code.
The focused ordinary API/lifecycle suite now has 16 passing cases, including
cheap validation that rejects invalid process heap settings before spawning.

`compatibility.js --runtime=process` passed five within-root cases on Windows
Node 24.22.3 and Linux Node 24.22.1. The fifth case changes the actual working
directory and umask, creates and reads a relative file, verifies the file mode,
then restores and removes its disposable fixture. Both caller and child agree.
This closes the specific thread-only API mismatch without restricting those APIs.

`process-verify.js` passed four groups on both platforms: same-root
functions/classes/binary values and capture, bounded single-root ownership,
an actual infinite Code loop with responsive parent/sibling and confirmed exit,
and explicit `process.exit` without replay. It also proves a limit: a JavaScript
global survives reuse by the next root. The output therefore leaves
`reuseQualified` and `productionQualified` false.

The default 32-child memory preflight stopped at 25 children (3.87 GiB peak
cgroup memory), preserving the 256-MiB next-start reserve. A separate explicit
`--semi-space-mib=8` run held all 32 small recorded roots concurrently at
3.61 GiB peak. Both used 2 CPUs and a 4-GiB limit, no external network, and closed
all owned children. The two-child 1-GiB control also passed. This is synthetic
occupancy, without full adapters, realistic caches, native libraries or
replacement overlap; it is not the production memory or latency gate.

Commands are in the [completion plan](./hosted-execution-isolation-plan.md).
`process-retirement.js` also measures whole-root completion including process
replacement: at concurrency two, 16 recorded identity roots took 12.8 ms direct
and 9.38 s with per-root retirement after initial prewarm. The direct baseline
did not contain idle child processes. This synthetic result leaves retirement
unqualified; it is not a production endpoint latency comparison. Reuse remains
unqualified for a different reason: its complete state/lifetime contract is
not established. Neither limitation permits an automatic runtime fallback.
Source/runtime fingerprints and logs are retained under ignored
`artifacts/hosted-isolation-process-20261127/`. The next gates remain actual
capability/reuse qualification and a real endpoint/socket pilot. No production
code path or deployment setting changed.

## Resumed thread feasibility: small-heap occupancy and process compatibility

The optional `PrototypePool.youngGenerationSizeMb` experiment changes only the
worker's young-generation setting. Its default remains omitted. On pinned
Node 24.22.1 in the same local 2-CPU/4-GiB envelope,
`capacity.js --workers=32 --budget-mib=4096 --young-generation-mib=8`
completed all 32 small recorded roots concurrently: peak process RSS was about
3.24 GiB and peak cgroup memory 3.32 GiB. Cleanup reported zero live workers.
This is a synthetic occupancy result, not proof of large-input, native-library,
replacement-overlap or end-to-end performance acceptance. No production setting
changed; smaller young generations may increase collection work and must meet
the same latency gate before adoption.

`compatibility.ts` next compared the real hosted Code runner with the same
worker candidate. Plain Code and `process.cwd()` matched. The baseline accepted
both `process.chdir(process.cwd())` and `process.umask(process.umask())`; the
worker reported `ERR_WORKER_UNSUPPORTED_OPERATION`. These no-op checks do not
change the process directory or mask. The scoped process wrapper only changes
the environment view, so these currently exposed APIs cannot silently disappear.
See Node's [documented worker differences](https://nodejs.org/download/release/v24.22.1/docs/api/worker_threads.html#class-worker).

Run the compatibility diagnostic after the normal API build:

```sh
node dist/studio-server-api/src/scripts/hosted-isolation/compatibility.js
```

It exits nonzero on a mismatch and never reports production qualification.
Receipts are `capacity-young8.jsonl` and `compatibility-node24.jsonl` in the
ignored implementation packet. This result replaces "memory alone blocks the
candidate" with a confirmed compatibility blocker. The full fix remains
unimplemented, and no existing Code capability or deployment guard was removed.

## 2026-11-27 capacity preflight

The implementation attempt first repaired premature web-app capacity release.
Then `src/scripts/hosted-isolation/capacity.ts` exercised the existing prototype
in the cached local API image's Node **24.22.1** runtime, with current compiled
workspace files copied into the disposable container. This is not a freshly
built release image. The container had **2 CPUs / 4 GiB**, no network, and a
predeclared **256-MiB next-start reserve**. Each thread was prepared and ran a
small real Code graph with recording before measuring the retained warm pool.
The diagnostic uses separate one-thread prototype pools, capped at 32 total;
it does not change the prototype's 1–8-thread pool contract or serving defaults.

| Prewarmed workers | Process RSS (GiB) | Cgroup memory (GiB) |
| ----------------- | ----------------: | ------------------: |
| 0                 |              0.18 |                0.17 |
| 1                 |              0.34 |                0.33 |
| 8                 |              1.32 |                1.36 |
| 16                |              2.44 |                2.53 |
| 24                |              3.56 |                3.70 |
| 25                |              3.71 |                3.84 |

The preflight refused the next startup at 25 workers. It returned
`capacity-not-qualified`; all created threads were closed. No OOM was induced.
The final-source confirmation also stopped at 25 workers (3.70 GiB process RSS,
3.83 GiB cgroup peak), with zero live workers at exit. A two-worker control
completed simultaneous occupied roots and physical cleanup; it is a functional
control with a 1-GiB limit, not a capacity extrapolation to 32 roots.
Process RSS was measured once for the entire process, not added across threads.
Cgroup memory also includes container charges beyond process RSS.
Production caches, large payloads, managed/native libraries and replacement
overlap were absent. The full 32-root workload, real endpoint pilot, latency gate,
packaged-image qualification and staging therefore remain unverified.
The 4-GiB envelope is the plan's resource target, not a claim that Kubernetes
currently enforces a 4-GiB memory limit.

Receipts, starting-tree patch, compiled-file/image fingerprints and the local
PostgreSQL check are in ignored
`artifacts/hosted-isolation-implementation-20261127/`. Two earlier fixture attempts
are retained separately: one incorrectly used V8 serialization for shared-memory
accounting, and one was stopped because it held roots during slow file-mounted
prewarming. Neither is accepted capacity evidence. The final check prewarms first
using container-local files, then would occupy roots only if preflight succeeds.

Reproduce after building Node and API workspaces, inside the bounded target
runtime (do not run simultaneously with other heavy checks):

```sh
node dist/studio-server-api/src/scripts/hosted-isolation/capacity.js --workers=32 --budget-mib=4096
```

A successful small synthetic check would still report
`productionQualified: false`. The resource failure closes the current plan's
gate; broad worker integration and production activation were not attempted.

Earlier verification of the preparatory ownership repair passed 153 Node
handler/gateway/storage/transport tests. The focused API group passed 52 tests, with its existing Windows
symlink-replacement skip. The new real-PostgreSQL expiry contract passed in an
owned PostgreSQL 16 container and is called by the managed async integration
suite. Two headless browser checks passed, including the new real-gateway
cancellation/capacity case and existing access-revocation behavior. The new
browser case is in standard editor CI with a local five-second weight; all 18
CI contract checks passed. Node ESM/CommonJS builds, API compilation, changed
Node-source lint, test-style checks and documentation links passed. These are
local repair checks, not production isolation or no-slowdown qualification.

The follow-up review repaired a cached rejected-disposal promise that prevented
the server resource lifecycle from retrying cleanup. Its regression holds real
graph work across a failed persistence attempt, verifies shared concurrent
disposal, then retries without releasing capacity early. The memory diagnostic
also checks post-warmup/occupied-work peaks, including the last worker, and keeps
peak overruns after memory falls again. These arithmetic gates run in the cheap
`hosted-isolation.test.ts` suite. Browser and PostgreSQL fixtures close their
owned transports even when gateway disposal fails. The previous capacity
measurements remain observations of their recorded sources; these review fixes
do not constitute new production capacity or latency qualification.
The adjacent lifetime audit also moved lease invalidation ahead of recovery I/O
and terminal callbacks. Tests hold each boundary independently, proving that
the graph has already received cancellation while its permit remains retained.
The test wait helper uses a monotonic clock so mocked lease time cannot disable
its timeout.

The prototype host-store protocol accepts increasing operation IDs with gaps:
structured-clone failure can prevent an allocated ID from ever being submitted.
Duplicate and older submitted IDs remain rejected. A value that cannot be cloned
back to the worker now returns an explicit error instead of hanging the caller.
Both directions have real MessageChannel regressions; no store operation is
automatically retried, including when its reply is lost.
The earlier adjacent review passed the complete 81-test gateway suite and 15
focused API/lifecycle contracts. All 11 real-worker verification groups passed
on Node 24.22.1/Linux, including cancellation, queueing, retained parent writes,
lost replies and physical cleanup. Real PostgreSQL verification held expiry
recovery until cancellation was observed; two headless browser checks passed.
Builds, Node-source lint and documentation/style checks also passed.
A two-worker Node 24.22.1/Linux control completed and closed every
worker. A separate 1-GiB container deliberately allocated 384 MiB after the
pre-start check; the 512-MiB diagnostic budget correctly returned
`memory-budget-exceeded` and closed its worker. These are gate/cleanup controls,
not new measurements of the 32-worker production candidate.

## Test maintenance (2026-11-27)

The gateway suite now has 80 cases. Its two overlapping local expiry tests are
one held-execution test covering early abort, blocked recovery, retained permits,
replacement rejection and exactly-once release. Explicit recovery with a blocked
terminal observer remains separate because it exercises a different entry point.

Six authorization-replay cases and the drain/shutdown cases now hold actual
graph work behind explicit release gates instead of keeping it alive with fixed
delays. Their negative-observation windows remain unchanged. Release gates are
opened during failure cleanup as well. The gateway suite's local case time fell
from 17.1 s to 2.9 s in this comparison; this is not hosted CI or endpoint latency
evidence. The full five-file Node check passed 157 tests.

WebSocket message deadlines use a monotonic clock. A regression that registers
its waiter before advancing the fake database-lease clock failed with the old
wall-clock waiter and passes with the repair. The real-worker verifier uses the
same clock discipline without changing its deadlines.

The two structured-clone tests share one MessageChannel fixture, a bounded reply
wait and cleanup. A deliberately dropped reply was verified to fail promptly
and close the process instead of leaving live ports. Context assertions run
outside the store adapter, where an assertion cannot be swallowed as an expected
lost reply. The latency arithmetic contract explicitly covers a zero allowance;
the old benchmark's positive allowances still do not qualify production.

Coverage stays divided by the boundary under test:

- Fast Node/API cases own lease, callback, permit, clone and lifecycle ordering.
- The existing managed async suite owns the PostgreSQL clock/atomic-expiry case;
  it reuses that suite's database rather than starting another service in CI.
- The headless browser case owns visible cancellation, capacity rejection and a
  successful displayed result after settlement. It remains in the editor shard.
- The bounded real-worker verifier owns thread termination, replacement and
  parent-store behavior. It remains a local qualification tool, not a duplicate
  of the normal API unit run or a production-isolation pass.

The final review passed 157 Node tests, 15 focused API/lifecycle tests, the real
PostgreSQL ownership contract, two headless browser checks and all 11 compiled
worker verification groups in the pinned Node 24.22.1 Linux runtime. API
compilation, formatting, test-style and documentation checks passed. Raw logs
and the deliberately failing dropped-reply control are retained in the ignored
`artifacts/hosted-isolation-test-review-20261127/` directory. This review changes
test fixtures and verifier timing only; the production compatibility blocker
and unmeasured production performance gates remain open.

## Implemented local tooling

`packages/studio-server-api/src/scripts/hosted-isolation/` contains a bounded
whole-root prototype, shared generated fixtures, a compiled worker entry,
functional verification and a separate-process HTTP benchmark. It is development
tooling, excluded from the production API compiler inputs in `tsconfig.runtime.json`.
Cheap input/limit contracts live in `src/tests/hosted-isolation.test.ts` and run
in the ordinary API CI manifest without building or bootstrapping the graph engine.
No serving mode, controller, default, database owner or public socket protocol
was changed. This prototype is not the planned production supervisor/adapters.

- The root uses the actual hosted runtime policy, ManagedCodeRunner and existing
  graph/session code with explicitly injected local fixture services. No managed
  database/settings backend is initialized for these fixtures.
- Fixed immutable fixture definitions are supplied once per thread. This does
  not implement production's multi-project/revision cache or service adapters.
- Reuse and retirement are benchmark alternatives, not automatic runtime fallbacks.
  Total warming/active/terminating thread count and the queue are bounded. Exit
  confirmation releases capacity; failed roots are never automatically replayed.
- A transferred request uses exclusive external bytes, not a buffer backing
  existing graph values. JSON decoding remains equivalent to the direct harness.
  This is not yet an implementation of production Express body admission.
  HTTP chunks are assembled once into exclusively owned unpooled storage for
  transfer; original chunks and buffer slices remain intact. The parent no longer
  copies each chunk and then copies the concatenated body again.
- Ordinary failed observation/delivery does not kill an accepted graph.
  In particular, action response encoding or delivery cannot release a thread
  before managed background work settles. Graph outcome and delivery failure
  remain separate, and a thread with unconfirmed settlement cannot be reused.
- Queue bounds and deadlines reject invalid or overflowing values before
  admission. Pool settings and the fixture definition are snapshotted at creation;
  caller mutations cannot change replacement behavior. Bootstrap failure closes
  admission and rejects queued work without invoking it or replaying active work.
- A narrow host stored-value adapter uses a separate MessagePort, per-root
  identities and monotonically increasing operation IDs. At most 64 calls are
  pending per root. Retained roots, including IO left after worker exit, are
  bounded by the worker-plus-queue capacity. Accepted calls enter the parent's drain inventory before
  invocation, retain the accepting request's AsyncLocalStorage context, and stay
  tracked after cancellation or lost replies. No store write or graph is replayed.
  This is an in-memory local integration proof; other production adapters remain
  unimplemented. It adds no database/settings owner or serving configuration.

## Functional evidence

The current worker verifier passed on native Windows Node 22 and in a cached
Linux API runtime using Node 24.22.1 with current workspace dist/manifests mounted
read-only. Fast contracts also passed on both runtimes. The verifier covered:

1. Function/class intermediate values, mutations, typed arrays, Rivet namespace,
   a fresh execution environment on reuse and failed response observation.
2. Exclusive raw-request transfer without detaching the caller's original Buffer.
3. The real Node prepared-action handler, browser storage/state patches and
   recording capture. The former homemade WebSocket echo wrapper was removed:
   it duplicated these assertions and never exercised the production gateway.
4. A synchronous infinite loop and an infinite loop after `await`. A shared
   atomic marker confirms the bad code actually entered its loop before the
   independent root and forced-cancellation checks. The first cancellation proves
   replacement waits for exit; the final one joins shutdown without paying for
   another unused replacement.
5. Queue capacity, cancellation before invocation, byte-budget cleanup and no
   managed SQL pool allocation. All fixture threads exit on cleanup.
6. Direct and isolated prepared actions with real managed async branches. Shared
   atomic markers hold those branches open while JSON encoding, foreground
   delivery or the branch itself fails; settlement and recording wait for release.
7. Invalid bounds, deadlines and non-cloneable payloads reject before invocation.
   Caller-edited options and definitions cannot alter pool bounds or replacement
   snapshots, including after forced cancellation.
8. A separate benchmark fixture returns HTTP 200, then fails in a real managed
   background branch. Sampling waits for root settlement and reports that failure.
   Disconnecting the coordinator then closes the fixture server and worker without
   a forced kill. The tail is explicitly held until sampling has begun, rather
   than relying on a 150 ms delay. This regression failed against the previous
   benchmark behavior.
9. One actual mixed graph chains legacy Code, new Code, JS Map/Filter callbacks
   and Expression, with interpolation, the Rivet namespace, builtin `require`
   and recording. Direct and isolated results agree. This does not yet establish
   managed third-party/native package or plugin compatibility.
10. Prepared actions use a parent-owned host store across root reuse, preserving
    fresh parent request context, recordings and state patches while keeping host
    values out of browser storage. Cancellation while a real store write is held
    proves shutdown waits for that write after worker loss and never replays it.
    A replacement accepts a separate held write; retained-root saturation rejects
    further store roots, and queued cancellation never invokes its graph/write.

Prepared-action checks do not exercise the production web-app gateway. They do
not establish production resume/debugger/browser behavior, parent service IO
ownership beyond the narrow local host-store proof, crash evidence recovery or
complete cross-root cleanup. Those planned
integration gates remain unimplemented.

## Performance evidence and decision

The client and HTTP server run in separate processes. Each case warms both paths,
collects three direct baseline blocks, then alternates direct/isolated ordering in
three paired blocks. The Linux matrix uses 60 requests per block, two CPU cores,
1.5 GiB container memory, no external network, and owned-byte input transfer.
The report includes raw samples, process CPU/RSS, worker counts, runtime/platform
and a hash of the compiled prototype files. Its isolated services remain fixtures.

| Generated case                     | Direct median, ms | Isolated median, ms | Added median, ms |
| ---------------------------------- | ----------------: | ------------------: | ---------------: |
| No Code nodes                      |             0.727 |               0.841 |            0.114 |
| One trivial Code node              |             0.817 |               1.035 |            0.218 |
| Sixteen sequential Code nodes      |             1.302 |               1.522 |            0.221 |
| One Code node with capture enabled |             0.854 |               0.973 |            0.119 |
| 8 MiB request, small result        |            29.198 |              32.729 |            3.531 |

These are medians of the three paired block medians. The isolated median was
higher in every paired block in every case. Small-case p95 deltas varied with
noise; the 8 MiB case's p95 was higher by approximately 9-37 ms. A separate
single large-input run on an earlier harness revision initially looked faster;
it is not a same-revision repeat or acceptance evidence for the matrix. Both
receipts retain their compiled-file fingerprints. One favorable aggregate cannot
replace the final paired matrix or establish a speed guarantee.

On this profile one additional warm thread increased total process RSS by about
138-147 MiB. This is a measured process delta, not a sum of per-thread RSS values.
The real production admission policy/concurrency/resource envelope has not been
qualified against that overhead. In the Windows Node-22/PnP experiment, retirement
required about eight seconds to reload each thread; that is not a production
startup prediction, but it rules out treating prewarming as free replenishment.

**Historical decision under the original requirement:** do not enable the isolated execution
path or proceed with a broad production integration. No measurable endpoint
slowdown had been accepted by the owner. A latency-budget decision, a demonstrated
large-input improvement and capacity evidence would all be needed to advance;
relaxing one check would not establish the others.

The figures above belong to the fingerprinted pre-review matrix. Subsequent local
review repaired lifecycle/admission checks and benchmark failure handling; the
short large-input/retirement smoke check validates those paths, not a new latency
acceptance result. These results do not qualify the subsequently accepted budget.

### Follow-up after removing redundant request copies

A fresh five-case matrix used the same Node 24/container bounds, owned-byte
transfer, 60 requests per block and three alternating pairs. Its receipt is
`gate-a-single-copy-node24-matrix.json`, compiled SHA256
`8066587d58490ba4e2d691b54c10940dce3ebef31f7073f44c427ec9557a4144`.
This benchmark revision includes the complete-root/capture settlement barrier.

| Generated case                     | Direct median, ms | Isolated median, ms |
| ---------------------------------- | ----------------: | ------------------: |
| No Code nodes                      |             0.657 |               0.855 |
| One trivial Code node              |             0.802 |               0.875 |
| Sixteen sequential Code nodes      |             1.282 |               1.579 |
| One Code node with capture enabled |             0.847 |               0.999 |
| 8 MiB request, small result        |            24.979 |              24.912 |

As above, these are medians of the three block medians, not the median of paired
differences. Every small-case paired median still increased. The large case had
two higher paired medians and one lower one; its p95 deltas ranged from about
-2.9 to +23.9 ms. Roughly equal aggregate medians do not qualify its tail latency.
These unpaced, 180-observation results do not qualify the subsequently accepted
p95 budgets. Production integration remains gated by the full plan.

This is local design evidence, not GKE qualification or a fresh application-image
test. The cached Linux dependency image plus mounted current workspaces verifies
the prototype on the target Node patch; it does not establish a new release's
dependency provenance or exact production Pod performance.

### Historical accepted-budget follow-up

The comparison now paces both paths at the same capped arrival rate, excluding
the inter-request wait from latency. Small fixtures use at least 10 ms between
request starts, and the 8 MiB fixture uses 100 ms. There is at most one HTTP
request outstanding, with no catch-up bursts after slow responses. This is an
ordinary-load latency comparison, not concurrent-load or saturation qualification.
`--interval-ms=0` selects a separately labelled saturation diagnostic.

The six-case Node 24.22.1/Linux comparison used 100 requests per block and three
alternating pairs: 300 observations per path, plus separate direct baselines.
It retained the two-CPU/1.5-GiB local envelope and transferred owned request bytes.
The complete receipt is `gate-a-parent-store-paced-node24-matrix.json`, compiled
SHA256 `a9cf878c7b2006d83a28979f96eaab251dba2862e47ed1e5b5a65faeef13b8d6`.

| Generated case                           | Direct p95, ms | Isolated p95, ms | Added p95, ms | Limit, ms |
| ---------------------------------------- | -------------: | ---------------: | ------------: | --------: |
| No Code nodes                            |          1.518 |            1.958 |         0.439 |         1 |
| One trivial Code node                    |          1.790 |            2.320 |         0.530 |         1 |
| Sixteen sequential Code nodes            |          2.003 |            2.991 |         0.988 |         1 |
| One Code node with capture               |          1.848 |            2.306 |         0.458 |         1 |
| Code and actual parent Stored Value node |          1.770 |            2.407 |         0.637 |         1 |
| 8 MiB request, small result              |         33.599 |           36.758 |         3.159 |         5 |

All six historical workload limits were met in this comparison. The sequential case is close
to its limit, so this is not evidence of substantial latency headroom. The prior
five-case paced comparison also met the limits (small added p95 0.377-0.615 ms;
8 MiB added p95 1.752 ms), receipt `gate-a-paced-budget-node24-matrix.json`,
SHA256 `73cc348068cb206d1da0f156bb74b8067377c7baf3f95034bfcea96324bfd795`.
Keep the source fingerprints and all raw samples; do not select a favorable run
or reinterpret maximum-throughput historical samples as the new comparison.

The retained-root admission bound was added after that full matrix. Its targeted
300-observation host-store follow-up measured 1.535 ms direct p95 and 2.164 ms
isolated p95: **0.629 ms added**, within 1 ms. Receipt:
`gate-a-bounded-parent-store-node24.json`, SHA256
`054ced73c8844a3ca5bc96660e0721bc848e21f54f70ac03c6aa137894c07aa3`.
Other fixture paths were not remeasured for this store-admission change.

The user had supplied the 1 ms small-run limit. The 5 ms large-input limit was a
separately frozen engineering bound for this explicit fixture. Both allowances
are now superseded: these results show added latency and do not establish the
current no-slowdown requirement. Real-fixture/native-package compatibility, concurrent capacity,
production adapters, actual socket/debugger integration and activation remain
required by the plan. The serving event-loop blocking issue remains unresolved.

Reports declare requested cases and `complete` so a partially written case set
cannot be mistaken for the finished matrix. Per-case `latencyBudget` is separate
from its median trend and load profile; a trend is not an acceptance decision.

The final local checks passed: 29 targeted API tests, all 11 real-worker groups
on Windows Node 22 and Linux Node 24, the production compiler with isolation tools
absent from its output, documentation links and test/import style checks. These
checks used generated fixtures and in-memory host stores, with zero managed SQL
pools. They do not constitute a hosted browser or production-store integration test.

## Reproduction

From the repository root, with development dependencies installed:

```powershell
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:test
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:verify
node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api run hosted-isolation:benchmark -- --wire=transfer --input-bytes=8388608 --runs=100 --blocks=3
```

The benchmark command above still implements the old fixture and allowances;
use it only as a diagnostic until the revised plan's measurement/reporting work
is complete. No new benchmark was run for the 2026-11-27 plan revision.

`hosted-isolation:test` is now the focused suite for the serving worker,
capabilities, recording budgets, response encoding and debugger replay, alongside
the retained prototype/measurement helper cases. It does not build the API;
the idle-replay regression uses an isolated child process and honors
`RIVET_API_TEST_RUNTIME=prebuilt` after a verified same-source build. The older
prototype latency calculation uses nearest-rank p95 and requires equal counts
of at least 200 observations per path; a small smoke run reports insufficient
evidence. Those prototype checks remain diagnostic coverage, not proof of the
serving runtime's production latency. `hosted-isolation:verify` builds current sources before its real-worker
checks; after an unchanged build, the compiled verifier can also be invoked
directly through `yarn exec node` to avoid another build. Keep the existing Node
`webAppHandler.test.ts` / `webAppSocketGateway.test.ts` suites responsible for
actual handler/gateway semantics; a private echo protocol cannot replace them.

Queue and tail tests use explicitly released atomic gates. They assert actual
completion/outcomes and byte/slot accounting, not human-readable Node/graph error
wording or the assumption that work stays busy for a fixed number of milliseconds.
The verifier prints per-stage and total timings for diagnosis; those numbers are
not timing assertions or a performance acceptance threshold.
Local negative controls also verified that the benchmark regression rejects both
deliberately omitted settlement and a dropped late-failure signal. These probes
use Git-ignored generated copies in isolated containers; they are not an added
mutation-testing framework or part of ordinary CI.

One before/after run under the same constrained Node 24 runtime measured 32.5 s
versus 26.7 s for the full verifier (about 18% less wall time). The new fast suite
completed in 0.34 s in the Windows Node 22 test runner, about 1.8 s including Yarn.
These are observations, not speed guarantees; module bootstrap dominates the
remaining worker integration cost.

The benchmark also accepts `--case=no-code|trivial|sequential|large-input|recording|host-storage`,
`--input-bytes=8388608`, `--retire` for the two-request retirement experiment and
`--output=...`. Omitting `--case` runs the six-case matrix. Case/all input sizes
and run counts are validated; no fixture contacts a paid provider.
Reuse and retirement use the same request-byte allowance, including large inputs.
Resource samples identify both pools when retirement is enabled. HTTP response
latency is timed separately from the settlement barrier: a sample waits for all
accepted roots, rejects execution/delivery/capture failures and requires a recording
when capture was requested. An early HTTP 200 cannot qualify a failed root.

A child that fails cleanup or exceeds the exit deadline fails the command before
its case can be published. The fixture server owns cleanup through startup,
explicit stop and coordinator disconnect; IPC-send errors also stop it. Reports
replace the previous completed case set atomically, and the fixture server needs
no temporary installation directory.

The disconnect regression joins physical child exit with inherited stderr. It
does not wait for `close` after explicitly disconnecting the parent: that event
can be suppressed by the reported [Node IPC close-accounting issue](https://github.com/nodejs/node/issues/65646).
The ordinary benchmark keeps parent IPC attached through termination and joins
the real `close` event so its captured stderr is drained. No event is synthesized
and no Node internals are patched.

For a quick check of this benchmark boundary alone, after building the API:

```powershell
node .yarn/releases/yarn-4.17.1.cjs exec node packages/studio-server-api/dist/studio-server-api/src/scripts/hosted-isolation/verify.js benchmark-check
```

The full verifier includes the same regression after reclaiming its first pool;
its independent 150-second ceiling accounts for initial warmup, one replacement,
the benchmark child and cleanup. No timeout was increased to hide a failure.

Full private receipts stay Git-ignored under
`artifacts/server-robustness-review/`, including
`gate-a-packed-node24-matrix.json`, the single-case transfer receipt and the
earlier Windows clone/retirement receipts. No production data or credentials
are part of these generated fixtures.

The first Linux attempt used the host's Windows-mounted PnP tree and exceeded
setup deadlines before obtaining acceptance evidence. It was not retried unchanged:
the maintained-runtime layout with container-local dependencies avoided that
environment issue. The verification harness now shares one fixture pool and has
an independent child deadline accounting for initialization and forced replacements.
No existing Rivet container was stopped or reconfigured.
