# Analysis of the recent recovery failures

**Current pointer, December 7:** the active work is the
[writer-settlement refactor](ci-scheduler-isolation-plan.md#writer-settlement-refactor--implementation-and-remaining-gates)
in the governing six-phase plan. Main `47811980436/1`, source `d145a5af6`,
failed at the pre-drain data equality assertion with zero namespace DELETEs.
The exact changed item was not captured. The plan separates that known
boundary from the unproven background-writer hypothesis and preserves the
required attribution, compatibility, real-store and approval checks. This
analysis remains historical context, not a competing implementation queue.
The local repair at `67fc0b5d6` has passed its clean process/store/browser gate;
the final actor's 50 packaged tests also passed. The governing queue records
the remaining develop/main, staging and production gates. The user has resumed
that sequence; none of those remote gates is complete for this repair yet.

Updated December 7, 2026, including the subsequent code-contract reassessment.
The governing sequence remains phase 4 of the
[six-phase release plan](ci-scheduler-isolation-plan.md#4-deliver-through-developmain-and-obtain-the-authoritative-ci-result).
This document records evidence and causality; it is not a second work plan.
The holistic assessment below supersedes earlier implementation prescriptions
and priorities, while retaining their findings and the existing safety gates.
The original local gates, focused recovery replacement and develop delivery
passed. Subsequent main `47709275630/1` failed before the first history capture
at the deletion-outbox ownership assertion. Phase 4, gate 3 is reopened; the
[governing plan's main follow-up](ci-scheduler-isolation-plan.md#main-follow-up-deletion-outbox-ownership-before-history-capture)
contains the local repair, regressions and safe diagnostics. This
document's earlier completed checkpoints remain historical evidence. The new
repair passed its initial local gates, including the three-owner real-store
case. Focused run `47715872927/1` then stopped before recovery because its
source entry required a built Node workspace package. The governing plan's
cold-source follow-up owns that bounded correction. Replacement `47716666940/1`
passed with its artifact, accepted-work settlement and four-node cleanup
verified. Delivery remains held for the requested clean-local verification
plan. Its reusable runner, real Docker lifecycle regressions and complete
clean source/native check have now passed. The governing plan records the
result and remaining develop/main delivery. No hosted
operation has started.

The subsequent holistic review found two ways an apparently local fix could
still miss the release path: admitting an outbox key without carrying it into
the next owner's history, and reusing old images after changing a file that
the source checker treats as mandatory build verification. Both are explicit
gates in the same checklist. It also uses a concrete rejected-save producer
for the never-attached case, limits additional maintenance coverage to local
proof classes, and preserves lost-reply reconciliation without replay.

For the earlier retained-row repair, implementation resumed after the holistic
review. Its real-store case reproduced the original ownership assertion before repair, then passed with
the bounded history handoff. Its three-owner case preserves the original
recording bytes and rejects a new row under an old project ID. The full local
source/native, TypeScript, style, security and non-root Alpine checks pass.
That source-bound recovery diagnostic also passed. These precede the current
outbox follow-up and do not qualify it. No hosted operation has begun.

Develop delivery at `2639461d8` then exposed an obsolete shutdown mock:
`47703216169/1` passed 20 jobs, including the real-store regression, but the
deployment-contract job timed out waiting for a simulated `ps` child that
Linux no longer starts. `Build` `47703216185/1` passed all 17 jobs. The
[governing plan's follow-up](ci-scheduler-isolation-plan.md#develop-follow-up-process-observer-fixture-isolation)
records the pinned Linux reproduction, small test-only correction and gates.
Replacement develop source `d16f98659` passed all 23 Studio Server jobs in
`47706957610/1` and all 17 Build jobs in `47706957596/1`. Its deployment lane
finished in 3 minutes 41 seconds with the original limit. That cleared develop;
the later main failure does not invalidate the narrower focused ownership
result, but demonstrates that it omitted pre-capture object retirement.
All hosted operations remain stopped.

Main failure `47709275630/1` is distinct from the two earlier diagnostics below.
Its published actor passed upgrade/handoff and browser phases, then the common
cleanup validator rejected an outbox key absent from live and captured
references. Real producers include never-attached preparations, replaced
recording/replay keys and retired metadata. The reader also omits nested
evidence artifact keys, and its outbox reference set omits endpoint-release
project objects. These code-confirmed gaps need one common ownership repair;
the exact producer of the rejected row remains unproved because its identity,
reason and state were not retained. Accepted-work settlement and all four
Kind-container removals were verified, while idle/reuse/recovery remained
unqualified. Do not repeat the old simple focused case or advance main without
the additional local and focused evidence specified in the governing plan.

## Verified replacement and next gate

[`47701810436/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47701810436)
used tooling `da6b008aa` with the original frozen failed-main candidate
`47690757152/1`; its input artifact and manifest bindings were independently
verified. The result proves prime-to-idle, successful interrupted recovery with
one namespace DELETE, accepted-work settlement and exact removal of all four
Kind containers. Artifact `16010420278` has archive SHA-256
`daab95fd8957794c24597799966923684cd9d868ce8d12a76960d82debe93017`.
The selected recovery step took approximately 4 minutes 47 seconds, excluding
the earlier setup and later independent cleanup steps.

The original retained-row ownership repair is demonstrated by real PostgreSQL/MinIO
locally and the real focused Kubernetes lifecycle. The original main trace
remains less specific; do not retroactively claim it identified the same row.
This Ubuntu-hosted diagnostic does not qualify the final Alpine actor or the
complete mixed-version application/browser path. It was subsequently delivered
through develop; main's new outbox failure returned work to the bounded local
repair gate. Keep the old successful receipt and require the newly covered
state before another focused/main attempt. Do not add another full pilot.

## The failures are different

| Evidence                              | First failed diagnostic                                                            | Second failed diagnostic                                                                                                                          |
| ------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run                                   | [47695090328/1](https://github.com/valerypopoff/rivet2.0/actions/runs/47695090328) | [47698256145/1](https://github.com/valerypopoff/rivet2.0/actions/runs/47698256145)                                                                |
| Tooling source                        | `5856fa547`                                                                        | `5b429edcd`                                                                                                                                       |
| Application source                    | Build `47545042375/1`, source `063481a2a`                                          | Exact failed-main candidate `47690757152/1`, source `2b28b2165`                                                                                   |
| First failed boundary                 | `return-prime-to-idle`                                                             | `interrupted-maintenance` → `read-baseline`                                                                                                       |
| Observed error                        | `Missing or conflicting deployed backend budget guards`                            | Backend `AssertionError: Unowned web-app action`                                                                                                  |
| Cause established by the receipt/code | Setup omitted the guard-producing transition required by idle restoration          | Live app/revision lookup could not establish action-row ownership; the reader does not support verified history after those live rows are deleted |
| Already proved                        | Setup did not reach verified idle or recovery                                      | Corrected guarded setup, fixture cleanup and prime-to-idle passed; reader failed before quarantine/reset/DELETE                                   |
| Accepted work and physical cleanup    | Settled; four original Kind containers removed                                     | Settled; four original Kind containers removed                                                                                                    |
| Current disposition                   | Repaired in `5b429edcd` and exercised by both later runs                           | Repaired in `da6b008aa`; real-store regression and focused replacement `47701810436/1` passed                                                     |

Each focused run had one successful source/native prerequisite job, one failed
diagnostic job and two skipped jobs. Neither ran the standalone budget or full
lifecycle pilot despite the workflow's historical display name. Neither is a
release qualification.

## Failed run 47698256145: ownership is tied to rows that cleanup removes

The phase log for `47698256145` shows guarded preparation beginning at
20:38:21 UTC, fixture use, return-to-idle beginning at 20:39:27, and interrupted
maintenance beginning at 20:39:46 on December 6. The reader failed about five
seconds later. The final receipt records `primeIdleObserved=true` and a settled
profile. It identifies the backend reader, source line 102, stage
`action-ownership`, table `web_app_action_runs`, two action rows and 109 total
rows. This is an explicit ownership assertion, not an exhausted inventory
limit or a five-minute request failure. Object inventory had not started.

The owning code explains a supported counterexample:

- `web-app-execution.ts` builds a durable owner scope from principal, route,
  slug and revision key.
- `managed/schema.ts` cascades workflow deletion into revisions and published
  web-app bindings. `web_app_action_runs` has no project foreign key; its
  events and cancellation rows belong to that durable action row.
- `managed/project-deletion.ts` deletes the workflow after unpublication,
  while `web-app-action-managed-retention.ts` treats action rows as independent
  reconnect state. The Helm default is audit mode with a 24-hour horizon.
- `stagingDataMetadata` nevertheless requires every action's slug and revision
  to resolve through the current live bindings. A deleted or reused binding
  therefore cannot prove the old action's ownership.
- Even if that join is repaired, `assertStagingDataProvenance` admits action
  rows only from the current registry's fixture projects. The same verified
  historical ownership must reach this consumer and reset inspection; adding
  old project IDs to the general allowlist would overauthorize other rows.

A local run of the actual serialized reader with controlled metadata confirms
the gap: a live action passes; the same terminal action after removing its live
app/revision rows fails; a new project reusing the slug still fails while that
old row remains; the current-row-only control passes. This is not a PostgreSQL
integration test. The latest receipt does not expose either actual scope, so
it cannot distinguish precisely which row or lookup failed. Add bounded reason
codes and the real create/delete/reuse regression before claiming exact root
attribution or repair.

The required correction is durable, verified ownership through cleanup, not
deletion of reconnect history or acceptance of all orphan rows. Capture the
original acknowledged action/project/revision relation before deletion and
carry it through the existing verified predecessor journal. Require that
evidence for historical rows; reject unknown, changed or cross-namespace rows.
The concrete work and acceptance checks are in phase 4, gate 3 of the governing
plan. Interrupted namespace deletion has not yet been exercised by this run.

## Adjacent audit: the action join is not the whole boundary

The follow-up audit used `adjacent-recovery-analysis.mjs` under the ignored
`.data/ci-scheduler-repair/` directory. It exercises the real reader,
`assertStagingDataProvenance`, `verifyResetData` and optional capture function
with controlled metadata/API responses. No remote state was mutated and no
real PostgreSQL/storage integration was run. The JSON receipt records these
observations:

- **Other retained history is also rejected.** `workflow_recordings`,
  `workflow_run_evidence`, `workflow_recording_project_snapshots`,
  `workflow_events` and `workflow_event_run_results` all fail the live-project
  check for a previous project. The real schema has no project foreign key
  on these tables; `deleteManagedWorkflowProject` explicitly preserves
  recordings and their replay artifacts. Correct the ownership handoff for
  exact historical rows and references, not just actions or all rows bearing
  an old project ID.
- **The metadata cannot establish terminal action state.** A running action
  passes the current reader and both validators; status and sequence are
  absent from the resulting metadata. A pending cancellation with a different
  owner/host also passes because only its parent run ID is checked. The actual
  action store persists a terminal event/status and removes cancellation rows
  in one transaction. Use those existing contracts in the required settlement
  proof. This diagnostic does not demonstrate deletion of any live workload.
- **Optional capture is not a required handoff.** A failed journal write left
  the local private file present but returned `unavailable`; a repeated call
  returned `unavailable` without another journal attempt. That is deliberate
  optional-diagnostic behavior, but the provider ignores the result before
  cleanup. The new ownership guarantee must require a confirmed journal/file
  binding before the source rows disappear, with same-write reconciliation
  and quarantine on unresolved evidence.
- **Retention remains fail-closed.** Removing a previously observed action
  row fails reset comparison. Only known expired namespace receipts have an
  exception. An action's age or the presence of a configured retention task
  must not become automatic permission to overlook missing evidence. Cover
  audit/enforce behavior in the integration case without broadening the
  existing reset policy.

If the selected fix introduces inherited evidence, use a third local owner
to prove that first-owner evidence survives another handoff. Include existing
size limits and changed/omitted files when those files supply authority. This
is coverage for changed behavior, not an unconditional new CI campaign.

The Dockerfile review also confirms that `verify-toolchain.mjs` runs before
dependency installation/pruning and npm removal. Preserve its CLI/TLS checks,
but put the required command/lock regressions in the final actor filesystem
under UID 10001. The existing guarded drain, read-only database snapshot,
before/after Pod/container identities and single-DELETE recovery journal remain
in scope unchanged. All actions are consolidated in phase 4, gate 3 of the
governing plan; no new workflow or full qualification attempt is needed to
diagnose them.

## Holistic assessment and specialist guidance

Reviewed December 7, 2026. The plan's original diagnosis of missing transition
coverage remains sound. Its execution strategy had drifted: every adjacent
counterexample was becoming a release prerequisite, and a narrow reader/
retained-history mismatch was turning into a general data-lineage and action
settlement project. That can prolong a broken CI system without producing
proportionate release confidence.

The immediate evidence points to a deterministic ownership-contract failure
and a separately reproduced packaged-command incompatibility. Scheduler,
guarded setup and several application boundaries already have specific passing
evidence. They are retained gates, not reasons to begin another application,
capacity or deployment-framework rewrite. The original main error remains
incompletely attributed; the latest error is concrete enough to repair and
test without pretending that the old trace contains more information.

### What the specialist guidance changes here

| Source                                                                                                                                                             | Applicable guidance and decision                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [DORA: continuous integration](https://dora.dev/capabilities/continuous-integration/) and [small batches](https://dora.dev/capabilities/working-in-small-batches/) | Prioritize restoring the build with a small, integrated change and quick feedback. Measure time to useful results; do not make a broad improvement programme a prerequisite for this repair.                                                          |
| [Software Engineering at Google: CI](https://abseil.io/resources/swe-book/html/ch23.html)                                                                          | Use a self-contained test environment to control inputs and improve repeatability. Start each diagnostic from fresh owned stores, then preserve the history deliberately required by this lifecycle within that test.                                 |
| [Software Engineering at Google: larger testing](https://abseil.io/resources/swe-book/html/ch14.html)                                                              | Choose the smallest test that faithfully covers the interaction. A real database/storage boundary test is appropriate; mocks alone and an enormous end-to-end debugging loop are both poor fits.                                                      |
| [Martin Fowler: non-deterministic tests](https://martinfowler.com/articles/nonDeterminism.html)                                                                    | Diagnose isolation, asynchronous behavior, time and resource leaks. These current failures are reproducible contract defects, so advice about quarantining flaky tests does not justify disabling the release gate.                                   |
| [AWS: rollback safety](https://aws.amazon.com/builders-library/ensuring-rollback-safety-during-deployments/)                                                       | Validate behavior during mixed-version transitions, not only each version in isolation. Keep the original old/new application, persistent state and guarded deployment checks. This does not call for a new deployment platform here.                 |
| [Google SRE: canary evaluation](https://sre.google/workbook/canarying-releases/)                                                                                   | Evaluation should distinguish a bad release from an unnecessarily strict or irrelevant signal. Keep user-visible response/recording and safety invariants explicit; a rising test count or every possible audit finding is not the release objective. |

These sources support the tradeoffs, not the repository-specific diagnosis.
The latter comes from the code, recorded failures and local reproductions.
DORA's fast-feedback guidance is a target for the focused loop, not evidence
that this complete image-build/HA qualification must finish within ten minutes.

### Concrete corrections to the strategy

1. **Repair one connected failure, including its real callers.** A call-site
   audit found that `runCiRetainedLifecycle` also invokes fixture removal
   directly. The previous plan explicitly named the focused prime and normal
   provider but omitted this main qualification entrypoint. Cover all three
   at the common contract; preserve separately approved maintenance behavior.
2. **Determine the minimum missing proof before inventing its representation.**
   Existing project/cleanup receipts, snapshots and application UID/nonce
   checks already provide part of the authority. Determine exactly what is
   lost on unpublish, deletion and handoff. Extend that mechanism only as
   needed. A new permanent per-row lineage registry is not the default answer.
3. **Separate an observable omission from a reachable release failure.** The
   controlled running-action/foreign-cancellation example proves that the
   metadata validator alone cannot establish settlement. It does not prove
   that the complete release path bypasses its existing gauges, drain and
   exact-snapshot checks. Preserve those checks, add what the chosen fix needs,
   and track the wider state audit rather than blocking CI on a new auditor.
4. **Avoid incidental work on the critical path.** Do not require the new
   integration case to live inside the large durability/crash/recompression
   runner, rebuild the full actor twice, implement every retention policy, or
   repeat the scheduler/browser campaigns. Reuse a suitable existing harness
   and job after checking their real cost. Final actor verification stays a
   required part of its existing image build before qualification.
5. **Give the next batch a stopping point.** It ends when the real retained
   history passes the reader, validator and guarded recovery, unowned data
   remains rejected, the focused CI case passes, and the final image check is
   in place. Then run the required develop/main gates. A newly discovered
   issue enters this batch only with a concrete affected invariant and a
   minimal counterexample. No unexplained full retry is permitted.

The unchanged end goal is full responses and recordings across the update,
verified idle/reuse, safe recovery and exact cleanup, followed by protected
hosted qualification and production preflight. One authoritative pass closes
this release's qualification gate; it does not establish a statistical CI
reliability rate. Continue observing normal runs using existing receipts,
including actionable-failure latency and recovery effort, without starting
another metrics project first.

## Earlier plan reassessment: order and evidence contracts

The second review corrected three assumptions before implementation:

- The first lost ownership binding is web-app **unpublication**, before
  project deletion. Ordinary cleanup, the focused prime and the full main
  lifecycle call `removeOwnedFixtureFolder`; the CI callers bypass the ordinary
  provider's optional capture. Any required ownership acknowledgement belongs
  before the first unpublish, with all entrypoints covered.
- Historical identity is not a frozen full row. `ManagedRecordingEvidence`
  updates `notified`, `attempts` and `next_attempt_at`; snapshot verification
  can update its state. Stable primary-key/project/scope ownership can survive
  those transitions. Do not turn a whole-row hash into a permanent ownership
  requirement. The existing reset comparison remains stricter: seal its
  settled snapshot after required persistence and reject subsequent changes,
  even if ownership still matches. No automatic rebaseline is authorized.
- Failure before cleanup is not evidence of quarantine. Reuse the existing
  completion path and verify its application/registry acknowledgement; a
  second failed or uncertain write must remain an explicit unresolved state.
  Keep original fixture data and ownership rather than reporting success.

One existing harness option for the real-store regression is
`packages/studio-server-api/src/tests/recording-durability-managed.integration.ts`
and the `test:recording-durability-managed` command already used by
`studio-server-verification-jobs.yml`. Reuse suitable owned PostgreSQL/MinIO
setup and cleanup without forcing this check through unrelated scenarios.
Give the actual serialized reader its required private aliases,
database and bucket; do not weaken the production isolation assertions for
a localhost-only substitute. Module regressions remain in the existing
rollout source suite. No additional workflow or full pilot is required.

The governing plan now separates the two implemented setup/input gates from
the remaining ownership repair. Its repeated instructions were consolidated
into one handoff contract, one test matrix and one focused observation, while
preserving source validation, all outer deadlines and independent cleanup.

## Earlier main run: what the evidence establishes

[Main run 47690757152](https://github.com/valerypopoff/rivet2.0/actions/runs/47690757152)
finished with 34 successful jobs, two failed jobs and five skipped jobs: one
direct failure and its aggregate failure. It used source `2b28b2165` and the
explicit installed predecessor `551c7693…`.

The scheduler, image builds/scans, candidate smoke, ordinary server
verification and the lease-loss/lost-acknowledgement scenarios passed. The
actor's phase ledger then reports:

1. Guarded upgrade and accepted-caller handoff: passed.
2. Retained browser workflow: passed.
3. Fixture settlement and return to idle: passed.
4. Interrupted maintenance: failed after about 7.8 seconds in that phase.

The proof step ran from 19:39:52 to 19:54:00 UTC on December 6, less than its
25-minute actor limit. Its whole-run budget had not expired. A shorter
command/read failure is still possible. The diagnostic classifier searched
the complete command error, including serialized program arguments containing
timeout words. Therefore the label alone cannot justify a timeout change.

The old artifact identifies only
`managed-gate-command.mjs:128`, which wraps a failed child process. It does
not identify the recovery substep, exact failing metadata assertion, table,
row count or native error. Those facts cannot be recovered by interpreting
healthy Pods or old startup warnings as the cause. No application, storage,
capacity or browser defect has yet been established for this failure.

The normal caller/browser/idle progress is useful partial evidence. There is
no completed retained-lifecycle validation artifact, so those reported phases
must not be promoted into a release qualification.
The lifecycle constructs an in-memory report before entering recovery, but
the failure artifact does not include that report's traffic/history summary.
That missing evidence limits retrospective attribution. The plan adds only
bounded, allowlisted progress/count fields to the existing failure receipt;
it does not publish the entire partial report or issue a success certificate.

## Focused run: confirmed fixture defect

The added diagnostic setup performed:

`prepareRetainedExecutionProfile` → fixture use and cleanup →
`finishCiRetainedIdle`.

Capacity preparation changes the controller/worker profile. It does not
perform the backend budget acquisition or publish that acquisition's guard
into the deployed Helm values. The real upgrade does produce that state.

Idle restoration calls:

`finishCiRetainedIdle` → `transitionRetainedExecutionProfile` →
`restoredBackendBudgetGuard`.

The final function requires the actual PDB UID and exactly one held/restored
resource-version entry. With those values absent, it correctly refused the
transition at `backend-upgrade-budget.mjs:40`. The diagnostic reported
minimum/replicas/expected replicas of 2/2/2: it had not completed its intended
return to the idle profile.

This was an error in the newly assembled diagnostic, not evidence that the
main run's already-passed idle phase failed for the same reason. Simplifying
the setup removed a prerequisite that the consumer requires. The local tests
covered individual guards, target rejection, error reporting and cleanup,
but not this assembled producer-to-consumer transition.

The corrected setup must reuse the existing `prepareCiIdleTransition` /
`backendUpgradeBudget` acquisition, guarded Helm application and release
sequence, then verify its real guard state before idle restoration. Do not
synthesize guard fields or weaken the assertion. The working-tree implementation
now uses this producer and has a connected regression through the actual idle
profile consumer. Its original missing-guard failure was reproduced before
the repair. The latest real focused run verifies that this earlier failing
setup now reaches idle; that does not close the later ownership failure.

## Evidence and cleanup

- Main artifact `16005739551`, SHA-256
  `c8ed3605d6862dade332490b47e0502bb1b83dda39a21f497ea46f50d0853345`.
- Focused artifact `16007615345`, SHA-256
  `30e46251152788d56c5df2e72de4024b30c8782fab67ba849dc5bde3fa8738d5`.
- Latest focused artifact `16008221521`, SHA-256
  `846a6e7ce049587eba54fc6eb030177b62e6c89b101b78ef64770a1221fc1717`.
- These archives were independently downloaded with the bounded named-member
  reader. Their original accepted-work settlement and four-node physical
  cleanup receipts agree with their run/attempt and cluster identities.
- The original logs and verified JSON members are retained under the ignored
  `.data/ci-scheduler-repair/` evidence directory.
- Hosted staging was last inspected as quarantined under `47573970450/1`.
  Refresh its state at the recovery gate; CI cleanup does not establish that
  installation's reusability. No staging reset, hosted
  qualification or production deployment was started.

## Existing diagnostic work and its limits

Commit `5856fa547` adds recovery-step identifiers and serialized-reader error
class/source locations while excluding row values, principals and credentials.
Three regressions failed before those diagnostic changes; the affected 32
tests and the workflow's source/native prerequisites then passed. That
improves the next failure's evidence; it does not fix the unresolved main
failure or validate the faulty setup.

There is a second reporting gap: `collectCiRetainedDiagnostic` reads cluster
resources before serializing the error and recovery step. If that read fails,
its fallback is only `unavailable`. Preserve the safe primary error/step
independently of optional cluster collection, with a regression for this path.

### Further boundary findings

The December 7 adjacent audit checked partial ownership transfer and the
transport contracts consumed by the retained helpers. Local probes against
`5856fa547` reproduced three gaps without Kubernetes or cloud access:

- The real `createCiRetainedRegistry` created a new owned application, then an
  injected final registry-checkpoint error left `gate.state` pointing at the
  previous registry. The attempt's pending ownership must remain available
  for safe diagnosis/settlement; no uncertain write may be replayed.
- The real `kindApi.exec` discarded a requested 128-byte output limit, and a
  local child through `runManagedGateCommand` returned all 129 bytes. The
  hosted native exec has a streaming limit, so the Kind substitute is less
  strict at exactly this boundary. A post-read size assertion does not bound
  capture memory while the command runs.
- A real local child under a 20-ms `pollStagingReadiness` observation completed
  before rejection at about 259 ms. Late success was correctly rejected, but
  the child inherited the longer outer signal rather than the poll budget.
  The fix belongs in deadline propagation at the touched retained call sites,
  with owned-child settlement and the separate cleanup reserve preserved.

Code inspection also found that `runCiRetainedFocused` writes
`focused-failure.json` only for a work failure, before cleanup. A cleanup-only
failure has no such receipt; ordinary failure receipts lack the frozen input
binding and final cleanup outcome. The workflow does not upload the private
experiment. Extend the existing safe failure receipt rather than adding that
private file to the artifact allowlist.

All 40 existing tests passed across `ci-retained-focused.test.mjs`,
`ci-retained-lifecycle.test.mjs`, `staging-data-provenance.test.mjs` and
`retained-staging-maintenance.test.mjs`. This confirms a regression-coverage
gap, not a clean bill for the untested transitions. The reproducer and result
are retained under `.data/ci-scheduler-repair/adjacent-plan-audit/`; the probe
asserts the currently bad behavior, so it is not a passing repair test.
The ordered repairs and permanent regressions are part of phase 4, gate 1.
None of these findings is yet attributed to the failed main run.

The output-bound repair exposed an additional packaged dependency before main
qualification: the actor's BusyBox `ps` does not accept `-axo`. The actual
cached Alpine toolchain reproduced command-tree settlement failure with
Node 24.22.1. The follow-up uses Linux `/proc` group/state observations and
passed the same bounded-command probe plus all 22 command-lifetime tests in
that toolchain. This does not explain the earlier main run; its evidence and
the Ubuntu-hosted recovery diagnostic remain distinct.
Adjacent checks under UID 10001 also passed the existing fourteen descriptor
lock/supervisor cases, the required timeout/flock interfaces, and a real offline
Chromium page with a nonempty FFmpeg recording. The remaining packaging gap is
to make the relevant checks run in the final actor image, rather than relying
only on an Ubuntu source lane or a cached local toolchain.

### Input and history limits

The historical application's API/Core/Node/dependency/chart source matches the
failed candidate, but its editor assets differ and the recovery reader
inventories web assets. It is therefore not sufficient for attributing the
original failure. Use the exact candidate artifact `16005156693` from
`47690757152/1`, SHA-256
`31e935f0a909b5de3592f4231f677d3ffa3d9521c6a9a40a3ad6c0ec4f46abd0`,
with the existing frozen-input and image-availability checks. The focused
application reader currently rejects failed runs; the governing plan calls
for an explicit recovery-only diagnostic mode while preserving strict
successful-build admission for release/full/browser prerequisites.

Even exact images do not reproduce main's longer continuous traffic or
predecessor data history. Capture bounded table/count/ownership summaries when
needed, test a supported hypothesis and state remaining coverage differences.
A passing focused case is not a demonstrated fix of the original failure.
If only the connected journey can expose the remaining condition, phase 4
allows one instrumented authoritative main observation after the local and
focused gates, with its specific question and new evidence recorded first.
It does not add a full pilot or permit another unexplained repeat.
That exception cannot bypass the now-demonstrated action-history ownership
gap: its regression and repair must pass first.

The next local setup regressions, corrected focused experiment, any demonstrated
root repair, final source validation and authoritative main run are ordered
in phase 4 of the governing plan. Keep the original deadlines, ownership
checks, non-replay guarantees and release gates throughout.
