# Runtime autoscaling

[Production](release.md) scales its execution StatefulSet between two and
seven workers. Each requests two CPUs and 4 GiB and admits at most 32 published
runs. The CPU target stays at 75%. Disposable staging uses one CPU and 4 GiB
for a single fixed worker. Its timing cannot predict production capacity.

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

A December 12 Node check held 64 loopback HTTP requests open behind two
instances of the compiled admission controller. Both reached 32 active runs.
The 65th request received `capacity-exceeded`. Both accepted new requests once
the waits finished and all permits were released. A target of 19 gives a raw
recommendation of four workers for 64 runs. This calculation excludes HPA
sampling, scheduling delay and cold starts. The live custom metric remains
unmeasured.

The December 12, 2026 check used a disposable single-node Kind cluster,
Kubernetes 1.36.4, Helm 3.22.1, Metrics Server, PostgreSQL and MinIO. It
exercised the chart, real API images, migration hook, proxy, published smoke
project and recording readback. The single-node fixture omitted cloud routing,
zone spread and required pod anti-affinity. This is a local functional check.
Production traffic capacity and GKE scheduling time remain unmeasured.

The first load ramp used a deliberately small 250m CPU request. Published
traffic drove the HPA from two to four to seven ready workers. Helm retained
all seven at the start of the upgrade. Raising the request to two CPUs and
4 GiB per worker on this node left replacements waiting for memory until the
HPA scaled in. That upgrade took 11m22s including smoke. Reserve enough
capacity for the migration Job alongside the running workers.

The final upgrade changed pod annotations to force replacements on the
same locally built image. Both old and new workers had the full 120-second
drain. Helm took 402.2s including the wait for the migration Job to fit.
Authenticated smoke and recording readback brought the total to 403.3s.
Pods were sampled about every 2.6s. The HPA reduced the desired count from
three to two during replacement, leaving one worker serving for part of
the rollout. Kubernetes could still count terminating pods as ready.

The client targeted 12 published echo requests per second and verified the
unique input in each response. All 4,280 requests from complete five-second
sampling intervals inside that upgrade returned the expected output.
Across the whole exercise, 17,136 of 17,137 echo requests succeeded. One
client fetch failed between the second and third upgrades while the pods
were stable. Its cause is unresolved. No execution was retried. Long
requests and the former 300-second continuity guarantee remain unverified.

For a separate scale-out check, both workers started ready with the managed
two-CPU and 4 GiB requests. The client continued the echo traffic and added
a published workflow with a 175ms CPU-bound Code node for 75 seconds. The
target was 24 additional requests per second with at most 14 in flight.
All 1,621 CPU-bound runs returned the expected result. Median latency was
185ms and p95 was 197ms. The HPA reached 117% of requested CPU against its
75% target, requested four workers after 41s and had four ready after 46s.
This measures a short CPU burst. The earlier seven-worker maximum was
observed with the smaller CPU request.

Across three replacements of the singleton, the interval between successful
authenticated `/api/config` responses spanning each restart was 12.7–13.7s.
Probes ran about every 900ms with a 10s timeout. These are observed response
gaps, including a timed-out probe per restart.
