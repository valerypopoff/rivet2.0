# Faster ordinary staging and production updates

Status: **November 8 staging qualification and production activation succeeded.
The twofold ordinary-update speedup remains unmeasured.**

### Current activation and remaining measurement

Build Images `42480312138` produced source
`355bf0df59868efd0b240156f973639eeaa9a733`.
[Staging qualification 42486798934](https://github.com/valerypopoff/rivet2.0/actions/runs/42486798934)
passed with three original and three replacement workers. The production-only
[rollout 42493190205](https://github.com/valerypopoff/rivet2.0/actions/runs/42493190205)
reused that qualification and the same images, and passed with two original and
two replacement workers. No staging repeat or application rebuild was needed.

| Measured scope                            | Staging | Production |
| ----------------------------------------- | ------: | ---------: |
| Successful GitHub workflow                |  44m37s |     45m13s |
| Maintained rollout                        |  30m17s |     36m47s |
| Execution-pool phase, included in rollout |  21m13s |     18m16s |

These are first-adoption results, not an ordinary-update speed benchmark. Both
needed compatibility protection for the old server's buffered HTTP responses and
retired Pods with their old fixed shutdown hooks. Production's templates,
migration and prerequisite startup took 9m47s, including cold API-image downloads.
The production proxy image was unchanged and its Pod was preserved. A proxy
replacement's duration therefore was not measured by this production run.

Staging passed 7,105 short checks and three complete protected transport responses.
Production passed 753 published requests, including 24 complete five-minute
responses, and 728 web checks with zero reported failures. All 753 production
recordings were verified, synthetic fixtures were removed, and the final paired
pool settled at two active workers with an empty second slot and one proxy.
The singleton editor/backend paused during replacement; these continuity results
cover published execution, not uninterrupted editor access.

The first production dispatch stopped before workload mutation because the
protected installation still referenced the older values bytes. The exact
qualified installation was then activated, followed by the successful corrected
run. Before dispatch, confirm the protected installation's values checksum and
bound adapters match the qualification. The deployment's own checksum guard
remains authoritative; a mismatch calls for repairing the handoff, not rebuilding
the application or repeating a successful staging qualification.

The deployed backend and execution Pods now use the conditional preStop helper,
and the new API image includes the buffered-response shutdown fix. The next real
compatible release should measure the ordinary path: verify that the old-image
capability probe records `legacyHttp.required: false`, both full worker pools
overlap within the approved ceiling, and coordinated drained owners omit the
repeated shutdown sleep. Preserve fallback protection whenever those conditions
are absent. Record startup/download, checkpoint, worker retirement, frontend and
final acceptance times separately. Do not subtract estimated savings from this
first-adoption run and report them as measured speedup.

There is no need for a manufactured release or another identical cloud test just
to produce a faster number. Use the next real release, retained staging and the
existing production-only promotion path. Keep compatibility protection for any
legacy predecessor or explicit recovery. Private installation files, credentials
and detailed provider receipts remain excluded from this repository.

### Subsequent speedup trial and confirmed repair

PR #267 published these changes in Build Images `42518756693`. Its focused
[staging attempt 42521976162](https://github.com/valerypopoff/rivet2.0/actions/runs/42521976162)
stopped before old-worker retirement: the runtime guard overlay replaced the
entire `ha.executionPools` object, dropping the reviewed temporary surge. The
applied controller configuration therefore differed from the expected template.
The readiness guard correctly stopped the update. All three original workers
remained Ready; captured short-request traffic reported no failures. This did
not complete or qualify the speedup, and production was not deployed.

Cleanup also attempted a metrics exec before a candidate API's startup probe had
completed. Explicit cleanup subsequently confirmed zero accepted work, removed
the actor and released the shared lock. The retained application and data are
preserved in quarantine; another test requires its recovery to be prepared
separately, rather than repeating the failed operation.

The follow-up local repair preserves nested pool settings through guard overlays,
waits for container startup during settlement while allowing already-started
withdrawn owners to drain, and selects embedded tooling correctly for a
same-build dispatch. Regression tests reproduce the failures before the repair,
including a real Helm render with seven temporary slots and a 305-connection
allowance. The fast source gate now includes the guard-merge suite. These repairs
are tooling changes; they do not require rebuilding the application images.

Local repair validation passed 842 source checks with five Windows-specific
skips, plus 97 native Helm/integration checks with one optional Postman simulation
skipped. The native regression fails on the original merge (`undefined` instead
of seven surge slots) and passes after the repair. These checks do not replace a
successful cloud qualification of the repaired tooling.

### Implementation of the revised speedup plan

The changes in this section were published in Build Images `42518756693` but are
**not qualified or activated in production**. The earlier source above remains
the last qualified production deployment.
Local checks establish behavior and image reuse, not GKE timing or a twofold
wall-time improvement. Native packaging and regression checks passed as recorded
below. The subsequent staging failure and its local repairs are recorded above.

- **Keep normal scaling separate from temporary replacement capacity.**
  `ha.executionPools.maxSurgeReplicas` defaults to zero. Normal execution demand
  remains capped by `autoscaling.execution.maxReplicas`; the total physical
  ceiling during a journal-owned paired replacement is their sum. Seven old plus
  seven new workers can fit a reviewed seven-worker steady maximum with seven
  temporary slots. This does not request fourteen permanent replicas or shrink
  the serving pool. Missing capacity still stops planning before replacement.
  Temporary capacity lives outside the rendered controller's steady policy and
  is omitted when zero. Predecessor images keep the same steady policy digest;
  qualification still binds the complete configuration and physical ceiling.
- **Budget the full overlap.** Helm includes temporary slots in its existing
  query/LISTEN, scheduler, restore and reserved-connection calculation. The
  installation's seven-worker example needs a 305-connection Rivet allowance for
  full overlap with its existing ten-connection query pools; the unchanged
  200-connection allowance rejects that configuration. This is a declared
  allocation, not evidence of the shared SQL server's actual limit or headroom.
  Staging's allowance was prepared for that trial; production's allocation and
  the shared server's actual SQL settings were unchanged.
- **Use one fresh observation for both pools.** Each decision shares two
  controller reads, one Pod inventory, CPU metrics and HPA inventory. Status and
  admission execs remain bounded to four across both pools. Fresh final
  controllers, Pods and HPAs check identity, capacity, readiness, container
  restarts and competing writers. Metrics age is checked after both pools finish.
  No cache survives the decision. The former 25/31 snapshot calls become 17/21
  with two/three workers per pool; the paired guard also omits its two repeated
  candidate traversals. A known transient GET or pending CPU observation may
  wait for a fresh read within the existing deadline. Writes, commands with
  uncertain effects and journal CAS rules retain their existing handling.
- **Make the large runtime layer independent of application compilation.**
  API/executor dependency installation, fixture removal and security replacement
  happen before application source is copied. Runtime modules come from that
  separate stage. Scoped timestamp normalization runs in the installation's
  writable layer, avoiding a second copy of the entire tree. A hard-linked export
  tree includes the normalized `/app` parent itself: otherwise `COPY --link`
  creates that parent with the build time, changing the complete exported blob.
  The export adds directory entries, not a second copy of dependency data. A small content-addressed layout marker binds the
  normalization policy, Node version and platform to the COPY cache key, which
  otherwise ignores modification times. `COPY --link` keeps the dependency layer
  independent of changes in preceding runtime layers. Application files, source
  provenance, permissions and relative workspace links remain intact.
- **Reduce cold downloads without adding registry infrastructure.** The shared
  repository Yarn configuration intentionally includes multiple operating
  systems/CPU architectures. Server-image installation overrides that setting
  only inside the build container, selecting its current Linux architecture and
  libc. The esbuild security build's runtime profile emits only that target's
  binary; its default all-platform profile remains available to the qualification
  actor. The complete dependency export drops from about 417 MiB to 222 MiB
  compressed, approximately 47 percent, with the existing registry and gzip image
  format. JavaScript dependencies, non-hoisted resolution, plugins, Code nodes
  and security/runtime checks are retained. This smaller payload helps cold
  nodes; layer reuse additionally helps nodes with the predecessor's layer.

The packaging uses Docker's documented
[linked COPY behavior](https://docs.docker.com/reference/dockerfile/#copy---link)
and [cache rules for timestamps](https://docs.docker.com/build/cache/invalidation/),
with a build-local override of Yarn's
[supported architectures](https://yarnpkg.com/configuration/yarnrc#supportedArchitectures).

This selects smaller native payloads on the existing delivery path before a
regional Artifact Registry/Image streaming migration. That migration remains an
option if cold pulls still dominate measured results; no registry, IAM grant,
new image identity or preload controller is introduced preemptively. The measured
production startup was two sequential waves (migration, then controller/workers),
with 4–5 minute pulls. Schema/app-settings migrations still finish before new
application code serves. Backend/worker mutation concurrency is unchanged: one
owner writes the journal, and candidates already overlap other preparation.

The existing modern-image capability probe and conditional preStop helper must
still be observed taking their fast paths. Their compatibility and old-hook
savings are already implemented; do not add them again as guaranteed new savings.
Keep complete 300-second responses, actual GKE health/draining, accepted work,
recordings, old-owner removal and final acceptance as the completion boundary.

### Local proof and next activation

The ordinary source gate includes the new dependency/OCI contracts. Native Helm
fixtures run complete four- and seven-worker parallel transitions and check
steady versus physical limits, exact database-budget boundaries, both pool
identities and final settlement. Pool observation tests cover mixed images,
concurrent scaling/restarts/readiness changes, missing/stale/expiring CPU samples,
terminating peers, bounded concurrency and settlement of started reads after
failure. Added timings are diagnostic fields in the
existing `ha-execution-pool.json`; they add no extra release gate or artifact
write. Guard elapsed time includes proxy/checkpoint work, while its read/exec
counters explicitly cover the pool observation only.

The manual local packaging verifier is deliberately outside ordinary workflows:

```powershell
node .yarn/releases/yarn-4.17.1.cjs node deploy/studio-server/scripts/verify-runtime-image-packaging.mjs --builder LOCAL_BUILDER --cold-builder FRESH_LOCAL_BUILDER
```

Use two local `docker-container` BuildKit builders, the second with an empty
cache. It compares complete compressed-layer digests and uncompressed diff IDs
for source-only and genuinely cold builds, rejects cached dependency/toolchain
instructions in the cold receipt, and verifies that a changed dependency payload
invalidates reuse. It then builds complete API images, checks actual runtime
reuse of that layer, fingerprints every dependency file/mode/link/owner, and
checks that a changed TypeScript module was compiled into the application.
Failure stops further builds. Reports and local fixtures stay under ignored
`artifacts/runtime-image-packaging/`; they are not cloud qualification evidence.
Run the packaged buffered-response capability and Unix-socket retirement checks
on Linux as well; Windows skips do not establish those native behaviors.

Local validation checkpoint (November 8):

- The complete source gate passed 801 checks with five Windows platform skips.
  The Linux shutdown, cancellation, HTTP-backpressure and dependency suites then
  passed all 66 checks with no skips, including those platform-specific cases.
- The native Helm/provider matrix passed 300 checks with two platform skips.
  Additional checks covered the complete surge qualification/publication path
  and both four- and seven-worker transitions. Quoted surge values fail Helm
  rendering instead of creating a controller that fails at startup.
- Baseline, source-only and empty-cache exports had the same complete diff ID
  and compressed-layer digest. The gzip layer measured 233,094,886 bytes,
  versus 437,341,757 bytes for the all-architecture baseline (46.7 percent less).
  A changed security/dependency payload produced a different layer.
- Both complete API image variants reused that layer. All 119,621 dependency
  files, 15,459 directories and 156 links had identical content/metadata
  fingerprints, while the changed TypeScript module appeared in compiled output.
  The API and executor images built successfully and passed their security/plugin
  and offline-installation checks. Both public SDKs loaded as ESM and CommonJS;
  packaged API capability and autoscaler startup/shutdown probes passed.

These are local implementation checks, not evidence of GKE scheduling, actual
shared SQL capacity, public routing continuity or measured rollout speed.

The follow-up review fixed two gaps: retained staging now checks its qualified
database allowance on ordinary surge-enabled releases as well as adoption, and
known missing/stale CPU samples avoid Pod execs. The six-worker missing/stale
fixture goes from twelve execs to zero. Malformed metrics still stop immediately,
and accepted-removal recovery remains independent of metrics. The updated
autoscaler closure is packaged and checked on Linux; the dependency-layout inputs
are unchanged, so the completed cold/source-only image-reuse proof still applies.
The full source gate passed again. Adjacent Helm/provider/packaging checks passed
131 cases with two platform skips; all 65 Linux pool/headroom checks and the fresh
packaged autoscaler startup/shutdown probe passed.

The adjacent completion review reproduced a false failure when cooperative
candidate growth was still becoming Ready, and found a duplicate full pool scan
immediately after the successful completion checkpoint. Completion now reobserves
readiness and confirmed transient controller GETs within the existing bounded
observation window, with lease checks before observations and before proceeding.
The required serving floor must remain available during growth; losing it fails
immediately. Identity changes, unremoved owners, invalid serving state and expired leases
still stop completion. The duplicate scan is removed; completed recovery and
later whole-release verification retain their fresh checks. No workload command
or uncertain write is retried.
The final controller read must confirm the same generation and acknowledge it;
a changed generation cannot mark the pool complete using stale Pod observations.
The holistic local review passed 816 source checks (five Windows skips), 94 Linux
checks without skips, 58 native Helm checks (one platform skip), and 87 retained
staging/evidence/packaging checks (one platform skip). The freshly bundled
controller also passed Linux startup and shutdown. The rendered fixtures include
complete four- and seven-worker transitions.

Before enabling a nonzero surge, verify the actual shared SQL limit and reviewed
Rivet allocation, eligible worker placement, quotas and admitted reservations,
including terminating owners. Keep existing query-pool limits while old Pods
remain. The protected configuration may explicitly set
`production.executionPoolCapacity: { maxSurgeReplicas: 7, maxConnections: 305 }`
with a matching staging policy and proposed Helm values. The read-only production
snapshot retains its observed settings/values digest; only the separate
qualification target receives that reviewed capacity. The new target is bound
into the qualification configuration hash and physical-pool evidence, while
the steady scaling policy digest remains unchanged.
Publication accepts the optional surge field while continuing to reject unknown
policy keys; the local end-to-end certificate fixture preserves a normal maximum
of seven and a physical ceiling of fourteen.
A holistic installed-to-candidate check caught temporary capacity changing the
steady policy digest and incorrectly requiring a different source policy.
The controller configuration now carries it outside `policy`, which keeps old
controllers compatible. The installed-upgrade planner regression is part of
the fast source gate. Rendered-resource checks still reject a physical ceiling
different from the qualified one, and ordinary scaling changes still require
matching policy evidence.
A retained staging database must already have that prepared connection allowance
and a settled Deployment; a cheap setup check rejects a mismatch instead of
silently resizing/restarting it during the test. No production SQL setting is
modified by this option. The example numbers require installation review.

After local/native checks, publish one real candidate, qualify it on retained
staging and promote the same images to production when authorized. Do not create
another release or start another cloud attempt merely to improve a number.
Record warm/cold nodes, changed/unchanged proxies, startup, observations, drains
and complete acceptance. Keep the approximately twofold updating/settling goal
separate from functional safety: a safe qualification can pass while speed is
still insufficient. Halving that phase alone would leave the latest workflows
at about 29m29s staging and 26m50s production if their other time were unchanged.
Those are arithmetic budgets, not forecasts. A dependable threefold reduction
or twofold whole-workflow reduction is not established by local tests.

### Previous measured baseline

The measured staging job was 37m18s (run 42319190362, successful staging job);
production was 41m05s (run 42360497738). Staging's upgrade report was 28m30s.
Production HA was 24m27s, including only 10s of accepted-work waiting, 7m33s
replacement readiness and 10m34s outside the old named timing spans. The database
dump/restore check was 1m28s; another 5m31s preceded checkpoint completion,
principally recovery object-metadata inventory. GitHub setup was 1m17s.
The earlier target budget assumed enabled optimizations: both actual runs used
serial workers, and production did not select `parallel-online` preparation.
Retained reuse, native frontend overlap and `after-rollout` cutoff were active.

### Activated performance changes

The following changes are implemented and activated by the successful runs above.
New changes still require matching source/image, private configuration and
qualification evidence before activation:

- Prepare paired execution values in both staging and production, plus
  `preparation: "parallel-online"`. The existing paired path overlaps candidates,
  backend replacement and every original owner's 315-second accepted-work probe. Its capacity,
  PVC and observed-transition certificate restrictions remain. No replica floor
  is forcibly reduced to obtain eligibility.
- Emit `ha-strategy.json` with the actual serial/parallel selection and reason.
  The candidate pool matches the starting worker count, including three workers.
  An absent transition qualification retains the certified serial path. A parallel
  profile lacking room for both full pools stops during planning with the required
  worker count, before workloads change; increase reviewed capacity first.
- Focused paired staging with room for six workers starts from three workers.
  Fresh installs request three; retained staging grows an idle two-worker pool
  with a UID/resourceVersion/count-guarded patch before public observation.
  Existing larger pools are preserved. The report must show at least three
  starting workers. Production's two-worker minimum and autoscaler policy stay
  unchanged; serial/full profiles and ceilings below six keep their prior setup.
- Inventory recovery metadata through at most four disjoint prefix/page chains.
  Partitions derive from actual reference names, including Unicode/non-hex keys;
  large alphabets retain bounded root listing. Exact reference coverage, unique
  current generations, hashes, sizes, fresh bucket protection and SQL restore
  verification remain mandatory. Private inventory timings record pages/counts.
- Bound concurrent execution status/metrics reads to four. Validate the entire
  inventory before exec and recheck each UID/readiness afterward; guards also
  reconfirm the complete inventory. Independent execution/proxy guards overlap,
  settling every started read before any later mutation.
- Select `longProbeCutoff: "after-routing"` to stop new synthetic long requests
  after owner/frontend replacement and final routing checks, before settlement.
  The original `after-rollout` ordering remains supported. Cutoff is joined once;
  short observation and already accepted requests continue to final acceptance.
- The backend preStop hook can omit its repeated sleep only after two matching
  reads confirm an explicitly withdrawn, fully drained operation/incarnation.
  Missing helpers, older protocols, partial/uncertain retirement and ordinary
  shutdown retain the configured delay. Graceful SIGTERM and proxy protection
  are unchanged. **Old Pods retain their old sleep during the first transition.**
- Time capacity observations separately and report measured/unmeasured wall time
  using the union of overlapping spans. Performance is diagnostic, not another
  qualification deadline. Concurrent phase completions serialize writes to the
  shared timing receipt; a failed write does not prevent later timing updates.

Removal recovery also refreshes the replacement Pod's readiness after its process
query. Losing readiness during inspection keeps recovery waiting rather than
clearing the startup fence using an earlier ready observation. This path still
avoids demand/CPU metrics while settling an already-issued removal.

Earlier 20–25 minute estimates are superseded by the assumption review above.
Savings overlap. Unqualified serial paths, schema changes, load and cold scheduling
remain separate cases. The private adapters/configuration stay excluded from this public repo.
No cloud test, production change, rebuild or publication is performed by local
validation. The November 6 history below describes earlier implementation and
activation states; it is not the current deployment status.

Build Images 42370869645 built/scanned the candidate images and passed both
recovery scenarios, but its local full-upgrade rehearsal failed after Pod
replacement: the two-worker baseline checker also counted a temporary surge
worker's synthetic background run. Its 3,179 request samples reported no traffic
failures. Full-release fixture injection now uses the original Pod name/UID
inventory; temporary surge owners retain ordinary withdrawal and draining but
do not add baseline probes. Focused/provider checks keep their dynamic starting
worker coverage. This correction requires fresh CI evidence before publication
can be reported successful; the failed run is not a qualified build.

### Historical implementation and trial notes

The four larger optimizations below were implemented alongside the initial frontend
and worker overlap. The public source is included in the develop update; a separate
private production adapter copy remains local and excluded from Git. The first
retained staging trials and the separately authorized cleanup recovery are
recorded below. Qualification uses the preserved successful rollout evidence. No production
update was performed by these staging operations.

### First retained/one-proxy trial (2026-11-06)

Build Images 42186077940 passed all release gates. Focused staging attempt
[42190089595](https://github.com/valerypopoff/rivet2.0/actions/runs/42190089595)
bootstrapped the retained application but failed during preparation, before any
rolling update. The inherited developer-route check still required the local
two-proxy count despite the reviewed one-proxy provider profile. Cleanup then
hit missing retained-operation names in the progress-description allowlist.
The same omission also affected subsequent retained fixture/reuse preparation.
These are automation defects, not evidence of request loss during replacement.

Local regressions now cover provider HPA bounds, each proxy's safe route probe,
and actual retained prepare/cleanup dispatch through the progress wrapper. Scoped
operator cleanup quarantines the failed application, preserves its data and
namespace, and removes only its test actor. This attempt provides no rollout
timing or release qualification. Production remains unchanged; no automatic
second attempt is authorized by the failed run.

The separately authorized retry
[42201194237](https://github.com/valerypopoff/rivet2.0/actions/runs/42201194237)
reused application Build 42186077940 with repaired tooling 42199201207. Retained
preparation and the rolling-update phase completed, but settlement incorrectly
required a published-execution gauge from the split `control` backend. That
backend intentionally does not initialize published-execution admission. The
local correction skips that gauge only for an explicitly configured control
backend, preserving owner identity and explicit-zero checks on execution workers
and combined backends. The failed workflow remains unqualified; scoped operator
cleanup cannot convert its result into a successful qualification.
Its durable rolling-update report records 28m 38s, 4,830 workflow requests and
1,674 web requests without reported failures. All three 300-second transport
probes completed with full response bodies and recordings; both retiring workers'
315-second accepted-work probes also completed with successful recordings. These
are successful rollout-phase observations, separate from overall qualification.

The separately authorized cleanup-only recovery revalidated the original guard,
preparation and rollout receipts, completed fresh settlement, removed the three
owned fixture projects, and verified candidate images, proxy/LB health and the
idle retained application. The original failed workflow and report were unchanged.
[Publication 42212568313](https://github.com/valerypopoff/rivet2.0/actions/runs/42212568313)
passed and published qualified manifest
`sha256:4a0ad1cb8f96926674a3245a6b3b7b9fe62f41a01def20403c39c72ff14eb836`.
It reuses application Build 42186077940 and tested tooling 42199201207; no images
were rebuilt and no rolling update was repeated. New local recovery/settlement
code was used only for cleanup recovery, not represented as newly tested rollout
tooling. The registry artifact was verified independently; production was not
deployed. Local verification passed 86 route/retention/coordinator regressions and
seven qualification sequencing/compilation tests, including recovery rejection
of altered reports, failed traffic/rollout evidence, live actors and identity drift.

## Measured baseline

The successful [Release Rivet 41793031762](https://github.com/valerypopoff/rivet2.0/actions/runs/41793031762)
reused Build Images 41788374693. Workflow wall time was about 100 minutes; its
ordinary-upgrade report covered 73m 53s and its instrumented HA portion 72m 2s.
These were first-adoption timings, not timings for an already-protected update.
The exported report and timing bytes match their recorded SHA256 hashes.

| Part of the successful staging HA update                                                  |                   Measured elapsed |
| ----------------------------------------------------------------------------------------- | ---------------------------------: |
| Establish first-adoption bridge                                                           |                            14m 39s |
| Apply templates and wait in Helm                                                          |                            10m 14s |
| Serial backend/execution replacement, between template acknowledgement and return handoff |                      About 29m 34s |
| Return handoff                                                                            |                             7m 50s |
| Final routing acknowledgement                                                             |                                 9s |
| Remove bridge                                                                             |                             8m 13s |
| Other inspection, settlement and journal work                                             | Remainder of the 72-minute HA span |

The owner interval includes routing withdrawal, accepted work, startup and
readiness, probe hooks, capacity checks and observations. It is not 29 minutes
of an unconditional sleep. The two original execution owners each accepted a
315-second background job. Three transport variants already run concurrently;
the first-adoption test has three successive five-minute cohorts.

Production phase observations from the completed operation show about 13m 29s
in templates, 20m 13s in owners, 7m 46s returning traffic, and 17m 38s removing
the bridge. Those are sampled phase spans, with observation/command latency,
not precise timers for an individual sleep. Preparation repairs and the later
verification-only recovery are not normal rollout-duration baselines.

## Implemented execution path

```text
Independent online checkpoint + baseline acceptance (join both)
                              |
Blocking compatible-schema hook; one acknowledged template apply
                              |
Exact templates + ready controller + protected serving floors
                              |
          +-------------------+---------------------+
          |                   |                     |
 Native web/proxy       Backend retirement     Ready candidate workers
 replacement            existing ownership     two separate pool slots
          |                   |                     |
          |                   +---------------------+
          |                         |
          |              Both old workers withdraw together
          |              propagation -> fence -> accepted work settles
          |              old pool -> zero; candidates become steady
          +-------------------------+
                              |
Full frontend/worker/GCP join; last mutation finished
                              |
Close new long-probe admission; keep short availability observation
Independent final journeys + accepted long responses finish (join all)
                              |
Recording/data proof; scoped cleanup; release ownership
```

There is one updater, one Helm writer and one release journal. Bounded independent
reads settle all started siblings even when one fails. Every write still checks
its lease and exact ownership. Unknown write acknowledgements require observation
or explicit recovery, never automatic replay. The existing 300-second requests,
315-second accepted background jobs, recordings and protected shutdown profile
remain required. Speed is not an additional pass/fail deadline.

### Retained staging application

`reusable-staging` settings can opt into `retainedApplication: {protocol: 2,
namespace: "rivet-staging-persistent", recordName: "rivet-staging-application"}`
with a fixed staging hostname and the focused suite. This retains the disposable
application namespace, database, object store, secrets, route and NEG. The first
use still installs them; subsequent tests reuse them only when their recorded and
actual installed manifest/images match the exact production predecessor.

The publication boundary must preserve application identity: staging records the
tested candidate, whereas production installs that build with added promotion/GKE
evidence and a different manifest digest. Reuse binds the prior closed operation
and original build, compares all immutable application fields and retains the
actual staging manifest for Helm and rollout-journal checks. A different image,
chart, schema, source, lineage or original build remains a reseed/recovery case.
Identical-image releases still render and journal the intended candidate identity.

A separate permanent ConfigMap owns application identity. Each test acquires it
by resourceVersion CAS, binds namespace/registry UIDs, and creates one unique
fixture folder. Cleanup joins producers, verifies accepted work has settled,
unpublishes the folder's projects and web apps using fresh publication versions,
deletes the projects by ID/draft revision, then deletes the empty folder with its
namespace ID precondition. It checks the candidate installation/public route and
releases the application as healthy and idle. Persisted write intents allow
observation of lost acknowledgements without repeating mutations; unrelated
projects are preserved. Local regression fixtures use the actual nested catalog
shape and enforce publication, empty-folder and revision guards.
This is logical data deletion; normal housekeeping handles historical blobs.
The operation receipt explicitly identifies retained resources, rather than
claiming their absence. The legacy disposable-namespace path is unchanged.

Repeat preparation uses UID/resourceVersion-bound server dry-run replacement for
existing controllers. A leftover migration hook is previewed under a disposable
dry-run name, matching Helm's recreate behavior without touching the live Job.
Fresh workloads still use dry-run creation. Optional private-image credentials
refresh from the exact pinned runner Secret into the identity-bound application
copy; unchanged credentials cause no write and app/database keys are retained.

The coordinator validates the report and compiles continuity/pool evidence before
passing `qualificationPassed` through either provider transport. Only an explicit
true decision allows retained fixture deletion and healthy release. A rejected
report, missing decision or janitor cleanup preserves data and quarantines, even
when the upgrade process itself acknowledged completion.

A failed/unknown test quarantines the application and preserves its data. The
independent janitor stops expired writers, settles accepted work and quarantines;
it never deletes this namespace or guesses which application writes to replay.
An attempt rejected before acquisition closes without touching another owner.
Staging ahead of production, incompatible schema, uncertain fixture creation or
quarantine needs explicit recovery/reseed before another attempt. There is no
automatic downgrade. Persistent application cost must be approved before activation.

Owners: `lib/retained-staging-{application,cleanup}.mjs`, staging state/janitor,
provider entry/gate and runtime qualification receipt validation.

### One steady-state proxy

The compact chart and autoscaling overlay now default to one proxy. Ordinary
staging/prod tooling accepts a configured one- or two-proxy minimum, preserves
that policy in the staging projection, and uses it for settlement, GCP health,
headroom, recovery and evidence validation. The replacement policy remains zero
unavailable/one surge; the single-proxy PDB protects one available endpoint.
A frozen autoscaler retains its configured edge policy even when its preserved
Pod count has grown. Execution replicas and their two-zone placement are unchanged. A failure of the
sole proxy can interrupt service; this change preserves planned rolling-update
continuity, not multi-Pod failure redundancy.

Local coverage includes single-proxy chart rendering, scoped production adapter
inspection/verification, loss of all serving capacity, proxy settings propagation,
six-Pod settlement and focused evidence compilation/publication. Live Helm values
still explicitly select two until an approved deployment applies the coordinated
one-proxy values described in [Kubernetes](../kubernetes.md). The local installation
bundle now includes those three overrides in its raw and encoded values; its
generator and verifier preserve the HPA ceiling, workload reservations, shutdown
settings and execution placement. Actual-value chart rendering passes locally;
the bundle remains unpublished. Full multi-Pod eviction
stress is separate and rejects one-proxy inputs before provider setup.

The pre-test review reproduced a target-profile handoff gap: default observation
still mirrored two live proxies even when the prepared installation selected
one, and the staged configuration retained the older values hash. The local
handoff now pairs the new values hash with protected `production.proxyMinimum`.
Staging exercises that target with matching observation/evidence bounds while
retaining the true production baseline. Production materialization rejects a
stale hash or mixed edge settings, and preflight detects a changed target
projection. These fixes add no cloud phase or retry.
The November 6 pre-test review passed 572 local source-gate checks, 521 native
rollout/provider/retained-cleanup tests and 49 observer/workflow tests (the suites
overlap). Actual-value Helm renders, paired private configuration hashes and
packaged CLI guards passed. These are local checks, not a new GKE qualification.

### Unchanged proxy images

Build Images computes a conservative Git-object fingerprint of the proxy tree,
shared environment loader, Docker ignore file and build/reuse policies. It checks
ancestry using a blob-filtered history checkout, avoiding a download of historical
desktop/image files. A genuinely absent unpinned manifest builds normally; missing
explicit lineage and registry errors still fail before reuse. It then verifies
the exact promoted predecessor, ancestor source, pinned base and supported COPY
inputs. Unsupported recipes or changed/missing inputs build normally. Reuse is
currently limited to proxy; API/web/executor continue their existing builds.

Unchanged bytes keep their original digest and revision label. The current
candidate manifest records `imageOrigins.proxy` with original source SHA, input
digest and exact predecessor manifest digest. Normalization, semantic digest,
promotion and the local image rehearsal preserve/check it. Reused images are
still freshly scanned on every published architecture and exercised with the
candidate application set. A failed scan cannot silently authorize reuse. Change
the Dockerfile/base/package floors to rebuild when a dependency refresh is needed.
A changed Pod template still rolls even with an unchanged image.

The first build introducing this policy normally builds the proxy because its
predecessor lacks that policy input. Common later API/frontend-only edits can
reuse it. This avoids manufacturing a proxy rollout solely for a new repo SHA.

### Two-worker pool handoff

Opt in with `ha.executionPools.enabled=true`. The automatic `active` slot (`a`
or `b`) and `retiringReplicas` are updater-owned runtime state, not a manual
operator sequence. Two stable StatefulSets share the existing execution Service;
only the active pool has replicas after settlement. The original selector stays
immutable. The new slot has an additional pool selector; all Pods are checked
against exact controller UIDs. Owned Pods are never orphaned for adoption.

The fast procedure applies to a settled singleton installation with protected
continuity, a controller, room for twice the starting worker count and no shared
PVC worker volume. A three-worker pool needs three temporary replacements, so
six execution Pods coexist within the prepared seven-worker/DB allowance. Shared
claims retain the serial procedure. Insufficient overlap capacity is reported
before mutation rather than silently choosing sequential replacement. The
operator must increase the reviewed worker and database allowance for a larger
pool. The candidate pool starts during independent backend/native replacement
and must have at least as many ready, current serving workers as the starting
pool before any old worker withdraws.

A versioned pool subrecord persists each original Pod UID/incarnation, command
intent and candidate controller UID. All old workers accept their own background
probe, withdraw, complete routing propagation, then fence admission. Their work
drains concurrently. Old capacity is scaled to zero only after all report
drained and their recording proofs pass. The updater joins actual Pod absence
and candidate/public health before completion. Timeouts preserve old owners.
Existing unfinished single-owner journals use their original recovery procedure.

The parallel handoff is exercised with a three-worker starting pool in both slot
directions. A serial-only qualification still uses the serial path; its empty
standby is bound to the acknowledged template UID before final restoration.

The autoscaler tracks the active Service annotation, reads both pools, permits
only monotonic candidate growth during handoff and accounts for logical replicas
and physical/terminating Pods against the same maximum. The old controller cannot
write the new pool or journal. RBAC grants mutations only on the active slot;
the peer has exact-name reads and required named-Pod exec. Steady state rejects
an unexpected live peer. Final source/manifest verification aligns the active
slot but retains all template, image, settings, policy and permission checks.

Qualification records `executionPools: true` only when the updater observed the
paired layout. A successful serial fallback can qualify that layout using the
ordinary traffic, accepted-work, recording and capacity checks. Production keeps
using serial retirement for such a release, even when its live count is two.

Parallel handoff requires the additional `executionPool` certificate: the two original accepted
jobs actually overlapped, distinct recordings completed, at least two candidates
remained ready, physical capacity stayed in policy and the predecessor pool was
removed. The production CLI enables parallel handoff only with that certificate.
Older receipts without the layout claim cannot authorize the paired topology.
Pool evidence is compiled once during report validation, before retained cleanup.

Final removal rechecks both original UIDs/incarnations and drained states after
slow evidence/capacity checks, then reads a fresh StatefulSet resourceVersion
after the scale intent is durable. Slow diagnostics cannot turn an otherwise
valid removal into a predictable stale-version conflict. The two recorded
owners must match the two accepted-work receipts one for one.

Owners: `lib/execution-pool-*.mjs`, HA orchestration, autoscaler, Helm execution
and controller templates, runtime probes and release evidence validators.

### Parallel production preparation and acceptance

A reviewed installation policy can opt into `preparation: "parallel-online"`.
Only a fresh ordinary online deployment runs baseline journeys and the recovery
checkpoint together; maintenance, recovery and acceptance-only retain their
existing ordering. Both adapters are joined before mutation. If either fails,
the new `abort-preparation` acceptance stage stops/joins its observer, settles
accepted work and cleans its owned fixture, producing a bound private receipt.
An uncertain launch or partial fixture write is preserved for inspection.

The locally prepared private adapter copy implements that stage, overlaps
independent web/tree/workflow/browser journeys, and closes long-probe admission
after the final mutation. Short availability probes continue until final checks
and all accepted long responses finish. Marker/process bindings, response bodies,
recordings, observer exit and fixture cleanup remain required. The original
production evidence/bundle is unchanged. Prepared bundle hashes and encoded
installation contents are regenerated together; publishing its pointer remains
a separate reviewed operational action.

### Cut off redundant late long-probe batches

The workflow now supports an independent `longProbeCutoff: "after-rollout"`
policy. Its bound cutoff stage runs immediately after infrastructure rollout and
before autoscaler verification or final application journeys. The matching
private adapter closes only new long-request admission; all accepted requests
finish and short health checks continue. Cutoff failure preserves the applied
infrastructure and original observer for acceptance-only recovery. Staging's
focused suite already omits the redundant late-admission cohort; actual proxy
replacement and execution-retirement cohorts remain required.

A minimal private bundle has been prepared locally from the exact acceptance and
backup adapters used in the successful November 6 deployment. Acceptance
behavior, its policy checksum and the cutoff opt-in change. The prepared values
also align the three compact-edge settings with one proxy; all other values,
backup bytes, preparation mode and execution-pool settings are preserved.
The bundle and public workflow still require publication before this path is
active. Startup readiness now waits for dispatch of the first long cohort after
its existing connection setup, closing the fast-rollout/early-cutoff race. Local
readiness publication also waits for durable upload acknowledgement. Sequential
preparation failures after observer readiness now use the existing abort handler
to settle requests and recordings and remove the owned fixture before any
deployment starts; aborted preparation does not require qualification sample
counts or certify a release. No automatic observer cleanup runs after workload
mutation may have started. Later verification or result-write failures retain
the cutoff request in their recovery
guidance instead of opening a replacement observer. Packaged local tests verify
cutoff receipts and binding, no repeated marker write, complete accepted bodies,
continued short probes, health failure and original-window recovery.
The measured 3m29s late tail is an opportunity,
not a guaranteed saving: in-flight long requests still finish naturally.

## Expected speed and limits

These are counterfactual budgets from the historical trace, **not measured new
GKE results**. Compare like-for-like ordinary protected releases, excluding image
build and GitHub queue time.

| Complete operation    | Earlier ordinary path | Initial overlap only | Target with all four changes |
| --------------------- | --------------------: | -------------------: | ---------------------------: |
| Staging workflow      |          about 69 min |         about 64 min |              about 25-35 min |
| Production deployment |          about 45 min |         about 35 min |              about 15-22 min |

An illustrative staging budget is 6 minutes preparation/cleanup/publication,
3 minutes migration/prerequisites, 14 minutes parallel replacement/test and
4 minutes final proof: **27 minutes**. Production could be 4 minutes preparation,
3 minutes prerequisites, 9 minutes replacement and 3 minutes final acceptance:
**19 minutes**. These are assumptions to measure, not guarantees.

The first retained-staging bootstrap still pays application installation cost.
A first policy build may also rebuild proxy. Schema changes, a real proxy
replacement, larger pools, load or cold GKE scheduling can exceed the target.
Do not subtract proxy savings twice when they already overlap worker work.

The two-times-faster objective applies to the complete ordinary path with these
features enabled, not every release shape. A three-worker starting pool retains
serial retirement; a first retained bootstrap still provisions its dependencies;
an actual proxy change can leave a graceful termination tail. Report those
conditions with the timings instead of treating the target as measured evidence.

The already-protected normal path avoids the one-time bridge automatically;
keep its verified fallback for genuine adoption. Do not shorten the current
360/420/600-second drain/preStop/grace profile. Those protections are not all
additive sleeps. Do not skip migration hooks or recover by automatically rerunning
an upgrade whose acknowledgement was lost.

## Review against earlier failed attempts

The October 30-November 4 attempt history exposed distinct failure families. A
green helper suite alone does not establish that their assembled entry points
work. The local review therefore covers the actual deployment command, packaged
provider preparation/cleanup, rendered Helm resources and detached autoscaler
bundle, alongside the source contracts. It adds no new cloud test or release gate.

| Earlier failure family                                                                              | Current protection and local evidence                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repeated cluster/bootstrap, access, dependency and cleanup setup failures                           | Reuse the cluster and opt into the retained application. Native provider contracts exercise rendering, admission, auth, persistence, phase receipts and cleanup; separate retained tests cover ownership, credential rotation and scoped deletion. Actual GCP admission, TLS, NEG health and current permissions still require provider observations.                                                                                    |
| Provider defaults or normal intermediate state rejected as an invariant violation                   | Compare Kubernetes/Gateway semantics, retain safe provider-adjusted resource observations, and wait for legitimate bounded progress. A reproduced proxy race now refreshes CPU/readiness when an owned predecessor begins draining during inspection and two proxies remain ready. It does not authorize retirement from the stale sample. Lost floor, replaced identity, foreign owner, unsafe policy and excessive demand still block. |
| Packaged controller missing a transitive module                                                     | Build and boot the actual detached autoscaler dependency bundle, including `release-operation-state.mjs`. Missing dependency and occupied-port negative cases fail the same startup check.                                                                                                                                                                                                                                               |
| Autoscaler-filled `OnDelete` surge slot never becomes a candidate automatically                     | Complete rendered updater tests cover both pool directions and the three-worker parallel handoff. Serial retirement reconciles existing old ordinals; parallel handoff requires its separately compiled behavior proof.                                                                                                                                                                                                                  |
| Lease expiry, exec completion handoff, lost acknowledgement or late proof rejection                 | One journal writer, renewal independent of long-probe completion, immutable phase receipts and observation-only recovery. Compile qualification proofs before releasing retained staging; the real deployment-command tests cover interrupted operations and prohibit replay of uncertain writes.                                                                                                                                        |
| Moving baseline, reservation policy or excessive synthetic checks obscured the deployment objective | Keep the installed immutable predecessor and exact successful build. The focused suite observes one actual update with approved capacity ranges; it adds no warmup, forced proxy restart, architecture disruption or second release. Preserve real availability, complete response bodies, accepted work and recording/data checks.                                                                                                      |
| Production-only adapter, checkpoint and observation failures                                        | Bind/check the reviewed adapter bytes and encoded installation together. Local adapter/prerequisite contracts and real command recovery tests cover invocation and receipts; historical database/object recovery evidence remains private. Final application failure uses verification-only recovery, not another rollout. The new private adapter's authenticated production journeys remain untested until activation.                 |

The new overlap preserves the configured proxy safety floor. If native replacement
changes a sampled serving Pod into a draining Pod, the headroom guard pauses
retirement, waits within its existing observation deadline, and recomputes demand
including the draining CPU. Both a previously visible surge and a surge arriving
during confirmation are covered by failing-first regressions. No write is retried,
no additional unconditional delay is added, and the shared guard protects staging
and production alike.

The production review also reproduces a readiness-receipt disk failure after
parallel preparation has completed but before the infrastructure command starts.
That failure now invokes the existing preparation-abort stage once and records
infrastructure as `not-started`. A diagnostic write failure must not strand the
observer or claim that a deployment command had an uncertain acknowledgement.

A subsequent handoff review reproduces production acceptance-only recovery with
an observer bound to the original operation. A fresh verification identity cannot
find that observer; the predecessor's qualification settings digest also cannot
equal the already-installed candidate. `--acceptance-request` now accepts the
original saved after-request only with `--acceptance-only`, validates its exact
installation/candidate/values/policy binding and retains its operation, predecessor
and observation boundary. Current final configuration and health remain mandatory.
The prepared private adapter revalidates the original completed observation window
and runs fresh journeys; it does not demand that a stopped observer cover a later
retry. Failed or incomplete original observations remain failures. No new normal
rollout wait, fixture, backup, cloud test or automatic write retry was added.

The adjacent readiness review also reproduces a stale Deployment failure status
immediately after candidate application. The waiter previously rejected the new
candidate using `Progressing=False` from a generation the controller had not yet
updated. It now waits for current-generation acknowledgement before interpreting
that condition. Candidate readiness, current-generation failures, ownership and
the existing bounded deadline remain required for staging and production.

Retained cleanup also has a reproduced committed-write/lost-reply case: the
application records its healthy `idle` completion and removes ownership, but the
attempt does not receive that acknowledgement. Recovery previously demanded the
removed owner and blocked indefinitely. It now observes only the same operation's
completed result, matching application UID, nonce, namespace UID, settled-work
proof and exact receipt/manifest. It records that result without repeating folder
deletion or the finish write. Quarantine stays quarantined; changed identities and
uncertain fixture deletion still block. This closes cleanup bookkeeping and does
not turn an unsuccessful qualification into successful evidence.

## Validation and activation

Local tests cover pooled drain ordering, failure settlement, lost acknowledgements,
capacity loss and timeout; exact-controller inventory and physical scaling bounds;
real Helm output and both A-to-B/B-to-A complete updater paths; immutable proxy
input/provenance/manifest contracts; retained ownership, quarantine and scoped
cleanup; concurrent preparation and observer shutdown. Existing serial/recovery,
provider preparation, CLI and policy suites remain required. CI runs the native
pool contract before expensive image work. These establish local behavior, not
provider scheduling, GCP admission or measured wall-time savings.

After retained-cleanup recovery review, the local source gate passed **406 tests on Windows and Linux**, plus
workflow policy. The Linux Node 24.22.1 / kubectl 1.36.6 / Helm 3.22.1 native
suite passed **166 tests with one optional simulation skip**; the deployment Helm 3.20.1
migration-hook contract passed four tests. The related release-manifest,
qualification, evidence and native pool suite passed **122 tests with one platform
skip**, including complete three-worker serial fallback and serial/parallel proof
publication. The complete deployment-command suite passed all
**28 scenarios** in the process review; the reassessment also passed **two headless
browser fixture journeys**. Formatting, test style and
local documentation links passed. The private adapter passed syntax/cold-entry
checks and its encoded scripts, values and policy checksums agree. These are
local validations; no private production API journey or cloud update ran.
The added deployment-command observer-recovery journey covers rejected request
bindings and final configuration drift before successful verification, with no
additional backup or workload writes. A local test of the actual prepared private
observer also checks a completed original window during later recovery and rejects
failed or incomplete observations; it uses synthetic recordings and no live API.

Next operational sequence after the failed speedup trial:

1. Review and publish the tooling repair, reusing application Build `42518756693`.
   Pair the installation values hash and protected target proxy minimum in both
   configurations; use the matching immutable installation object and current
   chart/tooling. Keep credentials and private values out of public Git.
2. Prepare and authorize the quarantined staging application's baseline recovery
   before a fresh single-attempt test. Keep both pools and preserved data under
   the existing ownership checks; do not mark the partial update healthy or
   blindly replay the failed operation. Reuse the existing cluster, hostname and
   access, with matching settings and cleanup worker. Report recovery separately
   from ordinary rollout timing; no automatic retry or manufactured release.
3. Run one focused qualification of those exact images against installed production.
   Require unchanged availability, complete responses, accepted-work/recording/data
   preservation, explicit pool evidence and verified scoped cleanup. Compare phase
   timing; slow-but-correct provider scheduling does not fail qualification.
4. Only after qualification and authorization, use the same source/images, paired
   values and reviewed adapter for production. Measure the full deployment and
   retain recovery evidence. Further routine updates reuse the retained application
   at the newly installed production predecessor.
