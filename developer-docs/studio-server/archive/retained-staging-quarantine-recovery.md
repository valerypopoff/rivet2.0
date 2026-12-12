# Recover a partially upgraded retained staging installation

Use this procedure when a focused staging upgrade failed after it created fixtures. Its original result stays failed. Reusing the installation requires a separate recovery decision. The ordinary [cleanup-only and empty-bootstrap procedures](automated-runtime-qualification.md#explicit-cleanup-only-recovery) cover different cases.

Recovery public-readiness checks load freshly verified installed Helm settings
before observing frontends. An interrupted maintenance context must not use
regional/replicated defaults for a compact/singleton installation. The same
placement, endpoint health, API readiness and bounded observation requirements
still apply. With `--token-stdin`, acquire credentials whose actual ISO expiry
covers the entire execution window plus margin; the plain token alone provides
no lifetime guarantee. Keep tokens in memory/stdin, never in receipts or logs.

Recovery exec reads use explicit Kubernetes status-channel completion. Stderr is
diagnostic output; adding a diagnostic sink must not change whether the command
succeeded. A confirmed failing command has a typed, bounded exit code. A lost,
invalid or late status remains an unknown outcome and is never replayed by the
transport. Exit failure does not prove that a mutating command had no effects.
Accepted-work observation may wait again only for exit code 1 on the same unready
owner; Ready owners, other exit codes, generic errors and unknown outcomes stop.

The CLI's `rivetStagingRead` diagnostic identifies accepted-work metrics, backend
metadata or web assets. Metadata readers retain their original nonzero exit while
their small structured stderr report crosses the real exec transport. The same
formatter filters reports at emission and receipt: only source-owned reader/error
names, bounded source positions and stage/table/count information are retained.
Raw stderr, exception text, credentials and row/object contents are not printed.
Malformed, foreign, ambiguous or oversized diagnostic reports are omitted; the
original command failure remains authoritative. Diagnostics never establish
settlement, preservation or reusability.
Diagnostic bookkeeping does not modify the original error, including shared or
frozen cancellation errors. The real PostgreSQL/MinIO fixture forwards stderr
through its existing command adapter and checks that contract with a harmless
warning control; its successful process status remains independent of warnings.
Exit codes are decoded only for `reason: NonZeroExitCode`, as in the
[Kubernetes client decoder](https://raw.githubusercontent.com/kubernetes/client-go/master/tools/remotecommand/v4.go).
Stderr remains a separate stream in the
[JavaScript exec client](https://raw.githubusercontent.com/kubernetes-client/javascript/main/src/exec.ts).

## Acknowledged preparation with a failed pre-install upgrade

Use the same recording-preserving entry point,
`deploy/studio-server/scripts/maintain-retained-staging-reuse.mjs`, when preparation
was acknowledged but the upgrade failed **before any application Helm write**.
It does not support a partly applied upgrade, a changed predecessor, an unknown
write or missing origin proof. Those cases remain quarantined for their owning
reconciliation procedure. Destructive reset and successful-upgrade qualification
recovery remain separate paths.

The recovery checks have distinct jobs:

- Authenticate archived baseline/settled inventories against their original
  acknowledgements, hashes, operation and namespace. Capture validates ownership
  before acknowledging it. An old inventory need not include projects created
  later and cannot establish that all writers stopped.
- Check every terminal acknowledged project and retained-data ownership against
  the fresh inventory. Missing/foreign projects remain stops.
- Compare configuration with the exact reviewed snapshot bound to the plan hash
  through inspection, execution, resumption and independent verification. Detect
  additions, edits, deletions and missing tables. Never verify against fresh data
  supplied as its own reference. Ordinary configuration comparison can span
  successive owners of the same installation; the recovery reference remains
  bound to its exact operation and plan.
- Reconcile normal retention between the archives and the review snapshot.
  An absent recording needs a completed `workflow-recording-retention` receipt
  for its actual recording file, which must also be absent. Both inventories
  must include the deletion queue: a receipt already completed in the archive
  cannot be reused. A new receipt or an observed pending/blocked-to-completed
  transition establishes order without assuming synchronized database, actor
  and operator clocks. A valid completion timestamp is still required.
  Every related object must be either still referenced and unchanged, or fully
  deleted with its own matching receipt. A retired project snapshot needs
  `workflow-recording-snapshot-retention`; that receipt can also explain the
  recording's reference to the same shared snapshot.
  Pending/blocked receipts cannot prove a deletion. Manual/project deletions,
  changed surviving rows and unexplained loss still stop inspection. Shared objects required by surviving
  history must remain unchanged.
  A pending deletion with its file still present is unfinished cleanup, not a
  completed retention outcome. The snapshot registry itself does not count as
  a live consumer of an otherwise unreferenced object. Only references preserved
  across cleanup count; a project/revision catalog entry scheduled for removal
  cannot keep an auxiliary recording file safe through the handoff.
- Preserve every recording/history row and referenced object in the **reviewed
  snapshot** through cleanup, resumption and independent verification. No new
  retention allowance applies after that fixed reference. The recovery tool
  never deletes recordings itself.

Retention also changes the corresponding run-evidence row through the database
deletion trigger. A surviving status of available cannot accompany an expired
recording. Fresh inventories include a hash of all fields except the four
that this trigger changes, and confirm the deleted state with no manifest or
pending bytes. Inspection permits only the matching recording's transition with
that hash unchanged; the evidence row cannot disappear. Historical archives
without this extra hash cannot establish unchanged pre-deletion evidence fields.
Their matched transitions are explicitly counted as `legacyEvidenceUpdates` in
the private plan's `preservation.retention` summary for review. This limitation
does not affect the exact preservation check from the reviewed snapshot onward.
Original archives, hashes and failed qualification results are never rewritten.
Inspection also prints these bounded retention counts, including legacy limits,
alongside the plan hash. It does not print recording identifiers or object keys.

Provider preparation establishes preservation-compatible recording limits before
fixture execution: zero age and per-endpoint retention, and an observed zero
byte-retention limit in the actual backend/execution processes. Existing
maintenance and capacity/spend safeguards stay active. Proxy timeout setup and
observation finish before baseline capture. Later upgrade/autoscaling/overlap
paths verify read-only; they cannot repair settings or inherit a manually assigned
readiness flag. Writes use existing ETags, phase intents and no-replay handling.
Retention and proxy observations share one running-process inventory comparison.
Both reject changed Pod UIDs, restarted containers or changed owner membership;
list ordering is immaterial. Parallel proxy reads all settle before a failure
returns, preserving the first read error under the existing managed deadline.
A failed read is never retried as a successful observation.

A single historical runtime-setting discrepancy can appear in the private plan as
configurationReview, kind unattributed-runtime-limit-change, with the known
runtime limit key and exact old/new row hashes. This is a proposal, not proof of
its writer. Other keys, multiple changes, missing settings and changes to other
configuration tables stop planning. Review the exact non-secret current runtime
policy and reconcile the original write when possible. Inspection includes this
proposal in its result; the existing approval's planHash binds the exact proposal
and snapshot. An approval for the previous plan cannot authorize a changed one.
No additional confirmation hash, journal or allow-changed-settings flag is used.
Never rewrite archives or move a reference to make validation pass.

Normal, evidenced retention is not a restoration prerequisite. Already-missing
originals without matching completed retention evidence still stop inspection.
If restoration is needed, exact originals and a separate reviewed approval are
required. Counts, zero pending writes, replay and silently dropping missing IDs
are not substitutes. The CLI emits bounded
rivetStagingPreservation diagnostics with table/count/hash information, without
recording bodies, principal identities or raw object keys.

The existing explicit observation-table classification is applied before fetching
table rows. Monitoring history, maintenance leases/reconciliation observations
and replica status do not consume protected-data row or byte budgets. Their
schema is still read and must contain no artifact-reference columns; unknown
tables and every configuration, workflow, recording and outbox table retain the
original complete-inventory limits. There is no wildcard or truncated success.
An empty observation array in a fresh snapshot is this projection, not evidence
that the physical table is empty. No observations are deleted, and archived
snapshots and their acknowledged hashes retain their original representation.

`managed_reconciliation_findings` belongs to that same observation class as
`managed_reconciliation_state`. Its `subject_key` is a scanner finding, not an
owned blob reference: findings cannot authorize deletion, relax object ownership,
or explain missing recordings. The collector verifies the exact known column
set before projecting findings out of the preservation comparison. It leaves
physical rows untouched. Unknown tables and schema changes still fail closed.
Historical snapshot bytes/hashes remain unchanged; only the existing comparison
policy recognizes this table. The connected PostgreSQL/MinIO regression seeds
nonempty findings before collection and verifies their survival through recovery
and next-owner preparation, alongside all recordings and stored objects.

The December 11 read-only staging summary observed two open workflow findings of
kind `unreferenced-object-candidate`, with no missing-reference or recording/run
findings. That observation diagnoses the classifier omission; it does not approve
those candidates for deletion or replace fresh data-preservation admission.

Local repair validation: 242 focused checks passed with no skips. The real
PostgreSQL/MinIO journey passed with 752 recordings and all three seeded findings
preserved through recovery and next-owner preparation. TypeScript, test policy,
formatting and documentation links passed; independent Docker queries found no
remaining fixture containers or networks. These are local repair results, not
fresh staging admission or release qualification. The changed shared tooling
must be delivered before a cloud qualification can use this classification.

Independent completed-recovery verification uses the exact `verifyRetainedReuse`
entry shared with CLI `--mode verify`. Secret loading is separate from active
ownership: ordinary actors still require their active owner, while this read-only
entry binds reads to the completed journal, unchanged idle application UID/record
and released lock before and after access. It preserves all secret UID checks
and refuses registry credential rotation. It never reacquires an owner or replays
cleanup. Regressions cover both receipt protocols, changed completion/secret/
settings, a new owner before or during reads, failed readiness and a reacquired
lock. The real PostgreSQL/MinIO journey runs the same verification entry after
completion with actual preservation reads and controlled provider/readiness seams.
Local validation passed 377 checks (one existing opt-in skip), API TypeScript,
policy/docs/format checks and the real-store journey preserving 752 recordings.
The regression also invokes the former owner-only secrets call after completion
and confirms that it still fails: only the completion-bound verification path is
changed. A fresh read-only hosted verification is still required.

### Local recovery after the original VM was deleted

For initial recovery planning, the clean reviewed local commit can be used without
publishing another actor image. This does not qualify a release or change the
separate published-tooling requirements for cloud qualification or interrupted
recovery resumption. Application images and their build evidence remain unchanged.

The existing `--writer-proof` input also accepts protocol 1 with kind
`provider-vm-deleted`, the original `writer` and `node`, `observedAt`, and a
`provider` object containing `projectId`, `zone`, decimal-string `instanceId`,
Compute `operationId`, exact original Node audit `bindingAt`, and ISO `from`/`until`
audit bounds (at most 31 days). Reads select that exact event and only required
identity fields; they do not enumerate the Node's complete status history.
These fields are lookup hints, never self-asserted authority. The local command
re-reads authenticated Google audit records for the original Node UID, cluster,
provider path and numeric VM ID, matching successful deletion start/completion,
and a current exact-VM 404/notFound. It requires fresh original actor absence and
Node absence on every exit check. Missing permission, incomplete pagination,
unknown identities, failed deletion or budget exhaustion stops recovery. Older
Ready-node proofs retain their existing representation and validation.

The observer and preservation planner use the same maintenance-proof format
validator. A plan records either supported proof without renaming its kind;
the format validator itself never establishes physical exit. Execution rebuilds
the canonical plan and requires live writer-exit verification at every mutation
guard. Saved JSON or an approved plan cannot replace authenticated provider
reads. Connected regressions cover saved input through the real CLI planner,
executor and next-owner admission for acknowledged and legacy recovery, plus
failed provider evidence, a returning actor and a missing verifier. The separate
automatic actor-loss takeover contract remains Ready-node-only: it has no VM
deletion verifier and cannot inherit this local-maintenance capability.
The real PostgreSQL/MinIO recovery journey also uses this proof and re-verifies
the provider evidence through controlled authenticated HTTP responses at its
execution guards. It keeps the physical database, object storage, recordings and
next-owner transition real; it is not evidence of a fresh GCP recovery.

Local proof-to-planner repair validation passed 448 checks with two existing
platform/opt-in skips and the API TypeScript check. The connected regression
reproduced the exact kind mismatch against the pre-fix planner and passes with
the shared validator. The real-store journey passed with 752 recordings and all
seeded findings preserved. These results do not replace fresh hosted admission.

Run `yarn node --test deploy/studio-server/scripts/staging-vm-deletion.test.mjs
deploy/studio-server/scripts/retained-staging-reuse.test.mjs` for the focused
provider/maintenance regressions. Provider tests use controlled HTTP responses;
fresh read-only inspection must prove actual cloud evidence before execution.

1. Run `--mode inspect --operation rivet-q-RUN-ATTEMPT --settings SETTINGS
--kubeconfig KUBECONFIG --bucket BUCKET --output NEW_PLAN.json`. Supply the saved
   `--writer-proof FILE` when required. Do not supply a new bootstrap operation.
   The planner chooses acknowledged recovery from the original baseline receipt;
   an invalid receipt cannot fall back to legacy import. It verifies original
   baseline bytes/hash and any recorded settled evidence, unchanged namespace,
   original lock and worker exit, accepted-work settlement, data-origin proof,
   physical store identities, deployed predecessor values/revision and every
   live application image. Inspection is read-only and has a two-minute deadline.
2. Keep the plan with its `.snapshot.json`, `.baseline.json` and, only when
   originally recorded, `.settled.json` sidecars. The fresh metadata inventory
   must explicitly report zero pending recording persistence. An absent count or
   known pending write blocks admission. Live execution/verification requires
   the same explicit zero for legacy plans, including plans predating this field. It is preservation evidence, not a
   global shutdown receipt or a replacement for an absent historical baseline.
   The existing backend drain cannot be used to establish in-place cleanup
   readiness because it permanently retires the serving API. No new reversible
   shutdown mechanism is introduced. Before/after checks must preserve every
   reviewed recording/history row and referenced object and reject unclassified
   changes. An unexplained background mutation blocks completion.
3. Review the exact plan hash, original fixture IDs, recordings, images and
   actions. Obtain a separate approval with `approved:true`, `planHash`,
   `startsAt`, `expiresAt`, `preserveAllRecordings:true`, `newDeployment:false`.
   `preserveAllRecordings` applies to all recordings in the reviewed inventory;
   it does not promise to restore recordings that expired before that review.
   Review any `preservation.retention` counts, including legacy evidence limits.
   The window cannot exceed twenty minutes. Run `--mode execute --plan PLAN
--snapshot PLAN.snapshot.json --approval APPROVAL` with the same target flags
   and a fresh output path. Execution requires the clean reviewed commit. It
   cleans only acknowledged fixtures, restores the same release's idle profile
   and releases the original guards and lock. It cannot install a candidate,
   recreate/replay a fixture, or delete recordings or stores.
4. After interruption, use the same plan, sidecars, journal and original window.
   Observe unknown results; do not replay them. The repaired-tool resumption
   procedure below handles a separately reviewed tooling change. Independent
   `--mode verify --plan PLAN` checks this exact completion plan, recordings,
   live predecessor images/revision, idle execution pool, public readiness,
   accepted work and original lock absence before reporting reusable.

Native and previously imported data origins are carried forward unchanged. The
current plan/journal supplies maintenance authority independently of that older
origin. The application record remains protocol 2; acknowledged recovery writes
completion **receipt protocol 2**, which older receipt readers must reject.
Legacy partial preparation retains receipt protocol 1. Both results explicitly
record `qualificationPassed:false`: a reusable staging installation does not
qualify the failed release or authorize production.

The connected local regression uses the same CLI inspection/planner, executor,
completion validator and next-owner admission, with real PostgreSQL/MinIO for
recordings and cleanup. It retains all 751 older recordings plus the failed
attempt's recording, rejects pending persistence, resumes a lost completion
reply and creates the fifth owner's fixture. Kubernetes/Helm/lock observations
are controlled substitutes in that fixture; it does not certify live cloud
permissions or deployment readiness.

## Partial preparation and legacy origin import

A failed preparation without an acknowledged baseline cannot use the destructive
reset below or a successful-upgrade cleanup receipt. Use
`deploy/studio-server/scripts/maintain-retained-staging-reuse.mjs` for the explicit
in-place import. It preserves the failed registry, recordings and storage; it
can unpublish/delete only the original acknowledged fixture and restore its idle
profile and temporary store guards. It cannot install an application or execute
a workflow.

1. Run `--mode inspect --operation rivet-q-RUN-ATTEMPT
--bootstrap-operation rivet-q-ORIGINAL-ATTEMPT --settings SETTINGS
--kubeconfig KUBECONFIG --bucket BUCKET --output NEW_PLAN.json`.
   Optionally supply `--writer-proof FILE` with the canonical earlier
   `proveStagingWriterExit` observation. The file may contain the bare observation
   or the saved `WRITER-EXIT.private.json` receipt `{ "at": ..., "proof": ... }`.
   The receipt time must match `proof.observedAt`; extra envelope fields are
   rejected. The saved file is validated before source inspection, credentials
   or cluster setup. Locate and check the original operation's saved receipt before
   adding a new proof mechanism. Both formats retain exact writer and node
   identity checks. Current actor absence is still required;
   the original Ready node need not survive indefinitely. Inspection checks the
   original identities, native PostgreSQL/MinIO ownership projection, accepted
   work and exclusive lock. It writes a private plan and `.snapshot.json`.
   Missing Pods/Nodes, an empty Compute inventory or a deletion request alone do
   not replace that canonical observation. Google Cloud deletion verification is
   corroborating evidence, not a new supported `writerExit` kind.
   Only an explicit missing-Pod response establishes absence. A present response
   must identify the requested Pod name/namespace and contain a nonempty string
   UID; an incomplete or misrouted response blocks recovery. A valid replacement
   UID does not revive the original writer. Saved observation times must be
   strings with valid dates, for both bare and wrapped receipts.
2. Review the exact plan hash, original bootstrap/application/namespace and
   PVC/PV identities, fixture IDs, retained history, image manifest and actions.
   A legacy three-field origin is identity history, not proof of initially empty
   stores. This path records a **reviewed legacy import**, never a fabricated
   `bootstrapOrigin` or missing prepare/baseline acknowledgement.
3. Obtain a separate approval file with `approved:true`, `planHash`, `startsAt`,
   `expiresAt`, `preserveAllRecordings:true`, `newDeployment:false`. Its window
   cannot exceed twenty minutes. Do not reuse a qualification's consumed
   approval or silently extend its cleanup deadline. Execute with the same
   target flags, `--mode execute --plan PLAN --snapshot SNAPSHOT
--approval APPROVAL --output NEW_RESULT.json`.
   Execution also requires the clean Git commit recorded by inspection. A plan
   made during development is diagnostic; regenerate it from the final validated
   commit. Use `--token-stdin` to supply a bounded credential on stdin when needed.
4. On interruption, inspect the journal and rerun the same command inside that
   original approval window. The journal retains each mutation intent. Only an
   observed result or a never-issued next action can advance; an unknown result
   cannot be replayed. A new window requires a separately reviewed decision.
5. Run `--mode verify --plan PLAN` with the same target flags and a fresh output
   path. Keep full production health and next-release installed permissions,
   worker capabilities and protected preflight checks in the release packet.
   This maintenance result is not a staging qualification or production approval.

### Inherited first-install idle and repaired-tool resumption

Before fixture cleanup, execution now performs read-only admission through the
same idle-transition implementation it will use later. A first deployed Helm
revision without any rollout guards can observe its owned normal backend PDB
only with its original native-bootstrap authority, the reviewed legacy import
bound to this maintenance plan, or the acknowledged recovery's preserved origin
and separately fenced plan/journal. It cannot use an unrelated origin, held PDB,
partial guard map or later revision.
The normal-budget observation does not claim a historical upgrade happened.
An existing idle write intent must already match live values; it is never replayed.

If recovery stopped and a code repair is required, do not rewrite the old plan,
its source, journal or completed actions. Validate and publish the repaired clean
tooling first. Run the same CLI with `--mode admit --plan ORIGINAL_PLAN
--snapshot ORIGINAL_SNAPSHOT --output NEW_ADMISSION.json` and the same target
flags. This read-only mode requires the existing journal and follows the actual
recovery admission, including idle feasibility, writer absence, accepted work,
retained recordings, stores and lock. It returns the current journal UID/hash
and actual tooling source without creating a journal or changing its state.
Review the
remaining actions and create a new private approval envelope:

```json
{
  "kind": "retained-staging-reuse-tooling-resume-v1",
  "planHash": "ORIGINAL_PLAN_HASH",
  "toolingSource": { "sha": "NEW_VALIDATED_FULL_SHA", "clean": true },
  "journalUid": "EXISTING_JOURNAL_UID",
  "journalRecordHash": "REVIEWED_CURRENT_RECORD_HASH",
  "authorization": {
    "approved": true,
    "startsAt": "NEW_WINDOW_START_ISO",
    "expiresAt": "NEW_WINDOW_END_ISO",
    "preserveAllRecordings": true,
    "newDeployment": false
  }
}
```

The authorization still cannot exceed twenty minutes. Supply this envelope to
`--approval` with the **original** plan and snapshot. No top-level `approved`
field is allowed: old tools must reject the new form. The repaired tool checks
its actual clean source, original canonical plan, exact journal UID and reviewed
record hash before appending this approval to the existing journal. A committed
approval receipt can be observed after an interruption inside the same window;
completed cleanup is skipped, and uncertain writes retain their original
reconciliation rules. A different source, changed journal or expired approval
stops execution. No new plan/journal or retroactive bootstrap proof is created.

Recovery writes a separate control-namespace completion journal. While that
completion is active, the application record uses protocol 2 so older readers
refuse it. The shared reuse validator binds its journal UID/hash, original failed
record, application nonce, namespace, manifest, origin and bounded retained
history. It accepts the record only after the original lock is confirmed absent.
The next normal finish clears the active completion reference; the independent
journal and original failure remain audit history. Publish compatible tooling
before activating this format. No historical private per-run adapter is an
alternative admission contract.

### Use the same procedure for every failed upgrade

Keep the failed run, original lock and both closed admission switches in place. Select the independently approved staging settings, kubeconfig, context and evidence bucket. Allocate a fresh access-restricted directory for the receipts. The normal entry point takes the GitHub run and attempt. It does not need a copy of the actor archive or a script edited for this installation.

```powershell
$inspect = 'deploy/studio-server/scripts/inspect-retained-staging-quarantine.mjs'
$scope = @('--run', $runAndAttempt, '--settings', $stagingSettings, '--context', $approvedStagingContext,
           '--kubeconfig', $approvedKubeconfig, '--bucket', $approvedBucket, '--token-stdin')
gcloud auth print-access-token | yarn node $inspect @scope --output "$privateDir/inspection.json"
if ($LASTEXITCODE -ne 0) { throw 'Keep staging quarantined' }
```

1. **Inspect.** The command locates the original operation, terminal state, prepare receipt and closed setup writer. It rejects ambiguous snapshots or incomplete indexes and checks the size, generation and SHA-256 of every downloaded object. It verifies the original lock and cluster, namespace, registry and retained application identities. It checks the dedicated runner namespace and samples the existing active-run gauge across stable execution containers. An active run, unavailable sample or change of owner stops the procedure. The observation has a two-minute deadline. A zero sample is a point-in-time observation.
2. **Review and fence.** Follow **Establish what a reset would destroy** below. Record separately approved data provenance, physical inventory, preservation of shared resources, actions and maintenance deadline. Before starting approved maintenance, repeat the live check against the first receipt:

   ```powershell
   gcloud auth print-access-token | yarn node $inspect @scope --recheck "$privateDir/inspection.json" --output "$privateDir/recheck.json"
   if ($LASTEXITCODE -ne 0) { throw 'Ownership, activity or evidence is unconfirmed' }
   ```

   To compare the fixture catalog during that same recheck, add `--catalog-session "$privateDir/session.json" --catalog-output "$privateDir/catalog.json"` to the command. Use an existing authenticated staging session. The restricted session file contains `origin` (the exact HTTPS staging origin), `cookie` (only the `rivet_ui_token=…` pair) and, if needed, `bearer` (the staging API token without a prefix). Never put a credential in argv, Git, Actions logs or the report. Remove the session file after use. Use fresh output paths. Archived mode and control closure do not accept these options.

   The inspector compares the original fixture folder and project IDs, original revision ownership, and the current revisions in the complete authenticated tree and a read-only PostgreSQL snapshot. It checks for foreign root entries. It refuses the tree read if legacy draft statistics would need backfilling. Export IDs are compared with the current manifest and archive object names in the installation's MinIO export catalog. An expired export or missing acknowledgement cannot be passed on the strength of an empty listing. Archive contents, object versions, recording ownership and other application tables still need their independent checks below.

   The reads run under the existing two-minute inspection deadline. PostgreSQL, MinIO and the combined backend must each have an unambiguous live owner. The fixed SQL and export listing have five-second inner limits and a 512-row or object limit per collection. The HTTPS request forbids redirects and caps the tree at 1 MiB. A route that cannot serve the tree leaves the comparison incomplete. A private report records `catalog-matched`, `foreign-or-changed` or `incomplete`. Either of the last two exits unsuccessfully. If the enclosing ownership or lock recheck fails, there is no valid comparison receipt. Even a match cannot establish safe deletion. Keep quarantine until the separately approved maintenance, fencing and physical checks succeed.

   Kubernetes can omit `kind` on items inside a typed list. The reader accepts
   that omission only inside a verified `PodList` or `HTTPRouteList`; an explicit
   wrong item kind or incomplete list remains an error. Individually fetched
   controllers still require their kind, and namespace, UID, owner chain,
   deletion state, volume and route checks remain mandatory.

3. **Perform only the separately approved maintenance.** Follow **Separate approval and reset** below, including route withdrawal, writer drain, fresh data and physical checks after fencing, preconditioned deletion, verified provider-resource absence, and release of only the original lock. Keep the lock if any check is incomplete. Neither inspection command grants write permission or replaces this step. If the stores must be stopped for an offline inspection, require that separate proof before deleting them.
4. **Verify closure independently.** After physical cleanup and lock release are separately proved, use the original receipt again:

   ```powershell
   gcloud auth print-access-token | yarn node $inspect @scope --verify-control-closure "$privateDir/inspection.json" --output "$privateDir/control-closure.json"
   if ($LASTEXITCODE -ne 0) { throw 'Do not admit another rollout' }
   ```

   This checks the original failed terminal and unchanged closed registry, shared Gateway identity, absence of the staging namespace and application record, empty runner namespace and absence of the cloud lock. Keep the physical disk, attachment and load-balancer absence receipts alongside this control-plane receipt. It cannot certify physical cleanup, change the original failure, or authorize a new release.

The private inspection report includes the earliest recorded failure, whether accepted work settled, the fixture creation receipts, and the remaining staging routes, claims and application controllers observed by the inspector. It lists the checks still required for reuse. A fixture intent without a receipt means the original write needs investigation. Older runs can have no creation journal. Neither case allows an automatic retry or deletion. The resource list guides the complete physical inventory below.

If folder creation was dispatched and the acknowledgement was lost, the failure report includes the original folder request ID. The coordinator records the intent before the request and only uses the returned folder after its identity has been recorded. Keep staging closed while reconciling that request.

After verifying admission ownership, the coordinator attempts to save a private `recovery-report.json` on failure. It writes identical bytes to the runner and the original operation’s immutable evidence prefix. The job summary says which copy was confirmed. On a qualification failure the coordinator makes bounded reads of the original registry and namespace after any attempted settlement and cleanup. A missing observation stays unknown.

If preparation failed before a terminal state existed, the terminal hash and qualification outcome are null. A passing state held only in memory also cannot establish that qualification completed. If the coordinator failed after qualification returned successfully, the report preserves the verified idle result and identifies the later failing step. Check the original evidence and lock before reuse. An uncertain lock release never triggers another release or a live inventory read. The report never authorizes a reset. A terminated runner may leave only earlier journal entries. Use the independent inspector for a current observation of a quarantined installation.

Record staging duration and recovery duration independently. Control closure alone leaves `failureToVerifiedReuseMs` null. Once the maintainer has checked physical cleanup, shared resources and production health, use the final independent closure check to record the time that staging was verified reusable. Keep the actual approved maintenance evidence private. The following example takes its digest and binds the maintainer�s review to the original inspection. Run it **only after reviewing that evidence**. Use fresh output files.

```powershell
$original = Get-Content -LiteralPath "$privateDir/inspection.json" -Raw | ConvertFrom-Json
$review = [ordered]@{
  protocol = 1
  kind = 'reviewed-staging-reset'
  operationId = $original.operationId
  namespaceUid = $original.namespaceUid
  registryUid = $original.registryUid
  originalTerminalHash = $original.originalTerminalHash
  evidenceSha256 = (Get-FileHash -LiteralPath $reviewedMaintenanceEvidence -Algorithm SHA256).Hash.ToLowerInvariant()
  physicalCleanupVerified = $true
  productionHealthVerified = $true
  reviewedAt = [DateTimeOffset]::UtcNow.ToString('o')
}
New-Item -ItemType File -Path "$privateDir/reviewed-reset.json" -Value ($review | ConvertTo-Json) -ErrorAction Stop | Out-Null
gcloud auth print-access-token | yarn node $inspect @scope --verify-control-closure "$privateDir/inspection.json" `
  --reviewed-reset-receipt "$privateDir/reviewed-reset.json" --output "$privateDir/final-closure.json"
if ($LASTEXITCODE -ne 0) { throw 'Recovery remains unconfirmed' }
```

The resulting private receipt puts `stagingDurationMs` alongside `failureToVerifiedReuseMs`. Reuse time is the first recorded observation after both maintenance review and independent closure. Preserve the first final receipt. Historical runs without a failure timestamp have no measurable recovery duration. These timing fields are telemetry. They cannot clear quarantine or admit a release.

For previously exported evidence, the four-file inspection below remains available. It does not produce a fresh execution activity sample and cannot be used as a run-mode baseline. An empty bootstrap, failed cleanup, missing prepare receipt or uncertain operation uses its own documented recovery path. Do not manufacture a replacement receipt.

## Inspect before changing anything

1. Keep staging admission closed and hold the original shared qualification lock. Check both the repository and staging environment admission flags, all active staging workflow runs, production health and the installed production manifest. Recover the original actor archive, phase journals and terminal report from the private qualification evidence bucket. If cleanup could not finish, first settle accepted work and verify quarantine using the canonical provider cleanup with `qualificationPassed: false`. Do not edit the failed run's terminal report.
2. Use the repository's pinned Node and kubectl. Select the staging kubeconfig, context and evidence bucket from the approved installation. Verify the production exclusion against the protected production coordinates and live cluster and namespace identities, as [hosted preparation](https://github.com/valerypopoff/rivet2.0/blob/studio-server-2026-12-12-8175af8c8/deploy/studio-server/scripts/prepare-hosted-release.mjs) does. Save those checked staging settings privately. Copying an exclusion solely from the failed operation would defeat this independent check.
   Use the archived `operation.json`, original terminal `NNN-state.json` and the successful prepare worker's JSON receipt. The actor archive stores the worker receipt under `results/phase-receipts/prepare-<pid>-<start-ticks>.json`. The inspector matches it to the worker's recorded checksum. The **lock generation** comes from the coordinator's acknowledged `staging-setup.json` (`generation`). Use the last writer-closed setup receipt from the original operation. Its hash-addressed private archive is under `qualification/setup/<operation-id>/receipt.json/`. The inspector checks the operation, tooling source, driver, independently selected evidence bucket and original lock generation. Keep the original bytes, checksums and actor archive in an access-restricted directory. Never substitute a newly acquired lock or the current generation of an unrelated lock.
3. Run the checked-in inspector with the input files from that directory and a fresh private output path. This PowerShell example assumes the variables refer to those verified inputs.

   ```powershell
   gcloud auth print-access-token | yarn node deploy/studio-server/scripts/inspect-retained-staging-quarantine.mjs --token-stdin `
     --settings $stagingSettings --context $approvedStagingContext --kubeconfig $approvedKubeconfig `
     --operation $archivedOperation --prepared $prepareReceipt --terminal $failedTerminal `
     --bucket $approvedBucket --setup $originalStagingSetup --output $newInspection
   ```

   Use the approved operator identity and pipe its short-lived token directly. Do not print or save the token. On a host with an executable gcloud CLI, the inspector can obtain that credential itself when `--token-stdin` is omitted. On the Windows operator host, use the pipe because the SDK supplies a command shim.

   The inspector verifies recorded settlement, ownership acknowledgements, absence of all Jobs and Pods in the dedicated staging runner namespace, and independent janitor health. Its final checks verify the live namespace against its recorded UID, the operation and application records against their original versions, and the original cloud lock. A lookup that would require repairing an acknowledgement stops the inspection. These reads describe the staging state at inspection time. The `quarantine-observed` receipt binds the failed terminal report and identifies the fixture folder. It **cannot authorize deletion**, prove current traffic is idle, or establish that a volume contains only synthetic data.

   When fixtures exist and settlement is still pending, the provider requires complete Pod and controller inventories, unchanged owner membership and an explicit zero active-run gauge from every execution-capable Pod. It verifies that each sampled container is running under the same Kubernetes container ID before and after reading the gauges, and that its Pod is still live. A restart or termination discards that observation. The existing settlement deadline bounds the wait for a fresh sample. Drained workers may be unready. A split control backend alone supplies no execution sample. A partial inventory stops settlement.

## Establish what a reset would destroy

Use a restricted evidence directory. Give every inspection request a deadline within the approved recovery window. Take no recovery action if the original deadline has passed without a separately approved maintenance window.

- **Fixture provenance.** Start with the original upload and export receipts in `recovery.fixtureCreations`. They bind request IDs to returned project IDs, paths, initial revisions, and export IDs. For older or incomplete journals, use `ha-persisted-state.json`, existing provider receipts and the actor archive. Compare with an authenticated project-tree read and a transaction against the verified staging PostgreSQL Pod. Verify the Pod UID before and after the transaction. Use `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` and an explicit short `statement_timeout`. Inspect the whole catalog, including rows outside the expected folder. Useful queries include the following.

  ```sql
  BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
  SET LOCAL statement_timeout = '5s';
  SELECT relative_path, parent_relative_path, namespace_id, bundle_id
    FROM workflow_folders ORDER BY relative_path;
  SELECT workflow_id, relative_path, folder_relative_path, current_draft_revision_id
    FROM workflows ORDER BY relative_path;
  SELECT workflow_id, count(*) FROM workflow_revisions GROUP BY workflow_id ORDER BY workflow_id;
  SELECT workflow_id, count(*), min(created_at), max(created_at)
    FROM workflow_recordings GROUP BY workflow_id ORDER BY workflow_id;
  COMMIT;
  ```

  Require exact folder namespace ID and archived project IDs and paths. Check recording ownership and time ranges, including any rows whose workflow was removed. Inspect other populated application tables and object-storage keys against the fixture archive or verified installation baseline. Counts, a path prefix, empty UI results, or a backup alone cannot establish disposable ownership. Archive permitted backup/evidence before any destructive change. Preserve the installation if any data is foreign or unclassified.

- **Physical inventory.** Read the staging namespace UID and enumerate all namespaced resource kinds accessible to the operator, including route policies and custom resources. Review each immutable UID and match its owner references, expected installation and creation history. Follow each PVC through the PV claim UID, CSI handle, reclaim policy and GCP disk ID. Resolve NEG status to zonal resource IDs. Record volume attachments, route/gateway identities and any retained or shared resources. The empty transient inventory on a retained qualification is expected and does not establish this list. If discovery is incomplete, a disk is shared or retained, or any owner cannot be proved, stop.
- **Work and writes.** Inspect the rollout journal and archived provider workers. Identify the last acknowledged rollout action and every pending intent. Verify the original actor Job and Pod are gone, all producer processes stopped, and no other tool is preparing, restoring, or deploying into staging. Account for scheduled/evaluation jobs, recordings, control-side maintenance, pending object writes, and accepted execution across all owner UIDs. Use the same admission/retirement status and accepted-work gauges as the deployment code. Reconcile unknown writes by observing their original identifiers. Timeout or silence does not prove non-execution.

  Record each writer Pod's absence while its exact node is still Ready. Normal
  Autopilot scale-down can remove that empty node before a slower proxy finishes
  its grace period. Later node absence does not invalidate an already recorded
  exit proof, but node absence alone cannot establish that the writer stopped.

## Separate approval and reset

Present the immutable operation/registry/application/namespace IDs, catalog evidence hashes, inventory, staging route identity, exact proposed actions, maintenance deadline and expected cleanup to the maintainer. Record separate approval for **this staging installation** and the reviewed plan. No approval for generic release spending or another failed attempt grants this authority. Keep the shared lock and both admissions closed. There is deliberately no generic `--apply` in the inspector.

1. Verify no old route, retirement, deletion or lock-release intent is outstanding. Persist each operation's private intent before sending it. Withdraw only the bound staging HTTPRoute using UID and resource-version preconditions. Confirm the acknowledged response and observe routing withdrawal. Do not change the shared Gateway, production routes or DNS.
2. Drain the identified control producers using the documented [retirement protocol](production-update-continuity.md). Check the original incarnation, status and operation ID, wait the existing routing propagation interval, then observe completed drain. Recheck stable owner membership, explicit zero accepted work and data inventories after maintenance has stopped. Earlier snapshots can differ because background housekeeping was running. An unexplained difference invalidates the approval.
3. Verify staging/production exclusion, lock, object identities, approved catalog and physical inventory again. Only a maintainer with the narrowly approved destructive action may submit the namespace DELETE for the exact UID and current resourceVersion. Use Kubernetes `DeleteOptions.preconditions` for both and normal deletion grace. Do not use a name-only `kubectl delete namespace`, force removal, or remove finalizers. If a response is lost, inspect the bound UID, deletion timestamp and journal. Never repeat an uncertain write.
4. Observe namespace and inventory absence by their recorded native/provider IDs within the deadline, including PVs, attachments, disks and NEGs. Shared resources must still have their expected identities. If a resource remains, preserve the lock, report its kind and ID, and stop. If the application ConfigMap must be removed to permit a fresh bootstrap, delete only the exact reviewed UID/resourceVersion after the namespace and owned resources have gone and no owner has reacquired it. Keep the failed operation registry and archive.
5. Record the completed reset separately from qualification, recheck production health, and release only the original cloud lock with its original generation after all approved cleanup is verified. Verify lock absence. Start any future qualification from a fresh approved operation. A successful reset cannot publish images, skip staging, or authorize production.

An interrupted recovery resumes by inspecting its recorded intents and their exact effects. If the necessary evidence or a preconditioned maintenance mechanism is unavailable, leave staging quarantined. Do not modify a previous attempt's script or replay its commands against a new installation.
