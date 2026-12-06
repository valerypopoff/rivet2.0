# Repairing the scheduler qualification failure

Originally reassessed against `81554d711` on December 6, 2026. Updated on
December 7 after main qualification `47690757152` and focused diagnostic
`47695090328` both failed, then rechecked against the setup, input-admission,
failure-reporting and production-continuation code. This remains the governing six-phase plan. The
scheduler work is complete; release qualification and production deployment
are not. This document does not authorize a new run, reset or deployment.

## Findings and evidence

The immediate failure was a CI fixture-isolation defect. Commit `53da18767`
added zone labels to the shared four-node Kind configuration so the compact
retained installation could exercise realistic placement. The older scheduler
probe also used that cluster, but assumed its real workers would not participate
in its synthetic-node experiment. Its test Pods had no Node selector.

The probe creates eight synthetic Nodes, seeds six proxy Pods, then tests
taint-aware spreading across their zones. The real Kind workers now introduced
additional eligible, empty zones. Namespace isolation and Pod labels did not
restrict which Nodes the scheduler could use. Under Kubernetes' default
`nodeAffinityPolicy: Honor`, an owner-specific `nodeSelector` restricts both
placement and the Nodes included in spread calculations. See the
[Kubernetes 1.36 topology-spread contract](https://v1-36.docs.kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/#spread-constraint-definition)
and [Node selection](https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#nodeselector).

At 17:50 UTC, `honor-surge` was Scheduled and Ready, while the probe waited for
its specific synthetic Node. Synthetic Nodes have no kubelets, so that Ready
Pod was served by a real worker. The old error recorded conditions, not the
actual Node name; the exact chosen real worker cannot be recovered from that
message. This was not evidence of insufficient GCP capacity or a workflow
execution failure.

| Evidence                                                                                                                          | Observed outcome                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [Main build 47679388851](https://github.com/valerypopoff/rivet2.0/actions/runs/47679388851), source `2c057ace3`                   | 34 successful jobs; one direct scheduling failure and one aggregate failure caused by it; five skipped jobs. |
| Application builds, runtime security scans, candidate smoke, API/storage/browser verification                                     | Passed.                                                                                                      |
| Lost-acknowledgement and lease-loss HA scenarios                                                                                  | Passed.                                                                                                      |
| Actual upgrade, compact retained lifecycle and release promotion                                                                  | Not completed; promotion was skipped.                                                                        |
| Failed upgrade job cleanup                                                                                                        | Browser removed and all four owned Kind containers removed.                                                  |
| [Focused scheduler diagnostic 47682618278](https://github.com/valerypopoff/rivet2.0/actions/runs/47682618278), source `1d4ca9c5e` | All six real placement cases passed in about 20 seconds; fixture resources and all four Kind nodes removed.  |

The focused artifact `16001084252` was independently downloaded through the
bounded, named-member artifact reader and its archive hash verified:
`sha256:ff90649ccabcdb864ce9fd263b080d705ea2ac41e239bd4c8c6caf5e34d7811c`.
Every scheduled test Pod selected one of the eight owned synthetic Nodes.
The three negative cases were unscheduled at their successful observations;
that run did not observe each negative case for the full 20 seconds. The two JSON receipts agree on
owner/namespace and confirm fixture deletion; the independent cluster-cleanup
step confirmed physical removal.

This is a different cause from the earlier idle-editor discovery defect.
The client fix, the user's narrowly approved legacy save/reload policy and
their completed tests remain valid. Run `47679388851` did not reach the
retained-browser check. The later run `47690757152` passed that check but failed
the subsequent recovery phase; neither run qualifies a release.

## Current implementation status

| Phase                                         | Current status                   | Evidence or remaining gate                                                                                                                                                              |
| --------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Bounded scheduler repair and regressions   | Complete                         | Owner/UID restrictions, command deadlines and 22 regressions.                                                                                                                           |
| 2. Shared-fixture consumer review             | Complete                         | Existing consumers reviewed; no production placement change required.                                                                                                                   |
| 3. Focused scheduler proof                    | Complete                         | `47687890621/1`; independent artifact, full negative windows and both cleanup layers verified.                                                                                          |
| 4. Develop/main delivery and authoritative CI | In progress, advancement blocked | Develop passed 40 jobs; main source is `2b28b2165`. Its ordinary Build passed 17 jobs, but release qualification failed. The follow-up diagnostic also failed before reaching recovery. |
| 5. Hosted staging disposition/recovery        | Pending                          | Last inspected as quarantined; refresh that observation at the recovery gate. No reset has been performed or newly approved.                                                            |
| 6. Hosted qualification and production        | Pending                          | Require phase 4, reusable staging, the approved qualification window and protected production preflight.                                                                                |

Current refs: main `2b28b2165`, develop `faf0ff269`, diagnostic branch
`codex/ci-retained-recovery-boundary` at `5856fa547`. The latter contains
diagnostic changes, not a demonstrated repair of the main recovery failure.
Both recent runs have finished and their owned cluster cleanup is verified.
Implementation of the reassessed plan has resumed. The working tree now
contains the local repairs below; no new focused CI run has been dispatched.

### Phase 4 local implementation checkpoint

The recovery prime now calls `prepareCiIdleTransition`; its regression uses
the real budget producer, guarded patching, idle profile consumer and cleanup
verifier. Missing/conflicting/replaced guards and a failed guarded apply remain
failures. The test reproduced the original missing-guard error before repair.

The pending registry is retained before acquisition, and both lifecycle
finalizers reconcile that exact attempt before crediting accepted-work
settlement. A failed checkpoint remains fenced. Focused failure receipts now
include frozen input identity, safe primary diagnostics, separate cleanup
outcomes and bounded progress counts, including the verified prime-to-idle
milestone. Optional reads and failed artifact writes cannot skip closure.

The Kind exec adapter forwards output bounds and cancellation. The existing
native helper enforces the combined stdout/stderr cap while streaming and
settles its owned child tree. Retained readiness/profile reads inherit the
original observation deadline without changing outer or cleanup budgets.

Recovery-only input admission verifies a completed main producer, its complete
successful source/image/scan/smoke job inventory and exact candidate artifact.
The artifact identity is frozen in the diagnostic evidence. Full/browser
prerequisites and release selectors still require a successful build.

Thirteen new source-gated regressions cover these gaps. The source suite passed
1,198 tests with seven platform skips, plus all ten ordinary-observation and
three shutdown checks. Formatting, repository style and fresh JavaScript/Rust
security policy checks passed. The pinned native suite passed 200 cases with
one platform skip using Node 24.22.1, kubectl 1.36.6 and Helm 3.22.1. Both
owned local containers were independently confirmed absent. A final source
pass includes the explicit prime-to-idle receipt before delivery. The first
local native container stopped before tests because
its image lacked `xz`; the replacement cached image was checked for that tool
before another local attempt. Neither local success nor this setup failure
changes the unresolved main recovery diagnosis or release qualification.

The root repair was committed on `codex/ci-scheduler-isolation` at `1d4ca9c5e`.
It and the bounded follow-up were delivered through develop and PR #341 to
main `2b28b2165`. Their implemented behavior is:

- Test Pods select the operation's unique synthetic-Node owner label. A case's
  extra spec cannot overwrite that selector. Explicit `nodeName` seed bindings
  are a separate mechanism and must still name an owned synthetic Node.
- An unexpected, already-assigned Node fails immediately, recording expected
  and actual Node names instead of waiting out the observation window.
- The existing budget-pilot workflow has a scheduling-only diagnostic. It uses
  the same zoned four-node Kind configuration, source/native prerequisites,
  pinned Kind and node image, a two-minute probe limit, a ten-minute diagnostic job limit,
  always-run cleanup and a two-file public artifact allowlist.
- Workflow policy regressions cover source failure/cancellation, original
  main-only budget behavior, the actual cluster configuration, bounded steps
  and safe artifact selection. Local source/policy/format/link checks passed;
  the subsequent real Linux diagnostic passed.

Before the follow-up below, two diagnostic-bound gaps remained: the observation
loop advertised 20 seconds but each synchronous kubectl read could wait 30 seconds;
the Helm render had no explicit child timeout. The enclosing CI step/job
deadlines still bounded CI; these did not cause the original scheduling failure.

The negative cases also returned on their first unschedulable observation.
That could accept a transient Pending result before later binding. This was a
probe-verification gap, not a separately established production defect; the
follow-up covers that transition with a controlled observer regression.

### Bounded probe repair verified

The follow-up extracts only the Pod factory, observation loop, bounded native
command call and ordered report/cleanup handling into
`lib/ha-scheduling-fixture.mjs`. The main script still owns all six real
scheduler cases, rendering, mutations and resource removal. The helper is
covered by `ha-scheduling-fixture.test.mjs` in the existing rollout source gate.

The extracted prior behavior failed 14 of the initial 18 tests: early negative
success, late replies, unbound/changed identities, unrestricted seed bindings
and report/cleanup error ordering were reproduced before their repairs. The
final 22 focused tests pass, including normal negative-window completion and
the final polling interval with nonzero native-client startup time. Negative
cases retain the full 20 seconds, with bounded reads and the existing 250-ms
poll cadence; the last polling interval completes as a wait rather than
starting a native client with insufficient startup time. Receipts include
sample counts, elapsed time and the last observation time.

The script records acknowledged Pod UIDs and rejects foreign/replaced Pods
before fixture deletion. Its final Node inventory must match the original
names and UIDs. Report-write failure cannot skip cleanup, and combined errors
retain the first cause. Successful case results alone still do not establish
successful cleanup.

Local rollout source checks passed: 1,182 passes and seven platform skips,
plus ten ordinary-observation and three shutdown checks. The initial direct-Node suite launch
omitted Yarn's dependency loader and failed dependency imports; it was corrected
to the repository's `yarn node` invocation. That failed launch is not a product
regression or qualifying evidence.

The pinned native-provider suite passed 200 cases with one platform skip in
14.5 seconds using Node 24.22.1, kubectl 1.36.6 and Helm 3.22.1 (the cached
Rivet-built native binaries). Two earlier runs using Windows-mounted binaries
hit the unchanged 30-second preparation deadline in three cases. Copying only
source did not resolve it. A bounded comparison measured kubectl startup at
724–949 ms from the mount versus 20–22 ms from Linux storage, and Helm at
796–848 ms versus 24–25 ms. The passing run used byte-identical source and
tools copied into Linux storage, with no deadline or assertion changes. Both
failed receipts remain in the local diagnostic directory.

Focused run `47687132966` on `7d6fc0d71` passed its CI jobs and all six scheduling
cases. The original fixture and all four Kind containers were removed. Independent
artifact verification rejected its negative-window timing: the final timer woke
0.006–0.77 ms early, and the loop returned without rechecking its original clock.
Artifact `16004145910`, digest
`sha256:f3ac93ad8ec82c335632fe9c688fe4c6840cbbfaec1f06704c2a71b7dca6c8ea`,
is retained as diagnostic evidence, not a completed bounded-window proof.

The timer issue was reproduced locally against that exact source. The repair
at `7f5938ea6` rechecks the original monotonic deadline after every final wait;
it does not change the deadline or start another read after expiry.
[Focused run 47687890621](https://github.com/valerypopoff/rivet2.0/actions/runs/47687890621)
passed its source/native gates, all six cases and both cleanup layers. Independent
verification of artifact `16003928298`, digest
`sha256:61f502b38c5da377657223e563bf31e7cdbd6214bc9879049f980862efbd5f6f`,
confirmed original Pod/Node identities, 67 samples per negative case and elapsed
windows of 20001.163, 20000.511 and 20002.011 ms. The final real Node inventory
matched the original one; separate workflow cleanup removed all four Kind
containers. This closes the bounded scheduler repair, not release qualification.

The repair was delivered through develop and PR #341 to main `2b28b2165`.
Both develop workflows passed all 40 jobs; the ordinary main Build passed all
17 jobs. Authoritative main Build Images `47690757152` passed the scheduler,
upgrade/caller/browser/idle phases, but failed the later interrupted-recovery
check. Diagnostic `47695090328` then failed in `return-prime-to-idle`, before
entering interrupted recovery. Its setup omitted the guarded Helm/PDB state
required by idle restoration. It is not a reproduction of the main failure.
The [two-failure analysis](ci-retained-recovery-boundary-plan.md) records the
evidence; phase 4 below owns the next-work sequence. Neither failed run is
release eligible.
A prior read-only production check matched predecessor
`sha256:551c7693c33ba701077d9b3fee097764a1b77b12f07b8ce20730966c1491b50b`.
At that inspection, staging remained quarantined under failed run `47573970450/1`, with its
original registry closed and accepted work settled. It lacks the newer baseline
provenance receipts, so the automatic reset planner correctly refused it.
The legacy read-only quarantine inspection passed. A bounded manual catalog
read and an inventory of all 80 listable namespaced resource kinds were also
collected; data ownership, current physical ownership, a concrete reset review
and separate approval still remain required.
One full main qualification was attempted; no hosted qualification, reset or
cloud deployment has started for this follow-up.

## Reassessment: assumptions and corrections

The working checkout is `F:\Programming\Rivet2.0`. Refresh remote refs before
future delivery. Main needed a normal merge, not a fast-forward; the actual
merged tree was verified identical to the tested develop tree.

| Assumption checked                                                       | Current finding and consequence                                                                                                                                                                               |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An owner selector isolates the scheduling experiment                     | Correct with spread affinity policy omitted/`Honor`; seed `nodeName` bindings still need their own ownership check. Verified in focused and main scheduling.                                                  |
| The final scheduler proof takes about 20 seconds                         | Incorrect. Three complete negative windows require 60 seconds. The authoritative main scheduler step took about 84 seconds and passed. Keep the original bounds.                                              |
| Both scheduler callers have identical outer limits                       | Incorrect. Keep the focused two-minute step and the normal HA job's existing bounds; do not manufacture timing parity.                                                                                        |
| A local `finally` proves cleanup                                         | Incorrect. Require separate actor settlement and exact physical-cluster receipts. Both recent failed runs have those receipts; their qualifications still failed.                                             |
| A push necessarily starts Build Images                                   | Incorrect for these tooling paths. Inspect exact-source runs before dispatching once.                                                                                                                         |
| Published and installed production releases match                        | They differed in the verified read: published `1ac6b15a…`, installed `551c7693…`. Retain the explicit installed-predecessor selection and recheck before subsequent qualification.                            |
| Staging is reusable because CI cleanup passed                            | Incorrect. Hosted staging was last observed quarantined under `47573970450/1`; refresh that state and retain separate ownership and recovery gates.                                                           |
| Capacity preparation is sufficient to create a post-upgrade idle fixture | Incorrect. It does not produce the backend PDB/Helm guard state that idle restoration consumes. This caused diagnostic `47695090328`.                                                                         |
| A failed focused run reproduces the main failure                         | Only if it reaches the intended boundary with valid setup. The diagnostic failed earlier and has not explained the main failure.                                                                              |
| A diagnostic category of `deadline` proves timeout exhaustion            | Incorrect. The classifier also saw serialized command source containing timeout words. Capture the actual failing operation and safe reader error location before changing any limit.                         |
| Local helper tests prove the assembled diagnostic setup                  | Incorrect. The 32 targeted tests and source/native gates passed while the producer-to-idle guard handoff was untested. Add that connected regression before another CI diagnostic.                            |
| Matching backend source makes historical images equivalent               | Insufficient. The failed candidate and historical build have different web assets, and recovery inventories those assets. Use the failed candidate's exact immutable images for attribution.                  |
| The focused runner already admits that failed candidate                  | Incorrect. Its application reader requires a successful main run. Add a narrowly scoped recovery-diagnostic input path; keep successful-build admission unchanged for release and full/browser prerequisites. |
| Recovery-step instrumentation always survives diagnostic failure         | Incorrect. The current collector reads Kubernetes resources before serializing the primary error; failed collection can reduce it to `unavailable`. Preserve safe primary error/step evidence first.          |
| A green short recovery case explains the long main journey               | Incorrect. It may omit persistent data and traffic history. State those differences, test a supported hypothesis, and never label an unexplained pass a root-cause repair.                                    |
| Verified idle means exactly one observed worker                          | Incorrect. Use the existing settled profile, health, ownership and cleanup contract. A sampled replica count alone neither proves nor disproves idle.                                                         |
| The installed packet operator can perform a combined staging/deploy run  | Incorrect. It requires `deployProduction=false`. Use staging qualification/publication followed by the existing protected production-only continuation.                                                       |

Keep the existing operator, evidence formats and release gates. No additional
full pilot, generic retry registry, new approval service, global timeout system
or standalone browser campaign is needed for this probe repair.

### Adjacent boundary audit, December 7

The confirmed setup defect suggested checking partial ownership transfers,
failure reporting, and options lost between callers and native adapters.
Three small local probes against `5856fa547` reproduced additional gaps;
they used an in-memory Kubernetes API and bounded local Node children, with
no cluster or cloud access. The four existing focused test files still passed
all 40 cases. These findings identify missing coverage and required tightening;
none establishes the original main recovery failure's cause.

| Boundary checked                                | Confirmed finding                                                                                                                                                                                                                                                              | Required work in phase 4                                                                                                                                                                |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registry acquisition → failure settlement       | `createCiRetainedRegistry` assigns `gate.state` only after acquisition finishes. An injected final registry-checkpoint failure left the application owned by the new registry while the gate still referenced its predecessor.                                                 | Retain the pending registry identity for diagnostics/settlement, distinguish pending from proven acquisition, and test partial/uncertain acknowledgement without replay.                |
| Failed work or cleanup → public failure receipt | Focused failure output is written only when work fails, before cleanup. A cleanup-only failure produces no `focused-failure.json`; an ordinary failure receipt omits the frozen input binding and final cleanup outcome. The frozen experiment is not in the upload allowlist. | Produce one bounded final failure receipt for either failure, carrying safe input identity and separate work/settlement status. Preserve the original error and always attempt cleanup. |
| Metadata reader → Kind command transport        | `kindApi.exec` drops `maxOutputBytes`, and `runManagedGateCommand` does not implement it. A 128-byte requested cap accepted 129 bytes in both probes. The hosted native exec implementation already enforces its output cap.                                                   | Enforce the supplied cap while streaming in the existing command helper and forward it through Kind. Test overflow and normal results without publishing captured content.              |
| Readiness deadline → child-command lifetime     | Retained polling callbacks can ignore their remaining budget. A real local child ran to completion before a 20-ms poll rejected at about 259 ms. Outer scenario limits still apply, and the late result is rejected, but the local wait does not bound that child.             | Propagate the original remaining deadline to the touched retained reads/execs, settle cancelled child processes, and preserve the independent cleanup reserve.                          |

The local reproducer is retained at
`.data/ci-scheduler-repair/adjacent-plan-audit/probe.mjs`. It is diagnostic
evidence that asserts the current bad behavior, not a passing repair test or
a substitute for committed regressions and real Kind acceptance.
Tests already cover foreign/changed ownership rejection, lost namespace/lock
responses without replay, expired approval and residual-resource blocking.
Keep those mechanisms. The maintenance engine already drains writers before
its final data check, and finalized namespace absence accounts for namespaced
children; neither requires another cleanup framework or a blanket resource
inventory rewrite for this repair.

## Ordered implementation plan

### 1. Finish the bounded probe repair with cheap regressions

**Status: complete.** Retain the following contract; do not repeat this work
unless a subsequent change affects it.

Owners: [verify-ha-scheduling.mjs](../../deploy/studio-server/scripts/verify-ha-scheduling.mjs),
one small `lib/ha-scheduling-fixture.mjs` helper and
`ha-scheduling-fixture.test.mjs` if needed for importability, and
[rollout-test-suites.mjs](../../scripts/ci/rollout-test-suites.mjs).

Extract only the factory/observation logic needed for behavioral tests. Leave
cluster creation, chart rendering and scenario orchestration in the existing
script. Register the new test file in the existing source gate; an unregistered
local test is not prevention in CI.

Write failing regressions first, then make the corresponding small changes:

- Check the generated owner selector against owned, foreign, unlabelled and
  other-operation Node labels. A case cannot replace it. Preserve the actual
  chart-derived affinity/spread rules and per-case tolerations. Verify the
  rendered spread calculation honors the selector; do not implement a second
  scheduler in a unit test.
- Keep explicit `nodeName` only for seed Pods and validate those names against
  the owned synthetic inventory. The six scheduled test Pods must have no
  preassigned Node. This closes the ownership claim without restricting real
  application Pods or changing production placement.
- Bind observation to the UID returned by Pod creation, and check owner/UID on
  each sample. A replaced or missing Pod must not become a successful sample or
  acquire cleanup authority.
- Retain each original 20-second observation window. Cap each read at the
  smaller of 30 seconds and its remaining time; reject nonpositive timeouts,
  check expiry before reads/waits and after replies, and cap the existing
  250-ms polling delay by the remaining time. Give Helm rendering an explicit
  30-second child timeout. Use an injectable monotonic clock for elapsed time.
- For positive cases, return only after the expected assignment is observed
  before expiry; any other assignment fails immediately. For negative cases,
  sample through the full window, reject any assignment, and require a final
  valid `PodScheduled=False`/`Unschedulable` topology-spread observation. Normal
  completion of that observation window may pass after the final bounded polling
  wait; it must not start an extra read after expiry. A child timeout, failed or
  late read, changed identity or fallback to an older rejection is failure,
  not evidence that the Pod remained Pending. Record duration/sample timing so
  the artifact distinguishes this proof from the old early-return behavior.
- Separate primary failure, evidence-write failure and cleanup failure.
  Attempt owned cleanup even when writing the first report fails. Preserve the
  first cause and any cleanup error; exit unsuccessfully for either. Never
  describe `scheduling.json.passed` alone as overall success.

Use controlled clocks and command adapters for selector replacement, foreign
seed binding, Pod replacement, timeout-before-read, late reply, wrong Node,
Pending-then-Scheduled, normal negative-window completion and report/cleanup
failures. Keep all six real scheduler
cases, their chart rules and exact-UID deletion. No long sleeps or new process
supervisor are needed in these unit tests.

**Exit:** the old behavior fails the relevant regressions, the repair passes,
and new tests are selected by the normal source gate.

### 2. Close the shared-fixture review without expanding the repair

**Status: complete.** The scheduler assumption was isolated without changing
production scheduling or cluster capacity.

The actual references identify these consumers and roles:

| Consumer                                                                                                                             | Review boundary                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| [ha-kind-cluster.mjs](../../deploy/studio-server/scripts/ha-kind-cluster.mjs), the HA workflow, and `kubernetes-ha-release-gate.mjs` | Four real Nodes, exact container ownership, three worker roles, and original cleanup/settlement fencing.                             |
| The retained-budget pilot's scheduling branch                                                                                        | Same four-node configuration; synthetic placement check; separate always-run physical cleanup.                                       |
| [kind-retained-budget.mjs](../../deploy/studio-server/scripts/kind-retained-budget.mjs)                                              | Real Helm/PDB transition on the physical cluster after synthetic resources are gone.                                                 |
| `lib/ci-kind-target.mjs` and `ci-retained-lifecycle.test.mjs`                                                                        | Exact original Node UIDs/count and required worker topology before application installation; synthetic Nodes must already be absent. |
| `packages/studio-server-api/src/tests/kubernetes-managed-release-gate.test.ts` and the documented manual Kind entrypoint             | Worker-count/placement assumptions remain compatible with the shared configuration.                                                  |

Review Node eligibility, labels, taints, domain counts and execution order at
these boundaries. Preserve real-worker placement for application tests and the
existing protection of pre-existing fixed Pods. Change another consumer only
after demonstrating a wrong assumption. Historical lost-acknowledgement and
lease-loss results avoid extra standalone reruns now; they do not waive those
mandatory scenarios in the final main qualification.

The workflows' native-tool selection is not identical: the focused diagnostic
uses the native installer, while the HA scheduler runs before its later native
budget setup. Record the actual versions and check the existing toolchain
contract. Do not claim identical binaries, add a second bootstrap, or widen
production compatibility merely to make the descriptions match. The normal
main run must still prove its own execution path.

**Exit:** each consumer's role and applicable existing tests are accounted for;
no unexplained shared-fixture assumption remains in the proposed diff.

### 3. Validate, publish the source branch, then run one focused diagnostic

**Status: complete for the scheduler repair.** This is not the outstanding
post-idle recovery diagnostic described in phase 4.

Run the focused test file during development. For the final code diff, run the
existing rollout source gate and pinned native-provider gate:

```text
yarn node scripts/ci/verify-rollout-source.mjs
yarn node scripts/ci/verify-rollout-source.mjs --native-provider
```

Also apply the relevant recurrence checks, formatting, documentation links,
file-tree/test-style checks, and workflow policy/actionlint when YAML changes.
Do not rerun unchanged suites after a documentation-only correction. A
probe-only change needs no additional UI test; any actual UI change reactivates
the repository's required headless Playwright check.

Update the owning docs, review the complete/staged diff and commit the repair
to a topic branch. Push that source branch before dispatching the existing
`studio-server-retained-budget-pilot.yml` with `focused_case=scheduling`, an
empty `application_build_run_id`, and the exact 40-character `tooling_sha`.
The workflow ref must resolve to that SHA. Reconcile an uncertain dispatch by
reading the original run; do not send it again blindly.

Use this one focused run to check all six cases, their original Pod/Node
identities, one result per expected case with no duplicates, full negative
observation durations, both matching JSON receipts
and the separate physical removal of all four Kind Nodes. The artifact upload
currently permits missing files: a green workflow name without both readable
receipts is insufficient. Reuse the bounded named-member artifact reader;
create no new evidence service.

Three negative windows require 60 seconds. The old total of about 20 seconds
does not establish the final timing. Measure setup, observations, reporting
and fixture cleanup together against the existing two-minute step; the later
physical-cluster cleanup has its own one-minute step inside the ten-minute
job. The worst case of six full windows plus setup cannot fit: it must fail
and reach outer cleanup, not borrow cleanup time or silently shorten a case.
The ordinary HA path retains its existing 75/95-minute ceilings and the
23-minute main retained-proof reserve (15 minutes for ordinary HA). A killed
probe may lack its local final receipt; that is incomplete evidence even when
outer physical cleanup succeeds. Do not increase any of these limits.

**Exit:** final source/native checks and the exact-source focused proof pass,
including complete evidence and both cleanup layers. A runtime failure needs
its own focused explanation before another attempt. Documentation-only changes
do not justify repeating this cluster experiment.

### 4. Deliver through develop/main and obtain the authoritative CI result

**Status: incomplete.** The scheduler repair passed develop, but the complete
main release path has not passed. Keep the two failures and their verified
receipts distinct; the [failure analysis](ci-retained-recovery-boundary-plan.md)
owns that evidence. Follow these four gates in order. Gates 1–2 are implemented
locally; final validation is still required before gate 3's focused CI run.

1. **Correct the setup and make its failure evidence dependable.** In
   `ci-retained-focused.mjs`, replace the capacity-only preparation with the
   existing `prepareCiIdleTransition` sequence from `lib/ci-retained-idle.mjs`.
   That sequence acquires the real backend budget, writes its UID/version
   guards through Helm, then releases the budget. Do not add a second
   preparation path, fabricate guards, weaken `restoredBackendBudgetGuard`,
   skip idle verification or add capacity.

   Add a local regression through the callable setup actually used by the
   entrypoint, using the existing budget/profile helpers. The old
   capacity-only setup must fail; the corrected producer-to-idle transition
   must preserve the actual PDB UID, mutually exclusive held/restored versions,
   restored normal budget and verified idle receipt. Retain rejection of
   missing/conflicting guards and replacement UIDs. Check that a setup failure
   prevents recovery work and still enters the existing cleanup path. Do not
   duplicate the entrypoint as a test-only implementation.

   Close the partial-acquisition gap in `createCiRetainedRegistry`: retain the
   new registry/operation identity once it exists, even if the application
   owner write or final registry checkpoint fails. Cleanup must first
   distinguish an unacquired, acquired or uncertain owner from that identity;
   it must not use the previous registry as proof that the new attempt is
   settled. Extend the actual registry fixture with failures before and after
   owner acknowledgement and at the final checkpoint. Preserve the failed-CAS
   fence and use the existing acquisition reconciliation; never replay an
   uncertain CREATE/PUT or manufacture a successful settlement.

   Keep the safe recovery-step/reader diagnostics in `5856fa547`. Serialize the
   allowlisted primary error and recovery step before optional resource/event
   collection, so a failed diagnostic read cannot erase them. Extend the
   existing failure receipt with bounded completed-phase/traffic counts and,
   where available, the failing reader's table/count/ownership category.
   The current main code assembles a partial report before recovery but drops
   it on failure. Preserve only a reviewed summary, never the full report,
   arbitrary errors, row values, credentials or response bodies. Test failed
   collection, redaction and `qualificationPassed=false`; writing partial
   evidence must not create a successful lifecycle certificate. Keep the
   original command, actor and cleanup limits.

   Finalize the focused failure receipt after the cleanup attempt, including
   cleanup-only failure. Retain a safe primary error snapshot before cleanup,
   then add a separate cleanup outcome/error, `input.evidence`, available
   toolchain/cluster identities and explicit non-release status. Cover work
   failure, cleanup-only failure, both failures, and failed receipt writing.
   A failed diagnostic or artifact write cannot skip cleanup or replace the
   original cause. Reuse `focused-failure.json`; do not upload the private
   experiment, credentials or full captured command output.

   Tighten only the touched retained command boundaries. `kindApi.exec` must
   forward the requested output limit and cancellation signal; the existing
   native command helper must validate and enforce that limit while bytes
   arrive, including stderr, then confirm owned-child closure on overflow.
   Checking length only after buffering is insufficient. Propagate the
   original polling deadline to retained readiness and budget-observation
   calls so a late or stuck read cannot consume a fresh full command window.
   Add a real short-lived child regression for overflow, a stalled read,
   late success and parent cancellation, alongside normal bounded success.
   Preserve the separate settlement scope, all outer deadlines and the
   distinction between a cancelled client and an unknown remote write.
   Reuse the existing signal/command ownership machinery; do not introduce a
   global supervisor, blanket timeout changes or an automatic retry policy.

2. **Admit and freeze an equivalent diagnostic input before allocating Kind.**
   Use candidate artifact `16005156693` from `47690757152/1`, source
   `2b28b2165f5502ac13954be0e4f072a5bdc3be35`, with its recorded archive digest
   and immutable image/chart identities. Historical build `47545042375/1`
   can inform local setup work, but its differing web assets make it
   insufficient for attributing the original metadata/recovery failure.

   The existing application reader rejects a failed build. Add only an
   explicit recovery-diagnostic reader mode in the existing focused workflow
   and `scripts/ci/verify-retained-prerequisite.mjs`, reusing the bounded
   authenticated artifact reader and `prepare-focused-retained.mjs` freeze.
   Before accepting this candidate, verify repository/main/workflow,
   completed run/attempt/source, the complete successful image-build,
   security-scan and candidate-manifest producer job inventory, candidate artifact
   binding/digest, current chart compatibility and availability of every
   immutable image. Reject partial job inventories or changed inputs.
   Bind `releaseEligible=false`; test that this mode cannot satisfy full
   pilot/browser prerequisites, publication or production selection. Leave
   the normal successful-build reader strict. This adds neither a new
   workflow nor a way to approve the failed build as a release.

   Freeze the exact tooling SHA and retain `focused_case=recovery`, real
   PostgreSQL/MinIO, the existing four-node configuration, pinned tools,
   15-minute scenario deadline and outer cleanup reserves. The stage order is
   guarded preparation → fixture use → accepted-work settlement → fixture
   cleanup → verified idle → new recovery owner → interrupted recovery.
   Record each stage before crossing it. Use the existing idle contract,
   rather than inventing an exact observed replica-count requirement. Review
   residual metadata after fixture deletion, including predecessor assets and
   revisions, and state how the short prime differs from main's longer
   traffic history. Run the affected regressions,
   existing source/native gates and workflow-policy/documentation checks
   before dispatch; retain meaningful prior results for unchanged code.

3. **Run one bounded focused recovery experiment and act on its first failure.**
   Reconcile its original dispatch identity if the response is uncertain.
   Read the frozen input, result/failure, accepted-work settlement and exact
   four-node removal receipts independently. A job name or green aggregate
   does not replace those checks. The main actor's whole-run deadline had
   time left; its generic `deadline` label does not establish timeout cause.

   | Observed outcome                                                                          | Required next action                                                                                                                                                                                                                                                                          |
   | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Setup/idle fails before recovery                                                          | Repair and locally regress that demonstrated setup boundary. Do not call it a reproduction of main.                                                                                                                                                                                           |
   | The recovery failure is identified                                                        | Reproduce the specific condition with the real dependency where it matters, add a failing regression, fix only that defect, then require the affected focused case and both cleanup layers to pass.                                                                                           |
   | Focused recovery passes but differs in a material input or data history                   | Resolve or explicitly bound that difference with a targeted check; the pass does not explain main. No identical full retry.                                                                                                                                                                   |
   | Focused recovery passes and only the connected journey can expose the remaining condition | Record the unresolved original cause, the concrete history/ordering question and the new bounded evidence that will answer it. After the local/focused gates pass, use the required main qualification in gate 4 as the one instrumented connected observation, not an additional full pilot. |

   A passing non-reproduction is not a root-cause fix. The final row avoids an
   impossible demand to prove a connected-only condition in a shorter fixture;
   it is permitted only with an explained coverage limit and useful new
   observations, never merely because the last error was unexplained.
   Preserve ownership/provenance rejection, original accepted executions,
   request/recording requirements and the single-DELETE recovery assertion.
   Do not ignore residual rows, replay work, shorten observation or increase
   timeouts to obtain a pass.

4. **Deliver the reviewed final source and obtain one authoritative main result.**
   Record separately the confirmed setup repair, any demonstrated main-root
   repair and any remaining uncertainty. Review the whole diff and relevant
   recurrence notes, then deliver through develop/main after applicable
   exact-source gates pass. Verify the resulting main tree and source-bound
   images/chart/actor. A substantive merge change must pass the affected
   gates; an identical tree needs no invented reimplementation check.
   Desktop-only failures retain their existing non-blocking status. Do not
   repeat the unchanged scheduler diagnostic or add a separate full
   pilot/browser campaign. Any new main failure stops advancement and returns
   to its first failed boundary; a second unexplained full attempt is not
   authorized by this plan.

Before selecting the main build's predecessor, make the bounded read-only
comparison of installed production identity with the published manifest head.
Use the existing `installed_predecessor_digest` selection when they differ;
keep publication freshness and installed lineage distinct. If that comparison
cannot establish a supported pair, resolve it before an expensive qualification.
This read is not permission to alter production or reset staging.

Inspect the final diff and automatic runs. Check the final changed paths
against the current Build Images filter; do not assume that a tooling,
diagnostic or documentation push schedules it.
When no suitable exact-main run exists, dispatch one normal main Build Images
run. Freeze its actual source/run/attempt, predecessor chart/images and actor
publication. Do not start another run while an admitted one is active merely
because observation is slow or the dispatch reply was uncertain.

Failed builds `47679388851` and `47690757152` are not release selections.
The scoped diagnostic use above does not change that. The existing
successful-build reader remains authoritative for qualification/publication. Allow validated component/cache
reuse; do not retag failed artifacts, copy certificates, or relabel the focused
diagnostic as an application/actor proof.

**Exit:** all required main jobs finish successfully, including the exact
published-actor compact lifecycle, scheduler, all HA scenarios and physical
cleanup. Read the validation artifact, not only the aggregate green status.
Require the original full responses, actual mixed-version browser handoff,
recordings, playback/statistics, clean idle, reuse and interrupted recovery.
This is CI qualification; hosted staging and production remain separate gates.

### 5. Establish staging disposition and perform only required recovery

**Status: pending; do not advance until phase 4 passes.** Refresh earlier
read-only staging observations before relying on them for recovery.

After CI qualification, inspect live staging, its original operation/lock,
accepted-work settlement and data provenance. Recheck the installed production
predecessor. No historical cleanup receipt proves current staging reusability.

If staging is healthy and reuse is admitted by the existing contract, reuse it.
If quarantined, use [retained-staging-maintenance.md](retained-staging-maintenance.md)
to prepare the exact read-only plan. Its automatic path requires the original
provenance; older/missing receipts use the separately reviewed procedure in
[retained-staging-quarantine-recovery.md](retained-staging-quarantine-recovery.md).
Missing provenance never authorizes a reset.

Before requesting the required maintenance approval, finish the concrete plan:
original operation and lock, object UIDs, catalog/object provenance, pending
write reconciliation, exact actions, preserved resources and bounded window.
Execute only that approved plan, then verify closure independently. Keep
production/shared resources and the failed operation's evidence intact.

**Exit:** accepted work is settled, staging is verified reusable, and no unknown
ownership, write, physical resource or lock blocks the next start.

### 6. Qualify staging once and deploy the same release through protected preflight

**Status: pending; require phases 4 and 5.** No hosted qualification or
production deployment has begun for this repair.

Use the existing two-stage route supported by the packet operator:

1. Prepare the release packet for the successful main build and exact tooling
   source. Refresh the installed reader/adoption against that source and
   validate its live read-only admission; old adoption, approval and capacity
   snapshots are not current authority. Complete packet review before
   requesting the required build-specific start/cost approval. Run the
   packet-backed operator with `deployProduction=false`; its workflow dispatch
   uses `deploy_production=false` and the normal `qualification_only=false`.
   This qualifies and publishes once. `qualification_only=true` would omit
   publication and require another qualification, so it is not this route.
2. Require the original hosted responses/recordings, verified clean idle,
   successful publication, accepted-work settlement and lock/actor closure.
   Independently verify the exact qualified manifest and original operation
   receipt. Then use the existing Release Rivet production-only continuation
   on main with `qualified_publication_run_id=<that successful publication>`,
   `deploy_production=true`, `qualification_only=false` and
   `production_preflight_only=false`. Leave `build_run_id`, `tooling_run_id`,
   `approved_release_digest`, `sizing_requests` and recovered-operation inputs
   empty for this normal path. `prepare-qualified-deployment.mjs` resolves the
   publication and checks out its exact qualified source; do not replace that
   identity with the latest main source or rebuild images.

The continuation uses the protected `rivet-production` environment and its
existing live production preflight before mutation. A failed preflight stops
deployment; it does not trigger another staging run or a baseline rewrite.
Use a separate preflight-only run only if an explicit operator review calls
for it. Preserve the required production approval. Staging approval is not
production approval, and the installed staging operator cannot dispatch a
combined production rollout.

Retain the separation between a caller surviving the update and the existing
five-minute request-limit proof. The continuity fixture needs startup/admission
headroom; a long actor timeout does not prove the request limit. Verify the
applicable timing receipts for the selected profile. Recording visibility may
use bounded reads of the original executions, never another execution. Browser
readiness must belong to the accepted logical session, not an incidental socket.

Retain the exact legacy compatibility policy in `lib/ha-browser-compatibility.mjs`:
the approved predecessor may save and reload once only after its original
response, durable recording and saved edit are verified. The original output
belongs to its accepted snapshot; the next distinct run uses the saved edit.
The new client and pinned oldest-client path retain their no-reload checks.
Do not extend this exception to an unexpected predecessor.

**Completion:** authoritative main CI, hosted qualification, accepted-work
settlement, reusable staging, protected production preflight, production
acceptance and verified operation closure all pass for the selected release.
Record these statuses separately. A new unexplained failure stops advancement,
preserves the original identities/evidence and returns to the first failed
boundary; it never authorizes an identical full retry or automatic reset.

## Scope and stop rules

Keep production chart/scheduling settings, Kubernetes resource requests,
scaling/storage policy, endpoint execution, concurrency and performance
requirements unchanged. This repair adds no production request-path work and
needs no new endpoint benchmark. Preserve all execution, recording, cancellation,
ownership, cleanup and five-minute request-limit safeguards.

No new GCP cluster, quota increase, desktop repair campaign, additional full
rehearsal or generic recovery framework is needed for this failure. Unknown
ownership/activity, missing evidence, failed cleanup or a new unexplained
symptom stops advancement with the first cause reported.
