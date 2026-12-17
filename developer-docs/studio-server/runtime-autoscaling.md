# Runtime autoscaling

See [capacity and sizing](resource-sizing.md#separate-execution-profiles-for-production-and-staging)
for worker counts, CPU and memory requests and deployment-specific settings.

Production uses CPU-only scaling. The deploy command never probes for an adapter or
changes scaling policy. Two workers can admit up to 64 concurrent runs.
External calls may fill those slots at low CPU. Monitor real concurrency
and admission rejections before changing the two-worker minimum.

The chart defaults `autoscaling.execution.targetActiveRunsPerPod` to zero.
If an adapter later exposes `rivet_published_execution_active_runs` for
execution pods and the HPA controller can read it, set the target explicitly
in `production.values.yaml`. A target of 19 leaves about 40% headroom per
worker. The [HPA uses the larger replica recommendation](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/#scaling-on-multiple-metrics).
An unavailable metric after activation can inhibit scale-down.

An upgrade renders the live worker and proxy counts so Helm avoids resetting
either workload to its minimum. The HPA can change those counts again during
the migration hook. The execution HPA waits for five minutes of lower
recommendations before removing capacity, then removes at most one worker per
150 seconds. A rolling replacement can overlap that removal. At the two-worker
floor, allow for a single serving worker during an upgrade.

The preStop delay is 120 seconds for execution, five seconds for control and
420 seconds for the proxy.
Shutdown grace is a ceiling for the complete termination sequence. Kubernetes
can finish earlier when the running work has settled.

## Local rollout measurements

- Hold two workers at the configured admission limit with gated loopback
  requests. Check that the next request receives `capacity-exceeded` and
  that capacity returns after release. A computed replica recommendation
  excludes scheduling delays, metric collection and cold starts.
- In an isolated cluster with Metrics Server, run published echo traffic
  alongside a bounded CPU workload. Check each response against its unique
  input and verify recording readback. Track CPU relative to requests, desired
  replicas and time to readiness. Report failed or unknown outcomes separately
  without replaying execution.
- Upgrade under load. Allow space for the migration Job and replacement pods.
  Check the rendered counts, HPA decisions and actual serving workers during
  termination. A terminating pod can still appear ready. Measure control API
  availability separately with authenticated `/api/config` probes.
- Use work that spans the drain interval to test long requests. A short echo
  workload cannot establish continuity for long runs. A single-node rehearsal
  also omits zone spread, production placement constraints and cloud routing.
