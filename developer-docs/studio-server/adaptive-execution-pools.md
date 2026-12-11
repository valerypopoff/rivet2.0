# Adaptive execution worker pools

Implemented and qualified locally on Linux on December 1, 2026, against the
fully warm baseline `2ca428464`. The [December 3 production rollout](https://github.com/valerypopoff/rivet2.0/actions/runs/47090977484)
shipped adaptive pools. Both production execution replicas still enforced 16
concurrent runs. Kubernetes resource requests and production scaling policy
were unchanged.

At that 16-run limit, the Linux comparison measured about 81% less idle memory
with adaptive workers. Peak memory stayed similar, and a burst from idle took
longer while workers started. Production verification confirmed the installed
release and the admission limit. It did not measure production RAM savings.

## Why

The user reported a large idle-memory increase after process isolation was
deployed, and a reduction after lowering published concurrency from 32 to 16.
The committed baseline started every configured worker and required every slot
to be warm for readiness. These observations support
separating admission capacity from resident processes; they do not establish
the cold-burst latency of a smaller pool.

Keep workflow JavaScript outside the API process. Change the existing
supervisor's lifecycle, not the execution transport or graph runtime.

## Policy and invariants

- Prepare one worker per pool before initial readiness. Keep one spare when
  confirmed work occupies the available workers, bounded by configured capacity.
- Grow for all confirmed waiting work, with at most two concurrent startups per
  API process, shared across its pools. Compare four in the Linux study.
- Hold extra available workers for 30 seconds after their last real use, then
  retire oldest available workers until one spare remains. Do not use CPU
  activity as an idleness signal. Grace and replacement deadlines use monotonic
  time so wall-clock corrections cannot prematurely expire them.
- Admission reservations remain bounded by the existing concurrency setting.
  They do not bind or start a worker until `run` confirms actual work. Empty
  Scheduled Run/Evaluation claims release reservations without changing idle
  deadlines or triggering growth. Preserve their existing lease/claim ordering.
- An admitted execution may wait at most the existing 30-second preparation
  budget for a worker. The wait is cancellable and does not release request-body
  or logical admission ownership prematurely. No execution is retried or moved
  after dispatch; overload above the ceiling remains a retryable rejection.
- A confirmed durable lease keeps its worker reservation across sequential
  roots. Retire only after execution, accepted parent operations and capture
  handoff settle and the lease is released. Reuse existing guarded process-tree
  retirement. Count starts and incomplete retirement toward physical capacity.
- Reducing configured capacity does not interrupt accepted leases. Drain any
  temporary excess without starting replacement excess. Increasing capacity
  changes admission immediately, without eagerly filling every slot.
  Only confirmed work can retain capacity above a reduced limit; unused older
  admission grants cannot preserve resident workers or allow extra spares.
  A failed retained slot reserves physical room for its replacement. An idle,
  unleased worker must not block that recovery at the reduced limit.
- Graceful drain stops new reservations and speculative spares while allowing
  admitted cold work (including an already pending durable claim) to finish.
  Final close cancels remaining waits and performs guarded retirement. These
  are different states; draining must not prematurely fail accepted requests.
- Readiness requires the prepared runtime, healthy guardian and usable worker
  capacity, not a fully resident ceiling or an unused spare. Expose reservations,
  running work, waiting work, ready, warming and retiring workers separately.
- Leave Kubernetes resource requests and pod-autoscaler policy unchanged.

## Implementation sequence

1. Preserve the committed baseline as an immutable source archive for its Linux
   image. Read the supervisor, runtime, request admission, durable consumers,
   recording settlement, guardian and metrics owners before changing behavior.
2. Separate logical reservation ownership from physical worker slots. Centralize
   startup admission, demand reconciliation and idle retirement in the existing
   supervisor. Retain finite replacement retries, failure fencing and shutdown.
3. Update runtime preparation/resize and metrics. Existing body, recording,
   execution and durable-job admission owners remain authoritative.
4. Add deterministic lifecycle regressions plus real worker/consumer tests for
   empty polls, bursts, cancellation, retirement, resize and failed ownership.
5. Compare fully warm baseline and adaptive startup limits two/four in the real
   Linux API image. Use deployment-sized CPU/memory envelopes and no swap.
   Cover idle polling, single work, ceiling-sized bursts, nearby/repeated bursts,
   cancellation and shutdown during startup/retirement. Report idle/peak memory,
   startup time, worker wait, request latency and process churn. Keep 30-second
   idle observation windows intact; no expensive unrelated benchmark reruns.
6. Record results, remaining limits and recommended startup concurrency here.
   Production activation and any later reservation reduction are separate work.

## Validation gates

The December 7 release follow-up found a lost replacement wake-up at the
monotonic-clock boundary. Reconciliation could observe a retry just before
its due time, then timer scheduling read the clock again just after it and
discarded the only wake-up. A retired idle owner could remain fenced without
starting its replacement. The scheduler now uses the reconciliation pass's
decision time to distinguish future retries from attempts already blocked by
capacity. A retry that becomes due during that pass gets another wake-up;
an already-due retry blocked by a startup permit waits for the permit's release
instead of spinning. Backoff, finite retries, startup concurrency and request
deadlines are unchanged.

Deterministic regressions cover both the crossing and blocked-permit cases.
The compiled endpoint pilot also records bounded worker-state transitions at
replacement readiness so a future failure can distinguish warming, retirement
and fencing. The [release plan](archive/ci-scheduler-isolation-plan.md#main-follow-up-process-replacement-observation-december-7)
tracks the real Linux process check and the still-required release qualification.

- [x] Logical reservations alone launch no workers and refresh no idle deadline.
- [x] Initial readiness and idle settling leave one worker per pool.
- [x] A burst grows without serially waiting for a single speculative spare.
- [x] Startup parallelism and physical process limits remain bounded through exit.
- [x] Active/leased workers and accepted service/recording work cannot be reaped.
- [x] Cold waits cancel and time out without execution or capacity leaks.
- [x] Failure replacement, resize, guardian loss and shutdown preserve fencing.
- [x] Real Scheduled Run/Evaluation and endpoint paths retain their contracts.
- [x] Linux image/resource study reports memory savings and cold-burst tradeoffs.
- [x] Documentation and existing relevant test selections are current.

Local validation is complete. Hosted CI and a production rollout remain normal
release gates; this work does not change the live deployment or its reservations.

## Owning code and observations

`hosted-execution/supervisor.ts` owns admission tokens, lazy worker assignment,
the bounded wait, failure replacement and idle retirement. `startup-budget.ts`
only limits concurrent starts; it has no execution queue. `runtime.ts` shares
that budget across its pools. `ExecutionWorker` continues to own transport,
capture custody, accepted services and proven process-tree retirement.

The existing `rivet_hosted_execution_reserved_slots` gauge and `stats.active`
retain their admission-reservation meaning. New `running`, `waiting` and
`leased_workers` gauges distinguish execution, cold waits and durable worker
custody. The `workers` count includes an exited root until its whole ownership
settles. `duration_seconds{kind="startup"|"wait"}` and finite lifecycle events
provide startup, waiting and process-churn observations.

The local suite includes sixteen deterministic lifecycle checks plus the existing real
worker tests. `candidate-contracts.ts` now checks that increasing a limit stays
cold and that previously admitted work can still start and recover after a
reduction. Scheduler and Evaluation claim/heartbeat ordering is unchanged;
their heartbeats already surround the execution call, including cold waits.

The repeatable Linux study lives in
`src/scripts/hosted-isolation/adaptive-pools.ts`. Build its fixture bundle with:

```powershell
yarn node deploy/studio-server/scripts/build-adaptive-pool-study.mjs artifacts/adaptive-pools/study.mjs
```

The bundler deliberately keeps production imports external, resolved from the
tested API image; only fixture helpers and the startup-budget parameter are
bundled. Mount the bundle as `/app/packages/studio-server-api/study.mjs` and a
fresh private-network PostgreSQL/MinIO settings file as
`/qualification/storage.json`. The fixture refuses a non-`pg`/`objectstore`
host and a database containing workflow tables. Do not use deployment settings.
Run through `tini -s -- node study.mjs` with `--workers=16 --budget-mib=4096`
and `--policy=warm` for the archived baseline, or `--policy=adaptive
--startups=2` / `--startups=4` for the candidate. Use Docker `--cpus=2
--memory=4g --memory-swap=4g`. The control comparison uses `--scope=control
--workers=4 --budget-mib=1024`, `--cpus=.5 --memory=1g --memory-swap=1g`.

The full sequence checks a single HTTP run, a ceiling-sized held burst,
overload, a 29-second nearby burst, a 31-second retirement interval and another
ceiling burst. Every successful response is checked against its persisted
recording. `--transitions` additionally cancels a real cold wait and closes the
Linux owner during startup, then checks admitted cold work during graceful
drain in a fresh pool. `--short` omits the repeated-burst cases for the
secondary control/32-slot capacity screens, while retaining a full 31-second
retirement observation. Never shorten the grace period to speed measurement.

Both cgroup v1 and v2 are supported. Reports retain current and anonymous
memory, observed peak memory (50-ms sampling), startup/dispatch latency, admission and physical counts,
and churn. These are local image measurements, not hosted latency promises or
evidence to reduce Kubernetes reservations. Study setup failures (cgroup path,
fixture authorization, and mistaking foreground completion for full lease
settlement) were fixed in the harness; their partial reports are not passes.

## Linux comparison, 1 December 2026

Baseline source: `2ca428464814b4e27b1f4f402ea4d49eda644bd8`. Its API image
is `sha256:1182fb24bb756b8c212acf35be6401eeb41cbd160a587adfe21e447676b8b7c7`.
The adaptive comparison image is
`sha256:6d188af5ba7dd4822d1cea431d07d05f2dc6abffb9de980f19cca076c5b6b60c`.
The subsequent graceful-drain correction is in
`sha256:f920cb711daa61b6471727611e6a962decfffe648240bc4f0e5e41ca9ffd4db6`;
its final load/transition repeat is recorded separately below. The correction
does not change normal growth, idle retirement or execution transport.

These are individual local Linux-image observations, using generated Code
workflows and actual HTTP routes, PostgreSQL, MinIO and recording persistence.
They are not statistical p99 bounds or guarantees for production projects.
The baseline retains its previous four-startup batches and fully warm capacity.
Idle figures are snapshots at the end of the quiet window; peak figures are
observed at 50-ms sampling. Times show when all requests in the held burst had
entered their Code node, including routing, worker wait and first-use setup.

| Pool / policy         | Admission ceiling | Concurrent starts | Idle MiB | Observed peak MiB | First ceiling burst |
| --------------------- | ----------------: | ----------------: | -------: | ----------------: | ------------------: |
| Execution, fully warm |                16 |                 4 |  1,729.0 |           1,757.3 |             0.177 s |
| Execution, adaptive   |                16 |                 2 |    329.7 |           1,746.6 |             9.394 s |
| Execution, adaptive   |                16 |                 4 |    331.2 |           1,738.4 |             9.883 s |
| Control, fully warm   |                 4 |                 4 |    556.6 |             582.3 |             0.402 s |
| Control, adaptive     |                 4 |                 2 |    271.4 |             535.8 |             8.711 s |
| Execution, adaptive   |                32 |                 2 |    327.7 |           3,304.1 |            26.425 s |
| Execution, adaptive   |                32 |                 4 |    326.7 |           3,205.5 |            23.173 s |

Execution used two CPUs / 4 GiB; control used 0.5 CPU / 1 GiB. Swap was capped
at the same memory limit. PostgreSQL and MinIO ran outside the measured cgroup.
No Kubernetes settings or live deployment were changed.

At 16 slots, idle memory fell about 81%; active peak memory stayed comparable.
The 29-second nearby bursts reused the entire pool without process churn
(0.049 s with two starts; see receipts for all timings). After the subsequent
31-second quiet interval the adaptive pool had one ready worker; the next
16-request burst took 8.923 s with two startups and 10.959 s with four.
The baseline kept all 16 workers. Control idle memory fell about 51%.

Two startups remain the initial default. Four did not improve the 16-slot
trials, although it helped the 32-slot trial. A cold 32-request burst is close
enough to the unchanged 30-second worker wait to require explicit attention in
production monitoring. This policy reduces idle memory, not full-load memory,
and it does not promise immediate service for a cold ceiling-sized burst.
Keep the current reservations; reconsider startup tuning or the warm target
separately if real traffic needs a tighter burst latency.

All seven comparison cases passed: 223 successful HTTP runs had their saved
recordings parsed and verified; above-ceiling admission was still rejected.
Physical worker and startup bounds held, and idle settling returned to one
worker. The two-startup 16-slot case also proved cancellation and shutdown
during real Linux startup. The final image repeated the single/16-request load,
31-second idle settling, cold cancellation and final close, then completed
three already admitted roots (including a late durable-style claim) through
graceful drain. All passed. Its 17 HTTP recordings were verified, bringing the
then-current study total to 240 verified recordings. It measured 326.7 MiB initially idle,
1,743.2 MiB observed peak and 9.200 s for the cold 16-request burst.
Its 21 worker starts all had confirmed retirements by teardown.

At 16 slots/two startups, median worker preparation was 1.16 s and p95 was
1.33 s in the main comparison. Cold-burst request-to-worker dispatch was
4.51 s at the median and 8.66 s at p95; routing/authorization time is included
in those dispatch observations. Nearby warm-burst dispatch p95 was 18.7 ms.
The raw receipts preserve these measurements for all pool sizes and policies.

The final API build/typecheck, thirteen lifecycle tests, existing worker/service/
metrics tests, scheduler/Evaluation tests, native contracts, API test manifest,
documentation links and focused headless debugger-browser check passed.
The browser fixture needed its existing `authenticateIfNeeded` step before
waiting for the dashboard on a protected local host; authentication remains
enabled. The older capacity fixture now also sends its own fixture bearer key.

Receipts are Git-ignored under `artifacts/adaptive-pools/` (one directory per
case); the source-owned study and this summary make the comparison repeatable.

## Holistic follow-up review

Three new regressions reproduced gaps in the first adaptive implementation:

1. Older empty admission grants could keep the physical limit high after a
   configuration reduction, retaining idle workers and permitting an extra
   spare. Physical demand now depends only on assigned leases and confirmed
   waiters; the admission counter is explicitly separate.
2. A retained worker failing immediately before a reduction could leave an
   idle worker occupying all physical capacity and block the replacement.
   Required retained replacements now participate in retirement decisions.
   The idle process must still finish guarded retirement before replacement.
3. Final close between assignment and dispatch could produce an uncertain
   error despite no worker invocation. The final availability check and
   reservation happen inside the known pre-dispatch failure boundary.

The three tests failed before the fixes and passed afterward. Idle retirement
accounting now uses a remaining count rather than repeatedly rebuilding the
available-worker array, and the pool worker contract no longer requires an
unused process-liveness property. No second executor or new policy knob was
introduced. Existing finite retry, cancellation, recording, admission and
shutdown owners remain authoritative.

The focused build and 88 tests passed, including worker/service custody,
metrics, scheduler/Evaluation handling and all 13 lifecycle cases. The headless
debugger regression passed again. The reviewed Linux image is
`sha256:27a2d103ae1723c02d4ecc4792e0e350b1d1aa1815c790041962cd9046135999`.
Its fresh transition run passed the new reduction/retained-recovery cases,
startup cancellation, graceful drain and all 17 HTTP/recording checks. All 25
worker starts had confirmed exits. This adds 17 verified recordings to the
earlier 240, for 257 across the study and follow-up.

The follow-up observed 323.2 MiB initially idle, 1,748.2 MiB peak and a 9.270 s
16-request cold burst. Receipt: `artifacts/adaptive-pools/holistic-reviewed/`.
Earlier two-versus-four startup comparisons remain historical measurements,
not relabeled results from this review. Their full matrix was not repeated:
the fixes address limit reductions and the final pre-dispatch boundary, while
the normal unchanged-limit demand calculation is equivalent. No live resource
settings or production workloads were changed.

## Adjacent prepared-memory review

A rejected start could retain a prepared project in the remaining warm worker.
The child's ordinary definition cache is bounded to 8 MiB, but a larger
definition is held separately until its next `start` consumes it. A cancellation
after the definition acknowledgement, a start-frame serialization failure or
an observer setup exception could previously reject the parent call without
retiring that child. A failed definition write could also leave an incomplete
frame. This is separate from the intentionally bounded normal cache.

These pre-dispatch failures now use `ExecutionWorker.retire()`. Rejection and
slot release wait for the existing guardian, process exit and accepted-service
settlement. No protocol, automatic replay, retry budget, concurrency setting or
timeout was changed. Successful dispatch keeps the same transport path.

The existing worker cancellation test is now a five-case table covering
cancellation before and after acknowledgement, definition/start serialization
and observer setup failure. Each case requires retirement to begin, forbids a
`start` frame, and holds rejection until physical exit is confirmed. The four
new cases failed before the fix. The API build and all 92 focused pool, worker,
service, metrics, scheduler and Evaluation tests passed afterward. The focused
headless managed-debugger browser regression, formatting and documentation-link
checks also passed.

The standalone `preparation-retirement.ts` probe sends a generated project with
a 9-MiB description, then deliberately rejects its uncloneable start input. It
needs no database or deployment settings. Bundle it with:

```powershell
yarn node deploy/studio-server/scripts/build-adaptive-pool-study.mjs artifacts/adaptive-pools/preparation-retirement.mjs preparation-retirement
```

Under the same two-CPU / 4-GiB Linux envelope, the previous reviewed image left
the original worker alive and failed the probe. The fixed image
`sha256:b1bc24ba3b1a08fdfaac3619a9d65f3704a0c28f6f0c7ffa3293f7b99700e6ab`
proved that worker dead before rejection returned, then completed a fresh
recorded graph through its replacement. The recording parsed successfully;
final close left zero workers and zero recording captures. Receipts:
`artifacts/adaptive-pools/preparation-before.log` and
`artifacts/adaptive-pools/preparation-after.log`.

The review also checked process registries, frame/sender buffers, accepted
service ledgers, session disposal and parsed-project cache ownership. No further
confirmed defect was found in those paths. The earlier load measurements remain
historical: this targeted cleanup does not remove the documented cold-burst
latency tradeoff, and the full benchmark matrix was not repeated.

## Repeated cancellation review

A follow-up Linux reproduction found that four consecutive client cancellations
after definition preparation could exhaust a one-worker pool's crash-replacement
budget. These were confirmed, deliberate process retirements before dispatch,
but the supervisor classified every retirement as an unexpected worker failure.
The result was zero workers and permanently failed readiness until restart.

`ExecutionWorker` now reports an explicit pre-dispatch cancellation retirement
cause after the existing physical cleanup proof. Only the cancellation path can
set it; a cancellation arriving after an existing failure cannot relabel that
failure. The supervisor replenishes a deliberately cancelled worker without
spending or resetting the prior crash budget. No execution is replayed. Actual
worker/startup faults retain the three replacement attempts and 250/500/1,000 ms
backoff. Guardian loss and unconfirmed retirement still fence capacity.

The pool regression interleaves repeated cancellations with genuine failures,
checking that cancellation does not exhaust or reset the failure allowance.
The worker cases also check the reported retirement cause, including failure
followed by cancellation. The standalone preparation probe now follows its
oversized-definition case with four real cancellations and another recorded
execution, all in the same pool.

The API build and 94 focused tests passed, including the failure-before-cancel
case and the unchanged genuine-crash backoff/fencing checks. The focused
headless managed-debugger regression and documentation checks also passed.
The Linux image is
`sha256:590b594023385ade35cf48090b6cd1597b1b424588ecc2c940683ce63d7aa3a4`.
In the two-CPU / 4-GiB envelope it released the oversized prepared definition,
completed a recorded recovery run, survived all four cancellations and completed
another recorded run. Both recordings parsed. Final close again left zero
workers and recording captures. Receipts: `artifacts/adaptive-pools/cancellation-before.log`,
`cancellation-after.log`, `cancellation-unit-before.log` and `cancellation-tests.log`.

Earlier image IDs and load measurements above remain historical evidence, not
results from this correction. The full benchmark matrix was not repeated; this
changes pre-dispatch cancellation recovery only. The cold-burst tradeoff, normal
startup bound, admission ceiling, observation windows and deployment resource
settings remain unchanged.

## Focused test ownership and maintenance

The routine regression layers have distinct jobs:

- `hosted-execution-pool.test.ts` uses controllable workers and a fake clock for
  admission, startup permits, waiting, idle expiry, resizing, draining and
  replacement policy. It advances the real configured deadlines without
  sleeping. It checks both sides of the idle and worker-wait deadline and keeps
  failed teardown from producing unrelated unhandled rejections.
- `hosted-execution-worker.test.ts` drives framed messages and controlled
  process/guardian acknowledgements. It protects definition/start cancellation,
  stale replies, original failure causes, capture credits and physical-exit
  custody. These are separate from the pool's logical policy checks.
- `hosted-execution-services.test.ts` owns accepted service operations, fresh
  request context, transfer/capture ownership and recording handoff. Similar
  looking cancellation cases cover different settlement boundaries and remain.
- The execution case in `metrics.test.ts` uses distinct nonzero lifecycle
  counts and verifies their return to idle. Zero-only fixtures cannot detect
  swapped warming/retiring gauges or observations left stale after settling.
- `preparation-retirement.ts` is the real-process check for oversized-definition
  release and repeated cancellation recovery. `adaptive-pools.ts` owns the
  deliberately longer Linux memory/burst measurements. The latter is not a
  routine unit-test substitute and its observation windows must not be shortened.

The December 1 test review removed the duplicate standalone crash-retry loop.
Its guardian check had only run after the pool was already unusable; it now
checks guardian loss with an active owner, cold waiters and delayed retirement.
The combined cancellation/crash test remains authoritative for finite retries.
It uses four initial cancellations plus one between subsequent failure stages,
rather than repeating four at every stage, and also tests cancellation after
the third tolerated crash. The distinct process-exit and recording tests were
retained. No serving code or timeout changed in this test-only review.

Validation: the 60 focused pool/worker/service/metrics tests and the seven API
test-selection checks passed. The API typecheck, final 14-case pool repeat,
test-style policy, formatting and documentation-link checks also passed. Review
receipts are under `artifacts/adaptive-pools/test-review-*`. Existing Linux and
browser receipts remain applicable to the unchanged serving code; no broad load
study was rerun for this test-only cleanup.

Commit preparation also passed the complete root `test:style` gate, repository
file-tree/import checks, and an API typecheck after the style gate rebuilt Core.
