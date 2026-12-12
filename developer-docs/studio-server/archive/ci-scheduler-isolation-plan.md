# Completing reliable release qualification

Originally reassessed against `81554d711` on December 6, 2026. Updated on
December 7 after main qualifications `47690757152` and `47709275630` and focused
diagnostics `47695090328` and `47698256145` failed, and recovery diagnostic
`47701810436` passed, then rechecked against the setup,
input-admission, failure-reporting, data-provenance and production-continuation
code. This remains the governing six-phase plan. Completed repairs and their
evidence remain valid for their exact inputs. R6.6 retains the bounded
controller-availability and independent-recovery implementation history; the
latest checkpoint below governs the remaining staging work. This document does
not authorize a new run, reset or deployment.

### Current checkpoint: bounded staging admission and useful failures

**Current rollout checkpoint, December 11:** main `a3898ed5d` passed Build
`48806214811` and Build Images `48806214938` (38 successes/four expected skips).
Both required user server commits are included. Private reader v31 subsequently
passed admission in74.462s after scoped duplicate-read and logging repairs.
Staging-only run `48817424572/1` then failed in hosted preparation at
`retained-reuse-contract`, before setup/actor execution; admission is closed and
production was skipped. Fresh maintained reads verified the retained contract,
the failed operation's registry absence and zero runner Jobs/Pods. The exact
hosted exception is not recoverable from its artifacts: the early failure was
written only to the ephemeral runner before private cloud diagnostics existed.
The Cloud audit read was inconclusive, not proof of an application defect.

Remaining order: preserve early failure evidence only after both live target
identities pass; share the existing target/reuse reads with the existing manual
hosted diagnostic (no new workflow/input or qualification mechanism); cover
failure persistence, identity rejection, strict deadlines and completed-recovery
journal reads locally. Then deliver through develop/main, run that read-only
probe with the real CI identity and inspect its private cause before another
staging qualification. Reuse build48806214938 only after the native application
input compatibility and new tooling publication checks pass. The focused target,
reuse, recovery-transition and diagnostic regressions passed 262 cases locally;
repository policy also passed after replacing its positional quota-step check
with named quota/reuse checks. Final immutable-source validation and hosted
diagnosis remain pending. Do not replay the
failed workflow or renew its frozen scope, and do not advance production without
successful staging, independent reusable-idle checks and protected preflight.

The following admission/delivery notes are historical; the checkpoint above
governs current rollout status and source selection.

**Delivery follow-up, December 11:** validated `b9752e221` passed develop Build
`48797124110`, but Verify Studio Server `48797123739` failed in the managed
Workflow events integration at its old expected retention rejection. User
commit `15402c107` deliberately removed that read restriction; one standalone
integration assertion and a development-doc sentence retained the old contract.
The local generic profile did not execute this feature-specific PostgreSQL suite.
The bounded repair updates that assertion to prove historical/future read access
after the live retention change, retaining the separate leased-deletion checks.
Run the exact failed `test:workflow-events-managed` command locally, then the final
immutable-source profile before pushing the repair. Do not advance main from the
failed Verify run or substitute the already-passing Build result. Both required
server commits remain ancestors of the next source; staging and production still
require the later gates below. No cloud qualification/deployment has started.

**Implemented and tested locally, December 11; delivery and live acceptance pending.** This checkpoint
supersedes the execution order below, preserving completed repairs and evidence.
The user has now authorized delivery through develop/main and rollout to
production, including confirmed repairs needed along the way. This supersedes
the earlier stop-before-CI/qualification/deployment limits for this release.
Advance only after each required gate passes; desktop application build failures
remain non-blocking for this server release. The next delivery source includes
both user server commits and the admission repair. Validate its final immutable
commit against `65cad6aa2` with browser shard `2/7` (Workflow events) before
pushing. No new qualification or deployment has started at this checkpoint.
Validated source `65cad6aa2` passed its final local profile, develop/main gates
and tooling publication `48781991271`. That historical packet selected application
build `48657444769`; it is not eligible for the upcoming deployment described
below. Independent artifact verification subsequently passed through
Yarn. A fresh packet was prepared without approval or dispatch. The v26 reader's
fresh read-only admission failed after 88.862 seconds; qualification,
recovery and deployment were not started. Staging reusability remains unproved.

Saved evidence: `artifacts/admission-v26-65cad6aa2-20261211-01`, the v26 reader's
`timings.private.jsonl`, and
`artifacts/admission-v26-diagnosis-5XmDjS/REPORT.md`. The two existing offline
controls in that report reproduce the generic timeout and an earlier specific
error hidden by a delayed sibling. They prove diagnostic defects, not the exact
Kubernetes/Helm request active when the live reader was terminated. Registry,
target and infrastructure checks passed; application storage identity and
provenance reads completed, but application verification and final fences did not.

Reassessment corrections:

- Keep the existing process containment. There is already one inspection
  scheduler in `approved-preflight.mjs`; the enclosing process supervises its
  lifetime. Moving synchronous input/fence reads into the outer event loop could
  block its deadline, or require more worker actions. Removing that layer is not
  part of this repair. Keep independent workers for native I/O and the regression
  proving that a blocked caller cannot prevent a registry read from completing.
- One authoritative budget does not mean one timer. Keep the parent wall and
  monotonic limits, inherited child bounds and Windows job termination. Admission
  must finish within the existing 90 seconds, clipped to any shorter caller or
  approval bound. The live child readers currently restart 300-second clocks.
  Propagate the caller's cutoff and remaining allowance through the existing
  owned-reader boundary; validate them and include startup time. Never serialize
  process-local `performance.now()` values as a shared clock. No child may renew
  the work allowance. Do not impose a new 90-second limit on separately approved
  recovery cleanup or change the existing capacity-sample limits.
- Account for nested helper settlement, final input/identity checks and terminal
  error delivery inside that budget. The existing supervisor shutdown reserve
  stays inside the parent limit. A work cancellation cannot remove the remaining
  allowance for proving helper exit. If settlement is unconfirmed, report it and
  block activation; do not wait beyond 90 seconds or infer success from a forced
  kill. At expiry, late success and partial group completion remain failures.
- Preserve useful failure details through both callers. The private diagnostic
  path uses a safe failure envelope, but `run-packet-qualification.mjs` currently
  replaces a negative reply with a generic assertion. Reuse one bounded failure
  contract and decoder for that approved caller and the diagnostic caller. Keep
  raw provider output, credentials, secret values and signed URLs private.
- Broad read caching is not justified. Record phase starts and completions using
  the existing private trace, bound to the operation/action/PID. Trace files are
  diagnostic only, never admission authority. Failure to persist them cannot
  replace the primary error. Only coalesce demonstrably redundant reads within
  the same protected verification step, with before/after call-count evidence.
  Retain distinct freshness checks, poll refreshes and the fresh final fence.
  Do not share observations across attempts or replace them with saved receipts.

Implementation order after authorization:

1. Extend the existing Windows-owned and connected reader regressions with the
   two saved controls. Require a precise deadline/cancellation/output-limit
   reason and action, not merely any rejection. Instrument the actual application
   verification path with saved records and controlled transport latency to
   identify its expensive calls; retain the real validators and reader routing.
2. Repair deadline inheritance in `qualification-capacity-adapter.mjs` and both
   installed reader entries (`packet-site-reader.mjs` and private
   `reader-entry.mjs`). Use the existing deadline abstraction. Cover
   `verify-closure`, `proposed-preflight` and the actual `full-preflight` packet
   caller; all retain their strict action, packet and approval guards. Missing or
   malformed admission bounds must fail closed, not select a new five-minute
   allowance. Do not change the native Windows owner or add another launcher.
3. Preserve the first operational cause in the existing coordinator. On a failed
   group, cancel its siblings using a child cancellation scope, then await all
   owned helpers. Keep the cause immutable and record uncertain settlement as a
   separate blocking condition. Distinguish a work deadline, caller cancellation,
   output overflow, malformed response and owner/settlement failure. Extend the
   existing safe envelope; do not add a streamed stdout protocol, a diagnostic
   service, or a second error format. If a reader is forcibly stopped, report the
   supervisor's known action/reason and leave an unknown subphase unknown.
4. Use the measured call graph to remove only proven duplicate fetches. Reuse
   existing validators against the same bounded observation where that preserves
   their freshness contract. Keep every source/packet binding, original failed
   receipt, cluster/namespace/store/secret UID, owner/completion/lock check,
   production exclusion/health check, closed-admission check, data/settings
   preservation rule and original-workflow non-replay guarantee. If a proposed
   removal cannot preserve these conditions, keep the read. This step must not
   broaden the metadata-expiry exception or refactor recovery execution.
5. Pass focused local gates before any new live attempt: actual Windows process
   ownership and descendant exit, all three admission entrypoints, deterministic
   latency/call-count controls, late success, slower startup, clock adjustments,
   exhausted/malformed inherited bounds, early failure plus a hanging sibling,
   cancellation with time left for settlement, unconfirmed settlement, changed
   owner/journal/settings/packet at the final fence, failed diagnostic writes,
   output bounds and secret redaction. The final checks and shutdown are charged
   to the same 90-second limit. Run the normal final-source gates before delivery;
   repeat real-store tests only if preservation/domain behavior changes. These
   local controls cannot establish live GCP performance or staging reusability.

The next deployment must include the user's committed server changes
`15402c107c8ba1d7df36fc5087ffd4b092e68f30` (Workflow events date ranges) and
`579bcb28a3348eb834587d65ab58207fc1291362` (preserve unused saved-query fields).
Local develop contains both; freshly inspected GitHub develop and main still
point to `65cad6aa2`. The delivery source must descend from both commits and
include the reviewed admission repair. Run the existing final-source local gate,
push through develop CI, merge into main after its required checks pass, then
select a new successful main Build Images run containing both commits. Verify
the selected manifest's source ancestry before preparing the next packet and
retain that source/image binding through staging qualification and production.

The native source-compatibility validator rejects old application build
`48657444769` for the required source with `RIVET_APPLICATION_REBUILD_REQUIRED`.
New application images and their normal gates are required; a tooling-only
publication cannot add these server changes to old images. The old packet,
manifest, readers, snapshots and recovery receipts remain historical evidence
without modification or relabelling. Follow tooling publication/artifact checks
where required and bind a new private reader and packet to the final clean
source. The source-inclusion inspection itself performed no push or cloud action;
the latest user authorization above now governs the release execution.

Completion requires one subsequently authorized fresh read-only admission to
pass every check and worker-settlement requirement within 90 seconds. Do not
rerun unchanged cloud checks to debug this boundary, increase the timeout, open
admission, recreate/replay fixtures, replay recovery, or start qualification or
deployment as part of this repair. If the fixed reader still fails, stop and use
its bounded phase/cause evidence.

Implementation: the existing failure envelope and inspection scheduler now live
in `scripts/ci/qualification-read-failure.mjs` and
`scripts/ci/qualification-admission-inspection.mjs`; the new private v27 working
reader imports them. The Windows owner is unchanged. Children inherit a rounded
cutoff and capped allowance with work/reply/shutdown time inside the parent
budget. Both callers preserve structured failures; sibling cancellation retains
the first cause and reports uncertain settlement separately. Independent
original-identity, lock and application observations overlap within each
completion fence using the existing `readConcurrently` helper. All validations,
distinct freshness checks and later fence reads remain. No cross-attempt cache
or broad removal of identity/Helm reads was introduced.

The three initial regression controls failed before the repair and passed after
it. The corrected private reader suite passed 46 checks, including all three
admission routes, while the shared failure/scheduler suites passed 16 checks.
All nine canonical source-check commands passed with test concurrency capped at
four. The main suite recorded 1,941 passes, ten expected skips and no failures;
the remaining source commands also passed. The real PostgreSQL/MinIO lifecycle
passed in 153.815 seconds, preserving 752 recordings through acknowledged
recovery, interrupted completion, resumption and real next-owner preparation.
Its uniquely labelled containers and network were independently confirmed absent.

The broad gate first exposed a Windows missing-executable diagnostic mismatch.
The existing executable restriction is unchanged; it now reports standard
`ENOENT`, and all 54 applicable command/owner tests passed (two platform skips).
A subsequent default-parallel run encountered a local shallow Git-clone failure.
That fixture passed in isolation, and the complete source-check list passed with
bounded test parallelism. The exact transient Git cause remains unconfirmed;
no fixture bypass, retry loop or longer timeout was added. Preserve both failed
logs. Evidence: `artifacts/admission-v27-private-final.tap`,
`artifacts/admission-v27-command-final.tap`,
`artifacts/admission-v27-bounded-source-result.json`,
`artifacts/admission-v27-real-store-result.json`, and
`artifacts/admission-v27-real-store-cleanup.json`.

The original v26 reader, receipts and snapshots are unchanged. The v27 reader is
local-only and still needs a final clean-source binding before live use. No
commit, push, CI, live admission, recovery, qualification or deployment was
performed by this task.

### Previous checkpoint: recording metadata expiry and read diagnostics

The December 11 read-only admission failure was reproduced against saved and
fresh metadata: six `workflow_run_evidence` rows were absent while all 219
recordings and their 224 referenced objects retained their captured hashes.
The installed application expires old evidence metadata independently of the
recordings. The exact deleting process was not captured. The native assertion
already identified the failed table, but the private reader discarded its
structured diagnostic at process boundaries.

The bounded repair keeps the existing preservation comparison and permits only
absent metadata whose unique run/workflow identity has the same recording in
both inventories, no independent artifact references, zero pending persistence,
and unchanged recording objects. Present-but-changed evidence, ambiguous
identities, recording-less evidence and other history stay protected. Archived
snapshots, history seals, ownership and recording-retention receipts are unchanged.

The working private reader is `artifacts/release-qualification-installation-v25-working`;
the failed v24 reader and receipts remain unchanged. One sanitized failure
representation now crosses the existing process boundaries. Failure capture
is centralized, bounded by the owning deadline, and cannot replace the original
failure when diagnostic-file persistence fails. The shared packet checks,
90-second outer limit and Windows process settlement remain mandatory.

Review follow-up: a missing/null evidence table is not an observed empty table,
so it cannot qualify for the metadata-absence rule. Regression tests reproduce
both cases. Diagnostic annotation now preserves frozen provider errors instead
of replacing them with a TypeError, including during sibling settlement. The
metadata diagnostic sanitizer also retains the existing null representation
of an unknown exit code. These corrections add no retry or timeout layer.

Local validation passed: 269 preservation/provenance checks, 53 private reader
checks, and 16 process-owner/deadline checks with one expected platform skip.
TypeScript, formatting, test-style and repository policy checks passed. The
real PostgreSQL/MinIO lifecycle passed again in 126.338 seconds, preserving 752
recordings through interrupted completion, resumption and next-owner preparation.
Its containers/network were independently confirmed absent afterward.

The connected regression also exposed a second comparison of planned history.
That comparison now excludes only metadata absences already proved by the same
preservation check; it never changes the saved plan or acknowledged history.
The six-row original saved case passes offline with its snapshot hash unchanged.
Evidence is in `artifacts/recovery-metadata-focused-final.tap`,
`artifacts/recovery-metadata-real-store-final.log` and the working reader's
`RESULTS.md`. Review follow-up results are in
`artifacts/recovery-reassessment-focused.tap`,
`artifacts/recovery-reassessment-real-store.log` and the reader's
`reassessment-final.tap`. Committed-source validation and release gates remain pending.
No CI, fresh admission, qualification, cloud recovery or deployment ran.
See the saved
`artifacts/application-assertion-analysis-4pPv59/REASSESSMENT.md` for scope and
negative controls; this change does not waive later release gates.

### Previous checkpoint: simplify the proxy's Kubernetes collection boundary

**Implemented locally through the focused checks, December 11.** Delivery,
the committed-source gate and cloud acceptance remain pending.
This checkpoint supersedes the execution status of the older checkpoints below.
Keep their completed repairs and evidence; do not repeat their cloud campaigns.

Implementation: `lib/proxy-kubernetes-inventory.mjs` now owns the finite kind
mapping, CLI request and validated collection result. All seven collection reads
for six kinds in `proxy-continuity-kubernetes.mjs` use it. The bridge fixture now
returns real CLI-shaped `List` values with correct item API versions. Invalid
inventories fail before permission checks or writes; retiring Pods retain their
existing owner-specific rules.

Review follow-up: the native-client regression now covers all six kinds,
selectors, empty results, two-page collection and a failed second page. The
review also reproduced an adjacent route-admission gap: an empty inventory
passed the universal coverage check. Admission now requires the captured route
UID in the list before checking other routes, with missing/replacement controls.
The pre-fix control is `artifacts/proxy-inventory-route-before-fix.log`.
Envelope diagnostics include the expected and observed API version/kind.
The connected typed-list test also exposed a policy reread that depended on
optional item `kind`. The policy owner now supplies the known NetworkPolicy kind
without rewriting saved observations. The regression retains omitted metadata
through partial handoff, continuation and cleanup; pre-fix evidence is
`artifacts/proxy-inventory-typed-owner-before-fix.log`.

Adjacent cloud-boundary review: malformed or repeated Compute inventory pages
could appear pending or keep pagination running, and HTTP observations did not
inherit managed phase cancellation. Reproduced locally in
`artifacts/proxy-cloud-boundary-before-fix.log` and
`artifacts/proxy-observation-cancellation-before-fix.log`. The cloud reader now
validates page/optional-item shapes and string tokens, rejects token cycles,
and retains valid empty results. Cloud and public-proxy requests share the
existing phase signal without changing request limits or retry policy. Endpoint
health reads use `readConcurrently` so started siblings settle before failure.
No new API client, retry layer or cloud campaign was added. Regressions use the
existing local HTTP fixture and deterministic cancellation/settlement barriers.
The settlement fixture uses full provider group URLs and propagates an earlier
observer failure immediately rather than waiting for an unreachable barrier.

Focused evidence: the full bridge adapter reproduced the original failure
before the repair (`artifacts/proxy-inventory-before-fix.log`). After review,
all 63 proxy, bridge, continuity and concurrent-read tests passed in 3.53 seconds;
the expanded native kubectl regression passed in 7.07 seconds. No checks were
skipped in these runs. Test-style, repository structure, formatting and repository
policy checks also passed. Current logs: `artifacts/proxy-adjacent-audit-tests.log`,
`artifacts/proxy-adjacent-audit-native.log`, `artifacts/proxy-adjacent-audit-policy.log`.
The native regression is in the existing `provider-tool-contracts.test.mjs`
suite already selected by the native-provider profile; no extra cluster or
separate CI campaign was added. Steps 1–4 below are implemented; step 5 starts
with remaining final-source validation when delivery is requested. No commit,
push, CI, recovery or deployment was started by this implementation.

Release Rivet [48682153186](https://github.com/valerypopoff/rivet2.0/actions/runs/48682153186)
on `d42412d114a45a03e088d0a489b538e0b76a4748` passed preparation, then failed in
`rollout-handoff`: `Incomplete bridge network inventory`, actual `List`, expected
`ServiceList`. The hash-verified actor error identifies
`lib/proxy-continuity-kubernetes.mjs`'s `bridgeAccess` list reader. Settlement,
cleanup and verifyCleanup passed, but the run reports retained staging quarantined.
Admission closed; publication and production deployment were skipped. Neither
the failed qualification nor earlier successful preflight is reuse approval.

#### Root cause and bounded scope

The component consumes `kubectl get -o json` but assumes the raw Kubernetes API's
typed collection envelope. Its bridge test fabricates `ServiceList` and
`NetworkPolicyList` directly, bypassing the native client that produces `List`.
[Kubernetes documents this distinction](https://kubernetes.io/docs/reference/using-api/api-concepts/#collections).
The same component also reads Pod, ReplicaSet, Node and HTTPRoute collections
through unchecked `.items` access. That is an adjacent validation gap, not proof
that those inventories were incomplete in this run.

The simplification is **one small CLI collection reader for this component**.
The proxy/bridge code should receive validated resource arrays, not interpret
transport envelopes separately at each site. Do not add a general Kubernetes
client, pagination engine, new recovery framework, retries, timeouts or cluster.

1. **Reproduce at the actual boundary.** Preserve the failed actor log. Add a
   focused check using the pinned native kubectl and the existing local HTTP
   Kubernetes fixture, without a Kubernetes cluster. Cover Services and
   NetworkPolicies; add the latter's discovery entry to that fixture only if
   required. Prove the old bridge reader rejects the actual client output for
   the documented envelope reason, before changing it. A handwritten typed-list
   response alone does not reproduce this defect.
2. **Normalize once; validate rather than merely accept more strings.** Use a
   finite kind/resource mapping for the component's six collection kinds:
   Service, NetworkPolicy, Pod, ReplicaSet, Node and HTTPRoute. Accept either the
   expected typed collection or `apiVersion: v1, kind: List`. For a generic list,
   require each item's explicit expected kind/API version; only a validated
   typed envelope may supply omitted item type metadata. Require an array,
   complete pagination, resource names/UIDs, and the expected namespace for
   namespaced resources. Reject foreign/mixed resources, duplicates, nested
   collections and deletion-in-progress where the owning operation requires a
   live resource. Require the captured route UID in the route inventory before
   checking coverage. Preserve existing live/retiring-pod semantics at their owner;
   do not reject intentionally draining pods in the generic decoder. A valid
   empty list remains valid; each caller owns its required cardinality.
3. **Use the reader at all seven collection sites in this component.** Replace
   the bridge-local parser and the Pod/ReplicaSet/Node/HTTPRoute `.items` reads.
   Return the original resource objects; do not invent resource versions or
   rewrite their contents. Preserve namespace/UID fences, full route coverage,
   backend health, bridge permissions, dry-run checks and guarded writes. Leave
   collection pagination with kubectl; reject a surviving continuation token.
   Diagnostic messages identify the resource, expected/actual envelope and
   failed invariant without dumping specifications, credentials or item data.
4. **Make fixtures faithful and cover the connected path.** Change the existing
   bridge fixture to the native client's generic envelope by default. Pair its
   complete bridge orchestration test with the real-kubectl collection check.
   Add compact typed/generic controls for nonempty and empty results, incorrect
   kinds/API versions, missing item type in a generic list, pagination, mixed
   namespace and duplicate identities. Exercise the real client's selectors,
   empty list, pagination and failure on a later page. Assert rejection precedes permission
   changes or deployment writes. Keep failure/cancellation settlement checks;
   do not substitute a newly copied mock for the boundary being repaired.
5. **Validate and deliver the tooling repair.** Run focused checks first, then
   the relevant existing clean local profile with the native regression included.
   Check the final diff through the existing tooling/application compatibility
   validator. These paths are currently tooling-only; preserve that boundary.
   After local gates pass, deliver through develop and main, then build/scan and
   publish qualification tooling. Reuse application build `48657444769` only if
   the actual final committed trees pass compatibility. No application rebuild
   is required merely to repair a tool, but never override a failed comparison.
6. **Inspect the new failed operation before reuse.** With validated tooling,
   inspect `rivet-q-48682153186-1` read-only and preserve its original evidence.
   Establish its actual installation, writer, storage and retained-data state;
   do not assume the candidate was or was not installed. Follow the existing
   guarded recovery contract if required. Update the private successor binding
   only from this operation's verified closure. Then require fresh preflight,
   one new staging qualification, complete responses/recordings and verified
   idle before protected production preflight. Do not resume the failed run or
   reuse its failure as a qualified result.

Adjacent audit: `staging-recovery-report`, `staging-quarantine-catalog-readers`,
`assertCiKindOwner` and the Kind metrics reader consume direct HTTP API responses
(the metrics path uses `kubectl get --raw`). Their typed-list checks are not the
same confirmed defect. Do not broaden them merely to make all readers identical.
Any additional migration needs evidence of a reachable CLI caller, not a matching
`List` string. Keep this repair in the release path that actually failed.

Completion criteria: one collection decoder replaces seven local interpretations;
the original native-client discrepancy is reproduced and fixed locally;
malformed/incomplete inventories still block writes; no new cloud prerequisite
or runtime application code is added. Full rollout readiness still requires the
subsequent successful staging and production gates.

### Previous checkpoint: normal retention is part of the recovery contract

Command-runner follow-up: the existing managed runner now always owns its process
tree, independent of output settings. This removes the implicit
`maxOutputBytes`-to-ownership switch and the weaker unbounded/inherited-output
branch. Existing process-group and Windows-job adapters, deadlines, cancellation,
retained failure observers and resource identity checks remain in place. The
legacy explicit true flag stays compatible with pinned qualified callers;
disabling ownership fails before launch. Focused regressions and native local
validation passed; the final committed-source gate remains required before
delivery. This work does not authorize a deployment or recovery execution.

Local command-runner validation passed: 24 deterministic contract checks,
21 native Windows checks, 31 Alpine/Linux checks (one Windows-only case runs
on Windows), and the real PostgreSQL/MinIO lifecycle preserving752 recordings
and10001 monitoring rows. The portable consumer suite passed464 checks; its four
Linux-only provider journeys are required and passed separately in the complete
Linux native-provider gate (205passed, one existing optional Postman skip).
Two existing opt-in Docker controls remain skipped in the portable suite.
The original Windows run of those Linux journeys exceeded their unchanged
30-second preparation budget after native job ownership became unconditional.
They now run only in the required Linux gate, whose entry point rejects other
hosts before any test can be credited. Native Windows job/cleanup coverage stays
mandatory. No command, actor or test deadline was increased. API TypeScript,
repository policy and formatting checks passed. Final commit-based validation,
delivery and fresh staging admission remain separate pending steps.
Logs: artifacts/command-ownership-focused.log,
artifacts/command-ownership-native-windows-final.log,
artifacts/command-ownership-native-linux-final.log,
artifacts/command-ownership-consumers-final.log,
artifacts/command-ownership-native-gate-linux.log and
artifacts/command-ownership-real-store.log.

The command-runner reassessment reproduced four additional false retention
decisions: output-observer failure, native child error, signal exit and an
expired nonzero result. Retention now requires an ordinary, timely nonzero exit
without a command/observer error. The regression controls all failed before
the correction. A real descendant that ignores termination now verifies the
output-observer failure path, and the unsupported-host check executes the real
native-provider CLI instead of inferring admission from its command list.
No extra runner, timeout or cleanup exception was added. Review validation
passed: 28 deterministic checks; 22 Windows checks (21 native checks plus the
new descendant/observer regression); 36 Alpine/Linux checks with one Windows-only
skip; 37 source-harness checks with one existing optional Docker skip; and the
complete Linux native-provider gate, 205 passed with one existing optional
Postman skip. Repository policy, test-style and formatting checks passed.
Both owned Linux containers were independently confirmed absent. The earlier
real PostgreSQL/MinIO result above was not rerun for this failure-path correction.
Logs: artifacts/command-review-negative-controls.log (four expected failures
before the repair), artifacts/command-review-focused.log,
artifacts/command-review-native-windows.log,
artifacts/command-review-observer-windows.log,
artifacts/command-review-native-linux.log,
artifacts/command-review-source-contracts.log,
artifacts/command-review-native-provider-linux.log and
artifacts/command-review-policy.log. Commit-based validation and delivery
remain pending; no commit, push, CI run, recovery or deployment was started.

On December11 the user explicitly revised the earlier blanket preservation
expectation: normal recording retention must not be treated as a rollout failure.
The original failed qualification remains failed; this is a recovery-contract
correction, not a claim that the release passed. It supersedes the historical
all-originals restoration prerequisite and quarantine-long preservation promise
below. Current work, in order:

1. **Implemented locally.** Reconcile archived recordings with the reviewed recovery inventory only when
   exact completed retention receipts explain the deletions. Keep ownership,
   origin, pending-persistence and unexplained-loss checks. Include the deletion
   trigger's evidence-row transition and shared snapshot objects. New captures
   compare the fields retention must leave untouched; old captures explicitly
   report that finer comparison as unavailable in `legacyEvidenceUpdates`.
   Reassessment requires a new deletion-queue completion since the archive,
   removal of the primary recording object, a consistent deleted evidence row,
   and settled auxiliary objects. A shared snapshot must still be used or have
   its own completed retirement. No cross-machine timestamp comparison or new
   timeout is used to establish this ordering. Indexed lookups replace repeated
   full-table scans; the same strict reviewed snapshot still governs execution.
2. **Validated locally.** Validate deterministic positive/negative controls and the real PostgreSQL/MinIO
   retention task. Exercise recovery/resumption/next-owner handoff after reviewed
   expiration. Preserve the original archives and all data still present at review.
   Keep the in-flight response and complete-recording checks for a new qualification.
3. Complete the required clean final-source local validation and develop/main
   delivery for this repair and the pending exec/metadata-reader repairs. No
   deployment or recovery execution is authorized by this plan update.
4. Run fresh read-only recovery admission with the delivered tooling, review the
   exact plan and retention summary, then obtain a bounded recovery approval.
   Only verified reusable staging can precede a new staging qualification and
   protected production preflight.

There is no new retention bypass during execution: every reviewed recording,
history row and referenced object must survive cleanup and verification. The
existing approval field `preserveAllRecordings:true` refers to that inventory.
No recording is recreated, replayed or deleted by recovery. Focused local results
are not release qualification.

Prior local evidence: the integrated eleven-file suite passed527 tests with one
existing optional Postman skip and zero failures; API TypeScript, formatting,
repository policy and test-style checks passed. The real PostgreSQL/MinIO test
verified the actual retention task and deletion trigger, then preserved752 live
recordings through recovery and next-owner preparation, together with10001
monitoring rows. Independent labelled Docker queries found zero remaining
fixture containers or networks. Logs: artifacts/retention-expectations-integrated.log,
artifacts/retention-expectations-real-store.log and
artifacts/retention-expectations-types.log. Steps3–4 remain pending; no commit,
push, new CI run, cloud recovery or deployment was performed for this adjustment.

The adjacent-case review reproduced five false acceptances (unchanged available
evidence, a returned recording object, partial auxiliary cleanup, a receipt for
only an auxiliary object and an already-completed historical receipt) plus a
clock-skew false rejection. The focused repair and regressions address those
boundaries, including shared-snapshot retirement. No cloud operation is part
of this review.

One further control reproduced a handoff gap: a reference found only in the
mutable project catalog could admit an auxiliary file that became unreferenced
when recovery removed that catalog entry. Only retained-history consumers now
establish that a shared file survives cleanup. The new control rejects that
case while keeping both legitimately shared and fully retired snapshots valid.

Read-only checks of the saved original evidence confirmed three recognizable
primary recording objects, zero matching completed receipts in the archive and
three matching completed retention receipts in the later inventory. This checks
compatibility with the demonstrated incident, not fresh cloud admission. Missing
or ambiguous previous receipt states cannot confer retention authority.

The final integrated suite passed537 tests with one existing optional Postman
skip; all112 recovery tests passed. The real PostgreSQL/MinIO retention and
recovery lifecycle passed and preserved752 current recordings and10001 monitoring
rows. API TypeScript, repository policy, test style and formatting passed.
The real-store mutation control initially stopped on an obsolete exact error
message assertion: the new atomic check correctly refused the recording before
the separate evidence comparison. Its assertion now verifies rejection with the
unchanged passing control, and the phase diagnostic identifies retention rather
than storage setup. Independent Docker queries found zero labelled containers
or networks afterward. Evidence: artifacts/retention-adjacent-final-integrated.log,
artifacts/retention-adjacent-final-real-store.log,
artifacts/retention-adjacent-types.log and artifacts/retention-adjacent-policy.log.
Changes remain local; final-source pre-push validation and delivery remain pending.

### Historical checkpoint: recording recovery search complete for inspected sources

Read-only investigation on December11 local time (receipts December10 UTC)
confirmed that the three unmatched original recording IDs are absent, not merely
changed. Each has one absent recording object and a matching completed
workflow-recording-retention deletion receipt. The acknowledged baseline hash,
original registry/namespace and current backend process identities were verified;
the failed operation and its registry remain unchanged. These are fixture
recordings from projects created by the current operation. Earlier bootstrap and
previous-owner archives predate those project creations and cannot establish
copies of these originals.

Inspected sources contain no verified restoration copy:

- Both exact backing disk IDs have zero standard snapshots, zero instant
  snapshots and no scheduled snapshot policies.
- The staging namespace has no backup CronJobs or VolumeSnapshots. The successful
  all-location Backup for GKE listing has zero plans and no unreachable locations.
  It supersedes an earlier unsupported/denied global-location probe.
- MinIO bucket versioning is not enabled. Exact-key version listings have zero
  versions/delete markers for all three originals. No live object matches their
  recorded ETag/size or references their recording IDs.
- PostgreSQL reports archive_mode=off, no archive command and zero archived WAL
  files. This describes the inspected configuration, not all possible historical
  or external copies.
- The original actor export was verified against its immutable generation/hash:
  53 files, zero omissions. All26 remaining nonempty coordinator evidence files
  were also generation/hash verified. Direct and JSON/base64 exact-copy searches
  found no original object bytes or complete original database rows. Metadata,
  execution summaries and replay project snapshots are not the lost recordings.

Private evidence is indexed by
artifacts/recording-originals-investigation/cloud-inventory-pointer.json; the
non-secret conclusion is artifacts/recording-originals-result.json. No workflow
was recreated/replayed, no recording data was restored/deleted and no cloud
configuration, lock, deployment or source branch was changed. The earlier backup
question is no longer a prerequisite for these evidenced retention deletions.
Do not claim that no external copy can exist.

There was no verified all-originals restoration plan under the earlier contract.
The revised contract above now governs admission. If an external source is supplied,
first verify its custody, installation/store identity, capture time and exact
original database-row hashes and object bytes; prepare/test a narrow restoration
in an owned isolated environment before requesting a concrete execution window.
Do not synthesize rows, replay workflows, drop missing IDs, rewrite old archives
or relabel the failed qualification as passed. The existing local CI repairs remain
uncommitted; their required final-SHA validation and develop/main delivery have
not started at the time of this investigation.

### Previous checkpoint: main passed; reviewing the failed read-only exec boundary

Delivered source a11250b8b passed final clean local validation and both affected
browser shards (213 cases, zero skips/retries). Develop Build48616722763 and
Verify48616722838 passed. Main Build48621158187 and BuildImages48621158002 passed;
publication, component integration, 203 packaged lifecycle tests and immutable
promoted-manifest artifacts were independently checked. The Intel Mac desktop
Rust setup failure is separate and non-blocking for this server rollout.

Fresh read-only inspection of the original rivet-q-48473691681-1 stopped after
34933 ms with a generic exec failure. No recovery or deployment ran. The receipt
is artifacts/main-a11250b8b-48621158002/delivery-result.json. That failure did not
re-establish recording preservation or reusable staging; earlier missing-original
evidence remains unresolved and must never be waived by this repair.

Local reassessment found a real transport coupling: successful exit plus stderr
was rejected unless the caller installed a diagnostic sink. Confirmed failures
also discarded exit codes and serialized reader diagnostics, and accepted-work
cleanup recognized failures by error text. The bounded repair makes explicit
status authoritative, uses typed exit failures, retains sanitized reader reports
through the transport, and rejects status received after the absolute deadline.
Only a confirmed exit 1 on the same unready owner can repeat an accepted-work
read. Unknown outcomes and mutations retain the existing no-replay guarantees.

Validate actual WebSocket warnings/nonzero status, late status, diagnostic bounds
and the connected metadata-reader failure; then run adjacent cleanup, provenance,
maintenance and source-policy regressions. Do not infer the live failure's exact
cause from the local reproductions. No CI, recovery or deployment is authorized
by this review checkpoint. A later admission attempt must use fresh evidence and
retain all original preservation and ownership gates.

Initial local review validation passed 499 tests with zero failures and one existing
optional Postman-simulation skip. The real WebSocket cases and frozen-error
regressions ran. API TypeScript validation passed. The real PostgreSQL/MinIO
journey also passed, preserving 752 recordings through interrupted completion and
next-owner preparation; its adapter now forwards stderr and verifies forwarding
with a warning control. Later host-only failure-diagnostic bookkeeping was
verified by the final combined regression suite without repeating unchanged
database collection. Logs: artifacts/exec-review-final.log,
artifacts/exec-review-types.log and artifacts/exec-review-managed-final.log.
That initial validation made no live cloud observation.

Subsequent diagnostic-only read-only inspection identified the actual live stop:
the backend collector read 10001 resource_monitoring_minutes rows and failed its
10000-row bound (table-rows, eval line 76). This was a confirmed reader failure,
not a Kubernetes timeout or proof of recording loss. The existing validator and
settlement comparison already classify this table and four other exact names as
non-authoritative observations, but collection fetched and hashed them first.
That misplaced projection let ordinary retained telemetry growth block recovery.
Evidence: artifacts/exec-review-cloud-diagnostic.json, labelled dirty-source and
diagnostic-only. No recovery, deployment or cloud write occurred.

The bounded root repair uses that one immutable classification before row reads.
Observation schemas remain checked for unexpected artifact-reference columns;
protected and unknown tables retain all row/byte/deadline limits. No data is
deleted, no history is truncated and no archived baseline is rewritten. The real
PostgreSQL/MinIO regression now seeds10001 monitoring rows and passed with those
physical rows and all752 recordings preserved. Historical observation rows also
retain their original archive bytes. The final regression suite passed507 tests,
zero failures and one existing optional Postman-simulation skip; API TypeScript,
formatting and repository/test-style policy passed. Logs:
artifacts/exec-review-projection-verified.log,
artifacts/exec-review-observation-volume.log,
artifacts/exec-review-projection-types.log and
artifacts/exec-review-projection-policy.log.

The one subsequent read-only verification passed the repaired collector and
stopped after32192ms at the existing preservation gate: three of12 original
workflow_recordings row hashes are unmatched in the current109-row inventory.
Its safe diagnostics identify the exact category and bounded original hashes.
Evidence: artifacts/exec-review-cloud-verification.json. This diagnostic uses
uncommitted source and cannot authorize recovery. Staging remains quarantined;
no recovery, replay, recording deletion or deployment occurred. Finish this review
here. The next investigation is exact-original evidence/backups for that known
preservation obligation, not another qualification, a larger bound or a waiver.

The review changes remain uncommitted and unpublished. The earlier green a11250b8b
run does not qualify them. Before delivery, commit and run the required final-SHA
pre-push profile. The shared exec transport is also embedded in the application
autoscaler, so delivery requires a new successful main image build, not just a
tooling-only publication. Then refresh read-only staging admission and stop on
any unresolved command, ownership, preservation or reusability gate.

### Previous checkpoint: repairing timing evidence before final-source retry

Commit 6647c79b1 failed clean source validation after 137652 ms because the
independent measured-budget fixture did not include the two newly selected
browser files. The earlier focused selection covered ci-performance declarations
and estimated budgets, but omitted editor-test-shards.test.mjs and its exact
measured-inventory check. This was a coverage omission in the repair. The original
failure remains in artifacts/save-menu-final-6647c79b1-failure.json; cleanup was
independently confirmed. No push or cloud operation followed it.

The repair uses the existing per-row local measurement format in
editor-ci-timings-2026-12-07.json. Both added rows come from the complete passing
36-case report: 23 jev-nodes cases / 96.256 seconds and 13 credential/pricing
cases / 42.548 seconds. Rows identify local platform, build source, exact test
source/tree/hash, report hash and zero failures/skips/retries. Historical hosted
rows and top-level hosted provenance are unchanged. Local observations do not
claim hosted performance. Keep the existing 180s/90s scheduling hints and all
measured/estimated headroom, exact-inventory and no-skip safeguards.

The first complete paired run had 20 passes and one failure in the unchanged
Windows migration-history fixture's temporary Git clone. Its underlying cause
remains unestablished. A trace-enabled isolated case and four untraced controls
passed. The complete paired suite then passed all 21 tests both with trace and
under normal untraced execution, with zero skips. No Git workaround, retry policy,
global configuration change or fixture weakening was added. Retain the initial
failure rather than claiming a proven permanent Git repair. Logs and traces:
artifacts/migration-git-fixture-before.log,
artifacts/migration-git-fixture-controls.json,
artifacts/timing-evidence-repair-paired-trace.log,
artifacts/migration-git-fixture-paired.trace and
artifacts/timing-evidence-repair-paired-final.log. Repository policy and exact
historical-evidence preservation checks also passed.

The timing repair is ready for final-source commit and clean validation retry
against the delivered source, covering affected 4/7 and 1/7 browser shards. Stop
on the next required gate failure, including a repeated Git-fixture failure.
Staging's missing original recordings remain unresolved; no recovery or
production deployment may bypass that separate preservation gate.

### Current checkpoint: save/menu and browser inventory passed focused review

Combined source e8a373e27 passed the full clean profile and npm/Rust audits:
2,277 Core tests and 101 browser cases in shard 2/7 passed, and the real-store
journey preserved 752 recordings through recovery/resumption and next preparation.
The separate changed-file browser pass then had 35 passes and one failure. The
Joey model save/reload case waited 15 seconds for Save current project without
opening the project context menu that owns that button. Saved screenshot and
accessibility evidence confirm the menu was closed. This demonstrates a test
interaction error; the save/reload assertions did not execute. The original
failure remains in artifacts/combined-e8a373e27-failure.json and its Playwright
trace/video/screenshot. No fix, retry or push followed that failed gate.

The approved implementation now reuses openProjectContextMenu with the named
project and clicks Save within the returned menu. The saved-payload, exactly-one
save and reload/model assertions remain. Adjacent direct Save actions already
open that menu and require no rewrite. No fallback locator, sleep, timeout
increase, direct save API shortcut or second save helper was added.

Both Decision AI browser files now join the existing shared CI inventory. The
fixed inventory-count assertion is removed; required-file membership, unique and
complete shard coverage, balancing and existing headroom checks remain. The
existing scheduler and test runners remain the only execution path. Conservative
work hints include margin around measured local passing work; hosted timing has
not yet been measured.

Review replaced the button-disappearance postcondition with the editor's cleared
dirty marker, so closing a menu cannot masquerade as save completion. The test
also asserts one save after reload. No new product or save helper was needed.
Focused shard-policy tests passed both coverage/balance and budget checks. Both
complete browser files passed 36 cases with zero failures/skips/retries in
149026 ms; the original Joey save/reload case passed in 8.6s. Test-case totals
were 96.3s for jev-nodes and 42.5s for llm-credential-names; retain the 180s/90s
work hints rather than overfit them. Current assignments are 4/7 and 1/7,
respectively; their work hints are 1015s and 1020s under the existing budgets.

The UI review used the unchanged e8a373e27 application build plus the exact
repaired test bytes, ran the repo headless observer, then restored the owned
build checkout and closed its preview. This is a worktree review, not final
committed-source validation. Shard log: artifacts/save-inventory-review-shards.log.
UI report/log/trace: the retained validate-commit-cMYoFF checkout under
artifacts/save-inventory-review-ui. The earlier failed artifacts remain intact.
Changes remain uncommitted. Next commit the reviewed diff and validate the final
source with applicable Core/UI coverage before any push. Cover both affected
shards; an arbitrary single shard does not cover every browser file. Develop/main
CI and staging preservation gates remain required. Missing original staging
recordings remain unresolved; this repair authorizes no cloud operation.

### Current integration checkpoint: combined SubQ and CI source awaits validation

The standalone CI repair 860b518db passed its complete clean profile and audits
against fc4eed7d2 in 525983 ms, with 752 recordings preserved, recovery resumption,
next preparation and cleanup verified. Before pushing, local develop was found
at unpublished application commit 6204f7d6d, outside that validated history.
Delivery stopped and preserved that commit. The user authorized combining it.

The isolated integration checkout now merges 6204f7d6d with 860b518db without
conflicts. Local develop and remote branches have not advanced. Validate the final
combined merge commit against fc4eed7d2: the diff now requires the full Core suite
and an explicit browser shard. Use shard 2/7 for editor ownership, then verify
the changed jev-nodes and llm-credential-names browser files against the same
built source because those files are not in the ordinary CI shard inventory.
Only after all local gates pass may develop advance; main follows required green
develop CI. The earlier standalone passing receipt does not validate this merge.
Stop at the first failure. Missing original staging recordings remain unresolved;
no recovery, qualification or production deployment has started.

### Current checkpoint: provider progress simplification passed focused review

Final-source commit 4f8ccaf17 failed its clean profile after 142504 ms in the
source suite. Four existing retained bootstrap/reuse regressions reached the new
preservation-settings step through the real progress reporter and rejected its
missing description. preservation-settings-verification also lacked a catalog
entry. Focused phase tests bypassed that reporter, so their passing results did
not establish this connection. The failure is preserved in
artifacts/recovery-final-4f8ccaf17-failure.json and the retained validation
checkout's profile/job.log. The owned container was independently absent after
cleanup. No push, CI, recovery or deployment followed the failure.

The bounded simplification removes mandatory description registration from action
execution. One local normalization function maps undescribed labels to the fixed
working status at storage, display and first-failure boundaries. Existing friendly
descriptions remain optional. This adds no registry, workflow engine, generated
catalog, retry, approval or timeout. Exact worker ownership, durable writes,
sequence, original deadlines and operation-error propagation remain strict.

Six new reporter regressions cover undescribed/private/legacy labels, sequence
progress, exactly-once execution, original failure preservation, wrong worker,
wrong phase, closed worker and failed durable writes. The four connected retained
fixtures now run actual settings preparation over the shared local settings
transport instead of an incomplete gate. The same transport fixture is reused by
the continuity suite. Review found no additional production defect in label
normalization. It tightened the shared settings fixture to reject foreign origins,
unknown routes/processes and unrelated native commands; previously those mocks
could accept an incorrect call. Connected upgrade and autoscaling regressions now
exercise read-only settings verification through the real progress reporter too.

The final focused coordinator/retained-application/continuity run passed 173 tests
with zero failures or skips, including the original four failing branches. Test
style and repository structure passed. Logs:
artifacts/progress-simplification-review-focused.log,
artifacts/progress-simplification-review-test-style.log and
artifacts/progress-simplification-review-structure.log. The production change
remains one label normalizer and a fixed generic description; this review added
no second execution mechanism. These changes remain uncommitted. The next gates
are final-source commit and the required clean pre-push profile before any push
or CI. Focused success does not supersede the earlier failed full profile. No
recovery or deployment was started. Original missing staging recordings remain
unresolved and prevent preservation recovery.

### December 10 recovery snapshot phase mismatch: diagnosis and bounded repair

**Current release checkpoint: tooling publication passed; recovery admission is
blocked.** Source fc4eed7d2 passed develop Build 48556125089 / Verify
48556125069, main Build 48560004983 and tooling publication 48562780299. The
published source/application linkage was verified against application build 48496332096. These results supersede the pending dbus/metadata delivery statuses
below; they do not qualify staging or authorize recovery or production.

Read-only diagnosis of original operation rivet-q-48473691681-1 found:

- The hash-verified baseline was captured at 04:50:53.798 UTC with one project.
  The terminal registry has four acknowledged project creations. Provider upgrade
  setup legitimately adds the HA background, request-continuity and browser
  projects after that preparation baseline. assertRecoveryProvenance validates
  the historical baseline against the later terminal record and rejects it
  before validating the live snapshot. A local replay using unchanged archived
  bytes and the original registry reproduces Project inventory is incomplete.
- The actual live metadata has all four projects, 109 workflow recordings,
  114 run-evidence rows and zero pending persistence. The original registry UID
  and hash were unchanged before/after observation. Counts are diagnostic and
  do not replace row/object preservation or settlement checks.
- Validating the live snapshot then exposes Changed app_settings configuration.
  Exact row hashes identify runtime limit revision 2, updated at
  04:51:09.769809 UTC; the other 12 settings are unchanged. The real continuity
  setup PATCHes proxyReadTimeoutSeconds to 3600 after the baseline. This matches
  the observed timing and affected key, but there is no configuration-write
  acknowledgement in fixtureCreations. The timestamp/key alone cannot establish
  the writer or prove that no other runtime-limit field changed.
- The real-store recovery test creates its extra project before capturing its
  baseline. It does not exercise the actual one-project baseline -> later setup
  writes -> failed pre-install upgrade -> preservation inspection transition.
  The metadata-reader repair is working; this is a distinct downstream contract.

Review checkpoint: focused local validation passed after the gaps below were
fixed. The final combined snapshot/recovery/settings/native suite passed 252
tests, with no failures/skips; API TypeScript checking passed. Repository policy,
test style and structure checks passed. The actual PostgreSQL/MinIO journey passed
with five owners, 752 preserved recordings, interrupted completion resumption and
next preparation. The existing CI report validator accepted its result. Independent
checks confirmed absence of the captured test network and all three containers.

This is worktree validation, not the final committed-source pre-push profile or
CI. No commit, push, hosted CI, recovery or cloud mutation occurred. The three
missing recordings in the original staging evidence remain unresolved and block
recovery; the refactor neither recreates nor waives them.

Review corrections:

- General configuration comparison permits the same installation's successive
  owners; the recovery-specific check binds its fixed reference to one operation.
  This preserves legitimate retained reuse while rejecting a foreign recovery
  reference. Archive validation now reuses the checkpoint validator, including
  the original registry UID, rather than duplicating incomplete checks.
- Read both settings prerequisites before either PATCH, apply one shared deadline
  to the whole action and reuse the managed poller for child-command deadlines.
  Retention observation rejects a new/restarted owner during its read. Equivalent
  zero-cap formatting is accepted without accepting a positive cap.
- Remove the duplicate configuration-approval hash. The existing planHash already
  covers the proposal and reviewed snapshot. Inspection exposes the proposal;
  a changed proposal invalidates the old approval through the existing contract.
- Use one manual maintenance worker in the real-store fixture instead of three
  workers competing with an unexpired lease. Assert each pass really ran; no
  sleep or timeout extension substitutes for ownership. A long unreferenced
  timer avoids background passes racing the explicit observations.
- Replace a class-object spread that dropped namespace() with a small typed reader
  adapter. The new settings fixture also supplies the actual installed-values
  contract instead of depending on an incomplete mock.

Evidence: artifacts/recovery-simplification-focused-final.log,
artifacts/recovery-simplification-types-reviewed.log,
artifacts/recovery-simplification-store-final.log and
artifacts/recovery-simplification-cleanup.json. Earlier failed local runs remain
in their original logs for diagnosis; none is credited as a passing gate.

#### Adjacent process-observation audit

Two related gaps were reproduced without cloud access: a proxy read could return
before its still-running sibling settled, and settings could be accepted from a
replaced/restarted proxy process. Three deterministic regressions failed before
the repair. Retention and proxy checks now share one small running-process
inventory comparison, replacing the separate retention-only identity bookkeeping.
Proxy reads remain parallel, join all started reads before returning, and retain
the first read error. Changed Pod UIDs, container IDs or owner membership stop the
observation; inventory ordering alone does not. No retries, new approval fields,
timeout increases or parallel recovery mechanisms were added.

Six new regressions cover sibling settlement/first-error preservation, replacement,
additional/departing owners, restart and order/unconfirmed-process behavior. An
older browser fixture now reuses the existing realistic proxy-pod fixture.
Adjacent maintenance tests already assert task effects or lease transfer; the
recovery adapters explicitly supply the prototype methods their consumers need.
No speculative rewrite was applied to those paths.

Validation passed: 98 continuity/runtime-upgrade checks and 11 packaged/native
checks, with zero skips, plus repository policy, test style, structure and diff
checks. The first combined invocation passed 105/109; four native cases rejected
the PC default kubectl 1.35.3 because the command used incorrect override names.
The corrected native suite independently passed all 11 cases with kubectl 1.36.6
and Helm 3.22.1. Preserve that failed invocation as diagnostic evidence, not a
passing gate. Logs: artifacts/recovery-adjacent-proxy-before.log,
artifacts/recovery-adjacent-focused.log and
artifacts/recovery-adjacent-native-pinned.log; policy/style/structure logs use the
same recovery-adjacent prefix. Earlier real-store/TypeScript results above cover
the unchanged database code; they were not rerun for this JavaScript-only review.
Final committed-source pre-push validation and CI remain pending. No commit,
push, cloud mutation, recovery or deployment occurred. The three missing original
staging recordings remain a separate unresolved preservation blocker.

Implemented source changes:

- Archive authentication is separate from live ownership and exact configuration
  equality; the planner reuses one live proof per observation.
- The hashed reviewed snapshot remains the configuration reference through
  execution/resumption and independent verification, including missing rows/tables.
- One known runtime-limit row change can be proposed visibly for review. The
  existing approval's planHash binds it; no duplicate confirmation hash is needed.
  It never waives recordings.
- Preparation establishes retention before fixture execution, verifies byte caps
  in pinned backend/execution processes, then sets/observes the proxy timeout
  before baseline capture. Later phases only verify. No transferred readiness
  boolean or post-baseline settings PATCH remains.
- The real PostgreSQL/MinIO regression defines a baseline before later projects,
  the failed-attempt recording and a legacy runtime change. It includes actual
  low-cap retention loss/preservation controls, fixed-reference verification and
  interrupted completion. The reviewed connected journey passed locally.
- Preservation diagnostics retain the failure with safe table/count/hash details.

Remaining order: complete the required final committed-source local profile
before delivery, then develop/main gates and validated tooling publication.
Resolve the original missing-data contract before proposing recovery execution.
The ordered design below remains the implementation/delivery checklist; local
success is not release or recovery authority.

Reassessed simplification:

The same validator currently mixes historical archive validation, live ownership
and configuration comparison. Separate those responsibilities using small pure
checks and the existing reader/plan/journal. No historical-record reconstruction,
per-phase ownership framework, additional journal or generic recovery engine is
needed for this repair. Existing eligibility boundaries remain unchanged.

The original operation used tooling c5b9bc9f6e20a0ae0d586f10d11b118869b2fbfa.
Review of that committed producer confirms that capture validates the baseline
against its then-current record before writing/acknowledging it. The saved
baseline acknowledgement is bound to the original recovery checkpoint. A hash
alone does not prove a valid capture: preserve acknowledgement, identity, origin,
store and bounded format checks. Missing or unsupported capture authority stops
admission; do not infer authority from a file merely being present.

Additional controlled local probes of the unchanged functions confirmed:

- A changed app_settings row is rejected against the old reference, but deleting
  the row or removing the table is accepted by that one-sided comparison.
- The comparisons used by independent verify accept a changed setting when the
  fresh snapshot is supplied as its own configuration reference. This is a
  reproduced validator gap, not evidence of an actual staging deletion or drift.

- Independently replaying assertPreserved against those unchanged saved
  inventories finds three baseline workflow_recordings identities absent from
  the later snapshot. Their three run-evidence identities remain but have changed
  hashes. Each missing recording object has an exact-key, completed
  workflow-recording-retention outbox receipt; shared replay-project objects
  remain. This is stronger than a row-hash-only mismatch and is not explained by
  the project-count error. The default application policy keeps 100 runs per
  endpoint, but the specific configured limit that triggered these deletions has
  not been established. This review used saved metadata, not fresh cloud reads
  or recording contents. The earlier 109-recording total did not prove that
  every one of the 12 baseline recordings survived.

**Historical existing-state stop:** simplifying validators cannot restore deleted
recordings. The December11 decision at the top of this plan permits evidenced
normal retention before review. Unexplained loss still requires reconciliation;
the old archives remain immutable and the original qualification remains failed.

Implement the bounded repair in this order:

1. Add deterministic regressions for all three independent blockers using sanitized
   fixtures derived from the saved evidence. Inspect the original retained-data
   loss separately; match the original saved case to completed retention receipts
   under the current contract. Use the real reader/planner in one connected PostgreSQL/MinIO
   lifecycle: one-project baseline -> later owned
   projects -> pre-install failure -> inspection -> preservation -> next owner.
   Keep the original post-baseline setting change as an independent rejection
   unless the exact legacy configuration reconciliation is reviewed. Do not make
   every positive fixture capture its baseline after all setup is complete.
2. Separate evidence roles. Authenticate and structurally validate the immutable
   archives against their original acknowledgements; retain validation at capture.
   Do not reapply terminal project completeness to historical snapshots. Apply
   the shared ownership rules to the live snapshot and terminal receipts, returning
   one ownership proof per observation for the planner/history projection to use.
   Reconcile historical recordings through the current retention contract, then
   preserve all protected data in the fresh reviewed recovery snapshot.
   An archive remains historical evidence, never an idle or writer-stop receipt.
3. Split qualification configuration from verification. Admit a recording
   retention policy compatible with preserving the protected history before any
   fixture executions. Use the existing isolated-staging controls and verify
   effective age, per-endpoint count and total-byte limits; do not disable all
   maintenance or change production policy. Keep capacity/spend admission bounded
   independently. Before provenance capture, configure the existing continuity
   timeout only when required and observe it in the installed proxies. After
   capture, upgrade/autoscaling/overlap paths must use read-only verification and stop if it differs; they must not repair it.
   Protect in-flight qualification and the reviewed recovery window; do not
   promise indefinite retention throughout quarantine. Zero pending writes does
   not prevent later retention.
   Cover separate processes, already-correct settings, conflicts and lost PATCH
   responses. The in-memory proxySettingsPrepared flag/manual assignment cannot
   confer cross-phase authority. Reuse the current HTTP/ETag and proxy observer,
   maintain original deadlines/cancellation and protected-window ordering, and do
   not change application endpoints. A failed preparation is never replayed.
4. Make configuration references explicit and fixed. Ownership may use the old
   acknowledged archive for known objects; recovery configuration must use its
   independently admitted reference, bound to the existing plan/snapshot hash.
   Compare complete configuration table inventories and canonical row hashes in
   both directions, including additions, edits, deletions, duplicate rows and a
   disappeared table. Distinguish a missing table from a present empty table.
   Use this same reference in inspect, execute, resume and independent verify;
   never refresh it from the latest data just to make comparison pass. Preserve
   strict original-baseline checks for destructive reset and public callers; the
   recovery change is not a global relaxation of configuration validation.
5. Reconcile the existing operation separately, without rewriting its archives:
   bind the one changed runtime-limit key and exact old/new row hashes to the
   original operation, namespace, stores and fresh snapshot; inspect only the
   non-secret runtime policy needed for review. Current key/time does not prove
   writer identity or the unchanged values of other runtime fields. If the write
   cannot be proved, explicit review of that exact current policy is required
   before adopting its hash as a recovery reference. Unknown changes stop review.
   Reuse the existing plan approval and snapshot binding, not a second journal or
   general allow-changed-settings switch. Preserve that configuration through
   cleanup and verification; the original data-origin proof remains mandatory.
6. Wire the small checks through the existing inspect/execute/resume/verify paths.
   Remove duplicate validation only for the same unchanged observation; retain
   fresh observations at action boundaries and after interruption. Exercise
   missing later projects, foreign data, altered/missing archive acknowledgements,
   wrong identities, configuration additions/edits/deletions/missing tables,
   changed reviewed snapshots and post-review drift. Run the real retention task
   under a deliberately low test cap, proving the unsafe profile loses protected
   data and the admitted preservation profile retains it as later traffic grows.
   Completed retention receipts explain historical expiration; they cannot
   excuse post-review loss or failures of current-run recording delivery.
   Include a negative against the independent verifier so it cannot accept itself as its reference.
   Cover both partial-preparation and acknowledged-preparation paths, native and
   imported origins, and interrupted cleanup. Do not merge their different
   authorities or broaden recovery to Helm writes/uncertain fixture writes.
7. Run focused regressions and the connected real-store journey, then the required
   final-source local profile before develop/main delivery and tooling publication.
   Keep original recording/object preservation, explicit zero pending persistence,
   accepted-work settlement, actor-exit evidence, lock and no-replay safeguards.
   Metadata comparisons are not proof that all writers stopped. Only then create
   a fresh read-only plan; execution needs its exact approval. Verify reusable
   idle, staging qualification and protected production preflight in order.

Completion means the actual phase sequence passes locally, missing/foreign data
and configuration drift still block every recovery entry point, preservation
is not defeated by ordinary retention, no configuration writes occur after the
baseline, and historical snapshots are never checked as
if they described the terminal inventory. Deliver no new cloud attempt merely
to debug this contract. No faster-runtime claim is established by this review.

No product-code repair, recovery, fixture recreation, workflow execution or
cloud mutation occurred during diagnosis. Private evidence: the restricted
recovery-admission-fc4eed7d2 directory under artifacts/release-20261210,
inventory-diagnosis/{baseline,current,original-record,settings-hashes}.private.json.
The local diagnostic scripts are under artifacts/recovery-publish-fc4eed7d2.

### December 10 qualification actor dbus-libs security repair

Publication 48543496279 on a8bdec3aa stopped at the actor image security scan:
CVE-2026-143951 in dbus-libs 1.16.2-r2; fixed package 1.16.6-r0. Other
source/repository/adapter gates passed; final tooling validation was skipped.
No staging admission, recovery or deployment followed.

Chromium directly links libdbus. Keep Chromium and its existing install command
unchanged. Add a separate, root-build-time package step requiring
dbus-libs>=1.16.6-r0 before switching to UID 10001. This prevents the old package
from surviving a cached OS install without refreshing unrelated browser packages.
Do not remove the shared library, bypass scanning, expand an exception list,
change runtime permissions or refactor publication for this repair.

Local validation uses the last verified actor publication as an immutable
baseline and applies the exact new RUN instruction in a package-only derivative.
Require an unchanged Chromium package/version and executable hash, no other
installed package changes, a real non-root headless Playwright startup and a
fresh scan of the derivative's exact archive using the existing scanner/policy.
This diagnostic verifies the package boundary, not the final new-source actor.
The final committed-source actor build/packaged checks/scan and required clean
profile remain later delivery gates. Do not publish the local derivative.

Status: targeted package repair and local checks passed. The exact RUN step
was applied to a package-only derivative of verified actor
qualification@sha256:1fee00e2ae187ba5e43ceebe97ff26bc4d1221bf42167182af06ab319f318055.
Only dbus-libs changed (1.16.2-r2 to 1.16.6-r0); Chromium stayed at
158.0.8127.107 with identical executable SHA-256. The real non-root Playwright
launcher passed headless startup, page load and a button interaction with no
external network or credentials. The same image's archive passed native Trivy
0.76.1 with a fresh database: zero High/Critical findings; the original CVE
was absent. There were 158 lower-severity findings, governed by the unchanged
policy. Receipt: artifacts/dbus-targeted-local/summary.json; detailed assessment:
artifacts/dbus-targeted-local/security-scan/linux-amd64/assessment.json.

These are package-boundary diagnostics on the existing actor, not a new-source
release image or final committed-source gate. The Dockerfile and this plan are
uncommitted. No push, CI dispatch, recovery or deployment occurred.

### December 10 metadata-reader follow-up: one tested live read path

**Status: focused regressions and real-store journey passed; final clean-source validation pending.** This checkpoint governs
the metadata-reader repair. Source `4a62ff4881abfecfd5db03e918b88ceea40182d1` passed its full
clean local profile, develop/main CI and tooling publication `48522836440`,
against application build `48496332096`. Those results do not establish recovery
readiness. The latest saved read-only inspection stopped at backend metadata
decoding, before creating a recovery plan. No recovery or deployment ran.

Confirmed cause and coverage gap:

- `stagingDataMetadata` emits `pendingPersistence`, but the live reader's
  three-field allowlist rejects it. The collector and consumer ship in the same
  tooling source; this is not a mixed application-version protocol problem.
- The real PostgreSQL/MinIO test invokes the collector separately and constructs
  its own snapshot in `readState`. Its web-assets variable is also assembled
  outside the production reader. Both bypass live decoding and assembly.
- The unit test for `readStagingDataProvenance` supplies a hand-written payload
  without a storage prefix or pending count. That incomplete payload is accepted
  today. Separate passing producer and consumer tests did not connect them.
- The previous PATH failure was local process configuration. The installed SDK
  plugin works when the SDK bin directory is on PATH; do not install another
  plugin or alter cluster authentication to fix that launcher issue.

**Target:** retain `readStagingDataProvenance(state)` as the one public live read
path. Local tests replace transport and owned fixture setup, not the returned
snapshot, collector program, decoding or assembly. Keep the current recovery
planner, journal, ownership validators and execution/approval model.

1. **Define the live payload once at its existing trust boundary.** Add a small
   decoder in `deploy/studio-server/scripts/lib/staging-data-provenance.mjs` and
   call it from the existing reader; replace its inline partial shape checks.
   Require exactly `storagePrefix`, `tables`, `objects` and
   `pendingPersistence`. Check the prefix against the existing safe relative
   prefix rules, an object of table-row arrays, the object-list shape, and a
   nonnegative safe-integer pending count. Preserve current byte, row, object and
   argument limits. Reuse existing detailed ownership/reference checks rather
   than adding a second deep ownership schema. Reject unknown fields and remote
   attempts to supply the host-owned protocol, operation ID, namespace UID,
   observation time or web-assets envelope. Preserve validated data as received;
   do not silently strip fields, coerce types or default a missing count to zero.
   A positive count is valid observation data. The existing recovery admission
   policy still requires zero; the general reader must not suppress that fact.
   Zero pending persistence does not prove all background writers stopped; keep
   the existing accepted-work and before/after preservation requirements.

2. **Prove the count was observed.** The producer currently initializes zero
   before enumerating tables. Require its existing inventory to include
   `workflow_run_evidence` before an explicit count can be emitted. Its supported
   schema has a non-null availability field with constrained values. A missing
   required ledger or unreadable/incomplete inventory must fail, not masquerade
   as zero pending writes. Preserve the meaning of `pending`; do not redefine
   unavailable/deleted evidence or change recording policy. Use the existing
   table inventory, without a new metrics query, retry loop or database migration.

3. **Remove the parallel test read path.** In
   `packages/studio-server-api/src/tests/retained-data-provenance.integration.ts`,
   replace manual snapshot construction with the actual production reader for
   every lifecycle read. Use the existing state/API injection point and owned
   PostgreSQL/MinIO fixture. The test's transport adapter must execute the exact
   command and arguments passed to `api.exec`, in the pinned Linux runtime, and
   return raw stdout. It may supply the existing pg/S3 dependency bootstrap and
   bind fixture paths/environment; it must not rebuild the collector call or
   manufacture a snapshot. Keep the self-contained production script builder;
   export a narrow backend script entry only if needed by existing unit tests.
   Do not make serialized functions depend on host-only imports.

   Route web reads through the same production web command and decoder/assembly
   path as well. Keep the real asset publisher and old/new web roots, select the
   actual root for the observed test web process, and delete the cached
   `webAssets` projection from the read adapter. Controlled Kubernetes identities
   remain fixture data: namespace, service selectors, owner chains and exact
   backend/web container IDs must still pass the real reader's before/after
   checks. Do not make those checks conditional on test mode. This fixture does
   not certify live GKE transport, IAM, admission or actual cluster topology.

4. **Close the precise regression gaps before broad validation.**

   - First add a focused connection test that passes actual collector stdout
     through the actual live reader. It must reproduce the current rejection
     on pre-fix source; a manually constructed happy payload is insufficient.
   - Cover complete zero and positive counts; missing, null, string, fractional,
     negative and unsafe counts; missing prefix/ledger, unexpected fields,
     malformed/truncated/oversized output and nonzero collector exit.
     Decode zero/positive observations truthfully, then verify the existing
     admission policy rejects positive or unknown persistence before mutations.
   - Keep identity-replacement tests for both backend and web containers, foreign
     service selectors/owners, and preserved host-owned envelope fields. Feed
     transport faults at the API adapter boundary, not after a ready-made snapshot.
   - Run the existing five-owner real-store journey through the new shared path:
     preserve 751 old recordings plus the failed attempt's recording, retain
     the pending-write negative, lost completion reply and next preparation.
     Keep the original read-only SQL, Linux asset-byte checks and independent
     fixture cleanup. No extra environment or long cloud diagnostic is needed.
   - Exercise the same reader path from source and compiled test entry points
     where the existing local/CI lanes use them. Keep the one current managed-data
     gate and report. Assertions must finish before that report is emitted;
     do not add a manually assigned "used real reader" boolean or another gate.

5. **Preserve history and stop at the existing delivery boundaries.** Strict
   current-payload decoding applies only to fresh observations. Previously
   acknowledged snapshots may lack the new count; their original bytes, hashes,
   origin and receipt authority remain unchanged. Add compatibility coverage
   without inserting fields into old evidence or relaxing fresh recovery checks.
   Keep sanitized errors limited to the boundary, known field/category and safe
   counts/types; do not log raw payloads, credentials or recording contents.
   Maintain asynchronous child I/O, cancellation, outer deadlines and owned
   cleanup. Measure the existing local gate after replacing the bypass; do not
   hide a regression by raising timeouts or introducing a persistent test service.

After focused regressions and the existing real-store test pass, run the existing
full clean-commit local profile. Deliver through develop/main and publish the
new exact tooling only when authorized and required gates pass. Then run a new
read-only inspection of the original staging operation with the pinned native
binaries and Google Cloud SDK bin directory on the process PATH. Stop on a new
failed boundary and retain its evidence; do not repeat recovery, replay fixtures
or extend approvals. Actual recovery remains separately authorized.

No new server endpoint, schema framework, protocol negotiation, Kubernetes
rehearsal, lifecycle rewrite or weakening of ownership/preservation checks is
part of this repair. The collector and decoder already come from the same
version. Success means their actual connected local path catches the demonstrated
mismatch, the duplicate test reconstruction is gone, and no required safety
check or immutable historical evidence was lost.

The implementation now adds the shared live decoder and explicit ledger
observation, and replaces the integration fixture's reconstructed snapshots
with the production reader. A shared test-only transport fixture supplies
controlled namespace/service/controller/Pod identities. Backend and web reads
execute the unmodified Node command; standard local Node module bundles supply
pg/S3 dependencies. Historical snapshot loading and hashing are unchanged.

Regressions were added for the real producer-to-reader connection, malformed or
missing fields/counts, missing/unknown ledger state, backend/web replacement,
collector failure and unchanged legacy baseline bytes. They have not been run.
A pre-fix control must select the producer-to-reader tests against the old
production module (with the new test helper available); imports for those tests
use existing public reader exports, so a missing new export cannot masquerade
as the demonstrated failure. Keep that proof and the repaired run separate.

The source reassessment also found and repaired an adjacent consumer: the
synthetic CI recovery transport still returned the old incomplete payload.
It now supplies the complete live shape, and its existing fault callbacks
receive that shape explicitly. Their return value is not merged with defaults,
so a missing prefix or pending count still fails in the real reader before a
frozen-inventory acknowledgement or deletion. Regressions assert that refusal
and retained lock ownership. This fixture remains synthetic; the separate real
PostgreSQL/MinIO journey is the producer/reader integration evidence.

Backend and web live reads now share one bounded JSON parser. Both ordinary
web inventory and browser-publisher acknowledgement use it, preserving their
separate existing byte limits and asset ownership checks. Malformed JSON cannot
copy raw payload excerpts into the error. Field, malformed-output and ownership
regressions now assert the expected boundary and command sequence instead of
accepting any rejection; web parsing, publisher refusal and an impossible
pending count are covered. The single-use backend command helper was removed;
the existing reader builds its command directly. No archive parser, original
snapshot, stored hash or recovery-authority rule was changed.

December 10 local validation: both focused files passed all 109 tests with no
skips (artifacts/metadata-focused.log). The pre-fix control reproduced the
original unexpected-field rejection in both actual-collector connection cases;
the repaired file was restored afterward (artifacts/metadata-pre-fix-control.log).
The real PostgreSQL/MinIO journey then passed through the production reader,
including writer settlement, five owners, 752 preserved recordings, interrupted
completion resumption and next preparation (artifacts/metadata-real-store.log).
The command exited successfully after owned cleanup. The source inventory was
1,213,163 bytes, within the unchanged 2 MiB bound.

The first clean profile (e19128a6b) stopped at source test-style admission: the
new historical JSON read lacked the existing reviewed fixture-read annotation.
The regression reads only its own generated snapshot, not implementation text.
Add the explicit local annotation; do not expand the source-reading allowlist
or change the policy. Rerun the policy/focused tests and final clean profile.
The application/real-store checks had passed; no cloud attempt followed.

The final clean-commit pre-push profile remains required and is next. No push,
hosted CI, cloud inspection, recovery or deployment is authorized in this step.

### December 10 deployment continuation: acknowledged-baseline recovery gap

Main source `9a70f90e25cdc829c8797bcda7d7e2ff82d23529` passed the final local
profile (13m18s, browser shard 5/7: 97 passed, no skips), both develop workflows
and main Build / Build Images `48496331052` / `48496332096`. This is CI
evidence; the repaired source has not passed a new staging qualification.

Fresh read-only registry observation at 2026-12-10T08:05:08.878Z confirms the
original `rivet-q-48473691681-1` is closed/cleaned with accepted work settled,
all workers closed, an acknowledged prepare/baseline, an unsuccessful upgrade
intent and a quarantined retained application. No new cloud mutation occurred.
The original failed report, recording data and lock remain protected.

The earlier procedure-selection error exposed a bounded implementation gap.
`planRetainedReuse` previously rejected an acknowledged baseline and admitted
only partial preparation. Cleanup-only qualification recovery requires a passing
upgrade and therefore cannot certify this failure. The acknowledged-baseline
maintenance reset deletes the namespace/stores, which conflicts with preserving
all recordings. Do not remove these guards, clear quarantine manually, retry the
partial-preparation command, replay fixtures or use the namespace reset.

**Design reassessment:** one entry point means one read-only planner producing
an eligible preservation plan or an explicit refusal; it does not mean all
quarantine states are safe for the same mutations. Keep destructive reset and
successful-rollout qualification recovery separate. First support the observed
pre-install failure with a freshly verified unchanged installed predecessor.
Do not include arbitrary partially applied upgrades, mixed owners or unknown
Helm writes in this first repair; they need their own evidenced reconciliation.

Reuse the existing `verifyReuseContract` / `retainedStagingReuseEvidence`
implementation. Share its durable completion facts with recovery, then keep
live namespace/store/Helm/readiness verification and the proposed next
qualification's candidate, permission and capacity checks with their existing
owners. Recovery cannot pre-certify every later candidate.

Normalize evidence once at the planner boundary. An acknowledged baseline must
match its original bytes/hash; it does not prove current writer settlement.
Verify any original settled receipt that exists. If none exists, capture a fresh
**preservation** inventory after observing original worker exit and accepted-work
settlement. Require an explicit zero pending-recording-persistence count; absent
or pending observations block admission. Do not call this a global writer-drain
proof: irreversible API retirement would prevent the same API from cleaning its
fixtures, and adding another shutdown/resume mechanism is outside this bounded
repair. The non-destructive path instead requires exact preservation of original
recording/history rows and referenced objects before and after cleanup, rejects
unclassified additions, and cannot delete recordings or stores. A background
change that violates those checks stops recovery. Destructive recovery retains
its separate all-writers-stopped requirement. Keep legacy import as a separately
validated provenance prerequisite; a missing proof stays ineligible.

The current completion validator requires
`originProof.evidence.planHash === recoveryPlanHash`, and the executor always
constructs a reviewed-legacy-import origin. That assumption cannot be copied to
normal recovery: a valid native or earlier imported origin predates this plan.
Preserve and validate that origin unchanged, and bind maintenance authority to
the current plan/journal separately. Preserve existing completion validation;
use explicit version compatibility if the persisted receipt shape must change.
Old tools must refuse unsupported new receipts, not silently reinterpret them.

Before and after cleanup, compare every original recording row and referenced
object. Zero active workflows alone does not settle recording/background writers.
Reuse the existing writer, store and snapshot checks. Unknown mutation replies
remain observation-only. Resume uses the same journal, original intents and
bounded approval; no enlarged deadline or automatic replay is introduced.

Regressions must exercise the actual CLI/planner, executor, completion validator
and next-owner admission together, including native and imported origins,
missing original settled evidence, changed installed images, recording/object
changes and interruption at application completion and lock release. Seed
original failed-attempt recordings as well as older retained recordings. Reuse
the existing real-store fixture rather than adding another test environment.

Implementation and validation sequence (this turn authorizes local work only):

1. **Implemented and locally tested.** Extend the existing in-place recovery
   plan/engine for this explicit state:
   acknowledged preparation plus failed upgrade. Verify the original baseline
   bytes/hashes, current ownership, original lock and existing origin/store
   proof. Preserve the failed operation immutably; do not fabricate a legacy
   import, bootstrap acknowledgement or successful upgrade receipt. Reuse the
   existing separate maintenance journal, mutation intents, idle transition,
   store-guard release, recording-preservation checks and completion contract.
   No parallel recovery framework or ad hoc private execution adapter.
2. **Implemented and locally tested.** Add connected regressions for the saved
   state boundary and real PostgreSQL/MinIO:
   retain every pre-existing and original-run recording and referenced object,
   remove only acknowledged fixture projects/folder, return the same verified
   installed release to idle, release only the original lock, and admit the next
   owner. Reject foreign/changed data, uncertain writes, stale baseline/origin,
   changed owners and expired approval. Exercise interruption without replay.
   A failed upgrade must remain ineligible for qualification/publication.
3. **Pending delivery.** Complete the existing local final-source gates and develop/main CI before
   running repaired recovery. Confirm tooling compatibility with the approved
   application build; do not rebuild/requalify unrelated application changes.
4. **Pending cloud recovery.** Freshly inspect the exact preservation plan and its bounded authorization;
   retain the twenty-minute recovery limit, credential expiry margin and
   independent verification of recordings, idle, completion and lock absence.
   Only then prepare one new staging qualification of the approved image set,
   require reusable idle and protected production preflight, and deploy those
   same qualified images. The broad rollout approval does not waive these gates.

The bounded implementation now uses one CLI, preservation planner, existing
executor/journal and shared reuse validator. Normal acknowledged recovery keeps
the original native or imported origin proof; its version-2 completion binds the
new plan separately. Partial preparation retains the original legacy-import
format. The CLI checks the deployed predecessor images and Helm revision before
cleanup, permits only the existing owned idle transition, and repeats installed
readiness checks during independent verification. The failed registry remains
immutable and every completion explicitly records qualificationPassed:false.

Connected local regressions cover both origin kinds, with and without an
original settled receipt, interrupted cleanup/readiness/completion/lock release,
changed evidence and installed values, pending persistence, exact reviewed
snapshot reads in execution/verification, and next-owner admission. The existing PostgreSQL/MinIO fixture adds a failed-attempt recording
to its 751 retained recordings, preserves all 752 through an interrupted
completion, and exercises the fifth owner's actual fixture preparation. The
local result validator requires this evidence; old four-owner results cannot
supply a pass.

Local validation on the working source:

- Focused recovery/origin/idle/result checks: 114 passed, one optional Docker
  transition test skipped. API build/typecheck passed.
- A final broader source pass exposed three existing cross-process timestamp
  fixture failures. A 24-child native probe observed 13 child timestamps 1-7 ms
  ahead of the parent's post-exit reading. Two backup fixtures compared a child
  capture clock with the parent's now; the CLI fixture unnecessarily replaced
  its valid two-minute-old installed snapshot with the parent's current time.
  The synthetic backup adapter now uses the request's controlled capture time,
  with a regression using an intentionally different reference clock. The CLI
  keeps its existing valid observation. Production freshness, approval and
  deadline checks are unchanged. All five focused timestamp checks passed,
  including the original failures and stale/future evidence rejection. The final
  broader source suite passed: 1,688 tests, ten platform/optional exclusions;
  subsequent selected contracts passed (2 + 10 + 5 tests). Formatting,
  documentation links and whitespace checks passed.
- Native provider contracts: 204 passed, two optional/platform-specific tests
  skipped, using Node 24.22.1, kubectl 1.36.6 and Helm 3.22.1. The first direct
  invocation selected the PC's older default kubectl; using the existing pinned
  binaries resolved that environmental mismatch without a code change.
- Real PostgreSQL/MinIO lifecycle passed with 752 recordings, both recovery
  witnesses, interrupted completion and fifth-owner preparation. The existing
  final result validator accepted that real log. An independent Docker listing
  found no retained fixture reader, history container or provenance network.

These are working-source local results, not a final committed-source pre-push
receipt or cloud qualification. A local validation commit supplies the immutable
input for the full clean-source pre-push profile. That profile must pass before
delivery; its result and cleanup receipts are recorded under artifacts/local-ci.

Steps 3 and 4 remain release gates. No push, hosted CI, recovery execution,
staging qualification or production deployment is authorized by this local
implementation task.

### December 10 browser qualification simplification plan

**Implementation and focused review complete.** The last committed-source clean
profile covers `320a682627454aafde9c01e0bbe2c1e7ff08b2f7`. The review follow-ups
below are validated locally and remain uncommitted; they need their own final-source
pre-push profile before delivery.
Audited baseline: `c5b9bc9f6e20a0ae0d586f10d11b118869b2fbfa`.
Release Rivet `48473691681/1` failed before candidate installation because the
reusable gate omitted optional browser authentication. No fresh cloud-state
claim, recovery, CI dispatch or deployment is part of this implementation.

The implemented path is:
`validate -> authenticate -> dashboard ready -> fixture/original run -> transition -> joined cleanup -> report`.

- **One authentication owner.** `ManagedReleaseGate.authenticateBrowser`
  supplies all gate families. The provider-only duplicate and optional hook
  are removed. An initialized key and the approved origin are required before
  browser startup or baseline publication. Local HA binds its endpoint to the
  owned port forward; provider secret discovery is unchanged.
- **One startup owner.** `openHaBrowserSession` creates a fresh context, logs
  in through that context's request client, checks its applicable session cookie,
  and verifies the real dashboard and pinned build before returning. The
  browser probe creates its fixture only afterward. Credentials do not follow
  redirects; no header-wide or anonymous fallback was added.
- **One deadline rule.** Startup uses the existing managed readiness deadline.
  Authentication, navigation and action checks consume that same budget, and
  late success is rejected. The existing local launch and CI-connect caps,
  outer work cutoff and separate cleanup scope remain bounded. An uncertain
  expansion, upload, Run, resume or save is never repeated.
- **One cleanup rule.** The existing settlement helper joins all owned closes.
  Single-browser and paired close calls join one operation. Pair-start,
  traffic-start, overlap and ordinary-upgrade failures preserve the original
  error even if cleanup or report writing also fails. Existing settlement
  dependencies and recording/ownership checks remain. A held-read regression
  requires overlap observation to finish before browsers close, including on
  the failure path.
- **Evidence from the failed boundary.** Startup writes a content-free report
  through the existing artifact writer. The existing safe diagnostic output
  retains stage, elapsed time, HTTP status, cookie presence and login/dashboard
  control booleans, including through an aggregate error. Keys, cookie values,
  page content and credential-bearing URLs are excluded.
- **Connected regression.** The existing Playwright file now uses the real
  API key-login handler, a fresh cookie jar, the reusable gate and the production
  frontend asset server. Only unrelated data responses are substituted.
  Anonymous login, authenticated readiness and rejection before fixture writes
  use the same local/CI browser launcher. They require no new database or
  Kubernetes environment.

Five controls failed on the original implementation for the intended reasons:
missing shared authentication, HTTP 204 without a session cookie, late
readiness, masked startup failure and incomplete paired cleanup.
Focused validation then passed 155 tests in 52 seconds, the additional
traffic-start/cleanup regression, the API build/type check and test-style checks.
The initial complete headless browser file passed 5 tests in 36.4 seconds;
the added real-authentication case took 17.9 seconds. After the diagnostic persistence follow-up, all five browser checks passed
again in 32.0 seconds, and the focused startup/overlap/shard checks passed 38
tests.
The browser weight is updated from that observed local file time; hosted timing
is still unmeasured.

The first complete clean profile passed source/native, compiled process and
retained-data checks, but its browser gate rejected three skipped
workflow-event cases. Those cases require the separate managed PostgreSQL
runner. Their existing ownership is now explicit through
`@managed-workflow-events`: regular UI selection excludes that tag, and
`test:workflow-events-managed --browser` selects it and requires its API.
No general skip allowance was added. The local adapter's exact browser-config
recipe pin is updated for this reviewed selection; altered recipes remain
rejected by the existing regression. All three cases passed with their real
fixture in 21.4 seconds; the new browser startup case also uses the shared
local/CI launcher for its anonymous control. Final clean validation is repeated
on the complete repaired source before any delivery.

**Post-implementation review:** the reusable session now installs the probe's
WebSocket, response and page-error listeners before navigation. This preserves
initial owner/session evidence and detects startup errors before fixture writes.
Listener registration belongs to the existing startup cleanup/deadline scope;
failed registration closes the browser. The deadline is rechecked after the init
script before allocating a page. Ordinary-upgrade finalization now preserves a
late observer failure as the primary cause even when terminal report writing
also fails, without keeping a separate stale error snapshot.

Four focused controls failed on the previous code and passed after these repairs:
initial-event capture, registration-failure cleanup, the post-init deadline and
late-observer/report failure precedence. The affected five source suites passed
116 tests in 54.8 seconds. The final early-error/diagnostic assertions passed in
their 55-test subset. The headless real-authentication browser check observed the
first document and asset responses and passed in 20.6 seconds; the test-style
check passed. These are focused checks, not a new release qualification. No
new lifecycle layer, retry, CI job, cloud action or deployment was added.

**Local completion and delivery gate:** final review, formatting and affected
regressions, then the existing committed-source pre-push profile with the
applicable browser shard. The current instruction stops after implementation
and local validation. It does not authorize pushing, CI, recovery or deployment.
No new CI job, gate hierarchy, lifecycle framework or retry policy was added.

Later delivery still requires the existing develop/main gates. Any later cloud
attempt must refresh the original staging disposition and pass its recovery,
admission, exact-candidate qualification and protected production preflight
requirements. Local checks do not establish release qualification.

### December 10 recovery frontend-settings handoff

Repair source `246dc766e` passed the final committed-source local gate in
7m27s, both develop gates, main Build and tooling publication `48455871164`
(all 29 jobs). Application images remain from successful main build
`48438402434`; tooling compatibility preserves their application-input digest.
The reviewed recovery restored the same images to idle at Helm revision 2 and
released both owned store guards. The original six recordings remain protected.
No candidate staging qualification or production deployment has started.

Final verification exposed a separate settings handoff defect: the maintenance
CLI constructs a recovery context without calling `reconcileInstallation()`.
Its `providerValues` therefore remained unset. Frontend verification defaulted
to six regional proxies/two web replicas, although the actual verified retained
installation is compact/singleton with one of each. The readiness loop could
never succeed. A read-only live control reproduced that exact mismatch; all
staging and production workloads were Ready. The 20-minute window expired with
idle/guard actions acknowledged but reuse completion and lock release unfinished.
Do not credit this as reusability or repeat the completed mutations.

Ordered correction and gates:

1. Make the shared recovery `readyPublic()` refresh its settings from the
   verified original installed manifest before frontend observation. Keep the
   real placement, NEG/backend health, controller, deadline and API checks.
   Do not weaken their required replica floors or increase the timeout.
2. Exercise that actual method and frontend observer together: absent/stale
   settings, compact floors one/two, HPA floor, regional floor six, and failed
   manifest verification before any readiness/API advancement. Existing health
   and cancellation controls remain required. Run the final-source local profile
   before delivering through develop/main and tooling publication. The focused
   frontend/reuse run passed all 68 tests without skips; repository style passed.
3. Before bounded execution, obtain a credential whose recorded ISO expiry
   covers the entire window plus margin. The first continuation hit HTTP 401;
   token expiry is plausible but unproved because the old expiry was not saved.
   A later credential with verified lifetime still could not overcome the
   settings defect. Preserve both failures separately.
4. Freshly admit the original plan/journal from clean qualified source, then
   review a new bounded authorization under the existing user approval. Preserve
   old approvals, deadlines and action receipts. Independently verify recordings,
   idle, current completion and lock closure before installation adoption and one
   staging qualification; require protected production preflight afterward.

### December 10 qualified source and inherited idle recovery

Both required develop workflows and main Build/Build Images passed on
`f0f2b0185`; main image build `48438402434` is the qualified application
candidate. Local committed-source gates passed before delivery. Newer unrelated
editor edits are preserved outside this frozen release.

The reviewed legacy recovery of `rivet-q-48271827506-1` acknowledged retained
history and removed only its original fixture, then stopped before any idle Helm
intent. Read-only evidence confirms Helm revision 1, no rollout guard map and a
normal owned backend PDB. The inherited owner is not the canonical bootstrap;
its historical bootstrap predates native origin and Helm-write receipts. Do not
fabricate those receipts. All six original recording hashes and seven referenced
objects were independently preserved. The original twenty-minute approval has
expired; its plan, journal and completed actions remain immutable evidence.

Implementation checkpoint: the faithful reproducer failed with the cloud error
before the repair. The shared read-only idle admission, narrowly fenced legacy
budget observation and versioned source/journal-bound resumption are implemented.
Focused lifecycle/recovery checks passed, including ownership, expiry, admission
and interrupted-resumption controls. The committed-source profile remains required.
The maintained new read-only admission also passed against the actual staging
installation on the working tree (`clean:false`, diagnostic only), using the
original plan and unchanged journal; it verified current recording preservation
without recovery or deployment. Refresh this admission from validated clean
source before reviewing a new execution window.

The first exact-commit profile on `c1de90820` passed source/native and all
compiled Linux process/writer checks, then stopped in the real-store legacy
recovery fixture: that caller had not supplied the newly required idle-admission
callback. PostgreSQL/MinIO were healthy and all owned cleanup completed. The
fixture now validates the maintenance origin/journal and asserts that admission
precedes its real fixture mutations. The complete caller inventory contains only
the maintained CLI, deterministic fixture and this real-store integration test.
Repeat the final committed-source gate after this fixture-only correction;
retain the failed receipt and do not push it as validated.

Remaining ordered work:

1. Reproduce the real inherited first-install shape. Share idle feasibility
   validation between recovery admission and the existing idle transition.
   Admit a normal budget without historical guards only for first Helm revision,
   a validated reviewed legacy import and its exact maintenance journal. Reject
   incomplete/conflicting guards, foreign/held PDBs, changed bindings and later
   revisions before any fixture mutation. Reconcile an existing idle intent by
   observation, never by sending a second Helm write.
2. Support narrowly reviewed resumption with updated clean tooling: keep the
   original plan hash/source and journal UID, bind a fresh bounded authorization
   to the new actual source and reviewed journal state, append its audit receipt,
   and preserve completed cleanup. Older readers must reject this approval form.
   No silent deadline extension, source override or reconstructed journal.
3. Test negative ownership/source/deadline controls, partial recovery resumption,
   unchanged failed registry and recordings, and the actual idle transition.
   Complete the final committed-source local profile before CI. Deliver through
   required develop/main gates; reuse qualified application images only if the
   maintained tooling compatibility checks permit it.
4. Freshly inspect and review this exact recovery, finish it under a new bounded
   authorization, independently verify idle/reuse and recordings, then run one
   staging qualification. Only its success plus protected production preflight
   permits production deployment of the same qualified images.

### December 10 Core import and local-command repair plan

Delivery authorization (December 10): the user approved committing all current
changes, including SubQ Snap 1.3/pricing/editor work, and delivery through
develop and main to production. First validate the final local commit using the
required immutable-source profile and applicable browser checks. Advance only
after the required server gates pass; desktop build failures are non-blocking.
Staging disposition, guarded recovery if needed, actual staging qualification
and protected production preflight remain required before same-images rollout.
The older authorization/status statements below describe their checkpoints.

The first final-source profile on `fa991a7fe` stopped locally in the source
suite: the new real API command regression imported the full worker file before
`packages/node/dist/esm/index.js` existed. The dedicated post-build worker phase
was not reached. The repair keeps the real API alias but uses a test-owned tiny
TypeScript file for command/configuration evidence; the complete worker suite
remains in its existing post-build phase. Its missing-config negative control
and all nine shared-helper regressions pass locally. Repeat the exact-commit
profile after committing this correction; no push or CI retry preceded it.

The separate Windows acknowledged-cleanup probe also repeated its historical
12-second timeout under the real profile's load. Its fixture launched the same
harmless native command for all six synthetic inspection/removal observations.
It now verifies all operation options/ownership effects but executes one native
launcher per scenario, with an explicit execution-count assertion. The held
native-command timeout remains unchanged. All 13 Windows command/cleanup tests
pass with the existing 10/12/15-second limits; production code is unchanged.
The final test-only follow-up still requires its exact-commit local profile.

**Historical gate (superseded by the qualified-source checkpoint above): blocked on develop Build
[`48416848556`](https://github.com/valerypopoff/rivet2.0/actions/runs/48416848556),
source `c97ebad8b5b46ab20f452cca3dd20d7ab486fdde`. The repair and its targeted
local validation are complete; changes remain uncommitted.** This is the next work
before resuming the existing develop → main → staging sequence. Earlier local
validation receipts remain evidence only for their original source and scope.
No CI rerun, recovery, qualification or deployment is authorized by this section.

Implementation checkpoint: all 332 audited type-only declarations are now
explicitly erased, and the existing import guard models the compiler's runtime
edges. Four cold-import controls and the parser control failed before the fix;
the original six State tests and all cold imports pass afterward. Full, focused
and shard commands select Core's config, and affected local source ranges
require complete Core-suite evidence after the existing fresh build. The first
full Windows invocation exposed an additional shell-length limit; full/shard
globs are now quoted for Node to expand. These are local results, not a CI pass.
This is supported by the pinned
[Node 22.21.1 test-runner contract](https://nodejs.org/download/release/v22.21.1/docs/api/test.html#running-tests-from-the-command-line),
which explicitly recommends quoted command-line patterns for portability.

The implementation review verified identical emitted value-code ASTs for all
139 changed Core source files after removing type-only dependencies and
formatting differences. Public exports and registry assembly remain intact.
The focused batch passed 62 checks with two existing opt-in Docker skips;
it includes root/workspace command execution, failure propagation, the unsafe
root-command negative control, compiler-backed import edges, required Core
evidence, and transport of that requirement into the existing child runner.
Fresh dependency compilation, cold compiled imports, ESM/CommonJS execution
checks, repository policy and a native Windows headless editor interaction
check also passed. The full Core suite passed under the repository owner:
**2,273 passed, zero failed/skipped, 205.369 seconds, Windows Node 22.22.3**.
Its first sandbox run completed 2,273 checks with only two
temporary-directory permission failures, and both affected CJS fixtures passed
when rerun under the owner. Preserve that failed log; it is not a green result.
The subsequent complete owner run is the passing result. Nine compiler/command
controls also passed under Node 22, including the real shard invocation with
a quoted glob. The native Windows headless editor check passed against a fresh
web build, and its browser/preview processes were independently confirmed absent.
Evidence is in `artifacts/core-import-repair/REPORT.md` and the adjacent logs.
The final committed-source profile and hosted CI remain later delivery gates;
this work does not create a commit, push, or deploy.

#### Bounded local pre-push check refactor

The Core check now has one definition in `rehearse-release-contracts.mjs`:
selection, package command, expected files and acceptance. Keep the existing
process runner and conditional selection; do not introduce a general job
framework or change workflow hashes, environment pins or cleanup ownership.
The parent reads expected test files from the selected Git tree, and the child
independently reads the same tree. A native Node reporter records completed
files and final totals. Both boundaries use the same validator, requiring the
exact expected file set, a complete passing result and matching source, run,
command, workspace, config and runtime. Test-name witnesses and duplicate
console-summary parsing no longer establish Core coverage.

Regressions exercise the real reporter, dual-report output and Git inventory.
They reject incomplete, filtered, stale, malformed and unsuccessful results;
renaming a test title remains valid. Existing process/aggregate tests cover the
required-stage handoff, cleanup and preservation of the original failure. The
Core import fixes, cold imports, compiler-backed boundary guard and full-suite
command remain intact. Final committed-source validation is still a separate
delivery gate; these changes do not authorize a push or CI run.

The real-command check caught a positional-argument boundary: appending reporter
options to the full `test` script placed them after its glob, so Core passed but
did not produce the required report. The local check now uses the existing
`test:files` alias, places reporter options first, then supplies the full glob.
The ordinary full/sharded commands remain unchanged. The real-workspace
regression covers this ordering on both Node 22 and 24.

The broader regression batch also hit the unchanged Windows acknowledged-cleanup
test's 12-second deadline while it overlapped other suites and the full Core run.
That case passed alone in 10.294 seconds with the original deadline. Preserve the
failed batch and isolated result; this does not establish its reliability under
concurrent load. No cleanup deadline or production code was changed to turn the
failure green.

Local refactor verification passed: the corrected full Core command completed
**2,273 tests across all 202 expected files in 127.858 seconds**, with no failures,
skips, cancellations or TODOs, on Windows Node 24.22.3. Its native report passed
the same validator used by the parent. The focused contract batch passed 67
checks with two existing opt-in Docker skips; the final shared-command regression
was also rechecked on Node 22 and 24. Repository policy, documentation links and
scoped formatting passed. Evidence is in `artifacts/core-import-repair/REPORT.md`.
These are uncommitted working-tree checks, not the required committed-source
Linux profile or hosted CI. The concurrent Windows timeout above remains an
observed limitation; an isolated pass does not erase it.

The follow-up code review reproduced two narrower gaps: a dangling report link
allowed the command to start before the report was rejected, and repeated
separate isolation options were checked only at their first occurrence. Report
admission now uses a non-following file check before execution, and the existing
argument check examines every isolation option while allowing explicit process
isolation. The child environment also consumes the Core definition's runtime pin
instead of repeating it. No runner, timeout or application changes were needed.
New controls cover both defects, an empty test file that contributes a passing
aggregate count but no completed-file summary, and preservation of the original
command failure even if a partial report exists. Both defect controls failed
before the repair. The review batch passed 66 checks with two existing opt-in
Docker skips; all seven report/command controls also passed on Node 22. The
earlier 2,273-test report passes the stricter validator without re-execution.
Repository policy, documentation links and scoped formatting passed. This
evidence remains separate from the still-pending committed-source gate.

A second boundary review exercised actual native process behavior: definitions
imported from another module, exit zero from a test body or after hook, and an
asynchronous error scheduled after a test completes. A process can exit zero
with passing aggregate totals while omitting its completed-file summary. The
existing file-inventory gate rejects that evidence; imported definitions remain
valid and late errors remain failures. These are now permanent regressions.
No additional application or runner change was needed for these cases. The
review does not clear the prior Windows cleanup timing concern or replace the
committed-source Linux profile.
The boundary/runner batch passed 64 checks with two existing opt-in Docker
skips, and all eleven native report/command cases passed on both Node 22 and 24.

#### Confirmed cause and adjacent findings

Core 1/2 passed 1,053 checks, but `ClassifierStateUndefined.test.ts` failed while
loading, before its six assertions ran. Its direct `ClassifierQuestionNode`
import reaches `classifier/questionHelpers.ts` → `nodes/ObjectNode.ts` →
`EditorDefinition.ts` → `index.ts` / `exports.ts` → `Nodes.ts`. The registry
reads `objectNode` before its module has completed initialization.

`import { type X } from './module.js'` still emits `import {} from './module.js'`
under the inherited `verbatimModuleSyntax: true`. `export { type X }` likewise
emits a runtime re-export. Declaration-level `import type` / `export type`
erase the dependency. This was verified with the installed TypeScript compiler,
not inferred from the source spelling.

The local 277-classifier pass used `yarn exec tsx` from the repository root,
which has no `tsconfig.json`. CI uses the Core workspace and loads its config.
The same failing file passes from the root and fails from Core on both local
Node 22.22.3 and 24.22.3; explicitly passing Core's tsconfig from the root also
reproduces the failure. CI's Node 22.21.1 differs from the local source/profile
Node 24, but that difference is not the demonstrated cause. A clean checkout
and successful compilation do not establish equivalent test execution.

The bounded adjacent audit found:

| Boundary               | Evidence on `c97ebad8b`                                                                                                                                                                                                                                                                                                                              | Required response                                                                                                                                     |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core type dependencies | 331 imports containing only inline type specifiers across 139 source files; 154 point to `index`, `GraphProcessor`, `EditorDefinition` or `RivetUIContext`. `CoalesceNode.ts` also has one inline type-only re-export. These are emitted dependencies, not 332 separately proven crashes.                                                            | Normalize genuinely type-only dependencies; review any intended runtime side effect explicitly.                                                       |
| Cold module loading    | Fresh processes importing built `ObjectNode` or `ClassifierQuestionNode` fail on `objectNode`; `ArrayNode` and `BooleanNode` fail on `graphOutputNode`. Public Core loading succeeds. `EditorDefinition`, `RivetUIContext`, `ExecutionRecorder` and `GptTokenizerTokenizer` also load successfully, which does not prove their dependency isolation. | Cover direct module entry points as well as the normal public entry point; a warm registry can hide the defect.                                       |
| Static import guard    | `findImportEdges` labels inline-only imports and re-exports as `typeOnly`; `findRuntimeDependencyPath` then omits them. Compiler-backed fixtures show both false negatives.                                                                                                                                                                          | Repair the existing parser's emitted-runtime semantics and its existing boundary checks.                                                              |
| Local coverage         | Core's `test` / `test:shard` are workspace scripts, but there is no focused Core script. The clean source/process profile builds Core and tests selected server contracts; it does not run the general Core suite.                                                                                                                                   | Make focused commands consistent, and require the Core suite for affected source ranges. Do not label the existing profile as complete Core coverage. |
| Documentation          | The recording-combined-preparation and recording-encoder-worker plans mix Core and API test paths in one root `tsx` command; recording-search-performance also recommends a root Core invocation.                                                                                                                                                    | Split commands by owning workspace and use each workspace's configuration.                                                                            |

#### Ordered implementation and regression gates

1. **Add failing controls before repairing imports.** Keep the original State
   test and its assertions. Add a bounded cold-import regression using fresh
   child processes for the four demonstrated failing entry points, plus the
   normal Core entry point. Exercise source with Core's explicit tsconfig and
   fresh compiled ESM after the normal build. Never pre-import `index.ts` or
   reuse a populated module cache to make a direct import pass. Require named
   exports and a successful process exit; timeout or an unrelated setup failure
   is not a valid reproduction. Add compiler-backed parser fixtures showing
   the actual emitted dependencies for declaration-level types, inline types,
   empty imports, side-effect imports, mixed imports and re-exports. The new
   runtime/parser controls must fail on the current source for the known causes.

2. **Remove unintended runtime dependencies without redesigning the registry.**
   Review and convert the audited all-type imports/re-export in `packages/core/src`
   to declaration-level types, starting with `EditorDefinition`, `RivetUIContext`,
   `ProcessContext`, node definitions, tokenizer and recording contracts. Keep
   mixed value/type imports and genuine runtime imports. If a dependency is
   intentionally used for initialization, spell it as a separate side-effect
   import and test that contract; do not silently remove intentional behavior.
   Keep public exports, registration order and CodeRunner namespace installation
   intact. Trace any remaining failure after this mechanical repair to its actual
   value dependency and replace a barrel import with its defining module only
   where demonstrated. Do not introduce lazy global initialization, duplicate
   registries or move the whole node implementation into new helpers.

3. **Make the existing import guard agree with the compiler.** In
   `scripts/checks/import-boundaries.mjs`, only declaration-level type imports,
   type exports and type-import expressions may be excluded from runtime paths
   under this repository's verbatim configuration. Preserve empty, inline-only,
   mixed and side-effect edges. Extend `import-boundaries.test.mjs` with both a
   direct edge and an indirect path to a forbidden barrel/storage owner. Retain
   positive controls for correctly erased types. Use `check-file-tree.mjs` to
   reject new all-type inline declarations in Core, with file/line diagnostics;
   reuse its parser and policy registration. Recheck the current CodeRunner and
   retired-storage guards after correcting traversal. Do not add blanket
   allowances to suppress newly visible runtime dependencies or build a second
   dependency checker.

4. **Unify local Core execution with its existing workspace contract.** Make
   Core's `test`, `test:shard` and a small `test:files` package alias explicitly
   use `packages/core/tsconfig.json` from the Core workspace. Keep native Node
   test isolation, current sharding and the four-worker bound. Focused local
   commands should call `yarn workspace @valerypopoff/rivet2-core run test:files`
   with explicit paths, rather than root `yarn exec tsx`. Add a real command
   regression that launches the same fixture from root and Core with the same
   effective settings, and verifies that a child failure reaches the caller.
   Cover full, focused and sharded entry points; do not test only command strings.
   Update the three affected recording documents, `BUILD-AND-CI.md` and
   `clean-local-source-checks.md`; separate mixed Core/API commands.

   Extend the existing base-to-SHA pre-push selection and process result to
   require one Core-suite result when `packages/core/**`, shared compiler/Yarn
   inputs or the Core test command contract changes. Reuse the already built
   dependencies and existing process stage; add no second checkout, container
   campaign or coordinator. Tests must reject omitted/failed Core results for
   those ranges and preserve unrelated selections, rename handling and cleanup.
   The same final source must run the complete Core suite, not only whichever
   file first failed. Record the command, workspace, runtime, config and selected
   scope in existing logs/results. Preserve existing outer deadlines; measure
   the added time before making performance claims. Keep the intentional Node
   24 source/profile and Node 22 Core-CI pins distinct in evidence; do not change
   either pin to hide this import problem.

5. **Validate once in increasing scope, then resume delivery.** First pass the
   original six State assertions, cold-import controls, compiler-backed guard
   tests and command/config regressions. Then pass all classifier regressions,
   the full Core suite, the fresh Core ESM/CommonJS build/export checks and the
   existing CodeRunner/registry contracts. Repeat the cold compiled checks after
   that fresh build; stale output is not evidence. Run repository policy,
   documentation/link checks and an existing headless editor load/run check
   because Core initialization is shared with the UI. Finish the applicable
   final-source local profile with its Core result, preserving cleanup and
   original error reporting. New failures require diagnosis at their first
   boundary, not removal of the new test, a larger timeout or another identical
   CI run. After local gates pass and delivery is authorized, require both
   develop workflows before main, then both required main workflows before
   the existing staging admission/recovery sequence. This repair does not
   qualify a release or establish that staging is reusable.

**Completion evidence:** the original failure and adjacent cold imports pass;
the compiler and boundary parser agree; root/workspace commands select the same
Core semantics; the final changed range cannot omit its Core suite; final-source
local and hosted results are recorded separately. Implementation and the
targeted checks above are complete. The immutable-source profile, including
actual execution of the new Core stage in its Linux container, and hosted
gates still need to run before delivery; unit coverage of stage selection,
transport and result admission is not that full-profile result. No Kubernetes test,
cloud operation, dependency upgrade or general CI rewrite is required by the
demonstrated defect.

### Worker and storage check refactor

**Status: implemented and focused/Linux checks passed; final committed-source
profile pending.** This section supersedes the
earlier chat proposal to migrate both Node tests and standalone domain reports
together. The Core repair and its evidence above remain unchanged. This plan
does not authorize a commit, push, CI run, recovery or deployment.

The demonstrated design gap was mechanical test admission:
`assertStorageLifecycleTests()` stamped the expected file list onto a parsed
console result; the parent compared that copy with the same expected list.
Neither step observed which files completed. Worker and compiled-storage checks
also depended on test-title strings. The shared native reporter now supplies
observed completion paths for these checks; their behavioral assertions remain.

Keep the standalone fixture-startup and retained-data JSON readers/validators
unchanged in this refactor. They read versioned domain evidence, not test-title
witnesses, and the caller already requires successful command exit. Startup
reports after cleanup; retained-data currently reports its facts before final
cleanup, whose failure still fails the command. Moving those outputs to files
does not fix the demonstrated admission gap. Such a transport change is separate
work only if needed by an observed failure. Preserve useful facts on failure.

#### Bounded design and invariants

- Extract one dependency-free Node-test execution/validation helper from the
  existing Core implementation, for example `scripts/ci/local-test-checks.mjs`.
  Keep the four check declarations in the existing owning runner. Reuse
  `local-test-report.mjs`, `runLocalCommand`, safe artifact reads and the current
  phase orchestration. Do not add a job framework, plugin registry, new schema
  service, compatibility reader or another process launcher.
- Cover optional Core, the existing worker file, the existing 13-file source
  storage suite and the existing two-file compiled storage suite. Preserve their
  assertions and source/compiled distinction. Store their native results once
  in the existing process result, with unique check IDs. Both child and parent
  validate them against the caller's required declarations and selected source.
  Never derive the expected file set or required checks from the report itself.
- Require check identity, source SHA/tree, run identity, platform/runtime,
  workspace/configuration, the exact completed file paths and successful native
  totals. Preserve rejection of omissions, duplicate files/checks, early exits,
  filters, skips, TODOs, cancellation, malformed reports and reused report paths.
  Compare full repository-relative paths, not basenames. Old receipts remain
  historical evidence; do not synthesize fields to admit them under a new shape.
- Keep source admission, workflow recipe hashes, pinned environments, existing
  container ownership, cleanup, no-replay checks and original-failure priority.
  The Node result proves test execution, not recording settlement or staging
  reuse. Keep the current pilot, writer-settlement, real-store and browser
  validators and their independent cleanup requirements.
- Preserve the current clock boundaries. Source and compiled storage run under
  **one existing `storage-lifecycle` deadline**, currently 300 seconds shared by
  both commands. Separate results/timings must not give each a fresh allowance.
  Keep Core/worker caps and outer/cleanup deadlines unchanged. Add no concurrency;
  retain the current Core and API worker counts.
- Preserve the real package commands and their reporter behavior: Core's alias
  already supplies TAP, while API source and compiled invocations currently add
  TAP explicitly. The helper must produce exactly one TAP and one native JSON
  reporter with matching destinations, before positional file arguments. Do not
  assume every package alias embeds a reporter.
- Preserve compiler semantics rather than normalizing them for a reporter.
  Core keeps its explicit configuration, API source checks keep workspace-local
  automatic lookup, and compiled checks keep their plain Node invocation.
  As documented by
  [tsx](https://tsx.hirok.io/dev-api/node-cli#custom-tsconfigjson-path), an absent
  `TSX_TSCONFIG_PATH` means normal lookup, not absence of a configuration. Treat
  the reporter's configuration field as the explicit override only, interpreted
  alongside the declared runner, observed command and workspace. Keep API global
  aliases unchanged. Prove equivalent real workspace and cross-workspace import
  behavior before/after extraction, and use fresh per-command environment
  overlays so Core's override cannot leak into API or compiled checks.

#### Ordered implementation and gates

1. **Add controls for the actual gap.** A partial execution or early exit with
   passing console totals must fail admission for worker/storage checks. Add
   negative cases for omitted/wrong files, same basenames in different folders,
   duplicate or swapped check identities, wrong source/run/platform, malformed
   reports and a failed command that left valid-looking evidence. Retain the
   existing Core reporter/command controls. Test the real producer and validator,
   not just a fabricated successful JSON object.
2. **Extract and preserve Core first.** Move only the shared mechanics; retain
   Core selection, its Git-tree inventory, quoted glob and explicit compiler
   configuration. Update every new helper dependency in `toolFiles` and the
   image recipe hash. Include the new helper in relevant change-selection rules
   so its edits cannot omit required Core coverage. A cold, isolated tool-context
   import must fail if the helper is missing; warm checkout files cannot satisfy
   this gate. Do not change GitHub workflow fingerprints to make it pass.
3. **Migrate worker, then both storage checks.** Invoke their existing command
   prefixes with the common reporter and validate actual completed files. Prove
   the API configuration selection and source-to-compiled environment reset.
   Exercise the real Linux source and compiled commands; their Linux-only
   cleanup cases must run rather than being waived as platform skips. Test that
   time consumed by source storage leaves only the remaining shared allowance
   for compiled storage, and cancellation cannot launch the next command.
4. **Remove redundant admission code.** Delete `assertCompleteTests`,
   `assertWorkerTests`, `assertStorageLifecycleTests`, `assertNativeCleanupWitnesses`
   and `assertCompiledStorageTests`, the fabricated file list, and the parent's
   second worker-TAP parse. Update the localized producer, parent and regression
   consumers together. Do not add parallel legacy/new readers. Removing title
   witnesses does not remove their behavioral assertions or replace them with
   another printed-label registry.
5. **Validate and measure once.** Run focused helper/command and failure-path
   controls, supported Node-version controls, cold tool-context validation,
   repository policy and documentation checks. The unresolved Windows cleanup
   timing issue is a separate prerequisite to a clean full profile; do not treat
   this extraction or its isolated pass as its repair. After that prerequisite
   and focused gates pass, use the existing committed-source launcher for one
   complete local profile. Record setup/build/check/cleanup time using existing
   phase measurements plus per-check durations. A replayed report or native host
   pass is not that Linux profile. Stop at a new failure and diagnose its first
   boundary before another attempt.

Completion means fewer independent definitions and parsers, observed file
coverage, unchanged domain/cleanup safeguards, and a successful complete local
profile for the final commit. It does not mean a faster total has been proved;
the integrated measurement must establish that. Develop/main/staging gates stay
in the existing order after separate delivery authorization.

Implementation record: `local-test-checks.mjs` replaces the five parsers listed
above. The existing runner declares the checks and stores their native records
once; child execution and parent admission require the same source, run, check
identity, platform/runtime, command, workspace/configuration and observed file
set. Source and compiled storage share the original deadline object. Invalid
batches, expired or cancelled work, reused report paths and command failures
cannot supply a passed record. The isolated tool-context dependency and Core
selection include the new helper. No domain-evidence reader or cleanup mechanism
was replaced. Prior successful receipts retain their original scope.

The current instruction permits implementation and local checks, but no commit,
push or hosted CI. A working-tree Linux run is diagnostic validation, not the
final committed-source profile in step 5. That profile, the separate unresolved
Windows cleanup observation, and hosted delivery remain explicit later gates.

Local evidence (`artifacts/worker-storage-refactor/REPORT.md`): 71 focused checks
passed with two existing opt-in Docker skips; the Node 22 native reporter and
command controls passed all 20 cases. Repository policy, formatting and diff
whitespace checks passed. The actual Linux commands passed Core (2,275 tests /
202 files), worker (16 / one file), source storage (131 / 13 files) and compiled
storage (18 / two files), with no failures or skips. Source and compiled storage
used the same deadline and took 58.415 seconds together. Builds plus these Linux
checks took 6m03s; this is not a full-profile performance measurement.

The result records were independently revalidated against the final helper and
runner fingerprints and current file inventory. All three local diagnostic
containers are confirmed absent. Two earlier attempts stopped before tests due
to the ad hoc read-only cache mount (parent ownership, then a cache symlink);
their evidence is preserved. The final attempt used the canonical cache path
with its private parent prepared before dropping to UID 1001. No application or
CI timeout was changed to obtain the pass. No commit, push, CI run, recovery or
deployment accompanied this work.

### Earlier checkpoint: December 9 staging recovery and December 10 delivery

December 10 server delivery: integrate the user's local server/editor commits
through `bb0f596b5` with delivered CI repairs at `fed89c495`, preserving both
histories. The merge has no conflicts. Check the merged versions, classifier
regressions and browser-test registration before develop delivery; require both
develop workflows before advancing to main. These application changes select
both main Build and Build Images. Require their complete successful results
before staging admission; no recovery or deployment is implied by the merge.

The merged timing guard found that the newly registered Comment spec was absent
from its independent case-work table. A focused three-repeat browser run passed
on the combined source, measured a maximum of 5.724 seconds, and confirmed owned
browser removal. Its table entry retains local source/report provenance while
preserving the 20-second scheduling estimate. Rerun the timing and repository
checks before committing and synchronizing both develop references.
The fresh combined production build, all three Comment observations, all 20
timing/registration checks, repository policy and formatting passed. The prior
277 classifier regressions also passed on these unchanged classifier files.

December 10 local-delivery follow-up: the successful immutable pre-push check
for `7c6c5e977` was followed by a failed ad hoc audit launcher after the shared
checkout switched to older `develop` at `d16f98659`. The tested snapshot remains
valid for its original inputs, but the audit never started and nothing was
pushed. The minimal repair is `scripts/ci/validate-commit.mjs`: bootstrap a
dedicated detached checkout, then run the existing profile and audits entirely
from it. It contains no promotion or deployment logic. The implementation and
local Git regressions are being validated; do not treat them as a passed final
source gate. See the owning clean-local-source-checks document for its contract.

The initial implementation subsequently passed its complete local launcher on
`c176c8716` in 9m19s. A further code review found two bounded gaps: command
exceptions could lose partial audit output, and `NODE_PATH` was not rejected
alongside Node preloads. The review now uses the existing streaming command log
instead of duplicate success-only stdout/stderr files, keeps the raw Rust JSON
for the existing policy validator, and rejects both ambient module mechanisms.
The focused review regressions and native logging/cancellation tests passed;
these later local changes still need the exact-commit pre-push gate before any
future push. The earlier complete profile remains evidence for `c176c8716` only.

A second local review reproduced two more boundaries: inherited sparse checkout
could silently omit files from the dedicated worktree, and a summary-write error
could hide the primary failure and skip signal-handler removal. Checkout creation
now explicitly requests a complete tree without changing host settings. Failure
handling preserves the original cause, releases signal handlers, and rejects a
run whose final passed summary cannot be persisted. All 16 launcher regressions,
repository policy, test-style, structure and scoped formatting checks passed.
The final committed-source gate remains required before delivery.

The adjacent inner-profile repair uses one final-result writer for the existing
source, process and browser runners. It preserves the primary failure, reports
evidence-write errors separately and rejects missing final evidence. Phase
progress writes remain fail-fast; failed-phase final persistence belongs to the
caller after its existing cleanup. The outer launcher retains the profile's
failure message. All 68 affected local runner tests passed; two existing opt-in
Docker campaigns were skipped. The real-profile regression preserves a Git
preparation failure through a failed final write and confirms owned cleanup.
Repository policy, test-style, structure and scoped formatting checks passed.
These focused results do not replace a final-SHA profile or CI result.

The end-to-end error review also preserves nested/simultaneous failures when
serializing results, carries source-bound child failures through container exit
checks, and retains transport/cleanup context. A foreign-source report cannot
supply the failure attributed to this run. Cleanup becomes primary only without
an earlier failure. Regressions cover combined cleanup/final-write failure and
the outer launcher's own failing summary writer. All 75 local runner tests passed
with two existing opt-in Docker campaigns skipped. Repository policy, formatting,
test-style and structure checks passed. The final committed-source gate is pending;
no CI or cloud operation accompanied this review.

Final local validation uses the reviewed commit, validated ancestor
`c176c8716f96c367b64c85415e0e1f135c502288` as base, and browser shard `7/7`
because the shared browser runner changed. The SHA-bound receipt in the dedicated
validation worktree records the final outcome; the focused counts above remain
historical. This validation does not push, dispatch CI or execute recovery.

The first final-source run on `083d8b3ca` passed source/native, Linux process,
writer settlement and real-store recovery with all 751 recordings preserved.
It stopped before browser cases because preview port 5174 was already in use.
All owned cleanup was confirmed. The local adapter now selects a free loopback
preview port through the existing config override, retaining strict binding and
refusal to reuse other servers. Preserve this failed receipt and require the
corrected commit's complete validation; no unchanged retry or timeout increase.

Source `1c438061daf1c87156b201439b4e9738dd56bae8` passed both develop gates
and main Build/Build Images; authoritative main build `48372969628` passed in
21m55s. No staging qualification or production deployment has started for it.
This checkpoint supersedes older delivery statuses retained below.

Staging remains quarantined after operation `rivet-q-48271827506-1`. Its first
in-place recovery inspection stopped because the original node was absent and
the invocation omitted an existing exit receipt. Read-only Google Cloud checks
confirmed that VM `5414293371897552833` in `europe-central2-c` completed deletion
at `2026-12-09T10:46:29.273446Z`; the current exact-name inventory is empty. The
original operation's saved `WRITER-EXIT.private.json` contains the already
supported `absent-on-ready-node` observation, bound to the exact writer and node
UIDs, from before node retirement. A provider-specific takeover contract is
unnecessary for this installation.

The bounded repair accepts that saved receipt envelope at the maintained CLI
boundary and points missing-node diagnostics at prior evidence. The proof
contract, fresh original-Pod absence check, recording preservation, recovery
approval window and qualification gates remain required. The new deterministic
controls cover bare/wrapped receipts after node loss, a live or changed writer,
changed node, invalid authority and malformed envelopes. Two controls failed
before the reader repair. After repair, six recovery/lifecycle suites passed
253 cases with two existing Linux/optional skips; repository policy, test style
and structure checks passed. The first wider batch selected a stale host Helm
path; the unchanged tests passed with the existing pinned native tools.

At `2026-12-09T19:26:27.721Z`, the repaired reader accepted the real saved
receipt in a read-only check of the exact live staging cluster, original registry,
writer/node identities and fresh original-Pod absence. Evidence is under
`artifacts/local-validation-staging-writer-proof-20261209` and the private
`worker-node-deletion-48271827506-20261209` rollout directory.

The subsequent maintained full read-only inspection passed at
`2026-12-09T19:31:17.944Z` in 26.656s, with the saved receipt supplied explicitly.
It checked the lock, accepted work, native stores and retained data, then wrote a
private plan and snapshot inventorying six workflow-recording rows and 83 object
storage objects. The plan hash is
`1de6478e84605f41a3c75166aacfabf7d1fc13d75fb3e9d5f442a42bc612373c`.
It records `toolingSource.clean:false`, so it remains diagnostic. The failed
installation and lock were preserved; successful inspection is not recovery or
staging reusability.

The following code review found and repaired two adjacent validation gaps:
incomplete/misrouted Pod responses could be mistaken for original-writer absence,
and a bare observation time could be accepted through `Date.parse` coercion.
Only explicit absence or a complete Pod identity is now accepted; valid
replacement Pod identities remain supported. Saved-file envelope checks run
before Git, credential and Kubernetes setup. Negative controls require the
expected rejection boundary, rather than accepting any thrown error. The
review controls reproduced these gaps before repair. Seven recovery/lifecycle
suites subsequently passed 295 cases with two existing platform/optional skips.
Repository policy, test-style, formatting and structure checks also passed.
The two Git-dependent checks initially hit the sandbox account's ownership
guard; both passed under the normal checkout owner without a Git policy change.
Evidence: `artifacts/local-validation-staging-writer-review-20261209`.

Next prepare a clean validated source commit and regenerate the read-only plan
from that exact source; review its fresh lock, accepted-work, store and data
evidence before a bounded recovery approval. The repair remains local and
uncommitted. No CI, recovery execution, qualification or deployment was started
under the review authorization. Keep the final-commit local gate before any
future push and the existing clean-source/approval checks before recovery
execution. Preserve unrelated working-tree changes.

**Earlier checkpoint — December 9 (superseded above):** the user authorized implementation of the
[evidence-sized CI design](#december-9-evidence-sized-ci-review), with local gates
before CI and no deployment. The unpublished combined Kind journey was restored
to its prior version; the useful finalizer repair is retained. The implementation
and coverage map are in [CI integration and staging acceptance](ci-evidence-contracts.md).
Component evidence and staging acceptance now have distinct contracts, including
the oldest supported browser and staged schema proof. The stopped validation
status and latest unvalidated changes are recorded immediately below; historical
successful checks do not certify this changed working tree.

### December 9 source-acquisition simplification

The final local repair at `0d88959d1` reached develop. Verify Studio Server
[`48357423913`](https://github.com/valerypopoff/rivet2.0/actions/runs/48357423913)
failed before tests: the blobless fetch succeeded, then checkout's deferred
content download hit the existing low-speed guard. Its aggregate failure is
downstream of that single checkout failure. Build's identical source job passed;
the logs do not identify the underlying remote/network stall.

The approved bounded refactor removes the source job's blob filter and sparse
projection, plus the local adapter's matching exclusion list/setup. It uses the
pinned action's ordinary complete-tree, depth-one fetch and built-in retries.
Preserve the existing transfer and outer deadlines, credential cleanup and every
verification command. Tree-only classification fetches and unrelated workflows
are outside this change. No custom retry layer, workflow merger or new lane is
needed. The tradeoff is downloading the five tracked desktop sidecars too.

Both focused regressions failed before the repair at their intended boundaries:
the real-Git checkout omitted a tracked sidecar, and policy accepted deferred
downloads. Implementation is complete. Focused policy/adapter checks passed
75 tests with two existing opt-in Docker cases skipped; formatting and workflow
lint passed. Require final committed-source pre-push validation against full base
`0d88959d147562e7baecac69e3863b0ccd830f9a` with browser shard `7/7`; record its
SHA-bound summary separately. Stop before CI and deployment, report exact
outcomes, and retain failed evidence.

### December 9 develop failure follow-up (earlier repair)

Both develop runs for `b3c6cc05a` completed unsuccessfully. Build
[`48339164700`](https://github.com/valerypopoff/rivet2.0/actions/runs/48339164700)
rejected the readiness compiler test's source reads. The
[policy/compiler repair](clean-local-source-checks.md) is implemented but
unvalidated. Verify Studio Server
[`48339164769`](https://github.com/valerypopoff/rivet2.0/actions/runs/48339164769)
also failed independently: API shard 1/4 passed 421 of 425 cases. Two deadline
assertions saw `1999` rather than `2000`; two async-workflow cases failed in MinIO
cleanup because native process-group settlement was unconfirmed. The process
and storage-writer steps after that shard did not run.

The follow-up repair is implemented, **not yet tested**:

- Exact-budget tests use an integer synthetic clock. Separate fractional and
  sub-millisecond cases require downward allocation and rejection of late
  replies; no cleanup deadline or ownership requirement is relaxed.
- `killAfterMs` controls escalation only. Native settlement retains the existing
  five-second ceiling, clipped to the original command's remaining allowance.
  An exhausted allowance still sends the owned kill but cannot certify exit.
- Per-command diagnostics distinguish inspection timeout, live groups, unreadable
  or malformed procfs, and signalling failure. Safe codes/timings accompany the
  original error; shared or frozen cancellation reasons are not modified.
- Deterministic controls and the real Linux child/procfs/storage-helper boundary
  are registered in local source and compiled coverage. Synthetic Docker replies
  isolate this native boundary; the existing real cold PostgreSQL/MinIO stage
  remains required. No additional Kubernetes rehearsal is introduced.

The subsequent code review keeps deadline allocation in the settlement helper,
removing duplicate budget arithmetic from the command runner. An `ESRCH` result
from signalling the exact owned group proves that group is already absent and
does not trigger a scan of unrelated processes; permission errors still fail.
The native regression now retains a real descendant until the owned group is
killed, so this shortcut cannot bypass its delayed/unreadable inspection cases.
Setup and cleanup share that test's absolute deadline and cancellation scope.
Diagnostic callback failures cannot mask a nonzero command exit, the original
cancellation reason or a failed shutdown proof. Added controls cover these
boundaries and fractional settlement budgets. This review remains unvalidated.

The adjacent-boundary audit additionally tightens these gaps found in code:

- Direct maintenance-adapter shutdown consumers now check elapsed execution and
  shutdown deadlines even when a timer callback is late. The shared tree observer
  also rejects late success for direct callers. No timeout restarts its grace.
- Local source, browser and process commands share the existing local runner's
  phase-deadline admission. It checks before dispatch and after completion, so
  callback scheduling alone cannot turn an expired phase into a pass.
- Logging composes with the caller's output observer instead of discarding it;
  later child errors cannot overwrite the first output/observer failure.
- Diagnostic reads reject late acknowledgements and preserve the cleanup
  reserve, with fixed error metadata and safe process-settlement detail.
- Compiled storage admission requires both readiness and native-cleanup
  witnesses. Cleanup-only output cannot stand in for the original readiness gate.

Each correction has a regression in the existing owning suite. These changes
are implemented but have not run local checks; no CI or deployment was started.

Next, only after authorization: run focused policy/compiler, API type/deadline,
native-settlement and registration checks; complete root `test:style` before
concurrent runtime consumers; then run the final committed-source pre-push and
packaged gates. Require the native cleanup witnesses in both source and compiled
logs, followed by actual cold-store cleanup. Only then push to develop and require
both complete workflow gates before main. The current instruction stops before
local checks: no new pass, commit, CI run or deployment is claimed.

**Historical checkpoint — December 8, source `4fa4e2d11b41d0c08a7e7d592721539c20fbd84f`:**

Main [Build Images `48005317381/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/48005317381)
passed its published-actor lifecycle, HA scenarios, physical cleanup, aggregate
gate and promotion. The single subsequent staging qualification
[`48014935829/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/48014935829)
failed during predecessor installation. At `2026-12-08T08:04:29Z`, Kubernetes
preempted its exact actor Pod for a system-critical `kube-dns` Pod. Normal
settlement then failed through that lost actor. Admission was closed; publication
and production were skipped. The failed qualification remains failed.

The old successful staging run `47896587324/1` and this run both have
`retainedApplication.bootstrap=true` and the same actor resource requests,
termination grace and autoscaler eviction annotation. A warm/cold difference or
reduced actor resources does not explain the failure. In the intervening source
range, application packages and the Helm chart are unchanged; the coordinator's
only change adds NetworkPolicy permission. The previously latent runner hazard
is now demonstrated. The connected main proof runs the actor as a Docker
container outside Kind, rather than as the hosted Kubernetes Job.

**Active step: [R6.6 evidence-sized CI review](#december-9-evidence-sized-ci-review).**
Source `e684bb28c` was delivered through develop/main; its component proofs
passed, but canonical validation and promotion were skipped. The finalizer
repair `36838dca1` and subsequent consolidation `ecd9ae93a` are local, unpublished
commits. The former passed its complete local profile; the latter has focused
regressions but its final local profile was stopped at the user's request and
its real combined Kubernetes/browser path was not run. Neither is a qualified
release. Do not restart that campaign merely because it was previously planned.
Latest preserved observation (`08:21:35Z`): the original actor is absent, its
exact node is still Ready, and the partial staging installation is not verified
reusable. Production was last independently checked unchanged at Helm revision
103, manifest `551c7693...`, with six Ready Pods. These are timestamped observations,
not fresh admission or complete production acceptance. Refresh them before any
operational action. The one-attempt staging scope is consumed; its old activation
window cannot be renewed by editing a receipt.

R6.6 controls the next implementation and validation sequence where older
checkpoints conflict. Historical results below remain evidence, not instructions
to repeat completed gates. Existing local/develop/main results must not be
credited to changed implementation without the applicable final-source checks.

**Historical checkpoint — source `d9717eaf74f6ed1e32681115a7a393a0e4cb0448`:**

The bounded browser/gate repairs passed the final committed-source pre-push
profile (`artifacts/local-ci/ha-required-source-01`, 13m56s), including all 66
storage-lifecycle tests, the compiled Linux writer, the real
751-recording/three-owner fixture and 101 browser cases. The required source
job's actual output includes the new ownership, release-identity, partial-setup,
cleanup and deadline regressions. Independent cleanup passed.

Develop Build `47870115630/1` and Verify Studio Server `47870115057/1` passed.
The same source advanced to main: Build `47873744222/1` and the ordinary full
[Build Images `47875777921/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47875777921)
passed. All 42 jobs completed (38 successful and four expected skips). The
ordinary full HA browser, pinned-oldest browser, compact retained lifecycle,
lease-loss and lost-acknowledgement scenarios passed their existing artifact
validators. Accepted work settled; all 12 owned Kind nodes were removed.
The candidate, actor, promoted manifest and three-scenario evidence were
independently bound to this exact source/run/attempt. Evidence:
`.data/writer-settlement/d971-main-verified.json`, `d971-upgrade-verified.json`,
`d971-recovery-verified.json` and `main-d971-passed.json`.

**Historical active step, superseded by R6.6: R6.4 step 5 / phase 6, prevent the known network/observer recurrence before any new production attempt. The original interrupted rollout cleanup is complete and independently verified.**
The single approved staging qualification and its independent checks passed on
December 8 local time (December 7 UTC). It cannot certify the changed controller
and observer tooling: after the new local/develop/main gates, obtain one fresh,
separately budget-approved staging qualification before production preflight.
The user approved the reviewed, 90-minute legacy staging recovery. It completed at
`2026-12-07T18:45:46.079Z` after 15m27s, within that window. The namespace
`rivet-staging-main-7d030b114`, UID `2974206a-f56f-4aa1-baba-324474484656`,
its three disks/PVs/attachments, three zonal NEGs and dedicated backend/health
check are verified absent. The retained application record and exact original
lock are absent. The original failed registry/evidence remain unchanged;
production's six Pods, installed release and shared Gateway/URL map are healthy
and preserved. The independent closure receipt verifies staging reusability.
It does not qualify a release or authorize production deployment.

The bounded read-only review and inspector repair are complete locally:

1. The generation-pinned original actor archive and three selected report hashes
   match the preserved receipts. Its seed identity, background accepted work and
   12 continuity correlations establish the three projects' original ownership.
   The live authenticated tree, PostgreSQL and prior complete catalog agree.
   All 218 objects are accounted for by database references, 75 current and 14
   predecessor frontend assets, and the two exact export objects. The restored
   bundle and object archive share the original SHA-256. The six changing tables
   contain maintenance/scans, installation-scoped monitoring and current owned
   Pod heartbeats; both new findings identify those same two export objects.
   Other application row hashes are unchanged. The old journal still lacks
   `fixtureCreations` and modern frozen provenance. Its over-limit history tables
   remain a manual review case, never reconstructed automatic reset authority.
2. All 102 persistent namespace object UIDs match the prior complete inventory;
   four current Events concern those same reviewed objects. The three disk/PV/
   attachment chains, three zonal NEGs, dedicated backend service and health
   check are identified. Kubernetes reports the referenced nodes Ready, while
   Compute GET/list does not expose them in this Autopilot cluster. The earlier
   404 observation therefore does not prove a stale or absent node. Do not mutate
   nodes directly. Require normal controller cleanup and exact disk/attachment/
   network-child absence; preserve shared Gateway identity and unrelated routes.
3. The reader now accepts omitted item kinds only inside verified PodList and
   HTTPRouteList envelopes. All namespace/UID/owner/deletion/volume checks remain.
   The failing-before control and all 30 quarantine tests pass, including wrong
   types, incomplete lists, foreign namespace, missing UID, replacement owner and
   direct-controller checks. A live raw-list read passed without the temporary
   individual-Pod-GET workaround. This inspection-only repair does not change the
   already qualified application images. It is not yet pushed.
4. The approved private review is `after-main-d971/RECOVERY-REVIEW-v2.md`, with
   its exact native/provider identities and evidence hashes in
   `manual-reset-review-v2.private.json`. The recovery followed that sequence:
   route withdrawal and its existing 60-second propagation observation;
   retirement of all three original writer owners; normal application Pod exit;
   final stable database/object/restore reads; guarded namespace deletion;
   independent physical/shared/production checks; exact record and lock removal.
   A one-shot inspection Pod used a read-only restore-volume mount and no service
   account token, then was removed. No workflow was replayed. Autopilot removed
   an empty node after writer exit: a late readiness lookup failed, and the
   earlier recorded proof of writer absence while that exact node was Ready
   resolved it without repeating any shutdown mutation.

The exact successful main packet is prepared at
`artifacts/release-20261207-d9717eaf-staging-01/RELEASE-PACKET.private.json`
from a clean detached checkout of `d9717eaf7`. Both application and tooling
come from `47875777921/1`; no images were rebuilt. Packet digest:
`sha256:9a030567e642ebd0ee64cb39830314dbd918e47eb5050b2a4c586314b4dd536d`.
The updated private read-only installation adapter binds the latest actual
staging attempt (`47573970450/1`) and its verified recovery. Its closure
validation rejects eight altered-evidence cases; the existing Windows
ownership/capacity suite passes 16 cases. Live draft/closure validation passed
against the latest failed staging run, recovered namespace, production and
registry publication. Current startup quota fits; the full overlap ceiling is
planning information, not an upfront allocation requirement. The unsigned
review is `STAGING-REVIEW.md` in the new operation directory: one staging-only
attempt, at most $30 and two hours of testing, with a four-hour cleanup window.
The user approved those terms. The full proposed preflight, installation
adoption and final preflight passed; the frozen scope is
`ad0bb954a82c0034fd3baee10bdf6628513f21d12a672f7ccd22898b531e6340`.
The operator dispatched exactly one
[staging run `47896587324/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47896587324)
at source `d9717eaf7`, using main build `47875777921/1` and
`deploy_production=false`. Its cleanup deadline is `2026-12-07T22:51:23Z`.
The existing journal/run completed; its result is below. Do not redispatch.
The reset approval does not replace that source/run/budget/window approval.

Private read-only receipts are in
`artifacts/recovery-plan-47573970450-20261206/after-main-d971/`.
Recovery execution and independent closure evidence are in its
`approved-execution/` child, including `recovery-summary.private.json`.

**Staging result — `47896587324/1`: passed.** All three required jobs passed;
quota-only and production-deployment jobs were correctly skipped. The exact
published manifest is
`sha256:fd1b63ba8e59f45efa08f216c69aacbd286fef26adce912bc7e732ed75620342`.
The digest-verified result/publication artifacts pass the existing publication,
provider-declaration and original-operation receipt validators. The application
images still come from main `47875777921/1`, source `d9717eaf7`; no rebuild or
replacement run was used. The provider report records 3,480 traffic samples,
zero failed requests, 15 completed continuity requests, original recording/no-
duplicate checks and three accepted execution owners. Its upgrade observation
took 55m52s. The operator completed at `2026-12-07T20:19:24.461Z`, within the
approved two-hour test/four-hour cleanup windows; the $30 admission cap remained
configured. This is not a claim about the final cloud invoice.

Independent live verification at `2026-12-07T20:19:29.543Z` confirms accepted
work settled, verified test-data cleanup, the retained application idle without
an owner, all nine retained Pods Ready on the expected images, no runner Pod or
Job, no temporary handoff Kubernetes resources and no cloud operation lock.
Both admission controls were freshly read as closed. The shared Gateway and
production's six healthy Pods/original installed manifest are preserved.
The current namespace UID is `a4a67ab7-346e-4666-b4ad-1b1704f36b60` and retained
application UID is `9d7a8e18-813c-40bf-8972-b363298c666b`; do not reuse the old
recovery's namespace UID. Evidence:
`.data/writer-settlement/staging-47896587324-verified.json`, the two checksum-
verified ZIPs alongside it, and the operation's
`operator/LIVE-FINAL-VERIFIED.private.json` / `OPERATOR-COMPLETED.private.json`.

The user approved protected production preflight and deployment of this exact
qualified release on December 8 local time. The one-shot dispatch was
acknowledged at `2026-12-07T20:22:53.560Z` and bound to
[production run `47910709742/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47910709742).
It used `qualified_publication_run_id=47896587324`, `deploy_production=true`
and the existing mandatory live preflight before rollout. Build, staging and
publication jobs were skipped. Before dispatch, the selected artifacts were
revalidated, no competing release was active, main and the clean qualified
checkout still matched `d9717eaf7`, and production retained its original
manifest and six healthy Pods. The job failed in the data-access preflight
before backup or workload mutation. The installed private backup bundle
(`65d4b190f79ed032a035d4237c07cb66020517d3aabc214164a2259aba8cf7c4`)
embeds migration definitions only through schema 23. The actual installed and
candidate schemas are both 25; the two extra database migration checksums
match the reviewed `structured-workflow-events` and `workflow-event-run-results`
definitions exactly. This is stale recovery tooling, not an application update
failure. The successful staging qualification remains valid.

Independent verification at `2026-12-07T20:30:10.515Z` confirms the original
installed manifest and all six original Pod identities/images remain unchanged
and healthy. The failed run's generation-pinned private error/access/transition
receipts are preserved; the per-operation deployment replay fence remains.
No retry or fence removal has been attempted.

Follow the existing [private-adapter repair contract](deployment-operations.md#implementing-and-preparing-the-private-adapter):

1. Rebuild the private backup/recovery bundle against the actual installed
   schema and review adjacent restore/object-inventory/acceptance dependencies.
   Do not merely accept unknown migrations or delete the schema assertion.
2. Verify schema-25 data and recording coverage, backup/restore behavior and
   original observer/guard closure with the existing focused checks. Publish
   a new immutable private installation bundle and review the protected pointer;
   preserve values/settings, application images and the failed attempt's binding.
3. Run a fresh protected production-only **read-only preflight** selecting
   `47896587324`, and verify real database/storage access and owned-process closure.
4. Resolve the failed attempt's exact replay fence through the existing reviewed
   recovery path before any separately authorized new production apply. Reuse
   the same qualified images if the repair remains private-adapter-only; no
   application rebuild or repeated staging qualification is then required.

If diagnosis requires application or qualified-source changes, return to their
applicable delivery gates; do not widen the private-adapter exception.

The user approved this adapter-only repair and subsequent gated production
deployment. The repaired private bundle is built from exact installed source
`acec7e447a42cffebb04c186f2573e6109f270b1`; it covers 47 tables, including both
schema-24/25 tables. Its real PostgreSQL dump/restore passed with a 137,962,360-byte
archive, exact new-table values, all table counts, object references, read-only
source capture, unrelated sentinels and owned-container cleanup. Controls reject
the old schema-23 bundle, an altered checksum and an unknown future migration.
The initial local comparison helper misread psql's JSON envelope; that helper was
corrected, and the unchanged adapter passed the complete rerun. All six developer
containers were preserved.

The immutable installation is
`sha256:32f8fb4adede2dcdb74c38fabeaadde2f4da0258de81f807da3ad6800a7ea7ba`,
with backup adapter
`sha256:5e3fabddb82583f993dc4b95dac9f4a016f5ad3ec768dd126b38249ab0c5de18`.
Only the backup adapter and its checksum changed; values, acceptance and recording
coordination were preserved. Its generation-pinned object was uploaded and read
back, and the protected production pointer was acknowledged at `20:36:54Z`.
The staging configuration remains unchanged. The authoritative configuration
baseline is now the repair's `CONFIGURATIONS-PUBLISHED.private.json`, not the
earlier preparation file.

[Read-only production preflight `47913573094/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47913573094)
passed. Its checksum-verified summary and generation-pinned private receipts
confirm the new adapter, schema-25 migration history, real database/storage
access, settled recording coordination and zero workload/data writes. The
original failed apply's evidence inventory and unchanged production were
verified before deleting only its exact lock generation `1796675120460213`;
the closure receipt is preserved locally and in immutable cloud evidence.

[Production apply `47914746225/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47914746225)
was dispatched once at `2026-12-07T20:43:49.828Z`. It selected the unchanged
qualified publication `47896587324` and repaired installation; staging, image
build and publication jobs were skipped. Fresh preflight and the real production
backup/restore passed: schema 25, a 118,198,593-byte archive, exact restored schema
and zero source SQL writes. Baseline acceptance passed and the handoff began.

The run failed at `21:08Z` during provider observation in the proxy handoff.
Its private cause chain records a Google HTTPS connection `ETIMEDOUT` and an
unavailable IPv6 route. This is separate from the repaired adapter. The original
installed manifest remains `551c7693...`, Helm revision 103 is deployed, and no
backend/execution owner was replaced. Four temporary candidate proxies now serve
traffic; four original-proxy replicas and the original application owners remain.
Public `/readyz` returns 200 through the bridge. Independent Compute reads find
both proxy pools healthy: four endpoints each across three zones, with the
required 360-second drain configuration.

Preserve the original journal UID `8d91c87d-5dfd-4015-bdff-7203db0bc20c` and
token `5749edcc-4cc8-4090-b931-8c2efb46128b`: phase `preflight`, empty `completed`,
proxy continuity `creating`, policy/bridge mutations recorded. The live journal,
six created resource identities and backend observations are captured in
`production/FAILED-HANDOFF.private.json`, SHA-256
`096d1098fab8794a104e5407e67eba059c34b0ddffd50945cbb9a968009ae328`.
Do not delete the serving bridge, clear this operation's fence or start another
fresh apply. Next is a bounded original-operation recovery review using the
documented `--resume-ha` path, retaining the original values, checkpoint and
acceptance/recording evidence. Verify the qualified recovery runtime and current
resource identities first. An ended observer or missing receipt cannot be
replaced by replaying its original executions. No recovery has been executed.

The user authorized verification and continuation of this existing operation,
explicitly excluding a new deployment. Fresh read-only checks on December 8
confirmed the original journal UID/token and all six handoff resource UIDs.
Both proxy pools have four healthy endpoints across three zones, retain their
360-second drain configuration, and public readiness returns 200 through the
bridge. The new handoff snapshot has SHA-256
`221ca9a85c4256c85a5f0530bf1c1357d28504b1ef6b3e3e86012d03380623cb`.

Recovery review identified an independent acceptance blocker. The original
operation is `2dac4151-e313-4817-a2ad-db15c9d839ad`. Its durable observer readiness
identifies process 4999; the failed GitHub job explicitly terminated that process
at `2026-12-07T21:08:21Z`. A fresh, complete listing of the operation's cloud
evidence has fixture/readiness records but no `terminal.json` or completed
response/recording-verification receipt. The job has no GitHub artifacts. The
adapter writes per-request events only to its live observer directory, outside
the deployment artifact tree; the wrapper's final archive covers the deployment
artifact tree, not that observer directory. Thus restored backup data and healthy
proxies alone cannot establish the original caller's complete response.

Before any resume mutation, finish read-only settlement checks against the exact
original fixture, preserve their result separately from response continuity, and
resolve this missing-evidence boundary through an explicitly reviewed recovery
decision. Do not recreate the observer's terminal acknowledgement, substitute
recordings for caller receipts, seed replacement requests, or mark production
acceptance passed. Preserve the original operation fence and serving bridge.
The supported exact-token infrastructure recovery is necessary but is not by
itself proof that the ended acceptance observer can satisfy the remaining gate.
The user separately approved reading the production authentication secret only
to query the original fixture's existing recording statuses. The initial read
timed out; one smaller, bounded diagnostic read also timed out on page 1 before
returning any records. Settlement is therefore unconfirmed, not failed or
passed. No workflow POST or recovery mutation was attempted. At
`2026-12-07T21:17:01Z`, all 13 Pods remained Ready, the original journal was still
in the same phase, and public readiness remained 200 through the bridge.

### R6.4 recovery reassessment — confirmed NetworkPolicy boundary

This supersedes the earlier interpretation that healthy proxy pools/public
readiness establish healthy application access. Read-only diagnostics on
December 8 local time established two independent defects in addition to the
Google observation failure:

- **The bridge cannot reach production's backend or web service.** The one
  installed NetworkPolicy, `rivet-private-control-and-web`, UID
  `cdbc851b-1eac-410a-9346-bfec2d5b6e5a`, selects backend/web Pods and permits
  ingress only from same-namespace Pods with both
  `app.kubernetes.io/name=rivet` and `app.kubernetes.io/instance=rivet`.
  `buildProxyBridge()` deliberately gives the bridge its own instance label,
  `rivet-pc-e2526bb206`, retaining component `proxy-bridge` and the original
  operation-token label. It therefore fails this production policy. There is
  no second installed NetworkPolicy granting it ingress.
- **The missing observer acknowledgement is a real evidence gap.** Detachment
  did not move the observer off the ephemeral GitHub worker. The worker killed
  PID 4999, exactly matching its durable readiness receipt. Per-request starts
  and completed response hashes were appended only to local `events.ndjson`;
  the private store's `observers/` sibling was outside the deployment artifact
  archive. Cloud evidence contains readiness/fixture ownership, but no terminal
  or per-request completion record. Do not assume the observer had no failures
  before termination, or that persisted recordings prove responses reached it.

The transport comparison used the original one-record listing with both the
original helper headers and the real adapter's cookie/bearer/intent headers.
Public DNS/TCP/TLS succeeded in tens of milliseconds; neither public nor direct
verified-Gateway requests received response headers before their bounded
deadlines. Matching bridge access logs recorded client-aborted requests (499).
This is not evidence of a slow recording SQL query or a missing auth header.
Public `/readyz` reported `profile=execution`: that tier is outside the blocking
policy. Backend Pod readiness instead checks its supervisor on 21890, not API
port 8080. API-server-to-Pod probes also encounter the policy and cannot by
themselves diagnose backend process health.

The decisive matched check at `2026-12-07T21:21:35Z` sent only unauthenticated
HEAD requests from existing Pods. The original proxy reached backend `/readyz`
and the web root with HTTP 200 in approximately 31 ms each. The original bridge
Pod timed out connecting to both at two seconds. Its Pod UID, the original
proxy UID, Service endpoint identities and NetworkPolicy UID were checked.
No workload was executed and no production resource was changed. Private
evidence is under the existing repair's `production/` directory:
`TRANSPORT-DIAGNOSIS-*.private.json`, `RUNTIME-*.private.json`/logs and
`NETWORK-POLICY-*.private.json`.

The user then reported the production page returning 500. A fresh,
unauthenticated GET of `/` at `2026-12-07T21:31:40Z` returned HTTP 500 after
60.2 seconds, with `X-Rivet-Continuity-Serving: bridge`. Bridge logs also show
an upstream connection timeout, `auth request unexpected status: 504`, and
the resulting root-page 500. The web/API request waits on the backend login
subrequest, which is blocked by the same policy. This is an active public
UI/API availability incident, not merely an incomplete qualification receipt.
Restore application access as the immediate priority; execution readiness
must not be described as overall production health. Evidence:
`production/PUBLIC-ERROR-*.private.json`. No production change was made by this
confirmation.

**Network access repair applied — December 8 local time.** The user explicitly
authorized applying the narrow permission and verifying production without
starting a deployment. Five local tests passed for exact scope, ownership loss,
foreign-name rejection, lost-create acknowledgement and retaining an incomplete
rollout. The live pre-write review verified the original cloud fence, journal,
namespace, route, all six handoff resources, source template and installed
manifest. The unchanged qualified journal helper claimed and released only the
original operation's lease. It did not advance its phase or mark it complete.

Created NetworkPolicy `rivet-pc-e2526bb206-access`, UID
`b966ed1b-c9db-4abb-b0bc-b77eb7ae7b34`, with the reviewed selector/ports and
repair-runner annotation `7ee6be48-94a5-45db-b3ea-ba609a465899`. The original
NetworkPolicy, traffic route, application images, HPA and serving resources were
not changed. Its intent/ack/result receipts are private locally and under the
original cloud operation's `access-repair/` prefix. Keep this permission while
the bridge serves; removing it now would recreate the outage.

Public verification at `2026-12-07T21:35:23Z` passed: unauthenticated home 200
(162 ms), signed-in home 200 (185 ms), API config 200 (150 ms), and execution
readiness 200. All four pages of the original fixture returned 373 succeeded
recordings with 373 unique correlation IDs. The existing published application's
401 sign-in response matched its original configured behavior. A headless
authenticated browser loaded the workflow library with no page errors or 5xx
responses; browser writes were blocked, and no workflow was executed. Recording
contents and lost original caller acknowledgements remain unverified. The
original journal still has the same UID and phase `preflight`; this restores
availability, not release qualification. Evidence:
`production/ACCESS-REPAIR-7ee6be48-94a5-45db-b3ea-ba609a465899-*`,
`ACCESS-VERIFIED-*.private.json` and `ACCESS-RESTORED-*.private.png`.

**Next safe step completed — original recording files verified.** At
`2026-12-07T21:39:02Z`, all 373 original recording files were fetched read-only
through the restored public API and decoded with the existing Core recording
reader. Their exact byte counts match stored metadata; original project,
publication, graph and endpoint identities match. Each contains the expected
synthetic request and one successful graph completion with the full expected
output. Request IDs and correlation IDs are unique; all 15 five-minute
recordings passed. No workflow, cleanup or deployment was invoked.

The first focused read stopped on a verifier assumption: it expected recorded
HTTP input to have type `string`. The actual execution route records the parsed
HTTP body as `any`, then GraphInput coerces it to the graph's declared string.
Source inspection confirmed that contract; the verifier was corrected with a
matching local regression and retained strict content/identity/completion
checks. All four focused verifier tests passed. This was a diagnostic-helper
defect, not failed application execution or damaged recording data.

The final verification receipt is
`production/ORIGINAL-RECORDING-FILES-1796679522392.private.json`, SHA-256
`534c1e37415ae8eccf50c452ea1e03c13d832b8bf74621c5c3cb3c6e7896b61b`.
It is also preserved under the original private cloud operation's
`recovery/original-recording-verification.json/<sha256>`, generation
`1796679570693602`; the original cloud fence was verified before upload.
Fresh sampling at `21:39:36Z` found zero active runs in all three original
backend/execution Pods, unchanged identities, original installed manifest and
Helm revision 103, and the original journal still at `preflight`. The temporary
network permission remains in place.

This closes the stored-recording integrity check. It does **not** reconstruct
the killed observer's HTTP response acknowledgements, establish its complete
admitted-request count, or grant synthetic-fixture deletion/forward-deployment
authority. The next action is a concrete reviewed disposition of the same
unfinished operation, not another qualification attempt or blind `--resume-ha`.

**Reassessment of the recovery assumptions:**

- The absence of a terminal receipt was rechecked against the complete cloud
  object-name/size inventory, before filtering which payloads to download. The
  first diagnostic reader filtered out files over 64 KiB too early. That reader
  is corrected: exactly six observer objects exist, none oversized, and none is
  a terminal, event-log or completed-response receipt. Do not infer absence from
  a payload-size filter in future evidence checks.
- There is a safe observation route before the access repair. A temporary,
  loopback-only Kubernetes port-forward to the exact original proxy read the
  original fixture's status metadata in 3.3 seconds and closed afterward. At
  `2026-12-07T21:25:53Z` the complete four-page result contained 373 succeeded
  recordings and 373 unique correlation IDs; 15 have recorded durations of at
  least 300 seconds. No recording contents were read. Nonzero declared recording
  sizes do not prove object readability, full bytes or receipt by the caller.
  Evidence: `production/SOURCE-PROXY-READ-*.private.json`, SHA-256
  `71d69073f2c45671f7fc1f12fa7fc0caeb05cbd07db4614b1e5163c651de8fde`.
- At `2026-12-07T21:26:39Z`, fresh metrics from the original backend and both
  execution Pods each reported zero active runs; their UIDs were checked before
  and after sampling. This is a point-in-time execution observation, not a
  durable no-writer guarantee or permission to delete data. Before cleanup,
  recheck the original producer's absence, exact fixture identity, all relevant
  owners and recording persistence/coordination separately.
- The original journal UID, token and resourceVersion remain unchanged, its
  lease is expired, `completed` is empty, no execution-pool transition exists,
  and Helm remains revision 103 on the original manifest. Its proxy phase is
  still `creating` **although the bridge route mutation is recorded and serving**.
  Recovery must reconcile the live route with that original mutation intent;
  neither the phase name nor a failed command proves a write did not occur.
  The original cloud fence is also unchanged: generation `1796676347832267`,
  bytes SHA-256 `d34f5782df652f85afd47e33d2dac3abb2f3309a10e216452caa5ff5affb527c`,
  with the original qualified operation and manifest identity. The checked
  journal/continuity/recovery library files still match qualified source
  `d9717eaf7`; this does not certify a new operator controller that has not yet
  been written or tested.
- The unchanged production NetworkPolicy still rejects all four bridge source
  selectors and allows the original proxies. The proposed policy selects exactly
  the four existing bridge Pods as sources and the backend/web Pods as targets.
  That selector audit is not a live test of the unapplied permission. Recheck
  all policies (including egress), Pod labels/UIDs, Service endpoints and actual
  connectivity before crediting the repair.
- The actual protected profile is 300 seconds per request, 60 seconds propagation,
  360 seconds backend drain, 420 seconds proxy preStop and 600 seconds termination
  grace. Use the qualified timing functions; do not add overlapping windows
  blindly or shorten them. The captured source GCPBackendPolicy already has a
  360-second drain; restoration must preserve it. Restore the original proxy
  HPA minimum of 1 only after the full protected handoff has settled, retaining
  its temporary floor of 4 through the required transition.
  The live source proxy Deployment also already has the 420-second preStop and
  600-second termination grace. Returning traffic to it does not require a
  speculative proxy image/template upgrade. These settings and its original
  immutable image must still be checked immediately before restoration.

**Ordered recovery plan; access repair complete, remaining recovery not executed:**

1. **Completed: restore access with the narrowly scoped permission.**
   Keep policy UID `b966ed1b-c9db-4abb-b0bc-b77eb7ae7b34` while the bridge serves.
   The public/browser checks and matched API/web probes from all four original
   bridge Pods passed. Preserve the original baseline NetworkPolicy and the
   operation's journal/fence. Do not rerun policy creation or remove this rule
   as routine cleanup: current public access depends on it. The original
   `PLANNED-ACCESS-REPAIR.private.json` remains an immutable historical proposal;
   the `ACCESS-REPAIR-7ee6be48-94a5-45db-b3ea-ba609a465899-*` receipts are the
   authority for what was actually applied, including its runner annotation.
2. **Prove restored public application access and finish persistence verification.**
   Completed: public home/API, existing web access, authenticated browser,
   all bridge connectivity checks and all 373 original recording files passed.
   Do not repeat them against unchanged state without a reason. Before any
   later cleanup or route change, freshly verify the
   original fixture/revision/publication identity, existing execution ownership,
   terminal statuses, stable recording inventory and downloadable recording
   artifacts under bounded deadlines. Never POST the original workflow again.
   Prove the original producer is gone and no execution for this fixture remains
   active before considering its cleanup; use exact original project/revision
   preconditions and retain the existing evidence before deleting owned data.
   Count what is actually observed; the missing event log means the original
   caller's complete admitted-request count and response acknowledgements are
   unavailable. If access still fails, stop at the first failed hop and diagnose
   it; do not repeat full attempts or merely increase timeouts.
   Any recording-content inspection remains limited to the identified synthetic
   fixture and must be included in the concrete operator authorization; the
   completed status-only read did not authorize or perform those downloads.
3. **Keep the acceptance decision explicit before changing templates.** The
   existing `--resume-ha` continues the original infrastructure operation, but
   the pinned acceptance adapter still requires its original observer's terminal
   receipt. `--acceptance-only` cannot repair an unfinished infrastructure
   operation or recreate that receipt. A replacement observer may establish
   future coverage only; it cannot qualify the lost interval. Preserve
   `47914746225/1` as failed and report server-side settlement separately.
   No standard continuation is approved merely because the access repair works.
   Do not hide this decision inside an adapter rewrite or implement a second
   forward-deployment path as part of the access repair. Returning the same
   application to a healthy baseline and completing an upgrade are different
   outcomes. The current plan recommends the former if the proof remains lost;
   it does not authorize that disposition without the user's review.
4. **Default safe disposition if original response proof remains unavailable:**
   prepare a bounded, separately reviewed return of this _same pre-template
   handoff_ to its original serving configuration. This recovers production
   without installing different application images. Prove the journal still
   has no template/owner transition and the original Helm revision,
   backend/execution UIDs and source proxy pool are unchanged.
   Using UID/resourceVersion/expected-spec guards, return the original public
   route to the healthy source pool; retain both pools and the temporary access
   permission for the existing propagation, protected-request and drain windows.
   Verify original accepted work and bridge connections have settled before
   removing only operation-owned bridge resources. Restore only recorded owned
   HPA/budget/policy changes, then remove the temporary permission by its exact
   UID. Independently verify deletion of associated operation-owned NEGs,
   backend/health-check resources where applicable, and preservation of the
   original/shared Gateway, routes and backend pools. Close the original
   journal/fence only after independent restoration and
   cleanup verification. Mark the disposition aborted/restored, never qualified.
   This pre-template unwind is not currently exposed by the ordinary CLI:
   prepare/test an operation-specific controller using the unchanged qualified
   guarded-write and lease libraries before executing it. Its template/owner
   replacement callbacks must reject invocation. If it requires changing those
   qualified libraries, pause for their normal delivery gates; do not silently
   substitute new tooling. Do not force completion, replay Helm,
   manually discard the journal or start a new deployment.
   The shared `runDeploymentOperation()` requires durable terminal completion
   for a successful return. An access-only pause or a failed read must leave this
   deployment incomplete and release/expire only its owned lease; it must never
   call `complete()` just to make the helper succeed. Test this interruption
   explicitly. The normal proxy return helper also requires candidate-proxy
   readiness and a later handoff phase; it cannot be called blindly on the
   existing `creating` state or used as an already-supported abort mode.
   Continuing toward the candidate instead would require an explicit decision
   about the unrecoverable historical acceptance gap and a reviewed continuation
   contract; it is not an implicit exception to the current required gates.
   **Preparation is implemented, execution is not authorized:** the private
   operation-specific packet is now in
   `artifacts/schema25-adapter-repair-47910709742-20261208/recovery/`.
   `OPERATOR-REVIEW.private.md` records the exact scope and commands. The runner
   defaults to offline validation; live check mode has no mutation capability.
   Execute mode requires a separate matching, time-bounded approval and checks
   the packet's code/dependency hashes before using the original journal token.
   This is not a new generic deployment or rollback entrypoint.
   All 56 current local state-machine, captured-resource, credential-deadline and
   connected localhost HTTP tests pass. The 40 unchanged lease/evidence/request-
   continuity checks also passed during the initial preparation;
   neither production execution nor a full live GKE rehearsal is claimed.
   The saved source Deployment was read directly and its template hash matches
   the original journal. The bridge template is not used to reconstruct it.
   The pre-existing idle `rivet-rivet-ha-execution-next` StatefulSet is protected
   along with the original workloads; its name does not make it recovery-owned.
   The proposed data disposition is now narrower: unpublish only the original
   synthetic endpoint, with project/version preconditions, and retain its project
   and all 373 recording files. This preserves incident evidence and avoids a
   data-deletion/writer-settlement operation. It does not claim pristine test-data
   cleanup. This unpublish is a production write and remains unapproved.
   Recovery reobserves the full 360-second source handoff on every invocation,
   then requires ten continuous seconds with no active bridge requests (idle
   keepalives are not requests). It honors graceful Pod termination and waits
   for UID-bound bridge Pods and identified provider children to disappear.
   A proposed invocation is capped at 20 minutes, including its observations;
   no timeout automatically renews that budget or starts a second attempt.
   Source/public health is checked again before every restoration patch and
   owned-resource removal; a health loss during cleanup stops further writes.
   The existing access permission is removed last. Unknown writes stop for
   inspection; only observed exact effects may be adopted without replay.
   The preparation reassessment reproduced and corrected six gaps before any
   execution: an invented zero-active-run count, label-only Pod discovery,
   deletion ownership changing after intent, approval expiry during the last
   read, coerced approval-window types and order-sensitive route comparison.
   Recording evidence now says only that the original 373 persisted recordings
   are terminal and retained; it is not a global active-work or writer barrier.
   No application/execution owner is retired and no data is deleted by this
   disposition. Bridge request drainage remains independently required.
   Typed complete inventories include owned/captured Pods even after selector
   drift; partial lists and orphan/replaced owners stop cleanup. A fresh
   resource version cannot adopt changed deletion ownership. The API response
   body and the saved unauthenticated web-access status are checked separately.
   Credential input shares the outer deadline, and final diagnostics preserve
   the primary failure even if the local evidence write fails. Full recording
   downloads happen at admission and final verification, without redundant
   downloads between those checks. The reassessment is recorded in the private
   packet's `REASSESSMENT.private.md`; it does not broaden production authority.
   **Fresh read-only admission is blocked (December 8):** the original synthetic
   project returns 404. A bounded, transaction-read-only lookup found no workflow
   row by original ID or original path, while all 373 recording rows remain
   succeeded. Independent reads verified every original recording file against
   its saved byte count/hash, healthy source/public traffic and four healthy
   bridge endpoints with the 360-second drain. The original journal is unchanged.
   Three active bridge requests/connections were observed; no drain was attempted.
   The local Windows credential launcher was repaired to use the installed native
   GKE authentication plugin; 59 local tests pass. Current packet digest is
   `2558343fbe4a9e384f97496299810bb9c027c265a3d2c7876d6d27414d1e7d1d`.
   Do not execute that packet: it still requires a present, published original
   fixture. Next, review an explicitly absent-fixture branch that preserves the
   original recordings and verifies original endpoint/publication absence. Do
   not recreate the fixture, replay its workflows, treat missing data as a passed
   cleanup proof, or replace the failed qualification. No production mutation or
   new deployment occurred during admission. Detailed evidence is in
   `recovery/ADMISSION-REPORT.private.md`.
   **Absent-project revision implemented and locally tested:** the revised
   packet is
   `7ff159cb5d743c7278af8204982b5cc8c22038dca4c78398341cc25cf04186c8`.
   It accepts only the already-absent disposition and removes application
   unpublish/write capability altogether. Before admission, around recording
   inspection and immediately before each workload-changing patch/deletion,
   it requires current, parameterized, repeatable-read/read-only PostgreSQL
   results showing no original project, reused path/endpoint or live publication.
   The reader is bound to the original backend owner/image and checks the Pod
   UID before and after. Query errors and incomplete results never prove absence.
   Historical versions and all 373 recording artifacts are retained. Reappearance
   stops the original operation without touching the new data.
   All 77 local tests pass, including the connected recovery flow and real
   PostgreSQL cases for reused identities, orphan publications, read failure,
   attempted writes and unchanged recording data. The disposable database was
   removed and its absence verified. The existing 20-minute operation, protected
   handoff, graceful drain and original journal/fence remain unchanged. This
   revision made no production reads or writes. Fresh live admission for the
   new packet and separate execution approval are still required; the preceding
   admission result cannot be reused as a pass. See `recovery/OPERATOR-REVIEW.private.md`
   and `recovery/ABSENT-PROJECT-UPDATE.private.md`.
   **Fresh admission passed for this packet:** the authorized read-only run
   completed at `2026-12-07T22:05:05.367Z` (December 8 local time). It verified
   original project/path and live-publication absence, all 373 original recording
   files, source/public health, original release/resource bindings and the
   unchanged journal. Three active bridge requests were observed; no traffic
   handoff, drain or removal was attempted. The exact receipt is
   `recovery/CHECK-1796681076831.private.json`, with the independent before/after
   journal check in `recovery/ADMISSION-SUMMARY-1796681076115.private.json`.
   This closes fresh read-only admission only. The reviewed recovery is ready
   for explicit, bounded execution approval; no production mutation or new
   deployment has been authorized by the read-only request. Its per-write state,
   ownership, absence and health checks still apply. Missing original caller
   evidence still prevents qualifying the interrupted rollout.
   **Approved execution stopped safely before cleanup:** the user approved this
   exact recovery with a 20-minute cap. Authorization
   `be5e15b3-9d47-47b3-9f62-e8403ffe22c1` ran from
   `2026-12-07T22:06:40.555Z`, deadline `22:26:40.555Z`. It completed the protected
   source handoff and acknowledged original route/backend-policy restoration,
   then stopped at `22:17:40Z` (10m59s) when a read-only `kubectl exec` used for
   NGINX bridge activity failed to reach the Kubernetes API within its deadline.
   No deletion was issued. The original journal remains preflight/incomplete;
   its owned lease was released and its cloud fence remains. All six bridge
   resources, four bridge Pods and the extra access policy remain; source HPA
   retains the temporary minimum of four.
   Independent post-stop verification passed: original templates preserved,
   original route/backend policy restored, source/public health good, project
   and endpoint still absent, and all 373 original recording files retain their
   hashes. An authenticated headless browser also passed without JS errors or
   HTTP 5xx. One active bridge request/connection remained at the post-stop
   observation. These results do not qualify the failed rollout or complete
   cleanup. See `recovery/RECOVERY-STOPPED.private.md` and the authorization's
   result/post-verification receipts. No fresh deployment was started.
   Do not blindly retry or extend the expired/consumed execution window. The
   reviewed resume repeats the six-minute protected observation and preserves
   seven-minute proxy preStop, which cannot fit in this window's remaining time.
   Diagnose the remaining connection and control-plane observation timeout
   read-only; retain the existing resources/fence until a reviewed same-operation
   cleanup can be executed in a new explicitly approved window.
   **December 8 read-only diagnosis and local repair:** two bounded diagnostics
   made 36 successful observations (native API GET, kubectl GET/exec, socket
   inventory and public health), with no production writes. The Kubernetes
   timeout did not recur; its underlying network/control-plane cause remains
   unknown. Do not label it an application failure or infer a specific GKE
   tunnel defect. The original journal was unchanged within and across both
   reads. Public home/readiness returned 200.

   The same established client/upstream socket pair remained on bridge Pod
   `qtfst`, whose upstream address matches the original API Service. All four
   counter samples show one non-idle connection there and zero on the other
   three Pods. The original stream's route, client owner and purpose are not
   established. Existing dashboard SSE and debugger WebSocket routes can live
   for a day; that explains why a passive stream is plausible, not why this
   specific connection may be discarded. Aggregate NGINX counters cannot
   distinguish a passive browser stream from unfinished application work.

   Local fixes separate source/public-health observation from bridge activity,
   preserve per-Pod counters/identities and failing-hop diagnostics, and permit
   at most two re-observations after classified read-only Kubernetes transport
   failures. Any missing observation resets the entire stability interval;
   ownership, authorization, data and malformed-response failures stop at once.
   No write retry was added. An active bridge has a one-minute observation
   budget; zero must remain stable for ten seconds and be checked again before
   Deployment withdrawal. Before deletion, the full 600-second Pod grace plus
   a 120-second closure reserve must still fit in the original 20-minute cap.
   The 360-second protected interval and 420-second preStop are unchanged.
   Final local validation passed all 89 tests, including the actual saved stop
   journal, real PostgreSQL, isolated NGINX and owned-container cleanup. Exact
   packet: `5674fd48ac04a7fc41fc2b0ea834a9fc39b0ac43a0616245b9b78cab16739b08`.
   Its private review is `recovery/TIMEOUT-AND-BRIDGE-REVIEW.private.md` under
   the existing adapter-repair artifact directory. Local success does not
   establish that the remaining production connection has drained.

   The revised private packet must be a tooling-only continuation of the
   original approved digest, reconstructing and verifying its unchanged scope.
   It keeps the original journal's plan identity and already acknowledged
   effects; its new digest needs a fresh review/approval. The current stopped
   pre-delete state has a read-only admission path that requires zero bridge
   work before a lease may be claimed. **No recovery was retried and no
   production change or deployment was made during this repair.**

   Next, identify the stream owner without inspecting contents, or observe its
   natural closure. Do not force a browser reload, close a socket, remove the
   bridge, change networking or waive the counter. If closing a specifically
   proven passive connection becomes necessary, review that exact action
   separately. Then require fresh read-only admission of the revised packet,
   including original project absence, all 373 recording hashes and unchanged
   ownership; only afterward request a new 20-minute same-operation window.
   A failed readiness check is a diagnosis result, not permission to retry.
   **Connection attribution follow-up:** read-only browser inspection identifies
   the user's existing Chrome/Val Rivet tab's open workflow-tree EventSource,
   with no WebSocket objects in the dashboard or editor context. This is a
   concrete passive-client candidate, not a proven owner of the old bridge
   socket: the tab's recent streams reconnect roughly every 120 seconds while
   the same bridge tuple persists. Existing bridge logs cover completed
   requests, and backend request logging is disabled. Exact attribution remains
   open; do not infer a live owner or an orphan solely from these observations.
   A separately approved client-only closure of that proven notification stream
   could test causality after unsaved work is preserved; no such closure,
   reload, server write or recovery was executed. If the tuple remains, preserve
   it for orphan/other-owner diagnosis. See the private
   `recovery/CONNECTION-OWNER-REPORT.private.md` for evidence and stop conditions.
   **Approved client-only test completed:** all three open projects were
   preserved in a hash-verified local browser checkpoint. At
   `2026-12-07T22:41:12.538Z`, only the exact workflow-tree notification
   EventSource in the existing Chrome/Val Rivet tab was closed. It remained
   closed on recheck; no page reload, project save, workflow or production
   resource mutation occurred. The original Gateway/proxy/API socket pair
   remained identical in two subsequent read-only observations; `qtfst` still
   has one active connection. Public health passed and the journal was unchanged.
   Thus closing that current browser subscription does not settle the retained
   bridge. Keep recovery blocked; investigate an upstream orphan or another
   owner read-only before proposing any additional closure. Do not escalate to
   a whole-browser, Pod or backend restart. The notification stream remains
   paused. See `recovery/NOTIFICATION-PAUSE-RESULT.private.md` and its receipts.
   **User decision:** the user explicitly accepts losing this one remaining
   request and requests progress to production. Exact client attribution is no
   longer a cleanup prerequisite. The revised private recovery admits only the
   original `qtfst` Pod UID and the two recorded Gateway/proxy/API TCP endpoints,
   with at most one active connection across the bridge. Any additional or
   different active connection still blocks deletion. Use normal protected
   handoff and Pod termination grace, not a forced Pod kill. Record this
   exception in the original journal/evidence; retain all 373 recordings and
   the existing ownership, deadline, health and non-replay requirements.
   This acceptance does not qualify the old failed rollout. Complete cleanup
   and verify the original serving installation first; then apply the required
   protected preflight and recurrence checks to the same qualified images.
   Final state is explicitly aborted-before-templates and unqualified. Fresh
   read-only admission against the frozen packet is required before an approved
   execution; saved observations and passing local tests cannot replace it.
   **Accepted-loss recovery stopped safely (December 8 local time):** all 95 local
   regressions passed, including real PostgreSQL, real NGINX, the saved stopped
   journal and rejection of a different or additional connection. The frozen
   packet is `88b0efa22824ac541c223dbaf5b767fd4cf2db6549749aa58e55933c931e7c1d`.
   Fresh live admission passed with all 373 original recordings and exactly the
   accepted socket pair. The user's instruction to proceed authorized the
   20-minute invocation beginning `2026-12-07T22:48:45.056Z`; it does not authorize
   replay of the failed deployment. Preserve its execution and independent
   closure receipts under the existing private recovery directory. Do not
   interpret recovery completion as a deployment or as fixing the recurrence
   gaps below. Before a new production attempt, resolve the network-policy and
   observer boundaries in step 5 and apply their required validation gates.
   At `2026-12-07T23:04:09.136Z`, the local native credential helper returned a
   token too close to expiry and the runner stopped. This is a local credential
   admission gap, not a new application failure. The original Deployment and
   all four bridge Pods are now absent, as is its PDB. Its Service, probe route,
   two provider policies and access NetworkPolicy remain; HPA restoration and
   final fence release are unfinished. The exact Deployment DELETE intent is
   retained without a final absence acknowledgement. A fresh read may settle
   that intent; it must never send the DELETE again.
   The revised private packet is
   `5aac359241e77f785fbb69a9453d4c05530ac5458ce9c432eb6395562b4d443f`.
   All 99 local tests pass, including the real database/proxy controls. Credential
   admission now requires validity beyond the whole bounded execution window.
   Only a recorded original Deployment withdrawal plus fresh absence of both
   Deployment and all bridge Pods can skip repeating the already completed
   handoff window. Missing intents, replacement UIDs or surviving Pods remain
   blocked. This changes neither source templates nor recording retention.
   Obtain fresh read-only admission and a new explicit bounded cleanup window
   before executing the remaining tail; the first window is not automatically
   extended. Production health is green, but cleanup is not complete and the
   new application remains undeployed.
   Fresh read-only admission of that exact revised packet passed at
   `2026-12-07T23:06Z`: original Deployment/Pods absent, no bridge connections,
   healthy source/public paths, all 373 recording hashes preserved and original
   ownership/fence verified. No additional production writes followed the stop.
   The next execution is only the remaining cleanup, under a separately approved
   short window; it is not a new deployment.
   The user approved a ten-minute cleanup-only window. It began at
   `2026-12-07T23:07:33.839Z` and expires at `23:17:33.839Z`. Fresh admission
   passed again before execution: original source healthy, zero bridge
   connections and all 373 recording hashes verified. The continuation uses
   the revised packet above; no new application deployment is authorized.
   **Ten-minute outcome:** the controller stopped at its deadline
   (`2026-12-07T23:17:33.846Z`), without retry. All six original bridge Kubernetes
   objects now have acknowledged absence, including the Service and probe route;
   all four bridge Pods are absent. Cleanup is **not complete**: the original
   cloud backend still references the three empty original NEGs, preventing their
   controller from deleting them (`NegCRError`, `resourceInUseByAnotherResource`).
   The health check remains with that backend. An inventory of all eight URL
   maps found no reference to it. The ServiceNetworkEndpointGroup controller
   record is terminating; this is a provider cleanup dependency, not remaining
   accepted traffic. No direct cloud DELETE or finalizer removal was attempted.
   The original HPA remains deliberately frozen at four Ready source proxies;
   the temporary access policy and original cloud fence remain. Post-stop
   read-only checks confirmed Helm revision 103, the unchanged source template,
   healthy public/API paths and the exact original lock generation.
   Independent full reads during this window verified all 373 recordings,
   including 15 long recordings, and exact equality with their original content
   hashes. Evidence: `recovery/EXECUTION-1796684888197.private.json`,
   `recovery/AFTER-TEN-MINUTE-STOP.private.json`,
   `recovery/PROVIDER-CLEANUP-WAIT.private.md`, and
   `production/POST-CLEANUP-RECORDINGS-PRESERVED.private.json` under the existing
   schema-25 repair directory.
   **Cloud dependency investigation and bounded repair (read-only in production):**
   Google operations prove that the managed GKE service agent removed the exact
   original backend at `23:18:25.050Z`, its health check at `23:18:27.626Z`, and
   the final NEG at `23:19:13.703Z`. All five operations completed without error.
   This was about 8m54s after the Service/controller deletion timestamp, and
   1m40s after the authorized window ended. Fresh reads found no remaining
   backend, health check or NEGs. There was a real dependency, but no permanent
   orphan requiring direct cloud deletion. Evidence is in
   `recovery/PROVIDER-CONTROLLER-DELETIONS.private.json`.

   GKE [documents](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/standalone-neg#preventing_leaked_negs)
   that a deleted Service's NEGs cannot be garbage-collected while referenced
   by a backend. Our procedure incorrectly assumed this asynchronous chain
   would fit the remaining short execution window. Its boolean observation
   hid the dependency, and its admission path only supported the earlier
   PDB/Deployment-deletion state. Do not infer a fixed controller scheduling
   interval or blame the application; neither follows from these observations.

   The private recovery now:

   - Reports an exact, complete inventory of the captured numerical cloud IDs,
     including surviving resources, endpoint counts and backend dependencies.
     Missing/malformed reads, replacement IDs and foreign references fail.
   - Observes normal provider reconciliation for at most 30 seconds within the
     existing outer deadline, then records `awaiting-provider-cleanup` rather
     than spending another full execution window or claiming completion.
     A read-only check stays unready until fresh reads prove every original
     child absent. Pending is neither qualification nor cleanup success.
   - Admits the exact original post-Service-deletion journal, with frozen
     provider identities bound into the immutable packet. A current ready
     result permits only the still-needed HPA restoration, access-policy
     removal, recording/health verification and journal/fence closure.
     Completed bridge handoff, deletes and workflow execution are not replayed.
   - Keeps provider access read-only. No manual cloud DELETE, controller restart,
     finalizer removal, larger outer timeout or new deployment was introduced.

   The revised packet is
   `fcae3a84c54e1ca766499c1dd59342b7929955f82ecfb28d9267440fdf11d791`.
   All 107 local tests pass, including the actual stopped journal (which the
   archived prior admission code rejects), delayed and staggered cloud cleanup,
   replacement/missing identities, unavailable reads, bounded joined reads,
   pending-state checkpoint/lease release, rejection of late observations, and
   no-replay completion. The suite
   retains the real PostgreSQL/NGINX and original recording controls. The older
   saved-journal test fixture was corrected to retain captured cloud IDs instead
   of substituting dummy IDs when it loads a real journal.

   Before any retry, require fresh read-only admission of this packet. A new
   execution authorization is still required; the expired ten-minute window
   cannot be reused. Do not repeat an identical long wait, recreate the fixture,
   or start a deployment. An actual persistent orphan in a future operation
   would need separate diagnosis and review, not an automatic deletion fallback.
   **Final validation:** the exact packet passed all 107 local tests at
   `2026-12-07T23:25:26.597Z`. Fresh read-only admission then passed at
   approximately `23:26Z`: all five original cloud children absent, zero bridge
   connections, original source/public paths healthy, and all 373 recording
   hashes verified. Its receipt is `recovery/CHECK-1796685935679.private.json`.
   No production writes or retry occurred during this repair. The remaining
   approved action must be only HPA restoration, temporary-access-policy removal,
   final verification, and original journal/fence closure. The old failed rollout
   remains unqualified; this readiness check does not deploy the candidate.
   **Final cleanup completed and independently verified:** the user approved a
   fresh ten-minute window beginning `2026-12-07T23:26:59.917Z`. Fresh admission
   passed; execution completed at `23:30:23.558Z`, and the separate read-only
   closure check passed at `23:31:41.653Z` (4m42s including admission and checks).
   The original HPA specification/annotations are restored, the temporary access
   policy and all bridge objects/Pods/owned ReplicaSets/EndpointSlices are absent,
   and all five provider resources plus the exact old cloud fence are absent.
   All 373 original recordings were verified against their preserved hashes;
   the original project remains absent. Helm revision 103 and the original
   application manifest/templates remain unchanged; public readiness, root,
   API config and the existing protected web path passed their expected statuses.
   Execution receipt: `recovery/EXECUTION-1796686056784.private.json`.
   Independent closure: `recovery/CLOSURE-1796686301653.private.json`.
   The original operation is aborted-before-templates and unqualified, not a
   successful production release. No deployment or workflow was executed.

   Normal autoscaling immediately reused the shared completed journal. The
   first standalone check incorrectly required the old token to remain there.
   Its repaired read-only verifier checks the original immutable, content-hashed
   restoration and fence-release evidence, original successful execution and
   actual resource/settings state. It validates a replacement journal only as
   ordinary autoscaling of the same installed manifest. Seven local regressions
   reject missing/changed closure proof, foreign manifest/kind and changed UID.
   This verifier repair made no additional production changes and does not
   loosen the original recovery or release qualification requirements.

5. **Prevent recurrence after immediate recovery, in the owning boundaries.**
   Before the next public
   handoff, inventory actual installation NetworkPolicies and prove bridge
   access to API/auth, web and execution paths through the existing bridge-probe
   route. Preserve the separate bridge identity. Include this production policy
   shape in the maintained qualification fixture; require actual network-policy
   enforcement, not merely accepted YAML. On controller failure, stop new probe
   admission, join already accepted requests within their existing deadline,
   and persist the original observer's terminal/event evidence before worker
   cleanup. Durably record request identities before sending and completed
   response evidence before crediting it; interruption mid-response must remain
   unconfirmed. Check observer viability before a resumed CLI can mutate
   templates. Bind all receipts to original operation and process incarnation.
   Keep provider transport retries restricted to read-only observations and
   their existing outer deadline; cover the original connection-timeout case
   without replaying writes or the complete rollout.

Required focused regressions cover blocked bridge/healthy execution readiness,
the exact narrow permission and rejection of foreign tokens/namespaces/ports,
lost acknowledgement and replacement-policy UID, pre-template restoration with
active connections, controller failure while long requests remain accepted,
forced observer loss and cloud-persistence failure. Assert no replay and no false
qualification. Use the existing local gate and an enforcing-network fixture
before any new full CI attempt; changes to qualified source still require the
normal committed-source/develop/main gates. Do not make the immediate scoped
network-access restoration depend on a broad permanent refactor or another full
qualification. Its own ownership, selector, lost-acknowledgement and interruption
checks remain mandatory before mutation. No new CI, staging qualification,
deployment, network-policy repair or handoff unwind was started by this review.

**Release boundary after this recovery:** the one-connection exception only
unblocks cleanup of the old operation. Its additive access policy is deleted
with that operation and does not make a newly named bridge work. Do not dispatch
the old production path again and expect a retry to fix the selector mismatch.
Keep the repair limited to the existing bridge ownership/probe code and the
existing observer/controller lifecycle; do not add a parallel deployment or
shutdown framework. First prove the blocked-API/web case despite green execution
readiness and the controller-failure/accepted-request case locally, then prove
their repaired behavior. If these changes alter qualified deployment tooling,
the existing staging certificate cannot authorize the new tooling: retain the
unchanged application image digests, use the supported tooling publication and
compatibility checks, and obtain one new staging qualification under a newly
approved budget before fresh protected production preflight. A private-adapter
only repair must prove that narrower boundary before claiming it can reuse the
old certificate; it must not silently replace qualified controller code.

The additive-policy and drain ordering follow the Kubernetes
[NetworkPolicy contract](https://kubernetes.io/docs/concepts/services-networking/network-policies/):
allow rules combine, while effects of policy/label changes on existing
connections are implementation-dependent. Verify the actual paths before
switching traffic and keep permission until connections have drained.

No production success is claimed. Evidence is in
`artifacts/schema25-adapter-repair-47910709742-20261208/`, with the active apply
under `production/` and the passed read-only check under `preflight/`.

Private approval, preparation and dispatch/binding receipts are in
`artifacts/production-20261208-47896587324-01/`. Preserve this failed run; never
redispatch an uncertain action. Do not rerun staging, rebuild images,
substitute newer main, or treat the earlier read-only production health check
as the protected preflight. The original failed qualifications stay failed.

### R6.5 network and observer prevention implementation — December 8

The active repair follows R6.4 step 5. No deployment has started. Keep the old
failed attempt and its 373 recordings separate from every new qualification.

**Delivery checkpoint:** source `56b9660ea284d4e3821ca30dfce0fb80c17c92ce`
passed the immutable full local profile (8m54s), develop Build `47950541932`
and Verify Studio Server `47950541990`, main Build `47953193503`, and the
same-source browser prerequisite `47953222209`. The browser's original work
settled and its browser/cluster cleanup passed. The private Alpine package
also passes seven cases, including stop-receipt upload failure while joining
accepted responses. These are prerequisite results, not release qualification.

Tooling publication `47956336669` failed in admission before image construction
or cluster allocation. Its depth-one checkout lacked the selected application's
older commit `d9717eaf74f6ed1e32681115a7a393a0e4cb0448`; the compatibility
check failed at `git ls-tree` with `not a tree object`. The browser evidence
was not rejected for failed continuity. The full pilot already checks out
history, and the image-publication action and hosted qualification explicitly
fetch their selected application commit; this admission consumer omitted that
preparation. Local tests used a repository containing both commits and did not
exercise this checkout boundary.

Before another publication: add only the exact authenticated application-commit
fetch with a one-minute step limit, preserve depth-one checkout, and require the
fetch after application selection and before compatibility verification. Run
the real shallow-repository regression and workflow-order/skip/wrong-source
negatives, then the final immutable local and develop/main gates. The new source
must obtain its own browser prerequisite and tooling qualification; do not
rewrite the old evidence or approve the failed publication. Preserve the
existing application images and all outer deadlines. Evidence is under
`artifacts/observer-evidence-repair-20261208/` (`publisher-47956336669-admission.log`
and `shallow-admission-before.log`).

The adjacent source-history audit covers all four exact-application fetch
consumers: tooling admission, the shared image-publication action, hosted
qualification selection and final publication selection. Only admission lacked
the fetch; the real shallow-checkout regression now exercises the actual Git
arguments from each of those four configurations. It checks source selection,
SHA validation and ordering, keeps HEAD unchanged and leaves the repository
shallow. Both retained-pilot checkouts retain their existing full-history
settings, now protected by negative tests. The later predecessor-chart helper
already fetches a missing exact predecessor before packaging; the offline
actor receives that verified chart packet and needs no historical Git objects.
No broader checkout rewrite or unbounded history download is required.

The read-only real-artifact check also reproduced the missing-tree error in an
isolated shallow repository, then passed the full existing browser-prerequisite
validator after fetching the selected application commit. It validated artifact
`16121815444`, digest
`sha256:4f5fb4f8a310d9627a1b2f832f6df4b197bdfd1f057d65f3cadff728fec976a5`,
against the exact candidate and predecessor. No browser/workflow was executed
again. Receipt: `artifacts/observer-evidence-repair-20261208/real-admission-03/result.json`.
The first two local harness attempts enabled Git's automatic promisor-object
fetch, unlike the failed Actions checkout; their negative controls did not
reproduce the failure. That setup was corrected, not credited as evidence.

The bounded fetch and adjacent regression guards are implemented locally.
All 33 focused source/admission tests pass, as do workflow-policy, formatting,
test-style and documentation-link checks. One existing Windows fixture clone
failed once during parallel local checks; isolated and full traced runs passed.
Its cause is unconfirmed, so preserve its evidence and require the final clean
Linux source profile before delivery. Readable, bounded Git command diagnostics
were added to that fixture; no retry or timeout increase hides a failure.

1. **Bridge permission and route admission (implemented, focused tests pass).**
   Derive destination Services/ports from the original proxy's four actual
   upstreams. Grant only the operation-labelled bridge access to already-isolated
   API/web roles; do not relabel the bridge or isolate a previously open role.
   Unknown partial isolation blocks preparation. Capture the isolation-policy
   and Service identities, recheck them, and retain the additive policies until
   the bridge is removed. The probe now requires execution readiness, hosted
   API configuration and web access from the same serving pool before handoff.
   Existing creation/deletion intent and UID guards cover the added policies.
2. **Original observer evidence and failure settlement (implemented locally).**
   The shared evidence helper records an immutable, operation/incarnation-bound
   request intent before dispatch and completed-response receipt before credit.
   It rejects missing/changed/duplicate receipts and forced loss during a real
   partial HTTP response. The locally rebuilt private adapter uses this helper,
   uploads those receipts and terminal evidence before local acknowledgement,
   and retains the fixture when controller failure stops and joins its observer.
   `observer-ready` checks the original Linux PID/start time before resumed
   work or Helm writes. `settle-observer` never replays workflows, deletes the
   fixture or qualifies the failed attempt. Normal controller, cutoff,
   activation and final-acceptance failure paths join it and preserve both causes.
   New hosted production preparation requires policy `observerLifecycle:
durable-v1`; historical verification remains readable with its old tooling.
   The patched private package passes its Alpine cutoff/held-body/failure tests.
   The final focused suite passed 268 tests; six packaged Alpine cases also
   passed, including the actual controller calling observer settlement while
   response bodies are held, and both failed intent/completion uploads. The
   private installation copy preserves the schema-25 backup and values bytes;
   it has not been published or used in production.
3. **Adjacent access and transport (implemented, focused tests pass).**
   The staging actor role gains NetworkPolicy CRUD only through its existing
   namespace bindings, and the matching admission rule still excludes production.
   Verify/apply the reviewed administrator-owned staging role/policy before
   another staging start; an old role must fail admission, not fail halfway
   through a qualification. Compute transport recovery covers only transient
   read-only observations, at most three attempts within the same 15-second
   budget. Auth, malformed responses and persistent failures stop immediately.
4. **Enforcing local network gate (focused proof passed).** Run the maintained
   `verify-proxy-bridge-network.mjs` fixture with pinned tools. It proves access
   before isolation, blocked API/web while execution stays reachable, the exact
   additive grant, foreign token/namespace/port rejection, and owned cleanup.
   The first local setup exposed Docker Desktop's cgroup-v1 kubelet requirement;
   a local-only `failCgroupV1: false` addresses it. The first enforcement engine
   then reported unsupported NFQUEUE/netlink operations. Its failed evidence
   was preserved and both exact stopped nodes were removed independently.
   The selected firewall-only replacement uses the locally verified iptables/
   ipset path and never changes the shared Kind fixture or production CNI.
   The firewall-only proof passed all four stages in
   `artifacts/bridge-network-proof-20261208-03/result.json`, including owned
   cleanup. The reviewed/formatted-source run also passed at
   `artifacts/bridge-network-proof-20261208-final/result.json`; its independent
   closure verifies unchanged source-file digests and absence of its two nodes.
   A running engine or accepted policy is insufficient: require the actual
   negative controls and independently confirmed cleanup before proceeding.
5. **Final source gates (pending).** Finish code/packaged-adapter review, update
   the private packet without changing schema-25 backup bytes or service images,
   format and run all focused checks. Commit reviewed source, then run the
   immutable full `--pre-push --base <full-base> --sha <final-sha>` profile.
   Confirm every new regression ran in the required source list. The enforcing
   network proof is also a required job in main's tooling publication, parallel
   with actor construction after input admission; keep it out of the cheap
   source-only job. The published actor lifecycle waits for both results.
   Deliver via
   develop and main only after their predecessor gates pass. Reuse application
   images only if the existing tooling-compatibility validator proves the diff
   permits it; certify the new actor/tooling normally.
6. **Hosted gates (pending; no deployment authorization).** Refresh staging
   disposition and the exact private adapter/administrator-owned permissions.
   Check retained staging against the actual current production predecessor:
   an idle installation containing the previously tested candidate is not by
   itself reusable after production never advanced. If the existing predecessor
   contract rejects it, prepare the existing guarded recovery/reseed procedure
   and obtain its concrete authorization before mutation; never bypass that
   contract or discover the mismatch in a new qualification.
   Prepare one budgeted qualification packet for the qualified source and the
   same candidate image identities, then request its concrete start approval.
   Require full responses/recordings, observer evidence, idle/reuse and cleanup.
   Only after those pass prepare fresh protected production preflight. Stop
   before deployment; the current user request does not authorize it.

**Previous checkpoint — source `582f212a5680ab3cb34859db2dadf9f5690aa596`:**

The deferred-evidence ordering repair and mandatory local storage-lifecycle
stage passed the final committed-source profile: all 66 lifecycle unit tests,
the compiled Linux writer test, the real 751-recording/three-owner fixture and
101 browser cases. Independent cleanup passed. Both develop workflows then
passed (`47843064621`, `47843064471`), and that exact source advanced to main.
Main Build `47846872494` passed; Build Images `47846872121` failed in the final
ordinary HA browser acceptance, after compact retained recovery passed.

The immediate defect is in the test adapter: `startHaBrowserProbe().finish()`
calls `gate.pods()`, but neither real Kind nor provider HA gate supplied it.
The failure is reproduced with the real Kind gate class before the fix.
The shared base now supplies a live namespace/release-scoped inventory reader;
the probe rejects a missing reader before starting a browser. Regressions cover
both concrete gate classes, replacement UIDs, unavailable/malformed inventories
and the actual execution-owner assertion. All 64 focused browser/HA tests pass.
These tests belong to the existing required local suites; no new lane is needed.
Final committed-source local validation and another gated delivery remain
required. No new CI attempt has started for this repair.

The failed run's digest-verified artifact independently passes the existing
compact lifecycle validator, including original response/recordings, saved edit,
second run, writer settlement, idle/reuse and one-delete interrupted recovery.
Accepted work settled and all four owned Kind nodes were removed. The other two
HA scenarios passed their existing validators. This does not make the failed
main run release eligible: the ordinary full HA browser result is still absent.
Evidence: `.data/writer-settlement/main-upgrade-verified.json`,
`main-other-ha-verified.json`, `main-upgrade-146736082282.log` and
`ha-gate-pods-before.log`. Staging and production have not been changed.

**Adjacent-contract audit before delivery:** the missing method was introduced
in `eca766d2ac` when owner verification moved into the shared browser finisher.
The compact gate already implemented `pods()`; ordinary Kind/provider HA gates
did not. Tests exercised helper logic and the compact adapter, while successive
earlier failures prevented the ordinary full finisher from being reached.
This was an unchecked caller/adapter contract, not a production capacity issue.

The requested adjacent audit checked all five concrete gate families and found
no other missing method among the probe's required `pods`, `kubectl`,
`requestWorkflow` and `artifact` operations. It did identify two more boundaries:

1. Ordinary HA did not populate the mutable gate fields from which the probe
   inferred its predecessor and current web images. The approved legacy
   save/reload exception could therefore remain disabled. Pass the verified
   installed-baseline/candidate pair explicitly through ordinary HA, compact
   and provider callers, snapshot its identity before browser launch, and reject
   missing/mismatched pairs in certification. Uncertified local probes and the
   pinned oldest browser retain the strict zero-reload behavior.
2. Browser context/init/page setup happened outside its cleanup guard. Also,
   one failed traffic/browser close in ordinary HA could skip later closes and
   diagnostics or replace the original failure. Own the browser immediately
   after launch; attempt every owned close and diagnostic, aggregate secondary
   errors behind the original error, and never retry a run or click to settle it.

Both bounded repairs are implemented with regression coverage, including the
actual scenario's release-pair handoff, all gate families, setup failure at
each stage, peer cleanup failures and original-error preservation. The focused
six-file suite passes 128 tests. The initial failing controls and method audit
are recorded in `.data/writer-settlement/ha-adjacent-audit.json`; the cleanup
control is explicitly source-derived, not a full rollout. The setup control
invoked the real browser entry with an inert injected browser.

Before another push, review these changes, update the final local commit and
run its required complete pre-push profile. An earlier in-flight local run
for `1b908391b` validates only the first pod-reader repair; it cannot qualify
the later adjacent fixes. Do not start another hosted attempt before this gate.
Keep R6's single develop/main path, deadlines, no-replay rules and separate
staging disposition/approval requirements. No broad gate-class rewrite or new
workflow is needed.

**Final pre-restart reassessment:** the remaining full-browser sequence was
reviewed against the recording, legacy-policy and certificate consumers. Their
existing regressions still require distinct runs/recordings, the original saved
edit, strict pinned-oldest behavior, and exact predecessor-bound compatibility.
The 128-case audit found no further missing gate method or receipt-shape mismatch.
Two local corrections finish the same ownership/deadline boundary:

- Put second-browser and traffic startup inside the existing cleanup guard,
  so a startup failure cannot bypass peer settlement. Keep one cleanup path.
- A new failed-before control showed frontend replacement could accept an empty
  inventory returned after expiry. Check expiry before reads and before success,
  and give each native read the same original observation abort signal. Preserve
  the outer deadline and cleanup allowance; do not extend either.

The browser/HA tests pass after those corrections. Preserve
`.data/writer-settlement/frontend-late-success-before.log` and
`ha-pre-restart-review-tests.log`. Earlier local profiles belong to earlier
commits; the final changed commit still requires its full local profile before
push. Remaining uncertainty is the real mixed-version Kubernetes/browser
execution, especially the later pinned-oldest and recording UI stages; local
unit or current-build Playwright checks do not replace that authoritative gate.
Once the final local gate and develop pass, one ordinary full main qualification
is the next meaningful test. Do not start an additional diagnostic pipeline or
broaden the repair without another demonstrated failure.

The final executed-file audit caught a coverage-placement mistake before push:
`ha-release-gate.test.mjs` is in the larger Kubernetes suite, not the clean
pre-push source/native selection. Move the four pure frontend-observation
cases into the already-required `ha-browser-actions.test.mjs`. The mandatory
file now owns the gate-shape, release-input, setup/cleanup and deadline controls.
Verify their names in the final clean job log; a standalone passing invocation
does not prove the pre-push profile executes them. No new lane or broader test
selection is required.

**Earlier main qualification — source `d145a5af6a7bb5cd64a40e4302d2944f7454c3c6`:**
the editor scheduling and HA host-dependency repairs passed the final clean
local gates, both develop workflows, all seven main browser shards and the
main HA dependency preparation. Main [Build `47811980444/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47811980444)
passed. Main [Build Images `47811980436/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47811980436)
failed: 35 jobs passed, two failed (one primary failure and its aggregate),
and five were skipped. Promotion was blocked.

**Resolved develop follow-up:** develop advanced to `1d597390f`. Its general
Build passed, but Verify Studio Server run `47837384608/1` failed in API shard
2/4. The existing `managed-operations.test.ts` proved that the new backend drain
closed the evidence owner before accepted deferred recording work finished.
The same failure reproduced locally; held-work controls also failed for both
`drain()` and `dispose()`. This is a demonstrated ordering regression, not a
flaky assertion. The local pre-push profile omitted this existing unit file.

The bounded correction moved the existing deferred-evidence join into the
shared backend drain, before evidence shutdown, and added a mandatory storage
lifecycle stage to the existing local Linux process runner, using complete
files for managed operations, storage services, maintenance, retirement,
events and cancellation coordination. Retain the real process/store/browser
checks and all existing limits. Those corrected checks and develop gates passed
at `582f212a5`; the new immediate boundary is the HA probe adapter above.
Failure evidence is in `.data/writer-settlement/` under
`develop-api-2-146696086202.log` and `deferred-evidence-*-before.log`.

**Earlier comparison with the handoff:** live run history confirmed eight further
main Build Images attempts after `47679388851`, all failed; the eight matching
general Build workflows passed. Those full image attempts took about 31–36
minutes each. Coverage and diagnosed boundaries have improved, but a reliable,
faster release path has not yet been demonstrated. Do not count the compact
lifecycle or its original guardrails as new work: they already existed at
handoff. Evidence: `.data/writer-settlement/handoff-ci-comparison.json`.

That earlier failed boundary was compact recovery, at
`verify-interrupted-maintenance` / `inject-lost-delete`. The retained reset
rejected a changed data inventory at `retained-staging-maintenance.mjs:90`,
called from line 192 **before** writer drainage. There were zero namespace
DELETE attempts or acknowledgements. Namespace, application and lock identities
were still correct. Original response and recording, browser verification,
idle and reuse passed; accepted work settled and owned cleanup completed.
Artifact `16059055415` has archive SHA-256
`cbe3c4a47ad04f2c48188872b330c2fbb6cfd1c4b36add4534d157a7f26b362f`.
The archive and job log are preserved under `.data/ci-main-d0c2e9bab/`.

The artifact identifies the assertion but **not the changed table/row/object**.
Background maintenance racing the live snapshot is a supported hypothesis,
not an identified writer in that failed run. Source review does establish a
contract gap: the recovery fixture labels a zero-active-execution observation
as settled data. API-only accepted-work drainage is weaker than full disposal,
but some topologies already release a separate housekeeping worker through
the supervisor before reporting drained. The complete-path local controls
below subsequently demonstrated the missing joins. The failed inventory
comparison alone still does not identify the historical writer.

**Local implementation — `67fc0b5d668340070c51e06c2a44a4e3b6129596`:**
the maintenance, event-completion, cancellation-acknowledgement and frozen-owner
repairs are committed locally. Their required clean pre-push profile passed in
14m00s: source/native checks, 16 worker tests, the actual compiled Linux API,
751 recordings across three data owners, and all 101 browser cases in shard 2/7.
The API reported the required event-completion and cancellation-coordinator
witnesses. Five owned containers, one network and temporary checkouts were
independently confirmed absent. Evidence is
`artifacts/local-ci/writer-gaps-final-01/summary.json`,
`process-artifacts/writer-settlement.json` and `independent-cleanup.json`.
The final-source non-root Alpine actor build also passed all 50 post-pruning
tests. Its exact image and removed build context were independently verified;
the receipt is `.data/writer-settlement/actor-67fc0b5d6683.json`, with the
independent check beside it. These results close the local refactor gate.

No push, new CI run, staging or production operation had started at this
checkpoint. The user has now authorized following the updated plan. Finalize
the delivery commit, validate that exact commit, then advance through develop
and one ordinary main qualification, requiring each gate before the next.
The immediate target is a successful authoritative main qualification;
staging and production retain their later evidence and approval requirements.
Historical instructions below yield to this current queue.
Documentation-only status edits after the tested commit
must not be described as having that commit's exact-source receipt; before a
future push, apply the repository's final-commit pre-push requirement.

R1 local observation: the real PostgreSQL/MinIO fixture now shows a legitimate
maintenance pass changing two deletion-outbox rows and removing two retired
objects. Provenance remains valid, but `verifyResetData` rejects the old live
snapshot. The complete 751-recording/three-owner run passed with an inventory
of 1,212,834 bytes, and independent fixture absence was checked. Bounded
diagnostic/redaction tests passed with the recovery suites (45 tests). This
is a faithful failure-class control, not attribution of the historical row;
see `.data/writer-settlement/r1-observation.json`. The first local extension
was incorrectly placed after project deletion; it stopped at the live-project
precondition and was moved before cleanup without weakening that check.

R2/R3 now have a failing-before control as well: an isolated real
`ManagedWorkflowBackend` returned from `drain()` while its own S3 deletion
remained deliberately blocked. This avoids the unrelated volume fixture and
uses the actual maintenance owner. The bounded repair joins maintenance and
stops evidence heartbeats in the existing backend drain, after initialization;
it leaves database/object-store readers available and keeps final disposal on
that same path. The original assertion is preserved in
`.data/writer-settlement/` before crediting an after-fix result.

The implementation now also prepares the disposable CI writers before taking
the recovery inventory. It does not rebase a live deletion approval. Reset
rechecks the exact owner incarnations around the data read, and the versioned
`writerSettlementProtocol: 1` capability prevents older `drained` responses
from satisfying this stronger claim. New compact receipts are
`retained-lifecycle-v2`; their validator requires the frozen snapshot and owner
proof. Root-cause, redaction, owner-change, old-capability, original-error and
no-replay checks pass locally. The real-store 751-recording/three-owner test
passes with the writer barrier included. The actual compiled API kept its due
object intact for a full maintenance interval after retirement on Windows and
in the required Linux run. The packaged non-root Alpine actor also passed.
The local gate and the existing hosted API job execute that actual process test.

The first final-source local run (`c6905f572`, `writer-settlement-final-01`)
passed clean source/native, build, worker and endpoint-process checks, then
exposed a test fixture root: non-root Linux could not create the default
`/data/runtime-libraries`. Bind the supported bootstrap roots to the fixture's
own temporary directory. Review also found the outer phase allowlist missing
the new writer stage; use one shared result validator and regress its missing,
failed and reordered cases. The original failed run and confirmed fixture
cleanup are retained. These corrections then passed the focused existing Linux
process runner and the combined gate at `9ef99feaa`; this is historical fixture
repair evidence, not a remaining task or a reason to retry CI.

#### Holistic contract audit: repaired local gaps

The earlier checkpoint was `9ef99feaa74225181148ade6cab5121360dda9b3`.
Its focused clean Linux process run passed, including authenticated retirement,
the full maintenance interval and clean exit. The same source's non-root Alpine
actor passed 46 post-pruning tests. The combined local gate passed in 13m21s:
source/native checks, 16 worker tests, the actual process contract, all 751
recordings across three data owners, and all 92 browser cases in shard 4/7.
Five containers, one network and the temporary checkouts were independently
confirmed absent. Evidence is
`artifacts/local-ci/writer-settlement-final-02/summary.json` and
`independent-cleanup.json`. These observations validate their covered
boundaries, not all writers.

1. **Event completion remains a writer after the advertised barrier.**
   `workflow-events/runtime.ts` queues run completions separately. Its
   `drainWorkflowEvents()` only fences admission; the queue is joined by final
   disposal, which planned retirement does not call. The actual event service,
   production queue, storage drain and real PostgreSQL reproduced zero result
   rows when the retirement barriers returned, then one row after releasing a
   held completion. This is a focused component reproduction, not a complete
   server-process or Kubernetes reproduction. Evidence:
   `.data/writer-settlement/audit-event-drain.log` and its `.mts` driver.
   Add an explicit join of this existing queue after accepted work completes,
   keeping readers alive and preserving bounded failure/cancellation behavior.
   Add a held real completion regression to the compiled-server gate; require
   that no `workflow_event_run_results` write can follow the claimed barrier.
   Keep the current best-effort event semantics distinct from a false stopped-
   writer claim; do not impose unrelated new product durability requirements.
2. **Frozen owner evidence is not carried into execution.**
   `prepareCiRetainedWriters()` and the maintenance journal maintain separate
   retirement maps. A process replacement in the same Pod after capture is
   accepted by the new execution journal, retired again, and omitted from the
   original proof returned on success. A counterexample through the actual
   reset/journal/retirement code with synthetic Kubernetes returned `passed`,
   one namespace DELETE and the old incarnation's proof. Data equality is still
   checked, so this does not prove data loss, but violates the frozen owner
   contract. Evidence: `.data/writer-settlement/audit-owner-replacement.log`.
   Bind the frozen owner set to the immutable inspected plan and execution
   journal; compare it before another retirement command and before DELETE.
   Reject a replacement rather than adopting it under the old proof. Cover
   replacements between capture/approval/execution and during final checks,
   plus lost-reply resume. Do not create another ownership record or rebase an
   existing approval to implement this.

The subsequent repair keeps the narrow maintenance change. The event runtime
now joins its existing queue after accepted work and prevents late callbacks
from restarting it; disposal reuses the same join. The actual compiled API
test holds a real PostgreSQL completion INSERT and must observe `draining`
until it is released and persisted. The pre-fix compiled API failed that check.
The reset plan, approved provenance and journal now retain the frozen owner
binding, and shared drainage rejects a replacement instead of adopting it.
Four before-fix replacement tests failed at snapshot persistence, journal
creation, execution entry and DELETE intent; all four now reject before a new
retirement command or namespace DELETE. The source contract tests also reject
missing, altered or independently changed proof at each binding.
Focused event/retirement tests passed (48), and 27 recovery/maintenance tests
passed in the non-root Alpine runtime with read-only source and no networking.
The new local process result is `api-writer-settlement-v2` and requires the event
completion witness. The cold final-source gate subsequently passed at
`67fc0b5d6`, including the additional cancellation join described below.
R6 remains pending and no release readiness is inferred.

The second requested audit found one adjacent producer missing from that map:
web-app cancellation acknowledgements. The production coordinator could return
from disposal while an accepted handler still owned the acknowledgement write.
The narrow counterexample is in
`.data/writer-settlement/audit-cancellation-drain.log` (real coordinator,
substituted database). The coordinator now reuses `AcceptedWork` for both
cancellation requests and background acknowledgements. Retirement joins it
after accepted graphs finish; disposal waits before forgetting hosts or stores.
Held-request and held-acknowledgement regressions pass, and the compiled API
fixture requires observing its actual coordinator join. Polling after drainage
cannot admit new cancellation work. The broader timer audit found the remaining
settings/listener polling to be read-only and runtime bootstrap SQL confined to
the explicitly excluded replica-status observations; these are not new blanket
inventory exclusions. The final browser selection is shard 2/7 for web-app
physical ownership, following the added coordinator boundary.

**Previous checkpoint — superseded:** source `d0c2e9bab` passed the final local gate, both
required develop workflows and main's general Build. Authoritative main
Build Images `47797310798/1` is blocked by editor shard 4/6 reaching its
12-minute step deadline after 98 of 103 tests passed. No assertion failed
before cancellation. The finished run has 32 successful jobs, four failures
(two independent failures plus their aggregate gates), and five skips.
Both recovery scenarios and the packaged compact lifecycle passed. The
subsequent host-side upgrade probe failed for the separate prerequisite gap
below. All three Kind cleanup steps and the owned browser cleanup passed.
Staging and production have not been changed.

The same source passed that shard on develop in 9m45s. This exposes stale
per-spec timing estimates and insufficient scheduling margin, not a proved
editor defect. Old shard 4 already consumed 1,385.4 seconds of case work
before its final five cases. Preserve the slower earlier measurements when
refreshing the estimates: the shared workload then totals 5,800 seconds,
which exceeds five shards' combined 5,400-second headroom allowance.
Add one shared shard, retain the separate single-worker storage fixture,
and keep the 12-minute test and 20-minute job deadlines unchanged. The seven
shards must retain every selected spec exactly once and preserve concurrency.

Before any new push, run the new measured-work regression against the old
allocation as a failing control, include it in the clean source profile,
check hosted/local shard-selection parity, and run the affected complete
browser journeys from clean committed source. Refresh the local recipe hash
only after reviewing the matrix-only workflow change. Then require green
develop and a fresh authoritative main; this failed main cannot be selected.
Do not repeat the matched recovery diagnostic for this browser scheduling repair.

The second failure was `startHaBrowserProbe` resolving Core through the web
workspace's CommonJS entry: `packages/core/dist/cjs/bundle.cjs` was absent.
The host job installed dependencies but never built Core. The separately
packaged actor had its own compiled dependencies; its success did not cover
this host boundary. Preparing the full local app before browser tests also
masked this omission. Do not treat it as another continuity or capacity defect.

Build only Core's existing CommonJS target and load the actual probe's runtime
dependencies before allocating a browser or Kind cluster. CI and the clean
local runner must use the same bounded preparation command. The local stage
must start before the full app build, prove the missing-Core negative control,
then require the shared preparation to pass. Cover build failure, cancellation,
workflow ordering and mandatory result admission. The scheduling-only commit
`650181914` is an intermediate checkpoint; validate the combined final source
before any push. No new diagnostic or full CI retry has been started.
The [Rust audit repair](../../rust-audit-review-2026-12-07.md) is complete, with
locked native tests and zero ignored vulnerabilities. The matched recovery
evidence remains valid for the unchanged server code.
Matched diagnostic [47782267181/1](https://github.com/valerypopoff/rivet2.0/actions/runs/47782267181)
passed from `e93ee832a` with the original candidate and predecessor images,
the rebuilt non-root actor, original responses/recordings, saved edit and next
run, retained idle/reuse, one acknowledged namespace DELETE with lost reply,
accepted-work settlement and removal of all four original Kind containers.
The artifact is `16044582653`, SHA-256
`11d3e354b505fd06f93f4e9c68a6b0a8e96ddff6cb0291994eb6336c0b3be23a`.
It explicitly remains `releaseEligible=false`. The historical main rejection
did not reproduce; its cause is unknown, not proven fixed. Do not invent a
cause or require repeated identical diagnostics to recover a lost error.

The exact-source local gate at `e93ee832a` passed in **9m12s** with real stores
and all 16 Linux worker tests; independent resource and checkout cleanup passed.
The complete local actor build passed in **8m39s**, including all 43 tests after
final dependency pruning under user `10001:10001`. The preceding full browser
shard at `152145cd4` passed all 103 tests; the subsequent range changes only
diagnostic routing, packaging checks and deadline wiring. Evidence is in
`artifacts/local-ci/recovery-packaged-final-01/` and
`.data/ci-recovery-local/matched/evidence-47782267181/`.

**Historical checkpoints, superseded by the current activity and execution queue:**

The earlier recovery-only diagnostic
[47776459516/1](https://github.com/valerypopoff/rivet2.0/actions/runs/47776459516)
was narrower. It passed from `152145cd4` against candidate `47759921360/1`, including one DELETE,
settled accepted work and removal of all four original Kind containers. Its question and
runtime differences are frozen in `.data/ci-recovery-local/focused-experiment.json`.
The final committed-source pre-push gate passed in **14m19s** with all 103 browser
tests, 16 Linux worker tests and the three-owner/751-recording real-store case;
independent cleanup is recorded in
`artifacts/local-ci/recovery-diagnostic-final-01/independent-cleanup.json`.
The code is published only to `codex/ci-process-replacement`; develop and main
remain at `324309708`. This is diagnosis, not a new main qualification.

That fresh-candidate pass did not reproduce main's preceding mixed-version
work or its packaged actor. The existing `recovery` workflow selection now
uses the existing unpublished-actor compact lifecycle job. It reuses the real
predecessor, original caller/browser checks, idle/reuse, interrupted recovery
and independent cleanup; no second recovery engine or workflow was added.
Only recovery diagnostics may select the
already verified failed candidate, with its recovery-only provenance retained.
Ordinary full pilots and release/publication readers keep their successful-build
and browser-prerequisite gates. Require local routing/admission regressions,
the exact committed-source pre-push gate and packaged-actor build before one
matched diagnostic. A successful fresh-candidate run alone cannot advance main.

The local diagnostic repair now preserves the actual rejected error, counts
namespace DELETE attempts separately from acknowledgements, and captures bounded
journal/namespace/application/lock observations. Seven direct recovery-helper
regressions pass; the original implementation fails the error-preservation controls.
This repairs observability and recovery-test coverage, not the still-unidentified
underlying failure in main. The exact failed-build API image also retires an idle
execution owner against disposable PostgreSQL/MinIO locally; that narrower result
does not reproduce the preceding upgrade/browser history.

The required local transition profile, hosted workflow-probe budget and local
gate review fixes are implemented and validated at `70e1fece5`. The volume and
modal repairs reached develop/main at `324309708` after the exact-source local
source/native and 103-case browser checks and all 40 develop jobs passed.
Main qualification `47759921360/1` passed the inventory boundary, cleanup, idle
and reuse, then failed at `verify-interrupted-maintenance` / `inject-lost-delete`.
It finished with 34 passed jobs, two failed jobs (one primary and its aggregate),
and five skipped jobs. The `assert.rejects` identity predicate at
`ci-retained-recovery.mjs:205` did not accept the rejection; the failed run's diagnostic
did not retain that underlying error, so its exact cause is unresolved. Preserve
the error and actual DELETE/ownership state before choosing a repair; do not
weaken the predicate or replay the operation. Evidence is retained in
`.data/ci-release-324309708/main-upgrade-failure.log`. This is not release approval.
No additional qualification or hosted operation is authorized by a local pass alone.
The earlier timer and configuration-history repairs passed local validation,
all 40 develop jobs and their affected main checks. The preceding main run
`47746985641/1` failed on recovery inventory volume; the later
`47759921360/1` passed that boundary. Keep those two failures distinct.
No hosted operation has started.

After the matched diagnostic, the final delivery source `12fdd64d4` passed the
complete local pre-push gate in 14m03s, including all 103 browser tests and
independently verified cleanup, and was pushed to develop. Main remains at
`3243097084884f7319c6b05e4a2c6aa7e120626d`; `47759921360/1` is still failed.
No new authoritative main qualification, staging operation or production
deployment was started for this work.

## Current execution queue

This queue owns phase 4 of the existing six-phase plan. Phases 1–3, the Rust
audit repair, seven-shard scheduling repair and HA dependency preparation are
complete. Do not reopen those workstreams without new evidence. The latest
failure reopens the recovery boundary; earlier matched passes do not close it.
The older `47759921360/1` failure remains historically unattributed: sharing
a boundary with the new failure does not prove an identical cause.

### Writer-settlement refactor — implementation and remaining gates

Objective: establish one verifiable boundary between an installation that can
still change the checked data and a snapshot that can support guarded recovery.
Preserve deletion checks, response/recording guarantees, deadlines, ownership
and no-replay. Reuse the storage owner, retirement/supervisor handover and
maintenance journal. The held-write controls demonstrated gaps in that complete
path and justified the bounded server repair. The active route now tests the
changed server and actor together; it is no longer a tooling-only decision.

**Reassessment decisions:** fix the identified contract, not every shutdown
subsystem. Do not introduce a new lifecycle framework, approval-resumption
framework, background-task registry or default protocol version bump. There
is one active repair; the historical changed row may remain unidentifiable.

| Assumption rechecked                                 | Evidence and decision                                                                                                                                                                                           |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API retirement alone describes all housekeeping      | False for `singleton-overlap`: `backend-supervisor.mjs` releases its separate housekeeping worker before reporting drained. Inspect this path and split control/execution separately.                           |
| Resolving a maintenance promise proves success       | False: task failures can be logged and `requestRun()` catches pass errors. Distinguish stopped writers, acknowledged persistence and unfinished/uncertain side effects.                                         |
| A new approval can resume a newly generated plan     | False today: the journal's name derives from scope and its immutable `planDigest` binds the original plan. Do not silently rebase either.                                                                       |
| A PostgreSQL snapshot is a cross-store snapshot      | False: the reader ends its database transaction before listing MinIO. Establish writer stability first; two matching samples alone do not prove it.                                                             |
| Existing retirement tests exercise production wiring | Many use fake participants; the worker replenishment pilot is unrelated. Require one real compiled role/supervisor case with the actual storage owner.                                                          |
| New fields and server changes are necessary          | Now demonstrated by the real held-S3 regression: the old backend drain returned while maintenance could still write. The additive capability distinguishes the corrected contract from old `drained` responses. |

#### R1. Explain the observed change before choosing the repair

Status: implemented and locally verified. The original historical changed row
remains unidentified; the real outbox producer reproduces the failure class.

- [x] Preserve the failed-run inputs and public artifact hash above. Record
      exact application images, actor source/image, predecessor, role topology,
      observation phase and first failed assertion. Separate direct evidence from
      hypotheses. The failed build is a diagnostic input, never an approved release.
- [x] Extend the existing mismatch diagnostic so it reports a bounded reason
      code, table/category, added/removed/changed counts and hashes. Compare sorted
      identities where available. Never publish raw rows, object keys, paths,
      configuration values or credentials. Keep full inventories private only if
      already supported; do not add a second evidence store. Diagnostic failures
      must remain secondary to the original assertion.
- [x] Use `retained-data-provenance.integration.ts` and its
      `helpers/managed-history-storage.ts` fixture to reproduce a lawful write
      between the initial inventory, inspection and execution. Also test that
      unchanged data has a stable canonical representation. Run the actual
      maintenance/outbox code against PostgreSQL/MinIO, with deterministic barriers
      at the write boundary rather than sleeps or larger timeouts. Preserve the
      exact reader, projection and `verifyResetData` comparison. Establish whether
      the difference is a real write, an unstable representation, or a foreign/
      unacknowledged mutation. A representation defect requires a reader repair;
      a foreign mutation requires its owner to be fixed. A lawful write requires
      a correctly placed settlement boundary, and only an incomplete existing
      barrier justifies changing the server's retirement implementation.
- [x] Require a failing-before control at `d145a5af6`. Record the changed
      category and expected state transition; do not call a synthetic arbitrary
      row edit a faithful reproduction. A real producer failing the same contract
      can establish the repair even if the destroyed historical row is unknowable;
      retain that attribution limit rather than opening an endless investigation.
      Only if local evidence cannot determine the repair, allow one declared
      diagnostic through the existing recovery
      pilot after its instrumented source passes the required local gates. Keep
      the original application images for this attribution experiment, and do
      not credit it as validation of changed server code. Do not retry main to
      obtain this observation. If the diagnostic still lacks the required delta,
      stop and identify the missing measurement instead of repeating it.

Exit: a reproducible mechanism and an explicit attribution limit, with safe
diagnostics tested. An unexpected application mutation must be fixed at its
owner; it must not be reclassified as harmless maintenance to pass deletion.

#### R2. Define the contract and audit the existing ownership chain

Status: implemented and locally verified, including event completion and
cancellation acknowledgement ownership. The current owner/barrier map is in
[production-update-continuity.md](production-update-continuity.md#storage-settlement-during-retirement).

- [x] Record a compact producer/owner/barrier map for the actual failed role
      topology, and the adjacent supported topology if its same code is changed:
      split control/execution versus `singleton-overlap` with a separately managed
      housekeeping process. Include request admission and accepted runs; schedules/evaluation coordination;
      recording persistence and outcomes; event persistence; reference recovery;
      maintenance/retention and object-deletion work; initialization that can create
      any of those producers. Trace actual implementations, not comments or names.
      Include autoscaler and migration jobs in the orchestration ownership check.
      Map only producers that can alter the checked inventory or its ownership;
      retain the existing explicit exclusions for system observations. Reuse
      `backend-supervisor.mjs`, `housekeeping-supervisor.mjs` and the existing
      handover/lock checks before designing another stop mechanism.
- [x] Use these distinct meanings throughout code, evidence and docs:

  | Condition                 | Required meaning                                                                                                                                |
  | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
  | Idle                      | No observed active workflow; the installation may still accept or write.                                                                        |
  | Accepted work settled     | The original accepted operations have completed their required persistence.                                                                     |
  | Writers settled           | Admission is fenced; producers of the checked data have stopped; in-progress writes and required persistence are confirmed for the same owners. |
  | Frozen recovery inventory | A complete inventory captured after writers settled and bound to those owners and the maintenance operation.                                    |
  | Deletion permitted        | Frozen inventory, ownership, current scoped approval and final guards all agree.                                                                |

- [x] Keep database/object-store read capability alive through the frozen
      inventory. Stopping writers must not dispose their dependencies prematurely.
      Durable, owned pending deletion-outbox entries may remain; do not require
      draining an entire retention backlog to zero. No relevant writer may still
      be able to mutate the checked inventory after the barrier. The actual reader
      must remain strictly read-only; do not call HTTP reads that can backfill or
      initialize persistent state. Do not add a PostgreSQL/MinIO distributed
      transaction or treat repeatable-read alone as cross-store consistency.
- [x] Bind the guarantee to operation ID, namespace UID, Pod UID, container/
      process incarnation and exact image. Recheck membership after settlement;
      a replaced or newly started owner invalidates the proof. A boolean set by
      the test harness or an old zero-active gauge is not this proof.

Exit: an agreed owner/barrier map and wire/evidence compatibility decision.
Do not make a broad inventory of unrelated server subsystems or change schema,
retention policy, scheduling, capacity or healthy retained-idle behavior.

#### R3. Strengthen the existing lifecycle, keeping one implementation

Status: the develop follow-up above reopened deferred recording/evidence
ordering. The bounded local correction restores the join before evidence
shutdown for both retirement and disposal; its final-source gate is pending.
The earlier held-write controls failed before
the maintenance/event/cancellation repairs. The final-source Linux process gate
passed; the actual mixed-version Kubernetes deployment remains R6.

Primary implementation seams:
`packages/studio-server-api/src/routes/workflows/storage-services.ts`,
`managed/backend.ts`, `managed/context.ts`, `managed/maintenance.ts`,
`storage-backend.ts`, and the retirement callback in `src/server.ts`. Include
`deploy/studio-server/images/api/backend-supervisor.mjs` and
`housekeeping-supervisor.mjs` when the selected topology uses their barrier.

R1/R2's controls proved the missing joins. Their repair reuses the existing
owners and disposal paths; no further lifecycle framework is required.

- [x] For each demonstrated missing barrier, reuse the distinction between `drainAcceptedWork()`, `drain()` and
      `dispose()`. Put producer shutdown and queue settlement in the existing
      storage-owner drain path; invoke it from planned retirement only after
      original accepted work has finished. Have final disposal reuse that path
      before closing pools/stores. Do not make ordinary idle enter retirement.
- [x] Stop future background passes, join an already running pass, then flush
      the recording/outcome/evidence work the producer map identifies. Preserve
      ordering where producers can enqueue more persistence. A queued background
      task must not restart after drainage, including late initialization.
- [x] Distinguish an unfinished/ambiguous write from a completed maintenance
      pass that logged a recoverable task failure. Do not require every historical
      retention pass to have succeeded or an outbox to be empty. Conversely,
      `requestRun()` resolving after its catch is not proof that required writes
      succeeded: account for each in-flight result and its durable disposition.
      Retain the original failure and owner on any failed required drain. Reject
      subsequent writes; never report `drained` because of elapsed time or a caught
      error. Concurrent callers join the same operation; they do not create a new
      owner, restart workers, interrupt accepted work or replay remote mutations.
- [x] Prefer the existing authenticated retirement and housekeeping status,
      with exact image/owner binding, as proof transport. Do not add a new endpoint.
      Audit `packages/studio-server-shared/process-retirement.ts`,
      `src/process-retirement-http.ts`, `images/api/backend-retirement.mjs` and
      their consumers. If legacy `drained` cannot distinguish the stronger
      guarantee required by the selected automatic recovery path, use a small
      additive versioned capability/result only where needed. Advertise it
      only when the complete role-specific barrier is implemented and finished;
      the supervisor may aggregate it only after its real participants confirm it.
      Do not silently change what an old image's status proves.
- [x] Check planned rolling retirement, normal process shutdown and failure
      cleanup against the same owner implementation. Keep their existing outer
      deadlines and different authorization/termination policies. The strengthened
      graceful path must retain original complete responses and recordings.
      An observer timing out or being cancelled cannot kill accepted work, reopen
      admission, release the lock or turn incomplete settlement into success.

Exit: the actual retirement callback cannot report the stronger result while
any identified writer/flush is outstanding; read-only inventory still works.

#### R4. Make recovery consume the proof without weakening approval

Status: the frozen proof now survives the handoff to the execution journal.
Before-fix counterexamples and repaired negatives cover replacement after
capture, approval and at DELETE intent. Happy path and lost-acknowledgement
regressions pass. Real Kubernetes qualification remains R6.

Primary seams: `ci-retained-recovery.mjs`,
`lib/retained-staging-maintenance.mjs`, `lib/reusable-staging-cleanup.mjs`,
`maintain-retained-staging.mjs`, `lib/staging-data-provenance.mjs` and the
existing `lib/ci-retained-diagnostics.mjs`.

- [x] Remove the fixture's inference that a single zero-active observation
      establishes settled data. Keep initial ownership/provenance inspection,
      original acknowledgements and preserved historical snapshots. Never rewrite
      their hashes to make a comparison pass.
- [x] Make the evidence/approval order explicit: authorized preparation first
      establishes the shared writer barrier and records the immutable frozen
      inventory; read-only deletion inspection then uses that evidence; deletion
      approval binds that inspected plan; execution rechecks proof, current data
      and identities before the existing preconditioned DELETE. Preserve the
      original pre-work baseline separately. Use the existing drain helper from
      both preparation and defensive execution checks, not two implementations.
      Verify preparation authority before any fencing: owning a read-only plan
      does not authorize stopping servers. CI can exercise this order under its
      explicit disposable-fixture authority. Do not automatically retire healthy
      idle staging or assume a failed operation grants new maintenance authority.
- [x] Resolve the initial live-snapshot comparison using R1's identified
      change and the existing provenance checks. Do not remove the guard or add a
      generic table/field ignore list. Pre-drain inspection must prove ownership
      and valid authority, not pretend a live snapshot is immutable.
- [x] Keep inspection and verification read-only. Preserve approval binding
      to the original operation, resource identities and data evidence. The current
      journal is immutable with respect to `planDigest`; a replacement plan cannot
      resume it even if its scope has the same name. Remove the earlier assumption
      that a refreshed approval alone solves this. If approved data drifts, stop
      before DELETE, retain the original lock/journal and report inspection-required.
      Do not implement automatic rebasing or an amendment/resumption framework in
      this refactor. Any later recovery must use an explicitly reviewed compatible
      procedure; a second journal must not compete for the same resources.
- [x] Persist proof and phase transitions before dependent actions. On
      restart, validate them against current owners and observe existing intents.
      Missing/expired approval, changed ownership, unsupported old capability or
      uncertain settlement stops deletion. A lost DELETE reply remains observation
      of its original intent, never permission to send DELETE again.
- [x] Reuse the existing settlement record for the owner evidence and bind its
      frozen inventory by hash; do not add a parallel proof system. If fields or
      meanings must change, version only that evidence and update its producers
      and admission readers together (`ci-retained-evidence.mjs`,
      `ci-retained-validation.mjs` and their tests as applicable). Preserve old
      evidence as historical observations; do not reinterpret an old `settled`
      flag as the new guarantee. Require complete bounded proof, journal binding,
      matching images/owners and an explicit successful result. Missing, malformed,
      truncated or mismatched proof must not satisfy a release or reset gate.
- [x] Do not reinterpret old live snapshots as frozen proof. Already-quarantined
      staging without authorized preparation/proof stays quarantined and follows
      the separately reviewed existing offline-inspection/recovery path. Do not
      start or upgrade an old server merely to obtain a nicer recovery receipt.
      Before R4 implementation, demonstrate one authorized positive dataflow from
      preparation through approval to DELETE, plus rejection of old/incompatible
      evidence. If it needs an approval or journal redesign beyond this scope,
      stop and revise that design; do not improvise around the guard.

Exit: the authorized new-evidence happy path actually reaches DELETE, while a
manually populated status, old snapshot or unapproved drift cannot. A solution
that merely rejects every reset is not complete. CI and real maintenance share
the barrier, with their existing ownership and approval differences explicit.

#### R5. Add regressions at the transition, then validate the final source

Status: those results passed for the prior source. The develop follow-up
requires the added complete storage-lifecycle unit stage and a new final-source
profile. The prior non-root Alpine actor evidence remains scoped to its source.
Local compiled-process evidence does not qualify all Kubernetes roles or the
production image composition; the ordinary main jobs must establish those.

Extend existing test files/fixtures before introducing a new harness:

| Boundary                   | Required regression                                                                                                                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Idle with background work  | Zero execution count plus a blocked real maintenance write cannot establish writers-settled or permit DELETE.                                                                                                                            |
| Accepted persistence       | Hold a recording upload/metadata commit or outcome flush after execution ends; settlement waits and original bytes/recording remain complete.                                                                                            |
| Background barrier         | A running pass reaches a known disposition; logged failures cannot hide uncertain writes, while an owned pending retry does not require clearing the backlog. No timer, explicit pass or late initialization can write after settlement. |
| Failure and dependencies   | Rejected flush/maintenance keeps failure primary, retains stores/owner and forbids DELETE; read-only inventory works after successful drainage.                                                                                          |
| Identity and compatibility | Replaced owner/incarnation, missing proof, old status and expired approval all fail closed; old/new retirement readers remain compatible without overstating legacy guarantees.                                                          |
| Data and authorization     | Unknown objects, foreign rows, changed configuration, post-freeze writes and unapproved new snapshot hashes still block deletion. Existing expiry exception stays narrow.                                                                |
| Recovery                   | Restart before/after settlement and lost DELETE acknowledgement preserve the original journal; exactly one namespace DELETE, original lock and independent cleanup proof.                                                                |
| Diagnostics                | Stable bounded deltas survive error reporting without rows/keys/secrets; malformed or failed diagnostics never replace the primary error.                                                                                                |
| Cross-store capture        | Hold a real commit/deletion between database and object listing. No frozen proof is accepted while that write remains possible; read-only capture succeeds after the actual barrier.                                                     |
| Preparation and approval   | A new authorized frozen receipt permits an approved reset; stale receipt/changed plan digest cannot silently amend an existing journal. Fencing without preparation authority is rejected.                                               |

- [x] Retain the existing storage/maintenance/resource-lifecycle coverage and
      add regressions at the changed seams: event completion, cancellation
      coordination, process retirement, backend retirement and frozen-owner
      recovery. Held operations must prevent the claimed barrier; replaced owners
      must prevent another retirement command and DELETE. Tests exercise the
      implementation rather than only comparing an expected callback list.
- [x] Extend the real PostgreSQL/MinIO provenance fixture with the R1 control
      and repaired result, retaining the 751-recording/three-owner coverage. Use
      real maintenance and persistence with bounded barriers and private, labeled
      resources. Keep the existing inventory and test budgets; if fixtures need
      isolation, reuse their helper rather than enlarging the existing volume case.
- [x] Exercise the actual compiled API/appropriate supervisor wiring and
      authenticated status in Linux with real stores. The existing HTTP shutdown
      and process-retirement unit tests alone do not start the actual server.
      Reuse the packaged `images/api/fixtures/managed-housekeeping.mjs` harness for
      overlap ownership where applicable, and the existing fixture store helper
      for split control. Adapt their smallest real case; do not require a new
      general integration harness or duplicate the 751-recording volume workload.
      The script named
      `hosted-isolation/process-retirement.ts` is a worker replenishment experiment,
      not proof of API storage settlement; do not select it by its name alone.
- [x] Ensure the new real-server regression is required by the clean local
      pre-push path and the corresponding hosted check. Audit explicit manifests
      (`api-test-files.mjs`, `rollout-test-suites.mjs`, local phase/result readers)
      so file creation alone cannot leave coverage optional. Preserve mandatory
      result admission, cleanup and cold compilation; update recipe hashes only
      for reviewed, actual recipe changes.
- [x] Validate the final actor in its actual non-root Alpine image after
      pruning. The changed compiled server already passed in the pinned Linux
      runtime; its complete production image and Kubernetes composition remain
      mandatory main gates in R6. Preserve the fixed Core preflight, shell/process
      compatibility and full browser checks.
- [x] Freeze a local commit, then run the required pre-push profile with base
      `d145a5af6a7bb5cd64a40e4302d2944f7454c3c6` and the full new source SHA.
      The final selection is the complete `2/7` shard, including web-app physical
      ownership for the added coordinator boundary. The earlier maintenance-only
      `4/7` result is historical. Preserve headless Playwright verification,
      source/native/type/style and applicable security checks. Run the expensive
      final profile once after focused controls pass, not after every edit.

Completed implementation gate (use the final delivery SHA and a new output
directory if another commit needs qualification before push):

```powershell
node scripts/ci/rehearse-source-contracts.mjs --pre-push --base d145a5af6a7bb5cd64a40e4302d2944f7454c3c6 --sha 67fc0b5d668340070c51e06c2a44a4e3b6129596 --browser-shard 2/7 --context desktop-linux --output artifacts/local-ci/writer-gaps-final-01
```

Use a new output path on an actual attempt. Require exact input/result identity
and independent removal of owned containers, networks and temporary checkouts.
Pure independent test groups may run concurrently; shared-store/owner tests
and heavy clean builds remain isolated and dependency-ordered. Optimizing the
local runner's concurrency is outside this refactor.

#### R6. Return to the existing delivery gates without a false shortcut

Status: local, develop and authoritative main gates passed for `d9717eaf7`.
Legacy staging recovery and staging qualification/publication also passed.
The approved protected production continuation `47910709742/1` stopped at
preflight on stale private recovery tooling; follow the repair checkpoint above.
There is no scheduled old-image diagnostic, extra branch-image pipeline or
second full qualification between these steps.

1. [x] R5 is complete. Review/finalize the delivery commit and apply the required
       pre-push profile to that full commit and its full base SHA. Preserve the
       tested tree and relevant browser coverage. The previous passing receipt
       belongs to `582f212a5`; it does not validate the new adapter repair.
2. [x] Deliver to develop and wait for every applicable workflow for that
       exact source to finish successfully. A running or retried job is not green.
       Before main, recheck the actual installed predecessor and retain its exact
       digest; a newer registry pointer must not silently replace that input.
3. [x] Merge only the green develop source to main, verify the resulting tree
       and inputs, then require the ordinary main Build and Build Images workflows.
       Record application and actor digests separately. Require all production
       image, security, scheduler, HA and compact lifecycle gates, including the
       full original response/recording, mixed-version browser handoff, retained
       idle/reuse, interrupted recovery and physical cleanup. Inspect their
       artifacts as well as the aggregate status. Both `47811980436/1` and
       `47846872121/1` stay ineligible. The adapter-only change is excluded from
       Build Images' push paths. After green develop and main Build, dispatch
       the existing ordinary Build Images workflow once on that exact main
       source, retaining the installed predecessor and default full gates.
       Do not modify application code merely to trigger it, or use the failed
       main build as the approved input to tooling-only publication.
       Separate desktop packaging/publishing workflows remain outside this server
       rollout; that exception does not waive mandatory Build/source/server gates.
4. [ ] Only after successful authoritative main resume phases 5–6 below:
       inspect actual staging, perform only separately scoped necessary recovery,
       prepare the exact successful release packet, qualify staging once, require
       reusable idle and protected production preflight, then deploy those same
       immutable images. No production authorization is created by this refactor.
       Staging recovery, qualification `47896587324/1`, publication and independent
       reusable-idle verification are complete. This checkbox remains open only
       for original-operation recovery, production acceptance and verification.
       Protected preflight `47913573094/1` already passed. Apply `47914746225/1`
       is the unfinished original operation, with retained serving bridge and
       missing observer evidence. Follow the current R6.4 recovery checkpoint;
       do not dispatch the normal production continuation again. The existing
       approval does not turn a proposed handoff unwind or acceptance exception
       into an authorized action.

If a gate fails, preserve its first failed boundary and diagnose it before
another attempt. A new focused run needs a precise unresolved question, exact
inputs and an exit condition; old images can provide attribution evidence only.
Keep all existing deadlines and cleanup reserves. Neither a larger timeout nor
an identical unexplained retry is a repair.

Completion is reported in layers: local refactor verified; exact main release
qualified; accepted work settled; staging reusable; production deployed.
Do not collapse them into one green status. The implementation passed the
final-source local/browser gate and the final actor's 50 packaged tests.
The user's latest instruction resumes R6, with advancement conditional on each
required gate. Keep the implementation scope fixed unless a failed gate
demonstrates another defect. Preserve the first failure and its evidence before
any repair or retry.
The old main failure is still not an approved release.

### Completed work to carry forward

- The earlier clean combined run at `70e1fece5` passed in **13m45s**: source and
  native checks, 16 Linux worker tests and the production process pilot,
  three retained-data owners with 751 recordings, and all 103 browser tests
  across the 11 selected files. No browser skips, retries or failures were
  accepted. The inventory was 1,212,834 bytes under the unchanged two-MiB bound.
  Both normal and independent checks confirmed container/network and temporary
  checkout cleanup. Evidence: `artifacts/local-ci/review-hardening-final-01/summary.json`
  and `independent-cleanup.json` in that directory.
- The local gate now detects UI changes on both sides of a rename, verifies
  actual passing results for every selected browser file, retains bounded
  command output through cancellation, and reads only bounded regular-file
  results without masking an existing process failure. Fixture subprocesses
  use the explicitly validated local Docker context.
- Retain the already verified scheduler, guarded upgrade/idle, ownership,
  frontend asset, configuration-history, worker-timer and browser fixes. The
  earlier focused recovery pass `47716666940/1` remains evidence for its own
  input and runtime; do not repeat it simply because the local runner changed.

These local results close the local-tooling work. They do **not** exercise the whole
packaged-actor Kubernetes recovery path or qualify a release. Documentation-only
updates do not justify repeating the 13-minute run. A subsequent code repair
must earn its own final-source checks before delivery.

### Six-hour failed-workflow coverage audit, December 7

The audit window is **05:28:54–11:28:54 Asia/Tbilisi** on December 7
(`01:28:54–07:28:54 UTC`), frozen when the audit began. All 27 pages of
repository run metadata (2,692 runs) were checked. Failed-job completion times,
not merely run `updated_at`, establish inclusion: some June runs received
recent metadata updates but their jobs still completed in June. They are not
new failures. The in-window runs all have one attempt.

There were **five failed workflows, 13 failed jobs and six independent failure
boundaries**. Seven failed jobs were aggregate gates rejecting the upstream
failures. Expected error output from negative API tests is not an additional
failure. No desktop or tooling-only diagnostic failure falls in this window.

| Independent failure                                                            | Required local check                                                                                                                                                                                                                                                                                                                                                                                               | Coverage                                                                                                                                                                                               |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Main `47731615541/1`: retained predecessor frontend rejected during cleanup    | Acknowledged-predecessor tests in `staging-data-provenance.test.mjs`, plus the real PostgreSQL/MinIO lifecycle with Linux publisher/reader, old-file retrieval after cleanup and rejection of unrelated objects.                                                                                                                                                                                                   | Covered for the reproduced ownership defect. The original artifact omitted the rejected key, so its exact identity remains unknown.                                                                    |
| Main `47739785956/1`: no ready worker replacement after confirmed process exit | Clock-crossing and startup-permit tests in `hosted-execution-pool.test.ts`, followed by the compiled Linux production endpoint pilot.                                                                                                                                                                                                                                                                              | Covered. An unforced pilot alone would not reliably expose the lost-wake-up race.                                                                                                                      |
| Main `47739785956/1`: global configuration rejected during history capture     | Per-global-table history/reset regressions and a real settings revision in `retained-data-provenance.integration.ts`; ordinary history accepts it while reset still rejects drift.                                                                                                                                                                                                                                 | Covered for the reproduced comparison defect. The original artifact omitted the changed table.                                                                                                         |
| Main `47746985641/1`: recovery inventory exceeded two MiB                      | Actual producer scheduling in `retained-workflow-traffic.test.mjs` and the real 751-recording, three-owner lifecycle. The original 1,447-recording control reproduced 2,326,834 bytes; the bounded case uses 1,212,834.                                                                                                                                                                                            | Covered for the current producer/schema. A tiny fixture or larger size limit is insufficient.                                                                                                          |
| Develop `47752378505/1`: project settings reopened and blocked the next click  | Controlled tree-commit/Close race and original delayed-response close/reopen case in `project-settings-modal.spec.ts`, executed in the complete local shard 5/6.                                                                                                                                                                                                                                                   | Covered by the required browser stage, not by source tests alone.                                                                                                                                      |
| Main `47759921360/1`: unexpected outcome at `inject-lost-delete`               | Direct tests execute the complete recovery helper, real maintenance journal/reset and retirement protocol with a synthetic Kubernetes transport. They preserve unexpected errors and forbid replay. The exact failed-build API image passes idle retirement with real PostgreSQL/MinIO. Matched packaged-actor diagnostic `47782267181/1` also passed the complete old/new lifecycle and real Kubernetes deletion. | **Diagnostic/control-flow gap repaired; matched runtime passed.** The historical error did not recur and its cause is unknown. This is not a faithful local reproduction or six-of-six local coverage. |

The coverage check inspected the passing `70e1fece5` source log, worker TAP,
compiled pilot report, real-store result and individual browser results, plus
the preserved failing-before controls. It reused the completed clean run;
it did not execute another qualification. Inventory, job-log excerpts and the
coverage receipt are in `.data/ci-six-hours-2026-12-07-012854-072854/`. The latest
failure artifact was verified against SHA-256
`8cd272a1d6ea72462bba5f2007365e9996a2b74cbcc7f471112426e961c954d6`.

Local command logging and JSON-reader safeguards do not resolve the final
row: the original error is obscured inside the recovery assertion before the
command returns. Do not claim six-of-six local coverage until the actual
failure is exposed and its matching regression fails before the repair and
passes afterward. Register that check in the required local path if its real
dependencies are supported; otherwise retain an explicit matched-Kubernetes
prerequisite instead of a misleading local pass.

### Recovery investigation and stop conditions

1. **Preserve the actual failure before choosing a fix.** Read the existing
   `47759921360/1` job log and failure/settlement artifacts first. Record the
   source, actor/candidate identities, first failed boundary, and what is absent
   from that evidence. The known failure is the unexpected outcome at
   `inject-lost-delete`, not a demonstrated capacity, timeout or recording
   defect. Image-job success and the earlier inventory failure do not explain it.
2. **Implemented; validate final committed source: repair the diagnostic gap locally.** In
   `deploy/studio-server/scripts/lib/ci-retained-recovery.mjs` and
   `lib/ci-retained-diagnostics.mjs`, retain the actual rejected error before an
   assertion can replace it. Distinguish: execution unexpectedly resolved;
   rejection before DELETE; DELETE attempted but not acknowledged; and the
   deliberately injected lost acknowledgement. Count attempts before the API
   call and acknowledgements after it. Preserve the journal phase and bounded
   namespace/application/lock identity and deletion-state observations. Public
   evidence contains safe classifications and locations; use the existing
   protected diagnostic mechanism for any necessary private detail. Do not
   dump credentials, database contents or raw Kubernetes responses.
   The implementation propagates an unexpected error unchanged. It only resumes
   the exact injected lost reply, refuses a second namespace DELETE before it is
   sent, and preserves whether the underlying request was acknowledged. Optional
   identity reads share a five-second budget capped by the existing caller signal;
   failure or cancellation cannot erase the primary error. The source suite now
   includes `ci-retained-recovery.test.mjs`, covering the complete helper through
   its actual journal and maintenance engine, both uncommitted and committed
   ambiguous DELETE failures, missing injection, resume failure and cancellation.
3. **Keep recovery authority unchanged.** Resume the reset only after observing
   the exact intended injected failure. An unexpected rejection stops that
   attempt. Do not broaden the predicate to accept any error, renew the reset
   snapshot to hide drift, or replay an uncertain DELETE. Diagnostic-read and
   cleanup errors remain secondary to the original failure.
4. **Reproduce the first failed boundary, then fix only its demonstrated cause.**
   Start with the actual `qualifyCiRetainedRecovery` → `executeRetainedReset`
   path and production wait/journal behavior. Add cases for an unexpected
   pre-DELETE rejection, missing injection, the acknowledged DELETE with lost
   response, and a failed optional diagnostic. Require the original failure,
   no premature resume, exactly one DELETE in the successful lost-reply case,
   and verified final absence. Use the existing PostgreSQL/MinIO fixture when
   the cause involves retained data; use a real Kubernetes API when its
   resource/version/deletion behavior matters. A permissive fake or an isolated
   helper pass cannot establish this transition. Check the existing Kind/tool
   admission before creating a local cluster: the pinned fixture requires a
   Linux Docker engine with cgroup v2. If this host is unsupported, keep the
   local logic/storage checks and use the matched CI runner for that boundary;
   do not loop on failed local setup or weaken the admission check.
5. **Resolve the runtime mismatch before spending another CI attempt.** The
   existing `ci-retained-focused.mjs` recovery case uses `protocol: 0` and
   `actorTools: false`; main uses the packaged actor after an old/new lifecycle.
   Write down which preconditions of the failed boundary the chosen reproducer
   carries: ownership/history, idle state, runtime, API transport and exact
   source. A host-driven focused pass is sufficient to verify a demonstrated
   shared-engine defect only when those differences are shown irrelevant to
   that defect. If a missing packaged-runtime or prior-lifecycle condition is
   needed, minimally extend the existing focused case to carry it. Do not run
   both variants or another full pilot merely for reassurance.

**Exit from local diagnosis:** a reproducible cause and repaired regression, or
one precise question that only the matched Kubernetes/runtime can answer, with
diagnostics already tested to answer it. If old evidence cannot reveal the
error, do not invent a root cause or start main to obtain better logs.

Local evidence for the diagnostic repair is in `.data/ci-recovery-local/`.
`before-control.log` records the old identity assertion replacing unexpected
errors. The seven new cases pass without loosening that identity requirement.
The exact API image `sha256:881b83850b55a2976c91a38a64150ea030f5f662f217d2a3683ad246ec295249`
passes idle execution retirement with the real PostgreSQL/MinIO images in
`run-b1a883f7-1d2b-4460-aa11-b66dab41736f/packaged-result.json`; every owned
container and the network were removed. Initial prototype setup omissions
(bootstrap loader, a required nonempty disposable database credential, and
the settings import from the Helm migration job) are fixture-only failures,
not evidence of the main failure. No broader application repair follows from
this experiment.

### Ordered gates from diagnosis to production

The single remaining delivery sequence is [R6](#r6-return-to-the-existing-delivery-gates-without-a-false-shortcut).
R1–R5 record local repair and verification; [phase 5](#5-establish-staging-disposition-and-perform-only-required-recovery)
and [phase 6](#6-qualify-staging-once-and-deploy-the-same-release-through-protected-preflight)
retain the live staging and production contracts. The older focused recovery
runs below are historical evidence, not another required run before main.

An instrumented focused diagnostic is permitted only to answer its declared
unresolved question; it is not an automatic retry. Before each expensive run,
record the source/inputs, question, smallest adequate scenario and the evidence
expected to answer it. After a failure, further focused diagnosis requires a
precise missing observation and a justified change. A reproducible failure
requires its bounded repair and passing regression before another full attempt.
An unreproduced historical failure follows the explicit recovery-closure review
above; a passing diagnostic still cannot approve a release.
Keep one qualification active at a time, all existing deadlines and
independent cleanup reserves, and inspect the first failed check promptly.

Use existing phase timings and receipts to measure progress. Fast targeted
tests are the edit loop; the measured 13-minute clean profile is the final local
gate, not something to repeat after every edit. No new benchmark campaign,
runner migration, broad refactor, timeout increase or capacity increase is a
prerequisite unless the failed boundary demonstrates that need. Report release
qualification, accepted-work settlement and staging reusability separately.
Completion still requires successful authoritative main, staging and production
evidence for the same selected release.

## Holistic direction: reach a trustworthy CI result without widening the repair

The target is a repeatable path from a reviewed change to an authoritative
main result, then guarded staging and production. The plan was correctly
focused on transitions, but subsequent reviews bundled a demonstrated
recovery-data defect with a broader lineage, settlement and retention audit.
That made individually sensible tasks an unnecessarily large release batch.
This section and phase 4's revised gate 3 take priority over older prescriptions.
The [holistic assessment and specialist sources](ci-retained-recovery-boundary-plan.md#holistic-assessment-and-specialist-guidance)
explain the change.

| Priority                                | Work and exit evidence                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Close the current CI blocker            | Preserve the rejected error and observed DELETE/journal state from the interrupted-recovery boundary. Reproduce the demonstrated cause locally before selecting a repair. The earlier ownership, asset, timer, configuration-history and inventory repairs have their own evidence and must remain intact. No blind full retry is the next gate.                  |
| Preserve the completed packaging repair | Keep the verified Alpine command-settlement fix and relevant checks after final image transformations. Validate changed reader code at its real serialized boundary; do not add a second full actor-build campaign.                                                                                                                                               |
| Preserve completed safeguards           | Keep the scheduler, guarded idle setup, source/input admission, deadlines, primary-error evidence and independent cleanup. Their regressions remain gates; they do not need another implementation pass.                                                                                                                                                          |
| Do not widen this batch by default      | A complete action-state auditor, generalized lineage protocol, automated reconciliation of every retention mode, new fixture framework and additional full qualification campaign are not prerequisites. Retain these review findings below and promote only a concrete requirement of the chosen repair or a reachable violation of an existing safety contract. |

The earlier ownership checkpoint is implemented and has local and focused
evidence. The next checkpoint must identify **which error prevented the
expected lost-DELETE rejection and whether DELETE was issued** before expanding
code. Use existing logs, acknowledged receipts and the maintenance journal;
do not weaken the error predicate, ownership checks or replay protection.

Keep the repair bounded by observable exits: local reproduction fails for the
known reason; the repaired connected case and relevant negative checks pass;
one focused CI run passes; develop's required checks pass; one authoritative
main qualification passes. An unavailable old trace need not be reconstructed
forever: retain the original uncertainty and obtain complete fresh evidence.
A full result still must prove responses, recordings, browser handoff, idle,
reuse, recovery and physical cleanup. A partial pass is never release approval.

Before adding another blocker, record its affected release invariant, a
reachable counterexample, the smallest faithful test and why existing guards
are insufficient. Findings without that connection stay follow-ups, not an
open-ended reason to postpone the main result. Any unresolved data-safety
question still blocks the destructive operation it affects; deferral is not
permission to bypass it.

Measure progress by boundaries closed and time to an actionable verdict,
using existing phase logs and receipts. Aim for useful local feedback in
minutes, with a sub-ten-minute target for the focused reproduction after
dependencies are ready; this is a feedback target, not a replacement timeout
or an SLO for the full build. Record cold setup separately. Keep the current
outer/cleanup deadlines and report release qualification, settlement and
staging reusability separately. No new metrics service or budget-only run is
needed before this repair.

## Clean local verification: implementation plan

### Required transition profile and hosted probe budget

The bounded implementation reuses the existing clean-checkout runner. Its
acceptance contract is the complete combined gate below; implementation or an
isolated passing stage does not establish end-to-end local acceptance:

1. Require a pre-push profile bound to an explicit base and source commit, with
   source/native checks, the existing real PostgreSQL/MinIO retained-data
   lifecycle, and the compiled Linux production endpoint pilot plus its
   deterministic worker scheduling regressions. A UI-source diff additionally
   requires an explicit complete browser shard. Missing, empty, skipped or
   failed required results must fail the command.
2. Keep the source container's credential/socket isolation. The Linux process
   pilot receives newly created private PostgreSQL/MinIO services through its
   existing external-fixture harness; no Docker socket is needed in that
   container. Use the fresh host checkout for the existing managed-data and
   browser tests; its asset publisher/reader remain pinned Linux processes.
   Bind fixture subprocesses to the validated local Docker context, rather
   than the user's default context or ambient `DOCKER_HOST`. Record each
   environment and exact source separately, and verify owned
   container/network cleanup even after cancellation or a lost reply.
3. Bound only the retained provider's upgrade/autoscaling workflow streams.
   Sizing is already excluded from retained operations, and the legacy GKE
   eviction gate is a separate consumer. Preserve the first 100 fast samples,
   then distribute a finite remaining execution budget through the approved
   operation window. Preserve continuous web observations, original in-flight
   response/recording witnesses, minimum sample counts and existing deadlines.
   Stopping a paced stream must wake its sleep without aborting accepted work.
4. Verify the actual entry points, maximum data volume, failed/skipped/empty
   result rejection, immutable checkout, cancellation and independent cleanup
   locally. Update the existing usage/qualification documents before delivery.
   Reuse earlier unchanged red/green evidence; do not add another Kubernetes
   qualification merely to test the wrapper.

These steps are implementation work, not permission to reuse a failed build or
to start staging. Phase 4's authoritative main evidence and phases 5–6 remain
separate gates.

The code review additionally closed four local-gate gaps: Git rename detection
must include a removed UI path; browser acceptance must match every selected
file and its actual passing tests; command logs must survive cancellation and
output-limit errors; and result readers must reject non-regular or oversized
files without masking an existing process failure. The command log sink and
artifact reader are shared by the existing runners instead of separate host
and Linux implementations. Focused regressions cover the rejected cases;
the final committed source still requires the complete combined gate.

### Outcome and scope

This is the historical scope of the first local-runner iteration. It is
complete; the required transition profile and current execution queue above
govern the next work.

Make local checks predict the corresponding GitHub checks from the same
committed source, without borrowing hidden build/install state from the
developer's checkout. The first deliverable covers the existing **source and
native-provider job**, which exposed the latest discrepancy. Deliver one
usable command before considering another profile. The coverage table below
is a boundary map, not a commitment to implement the other rows. Do not build
a general GitHub Actions emulator, a new qualification framework, or migrate
the release system to a self-hosted runner in this batch.

This remains a subplan of phase 4, not a replacement for the six release phases.
The prototype, reusable runner and required transition profile are complete.
Do not restart them as a new implementation project. Their passing local result
does not start a CI dispatch, develop/main delivery or hosted operation.

### Reassessment: gaps closed and complexity removed

- Prove the checkout/install/test slice before polishing a reusable runner;
  the earlier plan specified infrastructure before validating its hardest seams.
- Preserve committed PnP files and use package archives from the selected
  commit. Use Docker's existing cache and a small run summary instead of new
  cache or release-proof machinery.
- Use a real Linux checkout with an environment allowlist. Merely deleting
  `dist` from a Windows copy does not establish clean-source parity.
- Verify effective processor visibility and memory constraints. Docker CPU
  quota, CPU affinity and Node's worker count are different observations.
- Preserve CI phase coverage and bounds, and test fast failure cases with
  small fixtures instead of repeating every full suite for each cache/fault case.
- Remove the unsupported three-minute target. Require measured usefulness
  before adoption; existing CI qualification
  and the passed recovery evidence remain distinct and unchanged.

### Facts checked before choosing the design

- The authoritative recipe is `.github/workflows/studio-server-source-contracts.yml`.
  It installs without workspace builds, checks formatting, runs
  `scripts/ci/verify-rollout-source.mjs`, installs native tools, then runs that
  same entry point with `--native-provider`. The shared test lists already live
  in `scripts/ci/rollout-test-suites.mjs`.
- Source/native Node is pinned to **24.22.1**. The native installer defaults to
  **kubectl 1.36.6** and **Helm 3.22.1**. Use that installer's checksum checks;
  do not substitute the actor's separately rebuilt binaries. The wider build
  workflow currently asks for Node major `24`, so that is a different contract
  whose resolved patch version must be recorded before adding a build profile.
- The [successful source job in `47716666940/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47716666940/job/146294437510) used **Ubuntu 26.04**, runner image
  `20261129.15.1`. Our earlier local container used Debian. Matching Node alone
  does not establish OS/tool parity. A Linux container also shares the local
  Docker/WSL kernel; it cannot reproduce every hosted VM/kernel property.
  Because `ubuntu-latest` is moving, a local offline run can record parity
  with the last observed CI image, not prove which hosted image will run next.
- `.pnp.cjs` and `.pnp.loader.mjs` are intentionally tracked zero-install files.
  `.github/actions/setup-yarn/action.yml` verifies them and caches
  `.yarn/install-state.gz`. Preserve the committed loaders; discard only
  untracked/ignored installation and workspace-build state. Run
  `scripts/checks/check-pnp-install-state.mjs` and its `--fresh` check at the
  appropriate boundaries. The later one-off helper incorrectly expected the
  tracked loaders to be absent and is not accepted clean-install evidence.
- The earlier successful local source/native run excluded workspace `dist`
  but copied installed dependencies. It is useful evidence for the repaired
  import boundary, not proof of a fresh dependency installation. Its synthetic
  Git index also did not reproduce a real checkout. The replacement must use
  actual Git metadata at the selected commit.
- During the preceding verification, the PC had 14 logical processors and 64 GiB RAM; Docker received
  14 processors and about 19.5 GiB. The [public GitHub Linux job](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) has 4 vCPUs and
  16 GB. The same suites took approximately 28s/14s locally versus 51s/21s in
  CI for source/native tests. Those figures exclude different setup costs and
  do not establish a whole-workflow speedup.

### First implementation gate: clean checkout prototype, December 7

The disposable prototype now demonstrates the boundary with a real bare Git
snapshot and a fresh Linux checkout/index, excluding the original working
directory, home, Docker socket and credentials from the test container. It
preserves tracked PnP loaders, installs with the existing immutable skip-build
command, and checks loader freshness before running the existing verifiers.
The container used Node 24.22.1, four visible processors and a verified 16 GiB
memory limit. No compiled workspace output or installed dependencies were copied.

| Selected source                            | Result                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `3d72b888ed81b0dd0023dfea200413ba93542dbb` | The corrected prototype produced exactly one source-suite failure: the missing `packages/node/dist/esm/index.js` export. Native work did not start. Container cleanup was confirmed.                                                                                                                     |
| `bb431afb74226ab582fcf4cf18616af47c35c808` | Fresh installation and formatting passed; source tests passed 1,224 with six expected skips, the additional observation/shutdown groups passed 10/3, and native tests passed 200 with one expected skip. The checkout remained clean, no core/node `dist` appeared, and container cleanup was confirmed. |

Two prototype assumptions needed correction before this result: Docker Desktop
uses cgroup v1 here, and the minimal Ubuntu image initially omitted `unzip`,
which the existing artifact-reader test actually uses. The first resource
probe and an interrupted corrected-source attempt are not passing evidence.
The final image includes `unzip` and probes the required utilities before
checkout. Support both cgroup layouts in the reusable command and retain a
negative capability check so a missing utility fails before the suite.

Evidence is checkout-local under `.data/clean-local-prototype/`: `bad.log` and
`bad.json`, `good.log` and `good.json`, plus the earlier diagnostic logs.
Both final runs used tool image
`sha256:7b67d5216e26801c17faba72e3402802f98dc753848491022bdb4e57b99eaa7b`.
The successful container run took about 2m19s, including its checkout/install
and native downloads, but excluding host snapshot and image preparation.
This is not a measured end-to-end speedup against GitHub.

This completed step 1 before the reusable runner was implemented. The final
result below closes the remaining local steps. The prototype alone did not
supply contract-drift checks, per-phase deadlines, bounded results or the
cancellation/lost-reply regressions, and did not qualify a release.

### Implementation result, December 7

**Local steps 1–5 are complete. The six-phase release plan is not complete.**
`scripts/ci/rehearse-source-contracts.mjs` now supplies the single local
command. Its Dockerfile has the verified dependencies, and its regressions
are registered in the existing source suite. No hook, new CI lane or
automatic dispatch was added. Usage, limits, evidence and recovery are in
[clean local source checks](clean-local-source-checks.md).

| Gate                                            | Verified result                                                                                                                                                                                                                                                            |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fast regressions                                | 15 passed; the real Docker case is explicitly opt-in. Covers source-contract drift, resources, shared deadlines, phase failure, truthful completion, ownership, lost replies and log-write failures.                                                                       |
| Real Docker regressions                         | Passed all eight short scenarios in about 44 seconds: fresh Git/PnP state, repeat use, valid offline installation, missing/corrupt archives, wrong Node identity, cancellation and lost creation acknowledgement. Uses the full command's container arguments and cleanup. |
| Historical failure through the reusable command | `wrapper-historical-02` reproduced exactly the missing built Node export on `3d72b888e`, stopped before native work, and confirmed container and temporary-file cleanup.                                                                                                   |
| Complete source/native check                    | Temporary review snapshot `80580176c9d664062b23173429d8be305bbf0773` passed with 1,239 source tests and seven expected skips, the additional 10/3 checks, and 200 native tests with one expected skip. Final source integrity and both cleanup checks passed.              |
| Repository checks                               | Full `test:style`, final formatting, documentation links and diff checks passed. The working branch and original Git index were preserved.                                                                                                                                 |

The complete run took **2m30s** including preparation, both source transfers,
installation, checks and cleanup. It reused Docker layers; its preparation
phase took about eight seconds. The first cold image preparation took about
50 seconds. These are measured local results, not a hosted critical-path
speedup claim. The final tool image was
`sha256:771651eeb54e507734c8ae04eb6dc00783bd3709cd1715c5d7002df1738636b7`.

The small Docker tests caught two wrapper mistakes before the final full run:
the selected logging-driver options were incompatible, and an empty Git
template omitted `.git/info`. Both were fixed and exercised using the real
creation/checkout functions. An initial offline Yarn fixture also needed its
canonical lockfile header/line endings; the corrected positive control passed
before the archive-negative cases were accepted.

Final evidence is in `artifacts/local-ci/wrapper-final-source-01/summary.json`,
its `job.log` and `runtime/result.json`. The historical wrapper result is in
`artifacts/local-ci/wrapper-historical-02`; the short Docker and style logs
are in `.data/clean-local-prototype/`. The review snapshot has the completed
code and documentation before these result-only status updates. Code identity
is checked separately; a future push still needs verification of its actual
commit. The next broader checkpoint remains develop/main delivery and an
authoritative main qualification, followed by the guarded staging/production
sequence. The successful focused recovery evidence remains unchanged.

### Develop follow-up: connection-map browser observation, December 7

Commit `2ac734b87` passed its exact-commit local source/native check and develop
Build `47720951444/1` (17 jobs). Develop Studio Server verification
`47720951407/1` failed one browser case in editor shard 1: the wide connection
map's geometry helper dereferenced a temporarily absent `.connections-scroll`.
The shard had 120 passing cases and one failure; the other two failed jobs
were aggregate checks. The failed artifact `16017829644` was downloaded and
verified against SHA-256 `35b6a17907548c17a7ac344e5a9cc02cfb46f688953dc574265233d915e7338d`.
Main remains unchanged, and no main qualification or staging operation began.

The trace shows an accepted map and wide geometry followed by another layout.
The failure screenshot shows "Arranging project connections…"; the subsequent
DOM snapshot contains the map again. The application deliberately removes the
map while arranging a new graph. The demonstrated defect is the test's
unchecked nested lookup, not evidence that this legitimate transition fails.

This was outside the clean local runner's source/native coverage. A clean
checkout does not supply missing browser coverage or control asynchronous DOM
states. Do not label this as a failure of its completed source job, or claim
that adding one ordinary browser pass guarantees discovery of timing defects.

The bounded correction keeps the existing 20-second expectation deadline and
all width, viewport-gutter, overflow and panning assertions. Missing layout
produces an unavailable sample rather than zero overflow. Related geometry is
sampled together, and resize checks wait for a complete acceptable sample.
A focused native-browser regression reproduced the exact null dereference
before the fix, passed afterward, and it and the real wide-map case passed
eight repetitions each. The full affected shard then passed all 122 cases
locally in 3m55s with Node 24.22.1, Windows Chromium and two workers, with no
skips or retries. Its fresh Studio Server build took 1m51s. This measures the
existing local environment; it does not yet validate the new clean-checkout
command or its Linux Chromium runtime.

Before any replacement CI attempt:

1. **Complete:** run the local affected browser shard using the existing build
   and Playwright runners. Preserve the original CI artifact and red/green proof.
2. **Complete:** add the user-requested optional Playwright gate. Require an explicit CI
   shard, a fresh checkout/install/build, the pinned Linux Chromium image,
   bounded execution and independently confirmed cleanup. Keep the fast
   source/native mode unchanged. The Node build/test host remains this PC,
   with Docker available to real-service fixtures; document that platform
   difference instead of mounting the host Docker socket into the source
   container. Record the selected specs and skipped cases; one selected shard
   never claims all browser coverage. Measure local build, browser setup and
   test times separately against the same CI shard's 8m42s job / 7m54s test
   step before claiming a speedup.
3. Update the recurrence note, commit the bounded correction, pass its
   applicable local gates, then deliver through develop again. Do not merge
   main or rerun the failed source unchanged.

The exact-commit clean command passed at `7eb03d36fbda52302600a72d144373c5269ca95e`:
`artifacts/local-ci/browser-shard1-01/summary.json`. Source verification passed
1,243 cases (seven expected platform/opt-in skips), its two companion checks
passed 10 and three, and native verification passed 200 (one expected platform
skip). The fresh host checkout/install/build and pinned Linux Chromium then
passed all 122 browser cases without skips, retries or infrastructure errors.
Both owned container IDs and labels were independently confirmed absent, as
were the snapshot, build context and browser checkout. No source changes or
temporary containers remained in that isolated run.

Observed timings were 1m55s for the fresh build, 10s for cached-image browser
setup, 5m20s for the browser tests and 10m36s for the complete source/native plus
browser command. The previous CI shard's test step took 7m54s; its 8m42s job
excluded the shared build. These are single-run observations with different
hosts and cache states, not an interchangeable whole-workflow benchmark. The
earlier 3m55s Windows-browser measurement is not the Linux-browser result.

This closes the local browser addition, not phase 4: the corrected develop
workflows and authoritative main qualification remain required. Documentation
updates recording this evidence do not change the tested implementation.

### Develop follow-up: auto-dismissed recording toast, December 7

Develop `7012743bd` passed Build `47725587618/1` (17 jobs). Verification
`47725587652/1` passed 20 jobs and failed one independent browser case plus
its two aggregate checks. Editor shard 1 passed 121 cases, including both
connection-map regressions, and failed `deletes a run and opens replay through
serialized recorder APIs` in `run-recordings-modal.spec.ts`.

The trace shows the first error-toast close succeeding and the second close
waiting for animation stability until the toast detached. The test then
waited for that absent close button until its 180-second deadline. The final
screenshot retains the loaded recording and its Unload control, with no toast.
The installed Toastify default is a five-second auto-close, and the application
does not override it for this error. This is a demonstrated test-observation
race; it does not establish a recording-load or retention defect.

Artifact `16019583707` was preserved and verified against SHA-256
`5cf4dfc8159ec4746269d8b2cb3bb38a145c3805f95705267c3e8e22a49f8262`.
The CI log confirms removal of its owned browser. The local clean shard had
passed this case; one pass does not expose every possible animation schedule.

Remain within phase 4 and complete these bounded steps before another push:

1. Reproduce the close-versus-expiry boundary locally with the real replay
   journey and an animated close control, preserving the failing result.
2. Assert the error text, natural toast removal and retained replay state.
   Manual dismissal is not part of this scenario's contract. Keep the normal
   deadlines and avoid forced clicks, retries or application timing changes.
3. Apply the same observation correction to the adjacent read-only replay
   warning in `recording-playback-history.spec.ts`, which uses the same default
   auto-close and manual-close assumption. The bounded search found these two
   explicit Toastify close-button interactions in the browser suite.
4. Pass focused red/green checks, the affected replay scenarios and the clean
   local shard. Record results and final source identity, then deliver through
   develop once. Main still requires the complete successful develop gate.

Local checkpoint: the real replay scenario, with its close control kept in
motion, reproduced the same detach-while-clicking failure under a 45-second
diagnostic limit. The corrected scenario retains this controlled motion as a
regression, observes both expected error messages and natural toast removal,
and continues to require the retained recording and normal unload behavior.
The adjacent warning now uses its existing hidden-state assertion without
the incidental click. No application timing or normal test deadline changed.
The repaired scenario and all five replay variants passed three repetitions
each (18 cases, 1m41s, two workers, no skips/retries). Evidence is under
`.data/ci-release-7012743bd/toast-red*` and `toast-green*`. The exact-commit clean
source/native and Linux-browser run is the next gate; no new CI run has started.

### Main follow-up: retained web assets, December 7

The toast repair subsequently passed the exact-commit clean source/native and
122-case Linux browser gate at `e40667889`, including independent cleanup.
Develop's 17 Build jobs and 23 verification jobs then passed. Main merge
`06ada83c7` has the identical source tree, and its installed-predecessor check
selected the actual production manifest `551c7693…`, not the differing published
head. Main Build passed all 17 jobs.

Authoritative Build Images `47731615541/1` failed one independent upgrade job;
its HA aggregate also failed, with 34 successful jobs and five skipped optional
jobs. Image builds, scans, smoke, ordinary verification, scheduling, lease loss
and lost acknowledgement passed. The compact actor passed guarded upgrade,
caller handoff and browser verification, then rejected an unreferenced stored
object during `settle-fixtures-and-return-to-idle`. Accepted work was settled;
the actor, browser and all four owned Kind containers were removed. Idle, reuse,
interrupted recovery and complete release qualification were not established.
Artifact `16021984972` is verified against SHA-256
`991a5faf2a44bee79be7fcd01fa3073b24dbf053f8b0c6be3fb1e5eb499819cb`.

The object identity was omitted from that diagnostic. A focused local
counterexample demonstrates that history capture discards an acknowledged
baseline by passing the current snapshot as its own baseline. The direct CI
lifecycle also never captures the old frontend's baseline before replacement.
Actual immutable predecessor/candidate image catalogs contain 75 objects each,
including 14 objects unique to the predecessor. The production publisher keeps
these old assets for loaded clients; the current-web-only ownership check rejects
them. Both read-only image-probe containers were cleaned. Evidence is under
`.data/ci-release-e40667889/`, including `web-asset-catalog-comparison.json` and
`reproduce-web-asset-history.mjs`. The precise rejected CI key was not retained;
do not claim these diagnostics excluded every other unreferenced-object cause.

Complete this bounded repair before another qualification:

1. Add failing regressions for an acknowledged old asset baseline followed by a
   new frontend, including the exact shared cleanup entry point. Add real
   PostgreSQL/MinIO coverage using the production asset publisher; keep the
   current retained-row, deletion-outbox and three-owner checks.
2. Read only the journal-acknowledged baseline file when preserving history.
   Validate its filename, hash, operation and namespace; preserve the failed-CAS
   fence. Carry exact old/current asset identities through cleanup and reuse.
   Reject absent, changed, foreign or unacknowledged evidence; never admit an
   arbitrary object merely because it has a web-assets prefix.
3. Capture the required old baseline in the compact CI lifecycle before the
   upgrade and before accepted traffic. Reuse the existing capture mechanism
   and private artifact directory. Establish the new seed installation's
   namespace/registry/operation origin before handing it to the next owner;
   do not invent an origin for a legacy installation. Require capture to
   succeed before browser or held traffic starts. Review the normal provider, focused prime,
   maintenance and successor paths for the same assumption; do not expand a
   candidate-only recovery diagnostic into a substitute for old/new acceptance.
4. Preserve bounded, redacted ownership diagnostics for rejected stored objects:
   key hash, object family and which verified reference/catalog matched. Keep
   original failure, accepted-work settlement and physical cleanup separate.
5. Pass the focused red/green, real-store, source/native and relevant packaged
   checks locally. Use the existing managed-provenance CI job for the focused
   regression after develop delivery. Only after develop passes, deliver through
   main and run one authoritative qualification. No larger deadlines, blind
   retry, staging reset or release selection from the failed build is allowed.

The bounded implementation now reads the acknowledged baseline in shared
cleanup, checks exact old/current asset representations, records the seed's
origin and requires pre-upgrade capture in the compact lifecycle. Required
capture propagates its original error; ordinary optional provider diagnostics
retain their previous behavior. No application retention policy, history
format, outer deadline or reset authority changed.

The local counterexample failed at the original unreferenced-object check
before the repair and passes after it. Negative cases cover missing,
oversized, tampered, foreign and unacknowledged inventories, changed known
assets, unrelated neighbours and a changed journal acknowledgement. The
actual seed/next-owner lifecycle test covers both successful capture and
missing-origin rejection before starting browser or held traffic.

The real PostgreSQL/MinIO regression passed with the production asset
publisher, serialized inspector, shared fixture removal and three owners.
Old bytes survived cleanup and the new frontend's reader served the old file;
an unrelated object was rejected. The first fixture launch emitted duplicate
JSON; the next exposed different Windows/Linux compressed bytes. These were
local fixture failures, preserved under `.data/ci-release-e40667889/`, and
resolved by running publisher and inspector in the same pinned Linux runtime.
The passing log is `asset-provenance-managed-03.log`. Independent inspection
found no remaining fixture containers or networks (`asset-fixture-cleanup.json`).

Adjacent paths were checked: the normal provider already captures its
baseline and now passes its private directory to the same cleanup reader;
successors inherit the existing sealed history/origin and still capture their
own additions; candidate-only recovery prime needs no old/new catalog; reset
inspection keeps its exact settled-snapshot checks. Final source/native gates
and develop/main delivery remain required. Main `47731615541/1` is still failed
and no hosted action has started.

The working-source rollout suite passed 1,254 tests with eight explicit
platform/opt-in skips, plus all ten ordinary-observation and three shutdown
checks. Repository style/policy checks and the API type check passed. The next
gate is the fresh committed-source Linux source/native run; these local
results do not qualify the failed main build or complete phase 4.

### Main follow-up: process replacement observation, December 7

Main `47739785956/1`, source `b8f36a2a1`, failed in API shard 1/4's
`Verify hosted process execution contracts` step, specifically the compiled
`endpoint-pilot.js --production`. The original CPU-bound request settled and
the detached child was confirmed absent. Its subsequent ten-second observation
of a ready replacement expired. The preceding circular-value/BigInt/getter
messages belong to expected negative cases, not this failure. The job ran Node
24.22.3; the clean source/native gate used pinned 24.22.1. That difference is
recorded, not yet established as a cause. The same source passed develop.

The retained-asset regression passed in main too. This failure does not prove
that repair failed, and it does not qualify the release. The job log is saved
as `.data/ci-release-b8f36a2a1/main-api-shard-1-failure.log`.

A deterministic regression reproduced a concrete supervisor defect consistent
with the failed boundary. Reconciliation read the clock just before a retry
deadline; scheduling read it just after the deadline and dropped the only
wake-up. The old code then had zero ready workers indefinitely. Passing the
reconciliation decision's timestamp into scheduling fixes this without changing
backoff or any deadline. Worker/pool tests pass, including a startup-permit case
that must remain asleep without a zero-delay retry loop. The CI failure omitted
worker states, so do not claim its exact internal state was observed. The
compiled pilot now records bounded state changes. A real Linux Node 24.22.3
reproducer uses the actual process owner, PostgreSQL/MinIO and endpoint pilot
with a controlled clock crossing: the old supervisor loses its wake-up and
fails the unchanged ten-second observation with no worker; the repaired
supervisor becomes ready in about three seconds and returns the next response
without replay. Six unforced old-code runs passed, confirming why an ordinary
retry would be inconclusive. The 64 related worker/pool/service/isolation tests
pass. The repaired controlled case and three repaired unforced full pilots
passed on Linux Node 24.22.3; owned fixture cleanup was independently checked.
The working-source suite (1,254 passed, eight explicit skips, plus 13 companion
checks), repository style/policy and API type check passed. The final committed
clean Linux/browser gate at `40c892dfc` passed, including all 122 browser cases
with no retries or skips. Develop/main delivery remains pending. Evidence is under
`.data/ci-release-b8f36a2a1/process-repro-01/` (`results-03` and `results-04`).
The clean run is `artifacts/local-ci/replacement-wakeup-01/summary.json`; source,
browser and temporary-checkout cleanup all passed.

1. Preserve final main outcomes and cleanup. Capture bounded supervisor states
   at the first replacement-readiness failure; the current error omits whether
   the owner is warming, retiring, fenced, exhausted or simply late.
2. Reproduce the cancellation/replacement boundary locally with real Linux
   processes, the same compiled entry and Node 24.22.3, using PostgreSQL/MinIO
   where the endpoint pilot needs them. Separate a replacement defect from an
   observation-window defect using state evidence. Do not increase the timeout
   or repeat a cloud run to guess which explanation is correct.
3. Fix only the demonstrated cause and add a regression for that transition.
   Preserve process-tree exit, accepted-work settlement, finite crash recovery
   and no replay of the cancelled request. Keep a failed observation failed
   even if a diagnostic later sees recovery.
4. Run the affected compiled process contract, relevant worker/pool regressions
   and final source/native/style checks locally. The source/browser clean
   profile does not currently cover this compiled Linux process contract;
   record that coverage boundary explicitly rather than crediting it as passed.
5. Deliver through develop only after those gates pass. Require green develop
   before another single authoritative main qualification. Main
   `47739785956/1` cannot become an approved build from its successful image jobs.

### Main follow-up: configuration comparison during history capture, December 7

The same main run has a second independent failure in the compact upgrade.
Its original callers and browser checks passed, and accepted work settled.
Cleanup then failed at the global-system-configuration hash comparison
(`staging-data-provenance.mjs:328`), before idle/reuse/recovery could complete.
All four owned Kind containers and the actor/browser were removed. The verified
failure artifact is `16025634706`, SHA-256
`a898119b07c2cbadae3d7496f61da4bb15e260db44e47bf6d34a8da583bf4c04`.
The diagnostic omitted the table name; do not claim which table changed or
that application settings were lost. This is not the worker-timer failure.

Wiring the old asset baseline into history capture also applied its global
configuration-stability check. That comparison belongs to a destructive reset
proof; ordinary fixture removal does not remove or preserve global configuration
as fixture history. A real settings write can change revision/encryption metadata
even while preserving the value. The local reproducer must retain that
distinction rather than blanket-allowing unknown objects or weakening reset.

1. Reproduce with an acknowledged old asset baseline and a normal global
   configuration revision. Cover both the shared history function and real
   PostgreSQL/MinIO with the production settings writer.
2. Keep one ownership validator, but separate its configuration-comparison
   baseline from its acknowledged object baseline at the private history
   boundary. Public provenance/reset checks retain their strict comparison;
   history projects only owned fixture rows/objects and accepts current global
   metadata without granting it object ownership.
3. Add negative checks: reset still rejects changed configuration, global tables
   cannot introduce object references, and foreign objects/rows remain rejected.
   Add a redacted table name, row fingerprint and row counts to configuration
   failures so another discrepancy identifies its first boundary.
4. Complete the timer repair's local gates and this focused real-store check,
   then validate the final source. The current clean browser run remains useful
   for the unchanged timer/application source; it does not replace validation of
   these additional ownership changes. No new CI or hosted action until both
   repairs have their local evidence.

The focused unit reproduction and the real PostgreSQL/MinIO reproduction both
failed at the original configuration assertion before the repair. The repair
keeps one private validator, gives history capture a separate current metadata
baseline, and leaves the public/reset entry unchanged. All 77 affected source
checks pass, including every known global table, diagnostic redaction, changed
and removed reset configuration, foreign objects, baseline identity and the
shared cleanup lifecycle. The real-store green run passed, preserving the
settings revision, old assets, recording bytes and three-owner handoff; its
containers and network were independently confirmed absent. The full working
source suite passed 1,261 tests with eight explicit platform/opt-in skips, plus
all 13 companion checks. API type checking and repository style/policy pass.
The clean browser run passed 122 cases for unchanged application code at
`40c892dfc`; final committed-source validation remains pending for these added
provenance changes. This is not a passed main qualification. Evidence is under `.data/ci-release-b8f36a2a1/` in the
`configuration-history-*`, `configuration-source.log` and
`configuration-api-types.log` files.

### Main follow-up: recovery inventory volume, December 7

The combined repair at `ff9a0f275` passed the exact-source local gate, all 122
local browser cases, all 40 develop jobs, and main's process execution check.
Main `47746985641/1` then reached a later boundary: its compact lifecycle passed
the original response/recording, guarded upgrade, browser, fixture cleanup,
idle and reuse, but recovery's `read-baseline` failed. The verified failure
artifact is `16029744384`, SHA-256
`1d0b1038d508febf536e91cbe8bc5a47ca3680e22138134687e243e5eed2ced1`.
The failure points to the serialized reader's two-MiB inventory assertion
after 4,299 rows and 1,361 objects. Accepted work settled and all four original
Kind containers were removed. There was one independent failure; its aggregate
gate also failed. Final counts are 34 successful jobs, two failed and five
skipped. No hosted operation or new retry has started.

This is a volume boundary between the connected traffic fixture and recovery,
not a recurrence of the scheduler, timer or configuration-history failure.
The HTTP continuity stream currently waits only 25 ms between completed
requests. Its generated durable history therefore depends on both runner speed
and rollout duration; a small focused fixture did not exercise that volume.

1. Preserve the artifact, final job outcomes, original responses and cleanup
   evidence. Map the serialized failure to its exact source before changing a
   limit or treating it as pagination failure.
2. Measure the complete snapshot, registry history and transport budgets with
   realistic persisted runs. Reproduce the old volume failure locally, and
   check the traffic producer's maximum volume over the existing lifecycle
   deadline. Keep continuity, capacity and recovery claims separate.
3. Prefer a bounded continuity request cadence if it preserves the continuous
   request stream and original in-flight witness within the existing inventory
   limits. Keep failures visible and never stop sampling early merely because
   a counter is full. Do not loosen ownership, drop records from the census or
   increase one buffer without checking the downstream limits.
4. Add the cadence/volume regression and a real PostgreSQL/MinIO boundary check.
   Verify the affected callers and exact final source before another develop
   delivery and one authoritative main qualification. Do not rerun the full
   failed build to discover whether the same boundary happens again.

The real-store experiment reproduced the same byte assertion after normal
cleanup at 1,447 completed recordings: 2,326,834 bytes exceeded the unchanged
2,097,152-byte limit. Its 751-recording counterpart passed history capture,
deletion and all three owners. The compact caller now uses a two-second interval;
its original 25-minute deadline gives at most 751 samples including the immediate
first request. A deterministic test first failed on the old cadence and passes
on the new one while requiring sampling to continue for the full observation.
The inventory and history bounds, in-flight witness, failure handling and
non-replay rules remain intact. Some other HA callers require 100 samples and keep
their existing behavior. Before hosted qualification, inspect its retained
traffic producers against the same data budget; do not assume this CI-specific
cadence also changed them. Final-source validation remains required.

The permanent managed regression now retains 751 completed recordings through
the production writer, cleanup and three-owner handoff. It passed in 35.5 seconds
with a 1,212,834-byte post-cleanup inventory; all owned containers and the network
were independently confirmed absent. All 137 focused cadence, lifecycle,
provenance and reset tests and the API type check passed. The working-source
suite passed 1,264 tests with eight explicit skips and all 13 companion checks.
Repository style/policy passed. The final committed-source gate remains before delivery.

### Develop follow-up: modal close and reopen, December 7

Develop `47752378505/1`, source `67d85df88`, passed the volume and other runtime
checks but failed editor shard 5/6 in `project-settings-modal.spec.ts:431`.
The test closes project settings while its original read is pending, then
reopens it to verify that a late response cannot replace the new review/draft.
The trace confirms that Close completed and the modal count reached zero.
Before the following project-row click, a settings modal appeared again; its
blanket intercepted that click until the unchanged three-minute test deadline.
Do not classify this as a slow locator or increase that deadline.

The verified artifact is `16031367777`, SHA-256
`77d56cb8afd16ae27707a0654927cbb434e7977a5dafb7cde70f7a41a11dd404`.
The screenshot and trace are retained under `.data/ci-release-67d85df88/`.
This commit did not change the application UI. A successful ordinary repeat
would not explain the observed reopening.

1. Reproduce close versus pending tree/review updates with the real browser UI.
   Inspect the controller's synchronization writer and retain the original
   delayed-read case. Distinguish a state resurrection from a test-only overlay
   observation problem before choosing the repair.
2. Fix only the demonstrated writer/observation boundary; add a deterministic
   regression for a closed modal and for a different modal opened afterward.
   Preserve the original response, new review and unsaved draft checks.
3. Run focused repeated browser cases and the complete local shard 5/6, then
   final source/style checks. Require a successful develop run before main.

The controlled Chromium reproducer closes the real modal at the tree commit,
before React flushes the pending synchronization effect. The unchanged source
restored the modal and failed the closed-state assertion. The controller used
an unconditional snapshot replacement from that effect; the repair applies it
only while its captured modal snapshot still owns the current state. The test
also opens a different project afterward and checks that its next tree refresh
preserves its unsaved draft. The original delayed-read test remains intact.
The repaired working source passed all 12 focused Chromium cases: four repeats
each of the close/refresh regression, the original delayed-read case and the
same-path replacement case. Frontend build and the publication type check passed.
Evidence is in `.data/ci-release-67d85df88/`: `tree-close-red-04` and
`modal-ownership-green-02`. Ordinary eight-repeat success before the controlled
reproduction is not accepted as root-cause proof. The complete clean-source
and shard 5/6 gates still precede delivery.

### Coverage: what belongs where

| Check family                                                                                | Local role                                                                     | Scope and retained CI responsibility                                                                                                                                                      |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source contracts and native-provider fixtures                                               | First supported clean profile; run before CI-sensitive pushes                  | Exact existing commands and full registered suites. GitHub repeats them independently.                                                                                                    |
| Formatting, repository policy, type checks and compilation                                  | Run relevant existing commands against the isolated source                     | Build output must be produced from that source when required. Preserve the current build/export dependency order; do not run all build jobs for a tooling-only edit.                      |
| Real PostgreSQL/MinIO regressions                                                           | Keep the current real-service tests for affected storage/ownership changes     | Their service ownership, networking and cleanup must be preserved. A Windows-hosted run is not silently relabeled as the Linux managed lane.                                              |
| Browser/editor tests                                                                        | Run the applicable existing Playwright profile for UI changes                  | Preserve browser version, built frontend, server configuration and actual user journey. Do not substitute a DOM-only check for browser acceptance.                                        |
| Candidate images and focused Kind diagnostics                                               | Optional local diagnosis using exact image identities and the existing harness | Published images, scans and authoritative main qualification still require their existing producer/evidence contracts. Do not make a full Kind lifecycle mandatory for every source edit. |
| Signing, publication, OIDC, protected staging/production and platform-specific desktop work | Leave on its existing trusted/platform-specific path                           | Never simulate trusted run IDs or credentials to manufacture release eligibility. Local receipts remain diagnostic.                                                                       |

### Ordered implementation and validation gates

1. **Prove one vertical slice before building the wrapper.** The first version
   supports only the existing source/native job on this Windows PC's local
   Linux/amd64 Docker engine. Establish its requirements from the workflow,
   setup action, native installer and existing test registries. Include the
   actual OS, Node version, shell/Git utilities, unprivileged test user,
   loopback networking, command order and deadlines. Do not infer the source
   environment from the separately packaged Alpine actor.

   Prototype a real detached checkout of one selected commit, fresh dependency
   installation, and the two existing verifier invocations. Keep this prototype
   small and disposable. Standard Git shallow fetch/checkout is sufficient;
   do not invent a source archive format, Git transport or cache manager.
   Prove that the selected commit remains usable when the original worktree
   and its ignored files are unavailable to the test process.

   **Gate:** before generalizing the command, this slice must reproduce the
   missing-workspace-build failure and run the known-good source. If source
   transfer or image preparation dominates the work, measure and fix that
   boundary before adding more features. The earlier scratch helpers do not
   satisfy this gate.

2. **Package the proven slice as one small local command.** Proposed files are
   scripts/ci/rehearse-source-contracts.mjs, its focused unit test, and
   scripts/ci/local-source/Dockerfile. Keep the host bootstrap on plain Node
   built-ins so it can start without a working PnP installation or compiled
   packages. It must be safe to import and show help without starting Docker.
   Record the wrapper version separately from the source under test: the new
   wrapper must be able to diagnose an older commit that does not contain it.

   Accept an explicit commit SHA and an owned output directory. Resolve and
   verify the source with replacement objects and external fsmonitor disabled.
   Use one self-contained temporary Git snapshot and a real Linux checkout,
   including HEAD and index, at that SHA. Match the source job's sparse
   projection; do not use a fabricated index or copy the Windows worktree.
   The snapshot must not depend on live Git alternates, the developer's index
   flags or copied hooks/configuration. Unrelated dirty work is outside the
   selected commit and must not be changed or included.
   Do not reuse the actor verifier with a different sparse policy or weaken
   that verifier to accommodate this local tool.

   No original checkout, home directory, host Docker socket or cloud
   credentials enters the test container. Build the tool image from the
   minimal reviewed recipe/installer inputs, not a blanket Docker build
   context of the development directory. Verify the Docker endpoint is local.
   Construct the test environment from a small allowlist rather than copying
   the host environment and trying to remove selected dangerous variables.
   The target commands and working directory come from the selected checkout.

   Preserve its committed .pnp.cjs and .pnp.loader.mjs. Recreate ignored
   install-state and unplugged packages with the pinned Yarn command.
   Package archives already come from that commit's .yarn/cache: there is no
   separate package-cache overlay to design. Reuse Docker's normal immutable
   tool-image cache, with image identity and actual tool versions checked.
   Workspace build output is not cached in this first version.

   Use an Ubuntu 26.04 base pinned to a reviewed digest and the source job's
   Node/native tools, not the actor's rebuilt binaries. This matches the
   relevant user-space contract, not GitHub's complete VM image or kernel.
   Add an early capability check for utilities actually exercised by the
   suites; a Node version check alone would repeat the Alpine/ps mistake.
   Keep dependencies and capability checks bounded by the existing test
   harnesses rather than enumerating every utility on a GitHub runner.

   The default final check targets the source job's resource class. Verify
   effective memory, CPU quota/affinity and Node's availableParallelism;
   merely supplying Docker --cpus=4 does not establish a four-processor view.
   Docker's [CPU quota and CPU-affinity controls](https://docs.docker.com/engine/containers/resource_constraints/#cpu)
   have different purposes. Observe effective cgroup memory and Node worker
   availability inside the container instead of trusting host totals. Match
   the four-processor concurrency where supported; do not imply that CPU
   model, scheduler behavior or hosted VM performance is identical.
   Preserve the verifier's own test selection/concurrency. Full-power
   interactive tests remain available outside this final check; do not add a
   second mandatory full run or promise identical CPU performance.

   **Gate:** the known-good source runs from fresh state with the correct
   HEAD/tree, tracked loaders, environment and tool capabilities. Wrong
   source/tool identity and unsupported local Docker configuration stop
   before tests. All remaining hosted/local differences are stated.

3. **Execute the existing phases, with simple and truthful results.** Reuse
   scripts/ci/verify-rollout-source.mjs and its test lists unchanged. Use the
   existing release-workflow-policy checks as the authority for job shape.
   Add only a narrow local/CI contract check for command order, pins and
   required phases; do not execute arbitrary YAML or maintain a second test
   registry. A changed workflow that the local adapter does not support must
   produce an explicit unsupported-contract result, not silently omit work.

   The recipe, inside the fresh checkout, is:

   ```text
   node scripts/checks/check-pnp-install-state.mjs
   node .yarn/releases/yarn-4.17.1.cjs install --immutable --immutable-cache --mode=skip-build
   node scripts/checks/check-pnp-install-state.mjs --fresh
   node .yarn/releases/yarn-4.17.1.cjs prettier:check
   node .yarn/releases/yarn-4.17.1.cjs node scripts/ci/verify-rollout-source.mjs
   # Native setup: existing install-native-provider-tools.sh and verified paths
   node .yarn/releases/yarn-4.17.1.cjs node scripts/ci/verify-rollout-source.mjs --native-provider
   ```

   The --fresh PnP check is an additional local integrity check, labelled as
   such. Do not alter tracked files, regenerate an accepted baseline, or build
   workspaces to turn a source-only failure green. Verify final tracked-source
   identity and the absence of unexpected workspace build output.

   Keep the current eight-minute source-job budget, five-minute checkout
   ceiling, and two-minute native-setup/native-test limits as separate,
   enforced bounds. Start one monotonic eight-minute job clock before source
   materialization; every phase deadline is also capped by its remainder.
   One-time tool-image preparation is a separately timed, bounded operation.
   Determine its finite default from the initial cold-preparation measurement
   before adopting the wrapper; do not borrow time from the job clock.
   After failure or job expiry, allow at most one minute for owned cleanup;
   that reserve cannot run more checks or extend a test deadline. These local
   setup/cleanup caps are not performance promises. Stop dependent phases at
   the first failure.

   Reuse existing command cancellation and settlement helpers. Own resources
   by per-run IDs and actual container IDs, never only names. Handle Ctrl+C,
   timeout and a lost Docker reply by observing those same resources.
   No global prune, unrelated container removal or automatic workflow retry.
   Cleanup failure remains visible alongside the original test failure.

   Write bounded logs and a small local summary under an owned
   artifacts/local-ci/<run-id>/ directory: wrapper/source identity,
   environment/tool/image identity, commands and phase outcomes/durations,
   primary failure and cleanup outcome. Process exit status and completed
   phases determine the outcome; do not infer success from human log text.
   No new certificate format, signing system or release-admission path is
   needed. This summary is local diagnostic evidence and is never supplied as
   a GitHub qualification artifact.

   **Gate:** all required phases completed successfully and cleanup was
   confirmed. Setup failure, missing capability, skipped phase and unknown
   command outcome are non-success states, even when earlier tests passed.

4. **Validate the actual failure boundaries without a test matrix explosion.**
   Use the existing source suite for pure wrapper/contract tests. Keep real
   Docker wrapper integration outside the wrapper's own source invocation so
   it cannot recursively start itself. Use tiny fixture repositories and
   short commands for lifecycle fault injection.

   | Case                     | Required evidence                                                                                                                                                                                     |
   | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Historical failure       | Source 3d72b888e fails on the missing built Node export with fresh installation state; native work is not credited.                                                                                   |
   | Corrected source         | Source bb431afb7 passes the full job; compare selected files/phases and unexpected skips with its successful CI run 47716666940, not a permanently hard-coded test count.                             |
   | Source isolation         | Dirty/untracked files, ignored dist, hostile host environment and developer PnP/install state cannot affect the selected commit. Testing an older SHA never claims to validate uncommitted work.      |
   | Tracked inputs and tools | Committed PnP loaders survive; changed/missing lock archives, a wrong tool version, or an unsupported workflow change cannot yield success.                                                           |
   | Lifetime and repeat use  | A failed command, timeout, interruption and lost observation leave a truthful result and only owned cleanup. A cheap marker test proves a second container cannot inherit the first checkout's state. |

   Use one failure reproduction and one full known-good run with a prepared
   tool image. Check cache reuse and cancellation with the small fixture
   cases; do not repeat the complete good suite merely to exercise every
   cache/fault combination. Keep the already-added fast import regression.

   **Gate:** the real missing-build defect is caught, the corrected source
   passes, and the short negative cases reject false success and unsafe
   cleanup. Record unverified assumptions as pending; never convert a
   missing Docker capability into a silently passing integration test.

5. **Adopt only after the small command proves useful.** Document invocation,
   prerequisites, output and failure recovery in the owning developer docs,
   and add the relevant recurrence note. Use this final clean check for
   source-job/toolchain/CI-reliability changes after fast editing checks.
   No Git hook, extra CI lane, automatic dispatch or mandatory full rehearsal
   for unrelated UI/prose changes is part of the first version.
   Before crediting a result for a push, compare its tested SHA/tree with the
   actual commit being pushed. A historical diagnostic or later code edit
   cannot silently inherit the earlier pass.

   Measure full time to a useful verdict: tool preparation, Git snapshot,
   installation, checks and cleanup. Compare matching source/test selections
   and keep cold preparation separate from repeated local use. Remove the
   former unsupported sub-three-minute acceptance target; existing deadlines
   still apply, but a speedup must be measured rather than assumed. If the
   wrapper adds substantial delay without avoiding CI debugging, simplify its
   preparation before requiring it routinely. Do not compensate by dropping
   checks or extending protection windows.

   Keep the coverage table as a map, not an implementation backlog. Build,
   PostgreSQL/MinIO, browser and Kind profiles require a separate demonstrated
   need and their existing harnesses. In particular, a source-only pass does
   not cover the managed lane, and a shallow source checkout does not satisfy
   prepare-migration-history.mjs. Do not solve those future environments in
   this first delivery.

   **Gate:** one documented command closes the warm-checkout gap and has
   usable feedback and reliable cleanup. User approval to resume remains
   required. This work neither invalidates the verified recovery result for
   bb431afb7 nor automatically requires repeating it; later changes must be
   assessed against their affected contracts and the existing release gates.

### Non-goals and stop conditions

Do not change application retention, relax ownership, remove required CI
checks, add a second test registry, rewrite workflow scheduling, change paid
runner plans or establish a persistent self-hosted runner as part of this
implementation. A failure belongs to the first differing boundary: source
materialization, installation, tool identity, test execution or cleanup.
Diagnose that boundary before another run. A cached pass, unresolved cleanup,
unsupported platform or omitted service check is never blanket CI readiness.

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

| Phase                                         | Current status            | Evidence or remaining gate                                                                                                                                                                      |
| --------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Bounded scheduler repair and regressions   | Complete                  | Owner/UID restrictions, command deadlines and 22 regressions.                                                                                                                                   |
| 2. Shared-fixture consumer review             | Complete                  | Existing consumers reviewed; no production placement change required.                                                                                                                           |
| 3. Focused scheduler proof                    | Complete                  | `47687890621/1`; independent artifact, full negative windows and both cleanup layers verified.                                                                                                  |
| 4. Develop/main delivery and authoritative CI | Retained web-asset repair | Develop passed at `e40667889`; main `47731615541/1` failed the storage-ownership cleanup boundary. Complete the bounded asset/baseline repair and its local gates before another qualification. |
| 5. Hosted staging disposition/recovery        | Pending                   | Last inspected as quarantined; refresh that observation at the recovery gate. No reset has been performed or newly approved.                                                                    |
| 6. Hosted qualification and production        | Pending                   | Require phase 4, reusable staging, the approved qualification window and protected production preflight.                                                                                        |

Develop `d16f98659` passed its complete required workflows. Main merge
`f7c473755a291ff1ef871f80f8c658c4e23b5d3d` then failed authoritative
qualification as recorded below. The focused proof from `da6b008aa` remains
evidence for its narrower retained-row recovery case; it does not cover this
new state. No hosted recovery, staging qualification or deployment followed.
Implementation and local validation were subsequently authorized, followed by
the bounded ownership refactor below. Its local and focused gates and the
clean-local subplan have now passed. Final committed-source verification and
develop/main delivery are next; hosted staging and production remain separate gates.

### Main follow-up: deletion-outbox ownership before history capture

**Current gate: the ownership repair and focused gate passed at `bb431afb7`;
the clean-local verification subplan is complete. Final commit and delivery
gates are next.** The steps extend the existing repair rather than introduce a new
workflow, history service or qualification campaign. This subsection governs
the next implementation over the earlier completed gate-3 prescriptions.

**Evidence.** Main [Build Images `47709275630/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47709275630)
at `f7c473755` finished with 34 successful, five skipped and two failed jobs.
The independent failure was `Gated upgrade / HA upgrade (after-gates)` →
`Prove compact retained lifecycle with the published actor`. The aggregate
release gate failed as a consequence. Failure artifact `16013922951`, archive
SHA-256 `abe90f2f1310838f909b46aa7316688aee92d1d969b57db51263218066b928d8`,
identifies `settle-fixtures-and-return-to-idle` and the assertion at
`lib/staging-data-provenance.mjs:276`, reached through
`preserveRetainedDataHistory` before the first fixture unpublish.

The preceding upgrade/handoff and browser phases passed. Accepted work
settled, the actor was removed, and all four original Kind containers were
verified removed. Fixture cleanup, verified idle, reuse and subsequent recovery
did not complete. Separate main `Build` `47709275459/1` passed all 17 jobs;
neither it nor successful image jobs qualify the failed release.

**Confirmed contract defect; exact producer still unknown.** The outbox
validator accepts only currently referenced or previously captured object
keys. Real producers also enqueue keys after removing their references, or
after an upload never gained a reference. The first history capture validates
that already-changed state before saving any history. The failure evidence
contains the assertion site but not the rejected key identity, reason or state;
do not attribute this particular entry to a specific producer, call it harmless,
or reconstruct a claim from the historical Kubernetes warning events.

The following adjacent cases were checked in the owning code. These are
reachable contract gaps to cover, not additional claimed causes of this run:
they define proof classes and supported data shapes, not a requirement to run
every maintenance CLI or retention mode before the next main qualification.

| Boundary checked                                 | Finding and required coverage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discarded uploads and replaced recording objects | `managed/revision-factory.ts` queues unused/rolled-back prepared blobs; `maintenance/recording-recompression.ts` and `maintenance/recording-project-compaction.ts` replace keys and queue originals. Both maintenance tools also register speculative uploads before publication. A snapshot taken earlier cannot cover a blob that was never attached. Exercise real producer outcomes, including a discarded preparation and a replaced original.                                                                           |
| Metadata retirement                              | `managed/recording-retention.ts`, `recording-project-snapshots.ts`, `recordings.ts`, `recording-evidence.ts` and `project-deletion.ts` remove rows or clear artifact manifests before/with enqueue. Preserve ownership across those transitions; do not require the removed metadata to remain live. Include evidence retirement and one normal retention producer.                                                                                                                                                           |
| Live reference inventory                         | `managed/workflow-object-references.ts` includes endpoint-release project objects and nested `workflow_run_evidence.manifest_json.artifacts[].key`. The qualification's outbox reference set excludes `workflow_endpoint_release_projects`, and its metadata reader extracts only direct `*_blob_key`/`object_key` fields. Align the owned reference inventory with those supported shapes. An owned object can still be referenced while its outbox entry is blocked; reference presence and ownership are different checks. |
| Queue state and provenance                       | `managed/maintenance.ts` retains completed entries for seven days, keeps an actively claimed entry in `pending`, and can update a blocked entry's reason when requeued. `stale-upload-retention.ts` can enqueue never-attached objects from reconciliation. Waiting for an empty queue, trusting its reason, or treating a mutable row hash as stable ownership is insufficient. Cover pending/claimed, blocked and completed observations; keep production retention/reconciliation modes unchanged.                         |
| Shared consumers and reset authority             | The same assertion is used by initial history preservation, optional baseline/settled capture and `verifyResetData`. The latter also checks exact settled/current snapshots. Optional capture currently reduces failures to `unavailable`; it must retain a safe reason without granting reset authority. Cover the full CI lifecycle, focused prime/recovery, provider cleanup and approved quarantine-maintenance caller through their existing shared boundary.                                                            |

**Ordered implementation and validation contract:**

1. **Settle the smallest sufficient ownership proof and delivery scope.** Trace
   the admitted
   fixture receipts, immutable artifact descriptors, fresh-installation origin
   and existing journal/handoff before choosing new fields. Distinguish live
   reachability, operation ownership and permission to delete. The outbox is a
   deletion request, not independent proof of any of them. Reuse exact existing
   evidence where sufficient. The default repair belongs in qualification
   readers, validation and the existing history journal, not in application
   writers or a new database schema. Add producer evidence only if a concrete
   counterexample proves the existing authority cannot distinguish owned from
   foreign data. State how the proof works for data created by the installed
   predecessor, not only the candidate. Do not require an old
   image to produce newly invented metadata or silently waive its objects.

   Preserve namespace/application UID and nonce binding, original operation
   identity, size/count bounds, uncertain-write reconciliation and no replay.
   Queue membership, a recognized reason, an arbitrary initial snapshot, or a
   storage-prefix match alone cannot authorize cleanup. Do not add a global
   old-project allowlist or a schema-wide lineage system. Missing proof remains
   a diagnosed, fenced failure.

   Use the existing canonical artifact grammar/descriptor parsers to interpret
   keys, then separately prove their binding to the admitted operation/project.
   A syntactically valid key is not its own ownership certificate. Check both
   predecessor and candidate formats, and test a foreign or forged owned-looking
   key rather than assuming its path is trustworthy. Record which authority
   distinguishes it; do not promise a distinction absent from stored evidence.

   **Handoff must close the same proof.** Every newly admitted retired key must
   enter the acknowledged history carried to the next owner, including a key
   whose blob was already deleted but whose completed outbox row remains.
   Merely widening the validator would move the failure to the next operation:
   the current history builder does not add outbox-only keys. Preserve valid
   existing sealed history; do not reinterpret an older seal as covering new
   fields or replace it with an unvalidated inventory.

2. **Make the missing transition fail locally before changing acceptance.**
   Extend `packages/studio-server-api/src/tests/retained-data-provenance.integration.ts`
   using its real PostgreSQL/MinIO, serialized reader and actual producers.
   Create a legitimate unreferenced outbox entry before the first call to
   `preserveRetainedDataHistory`; demonstrate the existing assertion without
   seeding history or inserting a hand-crafted "owned" queue row. A concrete
   never-attached path exists in `managed/revisions.ts`: save changed contents
   using a stale expected revision, so preparation uploads a new artifact and
   the transaction rejects the save; `prepared-revisions.ts` queues the unused
   artifact. A no-change save can skip preparation, and a stale publication can
   reject before uploading, so neither is an equivalent reproducer. Assert the
   actual queue entry and absent live reference, not just the rejected request.

   Pair it with one real formerly referenced object retired before capture.
   Use a separate expendable fixture recording/object; never delete the original
   accepted run's recording to make this case pass. The current test sets
   `RIVET_MANAGED_MAINTENANCE_ENABLED=false`: deterministic explicit producer
   calls are acceptable, but queue draining alone is not equivalent to running
   a retention producer. Record exactly which behavior is driven. Keep the
   original three-owner, slug-reuse and byte-identical recording assertions.
   Drive maintenance batches explicitly where needed instead of sleeping for
   a periodic timer. Keep the exact producer and application version in the
   result; this establishes a supported counterexample, not the unknown origin
   of the historical main entry.

3. **Repair the common ownership flow and diagnostic together.** Update the
   actual reader/validator/history handoff and only a demonstrated missing
   producer binding identified in step 1. Include direct columns, nested evidence
   artifacts and endpoint-release project references without copying full
   payloads. The serialized backend reader is self-contained; an import that
   works only in the host test does not fix the packaged path. Apply the same
   normalization exactly once to live, retired and queued keys.

   In `lib/ci-retained-diagnostics.mjs` and existing failure/capture callers,
   retain a bounded, versioned rejection code, table, stable key fingerprint,
   allowlisted reason/status, object count and live/history/proof membership
   flags. Identify the first failed ownership check. Public artifacts must not
   expose object paths, manifests, principal scopes, credentials or raw errors.
   A private snapshot, if needed, remains bounded and bound to the original
   operation; collecting it must not make it trusted ownership evidence.
   Existing phase receipts are sufficient for already completed milestones;
   a new progress-reporting framework is not part of this repair. Failed
   collection/export must not replace the original error, skip accepted-work
   settlement or bypass physical cleanup.

4. **Close the following regression matrix in existing suites.** Keep these
   as discriminating cases, not a Cartesian product or a new test framework.

   | Case                            | Required result                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
   | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Before-first-capture retirement | Two real-store witnesses cover never-attached and formerly referenced objects before the first history capture. Parameterized reader/validator cases cover the other supported key shapes, including compaction and evidence retirement. Reuse existing producer tests; additional real-store producer runs are required only where the shared proof differs or changes.                                                                                                                |
   | Reference-shape parity          | Owned endpoint-release-only and nested evidence-only references are recognized. Include a foreign owner using the same shape. Cover this with the actual serialized reader and the application reference query, not duplicate test-only extraction.                                                                                                                                                                                                                                     |
   | Queue lifecycle                 | Attributable pending, blocked and completed entries remain attributable after normal state/reason changes; an active claim is not a settlement receipt. Unknown/malformed reason/state, foreign key, same-prefix foreign object and transplanted/changed proof fail closed. A completed row may outlive its deleted object.                                                                                                                                                             |
   | Handoff and reset               | Outbox-only keys survive the actual history builder/seal and next verified owner, including after the blob disappears. Preserve the original recording. Failed initial capture leaves no trusted partial history. Reconcile a lost write reply by reading the same identity without another write; only unresolved acknowledgement blocks. Changed UID/nonce, missing proof or changed settled/current inventory blocks reset; do not rebase the snapshot to absorb maintenance writes. |
   | Diagnostics and bounds          | The real rejection travels through the error collector with its safe identity/reason; redaction and count/byte limits hold. Failed optional reads or artifact writes preserve the primary failure and cleanup outcome. Optional provenance capture reports why it is unavailable without enabling destructive maintenance.                                                                                                                                                              |

   Use `staging-data-provenance.test.mjs`, `retained-staging-maintenance.test.mjs`,
   `ci-retained-lifecycle.test.mjs` and `ci-retained-focused.test.mjs` for their
   owning contracts. Keep the real-store command
   `yarn workspace @valerypopoff/rivet-studio-server-api run test:retained-provenance-managed`
   in its existing managed CI job. Verify test selection, then run affected
   source/native, type/style and final packaged-reader checks as applicable to
   the final diff. No browser/application change is implied by this plan.
   Keep the source suite's test selection and the isolated Alpine serialized
   reader check; host-only extraction tests are insufficient. Run broader
   producer/CLI suites only when their code or assumptions actually changed.
   Implement the focused fixture witness and its local regression in this same
   final diff, before these gates pass: assert that the real producer created
   the intended unreferenced entry before capture and that its ownership reached
   the acknowledged history. A log message or a rejected request alone is not
   coverage. Do not modify the fixture after local validation and send it
   straight to CI without checking the changed code.

5. **Check source compatibility, then advance on the repaired boundary.**
   Before planning a cloud dispatch, classify the final changed paths using
   `lib/release-tooling.mjs` and the real `assertToolingCompatibleSource` rule.
   This guards application inputs **and** required build-verification files,
   including `ci-retained-lifecycle.mjs` and `lib/ci-retained-recovery.mjs`.
   "No application code changed" alone does not permit image reuse.

   Keep the focused fixture addition in the existing `ci-retained-focused.mjs`
   path where feasible, and pass the unchanged admission against the selected
   candidate before allocating Kind. After the final local gates pass, run
   one source-bound focused diagnostic with that validated fixture and record
   its pre-capture witness, using the existing input admission,
   deadlines and cleanup. An unchanged simple prime/recovery pass would not
   test this repair. Prefer the compatible, authenticated candidate from main
   `47709275630/1`; check its availability and frozen input identity. If a
   required application/build-verification change makes it incompatible,
   resolve and record the matching-build/diagnostic order first. The diagnostic
   admits main producers only, so "build a branch candidate first" is not a
   supported substitute. Do not weaken admission, disguise a protected path as
   tooling, or launch a full main run merely to discover this incompatibility.
   Failed main `47709275630` remains ineligible for release even if its images are admitted by the
   existing recovery-only diagnostic contract.

   A focused pass must establish ownership, original-work settlement, verified
   idle, next-owner recovery and exact cleanup. Then require final-source
   develop checks and one authoritative main qualification with the published
   actor, followed by phases 5–6. No additional budget-only/full pilot, unchanged
   full retry, timeout increase, retention-policy change or hosted reset is
   part of this repair. This plan update starts none of those operations.

### Local ownership repair and structural refactor

The real PostgreSQL/MinIO reproducer created a rejected stale-save artifact
and a separately deleted recording before the first history capture, with no
live references to either. It failed at the same `Unowned object deletion
request` assertion as main. The repaired case passed, including actual
maintenance deletion, completed outbox rows, three successive owners and
unchanged bytes for the original recording. This demonstrates the supported
failure class; the exact producer of main's historical row remains unknown.

The repair uses the existing acknowledged project ID/path, matching live
catalog and operation folder, known deletion reason/state, and strict artifact
key shape. It does not infer new ownership from a deleted project's ID. Once
proved, exact object keys survive through the existing UID/nonce-bound history.
Nested evidence and endpoint-release project references share this decision.
An initial unacknowledged snapshot cannot whitelist unrelated stored objects;
baseline object authority requires its existing journaled hash and binding.

The structural change removes `retainedDataHistoryFromSnapshot`'s independent
walk over tables and objects. `assertStagingDataProvenance` now returns the
validated retained-row/object projection from the same pass that admits or
rejects the inventory. `retainedDataHistoryFromProof` only binds and checks
that projection for the existing journal. Cleanup, handoff and reset therefore
cannot silently use different rules about which validated object to retain.
Tests require admitted outbox-only keys to appear in that projection and
reject raw snapshots or a proof from another operation at the binding boundary.
The refactor audit also rejects object-reference fields on non-artifact tables
before they can enter the projection. The focused producer check binds the
successful save's project/path/revision, reads the draft back after rejection,
and counts only newly retired keys from that same project. A 409 response or
an unrelated new queue entry alone cannot satisfy the witness.

The adjacent review also separated structural history validation from trust:
consumers require the acknowledged seal, while only construction may validate
an unsealed candidate. Normal acquisition and lost-acknowledgement recovery
carry the original seal together with its data; neither recomputes authority
from an unacknowledged record. A new regression first exposed the missing
successor seal. The real three-owner gate then caught a defect in the initial
seal change: treating an inherited seal as a completed current capture omitted
the second owner's new action from the third handoff. The repair adds
`capturedByOperationId` inside the existing sealed history and refreshes it
before each successor's unpublication. New and legacy sealed-history cases
cover the refresh and a committed lost reply without another write; adoption
rejects a predecessor that still carries another operation's new-format capture.
This is capture identity in the existing journal, not a new lineage store.
Backend metadata is restricted to data fields and cannot
replace the locally checked operation, namespace or observation identity.
Storage-key normalization was compared with the application implementation,
and the fixture creation path was checked for fresh project IDs; neither
required a behavior change.

The existing focused recovery prime now performs a real stale-save rejection
and verifies the resulting unreferenced object, then checks that its exact key
reaches the acknowledged history. Its public receipt contains only count and
key fingerprints. No unchanged simple recovery run is credited for this case.

Final local verification after the successor-capture repair passed:

- The PostgreSQL/MinIO case used the actual serialized Alpine reader, observed
  two retired objects with zero live references before capture, then completed
  real maintenance deletion and three-owner reuse with the original recording
  bytes intact.
- The source gate passed 1,218 tests with seven existing platform skips, plus
  all ten ordinary-observation and three shutdown checks. The targeted
  ownership/acquisition/recovery set passed all 101 tests.
- The uninstrumented pinned native gate passed 200 tests with one existing
  platform skip (14.3 seconds excluding source/dependency copying).
- API TypeScript, repository style, formatting, documentation links, JavaScript
  dependency policy and Rust advisory policy passed. Dependency and API inputs
  did not change during the final seal repair.
- The final 15 changed paths satisfy the tooling-only path classifier. Exact
  committed-tree compatibility remains required before dispatch; this path
  check alone does not authorize candidate reuse.

The first local native attempt selected a cached image without Bash and
stopped before testing. An earlier Debian run exhausted one provider-test
deadline; the isolated case and subsequent ordinary full runs passed without
a timeout change. That timing cause remains unconfirmed. Do not describe it
as a repaired product defect.

Evidence is retained under `.data/ci-scheduler-repair/outbox-ownership/`, notably
`history-refresh-before.log`, `history-refresh-after.log`,
`real-store-generation-final.log`, `source-generation-final.log`,
`native-generation-final.log` and `style-generation-final.log`. Independent
checks found no remaining owned local verification containers or networks.
These checks preceded the focused dispatch recorded below. Its source
failure and required cold-checkout correction do not erase the real-store
ownership evidence, but they prevent progression to recovery or develop.
No hosted recovery or deployment has begun.

### Execution after the ownership refactor

The local repair is complete. The refactor removes the separate ownership
scan from history construction and keeps inherited evidence acknowledged,
while requiring each successor to capture its own additions. Its first seal
change introduced a skipped-successor-capture defect; the three-owner test
caught it and the final local gates passed after repair. This is evidence of
stronger local contracts, not proof that the full release system is qualified
or that total CI duration has improved.

The first two steps below are completed historical preparation; the active
step is delivery (step 3), including final committed-source verification.
Do not repeat the focused diagnostic merely for the local wrapper. The order
within the existing six phases is:

1. **Freeze the reviewed source.** Commit the validated repair and this plan
   on `codex/ci-outbox-ownership`. Check the exact committed tree against main
   candidate source `f7c473755a291ff1ef871f80f8c658c4e23b5d3d` with the unchanged
   tooling-compatibility validator. Revalidate the authenticated candidate
   from `47709275630/1`; keep it recovery-only and release-ineligible.
2. **Run one focused recovery diagnostic.** Push the diagnostic branch and
   dispatch the existing workflow with `focused_case=recovery`, its exact
   `tooling_sha`, and `application_build_run_id=47709275630`. Despite the
   workflow's legacy "Measure standalone tooling budget check" name, do not
   select its budget-only or full-pilot paths. Its source/native prerequisite
   must pass before the diagnostic. Verify the new pre-capture retired-object
   witness and history handoff, idle, interrupted recovery, original-work
   settlement and all four Kind containers' removal from authenticated
   evidence. Observe an uncertain dispatch; never send it again blindly.
3. **Deliver only after that gate passes.** Preserve the validated code tree
   through develop, wait for its required exact-source checks, then merge to
   main. Check installed production lineage before selecting the main build's
   predecessor. Require one complete authoritative main qualification,
   including the published actor and full continuity/recording/cleanup result.
4. **Keep hosted work behind phases 5–6.** Inspect actual staging disposition
   only after main passes. Prepare any required guarded recovery and the
   concrete staging release packet before requesting their existing approvals.
   Qualify staging once, then retain the separate protected production approval
   and preflight for deployment of the same images.

At any failed gate, preserve its first-boundary evidence and stop downstream
work. Diagnose a reachable cause and run the smallest faithful regression
before a replacement attempt. Do not reopen passed local work merely to grow
the audit, or repeat unchanged checks without a relevant change. Legacy
unacknowledged history, unknown ownership and exhausted history bounds remain
reasons to stop and inspect; they do not authorize broader cleanup.

### Focused source prerequisite: remove a warm-checkout dependency

Focused recovery run `47715872927/1`, source `3d72b888e`, stopped in
`lifecycle-source / source` before native tests or Kind allocation. The only
failing file was `ci-retained-focused.test.mjs`: its new static import (and
the production entry's import) of `@valerypopoff/rivet2-node` required
`packages/node/dist/esm/index.js`. The source job intentionally installs
dependencies with builds disabled. Existing local build output masked this
dependency; the outbox recovery boundary was not exercised in this run.

The bounded repair edits only the known v4 fixture's metadata description
through the already available YAML library, as adjacent CI fixtures do.
There is no workspace compilation added to the source gate and no duplicate
project serializer. Regressions require every other project field to remain
unchanged, reject invalid/unknown-format input before saving, and import the
real focused entry with built workspace modules unavailable.

Before a replacement diagnostic: reproduce the import failure locally, run
the fixed focused suite, then run the complete source and pinned native gates
in a fresh Linux copy without workspace `dist` output. Keep real-store history
evidence separate from this import/fixture-format repair. Update the exact
source-compatibility evidence and preserve this failed run; do not retry the
same source. Develop/main delivery remains blocked on the focused result.

The import regression failed locally before repair and all 11 focused tests
then passed, including invalid YAML/version refusal and preservation of the
remaining fixture data. The clean Linux source run passed 1,224 tests (six
existing platform skips), ten observation and three shutdown checks; the
pinned native run passed 200 tests (one existing platform skip). Neither Core
nor Node workspace `dist` existed before or after those gates. The first local
copy omitted the Git index needed by the final workflow scanner; correcting
that isolated setup completed the policy checks without another code change.
Final repository style also passed. Freeze the corrected commit and recheck
its exact source compatibility before the replacement diagnostic. The failed
attempt's intent, job log and terminal status remain under
`.data/ci-scheduler-repair/outbox-focused/`; the replacement has a separate
evidence directory and dispatch intent.

The completed [clean local verification subplan](#clean-local-verification-implementation-plan)
corrects the important distinction
between committed PnP loaders and disposable installation state, requires a
real detached Git checkout, and keeps local evidence separate from release
qualification. Its implementation and local gates passed; final committed-source
verification and develop/main delivery are next.

### Verified post-refactor recovery result

[`47716666940/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47716666940)
passed for source `bb431afb74226ab582fcf4cf18616af47c35c808`. Source/native
prerequisites and the recovery job succeeded; the budget-only and full-pilot
jobs were skipped. Artifact `16016301641`, archive digest
`sha256:18c0627e884f41e4e8947270e3d86f636c24acc3bb268a23bf4d0e87131183c4`,
was downloaded and verified against the exact source/candidate binding.

The evidence includes one genuinely retired pre-capture object, acknowledged
history handoff, verified prime idle, completed interrupted recovery, settled
accepted work, physical absence and removal of all four original Kind
containers. It explicitly remains `releaseEligible=false`. This is focused
recovery evidence, not a passed authoritative main release or hosted staging
qualification. No develop/main delivery followed because the user requested
the clean-local plan first. Private verification evidence remains under
`.data/ci-scheduler-repair/outbox-cold-focused/`.

### Phase 4 local implementation checkpoint

Original retained-row repair, December 7: the real PostgreSQL/MinIO regression
first reproduced `Unowned web-app action` after normal publication, completed
action/recording persistence and project deletion. It now passes through three
operation owners, slug reuse, byte-identical retained recording data and
rejection of an unrecognized recording row from the old project. Final local
validation passes: 1,205 source tests (seven platform skips), ten observation
and three shutdown checks; 200 pinned native tests (one platform skip); API
TypeScript; repository style; JavaScript and Rust security policy; and 36
Alpine command/lock checks under UID 10001. The source-bound recovery diagnostic
also passed as recorded below; this is not release qualification.

### Verified focused recovery result

[`47701810436/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47701810436)
passed for exact tooling source `da6b008aa01b2a12201cc6109416c8acf4a4e623`.
Its source/native prerequisite and recovery job passed; the standalone-budget
and full-lifecycle pilots were intentionally skipped. The selected recovery
step took approximately 4 minutes 47 seconds; setup and independent cleanup
are additional.

The downloaded artifact `16010420278`, archive
`sha256:daab95fd8957794c24597799966923684cd9d868ce8d12a76960d82debe93017`,
matches the frozen failed-main candidate `47690757152/1` and manifest
`sha256:ca56247a149db4606d22fb2944db0ed87086b79ad059ef92db341d31fe723922`.
It proves prime-to-idle, interrupted maintenance resumed with exactly one
namespace DELETE, physical namespace absence, accepted-work settlement and
removal of all four original Kind container IDs. Failure and successful cleanup
remain separate outcomes in the retained earlier receipts.

This closed gate 3's original recovery boundary. Main's later outbox failure
reopens that gate for the additional cases above. The remaining differences are
explicit: the focused check uses Ubuntu-hosted tooling and the frozen
application candidate, not the final published Alpine actor or a new mixed-
version upgrade/browser journey. Gate 4 must exercise those through the final
main build. The failed application build remains ineligible for release;
neither this diagnostic nor its protocol-zero artifact promotes it.

### Develop follow-up: process-observer fixture isolation

The repair and evidence reached develop as `2639461d8`. Its
[`Build` run `47703216185/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47703216185)
passed all 17 jobs. In
[`Verify Studio Server` `47703216169/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47703216169),
20 jobs passed, including the real PostgreSQL/MinIO ownership regression and
all browser groups. The deployment-contract job `146253507478` reached its
20-minute ceiling; the two aggregate checks then failed. Main did not advance.

This was not a slow application upgrade. The API contracts (142 tests) and
Linux kernel-ownership checks (29 tests) had already passed. The remaining
test process stopped reporting at the maintenance-adapter fixture. Its
simulated Linux shutdown still awaited a `ps` child, but the Alpine repair
correctly selects `/proc` on Linux. The obsolete mock therefore never emitted
the event the test awaited. A pinned Node 24.22.1 Linux reproduction reached
the same 28 completed maintenance cases and remained pending until its
30-second diagnostic bound. The preceding main ran this lane in about
4 minutes 34 seconds, so raising the CI timeout is not a repair.

The follow-up keeps the simulated `ps` cases on the existing non-Linux POSIX
path, retains their stopped-child, zombie, failed/hung-observer assertions,
and bounds their event wait by the test cancellation signal. Existing real
Linux adapter/descendant cases and the explicit Linux `/proc` selection and
state regressions remain required. There is no runtime or deployment-policy
change. The two `ps` mocks were the only callers found with this obsolete
shared-helper assumption.

Required exit: the full changed maintenance test file passes on Windows and
pinned Linux; then the replacement develop workflows, including the complete
deployment-contract lane on its Docker-capable runner, pass for the final
source. Reuse the valid
focused recovery evidence because its runtime inputs are unchanged. Do not
repeat Kind recovery, increase a deadline or skip the deployment job.

The first local diagnostic omitted Yarn's dependency loader and is invalid
as product evidence. It was stopped with exact owned-container verification;
the corrected Linux reproduction above supplies the finding.

The broader local Linux attempt completed 597 tests: 592 passed, one retained
its existing skip, and four failed because this offline diagnostic container
does not provide Docker or trailing-dot `localhost.` resolution. All changed
maintenance cases passed. This is not a complete local lane pass. Keep these
environment limitations explicit, obtain the clean affected-file result,
and leave the complete lane as a required develop gate instead of constructing
a new nested-Docker test environment for a test-only correction.

The clean affected-file follow-up passed all 33 cases on Windows (7.1 seconds)
and all 33 on pinned Node 24.22.1 Linux (3.9 seconds), with no skips or
cancellations and confirmed process exit. This includes real adapter and
descendant cleanup, the retained non-Linux `ps` failure cases, and the bounded
notification wait. The completed develop result is recorded below.

That develop gate is now met for `d16f9865919dd350ac3af40eab2a67ff928863dd`:
[`Verify Studio Server` `47706957610/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47706957610)
passed all 23 jobs, and
[`Build` `47706957596/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47706957596)
passed all 17 jobs. The previously stalled deployment lane finished in
3 minutes 41 seconds with 142 API contract cases, 29 Linux ownership cases,
596 of 597 deployment cases passing (one existing skip), and successful
local/production Helm renders. The original 20-minute job limit is unchanged.

The read-only main admission at this checkpoint verified installed production
manifest `sha256:551c7693c33ba701077d9b3fee097764a1b77b12f07b8ce20730966c1491b50b`
and the current published head
`sha256:1ac6b15ac30ce3cfd75a570b753e6d3a4c7de751db487dfffe599684e135df3e`.
They still differ. The existing `RIVET_INSTALLED_PREDECESSOR_DIGEST` repository
variable already equals the installed digest, so an automatic main build
selects the correct predecessor without changing configuration. Freeze and
inspect the resulting candidate manifest before crediting its main result.

The repair reuses the existing operation registry. `retainedDataHistory`
contains only stable row-identity hashes, original project bindings and
previously proven object names, bound to namespace/application UID and nonce.
The shared cleanup boundary acknowledges it before unpublish; the verified
predecessor handoff carries it forward. This implementation covers deletion
of previously captured objects, but not every object queued before first
capture; the main follow-up above owns that missing coverage. Mutable row hashes are not inherited as
identity, while reset still compares complete fresh snapshots. Registry and
metadata limits remain bounded, and the native exec argument has an explicit
64-KiB history limit rather than discovering an OS argument failure later.

The new integration command is `test:retained-provenance-managed`, using the
existing disposable managed-history storage helper and the real serialized
reader on a private Docker network. It runs in the existing managed CI job.
The final actor Dockerfile also runs the existing command/lock tests after
dependency pruning and npm removal, under UID 10001.

The first native pass exposed a Helm-only fixture that needed an acknowledged
empty history at its already-settled boundary; its original publication and
cleanup assertions remain. One Windows style run failed a local shallow-Git
fetch. That test passed with tracing and the full style gate passed on the
subsequent sequential run; no Git behavior was changed and the initial cause
remains unconfirmed. Preserve these local observations separately from the
ownership repair and require the normal CI gates.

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

The source-bound recovery diagnostic for `5b429edcd` finished as
[`47698256145/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47698256145).
While its prerequisites ran, a packaged-toolchain check found a further
transition gap: enabling bounded command-tree settlement reached a `ps -axo`
call unsupported by the actor's BusyBox. A real Node 24.22.1 Alpine probe
reproduced `Owned release process-tree shutdown is unconfirmed` before the
full main qualification. This is a newly exposed tooling incompatibility,
not an attribution of the original main failure.

The follow-up reads Linux process groups from `/proc`, preserves fail-closed
handling of malformed/denied reads and vanished processes, and leaves the
non-Linux observer unchanged. Two permanent regressions cover selection and
process state. The same Alpine toolchain now passes the bounded-command probe
and all 22 command-lifetime checks, including descendant closure. Final source
validation and any subsequent focused evidence must identify the follow-up
source separately; this run remains evidence for `5b429edcd` only.
The follow-up also passed the full source gate (1,200 passes, seven platform
skips, ten observation checks and three shutdown checks), the pinned native
suite (200 passes, one platform skip), and the affected style/documentation
checks. It has not yet received its final source-bound CI result.

### Latest two CI failures: separate causes and required correction

The preceding diagnostic `47695090328/1` failed at `return-prime-to-idle`
because capacity-only setup omitted the PDB/Helm guard. The latest diagnostic
`47698256145/1` used the repaired setup and the exact failed-main candidate.
It verified the prime's return to idle, then failed in
`interrupted-maintenance` → `read-baseline`. Thus the first defect is repaired
at the exercised boundary; the second is a different defect and remains open.

The latest safe reader receipt identifies `AssertionError` at the backend
reader's action-ownership join: `web_app_action_runs`, two action rows and
109 total rows. It is below the inventory limits and failed before object
storage inventory, quarantine, reset inspection or any namespace DELETE.
The original main error remains less specific; this result supports a concrete
explanation for that boundary without retroactively inventing its missing trace.

The reader resolves every action through **current** web-app and revision rows.
The real schema and deletion path do not preserve those joins: project deletion
cascades revisions and web-app bindings, while the reconnect/cancellation ledger
has no project foreign key and has an independent retention policy (chart
default: audit, 24 hours). A local execution of the actual serialized reader
accepts a live binding, then rejects the retained action after deletion and
after the same slug is reused by another project, using controlled metadata.
The live-only control passes.
This proves an ownership-verification gap; the two actual rows' individual
classification was not exported, so do not claim either row's identity.

Both failed diagnostics separately confirmed accepted-work settlement and
removal of their four original Kind containers. The latest artifact is
`16008221521`, SHA-256
`846a6e7ce049587eba54fc6eb030177b62e6c89b101b78ef64770a1221fc1717`.
Cleanup success is not recovery qualification. The Alpine `ps` issue above is
a separate locally reproduced packaging incompatibility, not either CI error.

### Adjacent ownership audit, December 7

The next check followed the same assumptions through deletion, settlement and
the following owner. It used the actual serialized metadata reader and reset
validators with controlled rows and a fake API, plus the real schema, deletion,
action-store and capture code. The local evidence is
`.data/ci-scheduler-repair/adjacent-recovery-analysis.{mjs,json}`. These are
diagnostic reproductions, not PostgreSQL/storage integration or release proof.

| Boundary                                              | Confirmed finding                                                                                                                                                                                                                | Disposition after holistic review                                                                                                                                                                     |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deleted project → retained history                    | Five other history tables also lack a project-deletion cascade and are rejected by the current-project-only validator: recordings, run evidence, recording project snapshots, workflow events and event-run results.             | Carry exact, bounded historical-row ownership and referenced-object evidence through the existing handoff. An action-only exception or a global old-project allowlist is insufficient.                |
| Execution gauge → durable settlement                  | Controlled running-action and foreign-cancellation metadata passes the reader/validators because state and child ownership fields are absent. This is not proof that the full release path bypasses its other settlement checks. | Keep existing gauges, drain and snapshot fences. Add what the selected history fix needs to preserve them; retain a wider reachable-state audit as a follow-up rather than build a new auditor first. |
| Optional capture → required ownership acknowledgement | A journal failure can leave a written private file while optional capture returns unavailable.                                                                                                                                   | Reuse acknowledged authority already present; if the chosen proof depends on that file, require its journal binding. Do not make all optional diagnostic files release-critical.                      |
| Retention → reset comparison                          | The only current reset-expiry exception is for known namespace receipts; action-row removal is rejected.                                                                                                                         | Keep the current audit-mode repair and fail-closed behavior. Broader retention automation is conditional follow-up, not permission to overlook missing data.                                          |
| Build toolchain → shipped actor                       | The current toolchain probe runs before dependency installation, pruning and npm removal; it does not exercise the new command/lock path after those changes.                                                                    | Run the relevant checks once in the final actor filesystem, under UID 10001, after the final dependency transformations. Reuse existing tests and the existing image gate.                            |

If the repair adds inherited evidence, a third local owner must still
recognize exact history from the first. This is a coverage requirement for
that new state, not a newly reproduced handoff bug or three CI runs.
The existing before/after process identity checks, read-only database
transaction, writer-drain sequence and single-DELETE journal remain required;
this audit does not justify replacing them or increasing deadlines.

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
| A failed focused run reproduces the main failure                         | `47695090328` failed before recovery. `47698256145` passed that setup and identified a real ownership failure; the original main trace still does not identify its exact failed row.                          |
| A diagnostic category of `deadline` proves timeout exhaustion            | Incorrect. The classifier also saw serialized command source containing timeout words. Capture the actual failing operation and safe reader error location before changing any limit.                         |
| Local helper tests prove the assembled diagnostic setup                  | Incorrect. The former 32 targeted tests omitted the connected guard handoff. Its added regression and latest real prime now pass; retain that coverage without repeating completed implementation work.       |
| Matching backend source makes historical images equivalent               | Insufficient. The failed candidate and historical build have different web assets, and recovery inventories those assets. Use the failed candidate's exact immutable images for attribution.                  |
| The focused runner can use that failed candidate for release             | Incorrect. Recovery-only admission is implemented and exercised, but release/full/browser admission still requires a successful build. Recheck exact immutable input availability before the next diagnostic. |
| Recovery-step instrumentation always survives diagnostic failure         | The repaired collector snapshots the primary error before optional reads, and the latest receipt identified the reader stage/table. Preserve its redaction and cleanup-failure tests in the final source.     |
| A green short recovery case explains the long main journey               | Incorrect. It may omit persistent data and traffic history. State those differences, test a supported hypothesis, and never label an unexplained pass a root-cause repair.                                    |
| Verified idle means exactly one observed worker                          | Incorrect. Use the existing settled profile, health, ownership and cleanup contract. A sampled replica count alone neither proves nor disproves idle.                                                         |
| The installed packet operator can perform a combined staging/deploy run  | Incorrect. It requires `deployProduction=false`. Use staging qualification/publication followed by the existing protected production-only continuation.                                                       |
| A history row is immutable because its project was deleted               | Incorrect. Recording notification/retry and snapshot-verification fields can still change. Bind stable ownership across operations; preserve the separate exact snapshot comparison for reset.                |
| Sealing ownership immediately before project deletion is early enough    | Incorrect. Web-app unpublication removes a required live binding first. Seal before the shared cleanup helper's first unpublish, covering the focused prime and normal cleanup callers.                       |
| An exception proves a failed handoff left staging quarantined            | Incorrect. Verify the application/registry completion write. If that acknowledgement is uncertain, retain that uncertainty and ownership rather than reporting quarantine or cleanup success.                 |
| A real-store test can replace the reader's isolated names with localhost | Incorrect. Preserve the serialized reader's fixed host/database/bucket assertions; use private fixture aliases and reuse the existing managed dependency lifecycle.                                           |
| A new local regression will automatically run in CI                      | Only when registered. Keep module cases in the source suite and the real-store case in a suitable existing job; the large durability runner is an option, not a mandated location.                            |

Keep the existing operator, evidence formats and release gates. No additional
full pilot, generic retry registry, new approval service, global timeout system
or standalone browser campaign is needed for this probe repair.

### Adjacent boundary audit, December 7

This earlier audit targets `5856fa547`; its demonstrated defects were repaired
in `5b429edcd`. Keep its evidence, not its old failing probes, as instructions
for the remaining work in phase 4, gate 3.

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

Owners: [verify-ha-scheduling.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/verify-ha-scheduling.mjs),
one small `lib/ha-scheduling-fixture.mjs` helper and
`ha-scheduling-fixture.test.mjs` if needed for importability, and
[rollout-test-suites.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/rollout-test-suites.mjs).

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
| [ha-kind-cluster.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/ha-kind-cluster.mjs), the HA workflow, and `kubernetes-ha-release-gate.mjs` | Four real Nodes, exact container ownership, three worker roles, and original cleanup/settlement fencing.                             |
| The retained-budget pilot's scheduling branch                                                                                        | Same four-node configuration; synthetic placement check; separate always-run physical cleanup.                                       |
| [kind-retained-budget.mjs](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/kind-retained-budget.mjs)                                              | Real Helm/PDB transition on the physical cluster after synthetic resources are gone.                                                 |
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

**Status: complete for `d9717eaf7`, including main Build Images `47875777921/1`.
The remaining production sequence is R6 in the
[current execution queue](#current-execution-queue).** The detailed candidate
selection and focused-run instructions below are historical records of the
earlier `47759921360/1` investigation, not steps to run for this server repair.
The earlier focused, ownership, asset, timer,
configuration-history and browser repairs have their recorded evidence.
Main `47759921360/1` passed the inventory boundary, cleanup, idle and reuse,
then failed in the lost-DELETE recovery injection. Preserve and reproduce
that separate failure, and require the combined local gate for its final
bounded repair before another develop/main delivery. A successful local gate
alone does not explain the new main failure or authorize its replay.
The profile and review hardening at `70e1fece5` have now passed that local gate.
Follow the [current execution queue](#current-execution-queue) for recovery
diagnosis, matching focused evidence and delivery; do not reopen completed
local infrastructure work or substitute an older focused pass.
The complete main release path has not passed. Keep earlier failures and their verified receipts distinct;
the [failure analysis](ci-retained-recovery-boundary-plan.md) owns that history.
Gates 1–3 below now have their local and focused proof; the
[main follow-up](#main-follow-up-deletion-outbox-ownership-before-history-capture)
records the later ownership repair. Gate 4 remains outstanding. Do not advance
by repeating an unchanged run.

1. **Implemented: retain the guarded setup and failure handling.**
   Commit `5b429edcd` and the latest focused run establish the corrected
   PDB/Helm producer-to-idle boundary. The local implementation checkpoint
   above records its tests. Do not reimplement completed gates.

   Preserve the actual PDB UID/version guards, pending-acquisition identity
   and no-replay fencing; combined streaming output bounds and cancellation;
   original observation deadlines and independent cleanup reserve; and safe
   primary-error/input evidence followed by the final cleanup outcome. Keep
   the registered negative cases for these contracts. Re-run affected tests
   when the final diff touches them, then run the required final-source gates
   once. A failed optional read or artifact write must not erase the cause,
   skip cleanup or produce a successful qualification receipt.

2. **Implemented: keep the diagnostic input contract and refreeze final source.**
   For the current recovery failure, select `47759921360/1` at application
   source `324309708` only if the existing recovery-only reader admits its
   exact artifact and current tooling compatibility. Preserve its authenticated
   archive/digest, complete successful
   source/image/scan/smoke job inventory, immutable images, chart compatibility
   and `releaseEligible=false`. Normal full/browser/release readers still
   require a successful build.

   Earlier candidate artifact `16005156693` from `47690757152/1` is historical
   evidence, not the default input for this failure.
   After the repair and local checks pass, freeze the new tooling SHA and
   recheck the selected candidate's availability and compatibility before allocating Kind. Do not
   silently substitute the older successful build: its web assets differ.
   If the final diff changes an application/chart contract covered by this
   candidate, resolve that input mismatch before dispatch rather than
   weakening admission. Reuse existing component fingerprints and gates.

   Keep `focused_case=recovery`, real PostgreSQL/MinIO, the shared four-node
   Kind configuration, pinned tools, the 15-minute scenario deadline and
   existing outer cleanup reserves. The sequence is guarded preparation →
   fixture use → original-work settlement and history acknowledgement →
   fixture cleanup → verified idle → new recovery owner → interrupted
   recovery. Record the new acknowledgement before the first unpublish.

3. **Completed: deletion-outbox ownership and its focused proof; preserve the verified row-history repair.**
   The [main follow-up](#main-follow-up-deletion-outbox-ownership-before-history-capture)
   is the single ordered implementation checklist and regression matrix for
   this gate. Its source-compatibility checkpoint precedes any new cloud run.
   The earlier `read-baseline` retained-row and Alpine repairs remain complete
   for their recorded cases; do not reimplement them.

   Keep these non-negotiable contracts through the new repair:

   - All shared callers use the same ownership decision: full lifecycle,
     focused prime/recovery, normal provider cleanup and the separately
     authorized quarantine-maintenance path. A diagnostic gains no new reset
     authority.
   - Preserve original full responses/recordings, accepted-work settlement,
     writer drain, namespace/application UID and nonce, original-operation
     binding, bounded observations and no replay of uncertain mutations.
   - Historical identity may survive ordinary retry/notification changes, but
     the sealed reset snapshot remains exact. Neither an old project ID nor
     an unvalidated inventory establishes new ownership.
   - Register changed regressions in the existing source/managed jobs. Run the
     affected local checks, final source/native/style/documentation and fresh
     security gates for the final diff; reuse valid unchanged results. Keep
     post-transformation Alpine checks in the existing actor build.

   The enhanced focused case passed in `47716666940/1`, including its pre-capture
   witness, history handoff, verified idle, interrupted recovery, original-work
   settlement and exact cleanup. Do not redispatch that older ownership case
   for the local wrapper alone. The current recovery failure requires the
   matched boundary described in the current execution queue. The authoritative main run remains the full mixed-version and
   published-actor acceptance test. No extra full pilot or unexplained retry
   substitutes for either result.

4. **Deliver the reviewed final source and obtain one authoritative main result.**
   Record separately the confirmed setup repair, any demonstrated main-root
   repair and any remaining uncertainty. Review the whole diff and relevant
   recurrence notes. Commit the final implementation, then run
   `node scripts/ci/rehearse-source-contracts.mjs --sha <final-commit> --pre-push --base <reviewed-base>`
   with the applicable complete `--browser-shard` for UI or browser-runner
   changes; a source-only pass is insufficient. The temporary review snapshot
   is not the delivery commit. After the new main failure is explained and that exact
   source passes, deliver to develop
   and wait for its required exact-source workflows to pass before merging
   to main. A develop failure returns to diagnosis; it does not justify
   merging ahead of the gate. Verify the resulting main tree and source-bound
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

Failed builds `47679388851`, `47690757152`, `47709275630`, `47731615541`,
`47739785956`, `47746985641` and `47759921360` are not release selections.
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

**Status: complete.** The separately approved recovery closed at
`2026-12-07T18:45:46.079Z`, and the subsequent staging qualification also verified
clean idle and reusability. Refresh earlier read-only observations before any
future recovery; old receipts never authorize a new reset.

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

**Current status:** staging qualification/publication and independent idle/closure
checks passed (`47896587324/1`). The schema-23 adapter failure `47910709742/1`
was repaired; protected preflight `47913573094/1` passed. Original apply
`47914746225/1` was aborted before templates and its recovery is closed. The NetworkPolicy and
observer-evidence findings at the current [R6.4 recovery checkpoint](#r64-recovery-reassessment--confirmed-networkpolicy-boundary)
govern the next action. No normal production dispatch, new staging qualification
or new application deployment is authorized by this section. Require production
acceptance and final verification before release completion; restoring the old
serving configuration closes a failed operation, not a qualified rollout.

For a future fresh release, after the current operation is safely closed and
new authorization is obtained, the existing two-stage packet route is:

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

### R6.6 controller availability and independent recovery refactor

**Status: implementation in progress, not qualified.** This is the current refinement of phases
4–6, not a restart of the completed scheduler, recording, ownership or editor
work. Its purpose is a repeatable route to production with bounded, evidence-based
recovery when release machinery fails. Correctly rejecting a release is necessary;
leaving routine controller loss to hours of investigation is not the target.

Implementation checkpoint: five new controls first failed on the expected
ownership, parent-process, deadline/cancellation and async-token boundaries.
The foundation repair plus the existing reusable-staging/private-evidence suites
now passes locally (one existing platform skip). The original-image Kind control
first stopped on its missing test-CRD approval annotation and removed both owned
nodes; node-specific image loading and that fixture declaration were corrected.
The corrected original-image control now proves real preemption and the old
missing recovery boundary. Independent retained recovery, packaged runtime and
final-source gates still require their own passing receipts. Local focused
results are not rollout readiness.

The current local implementation connects durable baseline sealing, early
independent recovery, a cleanup-only native context, terminal handoff validation
and conditional global admission finalization. The new janitor image builds with
the same pinned Helm/kubectl security rebuilds and owned writable scratch. A focused
141-test run passed 140 tests with one Linux-only host skip; this is not the final
immutable-source or packaged proof. Source tests cover failed qualification with
verified predecessor idle, partial-install quarantine, uncertain node exit,
checkpoint bytes and lost cloud-release replies. An adjacent audit added a hard
hold while original install/migration Jobs remain active or unconfirmed.

The original-image Kind diagnostic now passes: the compressed exact-manifest
mirror control `artifacts/refactor-kind-linux/actor-control-e425bc35-29e9-4779-b8bf-e7648b6f45cd/result.json`
reproduced preemption, the interrupted original install and the old janitor's
missing independent recovery before expiry in 254609 ms. It verified removal of
both owned nodes. Its protocol is diagnostic-only and `releaseEligible=false`.
Earlier, one attempt preserved the
actual actor's scheduler disruption condition, but its normal 120-second grace
could not finish after an expensive archive import. A Linux archive cache did
not resolve that bottleneck. Both attempts removed their exact owned clusters.
Do not repeat this archive-loading configuration or increase the outer deadline.
The passing setup uses Kind's documented registry path with exact immutable
manifests/compressed blobs; local fixture data and diagnostic-only evidence must
remain explicitly separate from release eligibility.

The maintained controller-boundary fixture must prove one acknowledged-install
idle outcome and one active-install bounded hold using real native Kubernetes,
Helm, PostgreSQL and MinIO. Kind substitutes the external GKE frontend only;
the existing compact lifecycle still proves real application/browser behavior.
Its two-node cleanup and the existing four-node cleanup remain distinct. New
tooling publication uses one final v3 join after both component proofs; no new
canonical validation artifact or main promotion may precede that join. These
workflow edits have not been run. No CI or deployment is authorized by a local
component pass.

The maintained implementation now includes the exact native Helm submitted-values
hash (shared overlay plus overrides), original checkpoint sealing/restoration,
container-incarnation cleanup fences, named Helm RBAC reads, all Job-child exit
checks, a coordinator-side conditional admission finalizer, and one terminal
completion validator for admission/history/maintenance readers. A failed
qualification remains failed after successful recovery. Unacknowledged original
fixture execution or active migration Jobs hold settlement and preserve data;
the first delivery does not infer those executions from actor absence.

`inspect-retained-staging-quarantine.mjs --run RUN/ATTEMPT --recovery-observation`
uses the original generation-pinned operation/history without requiring a prepare
receipt or terminal. It reports actor events, completion and current admission
separately and grants no recovery/reset/reuse authority. The packet's existing
`observe` mode can use the same implementation through the installed site's
read-only `staging-recovery-inputs` adapter; unavailable site observation is
explicitly unconfirmed. Historical maintenance mode keeps its strict prerequisites.

The focused Job fixture binds the exact source, actor/janitor image digests,
mounted janitor code, application manifest, original registry/Pod/node UIDs,
one install dispatch and both physical node removals. It includes an abruptly
killed parent with a surviving detached child. It must complete within the
thirteen-minute fixture work budget, with a separate two-minute failed-test cleanup
reserve. It never calls a workflow run. Real PostgreSQL/MinIO row/object bytes
are checked after loss; the existing compact lifecycle remains responsible for
application-generated responses, recordings and browser behavior.

An optional staging-only actor placement renders the fixed
`rivet.dev/qualification-control` selector and matching toleration. Defaults and
resource requests stay unchanged; no live profile is adopted. The independent
janitor does not inherit that selector. Actual GKE admission and any changed
resource/cost review remain P6 gates, after local recovery and CI. The Job's
`podReplacementPolicy: Failed` is defense in depth; original UID admission is
still authoritative.

Remaining acceptance work is the maintained packaged Job proof, the final
immutable-source pre-push profile (including browser shard 4/7), then the existing
develop/main delivery gates. The original staging operation still needs its
separate read-only review and guarded closure before a new staging qualification.
No deployment or live maintenance mutation is part of this local implementation.

Local proof setup exposed three concrete defects before CI. An invalid fixture
hostname now fails pure settings/package regression before cluster creation.
A missing local mirror argument now fails preflight, and every exact image
manifest is checked before allocation. The pinned vendor MinIO image includes
`sh` but no `find`; its store-origin reader now uses POSIX shell built-ins.
Three disposable-image controls prove empty data accepted and ordinary/hidden
original data rejected. The same controls precede Kubernetes in the maintained
fixture. All three failed owned clusters were removed; no recovery success is
claimed from those attempts.

The last preparation failure took 337741 ms before actor-loss injection.
Applying the recovery's ten-minute limit to cold setup plus both normal
120-second actor retirements left insufficient test time. The fixture now uses
thirteen minutes of work plus two minutes of cleanup within its original
eighteen-minute CI job (three minutes remain for runner/tool setup). Each actual
recovery retains its durable ten-minute maximum and original operation cleanup
cutoff. No qualification, actor grace, production deadline or CI job limit grew.
This accounts for measured setup; it does not waive the failed native read.

A separate focused control reproduced a terminal Job/zero-active count with a
still-running child. Settlement now checks all original Job-child containers,
including orphan children, before crediting accepted-work settlement. No extra
delete or job replay is introduced. The new regression first failed, then passed.

The next exact-source attempt (`67e8302ff`) acknowledged both fresh-store origins
but failed during data seeding, before installing the application or injecting
actor loss. Its original seed exception was masked by a later Kind cleanup
error; that original exception is unconfirmed. Both exact nodes subsequently
reported `exited`/137 (not OOM), were removed without force after identity/exit
checks, and have an independent failed-attempt cleanup reconciliation. The six
developer containers stayed healthy. Do not call this a recovery pass.

A focused native control reproduced MinIO-ready/PostgreSQL-TCP-refused. The exact
committed seed client passed against a fresh pair after TCP readiness. A second
deterministic control held PostgreSQL initialization for four seconds: the old
Unix-socket readiness was true while TCP was false; the new authenticated
SELECT/health reader waited, then the original seed ran once and verified one
row and one object. The shared dependency probe now checks TCP, and the actor
fixture checks the actual TCP/authentication path before origin capture/seeding.
Readiness retries are read-only; seed commands and SDK writes are not retried.
This repairs a demonstrated readiness gap without claiming the lost original
exception has been recovered.

The proof runner now persists the primary error before cleanup, retains both
errors and an unconfirmed cleanup result if necessary, and still cleans up if
evidence saving fails. Focused controls cover these cases. Unexpected terminal
quarantine or hold also fails observation immediately rather than consuming the
whole proof deadline. Another full attempt waits for these focused/local gates.

Exact-source proof `6356c0d12` passed data setup, installed the real application,
injected actor loss, proved original writer exit and settled accepted work, then
entered a `cleanup-handoff` hold. Both nodes were removed and the original
failure survived cleanup. No idle/reuse result is claimed. The private registry
named only the coarse boundary and omitted the native exception; local fixture
instrumentation now preserves the exact restricted-context call for diagnosis.
The diagnostic reuses the same pinned images/driver and all original safety
checks; it is not a release qualification or permission to bypass the hold.

The instrumented diagnostic confirmed `loadWorkflowKey()` received HTTP 403.
The actual installed backend/execution Pods had `RIVET_SERVER_UI_AUTH_MODE=none`
and `RIVET_REQUIRE_UI_GATE_KEY=false`: the new controller fixture inherited the
older compact browser fixture's deliberately open UI. Recovery correctly used
the retained-staging key sign-in contract, which that installation disabled.
This is a fixture-authentication mismatch, not evidence of failed writer exit
or a reason to weaken application authentication. The controller fixture now
explicitly uses key authentication. A cheap native Helm regression first failed
against the inherited values and now checks both submitted values and the real
rendered API environment. Bounded fixture-only call diagnostics remain enabled.
The failed diagnostic's two nodes were removed; its receipt stays failed.
The final exact-source recovery proof and immutable pre-push/browser profile
remain required before CI; no new recovery pass is claimed from this repair.

Reviewing the next cleanup-only write strengthened its explicit hook policy.
The existing idle values already disable the current migration Job; the missing
command flag was not an observed migration replay defect. Recovery now also
passes `--no-hooks`, making the no-hook capability independent of chart content,
as well as omitting `--install` and retaining all original Helm history.
Ordinary upgrades retain their migration hooks. The focused command-contract
test first failed on the missing explicit suppression; native Helm rendering
confirms the original install includes real hooks. This is defense of the
cleanup-only boundary, separate from the observed authentication failure.

The next proof passed key authentication, exact writer exit and settlement, but
held at idle because the budget verifier assumed every idle transition followed
a guarded upgrade. This is a real transition gap: a reconciled first bootstrap
install has never held/restored that budget. Recovery now admits that narrow
case only with the original single Helm write, matching values/manifest,
deployed revision one, bound store-native origin and no prior budget guards.
It reads the actual normal owned PDB and binds its UID/version through the same
guarded idle write; it does not invent an earlier restoration. Partial guards,
changed/foreign evidence and later revisions retain the strict existing path.
The local reproducer failed before the repair. Regressions cover fourteen
rejections plus committed/uncommitted acknowledgement loss without replay.
All failed proof nodes were removed. One intervening setup attempt hit an API
timeout before actor work; saved inventories showed later API recovery, and its
single unchanged retry reached the demonstrated budget gap. No further identical
retry is justified by that transient alone. Required gates remain incomplete.

The adjacent receipt review reproduced a candidate-only assumption in lost-finish
reconciliation and a held recovery that could not acknowledge its already
completed original finish. Acquisition and independent recovery now share one
read-only receipt validator. A recovered predecessor or candidate receipt needs
the original application/namespace/nonce, admitted recovery and typed writer
exit; ordinary completion retains its candidate requirement. A valid completed
finish can close the original handoff under the same deadline without repeating
cleanup. The old hold is archived as `reconciledHold` only at final acknowledgement.
Missing/foreign proof and expired scopes remain blocked. A final receipt PUT
whose reply is lost must not add a hold to its already durable complete handoff.
Regressions intercept the actual transport's bounded views, not just its outer
method, and cover both lost replies, foreign proof, expiry and no replay.

The maximum checkpoint component measurement loaded the complete current janitor
runtime plus the unchanged source reader, sealed/restored/parsed 2097152 original
bytes and rejected an oversized descriptor in a network-disabled Alpine
container capped at 256 MiB. Peak process RSS was 82243584 bytes (78.4 MiB),
including duplicate source imports. This checks the checkpoint memory boundary;
native Helm/Kubernetes command memory and connected recovery still require the
packaged Job proof. Local evidence remains diagnostic, not release authority.

Proof `098646e34` failed before bootstrap-origin capture or seed dispatch. The
preserved PostgreSQL log shows its final TCP server starting during readiness;
the actual `pg` client emitted plain `Error('timeout expired')` without an error
code. The readiness observer had classified only coded transport failures and
`TimeoutError`. A real-client black-hole TCP regression reproduced that precise
interface and failed before the repair. Connection/SELECT deadlines may now
repeat only those read observations inside the unchanged fifteen-second bound;
credential errors, including nested codes, still fail immediately. No seed ran
again and no timeout was enlarged.

The same failed attempt's Kind removal reported missing exit events, while both
exact nodes subsequently showed exited/137, PID zero and no OOM. Logs were
preserved and the stopped nodes removed without force; the original failed and
unconfirmed receipt remains unchanged beside a separate cleanup reconciliation.
The maintained proof now observes the original cleanup outcome within its same
two-minute reserve. It never repeats Kind deletion, removes only exact owned
exited nodes without force, observes lost removal replies without reissuing them,
and requires fresh absence before success. Foreign/running/restarting/paused
nodes, incomplete inspection and late results cannot establish cleanup. This
changes the fixture's recovery from a late local cleanup acknowledgement, not
application or production recovery authority. End-to-end and immutable local
gates are still required before CI.

The final focused repair passed the host source suite (1408 passed, ten
platform/native skips, plus all thirteen observation/shutdown controls) and the
pinned native suite (199 passed, two platform skips). Formatting passed for the
changed executable/test files. These are repair checks; the final packaged
two-outcome recovery proof and immutable clean pre-push/browser profile remain
open.

The subsequent exact-source `3f84f600a` proof first stopped during metrics
fixture creation with an etcd request timeout, before any actor/application ran;
both nodes were removed in 3339 ms. A single unchanged attempt, after a fresh
local storage observation, captured live etcd logs including a nine-second
fdatasync. It reached real actor preemption, writer settlement and a verified
idle execution-profile transition, then held at store-protection release. The
fixture had skipped `protectStagingStores()`, which the real provider runs before
every predecessor installation. The recovery correctly refused to finish, but
its missing record produced an unhelpful TypeError. This is a fixture omission,
not permission to skip production protection. Both nodes were removed in 7615 ms.

Use the same production protection helper in fixture store preparation before
origin capture, seed and installation; retain its actual PDB ownership/status
checks. A cheap HTTP-transport regression exercises that preparation and checks
both acknowledged guard identities. Missing protection must report an explicit
assertion and allow no deletion. Both regressions failed on the old behavior.
The existing protection/release owner, replacement and uncertain-delete tests
remain required. Complete the corrected packaged two-case proof, then run the
immutable clean profile once; do not restart a hosted campaign or broaden this
repair into another architecture audit.

Final local evidence at source `6b915ae86057f45b2be74881de53cde277eb4720` now
passes the maintained two-case packaged proof and the complete immutable
pre-push profile with browser shard `4/7`. The proof took 687204 ms plus 7515 ms
cleanup; both original nodes were independently absent. Idle recovery closed
its handoff and original admission; the uncertain install retained its explicit
hold; original data was preserved in both cases without replay. The clean
profile passed source/native/integrity, compiled process and writer settlement,
managed-data lifecycle, Playwright and final cleanup.

Before delivery, a narrow CI-host admission review found one remaining mismatch:
the new recovery fixture reused the local benchmark's 16-GiB host floor.
Actual [main run 48005317381, job 147273048602](https://github.com/valerypopoff/rivet2.0/actions/runs/48005317381/job/147273048602)
reports four CPUs and 15.61 GiB. The fixture would fail before exercising
recovery. Its own admission now requires four CPUs and 15 GiB reported memory
while preserving the local pre-push profile's separate 16-GiB floor, local-socket
and Linux restrictions. The regression failed on the original check and passes
with the correction; raw capacity is saved before allocation. Main and standalone
manifest/artifact handoffs were also checked against their real workflow producers
and match. Freeze this small correction before rebuilding once and refreshing
final-SHA proof/profile evidence. Keep the current architecture, runner and
existing deadlines; no hosted run may start before the final local gates pass.

#### Design decision and boundaries

Keep the existing three roles: the GitHub coordinator, the per-operation
Kubernetes actor, and the independent staging janitor. The coordinator dispatches
and observes; the actor performs the approved phase; the janitor owns independent
settlement after a proved loss or expiry. Retain one operation registry, the
existing compare-and-swap cleanup-owner fence, existing application writer
settlement, and the existing retained cleanup/maintenance code.

Refactor the boundary between these roles. Do not add another recovery service,
parallel shutdown implementation or generic distributed-workflow engine. Moving
the entire actor outside Kubernetes is deferred: its Pod/node identities currently
anchor worker retirement and cleanup authority. Replacing those identities would
be a separate migration, not a small placement fix. Prove independent recovery
locally before adopting a new placement profile. If that profile fails admission
or budget review, stop its adoption; either review the existing admitted profile
with the proved recovery contract or report the concrete block. Do not turn an
optional placement improvement into an unbounded architecture migration.

| Boundary                              | Required resulting behavior                                                                                                                     | Owning code to change or reuse                                                                                                                                                            |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Actor observation                     | Distinguish preemption, terminal exit, replacement, temporary not-Ready and unconfirmed API reads; archive original evidence                    | `lib/reusable-staging-coordinator.mjs`, `lib/staging-recovery-report.mjs`; one small shared actor-observation helper if extraction reduces duplication                                    |
| Actor retirement and takeover         | One verified writer-exit proof and one cleanup owner, usable by both normal failure and expiry paths                                            | `lib/reusable-staging-cleanup.mjs`, `lib/reusable-staging-state.mjs`, `reusable-staging-janitor.mjs`                                                                                      |
| Bootstrap and phase durability        | Necessary identities and write intents survive loss of the actor's `emptyDir` and the GitHub runner                                             | `lib/reusable-staging-state.mjs`, `lib/retained-staging-application.mjs`, `lib/staging-data-provenance.mjs`, `execute-runtime-qualification.mjs`, existing private-cloud evidence helpers |
| Accepted work and application writers | Reuse the already refactored real drain/persistence contract; actor absence alone never proves application settlement                           | `lib/retained-staging-cleanup.mjs`, existing backend retirement/recording integration                                                                                                     |
| Recovery completion and admission     | Separate physical cleanup, closed workers, durable terminal handoff, exact cloud-lock release and eligibility for the next selected predecessor | Existing coordinator/janitor, `lib/hosted-staging-setup.mjs`, `lib/retained-staging-application.mjs`, existing private-cloud evidence helpers; one shared completion validator            |
| Actor placement                       | Separate qualification control work from test workloads, account for admitted resources, and keep the independent janitor schedulable           | `stagingActorJob()` in `lib/reusable-staging-coordinator.mjs`, retained settings/package factories, `lib/staging-regional-headroom.mjs`                                                   |
| Actual runtime coverage               | Exercise the packaged actor as a Kubernetes Job, its real exec/worker transport and an independent cleanup owner                                | Existing Kind/toolchain/ownership machinery plus a focused actor-recovery fixture; no second full application qualification                                                               |
| Operator feedback and input selection | Use the existing packet/observer entrypoint for read-only diagnosis and select a supported release graph before expensive work                  | `scripts/ci/prepare-qualification-packet.mjs`, `scripts/ci/run-packet-qualification.mjs`, `scripts/ci/packet-site-reader.mjs`, existing release compatibility/publication validators      |

Paths abbreviated `lib/` in this table are beneath
`deploy/studio-server/scripts/`. Proposed helper/fixture filenames are implementation
choices; no new entrypoint in this section exists yet.

Keep the extraction small: a proposed `lib/staging-actor-observation.mjs` owns
classification/evidence only; retirement and cleanup stay in their existing
modules. A proposed `verify-staging-actor-recovery.mjs` owns the focused fixture.
Its small reusable CI job can live in a proposed
`.github/workflows/studio-server-actor-recovery.yml` called by the two existing
publication routes. It needs no manual dispatch/release mode of its own.

The intended failure flow is: stop test admission → preserve the failed outcome
and original evidence → prove original actor exit → claim the existing cleanup
fence → reconcile outstanding writes by observation → settle all application
writers/accepted work → run supported owned cleanup → verify disposition
independently. Recovery never continues the failed qualification or reruns a phase.

**Execution order:** P0's original-operation review is an independent operational
track. For implementation, first define the smallest supported record/capability
contract and preserve P1's pre-fix control; implement P2 and prove it in P4 locally;
then complete packaging, admission-reader and CI integration. Render P3 locally,
but defer live GKE admission/placement checks until P6, after the required local
and CI gates and original-operation closure. P5's cheap release-graph check runs
before expensive work even though its maintained reporting is implemented later.
The P numbers identify work areas, not permission to run cloud checks out of order.

**Required first delivery:** recover a registered operation after proved actor
loss, using the original acknowledged identities/evidence, through either verified
idle plus complete handoff/admission closure, or an explicit safe hold. Include
both outcomes, shared retirement/deadlines, the real packaged actor/janitor path,
and the required final-source CI gates. Limit new checkpoint fields to those
actually consumed by these cases. General archival of every phase body, a generic
credential/storage layer, actor relocation and placement optimization are outside
this minimum. Missing evidence still blocks mutation; narrowing the implementation
does not weaken any existing release, recording or production gate.

#### Adjacent audit: assumptions corrected before implementation

Read-only source review at `4fa4e2d1` and eight isolated local diagnostic controls
identified the following gaps. Evidence is in
`artifacts/refactor-adjacent-audit-20261208/counterexamples.test.mjs` (ignored,
diagnostic only). All eight controls reproduced the current behavior; this is
not eight repaired regressions or evidence of eight production incidents. The
controls use the existing HTTP Kubernetes fixture or narrowly stubbed state;
the Linux descendant case still needs the real packaged-process proof in P4.

| Checked boundary and current evidence                                                                                                                                                                                                                                                                                                                     | Required correction in this same refactor                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cleanup-owner takeover: `claimCleanup()` accepts the old Pod's absence without inspecting its node. A control accepts a successor while the old node is `Ready=Unknown`. Janitor health-owner takeover makes the same Pod-only assumption.                                                                                                                | Apply the shared exit proof to previous cleanup/janitor owners as well as the actor. Record the necessary incarnation/node identities; unavailable evidence blocks takeover. Health publication is not mutation authority. P2.1–3.                                                                                                                                   |
| Phase-worker death: `registerProviderWorker()` checks only the previous parent PID/start ticks, then closes it and admits another worker. Linux managed commands use detached process groups. The control establishes the missing child proof, not an observed escaped Linux process.                                                                     | An unacknowledged parent exit cannot prove its command tree stopped. Retire and prove exit of the exact original actor before independent takeover; preserve the unknown outcome. Test abrupt worker death with a surviving real Linux child. P2.1–3 / P4.                                                                                                           |
| Observation bounds: `waitForStagingCleanup()` accepts a true result after its deadline, and even after cancellation was already requested. Both controls reproduce this.                                                                                                                                                                                  | Reuse `pollStagingReadiness()` with pre/post-success checks, cancellation and inherited remaining time for API/cloud/native children; do not add a timer loop. P2.7.                                                                                                                                                                                                 |
| Receipt durability: the registry stores a phase receipt's hash/length, but the body remains under the actor's local `results/phase-receipts/`; the coordinator retrieves it through that same actor. A successor cannot read it from the descriptor alone. Valid receipts reach 31 MiB; diagnostic exports skip files above 2 MiB or totals above 16 MiB. | A closed worker, local file or diagnostic export is not external durability. Acknowledge recovery-critical bodies/checkpoints in the existing registry/private journal and store bounded immutable references. Missing bodies remain uncertain, never replayed. P2.4–5.                                                                                              |
| Final handoff: physical verification writes `cleanupVerified` before the phase worker stores its terminal receipt. The janitor skips that intermediate record; its control leaves a verify worker open with no receipt. `assertClosedSetupInventory()` and retained predecessor admission also use weaker cleanup flags than the coordinator.             | Use one supported completion validator across janitor, coordinator and admission/history readers. Reconcile a lost final acknowledgement from original evidence without rerunning cleanup or inventing a successful worker. P2.11.                                                                                                                                   |
| Failed qualification versus idle: existing retained cleanup only attempts healthy logical cleanup when `qualificationPassed=true`; otherwise it quarantines. Its healthy result also assumes the candidate manifest. The policy control disproves the earlier assumption that calling this function alone can recover a failed run to idle.               | Separate qualification outcome from independently proved cleanup eligibility. Verify the actual installed predecessor/candidate and its supported idle transition; never set qualification passed to unlock cleanup. P2.10.                                                                                                                                          |
| Packaged recovery capability: today's janitor is Node/Alpine plus `ws`, with no Helm/kubectl/gcloud, a read-only root and no writable scratch. Its package check runs only an empty inventory. The actor's rich retained gate requires capabilities this image does not have.                                                                             | Extract a restricted cleanup context from the existing implementation; declare and package only its actual dependencies, scratch and grants. Exercise nonempty recovery in the real janitor image. Current metadata-token authentication already works; importing a cloud helper's default `gcloud` token provider would introduce a new packaging error. P2.6 / P4. |
| Global admission: the coordinator releases the original GCS generation only on its successful final path; the janitor's cloud adapter is read-only. The namespace-cleanup control completes without releasing that separate fence. The generation is already durably saved in the hosted setup receipt.                                                   | Reuse that original binding, define one fenced finalizer and reconcile conditional-release uncertainty. Namespace cleanup alone cannot mean the next release is admitted. An intentionally retained fence is an explicit blocked disposition. P2.12 / P5.                                                                                                            |

These are three connected responsibilities: prove the old writer stopped,
recover its original evidence, and finish one guarded cleanup/handoff. Implement
them in the existing modules. Keep the already-correct cached actor-exit proof,
metadata authentication and real application-writer settlement; do not replace
them or add a second orchestrator. Most new permutations are cheap controls;
only the actual process/container and storage transitions need real dependencies.

The holistic reassessment also checked the proposed interfaces and delivery DAG.
`privateCloudEvidence()` currently expects a synchronous token, whereas
`stagingAccessToken()` returns a promise; direct injection is incompatible. An
isolated, no-network control reproduced this in
`artifacts/refactor-adjacent-audit-20261208/plan-reassessment-controls.mjs`.
The existing quarantine reader has useful generation/hash/size checks but requires
a completed prepare receipt and failed terminal history; it is not an early-loss
reader. Reuse its bounded object-read primitives, not those phase prerequisites.
Main and standalone tooling currently emit their canonical validation from the
compact lifecycle, so the new parallel proof needs an explicit final join and
promotion dependency. These are plan gaps, not claims of additional cloud failures.

#### Invariants for every phase

- One mutation owner. A heartbeat timeout, not-Ready observation, missing log,
  expired browser session or API read error cannot authorize takeover.
- No replay of an uncertain Helm/API/workflow command. A committed write with a
  lost reply is observed under its original intent; it is not sent again.
- Actor exit and application writer settlement are different proofs. Retire
  migration Jobs, accepted executions, recording persistence and maintenance
  through their existing contracts before declaring storage settled.
- Preserve recordings, original response evidence, saved edits, backups and
  synthetic-data provenance. A newly created namespace does not prove empty or
  exclusively owned storage. An initial snapshot cannot grant itself ownership.
- A failed qualification stays failed even if recovery returns staging to idle.
  Report qualification, work settlement, cleanup, reusability and production
  deployment separately. Settled quarantine is not reusable staging.
- Physical cleanup, terminal handoff, original global-fence closure and suitability
  for the next selected release are distinct. No single `cleanupVerified`, closed
  worker or fresh janitor heartbeat establishes all of them.
- Keep exact source/image/bundle/operation identities, namespace/registry/Pod/node
  UIDs, original lock generations and production/shared-resource exclusions.
- All commands, observations and owned children use the applicable existing
  deadline and cleanup reserve. No larger outer timeout, force deletion or
  automatically renewed one-attempt scope.
- Job policy is defense in depth, not exactly-once execution. An unexpected
  replacement Pod stays inert: no bundle/worker admission or phase redispatch.
  Bind authority to the original Job/Pod UIDs and inspect all its child Pods.
- Existing records remain readable. New cleanup capabilities require an explicit
  supported record/driver contract; do not rewrite old driver digests, source
  identities, successful receipts or failed outcomes to admit the refactor.

#### P0. Preserve the current failure and make its recovery review concrete

This operational review and local implementation can proceed independently.
Do not make local coding wait for an expensive new cloud qualification.

1. Bind the original run `48014935829/1`, actor UID, node UID, registry UID,
   namespace UID and original cloud lock. Preserve generation-pinned diagnostics,
   Pod events and the successful/failed actor creation intents. Their hashes,
   source and timestamps belong in the existing private handoff.
2. Refresh read-only state before planning a recovery action. Capture original
   Pod absence and node health through the reviewed proof mechanism while that
   exact node is available. An unchecked manually assigned boolean is not a
   retirement receipt. If the node is gone/unreachable, retain the block until
   existing physical-exit evidence or a separately reviewed proof resolves it.
3. Identify the interrupted Helm release/revision, acknowledged objects and
   controller children, running migration/install Jobs, stores and all PVCs,
   including legacy storage. Observe the actual install outcome. Do not infer
   absence of work from `prepare=intent` or the lack of a fixture folder.
   Check whether the historical recovery entrypoint can read this pre-prepare
   failure. Do not assume a tool requiring `prepare-receipt.json` can recover an
   operation that never produced it; missing original authority remains a block.
4. Produce the exact current-operation recovery review: allowed actions,
   prerequisites, preserved data, ownership, original write reconciliation,
   deadline and independent closure checks. Preserve the failed operation.
   Execute only under authorization that covers that concrete review. The new
   driver must not be installed over this open operation to change its authority.

**Exit:** the original case is preserved and the next safe action is explicit.
Cloud rollout remains blocked until its required recovery/closure actually passes.
Preparing this review does not itself establish settlement or permission to reset.

#### P1. Specify loss/exit outcomes and improve the first failure report

First specify the supported new-record fields, original driver/source binding,
required recovery capabilities, terminal predicates and exact consumers changed.
Keep the existing operation registry and driver admission; add only the minimum
versioned capability contract needed by P2. Do not create a general state-machine
framework. Then build the minimal local failing control described in P4 using
the current published actor or an immutable pre-fix build. Observe real preemption during a
held install and the missing independent settlement before the original expiry.
Preserve that result before changing the contract. P4 then turns this same
fixture into the final packaged-source regression; do not build a second pilot.

1. Extract only the repeated observation/classification logic from the actor RPC
   monitor. Keep Job creation, phase dispatch and private artifact transport in
   the existing coordinator. Avoid a platform-agnostic actor class hierarchy.
2. Normalize outcomes: exact actor running; temporarily not Ready; confirmed
   terminal/preempted/evicted/OOM; absent; replaced; and observation unconfirmed.
   Preserve the original Pod UID and distinguish evidence from a diagnosis.
3. A not-Ready Pod that is still the original running incarnation is observed
   within the original phase deadline. Readiness alone must not be converted to
   process death. A failed read remains unknown. None permits a replacement actor.
4. Capture Pod metadata/status, container exit reason/code, deletion time,
   requested/admitted resources, node identity and bounded UID-scoped Events.
   Record a preemptor UID only when the original Event supplies it. Do not read
   Secret values, container environments or workflow payloads for diagnostics.
   Check namespace-scoped Event read permissions through the existing shared
   RBAC/package factory and isolation policy. Do not expand cluster-wide access
   merely to resolve a preemptor name outside the owned namespaces.
5. Seal the bounded report in the existing private evidence path before Job TTL
   or controller garbage collection removes the original objects. Keep the
   primary failure if diagnostic collection fails; diagnostics cannot mask it
   or become cleanup authority. Missing pages/events are marked incomplete.
6. Preserve existing schemas for historical readers and extend the existing
   public failure summary with safe cause/phase/disposition fields. It should
   have named this incident as actor preemption during predecessor installation,
   with settlement unconfirmed, without a separate investigation script.

**Local regression gate:** preemption Event for the exact UID; unrelated/stale
Event rejected; OOM/terminal exit; replacement UID; temporary not-Ready followed
by completion; API failure; absent Pod without node proof; and failure while
archiving diagnostics. All cases preserve the first failure and issue no replay.

#### P2. Make retirement, durability and independent settlement one contract

1. Refactor `stopExpiredStagingWriter()` into shared identity/exit proof logic
   plus trigger-specific policy. Retain the existing expiry wrapper/semantics.
   New operations may additionally admit early settlement after confirmed actor
   loss; an intact but merely slow/not-Ready actor remains fenced out.
   Apply the same proof to a former cleanup owner, not just the original actor.
   A disappeared phase-worker PID is insufficient while its detached children
   may survive: without acknowledged command-tree closure, retire the exact
   original actor and prove its exit before admitting independent recovery.
   Reuse whole-Pod retirement rather than adding another process supervisor.
2. Use real original-Pod absence/terminal evidence and the existing node/process
   safety rules. Where the proof requires the node to be Ready, capture and
   durably acknowledge the proof then; do not demand that a legitimately retired
   node remain forever. Node/API disappearance by itself is never physical exit.
   If no supported proof exists, return a precise blocked disposition.
   Persist the Pod/node/incarnation identities needed for cleanup-owner and
   janitor-owner retirement when ownership is first acknowledged. Old records
   lacking sufficient proof remain on their reviewed maintenance path.
   Retired phase workers retain an unknown/failed outcome and the exit-proof
   reference; setting a closure flag must not fabricate successful execution.
3. Extend the existing CAS transition for closing test admission and claiming
   `cleanupOwner`. Tie early takeover to the original actor/operation and a
   verified proof reference. Only the current cleanup owner may perform recovery
   writes. Two janitors, a live/paused previous owner, lost CAS replies and a
   late coordinator response must not produce two writers.
   Recheck that authority at each existing guarded mutation boundary, including
   finalization. Reuse the proof for janitor health-owner turnover without making
   the health record a separate leadership/mutation fence.
4. Preserve original phase/write intents and receipt references in the existing
   durable registry/private journal before mutation. Audit the minimal bootstrap
   checkpoints: store/namespace CREATE acknowledgements, data-origin evidence,
   predecessor/chart/values identity, Helm install/upgrade intent and any
   migration Job identity. Do not create a second journal or dump the whole
   database before every step.
   Distinguish worker/command closure from durable body acknowledgement. Inventory
   the exact checkpoint fields needed by the two P4 outcomes before extending
   storage. Keep
   small recovery-critical checkpoints in the registry; use existing immutable
   private objects for larger bodies with source/operation/phase, hash, length
   and generation bindings. The coordinator may seal a completed actor receipt
   and acknowledge its durable reference before a dependent phase proceeds;
   this does not require giving the actor broad cloud credentials. Archive a
   larger phase body only when an existing consumer or these recovery cases
   actually needs it; no new all-phase mirroring requirement. In-phase
   recovery-critical intents/acknowledgements must already survive actor loss.
   Loss before body acknowledgement remains explicit uncertainty. Do not store
   large receipts in ConfigMaps, raise export limits, or credit a hash without
   the original bytes. Preserve existing size limits and bounded generation-pinned
   retrieval/hash checks. Prove the largest supported recovery checkpoint fits
   the packaged janitor's memory; it need not parse every 31 MiB phase result.
5. Distinguish a bootstrap-origin receipt before install from the application
   baseline after the API becomes available. Make the minimal recovery-critical
   checkpoints required at their owning boundary. Keep optional diagnostic
   snapshots optional; never treat an unavailable diagnostic as authority.
   Reuse `staging-data-provenance.mjs` and its acknowledged-origin validators.
   Use the existing store-native inspection path for pre-API observations; do
   not depend on a backend that has not started or infer empty data from a fresh
   namespace. Keep this receipt small and separate from a full history snapshot.
6. The independent janitor must be able to detect proved actor loss and claim
   supported early recovery without waiting out the full test expiry. Keep
   expiry as the fallback when GitHub/coordinator observation disappears.
   Both paths call the same retirement, settlement and cleanup implementation.
   Extract a restricted recovery context from the existing gate: exact original
   fixture/store access, supported retirement, cleanup, installation verification
   and idle-profile transition. It exposes no workflow execution, browser-run,
   candidate upgrade or replay capability. Do not import the full actor runtime.
   Inventory each required API, library, native binary, writable path and grant
   against the actual janitor image/package. Prefer existing native transports;
   where a supported shared action genuinely needs Helm or another binary,
   pin/package it and provide bounded owned commands plus minimal owned scratch.
   Keep the root filesystem read-only and preserve non-root execution. Use the
   existing metadata credential adapter explicitly for cloud evidence/finalization;
   the shared helper's default `gcloud` token provider is unavailable here. Await
   metadata credentials in the existing shared request path by narrowly allowing
   it to await either a synchronous or asynchronous token provider. Retain current
   synchronous callers, propagate the inherited budget into metadata acquisition,
   and reject failure/expiry/cancellation before issuing the cloud request.
   Test the actual adapter headers with injected synthetic credentials; neither
   Promise stringification nor a stub that bypasses authentication proves this.
   Do not add a general token cache or credential framework.
   Any required grant change must be narrow and separately reviewed through
   the existing administrator-owned installation path, not self-escalation.
7. Replace the janitor's bespoke waiter with `pollStagingReadiness()` and pass
   the inherited remaining budget/cancellation to every API, token, cloud and
   child-command observation. Reject success returned after expiry/cancellation.
   Use one wall/monotonic recovery bound within the original cleanup scope;
   nested waits do not each obtain a new three minutes. Cleanup retains its
   separately authorized signal/reserve after test admission stops. Cancellation
   joins owned work and preserves its outcome; no `Promise.race` abandons a read
   or writer. A late result cannot establish readiness or authorize the next write.
   Carry the operator scope's actual `cleanupDeadline` into the supported durable
   admission/operation binding; it currently lives outside the janitor record.
   At the first authorized recovery claim, persist a recovery cutoff capped by
   that original bound. Subsequent passes, owner changes and restarts inherit it;
   neither the driver's lazy one-hour cleanup timer nor a fresh janitor process
   grants another window. On exhaustion,
   preserve the hold and report the next review rather than starting fresh writes
   with another full budget. Do not reuse an aborted test signal as cleanup authority.
8. Reconcile any pending Helm/API mutation by read-only inspection against its
   original intent and immutable identities. An already deployed matching
   revision can supply a reconciled receipt. Pending/failed/mismatched Helm
   state cannot be called deployed or repaired by repeating the install.
9. Use the existing writer-settlement implementation for all other writers,
   including migration Jobs that outlive Helm, API/execution owners, storage
   maintenance and delayed recording/event writes. Actor absence proves only
   the actor's processes stopped. Do not add another drain protocol.
   Admit the actual predecessor's supported retirement capabilities. An older
   image must not be called through a newer unsupported drain method; missing
   proof falls back to its reviewed maintenance rules, not a version waiver.
10. Separate immutable qualification outcome from cleanup eligibility in the
    existing retained cleanup path. Do not pass `qualificationPassed=true` to
    recover a failed run. Select the supported result deliberately:

    - When original fixture identities, writer settlement and cleanup prerequisites
      are complete, invoke the same owned cleanup path and verify clean idle.
      Bind it to the actually observed/reconciled installed manifest, which may
      be the predecessor or candidate; do not assume the candidate merely because
      cleanup is healthy. Use that installation's supported idle transition.
      Reconstruct only validated access to the original fixture; never execute
      it again. Preserve its recordings/history. An acknowledged install with
      verified absence of fixture creation needs no invented fixture or replay.
    - For partial bootstrap or an uncertain write that cannot be reconciled,
      settle what can be proved, preserve stores/data and enter a documented
      quarantine/pending disposition. Generate a complete maintenance review.
      No automatic namespace reset, Helm status edit, reinstall or rollback is
      introduced by early takeover.

11. Preserve the qualification failure and finalize a separate recovery result.
    Extract one completion validator for the coordinator, janitor history skip,
    hosted setup inventory, retained predecessor admission and read-only status.
    It checks physical cleanup/disposition, accepted/application writer settlement,
    exact worker retirement/closure and the durable bound terminal receipt.
    `cleanupVerified` is only a physical checkpoint. Support a truthful recovery
    receipt from the current authorized cleanup owner; never invent a successful
    `verifyCleanup` worker or append a passed qualification to a failed operation.
    Reconcile crashes between application finish, cleanup verification, final
    worker acknowledgement and coordinator evidence persistence from the original
    acknowledged evidence. Do not rerun the cleanup/delete phase to close a record.
    Keep the predicates ordered: physical disposition → terminal receipt/worker
    closure → original global-fence closure → next-release admission. Terminal
    acknowledgement must not require a lock release that itself requires the
    terminal receipt. A normal verifier may still be running while it records
    the physical checkpoint; commit its final closed flag/receipt together only
    after its owned commands join. Expose separate validated statuses, not another
    mutable aggregate completion boolean.
12. Complete global admission separately. The original GCS lock generation is
    already saved in the private hosted setup receipt: bind that existing receipt
    to the operation/source/owner. Use one shared finalization implementation for
    normal and independent recovery, authorized by the current cleanup owner's
    fenced closure or its acknowledged handoff to the coordinator. Require the
    supported terminal result before the existing exact-generation conditional
    release. Serialize it against a late coordinator; record its intent/result.
    A lost DELETE reply requires read-only reconciliation of that exact generation,
    never a blind repeat or
    deletion of a successor's lock. Package its narrow cloud capability under P2.6.
    If release cannot be authorized/proved, report `idle, admission still held`
    rather than reusable. A missing actor, cleanup claim or quarantine label is
    not release authority. After closure, use the existing predecessor/lineage
    validators to report whether this idle installation is eligible for the next
    selected release; candidate idle ahead of production does not imply a match.
13. Keep historical operations on their approved reader/driver rules. Test old
    records with missing new proof fields. Never change an open operation's
    driver hash to make a new janitor accept it. Installation upgrades wait for
    verified idle or the separately reviewed maintenance path.
    Cover completed legacy records, incomplete legacy records, new supported
    records and unknown future capabilities explicitly. Historical observation
    does not grant new mutation authority, and a new proof requirement must not
    make a legitimately completed legacy operation unreadable.

**Local regression gate:** real PostgreSQL/MinIO cases exercise zero foreground
work while maintenance/persistence is still active, failed drainage, recordings
that settle late, fully acknowledged cleanup and a partial-bootstrap hold.
Add only missing cases to the existing real-store suite. Existing settlement,
ownership/history and absent-project cases must still pass. Independent recovery
must work with the original actor transport unavailable and must never call its
failed `prepare`/`upgrade` command again.
Owner/deadline/receipt/handoff permutations below use cheap tests of these same
functions. The real-store cases prove storage behavior; they do not substitute
for the final Alpine janitor or abrupt Linux process-death checks in P4.

#### P3. Render a bounded placement option; adopt it only after recovery proof

1. Render at most one proposed staging-only placement profile through the existing
   settings and package factories. Use GKE-supported workload separation: a unique owned
   node-selector key and matching toleration. Separate actor control work from
   application test workloads. Do not change the production chart or cluster.
2. Verify that the independent janitor is not constrained to the same actor
   node or ephemeral volume. Use existing placement facilities and validate
   schedulability; do not add a second active janitor writer or a new cluster.
   A whole-cluster/API outage remains a bounded hold, not a guarantee of recovery.
3. Keep `backoffLimit=0`, pinned images, normal termination grace and finite
   lifetime. Verify whether the target/pinned test versions support delaying
   replacement until terminal failure (`podReplacementPolicy: Failed`), and use
   it when supported and proved by the actual Job fixture. Job settings alone
   cannot promise no duplicate start. Keep the original UID/worker admission
   fence authoritative; any unexpected replacement must remain inert and be
   reported in the owned Job inventory. No automatic phase retry is recovery.
   Retain the scale-down annotation for its actual purpose. Do not give the
   actor a system-critical priority, depend on a PDB to prevent preemption, or
   change DNS/system workload priorities.
4. Render locally first. During P6 installation admission, server-dry-run the
   actual profile and compare admitted CPU, memory,
   storage, taints/affinity and runtime with the reviewed request. Autopilot can
   modify requests; workload separation/anti-affinity have platform-specific
   minimums. Do not copy values from another ComputeClass or ignore mutations.
5. Separate the reports `quotaReady`, `placementAdmitted`, and actual actor
   readiness. Update regional planning to include the admitted actor profile,
   system overhead assumptions and additional node/boot-disk cost. Quota and a
   single free-resource sample do not guarantee future actor survival.
6. Adopt only within the concrete approved installation scope/cost/deadline. A
   changed profile requires its real budget review; no blanket quota/resource increase is
   justified by this incident. The placement mitigation must not be necessary
   for P2's correct response to a deliberate actor preemption.

**Exit:** one reviewed placement decision: an admitted affordable improvement,
the explicitly reviewed existing profile with proved independent recovery, or
a named admission block. P4's local recovery proof precedes live adoption.
Placement optimization is not required to make recovery correct. Do not promise
that taints, priority or an isolated node prevent system-Pod preemption, or loop
through staging attempts to discover settings. This refactor adds no second
cluster or separate capacity experiment.

#### P4. Prove the missing transition locally, then bind it into CI once

1. Build a focused fixture using `stagingActorJob()` and the actual packaged
   actor, real Kubernetes exec/worker registration, real Helm and the same
   retirement/settlement functions. Run the actual packaged janitor through the
   existing `stagingJanitorObjects()` factory and projected ConfigMap entrypoint,
   non-root/read-only settings, declared scratch and restricted credentials;
   do not substitute a host process with the actor's tools. Store/scheduling
   behavior relevant to the selected case must use real dependencies. Keep GCP
   routing explicitly out of a local proof; no substitute cloud report may
   certify GKE. Metadata/GCS HTTP controls prove request/identity handling only;
   hosted installation admission still proves its actual IAM/network access.
2. Establish a durable predecessor-install intent and a deterministic observable
   hold. Preempt the actual actor with an owned higher-priority synthetic Pod,
   then run the independent cleanup owner. Do not modify cluster DNS or system
   priority classes. The broken boundary must be demonstrated by the missing
   independent recovery proof, not by an unrelated timeout.
3. Isolate all fixture Pods and priority objects by exact operation ownership,
   node eligibility and UIDs. Default to a small dedicated two-node Kind fixture
   using the existing pinned toolchain and ownership/cleanup machinery. Do not
   change the shared four-node HA configuration or risk preempting its unrelated
   fixture Pods. Place the independent janitor away from the actor's test node
   and `emptyDir`. This is a boundary test, not another full HA/browser rehearsal.
4. Verify one original-UID-bound phase dispatch, original write reconciliation,
   real writer settlement, preserved recording/data checks, the expected idle
   or quarantine outcome, exact resource cleanup and bounded command settlement.
   An actor-loss test that merely exits nonzero is insufficient. Judge the
   exactly-once requirement by original-UID-bound phase admission/dispatch, not
   an assumption that Kubernetes cannot create another Pod. Any extra owned
   Job child must stay inert, appear in diagnostics and have its exit/cleanup
   reconciled before the final proof can pass.
5. Use a recoverable acknowledged-install case to prove reusable idle, and an
   uncertain/partial-install case to prove bounded safe quarantine. Negative
   owner/node/CAS/read-failure cases can remain cheap tests of the same core
   contract; do not multiply full application bootstraps for every permutation.
   Add one small packaged Linux command control that abruptly kills a phase
   parent with an owned detached child still alive. Prove no sibling recovery
   worker is admitted before exact actor retirement and physical child exit.
   Preserve the normal acknowledged command-drain path as the positive control.
6. Expose the maintained build path locally for final-SHA actor/janitor images
   without publishing, if it does not already support that. Reuse its source
   export, Dockerfiles, toolchain and caches. A bind-mounted development file,
   host Ubuntu process or older published actor cannot prove final Alpine bytes.
   The old published image is only the initial failing control, not the final gate.
7. Add the same small shared CI job to the existing main/standalone publication
   paths, after their exact actor is available. Run it independently of the long
   HA job where possible, with its own owned fixture and strict total budget.
   Target at most ten incremental minutes including startup, evidence and cleanup;
   measure this before adopting the gate. Preserve all existing outer deadlines.
   Its inputs are the current run's scanned immutable tooling publication and
   candidate/predecessor manifests, not a successful final main run or final
   tooling-validation artifact. Otherwise the new gate creates a dependency cycle.
   `Publish qualification images` / main's `qualification-actor` only supplies
   candidate bytes; availability alone grants no release eligibility.
8. Bind its proof into the existing tooling validation artifact: exact source,
   actor and janitor images, mounted code/bundle hashes, operation/cluster/Job/Pod
   identities, failure injected, single dispatch,
   settlement, data preservation, disposition and cleanup. Reject missing,
   skipped, stale, foreign-image or cleanup-incomplete proof for newly produced
   tooling. Historical readers keep their explicitly supported legacy behavior;
   do not recertify old artifacts by appending fields manually.
   Use one small shared aggregation/validation helper at the existing eligibility
   boundary. The compact lifecycle and focused Job test emit component proofs;
   exactly one final producer writes `qualification-tooling-validation-*` only
   after both proofs and their physical cleanup pass. Main promotion must
   explicitly depend on and validate the recovery proof; standalone final tooling
   validation must join both components too. A workflow that fails later must
   not have promoted its candidate before this gate ran. Avoid waiting/polling
   inside the long HA job or creating two writers for the canonical artifact.
   New producers declare the stronger contract unconditionally. Historical
   acceptance is explicit and input-bound, never a caller-selectable downgrade.
   Keep the implementation in `lib/ci-retained-validation.mjs` and the existing
   producer/packet readers (`scripts/ci/run-retained-lifecycle.mjs`,
   `scripts/ci/prepare-qualification-packet.mjs`,
   `scripts/build-and-publish-qualification-images.mjs`) with their workflow
   callers. Preserve the existing compact proof's four-node cleanup contract;
   the new two-node fixture carries its own distinct identity/cleanup proof.
9. Register required tests in `scripts/ci/rollout-test-suites.mjs`, applicable
   workflow/result validators and the clean local release profile. Main's existing
   Docker-actor lifecycle remains valuable; the new Job test closes its specific
   uncovered boundary. Do not run the whole connected lifecycle a second time.
   Keep ownership/deadline/receipt/crash/adapter permutations in the required
   source suite. Run abrupt child death in the Linux package and only the two
   selected recovery outcomes through the real Job fixture. Reuse the existing
   real-store settlement suite; do not bootstrap a cluster per matrix row.

**Required test matrix:**

| Case                                                                     | Required observation / result                                                                                                                                                 |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real actor preempted during predecessor install                          | Failed qualification; exact cause/UID archived; independent recovery runs; no second phase command                                                                            |
| Matching deployed Helm revision, reply lost                              | Observe the original result; no repeated Helm write; supported cleanup can verify idle                                                                                        |
| Pending/failed install or incomplete inventory                           | Preserve data; bounded explicit quarantine/review; no synthetic success or reinstall                                                                                          |
| Actor temporarily not Ready, same live incarnation                       | Observe within the original deadline; no takeover or phase redispatch                                                                                                         |
| Pod absent but original node/API exit proof unknown                      | Block mutation and report the missing proof                                                                                                                                   |
| Two cleanup owners or late original coordinator                          | Only the successful CAS owner writes; live/paused predecessor fences takeover                                                                                                 |
| Previous cleanup/janitor owner absent on an unknown node                 | No takeover or mutation from Pod absence alone; previously acknowledged exact exit proof remains usable after legitimate node removal                                         |
| Phase parent dies while a detached Linux child remains                   | Unknown phase outcome; no replacement phase in the live actor; exact actor/child retirement before independent cleanup                                                        |
| Receipt descriptor present, original local body lost                     | No external durability invented; required missing bytes block dependent mutation; an acknowledged immutable body survives original actor loss                                 |
| Observation returns true at expiry or after cancellation                 | Reject it before the next mutation; child/API/token/cloud reads share the remaining recovery bound and terminate/join                                                         |
| Janitor restart/owner change after recovery starts                       | Original scope/cutoff retained; no fresh automatic mutation window or attempt                                                                                                 |
| Async metadata token supplied to the evidence adapter                    | Actual bounded bridge awaits a resolved credential; error/expiry/cancellation issues no cloud request; synchronous callers still work                                         |
| Crash after `cleanupVerified`, before final receipt/worker closure       | Not completed history; setup/admission readers block; independent finalization reconciles original evidence without rerunning cleanup                                         |
| Janitor/coordinator lost after cleanup intent or reply                   | Reconcile the original intent with the same engine; no duplicated delete/unpublish                                                                                            |
| Application finish/final worker ack/coordinator persistence crash points | One bound recovery terminal receipt; no lost handoff, fabricated successful worker or changed qualification outcome                                                           |
| Failed qualification with fully proved predecessor or candidate install  | Cleanup eligibility independent of pass/fail; actual manifest and supported idle profile verified; recordings preserved                                                       |
| Packaged janitor handles a nonempty operation                            | Real mounted Alpine entrypoint with read-only root and declared scratch; every native tool/credential dependency declared; no workflow-execution/candidate-upgrade capability |
| Kubernetes creates another child Pod for the Job                         | Replacement remains inert and receives no phase/bundle authority; original UID stays authoritative; all owned child exits/cleanup verified                                    |
| Cloud release reply lost or coordinator finishes late                    | Original intent/generation reconciled by reads; one finalizer; a successor generation is never deleted                                                                        |
| Verified idle differs from the next selected predecessor                 | Report clean idle separately; existing lineage/predecessor admission still rejects reuse for that release                                                                     |
| Application maintenance/S3/event write held after actor loss             | Settlement remains incomplete until the actual writer completes or its supported retirement proof exists                                                                      |
| Original recordings and accepted requests                                | Preserve original identities; no execution replay; caller evidence and recording evidence remain separate                                                                     |
| Old record/driver/new janitor mismatch                                   | Read/diagnose safely; no automatic authority upgrade                                                                                                                          |
| Old predecessor lacks a newer retirement capability                      | Use its supported reviewed proof or hold; no unsupported API call or invented drain success                                                                                   |
| Foreign namespace, replacement Pod/node, unknown child or changed data   | Fail closed and preserve evidence; no cleanup of unrelated resources                                                                                                          |
| Failed diagnostics/upload                                                | Primary cause retained; no cleanup authority fabricated from missing evidence                                                                                                 |
| Parallel component proof missing, skipped, foreign or not cleaned        | Canonical tooling validation/promotion blocked; no premature artifact writer, final-main dependency cycle or legacy downgrade                                                 |

#### P5. Remove repeated operator investigation and unnecessary release work

1. Enrich the existing packet `observe` path through the installed read-only
   reader, using P1's report contract. Provide the original actor cause, phase,
   unsettled boundary, exact journal references and next safe action. Distinguish
   physical cleanup, terminal handoff, global admission and next-release
   eligibility using P2's shared validator; do not report a green aggregate from
   `cleanupVerified` alone. Keep credentials/site bindings private and identity-bound.
   Replace recurring checkout-specific diagnostic scripts with this maintained path once tested
   on Windows and Linux; do not create a second deployment entrypoint.
2. Perform a cheap read-only release-graph check before expensive builds,
   qualifications or staging resets: selected application inputs/artifacts,
   installed production predecessor, actual registry publication head, proposed
   tooling source and current staging disposition. Use the existing compatibility
   validators, not another changed-path classifier.
3. Report a concrete supported route: reuse compatible application build plus
   new tooling qualification; ordinary new main qualification; required reviewed
   staging recovery; or blocked with a named mismatch. Do not prepare an old-main
   packet that will necessarily fail publication after a costly staging test.
4. Preserve valid unchanged evidence. Main `48005317381` remains a successful
   application-build candidate, but reuse after this refactor still requires the
   final runtime-input, source, actor-validation and publication-head checks.
   Do not promise reuse solely because files look operational. Its failed staging
   run supplies no qualification certificate.
5. Keep immutable publication and installed-lineage guards. A future manifest-only
   refresh/stable-application-certificate redesign is a separate follow-up if the
   existing route still forces substantial redundant work. It must never rewind
   the publication pointer or copy old qualification evidence onto new tooling.
6. Set the bounded approval/start window only after the selected route and local
   prerequisites are ready. Do not consume or renew it while waiting for CI.
   Static input checks may be reused inside one unchanged invocation; live
   identities/ownership must still be refreshed before their guarded writes.

#### P6. Deliver and finish the rollout in the existing order

**December 8 final CI integration finding:** develop `48129875141/1` and main
`48133583525/1` at `e684bb28c` concluded green. All three HA scenarios, the
connected compact lifecycle and the packaged actor recovery passed, with owned
cluster cleanup. The actor proof is bound to that exact source, publication,
candidate and janitor runtime, and its original PostgreSQL/MinIO recordings were
preserved without replay. However, main's final `qualification-validation` and
`promote-images` jobs were skipped: the optional early-preparation ancestor was
skipped and GitHub's implicit `success()` propagated through the otherwise
successful HA assembler. There is no canonical v3 validation artifact or promoted
release from this run. Green workflow conclusion alone does not close P6.3.

Finish only this bounded integration repair before reopening rollout work:

- Give both canonical proof-join callers an explicit cancellation-aware status
  condition, retaining successful direct component prerequisites and main scope.
- Keep one tiny always-evaluated main completion check that fails when canonical
  validation or promotion is skipped or unsuccessful. It has no cloud access.
- Regress the recorded skipped-ancestor/successful-direct-needs case, failed,
  skipped, cancelled and missing component results, non-main/cancelled dispatch,
  and execution of the terminal job's actual result-check command.
- Validate the final committed correction under the normal local pre-push rule.
  The user-approved exception covered only `e684bb28c`; it does not authorize
  another source. Deliver through develop/main only after applicable gates pass;
  require actual canonical v3 and promoted artifacts before closing P6.3.

These changes do not alter the already passing lifecycle implementation and do
not authorize staging, production or a second deployment. P6.4 onward remains
the separate guarded cloud activation/rollout path.

**Earlier CI consolidation, superseded pending the December 9 review:** keep the compact retained journey and combine the
regional/full-HA upgrade observations with the existing lease-loss experiment.
The two layouts are not interchangeable: compact proves singleton handoff,
retained data and idle/reuse; full HA also proves two ready backends, peer
notifications/debugger, evaluations, maintenance and the oldest supported editor.
Do not delete those distinct assertions or label compact evidence as full HA.

1. Reuse one real predecessor-to-candidate full-HA transition for the lease-loss
   fault and all existing full-HA workload/browser assertions. Use the current
   journal/CAS fault injector and original-token recovery; never restart fixture
   executions when the controller resumes. Preserve the 45-second accepted
   editor observation and all original deadlines.
2. Bind both views to that one transition explicitly. Accept a combined input
   report only when source/images/chart/run, fixture/owner identities, original
   token, successful recovery and complete upgrade observations agree. Keep
   reading historical separate reports. The final HA certificate stays v3;
   no regional, browser, recording or two-backend assertion is waived.
3. On main, run the compact journey once and the combined upgrade/lease-loss
   journey once, in parallel with lost-acknowledgement and packaged actor-loss
   recovery. Remove only the second full-HA upgrade from the compact job.
   Preserve non-main and legacy serial diagnostic paths, cleanup and the final
   canonical-validation/promotion completion checks.
4. Regress combined success, missing/conflicting views, failed/late recovery,
   changed original owner/token, fixture mismatch, duplicate fixture commands,
   missing oldest-browser/workload checks and default/early/non-main workflow
   selection. Then run the real combined Kubernetes/browser boundary locally
   and the final immutable pre-push profile before one develop/main campaign.

Measured baseline `48133583525/1`: compact execution 13m38s followed by a separate
18m08s HA upgrade; total upgrade job 37m38s. Creation itself was 41s. The target
is removing that sequential duplicate transition, not hiding its time with a
larger timeout or claiming a speedup before the combined run is measured.

#### December 9 evidence-sized CI review

The user's colleague correctly distinguishes needing an integration test from
needing a Kubernetes cluster for that test. The previous four general arguments
(installation, continuity, recovery and idle/reuse) do not justify the complete
Kind suite. This repository uses Kind, not Minikube; that naming difference does
not change the criticism. Code review is useful, but no honest assessment can
prove a particular bug was impossible to catch in review. Require an executable
bad-version/fixed-version control instead of claiming review is incapable.

The next design must justify the smallest necessary real dependency for each
requirement. A passing large test and a possible production failure are not
enough. Prefer deterministic barriers at the actual operation boundary, real
application processes/images, PostgreSQL/MinIO and browser transport as needed.
Do not replace meaningful dependencies with mocks merely to remove Kind.

Current evidence and decisions:

| Requirement or regression                                                                          | What is actually dependent on Kubernetes?                                                                   | Existing evidence / cheaper coverage                                                                                                                                                                               | Decision                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Complete response, paused-run resume, saved edit and recording persistence                         | Application execution and transport are not inherently Kubernetes-dependent                                 | Existing compiled-process/writer tests use real PostgreSQL/MinIO; browser controls can stop at accepted run, save, resume and reconnect boundaries                                                                 | Make process/transport integration tests the primary regression gate; keep actual rollout acceptance in staging                                                   |
| Late S3/DB writes or maintenance after zero active workflows                                       | No cluster is needed for the application writer-settlement contract                                         | `writer-settlement-process.integration.ts` starts the actual compiled server; `writer-settlement.integration.ts` and the existing lifecycle helpers cover held writes and drainage                                 | Extend/reuse these tests, including failing controls; do not pay for a full Helm installation to verify application settlement                                    |
| Lost acknowledgement, lease/CAS conflict, actor exit, held recovery                                | Most journal/ownership decisions and failure interleavings are ordinary integration boundaries              | Existing recovery tests cover original-token reuse, changed owners, deadlines, unknown writes and immutable failed outcomes                                                                                        | Keep deterministic recovery tests; separate only the Kubernetes adapter contract from the application recovery algorithm                                          |
| Alpine command support or detached-child exit                                                      | Packaged Linux process behavior is required; Kubernetes is not required for every command/process case      | Real Alpine/process controls caught these gaps and run independently of a cluster                                                                                                                                  | Keep packaged-runtime/process tests; do not use a full cluster as their first verifier                                                                            |
| Skipped final CI validation / missing `gate.pods()` method                                         | Neither needs a cluster                                                                                     | Workflow-condition and real gate-interface regressions reproduce these mistakes                                                                                                                                    | Keep the finalizer repair and cheap regressions; no full qualification campaign is needed just to diagnose these boundaries                                       |
| `nodeTaintsPolicy`, hard spread and `minDomains` scheduling                                        | An actual scheduler is required to verify placement semantics; rendered YAML alone cannot show placement    | `verify-ha-scheduling.mjs` has six positive/negative cases. Its artificial Nodes run no application Pods; the historical cross-fixture eligibility bug was a test defect, not proof of production capacity trouble | Candidate for a focused scheduling-only check on relevant changes, not a full Rivet rollout on every change                                                       |
| Real preemption, Pod/container terminal status, Job-child termination, RBAC and garbage collection | These are Kubernetes adapter/controller/kubelet behaviors, not just a failed application request            | The original-image control reproduced preemption and missing recovery; the new real Job proof passed. Its full Helm/PG/MinIO recovery portion is broader than the irreducible adapter contract                     | Retain as a candidate narrow adapter test for controller/image/RBAC changes; first demonstrate why cheaper process/API controls cannot prove the same observation |
| Bridge NetworkPolicy enforcement                                                                   | Creating/inspecting a policy is not enforcing it; an actual enforcing dataplane is necessary for this claim | The existing bridge probe checks allowed and forbidden real traffic with small HTTP fixtures, not the complete Rivet application                                                                                   | Candidate focused check on policy changes; it cannot qualify GKE networking and should not require a full application rollout                                     |
| Helm and cloud installation, GKE admission, Gateway/NEG, storage and capacity                      | The target cluster/provider matters                                                                         | Kind uses synthetic zones, local-path storage, test edges and test values; it does not exercise the target provider                                                                                                | Keep one staging acceptance against the actual predecessor, images and reviewed production-relevant values                                                        |

No measured evidence currently shows that running the entire Kind suite on every
application candidate lowers total time-to-production or recovery cost. The
observed `48133583525/1` upgrade job took 37m38s: 13m38s compact execution followed
by an 18m08s separate HA upgrade. Cluster creation itself took 41s. These are one
run's measurements, not a prediction of the speedup from removing the suite.

Proceed in this order:

1. Freeze the unpublished consolidation. Preserve `ecd9ae93a`, its local tests,
   the stopped-profile receipt and all earlier evidence; do not push, rewrite
   historical receipts or spend another native/CI run to complete that design.
   Its shared-fault/upgrade report adds coupling and has not demonstrated a net
   benefit. Treat the finalizer repair separately: green CI must not conceal
   required skipped stages in any replacement design.
2. Map each current certificate assertion to a named requirement, owning
   application/adapter function, deterministic regression and remaining
   deployment assertion. Include oldest-browser support, two-backend topology,
   notifications/debugger, evaluation ownership, recordings, cleanup and reuse.
   Do not silently claim that a singleton test proves a two-backend guarantee.
3. Reuse the existing clean Linux/process/store/browser harness. For each moved
   requirement specify the exact barrier: accepted before response, mutation
   applied before acknowledgement, lease replacement before conditional write,
   held recording persistence, owner exit before successor admission, or first
   browser run complete before save/reconnect/second run. A known-bad version
   must fail; the repair must pass without a larger timeout or replay. Review
   detects architectural omissions; these controls verify actual runtime
   composition and the interleavings chosen by the test.
4. Admit a Kubernetes test only with an evidence card: exact relevant change,
   the real Kubernetes behavior under test, failing/fixed control, why the
   existing cheaper tests do not cover that behavior, and measured total cost
   including setup, cleanup and investigation. Use existing pinned tools and
   one focused measurement, not a new framework or benchmark campaign. For API
   validation/CAS/RBAC, consider an API-only fixture before a full cluster; do
   not pretend an API-only fixture has scheduler, kubelet or garbage collection.
   Scheduling, actual container termination and dataplane enforcement may still
   warrant narrow cluster checks. None is automatically an every-candidate gate.
5. Design the evidence transition before removing jobs. Current main promotion,
   tooling v3 validation and staging selection consume these proofs. CI should
   establish build integrity and the approved component/adapter contracts;
   staging should establish actual deployment behavior. Ensure staging can
   admit the exact candidate without requiring a staging result in advance.
   Production must still require the successful staging proof for those same
   image digests. Do not emit the existing stronger certificate from weaker
   observations, or create a green workflow whose required artifacts are absent.
6. Implement only the replacement tests and evidence/consumer changes required
   by that map. Keep immutable source/image/predecessor bindings, non-replay,
   ownership fences, bounded cleanup and production preflight. Reuse existing
   path classification if conditional adapter gates are justified; do not add a
   second independent changed-file policy. Remove displaced journeys only once
   their replacement coverage and fail-closed consumers pass together.
7. Validate the final committed source under the repository's required local
   profile, then deliver one coherent develop/main change. Inspect both runtime
   evidence and final artifacts rather than the workflow's green label alone.
   Once separately authorized and reusable, staging runs one actual update.
   Compare total candidate-to-qualified-release time, actionable failure time,
   recovery-to-reuse time and maintenance effort. Do not optimize CI duration by
   merely moving equivalent avoidable debugging into staging.

The implemented direction is deterministic application integration tests plus
real staging acceptance. On December 9 the user approved implementation and
asked again that the colleague's advice be applied fully. The only selected
automatic Kind check is now the real scheduler test; kube-router-based policy
testing remains a manual diagnostic because it does not establish target GKE
dataplane behavior. Its attempted local image pull never reached network
testing; exact cleanup was verified. The new contract and remaining validation
gates are in [CI integration and staging acceptance](ci-evidence-contracts.md).
No cloud mutation or deployment is authorized by this work.

Final local review found and fixed one browser-fixture ordering defect: prepare
the oldest image/assets before either browser accepts its original workflow.
The new regression fails against the earlier order and passes after the repair.
The earlier clean Linux run passed source/native and real PostgreSQL/MinIO writer
settlement, but was stopped after this source correction; it is not a final-SHA
pass. Run the complete immutable profile again against the corrected commit.

The first scheduler-only run stopped on an API read during its unchanged
20-second negative observation. Its saved etcd logs show slow ReadIndex/range
operations and API deadline errors while the separate clean build was running.
Fixture and physical-node cleanup passed. Run one isolated scheduler diagnostic
without the concurrent build; preserve the original observation/cleanup limits.
Do not treat a stale Unschedulable sample as a pass or change application code
for this local control-plane stall. Any repeat requires fresh diagnosis.
The isolated retry reproduced the stall, including a nine-second etcd WAL sync;
concurrent builds were not its sole cause. The bounded fixture repair moves
only scheduler-test etcd data to Kind's existing tmpfs, applied identically in
local runs and CI. Verify the live data-directory argument and filesystem,
then require all six cases and exact cleanup before final-source validation.
Application storage, sync semantics, deadlines and staging values are unchanged.

For the user's local feedback-time request, keep source/native checks first,
then overlap the independent compiled-process and browser/managed-data checks
on engines with sufficient CPU/memory. Retain separate fixture identities and
cleanup clocks, await both checks even on failure, and keep a serial fallback.
Measure the final committed profile; do not claim a speedup from an unfinished
run or remove required browser files to shorten it.

Develop Build `48161206868` then exposed one stale static assertion: the image
contract still required main to invoke `studio-server-ha-scenario.yml`. The
normal path now joins component evidence instead. Remove that orchestration
assumption from image/layout checks; the canonical workflow policy owns the
required admission path. Keep the optional diagnostic's own checks. The
full 26-test image/launcher file was absent from local source validation; run
it at the start of `verify-rollout-source.mjs`. The new local entrypoint was
verified to reproduce the old assertion failure before applying the fix.
This is a test-contract/local-coverage repair, not an application defect. Keep
main held until the corrected develop gates pass; do not restart the failed
source unchanged or repeat Kubernetes and browser checks for this non-UI delta.
The adjacent audit and repository CI lane exposed two more instances: the
repository validator had the same obsolete HA requirement, and the new
`lifecycle-boundaries.test.ts` entry broke the API manifest's sorted order.
Correct both and put the actual repository/test-policy CLIs at the front of
the local source gate, alongside the image contract. Run the complete existing
style and docs gates before validating and delivering this combined correction.

**December 9 main follow-up:** corrected source `f959c14e9` passed both develop
workflows (`48164909081`, `48164909339`), including the exact downloaded
component and writer evidence. Main `48168492717` then failed before proxy
preparation and API scanning: importing the new integration validator through
the release manifest imported `runtime-qualification-execution.mjs` only for
its hash helper, transitively requiring `yaml` in a plain-Node image job.
The same import failure reproduces locally. This is one shared dependency
boundary failure, not two image defects; the missing scan artifact is downstream.

The bounded repair extracts the unchanged JSON-byte hash into a dependency-free
module and preserves the existing runtime export. Source regressions invoke
the image preparation/OCI/scan modules and actual manifest digest CLI without
Yarn loading or workspace package imports, and check the original hash bytes.
Both package-isolation regressions failed before the repair. Require the
complete source/adjacent manifest/scan checks, final committed non-UI pre-push
profile and exact-source packaged actor tests before another develop/main
delivery. Preserve the failed main evidence and let its owned scheduler cleanup
finish before cancellation. Do not rerun unchanged source, repeat the unaffected
browser/scheduler journeys, or start a deployment.

**December 9 marker-observer follow-up:** `326ef908e` passed the clean local
profile (9m29s), 91 packaged tests (8m15s in parallel), both develop workflows
and main Build. Explicit main image run `48177438539` passed all four image
build/scan jobs, candidate-manifest creation, smoke and scheduler cleanup. Its
deployment-contract lane then exposed a separate existing test race: the
HTTP-body admission test saw the `.waiting` file immediately after asynchronous
creation but before its marker bytes were written, and asserted `''` against
the expected marker. The real editor retirement probe already waits for the
complete matching contents. This is an observer-test defect, not lost workflow
input or an application deployment failure.

Keep the runtime probe unchanged. Make both test observers wait for the complete
marker while the original workflow stays active, preserving the five-second
deadline and failure diagnostics. A controlled write pauses after exclusive
file creation and before its payload; the old observer fails deterministically
and the repaired observer must pass. Add that cheap fixture control to the
local source gate, then run the complete affected file and final-commit local
profile before develop/main delivery. The test-only correction does not require
rebuilding an unchanged local actor or repeating the scheduler/browser journeys.
Preserve the failed main artifact; never select its successful image jobs as an
approved release. With green develop and main Build, run the ordinary main
image qualification once at the new source, with the same predecessor and no
cloud/deployment flags. No new deployment is authorized.

**December 9 actor security follow-up:** source `940142eb9` passed both develop
workflows, main Build, all application image builds/scans, smoke, scheduler
cleanup and all component-integration tests in main run `48185717237`. That run
is still ineligible: actor publication correctly stopped on three High findings
in cached `sqlite-libs` 3.53.4-r0 (CVE-2026-119373, CVE-2026-119374 and
CVE-2026-119379). The actor's actual Alpine 3.24 repository offers 3.54.1-r0.
The prior local actor checks built and ran the image but omitted this fresh OS
scan; that is a separate validation gap, not a reason to suppress findings.

Require `sqlite-libs>=3.54.1-r0` in the actor's APK layer and source policy.
Keep application images and unrelated packages unchanged. Make the existing
local actor CLI perform the same archive scanner with a fresh database after
the build, retain sanitized findings and source/image binding, and remove only
its own temporary archive/cache. The CI publication path already scans and must
not gain a duplicate scan. Reproduce the old image's findings locally, require
the final committed actor to pass packaged tests and the fresh scan, and run the
normal pre-push profile before another develop/main delivery. No vulnerability
exception, staging reset or deployment is authorized by this repair.

The first local pre-push attempt at `2c3dee46f` stopped in native provider
admission before reaching its intended lost-ack fault. Admission took 38 seconds
and exceeded the existing 30-second limit. Focused Windows and packaged Linux
controls passed (7.6 and 2.5 seconds). Keep that failed receipt; rerun the full
unchanged gate without the competing actor build, and diagnose instead of
repeating if the same boundary fails again. Do not widen the limit.

The Windows-mounted archive scanner also timed out. Moving only scratch storage
did not resolve archive reads, and a bounded copy into Linux storage did not
complete. Those approaches are retired. The official checksum-verified native
Windows Trivy 0.76.1 scanned the same archive and reproduced the exact three High
SQLite findings in 7.5 seconds. Use that backend only for Windows local archives,
sharing the policy arguments, report validation and ten-minute scan deadline.
Keep Linux CI's container unchanged and record native provenance explicitly.
Before delivery, require the final actor's fresh native scan, packaged tests,
browser-start smoke and complete immutable pre-push profile to pass. The existing
`2c3dee46f` image passed all 91 packaged tests and the Chromium smoke, but its
superseded local scan and failed pre-push run are not successful gate receipts.

**December 9 main-only post-job follow-up:** main run `48197214986` at
`befd6f827` passed all application builds/scans, smoke, actor publication and
individual integration jobs. Its aggregate uploaded the integration receipt,
then a main-only timing checkout removed `.github/actions/setup-yarn`. The
runner could not load that local action for its post-job cache hook, so
`verify-repository / verify` failed. Canonical validation and promotion were
correctly skipped and the terminal release guard failed. This is one CI
orchestration defect; the failed run remains ineligible for release.

The receipt-validation refactor added the local setup action to a job which
already had the timing-only sparse checkout. The old timing regression asserted
that layout without exercising the post-job source lifetime. A real-Git control
now reproduces the difference: develop's timing-disabled mode passes, main's
timing-enabled mode loses the local action file. The full adjacent workflow audit
found only this job with a checkout after a local action; standalone timing jobs
have no local setup action and are unaffected.

Remove the redundant second checkout and reuse the original full receipt
checkout for timing. Preserve optional timing and its one-minute limit. Reject
later checkouts after local actions throughout the shared verification jobs and
run the real-Git regression in both caller modes. Require the full policy/source
checks and final-commit pre-push profile with browser shard `7/7` before pushing.
No application, image dependency, Kubernetes or recovery behavior changes are
needed. Earlier packaged-image receipts retain their original source identity.
After required develop gates pass, deliver the exact source to main. Run main
Build and Build Images concurrently, matching an ordinary automatic image push;
both must finish successfully before the release is accepted. This workflow-only
repair does not match the image workflow's automatic push filter, so use the
existing ordinary dispatch once if no run exists. Bind the dispatch to the same
main commit and observed main Build, reject a failed/cancelled Build, preserve the
original predecessor digest and set every cloud/deployment flag false. Do not
make an unrelated application change or ignore the failed post-job step to advance.

The first local `857c1b430` profile passed both real-Git lifetime controls on
Linux, then correctly rejected the changed shared workflow's old browser-adapter
fingerprint. A parsed comparison against delivered `befd6f827` confirmed every
work lane, including browser setup/tests, is unchanged; only `verify` differs.
Refresh the reviewed whole-file fingerprint to
`e811fe279714e540d60cbbd5d642c15dd6bb25fe23c534a972f05d6422826c32`,
keep all other admission pins and bounds, then validate the final commit with the
same complete profile. No CI retry is authorized by a failed local profile.

Sources: [Google on smaller integration tests](https://testing.googleblog.com/2015/04/just-say-no-to-more-end-to-end-tests.html),
[Kubernetes API-only test limitations](https://book.kubebuilder.io/reference/envtest),
[preemption and PDB semantics](https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/),
[Pod termination](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/),
[NetworkPolicy enforcement](https://kubernetes.io/docs/concepts/services-networking/network-policies/).

#### Historical preemption-refactor execution checklist

The checklist below records the earlier preemption refactor. Its mandatory
full Kubernetes Job gate and compact-proof restrictions are superseded by the
December 9 evidence contract and delivery order above. Recovery, ownership,
non-replay, actual staging acceptance and protected production admission remain
required; the removed full Kind campaigns are optional diagnostics.

Prepare small local implementation slices: (a) minimal record/capability contract,
loss classification, the failing control and retirement-proof tests; (b) only
the required durable checkpoints and shared bounded recovery path, including
terminal/global-fence handoff; (c) final packaged-Job gate, operator/admission
and artifact integration, plus any reviewed placement option. Keep unfinished
early-takeover behavior unavailable to historical operations. These are reviewable local commits, not three separate
develop/main qualification campaigns. Deliver one coherent final contract only
after all applicable local gates pass.

1. Review the final diff, relevant checkout-local recurrence notes, docs and
   backward compatibility. Commit the final implementation locally, then validate
   that immutable commit with the required pre-push profile:

   ```powershell
   node scripts/ci/rehearse-source-contracts.mjs --pre-push --base <full-reviewed-base-sha> --sha <full-final-source-sha>
   ```

   Run the new focused real-Job/packaging gate against that same commit. Add the
   applicable explicit `--browser-shard 1/7` through `7/7` if the diff changes
   browser/runtime behavior. Existing unrelated UI journeys need no new campaign.

2. Do not push or start a focused hosted test until all applicable local gates
   and exact owned-resource cleanup pass. A source-only pass is insufficient.
   Independent local checks can run in parallel where their CPU/memory and
   temporary resources permit; same-operation writes/takeovers remain serialized.
3. Deliver through develop and wait for its required checks. Then merge to main
   and select the supported normal or tooling-only route from P5. Validate the
   exact resulting source/run/attempt and required artifacts. No failed/skipped
   proof can satisfy the new actor-recovery gate.
   The main promotion and standalone canonical-validation dependencies in P4
   must pass before artifacts become eligible; successful image construction
   or a compact component proof is insufficient.
   Inspect automatically scheduled runs first. Do not dispatch both full main
   images and standalone tooling solely to obtain the same proof twice, or
   interrupt a running attempt's required cleanup to switch routes.
4. Before changing the cloud installation/driver, require P0's actual original
   operation closure. Review the staging-only placement/reader/driver changes as
   one concrete installation update. Never overwrite an active operation's bundle
   or use new schema rules retroactively. Apply only within its authorized scope.
   If that old operation cannot meet ordinary cleanup prerequisites, complete
   its reviewed historical maintenance route separately; do not make deploying
   this new driver a prerequisite for proving the old operation safe.
   Rebind the installed reader to the actual latest failed operation and its
   new closure evidence, not the older successful-operation snapshot in v12.
   Its real platform/tool bootstrap, identity, capacity adoption and bounded
   preflight must pass; do not manufacture readiness flags.
   Perform P3's actual placement/IAM/network admission review here. If adopting
   its optional profile, bind the real admitted resources/cost to the reviewed
   installation. If admission requires source/config changes, invalidate the
   affected proof and revalidate before continuing; do not patch around it live.
5. Use at most one bounded hosted diagnostic if needed to verify GKE-specific
   placement/admission and the independent janitor contract after local success.
   It is a diagnostic, not a release certificate. Do not also start a full staging
   run to debug the same unproved boundary. No diagnostic is needed if the normal
   applicable run already provides the exact required evidence.
6. Only after required gates, original recovery, installation admission and a
   valid concrete budget/start scope pass, run one full staging qualification.
   Require original full responses, recordings, browser handoff, settled writers,
   verified idle/reuse, exact publication and actor/operation/lock closure. A
   failure stops advancement and returns to its first boundary; no identical retry.
7. Publish/review the durable observer installation and schema-25 backup/restore
   bundle through their existing guarded path. Preserve validated backup/values
   bytes and rebind any changed source/configuration identities truthfully.
   Regenerate concrete review inputs; do not replace SHA/run-ID strings in old
   receipts or execute a historical private helper with stale hardcoded guards.
   Successful staging then permits the existing protected production preflight
   and same-images continuation under the applicable user authorization.
8. Verify production acceptance, original accepted work/recordings, network
   behavior and final closure. Close out temporary predecessor pins and update
   the existing handoff with actual results. No test or recovery success alone
   marks the overall rollout complete.

#### Acceptance, budgets and scope limits

- Correctness: zero replayed uncertain mutations, zero fabricated settlement,
  zero lost original recordings, and a failed qualification never becomes passed
  through recovery. An unrelated infrastructure outage may still block release.
  Passing only quarantine cases is insufficient: the acknowledged-install case
  must independently reach verified reusable idle, and the uncertain case must
  retain its explicit hold without weakening the same engine's checks.
  Reusable means the supported terminal handoff and exact original admission
  fence are closed as well as physical cleanup; eligibility for the next selected
  release still requires the existing actual-manifest/predecessor checks.
- Observability target: publish an actionable first cause and missing proof within
  60 seconds of observing actor loss, or explicitly report diagnostic unavailability
  within that budget. This is an acceptance target to measure, not a result achieved.
- Recovery target: with observable infrastructure and supported original receipts,
  reach verified idle or an evidence-complete safe hold/recovery review within a
  ten-minute bounded recovery observation. A safe hold is not full cleanup or reuse.
  GKE physical deletion may remain pending under the existing cleanup window;
  preserve exact checkpoints rather than increasing a timeout or claiming absence.
  Prove the bound with late-success/cancellation controls and inherited child
  timeouts. A ten-minute observation budget does not override the original scope,
  grant cleanup authority or guarantee that unavailable infrastructure recovers.
- The focused CI boundary pilot targets ten total incremental minutes, including
  resource creation/removal and actor image startup. Report local image-build time
  separately. If the proof cannot fit, remove duplicated setup or reconsider the
  adoption before making it mandatory; do not skip essential proof or widen the
  main/portable/source deadlines.
  Measure the two recovery cases together; use cheap controls for the other
  permutations. Confirm real image sizes/startup and janitor peak memory before
  adopting the gate. These budgets remain unproved targets until measured, not
  reasons to multiply pilots, drop required behavior or raise an outer limit.
- Record first-pass qualification, time to actionable cause, time to verified reuse
  and total validation cost in the existing handoff for the next three ordinary
  candidates. This is follow-up measurement, not three extra hosted campaigns or
  a prerequisite that delays the first otherwise qualified production release.
- No application/runtime rewrite, new GCP cluster, global priority change,
  indefinite capacity reservation, generic automatic reset, broad IAM expansion,
  new drain mechanism or publication protocol rewrite belongs in this first batch.
  Lightweight actor images and broader certificate separation stay follow-ups.

Planning references: Kubernetes documents that
[PDB protection during preemption is best effort](https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/).
GKE documents [workload separation](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/workload-separation)
and [admission changes/minimum requests for separated workloads](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/autopilot-resource-requests).
These support the distinction between a placement mitigation and verified recovery;
none is a guarantee that an actor Pod will survive indefinitely.
The [Kubernetes Job contract](https://kubernetes.io/docs/concepts/workloads/controllers/job/#handling-pod-and-container-failures)
also permits duplicate starts; its
[replacement policy](https://kubernetes.io/docs/concepts/workloads/controllers/job/#delayed-creation-of-replacement-pods)
is a mitigation, not phase authority. These references were rechecked during the
holistic reassessment; target-version admission and measured budgets remain
implementation gates.

## Scope and stop rules

Keep production chart/scheduling settings and resource requests,
scaling/storage policy, endpoint execution, concurrency and performance
requirements unchanged. This repair adds no production request-path work and
needs no new endpoint benchmark. Preserve all execution, recording, cancellation,
ownership, cleanup and five-minute request-limit safeguards.
R6.6 permits only its explicitly reviewed staging-controller placement/admitted
resource changes within the applicable budget; it does not permit unrelated
application sizing or a production infrastructure change.

No new GCP cluster, quota increase, desktop repair campaign, additional full
rehearsal or generic recovery framework is needed for this failure. Unknown
ownership/activity, missing evidence, failed cleanup or a new unexplained
symptom on the required path stops its affected gate with the first cause
reported. An unrelated audit finding does not automatically expand this batch.

## Follow-ups retained outside the immediate CI repair

These findings remain open where applicable. None authorizes ignoring a
required safety check; promote a finding into the repair if its reachable
counterexample prevents the existing release or deletion contract from holding.

| Finding                                                                      | When it becomes required                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full action/cancellation state-machine audit beyond the chosen ownership fix | Before a new or changed path relies on metadata alone to establish settlement, or when a real path bypasses existing acceptance, drain or snapshot checks. Required minimal checks for the current repair stay in phase 4. The broader review must be resolved for any affected hosted reset before mutation. |
| Automated recovery under non-default retention and archival combinations     | Before claiming support for that configuration. Current chart action retention is audit mode; unexpected missing rows remain an inspection stop. No new permissive age-based exception is needed for this release.                                                                                            |
| Long-lived inherited-evidence growth and additional owner generations        | Test another local owner when the repair introduces inherited state, and preserve existing size bounds. A general unbounded-history solution or extra cloud run is not required to prove this release's lifecycle.                                                                                            |
| Broader CI speed/flakiness improvements or shared harness refactoring        | After the immediate path is restored, unless measured feedback time or an existing setup failure directly blocks the focused repair. Use existing logs and jobs rather than creating a measurement-only campaign first.                                                                                       |
