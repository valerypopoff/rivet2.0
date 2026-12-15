# Capacity and sizing

## Separate execution profiles for production and staging

| Environment                                                                        | Workers | CPU and memory per worker | Scaling                |
| ---------------------------------------------------------------------------------- | ------- | ------------------------- | ---------------------- |
| [Production](../../deploy/studio-server/installations/production.values.yaml)      | 2–7     | 2 CPUs, 4 GiB             | Execution HPA, 75% CPU |
| [Disposable staging](../../deploy/studio-server/installations/staging.values.yaml) | 1       | 1 CPU, 4 GiB              | Fixed                  |

The native [autoscaler](runtime-autoscaling.md) needs no separate application
controller. Each worker admits up to 32 published runs by default. Verify the
runtime setting in [Deployment](deployment-status.md) before estimating
capacity. CPU alone can miss workflows waiting on external services.

## Before running a trial

- Check node placement, anti-affinity, regional storage quotas and space for
  the migration Job and rollout. Count control, web, proxy, evaluation and
  support requests separately from execution. One worker may be draining.
- Budget database connections at the maximum replica count. Include pools for
  every process, the migration Job and other users of the instance. Keep
  headroom for recovery and verify provider limits before raising concurrency.
- Use a disposable environment and pin the images, schema, requests, admission
  limit and workload. Include both CPU-bound work and long external waits.
  Verify outputs and matching recordings. Track rejected runs, errors, queue
  time, p95 latency, memory peaks and HPA scale-out and scale-in.
- Compare idle, sustained, burst and rolling-upgrade behavior. Record the
  actual number of serving workers. [Monitoring](resource-monitoring.md)
  samples may miss short peaks. Local [measurements](runtime-autoscaling.md#local-rollout-measurements)
  and a green staging smoke do not establish a production capacity limit.

## Compare recorded endpoint runs locally

Build both revisions first, including the API test helpers. Use the same
local API image by digest, a fresh output directory for each run and the
current checkout's driver. The driver creates private Docker services and
publishes a synthetic workflow in each build's own PostgreSQL and MinIO.
It never needs a deployment URL or an operator credential.

```sh
node scripts/benchmark-recording-memory.mjs \
  --original "$BASELINE" --candidate "$CANDIDATE" --image "$IMAGE_ID" \
  --output "$RESULTS" --backend managed --settings-backend postgres \
  --profile production --api-profile execution --pending-writes 100 \
  --workload small --batches 16 --samples 48 --rate 16 \
  --warmup-batches 3 --warmup-samples 48 --first-side original
```

- Repeat with `--first-side candidate` and a fresh output path. Compare
  whole paired batches. Include slow batches and report uncertainty for
  the change in pooled HTTP p95. Use `chain` for a 100-node sequence and
  `mixed` for a 1 MiB payload every eighth request.
- For one full burst per batch, set `--rate 0 --samples 32 --warmup-samples 32`.
  More samples start replacement requests as soon as HTTP responses arrive.
  To exercise continuous replacement at the four-slot limit use
  `--profile smallest --rate 0 --samples 128 --batches 8 --warmup-batches 2 --warmup-samples 32`.
  Verify 1,088 distinct recordings per side including warmups. Treat any
  capacity rejection as a failed comparison. When the baseline fails warmup,
  repeating the candidate on both sides can verify correctness but cannot
  measure a speedup. [Async tails](workflow-publication.md#endpoint-responses-and-async-completion)
  can hold permits beyond their HTTP replies.
- To probe [recording gaps](recording-durability.md#when-execution-outpaces-recording)
  without a drain between bursts, keep those four clients and warmups but use
  `--samples 2048 --batches 1`. Check all 2,112 IDs per side, including warmups.
  The audit checks exact membership and reports counts on a mismatch to avoid
  formatting a large diff. Reconcile missing IDs with execution evidence and
  admission logs. Count unavailable replays separately from absent history.
  A successful HTTP response alone cannot pass the replay audit.
- Separate pool growth from steady bursts. A published slot permits work
  while its execution process can still be starting. Watch
  `rivet_hosted_execution_workers` for the published pool between batches.
  A fixed number of warmups does not guarantee 32 ready workers. For a
  fully warm measurement, verify ready counts and zero starts during timed
  batches. Keep the growth measurements and audit the preparation requests.
- For sustained load, replace `--samples` with `--duration-seconds`, set
  `--batches 1` and use a positive rate. Compare queue peaks and drain time
  separately from response latency. Once both the write queue and the handoff
  buffer fill, HTTP can succeed while replay is lost. Inspect changes in
  `rivet_workflow_recording_persistence_dropped_total` and
  `rivet_workflow_recording_persistence_failures_total` when metrics are enabled.
  A single run can fail at several stages. Require both replay audits to
  match every request, including warmups.
  For a repeatable pressure check use `--rate 64 --batches 1 --samples 512`
  and `--warmup-batches 2 --warmup-samples 32` with the same pending limit. Repeat
  with `--samples 2048` to see if the queue keeps growing. Inspect
  `rivet_workflow_recording_persistence_active_writes` alongside
  `rivet_workflow_recording_persistence_queue_depth` and
  `rivet_workflow_recording_persistence_pending_handoffs`. Repeat the four-client
  comparison with `--pending-writes 4`. Check `peakPendingHandoffs` separately
  from `peakPendingWrites` and require all 1,088 replays on each side after
  drain. [Up to four small durable roots](recording-durability.md#numeric-bounds)
  can overlap. Include mixed payloads to exercise the serial path as well.
- At 64 starts per second, four continuously busy writers have an average of
  62.5 ms per recording before the queue grows. Time registration and outcome
  separately from manifest commit, object upload, publication and notification.
  Check PostgreSQL WAL sync time alongside object latency when CPU is spare.
  Publication includes handoff readiness on success. A separate ready update
  belongs on the [pending recovery path](recording-durability.md#storage-history-and-recovery).
  Count receipt updates separately from notifications, since a single update
  can acknowledge several deliveries. Verify that the final drain includes
  every receipt. Count missed starts separately from HTTP errors, failed
  replays and saved replays missing execution evidence. Repeat without timing
  probes and compare client latency across matched windows.
- A build that drops recordings does less storage work. Keep its failed
  pressure comparison and report latency there separately. For a latency
  comparison at the same rate, use short paired batches (for example,
  `--rate 64 --samples 64 --batches 16`) and require complete audits on both
  builds. Draining between batches cannot establish a sustained service rate.
- Inspect `manifest.json`, `samples.jsonl` and `result.json` or `failure.json`.
  Cleanup waits for Docker auto-removal before removing the run's network.
  A persistent cleanup error fails the command even if the audits passed.
  Check the named resources before retrying. Keep unrelated services intact.

Docker's production profile enforces a two-CPU quota. The production chart
requests two CPUs without that quota. Confirm latency with the intended
resource policy on isolated capacity. Keep load tests off shared CI workers
and verify that provisioning test capacity cannot displace staging workloads.
