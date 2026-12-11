# CI integration and staging acceptance

The December 9 design replaces the automatic full Kind upgrade/recovery journeys
with deterministic integration gates and one change-selected scheduler check.
The implementation must pass the final committed local profile before delivery.
This document describes the new contract; it is not a release qualification receipt.

## Which environment owns each claim

| Boundary                                                              | Primary check                                                                                                                                                                                                      | What still needs staging                                                                                                                      |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Complete accepted HTTP response and delayed persistence               | `lifecycle-boundaries.test.ts` uses the production request barrier and retirement owner over real HTTP. Removing handler lifetime tracking reproduces premature settlement in its negative control.                | The exact old/new deployed image pair and external transport.                                                                                 |
| Writers, event completion and maintenance after zero active runs      | Compiled `writer-settlement-process.integration.ts` with real PostgreSQL/MinIO, a PostgreSQL lock barrier, real server retirement and process exit; existing managed-data fixture checks held S3 writes and reuse. | Target storage identity, retained data, cloud placement and clean idle.                                                                       |
| Acknowledgement loss, conditional ownership and incomplete settlement | Existing `staging-recovery-contract.test.mjs`, retained-recovery and operation tests; packaged tests also run under the shipped Alpine user/runtime.                                                               | Actual provider operation and cleanup ownership. The full preemption diagnostic remains available, but is not every candidate's prerequisite. |
| Editor reconnect, recordings and retained assets                      | Existing API peer/WebSocket tests, editor session tests and the seven Playwright shards.                                                                                                                           | Both the immediately preceding editor and the oldest supported editor run through the actual staged update, save and recording checks.        |
| Taints, hard spread and `minDomains`                                  | Six real scheduler positive/negative cases, only for scheduling/chart/tool changes.                                                                                                                                | Actual GKE scheduling and capacity.                                                                                                           |
| NetworkPolicy permissions                                             | Deterministic policy-construction/ownership regressions. The kube-router fixture remains an optional diagnostic; its dataplane does not establish GKE behavior.                                                    | The actual GKE dataplane and public edge.                                                                                                     |
| Helm update, cloud routing, schema migration, production admission    | Source/native checks and image smoke before staging.                                                                                                                                                               | One guarded staged update; real mixed-version schema/storage probe when schema changes; protected production preflight.                       |

Application, browser, recording and database behavior does not become a
Kubernetes-specific claim merely because an older test exercised it in Kind.
The old HA and actor-loss scripts remain explicit diagnostics and historical
receipt readers. Ordinary image builds and standalone tooling publication no
longer invoke their full cluster campaigns. No new receipt claims that campaign ran.

The scheduler's concrete control is the old `nodeTaintsPolicy: Ignore` behavior:
an untolerated empty zone or draining host inflates the counted domains and
blocks an otherwise eligible surge. The same real scheduler must reject those
controls and schedule the `Honor` cases on the owned eligible node. A rendered
manifest or an application process cannot establish this scheduler decision.
This is not a claim that code review could never find it. The test earns its
place by exercising that specific Kubernetes behavior only when its inputs
change, with setup/check/cleanup timings recorded in `result.json`.
Its disposable etcd data uses Kind's memory-backed `/tmp`, in local runs and
CI alike. The driver verifies the actual etcd command and filesystem before
testing. This avoids host disk flush stalls while preserving etcd sync,
scheduler behavior and the original observation/cleanup deadlines; no Rivet
data or durability test uses this setting.

The oldest-browser asset publisher now deletes only its acknowledged Pod UID.
Image and asset preparation finishes before either browser accepts its original
workflow, so fixture setup cannot consume the in-flight request deadline.
For retained staging, a sealed receipt binds its asset hashes/sizes to the
approved immutable image and original namespace before normal provenance and
cleanup can accept them. An uncertain create, replacement or missing receipt
is never permission to delete by name or accept arbitrary old assets.

## Evidence and release order

1. Run the immutable local pre-push profile, plus the applicable browser shard.
   The held-writer and managed-data fixtures remain mandatory. A source-only pass
   is insufficient. Run the selected adapter checks locally for adapter changes.
2. Develop runs the existing build, API, web, browser and deployment checks.
3. Main builds/scans/smokes the exact images and runs those integration checks.
   Its final verification job emits `component-integration-<run>-<attempt>` only
   after every component succeeds and the compiled writer receipt validates.
   The optional scheduler check uses the existing changed-path classifier and
   one disposable single-node Kind cluster. It installs no Rivet application or
   extra networking component and is removed afterward.
4. The actor build executes packaged lifecycle/recovery tests, stores a source-bound
   result inside the image, verifies source and image identity, and publishes
   the scanned actor/Janitor digests. Finalization binds that result and the
   integration artifact to the exact application, tooling, run and attempt.
   The new contract is **`component-integration-v4`**. Missing/skipped component
   results cannot pass. The main completion job also rejects missing finalization
   or promotion. Older v2/v3 evidence retains its original interpretation.
5. Main's immutable promoted manifest includes `evidence.integration`. This means
   **eligible for staging**, not deployed or qualified for production. Staging
   admission accepts this evidence without circularly demanding a prior staging
   result. Exact source/image/chart/lineage checks remain required.
6. The actual staged update supplies `runtimeControl` and `runtimeAutoscaling`.
   The same browser pair runs in ordinary singleton and overlap journeys. It
   resumes original work at retirement and checks save/new-run/recordings after
   replacement. Its browser evidence preserves the oldest supported baseline;
   it never claims a permanently available two-backend topology. A schema change
   additionally requires the existing real mixed-version schema probe in staging.
7. Production accepts either the historical full-HA certificate or the new
   guarded compact staging evidence. The new route is limited to its tested
   compact topology, policy, predecessor and images. Missing browser/schema
   evidence, a different topology or an incomplete cleanup remains a block.
   Production preflight and approval still precede any deployment.

The legacy save-then-reload exception remains bound to its exact predecessor.
The new contract does not grant a general reload, replay or recording-loss waiver.
Schema compatibility, accepted-work settlement, clean idle/reuse and release
qualification remain separate facts. Failed qualification is never rewritten
as success because cleanup succeeded.

## Local validation and measurement

The authoritative local command remains:

```powershell
node scripts/ci/rehearse-source-contracts.mjs --pre-push --base <full-base-sha> --sha <full-final-sha> --browser-shard <applicable-shard>
```

The source/native gate remains first. On a sufficiently provisioned engine,
compiled-process and browser/managed-data verification then overlap, with
independent cleanup clocks and both results required. The serial fallback
preserves the same checks on smaller engines. Compare measured wall time from
the final successful profile rather than assuming host RAM alone determines it.
The source gate also runs the actual test-policy and repository validators and
the complete image/launcher contract test before the larger source suite. This
catches manifest ordering and stale workflow-shape expectations locally;
optional HA diagnostics must not become an accidental requirement of normal
component-evidence publication.
The existing workflow admission policy owns required orchestration. Image and
repository-layout contracts retain their image identity/layout assertions
without independently prescribing that orchestration again.

Image preparation, manifest and scan commands execute with plain Node before
workspace installation. Their manifest/evidence imports must remain free of
workspace packages. `qualification-hash.mjs` owns the existing JSON-byte hash;
the runtime module re-exports it for compatibility. Do not import the runtime
driver just to hash an evidence object. The source gate runs the image entry
modules and manifest digest CLI in child processes with Yarn loading disabled
and package imports rejected, then validates real component evidence there.
The regression failed before this separation and covers both proxy reuse and
the scanner's shared manifest import.

The local actor CLI also runs the publication scanner on the exact built image,
using a fresh private vulnerability database. Its archive hash and sanitized
assessment stay available after temporary archive/cache cleanup. Runtime tests
alone cannot detect a newly disclosed OS-package issue or a vulnerable cached
APK layer. Known fixed package floors must be explicit in the actor Dockerfile
and the source policy, while the live scan remains required before publication.

Windows local archive scans use the pinned native executable of the same Trivy
version, with the common scanner arguments and assessment implementation. The
receipt explicitly records the native executable checksum and diagnostic-only
status. Linux CI keeps its pinned container and publication evidence contract.
The native old-image control reproduced all three SQLite findings in 7.5 seconds;
the Windows-mounted Docker archive scan timed out at ten minutes. Neither a local
native scan nor a packaged test pass substitutes for CI publication scans.

The shared verification aggregate keeps one full checkout through job completion.
Its local setup action registers a cache post-job hook, so a later sparse checkout
can invalidate an otherwise successful job after the receipt is uploaded. Timing
reuses the receipt checkout and remains optional and bounded. The source suite
uses real Git to verify local-action metadata survives both caller modes, and
the workflow policy rejects later checkouts after a local action in shared jobs.
Neither an uploaded integration receipt nor successful test steps overrides a
failed final job, missing tooling validation or missing image promotion.

The local source gate also exercises latest-admission marker observation with
a held asynchronous write. File creation alone is not readiness: the observer
must read the complete marker while the original run remains active. The real
retirement probe already uses that condition; its test observers now use the
same condition within their existing five-second bound. A controlled empty-file
window reproduces the former assertion race without relying on runner load.

Focused adapter entrypoint (new output directory, local Docker only):

```powershell
yarn node deploy/studio-server/scripts/verify-proxy-bridge-network.mjs --checks scheduling --output artifacts/kubernetes-adapters-local
```

It reuses pinned Kind/Kubernetes tools, records failure before cleanup, and
retains the original work/cleanup limits. It installs no Rivet application,
uses no cloud credentials and never touches staging or production.

The historical main upgrade job took 37m38s, of which 41s created the cluster;
the two serial application journeys dominated. Removing those journeys removes
that work from the candidate path, but a net end-to-end speedup has not yet been
measured. Compare the next successful candidate-to-qualified-release interval,
failure localization and recovery-to-reuse time, not the sum of parallel job
durations. Do not restart failed full attempts without a diagnosed boundary.

The first local combined diagnostic passed six scheduler cases, then stopped
while both nodes were still pulling the kube-router image. It did not reach
network behavior; cleanup and both node removals were independently verified.
No network retry is justified for this task: a different CNI does not establish
target GKE correctness. The check was removed from mandatory CI for that reason,
not treated as a passed network test. Evidence remains in
`artifacts/ci-adapters-20261209-1`.
