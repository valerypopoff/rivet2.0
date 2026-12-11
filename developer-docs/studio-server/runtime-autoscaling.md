# Runtime autoscaling

[Production](release.md) scales its execution StatefulSet between two and
seven workers. Each requests two CPUs and 4 GiB and admits at most 32 published
runs. The CPU target stays at 75%. Disposable staging uses one CPU and 4 GiB
for a single fixed worker. Its timing cannot predict production capacity.

At deploy time the production job queries the Kubernetes custom metrics API
for `rivet_published_execution_active_runs` on this release's execution pods.
A readable per-pod sample, including zero, adds an HPA Pods metric with a target
of 19 runs per worker (60% of the admission limit rounded down). The
[HPA uses the larger replica recommendation](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/#scaling-on-multiple-metrics).
An absent adapter, missing sample or unavailable read permission keeps CPU-only
scaling and logs that choice. The next deployment checks again. A failed
metric after activation can inhibit scale-down. Monitor adapter health and
capacity rejections, especially while calls wait on external I/O.

The chart defaults `autoscaling.execution.targetActiveRunsPerPod` to zero.
The deployer can enable it when the adapter publishes a Pods metric through
`custom.metrics.k8s.io/v1beta2` or `v1beta1`, the deployer can read the gauge
in `rivet` and the HPA controller can consume it. The production discovery
check on December 12 exposed only the resource metrics API. No adapter was
installed as part of this change.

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
gaps, including a timed-out probe per restart. The first live cutover still
inherits the old pod's longer lifecycle hook.

## Legacy OnDelete controller

The earlier journal-based controller and paired pools remain application
runtime for legacy installations. Preserve the image's embedded import closure
when deleting release tooling after the observation period.

### Scope and delivery status

The optional [300-second request-continuity profile](archive/production-update-continuity.md)
also qualifies long requests admitted during real proxy HPA removal. On first
adoption the deployment journal pauses proxy scale-down before creating its
ingress bridge, retains scale-up, and lets the owning Helm rollout restore the
original policy after protected normal pods settle. Execution retirement and
accepted-work guards are unchanged.

Opt-in implementation, not a general GKE capacity certificate. One installation
was enabled through the explicitly approved operation-scoped maintenance waiver
recorded in [runtime qualification](archive/runtime-ha-qualification.md); that exception
does not manufacture provider qualification for this policy or other installs.
Existing/local/non-HA installations keep their behavior. Ordinary HA execution
HPA still adds capacity only. The new controller replaces that HPA when enabled;
it is never a second writer of the same replica count.

The compact singleton layout has **six baseline pods**: one proxy, one web,
one developer backend (including rare maintenance), two execution owners, and
one independent controller. Developer workloads do not scale with customer
traffic. The controller uses the API image but starts only a small Node program,
with no application DB pool, app key, storage credentials, editor or workflow.

An explicit idle staging exception, `ha.stagingSingleExecution`, permits a
one-worker floor only in `rivet-staging-*` namespaces with this controller.
Production evidence rejects that flag and still requires two workers. Staging
scale-in keeps at least one confirmed serving peer, the startup fence, route
withdrawal, accepted-work drain and the 100% execution disruption budget. Normal
production scale-in still confirms two serving peers.
The staging two-to-one floor transition can finish an already-owned retirement
under its original two-peer policy, then adopt the lower floor after completion.
It never changes the policy halfway through an accepted-work drain or replays a
scale/delete command. All other unfinished-policy or image mismatches stay blocked.

Paired replacement separates bounded scaling recommendations from retirement
capacity: accepted slot and CPU demand must fit the candidate pool even at the
configured maximum. A rollback to smaller workers therefore retains the old
owners when the candidates cannot carry their load. The same paired path handles
admission-limit changes without an image change; it cannot silently fall back to
serial replacement with mixed limits inside one pool.

See
[separate execution profiles](resource-sizing.md#separate-execution-profiles-for-production-and-staging)
for protected configuration, temporary three-worker test capacity and rollout
capacity versus throughput validation.

Apply `gke-runtime-autoscaling.yaml` after `gke-ha.yaml`, `gke-runtime-ha.yaml`
and `gke-compact-edge.yaml` in a qualified installation. This policy enables
proxy HPA (1 to 4), with a five-minute downscale window and at most one removal per
minute, and execution controller scaling (2–10). These bounds are not measured
throughput. Never raise `postgres.maxConnections` just to pass rendering: use the
Rivet connection allowance within the real provider limit, preserving capacity
reserved for other applications on a shared database/instance. The chart budgets
maximum execution capacity, deployment surge, scheduler pools and
maintenance/restore connections.

The generic 2–10 overlay is not an installation-specific capacity approval.
With singleton control, the default 30 reserved connections, query pool of 10 and
the standard restore/scheduler/surge budget, a 200-connection Rivet allowance fits
at most 7 execution owners (186 budgeted connections); 8 needs 203 and 10 needs 237.
Set a lower reviewed `autoscaling.execution.maxReplicas` in installation values
rather than consuming other applications' headroom. This arithmetic is a safety
ceiling, not throughput or provider-capacity evidence.

Production enablement requires `evidence.runtimeAutoscaling`, bound to exact
source, images, chart and canonical controller-policy digest. Promotion accepts
`--runtime-autoscaling-evidence <receipt.json>`. Old HA, compact or singleton
receipts cannot qualify automatic retirement. Required GKE checks are exported
as `HA_AUTOSCALING_CHECKS`; do not fabricate receipts from unit tests or reuse
another image's results. Publication, provider tests and rollout need separate
approval. None are performed by local verification.

Use the separate [qualification publication workflow](archive/runtime-ha-qualification.md)
after the exact isolated experiment and cleanup. It attaches evidence to the
original successful main candidate without rebuilding its tested images. It does
not run GCP tests or deploy workloads; install the qualified replicated bridge
before its separate same-image control ownership transition.

## Policy and demand

[Built-in resource monitoring](resource-monitoring.md) is an observation-only
path. The autoscaler does not consume its sampled history, reporting counts or
approximate percentiles; its existing live admission and Kubernetes metrics
remain authoritative for scaling decisions.

Paired HA can explicitly reserve temporary overlap through
`ha.executionPools.maxSurgeReplicas` (default `0`). Its physical ceiling is the
normal maximum plus these temporary slots; normal demand and each serving pool
remain capped by `autoscaling.execution.maxReplicas`. A seven-worker installation
can therefore replace seven owners together with seven temporary slots, without
raising everyday autoscaling to fourteen. The chart includes this full physical
ceiling in its database budget, and planning never shrinks the serving pool to
fit. Temporary capacity is a top-level controller configuration field, omitted
when zero. It stays outside the steady scaling policy and its digest so that
predecessor controllers and installed-upgrade planning retain the same normal
scaling identity. The full qualification configuration and certified physical
ceiling bind the temporary allowance; changing it still requires qualification.

Use the explicit protected `production.executionPoolCapacity` target when
qualifying a larger overlap allowance against an existing paired installation.
It carries only `maxSurgeReplicas` and the reviewed `maxConnections` allocation;
it preserves the observed production settings and values digests.
Staging policy and proposed production values must agree with it. Retained
staging's PostgreSQL allowance must be prepared and settled before testing; the
test checks it read-only and never resizes it automatically. This check follows
the qualified surge settings on every release, including after the one-time
capacity target is removed. A terminating or still-reconciling database is not
settled. This metadata is not
a measurement of the shared production SQL server's actual connection limit.
Verify its limit and other applications' allocation before activation. Existing
ten-connection query pools with seven normal and seven temporary workers require
305 connections under the current restore/scheduler/reserved assumptions; the
200-connection example above intentionally rejects that overlap.

Capacity remains in `autoscaling.execution.minReplicas`, `maxReplicas` and
`targetCPUUtilizationPercentage`. Set `autoscaling.execution.enabled=false`,
`autoscaling.executionController.enabled=true`, `metrics.enabled=true` and
enforced published admission. The chart rejects two execution replica writers,
developer autoscalers, missing disruption budgets and maintenance validation.
Execution CPU requests and the Kubernetes Metrics API must be available.

Each serial reconciliation reads the exact StatefulSet/pod UIDs, retirement
incarnations, occupied slots and CPU samples. It takes the larger aggregate slot
and CPU recommendation, bounded by the approved range. Slots count accepted runs
waiting on external providers and scheduled published work, not only CPU-heavy
execution. Targets default to 60% occupied slots and 75% CPU requests.
Pending/unready/replaced pods, unexplained inconsistent limits, stale/missing metrics,
failed exec, a foreign HPA or unknown ownership block mutations instead of
becoming zero demand.

The [live concurrency control](deployment-status.md#live-published-execution-concurrency)
changes a saved override, not Helm's bootstrap value. A capable worker exposes
its applied revision, installation, deployment default, active count and limit
through the private retirement socket's read-only `/admission` route. The API
side retains loopback/capability authentication; the Unix socket remains mode 0600. The bounded exec sample carries one coherent report alongside the existing
metrics, checks the process incarnation and verifies the default against the
Pod's protected environment. No revision labels are added to metric series.
Installation identity is the existing restore/deployment identifier, preserved
verbatim (including case and punctuation), not a newly normalized Kubernetes
name. Settings and telemetry compare the complete identity exactly; a similarly
spelled installation never inherits another installation's override.

While valid revisions converge within a pool, growth uses the smallest observed
limit. New shrinkage is paused and idle stabilization resets. An already-owned
retirement may finish draining accepted work but waits for convergence before
removal. The controller confirms the observed policy again before recording a
new retirement/removal intent; a changed policy leaves no unissued intent to
recover. Stable updates restart stabilization without changing the immutable
deployment-policy digest. In an owned paired replacement, both real pools are
validated before converting demand into the candidate's smallest observed
capacity; CPU, physical-Pod and connection-budget checks still apply.

An older worker can use the prior metrics-only contract when the socket returns
403/404 for this new route. Mixed legacy/capable workers are accepted only at
the same deployment-default limit. A supported route returning 503, malformed
content, foreign scope/default or conflicting values for one revision blocks
the capacity decision. Lost settings synchronization preserves accepted work
and its last applied limit; it does not turn an unknown sample into zero load.
Paired observations share inventories/metrics only within one decision, bound
combined exec concurrency to four, and refresh both controllers and the complete
Pod/HPA inventories before authorizing growth or retirement. A restart, scale or
readiness change requires a new observation. No shared read survives a mutation;
all started reads settle on error. Complete guard time and pool read/exec counts
are diagnostic fields in the existing handoff artifact.
Pool completion uses the same bounded read-only observation wait when permitted
candidate growth is still becoming Ready while the required serving floor remains
available, or a confirmed transient controller GET is unavailable. Loss of that
floor stops completion immediately. Old-owner disappearance, exact pool identities, current images,
serving state and the current rollout lease remain required. No scale, withdrawal
or uncertain write is replayed by that wait. A transition verifies once before
its completion checkpoint; recovery of an already completed pool and the later
whole-release health checks still verify live state.
The candidate controller generation must also remain stable and acknowledged
through the Pod observations; a generation change needs a fresh observation.
Missing or stale CPU samples already in the inventory are rejected before Pod
execs. Malformed CPU quantities still fail immediately; valid samples are aged
again after the commands and final inventory reads. Recovery observations that
do not need demand continue without CPU metrics.
After an already-issued scale/removal, observation and journal completion do not
require load metrics or unrelated worker exec. Missing metrics still block the
next capacity decision; they cannot strand an otherwise settled retirement.

Scale-up happens on the next valid sample. Scale-down needs five continuous
minutes of low samples and a one-minute post-scale cooldown. Missing/error
samples reset stabilization. Defaults poll every 15 seconds and reject CPU
timestamps older than 90 seconds. Policy/image changes reset idle stabilization;
they cannot take over an unfinished operation from another policy/image.

Autoscaling is not instantaneous or unlimited. A jump beyond ready admission
capacity can still receive the existing overload response while nodes/pods
start. This change adds no durable submission queue and never replays requests.
Replica caps, provider limits, DB capacity, GCP quotas and provisioning time
remain limits. Measure representative peak demand and retain headroom; an idle
test cannot guarantee arbitrary-spike, zero-error service.

## Retirement, fencing and recovery

The controller CAS-acquires the **same release-operation ConfigMap** as upgrades,
topology transfer and maintenance cutover. `autoscalingProtocol:1` records the
policy, runner lease, token, workload/pod UID and process incarnation. Completed
idle records release their lease every tick. Unfinished records stay protected
even after lease expiry; a replacement controller with the same image/policy
can resume observation once the old lease expires. A second runner, failed CAS,
expired lease or foreign operation cannot mutate execution.
Peer inspection may be slow, so ownership is rechecked after it and CAS-renewed
immediately before the bounded mutating action. An expired/stolen lease cannot
write or clear startup fences. A still-valid but nearly expired lease is renewed
instead of allowing the following request to run into another runner's window.

Scale-down retires one highest ordinal at a time:

1. Persist the target. Patch both the existing pod and OnDelete pod-template annotation
   `rivet.dev/execution-retirement-fence` to its exact name. Wait for Kubernetes
   `observedGeneration`. A replacement of that ordinal reads the downward-API
   annotation and refuses to spawn API/executor children. The existing pod's
   annotation likewise fences a container restart that retains the same pod UID.
   Both writes must be confirmed before withdrawal. Other ordinals and
   already-running accepted work are unaffected.
2. Reconfirm two Ready serving peer UIDs/incarnations. Use Kubernetes exec to
   request withdrawal through the existing supervisor socket. Do not expose the
   loopback retirement endpoint or distribute its token. Wait for the public
   execution Service's EndpointSlices to exclude the UID, plus the withdrawal
   delay (chart minimum 60 seconds).
   The delay starts at the first confirmed absence, **not** when withdrawal was
   requested. Consecutive fresh samples must cover the full interval. A route
   returning, failed observation (including journal access), controller restart,
   backwards clock or gap greater than 2.5 polling intervals resets the proof.
   Legacy journals without that proof restart it conservatively. This additive
   journal field does not change the protocol version or database schema.
3. Begin the existing API/executor drain once. Wait for actual `drained` status,
   including accepted runs and recording durability. Active counter zero is
   insufficient. No timeout force-kills accepted work, including paused runs.
4. Reconfirm peers, target drain and startup fencing. CAS-patch the scale
   subresource with workload UID/resourceVersion/old-count preconditions. Wait
   for the old UID to disappear, clear only its startup fence and close the
   operation. The fence prevents a newly recreated tail from accepting work in
   the status-check/scale-down race.

Scale-down completion requires the retired ordinal itself to disappear, not
merely its old UID. An unexpected replacement at that removed ordinal blocks
completion and preserves the template fence for inspection; it is not silently
treated as a successful shrink or deleted as if it were the recorded owner.

If demand returns during drain, capacity can grow within the same cap. If higher
ordinals were added, never shrink through them. Clear the old startup fence and
UID-precondition-delete only the confirmed drained interior owner, then wait for
its replacement to serve before completing.
The existing pod's fence is never cleared: it vanishes only with that exact pod.
Only the template fence is removed, so new capacity can start normally without
reopening a retired process during UID-precondition deletion.

Execution PDB becomes `minAvailable: "100%"`, so voluntary node eviction cannot
bypass drain. This may delay node scale-down/maintenance: a small application
baseline does not guarantee that every extra node immediately disappears.
Qualified tools explicitly remove owned, drained processes. PDBs cannot protect
against forced node loss, OOM or arbitrary administrative deletion.

Writes are not blindly retried. Lost acknowledgements are observed through
actual scale/pod/retirement state. An unconfirmed intent blocks for inspection;
it is not assumed unsent. Never erase an unfinished journal, replay its begin,
clear a startup fence manually, force-delete a busy owner or manually scale the
StatefulSet just to finish a deployment. Preserve journal, sanitized controller
logs, UIDs/incarnations, generation and EndpointSlices for recovery.

## Deployment and security

### Startup-fence convergence and inherited annotations

A StatefulSet template annotation is copied to every new ordinal. A fence naming
`execution-2` only blocks startup of ordinal 2; a newly added ordinal 4 can inherit
that value without being fenced itself. The controller classifies absent, self,
valid same-workload inherited, and malformed/foreign values explicitly. Only a
valid inherited value may be replaced while retiring its exact UID/incarnation
under the current journal lease. Self-targeting pod fences are never cleared;
they disappear with that pod, including during interior-owner replacement.

New retirements retain the root autoscaling journal protocol and add a versioned
`fence` intent with template/pod previous values and confirmation bits, bound to
the workload UID, pod UID, incarnation and retirement operation ID. Each metadata
patch rechecks the process and the journal lease, and uses UID/resourceVersion
preconditions. Lease authorization occurs after the final potentially slow
resource/process inspection, immediately before PATCH; inspection cannot renew
an already expired lease. Lost replies are observed from actual metadata. Only an unchanged,
recorded before-value can converge through another conditional metadata patch;
confirmed metadata that disappears or any divergent identity/value blocks.
The controller waits for both annotations and StatefulSet observed generation
before issuing withdrawal. This is not retry permission for exec, drain, delete,
scale, uploads or workflow execution. Kubernetes JSON requests explicitly frame
their bodies, including DELETE's UID precondition; transport tests inspect the
actual received body rather than only the caller's arguments.

Fence-step intent ends with its retirement: settling removes it from the
journal. Earlier interrupted ordinary growth records with no retirement target
and `scale.nextPhase: complete` discard obsolete fence-step history before
acquisition. They still verify the exact pending scale UID and
replica result; this is observation-only recovery, not permission to reissue
the scale command. Active retirement intents remain identity-validated.
Regression coverage completes a retirement, loses a later scale-up reply, then
recovers under another runner without another mutation; it also reads earlier
journals containing retained fence history.
An unexpected runtime fence still blocks a completed record and retains its
diagnostic history; this compatibility rule never clears Kubernetes annotations.

If reconciliation and lease cleanup both fail, an `AggregateError` preserves
the original failure first and cleanup failure second. An uncertain release
does not reset the journal or steal its lease. The HTTP matrix combines a lost
fence-patch response with an unavailable cleanup read and checks lease expiry
before replacement-controller recovery, without replaying the successful patch.

Legacy unfinished `fencing` records without step provenance remain observation-only.
They require the explicit [fence recovery procedure](archive/deployment-operations.md#recovering-an-inherited-execution-startup-fence).
An old image/policy cannot be replaced to bypass an unfinished journal. Confirmed
repair evidence retained by an older controller is scoped to its exact retirement
target, not authority for a later ordinal's retirement.

The HTTP/WebSocket regression matrix includes inherited annotations after growth,
loss before/after either metadata write, fresh-runner recovery, identity/lease
changes, and eventual interior replacement followed by a later retirement.
The restart case retains an unexpired crash lease: the distinct replacement
runner must perform only reads until expiry, then own the resumed journal.
A second call using the original runner alone is not restart coverage. The
operator command has separate binding, refusal and metadata-only tests. These
include lease expiry during final reads/peer inspection, explicit expired-plan
renewal after lost acknowledgement, and preservation of confirmed metadata and
the original failure when lease cleanup also fails. These
local stand-ins are authored from Rivet's consumed Kubernetes contract; they do
not establish GKE routing/capacity qualification. The optional Postman CLI was
unavailable during this repair, so mandatory checks use the existing real Node
HTTP/WebSocket fixtures rather than client-method stubs or a paid environment.
The HTTP fixture retains each object's resourceVersion independently: renewing
the ConfigMap lease must not spuriously change the StatefulSet's version.

For a separate real-API/scheduler check, create a fresh disposable local minikube
profile with a `rivet-fence-` name, preserve the current context, and import a
local `rivet-local/autoscaler-fence:` API image. Then run:

```powershell
$env:RIVET_FENCE_LOCAL_PROFILE='rivet-fence-<owned-local-operation>'
$env:RIVET_FENCE_LOCAL_IMAGE='rivet-local/autoscaler-fence:<local-candidate>'
yarn node deploy/studio-server/scripts/verify-execution-fence-local.mjs
```

This runner accepts only an explicit local minikube Docker container, not a
host kubeconfig or production context. It records container/namespace UIDs and
evidence under `artifacts/rivet-fence-*`. It exercises a failed pod patch,
resume, growth during withdrawal, a held active-work counter, interior owner
replacement and later retirement of inherited annotations back to two owners.
The probe uses the chart's `Parallel` pod-management policy. Synthetic CPU
samples isolate metadata/scheduler behavior; the probe is not a graph runner,
database/recording acceptance test, representative load test or GKE certificate.
Keep real supervisor/storage and browser regressions as separate mandatory
checks. Inspect the result, then remove only the freshly created profile after
rechecking its recorded immutable Docker ID. Failed-run namespaces are retained
inside that disposable profile for diagnosis until profile cleanup; never target
a pre-existing local cluster to make cleanup convenient.

Repair delivery snapshot (2026-10-25): local HTTP/WebSocket failure/recovery,
operator refusal, Node 22/24 stalled-response, real Linux lock, full Kubernetes
contract/render and five hosted/bundle-debugger browser regressions passed. The
real local protocol probe completed growth, held-work drain, interior replacement
and subsequent inherited-ordinal retirement back to two Ready owners; its
disposable minikube profile and local candidate tags were removed afterward.
Evidence remains under `artifacts/autoscaler-fix-*` and the successful
`artifacts/rivet-fence-4e3538c3/` receipt. Earlier failed **fixture** attempts are
retained separately, not relabeled as successful runs. This does not qualify
application storage/representative capacity or the GKE edge. Production recovery,
publication, release qualification and deployment were not performed; the live
legacy operation still requires its separately approved recovery procedure.

A prior source snapshot's verification on 2026-10-25 is recorded separately in
`artifacts/autoscaler-completion-evidence.json`: the rebuilt image's controller
module hashes matched the workspace, its non-root startup/dependency/shutdown
smoke passed without network access, and the real local cycle finished at two
Ready owners (`artifacts/rivet-fence-df3a6fe8/result.json`). The full local suite,
five browser scenarios, full Studio Server build, and Node 22/24 executor tests
passed. Two optional checks (Postman and opt-in Docker lifecycle) stayed disabled;
mandatory Linux ownership checks ran without skips. The temporary profile,
image tag and preview server were removed. Earlier receipts were not relabeled.

The subsequent adjacent review is recorded in
`artifacts/autoscaler-adjacent-evidence.json`. Failure-first tests reproduced
obsolete-intent growth recovery and a masked reconciliation error; targeted
HTTP/state-machine/HA/Helm regressions and the final packaged Node 24 startup and
state-machine checks passed after fixing them. This journal/error-only pass did
not create another cluster or relabel the earlier browser/provider evidence.

#### Repair completion boundary

The implementation checklist is the inherited-fence classifier, durable
template/pod step intent, conditional metadata convergence, fail-closed legacy
journals, dry-run/approved recovery command, real stalled-response executor
fixture, bounded Windows fixture locking, and the separate overlap DB-budget
regression. No schema, topology, capacity-limit or saved-format change is part
of this repair.

Revalidate the final source, not an earlier image: compare packaged module hashes,
exercise controller startup/shutdown as the image's non-root user, run the real
local Kubernetes protocol cycle and the mandatory HTTP/ownership/Helm/browser
regressions. Keep receipts for each layer separate. The local Kubernetes probe
uses synthetic CPU/active-work inputs; the hosted browser fixtures use real
Rivet processes but are not a browser on that probe's namespace. These checks
must not be described as a single end-to-end GKE/application-storage acceptance
run. Deployment requires the ordinary release qualification or an explicitly
approved exception, not a relabeled local receipt.

Local implementation completion is **not incident closure**. The following
remain separate, explicitly authorized operations:

1. Apply the exact guarded repair to the still-matching production operation;
   observe its own withdrawal/drain and journal completion. Never force the
   minimum replica count while accepted work or demand prevents it.
2. Commit/publish through CI and verify the immutable release images.
3. Deploy the corrected release through the normal backup, identity and
   qualification gates, then perform application acceptance.

Do not mark those stages complete from local test results, silently enable
backend overlap, or raise the database allowance as part of this fix.

The normal HA tool retains the controller during an autoscaled upgrade. The
journal's exact `cooperativeScaling` binding permits bounded, monotonic growth
without taking over the rollout. Execution scale-down remains paused, and the
upgrader never scales execution down or removes a newly added ordinal; the
ordinary controller retires surplus capacity after the journal completes.
Both paths use API-server scale preconditions. A paused upgrade retains growth
capability, subject to fresh metrics, valid identity and the approved cap.
Maintenance validation disables it; cutover
inventory includes its workload. Unfinished drain blocks these operations rather
than being interrupted. An idle observation can briefly hold the lease: wait
for it to settle, never delete its journal. Disable/settle autoscaling in a
separate guarded release before a control-topology transfer. Do not use raw Helm
to overwrite preserved runtime capacity or combine enablement and topology
ownership transfer.
Proxy HPA permits growth with temporary downscale disabled. Fixed developer
tiers do not gain an HPA. Live frontend replica counts
are preserved, with UID checks and resourceVersion preconditions on the same
Helm update, rather than resetting HPA-grown capacity to the static baseline.
Restore the original autoscaling policy only after owned execution replacement
settles. This operational pause does not change the qualified demand policy.
The release tool checks fresh execution slot/CPU and proxy CPU headroom before
template application, and again before owner withdrawal and admission fencing. It excludes
the departing execution owner and does not count temporary proxy surge as durable
capacity. Ordinary rolls compare aggregate occupied slots with the surviving
owners' enforced admission limits, and CPU demand with their full CPU requests.
The autoscaler's 60% slot / 75% CPU targets remain growth guidance, not additional
rollout limits. Total demand still includes work draining on the departing owner;
that accepted work stays on its original owner until it finishes. Proxy checks
similarly use full requested CPU and retain live terminating Pods' demand.

While the minimum serving floor remains intact, insufficient measured capacity
or pending replacement metrics are rechecked read-only for at most five minutes,
bounded by the caller's shorter deadline. The existing controllers can grow the
pool during this wait; the check never scales, withdraws or repeats a command.
An exhausted wait retains serving owners and fails the update. Lost serving
floors, foreign ownership and malformed observations still stop immediately.
Stale execution CPU scrapes, including samples that expire during final inventory
confirmation, use that same bounded read-only wait. Invalid timestamps, malformed
CPU quantities and changed workload identities still fail; stale samples never
count as capacity. Unresolved stale metrics fail by the same deadline. Normal scaling targets,
replica limits, resource requests and drain behavior are unchanged.
`ha-headroom-*.json` and `ha-proxy-headroom-*.json` are sanitized
per-decision receipts. The operator therefore needs read access to PodMetrics as
well as the existing workload/exec permissions.
Receipts distinguish required capacity (`requiredServingOwners`) from preferred
autoscaler capacity (`targetServingOwners`, `spareOwnersAtTarget`). A negative
target spare can coexist with sufficient actual rollout capacity.

Growth during sequential metric collection invalidates the old sample rather
than the release. Reobservation is permitted only for the same controller,
unchanged sampled owners and growth within the approved cap while the serving
floor holds. New Pending Pods never count as ready capacity or zero demand.
Changed images/strategies or proxy templates, replaced/foreign peers, lost readiness and unapproved capacity
changes still stop. The deliberately withdrawn owner remains unready while its
accepted work drains; the check does not wait for that owner to become ready again.

This remains a bounded-capacity rolling operation. Growth during deployment is
permitted, but demand beyond the approved cap or missing metrics still pauses
retirement. Preserve the journal and live work and resume the exact operation
after capacity is healthy; never scale ordinals manually or delete the journal.
Sampling cannot guarantee zero errors for arbitrary spikes after the last sample.
Outside an owned deployment, normal automatic scale-up and safe retirement remain
enabled. See [deployment operations](archive/deployment-operations.md).
Local rehearsal identity uses the API image reference, not only chart version;
production continues to use the exact promoted manifest digest. V2 provider
evidence additionally requires live and paused upgrade scale-up checks; v1
evidence remains historical and readable. Local mutable
tags are not equivalent to production immutable-image qualification.

The schema migration guard explicitly treats this standalone controller as a
non-reader (it has no DB connection); incompatible execution pods/controllers
still block migration. A zero-replica workload cannot be resurrected by this
controller: inventory outside its approved floor blocks scaling.

The controller's namespace Role can read workload/metrics, list
pods/EndpointSlices/HPA, patch only the execution StatefulSet fence/scale and
the bounded execution pods' startup annotations,
exec/delete only bounded execution pod names and update only the exact journal.
Kubernetes cannot name-restrict ConfigMap creation, so create is namespace-wide
while the client creates only the deterministic journal. It cannot read Secrets
or mutate developer workloads. Treat exec capability as privileged within the
execution pods. Mounted rotating tokens and the service-account CA enforce
strict HTTPS, deadlines and bounded output. Explicit HTTP 429 on a GET may retry
at most twice within the original request deadline, honoring a valid
`Retry-After` seconds/date delay or a bounded 250/500 ms fallback. A delay that
cannot fit the remaining deadline fails immediately. This also lets temporary
staging discovery/inventory tolerate API-server throttling before cleanup.
Other statuses, network failures, writes and exec are never retried. No
redirect, token/body logging or shell-evaluated command is used. Exec requires
explicit successful exit status. HTTP loopback injection is a local-test seam, not a deployed env
switch.

The bounded `pods/exec` rule grants both `get` and `create`: Kubernetes 1.35+
also checks CREATE for a WebSocket GET upgrade. Without it, all demand samples
fail with 403 and the controller safely blocks instead of scaling. Keep this rule
separate from Pod annotation/deletion permissions; it must not grant Pod creation,
Secret access or exec outside the approved execution ordinals (plus HA surge).
Do not disable the API-server authorization feature to work around the failure.
See [the upstream WebSocket authorization contract](https://www.kubernetes.dev/resources/keps/4006/#proposal-synthetic-rbac-create-authorization-check).

## Verification

`yarn studio-server:verify:kubernetes` includes core and real HTTP/exec-WebSocket
fixtures: slot/CPU demand, stabilization, long work plus recording drain using
the real supervisor protocol, returning traffic, UID/startup fencing, restarts,
lost acknowledgements, lease conflicts, JSON/HTML errors and timeouts. Supervisor
tests verify that the startup fence blocks only its matching ordinal.

The lease regressions delay peer inspection beyond expiry, replace journal
ownership, and approach expiry without losing it. They assert that only the last
case may proceed after a CAS renewal. Removal regressions recreate the retired
tail with a different UID and assert that completion remains blocked without
clearing the template fence or deleting the unrecorded replacement. These run
through both the reconciliation fixture and the actual HTTP/WebSocket adapter;
they are local protocol evidence, not a GKE availability certificate.

The gated `runtime-control-independence.spec.ts` browser journeys separately cover
developer services being absent and the public web app after an owned real
autoscaler shrink. Both verify uncached loading, OAuth, one completed action and
no browser errors. The shrink runner must first establish drain/recording/pod
evidence; browser success alone is not proof of safe retirement. Non-fixture
invocations skip these tests rather than targeting another installation.

Supplementary local Postman simulation:

```powershell
postman simulation run deploy/studio-server/scripts/fixtures/autoscaler-kube/simulation.sim.yaml --port 4900 --no-history --output ndjson
# Another terminal:
$env:RIVET_AUTOSCALER_SIMULATION='http://127.0.0.1:4900'
yarn node --test --test-name-pattern='optional Postman' deploy/studio-server/scripts/execution-autoscaler-kubernetes.test.mjs
```

Confirm request events for success, missing, JSON and HTML errors and the client
timeout for the hanging path. Stop afterward. This fixture was authored from the
consumed Kubernetes HTTP contract; owner-mock discovery was skipped because the
CLI was signed out. Full stateful HTTP+exec coverage is in the Node fixtures.
No paid mock, sign-in, workspace publication or GCP is needed.

Still required for full provider qualification: exact-image local Kubernetes autoscaling
exercise, representative protected capacity measurements, and separately approved
GKE verification of node/quota headroom, Metrics API RBAC, startup-generation
fencing, Gateway withdrawal and proxy connection drain. Include long/paused
workflows, recordings, returned demand, controller death at each intent boundary,
mixed-version upgrades and voluntary node maintenance. Mocks cannot certify
these provider facts.

## Read-only production review — 2026-10-21

The installation-specific policy is execution2-7 and proxy2-4, not the generic
execution2-10 overlay. At21:24UTC, seven pods were Ready with zero restarts; the
controller produced40 valid low-demand decisions over ten minutes and its sample
timestamp advanced across independent reads. Proxy HPA had valid CPU metrics and
desired/current2. The execution startup-fence environment, OnDelete strategy,
single replica writer and `minAvailable: "100%"` PDB were present; no unfinished
retirement or stale startup fence was found. Fifty local controller, real local
HTTP/exec-WebSocket and supervisor regressions passed; the optional Postman check
was skipped. No production mutation, injected traffic or paid rehearsal occurred.

No actual production execution scale cycle had occurred (`lastScaleAt=0`). These
are healthy observation/configuration and local protocol results, not proof of a
live production scale-up/long-run-drain/scale-down cycle.

### Remaining proxy connection-continuity limitation

Execution-owner drain and proxy HPA retirement are different mechanisms. The live
proxy HPA can remove one pod per minute after five minutes of stabilization. Its
load-balancer drain is60seconds, proxy preStop120seconds and pod termination grace
270seconds, while the backend request timeout is3600seconds and the proxy supports
long-lived streams. Therefore an in-flight long request/connection can be cut
during proxy downscale even when the execution owner is protected from premature
removal. This is a configuration-derived risk, not an induced/observed production
incident. Do not claim uninterrupted long connections from the execution drain
tests, and do not silently "fix" it by increasing only one timer.

Plan proxy admission withdrawal, connection completion/reconnect behavior and
consistent provider/pod time bounds as a separate change before claiming complete
long-request continuity. Google documents that Application Load Balancers stop
sending all traffic to a removed endpoint when its drain timeout expires; see
[connection draining](https://docs.cloud.google.com/load-balancing/docs/enabling-connection-draining#how_connection_draining_works)
and [GKE timeout guidance](https://docs.cloud.google.com/kubernetes-engine/docs/troubleshooting/load-balancing#customize_timeouts).

Contract references: [HPA](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/),
[disruptions/PDBs](https://kubernetes.io/docs/concepts/workloads/pods/disruptions/),
[exec protocol](https://github.com/kubernetes/apimachinery/blob/master/pkg/util/remotecommand/constants.go).
