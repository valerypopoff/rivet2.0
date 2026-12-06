# Repairing the scheduler qualification failure

Reviewed and reassessed against `81554d711` on December 6, 2026, after main build `47679388851`. This is a focused
implementation and delivery plan, not a record that release qualification or
production deployment passed. No new qualification or deployment is authorized
by this document.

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
their completed tests remain valid. The failed main job did not reach the
retained-browser check, so it neither disproves nor qualifies that fix.

## Current implementation status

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
check. Continue with the [focused recovery-boundary plan](ci-retained-recovery-boundary-plan.md)
before another full qualification. This failed main build is not release eligible.
A read-only production check still matched predecessor
`sha256:551c7693c33ba701077d9b3fee097764a1b77b12f07b8ce20730966c1491b50b`.
Live staging remained quarantined under failed run `47573970450/1`, with its
original registry closed and accepted work settled. It lacks the newer baseline
provenance receipts, so the automatic reset planner correctly refused it.
The legacy read-only quarantine inspection passed; data ownership, physical
inventory, a concrete reset review and separate approval remain required.
One full main qualification was attempted; no hosted qualification, reset or
cloud deployment has started for this follow-up.

## Reassessment: assumptions and corrections

The working checkout is `F:\Programming\Rivet2.0`, clean at `81554d711` when
reviewed. Local develop is two commits ahead of its recorded remote. Refresh
remote refs before delivery; do not use the stale local main as the promotion target.
This reassessment changes the plan only. It starts no CI or cloud work.

| Assumption checked                                                 | Result and consequence                                                                                                                                                                                                                         |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An owner selector isolates the scheduling experiment               | Correct for scheduler-selected Pods and spread calculations while `nodeAffinityPolicy` is omitted/`Honor`. `nodeName` bypasses that selection: seed Pods must bind only owned synthetic Nodes, and the six Pods under test must start unbound. |
| The final six-case diagnostic will take about 20 seconds           | Unproved. Three full negative windows alone require 60 seconds. Setup, positive observations, reporting and fixture cleanup consume additional time. Measure the final script inside the existing two-minute focused step.                     |
| Both callers impose that same two-minute limit and tool selection  | Incorrect. The focused workflow has a two-minute step; the normal HA scheduler step has no separate two-minute setting and inherits the HA shell/job bounds. Both use the same Kind configuration/image, but select native tools differently.  |
| A `finally` block guarantees cleanup and preserves the first error | Incorrect. The current report write can prevent cleanup, a cleanup throw can mask the first failure, and process cancellation can bypass local completion. Keep independent workflow cleanup and separate failure reporting.                   |
| Focused CI can run before publishing the repair source             | Incorrect. Commit and push a reviewed topic-branch SHA first; dispatch that branch with the exact SHA as `tooling_sha`. It does not require develop/main promotion or an application build.                                                    |
| The next main push necessarily starts Build Images                 | Incorrect for the proposed probe/helper/test/doc paths. The image workflow excludes deployment scripts. Check the final diff and existing runs, then manually dispatch main once if needed.                                                    |
| Latest published predecessor equals installed production           | Unproved. Verify the intended installed predecessor before selecting the authoritative main build's lineage, and recheck it before hosted qualification/deployment.                                                                            |
| Staging is currently reusable                                      | Unknown. No live staging inspection was performed for this plan. CI cleanup and historical recovery do not answer this question.                                                                                                               |

Keep the existing operator, evidence formats and release gates. No additional
full pilot, generic retry registry, new approval service, global timeout system
or standalone browser campaign is needed for this probe repair.

## Ordered implementation plan

### 1. Finish the bounded probe repair with cheap regressions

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

After the focused exit, deliver the reviewed commits through develop and main
using current remote refs and the normal repository process. Require the
applicable develop checks; desktop-only failures retain their authorized
non-blocking status. Do not trigger an extra full manual pilot or re-open the
already diagnosed browser experiment to prepare this merge.

Before selecting the main build's predecessor, make the bounded read-only
comparison of installed production identity with the published manifest head.
Use the existing `installed_predecessor_digest` selection when they differ;
keep publication freshness and installed lineage distinct. If that comparison
cannot establish a supported pair, resolve it before an expensive qualification.
This read is not permission to alter production or reset staging.

Inspect the final diff and automatic runs. The planned scheduler/helper/test/doc
changes do not themselves select Build Images under its current path filter.
When no suitable exact-main run exists, dispatch one normal main Build Images
run. Freeze its actual source/run/attempt, predecessor chart/images and actor
publication. Do not start another run while an admitted one is active merely
because observation is slow or the dispatch reply was uncertain.

Failed build `47679388851` is not an application selection. The existing
successful-build reader remains authoritative. Allow validated component/cache
reuse; do not retag failed artifacts, copy certificates, or relabel the focused
diagnostic as an application/actor proof.

**Exit:** all required main jobs finish successfully, including the exact
published-actor compact lifecycle, scheduler, all HA scenarios and physical
cleanup. Read the validation artifact, not only the aggregate green status.
Require the original full responses, actual mixed-version browser handoff,
recordings, playback/statistics, clean idle, reuse and interrupted recovery.
This is CI qualification; hosted staging and production remain separate gates.

### 5. Establish staging disposition and perform only required recovery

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

Prepare and validate the existing release packet for the successful main build
within its actual start/cost window. Explicitly set the normal Release Rivet
inputs; `deploy_production` defaults to true. A staged handoff may use
`deploy_production=false` with `qualification_only=false` to qualify and publish
once, then reuse that publication for production. `qualification_only=true`
does not publish a deployable release and would require another qualification.
Choose the existing authorized route once, without adding a rehearsal.

Require hosted qualification and verified clean idle, completed evidence
publication and lock/actor closure. The protected deployment path already owns
production preflight. Use it before mutation; a separate preflight-only run is
needed only if the operator explicitly selects that existing review step.
Any production-only continuation must select the exact qualified publication,
preserving its image/chart identity without rebuilding or rerunning staging.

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
