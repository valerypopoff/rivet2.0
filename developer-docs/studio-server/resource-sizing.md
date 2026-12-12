# Capacity and sizing

## Separate execution profiles for production and staging

| Environment | Workers | CPU and memory per worker | Scaling |
| --- | --- | --- | --- |
| [Production](../../deploy/studio-server/installations/production.values.yaml) | 2–7 | 2 CPUs, 4 GiB | Execution HPA, 75% CPU |
| [Disposable staging](../../deploy/studio-server/installations/staging.values.yaml) | 1 | 1 CPU, 4 GiB | Fixed |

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
