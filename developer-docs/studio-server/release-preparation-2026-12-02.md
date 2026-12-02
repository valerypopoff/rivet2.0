# December 2 release preparation

This release advances versions from the November 29 bump at
`904be93e573566644749cb2630f004ec7be62c8b`. It includes the accumulated changes
on develop, not only the staging resource adjustment.

| Package                                     | Previous | Prepared | Reason                                                                                                                                        |
| ------------------------------------------- | -------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Studio Server API, web, executor and shared | 1.46.0   | 1.47.0   | Workflow events, saved queries/CSV, eventual run results and timing, adaptive isolated workers, and project relationship/editor improvements. |
| Studio Server bootstrap                     | 1.46.0   | 1.47.0   | Audited archive-dependency security update; follows the shared Server product version required by repository validation.                      |
| Editor app                                  | 2.40.0   | 2.41.0   | Record event authoring, richer response inspection, complete-text/Subgraph search, and library/history reliability fixes.                     |
| App executor                                | 2.24.3   | 2.25.0   | Additive workflow event and run-completion bridge support.                                                                                    |
| Core and Node                               | 2.35.0   | 2.36.0   | Additive event/run-result contracts and node/runtime support.                                                                                 |
| CLI and Evaluations                         | 2.35.0   | 2.36.0   | The existing public-package publisher requires these packages to advance in lockstep with Core and Node.                                      |

Desktop Tauri/Cargo metadata, the CLI Docker default, workspace lockfile and PnP
map must agree with these versions. All five Server packages, including
bootstrap, share one product version as required by repository validation.

The [staging idle-footprint profile](staging-costs.md) is already applied to the
separate certificate-controller release. Its source profile and operating
instructions accompany this commit; it does not require an application feature
version of its own.

The initial version-preparation approval covered **develop CI only**. The later
December 2 release approval includes merging main and staging then production
rollout after successful checks. Wait for the exact pushed commit's required
workflows; retain the image, schema, recording, staging and production gates.
Desktop application builds are explicitly non-blocking for this Server release;
the Server's shared SDK/editor, image and release checks remain required.

The runtime and schema owners remain authoritative: see
[workflow events](workflow-events.md),
[run-result qualification](workflow-event-run-outcomes-plan.md),
[adaptive worker pools](adaptive-execution-pools.md), and
[deployment operations](deployment-operations.md). The version bump does not
change their behavior, accepted performance evidence or rollout safeguards.

## CI corrections

The first develop run exposed a chart default left at schema 24 after the
run-result migration raised the source contract to 25. The native Helm guard
correctly rejected that mismatch. The default exact compatibility window now
matches 25; migration SQL, the declared rollback floor and the mismatch guard
are unchanged. A regression compares the default schema bounds emitted by native
Helm with the source-owned schema contract so the next migration cannot silently
leave them stale. It checks rendered workload settings rather than reading the
chart source, preserving the repository's behavior-test policy.

Two Core lint corrections move a type-only reference into an explicit import
and make the event-admission timer binding constant. They do not change event
admission, cancellation or execution behavior.

The new schema-window regression failed at 24 versus 25 before the correction.
The complete native contract group then passed 210 tests with two platform/
optional skips using the CI-pinned Node 24.22.1, kubectl 1.36.6 and Helm 3.22.1.
All 13 event-node tests and the complete runtime-package lint group also passed.
The desktop workflow's initial artifact failure was downstream of the rejected
Build, not a separate desktop compilation failure.

The Server repository contract also caught bootstrap's initially separate patch
version. It now uses 1.47.0 alongside API, web, executor and shared, preserving the
existing product-version guard.

With the regression checking rendered output, its complete native suite passed
70 tests with one optional skip. The full root style gate and both Server
repository/test-style checks passed before the corrective push.

The complete CI suites exposed older event-stream, reconnect and hosted-shell
assertions that predated the run-result feature. Their expectations now include
the root-completion event before `finish`, the socket's `rootRunCompletion=1`
opt-in without changing selected target identity, and the hosted workflow-events
UI option. The constructor-failure fixture uses a valid URL so it still reaches
the injected WebSocket failure. Reconnect, no-replay and cleanup assertions are
retained. The Subgraph browser observer uses the exact negotiated socket URL too;
otherwise it misses successful runs because it subscribes to the old URL.
Production behavior is unchanged by these test corrections.

Two older async-HTTP cases still assumed every admitted slot was already warm.
A serialized local probe reproduced their five-second client timeout: the warm
request responded in 52 ms and the cold second worker responded in 9.9 seconds
when allowed the runtime's existing 30-second preparation budget. Those two
tests now use `EXECUTION_WORKER_WAIT_MS` for their HTTP clients. Production
timeouts, the overall case deadlines, overload checks and five-second
recording/settlement assertions are unchanged. This observation diagnoses the
fixture assumption; it is not a new production latency measurement.

Final focused verification passed all 49 GraphProcessor, 64 executor-session,
three hosted-shell and nine real-process HTTP lifecycle cases. Headless browser
verification passed all four hosted Subgraph/structural-authoring cases and all
21 executor-origin cases, retaining the original browser and cleanup deadlines.

## Follow-up CI sweep

The repeated failures were contract drift across the release batch, not a single
flaky runner. They fell into three groups: package/schema metadata, consumers and
tests of the new completion protocol, and old fully-warm assumptions in HTTP
fixtures. Desktop artifact failures were downstream consequences of a rejected
Build; they did not establish a desktop compiler failure.

The sweep follows each group across its owners rather than searching only the
failed test. Root `test:style` now invokes the existing Server repository checker
as well as its test-policy checker, so the common pre-push command also catches
five-package version drift. The development guide points to the package and
migration owners instead of repeating stale current version numbers.
The rendered-schema regression selects both serving roles independently of the
schema fields it checks, so accidentally omitting those fields cannot hide a
container from the assertion.

The recording-durability fixture had the same cold-start assumption in its
unmeasured initial burst and recompression input generation. Those calls now
allow the existing worker preparation budget. Measured request calls retain
their five-second bound, and the test keeps its concurrency, recording, lock,
cleanup and recovery assertions. No expensive performance comparison is
restarted as part of this correction.

Other short deadlines were reviewed by what they exercise: admission/authentication
rejections, sequential use of a ready worker, and measured hot requests retain
their existing bounds. Workflow-events browser cases remain enrolled in the
standard editor matrix; the two real-database cases are additionally owned by
the managed integration runner that supplies `WORKFLOW_EVENTS_TEST_API`.

Sweep validation passed the expanded root style gate, API build, rendered-schema
check and complete managed recording-durability integration, including the real
transition, recompression, rollback/recovery and restored-playback safeguards.
The optional performance measurements were not run.

One local Windows style run failed while Git fetched its test-owned temporary
repository. The unchanged focused case and complete style rerun passed. That
first failure remains unexplained; no fetch retry, timeout increase or transport
fence relaxation was added.

The complete editor shard also found a genuine missing integration: Record
event had a reference page and sidebar entry but no editor documentation URL or
entry in the all-nodes index. Both are now connected. The URL map is exhaustive
for public built-in node types, its existing all-node/page/index checks run in
root `test:style` after Core is built, and the Debug-node browser scenario checks
the actual Record event link. This catches the omission before the later editor
shards instead of relying only on a feature's focused tests.

The final local sweep passed all 3,031 editor cases across 385 files, the expanded
root style gate, immutable dependency installation, the focused documentation
map type/lint checks, and the real Debug-node documentation-link browser case.
Shared event, registry and host-policy changes require complete consumer-suite
coverage; testing only the directly edited owner misses these integrations.

## Main rollout follow-up

PR #316 merged the prepared batch into main as `baf6183ef`. Production remained
on the older installed manifest while the registry publication pointer had
advanced during the staging migration. The automatic image run was superseded
by `46925286260`, explicitly selecting the freshly observed installed manifest
as predecessor while retaining the separate publication-head freshness check.
Future operators should make that observation and set the documented temporary
predecessor pin before merging when publication is ahead of deployment.

That run's proxy scan found CVE-2026-140044 in BusyBox `r31` on both architectures.
The earlier tooling fix had omitted application runtime stages. The
[application image correction](container-security.md#application-busybox-floor-december-2-2026)
now covers API, executor, web and proxy with the same fixed package floor as
qualification and janitor. This does not waive scans or other release gates.
The corrected develop Build `46926722265` and Studio Server verification
`46926722170` passed. PR #317 merged as `58f354811`, with the installed-predecessor
pin set before the new image run. Proxy and web scans then passed on both
architectures. Staging-to-production qualification remains pending.

That main run found two further independent blockers:

- A delayed Build for the merged PR canceled main's Build through its shared
  concurrency group. Build and Studio Server verification now distinguish
  branch pushes from PR validation while retaining cancellation within each.
- Newly reported tar advisories affected both retained package-manager copies
  in API and the npm copy in executor. All use tar 8.0.4 with checked adapters
  for the pinned npm/pnpm callers. The final-image probe covers real offline
  installs, archive metadata/diffs, integrity rejection, modes, path/link
  protection and native-header checksum/rollback.

The actor scan also encountered a registry transport EOF before its scanner
container started. This is recorded separately from vulnerability findings;
it does not justify a passing scan or a scanner-policy exception. A fresh
successful exact-image scan is still required.

Local follow-up validation passed the complete root style gate and fresh Yarn
and Rust audit policies (zero temporary Rust ignores). The exact pinned Linux
Node image passed the package-manager probe as its non-root user, including
npm staged downloads and installed-package diffs. These checks do not replace
the pending final-image scans, staging certificate or production preflight.

The earlier stable-desktop frontend step also timed out on an empty filtered
Actions listing. A live comparison reproduced the missing filtered result for
the newly pushed Build while its unfiltered workflow listing contained it.
Desktop evidence discovery now uses the bounded unfiltered listing and retains
all exact producer/artifact checks. This failure is separate from the accepted
Apple Silicon limitation; a fresh stable release must use a successful Build.

Develop's full Build and all 22 Studio Server gates passed after these fixes.
Its desktop run then exposed an Intel-only test failure: parallel native bundle
fixtures used clock-derived directory names, allowing one test to alter or
remove another's files. Fixture allocation now uses an atomic sequence and
exclusive directory creation, preserving parallel tests and all bundle guards.
Application behavior is unchanged; native CI validation remains required.
The complete native bundle group passed locally with eight test threads and
50 repeated executions after the fix. No test is serialized or skipped.

The fresh main image attempt exposed one browser-test race: project-summary
links were present before their final layout was measured. The subsequent
screenshot showed the expected growth and correct cursor anchoring. The existing
height assertion now polls for that growth within its unchanged assertion
deadline, then retains the anchor and viewport checks. Product code is unchanged.
The production web build and eight focused headless browser repetitions passed
locally with the existing 20-second assertion budget; hosted CI remains required.

The same main attempt completed its upgrade, recording and playback checks, then
timed out looking for Run statistics on a fresh candidate page. That page now
starts with compact Server actions. The HA browser probe explicitly opens Show
all actions when needed, while continuing to support the already-expanded older
dashboard. Existing browser coverage exercises the shared probe helper in both
states. No product behavior, timeout or continuity assertion changes.
Local verification passed the real compact/expanded sidebar browser case and
all 60 HA gate regression tests. The helper shares the original 90-second
readiness deadline across discovery, expansion and visibility checks.

A subsequent main source-contract run exposed a Linux process-exit race in the
transition-command test helper: `/proc/<pid>/stat` can return `ESRCH` after the
file is opened, not just `ENOENT` before opening. Both now mean the observed
descendant is gone. Unexpected errors, live-process rejection and the original
settlement deadline remain; deployment runtime behavior is unchanged.
The complete transition-command file passed in a network-isolated Linux
container (seven cases, one Windows-only skip), followed by ten repetitions of
both real cancellation cases (20 passes). No command was retried in production.

The next main browser run exposed another cross-layout measurement: the
reference-check placeholder disappeared between reading the Delete button and
its hint. The failure screenshot showed correct spacing. The test now reads
both positions in one browser operation, retaining visibility and non-overlap
checks without changing the UI or deadlines.
The complete web-app publishing/unpublishing browser journey passed eight
headless repetitions after this correction.

## Staging qualification follow-up

Main `acec7e447` passed Build and all 41 Build Images jobs. Staging qualification
`46977758630` then failed in its mixed-schema worker startup barrier: the old
worker stopped one second before the cold candidate worker started. A separate
regional CPUS quota delay occurred earlier in provisioning. Production was not
deployed. Workers and accepted work settled; the actor was removed and the
retained staging application remains quarantined for explicit recovery.

The December 3 read-only recheck found staging still quarantined and six of six
production Pods ready on the installed predecessor. The next release needs an
exact schema 23 → 25 image-pair check, verified staging recovery and fresh
regional CPU admission. If the application inputs match, reuse Build Images
`46970467960` with a new qualification-tooling run. One successful focused
staging run must publish the manifest used for production preflight and deployment.
The [revised release plan](release-reliability-plan-2026-12-03.md) specifies the
dispatch inputs, recovery alternatives and evidence required at each step.
