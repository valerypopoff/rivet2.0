# December 2 release preparation

This release advances versions from the November 29 bump at
`904be93e573566644749cb2630f004ec7be62c8b`. It includes the accumulated changes
on develop, not only the staging resource adjustment.

| Package                                     | Previous | Prepared | Reason                                                                                                                                        |
| ------------------------------------------- | -------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Studio Server API, web, executor and shared | 1.46.0   | 1.47.0   | Workflow events, saved queries/CSV, eventual run results and timing, adaptive isolated workers, and project relationship/editor improvements. |
| Studio Server bootstrap                     | 1.46.0   | 1.46.1   | Audited archive-dependency security update; no new bootstrap API.                                                                             |
| Editor app                                  | 2.40.0   | 2.41.0   | Record event authoring, richer response inspection, complete-text/Subgraph search, and library/history reliability fixes.                     |
| App executor                                | 2.24.3   | 2.25.0   | Additive workflow event and run-completion bridge support.                                                                                    |
| Core and Node                               | 2.35.0   | 2.36.0   | Additive event/run-result contracts and node/runtime support.                                                                                 |
| CLI and Evaluations                         | 2.35.0   | 2.36.0   | The existing public-package publisher requires these packages to advance in lockstep with Core and Node.                                      |

Desktop Tauri/Cargo metadata, the CLI Docker default, workspace lockfile and PnP
map must agree with these versions. Server bootstrap is versioned separately;
the repository does not require it to use the API/web release number.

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
are unchanged. A regression compares the default window with the source-owned
schema contract so the next migration cannot silently leave it stale.

Two Core lint corrections move a type-only reference into an explicit import
and make the event-admission timer binding constant. They do not change event
admission, cancellation or execution behavior.

The new schema-window regression failed at 24 versus 25 before the correction.
The complete native contract group then passed 210 tests with two platform/
optional skips using the CI-pinned Node 24.22.1, kubectl 1.36.6 and Helm 3.22.1.
All 13 event-node tests and the complete runtime-package lint group also passed.
The desktop workflow's initial artifact failure was downstream of the rejected
Build, not a separate desktop compilation failure.
