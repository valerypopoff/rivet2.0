# Adaptive execution worker pools

Admission determines how many runs can be active. Workers consume memory
while resident, so the supervisor starts processes on demand. A local Linux
comparison at a 16-run limit measured about 81% less idle memory, similar
peak memory and a slower burst from idle. Recheck those tradeoffs with the
[installed limits](runtime-autoscaling.md) before changing the policy.
Worker processes within a pod and Kubernetes replicas scale independently.

## Policy and invariants

- Prepare one worker per pool before initial readiness. Start the first spare
  immediately when real work takes the only worker. If two or more workers
  are all busy and nobody is waiting, allow 50 ms for brief overlap to clear
  before starting another spare. This avoids launching a process on the request
  path merely because a pause caused two short runs to overlap.
- Grow immediately for confirmed waiting work, with at most two concurrent
  startups per API process, shared across its pools. Spare growth and demand
  growth both respect the configured capacity.
- When a confirmed lease releases a healthy worker, start a 30-second idle
  grace period for it and one available spare. Otherwise steady traffic can
  expire the spare and force the next request to launch its replacement.
  Other workers keep their own deadlines. Retire the oldest available workers
  until one remains when the pool goes quiet. Do not use CPU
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
- A one-shot published endpoint can return logical admission when the worker
  confirms graph completion. Its lease stays exclusive through recording and
  service settlement. A replacement uses the existing worker wait. Counting
  both the settling lease and its replacement as new demand would let the pool
  start excess processes. A live async branch keeps admission. Multi-root
  leases retain admission across their roots.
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

The local suite covers lifecycle and replacement ordering alongside the real
worker tests. `candidate-contracts.ts` checks that increasing a limit stays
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

## Resizing and retirement

Physical demand counts assigned leases and confirmed waiters. An unused
admission grant must not keep workers warm after a limit reduction. Include
required replacements when deciding which idle workers to retire. Wait for
confirmed retirement before replacing them. Check final availability and
reserve inside the pre-dispatch boundary so a closing pool can report a
known uninvoked request.

### Prepared definitions

The child can hold one oversized definition awaiting `start`, outside its
bounded ordinary cache. Cancellation after acknowledgment, partial definition
writes, serialization errors and observer setup failures must retire the
worker before releasing its slot. `ExecutionWorker.retire()` waits for the
guardian, process exit and accepted service work to settle.

### Repeated cancellation

Intentional cancellation before dispatch retires the child with an explicit
cause. Replenish it without consuming or resetting the existing crash budget.
A late cancellation cannot reclassify a fault. Real startup and worker
failures keep their replacement backoff. Guardian loss or unconfirmed exit
fences capacity. Never replay work automatically.

Exercise limit reductions with unassigned grants, full physical capacity,
an oversized definition, interleaved failures and cancellations, and a
successful recorded run afterward.

The standalone `preparation-retirement.ts` probe sends a generated project with
a 9-MiB description, then deliberately rejects its uncloneable start input. It
needs no database or deployment settings. Bundle it with:

```powershell
yarn node deploy/studio-server/scripts/build-adaptive-pool-study.mjs artifacts/adaptive-pools/preparation-retirement.mjs preparation-retirement
```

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

Test guardian loss with an active owner, cold waiters and delayed retirement.
Interleave cancellations and crashes to verify that cancellation does not
consume the retry budget or reset the accumulated crash count.
