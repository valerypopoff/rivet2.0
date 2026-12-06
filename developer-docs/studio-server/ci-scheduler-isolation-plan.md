# Completing reliable release qualification

Originally reassessed against `81554d711` on December 6, 2026. Updated on
December 7 after main qualifications `47690757152` and `47709275630` and focused
diagnostics `47695090328` and `47698256145` failed, and recovery diagnostic
`47701810436` passed, then rechecked against the setup,
input-admission, failure-reporting, data-provenance and production-continuation
code. This remains the governing six-phase plan. The
scheduler work is complete; release qualification and production deployment
are not. This document does not authorize a new run, reset or deployment.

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
| Close the current CI blocker            | Complete the existing ownership contract for objects retired or never attached before the first history capture. Reproduce through real PostgreSQL/MinIO producers, align all reference readers, and require the focused recovery case to exercise that state before another main qualification. Preserve the already verified retained-row handoff.              |
| Preserve the completed packaging repair | Keep the verified Alpine command-settlement fix and relevant checks after final image transformations. Validate changed reader code at its real serialized boundary; do not add a second full actor-build campaign.                                                                                                                                               |
| Preserve completed safeguards           | Keep the scheduler, guarded idle setup, source/input admission, deadlines, primary-error evidence and independent cleanup. Their regressions remain gates; they do not need another implementation pass.                                                                                                                                                          |
| Do not widen this batch by default      | A complete action-state auditor, generalized lineage protocol, automated reconciliation of every retention mode, new fixture framework and additional full qualification campaign are not prerequisites. Retain these review findings below and promote only a concrete requirement of the chosen repair or a reachable violation of an existing safety contract. |

The next implementation checkpoint must answer one design question before
expanding code: **what is the least additional durable evidence needed for
the actual retained lifecycle to remain provably owned when references
disappear or an upload was never attached?** Existing acknowledged creation/cleanup receipts and snapshots
must be considered before adding a new per-row evidence format. Do not
weaken ownership, change retention or erase history to make a test pass.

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

| Phase                                         | Current status                        | Evidence or remaining gate                                                                                                                                                                               |
| --------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Bounded scheduler repair and regressions   | Complete                              | Owner/UID restrictions, command deadlines and 22 regressions.                                                                                                                                            |
| 2. Shared-fixture consumer review             | Complete                              | Existing consumers reviewed; no production placement change required.                                                                                                                                    |
| 3. Focused scheduler proof                    | Complete                              | `47687890621/1`; independent artifact, full negative windows and both cleanup layers verified.                                                                                                           |
| 4. Develop/main delivery and authoritative CI | Local repair; final gates in progress | Develop `d16f98659` passed; main `f7c473755` failed `47709275630/1`. The ownership repair and shared validation-result refactor are implemented locally; final local validation precedes any new CI run. |
| 5. Hosted staging disposition/recovery        | Pending                               | Last inspected as quarantined; refresh that observation at the recovery gate. No reset has been performed or newly approved.                                                                             |
| 6. Hosted qualification and production        | Pending                               | Require phase 4, reusable staging, the approved qualification window and protected production preflight.                                                                                                 |

Develop `d16f98659` passed its complete required workflows. Main merge
`f7c473755a291ff1ef871f80f8c658c4e23b5d3d` then failed authoritative
qualification as recorded below. The focused proof from `da6b008aa` remains
evidence for its narrower retained-row recovery case; it does not cover this
new state. No hosted recovery, staging qualification or deployment followed.
Implementation and local validation were subsequently authorized, followed by
the bounded ownership refactor below. No new CI run may start before the final
local gates pass; hosted staging and production remain separate gates.

### Main follow-up: deletion-outbox ownership before history capture

**Current gate: phase 4, gate 3 is reopened. Implementation is local; final
validation is in progress.** The steps extend the existing repair rather than introduce a new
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

Follow this order within the existing six phases:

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

**Status: incomplete; gate 3 reopened after main `47709275630/1`.** The scheduler
and original retained-row repair passed develop, but the complete main release
path has not passed. Keep earlier failures and their verified receipts distinct;
the [failure analysis](ci-retained-recovery-boundary-plan.md) owns that history.
Follow these four gates in order. Gates 1–2 and the original gate-3 repair are
implemented. The [main follow-up](#main-follow-up-deletion-outbox-ownership-before-history-capture)
defines the remaining gate-3 work. Do not advance by repeating an unchanged run.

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
   The recovery-only reader previously admitted candidate artifact `16005156693`
   from `47690757152/1`, application source
   `2b28b2165f5502ac13954be0e4f072a5bdc3be35`. The latest diagnostic exercised
   this input. Preserve its authenticated archive/digest, complete successful
   source/image/scan/smoke job inventory, immutable images, chart compatibility
   and `releaseEligible=false`. Normal full/browser/release readers still
   require a successful build.

   That is historical input evidence, not a selection for the reopened repair.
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

3. **Reopened: complete deletion-outbox ownership; preserve the verified row-history repair.**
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

   After those gates and compatible input admission, run the one enhanced
   focused case defined above. Require its pre-capture witness, proven history
   handoff, verified idle, interrupted recovery, original-work settlement and
   exact cleanup. A failure returns to that first boundary; a pass advances to
   gate 4. The authoritative main run remains the full mixed-version and
   published-actor acceptance test. No extra full pilot or unexplained retry
   substitutes for either result.

4. **Deliver the reviewed final source and obtain one authoritative main result.**
   Record separately the confirmed setup repair, any demonstrated main-root
   repair and any remaining uncertainty. Review the whole diff and relevant
   recurrence notes. After local and focused gates pass, deliver to develop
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

Failed builds `47679388851`, `47690757152` and `47709275630` are not release selections.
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
