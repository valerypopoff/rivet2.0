# A reliable CI and staging release path

Investigation history, with current-status pointers updated December 10, 2026.
The original baseline was develop `893222b6f` and main `43ec168d1`; those are
historical sources, not the current release selection. This document does not
record that the full plan or the next rollout has passed.

The current next action is the
[December 10 browser qualification simplification plan](ci-scheduler-isolation-plan.md#december-10-browser-qualification-simplification-plan).
At audited source `c5b9bc9f6`, staging run `48473691681/1` failed during browser
startup before candidate installation. The reusable gate did not provide the
optional authentication method, so its fresh browser reached the login page.
The adjacent audit found status-only session validation, incomplete cleanup
joining/error preservation and an action-readiness deadline gap. The plan
consolidates authentication and cleanup using existing owners and adds connected
real-authentication/browser coverage to the existing local lanes. The implementation and focused local
regressions are complete; the clean final-source profile records its own result. This update starts
no cloud operation and does not establish release qualification.
Earlier implementation and validation statuses below are historical.

The current checkpoint is at the top of the
[governing plan](ci-scheduler-isolation-plan.md). Its current
[R6.6 refactor plan](ci-scheduler-isolation-plan.md#r66-controller-availability-and-independent-recovery-refactor)
addresses staging actor preemption and independent recovery. Main
`48005317381/1` passed at source `4fa4e2d1`; staging `48014935829/1` then failed
during predecessor installation when a system-critical DNS Pod preempted the
actor. Admission closed and production was skipped. The refactor is being implemented
locally and is not qualified; staging reusability is unconfirmed. Earlier checkpoint details
below are historical where they differ from R6.6. The planning request starts
no retry, reset or production operation.
The adjacent audit in R6.6 adds explicit previous-owner exit proof, inherited
observation bounds, durable receipt bodies, packaged janitor capabilities and
complete terminal/admission handoff. Eight local controls reproduced current
gaps or disproved plan assumptions; none establishes an implemented repair.
The holistic reassessment narrows the first delivery to registered actor-loss
recovery, orders the local proof before live placement work, and specifies the
final CI validation/promotion join. Placement remains a separately admitted
mitigation. General phase archival and new recovery infrastructure are deferred;
the versioned ownership, terminal handoff and original cleanup bound remain required.

Source `d9717eaf7` passed the
required final committed-source local profile, both develop workflows, main
Build and the ordinary full Build Images `47875777921/1`. Its full HA/browser,
compact retained lifecycle, recovery and cleanup artifacts were independently
validated. The missing `gate.pods()` boundary and adjacent release-identity,
partial-setup, peer-cleanup and deadline defects are covered by the required
local regressions and the successful authoritative run.

The original interrupted production rollout cleanup is now complete. After
Google's delayed deletion of its backend, health check and three NEGs, the
repaired private procedure passed 107 local tests and fresh read-only admission.
The separately approved ten-minute final cleanup restored the HPA and removed
the temporary access policy and old cloud fence. Execution and independent
read-only closure verification finished in 4m42s. All original recording hashes
and the unchanged production installation were verified; normal autoscaling
has legitimately reused the completed shared journal. This closes recovery,
not release qualification: the original failed rollout remains unqualified and
no new deployment started. R6.4 step 5 retains the network/observer recurrence
repairs and required gates before another production attempt. The current
implementation/validation order is recorded in R6.5 of the governing plan.
The bridge now derives narrowly owned permissions from actual upstream Services;
new observer evidence is persisted per original request, and failed controllers
must stop/join that observer. Local tests are separate from final committed-source
CI and the new staging qualification; no production deployment is authorized.

The separately approved legacy staging recovery for `47573970450/1` completed
in 15m27s on December 7. Independent closure verified namespace/provider cleanup,
original lock/record removal, preserved production and shared resources, and
staging reusability. The catalog reader repair passes 30 tests and a live read.
The exact successful main release packet is prepared and its specific approval,
full preflight and installation adoption passed. The single approved staging
qualification `47896587324/1`, using main build `47875777921/1` with production
disabled, passed together with publication and independent artifact/live-state
validation. Its qualified manifest is
`sha256:fd1b63ba8e59f45efa08f216c69aacbd286fef26adce912bc7e732ed75620342`.
The result records 3,480 traffic samples, zero failed requests, 15 completed
continuity requests with recording/no-duplicate checks, and settled accepted
work. Staging is verified clean and idle; its nine Pods are Ready, the runner,
temporary handoff Kubernetes resources and cloud lock are absent, and both
admission controls are closed. Production's original manifest and six healthy
Pods were unchanged before production dispatch. The user approved the exact
protected continuation; production run `47910709742/1` selected
`47896587324` but stopped before backup/rollout: the frozen private backup
adapter embeds schema 23 while the installed and candidate databases use
schema 25. The extra migration checksums match the approved definitions.
The adapter-only repair then passed a real schema-25, 138 MB dump/restore and
was published as a new immutable private installation without changing service
images or settings. Protected read-only preflight `47913573094/1` passed; its
data-access, adapter identity and coordination closure receipts were verified.
The failed attempt's exact fence was closed after proving unchanged production.
The user-authorized apply `47914746225/1` then passed fresh preflight and the
real 118 MB production backup/restore, but failed on a Google API connection
timeout during proxy handoff. Both proxy pools are healthy and public traffic
is served through the retained temporary pool; the original application manifest
and backend/execution owners remain. Preserve the exact original handoff journal,
checkpoint and six resource identities, and review its documented recovery path;
do not clear its fence, delete the serving pool or start another fresh attempt.
The subsequent read-only recovery review confirmed healthy proxy pools but
identified a real installation-network gap: the production NetworkPolicy admits
`instance=rivet`, whereas the temporary bridge owns a different instance label.
Matched probes reached API/web from the original proxy in about 31 ms and timed
out connecting from the bridge. Public readiness checks execution, so it did not
establish API/web availability. This explains the recording-check timeouts;
there is no evidence here of a slow database query or a fixable auth-header gap.
An independent acceptance blocker remains: GitHub terminated the original
observer, and its durable evidence has no terminal response acknowledgement.
Per-request events lived outside the archived deployment artifact tree.
The reassessment found a safe read-only route through the unchanged original
proxy: the full original fixture listing contains 373 succeeded recordings with
373 unique correlations, including 15 recorded runs of at least five minutes.
All three original API/execution owners reported zero active runs. These are
metadata and point-in-time execution observations, not downloaded recording
contents or proof that the original callers received responses. The temporary
tunnel closed; the original journal, Helm release and cloud fence are unchanged.
The governing plan puts those read-only proofs before a reviewed, exact-operation
temporary NetworkPolicy and public-access/persistence verification. If original
response proof remains unavailable, its safe default is
reviewed pre-template handoff restoration to the original serving release;
ordinary forward resume cannot silently waive the missing acceptance gate.
The subsequently approved narrow NetworkPolicy repair is now applied. Public
home/API reads and a headless authenticated workflow-library check passed;
the original 373 recording statuses are unchanged. Only that additional policy
and the original operation's claim/release lease were written; no application
deployment or route change occurred. Keep the policy while the bridge serves.
The original rollout remains incomplete at `preflight`; no handoff unwind or
new deployment has run. The governing checkpoint records the identities,
evidence and remaining recovery checks. Its delivery queue and
phase-6 instructions now explicitly prohibit dispatching the normal production
continuation over this unfinished operation.
The operation-specific pre-template recovery procedure is prepared and tested
locally in `artifacts/schema25-adapter-repair-47910709742-20261208/recovery/`;
see its `OPERATOR-REVIEW.private.md` and the governing plan's R6.4 step 4.
It defaults to offline mode, pins code plus original resource identities, and
has no deployment/template or recording-deletion operation. Proposed recovery
returns traffic to the original release, drains the owned bridge, restores the
original HPA/policy and removes the temporary access permission last. It retains
the synthetic project and all original recordings, unpublishing only its endpoint.
That proposed write scope still needs separate approval and fresh live admission.
The bounded local suite is not production execution or a live GKE qualification;
the failed original release cannot become qualified through this restoration.
The subsequent preparation audit reproduces six concrete gaps and closes them
with a 56-test local suite, including a connected orchestrator/wire/IO test.
It removes the false inference of zero active runs from recordings, discovers
owned Pods despite selector drift, rechecks ownership after deletion intent,
strictly bounds approval/input handling and compares routes semantically.
The packet also verifies real API response shape and saved web authorization
behavior. No production request, write or deployment was made by this audit.
The subsequent authorized live read-only admission did make production reads,
but no mutations. It is blocked: the original synthetic workflow row is absent
by both original ID and path. Its 373 succeeded recordings still exist, and all
373 files freshly match the preserved hashes; source/public and bridge health
passed, and the journal is unchanged. The procedure must be reviewed for this
absent-fixture state before execution, without recreating or replaying anything.
The Windows-only credential bootstrap correction passes the 59-test local suite.
See `recovery/ADMISSION-REPORT.private.md` under the existing private packet.
The absent-project recovery revision is now implemented and passes 77 local
tests, including real PostgreSQL and the connected HTTP recovery flow. It has
no application mutation capability. It rechecks the original project, path,
endpoint and live-publication absence through the unchanged backend, preserves
all recordings and stops on reuse or uncertain results. Production was not
accessed while making this revision. The new packet still needs fresh read-only
admission and separate execution approval; neither local success nor the prior
failed admission qualifies the release or authorizes cleanup.
Fresh read-only admission for packet
`7ff159cb5d743c7278af8204982b5cc8c22038dca4c78398341cc25cf04186c8`
has now passed (`2026-12-07T22:05:05.367Z`). Absence, all original recording
files, source/public health, original bindings and unchanged journal were
verified. The reviewed recovery is ready for explicit bounded execution
approval. No production mutation, handoff/drain or new deployment occurred;
the original qualification remains failed. See the governing plan and
`recovery/ABSENT-ADMISSION-PASSED.private.md` for the bound receipt.
The approved recovery subsequently restored the original public route and backend
policy but stopped before any bridge deletion at `2026-12-07T22:17:40Z`, 10m59s
into its 20-minute window. A Kubernetes API connection timeout interrupted the
read-only bridge activity observation. Production home/API/browser health and
all 373 original recording files passed independent checks afterward. Bridge
resources, temporary HPA floor and the original fence remain; cleanup is not
complete. Preserve that partial state and diagnose the read/connection boundary
before another explicitly bounded same-operation resume. Do not start a new
deployment or present this partial restoration as release qualification.
The subsequent read-only investigation found a persistent established
bridge-to-original-API connection, with the same socket pair across two samples;
its request type and owner remain unknown. All 36 bounded diagnostics passed,
including native API reads and kubectl exec; the earlier timeout's underlying
cause is unproved. The journal stayed unchanged and public health passed.
The local procedure now separates source health from bridge counters, resets
stability after a classified read failure, bounds read re-observation without
retrying writes, preserves per-Pod/failing-hop evidence and reserves cleanup
time before deletion. A tooling-only continuation retains the original plan's
scope and journal identity while requiring new approval. See R6.4 in the
governing plan for validation and the next gate: the unidentified stream must
close or receive an individually reviewed disposition before fresh admission.
No production changes, forced connection closure or recovery retry occurred.
The next read-only step is also complete: all 373 original recording files were
decoded, their metadata byte counts and original identities checked, and their
full stored input/output and unique request IDs verified, including all 15
five-minute runs. The receipt is preserved in the original private cloud
operation. Fresh execution counters were zero and the original Helm release and
journal phase are unchanged. The lost observer's caller-side acknowledgements
remain unavailable, so this data verification does not make the interrupted
rollout qualified or authorize resuming templates.
Build, staging and publication were skipped. Require successful deployment,
application acceptance, closure and independent production verification before
declaring completion. No new staging run is needed and no failed build is
release eligible. See the governing checkpoint for receipts and timestamps.

The active delivery route is the [writer-settlement delivery queue](ci-scheduler-isolation-plan.md#r6-return-to-the-existing-delivery-gates-without-a-false-shortcut).
The following records the earlier checkpoint for investigation history:

The earlier writer-settlement investigation was
inside phase 4 of the existing six-phase plan. Main is at
`d145a5af6a7bb5cd64a40e4302d2944f7454c3c6`. Its local and develop gates,
main's general Build, all seven browser shards and the HA host-dependency
preparation passed. Main Build Images `47811980436/1` failed in the compact
recovery's pre-drain data comparison; promotion was blocked. Its diagnostic
preserved the assertion and zero DELETE attempts, but not the specific data
delta. Background maintenance is a plausible cause, not an identified writer.

The subsequent develop delivery `1d597390f` passed general Build but failed
Verify Studio Server `47837384608/1`: backend drainage closed the evidence
owner before accepted deferred recording work completed. The existing test
reproduced it locally. The governing queue now requires restoring that join
ordering and adding the omitted complete lifecycle unit files to the required
local Linux profile before another delivery. Main has not advanced.

The bounded writer-settlement refactor is implemented locally at `67fc0b5d6`,
including the subsequently identified event-completion, cancellation and frozen
owner gaps. The required clean profile passed with real PostgreSQL/MinIO,
the compiled Linux process and all 101 selected browser cases; owned cleanup
was independently verified. The final-source non-root Alpine actor build also
passed all 50 packaged tests. Follow the governing queue for exact evidence.
The remaining delivery route is green develop → ordinary authoritative main →
staging disposition and qualification → protected production continuation.
Old-image diagnostics cannot validate this changed server and are not an extra
planned gate. The user has resumed the plan: finalize and validate the delivery
commit, require green develop, then obtain one authoritative main qualification.
No new CI or deployment had started at this checkpoint. Staging and production
retain their later evidence and approval requirements.

The plan reassessment required evidence before changing the server: overlap
deployments already have a supervisor-owned housekeeping release. Held-write
controls then demonstrated the missing joins in the shared API path. It rejects the
assumption that a refreshed approval can replace a plan bound into an existing
journal. New automatic reset evidence must follow authorized preparation;
legacy or changed evidence remains an inspected recovery case. These changes
keep the repair within existing lifecycle and approval mechanisms.

The earlier matched pass `47782267181/1` remains useful evidence for its own
inputs and is still `releaseEligible=false`; it does not close the new main
failure. Details below are historical unless the current queue retains them.

The [six-hour failure coverage audit](ci-scheduler-isolation-plan.md#six-hour-failed-workflow-coverage-audit-december-7)
confirmed five failed workflows with six independent failure boundaries.
That audit is historical. Later work reproduced the actual outbox/barrier
failure class and added frozen-owner and original-error/lost-reply regressions.
The exact changed item in the historical main artifact remains unidentified;
do not claim that local coverage proves its identity or qualifies the complete
Kubernetes deployment. The current queue owns the remaining qualification.

The follow-up diagnostic repair now propagates the original recovery error and
records separate DELETE attempts/acknowledgements and bounded ownership state.
Seven tests exercise the complete helper through its actual journal and reset
engine with a synthetic Kubernetes transport; the old error-preservation
controls fail before repair. A separate disposable PostgreSQL/MinIO probe of
the exact failed-build API image passes idle execution retirement. These are
useful local results, not a reproduction of the original mixed-version failure.
The governing queue separates that historical gap from the later matched pass
and the still-required authoritative main qualification.

Fresh-candidate recovery diagnostic `47776459516/1` passed with the original
candidate, one DELETE, accepted-work settlement and four-node cleanup. It did
not reproduce the historical failure. The recovery workflow selection now
routes through the existing unpublished actor and compact mixed-version
lifecycle to cover the missing prior state and runtime. This reuses one engine
and keeps normal full-pilot/publication admission intact; it is not a new release
approval. The matched pass at `e93ee832a` took 14m39s under the unchanged
15-minute diagnostic cap; record that narrow margin before planning any further
diagnostic. Main retains its existing 25-minute actor limit. Do not repeat the
focused run merely to seek an unavailable historical cause.

## Earlier investigation status (historical)

Earlier next work after main `47709275630/1` failed deletion-outbox ownership:
[the six-phase release plan](ci-scheduler-isolation-plan.md#holistic-direction-reach-a-trustworthy-ci-result-without-widening-the-repair)
is authoritative, with the local repair and adjacent-case regression matrix
in its [main follow-up](ci-scheduler-isolation-plan.md#main-follow-up-deletion-outbox-ownership-before-history-capture).
The holistic reassessment keeps the default fix in qualification tooling and
the existing history journal, adds an explicit outbox-key handoff check, and
requires actual source-compatibility admission before selecting old images.
Representative local producer cases replace a broad maintenance campaign.
Implementation is now local, including a refactor that makes one validated
ownership projection feed the history handoff. In the adjacent seal audit,
inherited proof remains trusted, while the
successor must capture its own additions before deleting live references.
The three-owner real-store regression caught and verified this distinction.
The initial local gates passed, but focused run `47715872927/1` then failed
at source import before recovery: a new built-workspace dependency was hidden
by the warm local checkout. The bounded fix and cold-source/native gates are
recorded in the same plan. Replacement `47716666940/1` passed focused recovery,
with verified settlement and removal of all four Kind nodes. Develop/main
delivery remains separate from the completed clean-local verification subplan.
The reusable command, real Docker lifecycle regressions and complete clean
source/native run passed; the governing plan records the evidence;
no hosted operation has started. The
[holistic assessment and specialist research](ci-retained-recovery-boundary-plan.md#holistic-assessment-and-specialist-guidance)
separate the actual release blockers from broader audit findings.

Phases 1–3 are complete. Phase 4's original local/focused recovery gates and
develop delivery passed, but gate 3 was reopened after main `f7c473755` failed
before its first history capture. The outbox validator requires current or
previously captured references, while legitimate producers also queue retired
and never-attached objects. The exact rejected entry's producer is unknown
because the failure artifact omits its identity/reason/state. The prior
PDB/Helm setup repair passed in `47698256145`; the retained-row repair in
`da6b008aa` passed `47701810436/1`. Those focused results do not cover the new
state, and no failed main build is a release selection.

The original implemented batch is a producer/reader/handoff repair using
the existing authority model, with a faithful local PostgreSQL/MinIO case
and one focused CI observation. Cover the full main lifecycle as well as the
focused and provider callers. Preserve the Alpine fix and test it in the
existing final image build. Broader state-machine and retention work is
conditional follow-up; a general lineage redesign is not a prerequisite.
Do not weaken ownership, remove retained history or waive full qualification.

After the local/focused gates, require develop's checks and one authoritative
main qualification. Then inspect/recover actual staging and use the existing
staging qualification/publication followed by protected production-only
continuation. No new workflow, repeated full pilot or production architecture
change is part of this repair.

The bounded journal handoff and three-owner real-store regression are
implemented. Full local source/native, TypeScript, style, security and non-root
Alpine checks passed. The focused CI result also passed, with original-work
settlement, one namespace DELETE and all four Kind containers independently
verified removed. No new hosted operation has begun. Older implementation records below retain useful
evidence but do not compete with the current six-phase priorities.

Develop follow-up: `2639461d8` passed `Build` `47703216185/1` and 20 Studio
Server jobs, including the new real-store regression. The last deployment
contract job timed out in an obsolete Linux `ps` mock after the production
observer moved to `/proc`. The corrected `d16f98659` then passed all 23 Studio
Server jobs in `47706957610/1` and all 17 Build jobs in `47706957596/1`. The
[same governing plan](ci-scheduler-isolation-plan.md#develop-follow-up-process-observer-fixture-isolation)
records the narrow fixture repair and verified develop gate. The subsequent
main `Build Images` `47709275630/1` passed upgrade/handoff and browser phases,
then failed cleanup ownership; accepted work and disposable-cluster removal
were confirmed separately. Verified idle/reuse/recovery did not complete.
The governing follow-up first requires a real-store reproduction and the
bounded ownership/diagnostic repair, then an enhanced existing focused case
before another authoritative main attempt. No new campaign or timeout
increase is needed, and no hosted operation has begun.

## Historical work plan after the browser reassessment

Reassessed against `030981e1d`, December 6. This sequence has itself been
superseded by the six-phase plan linked above. Historical results remain
evidence, not instructions to repeat completed work. It does not authorize
a qualification dispatch, reset or deployment.

**Objective:** resolve or properly investigate the post-save Server Run failure,
enforce useful prerequisites, then obtain one authoritative connected proof.
Keep the existing operator and qualification engine. No global failure registry,
new approval service, general benchmark campaign or blanket extra Kind runs.

The independent idle/recovery checks passed with one frozen application release.
The initial fast browser case used real debugger/session/processor code but
substituted save, discovery and recording APIs; both labeled owners used the
same runtime. The later faithful Linux diagnostic reproduced the disabled Run
button and led to a failing local unit/browser regression and a client fix.
The current implementation/evidence section below records that result and the
approved one-time predecessor limitation and still-open authoritative qualification gate.

### 1. Prepare one attributable experiment

**Owners:** `scripts/ci/prepare-focused-retained.mjs`,
`deploy/studio-server/scripts/ci-retained-focused.mjs` and its
`lib/ha-browser-probe.mjs`, `lib/ha-browser-actions.mjs`,
`lib/ha-browser-transport.mjs`, `lib/ci-retained-diagnostics.mjs` helpers.

- Treat application build `47545042375/1` as an investigation candidate, not an
  assumed next production release. Before creating resources, verify its
  successful source/attempt, retained artifact hashes, available immutable
  images, actual predecessor chart, tooling compatibility and valid upgrade
  pair. The later hosted preflight must independently match live production.
- Freeze the selected images, tooling SHA, chart/configuration and runtime/tool
  versions. Reuse application images for a tooling-only fix. A confirmed
  application defect requires the normal application build. If the selected SHA
  changes through a fix or merge, respect the existing evidence binding; similar
  code does not authorize relabeling an old proof or retagging an actor.
- Keep results in CI artifacts and the existing handoff. A documentation update
  need not select a new tooling release when an already qualified publication
  remains usable. Do not promise reuse when the actual source/run contract changed.
- Keep unobserved historical details unknown. The current reproduction identifies
  an idle-discovery defect; it does not establish every earlier failure's cause.
  The historical source location identifies the later
  Run click despite the old Resume phase label. Add only missing bounded
  observations: save/read-back, owner discovery and session readiness, button
  visibility/enabled/pointer state, outgoing Run, server acceptance and terminal
  result. Distinguish these failures before assigning a cause.
- Capture evidence before teardown. Public reports contain fixed states, counts,
  timings and safe source locations. Reuse existing private correlations without
  publishing capabilities, credentials, bodies or arbitrary DOM/log contents.
  An observation failure must not replace the original failure.

**Exit:** immutable inputs are available and verified; one focused experiment
has a concrete question and captures the observations needed to answer it.

### 2. Exercise the real browser boundary and fix only demonstrated defects

**Owners:** `ci-retained-focused.mjs`, `ci-retained-lifecycle.mjs` and
`lib/ha-browser-probe.mjs` under `deploy/studio-server/scripts/`, plus
`.github/workflows/studio-server-retained-budget-pilot.yml`.
Fast regressions stay in existing `ha-browser-*.test.mjs` suites,
`packages/node/test/fixtures/retainedExecutor.ts` and
`packages/studio-server-web/playwright-observe/retained-browser-run.spec.ts`.

1. Add an explicit browser diagnostic case to the existing runner/workflow.
   Reuse baseline installation, the real guarded upgrade, browser probe and
   cleanup. Extract the post-save portion for reuse by diagnostic and full paths;
   the full path must still execute its remaining acceptance checks. Do not copy
   the upgrade or introduce a flag that makes release checks optional.
2. Retain the actual predecessor dashboard/editor and authenticated context
   across the predecessor-to-candidate upgrade. Verify both browser build IDs
   and actual execution-owner identities. Use real save/discovery APIs and
   storage. Observe normal reconnect/session behavior without disabling it,
   forcing a click, reauthenticating or using a hidden run API. The sole approved
   exception is the exact legacy predecessor described below: its completed run,
   original durable recording and saved edit must be verified before one normal
   reload into the new build. Other predecessors and the pinned oldest-client
   proof retain the zero-reload contract.
3. Require one original accepted run, one Resume, its original snapshot output, then UI
   save with server read-back and one distinct post-save run on the replacement
   owner. Correlate both session/request identities, server acceptance and terminal
   outputs; a green node left from the first run is insufficient. Use the existing
   recording verifier and bounded read-back to confirm two complete stored
   recordings. Delayed visibility permits reads, not another execution.
   The edit happens after the Text node succeeded and the first run paused;
   expecting that accepted run to return the later edit would be a fixture bug.
4. End this diagnostic after execution proof and settlement. Playback, statistics
   and broader acceptance stay in full qualification. Record differences from
   the failed run and preserve relevant concurrent work. If changing traffic
   changes the result, investigate that difference with controlled schedules.
5. Inventory existing tests before adding variants. Cover only missing orders
   involving stale/delayed discovery, disconnect around readiness, save/handoff
   overlap, incidental sessions and uncertain sends. Use explicit barriers or
   bounded completion observations, not fixed sleeps or repeated trial runs.
6. Classify evidence: fix an editor/session defect in its owning code, a probe
   defect in the probe, or a fixture defect in the adapter. Add a regression that
   distinguishes the confirmed failure from success where the historical version
   can be exercised. Correct a proven expectation/order error within the original
   deadline; do not enlarge a timeout to conceal an unknown cause.

**Exit:** the faithful mixed-version case passes with confirmed settlement and
cleanup, and the failure has an evidence-based explanation. A host pass records
its toolchain substitutions and does not qualify packaged actor bytes.

If the faithful case and relevant controlled orders pass but old evidence cannot
establish a cause, stop repeating the diagnostic. Record the remaining uncertainty
and the specific new observation available only in the packaged connected run.
The existing review/handoff may permit **one** bounded connected observation.
Bind that decision to this investigation, failed attempt and frozen inputs, and
consume it in the existing durable dispatch intent before sending. A new
folder/run ID does not renew it. An uncertain send is observed under its original
identity. A repeated unexplained symptom stops the sequence again. This path
changes neither acceptance criteria nor deployment authorization.

### 3. Put admission at the correct boundary without multiplying work

**Owners:** the existing retained-budget pilot, HA-scenario and standalone
qualification-publication workflows; `scripts/ci/release-workflow-policy.mjs`,
`editor-test-shards.mjs`, `rollout-test-suites.mjs`, packet preparation and
`qualification-operator.mjs`. Use one admission validator with path-appropriate
inputs rather than separate rules in each caller.

Keep two stages of evidence separate: CI investigation uses its selected
diagnostic inputs and original GitHub run/artifact references. It cannot require
the prepared hosted-release packet, whose preparation already requires qualified
tooling. Only the later hosted attempt uses that approved packet. Share identity/
validation helpers without creating a dependency on future qualification.

| Work being started                     | Required evidence before execution                                                                                                                                                                |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Focused diagnostic                     | Applicable source/native checks, verified target/inputs, original work/cleanup budget. It must not require its own future success or an already qualified actor.                                  |
| Full manual pilot                      | Verified prerequisite/investigation reference, targeted browser success, resolved failure or the one-use reviewed evidence gap, and normal full-run inputs. Default `full` alone cannot start it. |
| Normal application/tooling publication | Existing source and verification DAG plus applicable incident evidence. Full published-actor, scan, lineage and cleanup contracts remain authoritative.                                           |
| Hosted release                         | Existing approved packet, staging disposition, capacity checks, exact qualification and protected preflight. Diagnostic reports cannot replace them.                                              |

- Keep source/probe checks before actor compilation and cheap metadata admission
  before expensive setup. Keep actor/image builds parallel after their existing
  prerequisites. Await the short browser result before cluster/disruption work,
  not the entire editor shard before compiling every image. Do not insert a web
  build into the eight-minute source-contract job.
- Normal verification already selects the fast browser regression: reuse its
  existing dependency when applicable. Manual/standalone paths need only the
  targeted check with correctly bound prebuilt assets, or the minimum required
  asset build with its cost measured. Do not run duplicate browser/source copies
  in one path or create a second changed-file classifier.
- Validate exact producer repository, source/run/attempt, allowlisted workflow/job,
  artifact integrity, tested input binding, purpose, success and settlement/
  cleanup. Missing, skipped, cancelled or wrong-scope evidence fails before its
  consumer starts. A caller-written JSON or green workflow name is insufficient.
  Single-release idle/recovery cannot certify mixed-version browser behavior.
- Bind retry/investigation state to the selected existing packet/handoff; do not
  scan unrelated GitHub failures or build a repository-wide failure latch. Full
  manual dispatch requires the verified reference, so omitting an optional
  `previous_failure` field is not a bypass. Normal first-time work must not be
  blocked by a different candidate's failed experiment. The reviewed one-use
  exception must use the existing guarded dispatch intent and original operation
  identity; it is not a caller-set boolean on an automatic publication workflow.
  A path lacking that durable binding cannot offer the exception. Required
  validation remains blocking even for explicitly reviewed experiments.
- Evidence supplies no authority: preserve the approved packet's release fields,
  spending/start window and production setting. Apply new admission only to new
  starts. Legacy observe/settle/guarded cleanup remains usable under its original
  contract; missing new evidence cannot prevent safe closure of old work.
- Keep protocol-zero diagnostics ineligible for release. Earlier unbound reports
  remain historical observations unless original trusted evidence establishes
  the required facts; do not manufacture fields retrospectively. Reuse idle/
  recovery results only under their actual input contract. Do not add a new
  transitive-content cache or blanket extra clusters before routine releases.

**Tests/exit:** reject wrong source/image/purpose/attempt, altered or expired
artifacts, failed/skipped/cancelled prerequisites, omitted admission, stale or
consumed evidence-gap decisions and uncertain dispatch replay. Prove the allowed
command starts exactly once. Preserve unrelated first-time work and legacy
closure. Workflow-policy tests must reject both missing gates and accidental
serialization behind the full editor suite. The admission paths must have no
cycle through their own future artifact or publication.

### 4. Validate within existing budgets, then obtain the authoritative proof

- Keep the 45-minute portable ceiling, shared original work cutoff, 15-minute
  cleanup reserve and existing focused work/settlement limits. Use the earlier
  applicable deadline; diagnostic collection does not start a new clock. Account
  for browser/producer settlement, child exit, cluster removal and upload before
  admission. The real browser diagnostic's runtime is unmeasured and may be much
  longer than the ten-second local case. Do not silently increase its budget.
- Reuse independent always-run settlement/cleanup, command-tree termination and
  original ownership receipts. Cancellation may bypass `finally`. Test cancellation
  before acceptance, after a Run send and during cleanup; missing settlement or
  unknown ownership must reject success and prevent unsafe deletion. Confirm
  producer/process closure separately from logical cleanup and physical absence.
- Run only applicable changed source, workflow/native and browser gates using
  `yarn node scripts/ci/verify-rollout-source.mjs`, its pinned `--native-provider`
  mode, workflow policy/actionlint, `check:file-tree`, formatting and doc links.
  Use the repo `yarn studio-server:ui:observe` with `PLAYWRIGHT_HEADLESS=1` and
  `PLAYWRIGHT_SLOW_MO=0` for changed browser behavior. No unrelated reruns merely
  to accumulate green results.
- After stages 1–3 pass, freeze the actual inputs and use one existing
  authoritative publication path. The current runner binds publication source,
  actor and run/attempt to this workflow and `GITHUB_SHA`; an unpublished pilot
  or earlier workflow's actor proof cannot be relabeled as that receipt. Do not
  add a redundant unpublished full rehearsal before the authoritative run.
- Require actual old/new compatibility, original full responses, the separate
  five-minute observation, durable recordings, verified idle/reuse and recovery.
  A component pass waives none of the connected checks. Packaged-actor and
  GKE-specific evidence remain distinct. Only afterward use the existing guarded
  staging and protected production path with applicable approval/cost/time bounds
  and a fresh installed-predecessor check. Desktop-only failures retain their
  authorized non-blocking status; server checks remain required.
- On failure, settle, preserve evidence and establish disposition before another
  action. Return to the first failed boundary. No automatic reset, uncertain
  replay or identical full retry. Unknown activity/ownership retains quarantine.

Implementation order: stage 1 and diagnostic input/cleanup admission first;
stage 2 and the remaining stage 3 gates next; stage 4 only after their exits or
the explicitly reviewed evidence-gap decision. Check adjacent auth, reliable
frames, recording visibility and budget/cleanup coverage only for demonstrated
remaining defects. Keep resource requests, quota, scaling/storage policy, request
limits, deadlines, non-replay and production safeguards. Tooling diagnostics stay
out of endpoint execution; no new benchmark campaign for tooling-only changes.

Completion means enforceable admission, one authoritative connected proof and a
usable guarded release/recovery path, with historical uncertainty still labeled
honestly. Observe the next five **routine** candidates for first-attempt success,
diagnosis/reuse time, total rollout time and runner/staging cost; do not schedule
five extra rehearsals. One green attempt does not prove long-term reliability.

## Implementation status, December 6

### Mixed-version diagnostic and admission implementation

The existing `focused_case` selector now includes `browser`. This uses the
**same** retained-upgrade function as full qualification: actual predecessor
chart/images and retained authenticated UI, guarded capacity preparation,
in-flight caller/traffic, frontend replacement, Resume, UI save/read-back and
one distinct post-save execution. The diagnostic stops after complete stored
recording read-back and settlement. Full qualification still unconditionally
continues through playback, statistics, retained/fresh assets, verified idle,
reuse and interrupted recovery. There is no reduced-acceptance flag.

`prepare-focused-retained.mjs freeze` runs before cluster creation. It freezes
the selected manifest pair, verified predecessor chart, source/producer IDs and
fixture, and checks immutable image availability. Application selection verifies
GitHub run provenance and archive SHA-256 before reading the manifest. Preparation
rechecks the binding; failures cannot inherit an earlier passing experiment.
The browser uses the same pinned Docker runtime/owned cleanup command as HA.

The browser observer verifies actual terminal results, including the fixture's
zero cost, for the original and edited snapshots. It requires two distinct
session/request identities and production-decoded, complete stored recordings under one bounded
read-back wait. Backend names are resolved against observed Pod UIDs; a replaced
Pod must have a new process incarnation. No route signature is exported.
Failure evidence includes fixed control, save/discovery and session/run counts;
private screenshots/DOM/URLs remain outside public uploads. Diagnostic collection
precedes teardown and cannot replace the original error. An unconfirmed producer
close cannot yield a successful settlement receipt.

`verify-retained-prerequisite.mjs` is the common read-only admission owner for
full manual pilots and standalone tooling publication. It verifies successful
same-source diagnostic/source jobs, exact run/attempt, purpose and manifest pair,
the trusted artifact digest, actual toolchain and physical owned cleanup. A bare
`full` selection or caller-written result is insufficient. The standalone
publisher performs this small check before compiling its actor; validation uses
the frozen admitted application/predecessor files. Normal image builds retain
their existing parallel source/build/verification DAG and existing editor case.
No future published-tooling packet is required to run a diagnostic.

This evidence is a prerequisite, not approval or a finding that an unknown
historical cause is resolved. The manual pilot/publisher offers no caller-set
exception for that uncertainty. A reviewed connected observation still needs
the existing separately scoped durable dispatch intent and stopping rule; a new
folder or run ID supplies no authority. No such observation, full qualification,
staging reset or deployment has been started for this change. Older publication
receipts and legacy observation/settlement retain their original contracts.

The focused headless Server Run case passed locally in 8.8 seconds after its
expected output was corrected to include the runtime's `cost` field. Unit checks
cover post-save identity/output, durable recording visibility and corruption,
producer closure, owned browser startup/removal, frozen inputs, archive integrity
and fail-closed workflow admission. The source gate passed 1,159 cases (seven
explicit platform skips), ten ordinary-observation cases and three shutdown
cases. Pinned native-provider checks passed 201 cases (two explicit Windows
skips). Final focused checks, workflow policy/actionlint, formatting, links and
file-tree checks passed. **The real Linux mixed-version diagnostic
and authoritative published-actor proof remain open until their actual runs
finish; these implementation checks are not release qualification.**

Diagnostic `47669209871` was stopped before cluster creation after the recording
transport trace exposed a new probe mismatch: `requestWorkflow` parses JSON even
for `text/plain`, while `ExecutionRecorder.deserializeFromString` accepts text.
The verifier now normalizes that parsed representation before invoking the
production decoder. A regression uses the actual gate HTTP helper and production
serializer/decoder, with two stored terminal outputs; it passed. The stopped run
is not qualification evidence and no cluster work or full qualification was retried.

The frozen `47545042375/1` build is an **investigation** input. The existing
`assertToolingCompatibleSource` check rejects publishing it with this current
tooling: application verification/HA inputs have changed since that build.
Full admission now performs that same check before further artifact reads or
actor compilation, rather than discovering it only in the later publisher.
Do not relax the source/fingerprint rule or treat a diagnostic pass as release
eligibility. A subsequent authoritative release needs its normal fresh
application build and its actual predecessor; the current diagnostic does not
build or publish new application images.

### Demonstrated browser defect, not an unexplained qualification retry

[Focused run 47669776953](https://github.com/valerypopoff/rivet2.0/actions/runs/47669776953)
at `453b06293` reproduced the post-save failure with real old/new application
images. The original run resumed/completed and its edit saved. The later Run
button was visible, unobstructed and disabled/busy, with zero new Run sends,
zero ready owner sockets, one recording and nine failed discovery responses.
The active profile and all workloads were Ready. Accepted-work settlement,
browser removal and physical removal of all four owned Kind containers passed.
Artifact `15996807185` was independently read and verified against archive digest
`sha256:f6b6191f5bbf6d909e759cc03d416a70792e432ec4e24e875e100da31118a446`.

The next checks stayed local and focused. A failing executor-session regression
showed the idle owner-discovery/transport-close race. Another proved that socket
reuse could cancel an expired discovery's scheduled retry. The client fix keeps
read-only discovery alive for the same positively idle session, invalidates it
as soon as work/replacement/disconnect wins, and retains accepted-run recovery,
fencing and origin guards. A controlled browser schedule reproduced the same
disabled Run button with pre-fix assets and passed after rebuilding the client.
See [editor recovery ownership](../editor-executor-recovery-plan.md).

The probe also now binds pending browser actions to its original work cutoff.
Closing the browser is not settlement: it must observe the exact run's actual
terminal event (including a terminal failure), and duplicate/unbound sends or
lost acknowledgement cannot yield a successful settlement receipt. Unconfirmed
closure still fences cleanup. These changes do not extend a rollout deadline.

The formerly unknown-cause exception is not needed to diagnose this failure.
The frozen old client cannot receive a code fix in an already-open tab. On
December 6 the user approved a one-time **save, then reload** limitation for
predecessor manifest
`sha256:551c7693c33ba701077d9b3fee097764a1b77b12f07b8ce20730966c1491b50b`.
`lib/ha-browser-compatibility.mjs` owns that fixed policy; there is no caller-set
bypass. It applies only after the actual web image changes and never to a pinned
oldest-client proof or an adoption step still serving the old image.

Before that one deliberate normal reload, the probe verifies the original run's
full output, one Resume, complete stored recording, retained edit and real UI
save/read-back. It reopens the saved project through the normal UI, verifies a
different client build, and starts exactly one distinct second Server run.
Evidence records the ordered save/recording/reload times and both recording IDs.
Request counters restart on reload; identity is the observed session alias plus
request ID. A reused counter in a new session is allowed, but a second send of
one run or reuse of its complete identity still fails. The aliases are private
HMAC-derived observations, not exported session capabilities.
Every consumer binds the exception to its own verified predecessor. Extra or
undeclared reloads, the same old build, replayed work or incomplete original
evidence fail. Playback, statistics, retained/fresh assets, clean idle, reuse,
recovery and protected production preflight remain mandatory. The new-client
automatic reconnection regression remains separate and must pass without reload.

**The full mixed-version/published-actor gate remains open.** The next release
needs its normal fresh application build containing the client fix. Do not
repeat the frozen old images or relabel their failed diagnostic. The scoped
compatibility decision does not authorize a staging reset or waive any remaining
release gate. This finding does not prove every earlier failure had this cause.

Final local validation of the client repair and approved compatibility policy:
the rebuilt client passed both headless retained-browser paths (9.3 seconds
without reload, 10.3 seconds with the deliberate saved-project reload). Both
preserved the original snapshot and edit, sent one Resume and completed exactly
two runs. The source gate passed 1,164 cases (seven platform skips), ten ordinary
observation cases and three shutdown cases. The final focused transport,
recording and evidence suites passed 52 cases; additional certificate checks
covered a restarted request counter in a genuinely new session. App typecheck,
client build, session regressions, file-tree and documentation checks passed.
These are implementation gates, not the still-pending packaged Linux release
proof, staging qualification or production deployment.

### Scheduling-fixture isolation before another qualification

Main build `47679388851` at `2c057ace3` passed ordinary verification, image
builds/scans and candidate smoke. Its upgrade job failed before application
qualification in `verify-ha-scheduling.mjs`: `honor-surge` became Scheduled and
Ready instead of selecting the intended synthetic Node. The shared Kind fixture
now labels its real workers with zones too. The probe had no Node selector, so
those real workers were eligible for the supposedly synthetic experiment.

Fixture Pods now select the unique owner label of the synthetic Nodes. The
production chart, taint policy, spread rules and resource sizes are unchanged.
An immutable assignment to the wrong Node fails immediately and records both
expected and observed names. The six actual scheduler cases remain mandatory.
The failed job removed its browser and all four owned Kind containers; its
failure is not qualification evidence and production/staging were untouched.

The existing budget-pilot workflow now has a `scheduling` diagnostic choice.
It requires successful source/native checks, uses the same four-node zoned Kind
configuration and pinned tools, and runs just the scheduler regression. It has
the existing ten-minute job limit, a two-minute probe cutoff, always-run cluster
cleanup and a two-file public evidence allowlist. It accepts an exact branch SHA
for this read-only diagnostic; the original full budget lane stays main-only.
It has no application selection, actor/image build or release authority.
Cancelled or failed prerequisites cannot start it. Verify this focused case
before another full qualification; do not rerun the failed release unchanged.

### Focused development before another full attempt

Full qualification remains stopped pending the browser investigation and
admission work in the active plan above. Pilot `47656413576`
passed capacity preparation (59 seconds), the guarded upgrade and caller handoff.
The accepted browser run resumed and completed, and its retained edit was saved.
The later click to start a second Server run timed out. The old phase label
incorrectly grouped that interaction under Resume. The cause of that click
failure remains unconfirmed; passing a local browser check cannot close it.
Actor settlement and physical cluster cleanup passed.

The browser probe now labels each blocking action and attaches bounded,
content-free control observations before teardown: presence, visibility,
enabled/busy state, pointer obstruction, dialogs and context menu. Unknown steps
and arbitrary DOM content are excluded from public diagnostics. Clicks are
never automatically repeated. The focused `retained-browser-run.spec.ts` uses
the real Node debugger, resumable sessions, reliable protocol and graph
processor. It follows the accepted run across transport replacement, retires
the original owner, saves the edit and requires a distinct second Server run
on the replacement owner with the edited output and one recording per run.

Idle and interrupted recovery can now run independently through the existing
manual budget-pilot workflow's `focused_case: idle | recovery` selection. Both
use a successful immutable application build, the same provider functions and
an independently owned Kind cluster. Source diagnostics run on the Linux host
with pinned tools and a strictly verified loopback Kind target. The full actor
continues to require its internal Kind address. No actor/application image is
built, no application upgrade is claimed, and diagnostic protocol-zero results
cannot satisfy release publication. Accepted-work settlement must be confirmed
before exact-ID cluster cleanup. The 45-minute job ceiling and fifteen-minute
cleanup reserve remain intact.

Local verification for this focused change passed the real Server browser
sequence in 9.8 seconds, 1,139 source cases (seven explicit platform skips),
ten ordinary-observation cases, three shutdown cases and 199 native-provider
cases (two explicit Windows skips). Target admission, diagnostic redaction and
cleanup-receipt regressions also pass. The browser case is included in the
ordinary editor CI selection. These local checks do not establish the cause
of the original post-upgrade interaction failure.

The independent Linux checks passed against tooling `2fa5d01e8` and frozen
application build `47545042375/1`:

- [Idle run 47662847416](https://github.com/valerypopoff/rivet2.0/actions/runs/47662847416):
  guarded configuration transition and verified idle passed in 150.7 seconds
  for the diagnostic step. Artifact `15994175054` has archive SHA-256
  `c326b6db2075ad80eb28ea24cd2794940053d1486fbb4c88469cf75fe89af88d`.
- [Recovery run 47662849654](https://github.com/valerypopoff/rivet2.0/actions/runs/47662849654):
  real-service maintenance, a lost namespace-DELETE response, read-only
  reconciliation and physical absence passed in 200.5 seconds for the
  diagnostic step. Exactly one DELETE was sent. Artifact `15993587990` has
  archive SHA-256 `b979bb01b59856d52118faa583072f9026098533a11068b3e1e51eb0ce9c41ea`.

Both source/native CI gates passed. Both diagnostic artifacts independently
confirm accepted-work settlement, the original cluster identity and removal
of all four owned node containers. The reports explicitly remain protocol zero
and ineligible for release. These are separate diagnostic timings, excluding
source CI and setup, not a full-lifecycle runtime estimate. No full pilot,
GCP change or deployment followed these checks. The post-upgrade click remains
an open investigation; do not treat a passing local sequence as its fix.

Focused checks must pass before another full qualification. A new unexplained
full-run failure stops the sequence until it has a focused reproduction or an
explicitly reviewed evidence gap. Unit checks, a diagnostic pass and successful
cleanup never substitute for full acceptance or protected GKE preflight.

The source now includes the complete connected compact lifecycle and separate
actor-settlement step, exact publication/validation binding, mandatory actor
readiness in main HA admission, and the supported failed-upgrade maintenance
entry point. Implementation checks are being completed; these changes are not
yet a qualified release.

| Part                       | Implemented                                                                                                                                                                                                                      | Remaining validation                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Browser observation        | Accepted logical session, replay readiness, exactly one run/Resume and positive completion evidence. Local unit and actual headless click checks pass.                                                                           | Observe the corrected probe in hosted HA; the historical failure's exact cause is not inferred from a local fixture. |
| Compact lifecycle          | Real actor/Helm/API fixture: initial retained idle, one valid upgrade, caller handoff, browser resume, recordings, cleanup and verified idle. Cancellation has an independent exact-ID actor settlement before cluster deletion. | Real Linux execution with the pinned tools and measured cost; GKE-specific behavior remains a hosted gate.           |
| Publication contract       | Main explicitly waits for actor publication. Standalone publication requires an application build and uses a fresh validation runner. Public consumers require the exact validation artifact, including physical cleanup.        | End-to-end execution on both entry points before adoption.                                                           |
| Failed-upgrade maintenance | Bounded private metadata capture; separate read-only inspection, scoped approval, journaled reset and independent physical closure. Independent real-service Kind recovery passed, including lost-response reconciliation.       | Connected qualification and provider-specific hosted validation.                                                     |
| Operator and summary       | Existing bounded operator and immutable input rules remain. Failure reports now include provenance availability.                                                                                                                 | Final checks against the selected release and actual installation.                                                   |

The old prototype is retained only as historical development material under the
Git-ignored artifacts directory. It is not release evidence. See the
[maintenance procedure](retained-staging-maintenance.md) for its supported scope.
No cloud reset or deployment has been performed by this implementation work.
The remaining gates must not be presented as passing based on source tests.

Implementation review also covers a web-only upgrade: an unchanged execution
worker is not required to retire. The original caller stays in flight until
the changed workload is replaced and Ready, then must still return its complete
body and recording. Private recovery metadata now covers prefixed blob keys,
web-app action ownership, event-result root projects and new frontend assets.
Unknown owners and content mismatches still stop recovery.

The Linux source/native-package checks for isolated pilot run `47630301846`
passed against `d2ca33b6b`. Its connected lifecycle failed while installing
the exact predecessor, before any caller ran; actor settlement and all four
node-container removals passed. The first failure report omitted the underlying
readiness state. This confirmed diagnostic gap is corrected by retaining bounded
pod/controller status and classified warning causes before cleanup, without raw
log bodies or credentials, and displaying phase changes while the actor runs.
The initial run took about 23 minutes (9m24s for the actor build; 10m41s in the
failed installation phase). This is failed-pilot evidence, not a passing cost
gate, and does not justify increasing a deadline or repeating an unchanged run.
It is not release evidence and does not qualify later source edits. The
read-only GKE version check observed `v1.36.4-gke.2377003` in staging and
production. Matching the pinned Kubernetes minor does not establish matching
Gateway, scheduling or storage behavior; those remain protected hosted gates.

Review of that failed setup found a concrete mismatch: the chart kept its hard
zone-spread constraint while the Kind worker configuration provided no zone
labels. The disposable workers now receive synthetic zone labels, and the
Kind preflight checks them before installation. The fixture keeps the compact
edge's one-domain policy and execution templates' separate two-domain minimum.
Synthetic domains exercise scheduling rules; they
do not prove independent GKE availability zones or change production placement.

The final source sweep also exposed a corruption-test race: it acknowledged a
valid phase receipt before finishing its asynchronous corruption. The observer
could legitimately accept that original receipt. The fixture now holds registry
observation until its injected fault is complete; production observation and
timeouts are unchanged.

Pilot `47633153712` then exposed a mistake in that fixture correction: setting
the whole compact chart to two domains is rejected for a one-proxy edge. The
native Helm regression now renders the actual idle and active CI values and
checks the distinct edge/execution policies before any actor build. This is a
fixture correction, not a relaxation of chart validation or production policy.
Both failed pilots verified actor and physical cluster cleanup.

Pilot `47634585120` passed the topology setup and started execution, proxy and
web pods. It then failed an assertion during predecessor installation before
any workflow ran; cleanup passed. The exact assertion remains unqualified.
Failure evidence now includes only checked-out code locations from the stack,
alongside structured Kubernetes state, so that assertion can be identified
without publishing raw messages or credentials. Do not infer a successful
lifecycle or replay an unchanged pilot from the healthy subset of pods.

Pilot `47635997536` identified the exact assertion: the Kind registry omitted
`settings.projectId`. With both project identifiers absent, the shared-cluster
predicate classified it as shared GCP staging and required GCP namespace-access
receipts. The fixture now supplies the explicit `kind-only` project identity.
A regression drives the actual registry from the initial verified idle state
into the next operation. Production shared-cluster checks are unchanged.

Pilot `47637549617` passed installation but timed out before increasing retained
execution capacity. The Kind fixture enabled the real autoscaler without a
Metrics API, so no fresh complete idle sample could be recorded. It now installs
the checked-in, digest-pinned Metrics Server v0.9.1 and requires fresh samples
from all four owned nodes before installing the application. The upstream
self-signed kubelet certificate exception is confined to this disposable Kind
manifest; production TLS, metrics freshness and readiness checks are unchanged.
The pilot's actor and cluster cleanup passed. This correction is covered by
source regression tests; the full Linux lifecycle remains unqualified.

The subsequent review also corrected two recovery failure paths: Compute API
reads now share the original maintenance deadline through response-body reads,
and failed optional provenance capture no longer sends a fallback journal write.
Missing provenance still blocks this maintenance procedure. Neither correction
changes production endpoint execution or authorizes a reset.

Review validation: the source gate passed 1,121 tests (seven explicit platform
skips), ten ordinary-observation cases and three shutdown cases. The native
provider contract suite passed all eleven cases, including actual compact idle
and active Helm rendering. File-tree, documentation-link, test-style and
formatting checks passed. This supersedes no hosted receipt: the Metrics Server
fixture correction still needs the bounded connected Linux pilot before either
publication entry point can claim the lifecycle gate passed.

The completion audit also connects the missing real-service maintenance check
after verified idle. It creates new synthetic fixture data in the same owned
Kind installation, uses the existing inspection, journal and reset engine,
simulates losing the namespace DELETE acknowledgement, resumes by observing the
original intent, and requires one DELETE plus independently confirmed namespace,
volume, retained-record and lock absence. The failed qualification remains
failed. Kind local-path volumes and a Kubernetes ConfigMap lock stand in for
GKE CSI and the Cloud Storage lock; those provider-specific facts remain hosted
gates. Both pilot and public consumers now validate the same scenario contract.
Runtime receipts include the actual Node, Playwright and Chromium versions;
unsupported actor versions fail before disruption. The focused headless Resume
case passed again. At that point the newly connected recovery path still needed
its Linux run; the subsequent independent result is recorded above.

The first completion attempt (`47639948416`) was cancelled during source
checkout, before any cluster or actor was created: review caught a hardcoded
maintenance release name. The inspected release is now part of approval scope
and is preserved by the actual journal constructor, with a regression test.

Pilot `47640041879` verified the Metrics API and all workload readiness, but
cold-start CPU demand legitimately grew execution to two replicas. The fixture
then required exactly one within the ordinary three-minute preparation timeout,
shorter than its unchanged five-minute scale-down stabilization policy. It now
has an explicit initial-idle setup phase bounded by the configured stabilization,
cooldown, withdrawal and polling allowances (510 seconds for this fixture),
inside the original actor/job deadline. The ordinary preparation check remains
three minutes, and production policy and request deadlines are unchanged. Actor
settlement and physical cluster cleanup passed for the failed pilot.

Pilot `47641918137` passed initial idle and retained capacity preparation, then
timed out during caller preparation. All writers and the physical cluster were
cleaned up. The old diagnostic filter omitted Playwright's plain `/app/...`
stack frames, retaining only `file:///app/...` frames. The filter now keeps both
safe source-location forms, classifies browser timeouts, and records only the
browser operation name. Fixture persistence, browser preparation and held-caller
preparation are separate phases, so the next observation identifies the failing
call without publishing selectors, URLs, capabilities or request bodies.

A local browser reproduction then confirmed a concrete caller-preparation
gap: retained fixture uploads are inside an owned folder, while the browser
probe assumed their rows were visible at the root. Closed folders do not render
project rows. The probe now expands its owned fixture folder through the normal
UI before opening the project. The regression proves the row is initially
absent, becomes visible, and stays visible on repeat observation. Diagnostic
run `47643499096` was cancelled before creating a cluster; this fix was verified
locally instead of waiting for an expensive diagnostic-only reproduction.

Pilot `47643777881` exposed a remaining settling failure: its final snapshot
showed one Ready execution worker, but the profile predicate never accepted
the journal within the bounded setup window. Cleanup passed. Replica count
alone cannot explain that result, so no further timeout increase is justified.
Profile waits now retain their exact last decision (journal phase, policy and
sample checks, controller/replica readiness) as sanitized failure evidence.
This gate remains open until the rejected condition is identified and fixed.

The completion audit also found a retained-recovery ownership gap: successful
fixture deletion preserves namespace mutation receipts for safe retry recovery.
Later attempts now inherit only known receipt IDs from the independently
verified clean predecessor, including its delete intents, and prune the bounded
history when private metadata is captured. Unknown IDs still reject reset.
The local source gate passed 1,125 cases with seven explicit platform skips,
plus the existing ten observation and three shutdown cases. The real Linux
recovery scenario remains a separate gate.

Pilot `47646547465` passed initial idle and capacity preparation, then failed
before disruption while observing the paused browser run. The observer parsed
plain events but missed protocol-two reliable envelopes, including `start` and
`pause`. It now uses the production reliable inbox, keeps its consumed IDs across
transport replacement, and clears partial transfers safely. The regression now
sends real chunked envelopes instead of a protocol-two handshake followed by
plain events. Protocol one, one original run, one Resume, and all acknowledgement
requirements remain. Safe failure evidence records which browser milestones
were observed. Actor and physical cluster cleanup passed for that pilot;
this correction still requires the full connected Linux result.

After the decoder fix, all 1,126 source cases passed with seven platform skips,
plus ten observation cases and three shutdown cases. The actual headless
single-click browser regression passed with reliable envelopes. These checks
do not replace the connected Kubernetes result or protected GKE qualification.

Pilot `47648458430` was cancelled during source preparation, before any cluster
was created. A local audit found that the Kind adapter lacked the maintenance
engine's guarded controller PATCH and its two control-namespace ConfigMap
deletions. The adapter now supports only those exact operations, preserving
UID/resource-version guards and rejecting broader targets before kubectl runs.
The focused regression exercises the real adapter rather than a permissive
replacement API. Production Kubernetes permissions are unchanged.

Pilot `47648638803` passed real browser preparation, but its held HTTP caller
was not observed before the acceptance deadline. Local reproduction found a
fixture mismatch: the compact request selected 60 seconds while the shared
admission code required the hosted 180-second profile. The shared code now
accepts an explicit compact duration without changing the hosted default or
the five-minute retirement deadline. An early HTTP failure now cancels marker
observation immediately and reports its status without retaining the body or
replaying the request. The focused 62-case continuity suite passed, including
the real local HTTP rejection and unchanged hosted timing guards. The failed
pilot verified actor settlement and cluster cleanup; the corrected full
lifecycle is still a gate, not an inferred success.

The same review found that the compact adapter delegated authenticated API
calls but omitted the shared `probeHeaders` getter used by direct HTTP callers.
It now inherits those headers explicitly, with a regression for the real gate
instance. This changes only the disposable fixture adapter; production
authentication is neither relaxed nor replaced.
Pilot `47650656700` then confirmed HTTP 401 at that exact direct caller, within
two seconds of preparation rather than after the old three-minute marker wait.
Browser preparation and both profile transitions passed; the cold bootstrap
needed 490 seconds to return to one worker. Actor and physical cleanup passed.
The header correction remains subject to the next complete portable proof.

Pilot `47653075765` was stopped during source preparation, before cluster
creation. Comparing the compact orchestration with the existing HA scenario
found a paused-browser ordering gap: Resume followed the complete rollout,
although owner drain can depend on that Resume. The compact scenario now uses
the existing pre-retirement hook, waits for changed frontend workloads only,
and shares one non-retrying Resume promise with post-rollout verification.
Tests cover changed and unchanged frontends, concurrent observations and an
uncertain click. The full portable result remains required.

Pilot `47653377255` stopped before callers started: its initial idle check was
waiting for exactly one execution worker while the autoscaler was withdrawing
surplus capacity. Actor and physical cluster cleanup passed. The test no longer
waits for a full scale-down before immediately preparing more capacity. A fresh,
healthy idle-policy sample may retain surplus workers during stabilization.
Preparation now claims the existing shared release journal before changing the
controller policy or increasing capacity, and waits for the replacement
controller before releasing that reservation. An unfinished retirement cannot
be interrupted. Lost claim, patch or release replies are observed without replay;
expired ownership remains fenced. The original preparation timeout and all
final idle/cleanup checks remain. Focused tests cover these transitions; the
complete Linux lifecycle and normal publication paths remain validation gates.

The [earlier incident review](release-reliability-plan-2026-12-06.md) remains the historical evidence and implementation record for the real PodDisruptionBudget regression and optional catalog inspection. This plan replaces its narrow list of remaining improvements as the guide for the next reliability work. The operating rules in [automated qualification](automated-runtime-qualification.md) and [quarantine recovery](retained-staging-quarantine-recovery.md) remain authoritative until each change below is implemented and verified.

## Assessment and limits

The recurring weakness is incomplete coverage of a stateful release lifecycle and its asynchronous boundaries. The tooling can validate its inputs and individual components while leaving an important transition insufficiently tested. Cloud staging then discovers the discrepancy, and a failed retained qualification requires recovery before another attempt can start. This combines late feedback with an expensive recovery loop.

This conclusion does not mean every failure was a test defect. Staging database eviction and rejected Helm writes were real availability or mutation failures. A workflow finishing without delivering its response to the original caller is also a real failure. Other failures involved the test's observation of asynchronous state. The plan must distinguish these cases before changing behavior.

The previous incident review checked eleven failed Release Rivet jobs. All passed immutable-input validation and failed in the provider-operation Actions step. Its measured 8 h 18 min inside jobs and 33 h 17 min between jobs describe that selected series. The interval between jobs includes investigation, builds, approval, recovery and possible inactivity. It is not a measurement of recovery work or the failure rate of all CI.

During this reassessment, the four staging jobs linked below were read again through GitHub. Their failed step and blocked publication/deployment were confirmed. Historical root-cause details come from the owning investigations and their regression evidence, not from that shared step name.

| Evidence                                                                                                                                                                                                                         | What it establishes                                                                                                                                                                                                                     | Structural lesson                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Return to idle, run 47438292565](https://github.com/valerypopoff/rivet2.0/actions/runs/47438292565) and the earlier incident review                                                                                             | The idle write needed the restored budget policy and its live resource version.                                                                                                                                                         | Preserve real Kubernetes objects and Helm history across the complete journey in CI.                                                                                 |
| [Request deadline, run 47514162473](https://github.com/valerypopoff/rivet2.0/actions/runs/47514162473) and [the request investigation](production-update-continuity.md)                                                          | A caller timed out even though the workflow completed. The old fixture used almost its whole deadline before allowing for transport and startup.                                                                                        | Test handoff survival and the five-minute limit independently, with the original caller's deadline.                                                                  |
| [Recording visibility, run 47555593948](https://github.com/valerypopoff/rivet2.0/actions/runs/47555593948) and [the recording investigation](automated-runtime-qualification.md#recording-visibility-after-a-protected-response) | The first list was consistent with thirteen rows, while the settled fixture held all fifteen.                                                                                                                                           | Await the durable result by correlation within a deadline. A read may repeat without executing the workflow again.                                                   |
| [Retained staging, run 47573970450](https://github.com/valerypopoff/rivet2.0/actions/runs/47573970450)                                                                                                                           | Upgrade failed. Settlement and cleanup verification passed while disposition remained quarantined. A local regression demonstrated that complete responses could precede proxy retirement and therefore fail to prove handoff survival. | Qualification success, accepted-work settlement and staging reusability are separate facts.                                                                          |
| [Main upgrade job in build 47618564995](https://github.com/valerypopoff/rivet2.0/actions/runs/47618564995/job/145986827882)                                                                                                      | The browser stayed paused after one Resume click. The narrow retained-budget check was subsequently skipped. Browser and Kind cleanup passed.                                                                                           | Existing broad HA tests can fail before a newly added narrow regression runs. The next useful test must be independently executable and ordered by its dependencies. |

The browser capture from the reviewed main build showed two executor connections to the same backend. It recorded both connections eventually resuming, but no outgoing Resume command. It did not record the click time. That evidence does not establish the precise reason the click was lost.

At the plan baseline, a local reproduction against the former browser readiness predicate confirmed a defect in that predicate's documented all-original-observers rule. With two original observers closed and only one resumed observer present, it returned ready. The former contract tests covered a replacement that had opened but was still replaying; they missed the interval before that replacement opened. The current [transport regression tests](../../../deploy/studio-server/scripts/ha-browser-transport.test.mjs) bind the accepted run to its logical session. The historical capture does not establish which session controlled the accepted run at click time. Requiring every incidental socket to return could introduce another false failure. Matching a backend name or merely counting connections cannot establish continuity of the accepted run.

The plan review also found two concrete constraints that change its implementation. The [ordinary-upgrade validator](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/runtime-upgrade-qualification.mjs) requires different predecessor/candidate images, so a second ordinary upgrade of the same images is invalid. The [retained application owner](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/retained-staging-application.mjs) also checks the previous operation and maps its tested candidate to the corresponding promoted production predecessor. Testing reuse must preserve those rules.

The baseline also had a tool-compatibility gap. The [Kind creator](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/ha-kind-cluster.mjs) supplied no node image, and the [cluster configuration](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/kind-managed-release-cluster.yaml) supplied none either. The baseline workflow installed Kind 0.27.0, whose [documented default is Kubernetes 1.32.2](https://github.com/kubernetes-sigs/kind/releases/tag/v0.27.0). The narrow budget step explicitly selects kubectl 1.36.6 through the [native tool installer](../../../scripts/ci/install-native-provider-tools.sh). That default pairing exceeds Kubernetes' [supported one-minor client/server skew](https://kubernetes.io/releases/version-skew-policy/). The general [Helm resolver](../../../deploy/studio-server/scripts/lib/k8s-tools.mjs) pins 3.20.1, while the native installer selects 3.22.1 and the [final actor verifies a patched 3.22.1 build](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/images/qualification/verify-toolchain.mjs). These are confirmed input differences, not an established cause of any recorded failure. The current GKE server version was not read for this plan review.

Six focused existing tests passed during the plan reassessment. They cover ordinary predecessor/schema/policy validation, application-input compatibility, trusted tooling selection, candidate-to-promoted-predecessor reuse, quarantine rejection and refusal to silently downgrade staging that is ahead of production. They verify the contracts this revision preserves. They do not implement or qualify the new lifecycle runner or recovery procedure.

The subsequent review exercised the existing Kind cleanup regression separately. It passed and confirmed that uncertain creation and replacement containers are not automatically deleted. Its scripted command fixtures establish that ownership contract, not a new real cluster run. The publisher and selector code were also checked to confirm that image publication already has an immutable receipt and public selection already requires a completed successful workflow. The revised design builds on those contracts.

## What is already in place

Retain and reuse the following work.

- One authoritative source check per image build, with independent checks for standalone entry points.
- Immutable application images, manifests, predecessor binding, application/tooling compatibility checks and protected production preflight.
- Real Kind HA upgrade and recovery scenarios. The ordinary HA fixture uses two backend replicas. It is not the singleton retained-staging lifecycle.
- A connected compact source test using real chart rendering and provider methods, with substituted mutations, rollout observations and time.
- The real Kind budget test. It uses the real budget template and Kubernetes resource versions, but only a minimal workload, not the full retained installation. Hosted adoption is still pending in the earlier plan.
- Separate handoff, deadline, recording and clean-idle observations, phase summaries, first-failure preservation and fixture creation receipts.
- A bounded release operator, checked-in packet preparation, capacity waiting, scoped journals, read-only quarantine inspection and optional catalog comparison.

Adding these same features again would not close the remaining gaps. The work below connects their contracts and completes the unsupported recovery path.

## Required end state

A release uses one pinned application build, tooling publication, installed predecessor and configuration. Every check identifies which of those inputs it tested. Publication requires the applicable executed checks and verified cleanup. Skipped, cancelled, deferred-only and missing evidence cannot satisfy a required check.

The existing journals remain authoritative. Reports must answer these questions separately using their existing fields.

| Question                              | Required evidence                                                                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Did the release behavior pass?        | Original caller responses, timings, browser continuity where applicable and durable recordings for the exact operation.                                       |
| Did accepted work and writers settle? | All original producer identities and execution owners accounted for under the existing settlement rules.                                                      |
| Can staging be reused?                | Verified idle, or separately authorized recovery followed by independent closure and original-lock verification. Verified quarantine is not reusable staging. |
| Can production change?                | Successful qualification and publication of the same digest, clean staging closure, protected live preflight and the existing production authorization.       |

Keep the existing orchestration service, GCP cluster, retained staging installation, database and CI platform. Build Images can reuse its disposable Kind cluster. Standalone tooling publication currently has none, so its integration test needs a separately owned ephemeral Kind cluster on its GitHub runner. Include that creation and cleanup in its measured cost. Keep the present GCP resource requests, regional quota, scaling policy, production request limits and all admission, ownership, cleanup and non-replay safeguards. Work on release tooling stays outside the production request path. A separately confirmed application defect must take the normal application validation path.

## 1. Make probes prove the intended event

**Owner and scope**

The release probe modules own observation. The provider owns the transition. Evidence compilation owns whether observations prove the required behavior. Keep these responsibilities explicit in the [browser probe](../../../deploy/studio-server/scripts/lib/ha-browser-probe.mjs), [request-continuity provider](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/qualification/provider-request-continuity.mjs), [continuity evidence validator](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/request-continuity-evidence.mjs) and [recording verifier](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/qualification/fixture-recordings.mjs).

**Implementation**

1. Bind the original outgoing run request and its accepted/start acknowledgement to the logical session and page/frame that control it. Follow that session across transport replacement. Include another observer only when the probe actually requires it to prove a separate claimed behavior. Ignore incidental sockets when deciding whether this run can resume. A new session or an unrelated resumed session cannot substitute for the bound one. If this binding cannot be established, fail before starting the disruption. Keep the protocol-one and protocol-two handshake rules. Backend Pod names and connection counts are insufficient. Freeze the small run/session binding and required counters separately from the bounded diagnostic tail, so eviction from the existing event ring cannot erase proof. Do not save capabilities or raw tokens. Diagnostic session identifiers must be opaque and local to that probe.
2. Retain the one real Resume click. Record its observation time, the relevant transport/session state, whether its control frame was sent and whether the server acknowledged it. These observations locate a failure without repeating the click or resubmitting the run. Protocol replay readiness must not be presented as proof that the UI accepted a control.
3. Exercise delayed and reordered connections through Playwright. Where the current UI exposes control readiness, use it. Retained older dashboards must remain testable without a new private runtime API or an injected control shortcut. If a correctly synchronized real click still fails, reproduce and fix the application behavior before claiming the issue was in the probe.
4. Preserve the accepted-request handshake already implemented for HTTP handoff. Arm the original callers, prove acceptance under the original owner, observe the specific retirement or routing transition, and then release the existing fixtures. Require each original caller's complete body and hash. A completed workflow or replacement request cannot substitute for that response.
5. Preserve the separate five-minute proof, including the current near-deadline target measured from the original caller's start. Do not restart its clock after admission, reconnect, headers or a recording read. Keep routing propagation and process-drain deadlines intact.
6. Recheck only observations that are safe to repeat. Recordings may become visible later. A lost acknowledgement of a workflow, Helm write, export, control or deletion requires inspection of its original identity. It never authorizes replay.

**Regression gate**

Extend existing suites with the missing event orders. Cover the required replacement not yet opened while an unrelated session is ready, an incidental socket that never returns after the controlling session is ready, two sessions on one owner, a resumed unrelated session at the same connection count, handshake without ready, protocol mismatch, disconnect between readiness and the single click, and a sent control whose acknowledgement is lost. Test unchanged healthy sockets when only web Pods change and diagnostic-tail overflow. The positive journey requires exactly one original run dispatch and one Resume control for the bound session, matching server observations and one completed recording. Negative journeys require no repeated uncertain send. A missing send must fail its own observation rather than pass an at-most-once assertion. Require the regression to identify the correct run/session rather than encode a fixed socket count. Run the focused browser cases through the repository Playwright runner before finishing changes that affect browser behavior.

For HTTP, retain separate negative cases for a response before retirement, truncated response, correct output with caller timeout, late recording, duplicate recording and absent acceptance. Use controlled clocks or scheduling in the small tests. The hosted deadline proof uses the actual elapsed time. Fix only confirmed defects exposed by these cases.

**Completion**

The missing-required-session regression must fail against the old predicate and pass against the corrected contract. A browser failure must show which of readiness, click, send, acknowledgement or completion was unconfirmed. Until the instrumented click path is exercised, the cause of the historical Resume failure remains open. Timeouts and safeguards stay unchanged.

## 2. Test the actual retained lifecycle on a real Kubernetes API

**Owner and scope**

Extend the existing [Kind upgrade runner](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/kubernetes-ha-release-gate.mjs), [compact source journey](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/backend-overlap-helm.test.mjs), [provider methods](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/qualification/provider-gate.mjs) and [retained cleanup](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/retained-staging-cleanup.mjs). Use one common lifecycle test entry point. The current source journey remains the fast place to enumerate event orders. Do not replace it with repeated slow cloud runs.

**Implementation**

1. Exercise the selected compact singleton configuration and its retained storage on the existing disposable Kind cluster. Match the settings that affect the transition, including proxy floor and handoff mode, backend disruption budget, execution profile, database connection allowance, storage ownership and idle cleanup. Record any deliberate local substitutions.
2. Record and validate the actual Kind, node-image digest, API-server, kubectl, Helm, Node and Playwright versions before the scenario. Pin a supported Kind/node-image combination and keep kubectl within the supported server skew. Use the candidate actor's exact security-patched Helm/kubectl builds for the actor-owned transition, or record a narrowly justified substitution that leaves that path unqualified. Preserve the existing supported local release-client pin and its owning checks. Do not downgrade patched tools or change the live GKE version to make the test fit. The server version being matched must be observed during the normal read-only release preflight.
3. Reuse production Helm values, guard acquisition/restoration, provider transitions and cleanup methods. Adapt cloud identity, authentication and public ingress at narrow infrastructure boundaries. Use real Helm writes, Kubernetes reconciliation, API-assigned versions, application containers, HTTP callers, browser and storage where the scenario relies on them. Do not stub an API write or manufacture the resource version being tested. Exercise the packaged candidate actor's relevant entry/probe code and toolchain, in addition to host-module tests. Keep the Kind-only adapter restricted to the created disposable cluster's exact kubeconfig/context and owned namespaces, without cloud credentials. It cannot be selected by a production operation or produce hosted qualification evidence. Test refusal of an ambient or foreign cluster, production configuration and a changed cluster owner.
4. Carry one installation, Helm history, original resource UIDs and persistent data through retained idle, one valid predecessor-to-candidate upgrade, traffic handoff, settlement, policy restoration and verified idle. A fresh object for every phase defeats this test.
5. Verify post-idle reuse through the existing retained-application ownership checks and the candidate-to-promoted-predecessor mapping. Keep the source tests for these identity/acknowledgement rules and inspect the actual settled Kind record. Reject a proposed second ordinary upgrade with identical images. Exercise the unchanged-proxy-template branch with a valid mixed-image pair whose proxy bytes are unchanged, using existing immutable fixtures. When two valid consecutive upgrade pairs already exist, also exercise their second actual upgrade in the retained installation. Otherwise defer that live second-upgrade observation to the next routine candidate. Do not build an artificial third release, fabricate promotion evidence, downgrade the schema or weaken lineage validation for a test.
6. Reuse the current lost-acknowledgement, lease-loss and failed-cleanup cases at their owning layers. Add only the transition cases missing from the connected sequence. Small deterministic tests cover most failure permutations. A real API case is required where Helm patching, resource versions or controller behavior could invalidate a substitute. The new compact test checks transition behavior with short controlled work. It reuses the existing separate real five-minute proof instead of adding another five-minute sleep to every entry point. Production routing/drain timings remain intact.
7. Attempt bounded cleanup on every path, including failure before fixture acknowledgement. Remove only resources whose ownership the original receipts prove. Preserve the existing Kind creator's refusal to clean an uncertain partial creation, report cleanup as unconfirmed and reject the proof. Do not add a name-only delete to satisfy the test. A killed or cancelled worker cannot be presumed stopped. No later cleanup phase may race an unsettled writer. A clean namespace alone cannot prove that externally owned resources are gone. Give the combined CI journey an admission cutoff that leaves time inside the job ceiling for process settlement, existing always-run cleanup steps and final evidence upload. Derive the reserve from those steps' configured maxima and enforce the shared cutoff across scenarios in that job, including both early and after-gates modes. GitHub's job timeout is a final backstop, not the cleanup mechanism. Cancellation, runner loss and an unconfirmed cleanup result must block proof acceptance.

**Regression gate**

The connected journey must preserve the original budget selector and policy on the corrected path, hold accepted callers across the actual transition, verify exactly-once recordings and restore the configured idle profile. Keep the deliberately broken budget variant as a separate bounded local development control. Count it as reproduced only if the selected real Helm/API rejects the historical write for the expected version/policy reason. An unrelated setup failure is insufficient. If supported newer tools handle that historical write differently, record the difference without labelling it a production defect. Current acceptance requires preservation of policy/identity and the existing guard's rejection of stale or foreign ownership. It does not require reproducing every historical client behavior after a tool upgrade, removing a safeguard or repeatedly trying other versions until the old failure returns. Preserve the dated historical reproducer result and the existing positive budget gate.

The reuse checks must preserve the original namespace/ownership chain, accept only the corresponding promoted predecessor and reject an invalid same-image ordinary upgrade. Test supported and unsupported tool/server combinations, exact actor-tool selection and refusal to admit another scenario once its cleanup reserve is spent. Reuse existing source regressions to show that removing the guard, admitting incomplete replay, completing callers too early or accepting partial recording evidence fails the appropriate check.

Kind proves portable Kubernetes and lifecycle behavior. GKE admission, public Gateway/NEG propagation, node provisioning and provider resource absence still require guarded hosted qualification. Local substitutions cannot issue a GKE certificate.

The portable CI receipt identifies the exact application images, tooling and public configuration fixture that actually ran. It cannot promise coverage of a future private installation's complete configuration. Reuse the existing execution/continuity profile functions to define the behavior exercised, and explicitly list substitutions. Keep credentials, private installation inputs and production kubeconfigs out of the ordinary CI lane. The normal protected release preflight recomputes the existing safety/configuration digests from the selected actual installation, checks that its topology is supported, and the GKE qualification tests those effective values. Do not solve fixture/production differences with another general configuration registry or by treating a hash as proof of behavioral equivalence.

**Completion**

The real connected compact sequence passes with verified cleanup and recorded configuration, application, tooling and toolchain identities. Post-idle ownership/mapping checks pass without inventing another ordinary release. Existing replicated HA coverage remains required. Record hosted elapsed time, peak runner resources and runner-minutes once the integration is wired. The existing two-minute warm budget check and ten-minute standalone budget pilot apply only to that narrow regression. Measure the connected journey separately and fit it within the current job ceiling and cleanup reserve before adoption. Do not automatically increase a timeout or add more parallel workloads when it does not fit.

The new standalone connected-journey pilot has an initial 45-minute total job ceiling, including tool/image preparation, test work, cleanup and evidence upload. Reserve the last fifteen minutes for bounded settlement, cleanup and upload, and decline new scenario work before that reserve is consumed. This is an initial safety cap, not a measured runtime or acceptance-performance claim. Keep the existing 75-minute after-gates and 95-minute early main-job ceilings and reserve their actual cleanup/upload maxima inside those windows. A failed pilot stays unadopted. Diagnose it or reduce duplicated setup before proposing a changed cap. These CI budgets do not change the production request deadline, protected drain timing or approved GCP maintenance/testing windows.

## 3. Apply the same tooling contract on every release entry point

**Owner and scope**

Update [Build Images](../../../.github/workflows/studio-server-images.yml), the [HA scenario workflow](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/.github/workflows/studio-server-ha-scenario.yml), [standalone tooling publication](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/.github/workflows/studio-server-publish-qualification-images.yml), [source test selection](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/rollout-test-suites.mjs), [tooling compatibility](../../../deploy/studio-server/scripts/lib/release-tooling.mjs) and their existing workflow-contract tests.

**Implementation**

1. Keep one source check per same-run image build. Add the missing small probe regressions to the relevant source or deployment suite. Standalone verification and tooling publication retain their own prerequisite.
2. Move the existing narrow real budget check ahead of the long browser upgrade once its Kind/API and tool dependencies exist. Keep it after early-path admission in early mode, so its placement does not change the meaning of pre-admission deferral. It does not need the application upgrade to succeed first. Keep its required result explicit. Preserve the full upgrade and both recovery scenarios as separate requirements.
3. Run the new connected compact journey on that same disposable upgrade cluster in an isolated namespace. Sequence resource-intensive scenarios and verify their cleanup so one cannot contaminate the next. No additional permanent cluster is part of this work.
4. Make a standalone tooling candidate prove the same applicable lifecycle contract against its explicitly selected successful application build before it becomes usable by Release Rivet. Under the new contract, require the standalone workflow's application-build input and reject an empty or invalid selection before building images. Keep the common build action usable by Build Images without requiring that still-running parent to be completed. Reuse existing immutable manifests. A successful old application build cannot prove newer actor/probe behavior. An incompatible runtime or mandatory-build-check change still requires the fresh application build dictated by the current compatibility policy. A required new proof or a change to a mandatory build check must be classified explicitly in that policy. Do not silently label it tooling-only to reuse an old certificate.
5. Keep the current standalone budget pilot explicitly unadopted until its measured cost and behavior pass the earlier plan's criteria. Its current minimal test is not the connected lifecycle qualification. Combine requirements that genuinely test the same contract after the new path is proven. Do not accumulate duplicate mandatory Kind jobs.
6. Bind the result to application manifest/digest, predecessor, tooling source and image, publication digest, chart/public fixture, test-contract version, toolchain identity, scenario, executed result and cleanup. The portable fixture proof and actual protected GKE configuration proof retain their separate purposes. Extend the existing evidence/publication validator instead of trusting a Boolean supplied by the caller or a green job from another run. Keep historical receipts readable under their original policy. A release that requires the new contract must reject a missing proof rather than infer one from an old green result.
7. Preserve server-specific release dependencies. Desktop packaging remains non-blocking for Rivet Server. Failed or cancelled required server tests block publication even when sibling image builds succeeded. A skipped or deferred-only check is never promoted to success.

Use an acyclic workflow order and preserve the existing image publisher. On Build Images, source checks precede image construction/scanning. The local lifecycle check may consume the exact same-run application candidate and actor publication artifact before the parent workflow completes, through guarded internal admission. It cannot require a successful parent workflow or a final validation receipt that itself depends on this check. On the standalone path, first validate the already successful selected application build, then let the existing composite action build, scan and push the actor and immutable publication artifact. A following required job validates those exact published digests on a fresh disposable Kind runner and writes a separately named, versioned validation artifact bound to the original publication digest and this run/attempt. Do not rewrite the existing publication artifact or rebuild the tested image.

Make actor-artifact readiness an explicit prerequisite. The current main after-gates upgrade does not depend on the qualification-actor job. The new compact check must wait for that exact job and artifact as well as its application inputs. Early runner preparation may still overlap image construction, but its bounded admission must include actor readiness before starting candidate work. A failed, skipped or unavailable actor publication cannot turn into an unbounded artifact wait. Preserve the existing staging-branch/tag HA behavior when no main-only actor job is scheduled. Apply the new actor dependency only where the compact proof is required, rather than accidentally skipping every HA test outside main. Workflow tests must cover default, early success, clean early deferral and non-main paths.

Release selection requires the successfully completed workflow plus its exact required validation artifact. The existing success check is necessary but insufficient if a required job was skipped. A registry push or publication artifact from a failed, cancelled or incomplete workflow cannot satisfy the new contract. Keep the validation job's permissions read-only for repository, artifacts and packages, without publication or cloud credentials. Creating Kind happens on its fresh runner, after any builder Docker-daemon reconfiguration on the publication runner. This avoids restarting Docker underneath an owned test cluster and avoids splitting the publisher into another build system.

The in-progress same-run artifact reader is internal to the disposable proof runner. Bind it to the owning repository, source, run/attempt, original publication digest and exact created cluster. Do not add an allow-incomplete switch to the public tooling selector or release consumer. The standalone validation receipt must match the explicitly selected application and predecessor. A proof for different images cannot be reused merely because source compatibility passes. Existing protected configuration and GKE evidence remain necessary for release eligibility.

Share a CLI/composite action where appropriate. Do not have a workflow holding the qualification-publication concurrency group invoke another workflow that waits on the same group. Distinct per-run/attempt test artifacts and isolated namespaces must not replace the existing publication serialization. The final release consumer still requires successful complete workflow attempts and exact artifact bindings.

**Regression gate**

Use the existing workflow parser and publication tests to cover both entry points, missing standalone application selection, exact input mismatch, stale predecessor, incompatible tooling, failed/skipped/cancelled prerequisites, new-policy proof missing from an old receipt and failed cleanup. Check the dependency graph for a parent-run success cycle, actor-artifact race and concurrency self-wait. Verify that an intermediate publication artifact from an incomplete or failed workflow is rejected by the public consumer, while only the bound internal proof runner can read its own in-progress inputs. A mismatched validation run, attempt, image, fixture or publication digest cannot be combined with it. Confirm the selected lifecycle test actually executes rather than only appearing in YAML. Test cancellation during cluster creation, exhausted cleanup reserve and missing cleanup evidence. A failure before the long HA test must retain its evidence. Do not introduce an unconditional source-check bypass or a second changed-file classifier.

**Completion**

Both normal application builds and compatible standalone tooling publications enforce the required contract. Test-only repairs can reuse compatible application images while proving the changed tools. There is no path that publishes usable new tooling based solely on source tests and an older actor's qualification.

## 4. Make failed staging recoverable through a supported procedure

**Owner and scope**

Staging operations owns recovery. Extend the [quarantine inspector](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/inspect-retained-staging-quarantine.mjs), [catalog readers](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/staging-quarantine-catalog-readers.mjs), [fixture journal](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/qualification/fixture-journal.mjs), [failure report](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/staging-recovery-report.mjs) and the existing maintenance/recovery entry points. The current [cleanup-only recovery](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/retained-qualification-recovery.mjs) intentionally excludes failed rollout/report validation. Keep that distinction.

**Implementation**

1. Finish capturing provenance during normal preparation and fixture creation for the selected retained failed-upgrade case. Bind projects/revisions, recordings, exports, stored objects/assets and physical-resource identities to the exact operation or verified installation baseline. Reuse existing creation receipts, recording correlations, manifests and bounded read-only storage snapshots. Record intents before fixture writes and acknowledgements after them. Do not introduce per-record provenance writes, a new ownership database or production request instrumentation. Do not infer ownership from counts, filename prefixes or a backup. New fixture types need an explicit owning comparison before this recovery path may delete them.
2. Produce one private recovery plan from those receipts and fresh read-only observations. It identifies the first failed check, every unsettled intent, writers, data, routes, volumes and native provider IDs. It says which known recovery procedure applies and which prerequisites remain unproved. Preserve unknowns. Legacy attempts without sufficient provenance require the existing manual investigation. Keep the existing inspector's short limit. Larger catalog/object comparisons run as bounded fixed readers under the same maintenance window. Stream/hash large inventories into the existing private evidence store and retain only identity, generation, digest, bounds and completion references in the Kubernetes journal. Do not put an unbounded object list into a ConfigMap. Explicit page, item, byte and time limits must reject partial or repeated pages and expired evidence.
3. Provide a separate checked-in maintenance entry point for only that failed-upgrade reset, reusing the existing mutation/ownership primitives. Keep the inspector read-only and leave the cleanup-only recovery validator unchanged. Inspection, approval, execution and independent verification remain separate. Preview uses read-only adapters and cannot invoke the mutation entry. A regression must assert that every command issued during preview is read-only. Existing bootstrap and cleanup-only recovery procedures remain available; this work does not generalize them into one reset-anything command.
4. Require the existing separate approval for an exact installation, reviewed action plan and maintenance deadline. Bind approval to the stable original operation, registry, application, namespace and route UIDs, permitted actions and referenced evidence. Keep changing counts, timestamps and API resource versions in observation receipts rather than the stable approval identity. Before mutation, verify their semantic preconditions afresh and use the current resource version as the write guard. A changed owner, enlarged deletion scope, unexplained data difference or expired window invalidates execution. A documented retention removal can be accepted only when existing exact storage/database evidence explains it and the comparison policy was part of the approved plan. Otherwise preserve quarantine. This avoids repeated approval for harmless counter changes without relaxing ownership checks. Generic release spending approval remains insufficient.
5. Reuse withdrawal, draining, process settlement, writer fencing and the final data/ownership recheck. Persist each destructive intent durably before sending it. Delete only approved UID/resourceVersion pairs. Do not remove finalizers, force deletion or touch shared Gateway resources. If a write response is lost, observe its original target and journal without sending it again.
6. Verify namespace, volumes, disks, attachments, route/network resources and retained application closure by their original identities. Verify shared resources and production exclusion. Release only the original lock generation after this proof. A successful maintenance action never changes the failed qualification into a pass.
7. Make interruption recovery observational. Read the previous intent and its exact effect before selecting the next unsent action. Unknown data, owner change, incomplete inventories, active writers, ambiguous deletion or uncertain lock release leave quarantine and report a concrete blocker. They cannot trigger an automatic fresh rollout.

**Regression gate**

Test the supported synthetic partial-upgrade case, missing fixture acknowledgement, foreign catalog entry, owner restart, concurrent new owner, expired approval, interrupted deletion, lost response and residual disk/attachment. Retain existing bootstrap and cleanup-only tests without duplicating their implementations. Cover proven retention removal versus an unexplained missing row/object, ordinary resource-version advancement versus a changed owner, evidence size/page limits and an incomplete private inventory. Assert zero mutation during inspection, durable pre-delete intent, no repeated uncertain write, exact physical closure before lock release and no promotion from recovery. Reuse the existing cases wherever they already establish these properties.

**Completion**

For a newly journaled failed attempt that meets the supported prerequisites, an operator can produce the plan, obtain the required scoped approval, execute and verify recovery using checked-in commands. No copied script or broad scan of mixed sensitive archives is required. Old incomplete evidence remains a supported reason to stop. Staging's single retained installation and quarantine rules are preserved.

The already quarantined run 47573970450/1 predates the complete proposed provenance. The new procedure must not pretend those receipts exist or manufacture them retrospectively. Its recovery remains subject to the existing independently reviewed evidence and the approved scope. Read-only evidence capture or a verified reset never upgrades the failed run's qualification status.

## 5. Enforce one understandable release outcome and a bounded next action

**Owner and scope**

Use the existing [release operator](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/qualification-operator.mjs), [packet preparation](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/scripts/ci/prepare-qualification-packet.mjs), [phase summary](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/qualification-phase-summary.mjs) and [runtime qualification coordinator](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/lib/runtime-qualification-execution.mjs). Do not create another coordinator or duplicate their state in a dashboard.

**Implementation**

1. Derive the public summary from the same journal and validators that decide publication. Show qualification failure separately from successful preservation of quarantine. Include the first failed check, current disposition and the specific next safe action. Preserve incomplete, cancelled and unknown outcomes.
2. Prepare and verify the exact application/tooling packet, predecessor and staging-reuse evidence before starting the short approval clock. Keep the existing read-only capacity wait and final hosted quota recheck. Capacity observation does not reserve resources. Nothing should ask for a fresh start window while still waiting for its own input build or recovery.
3. Keep one deadline owner for each existing operation and its children. Propagate remaining time through the relevant adapter, abort signal and process shutdown. Observational retries share the original deadline. Cleanup keeps its existing separate allowance. Expiry ends the wait with a specific failed/unconfirmed result and retains locks where closure is unproved. It cannot silently create another allowance.
4. Make the existing stopping rule operational in the packet/handoff. After failure, require the first failed check or an explicit unknown cause, the proposed change, its focused validation and verified staging disposition before a new dispatch. Refuse automatic replay of a failed or uncertain operation. Do not infer a defect from a job label or automatically increase deadlines or quota.
5. Archive sanitized failure facts and a private evidence index as the failure occurs, before cleanup can remove evidence. Actor/runner loss may leave only earlier receipts. Reports must state which facts were observed and which remain unavailable. Keep raw capabilities, credentials, kubeconfigs and request bodies out of public summaries.

**Regression gate**

Use existing operator/deadline tests for a delayed dependency, wall-clock correction, expired admission, cancellation, child still shutting down, lost dispatch response, failed archival and uncertain lock release. Test that clean quarantine preservation cannot produce an idle/reusable result or a passing qualification. Confirm every final dispatch still rechecks the exact approved inputs and live prerequisites.

**Completion**

One failed run provides enough evidence to choose diagnosis, bounded observation or the specific approved recovery path. No process can wait indefinitely or restart a spent approval. The failure report and authoritative gate agree.

An unknown cause remains a blocker to another identical qualification. A diagnostic rerun must have a concrete additional observation or changed test and pass the same applicable input, reuse and authorization checks. A new run ID, fresh approval or successful recovery alone is not evidence that retrying the failed scenario will produce a different result.

## Delivery order and validation

1. Complete section 1 first. The reviewed main upgrade check failed, and this section addresses a reproducible defect in its readiness predicate. Add the missing-required-session regression before changing the predicate. Recheck the actual click path before assigning the historical failure a final cause. A repaired predicate without an exercised real click does not close that blocker.
2. Implement sections 2 and 3 together in small reviewable changes. Start by checking the tool/server matrix and moving the existing narrow budget regression ahead of unrelated long tests. Then connect one valid compact upgrade and its post-idle ownership checks. Prove each branch locally before making it mandatory. Record the standalone and main hosted costs before adopting the proposed prerequisite. Until then, describe that gate as open. Existing source, scan, lineage and runtime requirements stay blocking during any pilot. New-contract eligibility must switch atomically in the consumer and proof validator, with regression coverage for missing/old proof. A pilot pass alone cannot certify a release.
3. Complete section 4 for the selected fully journaled failed-upgrade path and the remaining section 5 gaps before the next cloud staging attempt. Preserve the already supported recovery modes. Do not delay the release to build a universal recovery framework, invent another application release or reimplement existing summaries/deadline machinery. Reuse the existing fixtures and integration setup to verify only the changed recovery and summary behavior. Do not spend a staging run to debug a read-only comparator or state transition that can be exercised locally.
4. Run source, workflow, native provider and changed-browser checks appropriate to the final diff. Use the existing pinned tools and runners. Preserve existing required suites and run the connected real API scenario once per applicable input set. Broaden testing only for changed behavior, a new failure or an unresolved assumption.
5. Review the exact immutable application/tooling pair, green server prerequisites, independently verified staging reuse, current capacity and available approval window. Prepare the packet before seeking the final build-specific start approval. The old failed staging installation may be reset only under its approved scope and after its prerequisite CI succeeds.
6. Start one guarded hosted qualification with the approved spending/time cap. Require the full original responses, separate five-minute observation, durable recordings, accepted-work settlement and verified clean idle. If any check fails, preserve evidence and use the stopping/recovery procedure. A cloud-only discrepancy requires its own focused diagnosis before another attempt.
7. Run the protected production preflight and guarded production rollout of the same qualified digest under the existing authorization. Recheck live predecessor/configuration before mutation and verify actual deployment acceptance afterward. A green build or successful reset alone is insufficient.

This document records planning and reassessment. No reset, staging run or production deployment was started by this work. An existing reset approval still requires its original live ownership, activity, inventory, CI and time-window checks before execution.

## How we will know the design improved

Implementation evidence must include both release entry points, one valid real compact upgrade, post-idle ownership/predecessor-mapping checks, the real single-click browser behavior, rejection of the invalid same-image upgrade, meaningful negative checks of the current identity/guard contract and an interrupted recovery that resumes without replay. Keep historical reproducer results tied to the exact tools that produced them. Record a second full retained upgrade when a valid subsequent candidate is available through routine work. Its absence must not be hidden by certifying a no-op as an upgrade. Missing required evidence leaves the corresponding gate open.

Track the next five routine application candidates in the existing handoff. Group all attempts by intended candidate and retain failures and abandoned candidates. Measure first-attempt qualification success, defects first found only in GKE, time to the first actionable diagnosis, failure-to-independently-verified reuse, total candidate-to-production time, runner-minutes and incremental staging cost. Record unknown timestamps as unknown. Avoid assigning the historical time between jobs to a particular activity.

The initial operational goals are no repeated unexplained failure, no manual reconstruction for new fully journaled fixtures and no release result that conflicts with its cleanup or evidence state. These are goals to verify, not current measurements. A few successful runs do not establish a statistical reliability guarantee. Five-minute request protection, cleanup/ownership invariants, staging resource reservations and production safeguards remain mandatory regardless of the metrics.

## Research informing the plan

- [DORA on test automation](https://dora.dev/capabilities/test-automation/) recommends fast feedback, developer ownership and maintaining a trustworthy suite. Its brownfield guidance favors a few valuable acceptance checks and improving changed behavior over retrofitting exhaustive tests. This supports connecting the missing lifecycle while keeping the fast source cases.
- [AWS on safe automated deployments](https://aws.amazon.com/builders-library/automating-safe-hands-off-deployments/) describes integration tests against real dependencies and pre-production checks that run old and new versions together. This supports the actual predecessor/candidate journey. Rivet still needs its own compact configuration and provider checks.
- [Martin Fowler on nondeterministic tests](https://martinfowler.com/articles/nonDeterminism.html) identifies isolation, asynchronous behavior, time and resource leaks as recurring causes. It recommends completion signals or bounded polling instead of fixed sleeps. This supports explicit fixture acceptance and observed transitions without relaxing the protection deadline.
- [Google SRE on canarying](https://sre.google/workbook/canarying-releases/) emphasizes user-relevant, attributable release signals and warns that poor thresholds and excessive signals can undermine trust. This supports separate caller, deadline, recording and lifecycle results with clear evidence.
- [Google's investigation of flaky tests](https://testing.googleblog.com/2017/04/where-do-our-flaky-tests-come-from.html) found a strong relationship between test size and flakiness in its own suite. It does not quantify Rivet's failure rate. Keep most permutations in small tests and retain only the real integration cases needed to validate those tests' assumptions.
- [AWS on timeouts and retries](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter) explains that a timed-out call may still have changed remote state. This supports keeping the existing non-replay rules and bounded observation of original identities throughout the redesign.
