# Analysis of the two recovery-related failures

Updated December 7, 2026, including the subsequent code-contract reassessment.
The governing sequence remains phase 4 of the
[six-phase release plan](ci-scheduler-isolation-plan.md#4-deliver-through-developmain-and-obtain-the-authoritative-ci-result).
This document records evidence and causality; it is not a second work plan.
Implementation has resumed; the governing plan records the local repairs and
validation. No replacement focused run or main qualification has started.

## The failures are different

| Evidence              | Main qualification                                                                                  | Focused diagnostic                                                                   |
| --------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Run                   | [47690757152/1](https://github.com/valerypopoff/rivet2.0/actions/runs/47690757152)                  | [47695090328/1](https://github.com/valerypopoff/rivet2.0/actions/runs/47695090328)   |
| Tooling source        | `2b28b2165`                                                                                         | `5856fa547`                                                                          |
| Application source    | `2b28b2165`, installed predecessor pinned to `551c7693…`                                            | Successful application build `47545042375/1`, source `063481a2a`                     |
| First failed boundary | `verify-interrupted-maintenance`, after the actor reported a successful return to idle              | `return-prime-to-idle`, before entering interrupted maintenance                      |
| Observed error        | A child-command error, classified as `deadline`; only the generic command-wrapper location survived | `AssertionError: Missing or conflicting deployed backend budget guards`              |
| Established cause     | Still unresolved; the error category is insufficient to identify the failed operation               | Diagnostic setup omitted the guard-producing transition required by idle restoration |
| Release implication   | Main qualification failed; no release certificate                                                   | No reproduction of the original recovery failure and no release authority            |

Main finished with 34 successful jobs, two failed jobs and five skipped jobs.
There was one direct failure and the aggregate failure it caused. The focused
run had a successful source/native prerequisite job, one failed diagnostic job
and two skipped jobs. It did not run the standalone budget or full-lifecycle
pilot despite the workflow's historical display name.

## Main run: what the evidence establishes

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
the repair. A new real focused run remains pending.

## Evidence and cleanup

- Main artifact `16005739551`, SHA-256
  `c8ed3605d6862dade332490b47e0502bb1b83dda39a21f497ea46f50d0853345`.
- Focused artifact `16007615345`, SHA-256
  `30e46251152788d56c5df2e72de4024b30c8782fab67ba849dc5bde3fa8738d5`.
- Both archives were independently downloaded with the bounded named-member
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

The next local setup regressions, corrected focused experiment, any demonstrated
root repair, final source validation and authoritative main run are ordered
in phase 4 of the governing plan. Keep the original deadlines, ownership
checks, non-replay guarantees and release gates throughout.
