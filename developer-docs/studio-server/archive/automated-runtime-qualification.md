# Automated release qualification

The current CI/staging split is defined in
[CI integration and staging acceptance](ci-evidence-contracts.md). New
`component-integration-v4` evidence qualifies the build for staging; only the
guarded staged image transition, browser/schema observations, clean idle and
protected preflight can authorize production. Historical full-Kind receipts
below retain their original meaning and are not emitted by the new path.

Release-sensitive changes use the [clean local pre-push profile](clean-local-source-checks.md)
before delivery. It includes real retained-data and Linux process transitions;
source/native checks alone do not cover those boundaries. UI-affecting changes
also require an explicitly selected browser shard.
The local gate checks both sides of a rename, every selected browser file's
actual passing results, and bounded regular-file evidence. Partial command
logs survive cancellation; a diagnostic failure cannot replace an already
observed process failure.

Retained hosted upgrade/autoscaling phases reserve at most 300 periodic workflow
executions each (600 across the two non-overlapping phases). Their first 100
requests retain the short cadence needed for a fast minimum-sample check; later
requests are distributed through the operation's approved deadline. Continuous
web observations and the separate in-flight response/recording probes remain
unchanged. Stopping admission wakes a scheduled pause and waits for the original
accepted request; it does not abort or replay that request. Legacy non-retained
and sizing probes keep their existing behavior. The fixed inventory and history
byte limits remain safety checks, not values raised to fit a test.

For current priorities and evidence, follow the
[six-phase release plan](ci-scheduler-isolation-plan.md#holistic-direction-reach-a-trustworthy-ci-result-without-widening-the-repair).
Its current [R6.6 controller/recovery refactor](ci-scheduler-isolation-plan.md#r66-controller-availability-and-independent-recovery-refactor)
implements the actual Kubernetes-Job failure proof, independent actor-loss settlement
and bounded recovery disposition. Implementation is in progress and unqualified; the
existing ownership, non-replay, writer-settlement and production gates remain
required. Planning does not authorize a staging retry or maintenance mutation.

The supported new installation/operation contract is `actor-loss-recovery-v1`.
It is limited to retained focused qualification and keeps the original cleanup
cutoff plus a durable maximum ten-minute recovery window. It does not retrofit
historical records. Independent recovery must prove the original actor and all
Job children stopped on their original Ready nodes, claim one container-bound
cleanup owner, and use the existing accepted-work/storage settlement functions.
Missing original data, a live install hook, uncertain accepted fixture work,
changed ownership or an expired bound preserves data and leaves an explicit hold.
Recovery never marks the failed qualification passed or replays the original phase.

Installation settlement checks both Job conditions and actual child-container
termination; a terminal Job or zero active count alone is insufficient. Fresh
MinIO origin inspection uses only the vendor image's shell built-ins, rejects
hidden or ordinary data and symlinks, and permits only its real metadata directory.
The native image control runs before the expensive Job fixture.

Physical cleanup, terminal worker/receipt handoff and global admission are
separate results. All new admission/history readers require the shared terminal
validator. The janitor may return the acknowledged predecessor to idle using its
native Helm/kubectl cleanup context; it has no install/upgrade/workflow-run entry.
The coordinator finalizes only the original generation-bound cloud lock after
clean idle. A lost conditional-delete reply is reconciled by observation; a live
original generation after uncertainty is held, and a successor is never deleted.
An absent coordinator can therefore leave verified idle with admission held.
That is a reported block, not eligibility for a new release.

The maintained quarantine inspector's `--recovery-observation` run mode can read
an operation before prepare/terminal. It uses generation/hash-bound history and
GET-only cluster access; it does not grant maintenance authority. Existing packet
`observe` adds that report when its installed read-only site supplies
`staging-recovery-inputs` (settings, archived operation/latest state, bounded GET
and lock-metadata readers); a missing adapter remains explicitly unconfirmed.
Its adjacent audit also requires the actual nonempty packaged-janitor path,
previous-owner/child-process exit proof and durable terminal/admission handoff;
an idle package import or `cleanupVerified` flag alone cannot qualify the
proposed independent recovery contract.
The planned Job proof must join the existing compact lifecycle before canonical
tooling validation and main promotion. Its source/image/code and physical cleanup
bindings are required; an unexpected replacement Pod must remain unable to receive
phase work. Live placement checks follow the local/CI gates. These are planned
requirements, not claims that the current workflows already enforce them.
Dated diagnostic results below are historical; the contracts remain required,
but those results do not establish that the current full release path passed.

The [December staging incident review and reliability plan](release-reliability-plan-2026-12-06.md) explains which failures belong in source CI, which need a real Kubernetes controller, and which still require guarded GKE qualification.

The [failed retained-staging maintenance procedure](retained-staging-maintenance.md) owns the new bounded provenance capture, read-only plan, separately approved reset and independent closure check. Missing provenance never authorizes deletion.

The manual retained-budget pilot also accepts `application_build_run_id` for a
45-minute connected Linux pilot. It builds an exact-source local actor, uses the
same lifecycle runner and exact-ID cleanup, and publishes only a protocol-zero
pilot report. It has no cloud or package-write permissions and cannot produce a
release validation receipt. The ordinary main and standalone publication paths
still require the exact published actor and their separate validation artifact.

Set `focused_case` to `idle` or `recovery` in that existing manual workflow to
exercise either tail of the lifecycle independently. Supply the immutable
successful main build and exact tooling SHA for `idle`. Recovery diagnostics
also admit a candidate from a completed failed main build only after checking
the full successful source/image/scan/smoke job inventory and the authenticated
candidate artifact. That recovery-only source identity is frozen with
`releaseEligible=false`; full/browser prerequisites and release publication
still require a successful build. These source diagnostics use the
existing provider and maintenance engine, pinned native tools and owned Kind
resources, with no actor build, browser journey or application upgrade. They
emit protocol-zero diagnostic reports only. The host-only loopback admission
still verifies TLS CA, cluster UID and all four node UIDs; normal actor admission
keeps its internal-address requirement. A missing settlement receipt prevents
automatic cluster cleanup. Both checks retain the existing shared job clock,
cleanup reserve and ownership/non-replay guards.

The recovery prime establishes the real backend PDB/Helm guard, uses and
settles its fixture, then verifies idle before starting the recovery owner.
Failures preserve that milestone and the original input binding, primary
error and independent cleanup outcome. Pending acquisition is reconciled
under its own registry, and command output/readiness limits reach the native
client without consuming cleanup reserves. These local regression checks do
not replace the real focused run or the published-actor main qualification.

Before ordinary retained fixture unpublication, the shared removal helper
preserves stable history identities in the existing operation registry.
The next owner receives them only through the UID/nonce-checked predecessor
handoff. This permits recordings and action rows to outlive deleted project
bindings without treating every old-project row as owned. Unknown identities
and outbox keys remain rejected; snapshot equality for reset remains strict.
The ownership validator produces the retained row/object projection in the
same pass that validates the inventory; the history binder does not rescan
raw tables with a second ownership rule. Retired or never-attached artifacts
require an acknowledged current project/path and canonical artifact scope,
or an exact previously proved key. Their keys are carried forward even when
the maintenance worker has deleted the blob and retained the completed outbox
row. Nested recording-evidence and endpoint-release references are included.
An initial snapshot does not grant itself baseline object authority: that
requires the journaled baseline hash and matching operation/namespace.
Safe failure evidence identifies the deletion reason/state and key fingerprint
without exposing payloads or storage paths. The enhanced focused recovery
prime verifies an actual rejected-save object before the first history capture.
Non-artifact tables cannot contribute object references to that projection.
The focused witness also verifies the saved project identity and unchanged
draft after rejection; an error status alone is insufficient evidence.
It edits only metadata in the known v4 YAML fixture and requires no compiled
workspace export at source-test import time. The source gate must remain
usable before any workspace build; its focused entry has a cold-import regression.
History is trusted only with its matching acknowledged seal, which is copied
unchanged during normal and reconciled acquisition. Unsealed history and
orphaned seals cannot authorize cleanup. Trusting inherited history does not
skip the successor's own capture: new sealed histories include
`capturedByOperationId`, and only that operation may reuse its completed
capture. A successor captures its additions before unpublication; retrying
after a committed lost reply observes the same seal without another write.
Legacy sealed history remains readable and is refreshed before a new cleanup.
Backend metadata cannot overwrite
the operation/namespace identity checked locally by the collector.

The compact mixed-version lifecycle records the fresh seed installation's
origin and requires an acknowledged predecessor inventory before replacing
the frontend or starting browser/held traffic. A capture failure retains its
original diagnostic and stops that proof. Normal provider diagnostic capture
keeps its optional behavior. Shared fixture cleanup reads only the fixed,
bounded baseline file whose hash, operation and namespace match the journal;
an orphaned file grants no authority. Old and current frontend catalogs admit
only their exact compressed size/ETag pairs before the validated keys are
sealed for reuse. Unknown neighbouring keys and altered known assets fail.
Stored-object failures expose the key hash, safe family and reference/catalog
match flags, without disclosing the object path or contents.

Ordinary fixture-history capture uses that acknowledged baseline for object
ownership, while accepting current global configuration metadata. It neither
retains nor deletes global configuration rows. The public provenance and reset
checks still compare configuration with the original baseline; changed or
removed configuration cannot pass reset verification. All five known global
tables remain unable to supply object references. Configuration failures expose
only an allowlisted table, row fingerprint and bounded baseline/current counts.

The real PostgreSQL/MinIO regression is
`yarn workspace @valerypopoff/rivet-studio-server-api run test:retained-provenance-managed`.
Recovery also exercises the application's actual evidence-metadata expiry.
A missing evidence row is acceptable only when its unique run/workflow identity
has an unchanged recording in both sealed inventories, neither inventory has
pending persistence, the evidence has no independent artifacts, and all recording
objects pass the original comparison. Present-but-changed or recording-less
evidence remains protected. A missing or null evidence table is an incomplete
observation, not an empty ledger. This does not authorize deletion of recordings or
rewrite historical snapshots. The preservation result reports the number of
accepted metadata absences; ordinary recording retention keeps its separate
receipt requirements.

It is registered in the existing managed lane and exercises original data,
normal unpublish/delete, five owners and an unowned-row rejection. It also
publishes two frontend builds with the production publisher, verifies their
serialized catalogs, preserves the original bytes through cleanup and reads
an old file using the new frontend's asset reader. The publisher and inspector
use the same pinned Linux runtime; host gzip output is not substituted. Its
disposable services and reader are isolated from local development services.
The same regression rewrites a setting through the production PostgreSQL
backend without changing its value, requires strict provenance to reject its
changed revision, and then verifies ordinary fixture cleanup preserves both the
setting and predecessor assets. This separates configuration stability from
the ownership evidence needed to remove the test fixtures.

The compact lifecycle samples the workflow every two seconds, with an immediate
first request and continued observation until the caller stops it. Its unchanged
25-minute outer deadline permits at most 751 such requests. This is an availability
and continuity witness; the separate capacity tests retain their own load rules.
Other HA callers keep their existing cadence and minimum-sample contracts. The
managed provenance regression persists that full 751-run allowance, adds the
failed recovery attempt's own recording, then checks history, deletion and
five-owner reuse within the existing two-MiB inventory
and 800,000-byte history limits. Inventory serialization failures now report the
actual byte count and fixed limit without row contents.

On December 7, recovery diagnostic
[`47701810436/1`](https://github.com/valerypopoff/rivet2.0/actions/runs/47701810436)
passed for tooling `da6b008aa` and the frozen failed-main application candidate
`47690757152/1`. Its artifact independently proves prime-to-idle, one namespace
DELETE through interrupted recovery, accepted-work settlement and removal of
the four original Kind containers. This closes the focused ownership repair;
the Ubuntu-hosted protocol-zero diagnostic neither qualifies that failed build
nor replaces the final published-actor main lifecycle or hosted staging gates.

On December 6, independent idle run `47662847416` and recovery run
`47662849654` passed for tooling `2fa5d01e8`, using frozen application build
`47545042375/1`. Their diagnostic steps took 150.7 and 200.5 seconds;
setup/source CI is additional. Settlement and exact-ID cluster removal passed
for both. Recovery verified one namespace DELETE despite losing its response.
These protocol-zero results close the independent Kind checks, not the full
connected lifecycle or protected GKE gates. The owning
[reliability plan](ci-release-reliability-plan.md) records the artifact identities
and remaining post-upgrade browser investigation.

`retained-browser-run.spec.ts` is the short Server-mode browser check for
pause/replay/resume, save and another run after owner retirement. It uses the
actual Node debugger/session/processor implementation. The HA probe separately
reports save, new-run click and completion, with fixed control-state diagnostics
captured before teardown. It never exports DOM text or retries an uncertain
click. The post-upgrade click was an open acceptance blocker at that earlier
checkpoint. The later reconnect repair and its connected evidence are
recorded in the current plan; this local check alone is not full qualification.

Retained capacity preparation accepts a fresh healthy idle-policy observation
with surplus workers. It does not first wait for all surplus capacity to retire.
The preparation owner claims the existing shared release journal, changes only
the autoscaler policy and any required upward replica count, and waits within
the reservation's original deadline for the controller's Recreate rollout.
Only then does it return the journal to autoscaling and require a fresh sample.
This prevents an old-policy controller from racing the new policy. A pending
retirement, replaced owner, expired reservation or unconfirmed write blocks the
transition. Resume observes the original effects instead of repeating writes.
Final idle verification and failed-run quarantine are unchanged.

Read-only compatibility check on December 6, 2026: both current GKE staging and
production reported `v1.36.4-gke.2377003`; the selected native client was
`v1.36.6`. This verifies the version skew, not the full hosted lifecycle.

The [holistic CI and release reliability plan](ci-release-reliability-plan.md) records implementation status separately from the remaining connected lifecycle, tooling qualification and supported recovery work. The active browser probe follows the accepted logical executor session across reconnects, waits for its replay and requires one Resume frame, its acknowledgement and run completion. Incidental sockets do not satisfy or block that run's readiness. Click-time evidence is retained separately from the bounded diagnostic tail, using per-probe session aliases instead of capabilities. A completed run cannot authorize disruption, and malformed binding failures follow the probe's normal error/cleanup path. Local unit and headless browser checks passed; the historical hosted failure is not yet conclusively diagnosed.

The disposable HA job pins Kind 0.33.0 and the published Kubernetes 1.36.4 node-image digest. Its real budget regression checks server/client/Helm versions before touching its test namespace and runs before the long HA scenario, after early admission. Creation requires a Linux Docker engine with cgroup v2 and refuses an unsupported host before creating resources. The common HA shell carries the original job's wall and elapsed cutoffs across steps, retaining fifteen minutes inside the existing 75/95-minute job ceilings for browser closure, exact-ID Kind cleanup and diagnostic upload. The toolchain and shared-budget helpers are mandatory application-build checks; changing them cannot reuse an older application's verification as a tooling-only repair. The new pinned real-API check still needs a successful Linux run: the Windows host's local bootstrap failed before Rivet ran. Do not count that failure, the source tests or the preserved compact draft as a real lifecycle acceptance pass. The existing release and recovery operating rules below remain in force.

The hosted provider writes a per-phase result table to the Actions job summary and log. It separates expiry protection, preparation, upgrade, optional autoscaling, settlement, cleanup and cleanup verification. A passed cleanup can correctly report **quarantined** after failed traffic. Only a successful retained qualification may report a healthy, clean idle installation for promotion. The table is diagnostic. Actor exit, evidence publication, release selection and protected production preflight keep their existing checks. If the runner disappears, inspect the original cloud journal. An intent alone never proves completion or authorizes replay.

For a rejected run, start with the test phase and the separately reported cleanup outcome. The summary identifies the run's private evidence prefix. The [single recovery procedure](retained-staging-quarantine-recovery.md) covers inspecting, rechecking before separately authorized maintenance, and observing control-plane closure. Do not rerun a failed traffic or mutation phase to obtain a report.

For an admitted retained run, the summary also identifies failures during actor preparation, actor close, result or evidence publication, and lock release. A passing qualification followed by one of these failures still blocks promotion. Check whether the summary confirms the private report was archived before relying on it.

When the hosted worker identifies the first failed check, Actions shows its phase, the time it was detected and the check name. For recording verification it also shows the reason and the expected and visible row counts when known. If the failing check is unknown, Actions labels the last reported step as context. That step may already have succeeded. Shutdown and cleanup preserve the first observation. If the progress read misses it, the existing failure snapshot may recover it from the verified original actor, registry and single phase worker. If that evidence is unavailable, the cause remains unknown. Messages, request bodies, identifiers and credentials stay out of the public summary. These diagnostics cannot qualify or recover a release.

### Recording visibility after a protected response

In [staging run 47555593948](https://github.com/valerypopoff/rivet2.0/actions/runs/47555593948), the final listing's byte count matched 13 rows. The settled fixture contained 15 successful recordings with distinct correlation IDs. The provider had queried once immediately after receiving the protected responses. Published workflows return before their queued recording writes finish.

Verify the full HTTP response and its original deadline first. For the dedicated continuity fixture only, observe the scoped recording list for up to 30 seconds, polling at one-second intervals and using the time remaining in the approved phase. The shared staging polling helper checks the deadline before each read and after it returns. Cancellation interrupts a pending read or the pause between reads. Only missing rows or a still-incomplete count warrant another GET. A complete, unpaginated page must account for every original correlation exactly once, with a unique recording ID and a successful status. Unexpected or duplicate records, bad outcomes, malformed pages, failed reads, cancellation and expiry fail qualification. No workflow or mutation is replayed. The separate pre-removal proof still requires the retiring owner's recording to be durable before removing that owner.

For autoscaling, group background acknowledgements by fixture project. Each original correlation must have its own successful recording. Record the matches only after every project is accounted for, within the remaining staging window. The release validator independently checks uniqueness and verifies that the long-running request was accepted by the worker being retired. The separate pre-removal check still requires the recording on its first read.

Provider readiness, cold-proxy readiness, HA retirement observations and regional Gateway health must arrive before their respective deadlines. A healthy result arriving at the deadline cannot qualify the phase. Cancelling a wait preserves the operator's original cancellation reason.

When testing an expiry late in this sequence, advance the fixture clock during the target check. Shortening the shared timeout can expire an earlier readiness check and leave the intended failure path untested.

On autoscaling exit, the workflow and web-app probes stop sending traffic before waiting for continuity cleanup. All three settle. If both qualification and cleanup fail, the private error retains both causes and the original failure classification stays available to the phase summary.

The [staging project migration](staging-project-migration-plan.md) moved
the reusable foundation into `wartime-storyteller` while keeping a dedicated
cluster. It identifies the current same-project guard, workload-identity risks,
shared release authentication, data preservation and cutover gates. Independent
cleanup was verified after intentional-failure drill `46864847880`, and subsequent
ordinary hosted qualification `46886868734` passed on December 2, 2026.
The old foundation is retired; production remained unchanged.
Shared-project operation requires a live, hash-bound production
exclusion and enforcing native admission/RBAC controls for shared-project
staging; the destructive temporary-environment project ban remains in force.
`qualification_only=true` together with `deploy_production=false` runs normal
staging checks without publishing or deploying. The deployment flag alone still
permits publication to the shared production manifest pointer. The new mode
rejects production reuse, recovery, preflight and sizing inputs before cloud access.

Shared-project preparation verifies production and staging identities before
any evidence lock or janitor mutation. Its generated namespace-scoped roles
retain secret/exec access only in staging, and namespace-access CREATE intents
are journaled so a lost response can be inspected without replay. The generated
native policies are checked against their live specs before work begins. The
migration plan records the live activation evidence and the earlier failed attempts.

The selected staging foundation is `wartime-storyteller/europe-central2`, cluster
`rivet-staging`, on the dedicated `rivet-staging-vpc`. Its Gateway hostname is
`rivet-staging.34.158.230.75.sslip.io`. The coordinator still uses its existing
`unstructured-448515` identity and shared federation; that identity's home project
does not identify the workload target. Keep the production observation section
unchanged when updating the protected staging configuration.

The migration's newer retained candidate was archived and explicitly retired
after qualification, preserving the deliberately unchanged production predecessor.
The next approved run uses normal fresh bootstrap. Both staging operation locks
are released, all new operation records are closed, and the normal disabled
unattended-admission flag and cost/time limits are restored. The old project,
evidence buckets and shared release identity remain; its former cluster and
dedicated network do not.

The actor and janitor also need `get` on the single `default/kubernetes`
Service to verify its UID and in-cluster address. Shared-project packaging
provides a namespaced `Role` and `RoleBinding` for that exact object; it does
not grant Service listing, other object reads or any writes in `default`.
The isolation canary exercises this read as both service accounts and verifies
that listing Services, modifying the API Service and reading Secrets remain
denied. This prevents an apparently healthy bootstrap from failing at the
first real operation's identity check.

The janitor's namespace-bound role also allows `get` on the two named
`rivet-qualification-actor` and `rivet-qualification-janitor-namespaced` role
bindings. Cleanup verifies their recorded namespace/identity before using its
namespace access. This does not grant role-binding listing, creation or mutation,
and it does not bind those reads cluster-wide. The isolation canary checks both
required reads and the corresponding denials.

The janitor's wait helper returns the successful observation, including the
complete inventory required by settlement. It retains the one-second polling
cadence, three-minute per-wait deadline and shutdown check. The expired-namespace
regression uses this actual helper rather than a test-only wait that could hide
a dropped return value.

Expiry takeover records the original actor and node identities only after
observing actor absence with the original node still Ready. Later cleanup passes
recheck that the original actor remains absent and that those identities match;
they do not require GKE to keep the now-empty node running. Missing proof,
changed identities or a present original actor still stop takeover.

During acknowledged namespace deletion, access bindings are never recreated.
Final absence of the exact namespace also proves absence of its recorded
namespaced objects; their deleted RoleBindings cannot authorize further child
reads. Verification still separately reads cluster-scoped volumes and provider
disks/NEGs/backends. Foreign namespace inventory or a changed namespace UID
fails verification rather than granting broader access.

Fresh provider staging installs the predecessor with the chart from that exact
release, verified against its promoted manifest. The hosted coordinator packages
at most 512 KiB of regular chart files for the offline actor; no Git credentials
or production settings enter that packet. The actor verifies the complete chart
digest before rendering or installing it. An altered or unsafe packet
fails preparation; direct local drivers materialize the same verified chart from
their Git checkout. The actual upgrade still uses the candidate chart, including
its process supervision. Reusing a retained predecessor does not reinstall it;
sizing continues to install its selected candidate directly.

## Implementation versus activation

The hosted production command now establishes real recording-storage coordination
through the qualified source's shared transition lifetime. Both apply and
production-only preflight use it. Protected setup materializes a bound private
connection configuration and, when needed, a generation/checksum-pinned database
proxy. Missing configuration, old qualified tooling or failed coordination stops
execution without a raw-CLI fallback.

This is a local implementation, awaiting fresh hosted production preflight and
an independently authorized rollout. Existing frozen qualifications are not
retroactively repaired. The [implementation and activation record](../hosted-recording-transition-repair-plan.md)
separates those gates; the [operating contract](deployment-operations.md#hosted-recording-storage-coordination)
describes the protected installation data and recovery rules.

Production setup builds only Core, Node and Evaluations exports in its selected
qualified checkout before cloud preparation. The broader
`studio-server:build:dependencies` target also packages the desktop executor and
is unnecessary here. This compilation prepares the source-loaded operator; it
does not rebuild or replace qualified application images.

The [release performance changes](../ci-performance.md#release-iteration-improvements-november-3-2026)
add early source contracts, scan prerequisites, balanced Kind checks and cached
qualification tooling within the existing release contracts. Provider progress
now distinguishes templates, withdrawal, active-work drain, replacement readiness
and proxy handoffs. Terminal failure is reported before safe command shutdown and
cleanup complete; it does not release writer ownership or certify cleanup.
No image workflow, GKE attempt or production activation is implied by local tests.

The optional [bounded request-continuity extension](production-update-continuity.md)
checks real five-minute HTTP/1 and HTTP/2 bodies across rollout and handoff
boundaries. The full suite additionally covers late WebSocket admission/resume,
the independent cold-proxy roll and HPA removal. Select its reviewed
`requestContinuityProfile` in the hash-pinned private driver settings (and staging
`region`), or `RIVET_QUALIFICATION_CONTINUITY_PROFILE` for temporary staging.
Its nested runtime-control certificate is compiled only after validated upgrade,
policy/floor observations and cleanup facts. The full suite also requires separate
autoscaling facts. Version 2 additionally requires the duration
matrix, return handoff, real pre-removal admissions and native-roll timing.
Long HTTP cohorts run one at a time to keep fixture demand within the compact
runtime's admitted capacity. Qualification preflight derives its timeout from
the qualified lifecycle profile rather than using the shorter legacy default.
This extension has no provider activation receipt
yet and cannot be inferred from the existing short-request certificate.

`studio-server-qualify-release.yml` (Actions name **Release Rivet**) implements the
normal release: validate an existing successful main `Build Images` run, qualify
its immutable images in reusable staging, publish the certificate, then deploy
that exact manifest through the protected `rivet-production` environment.
`deploy_production` defaults to true; false stops after qualification/publication.
There is no rebuild between staging and production and no separate readiness job.
`execute-runtime-qualification.mjs` owns the command boundary. The workflow does
not install credentials, provision shared infrastructure or enable itself. It is
main-only and dispatch-only and fails when
`RIVET_AUTOMATED_QUALIFICATION_ENABLED` is not exactly `true`.

On shared-project staging, the coordinator reads regional CPU and disk quota before taking the setup lock or updating the janitor. The initial admission allowance covers one potential actor node and the application data claims. The separate planning upper bound includes permitted staging execution overlap and replacements. A deficit in that upper bound does not reject an otherwise admissible start or establish the quota increase actually needed. The real provider must still schedule and pass the complete qualification within its existing deadlines, or fail and settle through the existing cleanup path. Currently allocated production resources are included in the live regional usage. Hypothetical future production expansion is outside this staging admission check.

Disk admission uses the two store PVCs that the provider creates and the recovery size read from the installed production Helm release. It rounds each claim to whole GiB. With no placement review it budgets all three disks. A positive credit requires a reviewed retained namespace, matching PVC and PV UIDs, and a ready zonal disk with the reviewed ID and allocation. The provider rechecks those disks before adopting them. The hosted cluster, disk and quota reads share one 60-second deadline, with at most 15 seconds per command. An expired sample stops setup before the lock. The private `regional-headroom.json` records gross, credited and additional data GiB separately from the actor boot disk. A legacy positive aggregate credit must be reissued. The [implementation record and next-release checklist](staging-disk-admission-plan.md) cover the private reader update, closed-admission verification and warm staging comparison.

**Release Rivet** also supports a standalone hosted prerequisite read with the existing `staging_quota_only=true` input, `deploy_production=false` and empty release selectors. It reads regional quotas, verifies both live target identities and production exclusion, then runs the same retained reuse contract as preparation with the actual staging CI identity. It works with admission closed, creates no setup lock or application/actor resources, and produces no qualification certificate. The diagnostic keeps a 90-second limit including failure delivery, and reuse reads retain their 60-second observation inside it. The [regional headroom procedure](release-reliability-plan-2026-12-03.md) explains the protected placement review.

After both target identities pass, early preparation failures persist their private diagnostics under the original run's `qualification/setup/<operation>/preparation-failure.json` content-addressed evidence. Read-only diagnostics use a distinct `read-only-<run>-<attempt>` prefix. Failures before verified identities cannot upload there, and the public error states when durable evidence is unavailable. Private diagnostics never authorize reuse, setup, a certificate or a retry. The same target and retained-contract implementations serve preparation and the hosted diagnostic; do not substitute workstation access for the hosted read.

Normal qualification publication consumes the successful staging packet
`qualification-result-<current run>-<current attempt>` as an artifact. JSON job
outputs can be discarded by GitHub's secret detector even when the declarations
contain only the approved public evidence. The publisher therefore sets
`use_qualification_artifact=true`, downloads the artifact within the same run,
and binds its qualified result to the original operation receipt, run/attempt,
input hash, application images/chart, predecessor and selected tooling identity.
The existing declaration, source, configuration, cleanup and publication-pointer
checks still apply. A missing or mismatched artifact fails without falling back to
job outputs or rerunning staging. The standalone publication workflow continues
to accept explicit sanitized declaration inputs for an already completed test.

### Recovering GitHub admission-flag setup

The host-side `scripts/ci/qualification-operator.mjs` and
`qualification-admission.mjs` own the two admission flags. The private operator
adapter supplies credentials through `qualification-github-api.mjs`; credentials,
installation values and operation approvals stay outside the repository. These
helpers are independent of application images. Local changes and tests neither
reopen a closed campaign nor authorize another cloud operation.

Use [release packet preparation](qualification-packet-preparation.md) to select
and verify the immutable inputs for a new attempt. The installation adapter
supplies the protected configuration and obtains the independent approval.

For packet-backed dispatches, `approved_release_digest` binds both source
commits, both run IDs and attempts, the application input digest, the
installed predecessor and the two publications. The hosted build and staging
jobs derive this digest independently from their selected artifacts before
cloud authentication. Publication checks it again before a registry write.
A rerun with the same GitHub ID can therefore stop the release but cannot
silently replace the approved attempt. Inspect a mismatch and prepare a new
approval if the new attempt is intended. Never replay an uncertain dispatch.
The private packet digest also covers local metadata and remains on the host.
Existing direct releases can omit the new input. It grants no deployment or
recovery authority.

The installed shared-region operator selects the [bounded capacity wait before
staging qualification](staging-capacity-wait-plan.md) by default for new
releases. Committing or merging the code does not start the wait. It runs on the
operator host during `execute`, before either admission flag opens or GitHub
receives a dispatch. Ordinary push CI and direct workflow dispatches do not
enter this wait.

For the first release containing this change, select a successful **Build
Images** run from `main` that contains the change. The API image packages the
[Kubernetes client used by the autoscaler](../../../deploy/studio-server/scripts/lib/execution-autoscaler-kubernetes.mjs).
The [release compatibility check](../../../deploy/studio-server/scripts/lib/release-tooling.mjs)
therefore requires a fresh application build for this change.

On first use, complete the installation review below before running
`qualification.mjs prepare`. Preparation requires a passing installation
qualification and an independent approval that already includes `capacityWait`
in its digest. Missing either stops preparation without creating a scope.
Existing frozen approvals and their recovery paths remain unchanged.
The private adapter must supply fresh, read-only observations.
Use `approvedAt` in UTC. Optional `minimumFree` values are floors for named
initial-provisioning metrics. Set `consecutive: 3` only if this particular
approval requires three readings. An ordinary healthy start needs no sleep.

The hard start window lasts at most ten minutes from approval, including final
preflight and sending the dispatch. Polling ends 90 seconds earlier. Each
quota read has at most 15 seconds, including credentials and helper shutdown.
A backward clock adjustment cannot extend a read or an approval. A
`not-started` result stops the release. A spent wait receipt cannot authorize
another attempt. If activation or dispatch might already have occurred, use
the existing recovery procedure below. Never use the wait as evidence that
capacity is reserved or that an uncertain write failed. Direct dispatches
still run the independent hosted quota check. Cleanup retains its own deadline.
On a successful start, the existing operator intent records the actual local
polling time, the sample count including the final recheck, and the final quota
figures. Compare this time separately from GitHub queue and runner time.

For first adoption, use a clean checkout containing the reviewed operator and
a new private operation directory for the approved successor. Bind the packet
to that release's application and tooling runs, the currently deployed
predecessor, and its actual campaign and ownership evidence. Keep the previous
release's packet and receipts unchanged. Run the installation's read-only
`review-capacity` command for the successor while admission is closed. It
does not prepare the activation scope. Keep the passing implementation and
installation qualification separate from each release approval. A subsequent
approval on unchanged qualified tooling and targets can start its bounded
wait during a shortage. A changed installation or missing qualification
requires a fresh review. Every release still needs its own immutable approval,
fresh preflight and hosted gate. The installed preflight verifies the full
approved scope digest before and after its reads. A change to the scope or
the qualified installation during the wait stops activation. The review's
90-second limit includes helper shutdown. The host must confirm settlement
within the approval deadline before it reports a passing preflight.

Owned installation readers inherit the caller's cutoff and remaining allowance;
they cannot restart a five-minute clock. Admission reads are capped at 90 seconds
including process startup, final fences, failure delivery and helper shutdown,
and shorter caller/approval deadlines still apply. Separately approved recovery
cleanup and capacity samples keep their existing limits. The
[shared failure contract](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/qualification-read-failure.mjs) carries
safe phase/reason details through the diagnostic and approved packet paths. The
[inspection scheduler](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/qualification-admission-inspection.mjs)
cancels siblings after the first failure and waits for their process settlement.
Unconfirmed settlement remains blocking without discarding the original cause.
The private trace records phase starts and completions; it grants no authority.
Independent original-identity, cloud-lock and application observations overlap
within each completion fence. Every fence still obtains fresh observations and
the existing validators and final identity/input checks remain mandatory.

The operator sends at most one dispatch within its recorded 60-second run
identification window. If its journal or credentials take too long, it cannot
send late. If GitHub may have received the request, use the original receipt
to identify the exact run under the cleanup deadline. If the run cannot be
identified, preserve the receipts and report it as unresolved.

### When staging fails

The release operator closes admission and reports the failed GitHub job and
step when available, both during observation and in the returned failure
summary. Existing completion receipts keep their original format. A closed
flag or a terminal GitHub job does not prove
that a provider worker has stopped, the data is settled, or the installation
can be reused. Continue bounded observation and necessary cleanup under the
original operation. Keep its journals and the original failure intact.

Once GitHub confirms that the bound first attempt has completed, the operator
closes admission under the existing ownership checks before collecting job
details. A rerun sharing the same GitHub run ID counts as a competing attempt.
If the jobs read fails, the operator reports the read failure. Resume observation
of the original attempt to recover its job details without another dispatch.

Before approving another staging run, the release owner records four facts
in the private release handoff:

1. The failed run and attempt, the provider phase and the last observation.
   Identify what is known and what remains unexplained.
2. What has changed since that run. Name the repair and commit, or the verified
   external condition that changed. An unchanged retry is not a repair.
3. Which focused regression or read-only check substantiates that change.
   Use the hosted staging identity for permission checks. Operator access on
   a workstation does not establish the hosted identity's access.
4. The evidence that staging is eligible for reuse or fresh bootstrap.
   If quarantine or an uncertain write remains, reconcile that operation
   before opening admission for a successor.

For the next five ordinary application candidates, extend that same handoff with the application/tooling pair and run/attempt, selection and job times, first failure and actionable diagnosis, and whether cheaper CI could have caught it. Include failed and abandoned candidates. Record verified production acceptance only when it occurs. Record failure-to-reuse only when the independent control closure and reviewed physical cleanup both exist. Leave unknown times empty. Review the count of recoveries alongside their median. No extra staging dispatch is needed for measurement.

The executed Kind upgrade scenario now runs a [real Helm idle transition](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/kind-retained-budget.mjs) on its existing cluster. The two-minute step uses the native provider Helm and kubectl pins. The budget UID must survive the guarded upgrade, restoration and idle write. Promotion still requires the executed upgrade, cleanup and existing HA evidence. Recovery scenarios and a deferred early upgrade do not run this step. At the next standalone publication, manually run [Measure standalone tooling budget check](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/.github/workflows/studio-server-retained-budget-pilot.yml) on main with the same full tooling SHA. Its ten-minute GitHub-hosted job has read-only repository permission, no registry or cloud credentials, and its own disposable cluster. A failed measurement cannot invalidate a successful publication or be selected as a tooling release. Record its complete duration including cleanup before deciding on a permanent prerequisite. Changes to the required build check or its installer require a fresh application build under the existing compatibility rules.
Use a fresh, separately approved packet and keep the normal limits. If the
same unexplained symptom returns, stop dispatching and report both run IDs
and their last observations. For a candidate-readiness timeout, compare
controller generations, requested and ready replicas, and the last failed
capacity or routing check. Do not enlarge the timeout or quota to make
the run pass. A new run is eligible for consideration only when the four
facts above have changed or been established. This is an operational
release decision. Observing or cleaning up an existing run does not consume
a second dispatch.

For a failed upgrade that created staging fixtures, follow the
[quarantine inspection and reset procedure](retained-staging-quarantine-recovery.md).
It preserves the failed qualification and requires separate authorization
for a destructive reset.

### Production dispatch and admission recovery

The installed production operator applies its own 60-second dispatch window at
the network send, after writing the intent and obtaining credentials. Production
observation is also bounded by the original intent's 100-minute cutoff. A late
read cannot establish completion. An uncertain send still requires observation
of the original run. The staging wait never authorizes production.

For an uncertain flag PATCH, read back both flags and protected limits before
considering another write. An owned write observed at its intended value can
complete without another PATCH, including after a lost acknowledgement or process
interruption. Changed identity, another flag edit, source/approval drift, competing
release or expired operation stops recovery. GitHub variables have no conditional
write/CAS contract; callers must retain their exclusive operation ownership and
provide a fresh ownership guard before writes and reconciliation.

One PATCH per flag is the default. A separately authorized operation may explicitly
include `admissionRecovery: { maxAttempts: 2, deadline: "<UTC setup deadline>" }` in
its frozen scope. The deadline cannot exceed the approved latest test start.
The same earlier deadline bounds the capacity wait, preflight and opening the
flags. Dispatch and cleanup keep their own deadlines. At most three total
PATCH attempts per flag are supported. Only transient API or
transport failures are eligible. Retries use bounded readback and backoff, respect
`Retry-After`/primary rate-limit reset, and stop if the required delay exceeds
30 seconds or the remaining window. Receipts preserve attempt counts on resume;
restarting cannot reset or enlarge the allowance. A 204 that remains unconfirmed
stops instead of causing another PATCH. Permanent API rejections stop immediately.
Closure reconciles an already applied write but does not automatically retry it.

The transport preserves an allowlisted error category, GitHub request ID, response
date and retry/rate-limit metadata. Never save arbitrary API messages, response
bodies, authorization headers or cookies in diagnostics. Workflow dispatch and
deployment commands retain their no-blind-replay rules: this recovery policy
applies only to the two constant-value flag PATCHes within one approved test.

Run `node --test scripts/ci/qualification-admission.test.mjs
scripts/ci/qualification-operator.test.mjs` for local transport, recovery and
whole-operator simulations. These suites are also in the source-only rollout gate;
they use no GitHub/GCP credentials, application build, browser or cloud resources.

### Deploying an existing qualification

Use **Release Rivet** on main with `qualified_publication_run_id=<successful
publication run>` and `deploy_production=true`. Leave `build_run_id`,
`tooling_run_id` and `sizing_requests` empty. This mode skips the build-admission,
staging and publication jobs. It verifies the selected successful main run and
its published manifest/declarations, retrieves the original operation receipt,
and invokes the existing deployment command once. It does not republish the
release, run another GKE test or rebuild images.

The current workflow is only the input controller. Deployment uses a separate
clean checkout of the manifest's qualified tooling source, with its original
source fingerprint and dependencies. A workflow-only repair therefore does not
invalidate the existing application or qualification. The production job keeps
the same protected environment, exact-workflow federation and non-cancelling
release concurrency as the full path. Live predecessor/settings/namespace checks,
the private checkpoint, continuous observation and final acceptance remain.

Normally the controller downloads `qualification-result-<original run>-<attempt>`
from the operation named in the published declarations. If an explicit cleanup
recovery published the certificate without that normal artifact, an operator may
provide `recovered_operation_uri` plus `recovered_operation_sha256`. The URI must
pin an exact object generation under `qualification-receipts/` in the configured
private production evidence bucket; its bytes must match the supplied SHA256.
It contains only the original sanitized `operation-public.json`, never adapters,
credentials or workload values. The controller verifies its operation, candidate,
predecessor, tooling and staged configuration against the published certificate.
Missing or inconsistent artifacts stop the run; there is no automatic staging
fallback, alternative source, retry of deployment, or refresh of the baseline.
For a hosted readiness check, additionally set `production_preflight_only=true`.
This requires the same existing publication and `deploy_production=true`; it
cannot select a new build/staging operation. The current controller prepares the
original inputs, then runs the exact qualified CLI with `--preflight-only` using
the real production environment and CI identity. It does not invoke the qualified
deployment wrapper, acquire its local/cloud admission fence, run a backup or
application journey, or change workloads. Private readiness evidence goes under
`production-preflight/<qualification operation>/<unique check>/`, separately from
deployment recovery evidence. A successful summary reports `preflight-passed`,
never `deployed`. Preflight and rollout are separate explicit dispatches; no
workflow automatically falls through from a readiness check to deployment.
The reviewed private preflight adapter can additionally prove Cloud SQL
connectivity with a read-only settings query, plus bucket metadata, object list
and one exact-generation object metadata GET. It must settle both access probes
before reporting success/failure, retain only bounded private diagnostics, and
leave database/object contents unchanged. These cheap reads do not replace the
real rollout's recovery checkpoint or its request-completion acceptance.
After an uncertain production result, inspect the existing journal and live state
before another dispatch; a reused qualification is not permission to replay a write.

The standard workflow uses a **dedicated reusable staging cluster**. Install its
cluster, Gateway/TLS, access and independent janitor once. GitHub-hosted
Linux jobs coordinate short-lived in-cluster actors; no permanent runner VM is
required. A new operation
still creates an isolated namespace with synthetic data and deletes its complete
fixture afterward. Staging settings require `region` and a reviewed
`trustedForwardingProxies` list containing the proxy-only subnet CIDR and exact
Gateway frontend IP. The provider passes this to
`RIVET_TRUSTED_FORWARDING_PROXIES`; `trustedClients` remains the separate allowlist
of actual public test clients. Shared admission checks the live Gateway frontend
against that list before namespace creation. Missing lists, too few peers,
duplicates or universal ranges fail packaging/admission. The temporary factory derives both
hops from its owned subnet/address. Before fixture seeding or dummy OAuth, the
provider reads the authenticated current-request diagnostic and checks that the
actual resolved client belongs to its frozen public-client allowlist. Forwarding
peer addresses cannot stand in for that client. See [client provenance](../trusted-clients.md).

Retained focused staging can select a separate `staging.executionProfile` for
execution CPU/RAM requests, enforced admission and its idle minimum. The matching
`production.executionProfile` describes production's reviewed target without
rewriting the observed source digests. Qualification binds both profiles; the
production-only receipt verifier checks that same binding. Staging preparation
temporarily restores the ordinary two-worker policy and three starting workers;
verified successful cleanup restores the idle floor through the drain-aware
controller. The guarded upgrade records the backend disruption budget's UID and
resource version in its Helm values. It restores the live budget to
`maxUnavailable: 1` after the last protected Helm write. Before applying the
idle floor, cleanup checks that the same Helm-owned budget still selects the
backend, allows one disruption and has no upgrade marker. It renders that
policy with the **current** Kubernetes resource version. Dropping the version
from the next manifest would make Helm try to remove it during its three-way
patch. A missing UID, replacement budget, or unconfirmed restoration blocks the
idle write. Cleanup checks the live policy again before declaring staging idle,
including after a lost Helm acknowledgement. Uncertain writes are never replayed. A cheap staging
rollout proves handoff behavior, not production's 32-run throughput. See
[execution profile configuration and activation prerequisites](../resource-sizing.md#separate-execution-profiles-for-production-and-staging).

First-transition bridge creation dry-runs its Deployment through the actual
Kubernetes admission chain before creating any bridge resources or changing HPA.
Provider changes to requested shutdown or placement settings block that transition. This
uses the existing actor/deployer create permission and persists no dry-run
resource. Read-only installation inspection remains read-only. The GKE profile
uses 360-second LB drain, 420-second preStop and 600-second termination grace;
the previous 900-second grace was capped to 600 by Autopilot. A successful dry
run does not replace exact-image upgrade/autoscaling or cleanup evidence.

The ordinary deployment path uses real replacement readiness rather than
short-lived image-warmup/scheduler Jobs. Autopilot resource mutation and placement
of those synthetic Jobs no longer create an extra release gate. Existing
headroom, actual candidate readiness, accepted-work drain, routing health and
cleanup checks remain required. See
[replacement readiness](deployment-operations.md#replacement-readiness-without-warmup-jobs).

### Fast failure before and during staging

Provider preparation checks the actual predecessor and candidate workload
manifests with Kubernetes server-side dry-run CREATEs, after creating the empty
owned namespace and **before** installing dependencies, PVCs or public routes.
Sizing-only trials check the candidate only. The requests persist no workloads;
an actual admission rejection stops setup immediately. Requested and admitted
container resources are retained in separate private packets for each side,
including init containers. Resource mutations are observations, not a staging
policy requiring reservations to match old production or Helm quantities.
GKE's own platform restrictions still apply. This does not prove schedulability,
startup or continuity; the ordinary rollout retains those behavioral checks.

Each dry run sends one workload and parses one JSON object. Native kubectl
expands a List into separate requests and prints successive JSON documents;
parsing that entire output as one object is invalid. Identity is checked before
the next workload, and a command or identity failure stops admission immediately.

### Local provider preparation contracts

Before publishing deployment-script changes, run the existing source gate and
the native integration tests on Linux with Node 24.22.1, kubectl 1.36.6 and Helm
3.22.1. Missing tools or mismatched versions fail rather than silently skipping.
The existing early source workflow runs both commands before compilation/images:

```sh
yarn node scripts/ci/verify-rollout-source.mjs
yarn node scripts/ci/verify-rollout-source.mjs --native-provider
```

The native test assembles the real `packageReusableStaging` bundle, then invokes
its exported provider class and phase executor. It uses an isolated loopback-only
kubeconfig without credential plugins. Actual kubectl and Helm execute discovery,
dry-run admission, dependency creation, chart rendering, route creation, Helm
install/hooks/release storage, readiness reads and proxy exec. Actual application
fixture HTTP/WebSocket traffic covers UI/Bearer auth, persistence seed and OAuth.
The concrete state/cloud clients inventory and settle resources, drain accepted
work, delete with exact preconditions and verify absence. Tests cover successful
preparation, denied admission, committed creation with a lost reply and interrupted
creation; failed mutations are issued once, and cleanup retains shared resources.

The shared fixtures were extracted from the existing staging tests. Their native
adapter handles only the wire formats these clients use, including Helm Secret
protobuf and typed lists/watch completion. It supplies instant controller outcomes;
it does not execute workloads or replace real Kubernetes/GKE qualification.

| Audited boundary                                                | Local evidence                                                                                                                                                                        | Remaining provider evidence                                                               |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| CLI documents, warnings and exit status                         | Packaged provider through native Helm/kubectl; original List parser reproduces the staging SyntaxError                                                                                | Current Autopilot admission policy                                                        |
| No replay after rejection, lost acknowledgement or cancellation | Native failure cases plus HTTP coordinator/worker receipt tests                                                                                                                       | Actual runner/node failure and live IAM availability                                      |
| Caller permissions                                              | Existing hosted setup tests cover the declared control/runner Roles and required `get pods`/exec probes before activation                                                             | Real caller `can-i` checks still run during staging setup; fixtures do not prove IAM/RBAC |
| Package and entrypoint identity                                 | Real bundled phase executor; existing hash-manifest, import-safe CLI and projected janitor startup tests                                                                              | Final published actor/janitor images and in-cluster main identity checks                  |
| Defaults and normal transitions                                 | Provider-adjusted requests are observations; typed lists, Helm release storage and watches use real clients; existing HTTP tests cover automatic NEG annotations, pending Jobs and GC | Real scheduling, startup, CSI binding and propagation timings                             |
| TLS, auth and exec completion                                   | Existing strict-TLS hostname/CA and WebSocket transport tests; native proxy exec and real authenticated seed requests                                                                 | Actual public certificate, forwarding provenance and GKE endpoint health                  |
| Cancellation and cleanup                                        | Readiness pollers check phase cancellation even when a probe catches a transient error; child commands close before independent cleanup                                               | Live regional draining and bounded public-request completion                              |

Only shared public TLS and GKE frontend-health observations are substituted at
the gate boundary; prerequisite validation and the remaining preparation methods
run their shipped implementations against fixture APIs. Compute replies and
controller status are synthetic. The tests import the packaged phase API rather
than bypassing the in-cluster CLI's identity/source checks. Local runs certify
these integration contracts, not GKE availability, an image release or production
readiness. Report tools, reached phases and cleanup results alongside this limit.

The existing `images/qualification/verify-toolchain.mjs` check also passed locally
with the actual patched binaries: trusted native TLS/HTTP2, file-backed mutation,
lost acknowledgement without replay and rejection of stale identity. It uses
synthetic loopback resources and does not require a cloud attempt.

The focused live gate remains one normal update with complete public responses
within a 300-second total request deadline, surviving serving capacity,
preserved recordings/data and verified cleanup. No extra warmup,
resource-equality policy, feature/stress journey or paid
preflight operation was added by this repair.

Focused continuity evidence protocol 6 requires two independent observations.
At the actual handoff, fresh HTTP/1, pooled HTTP/1 and HTTP/2 requests each
run a 180-second fixture. All three must be admitted before the change and
deliver the full expected body to their original callers after the change is
observed. For a bridge switch the observation comes from the public route
during the existing guarded drain. A write intent, a response from the probe-only
route or a request that finished before the observation cannot pass.

After the candidate settles, the same three transports run one separate
`steady-deadline` batch. The fixture schedules each reply for 297.5 seconds
after its caller started. Startup therefore consumes part of its wait. The
caller's monotonic clock must measure 295 to 300 seconds through receipt of the
last byte. Clock skew can cause a failed timing check and never extends the
deadline. Every request in both checks needs its own successful recording.
Either failure blocks qualification. Client deadlines, infrastructure drain
windows and protected production preflight are unchanged. Protocols 2–5
remain readable with their original claims. The optional full stress suite
retains its duration matrix.

For a legacy predecessor, the public requests span the confirmed Service
handoff. The old owners then remain alive for the existing 300-second drain plus
propagation before withdrawal. Requiring the same request to outlive that entire
barrier would contradict the total request deadline. Separate accepted-work
probes still prove completion across the actual owner withdrawal, and the
validator requires the handoff, owner identity, drain and route restoration.

The ordinary Build workflow runs the source-only image/launcher contract tests
in its existing static-validation job, before docs/style checks. This includes
PRs targeting `main`, where the full Studio Server verifier is not a PR trigger.
Dockerfile/build-target drift therefore fails before merge and image publication,
without compiling the application or starting another environment.

Build Images starts the **packaged autoscaler command** in the exact API image,
as UID 10001 with a read-only filesystem and no network or cloud credentials,
before the existing candidate Compose smoke. It checks health and normal Linux
SIGTERM exit. Startup eagerly resolves `ws` and acknowledges its own successful
health-port bind, so a missing dependency or an unrelated healthy listener cannot
pass the smoke. API/executor/proxy/web startup and workflow traffic remain covered
by the existing smoke. The autoscaler bundles its runtime dependency closure;
its journal predicates live in `release-operation-state.mjs`, independently of
proxy-handoff implementation. A packaging regression test boots the bundle
outside the checkout and proves a missing import fails this same check.

During provider prepare/upgrade/autoscaling, a read-only observer checks failed,
non-ready application and init containers using the frozen predecessor/candidate images in the owned
release namespace. Missing-module and invalid-program errors stop test commands
early, including Node loader errors for invalid package configuration, blocked
package exports/imports, directory imports and unsupported file extensions.
Ordinary application, connectivity and stream errors remain outside this shortcut.
Logs are bounded and remain private; an unchanged Pod/container state is
required across the log read, including its owner, image and absence of deletion.
A fresh running container retains its readiness window even if its predecessor
crashed. Unreadable/stale logs from one container do not hide other failed
containers. Image pulls, scheduling delays, probe failures, OOM and
CrashLoopBackOff alone do not trigger this shortcut.

Provider interruption and fatal startup abort the test command scope. Managed
Helm/kubectl clients receive SIGTERM, then SIGKILL after five seconds if needed;
closure is awaited before acknowledging worker termination. This affects only
the owned local client, never Pod grace periods. Linux clients run in separate
process groups so cancellation also stops their auth/helpers, including helpers
holding output pipes after the client exits. Helpers with no inherited pipes are
also stopped when a cancelled client closes; unrelated command groups are left
running. Windows retains direct client termination. Interrupted writes remain
uncertain and are not retried. Captured commands receive EOF when no input is
provided, avoiding clients hanging on an open stdin pipe. Settlement and cleanup run in a fresh command
scope, with the existing ownership, accepted-work and absence checks. CI emits
an error as soon as the phase fails, while cleanup continues; final job failure
still waits for cleanup. Rejected or pending notification promises cannot prevent
cleanup, and observer shutdown failures cannot skip gate/client closure.
Production deployment remains blocked.

A command-specific cancellation signal is combined with the phase signal; it
cannot bypass phase shutdown. Hosted staging preparation validates configuration,
compiles the actual provider/janitor package and serializes the exact ConfigMap
and Deployment update before obtaining credentials or acquiring the shared lock.
It then checks the live `kube-system` namespace UID against the configured staging
cluster UID before any lock acquisition or Kubernetes write. Local mistakes and
a wrong context therefore stop without claiming the staging lock. Failures after
acquisition retain the lock for inspection; preparation never retries mutations
or releases a lock after an uncertain shared update.

Before replacing the cleanup worker, preparation reads the complete operation
registry under the shared lock and requires existing operations to be closed with
verified cleanup. An unresolved, malformed or partial inventory keeps the old
worker in place. Kubernetes Pod readiness is followed by a bounded 60-second wait
for a fresh heartbeat from the exact new driver and a live, Ready janitor Pod UID;
denied reads fail immediately. The same health check runs **before** operation
registry CREATE, so failed janitor admission cannot leave an unacknowledged
operation record. Missing/old heartbeats are startup conditions, not a reason to
run the paid test and discover the problem later.

Release Rivet downloads both immutable input packets before cloud credentials or
shared staging setup. Artifact download failure therefore cannot strand the
staging lock or interrupt its cleanup worker.

Local TLS fixtures share `fixtures/test-openssl.mjs`. On Windows it prefers Git's
native `mingw64/bin/openssl.exe`, avoiding MSYS support-runtime startup failures
before certificate generation; the former location remains a fallback. Linux
continues to use `openssl` from PATH. These executables generate disposable test
certificates only and do not change the deployed image or staging certificate path.

The retained janitor now uses the separately scanned `qualification-janitor`
image: pinned Node, CA certificates and the locked `ws` version, without browser,
Helm, kubectl or the application checkout. Its actual bundled program remains
in the immutable, driver-hash-bound ConfigMap. Publication runs an offline,
non-root/read-only dependency and empty-inventory pass before publishing the
image. Fresh publication receipts must include this janitor digest; old
actor-only receipts cannot start a new hosted qualification.
The janitor probe has its own ten-second watchdog. Both janitor and autoscaler
probes also run through `images/lib/run-runtime-probe.mjs`, with a host-side
30-second deadline and a separate ten-second container-removal deadline. The
host deadline handles synchronous loops that block an in-process watchdog.
Each probe has a unique container name; cleanup force-removes only that disposable
container, and unconfirmed removal fails the image gate. This never changes
Kubernetes request draining or Pod grace periods.
The shared clean-source admission runs before either qualification image is
built. Both archives use the same scan-result and exact-image identity checks.

The janitor verifies completed historical records' input hashes and terminal
cleanup markers, then skips them before checking the current driver digest.
Verified history from an older driver therefore stays quiet after an update.
Unresolved records retain the driver fence; inconsistent or malformed completion
markers require inspection and never authorize cleanup.

Route verification accepts documented HTTPRoute backend-reference defaults
throughout handoff, recovery and cleanup. Meaningful routing changes still stop
the rollout; see [routing verification](production-update-continuity.md#routing-verification-during-updates).

Cleanup waits within its existing deadline for a newly discovered NEG's pending
Gateway backend to appear before withdrawing routes. Only the typed pending
backend condition is polled; denied, partial, ambiguous or rebound inventories
still stop immediately. Previously this normal controller delay could stop
settlement before route withdrawal.

If the controller stopped during an owned execution withdrawal, settlement
requires inspected recovery. Match the exact Pod UID, process incarnation and
retirement operation to the stopped controller's journal. Verify controller
absence and continuously observe the actual execution Service's ready endpoints
for the full withdrawal interval; headless discovery endpoints are not dispatch
routing evidence. Then the existing `retire-backend.mjs OPERATION INCARNATION
--begin-only` command can complete that same withdrawal. Preserve a private
intent and acknowledgement, and continue the original cleanup after accepted
work drains. Unknown owners, replaced processes and lost modifying acknowledgements
retain their existing fences. Never clear the registry, cancel work or force
Pod deletion to make cleanup appear successful.

Long provider phases save their successful JSON result privately in the original
actor before acknowledging exact worker closure in the control-namespace registry.
The coordinator can retrieve that immutable result if exec loses its final status.
It pins the registry UID returned by `armExpiry`, operation hash, actor UID, phase
and worker identity, then checks the stored byte count and SHA-256. The normal
phase evidence validators still decide success. A disconnected, registered worker
is observed within the original phase deadline; its modifying command is never
replayed. Failed or missing results cannot qualify a release. Failure is recorded
only after the provider's managed commands and gate have closed.
The immutable receipt transfer can retry once for an unknown transport outcome,
within the same original deadline. Failed commands, changed contents and rebound
identities stop immediately. The modifying phase is never retried. Receipt files
are bounded to 31 MiB, leaving framing/status headroom below exec's 32 MiB limit.

The provider records its current step before performing it in the exact worker's
registry entry. Descriptions are optional display metadata. An undescribed step
is stored and displayed as the fixed working status, "Phase in progress"; raw
labels are never copied into public output. The same normalization applies to
older registry entries and first-failure context. Missing progress remains the
starting status. Generic steps still advance the durable sequence and expected
deadline. Worker identity, open-worker checks and successful durable writes remain
required before an action runs; operation errors propagate without replay.
The coordinator prints an allowlisted status on step changes and
every 30 seconds: phase, expected condition, last observed progress and expected
step deadline, capped by the original phase deadline. Polling and heartbeats do
not count as step progress. Protected rollout/autoscaling steps retain their
original phase allowance; a diagnostic never shortens five-minute requests or
draining waits.

Two minutes without a step change, or an overdue expected step deadline, captures
one private snapshot for that step and immediately reports the reason. Phase
failure captures a fresh snapshot too. Snapshots compare the original actor,
registry, worker and phase acknowledgement and read fixture Pod readiness only
after namespace UID confirmation. They exclude Pod environment/command contents
and never read Secrets. Existing private evidence persistence saves these files;
public CI output contains source-owned conditions, never raw diagnostics.
Snapshot read failure is reported without changing qualification or cleanup
authority. Status and diagnostics add no release gate or automatic retry.
Snapshot reads run independently of the liveness/completion monitor. The phase
waits for outstanding snapshots before its final private evidence save, keeping
their collection from hiding a completed result or causing a false phase timeout.
Command completion/failure is reported before evidence upload can wait. Actor
identity reads consume the existing RPC deadline; dispatch cannot reset it.
If command execution and private evidence handling both fail, retain both errors
with the command failure first so storage errors cannot conceal the original cause.

On the first alert, compare the saved phase result with its exact worker and the
coordinator's wait. Recover a completed result through the existing read-only
path. For an active worker, identify its actual readiness/drain condition and
bounded deadline before continuing to wait. Report the specific blocker promptly;
the overall test allowance is not a reason to spend hours exploring unrelated
symptoms. Unknown or failed work follows existing settlement and cleanup. Before
another cloud attempt, reproduce the observed automation failure locally and
require its regression to pass; neither an alert nor a diagnostic grants a retry.

The ordinary-upgrade observer closes synthetic admission on the first detected
traffic/readiness failure or rollout error. A protected-cohort failure notifies
the observer immediately, without waiting for the next readiness poll. Closing
admission does not abort issued requests. If continuity cleanup throws, the
observer and both traffic streams still settle and the final failed report is
saved; when an earlier failure exists, retain both errors with the original
failure first.

Both short request streams stop issuing requests, and protected cohorts recheck
admission after awaiting a prior cohort and after connection warm-up. Later
retirement callbacks skip new long requests and background runs. An already-issued
rollout retains its mandatory
availability, routing, drain and completion checks; it is not cancelled merely
because the qualification has failed. Accepted background runs still receive
their recording checks, and existing HTTP cohorts settle before transport
cleanup. An acceptance-observation error must not destroy transports for issued
requests. The original failure and first-failure diagnostics remain recorded;
successful draining cannot turn that attempt into a pass. Local regressions cover
failure between execution owners and admission closure while a cohort is queued.
Fail-fast regressions count request dispatches, allowing already-issued requests
to arrive and complete after the failure without mistaking them for new demand.

Continuity diagnostics are independent of the success-only certificate. The
transport collector retains bounded response status/byte counts on interruption;
validation failures retain status/bytes even when HTTP framing ended. Receipts
include stage, transport, request ID, acceptance owner, timing and a sanitized
error classification, excluding bodies, headers and arbitrary error messages.
Acceptance ownership is saved before handoff, the first detected failure gets a
private snapshot, and the final failed upgrade report includes continuity
receipts after accepted work settles. These diagnostic snapshots cannot qualify
an attempt or replay a request.

The existing provider progress record separately marks a detected failure while
its writer continues safe settlement (`failure-detected-settling`). Progress
notification, first-error evidence and Kubernetes capture run independently; a
failed diagnostic cannot suppress the other two or interrupt an issued rollout.
A durably recorded phase failure remains a phase failure when recovered through
an open or disconnected exec transport. It does not create an actor-loss record;
actual actor disappearance or unreadable phase state remains uncertain.

Native continuity transports live in `lib/continuity-http-transport.mjs`, without
application/cloud dependencies, so their real socket regressions can run under
the pinned Linux/Node runtime without installing the whole application. This is
local validation, not GKE qualification.

The separate [connection-reset diagnostic](../connection-reset-diagnostic.md)
isolates one endpoint change with three quick controls, three silent
five-minute requests and a parallel unchanged-route control on distinct nodes.
Local controls use a 100ms hold. Its local controls and offline Kubernetes
preparation do not dispatch qualification, change retained
application resources, or publish release evidence. Its cheap regression tests
run in the source-only rollout checks; the Docker exercise remains explicit.

Final cleanup keeps its complete receipt directly in the original registry. It
requires all workers closed and the usual complete-inventory/absence validation;
this receipt proves cleanup, never upgrade success. Receipt recovery closes only
the exec transport without signalling the command. Prior unacknowledged workers
are marked closed only after `/proc` confirms their original PID/start-time
incarnation is gone; denied or racing observations remain fenced.

If no exact receipt can be confirmed, preserve bounded private diagnostics and
verify cleanup independently.
Require the exact namespace and every journaled Kubernetes/cloud resource absent,
no live test writers in the original actor, and the same actor/Job UIDs. Close
only that idle Job using normal termination grace, then confirm actor removal
and terminal workflow failure with publication/deployment skipped before releasing
the exact owner/generation lock. Record the unreceived coordinator acknowledgement
separately from independent absence proof; this recovery cannot qualify a release
or authorize another paid operation. Preserve the retained foundation.

The previous temporary campaign is closed. On 2026-10-31,
after the user's explicit request to create and retain staging, the persistent
cluster foundation was installed independently of that campaign. It has a
dedicated VPC/subnet, private Autopilot nodes, outbound NAT, a keyless node account
with the default-node role, and an authenticated DNS control-plane endpoint with
IP endpoint access disabled. The same region, GKE version and release channel as
production were selected at creation. HTTPS egress and CSI persistence across
separate Jobs passed; their namespace and blank disk were removed afterward.
Production configuration/network and all seven ready production pod UIDs were
preserved, as were every pre-existing staging network, subnet, address and firewall.
Exact identities and receipts remain in ignored
`artifacts/reusable-staging-20261031/`, outside public source.

This is a usable cluster foundation, **not release qualification or completed CI
activation**. Its dedicated regional Gateway now has a trusted automatically
renewed certificate on a fixed staging hostname. HTTP port 80 admits only
same-namespace ACME challenge routes; HTTPS port 443 admits fixture namespaces
with the maintained qualification label. Cert-manager leader-election Leases
must use its own namespace: Autopilot denies their creation in `kube-system`.
The reviewed CI access installation and independent janitor must finish before
admission. No full Rivet qualification or production update has passed yet.
Keep the foundation; release cleanup must never delete it. Its approximate idle
base is USD 73/month for GKE management plus USD 3.65/month for the retained NAT
IP before applicable credits and additional usage. Worker workloads, traffic,
logging and future frontend/runner components are additional; these figures are
not a provider billing cap. See [GKE pricing](https://cloud.google.com/kubernetes-engine/pricing)
and [Cloud NAT pricing](https://cloud.google.com/nat).
Each inner operation creates only its temporary namespace and
synthetic resources. Keep the shared cluster, network, Gateway, certificate and
administrative identities out of its cleanup inventory. This removes repeated
cluster startup when infrastructure is retained, but leaves idle cost. Creating/configuring
temporary infrastructure and removing its foundation is a separate approved setup action; no historical
environment is silently repurposed.

The inner fixture's namespace cleanup is **not** full temporary-environment
cleanup: its cluster, Gateway, certificate, addresses and network remain excluded.
The exceptional outer provision/expiry/teardown route remains
`scripts/temporary-staging.mjs`, selected explicitly by the qualification CLI.
It coordinates from a durable external Linux host, creates the new foundation,
uses a UID-bound actor for the existing inner tests and requires full provider
cleanup before exposing publication outputs. See [Temporary staging](temporary-staging.md)
for exact boundaries, host/image/configuration prerequisites, allowance clock,
failure recovery and local verification. It is not activated by these repo changes.

The existing `compact-seven-v1` suite qualifies **singleton** developer backends
and customer execution only. The opt-in `compact-seven-overlap-v1` suite adds the
maintained provider-handover path. Its implementation and local regressions are
not GKE evidence: an actual approved provider run must still pass before release
publication. A singleton certificate cannot certify developer continuity.

The legacy serial overlap suite performs the same-image predecessor bridge
**before** starting its developer-continuity observation window. Customer
workflow/web observers and two-ready execution/proxy floors stay active through
that bridge. Initial adoption may interrupt
developer activity and still requires separate production approval. It then runs
the real deployment coordinator with same-node placement, exclusive housekeeping
transfer in both directions, per-candidate authenticated API/editor acceptance,
accepted paused editor runs, cross-project bundle debugger events, retained
browser editing/saving/replay and continuous authenticated developer GETs. It
deliberately suppresses exactly one successful acquire acknowledgement, waits
for the previous runner lease to expire and resumes that same journal token.
Unrelated errors are never retried. The ordinary workflow/autoscaling probes,
storage checks and exact-inventory cleanup remain mandatory.

To opt in, put a reviewed `developerOverlapProfile` in the private settings passed
to `package-reusable-staging.mjs`. Packaging pins it in the driver dependency
closure and selects the distinct suite. The CLI freezes it in the operation; each
phase rejects a mismatch. No dispatch field selects arbitrary values or scripts.
For the observed seven-worker ceiling / 200-connection allowance, this is a
**locally validated proposal**, not approval to change production:

```json
{
  "protocol": 1,
  "maxConnections": 200,
  "reservedConnections": 30,
  "poolMaxPerApiPod": 9,
  "backendResources": {
    "requests": { "cpu": "750m", "memory": "1536Mi", "ephemeral-storage": "256Mi" },
    "limits": { "memory": "3Gi", "ephemeral-storage": "2Gi" }
  }
}
```

The profile cannot increase the observed connection allowance or reduce its
reserve. It does not change the execution ceiling. The full Helm validation runs
locally before janitor arming or fixture writes, including budgeting the active
maintenance worker, temporary backend, scheduler and restore connections. Ten
pooled connections require 201 at ceiling seven and fail; nine fit the existing
200 allowance. This proves configuration feasibility, not DB throughput or GKE
node headroom. The existing exact-node overlap preflight remains mandatory.

### First activation and installed lineage

The source pool is observed and frozen in the provider certificate, not silently
replaced before installing the predecessor fixture. For a singleton source, the
provider first runs a same-image singleton preparation reducing the pool, then
the same-image ownership transfer. Customer observers span both; developer
continuity is asserted only after adoption. The ordinary candidate rollout then
exercises the overlap path. The concrete provider adapter persists each journal
once before invoking its handover observer; observer errors are terminal.

`Build Images` has a main-only dispatch input `installed_predecessor_digest`.
Use the freshly observed immutable installed manifest digest when the registry
publication head has advanced without deployment. The candidate keeps that
installed predecessor for compatibility/rollback and additionally freezes
`lineage.publicationHead`. Promotion still rejects any change to that exact
publication head. This is not a pointer rewind, qualification waiver or authority
to deploy an unobserved predecessor. Omitted input preserves historical lineage
and digest semantics. The actual installed snapshot must still match before any
provider test can start.
The local HA scenarios and container launcher validate that installed predecessor,
including its complete immutable manifest identity. They do not substitute the
newer publication head as the fixture's source. Promotion separately rechecks the
frozen publication head, so this distinction preserves the freshness fence.

For one merge-triggered main build, set the temporary repository variable
`RIVET_INSTALLED_PREDECESSOR_DIGEST` to that freshly observed installed digest
before merging. The same main-only validation applies, and an explicit dispatch
input takes precedence. Clear the variable after the bound build finishes and its
artifacts are verified, checking the value still belongs to this operation before
removal. This lets the automatic build use the correct installed baseline without
an additional manual build. Staging branches ignore the repository pin. Setting
this digest does not start qualification or deployment; their fresh installed-state
and immutable-artifact checks remain required.

For a singleton with paired execution pools, use the
[online first-adoption route](../online-editor-overlap-plan.md#operator-inputs-and-recovery).
Use an isolated fixture with the focused suite and an explicit
`developerOverlapProfile`. The fixture inherits paired execution from the
observed installation. Keep the retained application configuration and the
separate execution-capacity transition out of this operation.
Verify a distinct rehearsal hostname is covered by the staging Gateway
listener, DNS and TLS certificate before dispatch. A listener restricted to
the retained application's hostname cannot route the isolated fixture there
while the retained application is serving.
The provider runner observes that same-image transition before the separate
mixed-image rollout. It records fresh authentication, a retained browser
session and full protected responses across both withdrawals and the
housekeeping transfer in `online-editor-adoption-observations.json`. Those
observations also travel with the ordinary upgrade report. A paired singleton
qualification needs them bound to the exact predecessor and report window.
Each cohort starts before its routing change or the original editor's deletion,
and must finish after the corresponding handoff. At least one pooled HTTP/1
request must show actual connection reuse. The withdrawal checkpoints follow
the EndpointSlice propagation window. The browser resumes its accepted run
after the original editor starts draining. Admission checks the installed
database pool size and request protection before the provider run starts.
The focused certificate binds editor overlap to the paired execution layout.
The deployment planner requires that layout and a separately verified same-image
editor handoff before admitting the candidate image rollout.
Run the hosted qualification with `deploy_production=false`. Use the
`--require-online` operator command for production, passing the adoption receipt
for the same-image handoff and the qualified manifest for the subsequent image
rollout.

The serial activation route uses the existing deployment command in three
separately journaled steps with its policy, backup, ownership and acceptance
checks. It requires approval for the initial developer interruption.

1. Pin `--manifest` to the exact installed predecessor; use the qualified candidate
   as `--overlap-adoption-certificate`, and `--overlap-adoption-stage sizing`.
   Values keep singleton mode and use the certified pool. Only the pool-size
   literal can change across the same-image owner-identity check; no credentials,
   endpoint, image, schema or other owner settings are exempted.
2. Keep that predecessor manifest and certificate; use
   `--overlap-adoption-stage ownership --ha-control-plane-transition` and values
   enabling the certified overlap profile. The unchanged autoscaler may stay
   active: the topology adapter pins its template and exact runtime owners.
   An unsized source is rejected rather than changing pools during transfer.
3. Deploy the qualified candidate normally, after the first two steps pass.

Run `--preflight-only` before each step. Certificate, stage, values and original
installation are included in safety and recovery bindings. Resume only the exact
unfinished token; a lost template acknowledgement is inspected, not replayed.
The source and candidate chart must be identical and schema unchanged for this
bounded delegation. Other adoption combinations remain rejected.
The sizing phase disables the migration Job. Its lost template acknowledgement
can be resolved only by read-only checks of the recorded controllers, exact
desired templates and paused proxy scale-down. It never reruns Helm. Ordinary
image/schema rollouts do not inherit that narrow exception. Template comparison
is shared with topology recovery and rejects a Secret-derived value in place of
an empty literal.

The optional CLI preview on an initial singleton reports `adoption-preflight-passed`
and these pending steps, not `deployment-preflight-passed`. It derives private
sizing values, pulls the predecessor by digest and runs the real read-only
command. It does not approve or perform the adoption. An already-overlap
installation continues through the ordinary preview path. The standard production
action currently handles singleton customer-request continuity; use qualification-only
mode and the explicit ownership procedure for developer overlap adoption.
If the source pool already matches the profile, readiness starts at ownership
and the provider skips an unnecessary singleton pool-preparation replacement.

The maintained concrete adapter lives in `scripts/qualification/`; package it
with `scripts/package-reusable-staging.mjs`. The resulting administrator-reviewed,
hash-pinned bundle implements all seven phases. The separate
`scripts/reusable-staging-janitor.mjs` uses the same ownership and cleanup modules,
not an Actions `always()` job. Packaging renders installation manifests; it does
not install them or provision GCP. Archived operation-specific scripts and their
resource identities remain excluded. Local tests are not provider qualification.

## Release stages

### Application builds and independent tooling

Keep application builds and deployment-tool publication in this repository, with
independent immutable identities. For an application change, use **Build Images**
and supply its successful `build_run_id` to **Release Rivet** as before; leave
`tooling_run_id` empty. This preserves existing release and certificate behavior.

For a deployment/test-tool repair, first pass CI and merge it, then run **Publish
qualification images** on main. This builds/scans the actor and cleanup worker,
not the four application containers. Supply its optional
`application_build_run_id` with the existing application build ID so incompatibility
fails before building/scanning tooling. In **Release Rivet**, supply:

| Input               | Value                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------- |
| `build_run_id`      | Existing successful main **Build Images** run for the application candidate                  |
| `tooling_run_id`    | Successful main **Publish qualification images** dispatch run for the current tooling commit |
| `deploy_production` | The authorized rollout choice; production still requires qualification and cleanup           |

No run is automatically retried, published, or deployed because a tooling repair
was merged. Numeric operation allowances, protected environments, workload
values, IAM, certificate custody and cleanup rules are unchanged. Independent
tooling supports release qualification on retained staging, not sizing trials
or the archived temporary-cluster path. Check artifact retention before reuse;
an unavailable or failed original build fails before cloud setup.

Before cloud credentials, Built validates both successful main workflow runs,
the unchanged original candidate/promotion, and the exact tooling publication.
It compares committed application inputs between the two source revisions.
Application packages, chart/schema, dependencies, container recipes, and the
autoscaler closure embedded in the API image must be unchanged. Unknown changes
require a new application build. Tool-only script/docs/test changes may reuse
the application images; declarations cannot substitute other image digests.

The source comparison also rejects a change to the application scanner, scan
verifier, HA candidate admission or HA scenario runner between the selected
build and tooling revisions. An older successful run did not execute the revised
checks. This comparison leaves the application fingerprint in existing receipts unchanged.

The operation and qualification certificate bind the tooling commit, publication
run/attempt, publication-content digest, and unchanged application-input digest.
The single-commit offline actor verifies its current input tree without fetching
older source. Publication rechecks the selected pair. Production requires the
same tooling source and qualification safety digest, matching public operation
receipt, chart, exact application images, settings and predecessor. Swapping
tooling after staging requires new qualification. Older same-source certificates
remain readable; no prior result is reclassified as qualified.

Rollout-only script changes no longer automatically launch application-image
builds. Embedded autoscaler code, image recipes, application/dependency changes
and the application-image workflow itself retain their build triggers. The
general PR checks and relevant rollout/native source tests still run. This
avoids application rebuilds, scans and container rehearsals already proven by
the selected successful application build; fresh pair-specific GKE request,
accepted-work, recording and cleanup observations remain mandatory.

1. **Built:** requested main Build Images run succeeded for the application source. Its
   candidate/promotion agree on exact images, chart, schema, source, creation and
   lineage. Pull the predecessor by immutable digest, never the moving registry
   `production` pointer. Compare it with the actual installation before paid work.
2. **Qualified:** the approved driver executed ordinary seven-pod upgrade and
   autoscaling probes and verified cleanup. The command derives the existing
   declarations from completed facts; dispatch inputs cannot supply a list of
   passed check names. Publication reuses the existing guarded workflow. Legacy
   manual publication remains for separately reviewed adoption declarations.
3. **Deployed:** the protected production runner pulls the published immutable
   manifest and invokes `deploy-kubernetes-release.mjs` once. Its ordinary path
   performs current identity/baseline/capacity/routing checks, the existing online
   recovery checkpoint, rolling update and application acceptance. The settings
   digest observed for staging qualification is checked against the Helm values
   already read by that command (`--expected-installed-settings-digest`). Operator
   values and namespace UID are also bound to the qualification. Drift blocks
   before writes; no second read-only readiness run is needed. A failed or unknown
   update retains its journal and serving capacity for exact recovery, with no
   automatic rollout retry or rollback. Only a sanitized successful deployment
   summary is uploaded; detailed receipts stay private.

The release concurrency lock spans qualification through deployment and never
cancels an in-progress operation. A manual `--preflight-only` remains available
as a preview; it is not part of the standard release and does not grant lasting
readiness.

## Automatic test depth

For an edge-resource trial, set the optional Release Rivet `sizing_requests` input
and `deploy_production=false`. This selects sizing observations on the candidate
images using the existing owned fixture and cleanup path; it does not run the
rolling-upgrade/autoscaler qualification or publish a certificate. Invalid input
or production-enabled sizing stops before cloud access. Normal releases leave
this input empty. See [the request format, checks and limits](../resource-sizing.md#web-and-proxy-reservation-candidate).

`lib/release-qualification-policy.mjs` defaults to focused qualification for a
singleton release with the bounded request-continuity profile, including its
first protected rollout, and for editor overlap on a protected paired
execution layout. Source/chart/settings changes and the absence of an
older stress certificate do not automatically add hours of stress testing.
Exact-source/chart/image, schema compatibility and live configuration checks
still apply; a changed or unsafe contract cannot bypass those validators.

Focused qualification runs the actual predecessor-to-candidate update once while
observing public workflow/web traffic, ready floors, fresh controller policy
samples, accepted work, recordings and storage. Authentication and public-route
checks are part of fixture preparation. Editor overlap adds the authenticated
browser and run-resumption journeys, including the same-image handoff when
adopting overlap for the first time.
Its policy evidence comes from this same rollout/report; there is no separate
autoscaling phase or second 100-workflow/100-web traffic window.
Both streams must collect their own 100 successful completions before observation
ends; a faster workflow stream cannot stand in for slower web traffic.

The staging provider protects its single PostgreSQL and MinIO replicas during qualification.
After fresh store startup or retained namespace acquisition, it creates a disruption budget
for each store and verifies the controller sees one healthy replica and allows zero
voluntary disruptions. It checks both again before upgrade or autoscaling. A cluster
scale-down evicted the database during run `47532420620/1`, interrupting otherwise
healthy application processes. These guards cover voluntary evictions only. They add
no replicas, change no reservations and do not alter the production chart.

Successful retained cleanup releases both guards only after accepted work has settled
and the application has passed its idle checks. It records the deletion intent and
uses the observed UID and resource version for each delete. An uncertain response
permits read-only reconciliation. A remaining or replaced guard blocks clean idle.
Failed qualification keeps staging quarantined. Namespace teardown removes the
temporary guards along with their stores.

Focused settlement accepts healthy autoscaler-grown capacity instead of waiting
for exactly seven Pods. Proxy capacity stays between the certified HPA minimum
of one or two and its maximum of four. Execution stays between two and the
frozen policy ceiling. Backend,
web and autoscaler remain singletons. Every final application Pod must be ready,
non-terminating and on the expected image; unknown roles and duplicate identities
fail. Reports retain observed initial/final per-role counts and matching totals,
which the evidence validator checks against the same bounds. The existing final
runtime and controller checks run after protected responses finish, so growth or
image drift during request completion cannot leave a stale final snapshot.
Full regression fixtures retain their fixed seven-Pod layout.

Ordinary rollout acceptance does not require staying below autoscaler utilization
targets at every sample. The shared deployer checks actual admission/CPU capacity
and can wait up to five minutes for fresh metrics or permitted capacity growth,
within its existing deadline and without replaying a rollout command. For example,
five occupied slots with two surviving four-slot workers satisfy admission
capacity even when they exceed the 60% scaling target. Availability floors,
complete protected responses, accepted-work drain, recording/data preservation,
final health and verified cleanup remain required. An unfinished or failed update
cannot qualify from successful partial traffic alone. See
[rollout capacity checks](../runtime-autoscaling.md) for the shared production policy.

The ordinary gate distinguishes expected Kubernetes transitions from failed
customer work. The current rule review is:

| Rule                   | Ordinary-update acceptance                                                                                                                                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Actual update          | Must finish; successful partial traffic cannot qualify it.                                                                                                                                                                                                                     |
| Public traffic         | Keep both independent streams, their minimum sample counts and zero failed requests.                                                                                                                                                                                           |
| Protected requests     | Keep complete 300-second bodies, real withdrawal/replacement overlap and unique successful recordings.                                                                                                                                                                         |
| Connection reuse       | Exercise a keep-alive agent; record whether its socket was reused. A server-closed idle socket may be replaced without replaying the POST.                                                                                                                                     |
| HPA transitions        | Wait for ready starting/final proxy pools instead of rejecting a single growing/draining snapshot. Starting growth has a five-minute limit; final termination uses the existing profile-derived shutdown deadline. The serving floor and final settled bounds remain required. |
| Utilization            | Scaling targets are advisory; actual capacity still gates retirement.                                                                                                                                                                                                          |
| Persistence identity   | Preserve claim UID, bound volume/storage class and Service UID/addresses. Whole desired specifications are not identities: a port update or same-volume resize may proceed if runtime/data checks pass.                                                                        |
| GCP routing            | Keep actual current-Pod endpoint health, zonal redundancy and protected draining checks.                                                                                                                                                                                       |
| Source and schema      | Keep exact source/image lineage, compatible schema, installed configuration and owned-resource checks.                                                                                                                                                                         |
| Cleanup                | Keep complete resource absence and closed-writer evidence. Unknown CSI provisioning or deletion outcomes still require inspected recovery.                                                                                                                                     |
| Feature/chaos coverage | Browser resume, developer shutdown, maximum-capacity and autoscaler fault matrices remain separate full tests.                                                                                                                                                                 |

These adjustments do not retry failed customer requests, restart the observation
window, rewrite an old failure as a pass or authorize another cloud operation.
The early source-only CI gate includes the provider continuity, GCP handoff
adapter and evidence regressions, so these boundary rules are checked before
expensive image builds. The GCP handoff likewise waits for a fresh serving pool;
draining predecessors retain ownership checks but cannot supply healthy capacity.
Final proxy evidence joins the settled Pod UID set with the actual GCP health
inspection and reconfirms the Deployment afterward. HPA growth during that
inspection requires a fresh read, never reuse of an earlier final pool. A late
successful observation cannot extend its original deadline. Workload dry-run
admission also requires a complete matching kind/name/namespace response; resource
adjustments remain observations rather than a separate reservation policy.

The final GCP inspector receives only the remaining proxy observation budget,
including its inner readiness poll and runtime-timeout reads. It cannot begin
another poll after expiry or accept a late successful observation. Compute health
is joined to the Service snapshot from that same pool observation; an earlier
NEG annotation cannot invalidate fresh health, but a changed Service UID still
blocks acceptance. These are read-only observations and never replay the rollout.

Three concurrent transport variants (fresh HTTP/1, pooled HTTP/1 and HTTP/2)
consume the full response at each required boundary. The full suite uses five-minute
workflows. The focused suite tests the five-minute deadline separately. An already
protected update with a redundant proxy floor has two batches: actual proxy template replacement and
execution-owner retirement, six requests total. An unchanged proxy template is
observed without manufacturing a restart or proxy batch, leaving three requests.
First adoption covers the real outbound bridge handoff, execution retirement and
return handoff: three batches/nine requests. The normal proxies are replaced
behind the protected bridge, so that replacement does not create another batch.
For an already-protected proxy with a one-replica floor, a changed Pod template
requires both bridge handoffs as well as the protected-roll and execution
retirement batches. These four batches exercise twelve requests. Production
requires the corresponding qualification evidence before using this path.
The comparison includes the live template and, when needed, the installed Helm
template so that removing a declared field counts as a change. Admission,
regional capacity, exact endpoint matching and final settlement still apply.
Policy adoption and late admission do not create extra five-minute batches.
Batches remain sequential to fit the admitted worker capacity. In the full suite, request time is
at least fifteen minutes for first adoption, ten for a protected proxy update and
five with an unchanged proxy. A protected single-proxy replacement has twenty
minutes of request work. Setup, rollout/drain waits and cleanup are additional.

For ordinary protected singleton updates, the staging and production callers now
defer the broad frontend Helm wait while retaining its blocking migration hook.
The shared updater confirms applied OnDelete templates/generations and candidate
controller readiness before owner retirement. Native proxy/web replacement
can proceed concurrently, with actual available/current-endpoint serving floors
and Pod ownership checked during the update. A full frontend and regional-health
join precedes traffic/autoscaler restoration; settlement and cleanup still gate
success. The three transports and successive cohort admission guard are unchanged.
The source gate tests the barriers/recovery and the pinned-tool job exercises the
packaged apply against a pending frontend through real Helm and multi-kind kubectl
reads. These are local tool contracts, not a measured GKE performance result.
See [faster ordinary updates](rolling-update-performance-plan.md).

The optional paired execution profile (`executionPoolsEnabled: true` in reviewed
staging settings, or already installed in production) exercises a two-worker
pool handoff with `ha.executionPools.enabled`. Candidates must be ready before
both predecessor withdrawals. The original 315-second accepted jobs overlap;
complete public responses within the supported 300-second window, distinct
successful recordings, the two-ready floor and all proxy checks remain required. Its additional certificate
binds actual candidate capacity, physical Pod peak within the existing ceiling
and removal of the old pool. A larger predecessor or shared worker PVC keeps
the serial procedure and can qualify its actual paired layout with the normal
checks. Its receipt records `executionPools: true` without claiming a parallel
`executionPool` transition. The production CLI preserves serial retirement for
that release. Parallel handoff requires its separately observed transition proof;
legacy receipts without the layout claim cannot enable the new topology. Report
validation compiles that proof once, before retained cleanup.

The paired-pool adapter also handles predecessors predating the buffered HTTP
response fix. It probes the **running** images, temporarily selects only candidate
execution Pods, and observes propagation plus the supported 300-second response
lifetime before issuing legacy withdrawal. Running proxy configuration must
disable execution-upstream pooling; pooled frontend clients remain tested.
Accepted work and public response/recording assertions remain unchanged. The
owned journal records the temporary selector and guarded restoration after the
old pool disappears; an incomplete legacy handoff cannot compile pool evidence.
Fixed predecessor images skip this one-time wait. See
[deployment operations](deployment-operations.md) for recovery and local proofs.
Changing this adapter is a tooling-only repair and does not require rebuilding
the already verified application images, but local proofs alone do not qualify
the new tooling on GKE.

### Proxy capacity in ordinary qualification

The compact chart defaults to one proxy, with an HPA minimum of one and maximum
of four. Qualification reads the installed replica count, HPA policy and spread
minimum and carries only these safe chart fields into staging, alongside existing
sizing/timing fields. It does not fall back to the old hard-coded two-proxy floor.
One- and two-proxy installations use their own bound readiness and replacement
counts; actual GCP endpoint health, complete requests and zero-capacity rejection
remain required. Proxy timeout preparation also follows that minimum, avoiding a
wait for a nonexistent second Pod. Execution keeps two Ready owners and two-zone
placement. Full eviction stress requires a separate multi-proxy profile; ordinary
one-proxy releases use the focused suite. See [Kubernetes](../kubernetes.md) for the
coordinated Helm values and rollout/eviction policy.

Developer-route recovery uses the rendered provider proxy HPA minimum/maximum
(or its fixed replica count), while local-only fixtures retain their explicit
local topology. A successful public GET is followed by authenticated safe GETs
through every Ready proxy; valid HPA growth is accepted, zero capacity and failed
individual routes are not. This avoids waiting for the local two-proxy fixture
count when the reviewed provider installation has one proxy.

### Proxy collection reads during continuity

The [proxy inventory reader](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/proxy-kubernetes-inventory.mjs)
owns the six collection kinds used by proxy continuity. It reads through the
existing managed kubectl command and accepts the client's `v1/List` wrapper as
well as the expected typed API collection. A generic list must identify each
item's kind and API version explicitly; only a valid typed envelope supplies
omitted item type metadata.
Later isolation-policy reads use their known NetworkPolicy kind rather than
requiring that optional field in the preserved observation.

The reader rejects missing items, incomplete pagination, mixed kinds/API versions,
foreign namespaces and duplicate names or UIDs. It returns the original objects.
Readiness, permitted draining Pods, live bridge-network resources and deletion
authority remain checks of their existing owners. Kubectl retains pagination
and command handling; this adds no retries, timeout changes or API client.
The route-coverage check also requires the captured route UID in the inventory;
an empty list or a replacement route cannot satisfy it vacuously. Envelope
errors report the expected and observed API version/kind without resource data.

`proxy-continuity-transition.test.mjs` exercises the full bridge path with native
CLI-shaped inventories and proves malformed inventories fail before permission
checks or writes. `provider-tool-contracts.test.mjs` uses the pinned real kubectl
against the existing local HTTP fixture to cover all six resource kinds, label
selectors, empty results and pagination. A failed second page must reject the
whole read. It runs in the existing native-provider profile without a
Kubernetes cluster. These local proofs do not qualify a release or authorize
reuse of quarantined staging.

The adjacent regional Compute reader validates page objects and optional item
arrays before selecting a backend. It follows string continuation tokens once,
rejects repeated tokens and malformed pages, and permits an omitted `items`
field for an empty result. This follows the
[regional backend list contract](https://cloud.google.com/compute/docs/reference/rest/v1/regionBackendServices/list);
it does not impose Kubernetes collection kinds on a Google response. All pages
must finish before endpoint-health reads begin.

Cloud and public-proxy HTTP observations share the existing managed phase's
cancellation signal as well as their existing 15-second request limits. An
aborted phase cannot start another page or retry, and retains its original
cancellation reason. Endpoint-health reads use the existing bounded concurrent
reader, which settles all started siblings before returning an error. The
read-only Compute retry policy, workload mutation guards and cleanup deadlines
are unchanged. Local regressions cover malformed/later pages, repeated tokens,
valid empty and paginated HTTP responses, cancellation and sibling settlement.

### Optional retained application

Provider PostgreSQL and MinIO fixtures request **250m CPU / 1 GiB RAM each**,
replacing GKE's implicit 500m / 2 GiB defaults. CPU and memory remain uncapped for
bursts. This staging-only profile leaves headroom above measured fixture usage;
it does not change production storage/database settings or application resources.
Both Deployments use `Recreate` to prevent overlapping writers on their existing
ReadWriteOnce PVCs during a template update.

Ordinary retained rollouts reuse these stores without reapplying their templates.
Both the older and smaller reservations remain acceptable: reuse checks database
connection capacity and readiness, without requiring an exact resource profile or
automatic resizing. Adoption on an existing installation is separate idle
maintenance under the shared staging lock, after accepted work settles. Preview
admission, retain the original settings for recovery and replace one store at a
time, preserving images, credentials, PostgreSQL's connection allowance and PVC
identities. Allow clients to regain readiness, verify data access and let any
autoscaler recovery finish before qualification. These restarts can briefly affect
staging readiness; they do not belong inside the ordinary rollout. Reconcile an
uncertain write by reading its state rather than replaying the update.

The persistence fixture publishes its project, configures its isolated dummy OAuth
provider and allowlisted test account, and obtains a web-app session **before**
reading HTML or submitting actions. This order applies to fresh and retained
installations: retained settings can already require OAuth. Reconfiguring OAuth
after seeding would invalidate the session, so preparation performs this once and
stores the project identity with the persisted fixture state.

The configured `trustedClients` in the qualification settings becomes
`RIVET_DEVELOPMENT_AUTH_CLIENTS`: it authorizes the dummy sign-in flow. It is not
the persisted app-settings trusted-client policy and does not bypass web-app
authentication. Editor key/UI authentication alone cannot satisfy web-app OAuth.
Both `/apps/` and `/apps-latest/`, including HTTP actions and the initial published
WebSocket action, use the web-app session alongside the existing editor cookie.
Other API requests keep their editor credentials only.

Fixture HTML probes reject redirects, non-200 responses and unexpected HTML.
Failures include the route and HTTP status and save `web-app-response-*.json`
with status, format, byte count, body SHA-256 and a fixed sign-in-page indicator.
They do not export raw HTML, cookies, response headers or redirect targets.
These failures remain qualification failures; authentication is fixed in setup
rather than bypassed or retried.

Local regressions: `reusable-staging.test.mjs` exercises fresh/retained fixture
setup through HTTP and WebSockets; API test `release-gate-web-app-auth.test.ts`
uses the real settings, dummy OAuth, published/latest HTML and action routes.
These local checks do not replace provider qualification.

Focused reusable staging can additionally specify `retainedApplication` with
`protocol: 2`, a fixed `rivet-staging-*` namespace and permanent ConfigMap
`recordName`, plus the existing fixed staging hostname. This is an opt-in
application lifecycle change, not merely retaining the cluster. Its first use
installs the disposable application; later tests verify its exact installed
production predecessor and secret/namespace/registry UIDs before reuse.

Publication changes a tested candidate's semantic manifest digest when it adds
promotion and qualification evidence. Reuse accepts that metadata transition only
through the same retained application's closed, cleanup-verified prior operation.
The original build identity, source, images, chart, schema, creation identity and
lineage must all match the currently installed production predecessor. The actual
tested manifest remains the staging Helm/journal predecessor; it is not rewritten
to production's later evidence digest. Changed application inputs still require
explicit recovery/reseed. Candidate rendering and rollout identity remain distinct
even when the candidate and predecessor reuse every image.
Protocol 2 selects this publication-aware lifecycle and makes older tooling fail
at local settings validation before provider setup. Updated tooling still reads
protocol 1 configurations; new activations use protocol 2.

Each attempt owns one fixture folder. Success settles producers and accepted
work, reads its projects from the folder's nested tree entry, unpublishes each
project's web apps and endpoint, then deletes each project by its exact ID/draft
revision before deleting the empty folder by namespace ID. Each unpublish uses a
fresh publication-version snapshot. Cleanup persists the project inventory and
write intents before mutations: recovery observes completed effects without
replaying an uncertain write. Replaced/edited projects or unexpected child folders
stop cleanup; projects outside the owned folder are untouched. Cleanup verifies
final installed images and public health, then records retained application
identity/health and releases ownership. The empty transient deletion inventory
does not mean the application was deleted. Legacy disposable tests still require
namespace/NEG/CSI absence.
Initial staging readiness checks the public sign-in route after GKE reports
healthy backends. It gives `404`, `502`, `503` and `504` responses one minute
to clear while routing propagates. The fixture requires a valid session cookie
and authenticated developer access before creating projects or starting traffic.
Credential errors fail immediately. Sign-in during the qualification itself
still requires an immediate successful response.

An expired/failed attempt quarantines the retained application and preserves
data; the independent janitor never deletes it. Busy/quarantined state or staging
ahead of production requires explicit recovery/reseed. A failed acquisition can
close its empty operation without changing another application's owner.

Retained bootstrap/reuse (with and without separate execution profiles),
fixture-folder preparation, cleanup and verification
use the same optional source-owned descriptions as the provider worker. Regression
tests dispatch these branches through `providerProgressStep` and the real
qualification-settings implementation over a shared local settings transport.
Undescribed operations proceed with the generic public status; owner or durable
write failures still block the action. Additional reporter regressions cover
execution exactly once, private-label filtering and original-error preservation.
Connected upgrade/autoscaling cases also run read-only settings verification
through the real reporter. The shared settings transport rejects foreign origins
and unrelated native commands so an incomplete mock cannot silently supply
success. These focused regressions do not replace final-source clean validation.
Quarantine verification closes cleanup only; it never qualifies a failed release.
The failed operation also retains its shared evidence lock for explicit recovery.
Closed workers and `cleanupVerified` alone do not make staging reusable.

Shared-project retained reuse carries the previous successful operation's exact
namespace-access CREATE acknowledgements into the new operation registry. The
previous cleanup must be verified and bound to the same retained application UID,
nonce and namespace UID. Both named bindings need acknowledged UIDs; matching
names alone cannot authorize adoption. The ordinary namespace check still verifies
each live binding's UID, namespace annotation, role and subjects before admitting
work. Acquisition recovery carries the same proof without repeating acquisition
or binding creation. A missing acknowledgement or replaced binding fails closed.
The retained-application regressions exercise consecutive shared-project attempts,
interrupted bookkeeping, missing ownership and changed application/namespace/nonce
identities. The separate isolation regressions retain lost-CREATE-acknowledgement
and no-replay coverage.

The shared-project coordinator inspector also needs GET on the configured
StorageClass for authoritative disk admission before an actor is started. The
generated ClusterRole grants that named read only; it does not grant listing or
StorageClass mutation. Existing installations must reconcile this narrow rule
before enabling the disk admission observer.

The tooling/application compatibility check excludes the exact desktop-only
`security/rust-audit-exceptions.json` review file. Updating its dated metadata does
not require rebuilding hosted application images. This does not exclude other
security policy files, Cargo lockfiles or the desktop audit configuration, and
does not waive any CI audit: an expired or out-of-scope exception still fails CI.

`publicQualificationOperation` owns the public receipt projection used by the
hosted workflow. The production-input regression serializes that projection before
verifying its configuration digest, including `stagingExecutionProfile`; constructing
an idealized receipt directly would miss a field lost during export.

Retained accepted-work settlement reads the published-execution gauge on every
execution worker and any combined backend. An explicitly configured `control`
backend has no published-execution admission and does not initialize that gauge;
its absence there is expected. Owner/controller identity and stable Pod membership
remain checked for both roles. Missing worker/combined-backend metrics and nonzero
accepted work still block settlement; they are never treated as zero.

The supervisor's `/livez` startup probe can succeed before the API's metrics
listener is ready. A confirmed non-successful metrics exec on an unready Pod
therefore keeps the same bounded settlement wait pending, after rechecking that
Pod's UID and absence of deletion. It does not mark work settled. A Ready Pod's
failed exec, permission/transport errors, unknown command outcomes, malformed or
missing metrics, changed owners and nonzero gauges still fail or block under
their existing rules. No workflow, SQL command or cleanup mutation is replayed.
The classification stays in cleanup tooling; the shipped autoscaler and its
exec command protocol are unchanged, so the repair can reuse compatible images.

### Explicit cleanup-only recovery

`lib/retained-qualification-recovery.mjs` supports an operator-approved recovery
when a focused retained rollout passed but settlement/cleanup prevented the final
qualification. It revalidates the original hash-bound guard, preparation and
rollout receipts through the existing coordinator; it does not create fixtures,
roll Pods or invent a new observation window. Invalid traffic, changed report
bytes, a failed rollout-validation phase, unknown writes or different application
identities cannot use this path. Recovery must fit inside the original operation
window and its separately bounded cleanup deadline.

Hold the shared qualification lock, verify the exact candidate remains installed,
and inspect the closed, cleanup-verified quarantine with the actor physically
absent. Persist the reviewed plan before CAS changes. The application is acquired
for the same operation/registry/input identities; the old cleanup receipt and failed
worker history stay under `retainedRecovery`. The original cleanup-owner UID is
only a fencing token for the authorized operator, not a claim that its deleted
actor is running. No new provider worker or paid test is admitted.

The operator driver runs fresh accepted-work settlement, guarded fixture cleanup,
installed-image/LB/authenticated-route checks and retained cleanup verification.
Only an idle, healthy, data-cleaned application permits qualification compilation.
The operator uses its existing credentials for read-only GCP health observations;
it does not repeat the synthetic actor-network/OAuth login proof already captured
by the rollout. Original report hashes, timestamps and tested tooling identity are
preserved, and the original failed GitHub run remains failed. Persist recovery
intent, phase records and final cleanup receipt in a separate private evidence
prefix; never overwrite the original journal.

Publish the resulting operator declarations with the existing **Publish qualified
runtime HA** manual workflow, selecting the original successful application build
and tested tooling publication. Its normal source, chart, safety fingerprint and
publication-pointer checks still apply. Do not rebind the observations to newer
untested tooling or bypass a changed pointer. Source repairs can remain reviewed
locally during this recovery; publication uses the original clean tested main
revision. A later tooling repair publication does not require rebuilding the
application images. This recovery does not authorize production deployment.

A failed first bootstrap before any fixture-folder intent can be recovered by an
explicit operator inspection rather than reinstalling the application. Require
the exact closed, cleanup-verified operation, absent actor, unchanged application,
namespace and Secret UIDs, the predecessor's Helm manifest and image digests,
Ready workloads, authenticated public reads and an empty project tree. Record a
private recovery intent. A phase-only change to `idle` is insufficient: require
the shared next-owner origin/history contract and a supported, separately bound
recovery completion. Preserve the failed attempt and its unhealthy cleanup
receipt. Any fixture write, identity mismatch or unknown write requires its own
investigation; it is not this empty-bootstrap recovery case. A partial preparation
with a missing historical origin uses the explicit
[legacy import procedure](retained-staging-quarantine-recovery.md#partial-preparation-and-legacy-origin-import).

New native bootstraps persist the origin and its store proof in the same registry
acknowledgement, before fixture creation. Retained preparation validates origin,
complete namespace history and unchanged PVC/PV identities before capacity or
fixture writes. The later `provenance-baseline` observation stays separate from
the cheap `provenance-origin` eligibility step. An unavailable or overflowed
namespace history is not an empty history; existing size limits still apply.
Hosted preparation uses the same reuse validator before regional capacity
checks, taking the cloud lock or updating the cleanup worker. Recovery also
checks that reading the legacy tree cannot trigger a statistics backfill.

Retained staging is restricted to the focused suite, excludes sizing/developer
overlap, and needs an explicit ongoing-resource allowance before activation.
The matching cleanup worker and driver must be installed together. No persistent
application or new profile was activated by the local performance implementation.
To activate an existing installation, update only its protected staging
configuration with the retained namespace/record above while admission is closed.
The next approved qualification packages those exact settings into both the driver
and matching cleanup-worker update. Do not reuse a driver from the disposable
configuration. The first run bootstraps the application; subsequent runs retain
its dependencies, route, volumes and identities and remove only the owned fixture.
This configuration change does not authorize a test dispatch or a production
update. Keep the existing per-operation allowance and failure/quarantine rules.

The coordinator accepts the full report and compiles its behavioral evidence
before cleanup. It supplies `qualificationPassed` in the cleanup request over
both the local driver and hosted exec transport. Missing/false decisions preserve
fixtures and quarantine; a provider's successful phase exit alone cannot release
the retained application as healthy. The janitor never supplies this authority.
If the application's final completion write committed but its response or attempt
receipt was lost, recovery may observe that same operation's terminal result.
It checks application UID, nonce, namespace UID, settled-work proof and the exact
result/manifest before recording completion. It repeats neither fixture deletion
nor the finish write and never changes a quarantine into healthy state. This completes
cleanup bookkeeping; it does not qualify a failed test or invent a new healthy
decision.
Admission previews existing controllers with UID/resourceVersion-bound server
dry-run updates and previews recreated migration hooks under a fresh dry-run
name. It never attempts to create an already installed controller.

The proxy probe captures the normal pool immediately before the real template
apply and observes retiring and replacement UIDs during that update. An adopted
proxy's termination is timed from a positively observed deletion marker, not
missing IDs in a possibly older snapshot. Final replacement identities are read
again at acceptance rather than retained from an earlier poll. An adopted
proxy must actually be replaced while its protected requests are in flight;
first-adoption replacement must occur between the confirmed outbound and return
bridge handoffs. Execution requests must span a real accepted-work owner's
routing withdrawal. With an unchanged template, HPA growth or shrinkage may change
Pod membership; the Deployment and observed template identities must remain the
same. Changed images or first adoption cannot be relabeled unchanged. Final live Deployment/NEG/backend health
and protected shutdown acceptance remain required. The first bridge and its
cleanup retain the same ownership, admission and drain protections.

For autoscaler capacity/fault-policy changes, select `qualificationSuite: "full"`
in the reviewed private staging settings and approve the appropriate test window.
The full suite remains available for growth, retirement, metrics faults, HPA and
duration-matrix tests. Developer overlap and releases without the bounded profile
also retain full qualification. An explicit incompatible focused selection or an
unknown suite fails before actor admission. Dispatch inputs cannot waive checks.

Focused runtime-control v5, policy evidence v4 and nested continuity v4 explicitly
describe the narrower observations; they cannot be relabeled full tests. The
control and policy declarations must share the same window and report hash.
Their normalized request counts and policy digests must also agree.
Historical focused v4/v3/v3 certificates remain readable with their original
requirements and are not rewritten as the narrower test. Both declarations
carry identical version-2 qualification metadata with source/configuration
fingerprints. There is no inherited full-baseline requirement. Version-1 metadata
remains readable as historical evidence. The provider recomputes selection from
verified source and its hash-pinned private settings; publication checks the
source digest again. Custom legacy drivers without settings remain full-only.
No old pass is rewritten for a new image.

Before another provider attempt, run the local operation, continuity, coordinator
and publication regressions through the real command/HTTP/WebSocket boundaries.
`backend-overlap-helm.test.mjs` also follows one compact installation from retained
idle through the guarded upgrade and traffic handoff, then verifies its return to
idle. It runs in the existing pinned Linux provider job. Helm renders the real chart
with the checked-in compact staging values. The idle transition reads the values
written by the guarded upgrade and renders its own cleanup values.
The test controls the Kubernetes observations, transport, and clock so it can
delay retirement past the original three-minute request duration without spending
four minutes or contacting a cluster. It also reproduces the original false result
where every caller got a full response before retirement.

On a focused protected proxy replacement, the synthetic requests acknowledge
acceptance on their execution Pods. The provider observes an original proxy UID
enter deletion after the guarded template write, then signals only those accepted
requests on their original Pods. Each request stays open for at least three
minutes, and its caller still has the original five-minute total deadline. The
separate near-deadline cohort, recording reads, full response checks and clean
idle requirement remain in force. The phase summary distinguishes response
delivery, handoff timing, the separate five-minute deadline, recording evidence,
proxy overlap and return to idle. If a recording read fails after all callers
finished in time, the report preserves those completed transport observations.
The private [recovery report](retained-staging-quarantine-recovery.md) records
what still blocks reuse, even if the coordinator cannot confirm settlement. An unobserved
check stays unconfirmed. A delayed recording allows another read within its
deadline. It never justifies running the workflow again.

Before dispatching the guarded template write, the provider must see every
request’s admission marker in a single scan of the execution Pods within 30
seconds. Copies in containers of the same Pod must agree. A request appearing
on a different Pod UID in a later scan fails the check. Proxy settings
propagation keeps its separate two-minute budget. Late observations cannot
satisfy either check. The read deadline also cancels outstanding kubectl
commands without cancelling the workflows they observe.

When the original proxy starts retiring, readiness sampling continues while
the provider signals the accepted requests. An uncertain signal fails the
handoff check and is never repeated. Cleanup waits for the signal and callers
to settle. Disposable staging reports a return to idle as unnecessary and
still requires its own verified cleanup.

`yarn studio-server:verify:kubernetes` includes these tests, Linux process/lock
checks and Helm renders; it does not deploy a cluster or start qualification.
On Windows, set `RIVET_STAGING_PROCESS_TEST_IMAGE=node:24-alpine` to include the
network-disabled Linux fixture-process check with a locally available image.
The clock-driven five-minute observer regression must renew the two-minute lease
without admitting the next mutation. The cleanup tests deliberately withhold the
final exec status, retain or close the socket, and recover delayed phase results
without replay. They reject altered bytes, foreign identities and missing evidence,
and keep disconnected active workers bounded by the original deadline. Final
cleanup still requires every worker closed. Local success remains distinct from a GKE
certificate; no failed/expired test grants an automatic paid retry.
Coordinator fixture start/expiry timestamps share one clock read, keeping
rounding of the actor's finite lifetime independent of process scheduling.

Raw Helm settings may contain credentials. The installation snapshot contains
only identities, hashes, normalized policy and allowlisted sizing/drain fields,
never raw settings. Provider
children do not inherit production-prefixed variables, production KUBECONFIG,
GitHub tokens or Actions variables. Only sanitized success packets are uploaded;
failed reports, bounded stderr and exact inventories stay in private storage.

Credential filtering is enforced by the driver factory itself, not only its
CLI caller. Names are compared case-insensitively (including Windows environment
aliases); GitHub/Actions and GH Enterprise tokens are removed and KUBECONFIG is
always replaced with the explicit staging file. A process error is not exit
evidence: wait for its actual close before permitting settlement to proceed.

Protected phase receipts are privately copied and frozen before validation.
Later driver activity cannot rewrite earlier evidence or inventory authority.
Admission/cancellation/deadline checks run both before dispatch and after each
test acknowledgement; cleanup still runs after a late cancellation or expiry,
but the operation cannot publish a pass. Upgrade and autoscaling observations
must occupy ordered, non-overlapping windows, and **each** must report its own
workflow/web samples and zero failures. Autoscaling declarations use autoscaling
traffic totals, never borrowed upgrade totals.

Installation observation rechecks namespace and cluster lifetimes after reading
Helm. Actual deployment checks the qualified settings inside its own fresh live
preflight; staging cannot prove that production stayed unchanged while it ran.

## Hosted CI installation

For a scheduler-fixture repair, the existing budget-pilot workflow offers
`focused_case=scheduling` with an exact `tooling_sha` and empty application-build
input. After source/native checks pass, it creates the same zoned four-node Kind
fixture, runs all six real scheduler placement cases and removes the cluster.
The job remains capped at ten minutes and the probe at two. Only the scheduling
and fixture-cleanup JSON files are uploaded; this is not release qualification.
It may run from the selected branch. The original full budget lane stays
main-only, and the full release/actor/browser admission contracts are unchanged.
Synthetic scheduling Pods select their owned Nodes explicitly, so real zoned
Kind workers cannot contaminate topology-spread counts or receive these Pods.

Before a full **manual** retained pilot or standalone tooling publication,
run the budget-pilot workflow with `focused_case=browser`, the exact tooling
SHA and a successful immutable application build ID. It uses the selected
application's actual predecessor and real save/discovery/recording APIs; its
protocol-zero result cannot qualify a release. The original accepted browser
run must return its original snapshot, and a distinct post-save run must return
the edited snapshot. Both stored recordings are read back within a bounded wait.

The separate `focused_case=recovery` selection uses the existing unpublished
actor and compact mixed-version lifecycle job. It includes the real predecessor,
original response/recording and browser checks, idle/reuse, and interrupted reset;
the former host-driven fresh-candidate case could not cover that boundary.
Only this diagnostic selection may use a failed main candidate admitted by
`readRecoveryDiagnosticApplication`: all required candidate image/scan/smoke
jobs and immutable artifact provenance must still pass. Both image sets are
checked before actor compilation. Its result remains `protocol: 0` with
`releaseEligible: false`; the candidate and recovery-only admission receipt are
retained alongside the result. It cannot supply an ordinary full-pilot or
release/publication prerequisite. Those paths retain their successful-build
and same-source browser-prerequisite checks.
The recovery actor receives `--recovery-diagnostic`, preserving the original
15-minute recovery scenario limit inside the unchanged 45-minute job and
independent cleanup reserves; the normal actor's 25-minute limit is unchanged.

The approved December 6 legacy-client exception is owned by
`deploy/studio-server/scripts/lib/ha-browser-compatibility.mjs`. Only predecessor
`sha256:551c7693c33ba701077d9b3fee097764a1b77b12f07b8ce20730966c1491b50b`
may receive one normal reload after the original accepted run/output, complete
stored recording and saved edit are verified. It requires an actually changed
web image, a different refreshed client build, reopening the saved project and
one distinct post-save Server run. Evidence binds that ordered transition to
the independently verified predecessor at each consumer; extra reloads and
missing original evidence fail. The first and final recording reads share one
90-second read-back budget inside the original work deadline. Pinned oldest
clients and unchanged-image adoption keep the zero-reload contract. Source
compatibility still requires a fresh normal application build, and the fixed
client must separately pass automatic reconnection without reload. Full
playback/statistics/assets, idle/recovery, staging and protected production
preflight gates are unchanged.
Request IDs are scoped to the observed executor session: a normal reload may
restart the counter but must establish a different session. Both explicit sends,
terminal values and distinct durable recordings remain required.

Supply that successful run as `browser_diagnostic_run_id` to the full manual
pilot or standalone publisher. `scripts/ci/verify-retained-prerequisite.mjs`
checks producer repository/workflow, same tooling SHA, run/attempt, successful
source and targeted jobs, application/predecessor/fixture binding, artifact
SHA-256, settlement and exact owned cluster removal. It reads only named public
receipts from one bounded archive; it cannot accept a local JSON as authority.
Full admission also runs the existing tooling/application source-compatibility
check first. A historical diagnostic may pass while that old application build
still requires a fresh normal build before publication; these are different gates.
The standalone publisher freezes those admitted application inputs before actor
compilation. The normal application build retains its existing source, editor,
scan and published-actor qualification DAG without an additional full rehearsal.

Diagnostic success does not resolve an unexplained historical failure by itself
or approve another full run. Preserve the investigation/stopping rule in the
[reliability plan](ci-release-reliability-plan.md). No bypass boolean is offered
on these manual paths. Existing operation approvals, original deadlines,
non-replay, protected staging/production preflights and legacy closure remain.

The normal workflow uses `ubuntu-latest` for orchestration and production deploy.
`studio-server-publish-qualification-images.yml` is a reusable, main-only workflow:
it builds an actor from the exact committed source and the small janitor image,
pulls the pinned MinIO image, verifies all three archive identities, scans the
actor and janitor, and publishes immutable digests.
MinIO is pulled from the maintained immutable GHCR mirror because the original
Quay digest rejects anonymous downloads. Its disposable hosted runner explicitly
uses Docker's classic image store before any build or pull: Docker 29's default
containerd store reports manifest/index IDs, while this archive and scanner
contract compares configuration digests. This setting affects only the publication
job's fresh Docker daemon; cluster runtimes and application image jobs are unchanged.
The publisher still checks the exact vendor image ID and release version, retains the original vendor provenance,
and refuses changed bytes; it adds no registry credential to a test Pod.
In main Build Images, the publisher and application-image matrix use the same successful source check and can run in parallel. The separate tooling workflow runs its own source check. Both use the [same publishing steps](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/actions/publish-qualification-images/action.yml) and share a publication lock. The release
qualification job accepts that exact successful build run's same-source publication
receipt, without rebuilding the actor at release time. The legacy administrator
archive publisher remains a CLI; normal CI needs no prebuilt host archive.

Google authentication uses pinned `google-github-actions/auth` and `setup-gcloud`
actions, refreshable Workload Identity Federation credentials and the GKE auth
plugin. Bind the provider to the exact repository/owner IDs, main ref and release
workflow ref. Bind each Google service account to its exact protected environment
subject. No long-lived Google key, untrusted-PR runner or checkout credential is
required. The generated `gha-creds-*.json` files are Git/Docker ignored.

Set these protected environment values during the separately approved
installation:

- Both environments: variables `RIVET_GOOGLE_WORKLOAD_IDENTITY_PROVIDER` and
  `RIVET_GOOGLE_SERVICE_ACCOUNT`, plus **environment secret**
  `RIVET_DEPLOYMENT_CONFIGURATION` (JSON). Migrate any existing configuration
  variable to that secret before using the updated workflow, then remove the
  plaintext variable. There is no fallback: Actions prints step environment
  variables before the script can remove them. This repository change does not
  migrate live environment settings.
- Staging: `RIVET_AUTOMATED_QUALIFICATION_ENABLED=true`, also a repository variable
  for input validation, and explicit `RIVET_QUALIFICATION_MAX_USD` / `_MAX_SECONDS`.
  Historical retained attempts used USD 30 / 7200 seconds. That time limit is
  too tight for the optional full suite's sequential real stabilization windows: returning
  seven workers to two alone requires five separate five-minute low-load windows,
  after its 15-minute fixture. Cooperative growth, busy retirement, missing/stale
  metrics, CPU growth and the update probes add further serial work. Prepare a
  separately approved full-test window of up to four hours; the workflow allows
  another hour for cleanup plus 30 minutes for setup (330 minutes total).
  The shared hosted-command limit accepts whole-second windows through 14400.
  The workflow validates it before Google authentication; both preparation and
  execution enforce the same limit. Real CLI regressions cover two/four-hour execution and over-limit
  rejection before private setup. A failed setup grants no retry allowance.
  A longer workflow timeout grants no additional test allowance. Fixture OAuth
  sessions cover at least the frozen operation window, so a longer full test
  cannot outlive the old three-hour fixture session limit.
  The explicit spend allowance is not a provider billing cap. Do not reuse a closed
  temporary campaign or automatically authorize a second paid attempt.
- Production: its separately scoped configuration selects a generation-pinned
  private installation object, never values/scripts supplied by dispatch.

`prepare-hosted-release.mjs` materializes these fixed configurations in a fresh
private directory under `RUNNER_TEMP`. Staging configuration has `protocol:1`,
`staging` (the validated reusable settings plus `clusterName`/`dnsEndpoint`),
`production` (cluster identity, context, namespace/release/UID and reviewed
`valuesDigest`), `janitorServiceAccount`, and `evidenceBucket`. Production
configuration has `protocol:1`, the same `production` identity, its separate
`evidenceBucket`, and immutable `installationUri` (`gs://.../NAME.json#GENERATION`).
That private object contains `valuesBase64`, checksum-pinned installation `policy`,
and `adapters.backup` / `adapters.acceptance` as base64 files. Never put those
bytes in a public workflow variable, log, source file or uploaded artifact.

Both protected configurations may specify `production.proxyMinimum: 1` or `2`
for a reviewed compact-edge change. It selects only proxy replicas, HPA minimum
and minimum zone count in the sanitized staging projection. The observed live
baseline, namespace identity and installed-settings digest remain unchanged.
Qualification readiness/evidence use the target floor, and the configuration
digest binds it. Without this field, staging continues to mirror production.
Keep `production.valuesDigest` equal to the exact prepared installation values
bytes in both configurations. Production setup checks that hash and all three
proxy settings before writing private adapter files; final preflight also
rechecks the sanitized target projection. This prevents qualifying two proxies
and silently deploying one, or discovering a stale values hash after a cloud
test. No additional infrastructure or test phase is introduced.

An administrator installs initial ServiceAccounts, RBAC and janitor-health
ConfigMap once. The coordinator can create/exec/delete Jobs only in the runner
namespace and update code ConfigMaps/Deployment only in the control namespace.
It also needs `get pods` in the control namespace to verify that the janitor's
heartbeat belongs to a live Ready Pod. `lib/staging-coordinator-access.mjs` owns
that control Role. Render it locally for administrator review with:

```sh
yarn node deploy/studio-server/scripts/render-staging-coordinator-access.mjs CONTROL_NAMESPACE /private/path/coordinator-role.json
```

Review the resulting Role with `kubectl diff -f` before an authorized
`kubectl apply -f`. The only grant added to the previously installed control
Role is Pod GET; Pod list/watch/exec and Secret access are not added. The existing
`rivet-release-ci` RoleBinding remains unchanged. Rendering does not apply access.
The same module owns the existing runner Role; its Job, Pod and exec permissions
are unchanged. Both definitions are shared by the installer and local tests.
The coordinator cannot grant RBAC. Cluster connect/read and production namespace Helm-Secret
reads are separate from production deployment rights. The actor and janitor
receive staging-only in-cluster identities and staging Compute read access;
they receive no GitHub credential, production kubeconfig, raw production values
or evidence-bucket access. The production identity has normal Helm workload and
exec rights only in the installed namespace plus cluster/network metadata reads.
Namespace Secret/workload/exec rights can expose credentials; review that scope
explicitly. Federation identities persist for ordinary releases and require
explicit installation approval and documented revocation, not an expired campaign.

Before each test, hosted preparation packages the source-pinned driver locally,
connects to the verified clusters, and checks required permissions with
`kubectl auth can-i` as the actual CI caller (no impersonation). Missing access
or an unhealthy existing janitor stops before lock acquisition and shared
Kubernetes writes. Probes cover actor creation/removal, live Pod reads and exec,
using the documented [`--subresource=exec` syntax](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_auth/kubectl_auth_can-i/).
A negative answer identifies the denied verb/resource/namespace privately.
Local tests exercise permission probes and actual reads against both namespace
Roles, including denied Pod GET and actor exec/cleanup permissions. Unresolved,
malformed or incomplete operation inventories fail before taking a new lock;
the inventory is rechecked under the lock to cover concurrent admission.

### Staging setup lock recovery

Preparation acquires an exclusive generation-bound lock in private GCS.
It creates the janitor's immutable ConfigMap or verifies the exact existing
content before applying the Deployment. The ConfigMap name includes a hash of
its code and settings. Use create for this ConfigMap because client-side apply
copies the code into the 256 KiB annotations budget. If creation fails, setup
closure checks that the Deployment still matches the healthy baseline.
The acknowledged Deployment must retain its UID and use the exact published
image and packaged code ConfigMap mounted by the named janitor container before
rollout waiting or success export. Container order and an unused code volume
cannot change that identity check.
Setup cleanup repeats the janitor identity and health checks and verifies its
approved driver hash. A private setup receipt records intent before acquiring the
lock or applying the update, then records the acknowledged generation, specification
and writer closure. If preparation or
read-only predecessor inspection fails and execution is skipped, the workflow can
close setup. A failed execution step can request the same cleanup only when its
input checks report `staging_work_not_started=true`. For example, the disk receipt
can become unreadable after inspection. The CLI emits this output only when
preparation fails before handing control to the code that takes the exclusive
local execution lock. A failure acquiring that lock, a provider failure, a
cancelled execution or missing output grants no cleanup authority.

Setup cleanup has ten minutes to verify the setup writer has finished, the local
execution inventory is empty or absent, the cluster and cloud lock owner and
generation match, the acknowledged janitor is unchanged and healthy, and there
is no operation record, actor Job or actor Pod. Only then can it release that
generation and confirm the lock is gone. It never deletes workloads or replays
a mutation. If execution failed and cleanup was skipped or could not verify
these checks, preserve the lock and inspect the original run's private receipts
before retrying.

Setup failures report a safe phase/code publicly. Bounded underlying error details
remain in private `RUNNER_TEMP/rivet-staging/preparation-failure.json` (or
`rivet-production`), and after staging authentication in the private bucket under
`qualification/setup/OPERATION/`. Production preparation uses the same bounded
private writer under `production/setup/GITHUB_RUN_ID-GITHUB_RUN_ATTEMPT/`, once
the protected bucket and pinned installation reference are validated. Google
authentication precedes preparation, so this includes a subsequent Kubernetes
credential/permission refusal. It acquires no production or staging lock and
uploads no failure object on successful preparation. Failures before protected
configuration can be validated remain local; unavailable cloud access is
reported as a diagnostic-persistence failure alongside the original cause.
Closure failures use
`setup-closure-failure.json`; diagnostic persistence failures preserve the
original error rather than replacing it. Raw configuration, native command
output and cause chains are never printed by the CLI or uploaded to public
Actions artifacts.

### Operation execution and recovery

`lib/reusable-staging-coordinator.mjs` creates one
non-retrying finite-lifetime actor Job, journals its intent/UID before waiting,
checks exact source, real offline browser fixture and kubectl version skew, then
installs the reviewed bundle through WebSocket stdin. Each phase is dispatched
once with a finite deadline. Lost acknowledgements never replay a write. Cleanup
must be verified before diagnostics export and UID-bound actor removal. Expiry
and the independent janitor retain ownership after coordinator loss.

Local and remote phase drivers share one hour across settlement, cleanup,
verification and diagnostics export, starting at the first settlement dispatch.
Each phase receives only the remaining time; an exhausted allowance prevents
another command from starting. Timeout is not writer-absence or cleanup proof:
unverified work remains owned by the independent janitor. Once cleanup is
verified, normal UID-bound actor removal is still attempted if diagnostic
export, local persistence or upload fails. Diagnostic failure still blocks
publication, and a simultaneous removal failure preserves both errors. Neither
export nor deletion is replayed. Timers do not impose a hard cloud billing cap.

The actor Pod requests Autopilot extended-duration protection with
`cluster-autoscaler.kubernetes.io/safe-to-evict: "false"`, so voluntary node
scale-down does not normally evict a silent test runner. This preserves the
existing absolute Job deadline and zero retries; it is not a guarantee against
node failure. See [GKE extended-duration Pods](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/extended-duration-pods).
During each exec the coordinator checks the exact actor UID/readiness every five
seconds. Loss or an unreadable liveness observation aborts the local wait, records
an unknown outcome privately and never replays the phase. Independent cleanup
still requires writer absence and exact resource inventory, rather than treating
the interrupted connection as proof of deletion.

Kubernetes exec completes on its explicit status-channel result, matching the
[official JavaScript client](https://github.com/kubernetes-client/javascript/blob/main/src/exec.ts).
It does not wait for a forwarding socket to close afterward. Failure status,
missing status, malformed status, cancellation and deadlines remain failures;
no uncertain command is replayed. Real HTTP/WebSocket regressions keep the socket
open after success/failure to exercise this boundary through actor cleanup.

Private journals are content-addressed immutable GCS objects, with checksum and
generation verification and no overwrite. Recover an uncertain operation from
its exact `qualification/OPERATION` journal and cluster registry before removing
the global `qualification/active.lock`. A stale PID or elapsed timeout is not
cleanup proof. An admitted failed/unknown operation holds that lock and cannot
silently start another test. The verified pre-operation setup closure above is a
separate bounded case. Successful fixture cleanup removes only the exact lock generation;
the shared cluster, Gateway, certificate and identities remain.

Receiving successful upload headers is not a complete acknowledgement: decoding
the response body can still fail. For ordinary content-addressed evidence, the
writer then reads the exact object's metadata and confirms its checksum and size;
it does not retransmit the write. An exclusive admission lock instead remains
explicitly uncertain, without readback adoption, reacquisition or overwrite.
The local HTTP contracts cover loss before headers and a truncated JSON body.

Production uses a separate private bucket and per-operation replay fence. Its
command persists all online recovery files before admitting workload mutation,
and persists subsequent journal artifacts as they are acknowledged. Detailed
values, backups, receipts and errors remain private; only the successful
sanitized deployment summary is a GitHub artifact. The private local directory
is outside checkout cleaning; GCS preserves evidence after hosted-runner loss.
An installation adapter that keeps a live external observer must also keep its
mutable files outside the checkpoint upload tree. Persist phase acknowledgements
directly, then copy observer history into final evidence only after the exact
observer process has exited and owned fixtures are cleaned. This prevents a
concurrent append from invalidating checkpoint size/checksum verification.
Existing CLI users can still supply durable external directories and explicit
credential/policy paths without hosted preparation.

Revoke persistent access by disabling release automation/environment access,
removing federation impersonation and the dedicated Kubernetes/bucket bindings,
then removing the dedicated identities/provider after inspecting active locks.
Keep recovery journals and retained serving infrastructure intact.

## Provider driver contract

Each mixed-schema worker has one 60-second startup budget before its
20-second write/read rounds begin. They first register both participants, so a
cached candidate cannot exhaust a round while the predecessor is still pulling
its image. Jobs have a three-minute hard limit covering startup and all rounds,
with zero retries. The controller observes terminal failures immediately and
joins both worker observations; it does not wait for a success-only timeout after
a Job has already failed. Only transient API reads are retried within that same
deadline. Job/code identity changes and authorization errors stop observation.
Schema probes use the installation's image-pull policy and only its configured
registry Secrets; public-image staging does not invent a Secret reference.
Each checker requests 500m CPU / 512Mi memory with a matching memory limit,
avoiding Autopilot's larger default reservation for an unspecified Job.
The native managed-schema gate exercises both delayed-start orders with separate
PostgreSQL pools and checks that a missing peer still expires. Startup readiness
never substitutes for the two mixed write/read rounds or their exact-image receipts.
The contention check times the application SELECT itself; waiting for the peer's
DDL rollback or committing the read transaction is not charged to that SELECT.
Its 2.5-second statement timeout and read-latency bound remain enforced.

`driver.json`: `protocol:1`, `suite:"compact-seven-v1"` or the explicitly opted-in
`"compact-seven-overlap-v1"`, `provider:"gke"`,
`scope:"isolated-provider"`, a relative `.mjs` `entrypoint`, and `files` mapping
**every** other file to its byte SHA256. The configured manifest digest is
SHA256 of `JSON.stringify` of the parsed manifest. Extra/missing files, symlinks,
path escapes or changed bytes fail before each phase. Pin the entire dependency
closure; do not fetch mutable code or import an unpinned external toolkit.

The entrypoint receives one phase name in argv and `{operation,privateDirectory}`
through private stdin; stdout is one JSON receipt. Stderr is privately retained
up to 1MiB per phase. Receipts bind `protocol`, `operationId`, `inputHash`,
`projectId`, `projectNumber`. The immutable operation freezes manifests, observed
installation, normalized policy, driver digest, budget and deadline.

The table describes full qualification. Focused operations replace the stress
matrix in `autoscaling` with current policy/two-ready-floor observations under
their own public traffic; they do not claim growth, failure injection or HPA tests.
When qualification tooling changes, repackage/review its pinned bundle and update
the existing janitor's approved digest. Ordinary image changes reuse that reviewed
tooling; no cluster, VM, IAM or certificate setup is repeated per release.

| Phase           | Required actual work                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `armExpiry`     | Arm an existing **independent** janitor before paid activation. Return exact `identity`, original `expiresAt`, `maxUsd`, `independent:true`, `armed:true`, `billableActivation:false`. It must survive Actions and runner loss.                                                                                                                                                                                          |
| `prepare`       | Create new synthetic staging resources; persist intents/immutable identities around writes, install the exact predecessor/seven-pod layout/policy and preserve the janitor identity. Return complete inventory. Lost create acknowledgement requires inspection, never replay.                                                                                                                                           |
| `upgrade`       | Execute shared ordinary-upgrade probes over real trusted HTTPS/GKE routing, not a kubectl forward labelled public. Return `qualification:"isolated-provider"`, exact pair/chart/policy, initial/final counts7, uninterrupted workflow/web observations, both accepted recordings, two-ready floors, storage/export, browser OAuth/action/schedule and fresh controller facts required by `assertOrdinaryProviderReport`. |
| `autoscaling`   | Execute real slot/CPU growth, maximum provider-node capacity, safe busy retirement/recordings, returning demand, controller restart/lost-ack/serialization, stale/missing metrics, eviction fences, active/paused growth and proxy HPA. Supply completed facts required by `assertProviderAutoscalingReport`, not check names. Two cooperative surge steps require a ceiling of at least four.                           |
| `settle`        | Stop admission, settle all exact writers/accepted work and inspect uncertain writes. Return `writersStopped`, `acceptedWorkSettled`, `inventoryComplete` and complete inventory including controller children. Process exit/PID/marker alone is not settlement. Failure here prevents deletion.                                                                                                                          |
| `cleanup`       | Use reviewed helpers and the durable inventory lock. Await exact deletions; never use prefix discovery, delete historical/pre-existing resources, replace IAM policies or force peering.                                                                                                                                                                                                                                 |
| `verifyCleanup` | Fresh independent observations for every exact resource, bound to SHA256 of settled inventory: absent or an explicit non-billable hold, with zero uncertain writes. Billable holds, omissions or reclassification block qualification.                                                                                                                                                                                   |

Inventory entries contain full immutable `id`/UID (not mutable name/prefix),
`kind`, `operationId`, `projectNumber`, `newlyCreated:true`, `billable`. Discover
exact controller children without dropping/reclassifying earlier identities;
retain inventory history. The independent janitor must use these same reviewed
helpers. Actions `always()` alone cannot provide expiry protection.

On SIGTERM stop admission and cooperatively settle owned children/work. The
command waits for actual driver close before settlement; timeout or lost
acknowledgement never repeats a phase. A hard runner kill still requires the
independent janitor. Timers do not authorize stealing ownership.

Each phase intent is persisted before dispatch. Existing operation directories
never restart. A failed/unknown operation retains `active.lock` even if normal
cleanup succeeded, preventing a new paid test from passing over unreviewed work.
Recovery must verify that exact operation, janitor, writer shutdown and residual
inventory before explicitly releasing the lock. A stale PID is not authority.

## Maintained fixture and independent expiry cleanup

### Completion boundary

The maintained fixture is implemented locally, not installed or GKE-qualified by
these tests. Its one-time reusable infrastructure and activation remain separately
approved actions. Do not present a passing unit/browser fixture as a release's
provider qualification, or reuse a failed protected window as a passing one.

| Requirement            | Maintained implementation and local regression                                                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication         | One UI-cookie/Bearer adapter, real dummy-OAuth redirect/session flow and the shared browser action journey; no seed or accepted-write replay.                                                      |
| Certificates and setup | Strict TLS/SNI preflight of each operation hostname, current Gateway/listener conditions, namespace-scoped route admission, CSI Delete reclaim and fresh metrics before per-run resource creation. |
| Readiness              | Exact predecessor images/seven owners plus positive NEG health; transient propagation uses the bounded strict waiter, not a one-shot probe or relaxed health check.                                |
| Observers              | Independent upgrade/autoscaling request windows, accepted-work recordings and a fresh browser OAuth/action check; a failed window cannot be merged into another.                                   |
| Cleanup                | Shared normal/expiry settlement and exact immutable inventory, independent janitor and process/node checks; shared reusable infrastructure is explicitly excluded.                                 |
| Local reproduction     | HTTP/exec-WebSocket/TLS regressions, actual driver packaging/Helm rendering, real Linux process checks and intercepted headless browser contract. These are not live GKE evidence.                 |

`armExpiry` first runs the intercepted headless browser contract on the actual
runner, catching missing browser binaries/libraries before paid setup. It then
checks the existing shared infrastructure read-only before creating its registry.
`prepare` repeats the infrastructure preflight before creating its namespace,
PostgreSQL/MinIO or CSI claims. Public TLS verification sends no HTTP, credentials
or workflow requests and has a 15-second handshake deadline. It validates the
system-trusted certificate and exact hostname; there is no ignore-certificate flag.

Gateway/listener conditions must match the current `metadata.generation`, as
required by the [Gateway API status contract](https://gateway-api.sigs.k8s.io/docs/concepts/troubleshooting/).
The reviewed listener uses HTTPS/443 and `*.DOMAIN` (or the exact operation
hostname), admits HTTPRoute and selects namespaces with exactly
`matchLabels: {rivet.dev/qualification-route: "true"}`. Storage must use
`pd.csi.storage.gke.io` with Delete reclaim. Node metrics must be complete,
nonempty and fresh under the approved policy's `metricsMaxAgeSeconds`.
Provision these prerequisites once through the separately reviewed setup; the
fixture diagnoses failures but never repairs the shared Gateway/certificate,
storage class, metrics service or IAM automatically. No setup failure permits
replaying uncertain writes, extending the operation clock or silently starting
another environment.

`qualification/provider-entry.mjs` owns preparation, actual ordinary-upgrade and
autoscaling probes, phase receipts and settlement. It reuses the shared release
runner and accepted-work/recording probes. Provider probes use public trusted
HTTPS through the fixed Gateway; port forwarding cannot become provider evidence.
Positive NEG health, working UI-gate and workflow Bearer authentication, and the
exact predecessor's seven ready owners precede the one-time synthetic seed.
Bootstrap first creates the exact chart proxy Service with fresh-namespace Helm
ownership, then its HTTPRoute and health policy. Once GKE advertises the Service's
port-80 NEG in one staging zone, Helm adopts that Service and installs the
application. Waiting for this registration before creating proxy Pods lets GKE
inject their readiness gates. By default, [GKE creates standalone NEGs in zones
that already have cluster nodes](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/standalone-neg).
Waiting for two zones at this point could stall a quiet cluster, since the
hard-spread execution Pods that need a second zone would not yet exist.

Before public sign-in or synthetic writes, the existing frontend readiness check
requires the **same Service UID and NEG** in at least two distinct zones of the
staging region, as well as fresh positive health for the actual proxy endpoints.
The two advertised zones do not imply two serving proxies when the configured
compact floor is one. Bootstrap uses the ordinary application workloads and the
existing frontend deadline. It provisions no placeholder Pods and adds no
separate wait or quota allowance.

Fixture setup and proxy-handoff preflight share the same Deployment-availability
and regional endpoint-health checks in `lib/gke-proxy-health.mjs`. Pod `Ready`
alone does not complete setup: the proxy Deployment must observe its current
generation, update its desired replicas and report the required available floor.
This honors its configured `minReadySeconds` through Kubernetes status, without
adding a separate sleep. Setup polls within its existing proof/operation deadline;
normal startup settling does not fail the test immediately. Deadline errors retain
the specific unmet condition. Preflight and handoff waits also identify missing
availability, Pod/NEG readiness, node/zone spread or backend health instead of
reporting every failure as missing two-zone placement. Ownership and protected
shutdown checks retain their existing fences.

While a newly created bridge is coming up, its regional backend can report a
shorter request timeout than its GCPBackendPolicy requests. Only the bridge
readiness check waits for that setting to reach the protected request duration.
It uses the existing deadline and leaves the public route on the original
proxies if the policy never takes effect. A short timeout on the serving
backend or during the final traffic-switch check still fails immediately.

Regional Gateways can attach an empty additional zone while the Service NEG
annotation lists only active zones. Backend discovery requires every advertised
group and permits additional groups only for the same NEG, project and region.
It rejects duplicate/foreign groups and reads health from every actual attached
group. The current proxy endpoints and required healthy zone floor must still
pass; an empty extra zone cannot substitute for a healthy expected endpoint.

The fixture trusts that approved Gateway's forwarded HTTPS host/protocol so
OAuth redirects and Secure cookies retain the public origin. Restrict edge access
to the shared Gateway in the dedicated cluster/network setup; no extra public
Service/Ingress, arbitrary forwarded host or production DNS is introduced.

The fixture copies only installed chart resource requests/limits, drain/probe
timings, rollout stabilization, connection budgets, admission limits and restore
claim size. It never copies production env, saved data, credentials or CAS guards.
Dependency PostgreSQL/MinIO use reviewed digest-pinned images and new CSI claims.
Long-running provider checks keep the actual stabilization/withdrawal intervals;
they are not the accelerated local test. Upgrade and autoscaling have independent
public workflow/web observers; any failed window stays failed.
Each protected phase is bounded by the original operation deadline, not a shorter
arbitrary per-phase timer that cuts off valid real stabilization windows. Settlement
has at most the remaining Actions allowance (one hour); the independent janitor
remains responsible if the runner/job disappears before settlement completes.

Seed HTTP, explicit conflict probes, recording replay and WebSocket actions share
the fixture's authenticated adapter/headers. Phase processes obtain a fresh
web-app session through real dummy OAuth, never repeat seed writes or forge a
session cookie. The shared browser journey checks the exact approved HTTPS origin
and one actual `action.completed` message; local intercepted-browser coverage is
only a fixture-contract check, not evidence of GKE/TLS readiness.

The qualified runner must be an **ephemeral Pod in the dedicated staging cluster**,
labelled `rivet.dev/qualification-runner=true`, with Downward API `POD_NAME` and
`POD_UID`. A GitHub-hosted coordinator uses that Pod; a desktop/VM cannot execute the provider phases directly. It must have
a private persistent operation store, the exact clean candidate checkout and
immutable Yarn install, native Helm/kubectl, OpenSSL, browser dependencies and
staging-only credentials. Every CLI command validates the staging kube-system
UID, including probes using the inherited transport. Neither a context name nor
a default kubeconfig establishes isolation.

An operation's ConfigMap in the pre-existing control namespace freezes its input
hash, CREATE nonce, namespace UID, runner Pod UID, phase/process intents, cleanup
owner and cumulative inventory. The independent janitor publishes fresh health
bound to its Pod UID and approved driver digest. Missing/stale health or a
different driver prevents paid preparation. Registry updates use resourceVersion
CAS without retries. A paused owner blocks takeover until that exact Pod is gone.

At expiry the janitor closes admission, requests normal deletion of only that
exact ephemeral runner Pod and observes its actual absence. It then settles
nonce-bound remote CPU fixtures and uses the supported retirement CLI to drain
accepted API/background work without aborting it. It stops the per-run controller,
removes only the per-run HTTPRoute, and deletes only the nonce/UID-bound namespace.
The shared Gateway/listener, certificate, cluster, network and administrative
identities are never deletion targets.

Cleanup records PVC/PV/CSI disk and Service NEG immutable identities plus Gateway
backend/health-check children linked through those exact NEGs. Only Kubernetes/
GKE controllers delete provider resources; the janitor's Compute IAM is read-only.
Verification observes each recorded identity absent. Pending CSI creation,
incomplete NEG status, pre-existing children, failed cloud reads, changed UIDs,
unknown retirement or unacknowledged DELETE block cleanup. Missing acknowledgement
never authorizes another write. A lost namespace CREATE can be inspected through
its already-recorded unique nonce; a name/prefix alone is never ownership.

Cleanup reconciliation keeps historical identities separate from current targets.
A replaced autoscaler Deployment stays in inventory history, but only the freshly
observed, inventoried current UID may receive the conditional stop patch. The
janitor claims cleanup once per pass; settlement and post-deletion verification
use that same ownership boundary.

Before withdrawing routes, cleanup records a complete edge inventory and the
exact `retiringNegIds`. GKE may then remove those already-recorded backends and
health checks while API owners drain. That disappearance is expected, not an
incomplete-creation failure; their identities remain in the cumulative inventory.
A new NEG identity still requires full backend/health-check discovery, and failed
provider reads or incomplete aggregated results still block cleanup.
This includes HTTP-200 lists with `unreachables`, pagination or any warning other
than `NO_RESULTS_ON_PAGE` (see the [Compute aggregated-list contract](https://cloud.google.com/compute/docs/reference/rest/v1/backendServices/aggregatedList)).
Listing a backend name is not ownership: its fresh GET must retain the listed
numeric ID, NEG bindings and health-check references before any child is recorded.
A replacement or relationship change requires a new complete observation, never
an inferred successful inventory or a modifying retry.

Normal HPA completion and expiry cleanup share one cooperative fixture-stop
command. It validates the Pod UID at the caller and the process start ticks plus
nonce-bearing command before writing that fixture's stop file. An absent/exited
process or a reused PID means the original fixture ended; no stop file is written
for the replacement. A live matching incarnation with the wrong nonce still blocks.
This settlement evidence never turns a lost/failed exec acknowledgement into a
passed qualification; the normal HPA probe still requires its own successful result.

`settling` becomes `settled` atomically with the final complete inventory, after
accepted work has drained. A failed final read cannot authorize namespace deletion.
Migration/test Jobs must have a terminal Complete/Failed condition and no live
Job-owned Pods. A zero `status.active` value alone is not completion: it can also
mean the Job has not started, or its controller status has not caught up.
Verification waits for the namespace itself to disappear before checking retained
resource histories; an empty inventory never overrides a live namespace. A known
namespace disappearing without this operation's recorded deletion intent is an
unexpected outcome requiring inspection, not proof of successful cleanup.

Normal completion invokes the same cleanup code. A failed operation retains its
private lock and diagnostics for explicit recovery even if cleanup later succeeds.
Expiry does not invent a pass, reset the deadline, or release an operation lock.
The reusable infrastructure and idle janitor continue to cost money after run
cleanup; namespace cleanup is not a claim of zero staging spend.

### Render-only setup

First separately approve/provision a **dedicated** reusable cluster with metrics,
CSI Delete-reclaim storage, sufficient node autoscaling in at least two zones,
a shared Gateway accepting only labelled qualification namespaces,
trusted TLS for a dedicated fixed `hostname` (or wildcard per-operation DNS), dedicated runner/control namespaces,
and Workload Identity. Do not reuse historical resources implicitly.
Preserve the runner's private operation store on separately approved persistent
storage; browser traces/reports are directed there, not public Actions artifacts.
Expiry takeover also requires the runner's original node UID to remain Ready:
an API Pod disappearing during an unknown-node event is not process-exit proof.

Supply a private JSON settings file with `protocol:1`, `mode:"reusable-cluster"`,
`projectId`, `projectNumber`, exact `clusterUid`/`clusterServer`/`context`,
`gatewayUid`/`gatewayNamespace`/`gatewayName`, `controlNamespace`, `runnerNamespace`,
`storageClassName`, `domain`, nonempty narrow `trustedClients` CIDRs (never `/0`),
and digest-pinned `postgresImage`/`objectStorageImage`.
For private images, optionally supply `registrySecret:{name,uid}` pointing to an
explicit staging-only dockerconfigjson Secret in the runner namespace. Preparation
verifies its immutable UID and copies only that registry credential into the new
namespace; the original is never cleanup-owned. GitHub/production tokens are not
substituted, and a missing image-pull permission must fail rather than fall back.
On retained preparation, the application copy's UID is checked and changed
credential bytes are refreshed from that same approved source with a conditional
update. An unchanged copy is read only. Replacement source/target UIDs stop the
operation; application and database secrets are never regenerated during reuse.

```text
yarn node deploy/studio-server/scripts/package-reusable-staging.mjs SETTINGS_JSON NEW_OUTPUT_DIRECTORY API_IMAGE_AT_DIGEST JANITOR_GSA_EMAIL
```

The command refuses an existing output directory. Review `janitor.yaml` and the
package hashes before a separate installation action. It renders a singleton
Recreate janitor Deployment, immutable code/settings ConfigMap, health ConfigMap,
ServiceAccount and narrow resource-type RBAC. Namespace/Pod delete privileges are
cluster-scoped: Kubernetes RBAC cannot restrict them to name prefixes. This is why
the dedicated cluster, exact UID guards and separate approval are mandatory.
The janitor GSA must be staging-project-only with Compute read permission and the
explicit Workload Identity binding; the packager neither grants IAM nor changes
quota/billing. Runner RBAC is a separate reviewed installation capability: it
needs namespace creation, fixture/Helm CRUD and exec only in this isolated cluster.
It also needs read-only access to the exact shared Gateway, the selected
`storage.k8s.io` StorageClass and `metrics.k8s.io` node metrics for preflight.
The independent janitor does not gain those additional runner capabilities.

Install the driver read-only outside checkout and pin its returned digest in the
protected workflow configuration. Create the immutable code/settings ConfigMap
without `--save-config` and verify it before applying the Deployment.
`armExpiry` refuses an older janitor digest. Preserve its operation registries
across janitor replacement. Replacing janitor code/its immutable ConfigMap requires
an explicit idle, reviewed installation update—not an operation cleanup action.

## Local verification and activation boundary

Committing this implementation does not activate the workflow or grant a cloud
budget. Before the first provider run, publish a reviewed candidate through normal
CI, verify its exact installed predecessor, and separately approve/install the
reusable infrastructure, matching driver/janitor, runner access and idle/test
budgets. A historical operation's allowance does not authorize a new operation.
Production deployment and first developer-overlap adoption remain separate
approval boundaries after the relevant provider evidence passes.

```text
yarn node --test deploy/studio-server/scripts/runtime-qualification-execution.test.mjs deploy/studio-server/scripts/runtime-qualification-publication.test.mjs
yarn node --test deploy/studio-server/scripts/reusable-staging.test.mjs
yarn node --test deploy/studio-server/scripts/provider-overlap.test.mjs
yarn node --test deploy/studio-server/scripts/reusable-staging-transport.test.mjs

# Headless, intercepted local fixture; no staging domain or cloud access needed:
# Set PLAYWRIGHT_HEADLESS=1 and PLAYWRIGHT_SLOW_MO=0, then:
yarn studio-server:ui:observe runtime-control-fixture-contract.spec.ts
yarn node scripts/checks/check-ci-workflows.mjs
```

Before paid overlap preparation, also run the synthetic bundle fixture against
an explicitly selected current API image (digest or full local image ID):

```text
RIVET_HOUSEKEEPING_TEST_IMAGE=API_IMAGE_AT_DIGEST yarn node deploy/studio-server/scripts/verify-housekeeping-managed.mjs --provider-fixture
```

This uses disposable local PostgreSQL/MinIO and the real HTTP upload/conversion,
publication and bundle-export routes, then checks housekeeping handover and restore
journal preservation. The helper is bundled from this checkout and sent through
local Docker stdin; no code is uploaded to GCP. The option rejects mutable image
tags and never pulls an image implicitly. The historical default-image smoke
without this option remains available, but cannot validate current release/schema
behavior.

The process-stop regression executes real `/proc` checks on Linux. On Windows,
set `RIVET_STAGING_PROCESS_TEST_IMAGE` to a reviewed cached Alpine-compatible image
ID to run it in a disposable `--network none --pull never` container; without it,
that one Linux test is explicitly skipped. The check covers exact stop, repeated
stop, exit, PID-incarnation mismatch and wrong-nonce refusal, not node scheduling.

These tests cover immutable admission, privacy, real CLI/child processes using
a local driver, late cancellation/expiry, receipt mutation, phase-specific
traffic/window validation, namespace replacement, cleanup ownership, credential
filtering, no replay and existing publication composition—not GKE execution.
If the local CLI fixture unexpectedly fails its upgrade, the test revalidates
its own synthetic receipt against its frozen operation to identify the failing
assertion. This diagnostic reads no hosted receipts and cannot rerun a phase.
Existing real local seven-pod/browser evidence is separate in
[runtime qualification](runtime-ha-qualification.md).

To activate: review the generated package/manifests, approve shared infrastructure,
runner/IAM and idle/test budgets, install and verify the independent janitor, then
run a separately approved isolated GKE window. Nothing in the local implementation
or tests applies those manifests, enables the workflow or qualifies a release.

### Shared-project staging access

A staging cluster in the production GCP project additionally requires the checked
`productionExclusion` binding and `sharedProjectAccess`. The latter names the
existing CI `coordinatorServiceAccount`, the staging-only `actorServiceAccount`
and its bounded `workloadServiceAccounts` allowlist. The package generates native
admission policies and namespace roles from those settings. Hosted preparation
refuses missing, modified or ill-typed policies before making preparation writes.
Autopilot-added selector exclusions are accepted only for its managed namespaces;
excluding a staging, production or arbitrary user namespace is rejected. See the
[staging migration plan](staging-project-migration-plan.md) for provisioning and
cutover gates.
