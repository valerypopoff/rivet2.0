# Repairing the scheduler qualification failure

Reviewed December 6, 2026, after main build `47679388851`. This is a focused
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
The three negative cases remained unscheduled. The two JSON receipts agree on
owner/namespace and confirm fixture deletion; the independent cluster-cleanup
step confirmed physical removal.

This is a different cause from the earlier idle-editor discovery defect.
The client fix, the user's narrowly approved legacy save/reload policy and
their completed tests remain valid. The failed main job did not reach the
retained-browser check, so it neither disproves nor qualifies that fix.

## Current implementation status

The root repair was committed and pushed on `codex/ci-scheduler-isolation` at
`1d4ca9c5e`. The local develop delivery includes that repair and this plan;
pushing develop and promotion to main remain pending:

- Test Pods select the operation's unique synthetic-Node owner label. A case's
  extra spec cannot overwrite that selector.
- An unexpected, already-assigned Node fails immediately, recording expected
  and actual Node names instead of waiting out the observation window.
- The existing budget-pilot workflow has a scheduling-only diagnostic. It uses
  the same zoned four-node Kind configuration, source/native prerequisites,
  pinned tools, a two-minute probe limit, a ten-minute diagnostic job limit,
  always-run cleanup and a two-file public artifact allowlist.
- Workflow policy regressions cover source failure/cancellation, original
  main-only budget behavior, the actual cluster configuration, bounded steps
  and safe artifact selection. Local source/policy/format/link checks passed;
  the subsequent real Linux diagnostic passed.

Two small diagnostic-bound gaps remain in the script: its observation loop
advertises 20 seconds but each synchronous kubectl read can wait 30 seconds;
the Helm render has no explicit child timeout. The enclosing CI step/job
deadlines still bound CI, so these did not create an infinite run or cause
this failure. Tighten them without changing any rollout or production timeout.

The negative cases also return on their first unschedulable observation. That
is weaker than checking that the test Pod stays unscheduled through its bounded
observation: a transient Pending result can be accepted before later binding.
This is a probe-verification gap, not a separately established production defect.
Cover that exact transition with a controlled observer test before changing it.

## Ordered implementation plan

### 1. Preserve the confirmed root repair

Owner: [verify-ha-scheduling.mjs](../../deploy/studio-server/scripts/verify-ha-scheduling.mjs).

Keep the owner selector and the actual zone labels in the shared Kind fixture.
Removing realistic zones would hide the coupling and damage the compact
installation test. Preserve the real chart's spread, anti-affinity and taint
behavior, including `minDomains`, `DoNotSchedule`, `Honor` and tolerations.
Retain all six positive/negative placement cases and exact-UID cleanup.

**Acceptance:** positive cases select only owned synthetic Nodes; negative
cases retain the expected topology-spread rejection; original real Nodes and
pre-existing fixed Pods remain untouched.

### 2. Add a cheap isolation regression at the Pod factory boundary

Owners: the probe, a small `lib/ha-scheduling-fixture.mjs` helper if needed for
importability, `ha-scheduling-fixture.test.mjs` and
[rollout-test-suites.mjs](../../scripts/ci/rollout-test-suites.mjs).

Extract only the fixture Pod factory from the top-level I/O script. Test its
public output against a mixed Node inventory: owned synthetic Nodes, foreign
zoned workers, unlabelled workers and another operation's synthetic Nodes.
Prove that only owned Nodes match its selector, including when a per-case spec
tries to replace that selector. Retain the chart-derived affinity/spread data
and per-case taints/tolerations rather than substituting a new scheduler model.

Run this small contract in the existing source gate. Do not add another
permanent Kind job, a source-text assertion or a duplicate scheduler engine.
The real six-case diagnostic remains the behavioral regression.

**Acceptance:** removing or overriding the owner selector fails before image
builds. Both zoned and unlabelled foreign workers are excluded.

### 3. Make diagnostic deadlines and failures accurate

Owner: the existing command wrapper and observation loop in the probe.

- Give the Helm render an explicit 30-second child timeout, matching the
  existing native-command cap.
- During an observation, bound each kubectl read by the smaller of its current
  30-second cap and the remaining original 20-second observation window.
  Check expiry before starting another read or polling wait.
- Preserve the two-minute probe and ten-minute diagnostic-job caps. Cleanup
  remains independently attempted and cannot convert a failure into a pass.
- Keep wrong-assignment failure immediate. Include case, expected/actual Node,
  scheduler reason and fixture identity in bounded failure evidence.
- For a negative case, actively observe through its existing 20-second window
  and fail on any assignment. Pass at the end only with explicit topology-spread
  rejection and no binding. Positive cases still finish when the expected
  assignment is observed. This uses the original window rather than adding a
  guessed quiet interval or another sleep. All six cases must still fit the
  two-minute probe cap; measure that in the focused run.

Use controlled clocks/command adapters for timeout-before-read, late reply,
wrong assigned Node, Pending-then-Scheduled and cleanup-failure tests. No production deadline changes,
new deadline framework or long sleeps are required.

**Acceptance:** an expired observation starts no new read; late replies cannot
produce a pass; child commands are finite; cleanup failure remains explicit.

### 4. Complete the bounded shared-fixture review

Owners: [ha-kind-cluster.mjs](../../deploy/studio-server/scripts/ha-kind-cluster.mjs),
the HA scenario workflow and the retained diagnostic workflow.

Use the actual references to `kind-managed-release-cluster.yaml` to enumerate
consumers. Check each for assumptions about ambient Nodes, labels, taints and
eligible domains. Reuse the already successful lost-acknowledgement/lease-loss
evidence and existing compact fixture tests. Change another consumer only if
its assumption can be demonstrated to be wrong. Do not broaden this into
another whole-repository refactor or GCP sizing exercise.

**Acceptance:** every actual shared-fixture consumer has an explicit role;
synthetic experiments restrict their candidates, while application-placement
tests retain the real zoned workers.

### 5. Verify the final repair before another full run

Run the focused unit/policy tests, existing rollout source gate, actionlint,
formatting, documentation links and whitespace checks. Use the existing
scheduling diagnostic for the final exact repair SHA if probe code changes
after `1d4ca9c5e`. Documentation-only changes do not justify another cluster.

The already completed diagnostic proves the root isolation fix; it cannot be
relabeled as qualification for a later actor/application source. Require all
six cases, matching evidence, successful fixture cleanup and physical cluster
absence. A failed, cancelled, skipped or unconfirmed check stops progression.
No blind retries and no timeout increases.

**Acceptance:** final source checks and the applicable focused proof pass;
the first failure has an explained cause and a regression.

### 6. Deliver once through develop and main

Update this plan and the owning developer docs, review the exact diff, then
commit/push to develop under the normal repository process. After required
develop checks pass, merge into main. Desktop-only failures retain the user's
non-blocking status; server checks remain required.

Inspect image-build path selection: this repair is tooling/configuration work,
so a main push may not automatically start Build Images. If needed, dispatch
one normal main Build Images run for the exact merged source, recording its
intent before sending and observing an uncertain reply without replay.

Do not use failed build `47679388851` as a qualified application selection.
The existing reader requires a completed successful build. Allow existing
cache/component-origin mechanisms to reuse what they can validate; do not
retag failed artifacts, copy certificates or weaken that admission rule.

**Acceptance:** one authoritative exact-source image/actor qualification passes,
including the scheduler check, guarded upgrade, retained browser/run outputs,
recordings, clean idle, reuse, recovery and physical cleanup.

### 7. Resume the guarded GCP path only after CI qualification

Read staging's current disposition and production's installed predecessor
again. Use the existing inspection/recovery procedure for any quarantine,
within applicable ownership, approval and cost/time bounds. Retain the exact
legacy-client compatibility scope; an unexpected installed release requires
reassessment rather than extending the exception.

Prepare and validate the exact release packet before its start window. Run one
guarded staging qualification, require verified clean idle, then protected
production preflight before deployment. A new unexplained failure returns to
its focused boundary and evidence; it does not trigger an automatic reset or
identical full retry.

**Completion:** successful full CI qualification, verified reusable staging,
successful protected preflight, production acceptance and verified cleanup.
Until then, report the remaining gate explicitly.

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
