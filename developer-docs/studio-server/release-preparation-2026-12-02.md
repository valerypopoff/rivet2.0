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

The next delivery step is **develop CI only**. A develop push is not approval to
merge main, publish packages or deploy production. Wait for the exact pushed
commit's Build and Studio Server verification workflows. Keep the existing
image, schema, recording, staging and production gates for the later release.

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
